import { expect, it } from "vitest";
import { aiTrackers, aiWebEvidence } from "../src/db/ai-visibility.schema";
import { convertRow } from "./migrate-d1-row";

it("normalizes legacy timestamp columns and preserves timestamp-shaped provider evidence", () => {
  const value = "2026-01-01 12:00:00";
  expect(convertRow(aiWebEvidence, { value, title: value })).toMatchObject({
    value,
    title: value,
  });
  expect(convertRow(aiTrackers, { created_at: value })).toMatchObject({
    createdAt: "2026-01-01T12:00:00.000Z",
  });
});
