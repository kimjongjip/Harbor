import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { PassThrough } from "node:stream";
import { localJob, remoteJob, type JobProcess, type RemoteExec } from "./cli-jobs.js";
import { shellQuote } from "./ssh.js";
import { cliTextReply } from "./side-question.js";
import type { HostConfig } from "../shared/types.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function collect(proc: JobProcess) {
  let text = "";
  proc.stdout.on("data", (chunk: Buffer) => (text += chunk.toString()));
  const code = await proc.closed;
  return { text, code };
}

test("a local job keeps running after the process that started it exits, and is picked up again", { timeout: 60000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "harbor-jobs-"));
  try {
    const cli = join(root, "slow.mjs");
    await writeFile(
      cli,
      `let input = "";
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", () => {
  process.stdout.write(JSON.stringify({ step: 1 }) + "\\n");
  setTimeout(() => {
    process.stdout.write(JSON.stringify({ step: 2, input }) + "\\n");
    process.stderr.write("warn: slow fixture\\n");
  }, 1500);
});`,
    );
    const job = { id: randomUUID(), root: join(root, "jobs") };
    const launch = { command: process.execPath, args: [cli], env: process.env, prompt: "질문 본문" };
    // A separate process starts the job and exits at once, like Harbor quitting.
    const starter = join(root, "starter.mts");
    await writeFile(
      starter,
      `import { localJob } from ${JSON.stringify(pathToFileURL(resolve("src/server/cli-jobs.ts")).href)};
const proc = await localJob(${JSON.stringify(job)}, { command: ${JSON.stringify(process.execPath)}, args: [${JSON.stringify(cli)}], env: process.env, prompt: "질문 본문" });
process.stdout.write(String(proc.attached));
process.exit(0);`,
    );
    const started = spawnSync(process.execPath, ["--import", "tsx", starter], {
      cwd: process.cwd(),
      encoding: "utf8",
      windowsHide: true,
    });
    assert.equal(started.stdout, "false", started.stderr);
    const pidFile = join(job.root, job.id, "runner.pid");
    for (let i = 0; i < 100 && !existsSync(pidFile); i++) await sleep(50);
    const runner = Number(await readFile(pidFile, "utf8"));
    assert.ok(alive(runner), "the runner outlived the process that started it");

    const proc = await localJob(job, launch);
    assert.equal(proc.attached, true);
    const { text, code } = await collect(proc);
    assert.equal(code, 0);
    assert.deepEqual(
      text.trim().split("\n").map((l) => JSON.parse(l)),
      [{ step: 1 }, { step: 2, input: "질문 본문" }],
    );
    assert.match(proc.errors(), /warn: slow fixture/);
    await proc.cleanup();
    assert.equal(existsSync(join(job.root, job.id)), false);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("a debate answer run as a job returns the answer, and stopping it ends the CLI", { timeout: 60000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "harbor-jobs-"));
  try {
    const answer = join(root, "answer.mjs");
    await writeFile(
      answer,
      `const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
process.stdin.resume();
process.stdin.on("end", () => {
  out({ type: "thread.started" });
  out({ type: "item.completed", item: { type: "agent_message", text: "작업으로 받은 답" } });
  out({ type: "turn.completed" });
});`,
    );
    const host = (codexPath: string) => ({ id: "local", name: "local", kind: "local", codexPath }) as HostConfig;
    const jobs = join(root, "jobs");
    const id = randomUUID();
    const events: string[] = [];
    const reply = await cliTextReply(
      host(answer),
      undefined,
      { provider: "codex", cwd: "" },
      {},
      "question",
      AbortSignal.timeout(30000),
      "none",
      (e) => e.activity && events.push(e.activity),
      { id, root: jobs },
    );
    assert.equal(reply.text, "작업으로 받은 답");
    assert.equal(events[0], "시작함");
    assert.equal(existsSync(join(jobs, id)), false, "the finished job's folder is removed");

    const waiting = join(root, "waiting.mjs");
    await writeFile(
      waiting,
      `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(join(root, "waiting.pid"))}, String(process.pid));
process.stdout.write(JSON.stringify({ type: "thread.started" }) + "\\n");
setTimeout(() => {}, 60000);`,
    );
    const stop = new AbortController();
    const other = randomUUID();
    const running = cliTextReply(
      host(waiting),
      undefined,
      { provider: "codex", cwd: "" },
      {},
      "question",
      stop.signal,
      "none",
      undefined,
      { id: other, root: jobs },
    );
    for (let i = 0; i < 100 && !existsSync(join(root, "waiting.pid")); i++) await sleep(50);
    const pid = Number(await readFile(join(root, "waiting.pid"), "utf8"));
    assert.ok(alive(pid));
    stop.abort();
    await assert.rejects(running, /취소/);
    for (let i = 0; i < 100 && alive(pid); i++) await sleep(50);
    assert.equal(alive(pid), false, "stopping the answer ends the CLI");
    assert.equal(existsSync(join(jobs, other)), false);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

const shell = spawnSync("sh", ["-c", "echo ok"], { encoding: "utf8" }).stdout?.trim() === "ok";
test("a remote job survives a dropped connection and is read again from where it stopped", { skip: !shell, timeout: 90000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "harbor-jobs-"));
  const id = randomUUID();
  let follows = 0;
  const exec: RemoteExec = async (command, input) => {
    const child = spawn("sh", ["-c", command], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    const closed = new Promise((r) => child.once("close", r));
    child.stdin.end(input ?? "");
    // The first follower drops right after its first output, like a lost
    // link. Its pipes close instead of killing it: TerminateProcess on an
    // MSYS shell can stall the shells started after it.
    if (command.includes("HARBOR-EXIT") && ++follows === 1) {
      const stdout = new PassThrough(),
        stderr = new PassThrough();
      let drop = () => {};
      const dropped = new Promise<void>((r) => (drop = r));
      child.unref();
      child.stdout.once("data", (chunk: Buffer) => {
        stdout.write(chunk);
        setTimeout(() => {
          child.stdout.destroy();
          child.stderr.destroy();
          stdout.end();
          stderr.end();
          drop();
        }, 20);
      });
      return { stdout, stderr, closed: dropped, close: drop };
    }
    return { stdout: child.stdout, stderr: child.stderr, closed, close: () => child.kill() };
  };
  const connect = async () => ({ exec, end() {} });
  try {
    const cli = join(root, "remote.mjs");
    await writeFile(
      cli,
      `let input = "";
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", async () => {
  for (const step of [1, 2, 3]) {
    process.stdout.write(JSON.stringify({ step, input }) + "\\n");
    await new Promise((r) => setTimeout(r, 900));
  }
  process.stderr.write("Error: fixture failed\\n");
  process.exit(3);
});`,
    );
    const posix = (path: string) => shellQuote(path.replace(/\\/g, "/"));
    const command = `${posix(process.execPath)} ${posix(cli)}`;
    const reconnects: number[] = [];
    const first = await remoteJob(id, connect, command, "원격 질문", (n) => reconnects.push(n));
    assert.equal(first.attached, false);
    const { text, code } = await collect(first);
    assert.equal(code, 3);
    assert.deepEqual(
      text.trim().split("\n").map((l) => JSON.parse(l).step),
      [1, 2, 3],
      "every line arrives once across the reconnect",
    );
    assert.equal(JSON.parse(text.split("\n")[0]).input, "원격 질문");
    assert.deepEqual(reconnects, [1]);
    assert.match(first.errors(), /Error: fixture failed/);

    // A restarted Harbor finds the finished job and reads it whole.
    const again = await remoteJob(id, connect, command, "원격 질문");
    assert.equal(again.attached, true);
    const second = await collect(again);
    assert.equal(second.code, 3);
    assert.equal(second.text, text);
    await again.cleanup();
    const left = spawnSync("sh", ["-c", `[ -e /tmp/harbor-turn-${id} ] && echo yes || echo no`], { encoding: "utf8" });
    assert.equal(left.stdout.trim(), "no");
  } finally {
    spawnSync("sh", ["-c", `rm -rf /tmp/harbor-turn-${id}`]);
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
