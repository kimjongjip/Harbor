import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { HostConfig } from "../shared/types.js";
import type { TeamRef, TeamShell } from "./team-ports.js";

/** What the Git and the shell part of a team need from Harbor. */
export type TeamComputers = {
  /** Harbor's data folder on this computer. */
  data: string;
  host(id: string): HostConfig | undefined;
  /** Runs one command on a server with `input` on its stdin and gives back
   * what it printed. Rejects when it fails or the server is not there. */
  remote(
    hostId: string,
    command: string,
    input: string,
    options: { timeoutMs?: number; limit?: number },
  ): Promise<string>;
};

export type Ran = { code: number; out: string; err: string };
export type RunOptions = {
  input?: string;
  timeoutMs?: number;
  /** Characters of output that are taken. */
  limit?: number;
  /** Ends longer output at the limit instead of failing. */
  cut?: boolean;
};

/** The team's part of folder and branch names: eight letters. */
export const teamShort = (id: string) =>
  /^[0-9a-f]{8}(-|$)/i.test(id)
    ? id.slice(0, 8).toLowerCase()
    : createHash("sha256").update(id).digest("hex").slice(0, 8);

export function isServer(deps: TeamComputers, hostId: string) {
  const host = deps.host(hostId);
  if (!host) throw new Error("서버를 찾을 수 없습니다.");
  return host.kind === "ssh";
}

// A server allows about ten channels on one connection, and the members'
// turns, the terminals and the file views need some of them too.
const CHANNELS = 3;
const queues = new Map<string, { busy: number; waiting: (() => void)[] }>();
async function inLine<T>(hostId: string, work: () => Promise<T>): Promise<T> {
  const queue = queues.get(hostId) || { busy: 0, waiting: [] };
  queues.set(hostId, queue);
  if (queue.busy >= CHANNELS) await new Promise<void>((go) => queue.waiting.push(go));
  else queue.busy++;
  try {
    return await work();
  } finally {
    const next = queue.waiting.shift();
    if (next) next();
    else queue.busy--;
  }
}

/** Quotes one word for a server's shell; a script may have several lines. */
const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

// `remote` knows only success, but Git says a lot with its exit code. So the
// command always succeeds, and its code and error text follow after a mark.
const WRAP = `exec 3>&1
e=$( { cd "$3" && if [ "$2" = 0 ]; then shift 3; "$@"; else n=$2; shift 3; "$@" | head -c "$n"; fi; } 2>&1 >&3 3>&-; printf '\\n%s' "$?" )
printf '\\n%s%s' "$1" "$e"`;

/** Runs a program on a server, whatever its exit code. Rejects only when
 * the server cannot be reached or does not answer in time. */
export async function onServer(
  deps: TeamComputers,
  hostId: string,
  cwd: string,
  command: string[],
  { input = "", timeoutMs = 60000, limit = 16 * 1024 * 1024, cut = false }: RunOptions = {},
): Promise<Ran> {
  const mark = `harbor-${randomUUID()}`;
  const words = ["sh", "-c", WRAP, "sh", mark, cut ? String(limit) : "0", cwd, ...command];
  const text = await inLine(hostId, () =>
    deps.remote(hostId, `exec ${words.map(quote).join(" ")}`, input, {
      timeoutMs,
      limit: limit + 64 * 1024,
    }),
  );
  const at = text.lastIndexOf(`\n${mark}`);
  if (at < 0) throw new Error("서버의 답을 읽지 못했습니다.");
  const rest = text.slice(at + 1 + mark.length);
  const end = rest.lastIndexOf("\n");
  return { code: Number(rest.slice(end + 1)), out: text.slice(0, at), err: rest.slice(0, end) };
}
/** Runs one of our own scripts on a server. In it `$1`, `$2` … are `args`. */
export const scriptOnServer = (
  deps: TeamComputers,
  hostId: string,
  script: string,
  args: string[],
  options?: RunOptions,
) => onServer(deps, hostId, ".", ["sh", "-c", script, "sh", ...args], options);

const strict = new TextDecoder("utf-8", { fatal: true });
const korean = new TextDecoder("euc-kr");
/** Text a program wrote. On a Korean Windows some write UTF-8 and others the
 * old code page, even into one output, so it is decided line by line. */
export function readable(bytes: Uint8Array): string {
  try {
    return strict.decode(bytes);
  } catch {}
  const lines: string[] = [];
  for (let from = 0; from < bytes.length; ) {
    const end = bytes.indexOf(10, from) + 1 || bytes.length;
    const line = bytes.subarray(from, end);
    try {
      lines.push(strict.decode(line));
    } catch {
      lines.push(korean.decode(line));
    }
    from = end;
  }
  return lines.join("");
}

const KEEP = 64 * 1024;
const TAIL = 4000;
/** The end of an output as a person reads it: no colours, and of a progress
 * line that was written over again and again only its last state. */
export function outputTail(text: string): string {
  const plain = text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[ -/]*[0-~]/g, "")
    .replace(/\r+\n/g, "\n")
    .split("\n")
    .map((line) => line.split("\r").filter(Boolean).pop() || "")
    .join("\n")
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "")
    .trimEnd();
  if (plain.length <= TAIL) return plain;
  const end = plain.slice(-TAIL);
  const at = end.indexOf("\n");
  return at >= 0 && at < TAIL / 4 ? end.slice(at + 1) : end;
}

/** Harbor's own settings, and those of an AI that started it, must not reach
 * the project's programs: a check of Harbor itself would open the user's data. */
export function projectEnvironment(): NodeJS.ProcessEnv {
  const foreign =
    /^(HARBOR_.*|ELECTRON_RUN_AS_NODE|CLAUDECODE|CLAUDE_CODE_(ENTRYPOINT|SESSION_ID|SSE_PORT)|CODEX_THREAD_ID|GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|PREFIX|NAMESPACE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|SHALLOW_FILE|GRAFT_FILE|CONFIG|CONFIG_PARAMETERS|CONFIG_COUNT))$/i;
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !foreign.test(key)));
}

/** Removes a folder of ours on this computer; links are not followed. Node's
 * own `maxRetries` waits anew on every level: a file that is open deep inside
 * would hold it up for hours. */
export async function wipeHere(folder: string) {
  for (let tries = 1; ; tries++)
    try {
      return await fs.rm(folder, { recursive: true, force: true });
    } catch {
      if (tries === 5) throw new Error(`아직 쓰는 프로그램이 있어 다 지우지 못했습니다: ${folder}`);
      await new Promise((done) => setTimeout(done, tries * 200));
    }
}

type RunInput = Parameters<TeamShell["run"]>[0];
type RunResult = Awaited<ReturnType<TeamShell["run"]>>;

/** All lines of a check have to be right, not only the last. */
const strictly = (command: string) => (command.trim().includes("\n") ? `set -e\n${command}` : command);

function endTree(pid: number, signal: "SIGTERM" | "SIGKILL") {
  if (process.platform === "win32")
    execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () => {});
  else
    try {
      process.kill(-pid, signal);
    } catch {}
}

async function runHere({ cwd, command, timeoutMs }: RunInput, signal: AbortSignal): Promise<RunResult> {
  const began = Date.now();
  const there = await fs.stat(cwd).then((s) => s.isDirectory(), () => false);
  if (!there) return { code: null, tail: `폴더를 찾을 수 없습니다: ${cwd}`, ms: 0 };
  return new Promise((resolve) => {
    const windows = process.platform === "win32";
    // cmd.exe takes one line.
    const line = command.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).join(" && ");
    const child = spawn(
      windows ? process.env.ComSpec || "cmd.exe" : "bash",
      windows ? ["/d", "/s", "/c", `"${line}"`] : ["-lc", strictly(command)],
      {
        cwd,
        env: projectEnvironment(),
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        windowsVerbatimArguments: windows,
        // A process group of its own, so that stopping reaches all of it.
        detached: !windows,
      },
    );
    const kept: Buffer[] = [];
    let size = 0,
      dropped = false,
      stopped = false,
      over = false,
      awake = 0,
      last = Date.now();
    const timers: NodeJS.Timeout[] = [];
    const later = (ms: number, work: () => void) => timers.push(setTimeout(work, ms));
    const keep = (chunk: Buffer) => {
      kept.push(chunk);
      size += chunk.length;
      while (size - kept[0].length >= KEEP) {
        size -= kept.shift()!.length;
        dropped = true;
      }
    };
    const finish = (code: number | null, note = "") => {
      if (over) return;
      over = true;
      clearInterval(clock);
      timers.forEach(clearTimeout);
      signal.removeEventListener("abort", stop);
      child.stdout.destroy();
      child.stderr.destroy();
      // A server that the check started would be in the way of the next one.
      if (!windows && child.pid) endTree(child.pid, "SIGTERM");
      const bytes = Buffer.concat(kept);
      const text = readable(dropped ? bytes.subarray(bytes.indexOf(10) + 1) : bytes);
      resolve({ code: stopped ? null : code, tail: outputTail(`${text}\n${note}`), ms: Date.now() - began });
    };
    const stop = () => {
      if (stopped || over) return;
      stopped = true;
      const pid = child.pid;
      if (pid) {
        endTree(pid, "SIGTERM");
        later(3000, () => endTree(pid, "SIGKILL"));
      }
      // A program that cannot be ended must not hold up the team.
      later(8000, () => finish(null));
    };
    // Only seconds in which the computer was awake count.
    const clock = setInterval(
      () => {
        awake += Math.min(Math.max(0, Date.now() - last), 5000);
        last = Date.now();
        if (awake >= timeoutMs) stop();
      },
      Math.min(1000, Math.max(50, timeoutMs / 4)),
    );
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    child.once("error", (error) => finish(null, error.message));
    // What the command left running in the background keeps the output open.
    child.once("exit", (code) => later(2000, () => finish(code)));
    child.once("close", (code) => finish(code));
    signal.addEventListener("abort", stop, { once: true });
    // It may have come while the folder was looked at.
    if (signal.aborted) stop();
  });
}

const CHECK = "$HOME/.harbor/team/checks/$1";
// A check runs apart from the connection and writes into a folder of its own,
// so that a lost connection neither ends it nor loses its outcome. It ends
// itself when its time is over, and keeps its output from filling the disk.
// $1 the check, $2 the folder, $3 seconds at most; the command on stdin.
const START = `d=${CHECK}
[ -e "$d/started" ] && exit 0
umask 077
mkdir -p "$d" && cat > "$d/command" || exit 1
[ -d "$2" ] || exit 9
cat > "$d/run" <<'END' || exit 1
cd "$1" || exit 1
echo $$ > pid.new && mv pid.new pid
(
  n=0
  while [ "$n" -lt "$3" ] && [ ! -e exit ]; do
    sleep 2
    n=$((n+2))
    if [ "$(($(wc -c < out)))" -gt 20000000 ]; then tail -c ${KEEP} out > end; cat end > out; fi
  done
  [ -e exit ] || { kill -TERM -$$; sleep 5; kill -KILL -$$; }
) &
c=$(cat command)
( cd "$2" && exec "$(command -v bash || echo sh)" -lc "$c" ) >> out 2>&1
echo $? > exit.new && mv exit.new exit
END
: > "$d/out"
: > "$d/started"
if command -v setsid >/dev/null 2>&1; then
  setsid sh "$d/run" "$d" "$2" "$3" </dev/null >/dev/null 2>&1 &
else
  bash -c 'set -m; sh "$0/run" "$0" "$1" "$2" </dev/null >/dev/null 2>&1 &' "$d" "$2" "$3"
fi
n=0
while [ ! -e "$d/pid" ]; do
  [ "$n" -ge 50 ] && exit 1
  sleep 0.2 2>/dev/null || sleep 1
  n=$((n+1))
done`;
// Waits a few seconds for the end. The first line says how it stands:
// "exit <code>", "running", or "gone" when it was ended from outside.
const FOLLOW = `cd "${CHECK}" 2>/dev/null || { echo gone; exit; }
n=0
while [ ! -e exit ] && kill -0 "$(cat pid)" 2>/dev/null; do
  [ "$n" -ge 25 ] && { echo running; exit; }
  sleep 0.3 2>/dev/null || sleep 1
  n=$((n+1))
done
if [ -e exit ]; then echo "exit $(cat exit)"; else echo gone; fi
tail -c ${KEEP} out`;
// Also ends what the check left running: a server that it started would be in
// the way of the next one.
const END = `cd "${CHECK}" 2>/dev/null || exit 0
p=$(cat pid 2>/dev/null)
if [ -n "$p" ] && kill -TERM "-$p" 2>/dev/null; then
  n=0
  while kill -0 "-$p" 2>/dev/null && [ "$n" -lt 20 ]; do sleep 0.2 2>/dev/null || sleep 1; n=$((n+1)); done
  kill -KILL "-$p" 2>/dev/null
fi
tail -c ${KEEP} out 2>/dev/null
cd / && rm -rf "${CHECK}"`;

async function runThere(
  deps: TeamComputers,
  { hostId, cwd, command, timeoutMs }: RunInput,
  signal: AbortSignal,
): Promise<RunResult> {
  const began = Date.now();
  const id = randomUUID();
  const result = (code: number | null, text: string) => ({
    code,
    tail: outputTail(text),
    ms: Date.now() - began,
  });
  const script = (text: string, args: string[] = [], input?: string) =>
    scriptOnServer(deps, hostId, text, [id, ...args], { input, timeoutMs: 45000 });
  const end = async () => (await script(END).catch(() => undefined))?.out || "";
  const stopped = new Promise<undefined>((done) =>
    signal.addEventListener("abort", () => done(undefined), { once: true }),
  );
  let started = false,
    pause = 1000,
    // The server ends the check by itself when its time is over. Without a
    // word from the server for longer than that, none will come.
    left = timeoutMs + 5 * 60000;
  while (!signal.aborted && left > 0) {
    const from = Date.now();
    try {
      if (!started) {
        const seconds = String(Math.max(1, Math.ceil(timeoutMs / 1000)));
        const ran = await script(START, [cwd, seconds], strictly(command));
        if (ran.code) {
          await end();
          return result(null, ran.code === 9 ? `폴더를 찾을 수 없습니다: ${cwd}` : `명령을 시작하지 못했습니다. ${ran.err}`);
        }
        started = true;
      }
      const ran = await Promise.race([script(FOLLOW), stopped]);
      if (!ran) break;
      pause = 1000;
      const [state, ...output] = ran.out.split("\n");
      if (state !== "running") {
        await end();
        return result(/^exit \d+$/.test(state) ? Number(state.slice(5)) : null, output.join("\n"));
      }
    } catch {
      // The connection is gone, the check goes on: ask again.
      const wait = pause;
      await Promise.race([new Promise((done) => setTimeout(done, wait)), stopped]);
      pause = Math.min(30000, pause * 2);
    }
    left -= Math.min(Date.now() - from, 60000);
  }
  const text = await end();
  return result(null, signal.aborted ? text : `${text}\n서버와 연결이 끊겨 결과를 받지 못했습니다.`);
}

/** Folders nobody wants to see in the list of a team's files. */
const DULL = [".git", "node_modules", ".venv", "venv", "__pycache__"];
const FILES = 500;
async function filesHere(folder: string) {
  const found: { path: string; size: number; at: number }[] = [];
  const open = [""];
  for (let looked = 0; open.length && looked < 50000; ) {
    const inside = open.shift()!;
    const entries = await fs.readdir(path.join(folder, inside), { withFileTypes: true }).catch(() => []);
    looked += entries.length;
    for (const entry of entries) {
      const name = inside ? `${inside}/${entry.name}` : entry.name;
      if (entry.isDirectory() && !DULL.includes(entry.name)) open.push(name);
      if (!entry.isFile()) continue;
      const info = await fs.stat(path.join(folder, name)).catch(() => undefined);
      if (info) found.push({ path: name, size: info.size, at: Math.round(info.mtimeMs) });
    }
  }
  return found.sort((a, b) => b.at - a.at).slice(0, FILES);
}

const FOLDER = "$HOME/.harbor/team/files/$1";
// GNU and BusyBox take the format of `stat` after -c, the BSDs after -f.
const LIST = `cd "${FOLDER}" 2>/dev/null || exit 0
if stat -c %s . >/dev/null 2>&1; then o=-c f='%Y %s %n'; else o=-f f='%m %z %N'; fi
find . \\( ${DULL.map((name) => `-name ${name}`).join(" -o ")} \\) -prune -o -type f -exec stat "$o" "$f" {} + 2>/dev/null | sort -rn | head -n ${FILES}`;

export function createTeamShell(deps: TeamComputers): TeamShell {
  const here = (team: TeamRef) => path.join(deps.data, "teams-files", teamShort(team.teamId));
  const there = (team: TeamRef, script: string) =>
    scriptOnServer(deps, team.hostId, script, [teamShort(team.teamId)]);
  return {
    async name(hostId) {
      return isServer(deps, hostId) || process.platform !== "win32" ? "bash" : "cmd.exe";
    },
    async run(input, signal) {
      if (signal.aborted) return { code: null, tail: "", ms: 0 };
      return isServer(deps, input.hostId) ? runThere(deps, input, signal) : runHere(input, signal);
    },
    async folder(team) {
      if (!isServer(deps, team.hostId)) {
        await fs.mkdir(here(team), { recursive: true, mode: 0o700 });
        return here(team);
      }
      const { code, out, err } = await there(team, `umask 077; mkdir -p "${FOLDER}" && printf %s "${FOLDER}"`);
      if (code) throw new Error(`서버에 팀 폴더를 만들지 못했습니다. ${err.trim()}`);
      return out;
    },
    async files(team) {
      if (!isServer(deps, team.hostId)) return filesHere(here(team));
      const { out } = await there(team, LIST);
      return out.split("\n").flatMap((line) => {
        const [, at, size, name] = /^(\d+) (\d+) \.\/(.+)$/.exec(line) || [];
        return name ? [{ path: name, size: Number(size), at: Number(at) * 1000 }] : [];
      });
    },
    async remove(team) {
      // A server that was taken out of Harbor cannot be reached any more.
      if (!deps.host(team.hostId)) return;
      if (!isServer(deps, team.hostId)) return wipeHere(here(team));
      const { code, err } = await there(team, `rm -rf "${FOLDER}"`);
      if (code) throw new Error(`서버의 팀 폴더를 지우지 못했습니다. ${err.trim()}`);
    },
  };
}
