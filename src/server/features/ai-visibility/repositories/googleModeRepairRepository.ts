import { z } from "zod";
import type { HistoricalAnswer } from "../services/googleModeRepair";

export interface RepairSql {
  dialect: "d1" | "postgres";
  read(sql: string, args: string[]): Promise<unknown[]>;
  runBatch(statements: Statement[]): Promise<void>;
}
export type Statement = {
  sql: string;
  args: (string | number | boolean | null)[];
};
const bool = z
  .union([z.boolean(), z.literal(0), z.literal(1)])
  .transform(Boolean);
const text = z.string();
const payload = z.object({
  id: text,
  runId: text,
  projectId: text,
  locationCode: z.number(),
  languageCode: text,
  runStatus: text,
  completedAt: text.nullable(),
  linked: bool,
  status: text,
  collectedAt: text.nullable(),
  methodology: text.nullable(),
  processingVersion: z.number().nullable(),
  answerMarkdown: text.nullable(),
  promptId: text,
  trackerId: text,
  createdAt: text,
  branded: bool,
  matches: z.array(
    z.object({
      id: text,
      name: text,
      domain: text,
      own: bool,
      mentioned: bool,
      cited: bool,
      firstMention: z.number().nullable(),
    }),
  ),
  sources: z.array(
    z.object({
      id: text,
      url: text,
      domain: text,
      title: text.nullable(),
      position: z.number(),
    }),
  ),
});

// The same ordered snapshot is used for discovery and both transaction guards.
// Correlated aggregates keep citations and brands independent without a cartesian join.
function selection(pg: boolean) {
  const obj = pg ? "json_build_object" : "json_object";
  const agg = pg ? "json_agg" : "json_group_array";
  return `SELECT ${obj}(
    'id',o.id,'runId',r.id,'projectId',r.project_id,'locationCode',r.location_code,
    'languageCode',r.language_code,'runStatus',r.status,'completedAt',r.completed_at,
    'linked',EXISTS(SELECT 1 FROM ai_prompts p JOIN ai_trackers t ON t.id=p.tracker_id
      WHERE p.id=o.prompt_id AND t.id=r.tracker_id AND t.project_id=r.project_id),
    'status',o.status,'collectedAt',o.collected_at,'methodology',o.methodology,
    'processingVersion',o.processing_version,'answerMarkdown',o.answer_markdown,
    'promptId',o.prompt_id,'trackerId',r.tracker_id,'createdAt',r.created_at,'branded',o.branded,
    'matches',(SELECT COALESCE(${agg}(${obj}(
      'id',id,'name',name,'domain',domain,'own',own,'mentioned',mentioned,'cited',cited,'firstMention',first_mention)), '[]')
      FROM (SELECT * FROM ai_matches WHERE observation_id=o.id ORDER BY id) m),
    'sources',(SELECT COALESCE(${agg}(${obj}(
      'id',id,'url',url,'domain',domain,'title',title,'position',position)), '[]')
      FROM (SELECT * FROM ai_sources WHERE observation_id=o.id ORDER BY position,id) s)
    ) AS snapshot FROM ai_observations o JOIN ai_runs r ON r.id=o.run_id
    WHERE o.engine='google_ai_mode' AND r.project_id=?`;
}

export function googleModeRepairRepository(db: RepairSql) {
  const pg = db.dialect === "postgres";
  const select = selection(pg);
  const one = select + " AND o.id=?";
  async function rows(sql: string, args: string[]) {
    const data = await db.read(sql, args);
    return data.map((value) => {
      const { snapshot } = z.object({ snapshot: z.unknown() }).parse(value);
      return payload.parse(
        typeof snapshot === "string" ? JSON.parse(snapshot) : snapshot,
      );
    });
  }

  function guard(row: HistoricalAnswer): Statement {
    // D1 batch has no interactive transaction. Force a SQL error on a missing
    // or stale snapshot so a zero-row UPDATE cannot partially commit a repair.
    const expected = JSON.stringify(row, (_, v: unknown) =>
      !pg && typeof v === "boolean" ? Number(v) : v,
    );
    const sql = pg
      ? `SELECT (CASE WHEN (${one})::jsonb = ?::text::jsonb THEN '1' ELSE 'stale' END)::integer`
      : `SELECT json(CASE WHEN (${one}) = ? THEN '1' ELSE 'stale' END)`;
    return { sql, args: [row.projectId, row.id, expected] };
  }

  return {
    async page(
      project: string,
      through: string,
      after: string,
      run?: string,
      market?: { locationCode: number; languageCode: string },
    ) {
      return rows(
        select +
          " AND r.created_at<=? AND o.id>?" +
          (run ? " AND r.id=?" : "") +
          (market ? " AND r.location_code=? AND r.language_code=?" : "") +
          " ORDER BY o.id LIMIT 20",
        [
          project,
          through,
          after,
          ...(run ? [run] : []),
          ...(market ? [String(market.locationCode), market.languageCode] : []),
        ],
      );
    },
    async get(project: string, id: string) {
      return (await rows(one, [project, id]))[0];
    },
    async replace(before: HistoricalAnswer, after: HistoricalAnswer) {
      const statements: Statement[] = [guard(before)];
      for (const [index, match] of after.matches.entries()) {
        const previous = before.matches[index];
        if (match.id !== previous.id) throw new Error("Brand identity changed");
        if (
          match.firstMention === previous.firstMention &&
          match.mentioned === previous.mentioned
        )
          continue;
        statements.push({
          sql: "UPDATE ai_matches SET mentioned=?, first_mention=? WHERE observation_id=? AND id=?",
          args: [
            pg ? match.mentioned : Number(match.mentioned),
            match.firstMention,
            before.id,
            match.id,
          ],
        });
      }
      statements.push(
        {
          sql: "UPDATE ai_observations SET processing_version=? WHERE id=? AND run_id=?",
          args: [after.processingVersion, before.id, before.runId],
        },
        guard(after),
      );
      await db.runBatch(statements);
    },
  };
}
