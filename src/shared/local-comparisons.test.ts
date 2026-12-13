import { describe, expect, it } from "vitest";
import { compareLocalScans, localCompetitors } from "./local-comparisons";
import { LocalPointStatus } from "./local-seo";

const config = {
  latitude: 41,
  longitude: 2,
  gridSize: 3,
  spacingKm: 2,
  zoom: 12,
  depth: 20,
  languageCode: "es",
  device: "mobile",
};
const scan = { keywordId: "fiscal", trackerId: "terrassa" };
function observation(ranks: (number | null | "failed")[]) {
  return {
    config,
    scan,
    results: [],
    points: ranks.map((rank, col) => ({
      id: String(col),
      row: 0,
      col,
      latitude: 41,
      longitude: 2 + col / 100,
      rank: typeof rank === "number" ? rank : null,
      status:
        rank === "failed"
          ? LocalPointStatus.Failed
          : LocalPointStatus.Completed,
      resultsCount: 20,
    })),
  };
}
describe("local visibility comparisons", () => {
  it("excludes failures on either date and distinguishes appearances from position changes", () => {
    const before = observation([1, 4, 8, null, "failed", 2]);
    const after = observation([null, 2, 9, 3, 1, "failed"]);
    const comparison = compareLocalScans(before, after);
    expect(comparison).toMatchObject({
      partial: true,
      delta: 25,
      first: { completed: 4, found: 3, top3Percent: 25 },
      last: { found: 3, top3Percent: 50 },
      improved: 1,
      declined: 1,
      appeared: 1,
      disappeared: 1,
    });
    expect(comparison?.pairs.map((pair) => pair.change)).toEqual([
      "disappeared",
      "improved",
      "declined",
      "appeared",
    ]);
    expect(
      compareLocalScans(observation(["failed"]), observation([1]))?.delta,
    ).toBeNull();
  });
  it("never compares changed or unknown configurations, offices or terms", () => {
    const current = observation([1]);
    for (const other of [
      { config: null },
      { config: { ...config, zoom: 13 } },
      { scan: { ...scan, trackerId: "valencia" } },
      { scan: { ...scan, keywordId: "contable" } },
    ]) {
      expect(compareLocalScans({ ...current, ...other }, current)).toBeNull();
    }
  });
  it("matches the same business across scans by stable identity and separates other offices", () => {
    const target = { cid: "a", placeId: null };
    const row = {
      ...target,
      pointId: "0",
      rank: 1,
      title: "Igual",
      rating: null,
      reviews: null,
    };
    const result = localCompetitors(
      {
        ...observation([3]),
        results: [
          row,
          { ...row, cid: "b", placeId: "place-b" },
          { ...row, cid: "c", rank: 4 },
          { ...row, cid: null },
        ],
      },
      {
        ...observation([2]),
        results: [{ ...row, cid: null, placeId: "place-b", rank: 7 }],
      },
      target,
      [target, { cid: "c", placeId: null }],
    );
    expect(result).toMatchObject([
      { identity: "cid:b", own: false, behind: 1, trend: { delta: 100 } },
      { identity: "cid:c", own: true, ahead: 1 },
    ]);
  });
});

it("joins a partial CID to the office Place ID before classifying a business", () => {
  const target = { cid: "a", placeId: null };
  const row = {
    cid: "b",
    placeId: null,
    pointId: "0",
    rank: 1,
    title: "Igual",
    rating: null,
    reviews: null,
  };
  const result = localCompetitors(
    {
      ...observation([2, 4, 7]),
      results: [
        row,
        { ...row, pointId: "1", placeId: "place-b" },
        { ...row, pointId: "2", cid: null, placeId: "place-b" },
      ],
    },
    undefined,
    target,
    [{ cid: null, placeId: "place-b" }],
  );
  expect(result).toMatchObject([
    { identity: "cid:b", own: true, summary: { found: 3 } },
  ]);
});

it("keeps the best position when a point lists both identifiers separately", () => {
  const row = {
    cid: "b",
    placeId: "p",
    pointId: "0",
    rank: 2,
    title: "Rival",
    rating: null,
    reviews: null,
  };
  const rivals = localCompetitors(
    {
      ...observation([3, 5]),
      results: [
        { ...row, placeId: null },
        { ...row, cid: null, rank: 7 },
        { ...row, pointId: "1", rank: 8 },
      ],
    },
    undefined,
    { cid: "a", placeId: null },
    [],
  );
  expect(rivals).toMatchObject([
    { points: [{ rank: 2 }, { rank: 8 }], summary: { top3: 1 } },
  ]);
});

it("keeps a Place ID starred when a comparison supplies its CID, never matching by title", () => {
  const row = {
    cid: null,
    placeId: "p",
    pointId: "0",
    rank: 1,
    title: "Rival",
    rating: null,
    reviews: null,
  };
  const current = {
    ...observation([2]),
    results: [row, { ...row, placeId: "other", rank: 5 }],
  };
  const previous = { ...observation([3]), results: [{ ...row, cid: "b" }] };
  for (const comparison of [undefined, previous]) {
    expect(
      localCompetitors(
        current,
        comparison,
        { cid: "a", placeId: null },
        [],
        ["place:p"],
      ),
    ).toMatchObject([{ pinned: true }, { pinned: false }]);
  }
});

it("identifies rival leads including absences but excludes failed points and ties", () => {
  const current = observation([3, null, "failed", 1, 2]);
  const [rival] = localCompetitors(
    {
      ...current,
      results: current.points.map(({ id }) => ({
        title: "Rival",
        cid: "r",
        placeId: null,
        pointId: id,
        rank: 2,
        rating: null,
        reviews: null,
      })),
    },
    undefined,
    { cid: "a", placeId: null },
    [],
  );
  expect(rival.leadingPoints.map((point) => point.id)).toEqual(["0", "1"]);
  expect(rival).toMatchObject({ ahead: 1, behind: 1 });
});
