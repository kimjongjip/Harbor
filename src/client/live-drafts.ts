import type { LiveAnswerEvent } from "../shared/live-answer";
import { letters } from "./terminal-live-tail";
import { settle } from "./terminal-live-text";

/** A text the model is writing, before the CLI has drawn or saved it. */
export interface LiveDraft {
  id: string;
  text: string;
  done: boolean;
  /** When its last piece came. */
  at: number;
}

const none: readonly LiveDraft[] = [];
/** Nobody retires them while their terminal is not on display. */
const kept = 16;

/**
 * The texts Claude is writing in one terminal. Its screen on Windows has a text
 * only when all of it is written, and its record later still. Harbor's own mod
 * hands on what the model writes; this keeps it until the text itself is there.
 */
export class LiveDrafts {
  private sessionId = "";
  private drafts = new Map<string, LiveDraft>();
  /** They have a place in the transcript, so a late piece must not bring them
   * back. */
  private retired = new Set<string>();
  private listed: readonly LiveDraft[] = none;
  private listeners = new Set<() => void>();

  apply(event: Omit<LiveAnswerEvent, "type" | "id">, now = Date.now()) {
    if (event.sessionId !== this.sessionId) {
      this.sessionId = event.sessionId;
      this.drafts.clear();
      this.retired.clear();
    }
    const old = this.drafts.get(event.answer);
    if (event.gone) this.drafts.delete(event.answer);
    else if (!this.retired.has(event.answer) && event.from <= (old?.text.length ?? 0))
      this.drafts.set(event.answer, {
        id: event.answer,
        text: (old?.text.slice(0, event.from) ?? "") + event.text,
        done: !!event.done,
        at: now,
      });
    else return;
    while (this.drafts.size > kept) this.drafts.delete(this.drafts.keys().next().value!);
    this.publish();
  }

  /** The transcript shows them, or nothing ever will. */
  retire(ids: readonly string[]) {
    let some = false;
    for (const id of ids) {
      this.retired.add(id);
      some = this.drafts.delete(id) || some;
    }
    while (this.retired.size > 200) this.retired.delete(this.retired.values().next().value!);
    if (some) this.publish();
  }

  /** Oldest first; the same list until something changes. */
  list(sessionId?: string) {
    return sessionId === undefined || sessionId === this.sessionId ? this.listed : none;
  }

  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  private publish() {
    this.listed = this.drafts.size ? [...this.drafts.values()] : none;
    for (const listener of this.listeners) listener();
  }
}

const fenceMark = /^\s*(`{3,}|~{3,})/;
const listMark = /^ {0,3}(?:[-+*]|\d{1,9}[.)])(?:\s|$)/;
/** Such a line gives a meaning to words of other blocks. */
const definition = /^ {0,3}\[[^\]\n]+\]:/m;
/** What a line of a display formula leaves open. */
function formula(line: string, open: boolean) {
  const words = line.replace(/`[^`]*`/g, "");
  if (open) return !/\$\$|\\\]/.test(words);
  return /^\s*\$\$(?!.*\$\$)/.test(words) || words.lastIndexOf("\\[") > words.lastIndexOf("\\]");
}

/**
 * The blocks of a Markdown text, so that only the one being written is read
 * again. They are cut at empty lines only, and never within code, a formula,
 * a list or HTML. `open`: the line at which code or a formula begins that has
 * no end yet, counted within the last block.
 */
function read(text: string): {
  blocks: string[];
  open?: { kind: "code" | "formula"; line: number };
} {
  const blocks: string[] = [];
  let block: string[] = [],
    fence = "",
    math = false,
    list = false,
    html = false,
    gap = false,
    opened = 0;
  const flush = () => {
    if (block.length) blocks.push(block.join("\n"));
    block = [];
    list = html = gap = false;
  };
  const whole = definition.test(text);
  for (const line of text.split("\n")) {
    if (!fence && !math && !line.trim()) {
      if (block.length) gap = true;
      continue;
    }
    if (gap) {
      if (whole || html || (list && (/^\s{2,}/.test(line) || listMark.test(line)))) block.push("");
      else flush();
      gap = false;
    }
    if (!block.length) {
      list = listMark.test(line);
      html = /^ {0,3}<[a-z!/?]/i.test(line);
    }
    const mark = fenceMark.exec(line)?.[1];
    if (fence) {
      if (mark && mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark)
        fence = "";
    } else if (mark && !math) {
      fence = mark;
      opened = block.length;
    } else {
      const open = formula(line, math);
      if (open && !math) opened = block.length;
      math = open;
    }
    block.push(line);
  }
  flush();
  return {
    blocks,
    ...(fence || math ? { open: { kind: fence ? "code" : "formula", line: opened } as const } : {}),
  };
}
export const markdownBlocks = (text: string) => read(text).blocks;

/** What to typeset of a draft: marks still open are closed, so that no piece
 * changes the look of what stands before it. */
export function draftBlocks({ text, done }: Pick<LiveDraft, "text" | "done">): string[] {
  const { blocks, open } = read(text);
  if (done || !blocks.length) return blocks;
  const last = blocks.pop()!,
    lines = last.split("\n");
  let shown = last;
  if (open?.kind === "code") {
    // Its first line alone would be an empty box, and its last one comes mark
    // by mark.
    shown =
      lines.length > open.line + 1
        ? last.replace(/\n[ \t]*(?:`+|~+)$/, "")
        : lines.slice(0, open.line).join("\n");
  } else if (open) shown = lines.slice(0, open.line).join("\n");
  else {
    // A table is one only with the rule below its first row.
    const table = lines.findIndex((line) => /^\s*\|/.test(line));
    if (table >= 0 && lines.length < table + 3) shown = lines.slice(0, table).join("\n");
    // A row of dashes would turn the words above it into a heading.
    else if (/^\s*(?:-+|=+|[-+*]\s+\[[ x]?\]?)\s*$/i.test(lines.at(-1)!))
      shown = lines.slice(0, -1).join("\n");
    else shown = settle(last);
  }
  return shown.trim() ? [...blocks, shown] : blocks;
}

/** Words as the CLI prints them: without a fence's language or a link's target. */
const printed = (text: string) =>
  letters(
    text
      .replace(/^[ \t]*(?:`{3,}|~{3,}).*$/gm, "")
      .replace(/!?\[([^\]\n]*)\]\((?:[^()\s]|\([^()\s]*\))*(?:\s+"[^"\n]*")?\)/g, "$1"),
  );
const words = new WeakMap<LiveDraft, string>();
export const wordsOf = (draft: LiveDraft) => {
  let known = words.get(draft);
  if (known === undefined) words.set(draft, (known = printed(draft.text)));
  return known;
};
const knownText = new Map<string, string>();
export const textWords = (text: string) => {
  let known = knownText.get(text);
  if (known === undefined) {
    if (knownText.size > 200) knownText.clear();
    knownText.set(text, (known = printed(text)));
  }
  return known;
};

/** A text of the transcript. */
export interface SavedText {
  id: string;
  text: string;
}
/** A text read from the CLI's screen. */
export interface DrawnText {
  id: number;
  blocks: readonly string[];
  /** Its first row is on the screen. */
  whole: boolean;
  since: number;
}
/** What was there when a draft was first on display. A text that was saved
 * before it was finished is another one, also with the same words. */
export interface DraftOrigin {
  since: number;
  saved: ReadonlySet<string>;
}
/** `saved`: the transcript shows it. `rows`: the CLI's own rows do. A number: it
 * takes the place of that text of the screen. `end`: only the draft has it. */
export type DraftPlace = "saved" | "rows" | "end" | number;

/** A saved text is this one. A draft can lack its end, also a finished one: its
 * last pieces and its record come by different ways. */
const isRecordOf = (saved: string, own: string, done: boolean) =>
  own.length >= 24
    ? saved.includes(own) || saved.startsWith(own.slice(0, Math.ceil(own.length * 0.8)))
    : done
      ? saved === own
      : saved.startsWith(own);

/** Every text is on display once: where the drafts stand among the texts that
 * the transcript and the screen have by now. */
export function draftPlaces(
  drafts: readonly LiveDraft[],
  origins: ReadonlyMap<string, DraftOrigin>,
  saved: readonly SavedText[],
  drawn: readonly DrawnText[],
  /** Letters of the CLI's rows that are shown as they are. */
  rows: string,
): Map<string, DraftPlace> {
  const places = new Map<string, DraftPlace>(),
    free = [...drawn],
    records = new Set(saved);
  for (const draft of drafts) {
    const own = wordsOf(draft),
      earlier = origins.get(draft.id)?.saved;
    for (const record of own ? records : []) {
      if (earlier?.has(record.id) || !isRecordOf(textWords(record.text), own, draft.done)) continue;
      places.set(draft.id, "saved");
      // The next one that begins alike has a record of its own.
      if (own.length < 24) records.delete(record);
      break;
    }
  }
  for (const draft of [...drafts].reverse()) {
    const own = wordsOf(draft),
      origin = origins.get(draft.id);
    if (!own || places.has(draft.id)) continue;
    let at = free.length;
    const matches = ({ blocks, whole, since }: DrawnText) => {
      const seen = textWords(blocks.join("\n\n"));
      if (!seen || (origin && since < origin.since - 500)) return false;
      const start = Math.min(24, seen.length, own.length);
      return (
        seen.slice(0, start) === own.slice(0, start) ||
        (!whole && seen.length >= 8 && own.includes(seen.slice(0, 24)))
      );
    };
    while (--at >= 0 && !matches(free[at]));
    if (at >= 0) {
      places.set(draft.id, free[at].id);
      // What stands above it is older, as are the drafts still to come.
      free.length = at;
    } else
      places.set(draft.id, own.length >= 8 && rows.includes(own.slice(0, 40)) ? "rows" : "end");
  }
  return places;
}
