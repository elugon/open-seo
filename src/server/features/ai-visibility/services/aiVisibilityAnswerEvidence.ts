import type { AiBrand } from "@/shared/ai-visibility";
import type { ParsedAiAnswer } from "../providers/dataforseoEvidence";
import { AiVisibilityRepository as repo } from "../repositories/AiVisibilityRepository";
import { matchAiBrand } from "./aiVisibilityMatching";

/** Saves one answer with its citations and brand results. */
export async function saveAiAnswer(
  observationId: string,
  answer: ParsedAiAnswer,
  brands: AiBrand[],
  firstConversationTurn?: Parameters<
    typeof repo.persistAnswer
  >[0]["firstConversationTurn"],
) {
  await repo.persistAnswer({
    observationId,
    firstConversationTurn,
    webEvidence: answer.webEvidence,
    values: {
      status: "completed",
      collectedAt: answer.collectedAt ?? new Date().toISOString(),
      answerMarkdown: answer.answerMarkdown,
      error: null,
    },
    sources: answer.citations.map((citation) => ({
      id: crypto.randomUUID(),
      observationId,
      ...citation,
    })),
    matches: brands.map((brand) => ({
      id: crypto.randomUUID(),
      observationId,
      ...brand,
      ...matchAiBrand(answer, brand),
    })),
  });
}
