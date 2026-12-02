const ruleRow = (line: string) => /^\s*[─━═╌┄-]{6,}\s*$/u.test(line);
// Box-drawn tables and frames are laid out for the PC's width; on a phone
// they only read as broken lines, and the answer shows them typeset anyway.
// (A single "└ 214 passed" is Codex's result marker and stays.)
const drawingRow = (line: string) =>
  (line.match(/[─-╿]/gu)?.length ?? 0) >= 4 ||
  (line.match(/[│┃┆┊]/gu)?.length ?? 0) >= 2;

/** The latest working lines a CLI shows above its input box, for the phone's
 * compact "working" card. The input box, its frame and footer are left out;
 * blank, rule and box-drawing rows are skipped. */
export function liveActivityLines(lines: readonly string[], max = 6): string[] {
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
  for (let row = end - 1; row >= 0 && picked.length < max; row--) {
    const text = lines[row].trim();
    if (text && !ruleRow(text) && !drawingRow(text)) picked.unshift(text);
  }
  return picked;
}
