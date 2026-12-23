import { promptRow } from "./cli-prompt-input.js";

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
// The same row of any running step, also without room for the timer.
const anyStep = /^\s*[·✢✳✶✻✽✦✧*∗]\s+\S.*?(?:…|\.\.\.)/u;
// The prompt box edge, ruled or rounded. A Mods pane docked on the right
// may share the row after a gap or its own border.
const boxEdge = /^\s*[╭╰]?─{8,}[╮╯]?(?=\s*$|\s{2,}|\s*[│╭╮╯╰])/;
// A hint segment of the row under the prompt box, which a narrow window cuts.
const interrupt =
  /(?:^|[·•]\s*)esc to interrupt(?=\s*$|\s*[·•)│╭╮╯╰…]|\s{3,})/i;
// "⏸ manual mode on · 1 shell, 1 monitor · ↓ to manage": they run on while
// Claude rests, and end with it.
const jobs = /[·•]\s+\d+ (?:shell|monitor|\w*…)/;
// The window title: "✳ topic" at rest and while Claude asks something, a
// turning sign ("◐ topic", in older versions "⠂ topic") while a turn or a
// background agent runs. The list of agents has a title of its own.
const titleAtRest = /^✳(?:\s|$)/u;
const titleTurning = /^[◐-◓\u2800-\u28ff](?:\s|$)/u;
const titleOfList = /\bclaude agents$/u;
// The prompt box: a choice of a dialog in its place, and an empty one.
const choice = /^\s*(?:│\s*)?[❯>]\s+\d+\.\s/;
const empty = /^\s*(?:│\s*)?[❯>]\s*│?\s*$/;
const interrupted = /^\s*(?:\S\s+)?Interrupted(?:\s·|\s*$)/u;

export const claudeTitleWorks = (title: string) => titleTurning.test(title);
export const claudeTitleRests = (title: string) => titleAtRest.test(title);

/**
 * Reads Claude Code's live area around the cursor. `working`: its spinner
 * runs a timer, or the row under the prompt box offers "esc to interrupt".
 * `prompt`: the latter, which also proves no dialog (a permission request,
 * a question) has replaced the prompt box. `rest`: the prompt box is there and
 * no turn runs. The title tells, also while the user reads further up, writes a
 * draft in place of the hint, or has a narrow window. Without one, only what is
 * certain counts: an empty box and no sign of work, or Claude's note above it.
 * `jobs`: the row under the prompt box counts shells or monitors of Claude's.
 */
export function claudeWorkingFooter(b: CursorRows, rows: number, title = "") {
  const line = (i: number) =>
    b.getLine(b.baseY + i)?.translateToString(true) ?? "";
  // The live area ends the screen; a tall draft can push the hint row far
  // below the cursor, so read to the last row.
  const first = Math.max(0, b.cursorY - 14);
  const last = rows - 1;
  let timer = false,
    step = false,
    running = false;
  for (let i = first; i <= last; i++) {
    const text = line(i);
    if (anyStep.test(text)) step = true;
    const under = [1, 2, 3].some((up) => i - up >= 0 && boxEdge.test(line(i - up)));
    if (under && jobs.test(text)) running = true;
    if (spinner.test(text)) timer = true;
    else if (under && interrupt.test(text.trim()))
      return { working: true, prompt: true, rest: false, jobs: running };
  }
  return { working: timer, prompt: false, rest: atRest(), jobs: running };

  function atRest() {
    const box = promptRow(b, rows);
    if (box < 0 || choice.test(line(box))) return false;
    if (titleTurning.test(title) || titleOfList.test(title)) return false;
    if (titleAtRest.test(title)) return true;
    if (step) return false;
    for (let i = box; i < rows; i++) if (line(i).endsWith("…")) return false;
    if (empty.test(line(box))) return true;
    let above = box - 2;
    while (above > 0 && !line(above).trim()) above--;
    return above >= 0 && interrupted.test(line(above));
  }
}
