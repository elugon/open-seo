import { quoteAiCheck, requireOpenAiQuote } from "./aiVisibilityCost";
import {
  followupQuestion,
  followupVersion,
} from "./aiVisibilityFollowupConfig";
import { expireAiConversations } from "./aiVisibilityConversations";
import { getRunConversationCosts } from "./aiVisibilityConversationReads";
import { aiEngineIsDiagnosticApi, usdMicros } from "@/shared/ai-visibility";
import type { aiFollowups, aiObservations } from "@/db/schema";
import { env } from "cloudflare:workers";
import {
  AiVisibilityRepository as repo,
  type ConfigurationRows,
  type RunRow,
} from "../repositories/AiVisibilityRepository";
import { AI_ANSWER_FAILURES, AiVisibilityError } from "./aiVisibilityErrors";
import { sameCollectionConfiguration } from "../repositories/aiVisibilityConfigurationRepository";
import { aiExperimentRevision, aiScope } from "./aiVisibilityConfiguration";
import {
  getOrCreateOrganizationCustomer,
  getUsageCreditsRemaining,
  type BillingCustomerContext,
} from "@/server/billing/subscription";
import { AppError } from "@/server/lib/errors";
import { sendCreditsExhaustedEvent } from "@/server/email/onboarding-drip";
import { ownBrandName, type AiRun } from "@/shared/ai-visibility";
import type { RunAiCheckInput } from "@/types/schemas/ai-visibility";
import { requireConfiguration } from "./aiVisibilityMutation";
import { aiPromptIsBranded } from "./aiVisibilityMatching";
import { aiRunView } from "./aiVisibilityResultSet";
import {
  isWorkflowActive,
  readWorkflowStatus,
  startWorkflow,
  STUCK_RUN_AFTER_MS,
  terminateStuckWorkflow,
} from "@/server/lib/startWorkflow";

const STARTUP_GRACE_MS = 60_000;

/**
 * Why an active run's workflow is no longer collecting it, or null while it
 * is. The workflow instance id is the run id, like rank checks. A run active
 * for too long is stuck, even if its workflow still reports running.
 */
async function staleRunReason(run: RunRow): Promise<string | null> {
  if (run.status !== "queued" && run.status !== "running") return null;
  const status = await readWorkflowStatus(env.AI_VISIBILITY_WORKFLOW, run.id);
  const ageMs = Date.now() - Date.parse(run.createdAt);
  // A failed lookup says nothing about the workflow: treat it as still active.
  if (status === null || (status !== "missing" && isWorkflowActive(status))) {
    if (ageMs < STUCK_RUN_AFTER_MS) return null;
    console.warn(`[ai-visibility] ${run.id} workflow stuck`);
    return AI_ANSWER_FAILURES.stopped;
  }
  if (ageMs < STARTUP_GRACE_MS) return null;
  if (status === "missing") return AI_ANSWER_FAILURES.stoppedBeforeStart;
  console.warn(`[ai-visibility] ${run.id} workflow stopped (${status.status})`);
  return AI_ANSWER_FAILURES.stopped;
}

/** Fails a run and its unfinished answers. Safe on a finished run. */
export async function failAiRun(runId: string, error: string) {
  const run = await repo.getRunInternal(runId);
  if (!run || (run.status !== "queued" && run.status !== "running")) return;
  await repo.failPendingObservations(runId, error);
  await expireAiConversations(runId);
  await repo.updateActiveRun(runId, {
    status: "failed",
    completedAt: new Date().toISOString(),
  });
}

/** Fails an active run whose workflow has stopped, so it never blocks the tracker. */
export async function reconcileAiRun(run: RunRow): Promise<RunRow> {
  const reason = await staleRunReason(run);
  if (!reason) return run;
  // A stuck instance may still be running: stop it so it posts no more calls.
  await terminateStuckWorkflow(env.AI_VISIBILITY_WORKFLOW, run.id);
  await failAiRun(run.id, reason);
  return (await repo.getRunInternal(run.id)) ?? run;
}

/** Keeps DataForSEO collection within the retired web tracking approval. */
export function requireLegacyWebCost(
  tracker: ConfigurationRows["tracker"],
  costUsd: number,
) {
  if (
    tracker.followupsEnabled &&
    (tracker.followupsMaxCostMicros === null ||
      usdMicros(costUsd) > tracker.followupsMaxCostMicros)
  )
    throw new AiVisibilityError(
      "COST_LIMIT_EXCEEDED",
      "Review the new DataForSEO estimate and turn off retired web conversations before scheduling this tracker.",
    );
}

export async function startRun(
  config: ConfigurationRows,
  trigger: RunRow["trigger"],
  billing: BillingCustomerContext,
  selection?: RunAiCheckInput,
): Promise<AiRun> {
  const { tracker } = config;
  const project = await repo.getProject(config.tracker.projectId);
  if (
    !project?.domain ||
    project.archivedAt ||
    project.organizationId !== billing.organizationId
  )
    throw new AiVisibilityError(
      "PROJECT_NOT_FOUND",
      "The selected project is not available for collection.",
    );
  if ((trigger === "manual") !== !!selection)
    throw new AiVisibilityError(
      "INVALID_PROMPT_SELECTION",
      "Only a manual check can specify a selection and must include a spending limit.",
    );
  const scope = aiScope(config, selection?.promptIds, selection?.experiment);
  if (!scope.prompts.length || !scope.engines.length)
    throw new AiVisibilityError(
      "NO_ACTIVE_PROMPTS",
      "Add or unpause prompts before starting a check.",
    );
  const revision = selection?.experiment
    ? await aiExperimentRevision(config, scope, project)
    : undefined;
  if (selection?.experimentRevision !== revision)
    throw new AiVisibilityError(
      "CONFLICT",
      "The manual experiment estimate is missing or its scope changed. Estimate again and confirm the current selection.",
    );
  const quote = await quoteAiCheck(config, scope);
  const api = quote.openaiApi
    ? requireOpenAiQuote(quote.openaiApi, tracker.openaiApiMaxCostMicros)
    : null;
  const cost = trigger === "scheduled" ? quote.scheduled : quote.manual;
  if (selection) {
    if (usdMicros(cost.costUsd) > usdMicros(selection.maxCostUsd))
      throw new AiVisibilityError(
        "COST_LIMIT_EXCEEDED",
        "This check exceeds the approved maximum. Review the current estimate before collecting.",
      );
  } else {
    try {
      requireLegacyWebCost(tracker, cost.costUsd);
    } catch (error) {
      if (error instanceof AiVisibilityError)
        await repo.updateTracker(tracker.id, { lastSkipReason: error.reason });
      throw error;
    }
  }
  if (!quote.dataforseoReady)
    throw new AiVisibilityError(
      "PROVIDER_NOT_CONFIGURED",
      "An operator must configure DATAFORSEO_API_KEY before collection. Your saved tracker remains available.",
    );
  // Hosted checks need credits for every answer before they start, like rank
  // checks. The tracker says why no check ran, whichever path started it.
  if (quote.hosted) {
    const required = cost.costCredits;
    // getOrCreate: an org's first check can come before its Autumn customer.
    const { id } = await getOrCreateOrganizationCustomer(billing);
    const credits = await getUsageCreditsRemaining(id);
    // Clamp at 0: research setup can overdraw monthly credits, and top-up
    // credits still pay for the check.
    const available =
      Math.max(credits.monthlyRemaining, 0) +
      Math.max(credits.topupRemaining, 0);
    if (available < required) {
      await repo.updateTracker(config.tracker.id, {
        lastSkipReason: "INSUFFICIENT_CREDITS",
      });
      await sendCreditsExhaustedEvent(billing);
      throw new AppError(
        "INSUFFICIENT_CREDITS",
        "Not enough credits for this AI visibility check.",
      );
    }
  }
  const own = { name: ownBrandName(project), domain: project.domain };
  // Two attempts: once normally, once after failing a stale blocker.
  for (let attempt = 0; attempt < 2; attempt++) {
    if (
      api &&
      !sameCollectionConfiguration(
        config,
        await repo.getConfiguration(project.id),
      )
    )
      throw new AiVisibilityError(
        "CONFLICT",
        "Tracking changed while pricing the experiment. Review the current selection and estimate again.",
      );
    const id = crypto.randomUUID();
    const followups: (typeof aiFollowups.$inferInsert)[] = [];
    const observations: (typeof aiObservations.$inferInsert)[] = [];
    for (const prompt of scope.prompts) {
      for (const engine of scope.engines) {
        const observationId = crypto.randomUUID();
        const branded = aiPromptIsBranded(prompt.text, own);
        if (
          aiEngineIsDiagnosticApi(engine) &&
          (engine !== "openai_api" || !api)
        )
          throw new AiVisibilityError(
            "PROVIDER_NOT_CONFIGURED",
            "An approved OpenAI API estimate is required for this experiment.",
          );
        if (engine === "openai_api" && api) {
          followups.push({
            observationId,
            prompt: followupQuestion(tracker.languageCode, own),
            version: followupVersion,
            brandName: own.name,
            brandDomain: own.domain,
            priceMicros: api.pairMicros,
            openaiApiPricingJson: JSON.stringify(api.pricing),
          });
        }
        observations.push({
          id: observationId,
          runId: id,
          promptId: prompt.id,
          engine,
          branded,
          methodology: aiEngineIsDiagnosticApi(engine) ? "openrouter" : null,
        });
      }
    }
    try {
      await repo.createRun(
        {
          id,
          trackerId: config.tracker.id,
          projectId: project.id,
          trigger,
          locationCode: config.tracker.locationCode,
          languageCode: config.tracker.languageCode,
          createdAt: new Date().toISOString(),
        },
        observations,
        ...(followups.length ? ([followups] as const) : []),
      );
    } catch (error) {
      // The one-active-run index rejected the insert, or it truly failed.
      const blocker = await repo.getActiveRun(config.tracker.id);
      if (!blocker) throw error;
      if (attempt === 0 && (await reconcileAiRun(blocker)).status === "failed")
        continue;
      throw new AiVisibilityError(
        "RUN_IN_PROGRESS",
        "A check is already collecting answers. Read that run instead of starting another; this check was not started or charged.",
        blocker.id,
      );
    }
    // A check is now running, so whatever stopped the last one is over.
    await repo.updateTracker(config.tracker.id, { lastSkipReason: null });
    try {
      await startWorkflow(
        env.AI_VISIBILITY_WORKFLOW,
        {
          id,
          // Only the billing fields: the request context is not serializable.
          params: {
            runId: id,
            customer: {
              organizationId: billing.organizationId,
              userId: billing.userId,
              userEmail: billing.userEmail,
              projectId: project.id,
            },
          },
        },
        "AI visibility check",
      );
    } catch (error) {
      await failAiRun(id, AI_ANSWER_FAILURES.notStarted);
      throw error;
    }
    return getRun({ projectId: project.id, runId: id });
  }
  throw new AiVisibilityError(
    "RUN_IN_PROGRESS",
    "A check is already collecting answers. Try again shortly.",
  );
}

export async function runCheck(
  input: RunAiCheckInput,
  billing: BillingCustomerContext,
): Promise<AiRun> {
  const config = await requireConfiguration(input.projectId);
  return startRun(config, "manual", billing, input);
}

export async function getRun(input: {
  projectId: string;
  runId: string;
}): Promise<AiRun> {
  const found = await repo.getRun(input.projectId, input.runId);
  if (!found)
    throw new AiVisibilityError(
      "RUN_NOT_FOUND",
      "This run is not available in the selected project.",
    );
  const run = await reconcileAiRun(found);
  const [observations, details] = await Promise.all([
    repo.getObservationStatuses([run.id]),
    getRunConversationCosts(run.id),
  ]);
  return { ...aiRunView(run, observations), ...details };
}
