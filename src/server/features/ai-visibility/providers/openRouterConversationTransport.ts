import { z } from "zod";
import type { OpenRouterAccess } from "@/server/lib/openrouter";
import type { DiagnosticApiEngine } from "@/shared/ai-visibility";
import { ConversationProviderError } from "./conversationProviderError";
import {
  costSchema,
  readGeminiApiResponse,
  receiptSchema,
} from "./geminiApiEvidence";

export const OPENROUTER = "https://openrouter.ai/api/v1";
const MAX_RESPONSE_BYTES = 512_000;
const KNOWN_REJECTION_STATUS = new Set([
  400, 401, 402, 403, 404, 405, 413, 422, 429,
]);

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

export async function fetchOpenRouterJson(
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

const generationChargeSchema = z.object({
  data: z.object({ id: receiptSchema, total_cost: costSchema }),
});

export async function getOpenRouterGenerationCharge(
  access: OpenRouterAccess,
  receipt: string,
) {
  if (!isGeminiApiAccess(access) || !receiptSchema.safeParse(receipt).success)
    return null;
  const key = access.apiKey.trim();
  try {
    const url = `${OPENROUTER}/generation?id=${encodeURIComponent(receipt)}`;
    const parsed = generationChargeSchema.safeParse(
      await fetchOpenRouterJson(url, key),
    );
    return parsed.success && parsed.data.data.id === receipt
      ? parsed.data.data.total_cost
      : null;
  } catch {
    // Metadata can lag generation. A missing receipt is an unknown charge.
    return null;
  }
}

export async function generateOpenRouterResponse(
  access: OpenRouterAccess,
  engine: DiagnosticApiEngine,
  step: 1 | 2,
  request: object,
) {
  if (!isGeminiApiAccess(access))
    throw new ConversationProviderError("rejected");
  const key = access.apiKey.trim();
  const result = readGeminiApiResponse(
    await fetchOpenRouterJson(`${OPENROUTER}/responses`, key, request),
    engine,
    step,
    "responses",
  );
  if (!result) throw new ConversationProviderError("ambiguous");
  const { receipt, costUsd } = result.reply;
  if (costUsd !== null || !receipt) return result;
  return {
    ...result,
    reply: {
      ...result.reply,
      costUsd: await getOpenRouterGenerationCharge(access, receipt),
    },
  };
}
