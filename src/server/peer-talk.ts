import type { MailboxMessage } from "../shared/mailbox.js";
import { MAILBOX_TEXT_LIMIT } from "../shared/mailbox.js";
import { withoutAppMarks } from "../shared/answer-markdown.js";
import {
  ordinaryPeerMessage,
  parsePeerPrompt,
  peerMessageKind,
  peerMessagePrompt,
} from "../shared/peer-message.js";
import {
  classifyUserMessage,
  withoutPasteMarks,
} from "../shared/user-message-origin.js";
import type { Mailbox } from "./mailbox.js";
import type { PeerDelivery } from "./peer-delivery.js";

/** Rounds without a word of the user. Two AIs that only agree with each other
 * would otherwise go on until both limits are used up. */
export const PEER_ROUNDS = 40;
/** Harbor's own words, when the other AI ended without any. */
export const PEER_NO_ANSWER =
  "(Harbor: 상대가 답 없이 멈췄습니다. 사용자가 멈췄거나 오류가 났을 수 있습니다.)";

const bounded = (text: string) =>
  text.length <= MAILBOX_TEXT_LIMIT
    ? text
    : text.slice(0, MAILBOX_TEXT_LIMIT - 40).trimEnd() +
      "\n\n(Harbor: 길어서 여기까지만 전합니다.)";

/**
 * Two sessions talk: a question of one begins a turn in the other, and what
 * the other ends that turn with goes back as the answer. The AI only answers,
 * as it answers its user, and needs no tool for it.
 */
export class PeerTalk {
  /** The question that began a terminal's turn, until that turn ends. */
  private readonly turns = new Map<string, { id: string; turn?: string }>();
  /** Terminals whose last prompt was a question or a note of another session. */
  private readonly led = new Set<string>();
  /** Questions handed over in the middle of other work. */
  private readonly owed = new Map<string, Set<string>>();
  private readonly rounds = new Map<string, { count: number; at: number }>();

  constructor(
    private readonly mailbox: Mailbox,
    private readonly peers: PeerDelivery,
  ) {}

  /** A CLI got a prompt. Returns the message that it brought, now read. */
  prompted(
    terminalId: string,
    prompt: string,
    sessionId?: string,
    turn?: string,
  ): MailboxMessage | undefined {
    // Claude marks a long text that comes in one piece as pasted.
    const said = parsePeerPrompt(withoutPasteMarks(prompt));
    const message = said && this.mailbox.received(terminalId, said.mark);
    const open = this.turns.get(terminalId);
    if (!message) {
      // Neither does a notice, which nobody typed either.
      const origin = classifyUserMessage(prompt).origin;
      if (origin && origin !== "command") return;
      // What the user adds to a running turn does not end it.
      if (open && turn && open.turn && turn !== open.turn)
        this.ended(terminalId);
      if (!this.turns.has(terminalId)) this.led.delete(terminalId);
      this.rounds.delete(terminalId);
      return;
    }
    if (open && open.id !== message.id) this.ended(terminalId);
    // An answer goes on with what the user wanted here.
    if (peerMessageKind(message) === "answer") this.led.delete(terminalId);
    else this.led.add(terminalId);
    this.began(terminalId, message, turn);
    return this.read(terminalId, message, sessionId);
  }

  /** The AI of a terminal works on this message now. */
  began(terminalId: string, message: MailboxMessage, turn?: string): void {
    if (
      peerMessageKind(message) === "question" &&
      ordinaryPeerMessage(message) &&
      !message.replyMessageId
    )
      this.turns.set(terminalId, { id: message.id, ...(turn ? { turn } : {}) });
  }

  private read(
    terminalId: string,
    message: MailboxMessage,
    sessionId?: string,
  ) {
    try {
      return this.mailbox.consumeMessage(terminalId, message.id, sessionId);
    } catch {
      return message;
    }
  }

  /** The turn's last words. True when a message had begun that turn. */
  answered(
    terminalId: string,
    text: string | undefined,
    sessionId?: string,
    turn?: string,
  ): boolean {
    const open = this.turns.get(terminalId);
    if (!open || (turn && open.turn && turn !== open.turn)) return false;
    this.turns.delete(terminalId);
    this.reply(terminalId, open.id, text, sessionId);
    return true;
  }

  /** The turn ended without words: an error, or the user stopped it. */
  ended(terminalId: string, sessionId?: string, turn?: string): void {
    this.answered(terminalId, undefined, sessionId, turn);
  }

  private reply(
    terminalId: string,
    id: string,
    text: string | undefined,
    sessionId?: string,
  ) {
    const message = this.mailbox.find(id);
    if (!message || message.replyMessageId) return;
    try {
      this.mailbox.replyAgent(
        terminalId,
        id,
        bounded(withoutAppMarks(text ?? "").trim() || PEER_NO_ANSWER),
        sessionId ?? message.recipient.sessionId,
      );
    } catch (error) {
      // The one that asked has closed, or this is another conversation now.
      console.warn("A session's answer had no one to go to:", error);
    }
  }

  /** The question a terminal answers now. */
  answering(terminalId: string): string | undefined {
    return this.turns.get(terminalId)?.id;
  }

  /** Handed over in the middle of a turn, to be answered with harbor_reply. */
  owe(terminalId: string, messages: MailboxMessage[]): void {
    for (const message of messages)
      if (
        peerMessageKind(message) === "question" &&
        ordinaryPeerMessage(message)
      ) {
        const owed = this.owed.get(terminalId) ?? new Set();
        this.owed.set(terminalId, owed.add(message.id));
      }
  }

  /** The turn ends with one of them open: it is asked once more, and what
   * follows is the answer. */
  remind(terminalId: string, turn?: string): string {
    const owed = [...(this.owed.get(terminalId) ?? [])].flatMap((id) => {
      const message = this.mailbox.find(id);
      return message && !message.replyMessageId ? [message] : [];
    });
    this.owed.delete(terminalId);
    const message = owed.at(-1);
    if (!message) return "";
    this.began(terminalId, message, turn);
    return peerMessagePrompt(message, "whole");
  }

  /** Its turns belong to a talk between sessions: nothing for the user yet. */
  quiet(terminalId: string, sessionId?: string): boolean {
    return (
      this.led.has(terminalId) || this.peers.expects(terminalId, sessionId)
    );
  }

  /** Counts a question to another session. */
  round(terminalId: string): void {
    const last = this.rounds.get(terminalId);
    const now = Date.now();
    // AgY does not tell every prompt of its user.
    const count = last && now - last.at < 30 * 60_000 ? last.count + 1 : 1;
    if (count > PEER_ROUNDS)
      throw new Error(
        `사용자의 말 없이 ${PEER_ROUNDS}번 물었습니다. 여기서 멈추고 지금까지의 결과를 사용자에게 알리세요. 사용자가 이어 가라고 하면 다시 물을 수 있습니다.`,
      );
    this.rounds.set(terminalId, { count, at: now });
  }

  /** The user said something: the count begins again. */
  spoke(terminalId: string): void {
    this.rounds.delete(terminalId);
    if (!this.turns.has(terminalId)) this.led.delete(terminalId);
  }

  forget(terminalId: string): void {
    this.ended(terminalId);
    this.led.delete(terminalId);
    this.owed.delete(terminalId);
    this.rounds.delete(terminalId);
  }
}

export interface PeerKnockPorts {
  /** The next message for a terminal whose AI is at rest and takes messages
   * only as a prompt; none when there is nothing, or the AI works. */
  next(terminalId: string): MailboxMessage | undefined;
  /** Enters it as a prompt, unless the user is about to. `begin` is asked
   * right before the first letter. */
  enter(
    terminalId: string,
    message: MailboxMessage,
    begin: () => boolean,
  ): Promise<"sent" | "left" | "draft" | "busy" | "dialog">;
  entered(terminalId: string, message: MailboxMessage): void;
  /** Notes in the mailbox that it is being entered: never a second time. */
  reserve(terminalId: string, message: MailboxMessage): boolean;
  held(terminalId: string, reason?: string): void;
}

/** Why it waits, for the AI that asked: it can tell its user. */
const reasons = {
  draft:
    "The peer's input box holds text its user has not sent, so Harbor has not handed over your question yet. Tell the user.",
  dialog:
    "The peer's terminal shows a question or another screen, so Harbor has not handed over your question yet. Tell the user.",
};

/**
 * Claude Code and agy start a turn only for what is entered in their input
 * box. When a message comes to one at rest, Harbor enters it there: only in
 * an empty box, never beside what the user types.
 */
export class PeerKnocks {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly busy = new Set<string>();
  private stopped = false;

  constructor(
    private readonly ports: PeerKnockPorts,
    private readonly again = 2_000,
  ) {}

  look(terminalId: string): void {
    if (this.stopped || this.busy.has(terminalId)) return;
    clearTimeout(this.timers.get(terminalId));
    this.timers.delete(terminalId);
    const message = this.ports.next(terminalId);
    if (!message) {
      this.ports.held(terminalId);
      return;
    }
    this.busy.add(terminalId);
    void this.knock(terminalId, message)
      .catch((error) =>
        console.warn("A message could not be entered in a CLI:", error),
      )
      .then(() => {
        this.busy.delete(terminalId);
        if (this.stopped) return;
        this.timers.set(
          terminalId,
          setTimeout(() => this.look(terminalId), this.again).unref(),
        );
      });
  }

  private async knock(terminalId: string, message: MailboxMessage) {
    const result = await this.ports.enter(
      terminalId,
      message,
      () => this.ports.reserve(terminalId, message),
    );
    this.ports.held(
      terminalId,
      result === "draft" || result === "dialog" ? reasons[result] : undefined,
    );
    if (result === "sent") this.ports.entered(terminalId, message);
  }

  dispose(): void {
    this.stopped = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
  }
}
