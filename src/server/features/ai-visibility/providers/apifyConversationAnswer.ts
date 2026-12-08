import { z } from "zod";
import { normalizeAiAnswer } from "./dataforseoEvidence";

const responseIdentifier = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,128}$/)
  .nullish();
const responseText = z.string().max(1_000_000).nullish();

export const apifyDatasetSchema = z
  .array(
    z.object({
      query: z.string().max(10_000).nullish(),
      prompt: z.string().max(10_000).nullish(),
      turn: z.number().int().nullish(),
      repeat: z.number().int().nullish(),
      country: z.string().max(2).nullish(),
      language: z.string().max(35).nullish(),
      geminiCountry: z.string().max(2).nullish(),
      conversationId: responseIdentifier,
      responseId: responseIdentifier,
      answerMarkdown: responseText,
      answerText: responseText,
      billed: z.boolean().nullish(),
      error: z.string().nullish(),
      scrapedAt: z.string().max(100).nullish(),
      citations: z
        .array(
          z.object({ sourceUrls: z.array(z.string().max(16_384)).max(2_000) }),
        )
        .max(2_000)
        .nullish(),
      sources: z
        .array(
          z.object({
            url: z.string().max(16_384),
            title: z.string().max(10_000).nullish(),
            citedInAnswer: z.boolean().nullish(),
            section: z.string().nullish(),
          }),
        )
        .max(2_000)
        .nullish(),
    }),
  )
  .max(2);

export function normalizeGeminiAnswer(
  record: z.infer<typeof apifyDatasetSchema>[number],
) {
  const anchors = new Set(
    record.citations?.flatMap((citation) => citation.sourceUrls),
  );
  const cited =
    record.sources?.filter(
      (item) =>
        item.citedInAnswer === true ||
        (item.citedInAnswer == null && item.section === "inline") ||
        anchors.has(item.url),
    ) ?? [];
  return normalizeAiAnswer(
    (record.answerMarkdown?.trim()
      ? record.answerMarkdown
      : record.answerText) ?? null,
    [...cited, ...[...anchors].map((url) => ({ url }))],
    record.scrapedAt,
  );
}
