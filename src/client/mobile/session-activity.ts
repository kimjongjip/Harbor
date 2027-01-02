import type { TerminalInfo } from "../../shared/types";

/** Claude's hooks are silent while an approved command runs. Its screen is not.
 * A question of AgY or Codex can be on the screen alone. */
export const agentWorks = (t: TerminalInfo) =>
  !!t.screenWorking || (t.agentState === "working" && !t.screenAsks);
export const agentWaits = (t: TerminalInfo) =>
  !t.screenWorking && (t.agentState === "waiting" || !!t.screenAsks);

/** agy tells no state, so its record does. No word of an end is none. */
export const turnOver = (last?: { turnStatus?: string }) =>
  /^(?:completed|failed|interrupted)$/.test(last?.turnStatus || "");

/** For an AI the same answer as its tab on the PC (terminal-activity.ts). */
export function mobileActivity(
  t: TerminalInfo,
  pending: boolean,
  nativeWorking: boolean,
) {
  if (t.exited) return "closed";
  if (t.connectionState !== "connected") return "disconnected";
  if (pending || agentWaits(t)) return "waiting";
  if (agentWorks(t) || (t.agentKind === "codex" && nativeWorking))
    return "working";
  if (t.awaitsPeer) return "talking";
  return "ready";
}
/** Nothing for a session at rest. */
export const activityLabel = {
  closed: "종료됨",
  disconnected: "연결 확인 필요",
  waiting: "확인 필요",
  working: "작업 중",
  talking: "상대 답 기다리는 중",
  ready: "",
} as const;
