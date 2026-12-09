import { z } from "zod";
import { normalizeAiAnswer } from "./dataforseoEvidence";

export const geminiApiModel = "google/gemini-3.8-flash-20260902";
export const geminiApiProvider = "google-ai-studio";
export const geminiApiProviderName = "Google AI Studio";

const identifier = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[\w .:/-]+$/);
export const receiptSchema = z.string().regex(/^[\w-]{1,160}$/);
export const costSchema = z.number().nonnegative();
const responseSchema = z.object({
  id: z.unknown().optional(),
  status: z.enum([
    "completed",
    "incomplete",
    "failed",
    "cancelled",
    "queued",
    "in_progress",
  ]),
  model: z.unknown().optional(),
  provider: z.unknown().optional(),
  openrouter_metadata: z.unknown().optional(),
  output: z.array(z.unknown()).max(64).default([]),
  output_text: z.unknown().optional(),
  usage: z.unknown().optional(),
});
const selectedRouteSchema = z.object({
  endpoints: z.object({
    available: z
      .array(
        z.object({
          selected: z.boolean().optional(),
          provider: identifier,
          model: identifier,
        }),
      )
      .max(64),
  }),
});
const pipelineSchema = z.object({
  pipeline: z
    .array(
      z.object({
        type: z.string(),
        name: z.string(),
        data: z.object({ mode: z.string().optional() }).optional(),
      }),
    )
    .max(64),
});
const responseTextSchema = z.string().max(512_000);
const messageSchema = z.object({
  type: z.literal("message"),
  role: z.literal("assistant"),
  content: z.array(z.unknown()).max(64),
});
const textPartSchema = z.object({
  type: z.literal("output_text"),
  text: responseTextSchema,
  annotations: z.array(z.unknown()).max(500).optional(),
});
const citationSchema = z.object({
  type: z.literal("url_citation"),
  url: z.string().max(16_384),
  title: z.string().max(1_000).nullish(),
});
const usageSchema = z.object({
  cost: z.unknown().optional(),
  server_tool_use_details: z.unknown().optional(),
});
const searchUsageSchema = z.object({
  web_search_requests: z.number().int().nonnegative(),
});

export function isExpectedGeminiApiIdentity(identity: {
  model: string | null;
  provider: string | null;
}) {
  return (
    identity.model === geminiApiModel &&
    (identity.provider === geminiApiProviderName ||
      identity.provider === geminiApiProvider)
  );
}

function routingIdentity(response: z.infer<typeof responseSchema>) {
  const evidence = selectedRouteSchema.safeParse(response.openrouter_metadata);
  const routes = evidence.success
    ? evidence.data.endpoints.available.filter(({ selected }) => selected)
    : [];
  const selected = routes.length === 1 ? routes[0] : undefined;
  const reportedModel = identifier.safeParse(response.model).data ?? null;
  const reportedProvider = identifier.safeParse(response.provider).data ?? null;
  if (routes.length > 1) return { model: reportedModel, provider: null };
  const routeProvider = selected?.provider ?? null;
  const provider = routeProvider ?? reportedProvider;
  if (
    routeProvider &&
    reportedProvider &&
    routeProvider !== reportedProvider &&
    !(
      isExpectedGeminiApiIdentity({
        model: geminiApiModel,
        provider: routeProvider,
      }) &&
      isExpectedGeminiApiIdentity({
        model: geminiApiModel,
        provider: reportedProvider,
      })
    )
  ) {
    return { model: reportedModel, provider: null };
  }
  // The catalog uses an undated canonical ID. Accept a dated version only
  // when the response or the actually selected route attests it.
  const canonicalModel = geminiApiModel.slice(0, -9);
  const model =
    reportedModel === canonicalModel && selected?.model === geminiApiModel
      ? geminiApiModel
      : (reportedModel ?? selected?.model ?? null);
  const conflictingRoute =
    selected &&
    selected.model !== geminiApiModel &&
    selected.model !== canonicalModel;
  return {
    model:
      conflictingRoute && model === geminiApiModel ? selected.model : model,
    provider,
  };
}

export function readGeminiApiResponse(raw: unknown) {
  const parsed = responseSchema.safeParse(raw);
  if (!parsed.success) return null;
  const response = parsed.data;
  const textParts = response.output.flatMap((item) => {
    const message = messageSchema.safeParse(item);
    if (!message.success) return [];
    return message.data.content.flatMap((part) => {
      const text = textPartSchema.safeParse(part);
      return text.success ? [text.data] : [];
    });
  });
  const answer = normalizeAiAnswer(
    textParts.length
      ? textParts.map(({ text }) => text).join("\n\n")
      : (responseTextSchema.safeParse(response.output_text).data ?? null),
    textParts.flatMap(({ annotations }) =>
      (annotations ?? []).flatMap((annotation) => {
        const citation = citationSchema.safeParse(annotation);
        return citation.success ? [citation.data] : [];
      }),
    ),
  );
  const usage = usageSchema.safeParse(response.usage).data;
  const receipt = receiptSchema.safeParse(response.id).data;
  const pipeline =
    pipelineSchema.safeParse(response.openrouter_metadata).data?.pipeline ?? [];
  return {
    reply: {
      ...routingIdentity(response),
      answer,
      costUsd: costSchema.safeParse(usage?.cost).data ?? null,
      receipt,
      searchRequests:
        searchUsageSchema.safeParse(usage?.server_tool_use_details).data
          ?.web_search_requests ?? null,
    },
    pipeline: {
      compressed: pipeline.some(({ type }) => type === "context_compression"),
      pluginSearch: pipeline.some(
        ({ type, name }) => type === "plugin" && name === "web-search",
      ),
      serverTools: pipeline.some(({ type }) => type === "server_tools"),
      sdkSearch: pipeline.some(
        ({ type, data }) => type === "server_tools" && data?.mode === "sdk",
      ),
    },
    output: response.output,
    completed: response.status === "completed",
    hasAssistantText: textParts.some(({ text }) => text.trim()),
  };
}
