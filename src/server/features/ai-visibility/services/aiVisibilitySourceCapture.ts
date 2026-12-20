import { aiEngineIsDiagnosticApi } from "@/shared/ai-visibility";
import type { ObservationWithPrompt } from "../repositories/AiVisibilityRepository";

// Older API captures did not distinguish consulted pages from cited pages.
export function hasApiSourceCapture(
  row: Pick<ObservationWithPrompt, "engine" | "searchResultsStatus">,
) {
  return (
    aiEngineIsDiagnosticApi(row.engine) &&
    row.searchResultsStatus === "provided"
  );
}
