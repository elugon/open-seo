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
  openaiApiEnabled: true,
  openaiApiMaxCostUsd: 1,
} satisfies AiTracker;

const quote = {
  currency: "USD",
  promptCount: 2,
  engineCount: 1,
  observations: 2,
  providerCostUsd: 0.25,
  costUsd: 0.25,
  costCredits: 0,
  runNowCostUsd: 0.5,
  runNowCostCredits: 0,
  scheduleInterval: "weekly",
  checksPerMonth: 4,
  monthlyCostUsd: 1,
  warnings: [],
} satisfies AiCostEstimate;

const permissionQuote = {
  ...quote,
  openaiApi: {
    ready: true,
    reason: null,
    approvalRequired: true,
    pairUsd: 1,
    searchUsd: 0.5,
    estimatedUsd: 2,
    legacyScheduledUsd: 0.25,
    legacyManualUsd: 0.5,
    legacyReady: true,
    observations: 2,
  },
} satisfies AiCostEstimate;

function renderReview(
  mode: "check" | "schedule",
  initialData: AiCostEstimate = quote,
) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { initialData, refetchOnMount: false },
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
          activePromptIds: ["a", "b"],
          onClose: vi.fn(),
          onStarted: vi.fn(),
        }),
      ),
    ),
  );
}

describe("Manual API experiments", () => {
  it("preserves both existing permissions without a new quote on a web edit", () => {
    const review = reviewTrackerCost(quote, tracker, { engines: ["gemini"] });
    expect(review.blocked).toBe(false);
    expect(review.needsApproval).toBe(false);
    expect(review.patch.geminiApiMaxCostUsd).toBeUndefined();
    expect(review.patch.openaiApiMaxCostUsd).toBeUndefined();
  });

  it("allows permission removal without an API quote", () => {
    const patch = { openaiApiEnabled: false, geminiApiEnabled: false };
    const review = reviewTrackerCost(
      { ...quote, webReady: false },
      { ...tracker, followupsEnabled: true },
      patch,
    );
    expect(review.blocked).toBe(false);
    expect(review.needsApproval).toBe(false);
    expect(review.patch).toMatchObject(patch);
  });

  it("requires a positive quote to enable experiments", () => {
    const review = reviewTrackerCost(
      {
        ...permissionQuote,
        openaiApi: {
          ...permissionQuote.openaiApi,
          estimatedUsd: 0,
          observations: 0,
        },
      },
      { ...tracker, openaiApiEnabled: false, openaiApiMaxCostUsd: null },
      { openaiApiEnabled: true },
    );
    expect(review.blocked).toBe(true);
    expect(review.openaiApi.error).toContain("positive estimate");
  });

  it("requests a separate OpenAI limit only after explicit review", () => {
    const review = reviewTrackerCost(permissionQuote, tracker, {
      openaiApiEnabled: true,
    });
    expect(review.blocked).toBe(false);
    expect(review.needsApproval).toBe(true);
    expect(review.patch.geminiApiMaxCostUsd).toBeUndefined();
    expect(review.patch.openaiApiMaxCostUsd).toBe(2);
  });

  it("blocks unrequested API prices instead of approving them for a web run", () => {
    const page = renderReview("check", permissionQuote);
    expect(page('[role="alert"]').text()).toContain("unrequested API");
    expect(
      page("button")
        .filter((_, el) => page(el).text() === "Run now")
        .is(":disabled"),
    ).toBe(true);
  });

  it("prices manual and scheduled checks as web only despite saved permissions", () => {
    const manual = renderReview("check");
    expect(
      manual("button")
        .filter((_, el) => manual(el).text() === "Run now")
        .is(":disabled"),
    ).toBe(false);
    expect(
      manual('[aria-label="Include OpenAI API experiment"]').attr(
        "aria-checked",
      ),
    ).toBe("false");
    expect(
      manual("label")
        .filter((_, el) => manual(el).text() === "Estimated cost")
        .next()
        .text(),
    ).toBe("$0.50");

    const scheduled = renderReview("schedule");
    expect(
      scheduled('[aria-label="Include OpenAI API experiment"]'),
    ).toHaveLength(0);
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
          estimate: permissionQuote,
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
  expect(page.text()).toContain("per OpenAI API experiment");
  expect(switches).toEqual([
    "Legacy Gemini API permission Off",
    "Manual OpenAI API experiments On",
  ]);
});
