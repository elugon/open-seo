import { z } from "zod";
import type { DiagnosticApiEngine } from "@/shared/ai-visibility";
import { citationsFrom, normalizeAiAnswer } from "./dataforseoEvidence";

export const openRouterConversationProfiles = {
  gemini_api: {
    model: "google/gemini-3.8-flash-20260902",
    canonicalModel: "google/gemini-3.8-flash",
    provider: "google-ai-studio",
    providerName: "Google AI Studio",
    searchType: "google_search",
  },
  openai_api: {
    model: "openai/gpt-6.1-terra-20261026",
    canonicalModel: "openai/gpt-6.1-terra",
    provider: "openai",
    providerName: "OpenAI",
    searchType: "web_search",
  },
} as const;

function expectedProvider(
  provider: string | null,
  engine: DiagnosticApiEngine,
) {
  const profile = openRouterConversationProfiles[engine];
  return provider === profile.provider || provider === profile.providerName;
}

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
  service_tier: z.unknown().optional(),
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
  annotations: z.unknown().optional(),
});
const annotationsSchema = z.array(z.unknown()).max(500);
export const searchOutputSchema = z.looseObject({
  type: z.enum(["web_search_call", "openrouter:web_search"]),
});
const searchAction = z.object({
  sources: z.array(z.unknown()).max(2_000).nullish(),
});
const pageSchema = z.object({
  url: z.string().max(16_384),
  title: z.string().max(1_000).nullish(),
  uncited: z.boolean().optional(),
});
const citationSchema = pageSchema.extend({ type: z.literal("url_citation") });
const chatCitationSchema = z
  .object({
    type: z.literal("url_citation"),
    url_citation: pageSchema,
    uncited: z.boolean().optional(),
  })
  .transform(({ url_citation, uncited }) => ({
    ...url_citation,
    uncited: uncited || url_citation.uncited,
  }));
const usageSchema = z.object({
  cost: z.unknown().optional(),
  server_tool_use_details: z.unknown().optional(),
});
const searchUsageSchema = z.object({
  web_search_requests: z.number().int().nonnegative().nullish(),
  tool_calls_executed: z.number().int().nonnegative().nullish(),
  tool_calls_requested: z.number().int().nonnegative().nullish(),
});

export function isExpectedGeminiApiIdentity(
  identity: { model: string | null; provider: string | null },
  engine: DiagnosticApiEngine = "gemini_api",
) {
  return (
    identity.model === openRouterConversationProfiles[engine].model &&
    expectedProvider(identity.provider, engine)
  );
}

function routingIdentity(
  response: z.infer<typeof responseSchema>,
  engine: DiagnosticApiEngine,
) {
  const evidence = selectedRouteSchema.safeParse(response.openrouter_metadata);
  const routes = evidence.success
    ? evidence.data.endpoints.available.filter(({ selected }) => selected)
    : [];
  const selected = routes.length === 1 ? routes[0] : undefined;
  const reportedModel = identifier.safeParse(response.model).data ?? null;
  const reportedProvider = identifier.safeParse(response.provider).data ?? null;
  if (
    routes.length > 1 ||
    (engine === "openai_api" &&
      response.service_tier != null &&
      response.service_tier !== "default")
  )
    return { model: reportedModel, provider: null };
  const routeProvider = selected?.provider ?? null;
  const provider = routeProvider ?? reportedProvider;
  if (
    routeProvider &&
    reportedProvider &&
    routeProvider !== reportedProvider &&
    !(
      expectedProvider(routeProvider, engine) &&
      expectedProvider(reportedProvider, engine)
    )
  ) {
    return { model: reportedModel, provider: null };
  }
  // The catalog uses an undated canonical ID. Accept a dated version only
  // when the response or the actually selected route attests it.
  const { model: datedModel, canonicalModel } =
    openRouterConversationProfiles[engine];
  const model =
    reportedModel === canonicalModel && selected?.model === datedModel
      ? datedModel
      : (reportedModel ?? selected?.model ?? null);
  const conflictingRoute =
    selected &&
    selected.model !== datedModel &&
    selected.model !== canonicalModel;
  return {
    model: conflictingRoute && model === datedModel ? selected.model : model,
    provider,
  };
}

export function readGeminiApiResponse(
  raw: unknown,
  engine: DiagnosticApiEngine,
  step: 1 | 2,
  transport: "responses" | "chat",
) {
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
  const annotationSchema =
    transport === "chat" ? chatCitationSchema : citationSchema;
  const citations = [];
  const consulted = [];
  let invalidAnnotationLists = 0;
  let rejectedAnnotations = 0;
  let otherAnnotations = 0;
  for (const { annotations } of textParts) {
    if (annotations == null) continue;
    const items = annotationsSchema.safeParse(annotations);
    if (!items.success) {
      invalidAnnotationLists++;
      continue;
    }
    for (const annotation of items.data) {
      const page = annotationSchema.safeParse(annotation);
      if (!page.success) {
        if (
          typeof annotation === "object" &&
          annotation &&
          "type" in annotation &&
          annotation.type !== "url_citation"
        )
          otherAnnotations++;
        else rejectedAnnotations++;
        continue;
      }
      // A url_citation marked uncited was consulted but never cited.
      if (page.data.uncited) consulted.push(page.data);
      else citations.push(page.data);
    }
  }
  let invalidSourceLists = 0;
  const actionSources = response.output.flatMap((item) => {
    const search = searchOutputSchema.safeParse(item).data;
    if (!search || search.status !== "completed") return [];
    const action = searchAction.safeParse(search.action);
    if (!action.success && search.action != null) invalidSourceLists++;
    return action.data?.sources ?? [];
  });
  const answer = normalizeAiAnswer(
    textParts.length
      ? textParts.map(({ text }) => text).join("\n\n")
      : (responseTextSchema.safeParse(response.output_text).data ?? null),
    citations,
  );
  answer.consultedSources = citationsFrom([...consulted, ...actionSources]);
  const usage = usageSchema.safeParse(response.usage).data;
  const searchUsage = searchUsageSchema.safeParse(
    usage?.server_tool_use_details,
  ).data;
  const receipt = receiptSchema.safeParse(response.id).data;
  const pipeline =
    pipelineSchema.safeParse(response.openrouter_metadata).data?.pipeline ?? [];
  console.info("ai-visibility:openrouter-evidence", {
    engine,
    step,
    transport,
    searchRequests: searchUsage?.web_search_requests ?? null,
    citedAnnotations: citations.length,
    uncitedAnnotations: consulted.length,
    invalidAnnotationLists,
    rejectedAnnotations,
    otherAnnotations,
    invalidSourceLists,
    actionSources: actionSources.length,
    citations: answer.citations.length,
    consulted: answer.consultedSources.length,
    invalidOrDuplicate:
      citations.length +
      consulted.length +
      actionSources.length -
      answer.citations.length -
      answer.consultedSources.length,
  });
  return {
    reply: {
      ...routingIdentity(response, engine),
      answer,
      costUsd: costSchema.safeParse(usage?.cost).data ?? null,
      receipt,
      searchRequests: searchUsage?.web_search_requests ?? null,
    },
    pipeline: {
      compressed: pipeline.some(({ type }) => type === "context_compression"),
      pluginSearch: pipeline.some(
        ({ type, name }) => type === "plugin" && name === "web-search",
      ),
      serverTools: pipeline.some(({ type }) => type === "server_tools"),
      nativeSearch: pipeline.some(
        ({ type, data }) => type === "server_tools" && data?.mode === "native",
      ),
      sdkSearch: pipeline.some(
        ({ type, data }) => type === "server_tools" && data?.mode === "sdk",
      ),
      orchestratedToolCalls:
        (searchUsage?.tool_calls_executed ?? 0) > 0 ||
        (searchUsage?.tool_calls_requested ?? 0) > 0,
    },
    output: response.output,
    completed: response.status === "completed",
    hasAssistantText: textParts.some(({ text }) => text.trim()),
  };
}
