import type { AgentProvider } from "./agent-provider.js";
import type { MailboxMessage } from "./mailbox.js";

/**
 * What the AI of one session says to another, as the other gets it in its
 * prompt. The user sees the same lines in the CLI, so they are plain words:
 * one line about who speaks and what happens with the answer, then the text.
 * The conversation shows the name and the text alone (user-message-origin.ts).
 */
export type PeerMessageKind = "question" | "answer" | "note";

const cliNames: Record<AgentProvider, string> = {
  codex: "Codex",
  claude: "Claude",
  antigravity: "agy",
};

/** Joint research and the IDE have envelopes and rules of their own. */
export const ordinaryPeerMessage = (
  message: Pick<MailboxMessage, "labId" | "research" | "ideInput">,
) => !message.labId && !message.research && !message.ideInput;

export const peerMessageKind = (
  message: Pick<MailboxMessage, "replyToId" | "purpose"> & {
    sender: { kind?: MailboxMessage["sender"]["kind"] };
  },
): PeerMessageKind =>
  message.replyToId
    ? "answer"
    : message.purpose === "question" || message.sender.kind === "user"
      ? "question"
      : "note";

const says: Record<PeerMessageKind, string> = {
  question: "이 묻습니다.",
  answer: "의 답입니다.",
  note: "이 알립니다.",
};
/** What to do with it. Codex and Claude hear that from Harbor's hook beside
 * the prompt (peerPromptNote), so their screens stay short. */
const rules: Record<PeerMessageKind, string> = {
  question:
    " 직접 확인해 보고, 틀리거나 빠진 것이 있으면 이유를 들어 반박하세요. 더 할 말이 없으면 없다고 하세요. 고쳐 달라는 말이 없으면 파일은 고치지 마세요. 마지막 답이 상대에게 그대로 갑니다.",
  answer:
    " 맞는 말인지 따져 보고 하던 일을 이어 가세요. 사용자가 그만하라고 했으면 멈추세요.",
  note: " 답은 보내지 않아도 됩니다.",
};
/** In the middle of other work, whose end is not the answer. */
const during =
  " 알맞을 때 harbor_reply로 답하고 하던 일을 이어 가세요. 틀리거나 빠진 것이 있으면 이유를 들어 반박하세요.";

/** The first letters of its id: enough to find it, short enough to read. */
export const peerMessageMark = (id: string) => id.slice(0, 8);

export function peerMessagePrompt(
  message: Pick<MailboxMessage, "id" | "text" | "replyToId" | "purpose"> & {
    sender: { title: string } & Partial<
      Pick<MailboxMessage["sender"], "kind" | "agentKind">
    >;
  },
  /** "short" as a prompt beside Harbor's note, "whole" without that note, and
   * "during" work that goes on. */
  form: "short" | "whole" | "during" = "short",
): string {
  const { sender } = message;
  const kind = peerMessageKind(message);
  const who =
    sender.kind === "user"
      ? `사용자가 받은함에서 ${kind === "answer" ? "답했습니다" : "보냈습니다"}.`
      : `"${sender.title.replace(/\s+/g, " ").trim()}" 세션${sender.agentKind ? `(${cliNames[sender.agentKind]})` : ""}${says[kind]} 사용자의 말이 아닙니다.${form === "short" ? "" : form === "during" && kind === "question" ? during : rules[kind]}`;
  return `[Harbor ${peerMessageMark(message.id)}] ${who}\n\n${message.text}`;
}

const head =
  /^\[Harbor ([0-9a-f]{8})\] (?:"([^\n]*)" 세션(?:\([A-Za-z]{1,12}\))?(이 묻습니다|의 답입니다|이 알립니다)|사용자가 받은함에서 (보냈|답했)습니다)\./;

export interface PeerMessageText {
  /** The beginning of its id. */
  mark: string;
  kind: PeerMessageKind;
  /** The sender's name, none for the user. */
  from?: string;
  /** Its first line, which is Harbor's. */
  head: string;
  text: string;
}

export function parsePeerPrompt(raw: string): PeerMessageText | undefined {
  const text = raw.trimStart();
  const found = head.exec(text);
  if (!found) return;
  const line = text.indexOf("\n");
  return {
    mark: found[1],
    kind:
      found[3] === "의 답입니다" || found[4] === "답했"
        ? "answer"
        : found[3] === "이 알립니다"
          ? "note"
          : "question",
    ...(found[2] !== undefined ? { from: found[2] } : {}),
    head: (line < 0 ? text : text.slice(0, line)).trimEnd(),
    text: line < 0 ? "" : text.slice(line + 1).trim(),
  };
}

/** Its first line as a CLI's screen shows it, wrapped or cut. */
export const peerPromptOnScreen = (text: string) =>
  /^\s*\[Harbor [0-9a-f]{8}\] /.test(text);
