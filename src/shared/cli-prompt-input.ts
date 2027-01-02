interface Cell {
  getChars(): string;
  isDim(): number | boolean;
  isInverse(): number | boolean;
  isFgDefault(): boolean;
  getFgColor(): number;
  isBgDefault(): boolean;
  getBgColor(): number;
}
interface Line {
  translateToString(trimRight: boolean): string;
  getCell(x: number): Cell | undefined;
}
interface Rows<L = Line> {
  baseY: number;
  getLine(index: number): L | undefined;
}

// Codex "›", Claude Code "❯", agy and older Claude ">", each right below
// the rule that tops the input box.
const prompt = /^(\s*[│┃]?\s*)[›❯>](?=\s|$)/u;
const rule = /^\s*[╭╰]?─{8,}/;

/** The first row of the input box, -1 for none. The box ends what the CLI has
 * written, which need not fill the screen. */
export function promptRow(
  b: Rows<Pick<Line, "translateToString">>,
  rows: number,
) {
  const text = (row: number) =>
    b.getLine(b.baseY + row)?.translateToString(true) ?? "";
  let last = rows - 1;
  while (last > 0 && !text(last).trim()) last--;
  for (let row = last; row >= Math.max(1, last - 23); row--)
    if (prompt.test(text(row)) && rule.test(text(row - 1))) return row;
  return -1;
}

const chosen = /^\s*[›❯>]\s+(\d+)[.)]\s+\S/u;
const other = /^\s*(\d+)[.)]\s+\S/u;

/** Whether the screen ends with numbered choices, one of them marked. In place
 * of the input box that is a question to the user. */
export function choicesShown(rows: readonly string[]) {
  let last = rows.length - 1;
  while (last > 0 && !rows[last].trim()) last--;
  for (let row = last; row >= Math.max(0, last - 20); row--) {
    const number = Number(chosen.exec(rows[row])?.[1]);
    if (!number) continue;
    return rows
      .slice(Math.max(0, row - 4), row + 5)
      .some((line) => Math.abs(Number(other.exec(line)?.[1]) - number) === 1);
  }
  return false;
}

const band = (b: Rows, row: number) => {
  const cell = b.getLine(b.baseY + row)?.getCell(0);
  return cell && !cell.isBgDefault() ? cell.getBgColor() : undefined;
};

/** Codex paints its box as a band of colour where it knows the terminal's
 * colours, and draws the two rules only where it does not. Its approvals and
 * lists are such bands with a "›" too, but they hide the cursor. */
function bandRow(b: Rows, cursor: number) {
  const color = band(b, cursor);
  if (color === undefined) return -1;
  let row = cursor;
  while (row > 0 && band(b, row - 1) === color) row--;
  const text = (at: number) =>
    b.getLine(b.baseY + at)?.translateToString(true) ?? "";
  // The band begins with an empty row.
  return row < cursor && !text(row).trim() && /^›(?=\s|$)/u.test(text(row + 1))
    ? row + 1
    : -1;
}

export interface PromptView {
  state: "empty" | "draft" | "unknown";
  /** The rows of a draft as shown, "" otherwise. A CLI can show a long paste
   * as a short label. */
  text: string;
}

/**
 * Reads a CLI's input box, the last thing on the screen.
 * - "empty": the box shows no typed text, a placeholder of the CLI at most.
 * - "draft": text the user typed and has not sent.
 * - "unknown": no input box (a dialog, an approval, another program).
 * The nightly CLI update reopens a conversation only when it is "empty", and
 * a message from a phone counts as sent only when it has left the box.
 * `cursor` is the cursor's row on the screen, -1 while it is hidden.
 */
export function promptView(
  b: Rows,
  rows: number,
  cols: number,
  cursor = -1,
): PromptView {
  const text = (row: number) =>
    b.getLine(b.baseY + row)?.translateToString(true) ?? "";
  const ruled = promptRow(b, rows);
  const banded = cursor < 0 ? -1 : bandRow(b, cursor);
  const row = Math.max(ruled, banded);
  if (row < 0) return { state: "unknown", text: "" };
  const match = prompt.exec(text(row))!;
  const line = b.getLine(b.baseY + row)!;
  // What precedes the glyph, and the glyph itself, are one cell each.
  const glyph = line.getCell(match[1].length)!;
  // Claude Code writes its own hints ("Press up to edit queued messages")
  // in the glyph's grey instead of dim, with the cursor drawn on the first
  // letter. agy names its mode in a new conversation ("Auto mode: … (shift+tab
  // to cycle)") in bright black, until something is typed (1.6.7). Typed text
  // has the default colour.
  const hint = (cell: Cell) =>
    !!cell.isDim() ||
    (glyph.getChars() === ">" && !cell.isFgDefault() && cell.getFgColor() === 8) ||
    (glyph.getChars() === "❯" &&
      !glyph.isFgDefault() &&
      !cell.isFgDefault() &&
      cell.getFgColor() === glyph.getFgColor());
  const cells: Cell[] = [];
  for (let x = match[1].length + 1; x < cols; x++) {
    const cell = line.getCell(x);
    if (cell && /\S/u.test(cell.getChars())) cells.push(cell);
  }
  if (cells.length > 1 && cells[0].isInverse() && hint(cells[1]))
    cells.shift();
  return cells.every(hint)
    ? { state: "empty", text: "" }
    : { state: "draft", text: draftText(row, match[0].length) };

  function draftText(first: number, glyph: number) {
    const lines = [text(first).slice(glyph)];
    const ends = (row: number) =>
      first === banded
        ? band(b, row) !== band(b, first)
        : rule.test(text(row));
    for (let row = first + 1; row < rows && !ends(row); row++)
      lines.push(text(row));
    return lines.join("\n").trim();
  }
}
