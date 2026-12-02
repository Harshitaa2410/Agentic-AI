import { GoogleGenAI } from "@google/genai";
import {
  OPPORTUNITY_CATEGORIES,
  type OpportunityCategory,
} from "@/config/sources";
import type {
  OpportunityItem,
  OpportunityMode,
  OpportunityType,
  TriagedUrl,
  UnderstandResult,
} from "@/lib/types";
import type { TinyFishSearchResult } from "@/lib/tinyfish";

export class GeminiError extends Error {
  constructor(public readonly userMessage: string) {
    super(userMessage);
    this.name = "GeminiError";
  }
}

const DEFAULT_OPENROUTER_MODEL = "openrouter/free";
const DEFAULT_GEMINI_MODEL = "gemini-2.5-flash";

function cleanJsonResponse(raw: string): string {
  let trimmed = raw.trim();
  if (trimmed.startsWith("```")) {
    trimmed = trimmed
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/, "")
      .trim();
  }
  // If model included surrounding prose, extract the outermost JSON object or array
  const firstBrace = trimmed.indexOf("{");
  const firstBracket = trimmed.indexOf("[");
  let start = -1;
  let end = -1;

  if (firstBracket !== -1 && (firstBrace === -1 || firstBracket < firstBrace)) {
    start = firstBracket;
    end = trimmed.lastIndexOf("]");
  } else if (firstBrace !== -1) {
    start = firstBrace;
    end = trimmed.lastIndexOf("}");
  }

  if (start !== -1 && end > start) {
    return trimmed.slice(start, end + 1);
  }
  return trimmed;
}

async function callOpenRouter(prompt: string): Promise<string | null> {
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  if (!apiKey) return null;

  const model = process.env.OPENROUTER_MODEL?.trim() || DEFAULT_OPENROUTER_MODEL;
  const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "HTTP-Referer": "http://localhost:3000",
      "X-Title": "Opportunity Radar",
    },
    body: JSON.stringify({
      model,
      messages: [
        {
          role: "system",
          content:
            "You are a precise JSON-only assistant. Respond ONLY with valid JSON and no markdown or extra commentary.",
        },
        { role: "user", content: prompt },
      ],
      temperature: 0.2,
    }),
    signal: AbortSignal.timeout(45_000),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    console.error(`[OpenRouter] HTTP ${res.status}: ${errText.slice(0, 300)}`);
    if (res.status === 401 || res.status === 403) {
      throw new GeminiError("Your API key looks wrong");
    }
    if (res.status === 402) {
      throw new GeminiError("Daily free limit reached");
    }
    if (res.status === 429) {
      throw new GeminiError("Too many requests, wait a minute");
    }
    throw new Error(`OpenRouter HTTP ${res.status}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  return data.choices?.[0]?.message?.content ?? null;
}

async function callGemini(prompt: string): Promise<string | null> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new GeminiError("Your API key looks wrong");
  }
  const model = process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  const ai = new GoogleGenAI({ apiKey });
  const response = await ai.models.generateContent({
    model,
    contents: prompt,
    config: {
      responseMimeType: "application/json",
    },
  });
  return response.text ?? null;
}

async function generateJson<T>(prompt: string, fallback: T): Promise<T> {
  try {
    const useOpenRouter = Boolean(process.env.OPENROUTER_API_KEY?.trim());
    const text = useOpenRouter
      ? await callOpenRouter(prompt)
      : await callGemini(prompt);

    if (!text) return fallback;
    return JSON.parse(cleanJsonResponse(text)) as T;
  } catch (err: unknown) {
    if (err instanceof GeminiError) {
      throw err;
    }
    const message = err instanceof Error ? err.message.toLowerCase() : "";
    console.error("[LLM] Error:", err);
    if (
      message.includes("api_key") ||
      message.includes("401") ||
      message.includes("403") ||
      message.includes("unauthorized") ||
      message.includes("permission")
    ) {
      throw new GeminiError("Your API key looks wrong");
    }
    if (
      message.includes("429") ||
      message.includes("quota") ||
      message.includes("rate")
    ) {
      throw new GeminiError("Too many requests, wait a minute");
    }
    return fallback;
  }
}

/**
 * Step 1: Understand the student's request and profile.
 */
export async function understandUserRequest(params: {
  lookingFor: string;
  profile: string;
  selectedCategories: OpportunityCategory[];
  todayIso: string;
}): Promise<UnderstandResult> {
  const categoryInstruction =
    params.selectedCategories.length > 0
      ? `The user explicitly selected these categories: ${params.selectedCategories.join(", ")}. Use ONLY these categories in "categories".`
      : `Choose the most relevant categories from: ${OPPORTUNITY_CATEGORIES.join(", ")}.`;

  const prompt = `You are an expert Indian student career and opportunity advisor.
Today's date is ${params.todayIso}.

Student is looking for:
"${params.lookingFor}"

Student profile:
"${params.profile}"

${categoryInstruction}

Return a JSON object with this exact shape:
{
  "categories": ["...from the 6 categories..."],
  "keywords": ["5-8 specific keywords, e.g. machine learning, NLP, Python, stipend"],
  "skills": ["extracted technical or domain skills"],
  "level": "1st year | 2nd year | 3rd year | final year | graduate",
  "location_preference": "remote | <city> | any",
  "search_queries": [
    "5 short, specific search queries combining keywords with opportunity words like 'internship apply', 'hackathon registration open', 'scholarship 2026-27 last date', 'fellowship 2027 apply'"
  ]
}`;

  const fallback: UnderstandResult = {
    categories:
      params.selectedCategories.length > 0
        ? params.selectedCategories
        : ["Internships", "Hackathons"],
    keywords: params.lookingFor
      .split(/[\s,]+/)
      .filter((w) => w.length > 2)
      .slice(0, 6),
    skills: [],
    level: "3rd year",
    location_preference: "any",
    search_queries: [
      `${params.lookingFor} apply India`,
      `${params.lookingFor} registration open 2026`,
    ],
  };

  const result = await generateJson<UnderstandResult>(prompt, fallback);

  // Validate categories against allowed list
  const validCategories = (result.categories ?? []).filter((c): c is OpportunityCategory =>
    OPPORTUNITY_CATEGORIES.includes(c as OpportunityCategory)
  );

  return {
    categories:
      params.selectedCategories.length > 0
        ? params.selectedCategories
        : validCategories.length > 0
          ? validCategories
          : fallback.categories,
    keywords:
      Array.isArray(result.keywords) && result.keywords.length > 0
        ? result.keywords.slice(0, 8)
        : fallback.keywords,
    skills: Array.isArray(result.skills) ? result.skills : [],
    level: result.level || "any",
    location_preference: result.location_preference || "any",
    search_queries:
      Array.isArray(result.search_queries) && result.search_queries.length > 0
        ? result.search_queries.slice(0, 5)
        : fallback.search_queries,
  };
}

/**
 * Step 3: Triage search results to pick the 8 most promising specific or live listing URLs.
 */
export async function triageSearchResults(params: {
  results: TinyFishSearchResult[];
  keywords: string[];
  todayIso: string;
}): Promise<TriagedUrl[]> {
  if (params.results.length === 0) return [];

  const compactResults = params.results.slice(0, 40).map((r, idx) => ({
    index: idx + 1,
    title: r.title,
    snippet: r.snippet,
    url: r.url,
    date: r.date ?? null,
  }));

  const prompt = `You are triaging web search results for Indian college students looking for CURRENTLY OPEN opportunities as of today (${params.todayIso}).

User keywords: ${params.keywords.join(", ")}

Search results:
${JSON.stringify(compactResults, null, 2)}

Pick the 8 most promising URLs that look like a SPECIFIC opportunity page or a LIVE listing page.
Reject listicles ("top 10", "best", "how to", "tips"), news recaps, winners/results pages, blog posts, and anything clearly past its date.

Return a JSON array of objects:
[
  { "url": "https://...", "reason": "short reason why this looks live and relevant" }
]`;

  const picked = await generateJson<TriagedUrl[]>(prompt, []);
  if (!Array.isArray(picked)) return [];

  const validUrls = new Set(params.results.map((r) => r.url));
  return picked
    .filter((item) => item && typeof item.url === "string" && validUrls.has(item.url))
    .slice(0, 8);
}

interface RawExtractedItem {
  title?: string;
  organization?: string;
  type?: string;
  mode?: string;
  location?: string;
  deadline_text?: string | null;
  deadline_iso?: string | null;
  eligibility?: string;
  stipend_or_prize?: string | null;
  link?: string;
  evidence?: string;
  keyword_matches?: string[];
  fit_score?: number;
  why_it_fits?: string;
}

const VALID_TYPES: OpportunityType[] = [
  "Internship",
  "Hackathon",
  "Competition",
  "Scholarship",
  "Fellowship",
  "Open Source",
];

const VALID_MODES: OpportunityMode[] = [
  "Online",
  "In-person",
  "Hybrid",
  "Remote",
  "Unknown",
];

/**
 * Step 5: Extract and match currently open opportunities from a fetched page.
 */
export async function extractOpportunitiesFromPage(params: {
  pageText: string;
  pageUrl: string;
  sourceName: string;
  todayIso: string;
  keywords: string[];
  profile: string;
  lookingFor: string;
}): Promise<OpportunityItem[]> {
  const truncatedText = params.pageText.slice(0, 20_000);

  const prompt = `Today's date is ${params.todayIso}.
Source name: ${params.sourceName}
Page URL: ${params.pageUrl}
Student looking for: ${params.lookingFor}
Student profile: ${params.profile}
Keywords: ${params.keywords.join(", ")}

Extract ONLY real, specific opportunities that are currently open or upcoming as of today (${params.todayIso}).
Ignore ads, navigation, and expired items. If the page only shows past dates or the program is between cycles, return an empty array [].
NEVER invent or guess deadlines.

Return a JSON array, max 10 items:
[
  {
    "title": "Opportunity title",
    "organization": "Host organization",
    "type": "Internship|Hackathon|Competition|Scholarship|Fellowship|Open Source",
    "mode": "Online|In-person|Hybrid|Remote|Unknown",
    "location": "City/Country or Remote",
    "deadline_text": "Exact deadline text from page or null",
    "deadline_iso": "YYYY-MM-DD or null",
    "eligibility": "One line eligibility summary",
    "stipend_or_prize": "Stipend, grant, or prize amount or null",
    "link": "The specific opportunity URL if present in the page, otherwise ${params.pageUrl}",
    "evidence": "Short quote from the page showing the deadline or open status",
    "keyword_matches": ["which user keywords it matches"],
    "fit_score": 1,
    "why_it_fits": "One sentence written directly to the student"
  }
]

Page text:
${truncatedText}`;

  const rawItems = await generateJson<RawExtractedItem[]>(prompt, []);
  if (!Array.isArray(rawItems)) return [];

  return rawItems
    .filter((item) => item && typeof item.title === "string" && item.title.trim().length > 0)
    .slice(0, 10)
    .map((item) => {
      const normalizedType = VALID_TYPES.includes(item.type as OpportunityType)
        ? (item.type as OpportunityType)
        : "Internship";
      const normalizedMode = VALID_MODES.includes(item.mode as OpportunityMode)
        ? (item.mode as OpportunityMode)
        : "Unknown";

      const rawScore = Number(item.fit_score);
      const fitScore = Number.isFinite(rawScore)
        ? Math.min(10, Math.max(1, Math.round(rawScore)))
        : 5;

      const deadlineIso =
        typeof item.deadline_iso === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(item.deadline_iso.trim())
          ? item.deadline_iso.trim()
          : null;

      let link =
        typeof item.link === "string" && item.link.startsWith("http")
          ? item.link.trim()
          : params.pageUrl;

      if (link.includes("example.com")) {
        link = params.pageUrl;
      }

      return {
        title: item.title!.trim(),
        organization: (item.organization || params.sourceName).trim(),
        type: normalizedType,
        mode: normalizedMode,
        location: (item.location || "India / Online").trim(),
        deadline_text: item.deadline_text ? String(item.deadline_text).trim() : null,
        deadline_iso: deadlineIso,
        eligibility: (item.eligibility || "Check opportunity page for details").trim(),
        stipend_or_prize: item.stipend_or_prize
          ? String(item.stipend_or_prize).trim()
          : null,
        link,
        evidence: (item.evidence || "").trim(),
        keyword_matches: Array.isArray(item.keyword_matches)
          ? item.keyword_matches.map(String)
          : [],
        fit_score: fitScore,
        why_it_fits: (
          item.why_it_fits || "Matches your profile and search preferences."
        ).trim(),
        source_name: params.sourceName,
        source_url: params.pageUrl,
      };
    });
}
