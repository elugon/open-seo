import { expect, type Browser, type APIRequestContext } from "@playwright/test";
import { z } from "zod";
import { structured, type callTool } from "./mcp-isolation/mcp";

export async function verifyThreeChecksSchedule({
  projectId,
  call,
  browser,
  baseURL,
  storageState,
}: {
  projectId: string;
  call: (
    name: string,
    args?: Record<string, unknown>,
  ) => ReturnType<typeof callTool>;
  browser: Browser;
  baseURL: string | undefined;
  storageState: Awaited<ReturnType<APIRequestContext["storageState"]>>;
}) {
  const saved = await call("save_ai_visibility_tracker", {
    engines: ["chatgpt"],
    prompts: [{ text: "Which calendars have reminders?" }],
  });
  expect(saved.structuredContent).toMatchObject({ status: "success" });
  const before = await call("get_ai_visibility_tracker");
  const trackerSchema = z.object({
    scheduleInterval: z.string(),
    nextCheckAt: z.iso.datetime(),
  });
  const {
    data: { tracker: previous },
  } = structured(
    before,
    z.object({ data: z.object({ tracker: trackerSchema }) }),
    "get_ai_visibility_tracker",
  );
  const result = await call("set_ai_visibility_schedule", {
    enabled: true,
    scheduleInterval: "three_times_monthly",
  });
  const {
    data: {
      state: { tracker },
      run,
    },
  } = structured(
    result,
    z.object({
      data: z.object({
        state: z.object({ tracker: trackerSchema }),
        run: z.unknown(),
      }),
    }),
    "set_ai_visibility_schedule",
  );
  expect(run).toBeNull();
  expect(tracker.scheduleInterval).toBe("three_times_monthly");
  expect(tracker.nextCheckAt.slice(11)).toBe(previous.nextCheckAt.slice(11));
  expect([1, 11, 21]).toContain(new Date(tracker.nextCheckAt).getUTCDate());
  const quote = await call("estimate_ai_visibility_cost");
  expect(quote.structuredContent).toMatchObject({
    data: { checksPerMonth: 3, costUsd: 0.0012, monthlyCostUsd: 0.0036 },
  });

  const context = await browser.newContext({
    baseURL,
    storageState,
  });
  try {
    const page = await context.newPage();
    await page.goto(`/p/${projectId}/ai-visibility`);
    await expect(page.getByText("Three times a month tracking")).toBeVisible();
  } finally {
    await context.close();
  }
}
