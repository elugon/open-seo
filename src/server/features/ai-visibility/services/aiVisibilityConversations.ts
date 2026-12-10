import { aiEngineIsDiagnosticApi } from "@/shared/ai-visibility";
import { chunk } from "remeda";
import type { AiBrand, AiFollowupStatus } from "@/shared/ai-visibility";
import { getOptionalEnvValue } from "@/server/lib/runtime-env";
import { getIsoCountryCode } from "@/shared/keyword-locations";
import { usdMicros } from "@/shared/ai-visibility";
import { AiVisibilityRepository as repo } from "../repositories/AiVisibilityRepository";
import { AiVisibilityConversationRepository as conversations } from "../repositories/aiVisibilityConversationRepository";
import {
  ConversationProviderError,
  pollConversation,
  type ConversationReply,
  type ConversationRequest,
} from "../providers/conversationProviders";
import {
  followupProviders,
  supportsFollowup,
} from "./aiVisibilityFollowupConfig";
import { aiBrands } from "./aiVisibilityConfiguration";
import { collectGeminiApiPair } from "./aiVisibilityGeminiCollection";
import { saveAiAnswer } from "./aiVisibilityAnswerEvidence";

async function endFollowup(
  id: string,
  status: AiFollowupStatus,
  error: string,
) {
  await conversations.saveFollowup(id, { status, error });
}

async function collectOperation(
  id: string,
  step: number,
  request: ConversationRequest,
  receipt: string,
) {
  try {
    return {
      reply: await pollConversation(request, receipt),
    };
  } catch (error) {
    const kind =
      error instanceof ConversationProviderError ? error.kind : "ambiguous";
    if (kind === "ambiguous") return { retry: true };
    const rejected = kind === "rejected";
    if (rejected)
      await conversations.updateOperation(id, step, {
        finalizedAt: new Date().toISOString(),
        units: 0,
      });
    await endFollowup(
      id,
      rejected ? "failed" : "reconciliation_required",
      rejected
        ? "The provider rejected the request."
        : "The provider may have accepted the request. Usage is unknown.",
    );
    return { retry: false };
  }
}

async function saveOriginalEvidence(
  id: string,
  previousMarkdown: string | null,
  answer: ConversationReply["original"],
  brand: { brandName: string; brandDomain: string },
  competitors: AiBrand[],
) {
  if (!answer || previousMarkdown) return;
  await saveAiAnswer(id, answer, [
    { own: true, name: brand.brandName, domain: brand.brandDomain },
    ...competitors.filter(
      (item) => !item.own && item.domain !== brand.brandDomain,
    ),
  ]);
}

async function savePendingExplanation(
  id: string,
  previousMarkdown: string | null,
  answer: ConversationReply["followup"],
) {
  if (previousMarkdown || !answer?.answerMarkdown) return;
  await conversations.saveFollowup(
    id,
    {
      answerMarkdown: answer.answerMarkdown,
      collectedAt: answer.collectedAt ?? new Date().toISOString(),
    },
    answer.citations,
  );
}

async function saveConversationReply(
  id: string,
  step: number,
  split: boolean,
  retained: { original: string | null; explanation: string | null },
  reply: ConversationReply,
) {
  const canContinue =
    split &&
    step === 1 &&
    !!reply.original?.answerMarkdown &&
    !!reply.continuationToken;
  const accounting = {
    continuationToken: canContinue ? reply.continuationToken : null,
    units: reply.units,
    chargeMicros: reply.chargeUsd == null ? null : usdMicros(reply.chargeUsd),
    finalizedAt: new Date().toISOString(),
  };
  if (canContinue) {
    await conversations.updateOperation(id, step, accounting);
    return true;
  }
  const answered = !!retained.original || !!reply.original?.answerMarkdown;
  const second =
    answered && reply.followup?.answerMarkdown ? reply.followup : undefined;
  const completed = answered && (!!retained.explanation || !!second);
  // Save the explanation and its accounting together. A replay with a
  // receipt can recover both texts if the worker stops before this batch.
  await conversations.saveFollowup(
    id,
    {
      status: completed ? "completed" : "unavailable",
      error: completed
        ? null
        : answered
          ? "The provider did not return the explanation."
          : "The provider did not return an initial answer.",
      ...(second && {
        answerMarkdown: second.answerMarkdown,
        collectedAt: second.collectedAt ?? new Date().toISOString(),
      }),
    },
    second?.citations,
    { step, patch: accounting },
  );
  return false;
}

/** One bounded step. A stored receipt may be polled; a paid dispatch is claimed once. */
async function collectOne(
  runId: string,
  id: string,
  brands: AiBrand[],
): Promise<boolean> {
  const [observation, followup, first] = await Promise.all([
    repo.getObservation(id),
    conversations.getFollowup(id),
    conversations.getOperation(id, 1),
  ]);
  if (
    !observation ||
    observation.runId !== runId ||
    !followup ||
    followup.status !== "pending"
  )
    return false;
  const run = await repo.getRunInternal(runId);
  if (!run || run.status !== "running") return false;
  if (aiEngineIsDiagnosticApi(observation.engine))
    return collectGeminiApiPair({
      run,
      followup,
      prompt: observation.prompt,
      competitors: brands,
      first,
      engine: observation.engine,
    });
  if (!supportsFollowup(observation.engine)) return false;
  const split = observation.engine === "google_ai_mode";
  const step = split && first?.finalizedAt && first.continuationToken ? 2 : 1;
  const prior = step === 1 ? first : await conversations.getOperation(id, step);
  if (
    prior &&
    !prior.receipt &&
    !prior.finalizedAt &&
    Date.now() - Date.parse(prior.startedAt) < 120_000
  )
    return true;
  const offer = followupProviders[observation.engine];
  const receipt = prior?.receipt;
  const key =
    receipt && !prior.finalizedAt ? await getOptionalEnvValue(offer.key) : null;
  if (!key || !receipt) {
    await endFollowup(
      id,
      prior && !prior.finalizedAt ? "reconciliation_required" : "unavailable",
      "New web conversations are retired. An existing receipt may still need reconciliation.",
    );
    return false;
  }
  const country = getIsoCountryCode(run.locationCode).toUpperCase();
  const request = {
    engine: observation.engine,
    key,
    country,
    language: run.languageCode,
    prompt: observation.prompt,
    followupPrompt: followup.prompt,
    maxChargeUsd: (followup.priceMicros * offer.units) / 1e6,
    ...(step === 2 && first?.continuationToken
      ? { continuationToken: first.continuationToken }
      : {}),
  };
  const { reply, retry } = await collectOperation(id, step, request, receipt);
  if (!reply) return retry ?? false;
  if (reply.receipt)
    await conversations.updateOperation(id, step, { receipt: reply.receipt });
  await saveOriginalEvidence(
    id,
    observation.answerMarkdown,
    reply.original,
    followup,
    brands,
  );
  if (reply.pending) {
    await savePendingExplanation(id, followup.answerMarkdown, reply.followup);
    return true;
  }
  const needsNextTurn = await saveConversationReply(
    id,
    step,
    split,
    {
      original: observation.answerMarkdown,
      explanation: followup.answerMarkdown,
    },
    reply,
  );
  return needsNextTurn ? collectOne(runId, id, brands) : false;
}

export async function collectAiConversationBatch(runId: string, ids: string[]) {
  const run = await repo.getRunInternal(runId);
  const project = run ? await repo.getProject(run.projectId) : null;
  if (!project || project.archivedAt) return [];
  const brands = aiBrands(project, await repo.listCompetitors(project.id));
  const remaining: string[] = [];
  for (const batch of chunk(ids, 6)) {
    const outcomes = await Promise.allSettled(
      batch.map((id) => collectOne(runId, id, brands)),
    );
    remaining.push(
      ...batch.filter((_, index) => {
        const outcome = outcomes[index];
        return outcome.status === "rejected" || outcome.value;
      }),
    );
  }
  return remaining;
}

export const expireAiConversations = conversations.expireRun;
