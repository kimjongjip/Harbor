import type { AppState } from "../shared/types.js";

/**
 * The state as the windows get it. Every call of a CLI asks for a new one:
 * its usage several times a minute, its tools, its look into the inbox. Most
 * change nothing that is in it, and a window that gets it again parses all of
 * it and renders the app. The version changes only when the contents do.
 */
export class StateMessages {
  private others = "";
  private mailbox: AppState["mailbox"];
  private mailboxText = "";
  private last = { text: "", version: 0 };
  constructor(private readonly state: () => AppState) {}

  next(): { text: string; version: number } {
    // The mailbox is the largest part by far and seldom changes. It is the
    // same list until then (Mailbox.latest), and its text is kept as long.
    const { mailbox, ...state } = this.state();
    const others = JSON.stringify({ type: "state", state });
    if (others === this.others && mailbox === this.mailbox) return this.last;
    if (mailbox !== this.mailbox) {
      this.mailbox = mailbox;
      this.mailboxText = JSON.stringify(mailbox);
    }
    this.others = others;
    return (this.last = {
      text: mailbox
        ? `${others.slice(0, -2)},"mailbox":${this.mailboxText}}}`
        : others,
      version: this.last.version + 1,
    });
  }
}
