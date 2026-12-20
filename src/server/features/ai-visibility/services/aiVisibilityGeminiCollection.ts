import type { aiFollowups } from "@/db/schema";
import {
  usdMicros,
  type AiBrand,
  type DiagnosticApiEngine,
} from "@/shared/ai-visibility";
import {
  continueGeminiApiConversation,
  isExpectedGeminiApiIdentity,
  readGeminiApiPricingSnapshot,
  startGeminiApiConversation,
} from "../providers/geminiApiConversation";
import { getOpenRouterGenerationCharge } from "../providers/openRouterConversationTransport";
import { ConversationProviderError } from "../providers/conversationProviderError";
import {
  AiVisibilityRepository as repo,
  type RunRow,
} from "../repositories/AiVisibilityRepository";
import { AiVisibilityConversationRepository as conversations } from "../repositories/aiVisibilityConversationRepository";
import { consultedPages, saveAiAnswer } from "./aiVisibilityAnswerEvidence";
import { getGeminiApiAccess } from "./aiVisibilityGeminiApiConfig";

type Followup = typeof aiFollowups.$inferSelect;
type GeminiReply = Awaited<ReturnType<typeof continueGeminiApiConversation>>;

const UNKNOWN_OUTCOME =
  "OpenRouter may have accepted the request. Usage is unknown.";

function confirmedCharge(costUsd: number | null) {
  return {
    chargeMicros:
      costUsd == null ? null : Math.ceil(Number((costUsd * 1e6).toFixed(9))),
    chargeUsdExact: costUsd == null ? null : String(costUsd),
  };
}

function verificationFor(
  original: { model: string | null; provider: string | null },
  engine: DiagnosticApiEngine,
  second?: GeminiReply,
) {
  if (
    (original.model &&
      original.provider &&
      !isExpectedGeminiApiIdentity(original, engine)) ||
    (second?.model &&
      second.provider &&
      !isExpectedGeminiApiIdentity(second, engine))
  )
    return "mismatch";
  if (
    !original.model ||
    !original.provider ||
    !second?.model ||
    !second.provider
  )
    return "missing";
  // The documented name and slug can vary between otherwise identical replies.
  return "verified";
}

async function stop(
  followup: Followup,
  error: string,
  status: "unavailable" | "failed" | "reconciliation_required" = "unavailable",
  verification?: "missing" | "mismatch",
  rejectedStep?: number,
) {
  await conversations.saveFollowup(
    followup.observationId,
    {
      status,
      error,
      ...(verification ? { modelVerification: verification } : {}),
    },
    undefined,
    rejectedStep
      ? {
          step: rejectedStep,
          patch: {
            finalizedAt: new Date().toISOString(),
            units: 0,
            chargeMicros: 0,
          },
        }
      : undefined,
    error,
  );
  return false;
}

type FirstOperation = Awaited<ReturnType<typeof conversations.getOperation>>;
async function resolveFirstCharge(
  access: NonNullable<Awaited<ReturnType<typeof getGeminiApiAccess>>["access"]>,
  id: string,
  first: NonNullable<FirstOperation>,
) {
  if (first.chargeMicros != null || !first.receipt) return first.chargeMicros;
  const cost = await getOpenRouterGenerationCharge(access, first.receipt);
  return cost === null
    ? null
    : conversations.confirmOperationCharge(
        id,
        1,
        first.receipt,
        confirmedCharge(cost),
      );
}

export async function collectGeminiApiPair(input: {
  run: RunRow;
  followup: Followup;
  prompt: string;
  competitors: AiBrand[];
  first: FirstOperation;
  engine: DiagnosticApiEngine;
}): Promise<boolean> {
  const { run, prompt, competitors, first, engine } = input;
  let { followup } = input;
  const id = followup.observationId;
  const step = first?.finalizedAt ? 2 : 1;
  const prior = step === 1 ? first : await conversations.getOperation(id, 2);
  if (prior?.finalizedAt) return false;
  if (prior) {
    // An interrupted invocation may have bought a response before persisting it.
    if (
      !prior.finalizedAt &&
      Date.now() - Date.parse(prior.startedAt) < 120_000
    )
      return true;
    return stop(followup, UNKNOWN_OUTCOME, "reconciliation_required");
  }

  // The pending follow-up originally read by the batch could predate the
  // transaction that finalized the first operation and saved its identity.
  if (step === 2) {
    const current = await conversations.getFollowup(id);
    if (!current || current.status !== "pending") return false;
    followup = current;
  }
  const [tracker, { access, reason }] = await Promise.all([
    repo.getTracker(run.projectId),
    getGeminiApiAccess(run, engine),
  ]);
  const enabled =
    engine === "gemini_api"
      ? tracker?.geminiApiEnabled
      : tracker?.openaiApiEnabled;
  const pricingJson =
    engine === "gemini_api"
      ? followup.geminiApiPricingJson
      : followup.openaiApiPricingJson;
  if (!enabled || !access || !pricingJson)
    return stop(
      followup,
      reason ?? "OpenRouter conversation collection is no longer enabled.",
    );
  const quote: unknown = JSON.parse(pricingJson);
  const price = readGeminiApiPricingSnapshot(quote);
  if (!price)
    return stop(followup, "The reserved OpenRouter price is unavailable.");
  const identity = {
    model: followup.originalModel,
    provider: followup.originalProvider,
  };
  if (step === 2) {
    if (!isExpectedGeminiApiIdentity(identity, engine) || !first?.contextJson)
      return stop(
        followup,
        "OpenRouter did not confirm the requested model, provider or original context.",
        "unavailable",
        verificationFor(identity, engine) === "mismatch"
          ? "mismatch"
          : "missing",
      );
    // The generation record can appear after the immediate receipt lookup.
    const firstCharge = await resolveFirstCharge(access, id, first);
    if (firstCharge == null)
      return stop(
        followup,
        "The first turn's charge is unknown. A second request was not sent.",
        "reconciliation_required",
      );
    // The quote already rounds the second-turn reserve up to whole micros.
    if (firstCharge + usdMicros(price.secondTurnMaxUsd) > followup.priceMicros)
      return stop(
        followup,
        "The OpenRouter conversation has insufficient approved budget for a second turn.",
      );
  }

  if (!(await conversations.claimGeminiOperation(run.id, id, step, engine))) {
    // All pairs have their own reservations. If provider search exceeded one,
    // the run cannot borrow from another pair's allowance and start more work.
    if (await conversations.isGeminiBudgetOverdrawn(run.id, engine))
      return stop(
        followup,
        "OpenRouter exceeded a reserved OpenRouter budget for this run.",
      );
    return true;
  }
  let reply: GeminiReply & {
    nativeSearchUsed?: boolean;
    continuationContext?: string;
  };
  try {
    reply =
      step === 1
        ? await startGeminiApiConversation({
            engine,
            access,
            prompt,
            country: "ES",
            language: run.languageCode,
            price,
          })
        : await continueGeminiApiConversation({
            engine,
            access,
            prompt: followup.prompt,
            context: first.contextJson!,
            price,
          });
  } catch (error) {
    if (
      !(error instanceof ConversationProviderError) ||
      error.kind !== "rejected"
    )
      return stop(followup, UNKNOWN_OUTCOME, "reconciliation_required");
    return stop(
      followup,
      "OpenRouter rejected the request.",
      "failed",
      undefined,
      step,
    );
  }

  const accounting = {
    finalizedAt: new Date().toISOString(),
    receipt: reply.receipt ?? null,
    units: 1,
    ...confirmedCharge(reply.costUsd),
    nativeSearchUsed: reply.nativeSearchUsed ?? null,
    contextJson: step === 1 ? (reply.continuationContext ?? null) : null,
  };
  if (step === 1) {
    await saveAiAnswer(
      id,
      reply.answer,
      [
        { own: true, name: followup.brandName, domain: followup.brandDomain },
        ...competitors.filter(
          (brand) => !brand.own && brand.domain !== followup.brandDomain,
        ),
      ],
      { operation: accounting, model: reply.model, provider: reply.provider },
    );
    logStoredEvidence(engine, step, reply);
    if (!reply.answer.answerMarkdown)
      return stop(followup, "The model did not return an initial answer.");
    return true;
  }

  await saveSecondTurn(id, identity, reply, accounting, engine);
  return false;
}

async function saveSecondTurn(
  id: string,
  identity: { model: string | null; provider: string | null },
  reply: GeminiReply,
  accounting: NonNullable<
    Parameters<typeof conversations.saveFollowup>[3]
  >["patch"],
  engine: DiagnosticApiEngine,
) {
  const verification = verificationFor(identity, engine, reply);
  const completed =
    verification === "verified" && !!reply.answer.answerMarkdown;
  await conversations.saveFollowup(
    id,
    {
      status: completed ? "completed" : "unavailable",
      error: completed
        ? null
        : verification !== "verified"
          ? "OpenRouter did not confirm the same model and provider in both turns."
          : "The model did not return an explanation.",
      followupModel: reply.model,
      followupProvider: reply.provider,
      modelVerification: verification,
      ...(completed && {
        answerMarkdown: reply.answer.answerMarkdown,
        collectedAt: reply.answer.collectedAt ?? new Date().toISOString(),
      }),
    },
    completed ? reply.answer.citations : undefined,
    {
      step: 2,
      patch: accounting,
      ...(completed &&
        reply.answer.consultedSources && {
          consulted: consultedPages(reply.answer.consultedSources),
        }),
    },
  );
  if (completed) logStoredEvidence(engine, 2, reply);
}

function logStoredEvidence(
  engine: DiagnosticApiEngine,
  step: 1 | 2,
  { answer }: GeminiReply,
) {
  console.info("ai-visibility:stored-evidence", {
    engine,
    step,
    citations: answer.citations.length,
    consulted: answer.consultedSources?.length ?? null,
  });
}
