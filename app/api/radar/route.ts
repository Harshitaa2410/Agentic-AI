import { NextRequest } from "next/server";
import {
  OPPORTUNITY_CATEGORIES,
  TRUSTED_SOURCES,
  type OpportunityCategory,
  type TrustedSource,
} from "@/config/sources";
import { mapWithConcurrency } from "@/lib/concurrency";
import {
  extractOpportunitiesFromPage,
  GeminiError,
  triageSearchResults,
  understandUserRequest,
} from "@/lib/gemini";
import {
  dedupeAndCapSearchResults,
  getDateDaysAgoIso,
  getHostname,
  getTodayIsoIST,
  matchSourceByUrl,
  OPEN_WEB_EXCLUDE_DOMAINS,
  toKeywordSlug,
  validateAndRankOpportunities,
} from "@/lib/radar-pipeline";
import {
  TinyFishError,
  tinyFishFetchBatch,
  tinyFishSearch,
  type TinyFishSearchResult,
} from "@/lib/tinyfish";
import type {
  OpportunityItem,
  PageReadPill,
  RadarRequestInput,
  RadarSSEEvent,
  SourceStatusReport,
} from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 300;

function formatSSE(event: RadarSSEEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

function getFriendlyErrorMessage(err: unknown): string {
  if (err instanceof TinyFishError || err instanceof GeminiError) {
    return err.userMessage;
  }
  if (err instanceof Error) {
    const lower = err.message.toLowerCase();
    if (lower.includes("401") || lower.includes("api key")) {
      return "Your API key looks wrong";
    }
    if (lower.includes("429")) {
      return "Too many requests, wait a minute";
    }
    if (lower.includes("402")) {
      return "Daily free limit reached";
    }
  }
  return "Something went wrong while scanning opportunities. Please try again.";
}

export async function POST(req: NextRequest): Promise<Response> {
  let body: RadarRequestInput;
  try {
    body = (await req.json()) as RadarRequestInput;
  } catch {
    return new Response(
      JSON.stringify({ error: "Invalid request body" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  const lookingFor = (body.lookingFor ?? "").trim();
  const profile = (body.profile ?? "").trim();
  const requestedCategories = Array.isArray(body.categories)
    ? body.categories.filter((c): c is OpportunityCategory =>
        OPPORTUNITY_CATEGORIES.includes(c)
      )
    : [];

  if (!lookingFor && !profile) {
    return new Response(
      JSON.stringify({ error: "Please tell us what you are looking for or about your profile." }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: RadarSSEEvent) => {
        controller.enqueue(encoder.encode(formatSSE(event)));
      };

      try {
        const todayIso = getTodayIsoIST();
        const afterDate = getDateDaysAgoIso(60);

        // ============================================================
        // STEP 1 - UNDERSTAND (Gemini)
        // ============================================================
        send({
          type: "step",
          step: "understand",
          message: "Understanding your profile and goals...",
        });

        const understood = await understandUserRequest({
          lookingFor,
          profile,
          selectedCategories: requestedCategories,
          todayIso,
        });

        console.log("[Radar][Step 1] Understood:", {
          categories: understood.categories,
          keywords: understood.keywords,
          level: understood.level,
          location_preference: understood.location_preference,
          search_queries: understood.search_queries,
        });

        send({
          type: "keywords",
          keywords: understood.keywords,
          categories: understood.categories,
          level: understood.level,
          location_preference: understood.location_preference,
        });

        // Select trusted sources matching the active categories
        const activeSources: TrustedSource[] = TRUSTED_SOURCES.filter((s) =>
          understood.categories.includes(s.category)
        );
        const includeDomains = Array.from(
          new Set(activeSources.map((s) => s.domain))
        );

        // ============================================================
        // STEP 2 - GATHER (run A and B in parallel)
        // ============================================================
        send({
          type: "step",
          step: "search",
          message: `Searching ${activeSources.length} trusted sites and the live web...`,
        });

        const gatherAPromise = (async () => {
          const trustedSearchPromises = understood.search_queries.map((q) =>
            tinyFishSearch({
              query: q,
              location: "IN",
              language: "en",
              afterDate,
              includeDomains,
            })
          );

          const bestQuery =
            understood.search_queries[0] ||
            `${lookingFor} India apply`;

          const openWebSearchPromise = tinyFishSearch({
            query: bestQuery,
            location: "IN",
            language: "en",
            afterDate,
            excludeDomains: OPEN_WEB_EXCLUDE_DOMAINS,
          });

          const allBatchResults = await Promise.all([
            ...trustedSearchPromises,
            openWebSearchPromise,
          ]);

          const flattened = allBatchResults.flat();
          const merged = dedupeAndCapSearchResults(flattened, 3);
          console.log(
            `[Radar][Step 2A] Search returned ${flattened.length} raw results -> ${merged.length} deduped (max 3/domain)`
          );
          return merged;
        })();

        const gatherBPromise = (async () => {
          const listingUrls = activeSources.map((s) => s.url);
          const internshalaSource = activeSources.find(
            (s) => s.domain === "internshala.com"
          );
          const internshalaKeywordUrls: string[] = [];

          if (internshalaSource) {
            for (const kw of understood.keywords.slice(0, 2)) {
              const slug = toKeywordSlug(kw);
              if (slug) {
                internshalaKeywordUrls.push(
                  `https://internshala.com/internships/${slug}-internship/`
                );
              }
            }
          }

          console.log(
            `[Radar][Step 2B] Prepared ${listingUrls.length} source listing URLs + ${internshalaKeywordUrls.length} Internshala keyword URLs`
          );

          return { listingUrls, internshalaKeywordUrls };
        })();

        const [searchResults, gatheredB] = await Promise.all([
          gatherAPromise,
          gatherBPromise,
        ]);

        // ============================================================
        // STEP 3 - TRIAGE SEARCH RESULTS (Gemini)
        // ============================================================
        const triaged = await triageSearchResults({
          results: searchResults,
          keywords: understood.keywords,
          todayIso,
        });

        console.log(
          `[Radar][Step 3] Triaged ${triaged.length} promising URLs:`,
          triaged
        );

        // Build full fetch list (listing URLs + Internshala keyword URLs + triaged URLs)
        const allUrlsToFetch = Array.from(
          new Set([
            ...gatheredB.listingUrls,
            ...gatheredB.internshalaKeywordUrls,
            ...triaged.map((t) => t.url),
          ])
        );

        const internshalaKeywordSet = new Set(gatheredB.internshalaKeywordUrls);
        const searchTitleMap = new Map<string, string>();
        for (const r of searchResults) {
          searchTitleMap.set(r.url, r.title);
        }

        const makeLabel = (url: string): string => {
          const matched = matchSourceByUrl(url);
          if (matched) {
            if (url === matched.url) return matched.name;
            return `${matched.name} (${getHostname(url)})`;
          }
          const title = searchTitleMap.get(url);
          if (title) {
            return title.length > 28 ? `${title.slice(0, 28)}...` : title;
          }
          return getHostname(url) || url;
        };

        // ============================================================
        // STEP 4 - FETCH (batches of max 10, 30-min cache)
        // ============================================================
        send({
          type: "step",
          step: "read",
          message: `Reading ${allUrlsToFetch.length} live pages...`,
        });

        const initialPills: PageReadPill[] = allUrlsToFetch.map((url) => ({
          url,
          label: makeLabel(url),
          status: "reading",
        }));
        send({ type: "pages", pages: initialPills });

        const { pages, failedUrls } = await tinyFishFetchBatch(allUrlsToFetch);

        const updatedPills: PageReadPill[] = allUrlsToFetch.map((url) => {
          if (failedUrls.has(url)) {
            return { url, label: makeLabel(url), status: "failed" };
          }
          const page = pages.get(url);
          const len = page?.text?.length ?? 0;
          return {
            url,
            label: makeLabel(url),
            status: len >= 500 ? "ok" : "thin",
          };
        });
        send({ type: "pages", pages: updatedPills });

        for (const url of allUrlsToFetch) {
          const len = pages.get(url)?.text?.length ?? 0;
          const status = failedUrls.has(url)
            ? `failed (${failedUrls.get(url)})`
            : len >= 500
              ? "ok"
              : "thin";
          console.log(`[Radar][Step 4] ${url} -> ${status} (${len} chars)`);
        }

        // ============================================================
        // STEP 5 - EXTRACT AND MATCH (Gemini, max 4 parallel)
        // ============================================================
        send({
          type: "step",
          step: "match",
          message: "Extracting open opportunities and matching to your profile...",
        });

        const pagesToExtract = allUrlsToFetch
          .map((url) => {
            const page = pages.get(url);
            const text = page?.text ?? "";
            if (failedUrls.has(url) || text.trim().length === 0) return null;
            // Ignore Internshala keyword URLs if they returned thin text
            if (internshalaKeywordSet.has(url) && text.length < 500) {
              return null;
            }
            const matchedSource = matchSourceByUrl(url);
            const sourceName =
              matchedSource?.name ||
              searchResults.find((r) => r.url === url)?.site_name ||
              getHostname(url) ||
              "Web";
            return {
              url,
              text,
              sourceName,
            };
          })
          .filter((p): p is { url: string; text: string; sourceName: string } => p !== null);

        const extractedPerPage = await mapWithConcurrency(
          pagesToExtract,
          4,
          async (page) => {
            const items = await extractOpportunitiesFromPage({
              pageText: page.text,
              pageUrl: page.url,
              sourceName: page.sourceName,
              todayIso,
              keywords: understood.keywords,
              profile,
              lookingFor,
            });
            console.log(
              `[Radar][Step 5] Extracted ${items.length} items from ${page.url}`
            );
            return items;
          }
        );

        const allExtracted: OpportunityItem[] = extractedPerPage.flat();

        // ============================================================
        // STEP 6 - VALIDATE AND RANK (in code)
        // ============================================================
        const { opportunities, expiredDroppedCount } =
          validateAndRankOpportunities(allExtracted, todayIso);

        console.log(
          `[Radar][Step 6] Extracted ${allExtracted.length} total -> dropped ${expiredDroppedCount} expired -> returning ${opportunities.length} active opportunities`
        );

        // Build per-source status report for all 20 trusted sources
        const activeSourceUrls = new Set(activeSources.map((s) => s.url));
        const countBySourceName = new Map<string, number>();
        for (const opp of opportunities) {
          countBySourceName.set(
            opp.source_name,
            (countBySourceName.get(opp.source_name) ?? 0) + 1
          );
        }

        const sourceReports: SourceStatusReport[] = TRUSTED_SOURCES.map((source) => {
          if (!activeSourceUrls.has(source.url)) {
            return {
              ...source,
              status: "unused",
              chars: 0,
              opportunitiesCount: countBySourceName.get(source.name) ?? 0,
            };
          }

          const failed = failedUrls.has(source.url);
          const chars = pages.get(source.url)?.text?.length ?? 0;
          const status = failed ? "failed" : chars >= 500 ? "ok" : "thin";

          return {
            ...source,
            status,
            chars,
            opportunitiesCount: countBySourceName.get(source.name) ?? 0,
          };
        });

        send({
          type: "step",
          step: "done",
          message: `Found ${opportunities.length} currently open opportunities`,
        });

        send({
          type: "result",
          opportunities,
          sources: sourceReports,
          stats: {
            searchResultsCount: searchResults.length,
            triagedCount: triaged.length,
            pagesFetched: pages.size,
            extractedRawCount: allExtracted.length,
            expiredDroppedCount,
          },
        });
      } catch (err) {
        console.error("[Radar] Pipeline error:", err);
        send({
          type: "error",
          message: getFriendlyErrorMessage(err),
        });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
