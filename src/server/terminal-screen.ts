import { terminalModelFooter } from "../shared/terminal-model-footer.js";
import headless from "@xterm/headless";
import serialize from "@xterm/addon-serialize";
import { TerminalReplay } from "./terminal-replay.js";
import { codexEnding, codexWorkingFooter } from "../shared/codex-working-footer.js";
import { agyWorkingFooter } from "../shared/agy-status-footer.js";
import { claudeTitleRests, claudeTitleWorks, claudeWorkingFooter } from "../shared/claude-working-footer.js";
import { choicesShown, promptView } from "../shared/cli-prompt-input.js";
import { codexQueue } from "../shared/codex-queue.js";
import type { MessageScreen } from "./submit-message.js";
import {
  CODEX_STATUS_ROWS,
  codexStatusTitle,
} from "../shared/codex-status-line.js";
import type { TerminalReplayMetadata } from "../shared/types.js";
import {
  serializeTerminalLinks,
  terminalLinkSuffix,
} from "./terminal-screen-links.js";
import {
  terminalModeSuffix,
  terminalStateSuffix,
} from "./terminal-screen-state.js";
import {
  canSerializeAlternateScreen,
  serializeAlternateScreen,
} from "./terminal-screen-alternate.js";

const { Terminal } = headless;
const { SerializeAddon } = serialize;

/** Current terminal state, independent of the bounded raw-output tail. */
export class TerminalScreen {
  readonly history: TerminalReplay;
  private terminal = new Terminal({
    cols: 100,
    rows: 30,
    scrollback: 2000,
    allowProposedApi: true,
  });
  private serializer = new SerializeAddon();
  private operations: ({ data: string } | { run: () => void })[] = [];
  private draining = false;
  private rawImages = false;
  private prefix = "";
  /** The window title the program set last. */
  private title = "";
  private cursorHidden = false;
  private disposed = false;
  constructor(limit?: number) {
    this.history = new TerminalReplay(limit);
    this.terminal.loadAddon(this.serializer);
    this.terminal.onTitleChange((title) => (this.title = title));
    for (const final of ["h", "l"])
      this.terminal.parser.registerCsiHandler(
        { prefix: "?", final },
        (params) => {
          if (params.includes(25)) this.cursorHidden = final === "l";
          return false;
        },
      );
    // This emulator observes output only. Its device-query replies must never
    // reach the process; the visible terminal is the sole interactive client.
  }
  private schedule<T>(operation: () => T): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.operations.push({
        run: () => {
          try {
            resolve(operation());
          } catch (error) {
            reject(error);
          }
        },
      });
      this.drain();
    });
  }
  private drain() {
    if (this.draining) return;
    this.draining = true;
    while (this.operations.length) {
      const operation = this.operations[0];
      if ("run" in operation) {
        this.operations.shift();
        operation.run();
        continue;
      }
      let count = 0;
      const chunks: string[] = [];
      for (const item of this.operations) {
        if (!("data" in item)) break;
        chunks.push(item.data);
        count++;
      }
      this.operations.splice(0, count);
      this.terminal.write(chunks.join(""), () => {
        this.draining = false;
        this.drain();
      });
      return;
    }
    this.draining = false;
  }
  append(data: string) {
    if (this.disposed) return;
    this.history.append(data);
    const probe = this.prefix + data;
    // Headless xterm does not implement the browser image addon. Keep that
    // protocol's original atomic replay instead of silently discarding images.
    this.rawImages ||= /\x1b(?:\]1337;File=|P|_G)/.test(probe);
    this.prefix = probe.slice(-16);
    this.operations.push({ data });
    this.drain();
  }
  resize(cols: number, rows: number) {
    if (this.disposed || !this.history.resize(cols, rows)) return false;
    void this.schedule(() => this.terminal.resize(cols, rows));
    return true;
  }
  // Read only output preceding a recognizable CLI input prompt. A partially typed
  // or recalled main prompt must never become part of an independent request.
  agyModelSettings() {
    return this.schedule(()=>{
      const b=this.terminal.buffer.active,lines:string[]=[];
      for(let row=Math.max(b.baseY,b.baseY+this.terminal.rows-12);row<Math.min(b.length,b.baseY+this.terminal.rows);row++)
        lines.push(b.getLine(row)?.translateToString(true) || "");
      return terminalModelFooter("antigravity",lines);
    });
  }
  sideContext(): Promise<string> {
    return this.schedule(() => {
      const buffer=this.terminal.buffer.active;
      const rows:string[]=[];
      for(let row=Math.max(0,buffer.baseY+buffer.cursorY-120);row<=buffer.baseY+buffer.cursorY;row++)
        rows.push(buffer.getLine(row)?.translateToString(true) || "");
      let prompt=rows.length-1;
      while(prompt>=0 && !/^\s*[›❯»>](?:\s|$)/u.test(rows[prompt]))prompt--;
      return prompt<0?"":rows.slice(0,prompt).join("\n").trim().slice(-12000);
    });
  }
  snapshot(): Promise<{ data: string; replay: TerminalReplayMetadata }> {
    const raw = this.history.snapshot();
    const pending = this.history.pendingControl();
    const rawImages = this.rawImages;
    return this.schedule(() => {
      const core = (this.terminal as any)._core;
      const normal = core._bufferService.buffers.normal;
      const view = this.terminal.buffer.active;
      const lastCell = view
        .getLine(view.baseY + view.cursorY)
        ?.getCell(this.terminal.cols - 1);
      const emptyPendingWrap =
        view.cursorX === this.terminal.cols &&
        lastCell?.getWidth() !== 0 &&
        !lastCell?.getChars();
      // Designated legacy character sets have no public serialization API.
      // Preserve their original control stream rather than claiming a snapshot.
      if (
        rawImages ||
        emptyPendingWrap ||
        core._charsetService.charset ||
        core._charsetService._charsets.some(Boolean) ||
        core._bufferService.buffer.savedCharset ||
        (this.terminal.buffer.active.type === "alternate" &&
          !canSerializeAlternateScreen(this.terminal)) ||
        (this.terminal.buffer.active.type === "alternate" &&
          (normal.scrollTop !== 0 ||
            normal.scrollBottom !== this.terminal.rows - 1))
      )
        return raw;
      return {
        data:
          serializeTerminalLinks(this.terminal, () =>
            this.serializer.serialize({
              excludeAltBuffer: true,
              excludeModes: true,
            }),
          ) +
          (this.terminal.buffer.active.type === "alternate"
            ? serializeAlternateScreen(this.terminal)
            : "") +
          terminalModeSuffix(this.terminal) +
          terminalStateSuffix(this.terminal) +
          terminalLinkSuffix(this.terminal) +
          pending,
        replay: {
          cols: this.terminal.cols,
          rows: this.terminal.rows,
          resizes: [],
          snapshot: true,
        },
      };
    });
  }
  /** Claude's window title shows a turn or a background agent. */
  get claudeTitleWorks() {
    return claudeTitleWorks(this.title);
  }
  /** It is at rest or asks something. */
  get claudeTitleRests() {
    return claudeTitleRests(this.title);
  }
  /** Claude Code's spinner timer, prompt hint and title: claudeWorkingFooter. */
  claudeWorking() {
    return this.schedule(() =>
      this.disposed
        ? { working: false, prompt: false, rest: false, jobs: false }
        : claudeWorkingFooter(
            this.terminal.buffer.active,
            this.terminal.rows,
            this.title,
          ),
    );
  }
  /** The CLI's input box: empty, a typed draft, or not shown. */
  promptInput() {
    return this.schedule(() =>
      this.disposed
        ? ("unknown" as const)
        : this.prompt().state,
    );
  }
  /** What sending a message needs to know: the input box and paste mode. */
  messageScreen(): Promise<MessageScreen | undefined> {
    return this.schedule(() =>
      this.disposed
        ? undefined
        : {
            ...this.prompt(),
            bracketedPaste: this.terminal.modes.bracketedPasteMode,
            ...(codexQueue(this.rows()).panel ? { answering: true } : {}),
          },
    );
  }
  private prompt() {
    const buffer = this.terminal.buffer.active;
    return promptView(
      buffer,
      this.terminal.rows,
      this.terminal.cols,
      this.cursorHidden ? -1 : buffer.cursorY,
    );
  }
  private rows() {
    const buffer = this.terminal.buffer.active;
    return Array.from(
      { length: this.terminal.rows },
      (_, row) =>
        buffer.getLine(buffer.baseY + row)?.translateToString(true) ?? "",
    );
  }
  /** Whether a turn of AgY runs, undefined when its screen does not tell, and
   * whether it asks the user something. */
  agyState() {
    return this.schedule(() => {
      const rows = this.disposed ? [] : this.rows(),
        working = this.disposed ? false : agyWorkingFooter(rows);
      return { working, asks: working === undefined && choicesShown(rows) };
    });
  }
  /** Something else stands in the place of Codex's input. */
  private codexAsks(rows: readonly string[]) {
    return this.prompt().state === "unknown" && (choicesShown(rows) || codexQueue(rows).panel);
  }
  /** Whether a turn of Codex runs or how the last one ended, whether it asks the
   * user something, and how many of its questions are open. */
  codexState() {
    return this.schedule(() => {
      const rows = this.disposed ? [] : this.rows(),
        working = !this.disposed && codexWorkingFooter(this.terminal.buffer.active, this.terminal.rows);
      return {
        working,
        asks: !this.disposed && !working && this.codexAsks(rows),
        ending: working ? undefined : codexEnding(rows),
        questions: codexQueue(rows).questions,
      };
    });
  }
  /** Codex's full-screen view: whether it is open, shows Codex's status
   * line, and runs a turn. For a Codex whose launch never reached Harbor. */
  codexScreen() {
    return this.schedule(() => {
      const buffer = this.terminal.buffer.active;
      if (this.disposed || buffer.type !== "alternate")
        return { alternate: false, status: false, working: false, asks: false, ending: undefined };
      const working = codexWorkingFooter(buffer, this.terminal.rows);
      const rows: string[] = [];
      const bottom = buffer.baseY + this.terminal.rows - 1;
      for (
        let row = bottom;
        row >= buffer.baseY + Math.max(0, this.terminal.rows - CODEX_STATUS_ROWS);
        row--
      )
        rows.push(buffer.getLine(row)?.translateToString(true) || "");
      const screen = this.rows();
      return {
        alternate: true,
        status:
          this.terminal.modes.bracketedPasteMode &&
          codexStatusTitle(rows) !== null,
        working,
        asks: !working && this.codexAsks(screen),
        ending: working ? undefined : codexEnding(screen),
      };
    });
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    void this.schedule(() => this.terminal.dispose());
  }
}
