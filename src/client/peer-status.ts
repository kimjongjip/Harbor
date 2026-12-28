import type { MailboxMessage } from "../shared/mailbox";
import type { TerminalInfo } from "../shared/types";

/** AgY on a server has no line to Harbor of its own, but takes messages. */
const reachable = (terminal: TerminalInfo) =>
  terminal.agentConnected || terminal.agentKind === "antigravity";

/** The state of a message; none for one to the user, who is reading it. */
export function messageDelivery(
  message: MailboxMessage,
  terminals: TerminalInfo[],
) {
  if (message.repliedAt) return "답장 도착";
  if (message.status === "consumed") return "읽음";
  if (message.recipient.kind === "user") return "";
  const recipient = terminals.find(
    (t) => t.id === message.recipient.terminalId,
  );
  if (!recipient || recipient.exited) return "세션 종료";
  // An AI that ended has no conversation either, so this is asked first.
  if (!reachable(recipient)) return "AI가 꺼져 있음";
  if (
    message.recipient.sessionId &&
    recipient.agentSessionId !== message.recipient.sessionId
  )
    return "대화가 바뀜";
  return "읽지 않음";
}

/** What the user has to do before the AI in a terminal reads a message; empty
 * when it reads it by itself. */
export function peerHint(terminal: TerminalInfo) {
  if (!reachable(terminal))
    return "이 터미널에서 Codex, Claude, agy 가운데 하나를 먼저 실행하세요.";
  return terminal.peerDelivery === "poll" && terminal.agentKind !== "codex"
    ? "상대에게 ‘받은 메시지 확인해줘’라고 요청해야 읽습니다."
    : "";
}
