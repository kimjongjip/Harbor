import type { TerminalInfo } from "../shared/types";

/**
 * What a terminal tab's dot shows:
 * - working: the AI is working (red);
 * - talking: it waits for another session's answer and then goes on by itself
 *   (red as well);
 * - asking: it goes on only when the user allows or answers something (orange);
 * - ready: the AI finished and waits for input (green);
 * - shell: no AI is running in it;
 * - offline: disconnected or closed.
 */
export type TabActivity = "working" | "talking" | "asking" | "ready" | "shell" | "offline";

export function tabActivity(t: TerminalInfo): TabActivity {
  if (t.exited || (t.connectionState && t.connectionState !== "connected"))
    return "offline";
  if (t.screenWorking || (t.agentState === "working" && !t.screenAsks)) return "working";
  if (t.agentState === "waiting" || t.screenAsks) return "asking";
  if (t.awaitsPeer) return "talking";
  // Includes a Codex Harbor only sees on screen (its launch never reached
  // Harbor).
  if (t.agentKind || t.screenAgent) return "ready";
  return "shell";
}

export const tabActivityLabel: Record<TabActivity, string> = {
  working: "작업 중",
  talking: "상대 답 기다리는 중",
  asking: "승인 대기",
  ready: "입력 대기",
  shell: "셸",
  offline: "연결 끊김",
};
