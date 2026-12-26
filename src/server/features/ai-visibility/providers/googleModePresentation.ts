import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { sortBy } from "remeda";

const options = { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] };
type Root = ReturnType<typeof fromMarkdown>;
type Node = Root | Root["children"][number];
type Table = Extract<Node, { type: "table" }>;
type Block = Extract<Node, { type: "paragraph" | "tableCell" }>;
type Edit = { start: number; end: number; value: string };

// GFM drops surplus cells. Require independent confirmation of the width
// and a unique split inside a plain bold label before escaping a pipe.
function splitLabel(table: Table, source: string): Edit | undefined {
  const [header, ...rows] = table.children;
  const width = header.children.length;
  const odd = rows.filter((row) => row.children.length !== width);
  if (
    rows.length < 2 ||
    odd.length !== 1 ||
    odd[0].children.length !== width + 1
  )
    return;

  const cells = odd[0].children;
  let edit: Edit | undefined;
  for (let i = 1; i < cells.length; i++) {
    const left = cells[i - 1].children;
    const right = cells[i].children;
    if (
      left.length !== 1 ||
      right.length !== 1 ||
      left[0].type !== "text" ||
      right[0].type !== "text"
    )
      continue;
    const start = left[0].position?.start.offset;
    const end = right[0].position?.end.offset;
    if (start == null || end == null) continue;
    const label = source.slice(start, end);
    if (
      !/^\*\*[\p{L}\p{N}][\p{L}\p{M}\p{N} -]* \| [\p{L}\p{N}][\p{L}\p{M}\p{N} -]*\*\*$/u.test(
        label,
      )
    )
      continue;
    if (edit) return;
    const pipe = start + label.indexOf("|");
    edit = { start: pipe, end: pipe, value: "\\" };
  }
  return edit;
}

// A leading list marker can otherwise turn "[x]" or "[name]: ..." into
// a task or link definition. Only an existing bold group may lead a block.
function canUnwrap(
  inside: string,
  previous: string,
  first: boolean,
  afterLink: boolean,
) {
  if (/[\r\n]/.test(inside) || !/\S$/.test(inside)) return false;
  if (first) return inside.startsWith(" **") && inside.endsWith("**");
  const attached = /\p{L}/u.test(previous);
  if (attached && /^:(?: [\p{L}\d]|$)/u.test(inside)) return true;
  if ((!attached && previous !== " ") || !inside.startsWith(" ")) return false;
  if (
    /^ \([^()+*=<>]+\+?\)(?::| \p{L}+)?$/u.test(inside) &&
    /\p{L}/u.test(inside)
  )
    return true;
  if (inside.startsWith(" /")) return true;
  if (previous === " " && inside.endsWith("**")) return true;
  if (inside.startsWith(" [") && inside.includes("](") && inside.endsWith(")"))
    return true;
  if (afterLink && /^ \p{L}(?: [\p{L} -]+:)?$/u.test(inside)) return true;
  // A phrase, not isolated operators or instructions about asterisks.
  return /^(?: [\p{L}\p{M}]+){4,}$/u.test(inside);
}

// Only literal delimiters left by GFM qualify. Never pair across blocks,
// code, escapes or other opaque inline content.
function proseEdits(block: Block, source: string, edits: Edit[]) {
  const markers: { offset: number; afterLink: boolean }[] = [];
  const local: Edit[] = [];
  for (const [i, child] of block.children.entries()) {
    if (
      child.type === "strong" ||
      child.type === "link" ||
      child.type === "emphasis"
    )
      continue;
    if (child.type !== "text") return;
    const start = child.position?.start.offset;
    const end = child.position?.end.offset;
    if (
      start == null ||
      end == null ||
      source.slice(start, end) !== child.value
    )
      return;
    for (const match of child.value.matchAll(/\*{2,}/g)) {
      const offset = start + match.index;
      if (
        match[0] === "****" &&
        child.value === " **** " &&
        block.children[i - 1]?.type === "link" &&
        block.children[i + 1]?.type === "link"
      ) {
        local.push({ start: offset, end: offset + 5, value: "" });
      } else if (match[0] === "**")
        markers.push({
          offset,
          afterLink:
            match.index === 1 && block.children[i - 1]?.type === "link",
        });
      else return;
    }
  }
  if (markers.length % 2) return;
  for (let i = 0; i < markers.length; i += 2) {
    const { offset: open, afterLink } = markers[i];
    const close = markers[i + 1].offset;
    const inside = source.slice(open + 2, close);
    const previous = source[open - 1] ?? "";
    const first = open === block.position?.start.offset;
    // Unlinked parentheses followed by another operand are ambiguous,
    // even for words such as "base ** (a - b)** exponent".
    if (
      inside.startsWith(" (") &&
      !afterLink &&
      ((previous === " " &&
        !/\p{L}{2} $/u.test(source.slice(Math.max(0, open - 3), open))) ||
        (!inside.endsWith(":") &&
          /^[ \t]+[\p{L}\p{N}_]/u.test(source.slice(close + 2))))
    )
      continue;
    if (
      !/^(?:$|[\s.,;!?])/.test(source[close + 2] ?? "") ||
      !canUnwrap(inside, previous, first, afterLink)
    )
      continue;
    const trim = first || previous === " ";
    local.push(
      { start: open, end: open + (trim ? 3 : 2), value: "" },
      { start: close, end: close + 2, value: "" },
    );
  }
  edits.push(...local);
}

function hasCandidate(source: string) {
  return (
    /(?:^| )\*\* /m.test(source) ||
    source.includes(" **** ") ||
    /\*\*[: ][^*\r\n]*\*\*(?=[\s.,;!?]|$)/m.test(source) ||
    /\*\*[^*|\r\n]+ \| [^*|\r\n]+\*\*/.test(source)
  );
}

/** Presentation only. Evidence and UTF-16 mention offsets use answerContent. */
export function googleModePresentation(source: string) {
  // Skip ordinary bold text and bound the extra GFM parse on pathological
  // captures. Leave oversized inputs intact, including their evidence.
  if (
    !source.includes("**") ||
    source.length > 64_000 ||
    !hasCandidate(source) ||
    source.split("**", 513).length > 512
  )
    return source;
  const edits: Edit[] = [];
  function visit(node: Node) {
    if (node.type === "table") {
      const edit = splitLabel(node, source);
      if (edit) edits.push(edit);
      else if (
        node.children.some(
          (row) => row.children.length !== node.children[0].children.length,
        )
      )
        return;
    }
    if (node.type === "paragraph" || node.type === "tableCell")
      proseEdits(node, source, edits);
    else if ("children" in node)
      for (const child of node.children) visit(child);
  }
  visit(fromMarkdown(source, options));
  if (!edits.length) return source;
  const chunks: string[] = [];
  let offset = 0;
  for (const { start, end, value } of sortBy(edits, (edit) => edit.start)) {
    if (start < offset) return source;
    chunks.push(source.slice(offset, start), value);
    offset = end;
  }
  return chunks.join("") + source.slice(offset);
}
