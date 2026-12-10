import { z } from "zod";
import type { DiagnosticApiEngine } from "@/shared/ai-visibility";
import type { OpenRouterAccess } from "@/server/lib/openrouter";
import { normalizeAiAnswer } from "./dataforseoEvidence";
import { ConversationProviderError } from "./conversationProviderError";
import {
  isExpectedGeminiApiIdentity,
  openRouterConversationProfiles,
} from "./geminiApiEvidence";

import {
  fetchOpenRouterJson,
  generateOpenRouterResponse,
  isGeminiApiAccess,
  OPENROUTER,
} from "./openRouterConversationTransport";

export { isGeminiApiAccess } from "./openRouterConversationTransport";
export { isExpectedGeminiApiIdentity } from "./geminiApiEvidence";

const MAX_OUTPUT_TOKENS = 2_048;
const MAX_PROMPT_CHARS = 2_000;
const MAX_REPLAY_BYTES = 16_384;
// Native search can fan out. This is an admission allowance, not a
// provider-side hard limit on queries or the final charge.
const ESTIMATED_SEARCH_QUERIES = 3;

const pricingSnapshot = z.object({
  // Older Gemini jobs stored the price before the route was included.
  route: z.object({ model: z.string(), provider: z.string() }).optional(),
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
  name: z.string(),
  provider_name: z.string(),
  status: z.literal(0),
  native_tools: z.object({
    "openrouter:web_search": z.object({ type: z.string() }),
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
const completedSearchOutputSchema = searchOutputSchema.extend({
  type: z.literal("web_search_call"),
  status: z.literal("completed"),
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
  engine: z.enum(["gemini_api", "openai_api"]).default("gemini_api"),
  prompt: z.string().min(1).max(MAX_PROMPT_CHARS),
  instructions: z.string().max(300),
  output: z.array(replayItemSchema).min(1).max(64),
});
export async function getGeminiApiPricing(
  access: OpenRouterAccess,
  options?: { nativeSearch?: false; engine?: DiagnosticApiEngine },
): Promise<GeminiApiPricing | null> {
  if (!isGeminiApiAccess(access)) return null;
  const profile =
    openRouterConversationProfiles[options?.engine ?? "gemini_api"];
  try {
    const result = catalog.safeParse(
      await fetchOpenRouterJson(
        `${OPENROUTER}/models/${profile.model}/endpoints`,
        access.apiKey.trim(),
      ),
    );
    if (!result.success) return null;
    const endpoint = pinnedEndpoint.safeParse(
      result.data.data.endpoints.find(({ tag }) => tag === profile.provider),
    );
    if (
      !endpoint.success ||
      endpoint.data.name !== `${profile.providerName} | ${profile.model}` ||
      endpoint.data.provider_name !== profile.providerName ||
      endpoint.data.native_tools["openrouter:web_search"].type !==
        profile.searchType
    )
      return null;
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
      route: { model: profile.model, provider: profile.provider },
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

function requestFields(
  price: GeminiApiPricing | undefined,
  engine: DiagnosticApiEngine,
) {
  const profile = openRouterConversationProfiles[engine];
  const approvedPrice = readGeminiApiPricingSnapshot(price);
  if (
    !approvedPrice ||
    (approvedPrice.route
      ? approvedPrice.route.model !== profile.model ||
        approvedPrice.route.provider !== profile.provider
      : engine !== "gemini_api")
  )
    throw new ConversationProviderError("rejected");
  return {
    model: profile.model,
    ...(engine === "openai_api" ? { service_tier: "default" } : {}),
    provider: {
      only: [profile.provider],
      order: [profile.provider],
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

function usedSearch({
  reply,
  output,
  pipeline,
}: Awaited<ReturnType<typeof generateOpenRouterResponse>>) {
  return (
    pipeline.pluginSearch ||
    pipeline.serverTools ||
    pipeline.toolCallsExecuted ||
    (reply.searchRequests ?? 0) > 0 ||
    output.some((item) => searchOutputSchema.safeParse(item).success)
  );
}

function verifiedNativeSearch(
  {
    reply,
    output,
    pipeline,
  }: Awaited<ReturnType<typeof generateOpenRouterResponse>>,
  engine: DiagnosticApiEngine,
) {
  const nativeSearchCall = output.some(
    (item) => completedSearchOutputSchema.safeParse(item).success,
  );
  return (
    isExpectedGeminiApiIdentity(reply, engine) &&
    !pipeline.pluginSearch &&
    !pipeline.sdkSearch &&
    (nativeSearchCall ||
      ((reply.searchRequests ?? 0) > 0 &&
        (pipeline.nativeSearch ||
          (!pipeline.serverTools && !pipeline.toolCallsExecuted))))
  );
}

export async function startGeminiApiConversation(input: {
  access: OpenRouterAccess;
  prompt: string;
  language: string;
  country: string;
  price?: GeminiApiPricing;
  nativeSearch?: false;
  requireNativeSearch?: boolean;
  engine?: DiagnosticApiEngine;
}) {
  const engine = input.engine ?? "gemini_api";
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
    ? input.requireNativeSearch
      ? "Responde en español para alguien en España. Antes de responder usa la búsqueda web y cita las fuentes que hayas consultado."
      : "Responde en español para alguien en España. Utiliza la búsqueda web cuando haga falta y cita las fuentes que uses."
    : "Responde en español para alguien en España. No busques en la web. Indica qué información no puedes verificar.";
  const response = await generateOpenRouterResponse(input.access, engine, {
    ...requestFields(input.price, engine),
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
  const nativeSearchUsed = verifiedNativeSearch(response, engine);
  const context = replaySchema.safeParse({
    engine,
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
    isExpectedGeminiApiIdentity(reply, engine) &&
    replay &&
    new TextEncoder().encode(replay).byteLength <= MAX_REPLAY_BYTES;
  return {
    ...reply,
    nativeSearchUsed,
    ...(eligible ? { continuationContext: replay } : {}),
  };
}

export async function continueGeminiApiConversation(input: {
  access: OpenRouterAccess;
  prompt: string;
  context: string;
  price?: GeminiApiPricing;
  engine?: DiagnosticApiEngine;
}) {
  const engine = input.engine ?? "gemini_api";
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
    if (
      context.engine !== engine ||
      !context.output.some((item) => item.type === "message")
    ) {
      throw new ConversationProviderError("rejected");
    }
  } catch {
    throw new ConversationProviderError("rejected");
  }
  const response = await generateOpenRouterResponse(input.access, engine, {
    ...requestFields(input.price, engine),
    instructions: `${context.instructions} Esta vez responde sobre tu respuesta anterior y usa solo la evidencia ya disponible. Distingue las fuentes consultadas de las sugeridas. Indica cómo comprobar cada mejora.`,
    input: [
      { role: "user", content: context.prompt },
      ...context.output,
      { role: "user", content: input.prompt },
    ],
    tools: [],
    tool_choice: "none",
  });
  const answer =
    response.completed && !usedSearch(response) && !response.pipeline.compressed
      ? response.reply.answer
      : normalizeAiAnswer(null, []);
  return {
    ...response.reply,
    answer,
    nativeSearchUsed: verifiedNativeSearch(response, engine),
  };
}
