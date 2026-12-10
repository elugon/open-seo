import { z } from "zod";
import { buildProjectMeta, type ToolContext } from "@/server/mcp/context";
import { mcpResponse } from "@/server/mcp/formatters";
import { optionalMetaOutputSchema } from "@/server/mcp/output-schemas";
import { requireMcpWorkspaceAdmin } from "@/server/mcp/project-access";
import { withMcpProjectAuth } from "@/server/mcp/project-auth";
import {
  geminiDiagnosticInput,
  geminiDiagnosticMcpResult,
} from "@/types/schemas/gemini-diagnostic";

type Args = z.infer<typeof geminiDiagnosticInput>;

const output = z.looseObject({
  requestId: z.uuidv7(),
  status: z.enum(["queued", "running", "complete", "failed", "missing"]),
  estimatedCostUsd: z.number().nonnegative().optional(),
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
  handler: async (args: Args, context: ToolContext) => {
    requireMcpWorkspaceAdmin(context.auth);
    return withMcpProjectAuth(async (input: Args, authorization) => {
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
  },
};
