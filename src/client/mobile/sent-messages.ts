import type { MobileConversationPage } from "../../shared/mobile";
import { typedPrompt } from "../user-origin";

type Item = MobileConversationPage["items"][number];

/** Sent from this phone, and not in the saved conversation yet: a CLI writes a
 * message down only when it takes it into its work, which can be minutes later. */
export interface SentMessage {
  id: string;
  terminalId: string;
  sessionId: string;
  text: string;
  /** Sent while the AI worked. */
  during: boolean;
  /** The newest message the chat had then: the saved one comes after it. */
  after?: string;
}

// A picture's path becomes "[Image #1]" in Claude's record, with the quotes
// Harbor puts around it.
const plain = (text: string) =>
  text
    .replace(/\[Image #\d+\]|\s?(["'])[^"'\n]*\.(?:png|jpe?g|gif|webp)\1|(?:^|\s)\S+\.(?:png|jpe?g|gif|webp)\b/gi, "")
    .replace(/\s+/g, "");

/** Those the conversation does not hold yet, oldest first. A saved message
 * answers for one of them, or for all whose words it joins. */
export function stillWaiting(
  sent: SentMessage[],
  items: Item[],
  key: (item: Item) => string,
): SentMessage[] {
  const taken = new Set<string>();
  const left = sent.filter((message) => {
    const at = message.after ? items.findIndex((item) => key(item) === message.after) : -1;
    // The chat began anew since then, so it was saved in the part before.
    if (message.after && at < 0) return !items.length;
    const said = plain(message.text);
    const saved = items
      .slice(at + 1)
      .find((item) => typedPrompt(item) && !taken.has(key(item)) && plain(item.text).includes(said));
    if (saved && plain(saved.text) === said) taken.add(key(saved));
    return !saved;
  });
  return left.length === sent.length ? sent : left;
}

/** Those that the AI's own record names as waiting. From then on it tells what
 * becomes of them. */
export const heldBack = (sent: SentMessage[], queued: string[]) =>
  sent.filter((message) => queued.some((text) => plain(text) === plain(message.text)));
