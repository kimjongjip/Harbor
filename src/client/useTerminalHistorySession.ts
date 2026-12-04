import { useLayoutEffect, useState } from "react";
import type { Terminal } from "@xterm/xterm";
import type { TerminalInfo } from "../shared/types";
import { api } from "./api";
import {
  codexHistoryTitle,
  codexStatusTitle,
  codexWorking,
  recoverTerminalHistorySession,
} from "./terminal-history-session";

/** The footer title, or for an already verified conversation the same title
 * while Codex hides its shortcuts hint or status line for a draft. The
 * conversation changes only when the screen leaves Codex or the status line
 * shows another or no title. */
function liveTitle(term: Terminal, verified?: string) {
  const strict = codexHistoryTitle(term);
  if (strict !== undefined || !verified) return strict;
  const status = codexStatusTitle(term);
  return status === null || status === verified ? verified : undefined;
}

/** Some shared-daemon resumes never emit SessionStart to this terminal's hook,
 * and a Codex whose launch never reached Harbor leaves the terminal with no AI
 * kind at all. Recover only the display's history ID; input, peers and backend
 * state keep their original authenticated binding. Claude and AgY terminals
 * keep their own. There are no per-key React updates. */
export function useTerminalHistorySession(
  term: Terminal | null,
  info: TerminalInfo,
  active: boolean,
) {
  const known = info.agentSessionId || info.resumeThreadId;
  const eligible =
    !info.exited && (info.agentKind ?? "codex") === "codex" && !known;
  const scope = `${info.id}:${info.hostId}`;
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
    // Revalidate before painting on return in case the hidden CLI changed sessions.
    if (!active) return;
    const retained =
      recovered?.scope === scope &&
      recovered.term === term &&
      recovered.title === liveTitle(term, recovered.title);
    if (!retained) setRecovered(null);
    let stopped = false,
      title: string | undefined = retained ? recovered.title : undefined,
      found = !!retained,
      nextAttempt = 0,
      // Same-named conversations cost one saved-history read each; back off
      // while the screen has no completed answer to identify one.
      wait = 30000,
      working = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settle: ReturnType<typeof setTimeout> | undefined;
    let request: AbortController | undefined;
    const inspect = async () => {
      timer = undefined;
      if (stopped) return;
      const next = liveTitle(term, found ? title : undefined);
      if (next !== title) {
        title = next;
        request?.abort();
        request = undefined;
        nextAttempt = 0;
        wait = 30000;
        if (found) setRecovered(null);
        found = false;
      }
      // While a long turn runs its output pushes the last answer off the
      // screen. When it ends, its answer is on screen: look again once Codex
      // has saved it, instead of at the next backed-off retry.
      const busy = codexWorking(term);
      if (working && !busy && title && !found) {
        nextAttempt = Date.now() + 1500;
        wait = 30000;
        clearTimeout(settle);
        settle = setTimeout(schedule, 1600);
      }
      working = busy;
      if (!title || found || request || Date.now() < nextAttempt) return;
      nextAttempt = Date.now() + wait;
      wait = Math.min(wait * 2, 120000);
      const expected = title,
        controller = new AbortController();
      request = controller;
      try {
        const id = await recoverTerminalHistorySession(
          term,
          info.hostId,
          expected,
          <T>(path: string) =>
            api<T>(
              path,
              undefined,
              "GET",
              AbortSignal.any([controller.signal, AbortSignal.timeout(65000)]),
            ),
        );
        if (
          id &&
          !stopped &&
          !controller.signal.aborted &&
          liveTitle(term, expected) === expected
        ) {
          found = true;
          setRecovered({ scope, id, title: expected, term });
        }
      } catch {
        // Unavailable/ambiguous history leaves the original CLI visible.
      } finally {
        if (request === controller) request = undefined;
      }
    };
    const schedule = () => {
      if (!stopped && timer === undefined)
        timer = setTimeout(() => void inspect(), 250);
    };
    const parsed = term.onWriteParsed(schedule),
      resized = term.onResize(schedule);
    const retry = setInterval(schedule, 30000);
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
