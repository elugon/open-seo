import type { AiBrand, AiSource } from "@/shared/ai-visibility";
import type { ParsedAiAnswer } from "../providers/dataforseoEvidence";
import { AiVisibilityRepository as repo } from "../repositories/AiVisibilityRepository";
import { matchAiBrand } from "./aiVisibilityMatching";

export function consultedPages(sources: AiSource[]) {
  return sources.map(({ url, title, position }) => ({
    value: url,
    title,
    position,
  }));
}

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
    webEvidence: answer.consultedSources
      ? {
          search_results: consultedPages(answer.consultedSources),
          fan_out_queries: null,
        }
      : answer.webEvidence,
    values: {
      status: "completed",
      collectedAt: answer.collectedAt ?? new Date().toISOString(),
      answerMarkdown: answer.originalMarkdown ?? answer.answerMarkdown,
      processingVersion: answer.processingVersion ?? null,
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
