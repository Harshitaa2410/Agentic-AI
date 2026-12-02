import { Semaphore } from "@/lib/concurrency";

export interface TinyFishSearchResult {
  position?: number;
  title: string;
  snippet: string;
  url: string;
  site_name?: string;
  date?: string;
}

export interface TinyFishSearchResponse {
  results: TinyFishSearchResult[];
}

export interface TinyFishFetchResult {
  url: string;
  title?: string;
  text?: string;
}

export interface TinyFishFetchErrorItem {
  url: string;
  error?: string;
  status_code?: number;
}

export interface TinyFishFetchResponse {
  results: TinyFishFetchResult[];
  errors?: TinyFishFetchErrorItem[];
}

export class TinyFishError extends Error {
  constructor(
    public readonly userMessage: string,
    public readonly status?: number
  ) {
    super(userMessage);
    this.name = "TinyFishError";
  }
}

const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const MAX_PARALLEL_CALLS = 4;
const SEARCH_TIMEOUT_MS = 15_000;
const FETCH_TIMEOUT_MS = 150_000;

interface CacheEntry {
  data: TinyFishFetchResult;
  expiresAt: number;
}

// Persist cache across Next.js hot reloads in dev mode
const globalForCache = globalThis as unknown as {
  __tinyfishPageCache?: Map<string, CacheEntry>;
  __tinyfishFirstSearchLogged?: boolean;
};

const pageCache =
  globalForCache.__tinyfishPageCache ??
  (globalForCache.__tinyfishPageCache = new Map<string, CacheEntry>());

const tinyFishSemaphore = new Semaphore(MAX_PARALLEL_CALLS);

function getApiKey(): string {
  const key = process.env.TINYFISH_API_KEY?.trim();
  if (!key) {
    throw new TinyFishError("Your API key looks wrong", 401);
  }
  return key;
}

function mapStatusToUserMessage(status: number, bodyText?: string): string {
  const lower = (bodyText ?? "").toLowerCase();
  if (status === 401 || status === 403) {
    return "Your API key looks wrong";
  }
  if (
    status === 402 ||
    lower.includes("insufficient_credits") ||
    lower.includes("free_allowance_exhausted") ||
    lower.includes("daily_limit_exceeded")
  ) {
    return "Daily free limit reached";
  }
  if (status === 429) {
    return "Too many requests, wait a minute";
  }
  return "Couldn't reach TinyFish";
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function requestWithRetry(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  return tinyFishSemaphore.run(async () => {
    const attempt = async (): Promise<Response> => {
      try {
        return await fetch(url, {
          ...init,
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        console.error("[TinyFish] Network/timeout error:", err);
        throw new TinyFishError("Couldn't reach TinyFish");
      }
    };

    let res = await attempt();
    if (res.status === 429) {
      console.warn("[TinyFish] 429 received, retrying once after 3 seconds...");
      await sleep(3000);
      res = await attempt();
    }

    if (!res.ok) {
      const bodyText = await res.text().catch(() => "");
      console.error(`[TinyFish] HTTP ${res.status}: ${bodyText.slice(0, 300)}`);
      throw new TinyFishError(
        mapStatusToUserMessage(res.status, bodyText),
        res.status
      );
    }

    return res;
  });
}

export interface SearchParams {
  query: string;
  location?: string;
  language?: string;
  afterDate?: string;
  includeDomains?: string[];
  excludeDomains?: string[];
}

export async function tinyFishSearch(
  params: SearchParams
): Promise<TinyFishSearchResult[]> {
  const apiKey = getApiKey();
  const url = new URL("https://api.search.tinyfish.ai");
  url.searchParams.set("query", params.query);
  url.searchParams.set("location", params.location ?? "IN");
  url.searchParams.set("language", params.language ?? "en");

  if (params.afterDate) {
    url.searchParams.set("after_date", params.afterDate);
  }
  if (params.includeDomains && params.includeDomains.length > 0) {
    url.searchParams.set("include_domains", params.includeDomains.join(","));
  }
  if (params.excludeDomains && params.excludeDomains.length > 0) {
    url.searchParams.set("exclude_domains", params.excludeDomains.join(","));
  }

  const res = await requestWithRetry(
    url.toString(),
    {
      method: "GET",
      headers: {
        "X-API-Key": apiKey,
      },
    },
    SEARCH_TIMEOUT_MS
  );

  const rawData = (await res.json()) as TinyFishSearchResponse;

  if (!globalForCache.__tinyfishFirstSearchLogged) {
    globalForCache.__tinyfishFirstSearchLogged = true;
    console.log(
      "[TinyFish] Raw response of first Search call:",
      JSON.stringify(rawData, null, 2).slice(0, 3000)
    );
  }

  return Array.isArray(rawData.results) ? rawData.results : [];
}

export function getCachedPage(url: string): TinyFishFetchResult | null {
  const entry = pageCache.get(url);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    pageCache.delete(url);
    return null;
  }
  return entry.data;
}

export function setCachedPage(url: string, data: TinyFishFetchResult): void {
  pageCache.set(url, {
    data,
    expiresAt: Date.now() + CACHE_TTL_MS,
  });
}

export interface BatchFetchOutcome {
  pages: Map<string, TinyFishFetchResult>;
  failedUrls: Map<string, string>;
}

/**
 * Fetches URLs in batches of max 10, using the 30-minute in-memory cache.
 * Per-URL errors returned by TinyFish Fetch are recorded in failedUrls and never crash.
 */
export async function tinyFishFetchBatch(
  urls: string[],
  options?: { skipCache?: boolean }
): Promise<BatchFetchOutcome> {
  const apiKey = getApiKey();
  const uniqueUrls = Array.from(new Set(urls.filter(Boolean)));
  const pages = new Map<string, TinyFishFetchResult>();
  const failedUrls = new Map<string, string>();
  const toFetch: string[] = [];

  for (const url of uniqueUrls) {
    if (!options?.skipCache) {
      const cached = getCachedPage(url);
      if (cached) {
        pages.set(url, cached);
        continue;
      }
    }
    toFetch.push(url);
  }

  if (toFetch.length === 0) {
    return { pages, failedUrls };
  }

  const chunks: string[][] = [];
  for (let i = 0; i < toFetch.length; i += 10) {
    chunks.push(toFetch.slice(i, i + 10));
  }

  await Promise.all(
    chunks.map(async (chunk) => {
      const res = await requestWithRetry(
        "https://api.fetch.tinyfish.ai",
        {
          method: "POST",
          headers: {
            "X-API-Key": apiKey,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ urls: chunk }),
        },
        FETCH_TIMEOUT_MS
      );

      const data = (await res.json()) as TinyFishFetchResponse;

      if (Array.isArray(data.results)) {
        for (const item of data.results) {
          if (item?.url) {
            const normalized: TinyFishFetchResult = {
              url: item.url,
              title: item.title ?? "",
              text: item.text ?? "",
            };
            pages.set(item.url, normalized);
            setCachedPage(item.url, normalized);
          }
        }
      }

      if (Array.isArray(data.errors)) {
        for (const errItem of data.errors) {
          if (errItem?.url) {
            const reason = errItem.error || "fetch_failed";
            console.warn(`[TinyFish Fetch] Failed URL ${errItem.url}: ${reason}`);
            failedUrls.set(errItem.url, reason);
          }
        }
      }

      // Mark any URL from the chunk that came back in neither results nor errors as failed
      for (const requestedUrl of chunk) {
        if (!pages.has(requestedUrl) && !failedUrls.has(requestedUrl)) {
          failedUrls.set(requestedUrl, "missing_from_response");
        }
      }
    })
  );

  return { pages, failedUrls };
}
