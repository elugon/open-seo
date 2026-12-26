import { z } from "zod";
import { sha256Hex } from "@/server/lib/audit/ids";
import {
  googleModeRepairRepository,
  type RepairSql,
} from "../repositories/googleModeRepairRepository";
import {
  planGoogleModeRepair,
  type HistoricalAnswer,
} from "./googleModeRepair";

const mention = z.object({
  mentioned: z.boolean(),
  firstMention: z.number().int().nonnegative().nullable(),
});
const entry = z.object({
  id: z.string(),
  runId: z.string(),
  locationCode: z.number(),
  languageCode: z.string(),
  before: z.string(),
  after: z.string(),
  changes: z.array(
    z.object({
      id: z.string(),
      domain: z.string(),
      old: mention,
      next: mention,
    }),
  ),
  change: z.enum(["visual", "position", "mention"]),
});
const market = z.object({
  locationCode: z.number().int().positive(),
  languageCode: z.string().min(1),
});
// Both databases compare created_at as ISO text with millisecond precision.
const cutoff = z.iso
  .datetime()
  .transform((value) => new Date(value).toISOString());
const manifest = z.object({
  market: market.optional(),
  target: z.string(),
  project: z.string(),
  through: cutoff,
  run: z.string().optional(),
  entries: z.array(entry),
});
type Entry = z.infer<typeof entry>;
const fingerprint = (row: HistoricalAnswer) => sha256Hex(JSON.stringify(row));
const values = (match: HistoricalAnswer["matches"][number]) => ({
  mentioned: match.mentioned,
  firstMention: match.firstMention,
});

/** The manifest doubles as the private rollback file. Never store answer text or URLs in it. */
export async function simulateGoogleMode(
  db: RepairSql,
  scope: {
    target: string;
    project: string;
    through: string;
    run?: string;
    market?: z.infer<typeof market>;
  },
) {
  const through = cutoff.parse(scope.through);
  const repository = googleModeRepairRepository(db);
  const entries: Entry[] = [];
  const omitted: { id: string; reason: string }[] = [];
  const counts = {
    processed: 0,
    unchanged: 0,
    candidate: 0,
    skipped: 0,
    excluded: 0,
  };
  let after = "",
    total = 0;
  while (true) {
    const rows = await repository.page(
      scope.project,
      through,
      after,
      scope.run,
      scope.market,
    );
    if (!rows.length) break;
    for (const row of rows) {
      total++;
      after = row.id;
      const result = planGoogleModeRepair(row);
      counts[result.kind]++;
      if (result.kind === "skipped" || result.kind === "excluded")
        omitted.push({ id: row.id, reason: result.reason });
      if (result.kind !== "candidate") continue;
      entries.push({
        id: row.id,
        runId: row.runId,
        locationCode: row.locationCode,
        languageCode: row.languageCode,
        before: await fingerprint(row),
        after: await fingerprint(result.next),
        change: result.change,
        changes: row.matches.flatMap((m, i) => {
          const next = result.next.matches[i];
          return m.mentioned === next.mentioned &&
            m.firstMention === next.firstMention
            ? []
            : [
                {
                  id: m.id,
                  domain: m.domain,
                  old: values(m),
                  next: values(next),
                },
              ];
        }),
      });
    }
  }
  if (
    total !== Object.values(counts).reduce((a, b) => a + b, 0) ||
    counts.candidate !== entries.length
  )
    throw new Error("Unbalanced inventory");
  return { ...scope, through, total, counts, omitted, entries };
}

/** Bounded, resumable in either direction. A replay verifies already finished rows. */
export async function executeGoogleMode(
  db: RepairSql,
  scope: { target: string; project: string },
  input: unknown,
  {
    action,
    offset,
    limit,
    onProgress,
  }: {
    action: "apply" | "rollback";
    offset: number;
    limit: number;
    onProgress: (next: number) => void;
  },
) {
  const batch = manifest.parse(input);
  if (batch.project !== scope.project || batch.target !== scope.target)
    throw new Error("Wrong repair target");
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > batch.entries.length ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 100
  )
    throw new Error("Invalid repair range");
  const repository = googleModeRepairRepository(db);
  let written = 0;
  for (const [index, item] of batch.entries
    .slice(offset, offset + limit)
    .entries()) {
    const current = await repository.get(batch.project, item.id);
    if (
      !current ||
      current.runId !== item.runId ||
      current.createdAt > batch.through ||
      current.languageCode !== item.languageCode ||
      current.locationCode !== item.locationCode ||
      (batch.market &&
        (current.locationCode !== batch.market.locationCode ||
          current.languageCode !== batch.market.languageCode)) ||
      (batch.run && current.runId !== batch.run)
    )
      throw new Error("Missing or out-of-scope answer");
    const undo = action === "rollback";
    const destination = undo ? item.before : item.after;
    const hash = await fingerprint(current);
    if (hash !== destination) {
      if (hash !== (undo ? item.after : item.before))
        throw new Error("Answer changed since simulation");
      const original = undo
        ? {
            ...current,
            processingVersion: null,
            matches: current.matches.map((m) => ({
              ...m,
              ...item.changes.find((c) => c.id === m.id)?.old,
            })),
          }
        : current;
      const result = planGoogleModeRepair(original);
      if (
        result.kind !== "candidate" ||
        (await fingerprint(original)) !== item.before ||
        (await fingerprint(result.next)) !== item.after
      )
        throw new Error("Repair no longer reproducible");
      await repository.replace(current, undo ? original : result.next);
      const verified = await repository.get(batch.project, item.id);
      if (!verified || (await fingerprint(verified)) !== destination)
        throw new Error("Verification failed");
      written++;
    }
    onProgress(offset + index + 1);
  }
  return { written, total: batch.entries.length };
}
