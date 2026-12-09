import type { aiFollowups } from "@/db/schema";
import { usdMicros, type AiBrand } from "@/shared/ai-visibility";
import {
  continueGeminiApiConversation,
  isExpectedGeminiApiIdentity,
  readGeminiApiPricingSnapshot,
  startGeminiApiConversation,
} from "../providers/geminiApiConversation";
import { ConversationProviderError } from "../providers/conversationProviders";
import {
  AiVisibilityRepository as repo,
  type RunRow,
} from "../repositories/AiVisibilityRepository";
import { AiVisibilityConversationRepository as conversations } from "../repositories/aiVisibilityConversationRepository";
import { saveAiAnswer } from "./aiVisibilityAnswerEvidence";
import { getGeminiApiAccess } from "./aiVisibilityGeminiApiConfig";

type Followup = typeof aiFollowups.$inferSelect;
type GeminiReply = Awaited<ReturnType<typeof startGeminiApiConversation>>;

const UNKNOWN_OUTCOME =
  "OpenRouter may have accepted the request. Usage is unknown.";

function verificationFor(
  original: { model: string | null; provider: string | null },
  second?: GeminiReply,
) {
  if (
    (original.model &&
      original.provider &&
      !isExpectedGeminiApiIdentity(original)) ||
    (second?.model && second.provider && !isExpectedGeminiApiIdentity(second))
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

export async function collectGeminiApiPair(
  run: RunRow,
  followup: Followup,
  prompt: string,
  competitors: AiBrand[],
  first: Awaited<ReturnType<typeof conversations.getOperation>>,
): Promise<boolean> {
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
    getGeminiApiAccess(run),
  ]);
  if (!tracker?.geminiApiEnabled || !access || !followup.geminiApiPricingJson)
    return stop(
      followup,
      reason ?? "Gemini API conversation collection is no longer enabled.",
    );
  const quote: unknown = JSON.parse(followup.geminiApiPricingJson);
  const price = readGeminiApiPricingSnapshot(quote);
  if (!price)
    return stop(followup, "The reserved Gemini API price is unavailable.");
  const identity = {
    model: followup.originalModel,
    provider: followup.originalProvider,
  };
  if (step === 2) {
    if (!isExpectedGeminiApiIdentity(identity) || !first?.contextJson)
      return stop(
        followup,
        "OpenRouter did not confirm the requested model, provider or original context.",
        "unavailable",
        verificationFor(identity) === "mismatch" ? "mismatch" : "missing",
      );
    if (first.chargeMicros == null)
      return stop(
        followup,
        "The first turn's charge is unknown. A second request was not sent.",
        "reconciliation_required",
      );
    // The quote already rounds the second-turn reserve up to whole micros.
    if (
      first.chargeMicros + usdMicros(price.secondTurnMaxUsd) >
      followup.priceMicros
    )
      return stop(
        followup,
        "The Gemini API conversation has insufficient approved budget for a second turn.",
      );
  }

  if (!(await conversations.claimGeminiOperation(run.id, id, step))) {
    // All pairs have their own reservations. If provider search exceeded one,
    // the run cannot borrow from another pair's allowance and start more work.
    if (await conversations.isGeminiBudgetOverdrawn(run.id))
      return stop(
        followup,
        "OpenRouter exceeded a reserved Gemini API budget for this run.",
      );
    return true;
  }
  let reply: GeminiReply;
  try {
    reply =
      step === 1
        ? await startGeminiApiConversation({
            access,
            prompt,
            country: "ES",
            language: run.languageCode,
            price,
          })
        : await continueGeminiApiConversation({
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
    chargeMicros: reply.costUsd == null ? null : usdMicros(reply.costUsd),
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
    if (!reply.answer.answerMarkdown)
      return stop(followup, "Gemini API did not return an initial answer.");
    return true;
  }

  await saveSecondTurn(id, identity, reply, accounting);
  return false;
}

async function saveSecondTurn(
  id: string,
  identity: { model: string | null; provider: string | null },
  reply: GeminiReply,
  accounting: NonNullable<
    Parameters<typeof conversations.saveFollowup>[3]
  >["patch"],
) {
  const verification = verificationFor(identity, reply);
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
          : "Gemini API did not return an explanation.",
      followupModel: reply.model,
      followupProvider: reply.provider,
      modelVerification: verification,
      ...(completed && {
        answerMarkdown: reply.answer.answerMarkdown,
        collectedAt: reply.answer.collectedAt ?? new Date().toISOString(),
      }),
    },
    completed ? reply.answer.citations : undefined,
    { step: 2, patch: accounting },
  );
}
