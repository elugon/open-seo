import type { z } from "zod";
import type { AiVisibilityError } from "@/server/features/ai-visibility/services/aiVisibilityErrors";
import type { aiRunOutput } from "./ai-visibility-output-schemas";

export function runNextAction(run: z.infer<typeof aiRunOutput>) {
  if (run.status === "queued" || run.status === "running")
    return `Next read after ${run.pollAfterSeconds}s with get_ai_visibility_run; do not submit another check to poll.`;
  return `Collection has finished. Read get_ai_visibility_results for run ${run.id} to inspect answers and per-engine failures; no further polling is needed.`;
}

export function followupProgress(run: z.infer<typeof aiRunOutput>) {
  const turns = run.followups;
  const followup =
    turns && turns.expected > 0
      ? ` Follow-up turns: ${turns.completed}/${turns.expected} complete, ${turns.failed} failed, ${turns.unavailable} unavailable, ${turns.unconfirmed} unconfirmed, ${turns.pending} pending.`
      : "";
  const apis = [
    { engine: "gemini_api", label: "Gemini API", progress: run.geminiApi },
    { engine: "openai_api", label: "OpenAI API", progress: run.openaiApi },
  ];
  const web =
    run.web && apis.some(({ progress }) => progress)
      ? ` Web tracking: ${run.web.completed}/${run.web.expected} answers.`
      : "";
  const historicalSubtotals = (run.usage ?? [])
    .map(({ provider, confirmedChargeUsd, confirmedSubtotalUsd }) =>
      provider !== "openrouter" &&
      confirmedChargeUsd == null &&
      confirmedSubtotalUsd != null
        ? ` Confirmed subtotal for ${provider}: $${confirmedSubtotalUsd}. Provider total pending.`
        : "",
    )
    .join("");
  return (
    followup +
    web +
    historicalSubtotals +
    apis
      .map(({ engine, label, progress }) => {
        if (!progress) return "";
        const usage = run.usageByEngine?.find((row) => row.engine === engine);
        const legacy =
          engine === "gemini_api" && !run.usageByEngine
            ? run.usage?.find((row) => row.provider === "openrouter")
            : undefined;
        const estimate = usage?.estimatedUsd ?? legacy?.estimatedUsd;
        const charge = usage?.confirmedChargeUsd ?? legacy?.confirmedChargeUsd;
        const cost =
          !usage && !legacy
            ? ""
            : charge == null
              ? ` OpenRouter charge is not confirmed.${usage?.confirmedSubtotalUsd ? ` Confirmed subtotal: $${usage.confirmedSubtotalUsd}.` : ""}`
              : ` OpenRouter confirmed charge: $${charge}.`;
        return (
          ` ${label}: ${progress.completed}/${progress.expected} initial answers, ${progress.verifiedExplanations} verified explanations.` +
          (estimate ? ` OpenRouter estimate: $${estimate.toFixed(6)}.` : "") +
          cost
        );
      })
      .join("")
  );
}

export function recoveryFor(error: AiVisibilityError, tool: string) {
  if (error.runId)
    return `Read get_ai_visibility_run for run ${error.runId}. Do not start another check to poll it.`;
  if (error.reason === "OPENAI_API_COST_LIMIT_EXCEEDED")
    return "Call estimate_ai_visibility_cost and review data.openaiApi.estimatedUsd. After approval, save the new openaiApiMaxCostUsd with save_ai_visibility_tracker.";
  if (error.reason === "GEMINI_API_COST_LIMIT_EXCEEDED")
    return "Call estimate_ai_visibility_cost and review data.geminiApi.estimatedUsd. After approval, save the new geminiApiMaxCostUsd with save_ai_visibility_tracker.";
  if (error.reason === "COST_LIMIT_EXCEEDED")
    return tool === "run_ai_visibility_check"
      ? "Call estimate_ai_visibility_cost for the current price, then retry with its runNowCostUsd as maxCostUsd."
      : "Call estimate_ai_visibility_cost for the proposed tracking settings. After the user approves costUsd, save followupsMaxCostUsd with save_ai_visibility_tracker, then retry the schedule change if needed.";
  if (error.reason === "ANSWER_CURSOR_STALE")
    return "Restart get_ai_visibility_answer for the same observation without cursor.";
  if (error.reason === "ANSWER_PAGE_TOO_LARGE")
    return "Use export_ai_visibility_data with the observation's run ID for the complete evidence.";
  return "Read get_ai_visibility_tracker and resolve the reported issue before retrying.";
}
