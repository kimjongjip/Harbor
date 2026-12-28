import assert from "node:assert/strict";
import test from "node:test";
import { OutputQueue } from "./mobile/output-queue";

/** A write that ends only when it is told to, as on a slow phone. */
function slowly() {
  const written: string[] = [],
    ends: (() => void)[] = [];
  return {
    written,
    write: (data: string) =>
      new Promise<void>((resolve) => {
        written.push(data);
        ends.push(resolve);
      }),
    async end() {
      ends.shift()!();
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}
const settled = () => new Promise((resolve) => setImmediate(resolve));

test("output that comes during a write goes into the next one as a whole", async () => {
  const queue = new OutputQueue(),
    screen = slowly();
  queue.write("a", 1, screen.write);
  await settled();
  for (let index = 0; index < 200; index++) queue.write("b", 1, screen.write);
  assert.deepEqual(screen.written, ["a"]);
  assert.equal(queue.bytes, 201);
  await screen.end();
  assert.deepEqual(screen.written, ["a", "b".repeat(200)]);
  assert.equal(queue.bytes, 200);
  await screen.end();
  assert.equal(queue.bytes, 0);
});

test("a new size or a snapshot stays between the output around it", async () => {
  const queue = new OutputQueue(),
    done: string[] = [];
  const write = async (data: string) => void done.push(data);
  queue.write("a", 1, write);
  queue.write("b", 1, write);
  queue.add(async () => void done.push("[resize]"), 5);
  queue.write("c", 1, write);
  queue.write("d", 1, write);
  await settled();
  assert.deepEqual(done, ["ab", "[resize]", "cd"]);
  assert.equal(queue.bytes, 0);
});

test("a failed write does not stop what follows", async () => {
  const queue = new OutputQueue(),
    done: string[] = [];
  queue.write("a", 3, async () => {
    throw new Error("The view has changed");
  });
  await settled();
  queue.write("b", 3, async (data) => void done.push(data));
  await settled();
  assert.deepEqual(done, ["b"]);
  assert.equal(queue.bytes, 0);
});

test("one write never holds the page for long", async () => {
  const queue = new OutputQueue(),
    sizes: number[] = [];
  const part = "x".repeat(60 * 1024);
  for (let index = 0; index < 10; index++)
    queue.write(part, part.length, async (data) => void sizes.push(data.length));
  await settled();
  assert.ok(sizes.length > 1);
  assert.ok(sizes.every((size) => size <= 200 * 1024));
  assert.equal(
    sizes.reduce((sum, size) => sum + size, 0),
    10 * part.length,
  );
});
