interface CursorRows {
  baseY: number;
  cursorY: number;
  getLine(
    index: number,
  ): { translateToString(trimRight: boolean): string } | undefined;
}

const timer = String.raw`\(\d+(?:\.\d+)?(?:ms|s|m|h)(?:\s+\d+(?:\.\d+)?(?:s|m))*`;
// Newer Codex appends hints after the timer:
// "• Working (1m 48s • esc to interrupt) · 1 background terminal running
// · /ps to view · /stop to close".
const hints = String.raw`(?:\s*[·•]\s*[^·•()]{1,80})*$`;
// Codex puts its own header before the timer: "Working", the title of the
// model's current reasoning, or "Compacting context". With the interrupt
// hint any header counts.
const interruptible = new RegExp(
  String.raw`^(?:[•◦·]\s*)?[^\s()][^()]{0,119}?\s*(?:…|\.\.\.)?\s*${timer}\s*[·•]\s*esc to interrupt\)${hints}`,
  "i",
);
// Without the hint only the headers Codex itself uses.
const plain = new RegExp(
  String.raw`^(?:[•◦·]\s*)?(?:Working|Waiting|Thinking|Running|Planning|Exploring|Reconnecting|Compacting(?: context)?)\s*(?:…|\.\.\.)?\s*${timer}\s*\)${hints}`,
  "i",
);

// Codex 0.180 takes that row away while it writes a text, and says so among the
// hints on the last row instead: "← for agents · esc to interrupt".
const hinted = /(?:^|[·•]\s*)esc to interrupt(?=\s*(?:$|[·•])|\s{2,})/i;
/** Keys of a question, wrapped in a narrow window: `tab to add notes | enter to
 * submit answer`, then `esc to interrupt` alone. */
const questionKeys = /^(?:tab|enter|ctrl|←\/→)\s/i;

/** The row that counts the time of a running turn. */
export const codexWorkingRow = (line: string) =>
  interruptible.test(line.trim()) || plain.test(line.trim());

// Read the live cursor area even when the reader is looking back through history.
export function codexWorkingFooter(b: CursorRows, rows: number) {
  const row = (i: number) =>
    b.getLine(b.baseY + i)?.translateToString(true).trim() || "";
  for (let i = rows - 1; i > Math.max(b.cursorY, rows - 4); i--)
    // Below the keys of a question it is one of them, and Codex waits.
    if (hinted.test(row(i)) && !questionKeys.test(row(i - 1))) return true;
  for (
    let i = Math.min(rows - 1, b.cursorY + 2);
    i >= Math.max(0, b.cursorY - 12);
    i--
  ) {
    const line = row(i);
    if (
      /^(?:[•◦·]\s*)?(?:Worked for\s+\d|Conversation interrupted\b)/i.test(line)
    )
      break;
    if (codexWorkingRow(line)) return true;
  }
  return false;
}

/** Codex's own words under an answer that did not end well, right above its
 * input: "■ Conversation interrupted - …", "■ You've hit your usage limit". */
export function codexEnding(rows: readonly string[]): "failed" | "stopped" | undefined {
  let row = rows.length - 1;
  while (row >= 0 && !/^›(?:\s|$)/u.test(rows[row])) row--;
  do row--;
  while (row >= 0 && !/[^\s─]/u.test(rows[row]));
  while (row > 0 && rows[row - 1].trim() && !rows[row].startsWith("■")) row--;
  const words = /^■\s*(\S.*)$/u.exec(rows[row] ?? "")?.[1];
  if (!words) return undefined;
  return /^Conversation interrupted\b/i.test(words) ? "stopped" : "failed";
}
