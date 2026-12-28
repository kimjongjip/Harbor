/** One write is parsed without a pause, and the page must stay usable. */
const largest = 128 * 1024;

/** Applies what the backend sends for a screen in its order, one after the
 * other.
 *
 * A CLI at work sends up to hundreds of small pieces of output in a second.
 * With a write for each of them a phone falls behind, and shows an answer only
 * when the CLI is at rest again. So a write takes all that has come by then. */
export class OutputQueue {
  /** What has come and is not applied yet. */
  bytes = 0;
  private last: Promise<void> = Promise.resolve();
  /** The write at the end of the queue, unless it has begun. */
  private open?: { parts: string[]; size: number; bytes: number };

  /** Neither overtakes the output before it nor is overtaken. */
  add(task: () => Promise<void>, bytes = 0) {
    this.open = undefined;
    this.run(task, () => bytes);
    this.bytes += bytes;
  }

  write(data: string, bytes: number, task: (data: string) => Promise<void>) {
    this.bytes += bytes;
    if (this.open && this.open.size < largest) {
      this.open.parts.push(data);
      this.open.size += data.length;
      this.open.bytes += bytes;
      return;
    }
    const own = (this.open = { parts: [data], size: data.length, bytes });
    this.run(
      () => {
        if (this.open === own) this.open = undefined;
        return task(own.parts.join(""));
      },
      () => own.bytes,
    );
  }

  private run(task: () => Promise<void>, bytes: () => number) {
    this.last = this.last
      .then(task)
      .catch(() => {})
      .then(() => {
        this.bytes -= bytes();
      });
  }
}
