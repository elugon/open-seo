import { AiVisibilityError } from "./aiVisibilityErrors";
import { AiVisibilityRepository as repo } from "../repositories/AiVisibilityRepository";
import { sameCollectionConfiguration } from "../repositories/aiVisibilityConfigurationRepository";
import type { SaveAiTrackerInput } from "@/types/schemas/ai-visibility";
import { projectPatch } from "./aiVisibilityMutation";
import {
  geminiApiApprovalRequired,
  quoteAiCheck,
  requireGeminiApiQuote,
} from "./aiVisibilityCost";
import { getTracker } from "./aiVisibilityState";

/** Creates or edits tracking. A new tracker starts weekly, first check a week out. */
export async function saveTracker(input: SaveAiTrackerInput) {
  const { projectId, ...patch } = input;
  if (patch.followupsEnabled)
    throw new AiVisibilityError(
      "PROVIDER_NOT_CONFIGURED",
      "Web conversation providers were retired. Web tracking uses DataForSEO.",
    );
  let current = await repo.getConfiguration(projectId);
  for (let attempt = 0; attempt < 3; attempt++) {
    const { rows, created, updated, skipped } = await projectPatch(
      projectId,
      patch,
      current,
    );
    const approvalEngines = (["gemini_api", "openai_api"] as const).filter(
      (engine) => geminiApiApprovalRequired(current, rows, engine),
    );
    if (approvalEngines.length) {
      const quote = await quoteAiCheck(rows);
      const latest = await repo.getConfiguration(projectId);
      if (!sameCollectionConfiguration(current, latest)) {
        current = latest;
        continue;
      }
      for (const engine of approvalEngines) {
        const cap =
          engine === "gemini_api"
            ? rows.tracker.geminiApiMaxCostMicros
            : rows.tracker.openaiApiMaxCostMicros;
        requireGeminiApiQuote(quote, cap, engine);
      }
    }
    await repo.saveConfiguration(rows, current);
    return {
      state: await getTracker({ projectId }),
      created,
      updated,
      skipped,
    };
  }
  throw new AiVisibilityError(
    "CONFLICT",
    "Tracking changed while pricing the update. Read the tracker and retry.",
  );
}
