import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  dispatchConversation,
  pollConversation,
  type ConversationRequest,
} from "./conversationProviders";

const fetchMock = vi.fn<typeof fetch>();
const request: ConversationRequest = {
  engine: "gemini",
  key: "private-key",
  country: "es",
  language: "es",
  prompt: "Original",
  followupPrompt: "Continuation",
  maxChargeUsd: 0.00404,
};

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

function apifyRun(overrides: object = {}) {
  respond({
    data: {
      id: "controlled-run",
      actId: "OhAyagDzCsp4VM4TY",
      buildId: "a4CgLCs38afepyarD",
      status: "SUCCEEDED",
      defaultDatasetId: "dataset",
      finishedAt: "2026-01-01T12:00:00.000Z",
      usageTotalUsd: 0.00404,
      chargedEventCounts: { answer: 2, "residential-answer": 2 },
      accountedChargedEventCounts: { answer: 2, "residential-answer": 2 },
      ...overrides,
    },
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockRejectedValue(new Error("Unexpected request"));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Apify conversations", () => {
  it("pins and caps the Gemini Actor run", async () => {
    respond({ data: { id: "controlled-run" } }, 201);
    expect(await dispatchConversation(request)).toEqual({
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
      const result = await pollConversation(request, "controlled-run");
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

  it("returns Gemini's answers before confirming a terminal run's provisional charges", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const finishedAt = "2026-12-01T12:00:00.000Z";
    const receipt = "controlled-run";
    vi.setSystemTime(new Date("2026-12-01T12:00:03.000Z"));
    const rows = [
      apifyTurn({ residentialCharged: true }),
      apifyTurn({
        turn: 1,
        prompt: request.prompt,
        answerMarkdown: "Original answer",
        responseId: "r_original",
        residentialCharged: true,
      }),
    ];
    apifyRun({
      finishedAt,
      usageTotalUsd: 0,
      chargedEventCounts: {},
      accountedChargedEventCounts: {},
    });
    respond(rows);
    expect(await pollConversation(request, receipt)).toMatchObject({
      receipt,
      pending: true,
      original: { answerText: "Original answer" },
      followup: { answerText: "Follow-up answer" },
      units: null,
      chargeUsd: null,
    });

    vi.setSystemTime(new Date("2026-12-01T12:00:30.000Z"));
    apifyRun({ finishedAt });
    respond(rows);
    const settled = await pollConversation(request, receipt);
    expect(settled.pending).toBeUndefined();
    expect(settled).toMatchObject({ units: 2, chargeUsd: 0.00404 });
  });

  it("preserves Gemini answer usage and leaves a still-unaccounted monetary charge unknown", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-01T12:01:05.000Z"));
    apifyRun({
      finishedAt: "2026-12-01T12:00:00.000Z",
      usageTotalUsd: 0.00044,
      accountedChargedEventCounts: { answer: 2 },
    });
    respond([
      apifyTurn(),
      apifyTurn({ turn: 1, prompt: request.prompt, responseId: "r_original" }),
    ]);
    const result = await pollConversation(request, "controlled-run");
    expect(result.pending).toBeUndefined();
    expect(result).toMatchObject({ units: 2, chargeUsd: null });
  });
});
