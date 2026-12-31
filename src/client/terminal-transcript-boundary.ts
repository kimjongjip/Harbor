import { answerKey, stoppedTurn, type ConversationTurn } from "./conversation-turns";
import type { RichTerminalBlock } from "../shared/rich-terminal";
import { promptOnScreen, typedPrompt, userMessageView } from "./user-origin";
import { transcriptEntries } from "./transcript-steps";
import { questionText } from "./terminal-live-text";
import type { AgentProvider } from "../shared/agent-provider";
import {
  belowQuestion,
  waitingNote,
  liveTail,
  questionEnd,
  type LiveQuestion,
  type LiveTail,
  type LiveTextRange,
  type LiveTool,
  type RowMark,
  type ShownText,
} from "./terminal-live-tail";
import {
  promptHistoryStart,
  claudeActivityStart,
  agyComposerStart,
  foregroundTask,
  nativeChrome,
  nativeChoiceDialog,
  type NativeChromeFrame,
} from "./terminal-native-chrome";

export interface TranscriptFrame extends NativeChromeFrame {
  lines: string[];
  cursorRow: number;
  baseY: number;
  end: number;
  marks?: readonly (RowMark | undefined)[];
}

const comparable = (text: string) =>
  text.replace(/[*`#_]/g, "").replace(/\s+/g, "");
const promptPrefix = /^\s*[›❯»>]\s?/;
/** The rule above a composer, or its prompt. */
const composerEdge = /^\s*[─━]{12,}|^[─━]{2,} \S.* [─━]+\s*$|^\s{0,2}[❯›»>](?:\s|$)/;
const markdownListPrefix = /^ {0,3}(?:[-+*]|\d{1,9}[.)])[ \t]+/;
const nativeListPrefix = /^\s*(?:[-+*•·]|\d{1,9}[.)])[ \t]+/;
/** What a turn's saved records put on the CLI's screen, in order. */
interface TurnOutline {
  shown: ShownText[];
  /** Saved calls; a Claude call counts from the moment it starts. */
  calls: number;
  /** Those without a result. One before a text has ended: its result has only
   * not been read yet. */
  pending: number;
}
const outlines = new WeakMap<ConversationTurn["items"], TurnOutline>();
function turnOutline(items: ConversationTurn["items"]): TurnOutline {
  const cached = outlines.get(items);
  if (cached) return cached;
  const shown: ShownText[] = [];
  let calls = 0,
    pending = 0;
  for (const entry of transcriptEntries(items)) {
    if (entry.kind === "step" || entry.kind === "item") {
      calls++;
      if (entry.kind === "step" ? !entry.result : entry.item.status === "inProgress") pending++;
      continue;
    }
    if (entry.kind === "talk") {
      // A call like any other on the CLI's screen, and its result.
      if (entry.item.way === "to") calls++;
      if (entry.item.status === "started") pending++;
      continue;
    }
    const { id, kind, dialog } = entry.item;
    if (dialog) continue;
    if (kind === "assistant") pending = 0;
    // The CLI repeats a command as it was typed, like any other prompt, and
    // what another session said as Harbor entered it.
    const view = entry.kind === "system" ? userMessageView(entry.item) : undefined,
      text = !view ? entry.item.text : view.origin === "command" ? view.text : view.head ? `${view.head}\n\n${view.text}` : "";
    if (text.trim())
      shown.push({
        kind: kind === "user" ? "question" : "text",
        id,
        text,
        callsAfter: calls,
      });
  }
  for (const item of shown) item.callsAfter = calls - item.callsAfter;
  const outline = { shown, calls, pending };
  outlines.set(items, outline);
  return outline;
}

/** Rows above the live area worth comparing with the running turn. */
const tailRows = 200;
function runningTail(
  turns: ConversationTurn[],
  frame: TranscriptFrame,
  blocks: RichTerminalBlock[],
  limit: number,
  state: { provider?: string; toolOnDisplay?: boolean },
  toolBelow: boolean,
) {
  const { shown, calls, pending } = turnOutline(turns.at(-1)!.items);
  let index = turns.length - 2;
  while (index >= 0 && !turns[index].complete) index--;
  const previous = turns[index];
  return liveTail({
    lines: frame.lines,
    marks: frame.marks,
    floor: Math.max(0, limit - tailRows),
    limit,
    codex: state.provider === "codex",
    shown,
    calls,
    pending,
    previous: previous?.items
      .filter((item) => previous.finalIds.has(item.id))
      .at(-1)?.text,
    answers: new Map(
      blocks.map((block) => [
        block.id,
        { messageId: block.requestId, text: block.text },
      ]),
    ),
    toolOnDisplay: !!state.toolOnDisplay,
    toolBelow,
    dialog:
      state.provider === "claude" &&
      /^\s*[─━]{12,}\s*$/.test(frame.lines[limit] ?? "") &&
      !/^\s{0,2}[❯!](?:\s|$)/.test(frame.lines[limit + 1] ?? ""),
  });
}

/** Messages that wait below the last answer, while Claude sums up the
 * conversation or a hook runs. */
function waitingQuestions(frame: TranscriptFrame, floor: number, limit: number) {
  return liveTail({
    lines: frame.lines,
    marks: frame.marks,
    floor,
    limit,
    codex: false,
    shown: [],
    calls: 0,
    answers: new Map(),
    toolOnDisplay: false,
    toolBelow: false,
    // A command above them can be what runs.
  }).questions.filter(({ start, waiting, hint }) => waiting && (hint || !/^\s*❯\s+[/!]/.test(frame.lines[start])));
}

/** Comparison only: terminal Markdown renders link labels, not their targets.
 * Keep code spans/fences literal and leave ambiguous syntax unchanged. The
 * original text remains another candidate; this never changes the saved data.
 */
export function visibleMarkdownText(text: string): string {
  let result = "",
    at = 0;
  while (at < text.length) {
    if (at === 0 || text[at - 1] === "\n") {
      // Indented code also prints Markdown punctuation literally. Some list
      // continuations share this indentation; keeping those literal is the
      // conservative choice when the native rendering is ambiguous.
      if (/^(?: {4}|\t)/.test(text.slice(at))) {
        const end = text.indexOf("\n", at);
        const next = end < 0 ? text.length : end + 1;
        result += text.slice(at, next);
        at = next;
        continue;
      }
      const fence = /^( {0,3})(`{3,}|~{3,})[^\n]*(?:\n|$)/.exec(text.slice(at));
      if (fence) {
        const marker = fence[2],
          start = at + fence[0].length;
        const close = new RegExp(
          `^ {0,3}${marker[0]}{${marker.length},}[ \\t]*\\r?$`,
          "gm",
        );
        close.lastIndex = start;
        const end = close.exec(text);
        const next = end ? end.index + end[0].length : text.length;
        result += text.slice(at, next);
        at = next;
        continue;
      }
      // Terminal Markdown can use •/· instead of -/*, or a different numbered
      // list marker. Only the syntactic line prefix is normalized, never body
      // hyphens/numbers or the protected code above.
      const list = markdownListPrefix.exec(text.slice(at));
      if (list) at += list[0].length;
    }
    if (text[at] === "\\") {
      result += text.slice(at, at + 2);
      at += 2;
      continue;
    }
    if (text[at] === "`") {
      const marker = /^`+/.exec(text.slice(at))![0];
      const close = /`+/g;
      close.lastIndex = at + marker.length;
      let end: RegExpExecArray | null;
      do {
        end = close.exec(text);
      } while (end && end[0].length !== marker.length);
      const next = end ? end.index + marker.length : at + marker.length;
      result += text.slice(at, next);
      at = next;
      continue;
    }
    const labelStart = text[at] === "!" && text[at + 1] === "[" ? at + 1 : at;
    if (text[labelStart] === "[") {
      let cursor = labelStart + 1,
        depth = 1;
      for (; cursor < text.length && depth; cursor++) {
        if (text[cursor] === "\\") cursor++;
        else if (text[cursor] === "[") depth++;
        else if (text[cursor] === "]") depth--;
      }
      const labelEnd = cursor - 1;
      if (!depth && text[cursor] === "(") {
        const destinationStart = ++cursor;
        depth = 1;
        for (; cursor < text.length && depth; cursor++) {
          if (text[cursor] === "\\") cursor++;
          else if (text[cursor] === "(") depth++;
          else if (text[cursor] === ")") depth--;
        }
        const destination = text.slice(destinationStart, cursor - 1).trim();
        // Destinations with whitespace are accepted only with an optional title
        // or angle brackets. A malformed/unclosed link must remain literal.
        if (
          !depth &&
          labelEnd > labelStart + 1 &&
          /^(?:<[^<>\r\n]*>|[^\s]+)?(?:\s+(?:"[^"\r\n]*"|'[^'\r\n]*'))?$/.test(
            destination,
          )
        ) {
          result += text.slice(labelStart + 1, labelEnd);
          at = cursor;
          continue;
        }
      }
      // Do not repeatedly rescan long unmatched/nested brackets. Keeping the
      // whole ambiguous region literal is safer than finding a guessed anchor.
      result += text.slice(at, cursor);
      at = cursor;
      continue;
    }
    result += text[at++];
  }
  return result;
}

const answerSuffixCache = new WeakMap<
  ConversationTurn["items"][number],
  { text: string; suffixes: { text: string; prose: boolean }[] }
>();
function answerSuffixes(message: ConversationTurn["items"][number]) {
  const cached = answerSuffixCache.get(message);
  if (cached?.text === message.text) return cached.suffixes;
  const raw = comparable(message.text).slice(-180);
  const suffixes = [{ text: raw, prose: false }];
  // Avoid rescanning saved Markdown per echoed key. Extremely large or odd
  // records keep the conservative original-text matching path.
  if (
    message.text.length <= 512 * 1024 &&
    (message.text.includes("](") ||
      /(?:^|\n) {0,3}(?:[-+*]|\d{1,9}[.)])[ \t]+/.test(message.text))
  ) {
    const visible = comparable(visibleMarkdownText(message.text)).slice(-180);
    if (visible !== raw) suffixes.push({ text: visible, prose: true });
  }
  const result = suffixes.filter((value) => value.text.length >= 12);
  answerSuffixCache.set(message, { text: message.text, suffixes: result });
  return result;
}

/** Normalize each inspected row at most once across candidate questions/answers. */
function frameLookup(lines: string[]) {
  const normalized: ({ raw: string; prose: string } | undefined)[] = [];
  const values = (row: number) => {
    if (normalized[row]) return normalized[row]!;
    const text = lines[row];
    return (normalized[row] = {
      raw: comparable(text),
      prose: comparable(text.replace(nativeListPrefix, "")),
    });
  };
  const prompts: number[] = [];
  for (let row = 0; row < lines.length; row++)
    if (promptPrefix.test(lines[row])) prompts.push(row);
  return {
    lines,
    prompts,
    normalized: (row: number) => values(row).raw,
    normalizedProse: (row: number) => values(row).prose,
  };
}
type FrameLookup = ReturnType<typeof frameLookup>;

function questionRow(lookup: FrameLookup, text: string): number {
  const { lines, prompts, normalized } = lookup;
  const wanted = comparable(text).slice(0, 180);
  if (!wanted) return -1;
  for (let index = prompts.length - 1; index >= 0; index--) {
    const row = prompts[index],
      nextPrompt = prompts[index + 1] ?? lines.length;
    let value = "";
    for (let at = row; at < Math.min(nextPrompt, row + 32); at++) {
      value +=
        at === row
          ? comparable(lines[at].replace(promptPrefix, ""))
          : normalized(at);
      if (value.startsWith(wanted)) return row;
      if (value.length >= wanted.length) break;
    }
  }
  return -1;
}

function answerEnd(
  lookup: FrameLookup,
  message: ConversationTurn["items"][number],
  blocks: RichTerminalBlock[],
): number {
  const { lines, normalized, normalizedProse } = lookup;
  const text = message.text;
  // Two messages can say the same: the rows belong to the one with this id.
  // It gets new rows, with a new number, after every resize.
  const own = blocks.filter((item) => answerKey(item.requestId) === answerKey(message.id)),
    reserved = own.length ? own : blocks.filter((item) => item.text === text);
  if (reserved.length) {
    for (let row = lines.length - 1; row >= 0; row--)
      if (
        lines[row].includes("~HBR:") &&
        reserved.some(
          (block) =>
            lines[row].includes(`~HBR:${block.id}:`) ||
            (block.marker && lines[row].includes(block.marker)),
        )
      )
        return row + 1;
  }
  const wanted = answerSuffixes(message);
  if (!wanted.length) return -1;
  const maxLength = Math.max(...wanted.map((value) => value.text.length));
  for (let end = lines.length; end > Math.max(0, lines.length - 1000); end--) {
    let value = "",
      prose = "";
    for (let row = end - 1; row >= Math.max(0, end - 32); row--) {
      value = normalized(row) + value;
      prose = normalizedProse(row) + prose;
      if (
        wanted.some((suffix) =>
          (suffix.prose ? prose : value).endsWith(suffix.text),
        )
      )
        return end;
      if (value.length > maxLength * 2) break;
    }
  }
  return -1;
}

/** One document: persisted earlier turns followed by the unchanged live CLI tail.
 * Matching affects presentation only; it never decides native completion or sends input.
 * Completion comes from verified turns, never the possibly stale activity status.
 */
export function transcriptBoundary(
  turns: ConversationTurn[],
  frame: TranscriptFrame,
  blocks: RichTerminalBlock[],
  _working: boolean,
): { historyCount: number; nativeStart: number } {
  const last = turns.at(-1);
  if (!last) return { historyCount: 0, nativeStart: 0 };
  const lookup = frameLookup(frame.lines);
  // Slash commands, notices and channel deliveries never appear as a typed prompt row.
  const question = last.items.find((item) => typedPrompt(item) && !item.dialog);
  const start = question ? questionRow(lookup, question.text) : -1;
  const completedEnd = (turn: ConversationTurn) => {
    if (!turn.complete) return -1;
    const assistant = [...turn.items]
      .reverse()
      .find((item) => item.kind === "assistant" && turn.finalIds.has(item.id));
    return assistant ? answerEnd(lookup, assistant, blocks) : -1;
  };
  const end = completedEnd(last);
  // Only a verified final answer can replace a whole turn. Idle/working status
  // and a visible composer are not evidence of completion: hooks and history
  // can lag each other, and an approval also leaves the CLI waiting for input.
  if (end >= 0 && (start < 0 || end > start))
    return { historyCount: turns.length, nativeStart: end };
  // A repeated prompt may belong to new, unsaved work while the saved latest
  // answer belongs to its previous occurrence. Do not crop either occurrence.
  if (end >= 0 && start >= end)
    return { historyCount: turns.length - 1, nativeStart: 0 };
  if (start >= 0) return { historyCount: turns.length - 1, nativeStart: start };
  // History may already contain a new prompt while its screen is still catching
  // up. Anchor only to a positively matched earlier completed answer; all work
  // after it remains native and the partial latest saved rows stay out of view.
  if (!last.complete) {
    let index = turns.length - 2;
    while (index >= 0 && !turns[index].complete) index--;
    // Only the nearest verified turn can anchor this transition. Searching all
    // loaded answers on every echoed key scales with the entire history and is
    // unnecessary: if this recent anchor is absent, preserve the native screen.
    const previousEnd = index >= 0 ? completedEnd(turns[index]) : -1;
    if (previousEnd >= 0)
      return { historyCount: index + 1, nativeStart: previousEnd };
  }
  // No reliable overlap: keep the native screen intact rather than guessing away
  // an approval prompt or unsaved output. A completed last saved turn may simply
  // precede entirely new work not recorded yet; it can stay above the native CLI.
  // Unknown/incomplete latest turns must never leak their partial tool rows here.
  return {
    historyCount: turns.length - (last.complete ? 0 : 1),
    nativeStart: 0,
  };
}

export interface LiveTranscriptLayout {
  promptHistory?: boolean;
  historyCount: number;
  /** First native row shown. */
  nativeStart: number;
  /** First row of the CLI's composer/spinner/dialog. Rows in between are
   * newer than the saved transcript (streaming text, a running step). */
  chromeStart: number;
  /** Rows in between that the transcript shows as well. */
  hidden?: ReadonlySet<number>;
  /** Rows in between that are a text the transcript does not have yet. */
  texts?: LiveTextRange[];
  /** Rows in between that are a tool the transcript does not show. */
  tools?: LiveTool[];
  /** Rows in between that are a message of the user it does not have yet. */
  questions?: LiveQuestion[];
  /** What the newest rows follow, to know a tool that is off the screen for a
   * moment from one that is over. */
  place?: LiveTail["place"];
  /** The native rows show the running tool: its saved call would repeat it. */
  running?: boolean;
  /** False when the live area is unknown: the legacy whole-screen tail. */
  live: boolean;
}

/** The CLI's own area below its transcript; none when it cannot be told. */
function liveArea(frame: TranscriptFrame, provider?: AgentProvider) {
  let chrome = nativeChrome(frame.lines, frame.end, frame);
  if (provider === "antigravity") {
    const start = agyComposerStart(frame.lines, frame.end, frame);
    if (start !== undefined) chrome = { start, framed: true };
  }
  if (provider === "claude") {
    const activity = claudeActivityStart(frame.lines, frame.end, frame.baseY, frame.marks);
    if (activity !== undefined) {
      chrome = {
        start: Math.min(activity, chrome?.start ?? activity),
        framed: chrome?.framed ?? false,
      };
    }
  }
  // A hook's waiting state includes idle composers, tool waits and approvals.
  // Keep the question above actual choices, but do not use the hook as a
  // display-mode switch (it can lag the native terminal by several seconds).
  return !chrome ||
    (!chrome.framed &&
      nativeChoiceDialog(frame.lines, frame.end, chrome.start, frame))
    ? undefined
    : chrome;
}

let answerFound:
  | { turn: ConversationTurn; frame: TranscriptFrame; limit: number; blocks: RichTerminalBlock[]; end: number }
  | undefined;
/** The final answer of a finished turn, and the row after it on the screen.
 * Both a new question and the layout of the same frame ask for it. */
function finalAnswerEnd(
  turn: ConversationTurn,
  frame: TranscriptFrame,
  limit: number,
  blocks: RichTerminalBlock[],
) {
  const known = answerFound;
  if (known && known.turn === turn && known.frame === frame && known.limit === limit && known.blocks === blocks)
    return known.end;
  const end = findFinalAnswer(turn, frame, limit, blocks);
  answerFound = { turn, frame, limit, blocks, end };
  return end;
}

function findFinalAnswer(
  turn: ConversationTurn,
  frame: TranscriptFrame,
  limit: number,
  blocks: RichTerminalBlock[],
) {
  const answer = [...turn.items]
    .reverse()
    .find((item) => item.kind === "assistant" && turn.finalIds.has(item.id));
  if (!answer) return -1;
  const end = answerEnd(frameLookup(frame.lines.slice(0, limit)), answer, blocks),
    whole = comparable(answer.text);
  if (end >= 0 || whole.length >= 12) return end;
  // Too short to be found by its end alone, but all of it is on one row.
  for (let row = limit - 1; row >= Math.max(0, limit - tailRows); row--)
    if (/^\s{0,2}[●⏺•]\s/.test(frame.lines[row]) && comparable(frame.lines[row].slice(2)) === whole)
      return row + 1;
  return -1;
}

/** The row after the CLI's note that the user stopped the turn. */
function stopNotice(lines: readonly string[], limit: number) {
  for (let row = limit - 1; row >= Math.max(0, limit - tailRows); row--)
    if (/^\s{0,6}(?:[⎿└∷]\s*)?(?:Interrupted|■ Conversation interrupted)\b/.test(lines[row])) return row + 1;
  return -1;
}

const unspaced = (text: string) => text.replace(/\s+/g, "");

/** A question the CLI has taken and no saved turn has yet. The CLI repeats it
 * on its screen at once; its record can follow many seconds later. */
export function unsavedQuestion(
  turns: ConversationTurn[],
  frame: TranscriptFrame,
  blocks: RichTerminalBlock[],
  state: {
    provider?: AgentProvider;
    columns: number;
    /** The one already found. */
    known?: string;
  },
): string | undefined {
  const codex = state.provider === "codex",
    // A command such as /model is a turn of its own that never ends.
    last = [...turns]
      .reverse()
      .find((turn) => turn.items.some((item) => item.kind !== "user" || promptOnScreen(item) !== undefined));
  const stopped = stoppedTurn(last);
  if ((!codex && state.provider !== "claude") || (last && !last.complete && !stopped)) return;
  const limit = liveArea(frame, state.provider)?.start;
  if (limit === undefined) return;
  const answered = stopped
    ? stopNotice(frame.lines, limit)
    : last
      ? finalAnswerEnd(last, frame, limit, blocks)
      : 0;
  // Unless it stands below the last answer it can be an earlier question.
  if (answered < 0) return;
  const questions: string[] = [],
    queued: string[] = [];
  // What waits below the last answer has begun no turn yet.
  let waits = false;
  for (let row = limit - 1; row >= Math.max(answered, limit - tailRows); row--) {
    const line = frame.lines[row],
      end = questionEnd(frame.lines, row, limit, frame.marks);
    if (waitingNote(line)) waits = true;
    else if (line.trim() && !frame.marks?.[row]?.filled && !belowQuestion(line)) waits = false;
    if (end === undefined) continue;
    const text = questionText(frame.lines.slice(row, end), { codex, columns: state.columns });
    // A command does not always start a turn.
    if (text && !/^[/!#]/.test(text)) (waits ? queued : questions).push(text);
  }
  const seen = (known: string) => [...questions, ...queued].some((text) => unspaced(text) === unspaced(known));
  // A Codex turn that still runs is read as interrupted as well. Then the
  // notice belongs to an earlier turn, and this one's question is below it.
  if (
    stopped &&
    last!.items.some((item) => {
      const text = promptOnScreen(item);
      return text !== undefined && seen(text);
    })
  )
    return;
  if (state.known && seen(state.known)) return state.known;
  const [text] = questions;
  // Without any record, earlier questions on the screen would be lost. And
  // Codex pins the first line of a question that has scrolled away: a part.
  return !text || (!last && questions.length > 1) || (codex && text.endsWith("…")) ? undefined : text;
}

/**
 * Fullscreen CLIs keep only one repainted screen in the emulator. Every saved
 * turn — including the one still running — renders from history; the native
 * flow keeps just what history cannot show yet plus the interactive area.
 */
export function liveTranscriptLayout(
  turns: ConversationTurn[],
  frame: TranscriptFrame,
  blocks: RichTerminalBlock[],
  state: {
    waiting: boolean;
    pendingHistory?: boolean;
    provider?: AgentProvider;
    navigatingHistory?: boolean;
    /** The transcript shows the running tool, so the native rows need not. */
    toolOnDisplay?: boolean;
  },
): LiveTranscriptLayout {
  const historyInput = promptHistoryStart(
    frame.lines,
    frame.end,
    frame,
    !!state.navigatingHistory,
  );
  if (historyInput !== undefined) {
    // Also recover the activity still on the screen if the reader first
    // opens while the CLI is already browsing history.
    const activity =
      state.provider === "claude"
        ? claudeActivityStart(frame.lines, historyInput, frame.baseY)
        : undefined;
    return {
      historyCount: turns.length,
      nativeStart: activity ?? historyInput,
      chromeStart: historyInput,
      live: true,
      promptHistory: true,
    };
  }
  const chrome = liveArea(frame, state.provider);
  if (!chrome) {
    const legacy = transcriptBoundary(turns, frame, blocks, false);
    return { ...legacy, chromeStart: frame.end, live: false };
  }
  const limit = chrome.start;
  const last = turns.at(-1);
  if (!last)
    return {
      historyCount: 0,
      nativeStart: state.pendingHistory ? limit : 0,
      chromeStart: limit,
      live: true,
    };
  if (last.complete) {
    // Anything after the saved final answer is newer than history (a prompt
    // just submitted); an unmatched screen only repeats saved turns.
    const end = finalAnswerEnd(last, frame, limit, blocks),
      start =
        end >= 0
          ? skipBlankRows(frame.lines, Math.min(end, limit), limit)
          : limit,
      hidden = spareRows(frame, start, limit),
      questions = state.provider === "claude" ? waitingQuestions(frame, start, limit) : [];
    return {
      historyCount: turns.length,
      nativeStart: start,
      chromeStart: limit,
      live: true,
      ...(hidden.size ? { hidden } : {}),
      ...(questions.length ? { questions } : {}),
    };
  }
  // The saved part of the running turn is drawn above. Of the CLI's screen
  // only what is newer than that belongs below it.
  // A command that can go on in the background belongs to it as any other.
  const task =
    state.provider === "claude"
      ? foregroundTask(frame.lines, frame.end - 1, frame.baseY)
      : undefined;
  let split = limit;
  if (task?.start === limit) {
    split = task.end;
    // Messages that wait stand below the task; the status is below them.
    while (split < frame.end) {
      const line = frame.lines[split] ?? "";
      const end = !line.trim() || belowQuestion(line)
        ? split + 1
        : frame.marks?.[split]?.filled
          ? (questionEnd(frame.lines, split, frame.end, frame.marks) ?? split + 1)
          : undefined;
      if (end === undefined) break;
      split = end;
    }
  }
  const tail = runningTail(turns, frame, blocks, split, state, !!task && split === limit),
    hidden = new Set([...tail.hidden, ...spareRows(frame, tail.start, split)]);
  return {
    historyCount: turns.length,
    nativeStart: tail.start,
    chromeStart: split,
    live: true,
    ...(hidden.size ? { hidden } : {}),
    ...(tail.texts.length ? { texts: tail.texts } : {}),
    ...(tail.tools.length ? { tools: tail.tools } : {}),
    ...(tail.questions.length ? { questions: tail.questions } : {}),
    ...(tail.runningTool ? { running: true } : {}),
    ...(tail.place ? { place: tail.place } : {}),
  };
}

/** A CLI keeps its composer at the bottom of a screen it has not filled yet.
 * Below the transcript one empty row separates as well as twenty, and the
 * composer stays where it was while the turn ran. */
function spareRows({ lines, marks, end }: TranscriptFrame, start: number, limit: number) {
  const hidden = new Set<number>(),
    filled = (row: number) => !!marks?.[row]?.filled;
  let edge = limit;
  while (edge < end && !filled(edge) && !composerEdge.test(lines[edge])) edge++;
  // Codex draws an empty row of the composer's colour above its prompt.
  while (edge > start && filled(edge - 1) && !lines[edge - 1].trim()) edge--;
  for (let row = start; row < edge; row++) {
    const first = row;
    while (row < edge && !lines[row].trim() && !filled(row)) row++;
    // Two of them can also belong to a command's output.
    if (row === edge || row - first > 2 || first >= limit)
      for (let spare = first; spare < row - 1; spare++) hidden.add(spare);
  }
  return hidden;
}

/** Separator rows before newer native output carry nothing to show. */
function skipBlankRows(lines: string[], start: number, limit: number) {
  while (start < limit && !lines[start]?.trim()) start++;
  return start;
}
