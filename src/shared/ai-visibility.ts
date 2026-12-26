export type {
  AiObservationRow,
  AiBrandSummary,
  AiResults,
  AiSource,
  AiWebEvidenceKind,
  AiWebEvidenceStatus,
  AiWebEvidenceItem,
  AiWebEvidence,
  AiAnswer,
  AiSourceRow,
  AiSources,
  AiTrendCoverage,
  AiTrendMetric,
  AiTrendComparison,
  AiTrend,
} from "./ai-visibility-result-types";
import type { AiSource, AiWebEvidenceItem } from "./ai-visibility-result-types";
import type { AiScheduleInterval } from "./ai-visibility-schedule";
export type { AiScheduleInterval } from "./ai-visibility-schedule";
import type {
  GeminiApiEstimate,
  GeminiApiModelVerification,
  GeminiApiProgress,
} from "./ai-visibility-gemini-api";
export {
  AI_UNSUPPORTED_LOCATIONS,
  aiCountryLabel,
  aiEnginesWithoutLocation,
  aiMarketLabel,
} from "./ai-visibility-market";

export type AiEngine =
  | "chatgpt"
  | "gemini"
  | "gemini_api"
  | "openai_api"
  | "google_ai_overview"
  | "google_ai_mode"
  | "claude"
  | "perplexity";
export const AI_ENGINE_LABELS: Record<AiEngine, string> = {
  chatgpt: "ChatGPT",
  gemini: "Gemini",
  gemini_api: "Gemini API · OpenRouter",
  openai_api: "OpenAI API · OpenRouter",
  google_ai_overview: "Google AI Overviews",
  google_ai_mode: "Google AI Mode",
  claude: "Claude",
  perplexity: "Perplexity",
};
/**
 * Engines DataForSEO has no LLM Scraper for. Their answers come from the live
 * LLM Responses API, at live API pricing. Each name is also its API model slug.
 */
export type AiModelApiEngine = Extract<AiEngine, "claude" | "perplexity">;
export type DiagnosticApiEngine = Extract<
  AiEngine,
  "gemini_api" | "openai_api"
>;
export function aiEngineIsDiagnosticApi(
  engine: AiEngine,
): engine is DiagnosticApiEngine {
  return engine === "gemini_api" || engine === "openai_api";
}
export function aiEngineUsesModelApi(
  engine: AiEngine,
): engine is AiModelApiEngine {
  return engine === "claude" || engine === "perplexity";
}
/**
 * Raw DataForSEO USD for one answer, standard queue. AI Overviews is one
 * organic SERP page ($0.0006) plus the async overview load ($0.0006). AI Mode
 * is one AI Mode SERP task.
 */
export const AI_RECORD_COST_USD = 0.0012;
/**
 * Raw DataForSEO USD for one live answer, used by manual runs. AI Overviews is
 * one live organic SERP page ($0.002) plus the async overview load ($0.002).
 * AI Mode is one live AI Mode SERP task.
 */
export const AI_LIVE_RECORD_COST_USD = 0.004;
export type AiObservationStatus = "pending" | "completed" | "failed";
/** Prompts without a chosen topic are grouped here. */
export const AI_DEFAULT_TOPIC = "General";
/** Unarchived prompts one project can track. */
export const AI_PROMPT_LIMIT = 300;
/**
 * Live answers per workflow step. A Worker holds 6 connections open at once,
 * so a larger step only queues calls behind the first 6.
 */
export const AI_LIVE_ANSWERS_PER_STEP = 6;
/** A hosted live step usually takes 20-30 seconds (Nov 2026). */
const AI_LIVE_STEP_SECONDS = 25;

/** How long a Run now check takes, in words. Its steps run one at a time. */
export function aiLiveRunDuration(answers: number) {
  const minutes =
    (Math.ceil(answers / AI_LIVE_ANSWERS_PER_STEP) * AI_LIVE_STEP_SECONDS) / 60;
  if (minutes <= 5) return "a few minutes";
  if (minutes < 90) return `about ${Math.ceil(minutes / 10) * 10} minutes`;
  return `about ${Math.round(minutes / 60)} hours`;
}
export interface AiPrompt {
  id: string;
  text: string;
  topic: string;
  paused: boolean;
  archived: boolean;
  branded: boolean;
  /** Whether any run has collected answer text for this prompt. */
  hasResults: boolean;
}
export interface AiBrand {
  name: string;
  domain: string;
  own: boolean;
}
/** The auto-created project's name. It is never matched as the project's brand. */
export function isDefaultProjectName(name: string) {
  return name.trim().toLowerCase() === "default";
}
/** The name AI visibility looks for in answers. */
export function ownBrandName(project: {
  name: string;
  brandName: string | null;
}) {
  return project.brandName || project.name;
}
/**
 * What a brand goes by, on screen and when matching answers. "Default" names the
 * auto-created project, not a business, so that project goes by its website. A
 * competitor can really be called that, so it keeps its name.
 */
export function aiBrandLabel(brand: Pick<AiBrand, "name" | "domain" | "own">) {
  return brand.own && isDefaultProjectName(brand.name)
    ? brand.domain
    : brand.name;
}
export const usdMicros = (usd: number) => Math.round(usd * 1_000_000);

export type AiFollowupProvider =
  | "brightdata"
  | "apify"
  | "serpapi"
  | "openrouter";
export type AiFollowupStatus =
  | "pending"
  | "completed"
  | "failed"
  | "unavailable"
  | "reconciliation_required";
export interface AiFollowup {
  modelVerification?: GeminiApiModelVerification;
  status: AiFollowupStatus;
  provider: AiFollowupProvider;
  prompt: string;
  answerMarkdown: string | null;
  sources: AiSource[];
  consultedSources?: AiWebEvidenceItem[];
  collectedAt: string | null;
  error: string | null;
  turns?: {
    step: 1 | 2;
    chargeUsd: number | null;
    nativeSearchUsed: boolean | null;
    observedSearchCountry: string | null;
    status: "pending" | "confirmed" | "unknown";
  }[];
}
interface AiRunChargeTotals {
  confirmedSubtotalUsd: number;
  confirmedChargeUsd: number | null;
  unknownOperations: number;
  confirmedUnits: number;
}
export interface AiRunProviderUsage {
  provider: string;
  engine?: DiagnosticApiEngine;
  unit: string;
  estimatedUnits: number;
  estimatedUsd?: number;
  confirmedUnits: number;
  unknownOperations: number;
  equivalentUsd: number | null;
  confirmedSubtotalUsd?: number | null;
  confirmedChargeUsd: number | null;
}

export interface AiTracker {
  followupsEnabled?: boolean;
  followupsMaxCostUsd?: number | null;
  geminiApiEnabled?: boolean;
  geminiApiMaxCostUsd?: number | null;
  openaiApiEnabled?: boolean;
  openaiApiMaxCostUsd?: number | null;
  id: string;
  projectId: string;
  enabled: boolean;
  locationCode: number;
  languageCode: string;
  scheduleInterval: AiScheduleInterval;
  nextCheckAt: string | null;
  lastSkipReason: string | null;
  createdAt: string;
}
export interface AiCapability {
  engine: AiEngine;
  label: string;
  /** Countries from the shared market list this engine cannot collect in. */
  unsupportedLocationCodes: number[];
  maxPromptLength: number;
  note: string;
  /** Every run asks the model's API, at live API pricing. */
  modelApi: boolean;
}
export interface AiRun {
  /** Engines with a readable completed follow-up, included in tracker history. */
  explanationEngines?: AiEngine[];
  geminiApi?: GeminiApiProgress;
  openaiApi?: GeminiApiProgress;
  web?: {
    expected: number;
    completed: number;
    failed: number;
    pending: number;
  };
  usageByEngine?: (AiRunChargeTotals & {
    engine: DiagnosticApiEngine;
    provider: "openrouter";
    estimatedUsd: number;
    turns: (AiRunChargeTotals & { step: 1 | 2 })[];
  })[];
  followups?: {
    expected: number;
    pending: number;
    completed: number;
    failed: number;
    unavailable: number;
    unconfirmed: number;
  };
  usage?: AiRunProviderUsage[];
  id: string;
  status: "queued" | "running" | "completed" | "partial" | "failed";
  trigger: "baseline" | "scheduled" | "manual";
  expected: number;
  completed: number;
  failed: number;
  pending: number;
  createdAt: string;
  completedAt: string | null;
  pollAfterSeconds: number;
}
export interface AiTrackerState {
  geminiApiAvailability?: { available: boolean; reason: string | null };
  openaiApiAvailability?: { available: boolean; reason: string | null };
  followupAvailability?: {
    engine: AiEngine;
    available: boolean;
    reason: string | null;
  }[];
  configured: boolean;
  tracker: AiTracker | null;
  /** Topics of unarchived prompts, in name order. */
  topics: string[];
  prompts: AiPrompt[];
  brands: AiBrand[];
  engines: AiEngine[];
  capabilities: AiCapability[];
  recentRuns: AiRun[];
  nextBeforeRunId?: string | null;
  providerConfigured: boolean;
}
export interface AiResearchedPrompt {
  text: string;
  /** Near-duplicate prompts merged into this one. */
  variants: string[];
  sources: {
    domain: string;
    url: string;
    title: string | null;
    own: boolean;
  }[];
  ownDomainCited: boolean;
  brandMentioned: boolean;
  tracked: boolean;
}
export interface AiPromptResearchResult {
  keyword: string;
  /** Most common questions first. */
  prompts: AiResearchedPrompt[];
}
export interface AiCostEstimate {
  experimentRevision?: string;
  geminiApi?: GeminiApiEstimate;
  openaiApi?: GeminiApiEstimate;
  followupCount?: number;
  followupsReady?: boolean;
  webReady?: boolean;
  providerBreakdown?: {
    engine: AiEngine;
    provider: string;
    observations: number;
    followups: number;
    units: number;
    unit: string;
    scheduledUsd: number;
    manualUsd: number;
    searchUsd?: number;
  }[];
  promptCount: number;
  engineCount: number;
  observations: number;
  providerCostUsd: number;
  costUsd: number;
  costCredits: number;
  /** A one-off Run now check collects live answers, at the live price. */
  runNowCostUsd: number;
  runNowCostCredits: number;
  scheduleInterval: AiScheduleInterval;
  checksPerMonth: number;
  monthlyCostUsd: number;
  currency: "USD";
  warnings: string[];
}
/** "In progress" while a collection is unfinished. */
export function aiObservationStatusLabel(status: AiObservationStatus): string {
  return status === "pending" ? "In progress" : status;
}

/** An empty AI Overviews result means Google showed no overview. */
export function aiNoAnswerLabel(engine: AiEngine): string {
  return engine === "google_ai_overview"
    ? "No AI Overview shown"
    : "No substantive answer";
}
