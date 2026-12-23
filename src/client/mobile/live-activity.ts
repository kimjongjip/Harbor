import { belowQuestion } from "../terminal-live-tail";

const ruleRow = (line: string) => /^\s*[─━═╌┄-]{6,}\s*$/u.test(line);
// Box-drawn tables and frames are laid out for the PC's width; on a phone
// they only read as broken lines, and the answer shows them typeset anyway.
// (A single "└ 214 passed" is Codex's result marker and stays.)
const drawingRow = (line: string) =>
  (line.match(/[─-╿]/gu)?.length ?? 0) >= 4 ||
  (line.match(/[│┃┆┊]/gu)?.length ?? 0) >= 2;

// Rows Claude's screen keeps free for an answer that Harbor typesets. They
// hold no words, only the answer's id.
const reservedRow = /^\s*~HBR:([a-f0-9]{20}):\d{1,3}~/;
/** How an answer begins, as one line without its Markdown signs. */
function opening(answer = "") {
  const line = answer
    .split("\n")
    .map((text) => text.replace(/^[\s#>]+/, "").replace(/\*\*|`/g, "").trim())
    .find((text) => /^(?!\|).*[\p{L}\p{N}]/u.test(text));
  return line ? `● ${line}` : "";
}

/** Claude turns its spinner through several signs, and the bullet of its
 * running tool blinks. Drawn as they are, both lines would jump sideways. */
function steady(lines: readonly string[], row: number) {
  const text = lines[row].trim();
  const running =
    /^ {2}[A-Z]/.test(lines[row]) &&
    (/^\s*⎿/.test(lines[row + 1] ?? "") || /^[A-Z][a-z]+ing\b.*…/.test(text));
  return running
    ? `● ${text}`
    : text.replace(/^[·✢✳✶✻✽*](?= [A-Z][^.!?]*…(?: \(|$))/u, "✻");
}

/** The latest working lines a CLI shows above its input box, for the phone's
 * compact "working" card. The input box, its frame and footer are left out;
 * blank, rule and box-drawing rows are skipped. An answer that Harbor
 * typesets is one line here (`answers`: text by id); the chat has all of it. */
export function liveActivityLines(
  lines: readonly string[],
  max = 6,
  answers?: ReadonlyMap<string, string>,
  /** The user's own messages that wait on this screen. The chat shows them. */
  sent: readonly string[] = [],
): string[] {
  const own = (line: string) => {
    const said = line
      .replace(/^[❯›▸↳>]\s*/u, "")
      .replace(/\(alt\+m to send immediately\)$/i, "")
      .replace(/\s+/g, "");
    return said.length > 1 && sent.some((text) => text.replace(/\s+/g, "").includes(said));
  };
  let end = lines.length;
  while (end > 0 && !lines[end - 1].trim()) end--;
  // The input box is the last prompt row near the bottom (Codex ›, Claude ❯,
  // AgY >). Everything from it down is the composer and status footer.
  for (let row = end - 1; row >= Math.max(0, end - 14); row--)
    if (/^\s{0,3}[›❯>](?:\s|$)/u.test(lines[row])) {
      end = row;
      break;
    }
  const picked: string[] = [];
  let answer = "";
  for (let row = end - 1; row >= 0 && picked.length < max; row--) {
    const reserved = reservedRow.exec(lines[row])?.[1];
    if (reserved && reserved === answer) continue;
    answer = reserved ?? "";
    const text = reserved ? opening(answers?.get(reserved)) : steady(lines, row);
    if (!text || ruleRow(text) || drawingRow(text)) continue;
    if (!own(text)) picked.unshift(text);
    // Claude's notes below a waiting message go with it.
    else while (belowQuestion(picked[0] ?? "")) picked.shift();
  }
  return picked;
}
