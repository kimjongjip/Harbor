import type { MailboxParticipant } from "./mailbox.js";

/** Harbor questions are distinct from native Codex command approvals. */
export interface HarborRequest {
  id: string;
  kind: "question" | "permission";
  permission?: {
    sessionId?: string;
    toolName: string;
    command?: string;
    cwd?: string;
    detail?: string;
  };
  terminal: MailboxParticipant;
  title: string;
  question: string;
  options: HarborOption[];
  /** The CLI's own question: its terminal shows it too, and the first answer
   * counts. */
  native?: boolean;
  /** More than one option may be chosen, as a text of their labels. */
  multi?: boolean;
  status: "pending" | "answered" | "consumed" | "cancelled";
  createdAt: number;
  answer?: HarborAnswer;
  answeredAt?: number;
  answeredBy?: "user" | "automatic";
  /** The requesting MCP call actually retrieved this answer. */
  consumedAt?: number;
  cancelledAt?: number;
  cancellationReason?: string;
}

export interface HarborOption {
  id: string;
  label: string;
  description?: string;
}

export interface HarborAnswer {
  text: string;
  optionId?: string;
}

export interface HarborQuestionInput {
  title: string;
  question: string;
  options?: HarborOption[];
}

export interface HarborConnection {
  terminalId: string;
  state: "closed" | "unavailable" | "shell" | "connected";
  /** A native MCP initialization, not an inference from terminal output. */
  connectedAt?: number;
  lastSeenAt?: number;
  pendingMessages: number;
  /** Outgoing root messages without a recorded reply, not task completion. */
  unansweredMessages: number;
  pendingQuestions: number;
}
export type TerminalConnection = HarborConnection;

export const REQUEST_QUESTION_LIMIT = 8000;
export const REQUEST_ANSWER_LIMIT = 16000;
