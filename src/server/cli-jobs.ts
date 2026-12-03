import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, open, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { finished } from "node:stream/promises";
import { shellQuote } from "./ssh.js";

/**
 * A CLI answer that runs apart from Harbor. The CLI writes its output to
 * files in a job folder, so it keeps running when Harbor stops, and a
 * restarted Harbor reads the same folder to pick the answer up again.
 */
export type CliJob = {
  /** Names the job folder; the same id finds a running job again. */
  id: string;
  /** Where jobs on this computer keep their folders. */
  root: string;
};

/** The output of a job as if it were the CLI's own process. */
export type JobProcess = {
  stdout: PassThrough;
  /** The CLI's exit code, or null when it ended without one. */
  closed: Promise<number | null>;
  /** The end of the CLI's error output, once it ended. */
  errors(): string;
  /** True when the job was already running and is being followed again. */
  attached: boolean;
  /** Stops the CLI and everything it started. */
  kill(): Promise<void>;
  /** Removes the job folder. */
  cleanup(): Promise<void>;
};

const jobId = /^[a-zA-Z0-9-]{8,64}$/;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** A runner that has not written its heartbeat for this long is gone. */
const STALE_MS = 30000;

// The runner is a small Node script kept in the job folder, so it does not
// depend on the Harbor release that started it. It starts the CLI with
// pipes (a hidden console on Windows), appends its output to files and
// writes the exit code last. Its own environment, not a file, carries the
// CLI's environment.
const RUNNER = [
  'import { spawn } from "node:child_process";',
  'import { createReadStream, createWriteStream, readFileSync, renameSync, writeFileSync } from "node:fs";',
  'import { join } from "node:path";',
  "const dir = process.argv[2];",
  "const at = (name) => join(dir, name);",
  'writeFileSync(at("runner.pid"), String(process.pid));',
  'const beat = () => { try { writeFileSync(at("alive"), String(Date.now())); } catch {} };',
  "beat();",
  "const timer = setInterval(beat, 5000);",
  'const job = JSON.parse(readFileSync(at("job.json"), "utf8"));',
  'const out = createWriteStream(at("out.jsonl"), { flags: "a" });',
  'const err = createWriteStream(at("err.log"), { flags: "a" });',
  "let done = false;",
  "const finish = (code) => {",
  "  if (done) return;",
  "  done = true;",
  "  clearInterval(timer);",
  "  out.end(() => err.end(() => {",
  '    writeFileSync(at("exit.tmp"), String(code));',
  '    renameSync(at("exit.tmp"), at("exit"));',
  "    process.exit(0);",
  "  }));",
  "};",
  'const child = spawn(job.command, job.args, { cwd: job.cwd || undefined, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });',
  'child.on("error", (e) => { err.write(String((e && e.message) || e) + String.fromCharCode(10)); finish(127); });',
  "child.stdout.pipe(out, { end: false });",
  "child.stderr.pipe(err, { end: false });",
  'child.stdin.on("error", () => {});',
  'createReadStream(at("prompt.txt")).pipe(child.stdin);',
  'child.on("close", (code) => finish(code === null ? 1 : code));',
  'process.on("SIGTERM", () => { try { child.kill(); } catch {} });',
].join("\n");

function endTail(text: string) {
  return text.slice(-4000);
}

/** A job on this computer. */
export async function localJob(
  job: CliJob,
  launch: {
    command: string;
    args: string[];
    cwd?: string;
    env: NodeJS.ProcessEnv;
    prompt: string;
  },
): Promise<JobProcess> {
  if (!jobId.test(job.id)) throw Error("잘못된 작업 ID입니다.");
  const dir = join(job.root, job.id);
  const at = (name: string) => join(dir, name);
  const attached = existsSync(at("job.json"));
  let started = 0;
  if (!attached) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(at("prompt.txt"), launch.prompt, { mode: 0o600 });
    await writeFile(at("runner.mjs"), RUNNER, { mode: 0o600 });
    await writeFile(
      at("job.json"),
      JSON.stringify({
        command: launch.command,
        args: launch.args,
        cwd: launch.cwd || "",
      }),
      { mode: 0o600 },
    );
    const runner = spawn(process.execPath, [at("runner.mjs"), dir], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: { ...launch.env, ELECTRON_RUN_AS_NODE: "1" },
    });
    await new Promise<void>((resolve, reject) => {
      runner.once("spawn", resolve);
      runner.once("error", reject);
    });
    started = runner.pid || 0;
    runner.unref();
  }
  const stdout = new PassThrough();
  let stopped = false,
    errorText = "";
  const pid = async () =>
    Number(await readFile(at("runner.pid"), "utf8").catch(() => "")) || started;
  const closed = (async () => {
    const since = Date.now();
    let offset = 0;
    const drain = async () => {
      const file = await open(at("out.jsonl"), "r").catch(() => undefined);
      if (!file) return;
      try {
        for (;;) {
          const buffer = Buffer.alloc(1 << 16);
          const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
          if (!bytesRead) return;
          offset += bytesRead;
          stdout.write(buffer.subarray(0, bytesRead));
        }
      } finally {
        await file.close();
      }
    };
    let code: number | null = null;
    for (;;) {
      await drain();
      const exit = await readFile(at("exit"), "utf8").catch(() => undefined);
      if (exit !== undefined) {
        await drain();
        code = Number(exit);
        if (!Number.isInteger(code)) code = null;
        break;
      }
      if (stopped) break;
      const beat = await stat(at("alive")).catch(() => undefined);
      if (Date.now() - (beat?.mtimeMs ?? since) > STALE_MS && Date.now() - since > STALE_MS) {
        await drain();
        break;
      }
      await sleep(250);
    }
    errorText = endTail(await readFile(at("err.log"), "utf8").catch(() => ""));
    stdout.end();
    await finished(stdout).catch(() => {});
    return code;
  })();
  return {
    stdout,
    closed,
    errors: () => errorText,
    attached,
    async kill() {
      stopped = true;
      const id = await pid();
      if (!id) return;
      if (process.platform === "win32")
        await new Promise<void>((resolve) =>
          execFile(
            "taskkill",
            ["/PID", String(id), "/T", "/F"],
            { windowsHide: true },
            () => resolve(),
          ),
        );
      else
        try {
          process.kill(-id, "SIGTERM");
        } catch {
          try {
            process.kill(id, "SIGTERM");
          } catch {}
        }
    },
    async cleanup() {
      stopped = true;
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    },
  };
}

/** Runs a shell command on the server: SSH exec, or `sh -c` in tests. */
export type RemoteExec = (
  command: string,
  input?: string,
) => Promise<{
  stdout: NodeJS.ReadableStream;
  stderr: NodeJS.ReadableStream;
  closed: Promise<unknown>;
  close(): void;
}>;

const remoteDir = (id: string) => `/tmp/harbor-turn-${id}`;

/** The script a remote job runs, apart from the SSH session. */
export function remoteRunScript(id: string, command: string) {
  const d = shellQuote(remoteDir(id));
  return [
    `echo $$ > ${d}/pid`,
    `( ${command} ) < ${d}/prompt > ${d}/out 2> ${d}/err`,
    `echo $? > ${d}/exit.tmp && mv ${d}/exit.tmp ${d}/exit`,
    "",
  ].join("\n");
}

/** Streams new output from `offset` until the job ends, then reports how it
 * ended on stderr: "HARBOR-EXIT:<code>" or "HARBOR-GONE", then the end of
 * the CLI's error output. */
export function remoteFollowScript(id: string, offset: number) {
  const d = shellQuote(remoteDir(id));
  return [
    `D=${d}; o=${Math.max(0, Math.floor(offset))}; n=0`,
    'send() { s=$(wc -c < "$D/out" 2>/dev/null); s=$((s+0)); if [ "$s" -gt "$o" ]; then tail -c +$((o+1)) "$D/out" | head -c $((s-o)); o=$s; fi; }',
    'report() { send; echo "$1" >&2; tail -c 4000 "$D/err" >&2 2>/dev/null; exit 0; }',
    "while :; do",
    "  send",
    '  if [ -e "$D/exit" ]; then report "HARBOR-EXIT:$(cat "$D/exit")"; fi',
    '  P=$(cat "$D/pid" 2>/dev/null)',
    '  if [ -n "$P" ]; then',
    '    if ! kill -0 "$P" 2>/dev/null; then sleep 1; [ -e "$D/exit" ] || report HARBOR-GONE; fi',
    "  else",
    "    n=$((n+1)); [ $n -gt 60 ] && report HARBOR-GONE",
    "  fi",
    "  sleep 0.5",
    "done",
  ].join("\n");
}

async function execText(exec: RemoteExec, command: string, input?: string) {
  const run = await exec(command, input);
  let text = "";
  run.stdout.on("data", (d: Buffer) => (text += d.toString()));
  run.stderr.on("data", () => {});
  await run.closed;
  return text;
}

/** A job on an SSH server. A dropped connection does not end it: the
 * follower connects again and continues where it left off. */
export async function remoteJob(
  id: string,
  connect: () => Promise<{ exec: RemoteExec; end(): void }>,
  command: string,
  prompt: string,
  reconnecting?: (attempt: number) => void,
): Promise<JobProcess> {
  if (!jobId.test(id)) throw Error("잘못된 작업 ID입니다.");
  const d = shellQuote(remoteDir(id));
  let link = await connect();
  const attached =
    (await execText(link.exec, `[ -e ${d}/run.sh ] && echo yes || echo no`)).trim() ===
    "yes";
  if (!attached) {
    await execText(link.exec, `umask 077 && mkdir -p ${d} && cat > ${d}/prompt`, prompt);
    await execText(link.exec, `umask 077 && cat > ${d}/run.sh`, remoteRunScript(id, command));
    // setsid puts the CLI in its own session, so closing SSH does not hang
    // it up; nohup is the fallback where setsid is missing.
    await execText(
      link.exec,
      `cd ${d} && if command -v setsid >/dev/null 2>&1; then setsid sh run.sh </dev/null >/dev/null 2>&1 & else nohup sh run.sh </dev/null >/dev/null 2>&1 & fi; echo started`,
    );
  }
  const stdout = new PassThrough();
  let stopped = false,
    errorText = "",
    received = 0,
    current: { close(): void } | undefined;
  const closed = (async () => {
    let code: number | null = null;
    for (let attempt = 0; ; ) {
      try {
        const run = await link.exec(remoteFollowScript(id, received));
        current = run;
        let report = "";
        run.stdout.on("data", (chunk: Buffer) => {
          received += chunk.length;
          stdout.write(chunk);
        });
        run.stderr.on("data", (chunk: Buffer) => (report += chunk.toString()));
        await run.closed;
        current = undefined;
        const [first, ...rest] = report.split("\n");
        if (first.startsWith("HARBOR-EXIT:")) {
          code = Number(first.slice("HARBOR-EXIT:".length));
          if (!Number.isInteger(code)) code = null;
          errorText = endTail(rest.join("\n"));
          break;
        }
        if (first.startsWith("HARBOR-GONE")) {
          errorText = endTail(rest.join("\n"));
          break;
        }
        throw Error("follow ended without a report");
      } catch {
        if (stopped) break;
        reconnecting?.(++attempt);
        await sleep(Math.min(30000, 2000 * attempt));
        if (stopped) break;
        try {
          link.end();
        } catch {}
        try {
          link = await connect();
          attempt = 0;
        } catch {}
      }
    }
    stdout.end();
    await finished(stdout).catch(() => {});
    try {
      link.end();
    } catch {}
    return code;
  })();
  const once = async (command: string) => {
    const other = await connect();
    try {
      await execText(other.exec, command);
    } finally {
      other.end();
    }
  };
  return {
    stdout,
    closed,
    errors: () => errorText,
    attached,
    async kill() {
      stopped = true;
      current?.close();
      await once(
        `P=$(cat ${d}/pid 2>/dev/null); if [ -n "$P" ]; then pkill -TERM -P "$P" 2>/dev/null; kill -TERM -"$P" 2>/dev/null || kill -TERM "$P" 2>/dev/null; fi; true`,
      ).catch(() => {});
    },
    async cleanup() {
      stopped = true;
      current?.close();
      await once(`rm -rf ${d}`).catch(() => {});
    },
  };
}
