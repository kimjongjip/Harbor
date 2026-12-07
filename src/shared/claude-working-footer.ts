interface CursorRows {
  baseY: number;
  cursorY: number;
  getLine(
    index: number,
  ): { translateToString(trimRight: boolean): string } | undefined;
}

// Claude Code's spinner carries a timer only while a turn runs:
// "✻ Thinking… (12s · ↓ 1.2k tokens)", in older versions
// "✻ Thinking… (esc to interrupt)". The summary after a turn
// ("✻ Worked for 1m 41s") has neither the ellipsis nor the timer.
const spinner =
  /^\s*[·✢✳✶✻✽✦✧*∗]\s+.+?(?:…|\.\.\.)\s*\(\s*(?:\d+(?:\.\d+)?(?:ms|s|m|h)\b|esc to interrupt\b)/u;
// The prompt box edge, ruled or rounded. A Mods pane docked on the right
// may share the row after a gap or its own border.
const boxEdge = /^\s*[╭╰]?─{8,}[╮╯]?(?=\s*$|\s{2,}|\s*[│╭╮╯╰])/;
// A hint segment of the row under the prompt box.
const interrupt =
  /(?:^|[·•]\s*)esc to interrupt(?=\s*$|\s*[·•)│╭╮╯╰]|\s{3,})/i;

/**
 * Reads Claude Code's live area around the cursor. `working`: its spinner
 * runs a timer, or the row under the prompt box offers "esc to interrupt".
 * `prompt`: the latter, which also proves no dialog (a permission request,
 * a question) has replaced the prompt box.
 */
export function claudeWorkingFooter(b: CursorRows, rows: number) {
  const line = (i: number) =>
    b.getLine(b.baseY + i)?.translateToString(true) ?? "";
  // The live area ends the screen; a tall draft can push the hint row far
  // below the cursor, so read to the last row.
  const first = Math.max(0, b.cursorY - 14);
  const last = rows - 1;
  let timer = false;
  for (let i = first; i <= last; i++) {
    const text = line(i);
    if (spinner.test(text)) timer = true;
    else if (
      interrupt.test(text.trim()) &&
      [1, 2, 3].some((up) => i - up >= 0 && boxEdge.test(line(i - up)))
    )
      return { working: true, prompt: true };
  }
  return { working: timer, prompt: false };
}
