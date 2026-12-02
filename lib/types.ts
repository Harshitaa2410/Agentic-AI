import type { OpportunityCategory } from "@/config/sources";

export type OpportunityType =
  | "Internship"
  | "Hackathon"
  | "Competition"
  | "Scholarship"
  | "Fellowship"
  | "Open Source";

export type OpportunityMode =
  | "Online"
  | "In-person"
  | "Hybrid"
  | "Remote"
  | "Unknown";

export interface RadarRequestInput {
  lookingFor: string;
  profile: string;
  categories?: OpportunityCategory[];
}

export interface UnderstandResult {
  categories: OpportunityCategory[];
  keywords: string[];
  skills: string[];
  level: string;
  location_preference: string;
  search_queries: string[];
}

export interface TriagedUrl {
  url: string;
  reason: string;
}

export interface OpportunityItem {
  title: string;
  organization: string;
  type: OpportunityType;
  mode: OpportunityMode;
  location: string;
  deadline_text: string | null;
  deadline_iso: string | null;
  eligibility: string;
  stipend_or_prize: string | null;
  link: string;
  evidence: string;
  keyword_matches: string[];
  fit_score: number;
  why_it_fits: string;
  source_name: string;
  source_url: string;
}

export type SourceRunStatus = "ok" | "thin" | "failed" | "unused";

export interface SourceStatusReport {
  name: string;
  url: string;
  domain: string;
  category: OpportunityCategory;
  jsHeavy: boolean;
  status: SourceRunStatus;
  chars: number;
  opportunitiesCount: number;
}

export type PipelineStepId =
  | "understand"
  | "search"
  | "read"
  | "match"
  | "done";

export interface PageReadPill {
  url: string;
  label: string;
  status: "reading" | "ok" | "thin" | "failed";
}

export type RadarSSEEvent =
  | {
      type: "step";
      step: PipelineStepId;
      message: string;
    }
  | {
      type: "keywords";
      keywords: string[];
      categories: OpportunityCategory[];
      level: string;
      location_preference: string;
    }
  | {
      type: "pages";
      pages: PageReadPill[];
    }
  | {
      type: "result";
      opportunities: OpportunityItem[];
      sources: SourceStatusReport[];
      stats: {
        searchResultsCount: number;
        triagedCount: number;
        pagesFetched: number;
        extractedRawCount: number;
        expiredDroppedCount: number;
      };
    }
  | {
      type: "error";
      message: string;
    };
