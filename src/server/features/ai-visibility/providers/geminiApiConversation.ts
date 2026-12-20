import { z } from "zod";
import type { DiagnosticApiEngine } from "@/shared/ai-visibility";
import type { OpenRouterAccess } from "@/server/lib/openrouter";
import { normalizeAiAnswer } from "./dataforseoEvidence";
import { ConversationProviderError } from "./conversationProviderError";
import { openRouterConversationProfiles } from "./geminiApiEvidence";

import {
  fetchOpenRouterJson,
  generateOpenRouterResponse,
  isGeminiApiAccess,
  OPENROUTER,
} from "./openRouterConversationTransport";

import {
  acceptsFollowupPrompt,
  buildResponseReplay,
  MAX_OPENAI_DIAGNOSTIC_REPLAY_BYTES,
  MAX_PROMPT_CHARS,
  MAX_REPLAY_BYTES,
  parseResponseReplay,
  usedSearch,
  verifiedNativeSearch,
} from "./openRouterResponseReplay";
import {
  continueGeminiNativeChat,
  isGeminiNativeChatContext,
  startGeminiNativeChat,
} from "./geminiNativeChat";

export { isGeminiApiAccess } from "./openRouterConversationTransport";
export { isExpectedGeminiApiIdentity } from "./geminiApiEvidence";

const MAX_OUTPUT_TOKENS = 2_048;
const MAX_GEMINI_DIAGNOSTIC_OUTPUT_TOKENS = 4_096;
const REPLAY_PROMPT_ALLOWANCE = 4_096;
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
  representativeDiagnostic: z.enum(["gemini_4096", "openai_65536"]).optional(),
});
export type GeminiApiPricing = z.infer<typeof pricingSnapshot>;

const diagnosticPolicy = {
  gemini_api: "gemini_4096",
  openai_api: "openai_65536",
} as const;
type DiagnosticPolicy = NonNullable<
  GeminiApiPricing["representativeDiagnostic"]
>;

export function continuationLimits(diagnostic?: DiagnosticPolicy) {
  return {
    replayBytes:
      diagnostic === "openai_65536"
        ? MAX_OPENAI_DIAGNOSTIC_REPLAY_BYTES
        : MAX_REPLAY_BYTES,
    outputTokens:
      diagnostic === "gemini_4096"
        ? MAX_GEMINI_DIAGNOSTIC_OUTPUT_TOKENS
        : MAX_OUTPUT_TOKENS,
  };
}

function secondTurnReserve(
  promptUsdPerToken: number,
  completionUsdPerToken: number,
  diagnostic?: DiagnosticPolicy,
) {
  const { replayBytes, outputTokens } = continuationLimits(diagnostic);
  // UTF-8 bytes overestimate replay text tokens. Reserve room for framing
  // and the follow-up question in addition to the complete replay.
  return roundUpUsd(
    promptUsdPerToken * (replayBytes + REPLAY_PROMPT_ALLOWANCE) +
      completionUsdPerToken * outputTokens,
  );
}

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
  const diagnostic = price.representativeDiagnostic;
  if (diagnostic) {
    const { model, provider } =
      openRouterConversationProfiles[
        diagnostic === "gemini_4096" ? "gemini_api" : "openai_api"
      ];
    if (
      price.route?.model !== model ||
      price.route.provider !== provider ||
      price.searchAllowanceUsd <= 0 ||
      price.secondTurnMaxUsd <
        secondTurnReserve(
          price.promptUsdPerToken,
          price.completionUsdPerToken,
          diagnostic,
        )
    )
      return null;
  }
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

export async function getGeminiApiPricing(
  access: OpenRouterAccess,
  options?: {
    nativeSearch?: false;
    engine?: DiagnosticApiEngine;
    representativeDiagnostic?: true;
  },
): Promise<GeminiApiPricing | null> {
  if (!isGeminiApiAccess(access)) return null;
  const engine = options?.engine ?? "gemini_api";
  const profile = openRouterConversationProfiles[engine];
  const diagnostic =
    options?.representativeDiagnostic && options.nativeSearch !== false
      ? diagnosticPolicy[engine]
      : undefined;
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
    const firstTurnMaxUsd = roundUpUsd(
      pricing.prompt * 12_288 + completionUsd + searchAllowanceUsd,
    );
    const secondTurnMaxUsd = secondTurnReserve(
      pricing.prompt,
      pricing.completion,
      diagnostic,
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
      ...(diagnostic && { representativeDiagnostic: diagnostic }),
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
  turn: "first" | "second",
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
    max_output_tokens:
      turn === "second"
        ? continuationLimits(approvedPrice.representativeDiagnostic)
            .outputTokens
        : MAX_OUTPUT_TOKENS,
    reasoning: { effort: "low" },
    truncation: "disabled",
    store: false,
    stream: false,
    parallel_tool_calls: false,
  };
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
  const fields = requestFields(input.price, engine, "first");
  if (engine === "gemini_api" && nativeSearch && input.requireNativeSearch)
    return startGeminiNativeChat(
      input.access,
      fields,
      input.prompt,
      instructions,
    );
  const response = await generateOpenRouterResponse(input.access, engine, 1, {
    ...fields,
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
            ...(engine === "openai_api"
              ? []
              : ["web_search_call.action.sources"]),
          ],
        }
      : {
          tools: [],
          tool_choice: "none",
          include: ["reasoning.encrypted_content"],
        }),
  });
  return {
    ...response.reply,
    nativeSearchUsed: verifiedNativeSearch(response, engine),
    ...buildResponseReplay(response, engine, input.prompt, instructions, {
      nativeSearch,
      maxReplayBytes: continuationLimits(input.price.representativeDiagnostic)
        .replayBytes,
    }),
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
  if (!acceptsFollowupPrompt(input.prompt))
    throw new ConversationProviderError("rejected");
  const fields = requestFields(input.price, engine, "second");
  const instructions =
    "Responde en español para alguien en España. Responde sobre tu respuesta anterior y usa solo la evidencia ya disponible. No busques en la web. Distingue las fuentes consultadas de las sugeridas. Indica cómo comprobar cada mejora.";
  if (engine === "gemini_api" && isGeminiNativeChatContext(input.context))
    return continueGeminiNativeChat(
      input.access,
      fields,
      input.context,
      input.prompt,
      instructions,
    );
  const context = parseResponseReplay(
    input.context,
    engine,
    continuationLimits(input.price?.representativeDiagnostic).replayBytes,
  );
  if (!context) throw new ConversationProviderError("rejected");
  const response = await generateOpenRouterResponse(input.access, engine, 2, {
    ...fields,
    instructions,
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
