import { z } from "zod";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  continueGeminiApiConversation,
  getGeminiApiPricing,
  isExpectedGeminiApiIdentity,
  startGeminiApiConversation,
} from "./geminiApiConversation";

const access = { apiKey: "fixture" };
const prompt = "¿Qué app sirve para entrenar en casa?";
const followup = "¿Qué evidencia faltó sobre esta marca?";
const originalText = "La alternativa evaluada fue Example Fitness.";
const search = {
  type: "web_search_call",
  id: "ws_one",
  status: "completed",
  action: { type: "search", query: "entrenar en casa", sources: [] },
};
const reasoning = {
  type: "reasoning",
  id: "rs_one",
  summary: [],
  encrypted_content: "private-fixture",
};
const original = {
  type: "message",
  role: "assistant",
  status: "completed",
  id: "msg_one",
  content: [
    {
      type: "output_text",
      text: originalText,
      annotations: [
        {
          type: "url_citation",
          url: "https://example.com/guide",
          title: "Guide",
        },
        { type: "url_citation", url: "https://consulted.test/", uncited: true },
      ],
    },
  ],
};

const rates = {
  promptUsdPerToken: 0.00000075,
  completionUsdPerToken: 0.00000375,
  searchUsdPerRequest: 0.014,
  searchAllowanceUsd: 0.042,
  firstTurnMaxUsd: 0.06,
  secondTurnMaxUsd: 0.03,
  pairMaxUsd: 0.09,
};
afterEach(() => vi.unstubAllGlobals());

describe("OpenAI API conversation", () => {
  const engine = "openai_api" as const;
  const model = "openai/gpt-6.1-terra-20261026";
  const provider = "OpenAI";
  const standard = {
    status: 0,
    name: `${provider} | ${model}`,
    provider_name: provider,
    tag: "openai",
    native_tools: { "openrouter:web_search": { type: "web_search" } },
    pricing: {
      prompt: "0.000001",
      completion: "0.000005",
      web_search: "0.01",
    },
  };

  it("uses the standard catalog rate and replays the grounded answer on the pinned OpenAI endpoint", async () => {
    const output = [
      search,
      { ...reasoning, encrypted_content: "x".repeat(24_000) },
      original,
    ];
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        Response.json({
          data: {
            endpoints: [
              {
                ...standard,
                tag: "openai/flex",
                pricing: { ...standard.pricing, prompt: "0.0000005" },
              },
              standard,
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          id: "gen_openai_one",
          model: "openai/gpt-6.1-terra",
          status: "completed",
          output,
          openrouter_metadata: {
            endpoints: { available: [{ selected: true, model, provider }] },
          },
          usage: { cost: 0.01091375 },
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          id: "gen_openai_two",
          model,
          provider: "openai",
          status: "completed",
          output_text: "La disponibilidad local no estaba acreditada.",
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          data: { id: "gen_openai_two", total_cost: 0.00571875 },
        }),
      );
    vi.stubGlobal("fetch", fetch);

    const price = await getGeminiApiPricing(access, {
      engine,
      representativeDiagnostic: true,
    });
    expect(price).toMatchObject({
      promptUsdPerToken: 0.000001,
      searchAllowanceUsd: 0.03,
      secondTurnMaxUsd: 0.079872,
    });
    const first = await startGeminiApiConversation({
      access,
      prompt,
      country: "ES",
      language: "es",
      engine,
      price: price ?? undefined,
    });
    expect(first).toMatchObject({
      model,
      provider,
      nativeSearchUsed: true,
      costUsd: 0.01091375,
      answer: {
        citations: [{ url: "https://example.com/guide" }],
        consultedSources: [{ url: "https://consulted.test/" }],
      },
    });
    const secondInput = {
      access,
      engine,
      price: price ?? undefined,
      prompt: followup,
      context: first.continuationContext ?? "",
    };
    await expect(
      continueGeminiApiConversation({ ...secondInput, engine: "gemini_api" }),
    ).rejects.toMatchObject({ kind: "rejected" });
    await expect(
      continueGeminiApiConversation({
        ...secondInput,
        price: { ...rates, route: { model, provider: "openai" } },
      }),
    ).rejects.toMatchObject({ kind: "rejected" });
    await expect(
      continueGeminiApiConversation({
        ...secondInput,
        price: {
          ...rates,
          route: { model: "openai/gpt-5-mini-2025-08-07", provider: "openai" },
        },
      }),
    ).rejects.toMatchObject({ kind: "rejected" });
    const second = await continueGeminiApiConversation(secondInput);
    expect(isExpectedGeminiApiIdentity(second, engine)).toBe(true);
    expect(second.costUsd).toBe(0.00571875);

    const [catalog, firstCall, secondCall, receiptCall] = fetch.mock.calls;
    expect(catalog[0]).toBe(
      `https://openrouter.ai/api/v1/models/${model}/endpoints`,
    );
    for (const [, init] of [firstCall, secondCall]) {
      expect(JSON.parse(z.string().parse(init?.body))).toMatchObject({
        model,
        service_tier: "default",
        provider: {
          only: ["openai"],
          allow_fallbacks: false,
          max_price: { prompt: "1", completion: "5" },
        },
      });
    }
    expect(JSON.parse(z.string().parse(firstCall[1]?.body))).toMatchObject({
      include: ["reasoning.encrypted_content"],
    });
    const secondRequest = z
      .looseObject({ instructions: z.string() })
      .parse(JSON.parse(z.string().parse(secondCall[1]?.body)));
    expect(secondRequest).toMatchObject({
      input: [
        { role: "user", content: prompt },
        ...output,
        { role: "user", content: followup },
      ],
      tools: [],
      tool_choice: "none",
    });
    expect(secondRequest.instructions).not.toMatch(
      /cita las fuentes que uses/i,
    );
    expect(receiptCall[0]).toBe(
      "https://openrouter.ai/api/v1/generation?id=gen_openai_two",
    );
  });

  it.each([
    { provider: "openai/flex", model },
    { provider, model, service_tier: "flex" },
    { provider, model: "openai/gpt-6.1-terra" },
    { provider, model: "openai/gpt-5-mini-2025-08-07" },
  ])(
    "retains the original and charge but rejects continuation under %j",
    async (identity) => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(
          Response.json({
            ...identity,
            status: "completed",
            output: [original],
            usage: { cost: 0.012 },
          }),
        ),
      );
      const first = await startGeminiApiConversation({
        access,
        prompt,
        country: "ES",
        language: "es",
        engine,
        price: { ...rates, route: { model, provider: "openai" } },
      });
      expect(first.answer.answerMarkdown).toBe(originalText);
      expect(first.costUsd).toBe(0.012);
      expect(first.nativeSearchUsed).toBe(false);
      expect(isExpectedGeminiApiIdentity(first, engine)).toBe(false);
      expect(first.continuationContext).toBeUndefined();
    },
  );

  it.each([
    ["incomplete", [original], "did not complete"],
    ["completed", [{ type: "unknown_tool_result" }, original], "format"],
    [
      "completed",
      [{ ...reasoning, encrypted_content: "x".repeat(17_000) }, original],
      "approved replay limit",
    ],
  ] as const)(
    "keeps the OpenAI original and charge when the history is %s",
    async (status, output, reason) => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(
          Response.json({
            model,
            provider,
            status,
            output,
            usage: { cost: 0.012 },
          }),
        ),
      );
      const first = await startGeminiApiConversation({
        access,
        prompt,
        country: "ES",
        language: "es",
        engine,
        price: { ...rates, route: { model, provider: "openai" } },
      });
      expect(first.answer.answerMarkdown).toBe(originalText);
      expect(first.costUsd).toBe(0.012);
      expect(first.continuationIssue).toContain(reason);
      expect(first.continuationContext).toBeUndefined();
    },
  );
});
