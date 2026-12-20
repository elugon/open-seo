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
  finishReason = "stop",
) {
  return Response.json({
    id: "gen_chat",
    model: "google/gemini-3.8-flash",
    choices: [
      {
        finish_reason: finishReason,
        message: { role: "assistant", ...message },
      },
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

it("rejects a representative Gemini reserve one microdollar below the minimum before contacting OpenRouter", async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(response({ content: text }));
  vi.stubGlobal("fetch", fetch);
  const minimumPrice = {
    ...price,
    representativeDiagnostic: "gemini_4096" as const,
    secondTurnMaxUsd: 0.03072,
    pairMaxUsd: 0.09072,
  };
  await expect(
    startGeminiApiConversation({
      ...representative,
      price: {
        ...minimumPrice,
        secondTurnMaxUsd: 0.030719,
        pairMaxUsd: 0.090719,
      },
    }),
  ).rejects.toMatchObject({ kind: "rejected" });
  expect(fetch).not.toHaveBeenCalled();

  await expect(
    startGeminiApiConversation({ ...representative, price: minimumPrice }),
  ).resolves.toMatchObject({ answer: { answerMarkdown: text } });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("replays the exact answer, reasoning, and annotation-only citation on the pinned Gemini route", async () => {
  const expandedPrice = {
    ...price,
    representativeDiagnostic: "gemini_4096" as const,
    secondTurnMaxUsd: 0.04,
    pairMaxUsd: 0.1,
  };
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
  const first = await startGeminiApiConversation({
    ...representative,
    price: expandedPrice,
  });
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
    price: expandedPrice,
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
    });
  }
  expect(JSON.parse(z.string().parse(firstRequest[1]?.body))).toMatchObject({
    max_completion_tokens: 2_048,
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
    max_completion_tokens: 4_096,
    messages: [
      { role: "system" },
      { role: "user", content: prompt },
      { role: "assistant", content: text, reasoning_details: reasoningDetails },
      {
        role: "user",
        content: `${followup}\n\nURLs citadas por el proveedor en el primer turno:\n["https://evidence.test/guide"]`,
      },
    ],
    tools: [],
    tool_choice: "none",
  });
});

it("keeps the original answer and charge when native Gemini runs out of output tokens", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValue(
        response(
          { content: text, annotations: [citation] },
          nativeSearch,
          1,
          0,
          "length",
        ),
      ),
  );
  const first = await startGeminiApiConversation(representative);
  expect(first).toMatchObject({
    costUsd: 0.001234567,
    answer: {
      answerMarkdown: text,
      citations: [{ url: citation.url_citation.url }],
    },
    continuationIssue: "OpenRouter did not complete the first response.",
  });
  expect(first.continuationContext).toBeUndefined();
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

it("keeps uncited chat annotations out of the replay citation list", async () => {
  const page = { ...citation.url_citation, uncited: true };
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValueOnce(
      response(
        {
          content: text,
          annotations: [{ ...citation, url_citation: page }],
        },
        nativeSearch,
        1,
      ),
    ),
  );
  const first = await startGeminiApiConversation(representative);
  expect(first.answer).toMatchObject({
    citations: [],
    consultedSources: [{ url: page.url }],
  });
  expect(first.continuationContext).toBeTruthy();
  expect(first.continuationContext).not.toContain(page.url);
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
    continuationIssue: "OpenRouter used an unexpected tool in the explanation.",
  });
});

it.each([null, "La explicación empieza por"])(
  "reports the output token limit and preserves the charge with incomplete text %j",
  async (content) => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(response({ content: text }, nativeSearch, 1))
      .mockResolvedValueOnce(response({ content }, {}, 0, 0, "length"));
    vi.stubGlobal("fetch", fetch);
    const first = await startGeminiApiConversation(representative);
    const second = await continueGeminiApiConversation({
      access,
      price,
      context: first.continuationContext ?? "",
      prompt: followup,
    });
    expect(second).toMatchObject({
      costUsd: 0.001234567,
      answer: { answerMarkdown: null },
      continuationIssue:
        "OpenRouter reached the output token limit before completing the explanation.",
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  },
);
