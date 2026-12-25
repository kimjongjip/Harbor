import type { PromptView } from "../shared/cli-prompt-input.js";

export interface MessageScreen extends PromptView {
  /** The program asked for bracketed paste (mode 2004). */
  bracketedPaste: boolean;
  /** Codex's panel for a question of its own is open: what is typed now
   * becomes the answer to that question. */
  answering?: boolean;
}
export interface MessageSubmission {
  text: string;
  /** An AI CLI, not a shell or another program. */
  cli: boolean;
  /** The sender's own guess, used only when the screen has not seen the mode. */
  bracketed: boolean;
  /** The terminal's current screen, or undefined when it cannot be read. */
  screen(): Promise<MessageScreen | undefined>;
  write(data: string): void;
  /** Throws when the sender may no longer write to this terminal. */
  check(): void;
}

const ENTER_AFTER_PASTE = 200;
const POLL = 40;
const PASTE_SHOWN_LIMIT = 2500;
const ENTERS = 3;
/** Shift+→, "main prompt" in Codex's panel. The question stays open. */
const MAIN_PROMPT = "\x1b[1;2C";
const delay = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/**
 * A text ending in "@file" or "$name" leaves the CLI's list open, where Enter
 * picks an entry instead of sending. A final "\" turns Enter into a line
 * break in Claude Code. A space ends both, and the CLIs trim it on sending.
 */
export const endsInCompletion = (text: string) => /(?:[@$]\S*|\\)$/.test(text);

/**
 * Enters a message in a CLI's input box and sends it.
 *
 * Writing Enter is not proof of sending: a CLI can take it as a line break or
 * as a choice from an open list, and the text then stays in the box. The box
 * empties at once when a message is sent, even while the AI works or a slow
 * hook runs. So the box is read after each Enter, and only while it still
 * holds text is Enter pressed again. The text is never written twice. Nobody
 * else can type meanwhile: the sender holds the terminal's control. A dialog
 * hides the box, so a repeated Enter can never answer one.
 *
 * Returns "left" when the text is still in the box after every attempt.
 */
export async function submitMessage(
  message: MessageSubmission,
): Promise<"sent" | "left"> {
  let before = await message.screen();
  message.check();
  if (message.cli && before?.answering) {
    message.write(MAIN_PROMPT);
    const left = Date.now();
    while (before?.answering && Date.now() - left < PASTE_SHOWN_LIMIT) {
      await delay(POLL);
      before = await message.screen();
      message.check();
    }
    if (before?.answering)
      throw new Error(
        "PC에 Codex의 질문 창이 열려 있어 보내지 않았습니다. 그 창을 닫은 뒤 다시 보내세요.",
      );
  }
  const bracketed = before?.bracketedPaste || message.bracketed;
  if (!bracketed && message.text.includes("\n"))
    throw new Error(
      "현재 프로그램이 여러 줄 붙여넣기를 지원하지 않습니다. 한 줄씩 보내세요.",
    );
  const text =
    message.cli && endsInCompletion(message.text)
      ? message.text + " "
      : message.text;
  const started = Date.now();
  message.write(bracketed ? `\x1b[200~${text}\x1b[201~` : text);
  await delay(ENTER_AFTER_PASTE);
  message.check();

  // Without a readable box (a shell, an open dialog) Enter is pressed once.
  let shown = false,
    lag = ENTER_AFTER_PASTE;
  if (message.cli && before && before.state !== "unknown")
    while (Date.now() - started < PASTE_SHOWN_LIMIT) {
      const now = await message.screen();
      message.check();
      if (now?.state === "draft" && now.text !== before.text) {
        shown = true;
        lag = Date.now() - started;
        break;
      }
      await delay(POLL);
      message.check();
    }

  // A slow connection shows the result late: wait longer before repeating.
  const patience = Math.min(2000, Math.max(700, lag * 3));
  for (let press = 1; ; press++) {
    message.write("\r");
    if (!shown) return "sent";
    const pressed = Date.now();
    // Two readings in a row: one can catch the CLI halfway through a redraw.
    let gone = 0;
    while (gone < 2 && Date.now() - pressed < patience) {
      await delay(POLL);
      const now = await message.screen();
      // What was there before counts as empty: a placeholder drawn as text.
      gone =
        now?.state === "draft" && now.text !== before!.text ? 0 : gone + 1;
    }
    if (gone) return "sent";
    if (press === ENTERS) return "left";
    message.check();
  }
}
