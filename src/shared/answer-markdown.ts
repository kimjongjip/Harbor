import { normalizeMath } from "./math.js";

/** ChatGPT's marks for its own app: a card, a source, a name with more to see.
 * They stand between private letters, `<start>kind<next>data<end>`; the last
 * one has no end yet while the answer is written. */
const marks =
  /\uE200([a-z_]{0,40})((?:\uE202[^\uE200-\uE202\n]*)*)(?:\uE201|$)/g;

function said(kind: string, data: string): string {
  const parts = data.split("\uE202").slice(1);
  if (kind === "url" && parts.length > 1) return `[${parts[0]}](${parts[1]})`;
  if (kind !== "entity" && kind !== "genui") return "";
  try {
    const value = JSON.parse(parts[0]);
    // ["city", "Seoul", …]
    if (kind === "entity") return typeof value[1] === "string" ? value[1] : "";
    const [name, card] = Object.entries<any>(value)[0];
    return /math/.test(name) && typeof card?.content === "string"
      ? `\n$$\n${card.content}\n$$\n`
      : "";
  } catch {
    return "";
  }
}

/** Without what only the ChatGPT app can draw. */
export const withoutAppMarks = (text: string) =>
  text.includes("\uE200")
    ? text.replace(marks, (_, kind: string, data: string) => said(kind, data))
    : text;

/** How an answer begins, on one line of a notice. It can be cut anywhere. */
export const plainLine = (text: string) =>
  withoutAppMarks(text)
    .replace(/(^|\s)#{1,6}\s+/g, "$1")
    .replace(/\*\*(\S(?:[^*]*\S)?)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();

/** Stands for a letter, and is taken out of the finished document. */
const LETTER = "\uE2FF";
const bold = new RegExp(
  [
    // Code and formulas stay as they are.
    /```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`/,
    /\$\$[\s\S]*?\$\$|\$[^$\n]+\$|\\[\s\S]/,
    /\*\*(?<inner>(?![\s*])(?:`[^`\n]*`|[^*`\n]|\*(?!\*))+?(?<![\s*]))\*\*(?!\*)/,
  ]
    .map(({ source }) => source)
    .join("|"),
  "gu",
);
const letter = /[\p{L}\p{N}]/u;
const mark = /[\p{P}\p{S}]/u;

/** Markdown takes `**“가”**는` for plain asterisks: a sign stands before them
 * and a letter behind, as Korean has it all the time. */
const koreanBold = (text: string) =>
  text.replace(bold, (whole, ...rest) => {
    const { inner } = rest.at(-1) as { inner?: string };
    if (!inner) return whole;
    const at = rest.at(-3) as number;
    const opens = letter.test(text[at - 1] ?? "") && mark.test(inner[0]);
    const closes =
      mark.test(inner.at(-1)!) && letter.test(text[at + whole.length] ?? "");
    return `**${opens ? LETTER : ""}${inner}${closes ? LETTER : ""}**`;
  });

/** An AI's answer as Markdown that reads as it was meant. */
export const answerMarkdown = (text: string) =>
  koreanBold(normalizeMath(withoutAppMarks(text)));

interface Node {
  children?: Node[];
  [key: string]: unknown;
}
/** A remark plugin that belongs to `answerMarkdown`. */
export function remarkAnswer() {
  const clean = (node: Node) => {
    for (const key of ["value", "url", "title", "alt"])
      if (typeof node[key] === "string")
        node[key] = (node[key] as string).replaceAll(LETTER, "");
    node.children?.forEach(clean);
  };
  return clean;
}
