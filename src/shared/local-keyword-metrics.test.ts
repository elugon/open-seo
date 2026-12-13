import { expect, it } from "vitest";
import { summarizeLocalRanks } from "./local-comparisons";
import {
  latestKeywordScan,
  localKeywordFlags,
  localKeywordMetrics,
} from "./local-keyword-metrics";
import { LocalScanStatus } from "./local-seo";

const config = {
  latitude: 41,
  longitude: 2,
  gridSize: 5,
  spacingKm: 1,
  zoom: 12,
  depth: 20,
  languageCode: "es",
  device: "mobile",
};
const summary = summarizeLocalRanks({
  total: 25,
  completed: 25,
  found: 4,
  top3: 2,
  top10: 3,
  rankTotal: 25,
});
const current = {
  trackerId: "terrassa",
  keywordId: "gestoria",
  createdAt: "2026-12-15",
  status: LocalScanStatus.Completed,
  config,
  summary,
};
const previous = {
  ...current,
  createdAt: "2026-12-01",
  summary: { ...summary, top3: 1 },
};

it("keeps the previous result while a check is queued and ignores other offices and terms in trends", () => {
  const dates = [
    { ...current, status: LocalScanStatus.Queued, summary: undefined },
    current,
    { ...previous, trackerId: "valencia", summary },
    { ...previous, keywordId: "asesoria", summary },
    previous,
  ];
  const latest = latestKeywordScan(dates, current.keywordId);
  expect(latest).toBe(current);
  expect(localKeywordMetrics(latest, dates)).toMatchObject({
    opportunity: true,
    delta: 4,
    improved: true,
    declined: false,
  });
});

it("does not describe incomplete measurements or a changed grid as gains", () => {
  for (const prior of [
    { ...previous, config: null },
    { ...previous, config: { ...config, spacingKm: 2 } },
    { ...previous, status: LocalScanStatus.Partial },
    { ...previous, summary: { ...previous.summary, completed: 24 } },
  ]) {
    expect(localKeywordMetrics(current, [prior]).delta).toBeNull();
  }
});

it("distinguishes no data, no presence and a sample below 20 percent", () => {
  expect(localKeywordFlags(undefined, null)).toMatchObject({
    absent: false,
    present: false,
  });
  expect(localKeywordFlags({ ...summary, found: 0 }, null)).toMatchObject({
    absent: true,
    smallSample: false,
  });
  expect(localKeywordFlags(summary, null).smallSample).toBe(true);
  expect(localKeywordFlags({ ...summary, found: 5 }, null).smallSample).toBe(
    false,
  );
});
