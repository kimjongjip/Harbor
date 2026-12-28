import type { MessageItem } from "./types.js";

/**
 * What the AI of a session says to another one, and what comes back, are tool
 * calls in its record. The conversation shows them as what they are: words of
 * the two, in their place among the AI's own (MessageItem kind "talk").
 */

/** Harbor's tools that carry words, as Claude, Codex and AgY name them. */
const talkTool = /^(?:mcp__harbor__)?harbor_(ask|ask_result|send|reply)$/;
const sessionId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const words = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const name = (value: unknown) => {
  const said = words(value);
  return sessionId.test(said) ? "" : said;
};

type Talk = Pick<MessageItem, "kind" | "way" | "text" | "detail">;
const talk = (way: "to" | "from", who: string, text: string): Talk => ({
  kind: "talk",
  way,
  text,
  ...(who ? { detail: who } : {}),
});

/** A question has one id before its answer is in Codex's record and after it,
 * so a page that is read again replaces it in its place. */
export const openQuestionId = (requestId: string) => `ask:${requestId}`;

/** A call of one of them: what the AI says with it, to whom. */
export function talkCall(tool: unknown, input: unknown): Talk | undefined {
  if (typeof tool !== "string" || !talkTool.test(tool)) return;
  const args = (input && typeof input === "object" ? input : {}) as Record<
    string,
    unknown
  >;
  return talk("to", name(args.to), words(args.question) || words(args.text));
}

/** Its result: who answered, and what. Undefined when it is something else,
 * such as an error. */
export function talkResult(
  result: string,
): { id: string; who: string; answers: Talk[] } | undefined {
  if (!/^\s*\{"(?:request|messageId)":/.test(result)) return;
  try {
    const { request, to, incoming } = JSON.parse(result);
    return {
      id: words(request?.requestId),
      who: name(request?.from) || name(to),
      answers: [
        ...(words(request?.answer)
          ? [talk("from", name(request.from), words(request.answer))]
          : []),
        ...(Array.isArray(incoming)
          ? incoming.flatMap((item) =>
              words(item?.text)
                ? [talk("from", name(item.from), words(item.text))]
                : [],
            )
          : []),
      ],
    };
  } catch {
    return;
  }
}

/** Puts the results of such calls in as words, item by item in their order. */
export function talkReader() {
  const calls = new Map<string, MessageItem>();
  return (item: MessageItem): MessageItem[] => {
    const id = item.toolUseId;
    if (item.kind === "talk") {
      const call = { ...item };
      if (id) calls.set(id, call);
      return [call];
    }
    const call = item.kind === "tool" && id ? calls.get(id) : undefined;
    if (!call) return [item];
    call.status = item.status;
    const said = talkResult(item.detail ?? "");
    if (!said) return [item];
    if (said.who) call.detail ??= said.who;
    return said.answers.map((answer, index) => ({
      id: `${item.id}:${index}`,
      ...(item.turnId ? { turnId: item.turnId } : {}),
      ...(item.at ? { at: item.at } : {}),
      ...answer,
    }));
  };
}
