import { AppError } from "@/server/lib/errors";
import { AiVisibilityRepository as repo } from "../repositories/AiVisibilityRepository";
import { quoteAiCheck } from "./aiVisibilityCost";
import { AiVisibilityError } from "./aiVisibilityErrors";
import { activeAiPrompts } from "./aiVisibilityConfiguration";
import type { BillingCustomerContext } from "@/server/billing/subscription";
import type { AiRun } from "@/shared/ai-visibility";
import type { SetAiScheduleInput } from "@/types/schemas/ai-visibility";
import {
  computeNextAiCheckAt,
  THREE_TIMES_MONTHLY,
} from "@/shared/ai-visibility-schedule";
import { requireConfiguration } from "./aiVisibilityMutation";
import { getTracker } from "./aiVisibilityState";
import { requireLegacyWebCost, startRun } from "./aiVisibilityRuns";
import { hasDataforseoAccess } from "@/server/lib/provider-access";

/**
 * Enables, reschedules or pauses tracking. A new three-times-monthly schedule
 * waits for the scheduler; other cadences can collect a baseline now.
 */
export async function setSchedule(
  input: SetAiScheduleInput,
  billing: BillingCustomerContext,
): Promise<{
  state: Awaited<ReturnType<typeof getTracker>>;
  run: AiRun | null;
}> {
  const config = await requireConfiguration(input.projectId);
  const { tracker } = config;
  if (!input.enabled) {
    await repo.updateTracker(tracker.id, { enabled: false });
    return { state: await getTracker(input), run: null };
  }
  if (!activeAiPrompts(config).length)
    throw new AiVisibilityError(
      "NO_ACTIVE_PROMPTS",
      "Add active prompts before enabling scheduled tracking.",
    );
  if (!(await hasDataforseoAccess()))
    throw new AiVisibilityError(
      "PROVIDER_NOT_CONFIGURED",
      "Configure DataForSEO before enabling collection. Setup remains available.",
    );
  if (tracker.followupsEnabled) {
    const quote = await quoteAiCheck(config);
    requireLegacyWebCost(tracker, quote.legacy.scheduled.costUsd);
  }
  const scheduleInterval = input.scheduleInterval ?? tracker.scheduleInterval;
  // When moving an existing tracker to fixed calendar days, keep its UTC time.
  const previous = tracker.nextCheckAt ? new Date(tracker.nextCheckAt) : null;
  const time =
    input.scheduleTime ??
    (scheduleInterval === THREE_TIMES_MONTHLY && previous
      ? { hour: previous.getUTCHours(), minute: previous.getUTCMinutes() }
      : undefined);
  // A fixed-calendar tracker skips slots that became due while paused.
  const missedWhilePaused =
    scheduleInterval === THREE_TIMES_MONTHLY &&
    !tracker.enabled &&
    previous !== null &&
    previous.getTime() <= Date.now();
  const nextCheckAt =
    input.scheduleTime ||
    scheduleInterval !== tracker.scheduleInterval ||
    !tracker.nextCheckAt ||
    missedWhilePaused
      ? computeNextAiCheckAt(scheduleInterval, null, time)
      : tracker.nextCheckAt;
  await repo.updateTracker(tracker.id, {
    enabled: true,
    scheduleInterval,
    nextCheckAt,
    lastSkipReason: null,
  });
  let run: AiRun | null = null;
  if (
    scheduleInterval !== THREE_TIMES_MONTHLY &&
    !(await repo.getLatestScheduledRun(input.projectId))
  ) {
    try {
      run = await startRun(config, "baseline", billing);
    } catch (error) {
      // The scheduled price was approved above. The more expensive live
      // baseline can still be skipped, with its reason stored on the tracker.
      const runInProgress =
        error instanceof AiVisibilityError &&
        error.reason === "RUN_IN_PROGRESS";
      const noCredits =
        error instanceof AppError && error.code === "INSUFFICIENT_CREDITS";
      const baselineOverCap =
        tracker.followupsEnabled &&
        error instanceof AiVisibilityError &&
        error.reason === "COST_LIMIT_EXCEEDED";
      if (!runInProgress && !noCredits && !baselineOverCap) throw error;
    }
  }
  return { state: await getTracker(input), run };
}
