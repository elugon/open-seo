import { z } from "zod";
import { buildProjectMeta, type ToolContext } from "@/server/mcp/context";
import { mcpResponse } from "@/server/mcp/formatters";
import { optionalMetaOutputSchema } from "@/server/mcp/output-schemas";
import { requireMcpWorkspaceAdmin } from "@/server/mcp/project-access";
import { withMcpProjectAuth } from "@/server/mcp/project-auth";
import {
  geminiDiagnosticInput,
  geminiDiagnosticMcpResult,
  openRouterDiagnosticInput,
} from "@/types/schemas/gemini-diagnostic";

type Args = z.infer<typeof geminiDiagnosticInput>;
type RouterArgs = z.infer<typeof openRouterDiagnosticInput>;

const output = z.looseObject({
  requestId: z.uuidv7(),
  status: z.enum([
    "queued",
    "running",
    "complete",
    "failed",
    "missing",
    "quoted",
  ]),
  estimatedCostUsd: z.number().nonnegative().optional(),
  projectSearchAllowanceUsd: z.number().nonnegative().optional(),
  projectContinuationLimits: z
    .looseObject({
      replayBytes: z.number().int().positive(),
      outputTokens: z.number().int().positive(),
    })
    .optional(),
  result: geminiDiagnosticMcpResult.optional(),
  message: z.string().optional(),
  ...optionalMetaOutputSchema,
});

export const geminiDiagnosticTool = {
  name: "gemini_api_diagnostic",
  config: {
    title: "Run or read a one-off Gemini API diagnostic",
    description:
      "Self-hosted workspace administrators can test two Gemini conversations through the configured OpenRouter connection: a synthetic control and one active Spanish project prompt. Search is disabled. Start only after approval of the total USD budget. Does not enable the pilot, modify the tracker, or collect web visibility. Pass a fresh UUIDv7 and start settings once. Poll with the same UUIDv7 and no start settings to read the per-turn identities, explanation and confirmed charges. Results are retained for one day.",
    inputSchema: geminiDiagnosticInput.shape,
    outputSchema: output,
    annotations: {
      readOnlyHint: false,
      openWorldHint: true,
      destructiveHint: false,
      idempotentHint: true,
    },
  },
  handler: (args: Args, context: ToolContext) =>
    handleDiagnostic(args, context),
};

async function handleDiagnostic(args: Args | RouterArgs, context: ToolContext) {
  requireMcpWorkspaceAdmin(context.auth);
  return withMcpProjectAuth(async (input: Args | RouterArgs, authorization) => {
    const { geminiDiagnostic } =
      await import("@/server/features/ai-visibility/services/aiVisibilityGeminiDiagnostic");
    const data = output.parse(
      await geminiDiagnostic(
        input,
        authorization.project,
        authorization.auth.organizationId,
      ),
    );
    return mcpResponse({
      text: JSON.stringify(data),
      structuredContent: data,
      meta: buildProjectMeta(
        authorization,
        input.projectId,
        `/p/${input.projectId}/ai-visibility`,
      ),
    });
  })(args, context);
}

export const openRouterDiagnosticTool = {
  name: "openrouter_api_diagnostic",
  config: {
    ...geminiDiagnosticTool.config,
    title: "Quote, run or read a one-off OpenRouter model diagnostic",
    description:
      "Self-hosted workspace administrators can test a pinned model on OpenRouter. The synthetic conversation runs without search. The saved Spanish project prompt requires native search with citations in its first turn only. Pass quotePromptId to get the estimate without sending model requests. Start once with a fresh UUIDv7 and the approved total USD budget. Poll with the same project, engine and UUIDv7 and omit start and quotePromptId. The diagnostic does not change the tracker or its visibility results. Results are retained for one day.",
    inputSchema: openRouterDiagnosticInput.shape,
  },
  handler: (args: RouterArgs, context: ToolContext) =>
    handleDiagnostic(args, context),
};
