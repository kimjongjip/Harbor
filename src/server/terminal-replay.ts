import type { TerminalReplayMetadata } from "../shared/types.js";

/** Many parts as one text. A part is its length, with the last bit set where
 * it may only be evicted whole. `next` and `from` are the first part that is
 * left and where it begins. */
interface ReplayText {
  text: string;
  parts: Uint32Array;
  next: number;
  from: number;
}
type ReplayBlock = ReplayText | { cols: number; rows: number };
const BLOCK_PARTS = 4096;
const BLOCK_CHARS = 32 * 1024;

/** Bounded terminal history. Escape sequences, including inline images, are evicted whole. */
export class TerminalReplay {
  private blocks: (ReplayBlock | undefined)[] = [];
  private head = 0;
  // The newest parts. A text can still grow here.
  private open: { value: string; atomic: boolean }[] = [];
  private openSize = 0;
  private size = 0;
  private resizeCount = 0;
  private baseCols = 100;
  private baseRows = 30;
  private cols = 100;
  private rows = 30;
  private truncated = false;
  private deferredResize?: { cols: number; rows: number };
  private mode: "text" | "escape" | "csi" | "osc" | "string" = "text";
  private pending = "";
  private dropped = false;
  private escaped = false;
  private prefix = "";
  constructor(private limit = 4 * 1024 * 1024) {}
  resize(cols: number, rows: number) {
    if (
      !Number.isInteger(cols) ||
      !Number.isInteger(rows) ||
      cols < 1 ||
      rows < 1 ||
      (cols === this.cols && rows === this.rows)
    )
      return false;
    this.cols = cols;
    this.rows = rows;
    // Keep image/control strings atomic. A resize received during an unfinished
    // sequence is placed immediately after its terminator, never inside it.
    if (this.mode !== "text") this.deferredResize = { cols, rows };
    else this.pushResize({ cols, rows });
    return true;
  }
  private pushResize(dimensions: { cols: number; rows: number }) {
    this.seal();
    const last = this.blocks.at(-1);
    if (last && "cols" in last) this.blocks[this.blocks.length - 1] = dimensions;
    else {
      this.blocks.push(dimensions);
      this.resizeCount++;
    }
    this.trim();
  }
  /** Full TUI histories contain hundreds of thousands of small ANSI parts. As
   * objects they take ten times the memory of their text. */
  private seal() {
    if (!this.open.length) return;
    this.blocks.push({
      text: this.open.map((part) => part.value).join(""),
      parts: Uint32Array.from(
        this.open,
        (part) => part.value.length * 2 + (part.atomic ? 1 : 0),
      ),
      next: 0,
      from: 0,
    });
    this.open = [];
    this.openSize = 0;
  }
  private capture(value: string) {
    if (this.dropped) return;
    if (this.pending.length + value.length > this.limit) {
      this.pending = "";
      this.dropped = true;
      this.truncated = true;
    } else this.pending += value;
  }
  private push(value: string, atomic = false) {
    if (!value) return;
    const last = this.open.at(-1);
    if (
      !atomic &&
      last &&
      !last.atomic &&
      last.value.length + value.length < 8192
    )
      last.value += value;
    else {
      if (this.open.length >= BLOCK_PARTS || this.openSize >= BLOCK_CHARS)
        this.seal();
      this.open.push({ value, atomic });
    }
    this.openSize += value.length;
    this.size += value.length;
    this.trim();
  }
  private trim() {
    for (;;) {
      const full = this.size > this.limit || this.resizeCount > 256;
      if (full && this.head === this.blocks.length) this.seal();
      const first = this.blocks[this.head];
      if (!first) return;
      if ("cols" in first) {
        this.baseCols = first.cols;
        this.baseRows = first.rows;
        this.removeFirst();
        this.resizeCount--;
        continue;
      }
      if (!full) return;
      this.truncated = true;
      const excess = this.size - this.limit;
      const part = first.parts[first.next];
      let cut = part >>> 1;
      if (this.resizeCount > 256 || part & 1 || cut <= excess) first.next++;
      else {
        const code = first.text.charCodeAt(first.from + excess);
        cut = excess + (code >= 0xdc00 && code <= 0xdfff ? 1 : 0);
        first.parts[first.next] = part - cut * 2;
      }
      first.from += cut;
      this.size -= cut;
      if (first.next === first.parts.length) this.removeFirst();
    }
  }
  private removeFirst() {
    // Array.shift() moves all others for every eviction and blocks PTY input.
    // Release old payloads immediately and compact only in amortized batches.
    this.blocks[this.head++] = undefined;
    if (this.head === this.blocks.length) {
      this.blocks = [];
      this.head = 0;
    } else if (this.head >= 256 && this.head * 2 >= this.blocks.length) {
      this.blocks = this.blocks.slice(this.head);
      this.head = 0;
    }
  }
  append(data: string) {
    let start = 0;
    for (let i = 0; i < data.length; i++) {
      const c = data[i];
      if (this.mode === "text") {
        if (c === "\x1b") {
          this.push(data.slice(start, i));
          start = i;
          this.mode = "escape";
          this.prefix = "\x1b";
        }
        continue;
      }
      let complete = c === "\x18" || c === "\x1a";
      if (this.mode === "escape") {
        this.prefix += c;
        if (c === "[") this.mode = "csi";
        else if (c === "]") this.mode = "osc";
        else if ("P_^".includes(c)) this.mode = "string";
        else complete = true;
      } else if (this.mode === "csi") complete ||= c >= "@" && c <= "~";
      else {
        complete ||=
          (this.mode === "osc" && c === "\x07") ||
          c === "\x9c" ||
          (this.escaped && c === "\\");
        this.escaped = c === "\x1b";
      }
      if (complete) {
        this.capture(data.slice(start, i + 1));
        this.push(
          this.dropped
            ? "\r\n[이전의 큰 이미지 출력은 기록에서 생략됨]\r\n"
            : this.pending,
          true,
        );
        this.pending = "";
        this.dropped = false;
        this.escaped = false;
        this.prefix = "";
        this.mode = "text";
        if (this.deferredResize) {
          this.pushResize(this.deferredResize);
          this.deferredResize = undefined;
        }
        start = i + 1;
      }
    }
    if (this.mode === "text") this.push(data.slice(start));
    else this.capture(data.slice(start));
  }
  read() {
    // Keep a new viewer inside an oversized unfinished control string until its terminator arrives.
    const values: string[] = [];
    for (let index = this.head; index < this.blocks.length; index++) {
      const block = this.blocks[index]!;
      if ("text" in block) values.push(block.text.slice(block.from));
    }
    for (const part of this.open) values.push(part.value);
    return values.join("") + (this.dropped ? this.prefix : this.pending);
  }
  pendingControl() {
    return this.dropped ? this.prefix : this.pending;
  }
  snapshot(): { data: string; replay: TerminalReplayMetadata } {
    const data = this.read();
    let offset = 0;
    const resizes: TerminalReplayMetadata["resizes"] = [];
    for (let index = this.head; index < this.blocks.length; index++) {
      const block = this.blocks[index]!;
      if ("text" in block) offset += block.text.length - block.from;
      else resizes.push({ offset, cols: block.cols, rows: block.rows });
    }
    // The live PTY has already resized even if its last control string is still
    // arriving. A fresh viewer must reach that geometry before the next chunk.
    if (this.deferredResize)
      resizes.push({ offset: data.length, ...this.deferredResize });
    return {
      data,
      replay: {
        cols: this.baseCols,
        rows: this.baseRows,
        resizes,
        ...(this.truncated ? { truncated: true } : {}),
      },
    };
  }
}
