"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  Moon,
  Radar,
  Search,
  Sparkles,
  Sun,
} from "lucide-react";
import {
  OPPORTUNITY_CATEGORIES,
  type OpportunityCategory,
} from "@/config/sources";
import {
  daysUntilDeadline,
  OpportunityCard,
} from "@/components/OpportunityCard";
import { SourcesPanel } from "@/components/SourcesPanel";
import type {
  OpportunityItem,
  OpportunityType,
  PageReadPill,
  PipelineStepId,
  RadarSSEEvent,
  SourceStatusReport,
} from "@/lib/types";

const PIPELINE_STEPS: Array<{ id: PipelineStepId; label: string }> = [
  { id: "understand", label: "Understanding you" },
  { id: "search", label: "Searching trusted sites" },
  { id: "read", label: "Reading pages" },
  { id: "match", label: "Matching" },
  { id: "done", label: "Done" },
];

const EXAMPLES = [
  {
    label: "Paid AI/ML internship, 3rd year B.Tech",
    lookingFor: "Paid AI/ML or data science internship, remote or Bengaluru",
    profile:
      "3rd year B.Tech CSE student in Pune. Skills: Python, PyTorch, scikit-learn, SQL, FastAPI. Interested in NLP and applied machine learning.",
    categories: ["Internships"] as OpportunityCategory[],
  },
  {
    label: "Hackathons for beginners in web dev",
    lookingFor: "Beginner-friendly web development hackathons with prizes or mentorship",
    profile:
      "2nd year B.Tech IT student in Hyderabad. Skills: React, Next.js, TypeScript, Tailwind CSS, Node.js. Looking for team hackathons.",
    categories: ["Hackathons"] as OpportunityCategory[],
  },
  {
    label: "Scholarships for engineering students",
    lookingFor: "Merit or need-based scholarships and research fellowships for engineering undergrads",
    profile:
      "2nd year B.E. Electronics student in Chennai, 8.9 CGPA. Interested in embedded systems, robotics, and funded summer research.",
    categories: ["Scholarships", "Fellowships"] as OpportunityCategory[],
  },
];

const OPPORTUNITY_TYPES: OpportunityType[] = [
  "Internship",
  "Hackathon",
  "Competition",
  "Scholarship",
  "Fellowship",
  "Open Source",
];

export default function HomePage() {
  const [darkMode, setDarkMode] = useState(false);

  // Form state
  const [lookingFor, setLookingFor] = useState("");
  const [profile, setProfile] = useState("");
  const [selectedCategories, setSelectedCategories] = useState<
    OpportunityCategory[]
  >([]);

  // Pipeline state
  const [isScanning, setIsScanning] = useState(false);
  const [activeStep, setActiveStep] = useState<PipelineStepId | null>(null);
  const [stepMessage, setStepMessage] = useState("");
  const [extractedKeywords, setExtractedKeywords] = useState<string[]>([]);
  const [pagePills, setPagePills] = useState<PageReadPill[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Results state
  const [hasSearched, setHasSearched] = useState(false);
  const [opportunities, setOpportunities] = useState<OpportunityItem[]>([]);
  const [sourcesReport, setSourcesReport] = useState<
    SourceStatusReport[] | null
  >(null);

  // Filter & Sort state
  const [typeFilter, setTypeFilter] = useState<OpportunityType | "All">("All");
  const [closingSoonOnly, setClosingSoonOnly] = useState(false);
  const [sortBy, setSortBy] = useState<"fit" | "deadline">("fit");

  useEffect(() => {
    const prefersDark =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches;
    setDarkMode(prefersDark);
  }, []);

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.classList.toggle("dark", darkMode);
    }
  }, [darkMode]);

  const toggleCategory = (cat: OpportunityCategory) => {
    setSelectedCategories((prev) =>
      prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat]
    );
  };

  const applyExample = (ex: (typeof EXAMPLES)[number]) => {
    setLookingFor(ex.lookingFor);
    setProfile(ex.profile);
    setSelectedCategories(ex.categories);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lookingFor.trim() && !profile.trim()) {
      setErrorMessage("Please describe what you are looking for or your profile.");
      return;
    }

    setIsScanning(true);
    setHasSearched(true);
    setErrorMessage(null);
    setActiveStep("understand");
    setStepMessage("Starting Opportunity Radar...");
    setExtractedKeywords([]);
    setPagePills([]);
    setOpportunities([]);
    setTypeFilter("All");
    setClosingSoonOnly(false);

    try {
      const response = await fetch("/api/radar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lookingFor,
          profile,
          categories: selectedCategories,
        }),
      });

      if (!response.ok || !response.body) {
        const errBody = await response.json().catch(() => ({}));
        throw new Error(
          errBody.error || "Could not start the opportunity scan."
        );
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const lines = buffer.split("\n\n");
        buffer = lines.pop() ?? "";

        for (const chunk of lines) {
          const dataLine = chunk
            .split("\n")
            .find((l) => l.startsWith("data: "));
          if (!dataLine) continue;

          const payload = JSON.parse(dataLine.slice(6)) as RadarSSEEvent;

          if (payload.type === "step") {
            setActiveStep(payload.step);
            setStepMessage(payload.message);
          } else if (payload.type === "keywords") {
            setExtractedKeywords(payload.keywords);
          } else if (payload.type === "pages") {
            setPagePills(payload.pages);
          } else if (payload.type === "result") {
            setOpportunities(payload.opportunities);
            setSourcesReport(payload.sources);
            setActiveStep("done");
          } else if (payload.type === "error") {
            setErrorMessage(payload.message);
          }
        }
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Something went wrong while scanning. Please try again."
      );
    } finally {
      setIsScanning(false);
    }
  };

  const filteredOpportunities = useMemo(() => {
    let list = [...opportunities];

    if (typeFilter !== "All") {
      list = list.filter((item) => item.type === typeFilter);
    }

    if (closingSoonOnly) {
      list = list.filter((item) => {
        const days = daysUntilDeadline(item.deadline_iso);
        return days !== null && days >= 0 && days <= 7;
      });
    }

    list.sort((a, b) => {
      if (sortBy === "deadline") {
        if (a.deadline_iso && b.deadline_iso) {
          return a.deadline_iso.localeCompare(b.deadline_iso);
        }
        if (a.deadline_iso && !b.deadline_iso) return -1;
        if (!a.deadline_iso && b.deadline_iso) return 1;
        return b.fit_score - a.fit_score;
      }
      // Best match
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

    return list;
  }, [opportunities, typeFilter, closingSoonOnly, sortBy]);

  const currentStepIndex = activeStep
    ? PIPELINE_STEPS.findIndex((s) => s.id === activeStep)
    : -1;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 transition-colors dark:bg-slate-950 dark:text-slate-100">
      {/* Top Navbar */}
      <header className="border-b border-slate-200/80 bg-white/80 backdrop-blur-md dark:border-slate-800 dark:bg-slate-900/80">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-sm">
              <Radar className="h-5 w-5" />
            </div>
            <span className="text-lg font-bold tracking-tight">
              Opportunity Radar
            </span>
          </div>

          <button
            type="button"
            onClick={() => setDarkMode((prev) => !prev)}
            aria-label="Toggle dark mode"
            className="rounded-xl border border-slate-200 bg-white p-2 text-slate-600 transition hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
          >
            {darkMode ? (
              <Sun className="h-4 w-4" />
            ) : (
              <Moon className="h-4 w-4" />
            )}
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-8 px-4 py-8 sm:px-6">
        {/* Hero & Search Form */}
        <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8 dark:border-slate-800 dark:bg-slate-900">
          <div className="max-w-2xl">
            <h1 className="text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl dark:text-white">
              Opportunity Radar
            </h1>
            <p className="mt-2 text-base text-slate-600 dark:text-slate-400">
              Live opportunities from 20 trusted sources, matched to you
            </p>
          </div>

          {/* Example quick-fill buttons */}
          <div className="mt-5 flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Try an example:
            </span>
            {EXAMPLES.map((ex) => (
              <button
                key={ex.label}
                type="button"
                onClick={() => applyExample(ex)}
                className="inline-flex items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50/70 px-3 py-1 text-xs font-medium text-indigo-700 transition hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950/50 dark:text-indigo-300 dark:hover:bg-indigo-900/60"
              >
                <Sparkles className="h-3 w-3" />
                {ex.label}
              </button>
            ))}
          </div>

          <form onSubmit={handleSubmit} className="mt-6 space-y-5">
            <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
              <div>
                <label
                  htmlFor="lookingFor"
                  className="block text-sm font-semibold text-slate-700 dark:text-slate-200"
                >
                  What are you looking for?
                </label>
                <textarea
                  id="lookingFor"
                  rows={3}
                  value={lookingFor}
                  onChange={(e) => setLookingFor(e.target.value)}
                  placeholder="e.g. Paid ML internship, remote, or AI hackathons with prizes"
                  className="mt-1.5 w-full rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:placeholder-slate-500 dark:focus:bg-slate-800"
                />
              </div>

              <div>
                <label
                  htmlFor="profile"
                  className="block text-sm font-semibold text-slate-700 dark:text-slate-200"
                >
                  About you
                </label>
                <textarea
                  id="profile"
                  rows={3}
                  value={profile}
                  onChange={(e) => setProfile(e.target.value)}
                  placeholder="Course, year, college/city, skills, interests (e.g. 3rd year B.Tech CSE in Pune, Python, PyTorch, NLP)"
                  className="mt-1.5 w-full rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:placeholder-slate-500 dark:focus:bg-slate-800"
                />
              </div>
            </div>

            {/* Category Chips */}
            <div>
              <span className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Categories
              </span>
              <div className="mt-2 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedCategories([])}
                  className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                    selectedCategories.length === 0
                      ? "bg-indigo-600 text-white shadow-xs"
                      : "border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
                  }`}
                >
                  All (AI chooses)
                </button>
                {OPPORTUNITY_CATEGORIES.map((cat) => {
                  const active = selectedCategories.includes(cat);
                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => toggleCategory(cat)}
                      className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                        active
                          ? "bg-indigo-600 text-white shadow-xs"
                          : "border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
                      }`}
                    >
                      {cat}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="pt-1">
              <button
                type="submit"
                disabled={isScanning}
                className="inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-indigo-600 px-6 py-3.5 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto dark:focus:ring-offset-slate-900"
              >
                {isScanning ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Scanning live opportunities...
                  </>
                ) : (
                  <>
                    <Search className="h-4 w-4" />
                    Find opportunities
                  </>
                )}
              </button>
            </div>
          </form>
        </section>

        {/* Error Banner */}
        {errorMessage && (
          <div className="flex items-start gap-3 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-red-600 dark:text-red-400" />
            <div>
              <p className="font-semibold">Couldn&apos;t complete scan</p>
              <p className="mt-0.5">{errorMessage}</p>
            </div>
          </div>
        )}

        {/* Live Progress Tracker */}
        {activeStep && (
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-3">
                {PIPELINE_STEPS.map((step, idx) => {
                  const isDone =
                    activeStep === "done" || idx < currentStepIndex;
                  const isCurrent =
                    activeStep !== "done" && idx === currentStepIndex;

                  return (
                    <div key={step.id} className="flex items-center gap-2">
                      <div
                        className={`flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium ${
                          isDone
                            ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300"
                            : isCurrent
                              ? "bg-indigo-50 text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300"
                              : "bg-slate-100 text-slate-400 dark:bg-slate-800 dark:text-slate-500"
                        }`}
                      >
                        {isDone ? (
                          <CheckCircle2 className="h-3.5 w-3.5" />
                        ) : isCurrent ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <span className="h-2 w-2 rounded-full bg-current opacity-40" />
                        )}
                        {step.label}
                      </div>
                      {idx < PIPELINE_STEPS.length - 1 && (
                        <span className="hidden text-slate-300 sm:inline dark:text-slate-700">
                          &rarr;
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {stepMessage && (
              <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
                {stepMessage}
              </p>
            )}

            {/* Extracted Keywords */}
            {extractedKeywords.length > 0 && (
              <div className="mt-4">
                <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                  AI understood keywords:
                </span>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {extractedKeywords.map((kw) => (
                    <span
                      key={kw}
                      className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-medium text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300"
                    >
                      {kw}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* Page reading pills */}
            {pagePills.length > 0 && (
              <div className="mt-4">
                <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                  Pages read ({pagePills.length}):
                </span>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {pagePills.map((pill) => {
                    const dotColor =
                      pill.status === "ok"
                        ? "bg-emerald-500"
                        : pill.status === "thin"
                          ? "bg-amber-500"
                          : pill.status === "failed"
                            ? "bg-red-500"
                            : "bg-indigo-500 animate-pulse";
                    return (
                      <span
                        key={pill.url}
                        title={pill.url}
                        className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-[11px] text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                      >
                        <span className={`h-1.5 w-1.5 rounded-full ${dotColor}`} />
                        {pill.label}
                      </span>
                    );
                  })}
                </div>
              </div>
            )}
          </section>
        )}

        {/* Results Section */}
        {hasSearched && !isScanning && (
          <section className="space-y-4">
            {/* Filters & Sort */}
            <div className="flex flex-col justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:flex-row sm:items-center dark:border-slate-800 dark:bg-slate-900">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setTypeFilter("All")}
                  className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                    typeFilter === "All"
                      ? "bg-indigo-600 text-white"
                      : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
                  }`}
                >
                  All ({opportunities.length})
                </button>
                {OPPORTUNITY_TYPES.map((type) => {
                  const count = opportunities.filter(
                    (o) => o.type === type
                  ).length;
                  if (count === 0) return null;
                  return (
                    <button
                      key={type}
                      type="button"
                      onClick={() => setTypeFilter(type)}
                      className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                        typeFilter === type
                          ? "bg-indigo-600 text-white"
                          : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
                      }`}
                    >
                      {type} ({count})
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={closingSoonOnly}
                    onChange={(e) => setClosingSoonOnly(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                  />
                  Closing soon (&le;7d)
                </label>

                <select
                  value={sortBy}
                  onChange={(e) =>
                    setSortBy(e.target.value as "fit" | "deadline")
                  }
                  aria-label="Sort opportunities"
                  className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  <option value="fit">Sort: Best match</option>
                  <option value="deadline">Sort: Nearest deadline</option>
                </select>
              </div>
            </div>

            {/* Cards Grid or Empty State */}
            {filteredOpportunities.length > 0 ? (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                {filteredOpportunities.map((item, idx) => (
                  <OpportunityCard
                    key={`${item.link}-${item.title}-${idx}`}
                    item={item}
                  />
                ))}
              </div>
            ) : (
              <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center dark:border-slate-700 dark:bg-slate-900">
                <p className="text-base font-semibold text-slate-800 dark:text-slate-200">
                  No currently open opportunities matched your filters
                </p>
                <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                  We automatically hide expired opportunities. Try broadening your
                  keywords, selecting &ldquo;All&rdquo; categories, or turning off
                  &ldquo;Closing soon&rdquo;.
                </p>
              </div>
            )}
          </section>
        )}

        {/* Collapsible Sources Panel */}
        <SourcesPanel sources={sourcesReport} />
      </main>
    </div>
  );
}
