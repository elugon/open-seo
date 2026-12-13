import { describe, expect, it } from "vitest";
import {
  COVERAGE_BANDS,
  RANK_BANDS,
  RANK_STATES,
  VARIATION_STATES,
  coverageMarker,
  rankMarker,
  rankLegendStates,
  variationMarker,
} from "./rank-map-presentation";

function luminance(hex: string) {
  const [red, green, blue] = [1, 3, 5].map((index) => {
    const n = parseInt(hex.slice(index, index + 2), 16) / 255;
    return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

describe("Local SEO map presentation", () => {
  it("keeps all labels readable against their pin, including yellow and lime", () => {
    for (const { fill, ink } of [
      ...RANK_BANDS,
      ...COVERAGE_BANDS,
      ...Object.values(RANK_STATES),
      ...Object.values(VARIATION_STATES),
    ]) {
      const a = luminance(fill);
      const b = luminance(ink);
      expect(
        (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("displays the exact rank throughout the six color ranges", () => {
    const ranks = [1, 2, 3, 4, 5, 6, 10, 11, 15, 16, 20];
    const markers = ranks.map((rank) => rankMarker({ rank }));
    expect(markers.map((marker) => marker.label)).toEqual(ranks.map(String));
    expect(markers.map((marker) => marker.fill)).toEqual(
      [0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5].map((i) => RANK_BANDS[i].fill),
    );
    expect(new Set(markers.map((marker) => marker.fill)).size).toBe(6);
  });

  it("distinguishes confirmed absence from short lists, legacy reports and errors", () => {
    expect(rankMarker({ rank: null, resultsCount: 20 }).label).toBe("20+");
    const points = [0, 1, 8, 17, 19, 20, 21].map((resultsCount) => ({
      rank: null,
      resultsCount,
    }));
    expect(points.map((point) => rankMarker(point).label)).toEqual([
      "S/R",
      "0/1",
      "0/8",
      "0/17",
      "0/19",
      "20+",
      "20+",
    ]);
    expect(rankLegendStates(points).map((state) => state.label)).toEqual([
      "20+",
      "0/N",
      "S/R",
    ]);
    expect(rankMarker(points[1]).description).toBe(
      "Ficha ausente en el único resultado",
    );
    expect(rankMarker({ rank: 2, resultsCount: 3 }).label).toBe("2");
    expect(
      rankMarker({ rank: 1, status: "failed", resultsCount: 0 }).label,
    ).toBe("!");
    expect(rankMarker({ rank: null }).label).toBe("–");
    expect(rankMarker({ rank: null, status: "pending" }).label).toBe("…");
    expect(rankMarker({ rank: null, status: "failed" }).label).toBe("!");
  });

  it("distinguishes missing data, zero coverage, and non-zero coverage after rounding", () => {
    expect(
      [null, 0, 0.2, 15.38, 99.9, 100].map(
        (value) => coverageMarker(value).label,
      ),
    ).toEqual(["–", "0%", "<1%", "15%", ">99%", "100%"]);
    expect(
      new Set([null, 0, 0.2].map((value) => coverageMarker(value).fill)).size,
    ).toBe(3);
  });

  it("uses the magnitude of the change only for ranked pairs", () => {
    expect(
      variationMarker({ rank: 2, previousRank: 10, change: "improved" }).label,
    ).toBe("↑8");
    expect(
      variationMarker({ rank: 14, previousRank: 1, change: "declined" }).label,
    ).toBe("↓13");
    expect(
      variationMarker({ rank: 2, previousRank: null, change: "appeared" })
        .label,
    ).toBe("+");
    expect(variationMarker({ rank: null, change: "missing" }).label).toBe("–");
    expect(variationMarker({ rank: null }).label).toBe("?");
  });
});
