import { z } from "zod";
import {
  apifyDatasetSchema,
  normalizeGeminiAnswer,
} from "./apifyConversationAnswer";
import { normalizeAiAnswer, type ParsedAiAnswer } from "./dataforseoEvidence";
import {
  normalizeSerpConversationAnswer,
  serpResultSchema,
  serpTokenSchema,
} from "./serpApiConversationAnswer";

export interface ConversationRequest {
  engine: "chatgpt" | "gemini" | "google_ai_mode";
  key: string;
  country: string;
  language: string;
  prompt: string;
  followupPrompt: string;
  continuationToken?: string;
  maxChargeUsd?: number;
}

export interface ConversationReply {
  receipt?: string;
  pending?: true;
  original?: ParsedAiAnswer;
  followup?: ParsedAiAnswer;
  continuationToken?: string;
  units: number | null;
  chargeUsd?: number | null;
}

export class ConversationProviderError extends Error {
  constructor(readonly kind: "rejected" | "ambiguous" | "terminal") {
    const message = {
      rejected: "The conversation provider rejected the request.",
      ambiguous: "The conversation provider outcome is unknown.",
      terminal:
        "The conversation provider ended the request without confirming usage.",
    };
    super(message[kind]);
    this.name = "ConversationProviderError";
  }
}

const BRIGHT_DATA = "https://api.brightdata.com/datasets/v3";
const CHATGPT_DATASET = "gd_m7aof0k82r803d5bjm";
const APIFY = "https://api.apify.com/v2";
const GEMINI_ACTOR = "OhAyagDzCsp4VM4TY"; // topapi/gemini-search-scraper
const GEMINI_BUILD = "0.1.17";
const GEMINI_BUILD_ID = "a4CgLCs38afepyarD";
const KNOWN_REJECTION_STATUS = new Set([
  400, 401, 402, 403, 404, 405, 413, 422, 429,
]);

const idSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const answerSchema = z.string().max(1_000_000).nullish();
const sources = z.array(z.unknown()).max(2_000).nullish();
const notCited = z.object({ cited: z.literal(false) });
const date = z.string().max(100).nullish();
const prompt = z.string().max(10_000);

const brightReceiptSchema = z.object({ snapshot_id: idSchema });
const brightProgressSchema = z.object({
  snapshot_id: idSchema,
  status: z.enum(["starting", "running", "ready", "failed", "canceled"]),
});
const brightSnapshotSchema = z
  .array(
    z.object({
      prompt: prompt.nullish(),
      additional_prompt: prompt.nullish(),
      country: z.string().max(2).nullish(),
      answer_text: answerSchema,
      answer_text_markdown: answerSchema,
      additional_answer_text: answerSchema,
      additional_answer_text_markdown: answerSchema,
      citations: sources,
      citations_additional_prompt: sources,
      prompt_sent_at: date,
      error_code: z.string().nullish(),
      error: z.string().nullish(),
    }),
  )
  .max(1);

const apifyReceiptSchema = z.object({ data: z.object({ id: idSchema }) });
const apifyRunSchema = z.object({
  data: z.object({
    id: idSchema,
    actId: z.literal(GEMINI_ACTOR),
    buildId: z.literal(GEMINI_BUILD_ID),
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
    chargedEventCounts: z
      .object({ answer: z.number().int().nonnegative().optional() })
      .nullish(),
  }),
});
function read<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ConversationProviderError("ambiguous");
  return parsed.data;
}

async function requestJson(
  url: string | URL,
  options: {
    key?: string;
    body?: object;
    dispatch?: boolean;
    timeoutMs?: number;
  } = {},
): Promise<{ status: number; body: unknown }> {
  const { key, body, dispatch, timeoutMs = 25_000 } = options;
  const headers = new Headers({ Accept: "application/json" });
  try {
    if (key) headers.set("Authorization", `Bearer ${key}`);
    if (body) headers.set("Content-Type", "application/json");
    const response = await fetch(url, {
      method: body ? "POST" : "GET",
      headers,
      body: body ? JSON.stringify(body) : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      // A polling failure says nothing about whether an accepted run was billed.
      throw new ConversationProviderError(
        dispatch && KNOWN_REJECTION_STATUS.has(response.status)
          ? "rejected"
          : "ambiguous",
      );
    }
    return { status: response.status, body: await response.json() };
  } catch (error) {
    if (error instanceof ConversationProviderError) throw error;
    throw new ConversationProviderError("ambiguous");
  }
}

function pending(receipt: string): ConversationReply {
  return { receipt, pending: true, units: null };
}

function marketMatches(actual: string | null | undefined, expected: string) {
  return actual?.toLowerCase() === expected.toLowerCase();
}

function selectedMarkdown(
  markdown: string | null | undefined,
  plain: string | null | undefined,
) {
  return markdown?.trim() ? markdown : (plain ?? null);
}

export async function dispatchConversation(
  input: ConversationRequest,
): Promise<ConversationReply> {
  switch (input.engine) {
    case "chatgpt": {
      const url = new URL(`${BRIGHT_DATA}/trigger`);
      url.search = new URLSearchParams({
        dataset_id: CHATGPT_DATASET,
        include_errors: "true",
        notify: "false",
      }).toString();
      const { body } = await requestJson(url, {
        key: input.key,
        dispatch: true,
        body: {
          input: [
            {
              url: "https://chatgpt.com/",
              country: input.country,
              prompt: input.prompt,
              additional_prompt: input.followupPrompt,
              web_search: true,
            },
          ],
        },
      });
      return pending(read(brightReceiptSchema, body).snapshot_id);
    }
    case "gemini": {
      const cap = z.number().positive().safeParse(input.maxChargeUsd);
      if (!cap.success) throw new ConversationProviderError("rejected");
      const url = new URL(`${APIFY}/actors/${GEMINI_ACTOR}/runs`);
      url.search = new URLSearchParams({
        build: GEMINI_BUILD,
        maxTotalChargeUsd: String(cap.data),
        timeout: "300",
      }).toString();
      const { body } = await requestJson(url, {
        key: input.key,
        dispatch: true,
        body: {
          queries: [input.prompt],
          followUps: [input.followupPrompt],
          country: input.country,
          language: input.language,
          maxItems: 2,
          repeats: 1,
        },
      });
      return pending(read(apifyReceiptSchema, body).data.id);
    }
    case "google_ai_mode":
      return searchSerpApi(input);
  }
}

export async function pollConversation(
  input: ConversationRequest,
  receipt: string,
): Promise<ConversationReply> {
  read(idSchema, receipt);
  switch (input.engine) {
    case "chatgpt":
      return downloadBrightSnapshot(input, receipt);
    case "gemini":
      return downloadApifyDataset(input, receipt);
    case "google_ai_mode":
      return searchSerpApi(input, receipt);
  }
}

async function downloadBrightSnapshot(
  input: ConversationRequest,
  receipt: string,
): Promise<ConversationReply> {
  const progress = await requestJson(`${BRIGHT_DATA}/progress/${receipt}`, {
    key: input.key,
  });
  const result = read(brightProgressSchema, progress.body);
  if (result.snapshot_id !== receipt)
    throw new ConversationProviderError("ambiguous");
  if (result.status === "starting" || result.status === "running")
    return pending(receipt);
  if (result.status !== "ready")
    throw new ConversationProviderError("terminal");

  const { body, status } = await requestJson(
    `${BRIGHT_DATA}/snapshot/${receipt}?format=json`,
    { key: input.key },
  );
  if (status === 202) return pending(receipt);
  const [record] = read(brightSnapshotSchema, body);
  if (!record || record.error_code || record.error) return { units: 0 };
  if (record.prompt == null) throw new ConversationProviderError("ambiguous");
  const original = normalizeAiAnswer(
    selectedMarkdown(record.answer_text_markdown, record.answer_text),
    record.citations?.filter((item) => !notCited.safeParse(item).success) ?? [],
    record.prompt_sent_at,
  );
  const followup = normalizeAiAnswer(
    selectedMarkdown(
      record.additional_answer_text_markdown,
      record.additional_answer_text,
    ),
    record.citations_additional_prompt?.filter(
      (item) => !notCited.safeParse(item).success,
    ) ?? [],
  );
  const marketVerified = marketMatches(record.country, input.country);
  const originalVerified = marketVerified && record.prompt === input.prompt;
  const followupVerified =
    originalVerified &&
    (record.additional_prompt == null ||
      record.additional_prompt === input.followupPrompt);
  return {
    units: 1,
    original:
      originalVerified && original.answerMarkdown ? original : undefined,
    followup:
      followupVerified && followup.answerMarkdown ? followup : undefined,
  };
}

async function downloadApifyDataset(
  input: ConversationRequest,
  receipt: string,
): Promise<ConversationReply> {
  const { body } = await requestJson(`${APIFY}/actor-runs/${receipt}`, {
    key: input.key,
  });
  const { data: run } = read(apifyRunSchema, body);
  if (run.id !== receipt) throw new ConversationProviderError("ambiguous");
  if (["READY", "RUNNING", "ABORTING", "TIMING-OUT"].includes(run.status)) {
    return pending(receipt);
  }
  // An unsuccessful run can still contain (and bill for) an answered turn.
  const dataset = await requestJson(
    `${APIFY}/datasets/${run.defaultDatasetId}/items?format=json&limit=3`,
    { key: input.key },
  );
  const rows = read(apifyDatasetSchema, dataset.body);
  const delivered = rows
    .filter((record) => record.billed !== false && !record.error)
    .map((record) => ({ record, answer: normalizeGeminiAnswer(record) }))
    .filter(({ answer }) => answer.answerMarkdown !== null);
  const verified = delivered.filter(
    ({ record }) =>
      record.query === input.prompt &&
      record.repeat === 1 &&
      marketMatches(record.country, input.country) &&
      marketMatches(record.geminiCountry, input.country) &&
      marketMatches(record.language, input.language) &&
      record.conversationId &&
      record.responseId,
  );
  const originals = verified.filter(
    ({ record }) => record.turn === 1 && record.prompt === input.prompt,
  );
  const original = originals.length === 1 ? originals[0] : undefined;
  const followup = verified.find(
    ({ record }) =>
      original &&
      record.turn === 2 &&
      record.prompt === input.followupPrompt &&
      record.conversationId === original.record.conversationId &&
      record.responseId !== original.record.responseId,
  );
  const billed = new Set(delivered.map(({ record }) => record));
  for (const record of rows) if (record.billed === true) billed.add(record);
  return {
    original: original?.answer,
    followup: followup?.answer,
    units: run.chargedEventCounts?.answer ?? billed.size,
    chargeUsd: run.usageTotalUsd ?? null,
  };
}

const canonicalLocations = new Intl.DisplayNames(["en"], { type: "region" });

async function searchSerpApi(
  input: ConversationRequest,
  knownReceipt?: string,
): Promise<ConversationReply> {
  const url = knownReceipt
    ? new URL(`https://serpapi.com/searches/${knownReceipt}.json`)
    : new URL("https://serpapi.com/search.json");
  const token = input.continuationToken;
  url.searchParams.set("api_key", input.key);
  if (!knownReceipt) {
    const params = {
      engine: "google_ai_mode",
      gl: input.country.toLowerCase(),
      location:
        canonicalLocations.of(input.country.toUpperCase()) ?? input.country,
      hl: input.language,
      q: token === undefined ? input.prompt : input.followupPrompt,
      no_cache: "true",
      ...(token === undefined
        ? { continuable: "true" }
        : { subsequent_request_token: read(serpTokenSchema, token) }),
    };
    for (const [name, value] of Object.entries(params))
      url.searchParams.set(name, value);
  }
  const { body } = await requestJson(url, {
    dispatch: !knownReceipt,
    timeoutMs: knownReceipt ? 25_000 : 90_000,
  });
  const result = read(serpResultSchema, body);
  const { id, status } = result.search_metadata;
  if (knownReceipt && id !== knownReceipt)
    throw new ConversationProviderError("ambiguous");
  if (status === "Error") throw new ConversationProviderError("rejected");
  if ((status === "Processing" || status === "Queued") && id)
    return pending(id);
  if (status !== "Success" || result.error)
    throw new ConversationProviderError("ambiguous");
  const normalized = normalizeSerpConversationAnswer(result);
  const reply = { units: 1, ...(id ? { receipt: id } : {}) };
  if (token !== undefined) return { ...reply, followup: normalized };
  return {
    ...reply,
    original: normalized,
    continuationToken: result.subsequent_request_token ?? undefined,
  };
}
