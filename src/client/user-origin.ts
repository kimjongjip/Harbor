import type { MessageItem } from "../shared/types";
import {
  classifyUserMessage,
  type UserMessageOrigin,
} from "../shared/user-message-origin";

export interface UserMessageView {
  origin?: UserMessageOrigin;
  text: string;
  detail?: string;
  /** Above the text on the CLI's screen. */
  head?: string;
  hidden?: boolean;
}

const views = new WeakMap<MessageItem, { text: string; view: UserMessageView }>();

/** Server-classified origin, or the same exact-marker check for items an
 * older backend still sends with raw CLI tags. Display only. */
export function userMessageView(item: MessageItem): UserMessageView {
  if (item.kind !== "user") return { text: item.text };
  if (item.origin)
    return { origin: item.origin, text: item.text, detail: item.detail, head: item.head };
  const cached = views.get(item);
  if (cached?.text === item.text) return cached.view;
  const result = classifyUserMessage(item.text);
  const view: UserMessageView = result.origin
    ? {
        origin: result.origin,
        text: result.text,
        detail: result.detail,
        head: result.head,
        hidden: result.hidden,
      }
    : { text: item.text };
  views.set(item, { text: item.text, view });
  return view;
}

const labels = {
  command: "명령",
  "command-output": "출력",
  notification: "알림",
  interrupt: "중단",
  channel: "받은 메시지",
  system: "시스템",
} as const;
/** Who/what produced a non-typed record, for its header in place of "나". */
export function userOriginLabel(view: UserMessageView): string {
  if (!view.origin) return "나";
  // Who speaks is all there is to say about a message.
  return view.origin === "channel" && view.detail
    ? view.detail
    : labels[view.origin];
}

/** What the CLI's screen shows of a message that began a turn or came into one:
 * the user's words, or what another session said as Harbor entered it. */
export function promptOnScreen(item: MessageItem): string | undefined {
  if (item.kind !== "user") return;
  const view = userMessageView(item);
  if (!view.origin) return item.text;
  return view.head ? `${view.head}\n\n${view.text}` : undefined;
}

/** A prompt the person actually typed into the CLI. */
export const typedPrompt = (item: MessageItem) =>
  item.kind === "user" && !userMessageView(item).origin;
