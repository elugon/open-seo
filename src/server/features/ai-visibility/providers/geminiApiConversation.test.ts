import { afterEach, describe, expect, it, vi } from "vitest";
import {
  continueGeminiApiConversation,
  getGeminiApiPricing,
  isExpectedGeminiApiIdentity,
  startGeminiApiConversation,
} from "./geminiApiConversation";

const model = "google/gemini-3.8-flash-20260902";
const provider = "Google AI Studio";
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
const serverSearch = {
  ...search,
  type: "openrouter:web_search",
  id: "ws_two",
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
const request = { access, price: rates, country: "ES", language: "es", prompt };
const endpoint = {
  name: `${provider} | ${model}`,
  provider_name: provider,
  status: 0,
  tag: "google-ai-studio",
  pricing: {
    prompt: "0.00000075",
    completion: "0.00000375",
    web_search: "0.014",
  },
};
const groundedEndpoint = {
  ...endpoint,
  native_tools: { "openrouter:web_search": { type: "google_search" } },
};
const groundedCatalog = { data: { endpoints: [groundedEndpoint] } };
const redirect = {
  status: 307,
  headers: { Location: "https://example.com/redirect" },
};

afterEach(() => vi.unstubAllGlobals());

describe("Gemini API conversation", () => {
  it("replays the exact answer and private tool context under the same dated model and route", async () => {
    const output = [search, serverSearch, reasoning, original];
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        Response.json({
          id: "gen_one",
          model: "google/gemini-3.8-flash",
          status: "completed",
          output,
          openrouter_metadata: {
            endpoints: { available: [{ selected: true, model, provider }] },
          },
          usage: {
            cost: 0.017,
            server_tool_use_details: { web_search_requests: 1 },
          },
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          id: "gen_two",
          provider,
          model,
          status: "completed",
          output: [],
          output_text: "La disponibilidad local no estaba acreditada.",
          usage: { cost: 0.003 },
        }),
      );
    vi.stubGlobal("fetch", fetch);

    const first = await startGeminiApiConversation(request);
    expect(first).toMatchObject({
      model,
      provider,
      costUsd: 0.017,
      searchRequests: 1,
      answer: {
        answerMarkdown: originalText,
        citations: [{ url: "https://example.com/guide" }],
      },
    });
    expect(first.continuationContext).toBeTruthy();
    const second = await continueGeminiApiConversation({
      access,
      price: rates,
      prompt: followup,
      context: first.continuationContext ?? "",
    });
    expect(isExpectedGeminiApiIdentity(second)).toBe(true);
    expect(second).toMatchObject({
      costUsd: 0.003,
      answer: {
        answerMarkdown: "La disponibilidad local no estaba acreditada.",
      },
    });

    const [firstCall, secondCall] = fetch.mock.calls;
    expect(firstCall[0]).toBe("https://openrouter.ai/api/v1/responses");
    const firstBody = firstCall[1]?.body;
    expect(
      JSON.parse(typeof firstBody === "string" ? firstBody : "{}"),
    ).toMatchObject({
      input: [{ role: "user", content: prompt }],
      tools: [
        {
          type: "openrouter:web_search",
          parameters: { engine: "native", user_location: { country: "ES" } },
        },
      ],
    });
    const secondBody = secondCall[1]?.body;
    expect(
      JSON.parse(typeof secondBody === "string" ? secondBody : "{}"),
    ).toMatchObject({
      model,
      provider: {
        only: ["google-ai-studio"],
        allow_fallbacks: false,
        max_price: { prompt: "0.75", completion: "3.75" },
      },
      input: [
        { role: "user", content: prompt },
        ...output,
        { role: "user", content: followup },
      ],
      tools: [],
      tool_choice: "none",
      store: false,
      plugins: [{ id: "web", enabled: false }],
    });
  });

  it.each([
    { provider, model: "google/gemini-3.8-flash" },
    { provider: "Google Vertex", model },
    { model },
  ])(
    "preserves the answer and charge without trusting unverifiable routing evidence %j",
    async (evidence) => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(
          Response.json({
            ...evidence,
            openrouter_metadata: { requested: model },
            status: "completed",
            output: [original],
            usage: { cost: 0.012, server_tool_use_details: null },
          }),
        ),
      );
      const reply = await startGeminiApiConversation(request);
      expect(reply.answer.answerMarkdown).toBe(originalText);
      expect(reply.costUsd).toBe(0.012);
      expect(isExpectedGeminiApiIdentity(reply)).toBe(false);
      expect(reply.continuationContext).toBeUndefined();
    },
  );

  it("distinguishes an ambiguous purchase from local request rejection", async () => {
    const fetch = vi.fn().mockRejectedValue(new Error("network timeout"));
    vi.stubGlobal("fetch", fetch);
    await expect(
      continueGeminiApiConversation({
        access,
        price: rates,
        prompt: followup,
        context: "{}",
      }),
    ).rejects.toMatchObject({ kind: "rejected" });
    await expect(
      startGeminiApiConversation({
        ...request,
        price: { ...rates, searchAllowanceUsd: 0 },
      }),
    ).rejects.toMatchObject({ kind: "rejected" });
    expect(fetch).not.toHaveBeenCalled();
    await expect(startGeminiApiConversation(request)).rejects.toMatchObject({
      kind: "ambiguous",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    { name: "native output", output: [search, original] },
    { name: "server tool output", output: [serverSearch, original] },
    {
      name: "workspace search plugin",
      output: [original],
      pipeline: [{ type: "plugin", name: "web-search" }],
    },
    {
      name: "compressed history",
      output: [original],
      pipeline: [{ type: "context_compression", name: "context-compression" }],
    },
  ])(
    "retains the charge and blocks publication for $name in the follow-up",
    async ({ output, pipeline }) => {
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          Response.json({
            id: "gen_one",
            provider,
            model,
            status: "completed",
            output: [original],
            usage: { cost: 0.01 },
          }),
        )
        .mockResolvedValueOnce(
          Response.json({
            id: "gen_two",
            provider,
            model,
            status: "completed",
            output,
            openrouter_metadata: { pipeline },
          }),
        )
        .mockResolvedValueOnce(
          Response.json({
            data: { id: "gen_two", total_cost: 0.02 },
          }),
        );
      vi.stubGlobal("fetch", fetch);

      const first = await startGeminiApiConversation(request);
      const second = await continueGeminiApiConversation({
        access,
        price: rates,
        prompt: followup,
        context: first.continuationContext ?? "",
      });
      expect(second).toMatchObject({
        answer: { answerMarkdown: null, citations: [] },
        costUsd: 0.02,
        receipt: "gen_two",
      });
      expect(
        fetch.mock.calls.filter(([, options]) => options?.method === "POST"),
      ).toHaveLength(2);
      expect(fetch.mock.calls.at(-1)?.[0]).toBe(
        "https://openrouter.ai/api/v1/generation?id=gen_two",
      );
    },
  );

  it("keeps the original and charge but withholds continuation after observed SDK search fallback", async () => {
    const fetch = vi.fn().mockResolvedValue(
      Response.json({
        model,
        provider,
        status: "completed",
        output: [serverSearch, original],
        usage: { cost: 0.02 },
        openrouter_metadata: {
          pipeline: [
            {
              type: "server_tools",
              name: "server-tools",
              data: { mode: "sdk" },
            },
          ],
        },
      }),
    );
    vi.stubGlobal("fetch", fetch);

    const response = await startGeminiApiConversation(request);
    expect(response.answer.answerMarkdown).toBe(originalText);
    expect(response.costUsd).toBe(0.02);
    expect(response.continuationContext).toBeUndefined();
  });

  it("prices the dated standard endpoint only when it advertises native Google grounding", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          Response.json({ data: { endpoints: [endpoint] } }),
        )
        .mockImplementation(async () => Response.json(groundedCatalog)),
    );
    expect(await getGeminiApiPricing(access)).toBeNull();
    expect(await getGeminiApiPricing(access)).toMatchObject({
      promptUsdPerToken: rates.promptUsdPerToken,
      completionUsdPerToken: rates.completionUsdPerToken,
      searchAllowanceUsd: rates.searchAllowanceUsd,
      firstTurnMaxUsd: 0.058896,
      secondTurnMaxUsd: 0.02304,
      pairMaxUsd: 0.081936,
    });
    expect(
      await getGeminiApiPricing(access, { nativeSearch: false }),
    ).toMatchObject({
      searchAllowanceUsd: 0,
      firstTurnMaxUsd: 0.016896,
      pairMaxUsd: 0.039936,
    });
  });

  it("returns no quote when the OpenRouter catalog redirects", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json(groundedCatalog, redirect));
    vi.stubGlobal("fetch", fetch);

    expect(await getGeminiApiPricing(access)).toBeNull();
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      `https://openrouter.ai/api/v1/models/${model}/endpoints`,
      expect.objectContaining({ method: "GET", redirect: "manual" }),
    );
  });

  it("keeps a redirected generation ambiguous without a second request", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(
      Response.json(
        {
          model,
          provider,
          status: "completed",
          output: [original],
          usage: { cost: 0.02 },
        },
        redirect,
      ),
    );
    vi.stubGlobal("fetch", fetch);

    await expect(startGeminiApiConversation(request)).rejects.toMatchObject({
      kind: "ambiguous",
    });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      "https://openrouter.ai/api/v1/responses",
      expect.objectContaining({ method: "POST", redirect: "manual" }),
    );
  });
});

it.each([false, true])(
  "turns off search and rejects replay after unexpected lookup (%s)",
  async (searched) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(
      Response.json({
        model,
        provider,
        status: "completed",
        output: searched ? [original, search] : [original],
      }),
    );
    vi.stubGlobal("fetch", fetch);
    const reply = await startGeminiApiConversation({
      ...request,
      nativeSearch: false,
      price: { ...rates, searchAllowanceUsd: 0 },
    });

    expect(Boolean(reply.continuationContext)).toBe(!searched);
    const body = fetch.mock.calls[0]?.[1]?.body;
    if (typeof body !== "string") throw new Error("Missing request body");
    expect(JSON.parse(body)).toMatchObject({
      tools: [],
      tool_choice: "none",
      provider: { max_price: { request: "0" } },
      plugins: [{ id: "web", enabled: false }],
    });
  },
);
