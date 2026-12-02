import { TRUSTED_SOURCES, type TrustedSource } from "@/config/sources";
import type { TinyFishSearchResult } from "@/lib/tinyfish";
import type { OpportunityItem } from "@/lib/types";

export const OPEN_WEB_EXCLUDE_DOMAINS = [
  "instagram.com",
  "facebook.com",
  "x.com",
  "twitter.com",
  "linkedin.com",
  "youtube.com",
  "reddit.com",
  "pinterest.com",
  "quora.com",
  "medium.com",
];

/**
 * Returns today's date in YYYY-MM-DD using Asia/Kolkata timezone.
 */
export function getTodayIsoIST(): string {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return formatter.format(new Date());
}

/**
 * Returns YYYY-MM-DD for N days ago.
 */
export function getDateDaysAgoIso(days: number): string {
  const d = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}

/**
 * Converts a keyword into an Internshala URL slug (e.g. "Machine Learning" -> "machine-learning").
 */
export function toKeywordSlug(keyword: string): string {
  return keyword
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Extracts normalized hostname without leading "www.".
 */
export function getHostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}

/**
 * Finds the matching TrustedSource for a URL if any.
 */
export function matchSourceByUrl(url: string): TrustedSource | undefined {
  const host = getHostname(url);
  if (!host) return undefined;
  return TRUSTED_SOURCES.find(
    (s) => host === s.domain || host.endsWith(`.${s.domain}`)
  );
}

/**
 * Merges search results, dedupes by URL, and caps to maxPerDomain per hostname.
 */
export function dedupeAndCapSearchResults(
  results: TinyFishSearchResult[],
  maxPerDomain = 3
): TinyFishSearchResult[] {
  const seenUrls = new Set<string>();
  const domainCounts = new Map<string, number>();
  const merged: TinyFishSearchResult[] = [];

  for (const item of results) {
    if (!item?.url) continue;
    const normalizedUrl = item.url.split("#")[0].trim();
    if (!normalizedUrl || seenUrls.has(normalizedUrl)) continue;

    const host = getHostname(normalizedUrl);
    if (!host) continue;

    const count = domainCounts.get(host) ?? 0;
    if (count >= maxPerDomain) continue;

    seenUrls.add(normalizedUrl);
    domainCounts.set(host, count + 1);
    merged.push({ ...item, url: normalizedUrl });
  }

  return merged;
}

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function infoScore(item: OpportunityItem): number {
  let score = 0;
  if (item.deadline_iso) score += 3;
  if (item.deadline_text) score += 1;
  if (item.stipend_or_prize) score += 2;
  if (item.evidence) score += 1;
  if (item.eligibility) score += 1;
  score += Math.min(item.keyword_matches.length, 3);
  return score;
}

/**
 * Step 6: Validate deadlines, dedupe by normalized title + organization,
 * sort by fit_score desc then nearest deadline, and return max 30.
 */
export function validateAndRankOpportunities(
  items: OpportunityItem[],
  todayIso: string
): { opportunities: OpportunityItem[]; expiredDroppedCount: number } {
  let expiredDroppedCount = 0;
  const active: OpportunityItem[] = [];

  for (const item of items) {
    if (item.deadline_iso && item.deadline_iso < todayIso) {
      expiredDroppedCount++;
      continue;
    }
    active.push(item);
  }

  // Dedupe by normalized title + organization, keeping the richer entry
  const dedupedMap = new Map<string, OpportunityItem>();
  for (const item of active) {
    const key = `${normalizeText(item.title)}::${normalizeText(item.organization)}`;
    const existing = dedupedMap.get(key);
    if (!existing || infoScore(item) > infoScore(existing)) {
      dedupedMap.set(key, item);
    }
  }

  const deduped = Array.from(dedupedMap.values());

  // Sort by fit_score desc, then nearest deadline (nulls last)
  deduped.sort((a, b) => {
    if (b.fit_score !== a.fit_score) {
      return b.fit_score - a.fit_score;
    }
    if (a.deadline_iso && b.deadline_iso) {
      return a.deadline_iso.localeCompare(b.deadline_iso);
    }
    if (a.deadline_iso && !b.deadline_iso) return -1;
    if (!a.deadline_iso && b.deadline_iso) return 1;
    return 0;
  });

  return {
    opportunities: deduped.slice(0, 30),
    expiredDroppedCount,
  };
}
