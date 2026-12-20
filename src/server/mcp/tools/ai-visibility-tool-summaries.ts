import type { z } from "zod";
import type { AiVisibilityError } from "@/server/features/ai-visibility/services/aiVisibilityErrors";
import type {
  aiRunOutput,
  aiTrackerOutput,
} from "./ai-visibility-output-schemas";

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
    return tool === "get_ai_visibility_results"
      ? "Restart get_ai_visibility_results for the same run and filters with includeAnswers=true and no cursor."
      : "Restart get_ai_visibility_answer for the same observation without cursor.";
  if (error.reason === "ANSWER_PAGE_TOO_LARGE")
    return "Use export_ai_visibility_data with the observation's run ID for the complete evidence.";
  return "Read get_ai_visibility_tracker and resolve the reported issue before retrying.";
}

/** What the agent should do next, from the tracker state it just read. */
export function trackerNextStep(
  d: z.infer<typeof aiTrackerOutput>,
  beforeRunId: string | null | undefined,
): string {
  if (beforeRunId && !d.recentRuns.length) return " No earlier runs.";
  if (d.brands.length === 0)
    return " This project has no website yet, so tracking can't start: set it with save_project_website_setup or in the project's settings.";
  if (!d.configured)
    return " To set it up, draft prompts with research_ai_visibility_prompts or generate_ai_visibility_prompts, then call save_ai_visibility_tracker. A new tracker starts weekly paid checks; estimate_ai_visibility_cost prices them.";
  const [latest] = d.recentRuns;
  if (latest?.status === "queued" || latest?.status === "running")
    return ` Run ${latest.id} is collecting answers; follow it with get_ai_visibility_run.`;
  if (d.tracker?.lastSkipReason)
    return d.tracker.lastSkipReason === "INSUFFICIENT_CREDITS"
      ? " The last check was skipped because the account ran out of credits."
      : ` The last check reported: ${d.tracker.lastSkipReason}`;
  if (!latest)
    return ` No answers yet${d.tracker?.enabled && d.tracker.nextCheckAt ? `; the first scheduled check runs at ${d.tracker.nextCheckAt}` : ""}. To get answers now, call run_ai_visibility_check with the runNowCostUsd from estimate_ai_visibility_cost.`;
  if (d.recentRuns.every((run) => run.trigger === "manual"))
    return ` Only manual checks appear on this page, and get_ai_visibility_results skips them by default: pass runId ${latest.id}.`;
  return "";
}
export function resultScopeNotice(branded: string): string {
  if (branded === "neutral")
    return "Scope: neutral prompts only. Branded diagnostics are excluded; these are not whole-run totals.";
  if (branded === "branded")
    return "Scope: branded diagnostics only. Neutral discovery prompts are excluded.";
  return "Scope: neutral and branded prompts.";
}
