import type { MobileConversationPage } from "../../shared/mobile";
import { questionReply } from "../../shared/user-message-origin";
import { typedPrompt } from "../user-origin";

type Item = MobileConversationPage["items"][number];

/** A question the AI asked while it went on with its work. */
export interface OpenQuestion {
  id: string;
  title: string;
  options: string[];
}

const lines = (text: string) => `\n${text.replace(/\r\n?/g, "\n")}\n`.replace(/[ \t]+\n/g, "\n");
/** An answer names its question, in the terminal as well as from here. */
const answers = (text: string, title: string) =>
  lines(text).includes(`\nRe: ${lines(title).trim()}\n`);

/** Those without an answer, oldest first. Codex itself forgets them with the
 * next message, whatever it says; here they stay until they are answered,
 * closed, or left behind by a new turn. */
export function openQuestions(
  items: readonly Item[],
  sent: readonly { text: string }[] = [],
): OpenQuestion[] {
  let open: (OpenQuestion & { turnId?: string })[] = [];
  for (const item of items) {
    if (item.questions)
      open.push(
        ...item.questions.map(({ title, options }, at) => ({
          id: `${item.id}:${at}`,
          title,
          options: options ?? [],
          turnId: item.turnId,
        })),
      );
    if (!open.length || !typedPrompt(item)) continue;
    const left = open.filter(({ title }) => !answers(item.text, title));
    open =
      left.length < open.length || item.midTurn
        ? left
        : left.filter(({ turnId }) => turnId === item.turnId);
  }
  return open
    .filter(({ title }) => !sent.some(({ text }) => answers(text, title)))
    .map(({ id, title, options }) => ({ id, title, options }));
}

/** One message with all the answers, in the form Codex shows them in. */
export const answerMessage = (said: readonly { title: string; answer: string }[]) =>
  said.map(({ title, answer }) => questionReply(title, answer.trim())).join("\n\n");

const key = "harbor.mobile.questions.closed";
/** The questions the user does not want to answer, on this phone. */
export function closedQuestions(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(saved) ? saved.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}
export function closeQuestion(closed: readonly string[], id: string): string[] {
  const next = [...closed.filter((one) => one !== id), id].slice(-200);
  try {
    localStorage.setItem(key, JSON.stringify(next));
  } catch {
    // It stays closed until the app is opened again.
  }
  return next;
}
