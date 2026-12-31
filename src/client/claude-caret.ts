import type { IBuffer } from "@xterm/xterm";
import type { claudeInputBox } from "./terminal-native-chrome";
import { nativeFlowCursorOffset, type NativeFlowFrame } from "./terminal-native-flow";

const chosen = /^\s*❯\s+\d+[.)]\s/;

/** A place in the rows on display: `offset` counts in the text of the row. */
export type Caret = { row: number; offset: number };

/**
 * Where the next letter goes in Claude. It draws its caret itself, as one
 * inverted cell, and hides the cursor of the terminal. That one stands at the
 * same place in most versions, but it was also seen in the last column, at the
 * line that counts the seconds and below everything: a letter that is still
 * being composed would be shown there, or nowhere.
 * Without its input it asks something, and the chosen answer can be a field to
 * type in. Undefined: there is neither, or no caret in it.
 */
export function claudeCaret(
  buffer: IBuffer,
  frame: NativeFlowFrame,
  box: ReturnType<typeof claudeInputBox>,
): Caret | undefined {
  const at = (row: number, column: number) => ({
    row,
    offset: nativeFlowCursorOffset(buffer.getLine(row), column),
  });
  const { cursorRow, cursorColumn } = frame;
  // Both agree, wherever it is.
  if (cursorRow < frame.end && buffer.getLine(cursorRow)?.getCell(cursorColumn)?.isInverse())
    return at(cursorRow, cursorColumn);
  const end = box?.bottom ?? frame.end;
  let first = box ? box.top + 1 : end - 1;
  if (!box) while (first >= frame.baseY && !chosen.test(frame.lines[first])) first--;
  if (first < frame.baseY) return undefined;
  let drawn: Caret | undefined,
    count = 0;
  const cell = buffer.getNullCell();
  for (let row = first; row < end; row++) {
    const line = buffer.getLine(row);
    for (let column = 0; line && column < line.length; column++)
      if (line.getCell(column, cell)?.isInverse() && cell.getWidth() && !count++) drawn = at(row, column);
  }
  // Several inverted cells are a marked word or a chosen row, not a caret.
  if (count === 1) return drawn;
  if (!box) return undefined;
  return cursorRow > box.top && cursorRow < box.bottom ? at(cursorRow, cursorColumn) : drawn;
}
