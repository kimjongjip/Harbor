import type { NativeRun } from "./mobile/terminal-flow";

/**
 * A text the CLI has drawn, as the Markdown it was written in.
 *
 * Harbor typesets every text of a conversation, but one that is not saved yet
 * exists only as terminal rows. Showing those rows first and the document a
 * moment later would change the look of each text while it is being read. So
 * the rows are read back: wrapped rows are joined, and bold, code, headings,
 * lists, quotes and tables get their Markdown again. The saved text then takes
 * its place without a visible change.
 *
 * Presentation only, and only until the text is saved. Whatever cannot be told
 * from the rows stays the plain text it is.
 */

interface Span {
  text: string;
  /** Undefined in the colour of the body text. */
  color?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  dim?: boolean;
}
interface Line {
  /** From the first visible character on. */
  spans: Span[];
  text: string;
  /** Spaces before it, within the block it belongs to. */
  indent: number;
  /** Columns the whole terminal row takes. */
  width: number;
}
interface Style {
  codex: boolean;
  /** Columns a row can take. */
  columns: number;
}
interface Block {
  markdown: string;
  /** The line it starts with. */
  row: number;
  /** An empty row stands before it. */
  gap: boolean;
  /** Code and tables are taken literally. */
  literal?: boolean;
}

const wide =
  /[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\ua960-\ua97f\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6]|\p{Emoji_Presentation}/u;
const joining = /[\p{M}\u200b-\u200d\ufe0f]/u;

/** Terminal columns of a text. */
export function columnsOf(text: string) {
  if (/^[\x20-\x7e]*$/.test(text)) return text.length;
  let width = 0;
  for (const char of text)
    width += char < "\u0300" ? 1 : joining.test(char) ? 0 : wide.test(char) ? 2 : 1;
  return width;
}

const textOf = (spans: readonly Span[]) => spans.map((span) => span.text).join("");

/** Without its first characters. */
function cut(spans: readonly Span[], count: number): Span[] {
  const result: Span[] = [];
  for (const span of spans) {
    if (count < span.text.length) result.push(count > 0 ? { ...span, text: span.text.slice(count) } : span);
    count -= span.text.length;
  }
  return result;
}

function trimEnd(spans: readonly Span[]): Span[] {
  const result = [...spans];
  while (result.length) {
    const last = result[result.length - 1],
      text = last.text.trimEnd();
    if (text) {
      if (text !== last.text) result[result.length - 1] = { ...last, text };
      break;
    }
    result.pop();
  }
  return result;
}

function toLine(spans: readonly Span[], width: number, indent = 0): Line {
  const text = textOf(spans).trimEnd(),
    lead = text.length - text.trimStart().length;
  return { spans: trimEnd(cut(spans, lead)), text: text.trim(), indent: indent + lead, width };
}

/** Its line without the first characters, such as a list's bullet. */
const without = (line: Line, count: number): Line => toLine(cut(line.spans, count), line.width);

function readSpans(runs: readonly NativeRun[], body: string): Span[] {
  return runs.map(({ text, style }) => {
    const decoration = String(style.textDecoration ?? "");
    return {
      // Claude keeps a list number and its first word on one row this way.
      text: text.replaceAll("\u00a0", " "),
      ...(style.color !== undefined && style.color !== body ? { color: String(style.color) } : {}),
      ...(style.fontWeight ? { bold: true } : {}),
      ...(style.fontStyle === "italic" ? { italic: true } : {}),
      ...(style.opacity !== undefined ? { dim: true } : {}),
      ...(decoration.includes("underline") ? { underline: true } : {}),
      ...(decoration.includes("line-through") ? { strike: true } : {}),
    };
  });
}

/** The colour of ordinary text: the theme's, unless the CLI sets its own. */
function bodyColor(rows: readonly (readonly NativeRun[])[], foreground: string) {
  const amount = new Map<string, number>();
  for (const runs of rows)
    for (const { text, style } of runs) {
      const color = String(style.color ?? foreground),
        length = text.trim().length;
      if (length && color === foreground) return foreground;
      if (length) amount.set(color, (amount.get(color) ?? 0) + length);
    }
  return [...amount].sort((a, b) => b[1] - a[1])[0]?.[0] ?? foreground;
}

const listMark = /^(?:[-*+•◦▪‣]|\d{1,9}[.)])(?:\s+|$)/;
const horizontalRule = /^(?:[-—─]{3,}|\*{3,}|_{3,})$/;
const tableTop = /^[┌╭]/;
const tableSide = /^[│┃├┠╞]/;
/** Codex rules its tables with one line per column. */
const headRule = /^━+(?:\s{2,}━+)*$/;
const rowRule = /^─+(?:\s{2,}─+)*$/;
const tree = /^[\s│]*[├└]─/;

const quoteMark = ({ codex }: Style) => (codex ? /^>(?:\s|$)/ : /^▎\s?/);
const visible = (line: Line) => line.spans.filter((span) => span.text.trim());

function chunkEnd(lines: readonly Line[], from: number) {
  let end = from;
  while (end < lines.length && lines[end].text) end++;
  return end;
}

/** The next row's first word would have fitted, so the CLI broke the row on
 * purpose and not because it was full. */
function deliberate(previous: Line, next: Line, max: number) {
  const word = /^\S+/.exec(next.text)?.[0] ?? "";
  return previous.width + 1 + columnsOf(word) <= max;
}

/** Syllables that end a Korean word far more often than they stand in one. */
const wordEnd = /[가-힣][은는을를의와과며에로고한할된될]$/;
/** Unless the next one goes on with it: 있는|지, 한|다, 프로|그램. */
const wordPart = /^[다지데서는도만의까게요니면고며나라러려록자죠던든기음은을를이가에으들적되된될돼하한할함합했해큼씩]|^(?:그램|젝트|세스|토콜|필|퍼티|덕션|드|그)/;

/** What two rows of one paragraph are joined with. */
function seam(previous: Line, next: Line, { codex, columns }: Style, max = columns) {
  const before = /\S+$/.exec(previous.text)?.[0] ?? "",
    after = /^\S+/.exec(next.text)?.[0] ?? "",
    room = max - previous.width;
  // A single newline in Markdown is a space, which is also how the saved text
  // will read. Codex draws a code block without a language the same way, whose
  // lines must stay apart.
  if (deliberate(previous, next, max)) return codex ? "\n" : " ";
  const left = [...before].at(-1) ?? "",
    right = [...after][0] ?? "";
  if (codex) {
    // It breaks between any two syllables, but not before a full stop. The
    // one that did not fit tells whether a space must have stood there; if
    // both are possible, most breaks are inside a word.
    if (wide.test(left) && wide.test(right))
      return room >= columnsOf(/^.[.,!?…:;)\]}%"'”’」』]*/u.exec(after)![0]) ||
        (wordEnd.test(before) && !wordPart.test(after)) ||
        (before === "수" && /^[있없]/.test(after))
        ? " "
        : "";
    if (/[/\\-]$/.test(before) && /[/\\]/.test(before)) return "";
  }
  // A word longer than a row is cut where the row ends.
  return room < 1 && max > 40 && columnsOf(before) + columnsOf(after) > max ? "" : " ";
}

/** A question as the CLI repeats it on its screen, as the plain text it is. */
export function questionText(rows: readonly string[], { codex, columns }: { codex: boolean; columns: number }) {
  // Both CLIs keep the last column of its box empty.
  const style = { codex, columns: columns - 1 };
  const lines = rows.map((row, index) => {
    const text = row.replaceAll("\u00a0", " ").trimEnd(),
      mark = (index ? /^ {0,2}/ : /^\s*[❯›»>]\s?/).exec(text)?.[0].length ?? 0;
    return toLine([{ text: text.slice(mark) }], columnsOf(text));
  });
  while (lines.length && !lines.at(-1)!.text) lines.pop();
  let result = "";
  for (const [at, line] of lines.entries()) {
    const previous = lines[at - 1];
    if (previous)
      result +=
        !line.text || !previous.text || deliberate(previous, line, style.columns)
          ? "\n" + " ".repeat(line.indent)
          : seam(previous, line, style);
    result += line.text;
  }
  return result.trim();
}

const sameStyle = (a: Span, b: Span) =>
  a.color === b.color &&
  !a.bold === !b.bold &&
  !a.italic === !b.italic &&
  !a.underline === !b.underline &&
  !a.strike === !b.strike;

function joinLines(lines: readonly Line[], style: Style, max?: number): Span[] {
  const spans = [...lines[0].spans];
  for (let at = 1; at < lines.length; at++) {
    const text = seam(lines[at - 1], lines[at], style, max),
      before = spans.at(-1),
      after = lines[at].spans[0];
    if (text)
      spans.push(
        text !== "\n" && before && after && sameStyle(before, after) ? { ...before, text } : { text },
      );
    spans.push(...lines[at].spans);
  }
  return spans;
}

const isCode = (span: Span) =>
  span.color !== undefined && !span.bold && !span.italic && !span.underline && !span.dim;
const kind = (span: Span) =>
  isCode(span)
    ? "code"
    : [span.bold && "bold", span.italic && "italic", span.strike && "strike", span.underline && "link"]
        .filter(Boolean)
        .join(" ");

/** Neighbours drawn alike, with the spaces around them left outside. */
function pieces(spans: readonly Span[]) {
  const joined: { kind: string; text: string }[] = [];
  const add = (kind: string, text: string) => {
    const last = joined.at(-1);
    if (!text) return;
    if (last?.kind === kind) last.text += text;
    else joined.push({ kind, text });
  };
  for (const [index, span] of spans.entries()) {
    if (span.text.trim()) add(kind(span), span.text);
    else {
      // The space inside a phrase may have lost the phrase's style.
      const next = spans.slice(index + 1).find((other) => other.text.trim()),
        last = joined.at(-1);
      add(last && next && last.kind === kind(next) ? last.kind : "", span.text);
    }
  }
  return joined.flatMap(({ kind, text }) => {
    if (!kind) return [{ kind, text }];
    const [, lead, core, trail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text)!;
    return [
      { kind: "", text: lead },
      { kind, text: core },
      { kind: "", text: trail },
    ].filter((piece) => piece.text);
  });
}

function codeSpan(text: string) {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((run) => run[0].length));
  if (!longest) return "`" + text + "`";
  const ticks = "`".repeat(longest + 1);
  return `${ticks} ${text} ${ticks}`;
}

function inline(spans: readonly Span[]): string {
  const parts: { kind: string; text: string }[] = [];
  for (const piece of pieces(spans)) {
    const last = parts.at(-1);
    if (last && !last.kind && !piece.kind) last.text += piece.text;
    else parts.push({ ...piece });
  }
  const target = /^[^\s()<>]+$/;
  let result = "";
  const written: string[] = [];
  const put = (text: string) => written.push(text);
  for (let at = 0; at < parts.length; at++) {
    const { kind, text } = parts[at];
    if (kind.includes("link")) {
      const open = parts[at + 1],
        url = parts[at + 2],
        close = parts[at + 3];
      // "label (address)", both underlined.
      if (/^\s?\($/.test(open?.text ?? "") && !open.kind && url?.kind.includes("link") && target.test(url.text) &&
          (!close || (!close.kind && close.text.startsWith(")")))) {
        put(`[${text}](${url.text})`);
        if (close) close.text = close.text.slice(1);
        at += 2;
        continue;
      }
      // "label (address)", where only the address is.
      const next = parts[at + 1],
        before = written.at(-1) ?? "",
        label = /(\S+) \($/.exec(before);
      if (label && target.test(text) && (!next || (!next.kind && next.text.startsWith(")")))) {
        written[written.length - 1] = `${before.slice(0, label.index)}[${label[1]}](${text})`;
        if (next) next.text = next.text.slice(1);
        continue;
      }
      put(text);
      continue;
    }
    if (kind === "code") {
      put(codeSpan(text));
      continue;
    }
    const marks =
      (kind.includes("strike") ? "~~" : "") + (kind.includes("bold") ? "**" : "") + (kind.includes("italic") ? "*" : "");
    put(marks + text + [...marks].reverse().join(""));
  }
  result = written.join("");
  return result.replace(/[ \t]*\n[ \t]*/g, "  \n").trim();
}

const plain = (spans: readonly Span[], color?: string): Span[] =>
  spans.map((span) => ({
    text: span.text,
    ...(span.color !== undefined && span.color !== color && !span.bold ? { color: span.color } : {}),
    ...(span.strike ? { strike: true } : {}),
  }));

/** The rows of a chunk that show code, counted from its first one. */
function codeRows(lines: readonly Line[], from: number, to: number, { codex, columns }: Style) {
  const chunk = lines.slice(from, to);
  if (tableTop.test(chunk[0].text)) return from;
  if (chunk.some((line) => tree.test(line.text))) return to;
  if (listMark.test(chunk[0].text) && !(codex && !chunk[0].spans.some((span) => span.color === undefined)))
    return from;
  if (codex) {
    // Highlighted code sets every colour; prose keeps the body's.
    const coded = (line: Line) => {
      const spans = visible(line);
      return spans.length > 0 && !spans.some((span) => span.color === undefined || span.bold) && spans.some(isCode);
    };
    let end = from;
    while (end < to && coded(lines[end])) end++;
    if (end > from) return end;
    // Without a language only the indents of the lines are left to tell.
    const indented = chunk.some((line, index) => index > 0 && line.indent > chunk[0].indent && !listMark.test(line.text)),
      broken = chunk.every((line, index) => !index || deliberate(chunk[index - 1], line, columns));
    return indented && broken ? to : from;
  }
  const spans = chunk.flatMap(visible);
  if (spans.some((span) => span.bold)) return from;
  const colors = new Set(spans.filter(isCode).map((span) => span.color)),
    body = spans.some((span) => span.color === undefined);
  return colors.size > 1 || (colors.size === 1 && !body) ? to : from;
}

/** Code goes on over empty rows as long as more of it follows. */
function codeEnd(lines: readonly Line[], from: number, style: Style) {
  let end = from,
    colors: Set<string | undefined> | undefined;
  for (let row = from; row < lines.length; ) {
    const chunk = chunkEnd(lines, row);
    let stop = codeRows(lines, row, chunk, style);
    const own = new Set(lines.slice(row, stop > row ? stop : chunk).flatMap(visible).map((span) => span.color));
    // Claude draws code without a language in the one colour of inline code,
    // which highlighted code does not use: another block.
    if (!style.codex && colors) {
      const used = [...own].filter((color) => color !== undefined);
      if (stop === row && colors.size > 1 && used.length && used.every((color) => colors!.has(color))) stop = chunk;
      else if ((own.size === 1 || colors.size === 1) && ![...own].some((color) => colors!.has(color))) break;
    }
    if (stop === row) break;
    colors = own;
    end = stop;
    if (stop < chunk) break;
    for (row = chunk; row < lines.length && !lines[row].text; ) row++;
  }
  return end;
}

function fence(lines: readonly Line[]) {
  const base = Math.min(...lines.filter((line) => line.text).map((line) => line.indent)),
    text = lines.map((line) => (line.text ? " ".repeat(line.indent - base) + line.text : "")).join("\n"),
    ticks = text.includes("```") ? "~~~~" : "```";
  return `${ticks}\n${text}\n${ticks}`;
}

const cell = (spans: readonly Span[]) => inline(spans).replace(/\s*\n\s*/g, " ").replace(/\|/g, "\\|");

/** Rows of a cell, one below the other. */
function joinCell(rows: readonly Span[][], width: number, style: Style) {
  const lines = rows.map((spans) => toLine(spans, columnsOf(textOf(spans).trim()))).filter((line) => line.text);
  return lines.length ? joinLines(lines, { ...style, columns: width }).map((span) => (span.text === "\n" ? { ...span, text: " " } : span)) : [];
}

function tableMarkdown(rows: string[][]) {
  const columns = Math.max(...rows.map((row) => row.length)),
    line = (row: string[]) => `| ${Array.from({ length: columns }, (_, at) => row[at] ?? "").join(" | ")} |`;
  return [line(rows[0]), `|${" --- |".repeat(columns)}`, ...rows.slice(1).map(line)].join("\n");
}

function boxTable(lines: readonly Line[], from: number, style: Style) {
  let end = from + 1;
  while (end < lines.length && tableSide.test(lines[end].text)) end++;
  const last = /^[└╰]/.test(lines[end]?.text ?? "") ? end + 1 : end;
  // The rows of a table whose head has left the screen have no meaning alone.
  if (!tableTop.test(lines[from].text)) return { markdown: fence(lines.slice(from, last)), end: last };
  const groups: Span[][][][] = [[]];
  for (const line of lines.slice(from + 1, end)) {
    if (/^[├┠╞]/.test(line.text)) {
      groups.push([]);
      continue;
    }
    const cells: Span[][] = [[]];
    for (const span of line.spans)
      for (const [index, text] of span.text.split(/[│┃]/).entries()) {
        if (index) cells.push([]);
        if (text) cells.at(-1)!.push({ ...span, text });
      }
    groups.at(-1)!.push(cells.slice(1, -1));
  }
  const widths = lines[from].text.split(/[┬┌┐╭╮]/).slice(1, -1).map((part) => part.length - 2);
  const rows = groups
    .filter((group) => group.length)
    .map((group) => widths.map((width, at) => cell(joinCell(group.map((cells) => cells[at] ?? []), width, style))));
  return rows.length ? { markdown: tableMarkdown(rows), end: last } : undefined;
}

/** Part of a line between two of its columns. */
function slice(line: Line, from: number, to: number): Span[] {
  const result: Span[] = [];
  let at = line.indent;
  for (const span of line.spans) {
    let text = "";
    for (const char of span.text) {
      if (at >= from && at < to) text += char;
      at += columnsOf(char);
    }
    if (text) result.push({ ...span, text });
  }
  return result;
}

function ruledTable(lines: readonly Line[], from: number, style: Style) {
  let rule = from;
  while (rule < Math.min(lines.length, from + 4) && lines[rule].text && !headRule.test(lines[rule].text)) rule++;
  if (rule === from || !headRule.test(lines[rule]?.text ?? "")) return;
  const starts = [...lines[rule].text.matchAll(/━+/g)].map((match) => ({
    from: match.index! + lines[rule].indent,
    width: match[0].length - 2,
  }));
  const groups: Line[][] = [lines.slice(from, rule) as Line[], []];
  let end = rule + 1;
  for (; end < lines.length && lines[end].text; end++) {
    if (rowRule.test(lines[end].text)) groups.push([]);
    // The cells stand one column in; a row at the margin is no longer one.
    else if (lines[end].indent <= lines[rule].indent) break;
    else groups.at(-1)!.push(lines[end]);
  }
  const rows = groups
    .filter((group) => group.length)
    .map((group, index) =>
      starts.map(({ from, width }, at) => {
        const spans = joinCell(
          group.map((line) => slice(line, from, starts[at + 1]?.from ?? Infinity)),
          width,
          style,
        );
        return cell(index ? spans : plain(spans).map(({ text }) => ({ text })));
      }),
    );
  return { markdown: tableMarkdown(rows), end };
}

function join(blocks: readonly Block[]) {
  return blocks.map(({ markdown, gap }, at) => (at ? (gap ? "\n\n" : "\n") : "") + markdown).join("");
}

function list(lines: readonly Line[], from: number, style: Style) {
  const base = lines[from].indent,
    ordered = /^\d/.test(lines[from].text);
  let result = "",
    end = from,
    gap = false;
  for (let row = from; row < lines.length; ) {
    if (!lines[row].text) {
      gap = true;
      row++;
      continue;
    }
    const mark = listMark.exec(lines[row].text);
    if (lines[row].indent !== base || !mark || /^\d/.test(mark[0]) !== ordered) break;
    const offset = base + mark[0].length;
    const own = [without(lines[row], mark[0].length)];
    let next = row + 1;
    for (; next < lines.length; next++) {
      const line = lines[next];
      if (line.text && line.indent <= base) break;
      own.push({ ...line, indent: Math.max(0, line.indent - offset) });
    }
    while (own.length > 1 && !own.at(-1)!.text) own.pop();
    const bullet = ordered ? `${mark[0].trim()} ` : "- ";
    if (result) result += gap ? "\n\n" : "\n";
    result += bullet + join(parse(own, style)).replace(/\n(?=[^\n])/g, "\n" + " ".repeat(bullet.length));
    end = row + own.length;
    gap = false;
    row = end;
  }
  return { markdown: result, end };
}

function quote(lines: readonly Line[], from: number, style: Style) {
  const mark = quoteMark(style),
    color = lines[from].spans[0].color;
  const own: Line[] = [];
  let end = from;
  for (; end < lines.length; end++) {
    const match = mark.exec(lines[end].text);
    if (!match) break;
    const line = without(lines[end], match[0].length);
    // The whole quote is drawn in its own way; that is not part of the text.
    own.push({
      ...line,
      spans: line.spans.map((span) => ({
        ...span,
        italic: style.codex ? span.italic : undefined,
        color: span.color === color ? undefined : span.color,
      })),
    });
  }
  const text = join(parse(own, style));
  return { markdown: text.replace(/^/gm, "> ").replace(/^> $/gm, ">"), end };
}

/** Its level, if the row is a heading. */
function headingLevel(lines: readonly Line[], at: number, { codex }: Style) {
  const line = lines[at],
    spans = visible(line);
  if (codex) {
    const mark = /^(#{1,6})\s+\S/.exec(line.text);
    return mark && (spans[0].bold || spans[0].italic) ? mark[1].length : 0;
  }
  // Claude draws one as a bold line of its own.
  if (!spans.every((span) => span.bold) || (at > 0 && lines[at - 1].text) || lines[at + 1]?.text) return 0;
  if (/[.:：。]$/.test(line.text)) return 0;
  return spans.every((span) => span.underline) ? 1 : 2;
}

function begins(lines: readonly Line[], at: number, style: Style) {
  const line = lines[at];
  return (
    !line.text ||
    listMark.test(line.text) ||
    horizontalRule.test(line.text) ||
    quoteMark(style).test(line.text) ||
    tableTop.test(line.text) ||
    headingLevel(lines, at, style) > 0 ||
    (style.codex && headRule.test(lines[at + 1]?.text ?? "")) ||
    (style.codex &&
      deliberate(lines[at - 1], line, style.columns) &&
      codeRows(lines, at, at + 1, style) > at)
  );
}

function parse(lines: readonly Line[], style: Style): Block[] {
  const blocks: Block[] = [];
  let gap = false,
    at = 0;
  const add = ({ markdown, end }: { markdown: string; end: number }, literal?: boolean) => {
    if (markdown) blocks.push({ markdown, row: at, gap, ...(literal ? { literal } : {}) });
    gap = false;
    at = end;
  };
  while (at < lines.length) {
    const line = lines[at];
    if (!line.text) {
      gap = true;
      at++;
      continue;
    }
    const table =
      tableTop.test(line.text) || (tableSide.test(line.text) && !tree.test(line.text))
        ? boxTable(lines, at, style)
        : style.codex
          ? ruledTable(lines, at, style)
          : undefined;
    if (table) {
      add(table, true);
      continue;
    }
    if (style.codex && (rowRule.test(line.text) || headRule.test(line.text)) && !horizontalRule.test(line.text)) {
      at++;
      continue;
    }
    if (quoteMark(style).test(line.text) && (!style.codex || line.spans[0].color !== undefined)) {
      add(quote(lines, at, style));
      continue;
    }
    const level = headingLevel(lines, at, style);
    if (level) {
      const spans = style.codex ? cut(line.spans, /^#+\s+/.exec(line.text)![0].length) : line.spans;
      add({ markdown: `${"#".repeat(level)} ${inline(plain(spans, line.spans[0].color))}`, end: at + 1 });
      continue;
    }
    const code = codeEnd(lines, at, style);
    if (code > at) {
      add({ markdown: fence(lines.slice(at, code)), end: code }, true);
      continue;
    }
    if (horizontalRule.test(line.text)) {
      add({ markdown: "---", end: at + 1 }, true);
      continue;
    }
    if (listMark.test(line.text)) {
      add(list(lines, at, style));
      continue;
    }
    let end = at + 1;
    while (end < lines.length && !begins(lines, end, style)) end++;
    add({ markdown: inline(joinLines(lines.slice(at, end), style)).replace(/^(?=#{1,6}\s|>|```|~~~)/, "\\"), end });
  }
  return blocks;
}

/** Markdown whose end is still being typed: a mark that has no text yet is
 * left out, and one that has no end yet already counts. */
export function settle(markdown: string) {
  const cutAt = markdown.lastIndexOf("\n") + 1,
    head = markdown.slice(0, cutAt);
  let last = markdown.slice(cutAt);
  if (/^[\s>]*(?:\\?#{1,6}|(?:[-+]|\d{1,3}[.)])|\\?`{1,3}[\w+-]*|\*{1,3}|\|.*)?\s*$/.test(last)) return head.trimEnd();
  const link = /!?\[([^[\]\n]{2,})(?:\]?|\]\([^()\s]*)$/.exec(last);
  if (link && !/^\d+$/.test(link[1])) last = last.slice(0, link.index) + link[1];
  const literal = last.replace(/(`+)[^`]+\1(?!`)/g, "").replace(/\]\([^()\s]*\)/g, "]");
  if (literal.includes("`")) last = last.endsWith("`") ? last.replace(/\s*`+$/, "") : last + "`";
  if ((literal.match(/\*\*/g)?.length ?? 0) % 2) last = last.endsWith("**") ? last.slice(0, -2).trimEnd() : last + "**";
  else if (/(?:^|[\s(])\*(?![\s*])[^*]*$/.test(literal)) last += "*";
  return head + last;
}

export interface LiveTextOptions {
  codex: boolean;
  columns: number;
  /** The theme's text colour. */
  foreground: string;
}

/** Markdown of a drawn text, one string for each of its blocks. */
export const liveTextMarkdown = (rows: readonly (readonly NativeRun[])[], options: LiveTextOptions): string[] =>
  readBlocks(rows, options).map((block) => block.markdown);

function readBlocks(
  rows: readonly (readonly NativeRun[])[],
  { codex, columns, foreground }: LiveTextOptions,
): Block[] {
  const body = bodyColor(rows, foreground);
  let asked = false;
  const lines = rows.map((runs, index) => {
    let spans = readSpans(runs, body);
    const text = textOf(spans).trimEnd(),
      question = codex && /^\?\s+/.exec(text),
      mark = question || (index ? null : (codex ? /^[●⏺•]\s+/ : /^\s{0,2}[●⏺•]\s+/).exec(text));
    // Codex colours what it asks as a whole, as it does code within a text.
    asked = !!text && (!!question || asked);
    if (asked) spans = spans.map(({ color: _, ...span }) => span);
    return toLine(cut(spans, mark ? mark[0].length : /^ {0,2}/.exec(text)![0].length), columnsOf(text));
  });
  while (lines.length && !lines.at(-1)!.text) lines.pop();
  // Claude marks a progress note with a grey "· summary" that is not in it.
  const last = lines.at(-1);
  if (last && !codex) {
    const note = /(?:^|\s+)·\s+summary$/.exec(last.text);
    if (note) {
      const spans = trimEnd(readUntil(last.spans, note.index));
      if (spans.length) lines[lines.length - 1] = { ...last, spans, text: textOf(spans) };
      else lines.pop();
    } else if (last.text === "summary" && /\s·$/.test(lines.at(-2)?.text ?? "")) {
      lines.pop();
      const before = lines.at(-1)!,
        spans = trimEnd(readUntil(before.spans, before.text.length - 1));
      lines[lines.length - 1] = { ...before, spans, text: textOf(spans) };
    }
  }
  const blocks = parse(lines, { codex, columns });
  const end = blocks.at(-1);
  if (end && !end.literal) end.markdown = settle(end.markdown);
  return blocks.filter(({ markdown }) => markdown.trim());
}

/** Its first characters. */
function readUntil(spans: readonly Span[], count: number): Span[] {
  const result: Span[] = [];
  for (const span of spans) {
    if (count <= 0) break;
    result.push(count < span.text.length ? { ...span, text: span.text.slice(0, count) } : span);
    count -= span.text.length;
  }
  return result;
}

/** A text of the screen as it is read so far. */
export interface LiveText {
  id: number;
  blocks: string[];
  /** When it was first on the screen. */
  since: number;
  /** The screen lacked a part of it: look again after this many ms. */
  retry?: number;
}
interface Kept extends LiveText {
  /** What stood before these rows when the terminal's width last changed. */
  head: string[];
  rows: NativeRun[][];
  keys: string[];
  seen: number;
  /** When its rows were last taken over from the screen. */
  read: number;
}

/** A table's rules and column widths change with every row added to it. */
const rowKey = (runs: readonly NativeRun[]) =>
  runs
    .map((run) => run.text)
    .join("")
    .replace(/[\s─━│┃]+/g, "");

/** The first of the kept rows that is still on the screen; -1 if none is. */
function overlap(kept: readonly string[], shown: readonly string[]) {
  for (let from = 0; from < kept.length; from++) {
    let same = 0,
      other = 0,
      letters = 0;
    for (let row = from; row < kept.length; row++) {
      const old = kept[row],
        now = shown[row - from];
      if (now === undefined) break;
      if (!old && !now) continue;
      // The last rows were still being written.
      const writing = row >= kept.length - 2;
      if (old === now || (writing && old && now.startsWith(old))) {
        same++;
        letters += old.length;
      } else if (!writing) other++;
    }
    if (letters >= 8 && other * 4 <= same) return from;
  }
  return -1;
}

/** A text only grows at its end. Now and then Codex draws a frame without one
 * of the rows, which the next one has again. */
const grows = (old: string, now: string) =>
  now.startsWith(old.slice(0, Math.max(0, old.length - 2))) &&
  !(now.length < old.length && old.startsWith(now));
const incompleteMs = 120;
const sharedStart = (a: string, b: string) => {
  let length = 0;
  while (length < a.length && length < b.length && a[length] === b[length]) length++;
  return length;
};
/** The same text, further on or without a part of it for a moment. Another one
 * can begin with the same word. */
const continues = (old: string, now: string, shared: number) =>
  shared >= old.length - 2 ||
  (shared === now.length
    ? now.length >= old.length * 0.4
    : shared >= 12 || (now.length - shared >= 4 && old.endsWith(now.slice(shared))));

const letters = (markdown: string) => markdown.replace(/[\s`*_~#>|\\-]+/g, "");

/** The beginning of a block, up to so many of its letters. */
function cutAfter(markdown: string, count: number) {
  let end = 0;
  for (; end < markdown.length && count > 0; end++) if (letters(markdown[end])) count--;
  const cut = markdown.slice(0, end).trimEnd(),
    fence = /^(`{3,}|~{3,})/.exec(cut);
  return fence ? `${cut}\n${fence[1]}` : cut;
}

/** A new width leaves no row as it was. Where do the new ones go on in the
 * blocks read before? `inside` one of them the two halves stay apart. */
function resume(known: readonly string[], rows: NativeRun[][], whole: boolean, options: LiveTextOptions) {
  const old = known.map(letters),
    blocks = readBlocks(rows, options),
    now = blocks.map((block) => letters(block.markdown));
  if (!old.length || !now.length) return;
  if (whole) return old[0].startsWith(now[0]) || now[0].startsWith(old[0]) ? { head: [], rows } : undefined;
  const same = (from: number, at: number) => {
    let length = 0;
    for (let next = 0; from + next < old.length && at + next < now.length; next++) {
      const text = old[from + next];
      if (text !== now[at + next] && !(from + next === old.length - 1 && now[at + next].startsWith(text))) return false;
      length += text.length;
    }
    return length >= 8;
  };
  // The first one may have lost its beginning.
  for (let at = 1; at < now.length; at++)
    for (let from = old.length - 1; from >= 0; from--)
      if (same(from, at)) return { head: known.slice(0, from), rows: rows.slice(blocks[at].row) };
  let at = old.join("").indexOf(now.join("").slice(0, 40)),
    from = 0;
  if (at < 0) return;
  while (at >= old[from].length) at -= old[from++].length;
  return { head: [...known.slice(0, from), ...(at ? [cutAfter(known[from], at)] : [])], rows, inside: true };
}

const keptRows = 3000;
/** A repaint can leave a text out for a moment. */
const keptMs = 2000;

/**
 * The texts on the screen, from frame to frame. A full-screen CLI scrolls the
 * beginning of a long text away while it still writes the end; the rows seen
 * before are put back in front, so the reader keeps the whole text.
 */
export class LiveTexts {
  private kept: Kept[] = [];
  private options = "";
  private ids = 0;

  /** `missingMs`: how long a frame can lack a part of a text. On a slow device
   * the next frame comes later. */
  constructor(private missingMs = incompleteMs) {}

  /** `whole`: its first row is on the screen. */
  update(
    texts: readonly { rows: NativeRun[][]; whole: boolean }[],
    options: LiveTextOptions,
    now: number,
  ): LiveText[] {
    const key = JSON.stringify(options);
    if (key !== this.options)
      this.kept = this.kept.map((text) => ({ ...text, rows: [], keys: [] }));
    this.options = key;
    const earlier = [...this.kept].reverse();
    const read = ({ rows, whole }: { rows: NativeRun[][]; whole: boolean }): Kept => {
      let keys = rows.map(rowKey),
        head: string[] = [],
        known: Kept | undefined,
        moved = false;
      if (whole) {
        const text = keys.join("");
        let most = 0;
        for (const old of earlier) {
          const before = old.keys.join(""),
            shared = sharedStart(before, text),
            // Codex draws a frame or two without a paragraph it has just ended.
            cut = shared === text.length && now - old.read < this.missingMs;
          if (shared > most && (cut || continues(before, text, shared))) {
            known = old;
            most = shared;
          }
        }
      } else
        for (const old of earlier) {
          const from = overlap(old.keys, keys);
          if (from < 0) continue;
          known = old;
          head = old.head;
          const first = Math.max(0, from - keptRows);
          rows = [...old.rows.slice(first, from), ...rows];
          keys = [...old.keys.slice(first, from), ...keys];
          break;
        }
      if (!known)
        for (const old of earlier) {
          const place = resume(old.blocks, rows, whole, options);
          if (!place) continue;
          // A block's end may still come, and with it a place to go on from.
          if ("inside" in place && now - old.read < keptMs)
            return { ...old, seen: now, retry: old.read + keptMs - now };
          known = old;
          moved = true;
          ({ head, rows } = place);
          keys = rows.map(rowKey);
          break;
        }
      if (known && !moved) {
        const before = known.keys.join(""),
          text = keys.join(""),
          left = known.read + (text.length < before.length ? this.missingMs : incompleteMs) - now;
        if (left > 0 && !grows(before, text)) return { ...known, seen: now, retry: left };
      }
      const same = known && known.rows.length === rows.length && rows.every((runs, row) => runs === known.rows[row]);
      return {
        id: known?.id ?? ++this.ids,
        since: known?.since ?? now,
        seen: now,
        read: now,
        head,
        rows,
        keys,
        blocks: same ? known!.blocks : [...head, ...liveTextMarkdown(rows, options)],
      };
    };
    const current = texts.map((text) => {
      const result = read(text),
        // No other text of this frame can be the same one.
        used = earlier.findIndex((old) => old.id === result.id);
      if (used >= 0) earlier.splice(used, 1);
      return result;
    });
    this.kept = [
      ...this.kept.filter((old) => now - old.seen < keptMs && !current.some((text) => text.id === old.id)),
      ...current,
    ];
    return current;
  }
}
