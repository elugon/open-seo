import { env } from "cloudflare:workers";
import type { z } from "zod";

import { dataforseoPricing } from "@/server/lib/dataforseo/pricing";
import {
  getOrCreateOrganizationCustomer,
  getUsageCreditsRemaining,
  type BillingCustomerContext,
} from "@/server/billing/subscription";
import { isHostedServerAuthMode } from "@/server/lib/runtime-env";
import { AppError } from "@/server/lib/errors";
import {
  creditsForProviderUsd,
  autumnSeoDataCreditsToUsd,
} from "@/shared/billing";
import {
  buildLocalGrid,
  isLocalScanActive,
  LocalPointStatus,
  LocalScanStatus,
} from "@/shared/local-seo";
import {
  type createLocalTrackerSchema,
  type startLocalCheckSchema,
  type updateLocalAreaSchema,
  type updateLocalKeywordsSchema,
} from "@/types/schemas/local-seo";
import {
  LocalSeoRepository as repo,
  type LocalCheckRow,
  type HistoryCursor,
  type LocalTrackerRow,
} from "../repositories/LocalSeoRepository";
import { localProfileRequest } from "./localProfileCollection";
import { listTrackers, setOffice, setRival } from "./localOffices";
import { summarizeLocalRanks } from "@/shared/local-comparisons";
import {
  finalizeLocalCheck,
  localPointSearch,
  measurementConfig,
} from "./localSeoCollection";

import {
  isWorkflowActive,
  readWorkflowStatus,
  startWorkflow,
  STUCK_RUN_AFTER_MS,
  terminateStuckWorkflow,
} from "@/server/lib/startWorkflow";

import { lookupBusiness } from "./lookupLocalBusiness";
async function requireTracker(projectId: string, trackerId: string) {
  const tracker = await repo.getTracker(projectId, trackerId);
  if (!tracker)
    throw new AppError(
      "VALIDATION_ERROR",
      "Local SEO tracker not found in this project.",
    );
  return tracker;
}

/** Validates generated coordinates before storing an unusable tracker. */
function requireGridOnMap(
  center: { latitude: number; longitude: number },
  gridSize: number,
  spacingKm: number,
) {
  for (const point of buildLocalGrid(center, gridSize, spacingKm)) {
    if (Math.abs(point.latitude) > 85 || Math.abs(point.longitude) > 180)
      throw new AppError(
        "VALIDATION_ERROR",
        "This grid extends beyond the map. Choose a smaller grid or spacing.",
      );
  }
}

async function createTracker(
  input: z.infer<typeof createLocalTrackerSchema>,
  languageCode: string,
) {
  const keywords = [...new Set(input.keywords)];
  const tracker = {
    id: crypto.randomUUID(),
    projectId: input.projectId,
    ...input.business,
    gridSize: input.gridSize,
    spacingKm: input.spacingKm,
    languageCode,
    createdAt: new Date().toISOString(),
  };
  requireGridOnMap(tracker, tracker.gridSize, tracker.spacingKm);
  await repo.createTracker(
    tracker,
    keywords.map((keyword) => ({
      id: crypto.randomUUID(),
      trackerId: tracker.id,
      keyword,
    })),
  );
  return tracker;
}

/** Matches the per-search credit holds the check's live searches reserve. */
function checkCostCredits(tracker: LocalTrackerRow, keywords: number) {
  if (!keywords) return 0;
  const search = localPointSearch(measurementConfig(tracker), "", tracker);
  return (
    keywords *
      tracker.gridSize ** 2 *
      creditsForProviderUsd(dataforseoPricing.serp.local(search)) +
    creditsForProviderUsd(
      dataforseoPricing.business.myBusinessInfo(localProfileRequest(tracker)),
    )
  );
}

async function reconcileCheck(check: LocalCheckRow) {
  if (!isLocalScanActive(check.status)) return check;
  const status = await readWorkflowStatus(env.LOCAL_RANK_WORKFLOW, check.id);
  const ageMs = Date.now() - new Date(check.createdAt).getTime();
  // A failed lookup says nothing about the workflow: treat it as still active.
  if (status === null || (status !== "missing" && isWorkflowActive(status))) {
    // An instance can report "running" forever (a frozen step), which would
    // block the tracker for good. Past the stuck limit, stop it and finish.
    if (ageMs < STUCK_RUN_AFTER_MS) return check;
    await terminateStuckWorkflow(env.LOCAL_RANK_WORKFLOW, check.id);
  } else if (
    (status === "missing" || status.status === "unknown") &&
    ageMs < 60_000
  ) {
    // Startup and a missing workflow share this grace period.
    return check;
  }
  const error =
    "The check stopped before all results were saved. Completed points remain available; a new check uses credits.";
  await finalizeLocalCheck(check.projectId, check.id, error);
  return (await repo.getCheck(check.projectId, check.id)) ?? check;
}

const PAGE_SIZE = 24;
async function getTracker(
  projectId: string,
  trackerId: string,
  cursor?: HistoryCursor,
) {
  const tracker = await requireTracker(projectId, trackerId);
  const [terms, page, rivals, offices] = await Promise.all([
    repo.getKeywords(trackerId, true),
    repo.listChecks(projectId, trackerId, PAGE_SIZE + 1, cursor),
    repo.listRivals(trackerId),
    repo.listOffices(projectId),
  ]);
  const keywords = terms.filter((k) => !k.archivedAt);
  const checks = page.slice(0, PAGE_SIZE);
  const last = checks.at(-1);
  const reconciled = await Promise.all(checks.map(reconcileCheck));
  const checkIds = checks.map((check) => check.id);
  const [scans, summaries, configs] = await Promise.all([
    repo.listScans(projectId, trackerId, checkIds),
    repo.getScanSummaries(projectId, trackerId, checkIds),
    repo.configs(projectId, trackerId, checkIds),
  ]);
  const byCheck = new Map(configs.map((config) => [config.checkId, config]));
  const summaryByScan = new Map(
    summaries.map(({ scanId, ...counts }) => [
      scanId,
      summarizeLocalRanks(counts),
    ]),
  );
  const costCredits = checkCostCredits(tracker, keywords.length);
  return {
    tracker,
    keywords,
    checks: reconciled,
    offices,
    pinned: rivals.map((row) => row.identity),
    archivedKeywords: terms.filter((k) => k.archivedAt),
    nextCursor:
      page.length > PAGE_SIZE && last
        ? { createdAt: last.createdAt, id: last.id }
        : null,
    scans: scans.map((scan) => ({
      ...scan,
      config: byCheck.get(scan.checkId) ?? null,
      summary: summaryByScan.get(scan.id),
    })),
    estimate: {
      costCredits,
      costUsd: autumnSeoDataCreditsToUsd(costCredits),
      keywords: keywords.length,
      points: tracker.gridSize ** 2,
      searches: keywords.length * tracker.gridSize ** 2,
    },
  };
}

/** The tracker's check that is still running, per its workflow. */
async function runningCheck(projectId: string, trackerId: string) {
  const active = await repo.getActiveCheck(projectId, trackerId);
  return active && isLocalScanActive((await reconcileCheck(active)).status)
    ? active
    : null;
}

/** A running check reads the tracker and saves results under it, so changes
 *  to the tracker wait for the check to finish. */
async function requireIdleTracker(projectId: string, trackerId: string) {
  const tracker = await requireTracker(projectId, trackerId);
  if (tracker.archivedAt) throw new AppError("CONFLICT");
  if (await runningCheck(projectId, trackerId))
    throw new AppError(
      "VALIDATION_ERROR",
      "Wait for the current check to finish before changing this business.",
    );
  return tracker;
}

/** New checks use the new area. Earlier checks keep the points they searched. */
async function updateArea(input: z.infer<typeof updateLocalAreaSchema>) {
  const { projectId, trackerId, ...area } = input;
  await requireIdleTracker(projectId, trackerId);
  requireGridOnMap(area, area.gridSize, area.spacingKm);
  await repo.updateTrackerArea(projectId, trackerId, area);
}

/**
 * Whether the tracker was deleted: false, with nothing deleted, while a check
 * is running. The list this is called from cannot know about the check, so it
 * gets an answer to explain instead of an error code.
 */
async function deleteTracker(projectId: string, trackerId: string) {
  await requireTracker(projectId, trackerId);
  if (await runningCheck(projectId, trackerId)) return false;
  await repo.deleteTracker(projectId, trackerId);
  return true;
}

async function updateKeywords(
  input: z.infer<typeof updateLocalKeywordsSchema>,
) {
  await requireIdleTracker(input.projectId, input.trackerId);
  const existing = await repo.getKeywords(input.trackerId, true);
  const keywords = [...new Set(input.keywords)];
  await repo.saveKeywords(
    input.trackerId,
    keywords.map((keyword) => ({
      id:
        existing.find((row) => row.keyword === keyword)?.id ??
        crypto.randomUUID(),
      trackerId: input.trackerId,
      keyword,
      archivedAt: null,
    })),
    existing
      .filter((row) => !row.archivedAt && !keywords.includes(row.keyword))
      .map((row) => row.id),
  );
}

async function startCheck(
  input: z.infer<typeof startLocalCheckSchema>,
  customer: BillingCustomerContext,
  beforeCreate?: () => Promise<boolean>,
) {
  const tracker = await requireTracker(input.projectId, input.trackerId);
  if (tracker.archivedAt) throw new AppError("CONFLICT");
  const keywords = await repo.getKeywords(tracker.id);
  if (!keywords.length)
    throw new AppError(
      "VALIDATION_ERROR",
      "Add keywords before checking rankings.",
    );
  const existing = await repo.getCheck(input.projectId, input.requestId);
  if (existing && existing.trackerId !== tracker.id)
    throw new AppError("CONFLICT");
  if (existing) return existing;
  const active = await runningCheck(input.projectId, tracker.id);
  if (active) return active;
  const costCredits = checkCostCredits(tracker, keywords.length);
  if (costCredits > input.maxCostCredits)
    throw new AppError(
      "VALIDATION_ERROR",
      "The check estimate changed. Review the new cost before checking rankings.",
    );
  if (await isHostedServerAuthMode()) {
    const { id } = await getOrCreateOrganizationCustomer(customer);
    const credits = await getUsageCreditsRemaining(id);
    if (
      Math.max(credits.monthlyRemaining, 0) +
        Math.max(credits.topupRemaining, 0) <
      costCredits
    )
      throw new AppError("INSUFFICIENT_CREDITS");
  }
  if (beforeCreate && !(await beforeCreate())) throw new AppError("CONFLICT");
  const check: LocalCheckRow = {
    id: input.requestId,
    projectId: input.projectId,
    trackerId: tracker.id,
    status: LocalScanStatus.Queued,
    error: null,
    createdAt: new Date().toISOString(),
    completedAt: null,
  };
  const scans = keywords.map((keyword) => ({
    ...check,
    id: crypto.randomUUID(),
    checkId: check.id,
    keywordId: keyword.id,
  }));
  try {
    await repo.createCheck(
      check,
      { checkId: check.id, ...measurementConfig(tracker) },
      scans,
      scans.flatMap((scan) =>
        buildLocalGrid(tracker, tracker.gridSize, tracker.spacingKm).map(
          (point) => ({
            id: crypto.randomUUID(),
            scanId: scan.id,
            ...point,
            status: LocalPointStatus.Pending,
          }),
        ),
      ),
    );
  } catch (error) {
    const blocker = await repo.getActiveCheck(input.projectId, tracker.id);
    if (blocker) return blocker;
    throw error;
  }
  try {
    await startWorkflow(
      env.LOCAL_RANK_WORKFLOW,
      {
        id: check.id,
        params: { checkId: check.id, customer, captureProfile: true },
      },
      "local rank check",
    );
  } catch (error) {
    // Nothing paid is posted here; reconciliation fails the check later.
    console.error("[local-seo] workflow start failed:", error);
  }
  return check;
}

async function getScan(projectId: string, scanId: string, trackerId?: string) {
  const scan = await repo.getScan(projectId, scanId);
  if (!scan || (trackerId && scan.trackerId !== trackerId))
    throw new AppError(
      "VALIDATION_ERROR",
      "Local SEO scan not found in this project.",
    );
  const check = await repo.getCheck(projectId, scan.checkId);
  if (check) await reconcileCheck(check);
  // Every point's businesses come with the scan (at most 25 × 20 rows), so
  // switching points never waits on a request.
  const [points, results, [config]] = await Promise.all([
    repo.getPoints(scan.id),
    repo.getScanResults(projectId, scan.id),
    repo.configs(projectId, scan.trackerId, [scan.checkId]),
  ]);
  return {
    createdAt: scan.createdAt,
    config: config ?? null,
    scan: (await repo.getScan(projectId, scanId)) ?? scan,
    points,
    results,
  };
}

export const LocalSeoService = {
  listTrackers,
  setOffice,
  setRival,
  lookupBusiness,
  createTracker,
  getTracker,
  updateArea,
  deleteTracker,
  updateKeywords,
  startCheck,
  getScan,
};
