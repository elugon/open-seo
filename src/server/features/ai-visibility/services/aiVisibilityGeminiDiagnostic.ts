import { env } from "cloudflare:workers";
import type { z } from "zod";
import { ownBrandName, usdMicros } from "@/shared/ai-visibility";
import {
  isWorkflowActive,
  readWorkflowStatus,
  type WorkflowStatus,
} from "@/server/lib/startWorkflow";
import {
  geminiDiagnosticResult,
  type geminiDiagnosticInput,
} from "@/types/schemas/gemini-diagnostic";
import { getGeminiApiPricing } from "../providers/geminiApiConversation";
import { activeAiPrompts } from "./aiVisibilityConfiguration";
import { AiVisibilityError } from "./aiVisibilityErrors";
import { followupQuestion } from "./aiVisibilityFollowupConfig";
import { getGeminiApiAccess } from "./aiVisibilityGeminiApiConfig";
import { requireConfiguration } from "./aiVisibilityMutation";

// A fresh ID can start a purchase only while it is younger than the minimum
// result retention. Replaying a request after its instance expires cannot buy it again.
const START_WINDOW_MS = 15 * 60_000;

function diagnosticStatus(requestId: string, workflow: WorkflowStatus) {
  if (isWorkflowActive(workflow))
    return { requestId, status: "running" as const };
  if (workflow.status === "complete") {
    const result = geminiDiagnosticResult.safeParse(workflow.output);
    if (result.success)
      return { requestId, status: "complete" as const, result: result.data };
  }
  return {
    requestId,
    status: "failed" as const,
    message:
      "The diagnostic stopped without a complete result. Check OpenRouter activity before starting another paid diagnostic.",
  };
}

export async function geminiDiagnostic(
  args: z.infer<typeof geminiDiagnosticInput>,
  project: { domain: string | null; name: string; brandName: string | null },
  organizationId: string,
) {
  const { requestId } = args;
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(
      JSON.stringify([organizationId, args.projectId, requestId.toLowerCase()]),
    ),
  );
  const id = `gemini-diagnostic-${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
  const workflow = env.AI_VISIBILITY_WORKFLOW;
  const status = await readWorkflowStatus(workflow, id);
  if (status === null)
    throw new AiVisibilityError(
      "DIAGNOSTIC_STATUS_UNKNOWN",
      "The diagnostic status is unknown. Read it again with the same request ID.",
    );
  if (status !== "missing") return diagnosticStatus(requestId, status);
  if (!args.start) return { requestId, status: "missing" as const };

  const issuedAt = Number.parseInt(
    requestId.replaceAll("-", "").slice(0, 12),
    16,
  );
  const age = Date.now() - issuedAt;
  if (age < -60_000 || age > START_WINDOW_MS)
    throw new AiVisibilityError(
      "DIAGNOSTIC_REQUEST_EXPIRED",
      "A new diagnostic requires a UUIDv7 generated in the last 15 minutes.",
    );
  const { promptId, maxCostUsd } = args.start;
  const config = await requireConfiguration(args.projectId);
  const prompt = activeAiPrompts(config).find((row) => row.id === promptId);
  if (!prompt || !project.domain)
    throw new AiVisibilityError(
      "DIAGNOSTIC_PROMPT_REQUIRED",
      "Select an active saved prompt in a project with a website.",
    );
  const { locationCode, languageCode } = config.tracker;
  const { access, reason } = await getGeminiApiAccess({
    locationCode,
    languageCode,
  });
  const price =
    access && (await getGeminiApiPricing(access, { nativeSearch: false }));
  if (!price)
    throw new AiVisibilityError(
      "PROVIDER_NOT_CONFIGURED",
      reason ?? "OpenRouter could not quote Gemini API without search.",
    );
  if (2 * usdMicros(price.pairMaxUsd) > usdMicros(maxCostUsd))
    throw new AiVisibilityError(
      "COST_LIMIT_EXCEEDED",
      "The estimate for both conversations exceeds the approved budget.",
    );
  try {
    await workflow.create({
      id,
      retention: { successRetention: "1 day", errorRetention: "1 day" },
      params: {
        geminiDiagnostic: {
          projectPrompt: prompt.text,
          projectFollowup: followupQuestion(languageCode, {
            name: ownBrandName(project),
            domain: project.domain,
          }),
          locationCode,
          languageCode,
          price,
          maxCostUsd,
        },
      },
    });
  } catch {
    const existing = await readWorkflowStatus(workflow, id);
    if (existing === null || existing === "missing")
      throw new AiVisibilityError(
        "DIAGNOSTIC_START_UNKNOWN",
        "The diagnostic could not be confirmed. Read its status using the same request ID before retrying.",
      );
    return diagnosticStatus(requestId, existing);
  }
  return {
    requestId,
    status: "queued" as const,
    estimatedCostUsd: (2 * usdMicros(price.pairMaxUsd)) / 1e6,
  };
}
