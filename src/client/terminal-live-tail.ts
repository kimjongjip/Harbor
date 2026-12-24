/**
 * Which rows above the CLI's live area are newer than the transcript.
 *
 * A running turn is drawn from its saved messages. The screen only adds what
 * they cannot show yet: a text being written and the tool now running. That is
 * decided by what the rows say, never by where a bullet happens to be. Claude
 * blinks the bullet of its running tool, and an answer Harbor typesets has no
 * bullet at all, so a bullet says nothing about what is new.
 *
 * Purely presentational: nothing here sends input or decides completion.
 */

import { answerKey } from "./conversation-turns";

/** How a row is drawn, which its text alone cannot tell. */
export interface RowMark {
  /** Colour of the first visible character. */
  tone: "text" | "muted" | "accent";
  /** The word after a leading bullet is bold, as a tool's name is. */
  bold?: boolean;
  /** Filled from the first column on, as a submitted prompt is. */
  filled?: boolean;
}

/** A typed question or an assistant text of the turn on display. */
export interface ShownText {
  kind: "question" | "text";
  id: string;
  text: string;
  /** Saved calls of the turn after it. */
  callsAfter: number;
}

export interface LiveTailInput {
  lines: readonly string[];
  marks?: readonly (RowMark | undefined)[];
  /** First row that can belong to the CLI's current screen. */
  floor: number;
  /** First row of the CLI's live area (composer, spinner, dialog). */
  limit: number;
  codex: boolean;
  /** What the turn already shows, oldest first. */
  shown: readonly ShownText[];
  /** Saved calls of the whole turn, and how many of them have no result yet. */
  calls: number;
  pending?: number;
  /** Final answer of the turn before this one. */
  previous?: string;
  /** Answers Harbor typesets, by the id in their reserved rows. */
  answers: ReadonlyMap<string, { messageId: string; text: string }>;
  /** The transcript itself shows the running tool. */
  toolOnDisplay: boolean;
  /** The live area begins with a running tool. */
  toolBelow: boolean;
  /** The live area is a dialog. Claude then prints no note below a message that
   * waits. */
  dialog?: boolean;
}

/** Rows of a text the transcript does not have. */
export interface LiveTextRange {
  start: number;
  end: number;
  /** Its first row is on the screen, not scrolled off. */
  whole: boolean;
}

/** A tool the transcript does not have, or has without its result. */
export interface LiveTool {
  start: number;
  /** Row after its last one. */
  end: number;
  running: boolean;
  /** Calls it stands for, without those the transcript shows. */
  count: number;
  /** It goes on with what the transcript shows, without a newer text between. */
  joins: boolean;
  /** What its own rows say, such as `Bash(npm test)`. */
  title: string;
  /** The one row below that says most: the command, or its latest output. */
  detail: string;
  /** How to send it to the background, once Claude offers that. */
  hint?: string;
}

/** A message the user sent while the turn runs, which the transcript does not
 * have yet. */
export interface LiveQuestion {
  start: number;
  /** Row after its last one, with the notes below it. */
  end: number;
  /** Row after its text. */
  body: number;
  /** Claude shows only the beginning of a long one: `… +20 lines`. */
  more?: string;
  /** The AI has not been given it yet. */
  waiting: boolean;
  /** What the CLI prints to send it at once. */
  hint?: string;
}

export interface LiveTail {
  /** First row to show; `limit` when every row is already on display. */
  start: number;
  /** Rows between `start` and `limit` that are already on display. */
  hidden: ReadonlySet<number>;
  /** Texts and tools among the rows to show, in screen order. */
  texts: LiveTextRange[];
  tools: LiveTool[];
  /** Messages of the user among them. */
  questions: LiveQuestion[];
  /** The screen shows a running tool and no text newer than the transcript
   * before it: the same tool the transcript may know as unfinished. */
  runningTool: boolean;
  /** Reserved answers newer than the transcript, in screen order. */
  newAnswers: string[];
  /** Something on the screen was recognized, so `start` is not a guess. */
  anchored: boolean;
  /** The newest text, the saved calls after it, and the tools on the screen. */
  place: { after: string; calls: number; tools: number };
}

const reserved = /^\s*~HBR:([a-f0-9]{20}):\d{1,3}~/;
const bullet = /^\s{0,2}[●⏺•]\s+(?=\S)/;
/** Codex's own stands at the margin. One further in belongs to a list. */
const codexBullet = /^[●⏺•]\s+(?=\S)/;
/** Codex's one-line tool row. */
const codexCall = /^\s{2,6}[▸▹►]\s+(?=\S)/;
const prompt = /^[❯›»]\s/;
/** Claude's logo with its version, at the margin. */
const startScreen = /^ ?[▐▗▝▜][\u2580-\u259f ]*\s{2,}Claude Code v\d/u;
const blockArt = /^\s{0,2}[\u2580-\u259f]/u;
/** A row hanging below a tool's own row. */
const child = /^\s*[⎿└├│]/;
/** Claude draws a quote with a grey bar in front. */
const quoteBar = /^\s*▎/;
const listMark = /^\s*(?:>\s*)*(?:[-+*•·◦▪]|\d{1,9}[.)])\s+/;
const tableRow = /[│┃|]/;
const border = /^[\s─━═┄┈┌┬┐├┼┤└┴┘│┃╭╮╰╯|:+-]+$/;
const noteEnd = /^\s*[·•]\s*summary\s*$/;

/** Claude prints this below the last message that still waits. A window of
 * fewer than 39 columns has room only for how to send it at once. */
const queuedNote = /^\s*(?:⎿\s+Queued\b(?:\s*·\s*(.*\S))?|((?:\S+\+\S+ )+to send(?: now|…)))\s*$/;
export const waitingNote = (line: string) => queuedNote.test(line);
/** And this above it, or alone, when one that waits is long. */
const cutRows = /^\s*…\s*\+\d+ lines?\s*$/;
export const belowQuestion = (line: string) => queuedNote.test(line) || cutRows.test(line);
/** An image or a pasted block, as both CLIs print it in a prompt. */
const placeholder = /\[(?:Image|Pasted (?:text|content))\b[^\]]*\]/i;

const typedMark = /^(\s*)[●⏺•▸▹►](?=\s)/;
/** A question keeps the bullets its user typed. They begin no block of the
 * CLI, so its rows are read with a plain list mark instead. */
function plainQuestions(input: LiveTailInput): LiveTailInput {
  const { marks, floor, limit } = input;
  if (!marks) return input;
  let lines: string[] | undefined;
  // The beginning of the first one can have scrolled away.
  let question = true;
  for (let row = floor; row < limit; row++) {
    const line = input.lines[row],
      start = prompt.test(line);
    question = !!marks[row]?.filled && (question || start);
    if (question && !start && typedMark.test(line))
      (lines ??= [...input.lines])[row] = line.replace(typedMark, "$1-");
  }
  return lines ? { ...input, lines } : input;
}

/** What Codex asks begins with `?`, one row for each question, and is one
 * saved text. An answer to it is a prompt that begins with `↪ Re:`. */
const askedRow = /^\?\s+(?=\S)/;
const replyRow = /^↪\s+(?=Re:)/;
function codexQuestions(input: LiveTailInput): LiveTailInput {
  const { marks, floor, limit, shown } = input;
  if (!input.codex) return input;
  let lines: string[] | undefined;
  // The first of them can have scrolled away, below the prompt that Codex pins
  // to the top. Further down the colour tells nothing: all lists have it.
  let top = floor;
  while (top < limit && (!input.lines[top].trim() || marks?.[top]?.filled)) top++;
  let asking = marks?.[top]?.tone === "accent" && /^[\s?]/.test(input.lines[top]);
  let above = "";
  const saved = (at: number, test: (form: string) => boolean) =>
    shown[at]?.kind === "text" && forms(shown[at].text).some(test);
  /** A saved text of its own, not the next question of the one above. */
  const begins = (words: string) =>
    shown.some(
      (_, at) =>
        saved(at, (form) => form.startsWith(words)) && (!above || saved(at - 1, (form) => form.includes(above))),
    );
  for (let row = floor; row < limit; row++) {
    const line = input.lines[row];
    if (!line.trim()) continue;
    if (replyRow.test(line)) (lines ??= [...input.lines])[row] = line.replace(replyRow, "› ");
    else if (askedRow.test(line) && !marks?.[row]?.filled) {
      const words = rowLetters(line);
      (lines ??= [...input.lines])[row] = line.replace(askedRow, asking && !begins(words) ? "  " : "• ");
      above = words;
      asking = true;
      continue;
    }
    // Choices follow their question.
    if (row > top && (/^\S/.test(line) || codexCall.test(line))) asking = false;
  }
  return lines ? { ...input, lines } : input;
}

function lastIndex<T>(list: readonly T[], test: (item: T) => boolean) {
  let index = list.length - 1;
  while (index >= 0 && !test(list[index])) index--;
  return index;
}

/** The submitted prompt that starts at this row: its end, if it is one. */
export function questionEnd(
  lines: readonly string[],
  row: number,
  limit: number,
  marks?: readonly (RowMark | undefined)[],
) {
  if (!prompt.test(lines[row]) || (marks && !marks[row]?.filled)) return;
  let end = row + 1;
  while (end < limit && !prompt.test(lines[end]) && (marks ? marks[end]?.filled : lines[end].trim())) end++;
  return end;
}

const hasBullet = ({ codex }: LiveTailInput, line: string) => (codex ? codexBullet : bullet).test(line);
/** Another block begins at this row. */
const head = (input: LiveTailInput, line: string) =>
  reserved.test(line) || hasBullet(input, line) || codexCall.test(line) || prompt.test(line);
const indent = (line: string) => line.length - line.trimStart().length;

/** Words only: the CLI and the saved Markdown differ in wrapping, bullets,
 * table rules, emphasis and punctuation, not in letters and digits. */
export const letters = (text: string) => text.normalize("NFC").replace(/[^\p{L}\p{N}]+/gu, "");
/** What waits for the AI above the messages on the screen: a small window has
 * room only for the last ones, beside a tall dialog for none. `record` is all
 * that waits, oldest first. It can be old, so it needs a sign of the screen:
 * a message that waits, or else `wait`. */
export function waitingAbove(
  onScreen: readonly { text: string; waiting: boolean }[],
  record: readonly string[],
  rows: readonly string[] = [],
  wait = false,
): string[] {
  // Of a long one the screen has the beginning, and how many rows follow.
  const begins = (text: string) => letters(text.split("\n").filter((row) => !cutRows.test(row)).join("\n"));
  const next = onScreen.find((one) => one.waiting),
    first = begins(next?.text ?? "");
  const above = first
    ? record.slice(0, Math.max(0, record.findIndex((text) => letters(text).startsWith(first))))
    : wait && !next
      ? record
      : [];
  if (!above.length) return [];
  // The record has a shell command without its `!`. The CLI's own row shows it.
  const shown = [...onScreen.map((one) => one.text), ...rows.filter((row) => /^\s{0,2}!\s+\S/.test(row))]
    .map(begins)
    .filter(Boolean);
  return above.filter((text) => !shown.some((words) => letters(text).startsWith(words)));
}
const knownRows = new Map<string, string>();
/** Every saved text is compared with the same few rows of a screen. */
function rowLetters(line: string) {
  let known = knownRows.get(line);
  if (known !== undefined) return known;
  known = letters(prompt.test(line) ? line.slice(1) : line.replace(bullet, "").replace(listMark, ""));
  if (knownRows.size >= 2000) knownRows.clear();
  knownRows.set(line, known);
  return known;
}

const savedForms = new Map<string, string[]>();
/** A saved text as the CLI prints it: without list markers, and with a link
 * either as its label or as its label and target. */
function forms(text: string) {
  let known = savedForms.get(text);
  if (known) return known;
  // Matching reads the start or the end of a text; a huge one is not scanned.
  const source = text.length > 60_000 ? `${text.slice(0, 30_000)}\n${text.slice(-30_000)}` : text;
  const plain = source.replace(/^[ \t]*(?:>[ \t]*)*(?:[-+*]|\d{1,9}[.)])[ \t]+/gm, "");
  const labels = plain.replace(
    /!?\[([^\]\n]*)\]\((?:[^()\s]|\([^()\s]*\))*(?:\s+"[^"\n]*")?\)/g,
    "$1",
  );
  known = [...new Set([letters(labels), letters(plain)])].filter(Boolean);
  // Each frame reads all texts of its turn: fewer than those would be none.
  if (savedForms.size >= 5000) savedForms.clear();
  savedForms.set(text, known);
  return known;
}

interface Match {
  /** Row after the last one of the text. */
  end: number;
  /** Letters of the text found on the screen. */
  length: number;
  /** The screen shows the text to its end. */
  complete: boolean;
  /** Every row of the block belongs to the text. */
  clean: boolean;
}

/** Follow a text down the screen from a row that shows it at `from`. */
function follow(input: LiveTailInput, row: number, text: string, from: number): Match | undefined {
  const { lines, limit } = input;
  let at = from,
    end = row,
    length = 0,
    misses = 0,
    clean = true;
  for (let next = row; next < limit && at < text.length; next++) {
    const line = lines[next];
    if (!line.trim()) continue;
    if (next > row && head(input, line)) break;
    const words = rowLetters(line);
    if (!words) {
      if (length && !misses && border.test(line)) end = next + 1;
      continue;
    }
    const rest = text.length - at;
    if (text.startsWith(words, at)) {
      at += words.length;
      length += words.length;
    } else if (words.length > rest && words.startsWith(text.slice(at)) && words.slice(rest) === "summary") {
      // Claude closes a progress note with "· summary".
      at = text.length;
      length += rest;
    } else {
      // Something the CLI does not print, such as a code fence's language.
      const found = next > row && words.length >= 4 ? text.indexOf(words, at) : -1;
      if (found >= 0 && found - at <= 600) {
        at = found + words.length;
        length += words.length;
      } else if (next === row || (!tableRow.test(line) && ++misses > 2)) {
        clean = false;
        break;
      } else {
        // The words of wrapped table cells are printed in another order.
        clean &&= tableRow.test(line);
        if (!tableRow.test(line)) continue;
      }
    }
    misses = 0;
    end = next + 1;
  }
  if (!length) return;
  const complete = at >= text.length - 1;
  if (complete)
    while (end < limit && (noteEnd.test(lines[end]) || (lines[end].trim() && border.test(lines[end])))) end++;
  return { end, length, complete, clean };
}

/** The text begins at this row. */
function beginsAt(input: LiveTailInput, row: number, text: string): Match | undefined {
  const first = rowLetters(input.lines[row]);
  let best: Match | undefined;
  if (!first) return;
  for (const form of forms(text)) {
    // A saved text can open with something the CLI does not print.
    const from =
      form.startsWith(first) || first.startsWith(form)
        ? 0
        : first.length < 4
          ? -1
          : form.slice(0, first.length + 12).indexOf(first);
    if (from < 0) continue;
    const match = follow(input, row, form, from);
    if (match && (!best || (match.complete && !best.complete) || match.length > best.length)) best = match;
  }
  return best;
}

/** The screen begins inside the text and shows it to its end, or as far as it
 * has been typed. */
function endsFrom(input: LiveTailInput, row: number, text: string, typing: boolean): Match | undefined {
  const first = rowLetters(input.lines[row]);
  if (!first) return;
  for (const form of forms(text)) {
    let at = form.lastIndexOf(first);
    for (let tries = 0; at >= 0 && tries < 4; tries++) {
      const match = follow(input, row, form, at);
      if (match?.complete && (match.length >= 6 || match.length === form.length - at)) return match;
      if (typing && match?.clean && match.length >= 24) return match;
      at = at ? form.lastIndexOf(first, at - 1) : -1;
    }
  }
}

/** Most of the rows' words are in the text: the same text, printed in a way
 * that cannot be followed from row to row. */
function resembles(input: LiveTailInput, start: number, end: number, text: string) {
  const saved = forms(text);
  let words = 0,
    found = 0;
  for (let row = start; row < end && words < 60; row++)
    for (const word of input.lines[row].normalize("NFC").match(/[\p{L}\p{N}]{2,}/gu) ?? []) {
      words++;
      if (saved.some((form) => form.includes(word))) found++;
    }
  return words > 0 && found >= words * 0.6;
}

type Block =
  | { kind: "answer"; start: number; end: number; id: string }
  | { kind: "text" | "other"; start: number; end: number }
  | {
      kind: "prompt";
      start: number;
      end: number;
      /** Row after its text. */
      body: number;
      /** The note below it: the AI has not been given this message. */
      waits: boolean;
    }
  | {
      kind: "tool";
      start: number;
      end: number;
      running: boolean;
      /** Calls the row stands for. */
      count: number;
      /** Its first row of output, `end` without any. */
      body: number;
    };

const toolName = /^(?:[A-Z][\w-]*(?: [A-Z]\w+){0,3}|[\w.:-]+ - [\w.:-]+ \(MCP\))\(/;
const elapsed = /(?:…|\.{3}|[·•(]\s*(?:\d+h )?(?:\d+m )?\d+(?:\.\d+)?(?:ms|s|m|h)\)?…?)\s*$/;
const ongoing = /^\S+ing\b/;
const diffRow = /^\s*\d+\s+[-+](?:\s|$)/;
/** Rows of a Codex edit; the code in a text of its is indented as much. */
const codexDiff = /^\s{4,}(?:\d+(?:\s|$)|\+ Show details)/;
/** Claude's one line for the calls it is making. */
const runningCalls = /^[A-Z][a-z]+ing\b[^.!?]*…$/;
/** And for those that have ended. Not every theme draws it grey. */
const endedCalls =
  /^(?:Ran \d+ (?:shell|bash) commands?|Read \d+ files?|Searched for \d+ patterns?|Listed \d+ director(?:y|ies)|Recalled \d+ memor(?:y|ies))(?=,| ·|$)/;
/** Both CLIs close a turn with a line of their own, also one that was stopped. */
const turnEnd = /^\s*(?:─+\s*)?(?:Worked|Waited) for \d|^[·✢✳✶✻✽*∗] \S+ for \d+(?:\.\d+)?(?:ms|s|m|h)\b|^∷ Interrupted\b/;
/** Or, above the answer, with one for all of its tools. */
const turnTools = /^\s{0,6}[▸▹►]\s+(?:Worked|Waited) for \d/;
const finishedCalls =
  /^(?:Ran|Read|Searched|Listed|Found|Wrote|Created|Edited|Updated|Fetched|Called|Queried|Recalled|Loaded|Viewed|Used)\s/;
const codexVerb =
  /^(?:Added|Edited|Deleted|Moved|Ran|Running|Read|Reading|Explored|Exploring|Called|Calling|Viewed|Searched|Searching|Waited|Waiting|Interacted|Spawned|Listed|Updated Plan)\b/;

/** Calls one row stands for: "Ran 3 shell commands, read 2 files". */
function callCount(text: string) {
  const grouped = /^(\d{1,4}) tool calls?\b/.exec(text);
  if (grouped) return Number(grouped[1]);
  if (!finishedCalls.test(text) && !runningCalls.test(text)) return 1;
  let count = 0;
  for (const match of text.matchAll(/(?:^|,\s*)[A-Za-z]+(?: for)? (\d{1,4}) [a-z]/g))
    count += Number(match[1]);
  return Math.max(1, count);
}

/** Claude also reports what is no call of the turn. */
const noCall =
  /^(?:(?:Background command|Agent|Monitor event:|Remote task|Dynamic workflow) "|Recalled \d+ memor|Ran \d+ \w+ hooks?\b|Thought for \d)/;
const rowText = (line: string) => line.replace(bullet, "").replace(codexCall, "").trim();

/** Rows of a tool below its own: output, a diff, a wrapped command. */
function toolEnd(input: LiveTailInput, row: number) {
  const { lines, limit } = input;
  let end = row + 1;
  for (let next = row + 1; next < limit; next++) {
    const line = lines[next];
    if (!line.trim()) continue;
    if (head(input, line)) break;
    // Output can contain an empty line; what follows it is still indented.
    if (next > end && indent(line) < 4 && !child.test(line)) break;
    end = next + 1;
  }
  return end;
}

function toolBlock(input: LiveTailInput, row: number, end: number): Block {
  const { lines, codex } = input,
    line = lines[row],
    text = rowText(line),
    mark = input.marks?.[row];
  let body = row + 1;
  while (body < end && !child.test(lines[body])) body++;
  const result = body < end ? lines[body].replace(/^\s*[⎿└├│─]+\s*/, "") : "";
  let running: boolean;
  if (lines.slice(row + 1, end).some((value) => diffRow.test(value))) running = false;
  else if (codex) running = /(?:^|· )(?:Running|Exploring|Searching|Calling|Reading|Waiting)\b/.test(text);
  else if (/^(?:\$ |Running\b|Waiting\b)/.test(result)) running = true;
  else if (finishedCalls.test(text)) running = false;
  // A finished tool keeps a coloured bullet or collapses to a grey line. The
  // bullet of a running one is grey, and off half of the time. Without one,
  // the row can also be the end of a finished tool's command.
  else if (!hasBullet(input, line))
    running =
      mark?.tone !== "muted" &&
      ((toolName.test(text) && (!mark || !!mark.bold)) || elapsed.test(text) || ongoing.test(text));
  else if (mark) running = mark.tone === "muted" && !/^(?:Added|Removed|Wrote|Updated|Error)\b/.test(result);
  else running = !result || elapsed.test(text) || ongoing.test(text);
  return { kind: "tool", start: row, end, running, count: callCount(text), body };
}

const background = /^\(?ctrl\+b\b.*\bbackground\)?$/i;
/** What Claude prints below a command that still runs, besides its output. */
const aside = /^(?:\(?(?:ctrl|alt|shift|esc)\b.*|\((?:[\d.]+(?:ms|s|m|h)\s*)+(?:·.*)?\)|…? ?\+\d+ (?:more )?(?:lines?|tool uses?)\b.*)$/i;

/** A tool in one line. */
function toolLine({ lines }: LiveTailInput, { start, end, body, running }: Extract<Block, { kind: "tool" }>, count: number, joins: boolean): LiveTool {
  const title = [rowText(lines[start]), ...lines.slice(start + 1, body).map((line) => line.trim())];
  const all = lines.slice(body, end).map((line) => line.replace(/^\s*[⎿└├│─]*\s*/, "").trimEnd()),
    below = all.filter((line) => line && !aside.test(line)),
    hint = all.find((line) => background.test(line));
  return {
    start,
    end,
    running,
    count,
    joins,
    title: title.filter(Boolean).join(" "),
    detail: below[0]?.startsWith("$ ") ? below.join(" ") : ((running ? below.at(-1) : below[0]) ?? ""),
    ...(hint ? { hint } : {}),
  };
}

/** A row with a bullet is a tool, not a text. */
function isTool(input: LiveTailInput, row: number, end: number) {
  const { lines, codex } = input,
    line = lines[row],
    mark = input.marks?.[row],
    text = rowText(line);
  if (codexCall.test(line)) return true;
  const next = lines.slice(row + 1, end).find((value) => value.trim());
  if (next && /^\s*[⎿└├]/.test(next)) return true;
  if (codex) return codexVerb.test(text) && (!mark || !!mark.bold);
  // A theme of the user's own can colour a text, but not make its bullet grey
  // or its first word bold.
  if (mark && (mark.tone === "muted" || (mark.tone === "accent" && mark.bold))) return true;
  if (toolName.test(text)) return !mark || !!mark.bold;
  return !mark && (elapsed.test(text) || (finishedCalls.test(text) && /\b\d+ [a-z]/.test(text)));
}

/** A row without a bullet is a tool: one whose bullet is off, or a finished
 * one that has collapsed to a line. Below a text it could also be the next
 * paragraph, which needs more than an indent to rule out. */
function bareTool(input: LiveTailInput, row: number) {
  const { lines, limit } = input,
    line = lines[row],
    mark = input.marks?.[row],
    text = line.trim();
  if (input.codex || indent(line) !== 2 || child.test(line) || quoteBar.test(line)) return false;
  if (mark?.tone === "muted" || runningCalls.test(text) || endedCalls.test(text)) return true;
  if (row + 1 < limit && /^\s*[⎿└]/.test(lines[row + 1])) return true;
  return mark ? toolName.test(text) && !!mark.bold : finishedCalls.test(text) && /\b\d+ [a-z]/.test(text);
}

/** Split the rows from `from` on into what the CLI printed. */
function blocksFrom(input: LiveTailInput, from: number): Block[] {
  const { lines, limit } = input;
  const blocks: Block[] = [];
  for (let row = from; row < limit; ) {
    const line = lines[row];
    if (!line.trim()) {
      row++;
      continue;
    }
    const answer = reserved.exec(line);
    let end = row + 1;
    let block: Block;
    if (answer) {
      while (end < limit && reserved.exec(lines[end])?.[1] === answer[1]) end++;
      block = { kind: "answer", start: row, end, id: answer[1] };
    } else if (prompt.test(line)) {
      const body = promptEnd(input, row);
      end = body;
      if (end < limit && cutRows.test(lines[end])) end++;
      const waits = end < limit && queuedNote.test(lines[end]);
      block = { kind: "prompt", start: row, end: waits ? end + 1 : end, body, waits };
    } else if (hasBullet(input, line) || codexCall.test(line)) {
      end = codexCall.test(line) ? end : toolEnd(input, row);
      block = noCall.test(rowText(line))
        ? { kind: "other", start: row, end }
        : isTool(input, row, end)
          ? toolBlock(input, row, end)
          : { kind: "text", start: row, end: textEnd(input, row) };
    } else {
      end = toolEnd(input, row);
      const text = line.trim();
      const tool =
        !noCall.test(text) &&
        (bareTool(input, row) ||
          (!input.codex && indent(line) === 2 && !child.test(line) &&
            (elapsed.test(text) || ongoing.test(text) || finishedCalls.test(text))));
      block = tool ? toolBlock(input, row, end) : { kind: "other", start: row, end };
    }
    blocks.push(block);
    row = block.end;
  }
  return blocks;
}

/** A text goes on over empty rows until another block begins. */
function textEnd(input: LiveTailInput, row: number) {
  const { lines, limit } = input;
  let end = row + 1;
  for (let next = row + 1; next < limit; next++) {
    if (!lines[next].trim()) continue;
    if (head(input, lines[next])) break;
    if (!lines[next - 1].trim() && (turnEnd.test(lines[next]) || bareTool(input, next))) break;
    end = next + 1;
  }
  return end;
}

function promptEnd(input: LiveTailInput, row: number) {
  const { lines, marks, limit } = input;
  let end = row + 1;
  while (
    end < limit &&
    !head(input, lines[end]) &&
    !belowQuestion(lines[end]) &&
    (marks?.[row]?.filled ? marks[end]?.filled : lines[end].trim())
  )
    end++;
  return end;
}

/** A prompt that says nothing to compare with its record: an image, a pasted
 * block, or signs alone. */
function unreadable(input: LiveTailInput, row: number) {
  const rows = input.lines.slice(row, promptEnd(input, row));
  return rows.some((line) => placeholder.test(line)) || !rows.some((line) => rowLetters(line));
}

interface Anchor {
  /** Row after what is already on display. */
  row: number;
  /** The shown entry that ends there; -1 for the previous turn's answer. */
  index: number;
  /** Every later entry of the turn is below it on the screen. */
  aligned: boolean;
}

function answerIndex({ answers, shown, previous }: LiveTailInput, id: string) {
  const answer = answers.get(id);
  if (!answer) return;
  const own = lastIndex(shown, (item) => answerKey(item.id) === answerKey(answer.messageId));
  if (own >= 0) return own;
  const same = lastIndex(shown, (item) => item.kind === "text" && item.text === answer.text);
  return same >= 0 ? same : answer.text === previous ? -1 : undefined;
}

/** The text whose first rows are at this bullet. */
function textAnchor(input: LiveTailInput, row: number): Anchor | undefined {
  const { shown, previous, floor } = input;
  let best: (Match & { index: number; text: string }) | undefined;
  for (let index = shown.length - 1; index >= -1; index--) {
    if (shown[index]?.kind === "question") continue;
    const text = index < 0 ? previous : shown[index].text;
    const match = text ? beginsAt(input, row, text) : undefined;
    if (
      match &&
      (!best ||
        (match.complete && !best.complete) ||
        (match.complete === best.complete && match.length > best.length))
    )
      best = { ...match, index, text: text! };
  }
  if (!best) return;
  if (best.complete) return { row: best.end, index: best.index, aligned: true };
  // Only the beginning is there. Codex saves a text before its screen has
  // typed it to the end; any other text is merely printed differently.
  const newest = best.index === lastIndex(shown, (item) => item.kind === "text");
  if (!(best.clean && newest) && best.length < 24) return;
  // A new text can also begin like the last one, which then stands above it.
  for (let above = row - 1; above >= floor; above--)
    if (hasBullet(input, input.lines[above]) && beginsAt(input, above, best.text)?.complete) return;
  return { row: Math.max(best.end, textEnd(input, row)), index: best.index, aligned: true };
}

/** The question whose first rows are at this prompt. */
function questionAnchor(input: LiveTailInput, row: number): Anchor | undefined {
  let best: (Match & { index: number }) | undefined;
  for (const [index, item] of input.shown.entries()) {
    const match = item.kind === "question" ? beginsAt(input, row, item.text) : undefined;
    if (match && (!best || match.length >= best.length)) best = { ...match, index };
  }
  if (!best || (!best.complete && best.length < 6)) return;
  // Codex pins the question's first line above a scrolled transcript, so at
  // the top the rows below it need not be the first of the turn.
  return {
    row: Math.max(best.end, promptEnd(input, row)),
    index: best.index,
    aligned: best.complete && row > input.floor,
  };
}

/** The text whose end is at the top, its beginning having scrolled away. */
function fragmentAnchor(input: LiveTailInput, from: number): Anchor | undefined {
  const { lines, limit, shown, previous } = input;
  let top = from;
  // Nor does the rule of a table say where in the text it is, or a bracket of
  // code.
  while (top < limit && !rowLetters(lines[top]) && !head(input, lines[top])) top++;
  if (top >= limit || head(input, lines[top])) return;
  const newest = lastIndex(shown, (item) => item.kind === "text");
  for (let index = shown.length - 1; index >= -1; index--) {
    const text = index < 0 ? previous : shown[index].text;
    const match = text ? endsFrom(input, top, text, index === newest) : undefined;
    if (match) return { row: match.complete ? match.end : textEnd(input, top), index, aligned: true };
  }
}

/** The words of a saved question stand right above a message that is not saved.
 * They are said once more if the turn has gone on from the question: a text of
 * the CLI's would stand between the two. Not every call prints a row; then the
 * question has to be on the screen as well. */
function saidAgain(input: LiveTailInput, row: number, index: number) {
  const { lines, floor, shown } = input;
  let above = row - 1;
  while (above >= floor && !lines[above].trim()) above--;
  // The question of a turn that has only begun on the screen.
  if (above < floor || turnEnd.test(lines[above]) || /^\s*⎿\s+Interrupted\b/.test(lines[above])) return false;
  if (shown.slice(index + 1).some(({ kind }) => kind === "text")) return true;
  for (; above >= floor; above--)
    if (prompt.test(lines[above]) && questionAnchor(input, above)?.index === index) return true;
  return false;
}

/** The lowest row at which something already on display ends. */
function findAnchor(input: LiveTailInput): Anchor | undefined {
  const { lines, marks, floor, limit, shown } = input;
  let unknownPrompt: number | undefined,
    waits = false,
    /** A message that is not saved stands right below. */
    more = false;
  for (let row = limit - 1; row >= floor; row--) {
    const line = lines[row];
    const answer = reserved.exec(line);
    if (queuedNote.test(line)) waits = true;
    else if (answer) {
      const index = answerIndex(input, answer[1]);
      if (index !== undefined) return { row: row + 1, index, aligned: true };
    } else if (hasBullet(input, line)) {
      const anchor = textAnchor(input, row);
      if (anchor) return anchor;
    } else if (prompt.test(line)) {
      // One that still waits is in no record, even if it says the same as the
      // question of the turn.
      const anchor = waits ? undefined : questionAnchor(input, row);
      if (anchor && !(more && saidAgain(input, row, anchor.index)))
        return (!anchor.aligned && fragmentAnchor(input, anchor.row)) || anchor;
      if (!anchor && !waits && unreadable(input, row)) unknownPrompt ??= row;
      else more = true;
      waits = false;
      continue;
    }
    if (line.trim() && !marks?.[row]?.filled && !belowQuestion(line)) more = false;
  }
  const question = lastIndex(shown, (item) => item.kind === "question");
  let top = floor;
  while (top < limit && !lines[top].trim()) top++;
  if (top < limit && !head(input, lines[top])) {
    const anchor = fragmentAnchor(input, top);
    if (anchor) return anchor;
    let row = top;
    while (row < limit && marks?.[row]?.filled && !head(input, lines[row])) row++;
    if (row > top && question >= 0) return { row, index: question, aligned: true };
  }
  for (let row = limit - 1; row >= floor; row--) {
    if (!hasBullet(input, lines[row]) || isTool(input, row, toolEnd(input, row))) continue;
    const end = textEnd(input, row);
    const index = lastIndex(shown, (item) => item.kind === "text" && resembles(input, row, end, item.text));
    if (index >= 0) return { row: end, index, aligned: true };
  }
  // In a running turn without a text yet, the last prompt that cannot be read
  // is still its question. One that can be read and is not saved is new.
  if (unknownPrompt !== undefined && question >= 0 && question === shown.length - 1)
    return { row: promptEnd(input, unknownPrompt), index: question, aligned: false };
}

/** What a tool's rows say of its command: not how long it has been running,
 * and not its output below a row such as `Bash(npm test)` that names it. */
export const toolWords = ({ title, detail }: Pick<LiveTool, "title" | "detail">) =>
  letters(
    /^\S[^(…]*\(/.test(title)
      ? title
      : `${title.replace(/ · [\d.hms ]+…?$/, "")}\n${detail.replace(/ \([\d.hms ]+(?: · \d+ lines?)?\)$/, "")}`,
  );

/** Of the saved calls without a result, those that these rows stand for: the
 * ones whose command they name, else the oldest. */
export function drawnCalls(
  calls: readonly { id: string; command: string }[],
  tools: readonly LiveTool[],
): string[] {
  const left = calls.map(({ id, command }) => ({ id, words: letters(command).slice(0, 60) })),
    drawn: string[] = [];
  for (const tool of tools)
    for (let count = 0; count < tool.count && left.length; count++) {
      const row = toolWords(tool),
        at = left.findIndex(({ words }) => !!words && row.includes(words));
      drawn.push(left.splice(Math.max(0, at), 1)[0].id);
    }
  return drawn;
}

/** Rows at the top whose beginning has scrolled away. */
function topFragment(input: LiveTailInput, from: number): Block | undefined {
  const { lines, marks, limit, codex } = input;
  let row = from;
  while (row < limit && !lines[row].trim()) row++;
  if (row >= limit || head(input, lines[row]) || bareTool(input, row)) return;
  const end = toolEnd(input, row);
  const output = lines
    .slice(row, end)
    .every(
      (line, at) =>
        !line.trim() ||
        (codex
          ? codexDiff.test(line) || marks?.[row + at]?.tone === "muted"
          : indent(line) >= 4 || child.test(line)),
    );
  // A tool ends at something else of the CLI's. What goes on below an empty row
  // is code, whose brackets and comments look like output.
  let next = end;
  while (next < limit && !lines[next].trim()) next++;
  const goesOn = next < limit && !head(input, lines[next]) && !bareTool(input, next) && !turnEnd.test(lines[next]);
  return output && !goesOn
    ? { kind: "tool", start: row, end, running: false, count: 1, body: end }
    : { kind: "text", start: row, end: textEnd(input, row) };
}

/** The first row that can be of the turn. Claude's start screen and the notices
 * below it are not, and they are all that is left when Esc takes the first
 * question back into the input. Nor is what began a turn without a question: a
 * shell command, an event. */
function firstRow(input: LiveTailInput) {
  const { lines, floor, limit } = input;
  let row = limit - 1;
  while (row >= floor && !startScreen.test(lines[row])) row--;
  if (row < floor) return floor;
  while (row < limit && blockArt.test(lines[row])) row++;
  for (; row < limit; row++) {
    const line = lines[row],
      text = line.trim();
    // The row above the question: on the very first one it could be a part.
    if (prompt.test(line)) return row - 1;
    if (head(input, line)) return row;
    // The bullet of a running tool can be off.
    if (indent(line) === 2 && !child.test(line) &&
      (runningCalls.test(text) || endedCalls.test(text) || child.test(lines[row + 1] ?? "")))
      return row;
  }
  return limit;
}

export function liveTail(screen: LiveTailInput): LiveTail {
  const input = plainQuestions(codexQuestions({ ...screen, floor: firstRow(screen) }));
  const { limit, floor, shown } = input;
  const anchor = findAnchor(input);
  let index = anchor?.index ?? lastIndex(shown, (item) => item.kind === "text");
  /** Saved calls that can still be on the screen. */
  let calls = index >= 0 ? shown[index].callsAfter : input.calls;
  /** The screen keeps the saved order. So below the anchor a prompt that could
   * not be read (a pasted block), or a text that only resembles a saved one,
   * is the next one of the turn. */
  const nextShown = (block: Block) => {
    if (!anchor?.aligned) return false;
    const next = shown.findIndex(
      (item, at) =>
        at > index &&
        (block.kind === "prompt"
          ? item.kind === "question"
          : item.kind === "text" && resembles(input, block.start, block.end, item.text)),
    );
    if (next < 0) return false;
    index = next;
    calls = shown[next].callsAfter;
    return true;
  };
  // Below a question that Codex pins to the top, rows can begin anywhere in
  // the turn, just as they can at the top itself.
  const top = anchor?.aligned ? undefined : topFragment(input, anchor?.row ?? floor);
  let blocks = blocksFrom(input, top?.end ?? anchor?.row ?? floor);
  if (top?.kind === "tool") calls = Math.max(0, calls - 1);
  else if (top) blocks.unshift(top);
  if (!anchor) {
    // Everything on display has left the screen, so all of this is newer. Or
    // none of it could be read; then only the newest text can be new, and what
    // the user said right above it: that could be read, and is not saved.
    let last = lastIndex(blocks, (block) => block.kind === "text" || block.kind === "answer");
    while (last > 0 && blocks[last - 1].kind === "prompt" && !unreadable(input, blocks[last - 1].start)) last--;
    if (index >= 0 && last > 0) blocks = blocks.slice(last);
  }
  /** Calls on the screen from this tool on, until something else follows. */
  const callsFrom = (tool: Block) => {
    let count = 0;
    for (let at = blocks.indexOf(tool); at < blocks.length; at++) {
      const block = blocks[at];
      if (block.kind !== "tool") break;
      count += block.count;
    }
    return count;
  };
  let fresh = false,
    runningTool = false,
    toolRows = 0,
    after = letters(shown[index]?.text ?? "").slice(0, 24);
  /** Saved calls without a result that a running row stands for here. */
  const away =
    !input.toolOnDisplay && blocks.some((block) => block.kind === "tool" && block.running) ? (input.pending ?? 0) : 0;
  const newAnswers: string[] = [];
  /** Blocks to show, with the only rows of them to show. */
  const visible = new Map<Block, number[] | undefined>();
  const tools: LiveTool[] = [];
  for (const block of blocks) {
    if (turnTools.test(input.lines[block.start])) continue;
    if (block.kind === "tool") {
      toolRows++;
      if (block.running) {
        // Claude's one line for its calls says "Running" until it goes on,
        // also when all of them have their saved result.
        if (!fresh && anchor?.aligned && calls - (input.pending ?? 0) >= callsFrom(block)) {
          calls -= block.count;
          continue;
        }
        const done = fresh ? 0 : Math.max(0, calls - (input.pending ?? 0)),
          tool = toolLine(input, block, block.count > 1 ? Math.max(1, block.count - done) : 1, !fresh);
        // Only the screen can offer to send it to the background.
        if (!fresh && input.toolOnDisplay && !tool.hint) continue;
        if (!fresh) runningTool = true;
        tools.push(tool);
      } else {
        if (!fresh && block.count <= calls - away) {
          calls -= block.count;
          continue;
        }
        tools.push(toolLine(input, block, Math.max(1, block.count - (fresh ? 0 : calls)), !fresh));
        if (!fresh) calls = 0;
        // Its saved step is one line and a result. Showing a long diff until
        // then would push the page up and let it fall back.
        const rows = [block.start];
        if (!input.codex && block.body < block.end) rows.push(block.body);
        visible.set(block, rows);
        continue;
      }
    } else if (block.kind === "prompt" || block.kind === "text") {
      if (!fresh && !(block.kind === "prompt" && block.waits) && nextShown(block)) {
        after = letters(shown[index].text).slice(0, 24);
        toolRows = 0;
        continue;
      }
      fresh = true;
      after = rowLetters(input.lines[block.start]).slice(0, 24);
      toolRows = 0;
    } else if (block.kind === "answer") {
      fresh = true;
      newAnswers.push(block.id);
      after = letters(input.answers.get(block.id)?.text ?? block.id).slice(0, 24);
      toolRows = 0;
    }
    visible.set(block, undefined);
  }
  if (input.toolBelow && !fresh) runningTool = true;
  const questions: LiveQuestion[] = [];
  let waiting = !!input.dialog;
  for (const block of [...blocks].reverse()) {
    // Both CLIs fill the rows of what the user said. A choice of a dialog that
    // was not found begins the same way.
    if (
      block.kind !== "prompt" ||
      !visible.has(block) ||
      (input.marks && !input.marks[block.start]?.filled)
    ) {
      // A shell command can be the last one that waits, and has the note then.
      waiting = input.lines.slice(block.start, block.end).some(waitingNote);
      continue;
    }
    // Of several that wait only the last one has the note.
    waiting ||= block.waits;
    const { start, end, body } = block,
      notes = input.lines.slice(body, end),
      more = notes.find((line) => cutRows.test(line))?.trim(),
      hint = notes.map((line) => queuedNote.exec(line)?.slice(1).find(Boolean)).find(Boolean);
    questions.unshift({ start, end, body, waiting, ...(more ? { more } : {}), ...(hint ? { hint } : {}) });
  }
  const texts = blocks.flatMap((block) =>
    block.kind === "text" && visible.has(block)
      ? { start: block.start, end: block.end, whole: block !== top }
      : [],
  );
  const start = blocks.find((block) => visible.has(block))?.start ?? limit;
  const hidden = new Set<number>();
  for (const [position, block] of blocks.entries()) {
    if (block.start < start) continue;
    const next = blocks[position + 1]?.start ?? limit,
      rows = visible.get(block);
    for (let row = block.start; row < next; row++)
      if (!visible.has(block) || (rows && row < block.end && !rows.includes(row))) hidden.add(row);
  }
  return {
    start,
    hidden,
    texts,
    tools,
    questions,
    runningTool,
    newAnswers,
    anchored: !!anchor,
    place: { after, calls: fresh ? 0 : index >= 0 ? shown[index].callsAfter : input.calls, tools: toolRows },
  };
}
