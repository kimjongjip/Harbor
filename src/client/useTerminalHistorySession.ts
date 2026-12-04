import { useLayoutEffect, useRef, useState } from "react";
import type { Terminal } from "@xterm/xterm";
import type { TerminalInfo } from "../shared/types";
import { api } from "./api";
import {
  codexFooterTitle,
  codexWorking,
  recoverTerminalHistorySession,
  verifyTerminalHistorySession,
} from "./terminal-history-session";

/** The first retry after a search that found nothing; it doubles to 2 min. */
const firstWait = 15000;
/** A turn's messages are saved shortly after Codex prints them. */
const settleMs = 1500;

/**
 * Finds the conversation of a Codex terminal that Harbor has no ID for: a
 * shared daemon's resume never sends SessionStart to this terminal's hook, and
 * a Codex launched from a shell older than its Harbor never reports at all.
 * Recover only the display's history ID; input, peers and backend state keep
 * their original authenticated binding. Claude and AgY terminals keep their
 * own. There are no per-key React updates.
 *
 * - Search when the footer title appears or changes, when a turn ends, and
 *   then at a backed-off interval while nothing is found.
 * - Keep a found conversation while the footer shows its title or hides the
 *   status line (overlays, a draft during a turn); drop it when the screen
 *   leaves Codex or shows another title.
 * - When a turn ends, check that the screen still shows it: Codex can move to
 *   another conversation without the footer saying so (no title on it).
 */
export function useTerminalHistorySession(
  term: Terminal | null,
  info: TerminalInfo,
  active: boolean,
) {
  const known = info.agentSessionId || info.resumeThreadId;
  const eligible =
    !info.exited && (info.agentKind ?? "codex") === "codex" && !known;
  const scope = `${info.id}:${info.hostId}`;
  const cwd = useRef(info.cwd);
  cwd.current = info.cwd;
  const [recovered, setRecovered] = useState<{
    scope: string;
    id: string;
    title: string;
    term: Terminal;
  } | null>(null);
  useLayoutEffect(() => {
    if (!term || !eligible) {
      setRecovered(null);
      return;
    }
    // Visibility suspends reads, not the verified identity or reader DOM.
    // Revalidate before painting on return in case the hidden CLI changed.
    if (!active) return;
    const footer = codexFooterTitle(term);
    const retained =
      recovered?.scope === scope &&
      recovered.term === term &&
      (footer === null || footer === recovered.title);
    if (!retained) setRecovered(null);
    let stopped = false,
      title: string | undefined = retained ? recovered.title : undefined,
      found: string | undefined = retained ? recovered.id : undefined,
      nextAttempt = 0,
      wait = firstWait,
      working = codexWorking(term),
      // When to check a found conversation against the screen again, and
      // whether the last check already failed.
      check = 0,
      doubted = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settle: ReturnType<typeof setTimeout> | undefined;
    let request: AbortController | undefined;
    const reader =
      (controller: AbortController) =>
      <T>(path: string) =>
        api<T>(
          path,
          undefined,
          "GET",
          AbortSignal.any([controller.signal, AbortSignal.timeout(65000)]),
        );
    const later = (at: number) => {
      clearTimeout(settle);
      settle = setTimeout(schedule, Math.max(0, at - Date.now()) + 100);
    };
    const drop = () => {
      found = undefined;
      doubted = false;
      check = 0;
      nextAttempt = 0;
      wait = firstWait;
      setRecovered(null);
    };
    const verify = async (expected: string) => {
      check = 0;
      const controller = new AbortController();
      request = controller;
      try {
        const shown = await verifyTerminalHistorySession(
          term,
          info.hostId,
          expected,
          reader(controller),
        );
        if (stopped || controller.signal.aborted || found !== expected) return;
        if (shown !== false) doubted = false;
        // Once more before letting go: a reply can still be on its way to
        // the saved history.
        else if (!doubted) {
          doubted = true;
          check = Date.now() + 5000;
          later(check);
        } else {
          drop();
          schedule();
        }
      } catch {
        // An unreadable history keeps what was found.
      } finally {
        if (request === controller) request = undefined;
      }
    };
    const search = async (expected: string) => {
      const controller = new AbortController();
      request = controller;
      try {
        const id = await recoverTerminalHistorySession(
          term,
          info.hostId,
          expected,
          reader(controller),
          cwd.current,
        );
        if (
          id &&
          !stopped &&
          !controller.signal.aborted &&
          codexFooterTitle(term) === expected
        ) {
          found = id;
          doubted = false;
          setRecovered({ scope, id, title: expected, term });
        }
      } catch {
        // Unavailable or ambiguous history leaves the original CLI visible.
      } finally {
        if (request === controller) request = undefined;
      }
    };
    const inspect = () => {
      timer = undefined;
      if (stopped) return;
      const footer = codexFooterTitle(term);
      const next = found
        ? footer === null || footer === title
          ? title
          : (footer ?? undefined)
        : (footer ?? undefined);
      if (next !== title) {
        title = next;
        request?.abort();
        request = undefined;
        if (found) drop();
        nextAttempt = 0;
        wait = firstWait;
      }
      const busy = codexWorking(term);
      if (working && !busy) {
        // A turn ended: its messages are on the screen and saved shortly.
        if (found) check = Date.now() + settleMs;
        else {
          nextAttempt = Date.now() + settleMs;
          wait = firstWait;
        }
        later(Date.now() + settleMs);
      }
      working = busy;
      if (request) return;
      if (found) {
        if (check && Date.now() >= check) void verify(found);
        return;
      }
      if (title === undefined || Date.now() < nextAttempt) return;
      nextAttempt = Date.now() + wait;
      wait = Math.min(wait * 2, 120000);
      void search(title);
    };
    const schedule = () => {
      if (!stopped && timer === undefined)
        timer = setTimeout(inspect, 250);
    };
    const parsed = term.onWriteParsed(schedule),
      resized = term.onResize(schedule);
    const retry = setInterval(schedule, firstWait);
    document.addEventListener("visibilitychange", schedule);
    schedule();
    return () => {
      stopped = true;
      clearTimeout(timer);
      clearTimeout(settle);
      clearInterval(retry);
      request?.abort();
      parsed.dispose();
      resized.dispose();
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [term, eligible, active, scope, info.hostId]);
  return (
    known ||
    (eligible && recovered?.scope === scope && recovered.term === term
      ? recovered.id
      : undefined)
  );
}
