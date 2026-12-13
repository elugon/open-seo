import { ReportService } from "@/server/features/reports/services/ReportService";
import { AppError } from "@/server/lib/errors";
import { REPORT_MAX_TITLE_CHARS } from "@/types/schemas/reports";
import { loadLocalSummary } from "./localSummary";
import { localReportDocument } from "./localReportDocument";

type Selection = {
  projectId: string;
  trackerId: string;
  checkId: string;
  compareCheckId: string | null;
};

async function prepare(selection: Selection) {
  const snapshot = await loadLocalSummary(selection);
  if (!snapshot || snapshot.provisional || !snapshot.summary.completed)
    throw new AppError(
      "VALIDATION_ERROR",
      "Selecciona una medición completada.",
    );
  if (selection.compareCheckId && !snapshot.comparison)
    throw new AppError(
      "VALIDATION_ERROR",
      "Las mediciones no son comparables.",
    );
  return localReportDocument(snapshot);
}

async function preview(selection: Selection) {
  const { html } = await prepare(selection);
  // A new document, never a saved report. The preview has neither a widget
  // script nor network access, and is displayed in a fully sandboxed frame.
  return {
    html: html.replace(
      "<head>",
      `<head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">`,
    ),
  };
}

async function create(
  selection: Selection,
  actor: { organizationId: string; userId: string },
) {
  const document = await prepare(selection);
  // Report titles are unique per project. Never supply an existing report ID.
  const suffix = " · " + crypto.randomUUID().slice(0, 8);
  const title =
    document.title.slice(0, REPORT_MAX_TITLE_CHARS - suffix.length) + suffix;
  const { reportId } = await ReportService.saveReport({
    projectId: selection.projectId,
    organizationId: actor.organizationId,
    createdByUserId: actor.userId,
    createdBy: "OpenSEO",
    html: document.html,
    summary: document.summary,
    title,
  });
  return { reportId };
}

export const LocalReportService = { preview, create };
