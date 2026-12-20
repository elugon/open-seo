import type {
  AiAnswer,
  AiWebEvidence,
  AiWebEvidenceItem,
  AiWebEvidenceKind,
} from "@/shared/ai-visibility";
import {
  AiVisibilityRepository as repo,
  type ObservationWithPrompt,
  type RunRow,
} from "../repositories/AiVisibilityRepository";
import { AiVisibilityError } from "./aiVisibilityErrors";
import { aiObservationRows } from "./aiVisibilityObservationView";

export type StoredWebItem = AiWebEvidenceItem & {
  kind: AiWebEvidenceKind | "followup_search_results";
};

export function evidenceItems(
  rows: StoredWebItem[],
  kind: StoredWebItem["kind"],
) {
  return rows
    .filter((row) => row.kind === kind)
    .map(({ position, value, title }) => ({ position, value, title }));
}

export function webEvidenceView(
  observation: ObservationWithPrompt,
  rows?: StoredWebItem[],
): AiWebEvidence {
  const collection = (
    kind: AiWebEvidenceKind,
    status: ObservationWithPrompt["searchResultsStatus"],
  ) => ({
    status: status ?? ("not_collected" as const),
    ...(rows &&
      status === "provided" && {
        items: evidenceItems(rows, kind),
      }),
  });
  return {
    search_results: collection(
      "search_results",
      observation.searchResultsStatus,
    ),
    fan_out_queries: collection(
      "fan_out_queries",
      observation.fanOutQueriesStatus,
    ),
  };
}

export async function loadWebEvidencePage(
  observation: ObservationWithPrompt,
  run: RunRow,
  kind: AiWebEvidenceKind,
  cursor: string | null | undefined,
  maxPageChars: number,
): Promise<AiAnswer> {
  if (observation.engine !== "chatgpt" || observation.methodology)
    throw new AiVisibilityError(
      "ANSWER_NOT_FOUND",
      "This collection has no ChatGPT web evidence.",
    );
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(
      JSON.stringify([kind, observation.id, observation.collectedAt]),
    ),
  );
  const revision = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  const [position, key] = cursor?.split(".") ?? [];
  if (cursor && key !== revision)
    throw new AiVisibilityError(
      "ANSWER_CURSOR_STALE",
      "This cursor belongs to a different evidence page.",
    );
  const pageSize = 10;
  const webEvidence = webEvidenceView(observation);
  const [rows, citedEvidence] = await Promise.all([
    webEvidence[kind].status === "provided"
      ? repo.getWebEvidencePage(
          observation.id,
          kind,
          Number(position ?? 0),
          pageSize + 1,
        )
      : [],
    repo.getEvidence([observation.id]),
  ]);
  const base = {
    observation: aiObservationRows([observation], citedEvidence)[0],
    answerText: null,
    answerMarkdown: null,
    sources: [],
    mentions: [],
    requestedLocationCode: run.locationCode,
    requestedLanguageCode: run.languageCode,
    evidencePage: kind,
  };
  for (
    let count = Math.min(rows.length, pageSize);
    count >= Math.min(rows.length, 1);
    count--
  ) {
    const items = rows.slice(0, count);
    const more = count < rows.length;
    const page: AiAnswer = {
      ...base,
      webEvidence: {
        ...webEvidence,
        [kind]: {
          ...webEvidence[kind],
          ...(webEvidence[kind].status === "provided" && { items }),
        },
      },
      nextCursor: more ? `${items.at(-1)?.position}.${revision}` : null,
      truncated: more,
    };
    if (JSON.stringify(page).length <= maxPageChars) return page;
  }
  throw new AiVisibilityError(
    "ANSWER_PAGE_TOO_LARGE",
    "The stored web evidence exceeds the tool output budget.",
  );
}
