import { sql } from "drizzle-orm";
import {
  sqliteTable,
  text,
  integer,
  index,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { projects } from "./app.schema";
import { AI_SCHEDULE_INTERVALS } from "@/shared/ai-visibility-schedule";

// One tracker per project. Brand name, domain and competitors come from the
// project and its competitors when each answer is matched.
export const aiTrackers = sqliteTable(
  "ai_trackers",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
    chatgpt: integer("chatgpt", { mode: "boolean" }).notNull().default(true),
    gemini: integer("gemini", { mode: "boolean" }).notNull().default(false),
    claude: integer("claude", { mode: "boolean" }).notNull().default(false),
    perplexity: integer("perplexity", { mode: "boolean" })
      .notNull()
      .default(false),
    googleAiOverview: integer("google_ai_overview", { mode: "boolean" })
      .notNull()
      .default(false),
    googleAiMode: integer("google_ai_mode", { mode: "boolean" })
      .notNull()
      .default(false),
    locationCode: integer("location_code").notNull().default(2840),
    languageCode: text("language_code").notNull().default("en"),
    followupsEnabled: integer("followups_enabled", { mode: "boolean" })
      .notNull()
      .default(false),
    followupsMaxCostMicros: integer("followups_max_cost_micros"),
    geminiApiEnabled: integer("gemini_api_enabled", { mode: "boolean" })
      .notNull()
      .default(false),
    geminiApiMaxCostMicros: integer("gemini_api_max_cost_micros"),
    openaiApiEnabled: integer("openai_api_enabled", { mode: "boolean" })
      .notNull()
      .default(false),
    openaiApiMaxCostMicros: integer("openai_api_max_cost_micros"),
    scheduleInterval: text("schedule_interval", {
      enum: AI_SCHEDULE_INTERVALS,
    })
      .notNull()
      .default("weekly"),
    nextCheckAt: text("next_check_at"),
    lastSkipReason: text("last_skip_reason"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("ai_trackers_project_idx").on(t.projectId),
    index("ai_trackers_due_idx").on(t.enabled, t.nextCheckAt),
  ],
);

// Prompt text never changes: an edit archives the prompt and adds a new one,
// so stored answers always belong to the exact text they were collected for.
export const aiPrompts = sqliteTable(
  "ai_prompts",
  {
    id: text("id").primaryKey(),
    trackerId: text("tracker_id")
      .notNull()
      .references(() => aiTrackers.id, { onDelete: "cascade" }),
    topic: text("topic").notNull(),
    text: text("text").notNull(),
    paused: integer("paused", { mode: "boolean" }).notNull().default(false),
    archived: integer("archived", { mode: "boolean" }).notNull().default(false),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("ai_prompts_tracker_idx").on(t.trackerId)],
);

// A partial unique index allows one queued or running check per tracker, like
// rank_check_runs. A failed INSERT is the "already running" signal.
export const aiRuns = sqliteTable(
  "ai_runs",
  {
    id: text("id").primaryKey(),
    trackerId: text("tracker_id")
      .notNull()
      .references(() => aiTrackers.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    trigger: text("trigger", {
      enum: ["baseline", "scheduled", "manual"],
    }).notNull(),
    status: text("status", {
      enum: ["queued", "running", "completed", "partial", "failed"],
    })
      .notNull()
      .default("queued"),
    locationCode: integer("location_code").notNull(),
    languageCode: text("language_code").notNull(),
    createdAt: text("created_at").notNull(),
    completedAt: text("completed_at"),
  },
  (t) => [
    index("ai_runs_project_created_idx").on(t.projectId, t.createdAt),
    uniqueIndex("ai_runs_one_active_idx")
      .on(t.trackerId)
      .where(sql`${t.status} IN ('queued', 'running')`),
  ],
);

// One answer per prompt and engine in a run. Rows are created pending when the
// run starts, so the run's size is its row count.
export const aiObservations = sqliteTable(
  "ai_observations",
  {
    id: text("id").primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => aiRuns.id, { onDelete: "cascade" }),
    promptId: text("prompt_id")
      .notNull()
      .references(() => aiPrompts.id, { onDelete: "cascade" }),
    engine: text("engine", {
      enum: [
        "chatgpt",
        "gemini",
        "gemini_api",
        "openai_api",
        "google_ai_overview",
        "google_ai_mode",
        "claude",
        "perplexity",
      ],
    }).notNull(),
    // Whether the prompt names the project's own brand when the run started.
    methodology: text("methodology", {
      enum: ["brightdata", "apify", "serpapi", "openrouter"],
    }),
    branded: integer("branded", { mode: "boolean" }).notNull(),
    status: text("status", { enum: ["pending", "completed", "failed"] })
      .notNull()
      .default("pending"),
    collectedAt: text("collected_at"),
    // Null on a completed row means the engine gave no answer.
    answerMarkdown: text("answer_markdown"),
    // Null retains the original rendering and its stored mention offsets.
    processingVersion: integer("processing_version"),
    searchResultsStatus: text("search_results_status", {
      enum: ["absent", "provided"],
    }),
    fanOutQueriesStatus: text("fan_out_queries_status", {
      enum: ["absent", "provided"],
    }),
    error: text("error"),
  },
  (t) => [
    uniqueIndex("ai_observations_run_prompt_engine_idx").on(
      t.runId,
      t.promptId,
      t.engine,
    ),
    index("ai_observations_prompt_idx").on(t.promptId),
  ],
);

// Pages an answer cites, in the engine's order.
export const aiSources = sqliteTable(
  "ai_sources",
  {
    id: text("id").primaryKey(),
    observationId: text("observation_id")
      .notNull()
      .references(() => aiObservations.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    domain: text("domain").notNull(),
    title: text("title"),
    position: integer("position").notNull(),
  },
  (t) => [index("ai_sources_observation_idx").on(t.observationId)],
);

// Search evidence is independent from the pages cited in the final answer.
export const aiWebEvidence = sqliteTable(
  "ai_web_evidence",
  {
    observationId: text("observation_id")
      .notNull()
      .references(() => aiObservations.id, { onDelete: "cascade" }),
    kind: text("kind", {
      enum: ["search_results", "fan_out_queries", "followup_search_results"],
    }).notNull(),
    position: integer("position").notNull(),
    value: text("value").notNull(),
    title: text("title"),
  },
  (t) => [
    uniqueIndex("ai_web_evidence_position_idx").on(
      t.observationId,
      t.kind,
      t.position,
    ),
  ],
);

// Each brand's result in one answer. Name and domain are copied from the
// project when the answer is matched, so later edits never rewrite history.
export const aiMatches = sqliteTable(
  "ai_matches",
  {
    id: text("id").primaryKey(),
    observationId: text("observation_id")
      .notNull()
      .references(() => aiObservations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    domain: text("domain").notNull(),
    own: integer("own", { mode: "boolean" }).notNull(),
    mentioned: integer("mentioned", { mode: "boolean" }).notNull(),
    cited: integer("cited", { mode: "boolean" }).notNull(),
    // Character offset of the first mention in the answer's plain text.
    firstMention: integer("first_mention"),
  },
  (t) => [
    uniqueIndex("ai_matches_observation_domain_idx").on(
      t.observationId,
      t.domain,
    ),
  ],
);

// Diagnostic evidence belongs to a capture and is excluded from visibility metrics.
export const aiFollowups = sqliteTable("ai_followups", {
  observationId: text("observation_id")
    .primaryKey()
    .references(() => aiObservations.id, { onDelete: "cascade" }),
  prompt: text("prompt").notNull(),
  version: integer("version").notNull(),
  brandName: text("brand_name").notNull(),
  brandDomain: text("brand_domain").notNull(),
  priceMicros: integer("price_micros").notNull(),
  geminiApiPricingJson: text("gemini_api_pricing_json"),
  openaiApiPricingJson: text("openai_api_pricing_json"),
  originalModel: text("original_model"),
  originalProvider: text("original_model_provider"),
  followupModel: text("followup_model"),
  followupProvider: text("followup_model_provider"),
  modelVerification: text("model_verification", {
    enum: ["verified", "missing", "mismatch"],
  }),
  status: text("status", {
    enum: [
      "pending",
      "completed",
      "failed",
      "unavailable",
      "reconciliation_required",
    ],
  })
    .notNull()
    .default("pending"),
  answerMarkdown: text("answer_markdown"),
  collectedAt: text("collected_at"),
  error: text("error"),
});

export const aiFollowupSources = sqliteTable(
  "ai_followup_sources",
  {
    id: text("id").primaryKey(),
    observationId: text("observation_id")
      .notNull()
      .references(() => aiFollowups.observationId, { onDelete: "cascade" }),
    url: text("url").notNull(),
    domain: text("domain").notNull(),
    title: text("title"),
    position: integer("position").notNull(),
  },
  (t) => [index("ai_followup_sources_observation_idx").on(t.observationId)],
);

// The unique operation is claimed before any paid request. Receipts and
// continuation data stay within the workflow and out of public DTOs.
export const aiFollowupOperations = sqliteTable(
  "ai_followup_operations",
  {
    observationId: text("observation_id")
      .notNull()
      .references(() => aiFollowups.observationId, { onDelete: "cascade" }),
    step: integer("step").notNull(),
    receipt: text("receipt"),
    continuationToken: text("continuation_token"),
    contextJson: text("context_json"),
    startedAt: text("started_at").notNull(),
    finalizedAt: text("finalized_at"),
    units: integer("units"),
    chargeMicros: integer("charge_micros"),
    chargeUsdExact: text("charge_usd_exact"),
    nativeSearchUsed: integer("native_search_used", { mode: "boolean" }),
    observedSearchCountry: text("observed_search_country"),
  },
  (t) => [
    uniqueIndex("ai_followup_operations_slot_idx").on(t.observationId, t.step),
  ],
);
