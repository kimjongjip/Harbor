import { EventEmitter } from "node:events";
import { z } from "zod";
import type { LiveAnswerPiece } from "../shared/live-answer.js";

const longest = 128_000;
/** More than one text can wait for its place in the saved record. */
const kept = 8;
/** The CLI's own screen has a finished one at once. */
const doneMs = 3000;

export const liveRequest = z.object({
  sessionId: z.string().min(1).max(256),
  texts: z
    .array(
      z.object({
        id: z.string().min(1).max(200),
        from: z.number().int().min(0).max(longest),
        text: z.string().max(longest),
        done: z.boolean().optional(),
        gone: z.boolean().optional(),
      }),
    )
    .max(kept),
});

interface Answer {
  text: string;
  doneAt?: number;
}

/** The texts Claude is writing, kept in memory only: a window that opens in
 * the middle of one shows it from its beginning. */
export class LiveAnswers extends EventEmitter {
  private terminals = new Map<string, { sessionId: string; answers: Map<string, Answer> }>();

  /** How much of each text Harbor has now; the sender goes on from there. */
  append(terminalId: string, value: unknown): { have: Record<string, number> } {
    const { sessionId, texts } = liveRequest.parse(value);
    let own = this.terminals.get(terminalId);
    if (own?.sessionId !== sessionId) this.terminals.set(terminalId, (own = { sessionId, answers: new Map() }));
    const have: Record<string, number> = {};
    for (const { id, from, text, done, gone } of texts) {
      const known = own.answers.get(id);
      if (gone) {
        own.answers.delete(id);
        this.emit("piece", terminalId, sessionId, { answer: id, from: 0, text: "", gone } satisfies LiveAnswerPiece);
        continue;
      }
      const before = known?.text.length ?? 0;
      have[id] = before;
      // A piece before it is missing: the whole text is asked for.
      if (from > before) {
        have[id] = 0;
        continue;
      }
      const whole = (known?.text.slice(0, from) ?? "") + text;
      if (whole.length > longest) continue;
      own.answers.delete(id);
      own.answers.set(id, { text: whole, ...(done ? { doneAt: Date.now() } : {}) });
      have[id] = whole.length;
      this.emit("piece", terminalId, sessionId, {
        answer: id,
        from,
        text,
        ...(done ? { done } : {}),
      } satisfies LiveAnswerPiece);
    }
    while (own.answers.size > kept) own.answers.delete(own.answers.keys().next().value!);
    return { have };
  }

  /** Each text from its beginning, for a window that joins now. */
  list(terminalId: string): { sessionId: string; pieces: LiveAnswerPiece[] } | undefined {
    const own = this.terminals.get(terminalId);
    if (!own) return;
    for (const [id, { doneAt }] of own.answers)
      if (doneAt !== undefined && Date.now() - doneAt > doneMs) own.answers.delete(id);
    return {
      sessionId: own.sessionId,
      pieces: [...own.answers].map(([answer, { text, doneAt }]) => ({
        answer,
        from: 0,
        text,
        ...(doneAt !== undefined ? { done: true } : {}),
      })),
    };
  }

  clear(terminalId: string) {
    this.terminals.delete(terminalId);
  }
}
