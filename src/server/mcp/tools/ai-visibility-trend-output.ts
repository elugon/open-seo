import { aiFollowupProviderSchema as followupProvider } from "@/types/schemas/ai-visibility";
import { z } from "zod";
import { aiEngineSchema as engine } from "@/types/schemas/ai-visibility";

const text = z.string();
const count = z.number().int().nonnegative();
const rate = z.number().min(0).max(100).nullable();
const trendCoverage = z.looseObject({
  runs: count,
  expected: count,
  answered: count,
  noAnswer: count,
  failed: count,
});
const trendPeriod = z.looseObject({
  start: text,
  end: text,
  coverage: trendCoverage,
});
const trendMetric = z.looseObject({
  current: rate,
  previous: rate,
  change: z.number().min(-100).max(100).nullable(),
  matchedCells: count,
  currentCells: count,
  previousCells: count,
});
export const aiTrendOutput = z.looseObject({
  days: count,
  availableApiEngines: z.array(z.enum(["openai_api", "gemini_api"])).optional(),
  methodologies: z
    .array(followupProvider.nullable())
    .optional()
    .describe(
      "Collection methods present in the trend. Null indicates ordinary tracking.",
    ),
  comparison: z.enum([
    "comparable",
    "incomplete",
    "scope_changed",
    "no_previous",
    "no_data",
  ]),
  current: trendPeriod,
  previous: trendPeriod,
  mentions: trendMetric,
  citations: trendMetric,
  engines: z.array(
    z.looseObject({ engine, mentions: trendMetric, citations: trendMetric }),
  ),
  runs: z.array(
    z.looseObject({
      runId: text,
      createdAt: text,
      mentionRate: rate,
      citationRate: rate,
      coverage: trendCoverage,
    }),
  ),
});
