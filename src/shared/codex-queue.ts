/** What Codex lists above its input while it works. */
export interface CodexQueue {
  /** Questions it asked without waiting for the answer. A message of the user
   * takes them all off this list, answered or not. */
  questions: number;
  /** The panel to answer them is open, and takes what is typed. */
  panel: boolean;
  /** Messages it has not read yet, as rows. A long one is cut. */
  waiting: string[][];
  /** The rows of all this, the panel included. */
  start: number;
  end: number;
}

const heading = /^\s{0,2}•\s+(?:Queued follow-up inputs|Messages to be submitted)\b/;
/** Below the panel for a question, whether it has choices or a field. */
export const codexAnswerKeys = /^\s*enter submit\s{2,}ctrl\+\S+ skip\b/;
const composer = /^\s*(?:─{8,}|[›»](?:\s|$))/;
const hint = /^\s+\S+\+\S+\s+(?:to answer|edit last queued message)\b/;
const nothing: CodexQueue = { questions: 0, panel: false, waiting: [], start: 0, end: 0 };

/** Reads the rows of the screen. The same words in an answer do not count:
 * the list ends at the input box, or with the keys of its panel. */
export function codexQueue(rows: readonly string[]): CodexQueue {
  let last = rows.length - 1;
  while (last >= 0 && !rows[last].trim()) last--;
  const panel = last >= 0 && codexAnswerKeys.test(rows[last]);
  let end = panel ? last : -1,
    start = -1;
  for (let row = last; row >= 0; row--) {
    if (!panel && start < 0 && composer.test(rows[row])) end = row;
    // Below the input are Codex's own few lines.
    else if (end < 0) {
      if (last - row > 30) break;
    } else if (heading.test(rows[row])) start = row;
    // Both lists can be there, one below the other.
    else if (rows[row].trim() && !/^\s{2}/.test(rows[row])) break;
  }
  if (start < 0) return nothing;
  let questions = panel ? 1 : 0;
  const waiting: string[][] = [];
  let message: string[] | undefined;
  for (const row of rows.slice(start, end)) {
    const count = panel
      ? /^\s+\d+ of (\d+)\s*$/.exec(row)
      : /^\s+\?\s+(\d+) questions?\s*$/.exec(row);
    const text = /^\s{2}↳\s(.*)$/.exec(row)?.[1];
    if (count) questions = Number(count[1]);
    // A message can have empty lines of its own.
    if (!row.trim()) continue;
    if (text !== undefined) waiting.push((message = [text.trimEnd()]));
    else if (count || heading.test(row) || hint.test(row) || !/^\s{4}\S/.test(row))
      message = undefined;
    else message?.push(row.slice(4).trimEnd());
  }
  return { questions, panel, waiting, start, end: panel ? end + 1 : end };
}
