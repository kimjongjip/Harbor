import type { Terminal } from "@xterm/xterm";
import type { HistoryDetail, HistoryPage } from "../shared/history";
import { conversationTurns, expandTimeline } from "./conversation-turns";
import { nativeFlowFrame } from "./terminal-native-flow";
import { hasNativeCompletedAnswer } from "./terminal-transcript-boundary";
import { codexShortcutsFooter } from "./terminal-native-chrome";

const clippedEnd = /(?:…|\.\.\.)$/;
const titlePrefix = (title: string) => title.replace(clippedEnd, "").trimEnd();

const statusModel = String.raw`^ {2,}(?:gpt-[\w.-]+|o\d[\w.-]*|codex[\w.-]*)(?: [\w-]+)? · `;
const titledStatus = new RegExp(statusModel + String.raw`[^\r\n]+? · (.+)$`, "i");
const untitledStatus = new RegExp(statusModel + String.raw`[^·\r\n]+$`, "i");
// Codex 0.17x ends the line with the active agent, "Main [default]";
// without a title the agent alone follows the folder.
const agentLabel = /^[^·[\]]{1,40} \[[\w .-]{1,40}\]$/;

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

/** Inspect only the live footer, never scrollback, prompts or shell commands. */
export function codexHistoryTitle(term: Terminal): string | undefined {
  const buffer = term.buffer.active;
  if (buffer.type !== "alternate" || !term.modes.bracketedPasteMode) return;
  const floor = buffer.baseY + Math.max(0, term.rows - 6);
  let last = buffer.baseY + term.rows - 1;
  const line = (row: number) =>
    buffer.getLine(row)?.translateToString(true) || "";
  while (last >= floor && !line(last).trim()) last--;
  if (!codexShortcutsFooter(line(last))) return;
  const title = statusTitle(line(last - 1));
  if (
    title &&
    title.length <= 180 &&
    !/[\x00-\x1f\x7f]/.test(title) &&
    (!clippedEnd.test(title) ||
      titlePrefix(title).replace(/\s/g, "").length >= 12)
  )
    return title;
}

/** For a conversation already verified on this screen only. Codex drops the
 * shortcuts hint while the composer holds a draft, and while a task runs it
 * replaces the status line with the queue hint. undefined: not a live Codex
 * screen; null: no status line visible; "": a status line without a title. */
export function codexStatusTitle(term: Terminal): string | null | undefined {
  const buffer = term.buffer.active;
  if (buffer.type !== "alternate" || !term.modes.bracketedPasteMode) return;
  const floor = buffer.baseY + Math.max(0, term.rows - 6);
  for (let row = buffer.baseY + term.rows - 1; row >= floor; row--) {
    const title = statusTitle(buffer.getLine(row)?.translateToString(true) || "");
    if (title !== undefined) return title;
  }
  return null;
}

/** Codex is running a turn: "• Working (12s • esc to interrupt)" sits just
 * above the composer. A long turn's output pushes the previous answer off the
 * screen, so a conversation can be identified again once the turn ends. */
export function codexWorking(term: Terminal): boolean {
  const buffer = term.buffer.active;
  if (buffer.type !== "alternate") return false;
  const floor = buffer.baseY + Math.max(0, term.rows - 14);
  for (let row = buffer.baseY + term.rows - 1; row >= floor; row--)
    if (/esc to interrupt/i.test(buffer.getLine(row)?.translateToString(true) || ""))
      return true;
  return false;
}

/** Codex names a new thread after the start of its first message, so several
 * conversations opened with the same text share one footer title. Read at
 * most this many of them; more stays ambiguous. */
const maxCandidates = 6;
const sessionId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

/** A footer title narrows the catalog. The conversation is identified only when
 * exactly one candidate's latest completed answer is on the screen. */
export async function recoverTerminalHistorySession(
  term: Terminal,
  hostId: string,
  title: string,
  read: <T>(path: string) => Promise<T>,
): Promise<string | undefined> {
  const path = `/hosts/${encodeURIComponent(hostId)}/history`;
  const clipped = clippedEnd.test(title);
  const search = clipped ? titlePrefix(title) : title;
  const page = await read<HistoryPage>(
    `${path}?${new URLSearchParams({ provider: "codex", search })}`,
  );
  if (page.nextCursor || !Array.isArray(page.data)) return;
  const matches = page.data.filter((thread) =>
    clipped ? thread.title.startsWith(search) : thread.title === title,
  );
  if (
    !matches.length ||
    matches.length > maxCandidates ||
    matches.some(
      (thread) =>
        thread.hostId !== hostId ||
        (thread.provider && thread.provider !== "codex") ||
        !sessionId.test(thread.id),
    )
  )
    return;
  let found: string | undefined;
  for (const thread of matches) {
    if (codexHistoryTitle(term) !== title) return;
    const detail = await read<HistoryDetail>(
      `${path}/${encodeURIComponent(thread.id)}?provider=codex&includeActivity=1`,
    );
    if (
      detail.thread?.id !== thread.id ||
      detail.thread.hostId !== hostId ||
      detail.thread.title !== thread.title ||
      (detail.thread.provider && detail.thread.provider !== "codex") ||
      codexHistoryTitle(term) !== title
    )
      return;
    if (
      !hasNativeCompletedAnswer(
        conversationTurns(expandTimeline(detail)),
        nativeFlowFrame(term),
      )
    )
      continue;
    // Two conversations ending in the same visible answer (a fresh fork)
    // cannot be told apart from the screen.
    if (found) return;
    found = thread.id;
  }
  return found;
}
