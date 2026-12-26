import { groupByProp } from "remeda";
import type { AiObservationRow } from "@/shared/ai-visibility";
import type {
  AiVisibilityRepository,
  ObservationWithPrompt,
} from "../repositories/AiVisibilityRepository";
import { AiVisibilityError, publicAiAnswerError } from "./aiVisibilityErrors";

export type AiObservationEvidence = Awaited<
  ReturnType<typeof AiVisibilityRepository.getEvidence>
>;

export function aiObservationRows(
  observations: ObservationWithPrompt[],
  evidence: AiObservationEvidence,
): AiObservationRow[] {
  const sources = groupByProp(evidence.sources, "observationId");
  const matches = groupByProp(evidence.matches, "observationId");
  // A repair may have committed between loading the original and its evidence.
  for (const o of observations) {
    if (matches[o.id]?.some((m) => m.processingVersion !== o.processingVersion))
      throw new AiVisibilityError(
        "ANSWER_CURSOR_STALE",
        "The answer changed. Restart the read without a cursor.",
      );
  }
  return observations.map((o) => ({
    id: o.id,
    runId: o.runId,
    promptId: o.promptId,
    prompt: o.prompt,
    topic: o.topic,
    branded: o.branded,
    engine: o.engine,
    methodology: o.methodology,
    status: o.status,
    answerStatus:
      o.status !== "completed"
        ? null
        : o.answerMarkdown
          ? "answered"
          : "no_answer",
    collectedAt: o.collectedAt,
    error: publicAiAnswerError(o.error),
    citationCount: sources[o.id]?.length ?? 0,
    brands: (matches[o.id] ?? []).map((m) => ({
      // Runs collected before the aiBrands fallback stored "" for unnamed competitors.
      name: m.name || m.domain,
      domain: m.domain,
      own: m.own,
      mentioned: m.mentioned,
      cited: m.cited,
      firstMention: m.firstMention,
    })),
  }));
}
