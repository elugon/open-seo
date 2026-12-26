import { answerContent, GOOGLE_MODE_VERSION } from "../providers/answerContent";
import {
  citationsFrom,
  linkedPages,
  type AiCitation,
} from "../providers/dataforseoEvidence";
import type { AiBrand } from "@/shared/ai-visibility";
import { matchAiBrand } from "./aiVisibilityMatching";

type HistoricalMatch = AiBrand & {
  id: string;
  mentioned: boolean;
  firstMention: number | null;
  cited: boolean;
};

export interface HistoricalAnswer {
  id: string;
  runId: string;
  projectId: string;
  locationCode: number;
  languageCode: string;
  runStatus: string;
  completedAt: string | null;
  linked: boolean;
  status: string;
  collectedAt: string | null;
  methodology: string | null;
  processingVersion: number | null;
  answerMarkdown: string | null;
  matches: HistoricalMatch[];
  sources: (AiCitation & { id: string })[];
}

function skip(reason: string) {
  return { kind: "skipped" as const, reason };
}

/** Only re-interpret evidence whose original results we can reproduce. */
export function planGoogleModeRepair(row: HistoricalAnswer) {
  if (
    !["completed", "partial"].includes(row.runStatus) ||
    row.status !== "completed"
  )
    return {
      kind: "excluded" as const,
      reason: row.runStatus + "/" + row.status,
    };
  if (row.methodology !== null) return skip("unsupported_provider");
  if (row.processingVersion === GOOGLE_MODE_VERSION)
    return { kind: "processed" as const };
  if (row.processingVersion !== null) return skip("unknown_version");
  if (!row.linked || !row.completedAt || !row.collectedAt)
    return skip("incomplete_capture");
  if (!row.answerMarkdown?.trim()) return skip("empty");
  if (
    row.matches.filter((m) => m.own).length !== 1 ||
    row.matches.some((m) => !m.name.trim() || !m.domain.trim()) ||
    new Set(row.matches.map((m) => m.domain.toLowerCase())).size !==
      row.matches.length
  )
    return skip("incomplete_brands");
  if (
    row.sources.some((source, i) => {
      try {
        const url = new URL(source.url);
        return (
          source.position !== i + 1 ||
          url.hostname !== source.domain ||
          !["https:", "http:"].includes(url.protocol)
        );
      } catch {
        return true;
      }
    })
  )
    return skip("invalid_sources");

  const urls = new Set(row.sources.map((source) => source.url));
  if (
    citationsFrom(linkedPages(row.answerMarkdown)).some(
      (source) => !urls.has(source.url),
    )
  )
    return skip("missing_linked_source");
  const original = answerContent(row.answerMarkdown);
  const corrected = answerContent(row.answerMarkdown, GOOGLE_MODE_VERSION);
  if (!original.answerText?.trim() || !corrected.answerText?.trim())
    return skip("empty");
  if (
    original.answerMarkdown === corrected.answerMarkdown &&
    original.answerText === corrected.answerText
  )
    return { kind: "unchanged" as const };
  const evaluate = (text: string, match: HistoricalMatch) =>
    matchAiBrand(
      {
        answerText: text,
        citations: row.sources,
        answerMarkdown: row.answerMarkdown,
        collectedAt: row.collectedAt,
      },
      match,
    );
  const matches: HistoricalMatch[] = [];
  let change: "visual" | "position" | "mention" = "visual";
  for (const prior of row.matches) {
    const old = evaluate(original.answerText, prior);
    if (
      old.mentioned !== prior.mentioned ||
      old.firstMention !== prior.firstMention ||
      old.cited !== prior.cited
    )
      return skip("unverifiable_results");
    const updated = evaluate(corrected.answerText, prior);
    if (prior.mentioned && !updated.mentioned) return skip("lost_mention");
    if (prior.mentioned !== updated.mentioned) change = "mention";
    else if (
      prior.firstMention !== updated.firstMention &&
      change !== "mention"
    )
      change = "position";
    matches.push({ ...prior, ...updated });
  }
  return {
    kind: "candidate" as const,
    change,
    next: { ...row, processingVersion: GOOGLE_MODE_VERSION, matches },
  };
}
