import { getTableColumns, type Column, type Table } from "drizzle-orm";

// Text columns that used SQLite's current_timestamp default in D1 migrations.
const LEGACY_TIMESTAMP_COLUMNS = new Set([
  "acquired_at",
  "captured_at",
  "checked_at",
  "created_at",
  "fetched_at",
  "started_at",
  "updated_at",
]);
const SPACE_TIMESTAMP = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/u;

// Decode a raw D1 row into the shape Drizzle's Postgres insert expects, reusing
// each SQLite column's codec (epoch-ms -> Date, 0/1 -> boolean), then normalize
// legacy space-format timestamp text to ISO.
export function convertRow(
  sqliteTable: Table,
  row: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [jsKey, column] of Object.entries(
    getTableColumns(sqliteTable),
  ) as [string, Column][]) {
    const raw = row[column.name];
    if (raw === null || raw === undefined) {
      out[jsKey] = null;
      continue;
    }
    let value = column.mapFromDriverValue(raw);
    if (
      typeof value === "string" &&
      LEGACY_TIMESTAMP_COLUMNS.has(column.name) &&
      SPACE_TIMESTAMP.test(value)
    ) {
      value = `${value.replace(" ", "T")}.000Z`;
    }
    out[jsKey] = value;
  }
  return out;
}
