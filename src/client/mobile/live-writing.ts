import type { Terminal } from "@xterm/xterm";
import type { MobileConversationPage } from "../../shared/mobile";
import type { RichTerminalBlock } from "../../shared/rich-terminal";
import type { AgentProvider } from "../../shared/agent-provider";
import type { MessageItem } from "../../shared/types";
import { askedTurn, conversationTurns, type ConversationTurn } from "../conversation-turns";
import {
  draftBlocks,
  draftPlaces,
  textWords,
  wordsOf,
  type DraftOrigin,
  type DrawnText,
  type LiveDraft,
} from "../live-drafts";
import { letters } from "../terminal-live-tail";
import { columnsOf, LiveTexts } from "../terminal-live-text";
import { codexQueue } from "../../shared/codex-queue";
import { NativeFlowReader } from "../terminal-native-flow";
import { liveTranscriptLayout, unsavedQuestion } from "../terminal-transcript-boundary";

type Item = MobileConversationPage["items"][number];

/** A text of the running turn that the saved conversation does not have yet. */
export interface Writing {
  id: string;
  /** Its Markdown in parts, so that only the last one is typeset again. */
  blocks: readonly string[];
}
/** One read from the CLI's screen. */
export interface ScreenText extends DrawnText {
  /** The saved messages it was compared with. */
  known: ReadonlySet<string>;
}
/** A question the CLI has taken and not saved yet, sent from another place. */
export interface ScreenQuestion {
  text: string;
  known: ReadonlySet<string>;
}
export interface ScreenReading {
  /** The rows of the screen. */
  lines: string[];
  /** The same without those that the chat shows as a text. */
  work: string[];
  texts: readonly ScreenText[];
  question?: ScreenQuestion;
  /** Messages Codex lists as not read yet, and those it has just taken from
   * there: their record comes a moment later. */
  queued: readonly ScreenQuestion[];
  /** Look again after so many ms, also without new output. */
  again?: number;
}
/** The saved messages, as the reading of the screen needs them. */
export interface SavedChat {
  turns: ConversationTurn[];
  keys: ReadonlySet<string>;
}
export const savedChat = (items: Item[], key: (item: Item) => string): SavedChat => ({
  turns: conversationTurns(items as MessageItem[]),
  keys: new Set(items.map(key)),
});

const nothing: readonly ScreenText[] = [];
const none: readonly ScreenQuestion[] = [];
/** A repaint, or the output of a tool, can take a text off the screen before
 * the chat has read its record. */
const heldMs = 4000;
/** Esc right after Enter takes a question back, and nothing records it. */
const askedMs = 5000;
/** Claude draws a finished text at once, and then again as rows that Harbor
 * typesets. */
const typesetMs = 150;
/** A phone can be behind the CLI by more than a frame. */
const missingMs = 600;
const reservedRow = /^\s*~HBR:([a-f0-9]{20}):\d{1,3}~/;
const opening = (blocks: readonly string[]) => textWords(blocks.join("\n\n")).slice(0, 24);
const alike = (a: string, b: string) => !!a && !!b && (a.startsWith(b) || b.startsWith(a));
/** These words are the text's. Of a long one the screen can have lost the
 * beginning. */
const within = ({ blocks, whole }: DrawnText, words: string) => {
  const begins = opening(blocks);
  return !!begins && (whole ? words.startsWith(begins) : words.includes(begins));
};

/** What the CLI's screen has and the saved conversation has not. It only reads
 * the phone's copy of the terminal. */
export class WritingScreen {
  private reader: NativeFlowReader;
  private texts = new LiveTexts(missingMs);
  private answers = new Map<string, { id: number; since: number }>();
  private held: { text: ScreenText; seen: number }[] = [];
  private asked?: {
    turn: ConversationTurn;
    question: ScreenQuestion;
    after?: string;
    seen: number;
  };

  private queue: { question: ScreenQuestion; seen: number }[] = [];

  constructor(private term: Terminal) {
    this.reader = new NativeFlowReader(term);
  }

  read(
    chat: SavedChat | undefined,
    blocks: RichTerminalBlock[],
    provider: AgentProvider | undefined,
    now = performance.now(),
  ): ScreenReading {
    const frame = this.reader.frame(),
      lines = Array.from(
        { length: this.term.rows },
        (_, row) => frame.lines[frame.baseY + row] ?? "",
      );
    // AgY repaints its whole work area all the time: its record tells more.
    if (!chat || (provider !== "claude" && provider !== "codex"))
      return { lines, work: lines, texts: nothing, queued: none };
    const codex = provider === "codex",
      list = codex ? codexQueue(lines) : undefined,
      queued = list ? this.waiting(list.waiting, frame.columns, chat, now) : none,
      known = this.asked?.question.text,
      asked = unsavedQuestion(chat.turns, frame, blocks, {
        provider,
        columns: frame.columns,
        known,
      });
    const after = chat.turns.at(-1)?.id;
    if (asked !== undefined) {
      if (asked !== known || !this.asked)
        this.asked = {
          turn: askedTurn(asked),
          question: { text: asked, known: chat.keys },
          after,
          seen: now,
        };
      this.asked.seen = now;
      // It can scroll away before it is saved.
    } else if (this.asked && (this.asked.after !== after || now - this.asked.seen > askedMs))
      this.asked = undefined;
    const question = this.asked?.question;
    const layout = liveTranscriptLayout(
      this.asked ? [...chat.turns, this.asked.turn] : chat.turns,
      frame,
      blocks,
      { waiting: false, provider },
    );
    // Half a repaint, or a dialog: what was read before is still true.
    if (!layout.live || layout.promptHistory)
      return { lines, work: lines, texts: this.keep([], now, !layout.live), question, queued };
    const start = layout.nativeStart,
      ranges = layout.texts ?? [],
      rows = ranges.length ? this.reader.rows(frame, start) : [];
    let again = Infinity;
    const found: { row: number; text: ScreenText }[] = [];
    this.texts
      .update(
        ranges.map((text) => ({
          rows: rows.slice(text.start - start, text.end - start),
          whole: text.whole,
        })),
        {
          codex,
          columns: frame.columns,
          foreground: this.term.options.theme?.foreground || "#182235",
        },
        now,
      )
      .forEach(({ id, blocks, since, retry }, index) => {
        if (retry) again = Math.min(again, retry);
        const left = codex ? 0 : since + typesetMs - now;
        if (left > 0) again = Math.min(again, left);
        else if (blocks.length)
          found.push({
            row: ranges[index].start,
            text: { id, blocks, whole: ranges[index].whole, since, known: chat.keys },
          });
      });
    const byId = new Map(blocks.map((block) => [block.id, block.text]));
    for (let row = start; row < layout.chromeStart; row++) {
      const id = reservedRow.exec(frame.lines[row])?.[1],
        text = id && byId.get(id);
      if (!text || found.some((one) => one.text.id === this.answers.get(id)?.id)) continue;
      let own = this.answers.get(id);
      if (!own) this.answers.set(id, (own = { id: -1 - this.answers.size, since: now }));
      found.push({ row, text: { ...own, blocks: [text], whole: true, known: chat.keys } });
    }
    found.sort((a, b) => a.row - b.row);
    if (this.asked && found.length) this.asked.seen = now;
    // Rows above the newest work are in the chat already, as are the texts.
    const shown = (row: number) =>
      row < start ||
      reservedRow.test(frame.lines[row] ?? "") ||
      ranges.some((text) => row >= text.start && row < text.end);
    return {
      lines,
      work: lines.map((line, row) =>
        shown(frame.baseY + row) || (list && row >= list.start && row < list.end) ? "" : line,
      ),
      question,
      queued,
      texts: this.keep(
        found.map(({ text }) => text),
        now,
      ),
      ...(again < Infinity ? { again: Math.max(1, again) } : {}),
    };
  }

  private waiting(rows: string[][], columns: number, { keys }: SavedChat, now: number) {
    const texts = rows.map((message) =>
      message
        .reduce((text, row, at) => {
          // A full row can end inside a word.
          const full = columnsOf(message[at - 1]) + 4 >= columns - 1;
          return row === "…" ? `${text} …` : text + (full ? "" : " ") + row;
        })
        // An answer to a question, which is saved with these words.
        .replace(/^> /, "Re: "),
    );
    const before = [...this.queue];
    const current = texts.map((text) => {
      const at = before.findIndex((old) => old.question.text === text);
      return at < 0
        ? { question: { text, known: keys }, seen: now }
        : { ...before.splice(at, 1)[0], seen: now };
    });
    this.queue = [...before.filter(({ seen }) => now - seen < askedMs), ...current];
    return this.queue.length ? this.queue.map(({ question }) => question) : none;
  }

  /** The texts of this reading, after those that have just left the screen. */
  private keep(texts: ScreenText[], now: number, still = false) {
    const words = texts.map(({ blocks }) => textWords(blocks.join("\n\n")));
    this.held = [
      ...this.held.flatMap((old) =>
        (still || now - old.seen < heldMs) &&
        !texts.some(({ id }, at) => id === old.text.id || within(old.text, words[at]))
          ? [still ? { ...old, seen: now } : old]
          : [],
      ),
      ...texts.map((text) => {
        const old = this.held.find((one) => one.text.id === text.id)?.text;
        // What it was compared with first counts: the record of it is newer.
        return { text: { ...text, known: old?.known ?? text.known }, seen: now };
      }),
    ];
    return this.held.length ? this.held.map(({ text }) => text) : nothing;
  }

  dispose() {
    this.reader.dispose();
  }
}

export const sameQuestions = (a: readonly ScreenQuestion[], b: readonly ScreenQuestion[]) =>
  a.length === b.length && a.every((one, at) => one === b[at]);
export const sameTexts = (a: readonly ScreenText[], b: readonly ScreenText[]) =>
  a.length === b.length &&
  a.every(
    ({ id, blocks }, at) =>
      id === b[at].id &&
      blocks.length === b[at].blocks.length &&
      blocks.every((block, i) => block === b[at].blocks[i]),
  );

/** A finished text is saved within seconds, unless the CLI has dropped it. One
 * that gets no more pieces belongs to a CLI that was closed. */
const droppedMs = { done: 30_000, open: { working: 90_000, idle: 8000 } };
export const draftDropped = ({ done, at }: LiveDraft, working: boolean, now = Date.now()) =>
  now - at > (done ? droppedMs.done : droppedMs.open[working ? "working" : "idle"]);

const drafted = new WeakMap<LiveDraft, readonly string[]>();
function blocksOf(draft: LiveDraft) {
  let blocks = drafted.get(draft);
  if (!blocks) drafted.set(draft, (blocks = draftBlocks(draft)));
  return blocks;
}

/** A text that is being written is one of the last messages. */
const newest = 60;
/** The texts to show below the saved conversation, each of them once. `gone`:
 * drafts that are not needed any more. */
export function unsavedWriting(
  drafts: readonly LiveDraft[],
  origins: Map<string, DraftOrigin>,
  drawn: readonly ScreenText[],
  items: Item[],
  key: (item: Item) => string,
  working: boolean,
): { writing: Writing[]; gone: string[] } {
  const saved = items
      .slice(-newest)
      .flatMap((item) => (item.kind === "assistant" ? [{ id: key(item), text: item.text }] : [])),
    texts = drawn.filter(
      (one) => !saved.some(({ id, text }) => !one.known.has(id) && within(one, textWords(text))),
    );
  for (const draft of drafts)
    if (!origins.has(draft.id))
      origins.set(draft.id, {
        since: performance.now(),
        // One that is finished can have been saved before it came here.
        saved: new Set(draft.done ? [] : saved.map(({ id }) => id)),
      });
  for (const id of origins.keys()) if (!drafts.some((draft) => draft.id === id)) origins.delete(id);
  const places = draftPlaces(drafts, origins, saved, texts, ""),
    placed = new Set(places.values()),
    writing: Writing[] = texts
      .filter((one) => placed.has(one.id) || !drafts.some((draft) => within(one, wordsOf(draft))))
      .map(({ id, blocks }) => ({ id: `drawn:${id}`, blocks })),
    gone: string[] = [];
  for (const draft of drafts) {
    const place = places.get(draft.id),
      own = { id: `draft:${draft.id}`, blocks: blocksOf(draft) };
    if (place === "saved" || (typeof place !== "number" && draftDropped(draft, working)))
      gone.push(draft.id);
    else if (typeof place === "number")
      writing[writing.findIndex(({ id }) => id === `drawn:${place}`)] = own;
    else writing.push(own);
  }
  return { writing: writing.filter(({ blocks }) => blocks.length), gone };
}

const sameWords = (a: string, b: string) => {
  const [one, other] = [letters(a), letters(b)];
  return one ? alike(one.slice(0, 200), other.slice(0, 200)) : a.trim() === b.trim();
};
/** Whether the chat has the question by now: saved, or as sent from here. */
export const questionShown = (
  { text, known }: ScreenQuestion,
  items: Item[],
  key: (item: Item) => string,
  sent: readonly { text: string }[],
) =>
  sent.some((message) => sameWords(message.text, text)) ||
  items
    .slice(-newest)
    .some((item) => item.kind === "user" && !known.has(key(item)) && sameWords(item.text, text));

/** The saved messages that take the place of a text on display, by their keys:
 * a reader keeps their place in it. */
export function takenPlaces(
  writing: readonly Writing[],
  added: readonly { key: string; text: string }[],
): Map<string, string> {
  const left = [...writing],
    places = new Map<string, string>();
  for (const { key, text } of added) {
    const at = left.findIndex(({ blocks }) =>
      within({ id: 0, since: 0, whole: false, blocks }, textWords(text)),
    );
    if (at >= 0) places.set(key, left.splice(at, 1)[0].id);
  }
  return places;
}
