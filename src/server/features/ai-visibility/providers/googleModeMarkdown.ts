import { fromMarkdown } from "mdast-util-from-markdown";

type Node =
  | ReturnType<typeof fromMarkdown>
  | ReturnType<typeof fromMarkdown>["children"][number];

// DataForSEO localizes the delimiters, including inside single code spans.
// Keep each pair together so mixed or ordinary code stays literal.
const highlights = [
  ["Inicio del resaltado", "Fin del resaltado"],
  ["Highlight start", "Highlight end"],
  ["Beginn der Markierung", "Ende der Markierung"],
].map(([open, close]) => ({
  start: `[${open}]`,
  end: `[${close}]`,
  markers: new RegExp(
    String.raw`(?<!\\)\[${open}\] ?| ?(?<!\\)\[${close}\]`,
    "gu",
  ),
}));

function highlightedCode(raw: string) {
  for (const { start, end } of highlights) {
    const prefix = "` " + start + " ";
    const suffix = " " + end + " `";
    if (raw.startsWith(prefix) && raw.endsWith(suffix)) {
      const prose = raw.slice(prefix.length, -suffix.length);
      if (prose && !/[`\n<>[\]]/.test(prose)) return prose;
    }
  }
}

/** Edit source ranges, never reserialize the tree or rebuild a destination. */
export function googleModeMarkdown(
  markdown: string,
  isPill: (label: string, url: string) => boolean,
) {
  const active = highlights.filter(
    ({ start, end }) => markdown.includes(start) || markdown.includes(end),
  );
  if (!markdown.includes("](") && !active.length)
    return { markdown, prose: markdown };
  const output: string[] = [];
  const plain: string[] = [];
  let offset = 0;
  function replace(start: number, end: number, value: string, prose = value) {
    const gap = markdown.slice(offset, start);
    output.push(gap, value);
    plain.push(gap, prose);
    offset = end;
  }

  function removeCopy(text: string, label: string, url: string, end: number) {
    if (
      !/\p{L}/u.test(label) ||
      !text.endsWith(label) ||
      !markdown.startsWith("[" + label + "](", end) ||
      isPill(label, url)
    )
      return text;
    const prefix = text.slice(0, -label.length);
    // Do not eat a suffix of a word, an address or an unrelated label.
    return /[\p{L}\p{M}\p{N}_@/\\.-]$/u.test(prefix) ||
      /(?:https?:\/\/|www\.)\S*$/iu.test(prefix)
      ? text
      : prefix;
  }

  function visit(parent: Node) {
    if (!("children" in parent)) return;
    for (const [index, node] of parent.children.entries()) {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (start == null || end == null) continue;
      const raw = markdown.slice(start, end);
      if (node.type === "text" || node.type === "inlineCode") {
        let value: string;
        if (node.type === "inlineCode") {
          const prose = highlightedCode(raw);
          if (!prose) continue;
          value = prose;
        } else {
          value = raw;
          for (const { markers } of active) value = value.replace(markers, "");
        }
        const next = parent.children[index + 1];
        if (
          next?.type === "link" &&
          next.position?.start.offset === end &&
          /^https?:\/\//i.test(next.url) &&
          next.children.length === 1 &&
          next.children[0].type === "text"
        )
          value = removeCopy(value, next.children[0].value, next.url, end);
        if (value !== raw) replace(start, end, value);
      } else if (
        node.type === "link" &&
        raw.startsWith("[") &&
        /^https?:\/\//i.test(node.url) &&
        node.children.length === 1 &&
        node.children[0].type === "text"
      ) {
        // Use the entire destination, even for nested parentheses and titles.
        const label = node.children[0].value;
        replace(start, end, raw, isPill(label, node.url) ? "" : label);
      } else if (
        node.type !== "link" &&
        node.type !== "linkReference" &&
        "children" in node
      ) {
        visit(node);
      }
    }
  }
  visit(fromMarkdown(markdown));
  const tail = markdown.slice(offset);
  return { markdown: output.join("") + tail, prose: plain.join("") + tail };
}
