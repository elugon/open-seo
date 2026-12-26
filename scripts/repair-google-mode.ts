/**
 * Private operator CLI. Default is a read-only inventory of one project.
 * pnpm repair:google-mode --project UUID --file /private/new.json --local /path/to/state
 *   --location 2724 --language es [--run UUID] [--through ISO]
 *   Use --all-markets for a whole project instead of location/language.
 *      (state = wrangler --persist-to directory)
 * Instead of --local use --postgres or --remote /private/d1.json. The latter
 * must be a dedicated Wrangler JSON config with a single remote DB binding.
 * After review, repeat with --apply SHA256 or --rollback SHA256, --target
 * printed by simulation, and optional --offset N --limit N (default 20).
 * Keep the original file offline until the rollout and rollback window close.
 */
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import postgres from "postgres";
import { getPlatformProxy } from "wrangler";
import { z } from "zod";
import { sha256Hex } from "../src/server/lib/audit/ids";
import type {
  RepairSql,
  Statement,
} from "../src/server/features/ai-visibility/repositories/googleModeRepairRepository";
import {
  executeGoogleMode,
  simulateGoogleMode,
} from "../src/server/features/ai-visibility/services/googleModeMaintenance";
import { requiredEnv } from "./cli-utils";

const str = { type: "string" } as const;
const { values: args } = parseArgs({
  options: {
    project: str,
    file: str,
    local: str,
    remote: str,
    postgres: { type: "boolean" },
    through: str,
    run: str,
    location: str,
    language: str,
    "all-markets": { type: "boolean" },
    target: str,
    apply: str,
    rollback: str,
    offset: str,
    limit: str,
  },
});
const project = z.uuid().parse(args.project);
const file = resolve(z.string().min(1).parse(args.file));
const checksum = args.apply ?? args.rollback;
if (
  [args.local, args.remote, args.postgres].filter(Boolean).length !== 1 ||
  (args.apply !== undefined && args.rollback !== undefined) ||
  (checksum !== undefined &&
    (args.run !== undefined ||
      args.through !== undefined ||
      args.location !== undefined ||
      args.language !== undefined ||
      args["all-markets"] ||
      !args.target)) ||
  (checksum === undefined &&
    ((args["all-markets"]
      ? args.location !== undefined || args.language !== undefined
      : !args.location || !args.language) ||
      args.offset !== undefined ||
      args.limit !== undefined ||
      args.target !== undefined))
)
  throw new Error(
    "Specify one database and one operation. Scope writes via the reviewed inventory.",
  );

async function operate(db: RepairSql, target: string) {
  if (checksum === undefined) {
    const through = z.iso
      .datetime()
      .parse(args.through ?? new Date().toISOString());
    const report = await simulateGoogleMode(db, {
      target,
      project,
      through,
      run: z.uuid().optional().parse(args.run),
      market: args["all-markets"]
        ? undefined
        : {
            locationCode: z.coerce
              .number()
              .int()
              .positive()
              .parse(args.location),
            languageCode: z.string().min(1).parse(args.language),
          },
    });
    const json = JSON.stringify(report, null, 2);
    writeFileSync(file, json, { mode: 0o600, flag: "wx", flush: true });
    console.log({
      target,
      total: report.total,
      counts: report.counts,
      sha256: await sha256Hex(json),
    });
    return;
  }
  const input = readFileSync(file, "utf8");
  if (target !== args.target || checksum !== (await sha256Hex(input)))
    throw new Error("Wrong target or inventory digest");
  console.log(
    await executeGoogleMode(db, { target, project }, JSON.parse(input), {
      action: args.apply ? "apply" : "rollback",
      offset: Number(args.offset ?? 0),
      limit: Number(args.limit ?? 20),
      onProgress: (next) => console.log({ next }),
    }),
  );
}

async function runPostgres() {
  const url = new URL(requiredEnv("POSTGRES_DATABASE_URL"));
  if (
    !url.hostname ||
    !url.pathname.slice(1) ||
    !["postgres:", "postgresql:"].includes(url.protocol)
  )
    throw new Error("Specify a PostgreSQL host and database");
  const sql = postgres(url.href, { max: 1 });
  function params(query: string) {
    let n = 0;
    return query.replaceAll("?", () => "$" + ++n);
  }
  try {
    await operate(
      {
        dialect: "postgres",
        read: (query, values) => sql.unsafe(params(query), values),
        async runBatch(statements) {
          await sql.begin("isolation level serializable", async (tx) => {
            for (const s of statements) await tx.unsafe(params(s.sql), s.args);
          });
        },
      },
      "postgres:" +
        sql.options.host.join(",") +
        ":" +
        sql.options.port.join(",") +
        "/" +
        sql.options.database,
    );
  } finally {
    await sql.end();
  }
}

async function runD1() {
  const local = args.local ? realpathSync(args.local) : null;
  const configPath = local
    ? resolve("wrangler.jsonc")
    : realpathSync(z.string().min(1).parse(args.remote));
  const remote = local
    ? null
    : z
        .strictObject({
          name: z.string().optional(),
          account_id: z.string().optional(),
          compatibility_date: z.string().optional(),
          d1_databases: z.tuple([
            z.strictObject({
              database_name: z.string().optional(),
              binding: z.literal("DB"),
              remote: z.literal(true),
              database_id: z.uuid(),
            }),
          ]),
        })
        .parse(JSON.parse(readFileSync(configPath, "utf8")));
  const proxy = await getPlatformProxy<{ DB: D1Database }>({
    configPath,
    persist: local ? { path: resolve(local, "v3") } : false,
    remoteBindings: !!remote,
  });
  const db = proxy.env.DB;
  const prepare = (s: Statement) => db.prepare(s.sql).bind(...s.args);
  try {
    await operate(
      {
        dialect: "d1",
        read: async (sql, values) =>
          (await prepare({ sql, args: values }).all()).results,
        async runBatch(statements) {
          await db.batch(statements.map(prepare));
        },
      },
      remote ? "d1:" + remote.d1_databases[0].database_id : "local:" + local,
    );
  } finally {
    await proxy.dispose();
  }
}

// Database errors may include bound parameters, including private response text.
try {
  if (args.postgres) await runPostgres();
  else await runD1();
} catch (error) {
  console.error(
    "Repair stopped. Check scope, migrations, inventory, and the last verified offset.",
    error instanceof Error ? error.name : "",
  );
  process.exitCode = 1;
}
