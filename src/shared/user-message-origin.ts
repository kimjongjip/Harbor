import { parsePeerPrompt, peerPromptOnScreen } from "./peer-message.js";

/** Non-typed records that native CLIs store as "user" messages. */
export type UserMessageOrigin =
  | "command"
  | "command-output"
  | "notification"
  | "interrupt"
  | "channel"
  | "system";

export interface ClassifiedUserMessage {
  /** Undefined means the person typed this prompt. */
  origin?: UserMessageOrigin;
  /** Display text; the stored record is never changed. */
  text: string;
  detail?: string;
  /** What the CLI's screen shows above the text. */
  head?: string;
  /** The native CLI answers this record as a new turn. */
  startsTurn: boolean;
  /** Pure model-facing boilerplate (caveats, reminders) with nothing to show. */
  hidden?: boolean;
}

// Claude 2.1.295+ labels typed prompts; other kinds are generated input.
const typedOrigins = new Set([
  "human",
  "voice-call",
  "suggestion",
  "composer",
  "person",
]);
const generatedOrigins: Record<string, UserMessageOrigin> = {
  "task-notification": "notification",
  channel: "channel",
  peer: "channel",
  "auto-continuation": "system",
  plugin: "system",
  coordinator: "system",
  "observer-activity": "system",
};

const ansi = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const inner = (text: string, name: string) =>
  new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(text)?.[1];
const clean = (value: string | undefined) =>
  (value || "").replace(ansi, "").trim();
const attribute = (tag: string, name: string) =>
  new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

/** Claude 2.1.35x marks a pasted text for the model, with an id of its own.
 * The person only pasted what is inside. */
const pasted = /\n*<pasted_content id="([^"\n]{1,64})">\n?([\s\S]*?)\n?<\/pasted_content(?: id="\1")?>\n*/g;
export const withoutPasteMarks = (raw: string) =>
  raw.includes("<pasted_content ")
    ? raw.replace(pasted, "\0$2\0").replace(/\0+/g, "\n\n").replace(/^\n+|\n+$/g, "")
    : raw;
const typed = (raw: string): ClassifiedUserMessage => ({
  text: withoutPasteMarks(raw),
  startsTurn: true,
});

// Exact first lines of Harbor's own Codex peer/research deliveries.
const harborCodexPrefixes = [
  "The user asked you to prepare a research proposal from this native conversation.",
  "This is an assignment from a user-started Harbor research lab",
  "Your research peer replied.",
  "Your research peer asks you to resolve a research uncertainty together.",
  "A Harbor peer session replied to your earlier message.",
  "A Harbor peer session has a question about your current work.",
];

function harborEnvelope(text: string): ClassifiedUserMessage | undefined {
  if (!harborCodexPrefixes.some((prefix) => text.startsWith(prefix))) return;
  const newline = text.indexOf("\n{");
  if (newline < 0) return;
  try {
    const envelope = JSON.parse(text.slice(newline + 1));
    if (!envelope || typeof envelope.messageId !== "string") return;
    const sender =
      typeof envelope.from?.title === "string" ? envelope.from.title : "";
    return {
      origin: "channel",
      text:
        typeof envelope.text === "string" && envelope.text.trim()
          ? envelope.text.trim()
          : text.slice(0, newline),
      ...(sender ? { detail: sender } : {}),
      startsTurn: true,
    };
  } catch {
    return;
  }
}

/** What another session said, or the user from the message box. */
function peerPrompt(text: string): ClassifiedUserMessage | undefined {
  const said = parsePeerPrompt(text);
  return (
    said && {
      origin: "channel",
      text: said.text,
      head: said.head,
      ...(said.from ? { detail: said.from } : {}),
      startsTurn: true,
    }
  );
}

/** A prompt on a CLI's screen, wrapped or cut there, that nobody typed. */
export const generatedPrompt = (text: string) =>
  peerPromptOnScreen(text) || harborCodexPrefixes.some((prefix) => text.startsWith(prefix)) || !!classifyUserMessage(text).origin;

/** An answer to a question that the AI asked, as Codex prints it. */
export const questionReply = (question: unknown, answer: string) =>
  typeof question === "string" && question.trim() ? `Re: ${question.trim()}\n\n${answer}` : answer;

/** Codex stores the user's answer to a question of its own as JSON in this
 * tag, and shows it as `Re: question` with the answer below. */
export function codexQuestionReply(text: string): string | undefined {
  const body =
    /^\s*<send_user_message_question_reply>([\s\S]*)<\/send_user_message_question_reply>\s*$/.exec(
      text,
    )?.[1];
  if (!body) return;
  try {
    const replies: unknown = JSON.parse(body);
    if (!Array.isArray(replies) || !replies.length) return;
    if (replies.some((reply) => typeof reply?.answer !== "string")) return;
    return replies.map(({ question, answer }) => questionReply(question, answer)).join("\n\n");
  } catch {
    return;
  }
}

/**
 * Classify a stored user record for display. Typed prompts keep their text;
 * slash commands, command output, background notices, interrupts and channel
 * deliveries are recognized only from their exact CLI/Harbor markers.
 */
export function classifyUserMessage(
  raw: string,
  originKind?: unknown,
): ClassifiedUserMessage {
  const text = raw.trim();
  const peer = peerPrompt(withoutPasteMarks(text));
  if (peer) return peer;
  if (typeof originKind === "string") {
    if (typedOrigins.has(originKind)) return typed(raw);
    const generated = generatedOrigins[originKind];
    if (generated && !/^<(?:task-notification|channel)[\s>]/.test(text))
      return {
        origin: generated,
        text: clean(text) || raw,
        startsTurn: true,
      };
  }
  if (/^<command-(?:name|message)>/.test(text)) {
    const name =
      clean(inner(text, "command-name")) ||
      `/${clean(inner(text, "command-message"))}`;
    const args = clean(inner(text, "command-args"));
    return {
      origin: "command",
      text: [name, args].filter(Boolean).join(" "),
      startsTurn: true,
    };
  }
  if (/^<local-command-caveat>/.test(text))
    return { origin: "system", text: "", startsTurn: false, hidden: true };
  if (/^<local-command-(?:stdout|stderr)>/.test(text))
    return {
      origin: "command-output",
      text: [
        clean(inner(text, "local-command-stdout")),
        clean(inner(text, "local-command-stderr")),
      ]
        .filter(Boolean)
        .join("\n"),
      startsTurn: false,
    };
  if (/^<bash-input>/.test(text))
    return {
      origin: "command",
      text: `! ${clean(inner(text, "bash-input"))}`,
      startsTurn: true,
    };
  if (/^<bash-(?:stdout|stderr)>/.test(text))
    return {
      origin: "command-output",
      text: [
        clean(inner(text, "bash-stdout")),
        clean(inner(text, "bash-stderr")),
      ]
        .filter(Boolean)
        .join("\n"),
      startsTurn: false,
    };
  if (/^<task-notification>/.test(text)) {
    const summary = clean(inner(text, "summary"));
    const status = clean(inner(text, "status"));
    return {
      origin: "notification",
      text: summary || (status ? `백그라운드 작업 ${status}` : "백그라운드 작업 알림"),
      ...(status && summary ? { detail: status } : {}),
      startsTurn: true,
    };
  }
  if (/^\[Request interrupted by user[^\]]*\]$/.test(text))
    return { origin: "interrupt", text, startsTurn: false };
  const channel = /^(<channel(?:\s[^>]*)?>)([\s\S]*)<\/channel>$/.exec(text);
  if (channel) {
    const sender =
      attribute(channel[1], "sender_name") || attribute(channel[1], "source");
    return {
      origin: "channel",
      text: clean(channel[2]),
      ...(sender ? { detail: sender } : {}),
      startsTurn: true,
    };
  }
  if (/^<system-reminder>[\s\S]*<\/system-reminder>$/.test(text))
    return { origin: "system", text: "", startsTurn: false, hidden: true };
  if (/^<user-prompt-submit-hook>/.test(text))
    return {
      origin: "system",
      text: clean(inner(text, "user-prompt-submit-hook")),
      startsTurn: false,
    };
  return harborEnvelope(text) || typed(raw);
}
