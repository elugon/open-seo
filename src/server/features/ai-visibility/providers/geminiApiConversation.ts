import { z } from "zod";
import type { OpenRouterAccess } from "@/server/lib/openrouter";
import { normalizeAiAnswer } from "./dataforseoEvidence";
import { ConversationProviderError } from "./conversationProviders";
import {
  costSchema,
  geminiApiModel as MODEL,
  geminiApiProvider as PROVIDER,
  geminiApiProviderName as PROVIDER_NAME,
  isExpectedGeminiApiIdentity,
  readGeminiApiResponse,
  receiptSchema,
} from "./geminiApiEvidence";

export { isExpectedGeminiApiIdentity } from "./geminiApiEvidence";

const OPENROUTER = "https://openrouter.ai/api/v1";
const MAX_OUTPUT_TOKENS = 2_048;
const MAX_PROMPT_CHARS = 2_000;
const MAX_REPLAY_BYTES = 16_384;
const MAX_RESPONSE_BYTES = 512_000;
// Google native search can fan out. This is an admission allowance, not a
// provider-side hard limit on queries or the final charge.
const ESTIMATED_SEARCH_QUERIES = 3;
const KNOWN_REJECTION_STATUS = new Set([
  400, 401, 402, 403, 404, 405, 413, 422, 429,
]);

const pricingSnapshot = z.object({
  promptUsdPerToken: z.number().positive(),
  completionUsdPerToken: z.number().positive(),
  searchUsdPerRequest: z.number().positive(),
  searchAllowanceUsd: z.number().nonnegative(),
  firstTurnMaxUsd: z.number().positive(),
  secondTurnMaxUsd: z.number().positive(),
  pairMaxUsd: z.number().positive(),
});
export type GeminiApiPricing = z.infer<typeof pricingSnapshot>;

export function readGeminiApiPricingSnapshot(
  value: unknown,
): GeminiApiPricing | null {
  const snapshot = pricingSnapshot.safeParse(value);
  if (!snapshot.success) return null;
  const price = snapshot.data;
  if (
    price.searchAllowanceUsd > price.firstTurnMaxUsd ||
    roundUpUsd(price.firstTurnMaxUsd + price.secondTurnMaxUsd) !==
      price.pairMaxUsd
  )
    return null;
  return price;
}

const rate = z
  .string()
  .regex(/^\d+(?:\.\d+)?$/)
  .transform(Number)
  .pipe(z.number().positive());
const catalog = z.object({
  data: z.object({
    endpoints: z.array(z.looseObject({ tag: z.string() })).max(64),
  }),
});
const pinnedEndpoint = z.object({
  name: z.literal(`${PROVIDER_NAME} | ${MODEL}`),
  provider_name: z.literal(PROVIDER_NAME),
  status: z.literal(0),
  native_tools: z.object({
    "openrouter:web_search": z.object({ type: z.literal("google_search") }),
  }),
  pricing: z.object({
    prompt: rate,
    completion: rate,
    web_search: rate,
    request: z.union([z.literal("0"), z.literal(0)]).optional(),
  }),
});

const searchOutputSchema = z.looseObject({
  type: z.enum(["web_search_call", "openrouter:web_search"]),
});
const replayItemSchema = z.discriminatedUnion("type", [
  z.looseObject({
    type: z.literal("message"),
    role: z.literal("assistant"),
    content: z.array(z.unknown()).max(64),
  }),
  z.looseObject({ type: z.literal("reasoning") }),
  searchOutputSchema,
]);
const replaySchema = z.object({
  prompt: z.string().min(1).max(MAX_PROMPT_CHARS),
  instructions: z.string().max(300),
  output: z.array(replayItemSchema).min(1).max(64),
});
export function isGeminiApiAccess(
  access: OpenRouterAccess,
): access is Extract<OpenRouterAccess, { apiKey: string }> {
  // A compatible custom endpoint or gateway cannot attest OpenRouter billing
  // and routing. Never send its credential to the real OpenRouter server.
  return (
    "apiKey" in access &&
    Boolean(access.apiKey.trim()) &&
    (!access.baseURL || access.baseURL.replace(/\/$/, "") === OPENROUTER)
  );
}

async function fetchJson(
  url: string,
  key: string,
  request?: object,
): Promise<unknown> {
  try {
    const headers: Record<string, string> = {
      Accept: "application/json",
      Authorization: `Bearer ${key}`,
    };
    if (request) {
      headers["Content-Type"] = "application/json";
      headers["X-OpenRouter-Metadata"] = "enabled";
    }
    const response = await fetch(url, {
      method: request ? "POST" : "GET",
      headers,
      body: request ? JSON.stringify(request) : undefined,
      // Older Workers reject "error" before fetching. Never forward the key
      // to a redirect target, and reject the redirect with the HTTP check below.
      redirect: "manual",
      signal: AbortSignal.timeout(request ? 90_000 : 10_000),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new ConversationProviderError(
        request && KNOWN_REJECTION_STATUS.has(response.status)
          ? "rejected"
          : "ambiguous",
      );
    }
    const reader = response.body?.getReader();
    if (!reader) throw new ConversationProviderError("ambiguous");
    const decoder = new TextDecoder();
    let bytes = 0;
    let body = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new ConversationProviderError("ambiguous");
      }
      body += decoder.decode(value, { stream: true });
    }
    return JSON.parse(body + decoder.decode()) as unknown;
  } catch (error) {
    if (error instanceof ConversationProviderError) throw error;
    throw new ConversationProviderError("ambiguous");
  }
}

export async function getGeminiApiPricing(
  access: OpenRouterAccess,
  options?: { nativeSearch: false },
): Promise<GeminiApiPricing | null> {
  if (!isGeminiApiAccess(access)) return null;
  try {
    const result = catalog.safeParse(
      await fetchJson(
        `${OPENROUTER}/models/${MODEL}/endpoints`,
        access.apiKey.trim(),
      ),
    );
    if (!result.success) return null;
    const endpoint = pinnedEndpoint.safeParse(
      result.data.data.endpoints.find(({ tag }) => tag === PROVIDER),
    );
    if (!endpoint.success) return null;
    const { pricing } = endpoint.data;
    const completionUsd = pricing.completion * MAX_OUTPUT_TOKENS;
    const searchAllowanceUsd =
      options?.nativeSearch === false
        ? 0
        : roundUpUsd(ESTIMATED_SEARCH_QUERIES * pricing.web_search);
    // UTF-8 bytes overestimate text tokens for the stored replay. Leave room
    // for tool markup, search evidence, and the final diagnostic question.
    const firstTurnMaxUsd = roundUpUsd(
      pricing.prompt * 12_288 + completionUsd + searchAllowanceUsd,
    );
    const secondTurnMaxUsd = roundUpUsd(
      pricing.prompt * (MAX_REPLAY_BYTES + 4_096) + completionUsd,
    );
    return {
      promptUsdPerToken: pricing.prompt,
      completionUsdPerToken: pricing.completion,
      searchUsdPerRequest: pricing.web_search,
      searchAllowanceUsd,
      firstTurnMaxUsd,
      secondTurnMaxUsd,
      pairMaxUsd: roundUpUsd(firstTurnMaxUsd + secondTurnMaxUsd),
    };
  } catch {
    return null;
  }
}

function roundUpUsd(value: number) {
  const micros = value * 1_000_000;
  // Remove floating-point noise around a whole micro-dollar before rounding up.
  return Math.ceil(Number(micros.toFixed(9))) / 1_000_000;
}

function pricePerMillion(ratePerToken: number) {
  // The wire contract expects a decimal string in dollars per million tokens.
  return (ratePerToken * 1_000_000)
    .toFixed(12)
    .replace(/0+$/, "")
    .replace(/\.$/, "");
}

function requestFields(price: GeminiApiPricing | undefined) {
  const approvedPrice = readGeminiApiPricingSnapshot(price);
  if (!approvedPrice) throw new ConversationProviderError("rejected");
  return {
    model: MODEL,
    provider: {
      only: [PROVIDER],
      order: [PROVIDER],
      allow_fallbacks: false,
      max_price: {
        prompt: pricePerMillion(approvedPrice.promptUsdPerToken),
        completion: pricePerMillion(approvedPrice.completionUsdPerToken),
        ...(approvedPrice.searchAllowanceUsd === 0 ? { request: "0" } : {}),
      },
    },
    plugins: [{ id: "web", enabled: false }],
    max_output_tokens: MAX_OUTPUT_TOKENS,
    reasoning: { effort: "low" },
    truncation: "disabled",
    store: false,
    stream: false,
    parallel_tool_calls: false,
  };
}

const generationChargeSchema = z.object({
  data: z.object({ id: receiptSchema, total_cost: costSchema }),
});

async function generationCharge(key: string, receipt: string) {
  try {
    const url = `${OPENROUTER}/generation?id=${encodeURIComponent(receipt)}`;
    const parsed = generationChargeSchema.safeParse(await fetchJson(url, key));
    return parsed.success && parsed.data.data.id === receipt
      ? parsed.data.data.total_cost
      : null;
  } catch {
    // Metadata can lag generation. A missing receipt is an unknown charge.
    return null;
  }
}

async function generate(access: OpenRouterAccess, request: object) {
  if (!isGeminiApiAccess(access))
    throw new ConversationProviderError("rejected");
  const key = access.apiKey.trim();
  const result = readGeminiApiResponse(
    await fetchJson(`${OPENROUTER}/responses`, key, request),
  );
  if (!result) throw new ConversationProviderError("ambiguous");
  const { receipt, costUsd } = result.reply;
  if (costUsd !== null || !receipt) return result;
  return {
    ...result,
    reply: { ...result.reply, costUsd: await generationCharge(key, receipt) },
  };
}

function usedSearch({
  reply,
  output,
  pipeline,
}: Awaited<ReturnType<typeof generate>>) {
  return (
    pipeline.pluginSearch ||
    pipeline.serverTools ||
    (reply.searchRequests ?? 0) > 0 ||
    output.some((item) => searchOutputSchema.safeParse(item).success)
  );
}

export async function startGeminiApiConversation(input: {
  access: OpenRouterAccess;
  prompt: string;
  language: string;
  country: string;
  price?: GeminiApiPricing;
  nativeSearch?: false;
}) {
  const nativeSearch = input.nativeSearch !== false;
  if (
    !input.prompt.trim() ||
    input.prompt.length > MAX_PROMPT_CHARS ||
    input.language !== "es" ||
    input.country.toLowerCase() !== "es" ||
    !input.price ||
    input.price.searchAllowanceUsd > 0 !== nativeSearch
  ) {
    throw new ConversationProviderError("rejected");
  }
  const instructions = nativeSearch
    ? "Responde en español para alguien en España. Utiliza la búsqueda web cuando haga falta y cita las fuentes que uses."
    : "Responde en español para alguien en España. No busques en la web. Indica qué información no puedes verificar.";
  const response = await generate(input.access, {
    ...requestFields(input.price),
    instructions,
    input: [{ role: "user", content: input.prompt }],
    ...(nativeSearch
      ? {
          tools: [
            {
              type: "openrouter:web_search",
              parameters: {
                engine: "native",
                user_location: { type: "approximate", country: "ES" },
              },
            },
          ],
          max_tool_calls: 1,
          include: [
            "reasoning.encrypted_content",
            "web_search_call.action.sources",
          ],
        }
      : {
          tools: [],
          tool_choice: "none",
          include: ["reasoning.encrypted_content"],
        }),
  });
  const { reply, output, completed, hasAssistantText, pipeline } = response;
  const context = replaySchema.safeParse({
    prompt: input.prompt,
    instructions,
    output,
  });
  const replay = context.success ? JSON.stringify(context.data) : "";
  const eligible =
    completed &&
    hasAssistantText &&
    !pipeline.compressed &&
    (nativeSearch
      ? !pipeline.pluginSearch && !pipeline.sdkSearch
      : !usedSearch(response)) &&
    reply.answer.answerMarkdown &&
    isExpectedGeminiApiIdentity(reply) &&
    replay &&
    new TextEncoder().encode(replay).byteLength <= MAX_REPLAY_BYTES;
  return { ...reply, ...(eligible ? { continuationContext: replay } : {}) };
}

export async function continueGeminiApiConversation(input: {
  access: OpenRouterAccess;
  prompt: string;
  context: string;
  price?: GeminiApiPricing;
}) {
  let context: z.infer<typeof replaySchema>;
  try {
    if (
      !input.prompt.trim() ||
      new TextEncoder().encode(input.prompt).byteLength > 3_900 ||
      new TextEncoder().encode(input.context).byteLength > MAX_REPLAY_BYTES
    ) {
      throw new ConversationProviderError("rejected");
    }
    context = replaySchema.parse(JSON.parse(input.context));
    if (!context.output.some((item) => item.type === "message")) {
      throw new ConversationProviderError("rejected");
    }
  } catch {
    throw new ConversationProviderError("rejected");
  }
  const response = await generate(input.access, {
    ...requestFields(input.price),
    instructions: `${context.instructions} Esta vez responde sobre tu respuesta anterior y usa solo la evidencia ya disponible. Distingue las fuentes consultadas de las sugeridas. Indica cómo comprobar cada mejora.`,
    input: [
      { role: "user", content: context.prompt },
      ...context.output,
      { role: "user", content: input.prompt },
    ],
    tools: [],
    tool_choice: "none",
  });
  return response.completed &&
    !usedSearch(response) &&
    !response.pipeline.compressed
    ? response.reply
    : { ...response.reply, answer: normalizeAiAnswer(null, []) };
}
