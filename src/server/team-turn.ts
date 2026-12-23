import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, promises as fs } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import type { TeamAccess } from "../shared/team.js";
import type { HostConfig } from "../shared/types.js";
import { findCommand, inspectInstall } from "./cli-updates.js";
import { installedClaudeExecutable } from "./ide-chat-claude.js";
import { withAcp } from "./side-antigravity.js";
import { shellQuote } from "./ssh.js";
import { antigravityTurn } from "./team-agy.js";
import { NODE_RUNNER, PORT_MARK, POWERSHELL_HOOK, PYTHON_HELPER, PYTHON_HOOK, PYTHON_RUNNER, TOKEN_MARK } from "./team-runner.js";
import { teamSignature, type TurnEnd, type TurnEvent, type TurnHandle, type TurnInput, type TurnRef, type TurnRunner } from "./team-ports.js";
import { TurnReader } from "./team-stream.js";

/**
 * Turns of team members. Each is a CLI under a small runner that lives apart
 * from Harbor (team-runner.ts) and keeps a record in the turn's folder. Harbor
 * only follows the record, so a closed or restarted Harbor loses nothing.
 */

export type TurnsOptions = {
  /** Where turns on this computer keep their folders. */
  root: string;
  host(id: string): HostConfig | undefined;
  /** Runs one command on a server with `input` on its stdin; rejects when it
   * fails (with `exitCode`) or when the server cannot be reached. */
  remote(hostId: string, command: string, input: string, options: { timeoutMs?: number; limit?: number }): Promise<string>;
  password(hostId: string): Promise<string | undefined>;
  /** Claude Code on this computer. */
  claude?(): Promise<string>;
  now?(): number;
};

type On = (event: TurnEvent, position: number) => void;
type Json = Record<string, any>;

const TURN_ID = /^[a-zA-Z0-9-]{8,64}$/;
/** A runner whose counter stood still this long is looked for. */
const STILL_MS = 20_000;
/** On a server it begins behind a login that may load a lot. */
const START_MS = 3 * 60_000;
const DAY_MS = 24 * 3_600_000;

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

// ---- Command lines ---------------------------------------------------------

const claudeNever =
  "CronCreate,CronDelete,CronList,RemoteTrigger,SendMessage,ListAgents,PushNotification,SavePlugin,ScheduleWakeup,EnterWorktree,ExitWorktree,Workflow,Task,Agent,AskUserQuestion,EnterPlanMode,ExitPlanMode";
const claudeAccess: Record<TeamAccess, string[]> = {
  full: ["--permission-mode", "bypassPermissions"],
  edit: [
    ...["--tools", "Read,Grep,Glob,Edit,Write,NotebookEdit,WebSearch,WebFetch"],
    ...["--permission-mode", "acceptEdits", "--allowedTools", "mcp__team,Read,Grep,Glob,WebSearch,WebFetch"],
  ],
  read: [
    ...["--tools", "Read,Grep,Glob,WebSearch,WebFetch"],
    ...["--permission-mode", "default", "--allowedTools", "mcp__team,Read,Grep,Glob,WebSearch,WebFetch"],
  ],
};
const codexSandbox: Record<TeamAccess, string> = {
  full: "danger-full-access",
  edit: "workspace-write",
  read: "read-only",
};

/** Claude refuses to go without its questions as root. There it gets a list of
 * what it may do unasked; files in .git, .claude and the like stay closed to
 * its file tools. */
const claudeAsRoot = [
  ...["--permission-mode", "acceptEdits"],
  ...["--allowedTools", "mcp__team,Bash,Monitor,Read,Edit,Write,NotebookEdit,WebSearch,WebFetch,Skill"],
];

/** The computer a turn runs on, as far as the command line depends on it. */
export type Machine = {
  windows: boolean;
  /** The CLI runs as the user who may do everything. */
  asRoot: boolean;
  /** The turn's folder. */
  dir: string;
  /** The CLI. */
  program: string;
  /** Runs a CLI that is a script; only known for this computer. */
  node?: string;
  /** Runs `hook.py` where Codex has no PowerShell. */
  python: string;
  /** What the user set for Codex. */
  codex: { model?: string; model_reasoning_effort?: string; model_provider?: string; profile?: string };
};
export type Launch = {
  command: string;
  args: string[];
  env: Record<string, string>;
  /** Files the runner fills in and writes. */
  files: Record<string, string>;
  card: string;
  prompt: string;
};

/** How long Windows counts a command line: in letters, after quoting. */
const lineLength = (words: string[]) => words.reduce((sum, w) => sum + 3 + w.length + (w.match(/["\\]/g)?.length || 0), 0);

export function launchOf(input: TurnInput, machine: Machine): Launch {
  const { windows, dir, program, node } = machine;
  const js = node && /\.(?:js|cjs|mjs)$/i.test(program);
  const command = js ? node : program;
  const env: Record<string, string> = {
    DISABLE_AUTOUPDATER: "1",
    ...(js ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
    ...(input.ownCopy ? teamSignature : {}),
  };
  const at = (name: string) => (windows ? join(dir, name) : `${dir}/${name}`);
  const effort = input.effort && input.effort !== "default" ? input.effort : undefined;
  let args: string[],
    files: Record<string, string>,
    prompt = input.prompt;
  // The card may stand in the command line where nobody else can read that:
  // on Windows, which ends a line at 32,767.
  const inLine = (card: string[]) => windows && lineLength([command, ...args, ...card]) < 30_000;
  if (input.provider === "claude") {
    const url = `http://127.0.0.1:${PORT_MARK}/${TOKEN_MARK}`;
    const hook = [{ hooks: [{ type: "http", url: `${url}/hook`, timeout: 30 }] }];
    files = {
      "mcp.json": JSON.stringify({ mcpServers: { team: { type: "http", url: `${url}/mcp` } } }),
      "settings.json": JSON.stringify({
        disableAllHooks: false,
        hooks: { UserPromptSubmit: hook, PreToolUse: hook, PostToolUse: hook, PostToolUseFailure: hook, Stop: hook },
      }),
    };
    args = [
      ...["--print", "--output-format", "stream-json", "--verbose"],
      ...(input.model ? ["--model", input.model] : []),
      ...(effort ? ["--effort", effort] : []),
      ...(input.session ? [input.session.resume ? "--resume" : "--session-id", input.session.id] : []),
      ...["--strict-mcp-config", "--mcp-config", at("mcp.json"), "--settings", at("settings.json")],
      ...(machine.asRoot && input.access === "full" ? claudeAsRoot : claudeAccess[input.access]),
      ...["--disallowedTools", claudeNever],
      ...input.extraFolders.flatMap((folder) => ["--add-dir", folder]),
    ];
    const card = ["--append-system-prompt", input.card];
    args.push(...(inLine(card) ? card : ["--append-system-prompt-file", at("card.txt")]));
  } else {
    env.HARBOR_TEAM_TOKEN = TOKEN_MARK;
    files = windows ? { "hook.txt": POWERSHELL_HOOK } : { "hook.py": PYTHON_HOOK };
    const set = (key: string, value: unknown) => ["-c", `${key}=${typeof value === "string" ? value : JSON.stringify(value)}`];
    const text = (value: string) => JSON.stringify(value);
    const own = !!(machine.codex.model_provider || machine.codex.profile);
    const model = input.model || (own ? undefined : machine.codex.model);
    const thinking = effort || (input.model || own ? undefined : machine.codex.model_reasoning_effort);
    args = [
      ...["exec", ...(input.session?.resume ? ["resume"] : []), "--json", "--skip-git-repo-check"],
      // A provider of the user's own is described only in the user's config.
      ...(own ? [] : ["--ignore-user-config"]),
      ...["--disable", "apps", "--disable", "multi_agent"],
      ...(model ? ["--model", model] : []),
      ...(thinking ? set("model_reasoning_effort", text(thinking)) : []),
      ...set("approval_policy", text("never")),
      ...set("sandbox_mode", text(codexSandbox[input.access])),
      ...(input.access === "edit" && input.extraFolders.length ? set("sandbox_workspace_write.writable_roots", input.extraFolders) : []),
      // The token is not in the address, for the same reason as the card.
      ...set(
        "mcp_servers.team",
        `{url=${text(`http://127.0.0.1:${PORT_MARK}/mcp`)},bearer_token_env_var="HARBOR_TEAM_TOKEN",default_tools_approval_mode="approve",tool_timeout_sec=90}`,
      ),
      ...codexHooks(
        windows
          ? `& ([ScriptBlock]::Create([IO.File]::ReadAllText('${at("hook.txt").replaceAll("'", "''")}')))`
          : `${shellQuote(machine.python)} ${shellQuote(at("hook.py"))}`,
        windows,
      ),
    ];
    const card = set("developer_instructions", text(input.card));
    if (inLine(card)) args.push(...card);
    // The conversation keeps it from the first turn on.
    else if (!input.session?.resume) prompt = `${input.card}\n\n---\n\n${prompt}`;
    args.push(...(input.session?.resume ? [input.session.id] : []), "-");
  }
  return { command, args: js ? [program, ...args] : args, env, files, card: input.card, prompt };
}

/**
 * Our hooks for this one process, with the trust Codex wants for them: the
 * hash of their normalized definition (see annotation-hook.ts). MCP tools need
 * no hook, and each hook is a program start.
 */
function codexHooks(command: string, windows: boolean): string[] {
  const events: [name: string, id: string, extra: { matcher?: string; limit?: number }][] = [
    ["UserPromptSubmit", "user_prompt_submit", {}],
    ["PreToolUse", "pre_tool_use", { matcher: "^(?:[^m]|m[^c]|mc[^p])" }],
    ["PostToolUse", "post_tool_use", { matcher: "^(?:[^m]|m[^c]|mc[^p])", limit: 131072 }],
    ["Stop", "stop", {}],
  ];
  const text = (value: string) => JSON.stringify(value);
  const source = windows ? "C:\\<session-flags>\\config.toml" : "/<session-flags>/config.toml";
  const trust = events.map(([, id, { matcher, limit }]) => {
    // The keys are in alphabetical order, as Codex writes them.
    const identity = JSON.stringify({
      event_name: id,
      hooks: [{ ...(limit ? { additionalContextLimit: limit } : {}), async: false, command, timeout: 20, type: "command" }],
      ...(matcher ? { matcher } : {}),
    });
    return `${text(`${source}:${id}:0:0`)}={trusted_hash=${text(`sha256:${createHash("sha256").update(identity).digest("hex")}`)}}`;
  });
  return [
    ...["-c", "features.hooks=true"],
    ...events.flatMap(([name, , { matcher, limit }]) => [
      "-c",
      `hooks.${name}=[{${matcher ? `matcher=${text(matcher)},` : ""}hooks=[{type="command",command=${text(command)},timeout=20${limit ? `,additionalContextLimit=${limit}` : ""}}]}]`,
    ]),
    ...["-c", `hooks.state={${trust.join(",")}}`],
  ];
}

/** The lines before the first table of Codex's config that a turn needs. */
export function codexDefaults(toml: string): Machine["codex"] {
  const found: Json = {};
  for (const line of toml.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) break;
    const match = /^\s*(model|model_reasoning_effort|model_provider|profile)\s*=\s*["'](.*?)["']\s*(?:#.*)?$/.exec(line);
    if (match) found[match[1]] = match[2];
  }
  return found;
}

/** The files of a turn. `job.json` holds no secret: the runner makes the
 * token itself. */
function folderOf(input: TurnInput, launch: Launch, runner: [name: string, text: string], now: number): Record<string, string> {
  return {
    "job.json": JSON.stringify({
      provider: input.provider,
      command: launch.command,
      args: launch.args,
      cwd: input.cwd,
      env: launch.env,
      files: launch.files,
      tools: input.tools,
      guard: input.guard,
      allowed: input.allowed,
      closed: input.closed,
      open: [input.cwd, ...input.extraFolders],
      must: input.must,
      // Not a moment: the clock of a server may be wrong, and computers sleep.
      lastsMs: input.deadlineAt && input.deadlineAt - now,
    }),
    "card.txt": launch.card,
    "prompt.txt": launch.prompt,
    [runner[0]]: runner[1],
  };
}

// ---- Following -------------------------------------------------------------

/** Where a turn's folder is and how Harbor reaches it. */
interface Place {
  /** Puts a file into the folder. Settles when it is there, or when the turn
   * needs it no more. */
  put(turn: Turn, name: string, text: string): Promise<void>;
  remove(turn: Turn): Promise<void>;
}

let stamps = 0;
let newest = 0;
/** Names that sort by time, also for two messages in one millisecond. */
const stamp = (now: number) => {
  newest = Math.max(newest, now);
  return `${String(newest).padStart(15, "0")}-${String(++stamps).padStart(8, "0")}`;
};

/** One turn as Harbor sees it. */
class Turn implements TurnHandle {
  readonly ended: Promise<TurnEnd>;
  /** Bytes of the record that were read: whole lines. */
  offset = 0;
  over = false;
  /** Somebody wants it to end. */
  asked = false;
  private settle!: (end: TurnEnd) => void;
  private readonly reader: TurnReader;
  private alive = "";
  private still = 0;
  private patience = STILL_MS;
  private doing?: TurnEvent;
  private cut = false;

  constructor(
    readonly ref: TurnRef,
    /** Events up to here were delivered by an earlier Harbor. */
    private position: number,
    private readonly on: On,
    private readonly place: Place,
    private readonly now: () => number,
  ) {
    this.reader = new TurnReader(ref.provider, ref.hostId);
    this.ended = new Promise((settle) => (this.settle = settle));
  }

  /**
   * Reads whole lines of the record. After a restart it starts at the
   * beginning again, because the reader needs what came before; what was
   * delivered already is left out. A line may cause several events: all but
   * the last get places inside the line.
   */
  take(bytes: Buffer) {
    for (let from = 0, end = 0; !this.over && (end = bytes.indexOf(10, from)) >= 0; from = end + 1) {
      const begin = this.offset;
      this.offset += end - from + 1;
      this.emit(this.reader.push(bytes.toString("utf8", from, end)), begin, this.offset);
      if (this.reader.over) this.finish(this.reader.over);
    }
  }

  private emit(events: TurnEvent[], begin: number, end: number) {
    events.forEach((event, i) => {
      if (event.kind === "doing") this.doing = event;
      const position = i === events.length - 1 ? end : begin + i + 1;
      if (position > this.position) this.tell(event, position);
    });
  }

  private tell(event: TurnEvent, position: number) {
    this.position = position;
    try {
      this.on(event, position);
    } catch {
      // A fault in who listens must not stop the turn.
    }
  }

  private finish(end: TurnEnd) {
    this.over = true;
    this.settle(end);
  }

  /** Looks at the runner's counter. True: it stood still for so long that the
   * runner may be gone. Only time in which it was watched counts. */
  suspicious(alive: string, passed: number) {
    this.still = alive === this.alive ? this.still + passed : 0;
    this.alive = alive;
    return this.still >= (this.asked ? 6000 : this.patience);
  }

  /** From now on the counter may stand still for `ms`. */
  trust(ms = STILL_MS) {
    this.patience = ms;
    this.still = 0;
  }

  /** The runner is gone without a last word. */
  lose() {
    if (this.over) return;
    const { end, events } = this.reader.gone(this.asked);
    this.emit(events, this.offset, this.offset + 1);
    this.finish(end);
  }

  /** The connection to the server broke, or is there again. */
  line(connected: boolean) {
    if (this.over || connected === !this.cut) return;
    this.cut = !connected;
    if (!connected) this.tell({ kind: "warning", text: "서버와 연결이 끊겨 다시 잇는 중" }, this.position);
    else if (this.doing) this.tell(this.doing, this.position);
  }

  give(id: string, text: string) {
    return this.put(`inbox/${stamp(this.now())}.json`, { id, text });
  }
  async reply(callId: string, text: string, failed = false) {
    if (/^c\d+$/.test(callId)) await this.put(`reply/${callId}.json`, { text, failed });
  }
  allow(command: string) {
    return this.put(`allow/${createHash("sha256").update(command).digest("hex").slice(0, 32)}.json`, { command });
  }
  stop() {
    this.asked = true;
    return this.put("stop", {});
  }
  async cleanup() {
    this.over = true;
    await this.place.remove(this);
  }
  private async put(name: string, value: Json) {
    if (!this.over) await this.place.put(this, name, JSON.stringify(value));
  }
}

// ---- This computer ---------------------------------------------------------

const run = (command: string, args: string[]) =>
  new Promise<string>((resolve, reject) =>
    execFile(command, args, { windowsHide: true, timeout: 20_000, env: { ...process.env, LC_ALL: "C" } }, (error, stdout) =>
      error ? reject(error) : resolve(stdout.trim()),
    ),
  );

/** Whether a program that Harbor or a runner started is still there. Its
 * number alone says nothing: the system gives it to others later. */
async function runs(one: { pid?: number; born?: number } | undefined): Promise<boolean> {
  if (!one?.pid || !one.born) return false;
  try {
    process.kill(one.pid, 0);
  } catch {
    // The number is free, or belongs to a program that is not the user's.
    return false;
  }
  try {
    const born =
      process.platform === "win32"
        ? Number(
            await run("powershell.exe", [
              "-NoProfile",
              "-NonInteractive",
              "-Command",
              `[long]((Get-Process -Id ${Number(one.pid)} -ErrorAction Stop).StartTime.ToUniversalTime() - [datetime]'1970-01-01').TotalMilliseconds`,
            ]),
          )
        : Date.parse(await run("ps", ["-o", "lstart=", "-p", String(one.pid)]));
    return !(Math.abs(born - one.born) > 5000);
  } catch {
    // It is there, but the system does not say since when: better to wait than
    // to call a working AI lost.
    return true;
  }
}

class ThisComputer implements Place {
  private closed = false;
  private counter = 0;
  private swept = false;

  constructor(
    private readonly root: string,
    private readonly now: () => number,
  ) {}

  dir(turnId: string) {
    return join(this.root, turnId);
  }

  async start(turnId: string, files: Record<string, string>) {
    const dir = this.dir(turnId);
    await fs.mkdir(this.root, { recursive: true, mode: 0o700 });
    await this.sweep();
    // Fails when it is there already: one id is one turn.
    await fs.mkdir(dir, { mode: 0o700 });
    try {
      for (const name of ["inbox", "reply", "allow"]) await fs.mkdir(join(dir, name), { mode: 0o700 });
      for (const [name, text] of Object.entries(files)) await fs.writeFile(join(dir, name), text, { mode: 0o600 });
      const runner = spawn(process.execPath, [join(dir, "runner.cjs")], {
        // Not the release folder: an update could not replace it.
        cwd: this.root,
        detached: true,
        stdio: "ignore",
        windowsHide: true,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      });
      await new Promise<void>((resolve, reject) => {
        runner.once("spawn", resolve);
        runner.once("error", reject);
      });
      runner.unref();
    } catch (error) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  }

  /** Folders nobody came back for. */
  private async sweep() {
    if (this.swept) return;
    this.swept = true;
    for (const name of await fs.readdir(this.root).catch(() => [])) {
      const dir = join(this.root, name);
      const { mtimeMs } = await fs.stat(dir).catch(() => ({ mtimeMs: Infinity }));
      if (TURN_ID.test(name) && this.now() - mtimeMs > 30 * DAY_MS) await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async follow(turn: Turn) {
    const dir = this.dir(turn.ref.turnId);
    let last = performance.now(),
      since = 3000;
    while (!turn.over && !this.closed) {
      await this.read(turn);
      const now = performance.now();
      // A computer that slept did not watch anything.
      const passed = Math.min(now - last, 1000);
      last = now;
      since += passed;
      if (!turn.over && !this.closed && since >= 3000) {
        await fs.writeFile(join(dir, "harbor"), `${this.now()}-${++this.counter}`).catch(() => {});
        if (turn.suspicious(await fs.readFile(join(dir, "alive"), "utf8").catch(() => ""), since)) await this.check(turn);
        since = 0;
      }
      if (!turn.over) await sleep(200);
    }
  }

  private async read(turn: Turn) {
    const file = await fs.open(join(this.dir(turn.ref.turnId), "stream.jsonl"), "r").catch(() => undefined);
    if (!file) return;
    try {
      for (let size = 1 << 20; !turn.over; ) {
        const buffer = Buffer.allocUnsafe(size);
        const { bytesRead } = await file.read(buffer, 0, size, turn.offset);
        const end = bytesRead ? buffer.lastIndexOf(10, bytesRead - 1) + 1 : 0;
        if (this.closed) break;
        if (end) turn.take(buffer.subarray(0, end));
        else if (bytesRead < size) break;
        else size *= 4;
      }
    } catch {
      // Tried again in a moment.
    } finally {
      await file.close();
    }
  }

  private async check(turn: Turn) {
    const dir = this.dir(turn.ref.turnId);
    // With the lock taken it cannot begin any more.
    await fs.writeFile(join(dir, "lock"), "", { flag: "wx" }).catch(() => {});
    const state: Json = await fs
      .readFile(join(dir, "state.json"), "utf8")
      .then(JSON.parse)
      .catch(() => ({}));
    if (await runs(state.runner)) return turn.trust();
    await this.read(turn);
    if (turn.over || this.closed) return;
    if (await runs(state.cli)) await endTree(state.cli.pid);
    turn.lose();
  }

  async put(turn: Turn, name: string, text: string) {
    const file = join(this.dir(turn.ref.turnId), name);
    for (let tries = 0; tries < 5 && !turn.over; tries++) {
      try {
        await fs.writeFile(`${file}.tmp`, text, { mode: 0o600 });
        return await fs.rename(`${file}.tmp`, file);
      } catch {
        // A full disk or a virus scanner. The member goes on without it, and
        // what was not given is given with its next turn.
        await sleep(200);
      }
    }
  }

  async remove(turn: Turn) {
    // Something it left running may still hold a file; the sweep gets the rest.
    await fs.rm(this.dir(turn.ref.turnId), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }

  close() {
    this.closed = true;
  }
}

async function endTree(pid: number) {
  if (process.platform === "win32") await run("taskkill", ["/PID", String(pid), "/T", "/F"]).catch(() => {});
  else
    for (const signal of ["SIGTERM", "SIGKILL"] as const) {
      try {
        process.kill(-pid, signal);
      } catch {}
      if (signal === "SIGTERM") await sleep(2000);
    }
}

// ---- Servers ---------------------------------------------------------------

type Look = { root: string; python: string; config: Machine["codex"]; program: string; asRoot: boolean; login: string };
/** The user's own shell knows where the programs are. */
const login = (interactive: boolean) => `exec "\${SHELL:-/bin/sh}" -${interactive ? "i" : ""}lc 'exec python3 -'`;

/** All turns on one server: they share one channel that waits for news. */
class Server implements Place {
  private readonly turns = new Map<string, Turn>();
  private readonly looks = new Map<string, { at: number; look: Promise<Look> }>();
  private python?: Promise<string>;
  private starts = Promise.resolve();
  private waiting: { turn: Turn; write: Json; done: () => void }[] = [];
  private polling = false;
  private sending = false;
  private closed = false;
  private readonly pausing = new Set<() => void>();

  constructor(
    private readonly hostId: string,
    private readonly remote: TurnsOptions["remote"],
  ) {}

  private async ask(command: string, request: Json, timeoutMs = 30_000): Promise<{ head: Json; data: Buffer }> {
    const input = `${PYTHON_HELPER}\nmain(json.loads(base64.b64decode('${Buffer.from(JSON.stringify(request)).toString("base64")}').decode()))\n`;
    const text = await this.remote(this.hostId, command, input, { timeoutMs, limit: 8 * 1024 * 1024 });
    const packed = /HARBOR-TEAM:([A-Za-z0-9+/=]+):END/.exec(text)?.[1];
    if (!packed) throw new Error("서버의 답을 읽지 못했습니다.");
    const all = inflateSync(Buffer.from(packed, "base64"));
    const end = all.indexOf(10);
    return { head: JSON.parse(all.toString("utf8", 0, end)), data: all.subarray(end + 1) };
  }

  /** What is on the server. Some set up their programs only for a shell that
   * somebody types in, so that one is tried second. */
  look(program: string): Promise<Look> {
    const known = this.looks.get(program);
    if (known && performance.now() - known.at < 60_000) return known.look;
    const look = (async () => {
      let found: Look | undefined, problem: unknown;
      for (const interactive of [false, true]) {
        const command = login(interactive);
        try {
          const { head } = await this.ask(command, { do: "look", program });
          found = { ...(head as Look), login: command };
          if (found.program) break;
        } catch (error) {
          problem = error;
          // Without an exit code it is the connection, not the shell.
          if ((error as { exitCode?: number }).exitCode === undefined) break;
        }
      }
      if (found) return found;
      const code = (problem as { exitCode?: number }).exitCode;
      throw code === 127 ? new Error("서버에 python3가 없어 팀을 돌릴 수 없습니다.") : problem;
    })();
    this.looks.set(program, { at: performance.now(), look });
    look.catch(() => this.looks.delete(program));
    return look;
  }

  private async helper(request: Json, timeoutMs?: number) {
    this.python ??= this.look("python3").then((look) => look.python);
    try {
      return await this.ask(`exec ${shellQuote(await this.python)} -`, request, timeoutMs);
    } catch (error) {
      this.python = undefined;
      throw error;
    }
  }

  /** Waits, but not once the connection is back or Harbor closes. */
  private async pause(ms: number) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await new Promise<void>((go) => {
      timer = setTimeout(go, ms);
      this.pausing.add(go);
    });
    clearTimeout(timer);
  }
  private wake() {
    for (const go of this.pausing) go();
    this.pausing.clear();
  }

  async start(turn: Turn, look: Look, cwd: string, files: Record<string, string>) {
    const { head } = await this.helper({ do: "make", turn: turn.ref.turnId, cwd, files }, 60_000);
    if (head.problem === "cwd") throw new Error(`서버에 작업 폴더가 없습니다: ${cwd}`);
    turn.trust(Infinity);
    this.follow(turn);
    // One after another: each is a whole login.
    this.starts = this.starts.then(() => this.launch(turn, look.login));
  }

  /** It may have begun even when the answer gets lost. So it is asked for again
   * until it is heard, and the server does it only once. */
  private async launch(turn: Turn, login: string) {
    turn.trust(START_MS);
    for (let failures = 0; !turn.over && !this.closed; ) {
      try {
        await this.ask(login, { do: "launch", turn: turn.ref.turnId }, 60_000);
        return turn.trust();
      } catch {
        await this.pause(Math.min(15_000, 500 * 2 ** ++failures));
      }
    }
  }

  async exists(turnId: string) {
    const { head } = await this.helper({ do: "poll", wait: 0, jobs: [{ turn: turnId, offset: Number.MAX_SAFE_INTEGER }] });
    return !!head.jobs[0].there;
  }

  follow(turn: Turn) {
    this.turns.set(turn.ref.turnId, turn);
    this.wake();
    if (!this.polling) void this.poll();
  }

  private async poll() {
    this.polling = true;
    let failures = 0,
      last = performance.now();
    // After the caller has its handle.
    await sleep(0);
    for (;;) {
      for (const [id, turn] of this.turns) if (turn.over) this.turns.delete(id);
      if (!this.turns.size || this.closed) break;
      const turns = [...this.turns.values()];
      // A turn that is new gets its first look soon.
      const wait = turns.some((t) => !t.offset) ? 2 : 10;
      try {
        const { head, data } = await this.helper(
          { do: "poll", wait, jobs: turns.map((t) => ({ turn: t.ref.turnId, offset: t.offset })) },
          (wait + 30) * 1000,
        );
        if (this.closed) break;
        const now = performance.now();
        const passed = Math.min(now - last, (wait + 5) * 1000);
        last = now;
        if (failures) this.wake();
        failures = 0;
        let from = 0;
        for (const [i, turn] of turns.entries()) {
          const job = head.jobs[i];
          turn.line(true);
          turn.take(data.subarray(from, from + job.size));
          from += job.size;
          if (turn.over || !turn.suspicious(job.alive, passed) || job.size) continue;
          const answer = await this.helper({ do: "end", turn: turn.ref.turnId });
          if (answer.head.runs) turn.trust();
          else turn.lose();
        }
      } catch {
        failures++;
        if (this.closed) break;
        if (failures > 1) for (const turn of turns) turn.line(false);
        await this.pause(Math.min(60_000, 500 * 2 ** failures));
        last = performance.now();
      }
    }
    this.polling = false;
  }

  put(turn: Turn, name: string, text: string) {
    const there = new Promise<void>((done) => this.waiting.push({ turn, write: { turn: turn.ref.turnId, name, text }, done }));
    if (!this.sending) void this.deliver();
    return there;
  }

  /** Delivers in order, however long the server is away. */
  private async deliver() {
    this.sending = true;
    for (let failures = 0; this.waiting.length && !this.closed; ) {
      for (const one of this.waiting) if (one.turn.over) one.done();
      this.waiting = this.waiting.filter((one) => !one.turn.over);
      if (!this.waiting.length) break;
      const batch = [...this.waiting];
      try {
        await this.helper({ do: "write", writes: batch.map((one) => one.write) });
        failures = 0;
        this.waiting.splice(0, batch.length);
        for (const one of batch) one.done();
      } catch {
        await this.pause(Math.min(15_000, 500 * 2 ** ++failures));
      }
    }
    this.sending = false;
  }

  async remove(turn: Turn) {
    this.turns.delete(turn.ref.turnId);
    // What cannot be removed now goes with the next start after a month.
    await this.helper({ do: "remove", turn: turn.ref.turnId }).catch(() => {});
  }

  close() {
    this.closed = true;
    this.wake();
  }
}

// ---- Both ------------------------------------------------------------------

/** Codex on this computer. npm starts it through a batch file, which cannot
 * take long arguments, so the program behind it is used. */
async function localCodex(configured: string): Promise<string> {
  if (process.platform !== "win32") return configured;
  const found = findCommand(configured);
  if (!found) throw new Error("이 컴퓨터에서 Codex를 찾지 못했습니다. 설치했는지, 설정의 Codex 경로가 맞는지 확인해 주세요.");
  if (!/\.(?:cmd|bat)$/i.test(found)) return found;
  const program = (await inspectInstall("codex", configured))?.paths[0];
  if (!program) throw new Error("codex.exe를 찾지 못했습니다. 설정의 Codex 경로에 codex.exe를 적어 주세요.");
  return program;
}

export class Turns implements TurnRunner {
  private readonly here: ThisComputer;
  private readonly servers = new Map<string, Server>();
  private readonly now: () => number;

  constructor(private readonly options: TurnsOptions) {
    this.now = options.now ?? Date.now;
    this.here = new ThisComputer(options.root, this.now);
  }

  private server(hostId: string) {
    let server = this.servers.get(hostId);
    if (!server) this.servers.set(hostId, (server = new Server(hostId, this.options.remote)));
    return server;
  }

  async start(input: TurnInput, on: On): Promise<TurnHandle> {
    const host = this.options.host(input.hostId);
    if (!host) throw new Error("서버를 찾을 수 없습니다.");
    if (!TURN_ID.test(input.turnId)) throw new Error("잘못된 차례 ID입니다.");
    for (const rule of input.guard) new RegExp(rule.pattern, "i");
    const { turnId, provider } = input;
    if (host.kind === "local" && !(await fs.stat(input.cwd).catch(() => undefined))?.isDirectory()) throw new Error(`작업 폴더가 없습니다: ${input.cwd}`);
    if (provider === "antigravity") {
      const password = await this.options.password(input.hostId);
      const env = input.ownCopy ? teamSignature : {};
      const workspace = { cwd: input.cwd, access: input.access === "full" ? "full" : "edit", ask: true, env } as const;
      return antigravityTurn(input, on, (signal, use) => withAcp(host, password, signal, use, workspace), host.kind === "ssh");
    }
    if (host.kind === "ssh") {
      const server = this.server(input.hostId);
      const wanted = provider === "claude" ? "claude" : host.codexPath || "codex";
      const look = await server.look(wanted);
      if (!look.program) throw new Error(`서버에서 ${provider === "claude" ? "Claude Code" : "Codex"}를 찾지 못했습니다. 설치했는지 확인해 주세요.`);
      const launch = launchOf(input, {
        windows: false,
        asRoot: look.asRoot,
        dir: `${look.root}/${turnId}`,
        program: look.program,
        python: look.python,
        codex: look.config,
      });
      const turn = new Turn(input, 0, on, server, this.now);
      await server.start(turn, look, input.cwd, folderOf(input, launch, ["runner.py", PYTHON_RUNNER], this.now()));
      return turn;
    }
    const launch = launchOf(input, {
      windows: process.platform === "win32",
      asRoot: process.getuid?.() === 0,
      dir: this.here.dir(turnId),
      program: provider === "claude" ? await (this.options.claude ?? installedClaudeExecutable)() : await localCodex(host.codexPath || "codex"),
      node: process.execPath,
      python: "python3",
      codex:
        provider === "codex"
          ? codexDefaults(await fs.readFile(join(process.env.CODEX_HOME || join(homedir(), ".codex"), "config.toml"), "utf8").catch(() => ""))
          : {},
    });
    const turn = new Turn(input, 0, on, this.here, this.now);
    await this.here.start(turnId, folderOf(input, launch, ["runner.cjs", NODE_RUNNER], this.now()));
    setTimeout(() => void this.here.follow(turn), 0);
    return turn;
  }

  async attach(ref: TurnRef, position: number, on: On): Promise<TurnHandle | undefined> {
    const host = this.options.host(ref.hostId);
    // An AI that works through ACP ends with Harbor.
    if (!host || !TURN_ID.test(ref.turnId) || ref.provider === "antigravity") return undefined;
    if (host.kind === "ssh") {
      const server = this.server(ref.hostId);
      if (!(await server.exists(ref.turnId))) return undefined;
      const turn = new Turn(ref, position, on, server, this.now);
      server.follow(turn);
      return turn;
    }
    if (!existsSync(this.here.dir(ref.turnId))) return undefined;
    const turn = new Turn(ref, position, on, this.here, this.now);
    setTimeout(() => void this.here.follow(turn), 0);
    return turn;
  }

  /** Stops following. The turns go on. */
  close() {
    this.here.close();
    for (const server of this.servers.values()) server.close();
  }
}
