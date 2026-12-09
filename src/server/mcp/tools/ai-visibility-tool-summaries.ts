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
  if (!run.geminiApi) return followup;
  const { completed, expected, verifiedExplanations } = run.geminiApi;
  const usage = run.usage?.find((row) => row.provider === "openrouter");
  const charge = usage?.confirmedChargeUsd;
  return (
    followup +
    ` Gemini API: ${completed}/${expected} initial answers, ${verifiedExplanations} verified explanations.` +
    (usage?.estimatedUsd
      ? ` OpenRouter estimate: $${usage.estimatedUsd.toFixed(6)}.`
      : "") +
    (usage == null
      ? ""
      : charge == null
        ? " OpenRouter charge is not confirmed."
        : ` OpenRouter confirmed charge: $${charge.toFixed(6)}.`)
  );
}

export function recoveryFor(error: AiVisibilityError, tool: string) {
  if (error.runId)
    return `Read get_ai_visibility_run for run ${error.runId}. Do not start another check to poll it.`;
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
