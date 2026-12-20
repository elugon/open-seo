import { aiFollowupProviderSchema as followupProvider } from "@/types/schemas/ai-visibility";
import { z } from "zod";
import {
  aiEngineSchema as engine,
  aiScheduleIntervalSchema,
} from "@/types/schemas/ai-visibility";
import { optionalMetaOutputSchema } from "@/server/mcp/output-schemas";
export { aiTrendOutput } from "./ai-visibility-trend-output";

const text = z.string();
const nullableText = text.nullable();
const count = z.number().int().nonnegative();
const money = z.number().nonnegative();
const flag = z.boolean();
const followupStatus = z.enum([
  "pending",
  "completed",
  "failed",
  "unavailable",
  "reconciliation_required",
]);
const coverage = z.looseObject({
  expected: count,
  completed: count,
  failed: count,
  pending: count,
});
const apiProgress = coverage.extend({ verifiedExplanations: count }).optional();
const turnStep = z.union([z.literal(1), z.literal(2)]);
const apiUsage = z.looseObject({
  confirmedSubtotalUsd: money,
  confirmedChargeUsd: money.nullable(),
  unknownOperations: count,
  confirmedUnits: money,
});
const apiAvailability = z
  .looseObject({ available: flag, reason: nullableText })
  .optional();
export const aiRunOutput = z.looseObject({
  id: text,
  status: z.enum(["queued", "running", "completed", "partial", "failed"]),
  trigger: z.enum(["baseline", "scheduled", "manual"]),
  ...coverage.shape,
  createdAt: text,
  completedAt: nullableText,
  pollAfterSeconds: count,
  followups: coverage
    .extend({ unavailable: count, unconfirmed: count })
    .optional(),
  geminiApi: apiProgress,
  openaiApi: apiProgress,
  web: coverage.optional(),
  usageByEngine: z
    .array(
      apiUsage.extend({
        engine,
        provider: z.literal("openrouter"),
        estimatedUsd: money,
        turns: z.array(apiUsage.extend({ step: turnStep })),
      }),
    )
    .optional(),
  usage: z
    .array(
      z.looseObject({
        provider: text,
        unit: text,
        estimatedUnits: money,
        estimatedUsd: money.optional(),
        confirmedUnits: money,
        unknownOperations: count,
        equivalentUsd: money.nullable(),
        confirmedSubtotalUsd: money.nullable().optional(),
        confirmedChargeUsd: money.nullable(),
      }),
    )
    .optional(),
});
export const aiTrackerOutput = z.looseObject({
  configured: flag,
  providerConfigured: flag,
  tracker: z
    .looseObject({
      id: text,
      projectId: text,
      enabled: flag,
      followupsEnabled: flag.optional(),
      followupsMaxCostUsd: money.nullable().optional(),
      geminiApiEnabled: flag.optional(),
      geminiApiMaxCostUsd: money.nullable().optional(),
      openaiApiEnabled: flag.optional(),
      openaiApiMaxCostUsd: money.nullable().optional(),
      locationCode: count,
      languageCode: text,
      scheduleInterval: aiScheduleIntervalSchema,
      nextCheckAt: nullableText,
      lastSkipReason: nullableText,
      createdAt: text,
    })
    .nullable(),
  topics: z.array(text),
  prompts: z.array(
    z.looseObject({
      id: text,
      text,
      topic: text,
      paused: flag,
      archived: flag,
      branded: flag,
      hasResults: flag,
    }),
  ),
  brands: z.array(z.looseObject({ name: text, domain: text, own: flag })),
  engines: z.array(engine),
  capabilities: z.array(
    z.looseObject({
      engine,
      label: text,
      unsupportedLocationCodes: z.array(count),
      maxPromptLength: count,
      note: text,
      modelApi: flag,
    }),
  ),
  recentRuns: z.array(aiRunOutput),
  geminiApiAvailability: apiAvailability,
  openaiApiAvailability: apiAvailability,
  followupAvailability: z
    .array(
      z.looseObject({
        engine,
        available: flag,
        reason: nullableText,
      }),
    )
    .optional(),
});
const apiEstimate = z
  .looseObject({
    ready: flag,
    reason: nullableText,
    approvalRequired: flag.optional(),
    pairUsd: money.nullable(),
    searchUsd: money.nullable(),
    estimatedUsd: money.nullable(),
    observations: count,
    legacyReady: flag,
    legacyScheduledUsd: money,
    legacyManualUsd: money,
  })
  .optional();
export const aiCostOutput = z.looseObject({
  promptCount: count,
  engineCount: count,
  observations: count,
  providerCostUsd: money,
  costUsd: money,
  costCredits: money,
  runNowCostUsd: money,
  runNowCostCredits: money,
  scheduleInterval: aiScheduleIntervalSchema,
  checksPerMonth: count,
  monthlyCostUsd: money,
  currency: z.literal("USD"),
  warnings: z.array(text),
  followupCount: count.optional(),
  followupsReady: flag.optional(),
  webReady: flag.optional(),
  geminiApi: apiEstimate,
  openaiApi: apiEstimate,
  providerBreakdown: z
    .array(
      z.looseObject({
        engine,
        provider: text,
        observations: count,
        followups: count,
        units: money,
        unit: text,
        scheduledUsd: money,
        manualUsd: money,
        searchUsd: money.optional(),
      }),
    )
    .optional(),
});
const observation = z.looseObject({
  id: text,
  runId: text,
  promptId: text,
  prompt: text,
  topic: text,
  branded: flag,
  engine,
  status: z.enum(["pending", "completed", "failed"]),
  methodology: followupProvider
    .nullable()
    .optional()
    .describe(
      "Initial-answer collection provider. Null indicates the legacy method.",
    ),
  followupStatus: followupStatus.optional(),
  brands: z.array(
    z.looseObject({
      name: text,
      domain: text,
      own: flag,
      mentioned: flag,
      cited: flag,
      firstMention: count.nullable(),
    }),
  ),
  answerStatus: z.enum(["answered", "no_answer"]).nullable(),
  citationCount: count,
  collectedAt: nullableText,
  error: nullableText,
});
export const aiResultsOutput = z.looseObject({
  runId: nullableText,
  run: aiRunOutput.nullable(),
  rows: z.array(observation),
  totalCount: count,
  nextCursor: nullableText,
  summaries: z.array(
    z.looseObject({
      name: text,
      domain: text,
      own: flag,
      answers: count,
      mentions: count,
      citations: count,
      positionTotal: count,
      positionCount: count,
    }),
  ),
  coverage: coverage.extend({ noAnswer: count }),
  appliedFilters: z.looseObject({
    topic: text.optional(),
    engines: z.array(engine).optional(),
    competitorGap: flag,
    branded: text,
  }),
  truncated: flag,
});
const sources = z.array(
  z.looseObject({
    url: text,
    domain: text,
    title: nullableText,
    position: count,
  }),
);
const evidenceItems = z
  .array(z.looseObject({ position: count, value: text, title: nullableText }))
  .optional();
const webEvidenceCollection = z.looseObject({
  status: z.enum(["not_collected", "absent", "provided"]),
  items: evidenceItems,
});
export const aiAnswerOutput = z.looseObject({
  evidencePage: z.enum(["search_results", "fan_out_queries"]).optional(),
  observation,
  answerText: nullableText,
  answerMarkdown: nullableText,
  sources,
  consultedSources: evidenceItems,
  webEvidence: z
    .looseObject({
      search_results: webEvidenceCollection,
      fan_out_queries: webEvidenceCollection,
    })
    .optional(),
  followupUnavailableReason: text.optional(),
  followup: z
    .looseObject({
      status: followupStatus,
      provider: followupProvider,
      prompt: text,
      answerMarkdown: nullableText,
      sources,
      consultedSources: evidenceItems,
      collectedAt: nullableText,
      error: nullableText,
      turns: z
        .array(
          z.looseObject({
            step: turnStep,
            chargeUsd: money.nullable(),
            nativeSearchUsed: flag.nullable(),
            observedSearchCountry: nullableText,
            status: z.enum(["pending", "confirmed", "unknown"]),
          }),
        )
        .optional(),
      modelVerification: z
        .looseObject({
          status: z.enum(["verified", "missing", "mismatch"]),
          originalModel: nullableText,
          originalProvider: nullableText,
          followupModel: nullableText,
          followupProvider: nullableText,
        })
        .optional(),
    })
    .optional(),
  nextCursor: nullableText.optional(),
  mentions: z.array(
    z.looseObject({
      domain: text,
      spans: z.array(z.looseObject({ start: count, end: count })),
    }),
  ),
  requestedLocationCode: count,
  requestedLanguageCode: text,
  truncated: flag,
});
export const aiSourcesOutput = z.looseObject({
  runId: nullableText,
  rows: z.array(
    z.looseObject({
      key: text,
      url: nullableText,
      domain: text,
      title: nullableText,
      ownership: z.enum(["own", "competitor", "other"]),
      answerCount: count,
      promptCount: count,
      promptIds: z.array(text),
      engines: z.array(z.looseObject({ engine, answerCount: count })),
      observationIds: z.array(text),
      truncated: flag,
    }),
  ),
  totalCount: count,
  nextCursor: nullableText,
  coverage: coverage.extend({ noAnswer: count }),
  appliedFilters: aiResultsOutput.shape.appliedFilters.extend({
    ownership: z.enum(["all", "own", "competitor", "other"]),
  }),
  groupBy: z.enum(["url", "domain"]),
  truncated: flag,
});
export const aiExportOutput = z.looseObject({
  url: text,
  expiresAt: text,
  format: z.enum(["json", "csv"]),
});

// A root object keeps MCP's output contract compatible with SDK clients while
// retaining a concrete schema for every successful payload and safe error.
export function aiToolOutput<T extends z.ZodType>(data: T) {
  return z
    .looseObject({
      status: z.enum(["success", "error"]),
      data: data.optional(),
      code: text.optional(),
      message: text.optional(),
      recovery: text.optional(),
      runId: text.optional(),
      ...optionalMetaOutputSchema,
    })
    .superRefine((value, ctx) => {
      if (value.status === "success" && value.data === undefined)
        ctx.addIssue({
          code: "custom",
          message: "Success requires data",
          path: ["data"],
        });
      if (
        value.status === "error" &&
        (!value.code || !value.message || !value.recovery)
      )
        ctx.addIssue({
          code: "custom",
          message: "Error requires code, message, and recovery",
        });
    });
}
export const aiPromptResearchOutput = z.looseObject({
  keyword: text,
  prompts: z.array(
    z.looseObject({
      text,
      variants: z
        .array(text)
        .describe("Near-duplicate prompts merged into this one."),
      sources: z.array(
        z.looseObject({
          domain: text,
          url: text,
          title: nullableText,
          own: flag,
        }),
      ),
      ownDomainCited: flag,
      brandMentioned: flag,
      tracked: flag,
    }),
  ),
});
