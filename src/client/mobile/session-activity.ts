import type { TerminalInfo } from "../../shared/types";

/** Claude's hooks are silent while an approved command runs. Its screen is not. */
export const agentWorks = (t: TerminalInfo) => t.agentState === "working" || !!t.screenWorking;
export const agentWaits = (t: TerminalInfo) => t.agentState === "waiting" && !t.screenWorking;

/** agy tells no state, so its record does. No word of an end is none. */
export const turnOver = (last?: { turnStatus?: string }) =>
  /^(?:completed|failed|interrupted)$/.test(last?.turnStatus || "");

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
  if (t.agentKind && !t.agentState) return "unknown";
  return "ready";
}
/** Nothing for a session at rest, and none for a CLI that tells no state. */
export const activityLabel = {
  closed: "종료됨",
  disconnected: "연결 확인 필요",
  waiting: "확인 필요",
  working: "작업 중",
  talking: "상대 답 기다리는 중",
  unknown: "",
  ready: "",
} as const;
