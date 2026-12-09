import { z } from "zod";
import { normalizeAiAnswer } from "./dataforseoEvidence";

const idSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const responseText = z.string().max(1_000_000).nullish();

export const apifyGeminiActor = {
  id: "OhAyagDzCsp4VM4TY", // topapi/gemini-search-scraper
  build: "0.1.17",
};
const eventCounts = z
  .record(z.string(), z.number().int().nonnegative())
  .nullish();

export const apifyRunSchema = z.object({
  data: z.object({
    id: idSchema,
    actId: z.literal(apifyGeminiActor.id),
    buildId: z.literal("a4CgLCs38afepyarD"),
    status: z.enum([
      "READY",
      "RUNNING",
      "TIMING-OUT",
      "ABORTING",
      "SUCCEEDED",
      "FAILED",
      "TIMED-OUT",
      "ABORTED",
    ]),
    defaultDatasetId: idSchema,
    usageTotalUsd: z.number().nonnegative().nullish(),
    finishedAt: z.string().max(100).nullish(),
    chargedEventCounts: eventCounts,
    accountedChargedEventCounts: eventCounts,
  }),
});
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
      conversationId: idSchema.nullish(),
      responseId: idSchema.nullish(),
      answerMarkdown: responseText,
      answerText: responseText,
      billed: z.boolean().nullish(),
      residentialCharged: z.boolean().nullish(),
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

const BILLING_GRACE_MS = 10_000;
const BILLING_WAIT_LIMIT_MS = 60_000;

export function apifyAccounting(
  run: z.infer<typeof apifyRunSchema>["data"],
  delivered: number,
  residential: number,
) {
  // A terminal Actor run can still report partial billing. Compare charged
  // events with accounted events and what the dataset says it delivered.
  const age = Date.now() - Date.parse(run.finishedAt ?? "");
  const charged = run.chargedEventCounts;
  const accounted = run.accountedChargedEventCounts;
  const answerUnits = charged?.answer ?? 0;
  const charge = run.usageTotalUsd ?? null;
  const confirmed =
    age >= BILLING_GRACE_MS &&
    charge !== null &&
    charged != null &&
    accounted != null &&
    answerUnits >= delivered &&
    (charged["residential-answer"] ?? 0) >= residential &&
    Object.entries(charged).every(
      ([event, count]) =>
        (accounted[event] ?? 0) === count && (count === 0 || charge > 0),
    ) &&
    Object.keys(accounted).every(
      (event) => accounted[event] === 0 || Object.hasOwn(charged, event),
    );
  if (confirmed) return { units: answerUnits, chargeUsd: charge };
  if (age < BILLING_WAIT_LIMIT_MS) {
    return { pending: true as const, units: null, chargeUsd: null };
  }
  return { units: Math.max(delivered, answerUnits) || null, chargeUsd: null };
}
