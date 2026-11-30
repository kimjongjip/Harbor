import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  SIDE_QUESTION_LIMIT,
  type SideBinding,
  type SideChat,
  type SideMessage,
} from "../shared/side-question.js";
import type { SideQuestions } from "./side-question.js";

/** Kept per terminal; a full list asks the user to delete one instead of dropping it. */
export const SIDE_CHATS_PER_TERMINAL = 20;
export const SIDE_CHATS_TOTAL = 100;
// The side request allows 100,000 characters in total, so a chat stops
// growing before a question could be refused for its length.
export const SIDE_CHAT_CHARACTERS = 90000;
const STORE_CHARACTERS = 3000000;
const FILE_BYTES = 32 * 1024 * 1024;
const REPLY_TIMEOUT = 180000;

const messageSchema = z
  .object({
    role: z.enum(["user", "assistant"]),
    text: z.string().min(1).max(64000),
  })
  .strict();
const chatSchema = z
  .object({
    id: z.string().uuid(),
    terminalId: z.string().min(1).max(256),
    provider: z.enum(["claude", "codex", "antigravity"]),
    createdAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
    messages: z.array(messageSchema).max(100),
    pending: z
      .object({
        text: z.string().min(1).max(SIDE_QUESTION_LIMIT),
        startedAt: z.number().int().nonnegative(),
      })
      .strict()
      .optional(),
    failed: z
      .object({
        text: z.string().min(1).max(SIDE_QUESTION_LIMIT),
        error: z.string().max(500),
        at: z.number().int().nonnegative(),
      })
      .strict()
      .optional(),
    model: z.string().max(200).optional(),
    contextMissing: z.boolean().optional(),
  })
  .strict();
export const sideChatSend = z
  .object({
    chatId: z.string().uuid().optional(),
    text: z
      .string()
      .max(SIDE_QUESTION_LIMIT)
      .refine((text) => Boolean(text.trim()), "옆 질문을 입력하세요."),
  })
  .strict();

const fail = (message: string, status: number) =>
  Object.assign(new Error(message), { status });
const characters = (messages: readonly SideMessage[]) =>
  messages.reduce((n, m) => n + m.text.length, 0);

type Dependencies = {
  /** The terminal's current parent binding; questions always use the live one. */
  binding: (terminalId: string) => SideBinding | undefined;
  ask: SideQuestions;
};

export class SideChats {
  private chats = new Map<string, SideChat>();
  private runs = new Map<string, AbortController>();
  private readonly file?: string;
  constructor(
    directory: string | undefined,
    private deps: Dependencies,
  ) {
    if (!directory) return;
    mkdirSync(directory, { recursive: true });
    this.file = join(directory, "side-chats.json");
    let saved: SideChat[] = [];
    try {
      if (statSync(this.file).size > FILE_BYTES)
        throw new Error("side chat snapshot is too large");
      saved = z
        .object({
          version: z.literal(1),
          chats: z.array(chatSchema).max(SIDE_CHATS_TOTAL),
        })
        .strict()
        .parse(JSON.parse(readFileSync(this.file, "utf8"))).chats;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      // Keep the unreadable copy for the user instead of overwriting it.
      const aside = `${this.file}.unreadable-${Date.now()}`;
      try {
        renameSync(this.file, aside);
      } catch {
        /* the next save still writes a fresh file */
      }
      console.warn(`Side chats could not be read and were moved to ${aside}`);
      return;
    }
    const now = Date.now();
    for (const chat of saved) {
      // A reply that was running when Harbor stopped cannot arrive any more.
      if (chat.pending) {
        chat.failed = {
          text: chat.pending.text,
          error: "Harbor가 다시 시작되어 답변을 받지 못했습니다. 다시 보내세요.",
          at: now,
        };
        delete chat.pending;
      }
      this.chats.set(chat.id, chat);
    }
  }

  list(terminalId: string): SideChat[] {
    return [...this.chats.values()]
      .filter((chat) => chat.terminalId === terminalId)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /** Starts the reply in the background and returns the chat at once, so a
   * closed panel or a reloaded view never cancels or loses the question. */
  send(
    terminalId: string,
    input: z.infer<typeof sideChatSend>,
    authorize: () => void,
  ): SideChat {
    authorize();
    const binding = this.deps.binding(terminalId);
    if (!binding)
      throw fail(
        "Codex·Claude·Antigravity가 실행 중인 연결된 터미널에서만 옆 질문을 보낼 수 있습니다.",
        409,
      );
    let chat = input.chatId ? this.chats.get(input.chatId) : undefined;
    if (input.chatId && chat?.terminalId !== terminalId)
      throw fail("옆 대화를 찾지 못했습니다. 목록을 다시 확인하세요.", 404);
    if (chat?.pending)
      throw fail("이 옆 대화는 답변을 기다리는 중입니다.", 409);
    const messages: SideMessage[] = [
      ...(chat?.messages || []),
      { role: "user", text: input.text },
    ];
    if (characters(messages) > SIDE_CHAT_CHARACTERS)
      throw fail("이 옆 대화가 너무 길어졌습니다. 새 옆 대화를 시작하세요.", 413);
    if (!chat) {
      if (this.list(terminalId).length >= SIDE_CHATS_PER_TERMINAL)
        throw fail(
          `옆 대화는 터미널마다 ${SIDE_CHATS_PER_TERMINAL}개까지 보관합니다. 지난 옆 대화를 지운 뒤 새로 시작하세요.`,
          409,
        );
      if (this.chats.size >= SIDE_CHATS_TOTAL)
        throw fail(
          `옆 대화는 모두 ${SIDE_CHATS_TOTAL}개까지 보관합니다. 지난 옆 대화를 지운 뒤 새로 시작하세요.`,
          409,
        );
    }
    let stored = input.text.length;
    for (const other of this.chats.values())
      stored += characters(other.messages);
    if (stored > STORE_CHARACTERS)
      throw fail(
        "보관한 옆 대화가 너무 많습니다. 지난 옆 대화를 지운 뒤 다시 보내세요.",
        409,
      );
    const now = Date.now();
    if (!chat) {
      chat = {
        id: randomUUID(),
        terminalId,
        provider: binding.provider,
        createdAt: now,
        updatedAt: now,
        messages: [],
      };
      this.chats.set(chat.id, chat);
    }
    chat.pending = { text: input.text, startedAt: now };
    delete chat.failed;
    chat.updatedAt = now;
    this.save();
    this.run(chat.id, binding, messages, authorize);
    return chat;
  }

  private run(
    id: string,
    binding: SideBinding,
    messages: SideMessage[],
    authorize: () => void,
  ) {
    const controller = new AbortController();
    this.runs.set(id, controller);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, REPLY_TIMEOUT);
    timer.unref();
    const settle = (change: (chat: SideChat) => void) => {
      clearTimeout(timer);
      // A cancelled or deleted chat no longer owns this run.
      if (this.runs.get(id) !== controller) return;
      this.runs.delete(id);
      const chat = this.chats.get(id);
      if (!chat) return;
      change(chat);
      delete chat.pending;
      chat.updatedAt = Date.now();
      this.save();
    };
    void Promise.resolve()
      .then(() =>
        this.deps.ask(
          this.chats.get(id)!.terminalId,
          { binding, messages },
          controller.signal,
          authorize,
          id,
        ),
      )
      .then(
        (reply) =>
          settle((chat) => {
            chat.messages = [
              ...messages,
              { role: "assistant", text: reply.text },
            ];
            chat.provider = binding.provider;
            const model = [reply.model, reply.effort].filter(Boolean).join(" · ");
            if (model) chat.model = model.slice(0, 200);
            else delete chat.model;
            chat.contextMissing = !reply.context;
          }),
        (error: unknown) =>
          settle((chat) => {
            chat.failed = {
              text: messages.at(-1)!.text,
              error: (timedOut
                ? "3분 안에 답이 오지 않아 멈췄습니다. 다시 보내세요."
                : (error as Error)?.message || "옆 질문을 보내지 못했습니다."
              ).slice(0, 500),
              at: Date.now(),
            };
          }),
      );
  }

  cancel(terminalId: string, id: string, authorize: () => void): SideChat {
    authorize();
    const chat = this.owned(terminalId, id);
    const run = this.runs.get(id);
    if (!run || !chat.pending) return chat;
    this.runs.delete(id);
    chat.failed = {
      text: chat.pending.text,
      error: "옆 질문을 취소했습니다.",
      at: Date.now(),
    };
    delete chat.pending;
    chat.updatedAt = Date.now();
    this.save();
    run.abort();
    return chat;
  }

  remove(terminalId: string, id: string, authorize: () => void) {
    authorize();
    this.owned(terminalId, id);
    this.drop(id);
    this.save();
  }

  /** Forget the chats of a terminal the user closed. */
  forget(terminalId: string) {
    const ids = this.list(terminalId).map((chat) => chat.id);
    for (const id of ids) this.drop(id);
    if (ids.length) this.save();
  }

  /** At startup, forget chats of terminals that no longer exist. */
  retain(terminalIds: ReadonlySet<string>) {
    let changed = false;
    for (const chat of [...this.chats.values()])
      if (!terminalIds.has(chat.terminalId)) {
        this.drop(chat.id);
        changed = true;
      }
    if (changed) this.save();
  }

  private owned(terminalId: string, id: string) {
    const chat = this.chats.get(id);
    if (!chat || chat.terminalId !== terminalId)
      throw fail("옆 대화를 찾지 못했습니다. 목록을 다시 확인하세요.", 404);
    return chat;
  }

  private drop(id: string) {
    const run = this.runs.get(id);
    this.runs.delete(id);
    this.chats.delete(id);
    run?.abort();
  }

  private save() {
    if (!this.file) return;
    const temporary = `${this.file}.tmp`;
    writeFileSync(
      temporary,
      JSON.stringify({ version: 1, chats: [...this.chats.values()] }),
      { mode: 0o600 },
    );
    renameSync(temporary, this.file);
  }
}
