import type { IBuffer } from "@xterm/xterm";
import { agyStatusFooter } from "../shared/agy-status-footer";
import { codexFooterRow } from "../shared/codex-status-line";

/**
 * Locate the CLI's own interactive area at the bottom of its screen: the
 * composer, its status/spinner (and todo) lines, or a permission dialog.
 * Fullscreen CLIs repaint their transcript above this area; Harbor shows that
 * transcript from saved history and keeps only these live rows native.
 * Purely presentational: nothing here sends input or decides completion.
 */
export interface NativeChrome {
  /** First row of the live area. */
  start: number;
  /** Claude-style rules framed it; their dialogs are fully enclosed. */
  framed: boolean;
}

/** Actual cursor/parser evidence, never inferred from saved conversation text. */
export interface NativeChromeFrame {
  cursorRow: number;
  cursorColumn?: number;
  baseY: number;
  wrapped?: readonly boolean[];
  bracketedPasteMode?: boolean;
  /** How each row is drawn, where the emulator is at hand. */
  marks?: readonly ({ filled?: boolean } | undefined)[];
}

const solidRule = /^\s*[─━]{12,}\s*$/;
const promptRow = /^\s{0,2}[❯›>»](?:\s|$)/;

/** A rule of Claude's input. It can carry the place in the history, how many
 * rows are out of sight on its side, or the name of the conversation. */
const inputRule = /^[─━]{12,}\s*$|^[─━]{2,} \S.* [─━]+\s*$/;
const rowsAbove = /^[─━]+ ↑ \d+ more [─━]/;

/**
 * Claude's input: its two rules. These and the prompt are all that stands in
 * the first column there. What the user wrote is indented, also a line of
 * dashes and one that begins with a prompt sign, so neither ends or begins it.
 * One above the choices of a dialog is left over: they have taken its place.
 */
export function claudeInputBox(
  lines: readonly string[],
  end: number,
  floor: number,
): { top: number; bottom: number } | undefined {
  for (let bottom = end - 1; bottom >= floor + 2; bottom--) {
    if (!inputRule.test(lines[bottom])) continue;
    let top = bottom - 1;
    while (top >= floor && !inputRule.test(lines[top])) top--;
    if (top < floor) return;
    if (top === bottom - 1 || !(/^[❯!](?:\s|$)/u.test(lines[top + 1]) || rowsAbove.test(lines[top]))) continue;
    let row = top + 2;
    while (row < bottom && !/^\S/.test(lines[row])) row++;
    if (row < bottom) continue;
    return lines.slice(bottom + 1, end).some((line) => selectedChoiceRow.test(line)) ? undefined : { top, bottom };
  }
}

/** Claude replaces the top composer rule with “── History 1/3 ──” and may
 * leave its terminal cursor on the spinner. Use the composer frame itself. */
export function promptHistoryStart(
  lines: string[],
  end: number,
  frame: NativeChromeFrame,
  navigating: boolean,
) {
  const floor = Math.max(0, frame.baseY);
  let last = end - 1;
  while (last >= floor && !lines[last].trim()) last--;
  // In a panel of Codex the arrows choose an answer and recall nothing.
  if (codexPanelStart(lines, last, floor, frame.marks) !== undefined) return;
  // A recalled slash command is still a draft until the user submits it.
  const slashDraft =
    navigating &&
    frame.cursorRow >= floor &&
    /^\s*[❯›»>]\s*\//.test(lines[frame.cursorRow] || "");
  for (let bottom = last; bottom >= Math.max(floor + 2, last - 6); bottom--) {
    if (!solidRule.test(lines[bottom])) continue;
    for (let row = bottom - 2; row >= floor; row--) {
      if (
        /^\s*[─━]+\s*History\s+\d+\s*\/\s*\d+\s*[─━]+\s*$/i.test(lines[row]) &&
        promptRow.test(lines[row + 1])
      )
        return row;
      if (solidRule.test(lines[row])) break;
    }
    if (
      slashDraft &&
      frame.cursorRow < bottom &&
      solidRule.test(lines[frame.cursorRow - 1] || "")
    )
      return frame.cursorRow - 1;
    return;
  }
  if (
    slashDraft &&
    lines
      .slice(frame.cursorRow + 1, end)
      .every((line) => !line.trim() || /^ {2}/.test(line))
  )
    return frame.cursorRow;
  // A CLI can also repaint a multiline history entry without any rules.
  // Only treat its contiguous draft and working footer as input during recall.
  if (!navigating || !/^\s*esc to interrupt\s*$/i.test(lines[last] || ""))
    return;
  for (let row = last - 1; row >= floor; row--) {
    if (promptRow.test(lines[row])) return row;
    if (lines[row].trim() && !frame.wrapped?.[row] && !/^ {2}/.test(lines[row]))
      return;
  }
}

/** A Codex modal overwrites a rectangle of the current viewport. Text on both
 * sides of it (and the normal composer below) still belongs to the background. */
export function insetChoiceDialog(buffer: IBuffer, lines?: readonly string[]) {
  const floor = buffer.baseY,
    end = lines?.length ?? buffer.length;
  const textAt = (row: number) =>
    lines?.[row] ?? buffer.getLine(row)?.translateToString(true) ?? "";
  const footer =
    /^\s{0,5}(?:enter|return)\s+(?:to\s+)?(?:select|confirm|continue)\s*[·•]\s*esc\s+(?:to\s+)?(?:back|cancel|close)\b/i;
  for (let foot = end - 1; foot >= floor; foot--) {
    if (!/\besc\s+(?:to\s+)?(?:back|cancel|close)\b/i.test(textAt(foot)))
      continue;
    for (let row = foot - 1; row >= floor; row--) {
      if (!/[›❯»>]\s*\d+[.)]\s+\S/u.test(textAt(row))) continue;
      const line = buffer.getLine(row);
      if (!line) continue;
      // String offsets differ from terminal columns after Korean/wide glyphs.
      for (let col = 0; col < line.length; col++) {
        if (!/^[›❯»>]$/u.test(line.getCell(col)?.getChars() || "")) continue;
        const number = /^[›❯»>]\s+(\d+)[.)]\s+\S/u.exec(
          line.translateToString(true, col),
        );
        if (
          !number ||
          !footer.test(buffer.getLine(foot)?.translateToString(true, col) || "")
        )
          continue;
        const selected = line.getCell(col + 2);
        if (!selected || (selected.isBgDefault() && !selected.isInverse()))
          continue;
        for (let other = Math.max(floor, row - 8); other < foot; other++) {
          if (other === row) continue;
          const sibling = /^\s{1,4}(\d+)[.)]\s+\S/u.exec(
            buffer.getLine(other)?.translateToString(true, col) || "",
          );
          if (sibling && Math.abs(Number(sibling[1]) - Number(number[1])) === 1)
            return true;
        }
      }
    }
  }
  return false;
}

/** Interactive pickers need xterm's cursor, reverse video and mouse hit
 * targets. Inspect the current viewport only; old /commands in scrollback
 * are conversation history. Keep a picker through its partial redraws. */
/**
 * A composer that starts with a slash command. A pasted absolute path such as
 * `/home/me/report.pptx` is a draft, not a command: command names never
 * contain another slash (namespaced commands use `:`).
 */
const slashCommandRow = /^\s*[❯›»>]\s*\/(?!\S*\/)/;
export function nativeMenuVisible(
  lines: readonly string[],
  end: number,
  frame: NativeChromeFrame,
  previous: boolean,
) {
  const cursor = lines[frame.cursorRow] || "";
  const viewport = lines.slice(frame.baseY, end);
  const tail = viewport.filter((line) => line.trim()).slice(-4);
  // Claude positions the cursor independently of the composer on some
  // terminals. Match its bottom input frame even when the cursor is hidden.
  for (
    let bottomRule = viewport.length - 1;
    bottomRule >= Math.max(2, viewport.length - 5);
    bottomRule--
  ) {
    if (!solidRule.test(viewport[bottomRule])) continue;
    const input = viewport[bottomRule - 1];
    if (solidRule.test(viewport[bottomRule - 2]) && promptRow.test(input))
      return slashCommandRow.test(input);
    break;
  }
  // A redraw can leave the cursor over an echoed path in the transcript.
  // A framed composer above has the authoritative slash-command state.
  if (slashCommandRow.test(cursor)) return true;
  const belowCursor = lines
    .slice(frame.cursorRow + 1, end)
    .filter((line) => line.trim());
  if (
    promptRow.test(cursor) &&
    (solidRule.test(belowCursor[0] || "") ||
      belowCursor.some((line) => codexFooterRow.test(line)))
  )
    return false;
  const pickerControls = tail.some(
    (line) =>
      /^\s*(?:(?:press|use)\s+)?(?:↑|↓|←|→|arrow keys\b|tab\b|enter\b|return\b|esc\b).{0,180}$/iu.test(
        line,
      ) &&
      /(?:navigate|select|confirm|cancel|go back|dismiss|enter\s+continue\s*·\s*esc\s+back)/i.test(
        line,
      ) &&
      /(?:enter|return|esc)/i.test(line),
  );
  const pickerHeading = viewport.some((line) =>
    /^\s*(?:select|choose|set)\s+(?:(?:a|the|your)\s+)?(?:model|reasoning|effort)\b/i.test(
      line,
    ),
  );
  const option = viewport.some((line) => /^\s*[❯›»>]\s+\S/.test(line));
  if (
    pickerControls &&
    tail.some((line) => /(?:↑.?↓|←.?→).*\benter\b.*\besc\b/i.test(line))
  )
    return true;
  if (
    pickerControls &&
    (pickerHeading || previous || (option && !nativeChoiceDialog(viewport)))
  )
    return true;
  if (pickerHeading && option && (previous || !promptRow.test(cursor)))
    return true;
  if (!previous) return false;
  // Both CLIs can briefly clear even the cursor row between menu levels.
  // Restore rich history once their ordinary input or shell actually returns.
  if (promptRow.test(cursor) && !pickerControls) return false;
  if (
    tail.some((line) => codexFooterRow.test(line)) &&
    viewport.some((line) => promptRow.test(line))
  )
    return false;
  return !/^(?:\s*[$#%]\s*|\s*PS\s+[^>]+>\s*)$/i.test(tail.at(-1) || "");
}
// Claude's activity line: a glyph in column 0, then a verb/elapsed status.
const spinnerRow =
  /^[·✢✳✶✻✽✦✧*∗]\s+\S.*(?:…|\.\.\.|\bfor \d|\(\d+(?:m \d+)?s|esc to interrupt)/;
/** Claude status text from the PTY, including verb/spinner variations. */
export function claudeWorkTimer(line: string) {
  return /^\s*[·✢✳✶✻✽✦✧*∗]\s+.+?(?:…|\.\.\.)\s*\(\s*\d+(?:\.\d+)?(?:ms|s|m|h)\b/u.test(line);
}
/** The CLI's own area says that a turn runs. */
export function showsWork(lines: readonly string[], provider?: string) {
  return lines.some(
    (line) =>
      line.includes("esc to interrupt") ||
      (provider === "claude" && claudeWorkTimer(line)),
  );
}
export function claudeElapsedFooter(line: string) {
  return claudeWorkTimer(line) || /^\s*[·✢✳✶✻✽✦✧*∗]\s+.+? for \d+(?:\.\d+)?(?:ms|s|m|h)\b.*\bdone\b/i.test(line);
}
const codexStatusRow =
  /^\s{0,2}•\s+(?:Working|Waiting|Running|Thinking|Exploring|Planning)\b|esc to interrupt|^\s{0,2}(?:•\s+)?(?:Worked|Waited) for\b/;
const codexPromptRow = /^ {0,2}[›»](?: |$)/;
/** What Codex lists above its input, each under a heading with indented rows:
 * messages that wait to be sent and questions it asked while it goes on. */
const codexQueueRow = /^\s{0,2}•\s+(?:Queued follow-up|Messages to be submitted)\b/;
/** The keys a panel ends with: `enter submit   ctrl+] skip`, or
 * `tab to add notes | enter to submit answer | esc to interrupt`. */
const panelKeyRow =
  /^\s*(?:press\s+)?(?:enter|return|esc(?:ape)?|tab|space|(?:ctrl|shift|alt|option|cmd)\s?\+\s?\S+|[↑↓←→])(?=[\s/|↑↓←→])/i;
// Codex may append its goal state and warning counter after the shortcuts,
// separated by spaces or a middle dot. Accept those known UI suffixes, not
// arbitrary output. Goal states: "Pursuing goal (…)", "Goal achieved (…)",
// "Goal paused/stalled/hit usage limits (/goal resume)".
// Defined with the status line in the shared module the server reads too.
export { codexFooterRow };

function dialogControlRow(line: string) {
  // Real footer hints are standalone controls, not phrases quoted in a prompt
  // or a tool's explanation. Each middle-dot-separated segment must be a hint.
  // Below an own answer Claude adds "ctrl+g to edit in Notepad", which a narrow
  // window cuts. An ordinary input may offer that too, so it says nothing alone.
  const parts = line
    .trim()
    .split(/\s*[·•]\s*/)
    .filter((part) => !/^ctrl\+g to(?: edit(?: in\b.*)?)?$/i.test(part));
  return (
    !!parts.length &&
    parts.every((part) =>
      // AgY's permission prompt adds "ctrl+g edit/expand command".
      /^(?:press (?:enter|return|any key)(?: to (?:select|confirm|continue))?|(?:enter|return|esc|escape|tab|shift\+tab|tab\/arrow keys|arrow keys|ctrl\+[a-z]|↑\/?↓|←\/?→|↑↓|↵)\s+(?:to\s+)?(?:select|confirm|continue|cancel|navigate|amend|submit|dismiss|move|switch|change|edit(?:\/expand)?|expand)(?:\s+(?:questions?|options?|tabs?|selection|command))?)[.!…]?$/i.test(
        part,
      ),
    )
  );
}

/** The choice of a Claude dialog that the arrows have reached. */
export const selectedChoiceRow = /^\s{0,2}❯\s+\d+[.)]\s/;

/** What Codex's panel for a question ends with, whether it has choices or a
 * field to type in. */
const codexAnswerKeys = /^\s*enter submit\s{2,}ctrl\+\S+ skip\b/;

/** Waiting hooks also describe an ordinary idle composer. Only visible choices
 * identify a dialog; activity state alone must never switch the transcript. */
export function nativeChoiceDialog(
  lines: readonly string[],
  end = lines.length,
  start = 0,
  frame?: NativeChromeFrame,
) {
  let last = Math.min(end, lines.length) - 1;
  while (last >= 0 && !lines[last].trim()) last--;
  if (frame && cursorComposer(lines, last, frame) !== undefined) return false;
  if (last >= start && codexAnswerKeys.test(lines[last])) return true;
  const firstRow = Math.max(start, end - 30);
  const tail = lines.slice(firstRow, end);
  const options = tail.flatMap((line, index) => {
    const match = /^\s*([›❯»>]\s*)?\d+[.)]\s+(\S.*)$/.exec(line);
    return match ? [{ selected: !!match[1], text: match[2], index }] : [];
  });
  if (options.length < 2 || !options.some((option) => option.selected))
    return false;
  // Submitted prompts routinely begin with "1." and contain numbered lists.
  // A list alone is not evidence that the CLI is asking for a decision.
  const after = tail
    .slice(options.at(-1)!.index + 1)
    .filter((line) => line.trim());
  // Claude's hints end with the one that leaves. Before it there can also be
  // other shortcuts and the path of a plan.
  if (after.some((line) => dialogControlRow(line) || /·\s*esc to (?:cancel|decline)\s*$/i.test(line))) return true;
  if (after.length) return false;
  const firstOptionRow = firstRow + options[0].index;
  const question = lines
    .slice(Math.max(0, frame?.baseY ?? 0, firstOptionRow - 120), firstOptionRow)
    .some((line) =>
      /^\s*(?:allow\b|approve\b|do you want\b|would you like\b).*\?\s*$/i.test(
        line,
      ),
    );
  if (!question) return false;
  return (
    options.some((option) => /^(?:yes\b|예(?:\s|$))/i.test(option.text)) &&
    options.some((option) =>
      /^(?:no\b|아니[요오](?:\s|$))/i.test(option.text),
    ) &&
    options.every((option) =>
      /^(?:yes\b|no\b|예(?:\s|$)|아니[요오](?:\s|$))/i.test(option.text),
    )
  );
}

/** AgY's own pickers (`/model` with its effort slider, and the like) open
 * below the editor and end with a key legend such as
 * "Keyboard: ↑/↓ Navigate  ←/→ Effort  enter Select  esc Go Back". They have
 * no numbered options, so nativeChoiceDialog does not see them. The legend
 * sits just above the status footer only while the picker is open. */
export function agyPickerPanel(
  lines: readonly string[],
  end = lines.length,
  start = 0,
) {
  const tail = lines
    .slice(Math.max(start, end - 40), end)
    .filter((line) => line.trim())
    .slice(-4);
  return tail.some((line) =>
    /^\s*Keyboard:\s.*↑\/↓\s+Navigate\b.*\besc\s+(?:Go Back|Back|Cancel|Close)\b/i.test(
      line,
    ),
  );
}

/** A CLI can spend multiple transport chunks redrawing saved commands/diffs.
 * Those recognizable transcript fragments are not a new interactive surface.
 * Unknown screens, actual dialogs and shell prompts still take the fallback. */
export function nativeTranscriptRepaint(
  lines: readonly string[],
  end = lines.length,
) {
  const tail = lines
    .slice(Math.max(0, end - 80), end)
    .filter((line) => line.trim());
  if (!tail.length) return true;
  if (nativeChoiceDialog(tail)) return false;
  if (tail.slice(-3).some(dialogControlRow)) return false;
  const last = tail.at(-1)!;
  if (
    /^(?:\s*(?:PS\s+[^>]*>|[\w.-]+@[^\s]+.*[#$]|[$#%])\s*$|.*(?:Process exited\.|[\\/]\S*>\s*$))/i.test(
      last,
    )
  )
    return false;
  return tail.some((line) =>
    /^(?:\s*\d+\s+[-+]|\s*(?:[●⏺•]\s*)?(?:Bash|Read|Edit|Write|Update|Task)\(|\s*[●⏺•]\s+(?:Ran|Called|Edited|Added|Deleted|Explored)\b)/.test(
      line,
    ),
  );
}

/** Losing the composer is not proof that the CLI left its transcript. Only
 * positive interactive/exit evidence may replace an already committed reader. */
export function nativeInteractiveReplacement(
  lines: readonly string[],
  end = lines.length,
  allowStandaloneControls = true,
) {
  const tail = lines
    .slice(Math.max(0, end - 30), end)
    .filter((line) => line.trim());
  if (nativeChoiceDialog(tail)) return true;
  // During confirmed work, standalone hints and shell prompts can be tool
  // output. Choice dialogs remain available independently of that state.
  if (!allowStandaloneControls) return false;
  if (tail.slice(-3).some(dialogControlRow)) return true;
  const last = tail.at(-1) || "";
  return /^(?:\s*(?:PS\s+[^>]*>|[A-Za-z]:[\\/][^>]*>|[\w.-]+@[^\s]+.*[#$]|[$#%])\s*$|\s*:(?:wq?|q!?)?\s*$|\s*\(END\)\s*)$/i.test(
    last,
  );
}

/** Claude's foreground task view has no composer/rules. Its background-key
 * hint anchors a live task surface, not a replacement for the saved transcript. */
export function foregroundTask(
  lines: readonly string[],
  last: number,
  floor = Math.max(0, last - 3),
): { start: number; end: number } | undefined {
  let footer = -1;
  for (let row = last; row >= floor; row--)
    if (
      /^\s*\(?ctrl\+b\b.*\b(?:run|move|send)\b.*\bbackground\)?\s*$/i.test(
        lines[row],
      )
    ) {
      footer = row;
      break;
    }
  if (footer < 0) return;
  let start = footer;
  for (let row = footer - 1; row >= Math.max(0, footer - 24); row--) {
    const line = lines[row];
    if (!line.trim()) {
      if (start < footer) break;
      continue;
    }
    start = row;
    if (/^\s{0,4}\S.*[·•]\s*\d+(?:\.\d+)?\s*(?:ms|s|m|h)(?:\s.*)?$/.test(line))
      break;
  }
  return { start, end: footer + 1 };
}

/** Claude can put a task, a pending input and its send shortcut above the
 * composer, or replace the composer with that activity panel entirely.
 * Only inspect the current viewport. Scrollback contains obsolete controls. */
export function claudeActivityStart(
  lines: readonly string[],
  end: number,
  floor: number,
  marks?: NativeChromeFrame["marks"],
) {
  let start = foregroundTask(lines, end - 1, floor)?.start;
  // An SSH repaint may contain the elapsed status before the composer rules.
  // Accept the native footer only at the viewport tail, never from old output.
  for (let row=end-1; row>=Math.max(floor,end-12); row--) {
    const line=lines[row].trim();
    if (claudeElapsedFooter(line)) { start=Math.min(start ?? row,row); break; }
    if (line && !solidRule.test(line) && !/^(?:[❯›>]\s*$|[✓✔]?\s*Update installed\b)/i.test(line)) break;
  }
  for (let row = end - 1; row >= floor; row--) {
    const line = lines[row].trim();
    // The binding is configurable. Preserve the actual shortcut and the
    // queued text, including multiple messages wrapped above the hint.
    if (
      /^(?:(?:ctrl|alt|shift|cmd)\+\S+.*\bsend now|click to send now|press up to (?:edit|select) (?:a )?queued messages?\b.*)$/i.test(
        line,
      )
    ) {
      // Below a filled message it is only the note that it waits.
      const cut = /^\s*…\s*\+\d+ lines?\s*$/.test(lines[row - 1] ?? "");
      if (marks?.[row - (cut ? 2 : 1)]?.filled) continue;
      let first = row;
      while (first > floor) {
        const above = lines[first - 1];
        if (
          solidRule.test(above) ||
          spinnerRow.test(above) ||
          /^[●⏺•]\s/.test(above)
        )
          break;
        first--;
      }
      start = Math.min(start ?? first, first);
    }
  }
  return start === undefined ? undefined : Math.max(floor, start);
}

/**
 * The prompt of Codex's input: the first thing in the filled block in which
 * the cursor stands. So a line of the text may begin like a prompt or a choice,
 * and the rows below (its status can take two) need not be known.
 */
export function codexInputRow(
  lines: readonly string[],
  { cursorRow, baseY, marks }: NativeChromeFrame,
  last = lines.length - 1,
) {
  if (!marks?.[cursorRow]?.filled) return;
  let row = cursorRow;
  while (row > Math.max(0, baseY) && marks[row - 1]?.filled) row--;
  while (row < cursorRow && !lines[row].trim()) row++;
  if (!codexPromptRow.test(lines[row] || "")) return;
  // A message that was sent looks the same. The answer or the input follows it.
  for (let below = cursorRow + 1; below <= last; below++)
    if (/^\S/.test(lines[below]) && !solidRule.test(lines[below])) return;
  return row;
}

/**
 * Files, skills and the like to choose from, which a CLI lists above its input
 * while somebody writes there: the first row of the list, or `input`, the first
 * row of the input, when there is none.
 */
export function suggestionsTop(lines: readonly string[], input: number, floor: number, codex: boolean) {
  let top = input;
  if (!codex) {
    // Claude marks each of them, and nothing stands between them and its input.
    while (top > floor && /^ {2,6}[+*◇] \S/.test(lines[top - 1])) top--;
    return top;
  }
  // Codex ends the list with its keys: `enter insert · esc close`.
  if (!/\binsert\b.*\besc close\b/.test(lines[input - 1] || "")) return input;
  // A short one is filled up with empty rows.
  do top--;
  while (top > floor && !lines[top - 1].trim());
  while (top > floor && input - top < 24 && !/^ {2}Mentions\s*$/.test(lines[top])) {
    const above = lines[top - 1];
    if (!above.trim() && !lines[top].trim()) break;
    if (/^\S/.test(above) && !codexPromptRow.test(above)) break;
    top--;
  }
  while (top < input - 1 && !lines[top].trim()) top++;
  return top;
}

/** A long composer can extend above the small footer search window. Follow the
 * live cursor's genuine wraps first. Cursor-positioned TUI rows have no wrap
 * flags, so those additionally need the Codex footer and input parser mode.
 * Never walk into scrollback, across unindented output, or from a footer cursor.
 */
export function cursorComposer(
  lines: readonly string[],
  last: number,
  frame: NativeChromeFrame | undefined,
) {
  if (
    !frame?.bracketedPasteMode ||
    frame.cursorRow < frame.baseY ||
    frame.cursorRow > last ||
    codexFooterRow.test(lines[frame.cursorRow] || "")
  )
    return;
  const floor = Math.max(0, frame.baseY);
  let first = frame.cursorRow,
    final = frame.cursorRow;
  while (first > floor && frame.wrapped?.[first]) first--;
  while (final < last && frame.wrapped?.[final + 1]) final++;
  const input = codexInputRow(lines, frame, last);
  if (input !== undefined) first = input;
  else if (codexPromptRow.test(lines[first] || "") && last - final <= 6) {
    for (let row = final + 1; row <= last; row++)
      if (lines[row].trim() && !/^ {2,}\S/.test(lines[row]) && !solidRule.test(lines[row])) return;
  } else {
    // Explicitly positioned multiline drafts use two-space continuation rows.
    // A generic indented answer is insufficient evidence: require a recognized
    // footer below the cursor, confined to the same six-row footer region.
    let footer = last + 1,
      recognized = false;
    for (let row = last; row >= Math.max(floor, last - 5); row--) {
      if (row <= frame.cursorRow) break;
      if (codexFooterRow.test(lines[row])) recognized = true;
      else if (lines[row].trim() && !solidRule.test(lines[row])) break;
      footer = row;
    }
    if (!recognized || frame.cursorRow >= footer) return;
    first = frame.cursorRow;
    while (first >= floor && !codexPromptRow.test(lines[first] || "")) {
      if (
        lines[first]?.trim() &&
        !frame.wrapped?.[first] &&
        !/^ {2,}\S/.test(lines[first])
      )
        return;
      first--;
    }
    if (first < floor) return;
    for (let row = first + 1; row < footer; row++)
      if (
        lines[row].trim() &&
        !frame.wrapped?.[row] &&
        (!/^ {2,}\S/.test(lines[row]) || codexFooterRow.test(lines[row]))
      )
        return;
  }
  const prefix = codexPromptRow.exec(lines[first]);
  if (
    !prefix ||
    (first === frame.cursorRow &&
      frame.cursorColumn !== undefined &&
      frame.cursorColumn < prefix[0].length)
  )
    return;
  return first;
}

/**
 * While Codex asks something, a panel takes the place of its composer: a
 * question with its choices or with a field to type in, or a command to
 * approve. Its rows read like prompts, lists and texts, and which of them
 * begins with `›` changes with every key. So it is found as the one filled
 * block that ends the screen, and by the keys it ends with.
 */
export function codexPanelStart(
  lines: readonly string[],
  last: number,
  floor: number,
  marks: NativeChromeFrame["marks"],
): number | undefined {
  let keys = false;
  for (let row = last, seen = 0; row >= floor && seen < 3 && !keys; row--)
    if (lines[row].trim()) {
      seen++;
      keys = panelKeyRow.test(lines[row]) && !codexFooterRow.test(lines[row]);
    }
  if (!keys) return;
  // The keys can also stand below the block.
  let foot = last;
  while (foot > floor && last - foot < 4 && !marks?.[foot]?.filled && !/^\S/.test(lines[foot])) foot--;
  if (marks?.[foot]?.filled) {
    let top = foot;
    while (top > floor && marks[top - 1]?.filled) top--;
    const rows = lines.slice(top, foot + 1).filter((line) => line.trim());
    // The composer, or a submitted question.
    return !rows.length || codexPromptRow.test(rows[0]) ||
      rows.some((line) => /^[›»](?: (?!\d+[.)]\s)|$)/.test(line))
      ? undefined
      : top;
  }
  // Without a colour of its own it is what follows the heading.
  let row = last;
  while (row > floor && last - row < 40 && !/^\S/.test(lines[row])) row--;
  return codexQueueRow.test(lines[row]) ? row + 1 : undefined;
}

/**
 * Whether the screen ends with Codex's input. Its hints always stand below it,
 * so it is then only half drawn: a server's tmux passes a repaint on in pieces
 * and does not say where one ends.
 */
export function codexEndsAtInput(
  { lines, marks, baseY }: Pick<NativeChromeFrame, "marks"> & { lines: readonly string[]; baseY: number },
) {
  let row = lines.length - 1;
  while (row > baseY && !lines[row].trim()) row--;
  while (row > baseY && marks?.[row]?.filled && !codexPromptRow.test(lines[row])) row--;
  // The choice of a panel has a number.
  return codexPromptRow.test(lines[row] || "") && !/^ {0,2}[›»] \d+[.)]\s/.test(lines[row]);
}

/** Codex's live area begins above its composer or panel, with its status and
 * with what waits to be sent or answered. */
function codexStart(lines: readonly string[], row: number, floor: number) {
  let start = row;
  // Since 0.180 the prompt stands between two rules.
  const edge =
    row > floor && codexPromptRow.test(lines[row]) && solidRule.test(lines[row - 1])
      ? row - 1
      : row;
  for (let up = edge - 1; up >= floor && start - up <= 41; up--) {
    if (codexQueueRow.test(lines[up])) start = up;
    else if (/^\S/.test(lines[up])) break;
  }
  const below = Math.min(start, edge);
  let blanks = 0;
  for (let up = below - 1; up >= Math.max(floor, below - 6); up--) {
    const line = lines[up];
    if (!line.trim()) {
      if (++blanks > 2) break;
      continue;
    }
    if (codexStatusRow.test(line)) start = up;
    else {
      // A tip hangs below the status row, on a narrow screen over several.
      let tip = up;
      while (tip > floor && up - tip < 4 && /^ {4}\S/.test(lines[tip])) tip--;
      if (/^\s+└\s/.test(lines[tip])) {
        up = tip;
        continue;
      }
    }
    break;
  }
  return start;
}

/** How many rows Codex's status takes above the rest of its live area. */
export function codexStatusRows(
  lines: readonly string[],
  start: number,
  end: number,
  floor: number,
) {
  if (!codexStatusRow.test(lines[start] || "")) return 0;
  let prompt = end - 1;
  for (let row = start + 1; row < end; row++)
    if (codexQueueRow.test(lines[row])) return row - start;
  while (prompt > start && !codexPromptRow.test(lines[prompt])) prompt--;
  return codexComposerTop(lines, prompt, floor) - start;
}

/** Codex draws its composer as a block: a padding row (filled, no text) or a
 * rule above the prompt, and one blank row between the transcript and that
 * block. The chrome begins at the prompt itself; a view that shows the
 * composer from there starts at this row instead, so the block keeps its top
 * edge and spacing as in the terminal. Rows with text are never taken. */
export function codexComposerTop(
  lines: readonly string[],
  prompt: number,
  floor: number,
) {
  if (!codexPromptRow.test(lines[prompt] || "")) return prompt;
  const edge = prompt - 1;
  if (edge < floor || edge >= lines.length) return prompt;
  if (lines[edge].trim() && !solidRule.test(lines[edge])) return prompt;
  return edge - 1 >= floor && !lines[edge - 1].trim() ? edge - 1 : edge;
}

/** The lower rule and model hint can survive a tmux resize before the upper rule
 * has repainted. Anchor agy's editor to the prompt owning the live cursor. */
export function agyComposerStart(lines: readonly string[], end:number, frame:NativeChromeFrame) {
  // Streaming updates move the native cursor into output before returning it
  // to the editor. The framed prompt still belongs to the composer.
  let bottomRule=end-1;
  while (bottomRule>=Math.max(frame.baseY,end-6) && !solidRule.test(lines[bottomRule])) bottomRule--;
  if (bottomRule>=Math.max(frame.baseY,end-6) && (lines.slice(bottomRule+1,end).some(line=>
    /\? for shortcuts|(?:^|\s)(?:auto|plan|accept-edits)\s*·/i.test(line)) ||
    // The ask-first mode's footer has no mode label.
    agyStatusFooter(lines,end)?.start===bottomRule+1)) {
    for (let top=bottomRule-2;top>=frame.baseY;top--) {
      if (!solidRule.test(lines[top])) continue;
      if (/^\s{0,2}>(?:\s|$)/u.test(lines[top+1])) return top;
      break;
    }
  }
  const cursor=frame.cursorRow;
  if(cursor<frame.baseY || cursor>=end) return;
  let bottom=cursor+1;
  while(bottom<end && !solidRule.test(lines[bottom])) bottom++;
  if(bottom===end) return;
  let prompt=cursor;
  while(prompt>=frame.baseY && !/^\s{0,2}>(?:\s|$)/u.test(lines[prompt])) {
    if(solidRule.test(lines[prompt])) return;
    prompt--;
  }
  if(prompt<frame.baseY) return;
  return prompt>frame.baseY && solidRule.test(lines[prompt-1]) ? prompt-1 : prompt;
}

export function nativeChrome(
  lines: readonly string[],
  end = lines.length,
  frame?: NativeChromeFrame,
): NativeChrome | undefined {
  let last = Math.min(end, lines.length) - 1;
  while (last >= 0 && !lines[last]?.trim()) last--;
  if (last < 0) return;
  const task = foregroundTask(lines, last)?.start;
  if (task !== undefined) return { start: task, framed: false };
  const viewport = Math.max(0, frame?.baseY ?? last - 45);
  const panel = codexPanelStart(lines, last, viewport, frame?.marks);
  if (panel !== undefined)
    return { start: codexStart(lines, panel, viewport), framed: true };
  const box = claudeInputBox(lines, last + 1, viewport);
  // A text in Claude's box can have a line that begins like Codex's prompt.
  const composer = box ? undefined : cursorComposer(lines, last, frame);
  if (composer !== undefined)
    return {
      start: codexStart(lines, composer, Math.max(0, frame!.baseY)),
      framed: false,
    };
  const floor = Math.max(0, last - 45);
  let rule = box?.bottom ?? -1;
  // A dialog can be as tall as the screen, a composer cannot.
  const choice = lines.slice(viewport, last + 1).some((line) => selectedChoiceRow.test(line));
  for (let row = last; rule < 0 && row >= (choice ? viewport : Math.max(floor, last - 30)); row--)
    if (solidRule.test(lines[row])) {
      rule = row;
      break;
    }
  if (rule >= 0) {
    let start = box?.top ?? rule;
    // A composer is a prompt row (plus wrapped draft) between two rules; a
    // permission dialog starts at a single rule and encloses everything below.
    // History recall can expand Claude's draft to the whole viewport. The
    // old 16-row scan then treated the recalled prompt as tool output. When
    // the live cursor/parser identify input, follow its frame to the top of
    // the viewport rather than dropping the upper part of the composer.
    const composerFloor =
      frame?.bracketedPasteMode &&
      frame.cursorRow >= frame.baseY &&
      frame.cursorRow < rule
        ? Math.max(0, frame.baseY)
        : Math.max(floor, rule - 16);
    for (let row = rule - 1; !box && row >= composerFloor; row--) {
      if (!solidRule.test(lines[row])) continue;
      if (lines.slice(row + 1, rule).some((line) => promptRow.test(line)))
        start = row;
      break;
    }
    // Codex, while its cursor is elsewhere. Its status has no spinner.
    if (codexPromptRow.test(lines[start + 1] || ""))
      return { start: codexStart(lines, start + 1, viewport), framed: false };
    // Keep the spinner and any todo/queued lines it owns just above.
    let blanks = 0;
    for (
      let row = start - 1;
      row >= Math.max(Math.min(floor, composerFloor), start - 14);
      row--
    ) {
      const line = lines[row];
      if (!line.trim()) {
        if (++blanks > 2) break;
        continue;
      }
      if (spinnerRow.test(line)) {
        start = row;
        break;
      }
      if (!/^\s{2,}\S/.test(line)) break;
    }
    return { start, framed: true };
  }
  // Codex: the composer prompt sits within a few footer lines of the bottom.
  // Its transcript also shows typed prompts with `›`, so only indented footer
  // or blank rows may follow the composer.
  for (let row = last; row >= Math.max(floor, last - 6); row--) {
    if (!promptRow.test(lines[row])) {
      if (lines[row].trim() && !/^\s{2,}\S/.test(lines[row])) return;
      continue;
    }
    return { start: codexStart(lines, row, floor), framed: false };
  }
}
