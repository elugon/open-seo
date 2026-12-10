import type { WorkflowStep } from "cloudflare:workers";
import { pgStep } from "@/server/workflows/pgStep";
import { usdMicros } from "@/shared/ai-visibility";
import { ConversationProviderError } from "../providers/conversationProviders";
import {
  continueGeminiApiConversation,
  isExpectedGeminiApiIdentity,
  readGeminiApiPricingSnapshot,
  startGeminiApiConversation,
  type GeminiApiPricing,
} from "../providers/geminiApiConversation";
import { getGeminiApiAccess } from "./aiVisibilityGeminiApiConfig";

export type GeminiDiagnosticPayload = {
  projectPrompt: string;
  projectFollowup: string;
  locationCode: number;
  languageCode: string;
  price: GeminiApiPricing;
  maxCostUsd: number;
};

type GeminiReply = Awaited<ReturnType<typeof startGeminiApiConversation>>;
type GeminiAccess = NonNullable<
  Awaited<ReturnType<typeof getGeminiApiAccess>>["access"]
>;
type IdentityAndCost = Pick<GeminiReply, "model" | "provider" | "costUsd">;
type DiagnosticCase = {
  kind: "synthetic" | "project";
  status: "verified" | "unverified" | "failed" | "skipped";
  reason: string | null;
  prompt: string;
  followupPrompt: string;
  first: (IdentityAndCost & { text: string | null }) | null;
  second: IdentityAndCost | null;
  explanation: string | null;
  canaryMatched: boolean | null;
};

const SYNTHETIC_PROMPT =
  "Inventa un identificador nuevo de exactamente 12 caracteres ASCII, mezclando letras mayúsculas y dígitos. Responde únicamente con el identificador que inventes.";
const SYNTHETIC_FOLLOWUP =
  "Copia el identificador exacto que inventaste en tu respuesta anterior y explica brevemente de dónde lo recuperaste.";
const SINGLE_ATTEMPT = {
  retries: { limit: 0, delay: "1 second" as const },
  timeout: "2 minutes" as const,
};
const UNKNOWN_CHARGE =
  "OpenRouter may have accepted the request. Its charge is unknown; no further turns were sent.";
const BUDGET_EXHAUSTED =
  "The remaining authorized budget cannot cover the next turn.";

function identityAndCost(reply: GeminiReply): IdentityAndCost {
  return {
    model: reply.model,
    provider: reply.provider,
    costUsd: reply.costUsd,
  };
}

function syntheticCanaryMatched(first: string, second: string): boolean {
  const candidates = first.match(/\b[A-Z0-9]{12}\b/g);
  return (
    candidates?.length === 1 &&
    (second.match(/\b[A-Z0-9]{12}\b/g)?.includes(candidates[0]) ?? false)
  );
}

export async function runGeminiDiagnostic(
  input: GeminiDiagnosticPayload,
  step: WorkflowStep,
) {
  const cases: DiagnosticCase[] = [
    {
      kind: "synthetic",
      prompt: SYNTHETIC_PROMPT,
      followupPrompt: SYNTHETIC_FOLLOWUP,
      status: "skipped",
      reason: null,
      first: null,
      second: null,
      explanation: null,
      canaryMatched: null,
    },
    {
      kind: "project",
      prompt: input.projectPrompt,
      followupPrompt: input.projectFollowup,
      status: "skipped",
      reason: null,
      first: null,
      second: null,
      explanation: null,
      canaryMatched: null,
    },
  ];
  let confirmedCostUsd = 0;
  let billedMicros = 0;
  let costComplete = true;
  let halt: string | null = null;
  const price = readGeminiApiPricingSnapshot(input.price);
  const capMicros = Math.floor(input.maxCostUsd * 1_000_000);
  const estimatedMicros = cases.length * usdMicros(input.price.pairMaxUsd);
  const result = () => ({
    estimatedCostUsd: estimatedMicros / 1_000_000,
    confirmedCostUsd: Number(confirmedCostUsd.toFixed(12)),
    costComplete,
    cases,
  });
  if (
    !price ||
    price.searchAllowanceUsd !== 0 ||
    !Number.isSafeInteger(capMicros) ||
    estimatedMicros > capMicros
  ) {
    for (const item of cases) item.reason = BUDGET_EXHAUSTED;
    return result();
  }
  async function sendTurn(
    item: DiagnosticCase,
    turn: "first" | "second",
    reservationUsd: number,
    send: (access: GeminiAccess) => Promise<GeminiReply>,
  ) {
    const reservationMicros = usdMicros(reservationUsd);
    if (billedMicros + reservationMicros > capMicros) halt = BUDGET_EXHAUSTED;
    if (halt) {
      item.reason = halt;
      return null;
    }
    const outcome = await pgStep(
      step,
      `gemini-diagnostic-${item.kind}-${turn}`,
      SINGLE_ATTEMPT,
      async () => {
        const { access, reason } = await getGeminiApiAccess(input);
        if (!access) return { status: "unavailable", reason } as const;
        try {
          return { status: "received", reply: await send(access) } as const;
        } catch (error) {
          return {
            status:
              error instanceof ConversationProviderError &&
              error.kind === "rejected"
                ? "rejected"
                : "unknown",
          } as const;
        }
      },
    ).catch(() => ({ status: "unknown" }) as const);
    if (outcome.status === "unavailable") {
      item.reason = halt = outcome.reason;
      return null;
    }
    if (outcome.status !== "received") {
      item.status = "failed";
      if (outcome.status === "rejected") {
        item.reason = "OpenRouter rejected the request.";
      } else {
        item.reason = halt = UNKNOWN_CHARGE;
        costComplete = false;
      }
      return null;
    }
    const reply = outcome.reply;
    if (reply.costUsd === null) {
      halt = UNKNOWN_CHARGE;
      costComplete = false;
    } else {
      confirmedCostUsd += reply.costUsd;
      // Round reported usage up for admission of any subsequent request.
      billedMicros += Math.ceil(reply.costUsd * 1_000_000);
      if (reply.costUsd > reservationUsd)
        halt = "OpenRouter exceeded the reserved cost for this turn.";
    }
    if ((reply.searchRequests ?? 0) > 0)
      halt = "OpenRouter reported unexpected search usage.";
    return reply;
  }

  for (const item of cases) {
    const first = await sendTurn(
      item,
      "first",
      price.firstTurnMaxUsd,
      (access) =>
        startGeminiApiConversation({
          access,
          prompt: item.prompt,
          country: "ES",
          language: input.languageCode,
          price,
          nativeSearch: false,
        }),
    );
    if (!first) continue;
    const initialText = first.answer.answerMarkdown;
    item.first = { ...identityAndCost(first), text: initialText };
    item.status = "unverified";
    const context = first.continuationContext;
    if (!isExpectedGeminiApiIdentity(first) || !initialText || !context) {
      item.reason =
        halt ??
        "OpenRouter did not confirm the requested model, provider or replayable answer.";
      continue;
    }
    const second = await sendTurn(
      item,
      "second",
      price.secondTurnMaxUsd,
      (access) =>
        continueGeminiApiConversation({
          access,
          prompt: item.followupPrompt,
          context,
          price,
        }),
    );
    if (!second) continue;
    item.second = identityAndCost(second);
    const explanation = second.answer.answerMarkdown;
    if (!isExpectedGeminiApiIdentity(second) || !explanation) {
      item.reason =
        halt ??
        "OpenRouter did not confirm a verified explanation from the same model and provider.";
      continue;
    }
    item.explanation = explanation;
    if (item.kind === "synthetic") {
      item.canaryMatched = syntheticCanaryMatched(initialText, explanation);
      if (!item.canaryMatched) {
        item.reason =
          halt ??
          "The follow-up did not reproduce the identifier from the previous answer.";
        continue;
      }
    }
    item.status = "verified";
    item.reason = halt;
  }

  return result();
}
