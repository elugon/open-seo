import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { load } from "cheerio";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AiCostEstimate, AiTracker } from "@/shared/ai-visibility";
import { reviewTrackerCost } from "./FollowupCostDetails";
import { TrackerSetupReview } from "./TrackerSetupReview";
import { TrackingCostReview } from "./TrackingCostReview";

vi.mock("@/serverFunctions/ai-visibility", () => ({
  estimateAiVisibilityCost: vi.fn(),
  runAiVisibilityCheck: vi.fn(),
  setAiVisibilitySchedule: vi.fn(),
}));

// The dialog's portal does not render on the server. Keep the actual review's
// form and actions so the test observes the displayed price and button state.
vi.mock("@/client/components/FormDialog", () => ({
  FormDialog: ({
    actions,
    children,
  }: {
    actions: ReactNode;
    children: ReactNode;
  }) => createElement("section", { role: "dialog" }, children, actions),
}));

const tracker = {
  id: "tracker",
  projectId: "project",
  enabled: true,
  locationCode: 2724,
  languageCode: "es",
  scheduleInterval: "weekly",
  nextCheckAt: "2026-09-10T00:00:00Z",
  lastSkipReason: null,
  createdAt: "2026-09-03T00:00:00Z",
  geminiApiEnabled: true,
  geminiApiMaxCostUsd: 1,
} satisfies AiTracker;

const quote = {
  currency: "USD",
  promptCount: 2,
  engineCount: 2,
  observations: 4,
  providerCostUsd: 2.25,
  costUsd: 2.25,
  costCredits: 0,
  runNowCostUsd: 2.5,
  runNowCostCredits: 0,
  scheduleInterval: "weekly",
  checksPerMonth: 4,
  monthlyCostUsd: 9,
  warnings: [],
  geminiApi: {
    ready: true,
    reason: null,
    approvalRequired: false,
    pairUsd: 1,
    searchUsd: 0.5,
    estimatedUsd: 2,
    legacyScheduledUsd: 0.25,
    legacyManualUsd: 0.5,
    legacyReady: true,
    observations: 2,
  },
} satisfies AiCostEstimate;

const zeroSpendQuote = {
  ...quote,
  observations: 0,
  geminiApi: { ...quote.geminiApi, estimatedUsd: 0, observations: 0 },
};

describe("Gemini API reviews", () => {
  it("preserves the approved maximum when saving with no active prompts", () => {
    const review = reviewTrackerCost(zeroSpendQuote, tracker, {
      engines: ["gemini"],
    });

    expect(review.blocked).toBe(false);
    expect(review.needsApproval).toBe(false);
    expect(review.patch.geminiApiMaxCostUsd).toBeUndefined();
  });

  it("requires a positive estimate when enabling Gemini API", () => {
    const review = reviewTrackerCost(
      {
        ...zeroSpendQuote,
        geminiApi: { ...zeroSpendQuote.geminiApi, approvalRequired: true },
      },
      { ...tracker, geminiApiEnabled: false, geminiApiMaxCostUsd: null },
      { geminiApiEnabled: true },
    );

    expect(review.blocked).toBe(true);
    expect(review.geminiApi.error).toContain("positive estimate");
  });

  it("requests a separate OpenAI maximum without changing the existing Gemini authorization", () => {
    const review = reviewTrackerCost(
      {
        ...quote,
        geminiApi: { ...quote.geminiApi, estimatedUsd: 1 },
        openaiApi: {
          ...quote.geminiApi,
          estimatedUsd: 0.75,
          approvalRequired: true,
        },
      },
      tracker,
      { openaiApiEnabled: true },
    );

    expect(review.blocked).toBe(false);
    expect(review.needsApproval).toBe(true);
    expect(review.patch.geminiApiMaxCostUsd).toBeUndefined();
    expect(review.patch.openaiApiMaxCostUsd).toBe(0.75);
  });

  it("blocks an immediate run but prices and permits the web-only schedule", () => {
    function render(mode: "check" | "schedule") {
      const client = new QueryClient({
        defaultOptions: {
          queries: { initialData: quote, refetchOnMount: false },
        },
      });
      return load(
        renderToStaticMarkup(
          createElement(
            QueryClientProvider,
            { client },
            createElement(TrackingCostReview, {
              projectId: tracker.projectId,
              tracker,
              mode,
              onClose: vi.fn(),
              onStarted: vi.fn(),
            }),
          ),
        ),
      );
    }

    const manual = render("check");
    expect(
      manual("button")
        .filter((_, el) => manual(el).text() === "Run now")
        .is(":disabled"),
    ).toBe(true);

    const scheduled = render("schedule");
    const saveSchedule = scheduled("button").filter(
      (_, el) => scheduled(el).text() === "Save schedule",
    );
    expect(saveSchedule).toHaveLength(1);
    expect(saveSchedule.is(":disabled")).toBe(false);
    expect(
      scheduled("label")
        .filter((_, el) => scheduled(el).text() === "Estimated cost per run")
        .next()
        .text(),
    ).toBe("$0.25");
  });
});

it("shows both API switch changes without a web explanation change", () => {
  const page = load(
    renderToStaticMarkup(
      createElement(TrackerSetupReview, {
        review: {
          patch: { geminiApiEnabled: false, openaiApiEnabled: true },
          estimate: quote,
        },
        tracker,
        pending: false,
        error: null,
        canSchedule: true,
        scheduling: false,
        onBack: vi.fn(),
        onSave: vi.fn(),
        onSaveAndSchedule: vi.fn(),
      }),
    ),
  );

  const switches = page("dl > div:has(> dt + dd)")
    .map((_, row) =>
      [page(row).find("dt").text(), page(row).find("dd").text()].join(" "),
    )
    .get();
  expect(switches).toEqual([
    "Gemini API · OpenRouter Off",
    "OpenAI API · OpenRouter On",
  ]);
});
