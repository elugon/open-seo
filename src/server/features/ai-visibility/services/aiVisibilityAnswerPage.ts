import type { AiAnswer } from "@/shared/ai-visibility";
import { AiVisibilityError } from "./aiVisibilityErrors";

const ANSWER_LIMIT = 24_000;
const CONVERSATION_ANSWER_LIMIT = 8_000;

async function revisionFor(answer: AiAnswer) {
  const text = JSON.stringify([
    answer.observation.id,
    answer.answerMarkdown,
    answer.answerText,
    answer.followup?.answerMarkdown ?? null,
  ]);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export async function pageAiAnswer(
  answer: AiAnswer,
  cursor: string | null | undefined,
  maxPageChars: number,
): Promise<AiAnswer> {
  const length = Math.max(
    answer.answerMarkdown?.length ?? 0,
    answer.answerText?.length ?? 0,
    answer.followup?.answerMarkdown?.length ?? 0,
  );
  const limit = answer.followup ? CONVERSATION_ANSWER_LIMIT : ANSWER_LIMIT;
  const fits = (page: AiAnswer) =>
    maxPageChars === Infinity || JSON.stringify(page).length <= maxPageChars;
  if (!cursor && length <= limit && fits(answer)) return answer;

  const revision = await revisionFor(answer);
  const [offset, expectedRevision] = cursor?.split(".") ?? [];
  const start = Number(offset ?? 0);
  if (
    cursor &&
    cursor !== "0" &&
    (expectedRevision !== revision || start >= length)
  )
    throw new AiVisibilityError(
      "ANSWER_CURSOR_STALE",
      "The stored answer changed or this cursor has expired.",
    );

  const pageAt = (end: number): AiAnswer => ({
    ...answer,
    answerText: answer.answerText?.slice(start, end) ?? null,
    answerMarkdown: answer.answerMarkdown?.slice(start, end) ?? null,
    ...(answer.followup && {
      followup: {
        ...answer.followup,
        answerMarkdown:
          answer.followup.answerMarkdown?.slice(start, end) ?? null,
      },
    }),
    mentions: answer.mentions.map(({ domain, spans }) => ({
      domain,
      spans: spans
        .filter((span) => span.start < end && span.end > start)
        .map((span) => ({
          start: Math.max(span.start, start) - start,
          end: Math.min(span.end, end) - start,
        })),
    })),
    nextCursor: end < length ? `${end}.${revision}` : null,
    truncated: end < length,
  });

  const end = Math.min(start + limit, length);
  const preferred = pageAt(end);
  if (fits(preferred)) return preferred;

  // Preserve all source metadata. Find a shorter text slice that fits with it.
  let low = start + 1;
  let high = end - 1;
  let page: AiAnswer | undefined;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const candidate = pageAt(middle);
    if (fits(candidate)) {
      page = candidate;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  if (!page)
    throw new AiVisibilityError(
      "ANSWER_PAGE_TOO_LARGE",
      "The stored answer's evidence exceeds the tool output budget.",
    );
  return page;
}
