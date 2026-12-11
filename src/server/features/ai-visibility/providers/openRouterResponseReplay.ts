import { z } from "zod";
import type { DiagnosticApiEngine } from "@/shared/ai-visibility";
import { isExpectedGeminiApiIdentity } from "./geminiApiEvidence";
import type { generateOpenRouterResponse } from "./openRouterConversationTransport";

export const MAX_PROMPT_CHARS = 2_000;
export const MAX_REPLAY_BYTES = 16_384;
export const MAX_OPENAI_DIAGNOSTIC_REPLAY_BYTES = 65_536;
const MAX_FOLLOWUP_BYTES = 3_900;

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
export function usedSearch({
  reply,
  output,
  pipeline,
}: Awaited<ReturnType<typeof generateOpenRouterResponse>>) {
  return (
    pipeline.pluginSearch ||
    pipeline.serverTools ||
    pipeline.orchestratedToolCalls ||
    (reply.searchRequests ?? 0) > 0 ||
    output.some((item) => searchOutputSchema.safeParse(item).success)
  );
}

export function verifiedNativeSearch(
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
          (!pipeline.serverTools && !pipeline.orchestratedToolCalls))))
  );
}

export function continuationIssueFor(
  response: Awaited<ReturnType<typeof generateOpenRouterResponse>>,
  engine: DiagnosticApiEngine,
  nativeSearch: boolean,
): string | null {
  const { reply, completed, hasAssistantText, pipeline } = response;
  if (!isExpectedGeminiApiIdentity(reply, engine))
    return "OpenRouter did not confirm the requested model or provider.";
  if (!completed) return "OpenRouter did not complete the first response.";
  if (!hasAssistantText || !reply.answer.answerMarkdown)
    return "OpenRouter did not return assistant text that can be replayed.";
  if (pipeline.compressed)
    return "OpenRouter compressed the conversation context.";
  if (
    nativeSearch
      ? pipeline.pluginSearch || pipeline.sdkSearch
      : usedSearch(response)
  )
    return "OpenRouter used an unexpected search route.";
  return null;
}

export function encodeReplayContext(
  context: object,
  maxReplayBytes = MAX_REPLAY_BYTES,
): {
  continuationContext?: string;
  continuationIssue?: string;
} {
  const replay = JSON.stringify(context);
  if (new TextEncoder().encode(replay).byteLength > maxReplayBytes)
    return {
      continuationIssue:
        "OpenRouter returned history larger than the approved replay limit.",
    };
  return { continuationContext: replay };
}

export function buildResponseReplay(
  response: Awaited<ReturnType<typeof generateOpenRouterResponse>>,
  engine: DiagnosticApiEngine,
  prompt: string,
  instructions: string,
  options: { nativeSearch: boolean; maxReplayBytes: number },
) {
  const { nativeSearch, maxReplayBytes } = options;
  const continuationIssue = continuationIssueFor(
    response,
    engine,
    nativeSearch,
  );
  if (continuationIssue) return { continuationIssue };
  const { output } = response;
  const context = replaySchema.safeParse({
    engine,
    prompt,
    instructions,
    output,
  });
  if (!context.success)
    return {
      continuationIssue:
        "OpenRouter returned history in a format that cannot be replayed.",
    };
  return encodeReplayContext(context.data, maxReplayBytes);
}

export function acceptsFollowupPrompt(prompt: string) {
  return (
    !!prompt.trim() &&
    new TextEncoder().encode(prompt).byteLength <= MAX_FOLLOWUP_BYTES
  );
}

export function parseResponseReplay(
  context: string,
  engine: DiagnosticApiEngine,
  maxReplayBytes = MAX_REPLAY_BYTES,
) {
  const replay = replaySchema.safeParse(
    parseReplayJson(context, maxReplayBytes),
  ).data;
  return replay?.engine === engine &&
    replay.output.some(({ type }) => type === "message")
    ? replay
    : null;
}

export function parseReplayJson(
  context: string,
  maxReplayBytes = MAX_REPLAY_BYTES,
): unknown {
  if (new TextEncoder().encode(context).byteLength > maxReplayBytes)
    return null;
  try {
    return JSON.parse(context) as unknown;
  } catch {
    return null;
  }
}
