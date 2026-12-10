import { z } from "zod";
import { aiProjectSchema } from "./ai-visibility";

export const geminiDiagnosticInput = aiProjectSchema.extend({
  requestId: z
    .uuidv7()
    .describe(
      "A fresh UUIDv7 for a new diagnostic. Reuse it to check status or recover a lost response.",
    ),
  start: z
    .object({
      promptId: z
        .uuid()
        .describe("One active saved prompt in the selected project."),
      maxCostUsd: z
        .number()
        .positive()
        .max(0.25)
        .describe("Approved total in USD for both conversations, up to 0.25."),
    })
    .optional()
    .describe(
      "Pass only to start the paid diagnostic. Omit to read status and results without charge.",
    ),
});

export const openRouterDiagnosticInput = geminiDiagnosticInput.extend({
  engine: z.enum(["gemini_api", "openai_api"]),
  quotePromptId: z
    .uuid()
    .optional()
    .describe(
      "Quote both conversations for this saved prompt without sending requests. Omit start.",
    ),
});

const source = z.object({
  url: z.string(),
  title: z.string().nullable(),
  domain: z.string(),
  position: z.number().int().positive(),
});

const turn = z.object({
  model: z.string().nullable(),
  provider: z.string().nullable(),
  costUsd: z.number().nonnegative().nullable(),
  sources: z.array(source).optional(),
  nativeSearchUsed: z.boolean().optional(),
});

const diagnosticCase = z.object({
  kind: z.enum(["synthetic", "project"]),
  nativeSearchRequired: z.boolean().optional(),
  status: z.enum(["verified", "unverified", "failed", "skipped"]),
  reason: z.string().nullable(),
  prompt: z.string(),
  followupPrompt: z.string(),
  first: turn.extend({ text: z.string().nullable() }).nullable(),
  second: turn.nullable(),
  explanation: z.string().nullable(),
  canaryMatched: z.boolean().nullable(),
});

const mcpTurn = turn.loose().extend({
  sources: z.array(source.loose()).optional(),
});

export const geminiDiagnosticResult = z.object({
  mode: z.literal("native_search").optional(),
  estimatedCostUsd: z.number().nonnegative(),
  confirmedCostUsd: z.number().nonnegative(),
  costComplete: z.boolean(),
  cases: z.array(diagnosticCase),
});

// Persisted results are projected through the schema above before publishing.
// MCP clients must still accept additive output fields from newer servers.
export const geminiDiagnosticMcpResult = geminiDiagnosticResult.loose().extend({
  cases: z.array(
    diagnosticCase.loose().extend({
      first: mcpTurn.extend({ text: z.string().nullable() }).nullable(),
      second: mcpTurn.nullable(),
    }),
  ),
});
