import { describe, expect, it } from "vitest";
import { LocalPointStatus, LocalScanStatus, buildLocalGrid } from "./local-seo";
import { buildLocalSummary, localSummaryCoverage } from "./local-summary";

const config = {
  latitude: 41,
  longitude: 2,
  gridSize: 5,
  spacingKm: 1,
  zoom: 13,
  depth: 20,
  languageCode: "es",
  device: "mobile",
};
const current = {
  check: {
    id: "now",
    createdAt: "2026-12-13",
    status: LocalScanStatus.Completed,
  },
  config,
};
const previous = {
  check: { ...current.check, id: "then", createdAt: "2026-11-29" },
  config,
};
const base = { trackerId: "office", current, leaders: [], offices: [] };
function sample(
  keywordCount: number,
  rank: (keyword: number, point: number) => number | null,
  checkId = "now",
) {
  return Array.from({ length: keywordCount }, (_, k) =>
    buildLocalGrid(config, 5, 1).map((grid, p) => ({
      ...grid,
      checkId,
      id: `${checkId}-${k}-${p}`,
      keywordId: `k${k}`,
      keyword: `Palabra ${k}`,
      scanId: `${checkId}-${k}`,
      rank: rank(k, p),
      status: LocalPointStatus.Completed,
      resultsCount: 20,
    })),
  ).flat();
}

describe("office summary", () => {
  it("uses the completed keyword-point basket and counts each map location independently", () => {
    const rows = sample(26, (k, p) => {
      if (k >= 17) return null;
      if (p === 12 && k < 16) return 1;
      if (p === 0 && k < 2) return 3;
      if (p < 4 || (k === 16 && p === 4)) return 7;
      return null;
    });
    const absent = rows.filter((p) => p.rank === null);
    absent.slice(0, 11).forEach((p) => (p.resultsCount = 0));
    absent.slice(11, 170).forEach((p) => (p.resultsCount = 17));
    const data = buildLocalSummary({ ...base, rows });
    expect(data.summary).toMatchObject({
      total: 650,
      completed: 650,
      found: 85,
      empty: 11,
      short: 159,
      missing: 395,
      unknown: 0,
      top3: 18,
      top3Percent: 2.77,
      visibilityPercent: 13.08,
    });
    expect(data.visibleKeywords).toBe(17);
    const center = data.points[12];
    expect(localSummaryCoverage(center.summary, 3)).toEqual({
      count: 16,
      completed: 26,
      percent: 61.54,
    });
    expect(localSummaryCoverage(data.points[0].summary, 10).count).toBe(17);
    expect(localSummaryCoverage(data.points[0].summary, 20).count).toBe(17);
    expect(data.opportunities.absent).toHaveLength(9);
  });

  it("distinguishes short result sets from verified absence and no data", () => {
    const rows = sample(26, () => null);
    rows.slice(0, 81).forEach((p) => (p.resultsCount = 8));
    const { summary } = buildLocalSummary({ ...base, rows });
    expect(summary).toMatchObject({
      short: 81,
      empty: 0,
      unknown: 0,
      missing: 569,
      failed: 0,
      averageRank: null,
      top3Percent: 0,
    });
    rows[0].status = LocalPointStatus.Failed;
    rows[1].status = LocalPointStatus.Pending;
    const partial = buildLocalSummary({ ...base, rows: rows.slice(0, 2) });
    expect(partial.summary).toMatchObject({
      short: 0,
      missing: 0,
      failed: 1,
      pending: 1,
      top3Percent: null,
    });
    expect(partial.opportunities.absent).toHaveLength(0);
  });

  it("does not treat a historical observation without a count as an empty search", () => {
    const rows = sample(1, () => null).map((point) => ({
      ...point,
      resultsCount: null,
    }));
    expect(buildLocalSummary({ ...base, rows }).summary).toMatchObject({
      unknown: 25,
      short: 0,
      empty: 0,
      missing: 0,
      completed: 25,
    });
  });

  it("compares only matching complete keyword grids and ignores newly added terms", () => {
    const rows = [
      ...sample(2, (k, p) => (k === 1 || p === 0 ? 1 : null)),
      ...sample(1, () => 1, "then"),
    ];
    const data = buildLocalSummary({ ...base, previous, rows });
    expect(data.comparison).toMatchObject({
      commonKeywords: 1,
      delta: -96,
      after: { averageRank: 1, found: 1, total: 25 },
    });
    expect(data.opportunities.declined.map((k) => k.keywordId)).toEqual(["k0"]);
    expect(
      buildLocalSummary({
        ...base,
        rows,
        previous: { ...previous, config: null },
      }).comparison,
    ).toBeNull();
    rows[0].latitude++;
    expect(
      buildLocalSummary({ ...base, rows, previous }).comparison,
    ).toBeNull();
  });

  it("excludes project offices, unifies aliases and keeps anonymous listings only at the location", () => {
    const rows = sample(1, () => null);
    const pointId = rows[0].id;
    const first = { pointId, rank: 1, cid: "1", placeId: "A", title: "Rival" };
    const data = buildLocalSummary({
      ...base,
      rows,
      offices: [{ cid: "2", placeId: null }],
      leaders: [
        first,
        { ...first, pointId: "not-yet-collected", cid: "late", placeId: null },
        { ...first, cid: null, rank: 2 },
        { ...first, cid: "2", placeId: "B", rank: 3 },
        { ...first, pointId: rows[1].id, cid: null },
        { ...first, pointId: rows[1].id, cid: null, placeId: null, rank: 2 },
      ],
    });
    expect(data.rivals).toEqual([{ title: "Rival", top3: 2, top3Percent: 8 }]);
    expect(data.points[0].keywords[0].rivals).toEqual([
      { title: "Rival", rank: 1 },
    ]);
    expect(data.points[1].keywords[0].rivals).toHaveLength(2);
  });
});
