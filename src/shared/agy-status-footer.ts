/** AgY paints the submitted prompt and a Braille spinner before the new composer. */
export function agyGeneratingRow(lines: readonly string[], end: number, baseY: number) {
  for (let i = end - 1; i >= Math.max(baseY, end - 32); i--)
    if (/^\s*[\u2800-\u28ff·●○◌*✦✧⏳]*\s*Generating(?:\.{1,3}|…)?\s*$/iu.test(lines[i])) return i;
  return -1;
}

/** Decode only the AgY status strip below the composer's closing rule. */
export function agyStatusFooter(lines: readonly string[], end = lines.length) {
  let bottom = end;
  while (bottom > Math.max(0, end - 8) && !lines[bottom - 1].trim()) bottom--;
  let rule = bottom - 1;
  while (rule >= Math.max(0, bottom - 5) && !/^\s*[─━]{8,}\s*$/.test(lines[rule])) rule--;
  if (rule < Math.max(0, bottom - 5)) return;
  const rows = lines.slice(rule + 1, bottom).map(line => line.trim()).filter(Boolean);
  const text = rows.join(" ");
  // The hint before the mode changes with AgY's state ("esc to cancel",
  // "? for shortcuts", "Press up to edit queued messages", ...). An unknown
  // hint must not drop the footer, or its rows would join the editable input.
  const match = /^(?:(.*?\S)\s+)?(auto|plan|default|manual|turbo|accept-edits)\s*·\s*([^·]+?)\s*·\s*([\w-]+)(\s*·.*)?$/i.exec(text);
  if (match) return { start: rule + 1, hint: match[1], mode: match[2] as string | undefined, model: match[3].trim(), effort: match[4], extra: match[5]?.trim() };
  // AgY's ask-first default mode shows no mode label. Its right-aligned
  // settings then follow the hint after a wide gap:
  // "esc to cancel          Gemini 4 Carbon · high". Only a known effort
  // level counts, so an arbitrary "a · b" row is never taken for the footer.
  const gap = /^(.*?\S)\s{3,}(\S.*)$/.exec(rows[0] ?? "");
  const settings = (gap ? [gap[2], ...rows.slice(1)] : rows).join(" ");
  const plain = /^([A-Za-z][^·]*?\S)\s*·\s*(low|minimal|medium|high|xhigh|max)(\s*·.*)?$/i.exec(settings);
  if (plain) return { start: rule + 1, hint: gap?.[1], mode: undefined as string | undefined, model: plain[1].trim(), effort: plain[2], extra: plain[3]?.trim() };
}

/** AgY is still answering while it offers to cancel or holds queued prompts. */
export function agyBusyHint(hint: string | undefined) {
  return !!hint && /^(?:esc to cancel|press up to edit queued messages?)$/i.test(hint.trim());
}

/** Whether AgY's screen shows a running turn. Its status row tells, and stands
 * under the input box. Undefined where the box is not there: a question of
 * AgY's in its place, or a frame that is only half drawn. */
export function agyWorkingFooter(lines: readonly string[]) {
  // A conversation that has just begun leaves the rows below it empty.
  let end = lines.length;
  while (end > 0 && !lines[end - 1].trim()) end--;
  const footer = agyStatusFooter(lines, end);
  return footer && agyBusyHint(footer.hint);
}

/** Prompts sent while AgY works wait above its editor, each ending with
 * "(alt+m to send immediately)". Return the first row of that queue so the
 * reader shows them with the editor instead of hiding them. */
export function agyQueuedStart(lines: readonly string[], editor: number, floor: number) {
  let start = editor;
  for (;;) {
    let found = -1;
    for (let top = start - 1; top >= Math.max(floor, start - 12); top--) {
      if (!/^\s*▸\s/u.test(lines[top])) continue;
      const text = lines.slice(top, start).map((line) => line.trim()).join(" ");
      if (/\(alt\+m to send immediately\)$/i.test(text)) found = top;
      break;
    }
    if (found < 0) return start;
    start = found;
  }
}
