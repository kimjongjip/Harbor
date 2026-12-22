import type { Journal } from "./journal.js";
import type { NotesTidy } from "./notes-tidy.js";

const MINUTE = 60_000;
const TIDY_MS = 10 * MINUTE;

/** The night's work, one after another: first the journal's page, which has
 * its minute, then the notes. What a PC that was off missed comes after its
 * next start. */
export class NightWork {
  private timer?: ReturnType<typeof setInterval>;
  private busy = false;
  private tidiedAt = -Infinity;

  constructor(
    private readonly journal: Pick<Journal, "tick" | "stop">,
    private readonly tidy: Pick<NotesTidy, "tick" | "stop">,
    private readonly clock = Date.now,
  ) {}
  start(intervalMs = MINUTE) {
    this.timer ??= setInterval(() => void this.run(), intervalMs);
    this.timer.unref?.();
  }
  stop() {
    clearInterval(this.timer);
    this.timer = undefined;
    this.journal.stop();
    this.tidy.stop();
  }
  async run() {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.journal.tick();
      if (this.clock() - this.tidiedAt < TIDY_MS) return;
      this.tidiedAt = this.clock();
      await this.tidy.tick();
    } finally {
      this.busy = false;
    }
  }
}
