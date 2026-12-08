import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  dispatchConversation,
  pollConversation,
  type ConversationRequest,
} from "./conversationProviders";

const fetchMock = vi.fn<typeof fetch>();
const request: ConversationRequest = {
  engine: "chatgpt",
  key: "private-key",
  country: "es",
  language: "es",
  prompt: "Original",
  followupPrompt: "Continuation",
};
const gemini = { ...request, engine: "gemini", maxChargeUsd: 0.00404 } as const;
const aiMode = { ...request, engine: "google_ai_mode" } as const;

function respond(body: unknown, status = 200) {
  fetchMock.mockResolvedValueOnce(Response.json(body, { status }));
}

function apifyTurn(overrides: object = {}) {
  return {
    query: request.prompt,
    prompt: request.followupPrompt,
    country: "es",
    language: "es",
    geminiCountry: "ES",
    conversationId: "c_conversation",
    responseId: "r_followup",
    turn: 2,
    repeat: 1,
    answerMarkdown: "Follow-up answer",
    billed: true,
    sources: [
      { url: "https://cited.example", citedInAnswer: true },
      { url: "https://only-searched.example", citedInAnswer: false },
      { url: "https://anchored.example", title: "Anchored source" },
    ],
    citations: [
      {
        sourceUrls: ["https://anchored.example", "https://anchor-only.example"],
      },
    ],
    ...overrides,
  };
}

function apifyRun() {
  respond({
    data: {
      id: "controlled-run",
      actId: "OhAyagDzCsp4VM4TY",
      buildId: "a4CgLCs38afepyarD",
      status: "SUCCEEDED",
      defaultDatasetId: "dataset",
      usageTotalUsd: 0.00404,
      chargedEventCounts: { answer: 2 },
    },
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockRejectedValue(new Error("Unexpected request"));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("conversation providers", () => {
  it("submits a single country-targeted Bright Data record and reads citations for each turn", async () => {
    respond({ snapshot_id: "sd_snapshot" });
    const dispatch = await dispatchConversation(request);
    expect(dispatch).toEqual({
      receipt: "sd_snapshot",
      pending: true,
      units: null,
    });
    const [url, options] = fetchMock.mock.calls[0];
    const trigger = new URL(new Request(url).url);
    expect(trigger.pathname).toBe("/datasets/v3/trigger");
    expect(trigger.searchParams.get("dataset_id")).toBe(
      "gd_m7aof0k82r803d5bjm",
    );
    expect(await new Request(url, options).json()).toEqual({
      input: [
        {
          url: "https://chatgpt.com/",
          country: "es",
          prompt: "Original",
          additional_prompt: "Continuation",
          web_search: true,
        },
      ],
    });
    respond({ snapshot_id: "sd_snapshot", status: "running" });
    expect(await pollConversation(request, dispatch.receipt!)).toEqual(
      dispatch,
    );
    respond({ snapshot_id: "sd_snapshot", status: "ready" });
    respond([
      {
        prompt: request.prompt,
        country: "ES",
        additional_prompt: request.followupPrompt,
        answer_text_markdown: "**First**",
        additional_answer_text: "Second",
        citations: [
          { url: "https://first.example/?utm_source=chatgpt" },
          { url: "https://uncited.example/", cited: false },
        ],
        citations_additional_prompt: [{ url: "https://second.example/" }],
      },
    ]);
    const captured = await pollConversation(request, dispatch.receipt!);
    expect(captured.units).toBe(1);
    expect(captured.original).toMatchObject({
      answerText: "First",
      citations: [{ url: "https://first.example/" }],
    });
    expect(captured.followup).toMatchObject({
      answerText: "Second",
      citations: [{ url: "https://second.example/" }],
    });
    expect(new Request(fetchMock.mock.calls[3][0]).url).toBe(
      "https://api.brightdata.com/datasets/v3/snapshot/sd_snapshot?format=json",
    );
  });

  it("counts a Bright Data record error as zero successful records", async () => {
    respond({ snapshot_id: "sd_snapshot", status: "ready" });
    respond([{ error: "provider detail" }]);
    expect(await pollConversation(request, "sd_snapshot")).toEqual({
      units: 0,
    });
  });

  it("classifies a matching Bright Data terminal snapshot without inventing billed units", async () => {
    respond({ snapshot_id: "sd_snapshot", status: "failed" });
    await expect(
      pollConversation(request, "sd_snapshot"),
    ).rejects.toMatchObject({
      kind: "terminal",
    });
  });

  it("pins and caps the Gemini Actor run", async () => {
    respond({ data: { id: "controlled-run" } }, 201);
    expect(await dispatchConversation(gemini)).toEqual({
      receipt: "controlled-run",
      pending: true,
      units: null,
    });
    const [url, options] = fetchMock.mock.calls[0];
    const trigger = new URL(new Request(url).url);
    expect(trigger.origin + trigger.pathname).toBe(
      "https://api.apify.com/v2/actors/OhAyagDzCsp4VM4TY/runs",
    );
    expect(trigger.searchParams.get("build")).toBe("0.1.17");
    expect(trigger.searchParams.get("maxTotalChargeUsd")).toBe("0.00404");
    expect(await new Request(url, options).json()).toEqual({
      queries: ["Original"],
      followUps: ["Continuation"],
      country: "es",
      language: "es",
      maxItems: 2,
      repeats: 1,
    });
  });

  it.each([
    { mismatch: "market", overrides: { geminiCountry: "US" }, capture: false },
    {
      mismatch: "conversation",
      overrides: { conversationId: "c_new" },
      capture: false,
    },
    {
      mismatch: "response",
      overrides: { responseId: "r_original" },
      capture: false,
    },
    {
      mismatch: "missing response id",
      overrides: { responseId: null },
      capture: false,
    },
    {
      mismatch: "explicit error",
      overrides: { error: "Provider detail" },
      capture: false,
    },
    { mismatch: "none", overrides: {}, capture: true },
  ])(
    "enforces Gemini market and thread verification ($mismatch mismatch)",
    async ({ overrides, capture }) => {
      apifyRun();
      respond([
        apifyTurn(overrides),
        apifyTurn({
          turn: 1,
          prompt: request.prompt,
          answerMarkdown: "First answer",
          responseId: "r_original",
          sources: [],
          citations: [],
        }),
      ]);
      const result = await pollConversation(gemini, "controlled-run");
      expect(result.units).toBe(2);
      expect(result.chargeUsd).toBe(0.00404);
      expect(result.original?.answerText).toBe("First answer");
      if (capture)
        expect(result.followup?.citations.map((item) => item.domain)).toEqual([
          "cited.example",
          "anchored.example",
          "anchor-only.example",
        ]);
      else expect(result.followup).toBeUndefined();
    },
  );

  it("continues a fresh SerpApi search with the token and the same locale", async () => {
    respond({
      search_metadata: { status: "Success" },
      reconstructed_markdown: "Original answer\n\n# References\nUncited Brand",
      text_blocks: [
        {
          type: "paragraph",
          snippet: "Original answer",
          reference_indexes: [0],
        },
      ],
      references: [
        { index: 1, title: "Uncited Brand", link: "https://unused.example" },
        { index: 0, title: "First", link: "https://first.example" },
      ],
      subsequent_request_token: "opaque.token==",
    });
    const original = await dispatchConversation(aiMode);
    expect(original).toMatchObject({
      original: {
        answerText: "Original answer",
        citations: [{ domain: "first.example" }],
      },
      continuationToken: "opaque.token==",
      units: 1,
    });
    respond({
      search_metadata: { status: "Success" },
      text_blocks: [
        {
          type: "list",
          list: [
            {
              text_blocks: [
                {
                  snippet: "Follow-up answer",
                  reference_indexes: [0],
                  snippet_links: [
                    { text: "Follow-up", link: "https://answer-link.example/" },
                    {
                      text: "answer",
                      link: "https://www.google.com/search?q=stuff",
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
      references: [
        { index: 0, title: "Second", link: "https://second.example" },
      ],
    });
    expect(
      await dispatchConversation({
        ...aiMode,
        continuationToken: original.continuationToken,
      }),
    ).toEqual({
      followup: {
        answerMarkdown: "Follow-up answer",
        answerText: "Follow-up answer",
        citations: [
          {
            domain: "second.example",
            title: "Second",
            url: "https://second.example/",
            position: 1,
          },
          {
            domain: "answer-link.example",
            title: null,
            url: "https://answer-link.example/",
            position: 2,
          },
        ],
        collectedAt: null,
      },
      units: 1,
    });
    const [first, second] = fetchMock.mock.calls.map(
      ([url]) => new URL(new Request(url).url),
    );
    expect(first.searchParams.get("continuable")).toBe("true");
    expect(first.searchParams.get("q")).toBe("Original");
    expect(second.searchParams.get("q")).toBe("Continuation");
    expect(second.searchParams.get("subsequent_request_token")).toBe(
      "opaque.token==",
    );
    for (const search of [first, second]) {
      expect(search.origin).toBe("https://serpapi.com");
      expect(search.searchParams.get("gl")).toBe("es");
      expect(search.searchParams.get("hl")).toBe("es");
      expect(search.searchParams.get("location")).toBe("Spain");
      expect(search.searchParams.get("no_cache")).toBe("true");
      expect(search.searchParams.has("async")).toBe(false);
    }
  });

  it("retrieves a known SerpApi follow-up by receipt without issuing another search", async () => {
    const searchId = "5b50d58a304bda2fca30bac9";
    respond({ search_metadata: { id: searchId, status: "Processing" } });
    const input = { ...aiMode, continuationToken: "known-token" };
    expect(await dispatchConversation(input)).toMatchObject({
      receipt: searchId,
      pending: true,
      units: null,
    });
    respond({
      search_metadata: { id: searchId, status: "Success" },
      text_blocks: [{ type: "paragraph", snippet: "Recovered explanation" }],
    });
    expect(await pollConversation(input, searchId)).toMatchObject({
      receipt: searchId,
      followup: { answerText: "Recovered explanation" },
      units: 1,
    });
    const [url] = fetchMock.mock.calls[1];
    const archived = new URL(new Request(url).url);
    expect(archived.pathname).toBe(`/searches/${searchId}.json`);
    expect([...archived.searchParams.entries()]).toEqual([
      ["api_key", request.key],
    ]);
  });

  it("counts a SerpApi web-results-only search and preserves its continuation token", async () => {
    respond({
      search_metadata: { status: "Success" },
      quick_results: [{ link: "https://organic.example/" }],
      subsequent_request_token: "opaque.token",
    });
    expect(await dispatchConversation(aiMode)).toMatchObject({
      original: { answerMarkdown: null, citations: [] },
      units: 1,
      continuationToken: "opaque.token",
    });
  });

  it.each([401, 503])(
    "classifies a failed submission without leaking its contents (%s)",
    async (status) => {
      respond(
        { error: "https://example.test/secret?token=private-key" },
        status,
      );
      await expect(dispatchConversation(request)).rejects.toMatchObject({
        name: "ConversationProviderError",
        kind: status === 401 ? "rejected" : "ambiguous",
        message:
          status === 401
            ? "The conversation provider rejected the request."
            : "The conversation provider outcome is unknown.",
      });
    },
  );
});
