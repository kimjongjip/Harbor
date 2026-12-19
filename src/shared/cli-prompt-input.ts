interface Cell {
  getChars(): string;
  isDim(): number | boolean;
}
interface Line {
  translateToString(trimRight: boolean): string;
  getCell(x: number): Cell | undefined;
}
interface Rows {
  baseY: number;
  getLine(index: number): Line | undefined;
}

// Codex "›", Claude Code "❯", agy and older Claude ">", each right below
// the rule that tops the input box.
const prompt = /^(\s*[│┃]?\s*)[›❯>](?=\s|$)/u;
const rule = /^\s*[╭╰]?─{8,}/;

/**
 * Reads a CLI's input box at the bottom of the screen.
 * - "empty": the box shows no typed text, a dim placeholder at most.
 * - "draft": text the user typed and has not sent.
 * - "unknown": no input box (a dialog, an approval, another program).
 * The nightly CLI update reopens a conversation only when it is "empty".
 */
export function promptInput(
  b: Rows,
  rows: number,
  cols: number,
): "empty" | "draft" | "unknown" {
  const text = (row: number) =>
    b.getLine(b.baseY + row)?.translateToString(true) ?? "";
  for (let row = rows - 1; row >= Math.max(1, rows - 24); row--) {
    const match = prompt.exec(text(row));
    if (!match || !rule.test(text(row - 1))) continue;
    const line = b.getLine(b.baseY + row)!;
    // What precedes the glyph, and the glyph itself, are one cell each.
    for (let x = match[1].length + 1; x < cols; x++) {
      const cell = line.getCell(x);
      const chars = cell?.getChars() ?? "";
      if (chars && /\S/u.test(chars) && !cell!.isDim()) return "draft";
    }
    return "empty";
  }
  return "unknown";
}
