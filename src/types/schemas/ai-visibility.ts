import { z } from "zod";
import { AI_PROMPT_LIMIT } from "@/shared/ai-visibility";
import {
  AI_SCHEDULE_INTERVALS,
  THREE_TIMES_MONTHLY_DAYS,
} from "@/shared/ai-visibility-schedule";
import { scheduleTimeSchema } from "./schedule-time";

const trackingEngineSchema = z.enum([
  "chatgpt",
  "gemini",
  "google_ai_overview",
  "google_ai_mode",
  "claude",
  "perplexity",
]);
export const aiFollowupProviderSchema = z.enum([
  "brightdata",
  "apify",
  "serpapi",
  "openrouter",
]);

export const aiEngineSchema = z.enum([
  ...trackingEngineSchema.options,
  "gemini_api",
  "openai_api",
]);
export const aiProjectSchema = z.object({ projectId: z.string().uuid() });
export const getAiTrackerSchema = aiProjectSchema.extend({
  beforeRunId: z
    .string()
    .uuid()
    .nullish()
    .describe(
      "For older history, pass nextBeforeRunId from this project's previous page.",
    ),
});
const topicSchema = z.string().trim().min(1).max(100);
export const aiScheduleIntervalSchema = z
  .enum(AI_SCHEDULE_INTERVALS)
  .describe(
    `How often scheduled tracking runs. Monthly runs on the last day of the month. three_times_monthly runs on UTC days ${THREE_TIMES_MONTHLY_DAYS.join(", ")}.`,
  );
export const aiTrackerPatchSchema = z.object({
  followupsEnabled: z.boolean().optional(),
  followupsMaxCostUsd: z.number().positive().max(100).optional(),
  geminiApiEnabled: z
    .boolean()
    .optional()
    .describe(
      "Gemini API is historical only. Omit to keep existing permissions or pass false to revoke.",
    ),
  geminiApiMaxCostUsd: z
    .number()
    .positive()
    .max(100)
    .optional()
    .describe(
      "Historical Gemini API spending cap. New approvals are not supported.",
    ),
  openaiApiEnabled: z
    .boolean()
    .optional()
    .describe(
      "Allow explicit manual OpenAI API experiments through OpenRouter. This never schedules API calls.",
    ),
  openaiApiMaxCostUsd: z
    .number()
    .positive()
    .max(100)
    .optional()
    .describe("Approved maximum OpenAI API cost per execution in USD."),
  engines: z
    .array(trackingEngineSchema)
    .min(1)
    .max(trackingEngineSchema.options.length)
    .optional(),
  locationCode: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      "Country for collection, as a DataForSEO location code from the project market list (2840 = United States). A new tracker defaults to the project's market. Check capabilities for countries an engine cannot use.",
    ),
  languageCode: z
    .string()
    .min(2)
    .max(8)
    .optional()
    .describe(
      "Language for collection. Omit when changing country to use that country's default language.",
    ),
  prompts: z
    .array(
      z.object({
        id: z
          .string()
          .uuid()
          .optional()
          .describe(
            "Existing prompt ID when editing or pausing. Omit for a new prompt. Changing an existing prompt's text archives it and adds the new text as a new prompt, so earlier answers keep their exact prompt.",
          ),
        text: z
          .string()
          .trim()
          .min(1)
          .max(2000)
          .describe(
            "Exact customer prompt or keyword, up to 2,000 characters; casing is preserved. Do not expand or rewrite without the user's direction.",
          ),
        topic: topicSchema
          .optional()
          .describe(
            "Topic name that groups the prompt. New prompts default to General; edits without a topic keep the saved topic. Set it on an existing prompt to move the prompt; to rename a topic, move every prompt in it.",
          ),
        paused: z.boolean().optional(),
      }),
    )
    .max(AI_PROMPT_LIMIT)
    .optional(),
  archivePromptIds: z.array(z.string().uuid()).max(AI_PROMPT_LIMIT).optional(),
});
export const saveAiTrackerSchema = aiProjectSchema.extend(
  aiTrackerPatchSchema.shape,
);
const checkSelection = {
  experiment: z
    .literal("openai_api")
    .optional()
    .describe(
      "Add a separate two-turn OpenAI API conversation to this manual web check only. Requires saved approval and explicit active promptIds. Omit for web only.",
    ),
  promptIds: z.array(z.string().uuid()).min(1).max(AI_PROMPT_LIMIT).optional(),
};
export const estimateAiCostSchema = z.strictObject({
  ...aiProjectSchema.shape,
  scheduleInterval: aiScheduleIntervalSchema
    .optional()
    .describe(
      "Cadence for the monthly cost estimate. Defaults to the saved schedule, or weekly.",
    ),
  patch: aiTrackerPatchSchema
    .optional()
    .describe("Optional proposed changes to estimate before saving."),
  ...checkSelection,
});
export const setAiScheduleSchema = z.strictObject({
  ...aiProjectSchema.shape,
  enabled: z.boolean(),
  scheduleInterval: aiScheduleIntervalSchema
    .optional()
    .describe(
      "Cadence when enabling. Defaults to the saved schedule, or weekly. Ignored when pausing.",
    ),
  scheduleTime: scheduleTimeSchema
    .optional()
    .describe(
      "Run time when enabling. Omit to keep the current next check when the cadence is unchanged, or to pick a time between 04:00 and 10:00 UTC.",
    ),
});
export const runAiCheckSchema = z.strictObject({
  experimentRevision: z
    .string()
    .length(64)
    .optional()
    .describe(
      "For an OpenAI experiment, copy experimentRevision from the approved estimate. Omit for ordinary checks.",
    ),
  ...aiProjectSchema.shape,
  maxCostUsd: z
    .number()
    .positive()
    .max(100)
    .describe(
      "Spending ceiling for this one check: runNowCostUsd from estimate_ai_visibility_cost. The check is refused if its current cost is higher.",
    ),
  ...checkSelection,
});
export const getAiRunSchema = aiProjectSchema.extend({
  runId: z.string().uuid(),
});
export const aiResultsSchema = aiProjectSchema.extend({
  runId: z
    .string()
    .uuid()
    .nullish()
    .describe(
      "Omit or null for the latest baseline/scheduled run. Reuse the returned runId for related source/answer reads. Do not use the string all.",
    ),
  topic: topicSchema
    .nullish()
    .describe(
      "Omit or null for all topics in the run. Filter by an exact saved topic name only when requested; do not use the string all.",
    ),
  engines: z
    .array(aiEngineSchema)
    .max(aiEngineSchema.options.length)
    .nullish()
    .describe(
      "Omit or null for regular tracking engines in one call. Include gemini_api or openai_api to read separate OpenRouter observations. An empty array selects no engines. Do not use the string all.",
    ),
  promptId: z
    .string()
    .uuid()
    .nullish()
    .describe(
      "Omit or null for all prompts in the run. Provide an exact prompt ID only when requested; includeHistory returns that prompt's prior observations. Do not use the string all.",
    ),
  includeHistory: z.boolean().default(false),
  competitorGap: z
    .boolean()
    .default(false)
    .describe(
      "Use false for the initial review, overall sources and branded diagnostics. True restricts rows to answers where a competitor appears and your brand is absent; an empty gap subset does not mean answer details are missing.",
    ),
  branded: z.enum(["all", "neutral", "branded"]).default("neutral"),
  cursor: z
    .string()
    .regex(/^\d+$/)
    .nullish()
    .describe(
      "Omit or null for the first page. Use only a returned nextCursor for another page; do not use the string all.",
    ),
  limit: z.number().int().min(1).max(50).default(25),
});
export const aiMcpResultsSchema = aiResultsSchema.extend({
  includeAnswers: z
    .boolean()
    .optional()
    .describe(
      "Return stored conversations in bounded pages. Requires runId and includeHistory=false.",
    ),
  cursor: z
    .string()
    .regex(/^\d+(?:\.[a-f0-9]{64})?$/)
    .nullish()
    .describe(
      "Pass nextCursor from the same run and filters, including includeAnswers.",
    ),
});
/**
 * App reads take the whole result set in one call: it is bounded by one run's
 * prompts and engines, or one prompt's latest 50 runs. Omit limit for every row.
 */
export const aiPageResultsSchema = aiResultsSchema
  .omit({ cursor: true })
  .extend({ limit: z.number().int().min(1).optional() });
export const aiSourcesSchema = aiResultsSchema.extend({
  groupBy: z.enum(["url", "domain"]).default("url"),
  ownership: z.enum(["all", "own", "competitor", "other"]).default("all"),
});
export const aiTrendSchema = aiProjectSchema.extend({
  engines: aiResultsSchema.shape.engines.describe(
    "Omit to summarize regular tracking. Select an engine to review one series.",
  ),
  days: z
    .union([z.literal(7), z.literal(28), z.literal(90)])
    .default(7)
    .describe(
      "Length of each period. Compares the latest N days with the N days before.",
    ),
});
export const aiAnswerSchema = aiProjectSchema.extend({
  evidence: z
    .enum(["search_results", "fan_out_queries"])
    .optional()
    .describe(
      "Read a separate page of ChatGPT web evidence. Keep this value when passing nextCursor.",
    ),
  cursor: z
    .string()
    .regex(/^\d{1,7}(?:\.[0-9a-f]{64})?$/)
    .optional()
    .describe(
      "Omit for the first page. Pass the returned nextCursor unchanged for the next page.",
    ),
  observationId: z.string().uuid(),
});
export const aiExportSchema = aiResultsSchema.extend({
  engines: aiResultsSchema.shape.engines.describe(
    "Omit or null to export regular engines and both OpenRouter API series together. The default JSON coverage describes regular observations. Use an engine list for a narrower export.",
  ),
  format: z.enum(["json", "csv"]).default("json"),
});

export type AiTrackerPatch = z.infer<typeof aiTrackerPatchSchema>;
export type SaveAiTrackerInput = z.infer<typeof saveAiTrackerSchema>;
export type EstimateAiCostInput = z.infer<typeof estimateAiCostSchema>;
export type SetAiScheduleInput = z.infer<typeof setAiScheduleSchema>;
export type RunAiCheckInput = z.infer<typeof runAiCheckSchema>;
export type AiResultsInput = z.infer<typeof aiResultsSchema>;
export type AiPageResultsInput = z.infer<typeof aiPageResultsSchema>;
export type AiSourcesInput = z.infer<typeof aiSourcesSchema>;
export type AiExportInput = z.infer<typeof aiExportSchema>;
export type AiTrendInput = z.infer<typeof aiTrendSchema>;
