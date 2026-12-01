const ruleRow = (line: string) => /^\s*[─━═╌┄-]{6,}\s*$/u.test(line);

/** The latest working lines a CLI shows above its input box, for the phone's
 * compact "working" card. The input box, its frame and footer are left out;
 * blank and rule rows are skipped. */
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
    if (text && !ruleRow(text)) picked.unshift(text);
  }
  return picked;
}
