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

// Read the live cursor area even when the reader is looking back through history.
export function codexWorkingFooter(b: CursorRows, rows: number) {
  for (
    let i = Math.min(rows - 1, b.cursorY + 2);
    i >= Math.max(0, b.cursorY - 12);
    i--
  ) {
    const line =
      b
        .getLine(b.baseY + i)
        ?.translateToString(true)
        .trim() || "";
    if (
      /^(?:[•◦·]\s*)?(?:Worked for\s+\d|Conversation interrupted\b)/i.test(line)
    )
      break;
    if (interruptible.test(line) || plain.test(line)) return true;
  }
  return false;
}
