import type { TerminalInfo } from "../shared/types";

/**
 * What a terminal tab's dot shows:
 * - working: the AI is working (red);
 * - ready: the AI waits for input — it finished, or asks for approval or an
 *   answer (green);
 * - shell: no AI is running in it;
 * - offline: disconnected or closed.
 */
export type TabActivity = "working" | "ready" | "shell" | "offline";

export function tabActivity(t: TerminalInfo): TabActivity {
  if (t.exited || (t.connectionState && t.connectionState !== "connected"))
    return "offline";
  if (t.agentState === "working" || t.screenWorking) return "working";
  // Includes a Codex Harbor only sees on screen (its launch never reached
  // Harbor).
  if (t.agentKind || t.screenAgent) return "ready";
  return "shell";
}

export const tabActivityLabel: Record<TabActivity, string> = {
  working: "작업 중",
  ready: "입력 대기",
  shell: "셸",
  offline: "연결 끊김",
};
