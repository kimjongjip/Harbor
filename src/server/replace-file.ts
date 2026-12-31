import {
  closeSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";

const held = new Set(["EPERM", "EACCES", "EBUSY"]);
/** On Windows a virus scanner or indexer can hold a file for a moment, so a
 * refused step is tried again briefly. One attempt never waits. */
function patiently<T>(work: () => T, attempts: number): T {
  for (let attempt = 1; ; attempt++)
    try {
      return work();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code || "";
      if (attempt >= attempts || !held.has(code)) throw error;
      const wait = 10 * 2 ** (attempt - 1);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
    }
}

/** Writes a file whole or not at all. The new text is on the disk before it
 * takes the old file's place, so a power cut leaves one of the two. That wait
 * for the disk holds everything up, often for 5 to 30 ms; without `flush` it is
 * left out, for a file that is worth nothing after a power cut. */
export function replaceFile(file: string, text: string, attempts = 7, flush = true) {
  const temp = `${file}.tmp`;
  patiently(() => {
    const handle = openSync(temp, "w", 0o600);
    try {
      writeFileSync(handle, text);
      if (flush) fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
  }, attempts);
  patiently(() => renameSync(temp, file), attempts);
}

/** A file's text, or undefined when there is no such file. Any other failure
 * throws: the file is there and may be fine. */
export function readIfAny(file: string, attempts = 7): string | undefined {
  try {
    return patiently(() => readFileSync(file, "utf8"), attempts);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
