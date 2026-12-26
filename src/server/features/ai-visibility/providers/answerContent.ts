import { googleModeMarkdown } from "./googleModeMarkdown";

export const GOOGLE_MODE_VERSION = 1;

export function answerContent(
  markdown: string | null,
  version: number | null = null,
) {
  const effective =
    markdown && version === GOOGLE_MODE_VERSION
      ? googleModeMarkdown(markdown, citationPill)
      : { markdown, prose: markdown };
  return {
    answerMarkdown: effective.markdown,
    answerText: effective.prose ? markdownToText(effective.prose) : null,
  };
}

/**
 * Plain answer prose for brand matching. Citation pills (`[1]`, `[example.com]`)
 * are evidence of a source, not a textual mention, so they are removed.
 */
function markdownToText(markdown: string): string {
  return markdown
    .replace(/!\[[^\]]*\]\([^)\s]*\)/g, "")
    .replace(
      /\[((?:[^[\]]|\[[^\]]*\])*)\]\((https?:\/\/[^)\s]+)\)/g,
      (_, label: string, url: string) =>
        citationPill(label, url) ? "" : label,
    )
    .replace(/\*\*|__|`/g, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^(\s*)[*+-]\s+/gm, "$1");
}

function citationPill(label: string, url: string): boolean {
  const text = label
    .replace(/^\[|\]$/g, "")
    .trim()
    .toLowerCase();
  if (/^\d+$/.test(text)) return true;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return text.replace(/^www\./, "") === host.replace(/^www\./, "");
  } catch {
    return false;
  }
}
