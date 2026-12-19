/**
 * Answers the few terminal queries a Windows console session asks at startup,
 * in the backend, for terminals running in this PC's ConPTY.
 *
 * - ConPTY asks for the terminal's identity (DA1, `ESC [ c`) as it starts.
 * - Codex asks whether bracketed paste (mode 2004) and Win32 input reports
 *   (mode 9001) are recognised. Only with both does it switch its console to
 *   VT input, where a paste arrives as one paste event. Otherwise it guesses a
 *   paste from how fast keys arrive. Since Codex 0.179 that guess splits a
 *   multi-line paste at each line, so a long paste is typed in full instead of
 *   becoming "[Pasted Content N chars]", and its line breaks can be lost.
 *
 * xterm.js reports mode 9001 as unrecognised, and a terminal restored when
 * Harbor starts has no viewer to answer at all. Answering here covers both.
 * Mode 9001 is reported as recognised but reset, as Windows Terminal does;
 * keys still arrive as xterm sends them, so typing is unchanged.
 * Answered queries are removed from the output, so a viewer never answers
 * them a second time. Everything else passes through byte for byte.
 */
export class ConsoleQueryResponder {
  private mode: "text" | "escape" | "csi" | "string" = "text";
  private pending = "";
  private escaped = false;
  /** The string kind (OSC ends with BEL as well as ST). */
  private osc = false;
  private bracketedPaste = false;

  consume(data: string): { output: string; replies: string[] } {
    const output: string[] = [],
      replies: string[] = [];
    for (const char of data) {
      if (this.mode === "text") {
        if (char === "\x1b") {
          this.mode = "escape";
          this.pending = char;
        } else {
          output.push(char);
          if ("\x90\x98\x9d\x9e\x9f".includes(char)) this.enterString(char === "\x9d");
        }
      } else if (this.mode === "escape") {
        this.pending += char;
        if (char === "[") {
          this.mode = "csi";
          continue;
        }
        if (char === "\x1b") {
          // ESC ESC: the first one stands alone; the second may start a query.
          output.push("\x1b");
          this.pending = char;
          continue;
        }
        output.push(this.pending);
        this.pending = "";
        if ("]P_^X".includes(char)) this.enterString(char === "]");
        else this.mode = "text";
      } else if (this.mode === "csi") {
        this.pending += char;
        const code = char.charCodeAt(0);
        if (code >= 0x40 && code <= 0x7e) {
          const reply = this.answer(this.pending);
          if (reply) replies.push(reply);
          else output.push(this.pending);
          this.pending = "";
          this.mode = "text";
        } else if (code < 0x20 || code > 0x7e || this.pending.length > 48) {
          // Not a query this class knows: pass it on unchanged. An ESC here
          // ends the broken sequence and may start the next one.
          if (char === "\x1b") {
            output.push(this.pending.slice(0, -1));
            this.pending = char;
            this.mode = "escape";
          } else {
            output.push(this.pending);
            this.pending = "";
            this.mode = "text";
          }
        }
      } else {
        // OSC, DCS, APC, PM and SOS payloads stay verbatim: bytes inside them
        // that look like a query must never be answered.
        output.push(char);
        if (
          char === "\x18" ||
          char === "\x1a" ||
          char === "\x9c" ||
          (this.osc && char === "\x07") ||
          (this.escaped && char === "\\")
        ) {
          this.mode = "text";
          this.escaped = false;
        } else this.escaped = char === "\x1b";
      }
    }
    return { output: output.join(""), replies };
  }
  /** Output held at the end of a stream (an unfinished sequence). */
  flush() {
    const pending = this.pending;
    this.pending = "";
    this.mode = "text";
    this.escaped = false;
    return pending;
  }
  private enterString(osc: boolean) {
    this.mode = "string";
    this.osc = osc;
    this.escaped = false;
  }
  private answer(sequence: string) {
    // Track bracketed paste from the mode switches the program sends.
    const modes = /^\x1b\[\?([\d;]+)([hl])$/.exec(sequence);
    if (modes) {
      if (modes[1].split(";").includes("2004")) this.bracketedPaste = modes[2] === "h";
      return undefined;
    }
    if (sequence === "\x1b[c" || sequence === "\x1b[0c") return "\x1b[?1;2c";
    if (sequence === "\x1b[?2004$p")
      return `\x1b[?2004;${this.bracketedPaste ? 1 : 2}$y`;
    if (sequence === "\x1b[?9001$p") return "\x1b[?9001;2$y";
    return undefined;
  }
}
