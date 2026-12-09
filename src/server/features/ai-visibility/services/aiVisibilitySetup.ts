import { AiVisibilityRepository as repo } from "../repositories/AiVisibilityRepository";
import type { SaveAiTrackerInput } from "@/types/schemas/ai-visibility";
import { projectPatch } from "./aiVisibilityMutation";
import {
  geminiApiApprovalRequired,
  quoteAiCheck,
  requireFollowupQuote,
  requireGeminiApiQuote,
} from "./aiVisibilityCost";
import { getTracker } from "./aiVisibilityState";

/** Creates or edits tracking. A new tracker starts weekly, first check a week out. */
export async function saveTracker(input: SaveAiTrackerInput) {
  const { projectId, ...patch } = input;
  const current = await repo.getConfiguration(projectId);
  const { rows, created, updated, skipped } = await projectPatch(
    projectId,
    patch,
    current,
  );
  const requiresGeminiApproval = geminiApiApprovalRequired(current, rows);
  if (rows.tracker.followupsEnabled || requiresGeminiApproval) {
    const quote = await quoteAiCheck(rows);
    if (rows.tracker.followupsEnabled)
      requireFollowupQuote(quote, rows.tracker.followupsMaxCostMicros);
    if (requiresGeminiApproval)
      requireGeminiApiQuote(quote, rows.tracker.geminiApiMaxCostMicros);
  }
  await repo.saveConfiguration(rows);
  return { state: await getTracker({ projectId }), created, updated, skipped };
}
