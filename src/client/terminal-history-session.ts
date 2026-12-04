import type { Terminal } from "@xterm/xterm";
import type { HistoryDetail, HistoryPage, HistoryThread } from "../shared/history";
import type { MessageItem } from "../shared/types";
import { codexWorkingFooter } from "../shared/codex-working-footer";
import { nativeFlowFrame } from "./terminal-native-flow";
import { visibleMarkdownText } from "./terminal-transcript-boundary";
import { codexFooterRow, nativeChrome } from "./terminal-native-chrome";

// A Codex terminal whose launch never reached Harbor (a shared daemon, a shell
// from an older Harbor, --remote) has no conversation ID. This module finds it
// from what the screen shows: the footer title narrows the saved conversations,
// and the recent messages on the screen pick the one that is open. It decides
// what the default view reads, never where input goes.

const clippedEnd = /(?:…|\.\.\.)$/;
const titlePrefix = (title: string) => title.replace(clippedEnd, "").trimEnd();

const statusModel = String.raw`^ {2,}(?:gpt-[\w.-]+|o\d[\w.-]*|codex[\w.-]*)(?: [\w-]+)? · `;
const titledStatus = new RegExp(statusModel + String.raw`[^\r\n]+? · (.+)$`, "i");
const untitledStatus = new RegExp(statusModel + String.raw`[^·\r\n]+$`, "i");
// Codex 0.17x ends the line with the active agent, "Main [default]";
// without a title the agent alone follows the folder.
const agentLabel = /^[^·[\]]{1,40} \[[\w .-]{1,40}\]$/;
// What Codex shows below its status line: the shortcuts or queue hint, the
// goal state and the warning counter, each alone or together.
const goalState = String.raw`(?:Pursuing goal|Goal(?: [a-z]+){1,3})\s*\([^()]*\)`;
const warnings = String.raw`⚠\s+\d+\s+warnings?(?:\s*[·•]\s*f\d+\s+to view)?`;
const hintOnly = new RegExp(
  String.raw`^ {2,}(?:${goalState})?\s*(?:[·•]\s*)?(?:${warnings})?\s*$`,
  "i",
);
const footerHint = (line: string) =>
  !line.trim() ||
  codexFooterRow.test(line.trimEnd()) ||
  hintOnly.test(line.trimEnd());

/** The title on Codex's status line `model · folder · title`; "" for a status
 * line without one; undefined when the row is not a status line. */
function statusTitle(line: string): string | undefined {
  const status = titledStatus.exec(line);
  if (!status) return untitledStatus.test(line) ? "" : undefined;
  const title = status[1]
    .trim()
    .replace(/ · [^·[\]]{1,40} \[[\w .-]{1,40}\]$/, "");
  return agentLabel.test(title) ? "" : title;
}

/**
 * Reads only Codex's live footer, never the transcript, a prompt or a shell.
 * undefined: not a full-screen CLI taking input; null: no status line (an
 * overlay, or a draft while a turn runs shows the queue hint instead); "": a
 * status line without a title; otherwise the title. Codex hides the shortcuts
 * hint while the composer holds a draft, so the status line counts wherever it
 * is in the last rows, as long as only footer hints follow it.
 */
export function codexFooterTitle(term: Terminal): string | null | undefined {
  const buffer = term.buffer.active;
  if (buffer.type !== "alternate" || !term.modes.bracketedPasteMode) return;
  const line = (row: number) => buffer.getLine(row)?.translateToString(true) || "";
  const bottom = buffer.baseY + term.rows - 1;
  for (let row = bottom; row >= buffer.baseY + Math.max(0, term.rows - 6); row--) {
    const text = line(row);
    const title = statusTitle(text);
    if (title === undefined) {
      if (!footerHint(text)) return null;
      continue;
    }
    if (
      title.length > 180 ||
      /[\x00-\x1f\x7f]/.test(title) ||
      // A clipped title must keep enough of its start to search for.
      (clippedEnd.test(title) && titlePrefix(title).replace(/\s/g, "").length < 12)
    )
      return "";
    return title;
  }
  return null;
}

/** Codex is running a turn ("• Working (1m 51s • esc to interrupt)"). */
export const codexWorking = (term: Terminal) =>
  term.buffer.active.type === "alternate" &&
  codexWorkingFooter(term.buffer.active, term.rows);

/** Letters and digits only: the terminal and the saved Markdown differ in
 * wrapping, bullets, table rules, emphasis and punctuation, not in words. */
const letters = (text: string) =>
  text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** The transcript part of the screen, without the composer and footer: a
 * draft is never evidence. undefined when the screen is not a Codex one. */
export function codexScreenText(term: Terminal): string | undefined {
  const frame = nativeFlowFrame(term);
  if (frame.bufferType !== "alternate" || !frame.bracketedPasteMode) return;
  const chrome = nativeChrome(frame.lines, frame.end, frame);
  if (!chrome || chrome.framed) return;
  return letters(frame.lines.slice(Math.max(0, frame.baseY), chrome.start).join("\n"));
}

/** How Codex prints a saved message: Markdown answers without link targets
 * or fence lines, prompts as typed. */
function shown(item: MessageItem) {
  if (item.kind !== "assistant") return letters(item.text);
  return letters(
    visibleMarkdownText(item.text).replace(/^ {0,3}(?:`{3,}|~{3,}).*$/gm, ""),
  );
}

const probeLength = 40,
  shortest = 24,
  // The screen shows only the end of a conversation.
  recent = 24,
  fresh = 6;

interface Evidence {
  /** Each recent message in its printed form, newest last. */
  messages: string[];
  corpus: string;
}
function evidence(detail: HistoryDetail): Evidence {
  const messages = detail.items
    .filter((item) => item.kind === "user" || item.kind === "assistant")
    .slice(-recent)
    .map(shown);
  return { messages, corpus: messages.join("") };
}
/** Windows of one message to look for: its start, its end and a few in
 * between, since only part of a long answer may be on the screen. */
function probes(message: string) {
  if (message.length < shortest) return [];
  if (message.length <= probeLength) return [message];
  const count = Math.min(6, Math.ceil(message.length / probeLength));
  const step = (message.length - probeLength) / (count - 1);
  return [
    ...new Set(
      Array.from({ length: count }, (_, n) =>
        message.slice(Math.round(n * step), Math.round(n * step) + probeLength),
      ),
    ),
  ];
}

/**
 * Whether the screen shows this conversation: some of its recent messages,
 * one of them among its last few, at least `probeLength` letters in all, and
 * none of it found in the other candidates. A fork that still ends where its
 * source does cannot be told apart and matches neither.
 */
function shows(screen: string, mine: Evidence, others: Evidence[]) {
  let matched = 0,
    newest = -1;
  mine.messages.forEach((message, index) => {
    for (const probe of probes(message)) {
      if (!screen.includes(probe)) continue;
      if (others.some((other) => other.corpus.includes(probe))) continue;
      matched += probe.length;
      newest = index;
    }
  });
  return matched >= probeLength && newest >= mine.messages.length - fresh;
}

/** Codex names a new thread after the start of its first message, so several
 * conversations opened with the same text share one footer title. Only the
 * most recently updated are compared. */
const maxCandidates = 6;
const sessionId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

type Read = <T>(path: string) => Promise<T>;

async function candidates(
  hostId: string,
  title: string,
  cwd: string | undefined,
  read: Read,
): Promise<HistoryThread[] | undefined> {
  const path = `/hosts/${encodeURIComponent(hostId)}/history`;
  const clipped = clippedEnd.test(title);
  const prefix = clipped ? titlePrefix(title) : title;
  let threads: HistoryThread[];
  if (prefix) {
    const page = await read<HistoryPage>(
      `${path}?${new URLSearchParams({ provider: "codex", search: prefix })}`,
    );
    // More same-titled conversations than one page cannot be compared.
    if (page.nextCursor || !Array.isArray(page.data)) return;
    threads = page.data.filter((thread) =>
      clipped ? thread.title.startsWith(prefix) : thread.title === title,
    );
  } else {
    // No title on the footer: the recently updated conversations, in the
    // terminal's folder when it has some.
    const page = await read<HistoryPage>(
      `${path}?${new URLSearchParams({ provider: "codex" })}`,
    );
    if (!Array.isArray(page.data)) return;
    const here = page.data.filter((thread) => cwd && thread.cwd === cwd);
    threads = here.length ? here : page.data;
  }
  threads = [...threads]
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .slice(0, maxCandidates);
  if (
    !threads.length ||
    threads.some(
      (thread) =>
        thread.hostId !== hostId ||
        (thread.provider && thread.provider !== "codex") ||
        !sessionId.test(thread.id),
    )
  )
    return;
  return threads;
}

async function detail(
  hostId: string,
  thread: Pick<HistoryThread, "id" | "title">,
  read: Read,
  title?: string,
) {
  const value = await read<HistoryDetail>(
    `/hosts/${encodeURIComponent(hostId)}/history/${encodeURIComponent(thread.id)}?provider=codex`,
  );
  if (
    value.thread?.id !== thread.id ||
    value.thread.hostId !== hostId ||
    (title !== undefined && value.thread.title !== thread.title) ||
    (value.thread.provider && value.thread.provider !== "codex") ||
    !Array.isArray(value.items)
  )
    return;
  return value;
}

/**
 * Finds the conversation open in a Codex terminal. `title` is the footer's
 * ("" without one). Resolves undefined when it is not certain: no candidate
 * on the screen, two that cannot be told apart, or a footer that changed
 * while the history was read.
 */
export async function recoverTerminalHistorySession(
  term: Terminal,
  hostId: string,
  title: string,
  read: Read,
  cwd?: string,
): Promise<string | undefined> {
  // Not enough on the screen to tell conversations apart: read nothing.
  const before = codexScreenText(term);
  if (!before || before.length < probeLength) return;
  const threads = await candidates(hostId, title, cwd, read);
  if (!threads) return;
  const checked: { id: string; evidence: Evidence }[] = [];
  for (const thread of threads) {
    if (codexFooterTitle(term) !== title) return;
    const value = await detail(hostId, thread, read, title || undefined);
    if (!value) return;
    checked.push({ id: thread.id, evidence: evidence(value) });
  }
  if (codexFooterTitle(term) !== title) return;
  const screen = codexScreenText(term);
  if (!screen) return;
  const found = checked.filter((candidate) =>
    shows(
      screen,
      candidate.evidence,
      checked.filter((other) => other !== candidate).map((other) => other.evidence),
    ),
  );
  return found.length === 1 ? found[0].id : undefined;
}

/**
 * Whether the screen still shows a conversation found earlier, checked when a
 * turn ends: true when its recent messages are there, false when the screen
 * holds plenty of other text (the CLI moved to another conversation without
 * the footer saying so), undefined when it cannot tell.
 */
export async function verifyTerminalHistorySession(
  term: Terminal,
  hostId: string,
  id: string,
  read: Read,
): Promise<boolean | undefined> {
  const value = await detail(hostId, { id, title: "" }, read);
  if (!value) return;
  const screen = codexScreenText(term);
  if (!screen) return;
  if (shows(screen, evidence(value), [])) return true;
  return screen.length >= 300 ? false : undefined;
}
