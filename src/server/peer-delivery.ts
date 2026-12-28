import { EventEmitter } from "node:events";
import { z } from "zod";
import type { MailboxMessage } from "../shared/mailbox.js";
import { ordinaryPeerMessage } from "../shared/peer-message.js";
import { Mailbox } from "./mailbox.js";

/** What a CLI with Harbor's older adapter can wait for one answer. */
export const PEER_WAIT_MS = 50_000;
/** The longest wait: Codex and Claude's adapter give up a minute later. */
export const PEER_LONG_WAIT_MS = 10 * 60_000;
const PEER_FRESH_MS = 24 * 60 * 60_000;
/** The seconds a CLI's connection says it can wait. AgY itself gives a tool
 * three minutes. */
export function peerPatience(seconds: unknown): number {
  const wait = typeof seconds === "string" ? Number(seconds) * 1000 : NaN;
  return wait >= PEER_WAIT_MS
    ? Math.min(wait, PEER_LONG_WAIT_MS)
    : PEER_WAIT_MS;
}

export const peerRuntimeSchema = z
  .object({
    kind: z.enum(["codex", "claude", "antigravity"]),
    sessionId: z.string().trim().min(1).max(256).optional(),
    state: z.enum(["idle", "working", "waiting", "offline"]),
    delivery: z.enum(["automatic", "shared", "hook", "poll", "unavailable"]),
    /** Explicit adapter support; legacy automatic channels do not imply it. */
    userInputVersion: z.literal(1).optional(),
    detail: z.string().max(500).optional(),
    endpoint: z
      .object({
        port: z.number().int().min(1).max(65535),
        token: z.string().regex(/^[A-Za-z0-9_-]{32,256}$/),
      })
      .strict()
      .optional(),
  })
  .strict();
export type PeerRuntime = z.infer<typeof peerRuntimeSchema>;
export function isLegacySharedCodex(detail?: string) {
  return (
    detail === "Codex shared session" ||
    detail === "Codex 공유 세션 · 받은함 확인 방식"
  );
}
export type PeerRuntimeStatus = Omit<PeerRuntime, "endpoint">;
export interface PeerAnswer {
  requestId: string;
  threadId: string;
  status: "pending" | "answered" | "unavailable";
  message: MailboxMessage;
  reply?: MailboxMessage;
  reason?: string;
  recipientRuntime?: PeerRuntimeStatus;
  /** What others said to the one that waited, which ended the wait. */
  incoming?: MailboxMessage[];
}

/** Native thread identity gates every transport event; no terminal input is written. */
export class PeerDelivery extends EventEmitter {
  private readonly runtimes = new Map<string, PeerRuntimeStatus>();
  private readonly waiting = new Map<string, Set<string>>();
  /** Questions whose sender was stopped while it waited. */
  private readonly abandoned = new Set<string>();
  /** Messages that Codex holds in its own queue. */
  private readonly inQueue = new Set<string>();
  /** Why a message cannot be handed over now, by terminal. */
  private readonly held = new Map<string, { reason: string; since: number }>();

  constructor(private readonly mailbox: Mailbox) {
    super();
    this.setMaxListeners(256);
    mailbox.on("change", () => this.emit("change"));
  }

  setRuntime(terminalId: string, input: PeerRuntime): PeerRuntimeStatus {
    const { endpoint: _secretEndpoint, ...runtime } =
      peerRuntimeSchema.parse(input);
    this.runtimes.set(terminalId, runtime);
    this.emit("change");
    return structuredClone(runtime);
  }

  runtime(terminalId: string): PeerRuntimeStatus | undefined {
    const runtime = this.runtimes.get(terminalId);
    return runtime ? structuredClone(runtime) : undefined;
  }

  revoke(terminalId: string): void {
    const previous = this.runtimes.get(terminalId);
    if (previous)
      this.runtimes.set(terminalId, {
        ...previous,
        state: "offline",
        delivery: "unavailable",
      });
    this.emit("change");
  }

  /** The user stepped in while this terminal's AI waits: it goes on at once,
   * and the answer comes later like any message. */
  release(terminalId: string): void {
    if (this.waiting.get(terminalId)?.size) this.emit("release", terminalId);
  }

  isWaiting(terminalId: string): boolean {
    return !!this.waiting.get(terminalId)?.size;
  }

  /** The user stopped the AI while it waited. The answer is kept, but it does
   * not start the AI again. */
  abandon(requestId: string): void {
    this.abandoned.add(requestId);
    if (this.abandoned.size > 512)
      this.abandoned.delete(this.abandoned.values().next().value!);
  }

  /** Says why a message waits before a terminal, or that it no longer does.
   * True when that is news. */
  hold(terminalId: string, reason?: string): boolean {
    if (!reason) return this.held.delete(terminalId);
    const before = this.held.get(terminalId);
    this.held.set(terminalId, { reason, since: before?.since ?? Date.now() });
    this.emit("held", terminalId);
    return !before;
  }

  /** It stays so: the AI that asked should say it, not wait in silence. */
  private stuck(terminalId?: string): boolean {
    const held = terminalId && this.held.get(terminalId);
    return !!held && Date.now() - held.since > 15_000;
  }

  /** Codex has it in its own queue now, or has refused it. */
  queued(messageId: string, yes = true): void {
    if (!yes) this.inQueue.delete(messageId);
    else if (this.inQueue.add(messageId).size > 512)
      this.inQueue.delete(this.inQueue.values().next().value!);
  }

  /** What stands for a terminal and no one has handed over yet, oldest first.
   * After a day it is only in the inbox: nobody expects it to start the AI. */
  undelivered(terminalId: string, sessionId?: string): MailboxMessage[] {
    return this.mailbox
      .list(terminalId)
      .reverse()
      .filter(
        (item) =>
          item.recipient.terminalId === terminalId &&
          (!item.recipient.sessionId ||
            !sessionId ||
            item.recipient.sessionId === sessionId) &&
          !item.consumedAt &&
          !item.offeredAt &&
          !item.queueAttemptedAt &&
          Date.now() - item.createdAt < PEER_FRESH_MS &&
          !this.inQueue.has(item.id) &&
          ordinaryPeerMessage(item) &&
          !(item.replyToId && this.abandoned.has(item.replyToId)),
      );
  }

  /** A question of this conversation is still out, and its answer will start
   * the AI again. */
  expects(terminalId: string, sessionId?: string): boolean {
    return this.mailbox
      .list(terminalId)
      .some((item) => this.isOut(item, terminalId, sessionId));
  }

  private isOut(item: MailboxMessage, terminalId: string, sessionId?: string) {
    return (
      item.sender.terminalId === terminalId &&
      item.sender.sessionId === sessionId &&
      item.purpose === "question" &&
      ordinaryPeerMessage(item) &&
      !item.repliedAt &&
      !this.abandoned.has(item.id) &&
      Date.now() - item.createdAt < 60 * 60_000 &&
      this.result(terminalId, item.id, false).status === "pending"
    );
  }

  /** The terminals whose talk goes on by itself: another session is at their
   * question. Not where the user has to do something there first. */
  awaiting(
    messages: MailboxMessage[],
    isOpen: (terminalId: string) => boolean,
  ): Set<string> {
    const found = new Set<string>();
    for (const item of messages) {
      const from = item.sender.terminalId;
      const to = item.recipient.terminalId;
      if (
        from &&
        to &&
        !found.has(from) &&
        isOpen(to) &&
        (item.consumedAt || !this.held.has(to)) &&
        this.isOut(item, from, this.runtime(from)?.sessionId)
      )
        found.add(from);
    }
    return found;
  }

  send(
    from: string,
    to: string,
    text: string,
    purpose?: "question",
    labId?: string,
    labRevision?: number,
  ): MailboxMessage {
    const senderSessionId = this.runtime(from)?.sessionId;
    if (
      purpose &&
      this.mailbox
        .list(from)
        .filter(
          (item) =>
            item.sender.terminalId === from &&
            item.sender.sessionId === senderSessionId &&
            item.purpose === "question" &&
            !item.repliedAt,
        ).length >= 8
    )
      throw new Error("먼저 보낸 세션 질문의 답변을 확인하세요.");
    return this.mailbox.sendAgent(from, to, text, {
      senderSessionId: this.runtime(from)?.sessionId,
      recipientSessionId: this.runtime(to)?.sessionId,
      purpose,
      labId,
      labRevision,
    });
  }

  events(
    terminalId: string,
    sessionId?: string,
    transport: "automatic" | "shared" | "hook" = "automatic",
    accept?: (message: MailboxMessage) => boolean,
  ): {
    sessionId?: string;
    runtime?: PeerRuntimeStatus;
    messages: MailboxMessage[];
    reason?: string;
  } {
    const runtime = this.runtime(terminalId);
    if (
      !runtime?.sessionId ||
      runtime.state === "offline" ||
      (runtime.delivery !== transport &&
        !(transport === "hook" && runtime.delivery === "automatic")) ||
      (transport === "shared" && runtime.kind !== "codex") ||
      (transport === "hook" && runtime.kind !== "claude")
    )
      return {
        sessionId: runtime?.sessionId,
        runtime,
        messages: [],
        reason:
          "Automatic delivery is not connected to a live native conversation.",
      };
    if (sessionId && sessionId !== runtime.sessionId)
      return {
        sessionId: runtime.sessionId,
        runtime,
        messages: [],
        reason: "Native conversation changed; refresh the runtime binding.",
      };
    // Nobody tells Harbor whether a shared Codex server or Claude's channel
    // has taken a message, and either can be missing without a word. So what
    // sessions say to each other goes by Claude's hooks or as a prompt
    // (PeerKnocks) there; only joint research and the IDE use those two.
    const ordinary =
      transport === "hook" ||
      (transport === "automatic" && runtime.kind !== "claude");
    const envelopes = transport !== "hook" || runtime.delivery === "hook";
    const messages = this.mailbox
      .list(terminalId)
      .reverse()
      .filter(
        (item) =>
          (ordinaryPeerMessage(item) ? ordinary : envelopes) &&
          item.recipient.terminalId === terminalId &&
          item.recipient.sessionId === runtime.sessionId &&
          !item.consumedAt &&
          !item.offeredAt &&
          !item.queueAttemptedAt &&
          (!accept || accept(item)) &&
          !(
            runtime.kind === "claude" &&
            transport !== "hook" &&
            runtime.state === "working" &&
            item.research?.assignmentId.startsWith("preparation:")
          ) &&
          // A waiting MCP call will deliver its own actual reply, once, as its result.
          !(
            item.replyToId && this.waiting.get(terminalId)?.has(item.replyToId)
          ) &&
          // It brings along whatever else is said to it meanwhile.
          !(
            ordinaryPeerMessage(item) && this.waiting.get(terminalId)?.size
          ) &&
          !(item.replyToId && this.abandoned.has(item.replyToId)),
      )
      .slice(0, 20);
    return { sessionId: runtime.sessionId, runtime, messages };
  }

  ack(
    terminalId: string,
    messageId: string,
    sessionId: string,
  ): MailboxMessage {
    const runtime = this.runtime(terminalId);
    if (
      !runtime ||
      runtime.state === "offline" ||
      runtime.sessionId !== sessionId
    )
      throw new Error("현재 네이티브 대화에서만 전달 확인할 수 있습니다.");
    return this.mailbox.offer(terminalId, messageId, sessionId);
  }

  result(terminalId: string, requestId: string, consume = true): PeerAnswer {
    const message = this.mailbox.find(requestId);
    if (
      !message ||
      message.purpose !== "question" ||
      message.sender.terminalId !== terminalId
    )
      throw new Error("이 세션에서 보낸 질문만 확인할 수 있습니다.");
    const senderSession = this.runtime(terminalId)?.sessionId;
    if (message.sender.sessionId && message.sender.sessionId !== senderSession)
      throw new Error("이 질문은 다른 네이티브 대화에서 보냈습니다.");
    const reply = message.replyMessageId
      ? this.mailbox.find(message.replyMessageId)
      : undefined;
    if (reply?.author === "agent") {
      const delivered = consume
        ? this.mailbox.consumeMessage(terminalId, reply.id, senderSession)
        : reply;
      return {
        requestId,
        threadId: message.threadId,
        status: "answered",
        message,
        reply: delivered,
      };
    }
    const recipient = message.recipient.terminalId
      ? this.runtime(message.recipient.terminalId)
      : undefined;
    const changed =
      message.recipient.sessionId &&
      recipient?.sessionId &&
      message.recipient.sessionId !== recipient.sessionId;
    const held =
      message.recipient.terminalId &&
      !message.consumedAt &&
      this.held.get(message.recipient.terminalId)?.reason;
    return {
      requestId,
      threadId: message.threadId,
      message,
      status:
        recipient?.state === "offline" || changed ? "unavailable" : "pending",
      ...(recipient ? { recipientRuntime: recipient } : {}),
      ...(changed
        ? {
            reason:
              "Recipient opened another native conversation; this question remains bound to its original conversation.",
          }
        : recipient?.state === "offline"
          ? {
              reason:
                "Recipient runtime is offline. No answer has been received.",
            }
          : held
            ? { reason: held }
            : recipient?.kind !== "codex" &&
                (recipient?.delivery === "poll" ||
                  recipient?.delivery === "unavailable")
              ? {
                  reason:
                    "No actual peer reply has arrived. Automatic delivery is unavailable; the recipient must call harbor_inbox in its own native conversation.",
                }
              : { reason: "The peer has not answered yet." }),
    };
  }

  async wait(
    terminalId: string,
    requestId: string,
    waitMs: number,
    signal?: AbortSignal,
  ): Promise<PeerAnswer> {
    z.number().int().min(0).max(PEER_LONG_WAIT_MS).parse(waitMs);
    this.abandoned.delete(requestId);
    const current = this.result(terminalId, requestId, false);
    const session = this.runtime(terminalId)?.sessionId;
    const incoming = () =>
      this.undelivered(terminalId, session).filter(
        (item) => item.replyToId !== requestId,
      );
    let released = "";
    const answer = (consume: boolean): PeerAnswer => {
      const result = this.result(terminalId, requestId, consume);
      const said = consume && result.status === "pending" ? incoming() : [];
      return {
        ...result,
        ...(result.status === "pending" && released ? { reason: released } : {}),
        ...(said.length
          ? {
              incoming: said.map((item) =>
                this.mailbox.consumeMessage(terminalId, item.id, session),
              ),
            }
          : {}),
      };
    };
    const recipientId = current.message.recipient.terminalId;
    if (
      current.status !== "pending" ||
      !waitMs ||
      signal?.aborted ||
      incoming().length ||
      // One that waits as well gets an ordinary question at once instead.
      (recipientId &&
        this.waiting.get(recipientId)?.size &&
        !ordinaryPeerMessage(current.message))
    )
      return answer(!signal?.aborted);
    const waiting = this.waiting.get(terminalId) || new Set<string>();
    if (waiting.has(requestId))
      throw new Error("이 질문의 답변을 이미 기다리고 있습니다.");
    this.waiting.set(terminalId, waiting);
    waiting.add(requestId);
    try {
      await new Promise<void>((done) => {
        const finish = () => {
          clearTimeout(timer);
          this.off("change", changed);
          this.off("release", stepIn);
          this.off("held", held);
          signal?.removeEventListener("abort", finish);
          done();
        };
        const stepIn = (id: string) => {
          if (id !== terminalId) return;
          released =
            "The user pressed Enter in your terminal. See what they say before you go on; the question stays open, and its answer reaches you later.";
          finish();
        };
        const held = (id: string) => {
          if (id === recipientId && this.stuck(id)) finish();
        };
        const changed = () => {
          try {
            if (
              this.result(terminalId, requestId, false).status !== "pending" ||
              incoming().length
            )
              finish();
          } catch {
            finish();
          }
        };
        const timer = setTimeout(finish, waitMs);
        this.on("change", changed);
        this.on("release", stepIn);
        this.on("held", held);
        signal?.addEventListener("abort", finish, { once: true });
        changed();
        if (signal?.aborted) finish();
      });
      return answer(!signal?.aborted);
    } finally {
      waiting.delete(requestId);
      if (!waiting.size) this.waiting.delete(terminalId);
      this.emit("change");
    }
  }

  async poll(
    terminalId: string,
    sessionId: string | undefined,
    waitMs: number,
    signal?: AbortSignal,
  ) {
    z.number().int().min(0).max(25000).parse(waitMs);
    const current = this.events(terminalId, sessionId);
    if (current.messages.length || current.reason || !waitMs || signal?.aborted)
      return current;
    await new Promise<void>((done) => {
      const finish = () => {
        clearTimeout(timer);
        this.off("change", changed);
        signal?.removeEventListener("abort", finish);
        done();
      };
      const changed = () => {
        const next = this.events(terminalId, sessionId);
        if (next.messages.length || next.reason) finish();
      };
      const timer = setTimeout(finish, waitMs);
      this.on("change", changed);
      signal?.addEventListener("abort", finish, { once: true });
      changed();
      if (signal?.aborted) finish();
    });
    return this.events(terminalId, sessionId);
  }
}
