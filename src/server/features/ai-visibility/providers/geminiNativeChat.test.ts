import { z } from "zod";
import { afterEach, expect, it, vi } from "vitest";
import {
  continueGeminiApiConversation,
  startGeminiApiConversation,
} from "./geminiApiConversation";

const access = { apiKey: "fixture" };
const model = "google/gemini-3.8-flash-20260902";
const provider = "Google AI Studio";
const price = {
  route: { model, provider: "google-ai-studio" },
  promptUsdPerToken: 0.00000075,
  completionUsdPerToken: 0.00000375,
  searchUsdPerRequest: 0.014,
  searchAllowanceUsd: 0.042,
  firstTurnMaxUsd: 0.06,
  secondTurnMaxUsd: 0.03,
  pairMaxUsd: 0.09,
};
const prompt = "¿Qué app sirve para entrenar en casa?";
const followup = "¿Qué evidencia faltó sobre esta marca?";
const text = "Consulta la guía y esta URL escrita: https://unverified.test.";
const citation = {
  type: "url_citation",
  url_citation: { url: "https://evidence.test/guide", title: "Guía" },
};
const reasoningDetails = [{ type: "reasoning.encrypted", data: "private" }];
const nativeSearch = {
  pipeline: [
    { type: "server_tools", name: "web_search", data: { mode: "native" } },
  ],
};
const representative = {
  access,
  price,
  prompt,
  language: "es",
  country: "ES",
  requireNativeSearch: true,
};

function response(
  message: object,
  metadata: object = {},
  searchRequests = 0,
  callsRequested = 0,
) {
  return Response.json({
    id: "gen_chat",
    model: "google/gemini-3.8-flash",
    choices: [
      { finish_reason: "stop", message: { role: "assistant", ...message } },
    ],
    openrouter_metadata: {
      endpoints: { available: [{ selected: true, model, provider }] },
      ...metadata,
    },
    usage: {
      cost: 0.001234567,
      server_tool_use_details: {
        web_search_requests: searchRequests,
        tool_calls_requested: callsRequested,
      },
    },
  });
}

afterEach(() => vi.unstubAllGlobals());

it("reads native citations, then replays the exact answer and reasoning on the pinned Gemini route", async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(
      response(
        {
          content: text,
          annotations: [citation],
          reasoning_details: reasoningDetails,
        },
        nativeSearch,
        2,
      ),
    )
    .mockResolvedValueOnce(response({ content: "Faltan datos verificables." }));
  vi.stubGlobal("fetch", fetch);
  const first = await startGeminiApiConversation(representative);
  expect(first).toMatchObject({
    model,
    provider,
    nativeSearchUsed: true,
    costUsd: 0.001234567,
    answer: {
      answerMarkdown: text,
      citations: [{ url: citation.url_citation.url }],
    },
  });
  const second = await continueGeminiApiConversation({
    access,
    price,
    context: first.continuationContext ?? "",
    prompt: followup,
  });
  expect(second).toMatchObject({
    model,
    provider,
    nativeSearchUsed: false,
    answer: { answerMarkdown: "Faltan datos verificables." },
  });
  const [firstRequest, secondRequest] = fetch.mock.calls;
  for (const [url, init] of [firstRequest, secondRequest]) {
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(JSON.parse(z.string().parse(init?.body))).toMatchObject({
      model,
      provider: { only: ["google-ai-studio"], allow_fallbacks: false },
      max_completion_tokens: 2_048,
    });
  }
  expect(JSON.parse(z.string().parse(firstRequest[1]?.body))).toMatchObject({
    messages: [{ role: "system" }, { role: "user", content: prompt }],
    tools: [
      {
        type: "openrouter:web_search",
        parameters: {
          engine: "native",
          user_location: { country: "ES" },
        },
      },
    ],
    stop_server_tools_when: [{ type: "step_count_is", step_count: 1 }],
  });
  expect(JSON.parse(z.string().parse(secondRequest[1]?.body))).toMatchObject({
    messages: [
      { role: "system" },
      { role: "user", content: prompt },
      { role: "assistant", content: text, reasoning_details: reasoningDetails },
      { role: "user", content: followup },
    ],
    tools: [],
    tool_choice: "none",
  });
});

it("does not attest native search using an orchestration counter and citations alone", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValue(
        response({ content: text, annotations: [citation] }, {}, 1, 1),
      ),
  );
  const first = await startGeminiApiConversation(representative);
  expect(first).toMatchObject({
    nativeSearchUsed: false,
    answer: { citations: [{ url: citation.url_citation.url }] },
  });
});

it("does not mistake prose URLs for citations or publish an explanation that used search", async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(response({ content: text }, nativeSearch, 1))
    .mockResolvedValueOnce(response({ content: text }, nativeSearch, 1));
  vi.stubGlobal("fetch", fetch);
  const first = await startGeminiApiConversation(representative);
  expect(first).toMatchObject({
    nativeSearchUsed: true,
    answer: { citations: [] },
  });
  const second = await continueGeminiApiConversation({
    access,
    price,
    context: first.continuationContext ?? "",
    prompt: followup,
  });
  expect(second).toMatchObject({
    costUsd: 0.001234567,
    nativeSearchUsed: true,
    answer: { answerMarkdown: null },
  });
});
