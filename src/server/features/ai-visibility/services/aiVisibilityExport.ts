import { env } from "cloudflare:workers";
import { z } from "zod";
import { resolveUserContextFromHeaders } from "@/middleware/ensure-user/resolve";
import { ProjectAccessService } from "@/server/features/projects/services/ProjectAccessService";
import { aiBrandLabel } from "@/shared/ai-visibility";
import type { AiExportInput } from "@/types/schemas/ai-visibility";
import { loadAiFullAnswers } from "./aiVisibilityResults";
import { AiVisibilityError } from "./aiVisibilityErrors";

function csvCell(value: string | number | boolean | null | undefined) {
  let text = value == null ? "" : String(value);
  if (/^[\s]*[=+@-]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

/** `baseUrl` is the app's public origin; the link must work outside the app. */
export async function exportAiData(input: AiExportInput, baseUrl: string) {
  if (input.includeHistory)
    throw new AiVisibilityError(
      "EXPORT_SCOPE",
      "Choose one run to export. Prompt history can be inspected separately.",
    );
  const { result, answers } = await loadAiFullAnswers(input);
  if (!result.runId)
    throw new AiVisibilityError(
      "NO_RESULTS",
      "There is no baseline or scheduled run to export. Select a manual run explicitly if that is the evidence you want.",
    );
  const usageByProvider = new Map(
    result.run?.usage?.map((row) => [row.provider, row]),
  );
  const openRouterUsage = usageByProvider.get("openrouter");
  const body =
    input.format === "json"
      ? JSON.stringify(
          {
            exportedAt: new Date().toISOString(),
            projectId: input.projectId,
            run: result.run,
            coverage: result.coverage,
            answers,
          },
          null,
          2,
        )
      : [
          [
            "run_id",
            "observation_id",
            "prompt",
            "engine",
            "status",
            "collected_at",
            "brand_mentions",
            "citation_urls",
            "answer",
            "methodology",
            "followup_status",
            "followup_provider",
            "followup_prompt",
            "followup_collected_at",
            "followup_citation_urls",
            "followup_answer_markdown",
            "followup_error",
            "model_verification",
            "original_model",
            "original_model_provider",
            "followup_model",
            "followup_model_provider",
            "run_openrouter_estimated_usd",
            "run_openrouter_confirmed_charge_usd",
            "retrieved_pages",
            "derived_queries",
            "initial_turn_charge_status",
            "initial_turn_charge_usd",
            "initial_turn_native_search_used",
            "initial_turn_observed_search_country",
            "followup_turn_charge_status",
            "followup_turn_charge_usd",
            "run_legacy_provider_estimated_usd",
            "run_legacy_provider_equivalent_usd",
            "run_legacy_provider_confirmed_charge_usd",
            "run_legacy_provider_unknown_operations",
            "run_legacy_provider_confirmed_subtotal_usd",
            "initial_consulted_pages",
            "followup_consulted_pages",
          ]
            .map(csvCell)
            .join(","),
          ...answers.map((a) => {
            const { followup } = a;
            const provider = followup?.provider;
            const legacyUsage =
              provider && provider !== "openrouter"
                ? usageByProvider.get(provider)
                : undefined;
            const identity = followup?.modelVerification;
            const initialTurn = followup?.turns?.find(({ step }) => step === 1);
            const followupTurn = followup?.turns?.find(
              ({ step }) => step === 2,
            );
            return [
              a.observation.runId,
              a.observation.id,
              a.observation.prompt,
              a.observation.engine,
              a.observation.status,
              a.observation.collectedAt,
              a.observation.brands
                .filter((b) => b.mentioned)
                .map((b) => aiBrandLabel(b))
                .join("; "),
              a.sources.map((s) => s.url).join("; "),
              a.answerText,
              a.observation.methodology,
              followup?.status,
              provider,
              followup?.prompt,
              followup?.collectedAt,
              followup?.sources.map((s) => s.url).join("; "),
              followup?.answerMarkdown,
              followup?.error,
              identity?.status,
              identity?.originalModel,
              identity?.originalProvider,
              identity?.followupModel,
              identity?.followupProvider,
              openRouterUsage?.estimatedUsd,
              openRouterUsage?.confirmedChargeUsd,
              a.webEvidence && JSON.stringify(a.webEvidence.search_results),
              a.webEvidence && JSON.stringify(a.webEvidence.fan_out_queries),
              initialTurn?.status,
              initialTurn?.chargeUsd,
              initialTurn?.nativeSearchUsed,
              initialTurn?.observedSearchCountry,
              followupTurn?.status,
              followupTurn?.chargeUsd,
              legacyUsage?.estimatedUsd,
              legacyUsage?.equivalentUsd,
              legacyUsage?.confirmedChargeUsd,
              legacyUsage?.unknownOperations,
              legacyUsage?.confirmedSubtotalUsd,
              a.consultedSources && JSON.stringify(a.consultedSources),
              followup?.consultedSources &&
                JSON.stringify(followup.consultedSources),
            ]
              .map(csvCell)
              .join(",");
          }),
        ].join("\r\n");
  const id = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + 3600_000).toISOString();
  await env.R2.put(`ai-visibility/${input.projectId}/exports/${id}`, body, {
    httpMetadata: {
      contentType: input.format === "json" ? "application/json" : "text/csv",
    },
    customMetadata: { expiresAt, format: input.format },
  });
  const url = new URL("/api/ai-visibility/download", baseUrl);
  url.searchParams.set("projectId", input.projectId);
  url.searchParams.set("exportId", id);
  return {
    url: url.toString(),
    expiresAt,
    format: input.format,
  };
}

export async function handleAiVisibilityDownload(
  request: Request,
): Promise<Response> {
  const url = new URL(request.url);
  if (request.method !== "GET")
    return new Response("Method not allowed", { status: 405 });
  const projectId = z
    .string()
    .uuid()
    .safeParse(url.searchParams.get("projectId"));
  if (!projectId.success) return new Response("Not found", { status: 404 });
  let auth;
  try {
    auth = await resolveUserContextFromHeaders(request.headers);
  } catch {
    return new Response("Unauthorized", { status: 401 });
  }
  const project = await ProjectAccessService.getProject(
    auth,
    projectId.data,
    "read",
  );
  if (!project) return new Response("Not found", { status: 404 });
  const id = z.string().uuid().safeParse(url.searchParams.get("exportId"));
  if (!id.success) return new Response("Not found", { status: 404 });
  const object = await env.R2.get(
    `ai-visibility/${projectId.data}/exports/${id.data}`,
  );
  if (!object) return new Response("Not found", { status: 404 });
  if (
    !object.customMetadata?.expiresAt ||
    object.customMetadata.expiresAt < new Date().toISOString()
  )
    return new Response("Export expired", { status: 410 });
  const format = object.customMetadata.format === "csv" ? "csv" : "json";
  return new Response(object.body, {
    headers: {
      "Content-Type":
        format === "csv" ? "text/csv; charset=utf-8" : "application/json",
      "Content-Disposition": `attachment; filename="ai-visibility.${format}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
