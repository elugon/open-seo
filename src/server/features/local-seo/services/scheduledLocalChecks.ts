import { customerHasPaidPlan } from "@/server/billing/subscription";
import { asAppError, describeError } from "@/server/lib/errors";
import { FeatureFlag, isFeatureFlagOn } from "@/server/lib/featureFlags";
import { isHostedServerAuthMode } from "@/server/lib/runtime-env";
import { localScheduleDate, nextLocalCheckAt } from "@/shared/local-schedule";
import { LocalScanStatus } from "@/shared/local-seo";
import { MAX_LOCAL_SEARCHES } from "@/types/schemas/local-seo";
import { LocalScheduleRepository as repo } from "../repositories/LocalScheduleRepository";
import { LocalSeoService } from "./LocalSeoService";

type Due = Awaited<ReturnType<typeof repo.due>>[number];

async function runOffice(
  { schedule, projectId, organizationId }: Due,
  hosted: boolean,
  budget: { remaining: number },
) {
  const now = new Date().toISOString();
  const lease = await repo.reserve(schedule, now);
  if (!lease) return;
  const { trackerId, timeZone, localTime, maxCostCredits } = schedule;
  const { scheduledFor, outcome, reason, id } = lease.occurrence;
  const next = nextLocalCheckAt(scheduledFor, localTime, timeZone, now);
  const pause = (message: string) =>
    repo.finish(lease, null, "paused", message);
  if (outcome !== "reserved")
    return repo.finish(
      lease,
      outcome === "paused" ? null : next,
      outcome,
      reason,
    );
  const { tracker, estimate, checks } = await LocalSeoService.getTracker(
    projectId,
    trackerId,
  );
  const existing = checks.find((check) => check.id === id);
  if (existing && existing.status !== LocalScanStatus.Queued) {
    return existing.status === LocalScanStatus.Failed
      ? repo.finish(lease, next, "missed", "La medición no se pudo completar.")
      : repo.finish(lease, next, "submitted", null);
  }
  if (
    localScheduleDate(scheduledFor, timeZone) !==
    localScheduleDate(now, timeZone)
  )
    return repo.finish(
      lease,
      next,
      "missed",
      "Venció la fecha sin iniciar la medición.",
    );
  if (existing)
    return repo.finish(
      lease,
      scheduledFor,
      "reserved",
      "Pendiente de confirmar el inicio.",
    );
  if (tracker.archivedAt || !estimate.searches)
    return pause("La oficina está archivada o sin palabras clave.");
  if (estimate.costCredits > maxCostCredits)
    return pause("Se superó el límite de créditos aprobado.");
  if (estimate.searches > budget.remaining)
    return repo.finish(
      lease,
      scheduledFor,
      "reserved",
      "Pendiente de capacidad.",
    );
  if (
    hosted &&
    !(await customerHasPaidPlan(organizationId, { retryDenied: true }))
  )
    return pause("Se necesita un plan activo.");
  // A pause while obtaining billing data revokes our reservation.
  const beforeCreate = () =>
    repo.isCurrent(projectId, trackerId, lease.revision);
  if (!(await beforeCreate())) return;
  try {
    const check = await LocalSeoService.startCheck(
      { projectId, trackerId, requestId: id, maxCostCredits },
      {
        projectId,
        organizationId,
        userId: "system",
        userEmail: "system@openseo.so",
      },
      beforeCreate,
    );
    if (check.id === id) budget.remaining -= estimate.searches;
    // startCheck may return a concurrent manual check. A newly queued run
    // also needs one reconciliation tick before it can count as submitted.
    if (check.id !== id || check.status === LocalScanStatus.Queued) {
      return repo.finish(
        lease,
        scheduledFor,
        "reserved",
        check.id !== id
          ? "Hay otra medición en curso."
          : "Pendiente de confirmar el inicio.",
      );
    }
    if (check.status === LocalScanStatus.Failed)
      return repo.finish(
        lease,
        next,
        "missed",
        "La medición no se pudo completar.",
      );
    return repo.finish(lease, next, "submitted", null);
  } catch (error) {
    const code = asAppError(error)?.code;
    if (code === "INSUFFICIENT_CREDITS")
      return pause("No hay créditos suficientes.");
    if (code === "VALIDATION_ERROR")
      return pause("Revisa la configuración y el límite de créditos.");
    throw error;
  }
}

export async function runScheduledLocalChecks() {
  if (await isFeatureFlagOn(FeatureFlag.PauseScheduledRankChecks)) return;
  const due = await repo.due(new Date().toISOString());
  const hosted = await isHostedServerAuthMode();
  // Each tick must accommodate at least one full office.
  const budget = { remaining: MAX_LOCAL_SEARCHES };
  const deadline = Date.now() + 3 * 60_000;
  for (const office of due) {
    if (!budget.remaining || Date.now() >= deadline) break;
    try {
      await runOffice(office, hosted, budget);
    } catch (error) {
      // The expiring lease lets the next tick recover the same request ID.
      console.error(
        "[cron] local-seo",
        office.schedule.trackerId,
        describeError(error),
      );
    }
  }
}
