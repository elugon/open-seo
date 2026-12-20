import type { AiAnswer } from "@/shared/ai-visibility";
import { AiVisibilityError } from "./aiVisibilityErrors";

const ANSWER_LIMIT = 24_000;
const CONVERSATION_ANSWER_LIMIT = 8_000;

async function revisionFor(answer: AiAnswer, splitSources: boolean) {
  const text = JSON.stringify([
    "unicode-page-v2",
    splitSources,
    answer.sources,
    answer.consultedSources,
    answer.followup?.sources,
    answer.followup?.consultedSources,
    answer.observation.id,
    answer.answerMarkdown,
    answer.answerText,
    answer.followup?.answerMarkdown ?? null,
    answer.followup?.modelVerification ?? null,
  ]);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/** Each text maps the shared page offset to its own code point boundary. */
function textBoundary(text: string | null | undefined, offset: number) {
  const high = text?.charCodeAt(offset - 1) ?? 0;
  const low = text?.charCodeAt(offset) ?? 0;
  return high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff
    ? offset - 1
    : offset;
}

function textSlice(text: string | null, start: number, end: number) {
  return (
    text?.slice(textBoundary(text, start), textBoundary(text, end)) ?? null
  );
}

function hasText(page: AiAnswer) {
  return (
    page.answerText || page.answerMarkdown || page.followup?.answerMarkdown
  );
}

export async function pageAiAnswer(
  answer: AiAnswer,
  cursor: string | null | undefined,
  maxPageChars: number,
): Promise<AiAnswer> {
  const textLength = Math.max(
    answer.answerMarkdown?.length ?? 0,
    answer.answerText?.length ?? 0,
    answer.followup?.answerMarkdown?.length ?? 0,
  );
  const limit = answer.followup ? CONVERSATION_ANSWER_LIMIT : ANSWER_LIMIT;
  const fits = (page: AiAnswer) =>
    maxPageChars === Infinity || JSON.stringify(page).length <= maxPageChars;
  if (!cursor && textLength <= limit && fits(answer)) return answer;

  // If sources alone crowd out the text, continue the same cursor through
  // each ordered list after the text. Ordinary pages retain their metadata.
  const lists = [
    answer.sources,
    answer.consultedSources,
    answer.followup?.sources,
    answer.followup?.consultedSources,
  ];
  const splitSources = JSON.stringify(lists).length > maxPageChars / 2;
  const length =
    textLength +
    (splitSources ? lists.reduce((n, list) => n + (list?.length ?? 0), 0) : 0);
  const revision = await revisionFor(answer, splitSources);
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

  const pageAt = (end: number): AiAnswer => {
    let base = textLength;
    function sliceList<T>(list: T[]) {
      if (!splitSources) return list;
      const listStart = base;
      base += list.length;
      return list.slice(
        Math.max(0, start - listStart),
        Math.max(0, end - listStart),
      );
    }
    const textStart = textBoundary(answer.answerText, start);
    const textEnd = textBoundary(answer.answerText, end);
    return {
      ...answer,
      sources: sliceList(answer.sources),
      consultedSources:
        answer.consultedSources && sliceList(answer.consultedSources),
      answerText: answer.answerText?.slice(textStart, textEnd) ?? null,
      answerMarkdown: textSlice(answer.answerMarkdown, start, end),
      ...(answer.followup && {
        followup: {
          ...answer.followup,
          sources: sliceList(answer.followup.sources),
          consultedSources:
            answer.followup.consultedSources &&
            sliceList(answer.followup.consultedSources),
          answerMarkdown: textSlice(answer.followup.answerMarkdown, start, end),
        },
      }),
      mentions: answer.mentions.map(({ domain, spans }) => ({
        domain,
        spans:
          textStart < textEnd
            ? spans
                .filter((span) => span.start < textEnd && span.end > textStart)
                .map((span) => ({
                  start: Math.max(span.start, textStart) - textStart,
                  end: Math.min(span.end, textEnd) - textStart,
                }))
            : [],
      })),
      nextCursor: end < length ? `${end}.${revision}` : null,
      truncated: end < length,
    };
  };

  const end = Math.min(start + limit, length);
  const preferred = pageAt(end);
  if (fits(preferred) && (hasText(preferred) || end >= textLength))
    return preferred;

  // Find the longest slice that fits without splitting a source or code point.
  let low = start + 1;
  let high = end - 1;
  let page: AiAnswer | undefined;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const candidate = pageAt(middle);
    if (fits(candidate)) {
      if (hasText(candidate) || middle > textLength) page = candidate;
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
