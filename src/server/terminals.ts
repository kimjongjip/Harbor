import { EventEmitter } from "node:events";
import { createHash, randomUUID } from "node:crypto";
import { researchSettings } from "./research-settings.js";
import { cliApprovalArgs } from "./cli-approval.js";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, resolve } from "node:path";
import { connect as tcpConnect, type Socket } from "node:net";
import { Duplex } from "node:stream";
import { findAntigravity } from "./antigravity.js";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { isLegacySharedCodex, type PeerRuntime } from "./peer-delivery.js";
import type * as pty from "node-pty";
import { spawnLocalPty, type LocalPty } from "./local-pty.js";
import {
  localSessionRecord,
  type LocalSessionRecord,
} from "./local-sessions.js";
import type { Client, ClientChannel } from "ssh2";
import type {
  HostConfig,
  TerminalColors,
  TerminalInfo,
} from "../shared/types.js";
import { remoteCodexCommand, sshArgs } from "./ssh.js";
import { passwordConnection } from "./ssh-connect.js";
import { shellQuote } from "./ssh.js";
import {
  DurableRegistry,
  DurableSshError,
  checkDurableSession,
  createDurableSession,
  disconnectCategory,
  safeSshErrorDetails,
  durableNames,
  durableEnvironmentScript,
  execRemote,
  hostFingerprint,
  restoreDurableSecrets,
  readLinuxBootId,
  staleForwardHolders,
  endStaleForward,
  rebootResume,
  tmux,
  tmuxTarget,
  type DurableRecord,
  type DurableSecrets,
  type DisconnectCategory,
} from "./durable-ssh.js";
import { shellDirectory } from "./ssh.js";
import { TerminalScreen } from "./terminal-screen.js";
import { submitMessage } from "./submit-message.js";
import { noteRest, type WorkSeen } from "./terminal-rest.js";
import { isTerminalProtocolResponse } from "../shared/terminal-protocol-response.js";
import { TerminalColorResponder } from "./terminal-colors.js";
import { ConsoleQueryResponder } from "./terminal-queries.js";
import { TerminalCwdObserver } from "./terminal-cwd.js";
import { claudeArguments, type ClaudeHookEvent } from "./claude-hooks.js";
import {
  bashInitialization,
  codexArguments,
  powershellInitialization,
  powershellStartup,
  remoteStartFolder,
  remoteTerminalCommand,
  type TerminalOptions,
} from "./terminal-shell.js";

interface TerminalBridge {
  port: number;
  issue(id: string): {
    token: string;
    path: string;
    hookToken?: string;
    hookPath?: string;
  };
  revoke(id: string): void;
  restore?(id: string, secrets: DurableSecrets): void;
}
interface Entry {
  info: TerminalInfo;
  process: Pick<pty.IPty, "write" | "resize" | "kill"> & {
    monitorPid?: number;
  };
  buffer: TerminalScreen;
  checkingMobileActivity?: boolean;
  /** Output arrived while the screen was being read: read it again. */
  recheckScreen?: boolean;
  workingConversation?: string;
  /** Claude's prompt box offered "esc to interrupt": no dialog is open. */
  workingPrompt?: boolean;
  /** Runs while Claude's prompt is at rest though its hooks say otherwise. */
  resting?: ReturnType<typeof setTimeout>;
  /** A hook said that Claude works while its title still said that it asks. */
  mayWork?: boolean;
  /** Claude's shells or monitors run in the background and would end with it. */
  jobs?: boolean;
  /** Until when Claude waits to go on by itself, as in a /loop. Its screen does
   * not show it, and the timer ends with it too. */
  wakesAt?: number;
  /** Questions Codex shows as open, and since when its screen shows fewer. */
  questions?: number;
  fewerQuestions?: number;
  /** Since when AgY's screen shows no input box. */
  unclear?: number;
  /** Codex runs here but its launch never reached Harbor: seen on screen. */
  screenAgent?: "codex";
  /** An AI that only its screen tells of asks the user something. */
  asks?: boolean;
  /** For how long the AI rests. */
  seen?: WorkSeen;
  colors: TerminalColorResponder;
  /** This PC on Windows: ConPTY and Codex startup queries, answered here. */
  queries?: ConsoleQueryResponder;
  /** A terminal on this PC, not on an SSH server. */
  local?: boolean;
  /** Resolves when the current local process ends. */
  ended?: Promise<void>;
  lastInput?: number;
  /** The same without a CLI's own questions to the terminal. */
  lastTyped?: number;
  /** What the user types while a message of another session is entered. */
  holding?: string[];
  lastOutput?: number;
  size?: { cols: number; rows: number };
  /** Stopped for a CLI update; resumeLocal reopens it in place. */
  suspended?: boolean;
  cwdObserver: TerminalCwdObserver;
  connection?: Client;
  durable?: {
    record: DurableRecord;
    host: HostConfig;
    password?: string;
    secrets?: DurableSecrets;
    stopped: boolean;
    timer?: ReturnType<typeof setTimeout>;
    monitor?: ReturnType<typeof setInterval>;
    redrawTimer?: ReturnType<typeof setTimeout>;
    reconnecting?: Promise<TerminalInfo>;
    generation: number;
    channel?: ClientChannel;
    cols: number;
    rows: number;
    sockets: Set<Socket>;
    peerRuntime?: PeerRuntime;
    launching?: Promise<void>;
    rebootPending?: {boot:string; nativeId:string; kind:TerminalInfo["agentKind"]};
  };
}

export class Terminals extends EventEmitter {
  private entries = new Map<string, Entry>();
  monitorPid(id: string): number | undefined {
    const entry = this.entries.get(id);
    return entry && !entry.info.exited ? entry.process.monitorPid : undefined;
  }
  private historyRoot?: string;
  private opening = 0;
  private sequence = new Map<string, number>();
  private bridge?: TerminalBridge;
  private registry?: DurableRegistry;
  private recovery?: {
    hosts(): HostConfig[];
    password(host: HostConfig): Promise<string | undefined>;
  };
  private readonly connect: typeof passwordConnection;
  private readonly monitorInterval: number;
  /** Extra environment for CLIs started on this PC (the nightly update
   * turns off Claude Code's own updater while it manages Claude). */
  private localEnvironment?: () => NodeJS.ProcessEnv;
  private notesInUse = () => false;
  constructor(
    options: {
      directory?: string;
      connect?: typeof passwordConnection;
      monitorIntervalMs?: number;
    } = {},
  ) {
    super();
    if (options.directory)
      this.historyRoot = resolve(options.directory, "antigravity");
    if (options.directory)
      this.registry = new DurableRegistry(resolve(options.directory));
    this.connect = options.connect || passwordConnection;
    this.monitorInterval = Math.max(100, options.monitorIntervalMs || 15000);
    // Before anybody else hears of the change.
    this.on("change", this.noteRests);
    this.on("mobileActivity", this.noteRests);
  }
  private noteRests = () => {
    for (const entry of this.entries.values()) {
      const { info } = entry;
      const now = {
        kind: info.agentKind ?? entry.screenAgent,
        works:
          info.agentState === "working" ||
          info.agentState === "waiting" ||
          !!entry.asks ||
          this.screenWorking(entry),
        clear: info.agentKind !== "antigravity" || !entry.unclear,
      };
      if (noteRest(info, (entry.seen ??= {}), now)) this.persist(entry);
    }
  };
  /** Codex tells how a turn ended right after it told that it did, and AgY's
   * hook while its screen still shows the work. */
  markTurnEnding(id: string, sessionId: string, ending: "failed" | "stopped") {
    const entry = this.entries.get(id);
    if (!entry || (entry.info.agentSessionId ?? sessionId) !== sessionId) return;
    (entry.seen ??= {}).ending = ending;
    if (!entry.info.restsSince || entry.info.restsAfter === ending) return;
    entry.info.restsAfter = ending;
    this.persist(entry);
    this.emit("change");
  }
  configureLocalEnvironment(environment: () => NodeJS.ProcessEnv) {
    this.localEnvironment = environment;
  }
  /** For the notes Codex runs a process at the end of every turn, and AgY on a
   * server one at every model call too, so only a terminal made while a
   * project exists gets those hooks. */
  configureNotes(inUse: () => boolean) {
    this.notesInUse = inUse;
  }
  configureRecovery(recovery: {
    hosts(): HostConfig[];
    password(host: HostConfig): Promise<string | undefined>;
  }) {
    this.recovery = recovery;
  }
  powerEvent(event: "suspend" | "resume", at = Date.now()) {
    if (event !== "suspend" && event !== "resume") return;
    this.registry?.trace(
      "system",
      event === "suspend" ? "power-suspend" : "power-resume",
      { at: Number.isSafeInteger(at) && at > 0 ? at : Date.now() },
    );
    if (event === "resume")
      for (const entry of this.entries.values()) {
        if (
          !entry.durable ||
          entry.durable.stopped ||
          entry.info.exited ||
          entry.info.connectionState === "connected"
        )
          continue;
        void this.reconnect(entry.info.id).catch(() => undefined);
      }
  }
  configureBridge(bridge: TerminalBridge) {
    this.bridge = bridge;
  }
  markAgentConnected(
    id: string,
    kind: NonNullable<TerminalInfo["agentKind"]> = "codex",
  ) {
    const entry = this.entries.get(id);
    if (entry && !entry.info.exited) {
      if (entry.info.agentKind !== kind) {
        delete entry.info.agentCompletion;
        if (entry.info.agentKind) {
          delete entry.info.agentSessionId;
          delete entry.info.resumeThreadId;
          delete entry.info.agentState;
          entry.workingConversation = undefined;
          entry.asks = false;
        }
      }
      entry.info.agentConnected = true;
      entry.info.agentKind = kind;
      this.persist(entry);
      this.emit("change");
    }
  }
  markPeerRuntime(id: string, runtime: PeerRuntime) {
    const entry = this.entries.get(id);
    if (!entry || entry.info.exited) return;
    if (
      runtime.kind !== "claude" ||
      runtime.state === "working" ||
      runtime.state === "offline" ||
      (runtime.sessionId && runtime.sessionId !== entry.info.agentSessionId)
    )
      delete entry.info.agentCompletion;
    if (
      entry.durable &&
      runtime.kind === "claude" &&
      runtime.state !== "offline"
    )
      entry.durable.peerRuntime = { ...runtime };
    if (
      entry.durable &&
      runtime.kind === "codex" &&
      runtime.state !== "offline"
    ) {
      const prior = entry.durable.peerRuntime;
      if (runtime.delivery === "shared") {
        entry.durable.peerRuntime = { ...runtime };
      } else if (runtime.endpoint || prior?.endpoint) {
        entry.durable.peerRuntime = {
          ...prior,
          ...runtime,
          endpoint: runtime.endpoint || prior!.endpoint,
        };
        const connection = entry.connection;
        if (connection) {
          const encoded = Buffer.from(
            JSON.stringify(entry.durable.peerRuntime),
          ).toString("base64");
          // The private app-server capability travels over SSH stdin only.
          void execRemote(
            connection,
            "sh -s",
            `${durableEnvironmentScript(entry.durable.record, "HARBOR_CODEX_RUNTIME", encoded)}\n`,
          ).catch(() => undefined);
        }
      }
    }
    if (runtime.state !== "offline" && runtime.sessionId)
      this.confirmReboot(entry, runtime.kind, runtime.sessionId);
    entry.info.peerDelivery = runtime.delivery;
    entry.info.peerDetail = runtime.detail;
    if (runtime.state !== "offline") {
      entry.info.agentKind = runtime.kind;
      if (runtime.kind === "antigravity") entry.info.agentConnected = true;
      if (runtime.sessionId) entry.info.agentSessionId = runtime.sessionId;
      if (runtime.kind !== "claude" || !entry.info.agentState) {
        // The same again can be what was last known before the line was lost.
        if (runtime.state !== "idle" && entry.info.agentState !== runtime.state) {
          const seen = (entry.seen ??= {});
          seen.away = false;
          // A message that waited begins the next turn before a rest is seen.
          if (runtime.state === "working" && entry.info.agentState !== "waiting")
            seen.ending = undefined;
        }
        entry.info.agentState = runtime.state;
      }
    }
    this.persist(entry);
    this.emit("change");
  }
  async connectSharedCodex(id: string, sessionId: string): Promise<Duplex> {
    const entry = this.entries.get(id);
    const host = this.recovery
      ?.hosts()
      .find((h) => h.id === entry?.info.hostId);
    if (
      !entry ||
      !host ||
      entry.info.exited ||
      !entry.info.agentConnected ||
      entry.info.connectionState !== "connected" ||
      entry.info.agentKind !== "codex" ||
      entry.info.agentSessionId !== sessionId ||
      entry.info.peerDelivery !== "shared"
    )
      throw new Error("공유 Codex 대화 연결을 확인하세요.");
    const args = ["app-server", "proxy"];
    if (host.kind === "ssh") {
      const connection = entry.connection;
      if (!connection) throw new Error("SSH 연결 대기 중");
      return new Promise((resolve, reject) =>
        connection.exec(remoteCodexCommand(host, args), (error, channel) => {
          if (error) return reject(error);
          channel.stderr.resume();
          resolve(channel);
        }),
      );
    }
    const child = spawn(host.codexPath || "codex", args, {
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    const stream = Duplex.from({
      writable: child.stdin,
      readable: child.stdout,
    });
    stream.once("close", () => child.kill());
    child.once("error", (error) => stream.destroy(error));
    return stream;
  }

  /** Only connect to this terminal's loopback, through its existing SSH connection. */
  async connectPeerRuntime(id: string, port: number): Promise<Duplex> {
    const entry = this.entries.get(id);
    if (
      !entry ||
      entry.info.exited ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535
    )
      throw new Error("세션의 자동 연결을 사용할 수 없습니다.");
    if (
      entry.durable &&
      (!entry.connection || entry.info.connectionState !== "connected")
    )
      throw new Error("SSH 재연결이 끝난 뒤 AI 연결을 다시 시도하세요.");
    if (entry.connection) {
      return new Promise<Duplex>((resolve, reject) =>
        entry.connection!.forwardOut(
          "127.0.0.1",
          0,
          "127.0.0.1",
          port,
          (error, stream) => (error ? reject(error) : resolve(stream)),
        ),
      );
    }
    // Interactive system-SSH fallback has no managed control connection.
    if (entry.info.integration !== "ready")
      throw new Error("관리형 연결이 아닙니다.");
    return new Promise<Duplex>((resolve, reject) => {
      const socket = tcpConnect({ host: "127.0.0.1", port });
      const fail = (error: Error) => {
        socket.destroy();
        reject(error);
      };
      socket.once("error", fail);
      socket.once("connect", () => {
        socket.setTimeout(0);
        socket.off("error", fail);
        resolve(socket);
      });
      socket.setTimeout(10000, () => fail(new Error("세션 연결 시간 초과")));
    });
  }
  markAgentState(id: string, state: "shell" | "codex") {
    const entry = this.entries.get(id);
    if (entry && !entry.info.exited) {
      delete entry.info.agentCompletion;
      if (state === "shell") {
        this.rememberShutdownExit(entry);
        this.reportReboot(entry, "failed");
      }
      entry.info.agentConnected = state === "codex";
      // Once Codex exits, this shell no longer owns the resumed conversation.
      if (state === "shell") {
        if (entry.durable) {
          delete entry.durable.peerRuntime;
          if (entry.connection)
            void execRemote(
              entry.connection,
              `${tmux(entry.durable.record)} set-environment -u -t ${tmuxTarget(entry.durable.record)} HARBOR_CODEX_RUNTIME`,
            ).catch(() => undefined);
        }
        delete entry.info.resumeThreadId;
        delete entry.info.agentKind;
        delete entry.info.agentState;
        delete entry.info.agentSessionId;
        delete entry.info.peerDelivery;
        delete entry.info.peerDetail;
      }
      this.persist(entry);
      this.emit("change");
    }
  }
  markClaudeEvent(id: string, event: ClaudeHookEvent) {
    const entry = this.entries.get(id);
    if (!entry || entry.info.exited) return;
    const info = entry.info;
    if (
      event.hook_event_name !== "SessionStart" &&
      info.agentSessionId &&
      info.agentSessionId !== event.session_id
    )
      return;
    // The end of an agent that it started is not its own.
    if (event.agent_id && ["Stop", "StopFailure"].includes(event.hook_event_name)) return;
    const seen = (entry.seen ??= {});
    seen.away = false;
    seen.ending = event.hook_event_name === "StopFailure" ? "failed" : undefined;
    if (
      [
        "SessionStart",
        "SessionEnd",
        "UserPromptSubmit",
        "Stop",
        "StopFailure",
        "PostToolUse",
        "PostToolUseFailure",
        "PermissionRequest",
      ].includes(event.hook_event_name)
    )
      delete info.agentCompletion;
    if (event.hook_event_name === "SessionEnd") {
      if (info.agentSessionId !== event.session_id) return;
      this.rememberShutdownExit(entry);
      if (entry.durable?.peerRuntime?.kind === "claude")
        delete entry.durable.peerRuntime;
      delete info.agentKind;
      delete info.agentSessionId;
      delete info.agentState;
      delete info.resumeThreadId;
      info.agentConnected = false;
    } else {
      this.confirmReboot(entry, "claude", event.session_id);
      info.agentKind = "claude";
      info.agentConnected = true;
      info.agentSessionId = event.session_id;
      if (
        event.cwd &&
        !/[\x00-\x1f]/.test(event.cwd) &&
        (isAbsolute(event.cwd) || event.cwd.startsWith("/"))
      )
        info.cwd = event.cwd;
      if (
        ["UserPromptSubmit", "PostToolUse", "PostToolUseFailure"].includes(
          event.hook_event_name,
        )
      ) {
        // A question stays open as long as the title says so: a message sent
        // just before it and another tool that ends are no answer.
        entry.mayWork =
          info.agentState === "waiting" && entry.buffer.claudeTitleRests;
        // A background agent goes on after Claude's own end. When it is done
        // too, only the title tells: without one, Claude stays at rest.
        if (entry.mayWork) {
          // The title can come after the hook: see checkScreen.
        } else if (
          !event.agent_id ||
          info.agentState !== "idle" ||
          entry.buffer.claudeTitleWorks
        )
          info.agentState = "working";
      } else if (
        event.hook_event_name === "PermissionRequest" ||
        (event.hook_event_name === "Notification" &&
          !["idle_prompt", "auth_success"].includes(event.notification_type ?? ""))
      )
        info.agentState = "waiting";
      else if (
        // A compaction restarts the session mid-turn: the turn goes on.
        !(
          event.hook_event_name === "SessionStart" &&
          event.source === "compact" &&
          info.agentState
        ) &&
        // Claude reminds a minute after its answer that it is at rest.
        ["SessionStart", "Stop", "StopFailure", "Notification"].includes(event.hook_event_name)
      )
        info.agentState = "idle";
      if (
        event.hook_event_name === "PostToolUse" &&
        event.tool_name === "ScheduleWakeup"
      ) {
        // A minute more, as it goes on a moment late. Without a time it ends.
        const wait = Math.min(event.tool_input?.delaySeconds ?? 0, 3600);
        entry.wakesAt = wait > 0 ? Date.now() + (wait + 60) * 1000 : undefined;
      }
      if (
        event.hook_event_name === "Stop" &&
        typeof event.last_assistant_message === "string" &&
        event.last_assistant_message.trim() &&
        event.last_assistant_message.length <= 128000
      )
        info.agentCompletion = {
          sessionId: event.session_id,
          textHash: createHash("sha256")
            .update(event.last_assistant_message, "utf8")
            .digest("hex"),
        };
      this.watchRest(entry, true, true);
    }
    this.persist(entry);
    this.emit("change");
  }
  /** Esc ends a turn and closes a question, and no hook tells. The screen
   * does: Claude's prompt box and window title stay at rest. */
  private watchRest(entry: Entry, rest: boolean, again = false) {
    const { info } = entry;
    if (again || !rest) {
      clearTimeout(entry.resting);
      entry.resting = undefined;
    }
    if (!rest || !info.agentState || info.agentState === "idle") return;
    entry.resting ??= setTimeout(async () => {
      entry.resting = undefined;
      const state = info.agentState;
      if (info.exited || info.agentKind !== "claude") return;
      const screen = await entry.buffer.claudeWorking();
      // A hook that came meanwhile knows better.
      if (!screen.rest || entry.resting || info.agentState !== state) return;
      info.agentState = "idle";
      (entry.seen ??= {}).ending = "stopped";
      this.emit("rest", info.id, info.agentSessionId);
      this.persist(entry);
      this.emit("change");
    }, this.claudeRestMs).unref();
  }
  private readonly claudeRestMs = 2_000;
  markClaudeContinuation(id: string, sessionId: string) {
    const entry = this.entries.get(id);
    if (
      !entry ||
      entry.info.exited ||
      entry.info.agentKind !== "claude" ||
      entry.info.agentSessionId !== sessionId
    )
      return;
    // A successful Stop response requested more native work, rather than input.
    delete entry.info.agentCompletion;
    entry.info.agentState = "working";
    this.watchRest(entry, true, true);
    this.persist(entry);
    this.emit("change");
  }
  list() {
    return [...this.entries.values()].map((t) => t.info);
  }
  /** The CLI shows a running turn for the conversation it has open: covers
   * Codex sessions that do not report their state to Harbor, and Claude
   * hook states that lag (a compaction or an approved tool mid-turn). */
  private screenWorking({
    info,
    workingConversation,
    workingPrompt,
    screenAgent,
  }: Entry) {
    // Its name can become known while it works.
    if (
      workingConversation === undefined ||
      (workingConversation &&
        workingConversation !== (info.agentSessionId || info.resumeThreadId))
    )
      return false;
    const kind = info.agentKind ?? screenAgent;
    if (kind === "codex") return info.agentState !== "waiting";
    // A dialog replaces Claude's prompt box, so its hint outranks a waiting
    // state left from an approval that was already answered.
    if (kind === "claude") return workingPrompt || info.agentState !== "waiting";
    // AgY on a server has no other word for it.
    return kind === "antigravity";
  }
  /** The desktop list: each terminal with `screenAgent`, `screenWorking` and
   * `screenAsks`. */
  activityList() {
    return [...this.entries.values()].map((entry) => {
      const screenAgent =
        !entry.info.agentKind && !entry.info.exited
          ? entry.screenAgent
          : undefined;
      const working = this.screenWorking(entry),
        asks = !!entry.asks && !working;
      return screenAgent || working || asks
        ? {
            ...entry.info,
            ...(screenAgent ? { screenAgent } : {}),
            ...(working ? { screenWorking: true } : {}),
            ...(asks ? { screenAsks: true } : {}),
          }
        : entry.info;
    });
  }
  mobileList() {
    // The phone keeps a Codex seen only on screen as the shell it shows, and
    // Claude's hook state beside what its screen shows: the notice of an
    // answer waits for Stop's idle.
    return [...this.entries.values()].map((entry) => {
      const { agentKind, exited } = entry.info,
        info =
          agentKind === "codex" && !exited && entry.questions
            ? { ...entry.info, questions: entry.questions }
            : entry.info;
      if (!agentKind) return info;
      if (!this.screenWorking(entry))
        return entry.asks ? { ...info, screenAsks: true } : info;
      return agentKind === "codex"
        ? { ...info, agentState: "working" as const }
        : { ...info, screenWorking: true };
    });
  }
  /** A frame that is only half drawn can lack them: fewer are taken over when
   * the screen still says so a second later. */
  private countQuestions(entry: Entry, count: number) {
    const before = entry.questions ?? 0;
    if (count >= before) entry.fewerQuestions = undefined;
    else if (Date.now() - (entry.fewerQuestions ??= Date.now()) < 1000) {
      setTimeout(() => {
        if (!entry.info.exited && this.entries.get(entry.info.id) === entry)
          this.checkScreen(entry);
      }, 1000).unref();
      return;
    } else entry.fewerQuestions = undefined;
    if (count === before) return;
    entry.questions = count;
    this.emit("mobileActivity");
  }
  private receive(entry: Entry, data: string) {
    entry.lastOutput = Date.now();
    const reported = entry.cwdObserver.consume(data).at(-1);
    if (reported && reported !== entry.info.cwd) {
      entry.info.cwd = reported;
      this.persist(entry);
      this.emit("change");
    }
    const colored = entry.colors.consume(data);
    const queried = entry.queries?.consume(colored.output);
    const output = queried ? queried.output : colored.output;
    const replies = queried ? [...colored.replies, ...queried.replies] : colored.replies;
    if (!entry.info.exited)
      for (const reply of replies) {
        try {
          entry.process.write(reply);
        } catch {
          /* The PTY may have just closed. */
        }
      }
    if (output) {
      entry.buffer.append(output);
      this.checkScreen(entry);
      this.emit("data", entry.info.id, output);
    }
  }
  /** Reads the CLI's live area shortly after output: whether a turn runs, and
   * for a terminal without a known AI whether Codex is
   * open at all. */
  private checkScreen(entry: Entry) {
    // Harbor's own window for AgY has no such row, and tells its state itself.
    if (
      entry.info.agentKind === "antigravity" &&
      entry.info.program === "antigravity"
    )
      return;
    if (entry.checkingMobileActivity) {
      // The last redraw may come while the screen is being read.
      entry.recheckScreen = true;
      return;
    }
    entry.checkingMobileActivity = true;
    entry.recheckScreen = false;
    setTimeout(async () => {
      try {
        if (entry.info.exited || this.entries.get(entry.info.id) !== entry)
          return;
        const kind = entry.info.agentKind;
        if (!kind) {
          await this.watchScreenAgent(entry);
          return;
        }
        const session =
          entry.info.agentSessionId || entry.info.resumeThreadId || "";
        const codex =
          kind === "codex" ? await entry.buffer.codexState() : undefined;
        const agy = kind === "antigravity" ? await entry.buffer.agyState() : undefined;
        if (kind !== "antigravity") entry.unclear = undefined;
        const unclear = !!entry.unclear;
        const screen =
          kind === "claude"
            ? await entry.buffer.claudeWorking()
            : {
                working: codex ? codex.working : this.agyTurn(entry, agy?.working),
                prompt: false,
                rest: false,
                jobs: false,
              };
        if (
          entry.info.agentKind !== kind ||
          session !==
            (entry.info.agentSessionId || entry.info.resumeThreadId || "")
        )
          return;
        if (codex) this.countQuestions(entry, codex.questions);
        if (kind === "claude") this.watchRest(entry, screen.rest);
        if (
          entry.mayWork &&
          entry.info.agentState === "waiting" &&
          entry.buffer.claudeTitleWorks
        ) {
          entry.mayWork = false;
          entry.info.agentState = "working";
          this.persist(entry);
          this.emit("change");
        }
        entry.jobs = screen.jobs;
        if (screen.working) (entry.seen ??= {}).away = false;
        // Until a new turn is drawn, the end of the one before is still there.
        else if (codex?.ending && entry.info.agentState !== "working")
          (entry.seen ??= {}).ending = codex.ending;
        const current = screen.working ? session : undefined;
        const prompt = screen.working && screen.prompt;
        const asks = !screen.working && this.asksNow(entry, codex ?? agy);
        if (
          entry.workingConversation !== current ||
          !!entry.workingPrompt !== prompt ||
          !!entry.asks !== asks ||
          // Its input box is back: only now is it known that the work ended.
          (unclear && !entry.unclear && !screen.working && entry.seen?.worked)
        ) {
          entry.workingConversation = current;
          entry.workingPrompt = prompt;
          entry.asks = asks;
          this.emit("mobileActivity");
        }
      } finally {
        entry.checkingMobileActivity = false;
        if (
          entry.recheckScreen &&
          !entry.info.exited &&
          this.entries.get(entry.info.id) === entry
        )
          this.checkScreen(entry);
      }
    }, 200).unref();
  }
  /** Choices in the place of the input box are a question to the user when they
   * came up during work, or right after its mark went in a half-drawn frame.
   * At rest it is a list that the user has opened. */
  private asksNow(entry: Entry, screen?: { asks: boolean }) {
    return (
      !!screen?.asks &&
      (!!entry.asks ||
        // No rest was seen since: AgY's question was away for half a frame.
        !!entry.seen?.worked ||
        entry.workingConversation !== undefined ||
        Date.now() - (entry.info.restsSince ?? 0) < 1000)
    );
  }
  /** What stands in place of AgY's input box is a question to the user, once it
   * is still there a second later: until then it can be half a frame. */
  private agyTurn(entry: Entry, working: boolean | undefined) {
    if (working !== undefined) {
      entry.unclear = undefined;
      return working;
    }
    if (Date.now() - (entry.unclear ??= Date.now()) >= 1000) return false;
    setTimeout(() => {
      if (!entry.info.exited && this.entries.get(entry.info.id) === entry)
        this.checkScreen(entry);
    }, 1000).unref();
    return entry.workingConversation !== undefined;
  }
  /** A Codex whose launch never reached Harbor (an older shell, --remote, a
   * shared daemon) is recognised by its status line, and stays recognised
   * while its full-screen view is open: an overlay may hide the line. */
  private async watchScreenAgent(entry: Entry) {
    const screen = await entry.buffer.codexScreen();
    if (entry.info.agentKind || entry.info.exited) return;
    const before = [entry.screenAgent, entry.workingConversation, !!entry.asks];
    if (screen.status) entry.screenAgent = "codex";
    else if (!screen.alternate) entry.screenAgent = undefined;
    entry.asks = !!entry.screenAgent && this.asksNow(entry, screen);
    entry.workingConversation =
      entry.screenAgent && screen.working ? "" : undefined;
    if (screen.working) (entry.seen ??= {}).away = false;
    else if (screen.ending) (entry.seen ??= {}).ending = screen.ending;
    if (
      before[0] !== entry.screenAgent ||
      before[1] !== entry.workingConversation ||
      before[2] !== entry.asks
    )
      this.emit("mobileActivity");
  }
  private exited(entry: Entry, code: number) {
    if (entry.info.exited) return;
    const colorTail = entry.colors.flush();
    const pending = entry.queries
      ? entry.queries.consume(colorTail).output + entry.queries.flush()
      : colorTail;
    if (pending) {
      entry.buffer.append(pending);
      this.emit("data", entry.info.id, pending);
    }
    entry.info.exited = true;
    entry.info.connectionState = "exited";
    entry.info.exitCode = code;
    entry.info.agentConnected = false;
    this.registry?.trace(entry.info.id, "state", { state: "exited" });
    this.bridge?.revoke(entry.info.id);
    this.emit("exit", entry.info.id, code);
    this.emit("change");
  }
  async create(
    host: HostConfig,
    cwd: string,
    password?: string,
    options: TerminalOptions = {},
  ) {
    if (options.sshSessionMode === "tmux" && host.kind !== "ssh")
      throw new Error("tmux 세션 유지는 SSH 서버에서만 선택할 수 있습니다.");
    // Snapshot the user's launch preference. Saving a new server default must
    // never change a running CLI or an existing tmux session's approval mode.
    host = { ...host };
    if (options.researchLaunch) {
      const kind =
        options.program === "antigravity"
          ? "antigravity"
          : (options.program || "").startsWith("claude")
            ? "claude"
            : "codex";
      const settings = researchSettings(kind, {
        model: options.researchLaunch.model,
        effort: options.researchLaunch.effort,
      });
      options = {
        ...options,
        researchLaunch: { cwd: options.researchLaunch.cwd, ...settings },
      };
    }
    if (this.entries.size + this.opening >= 16)
      throw new Error(
        "터미널은 최대 16개까지 열 수 있습니다. 사용하지 않는 터미널을 닫으세요.",
      );
    const agyProgram =
      options.program === "antigravity" ||
      options.program === "antigravity-cli";
    if (agyProgram && host.kind !== "local")
      throw Error("Antigravity는 이 컴퓨터에서 실행할 수 있습니다.");
    const existingFolder = (value?: string) => {
      try {
        return !!value && isAbsolute(value) && statSync(value).isDirectory();
      } catch {
        return false;
      }
    };
    cwd =
      options.program === "antigravity"
        ? options.researchLaunch?.cwd || options.resumeCwd || homedir()
        : host.kind === "local"
          ? // A resumed or restored terminal starts in its folder; a shell
            // or Codex launch has no separate cd step of its own.
            existingFolder(options.resumeCwd)
            ? options.resumeCwd!
            : homedir()
          : // A side shell starts in its AI terminal's folder; the remote
            // shell command falls back to the home folder if it is gone.
            (options.program || "shell") === "shell" &&
            remoteStartFolder(options.startIn)
            ? options.startIn!
            : "~";
    this.opening++;
    const program = options.program || "shell";
    const sequence = (this.sequence.get(host.id) || 0) + 1;
    this.sequence.set(host.id, sequence);
    const info: TerminalInfo = {
      cliApprovalMode:
        !agyProgram && host.cliApprovalMode === "full-access"
          ? "full-access"
          : "native",
      id:
        host.kind === "local" &&
        options.id &&
        /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(options.id) &&
        !this.entries.has(options.id)
          ? options.id
          : randomUUID(),
      hostId: host.id,
      cwd,
      program,
      title:
        options.title?.trim() ||
        `${agyProgram ? "Antigravity" : host.name} ${sequence}`,
      ...(options.claudePeerChannel ? { claudePeerChannel: true } : {}),
      ...(options.openedBy ? { openedBy: options.openedBy } : {}),
      exited: false,
      integration: "unavailable",
      ...(options.researchLaunch
        ? {
            researchSettings: {
              model: options.researchLaunch.model,
              effort: options.researchLaunch.effort,
            },
          }
        : {}),
      ...(host.kind === "local" &&
      program === "shell" &&
      options.startupPlaceholder
        ? { startupPlaceholder: true }
        : {}),
      agentConnected: false,
      connectionState: "connected",
      ...(options.resumeThreadId
        ? { resumeThreadId: options.resumeThreadId }
        : {}),
    };
    try {
      if (host.kind === "ssh") {
        let connection: Client | undefined;
        try {
          connection = await this.connect(host, password);
        } catch (error) {
          // Interactive OpenSSH remains available for key passphrases and jump hosts.
          // A supplied/saved password must fail visibly rather than silently changing auth.
          if (
            password ||
            options.researchLaunch ||
            options.sshSessionMode === "tmux"
          )
            throw error;
        }
        if (connection && options.sshSessionMode === "tmux")
          return await this.remote(
            host,
            info,
            connection,
            options.colors,
            options.resumeCwd,
            options.researchLaunch,
            password,
            options.run,
          );
        if (connection) {
          info.persistent = false;
          info.persistenceDetail =
            "연결이 끊기면 이 터미널의 작업도 종료될 수 있습니다.";
          return await this.ephemeralRemote(
            host,
            info,
            connection,
            options.colors,
            options.resumeCwd,
            options.researchLaunch,
            options.run,
          );
        }
      }
      const child = await this.spawnTerminal(host, info, program, options, cwd);
      const entry: Entry = {
        info,
        process: child,
        buffer: new TerminalScreen(),
        colors: new TerminalColorResponder(options.colors),
        ...(host.kind === "local" && process.platform === "win32"
          ? { queries: new ConsoleQueryResponder() }
          : {}),
        ...(host.kind === "local" ? { local: true } : {}),
        cwdObserver: new TerminalCwdObserver(),
      };
      this.entries.set(info.id, entry);
      this.attachLocal(entry, child);
      this.registry?.trace(info.id, "state", { state: "connected" });
      this.emit("change");
      return info;
    } catch (error) {
      this.bridge?.revoke(info.id);
      throw error;
    } finally {
      this.opening--;
    }
  }
  /** Starts a terminal's process on this PC: the local shell or CLI, or
   * interactive OpenSSH for an SSH server without a saved login. */
  private async spawnTerminal(
    host: HostConfig,
    info: TerminalInfo,
    program: NonNullable<TerminalOptions["program"]>,
    options: TerminalOptions,
    cwd: string,
    size = { cols: 100, rows: 30 },
  ): Promise<LocalPty> {
    let command: string;
    let args: string[];
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
    };
    delete env.HARBOR_SESSION_TOKEN;
    if (host.kind === "local") {
      Object.assign(env, this.localEnvironment?.());
      if (process.platform === "win32" && program !== "antigravity") {
        const agy = findAntigravity();
        if (agy) {
          const key =
            Object.keys(env).find((k) => k.toUpperCase() === "PATH") ||
            "Path";
          const bin = dirname(agy);
          if (
            !(env[key] || "")
              .split(";")
              .some((dir) => dir.toLowerCase() === bin.toLowerCase())
          )
            env[key] = bin + ";" + (env[key] || "");
        }
      }
      if (!isAbsolute(cwd) || !statSync(cwd).isDirectory())
        throw new Error("터미널의 작업 폴더를 확인하세요.");
      if (program === "antigravity-cli") {
        const exe = findAntigravity();
        if (!exe)
          throw Error("이 PC에서 Antigravity CLI(agy)를 찾을 수 없습니다.");
        command = exe;
        args = options.resumeThreadId
          ? ["--conversation", options.resumeThreadId]
          : [];
      } else if (program === "antigravity") {
        const exe = findAntigravity();
        if (!exe)
          throw Error("이 PC에서 Antigravity CLI(agy)를 찾을 수 없습니다.");
        if (!this.bridge || !this.historyRoot)
          throw Error("Harbor 세션 연결이 준비되지 않았습니다.");
        const issued = this.bridge.issue(info.id);
        env.HARBOR_SESSION_TOKEN = issued.token;
        env.HARBOR_AGY_BRIDGE = `http://127.0.0.1:${this.bridge.port}/bridge/mcp`;
        if (options.researchLaunch)
          env.HARBOR_AGY_CONFIG = JSON.stringify({
            model: options.researchLaunch.model,
            effort: options.researchLaunch.effort,
          });
        command = process.execPath;
        args = [
          fileURLToPath(
            new URL(
              import.meta.url.endsWith(".ts")
                ? "../../desktop/antigravity.cjs"
                : "../desktop/antigravity.cjs",
              import.meta.url,
            ),
          ),
          exe,
          this.historyRoot,
          ...(options.resumeThreadId ? [options.resumeThreadId] : []),
        ];
        info.integration = "ready";
      } else if (process.platform === "win32") {
        command = "powershell.exe";
        const issued = this.bridge?.issue(info.id);
        if (issued) {
          env.HARBOR_SESSION_TOKEN = issued.token;
          if (issued.hookToken && issued.hookPath) {
            env.HARBOR_HOOK_TOKEN = issued.hookToken;
            env.HARBOR_HOOK_URL = `http://127.0.0.1:${this.bridge!.port}${issued.hookPath}`;
          }
          info.integration = "ready";
        }
        const url =
          issued && `http://127.0.0.1:${this.bridge!.port}${issued.path}`;
        const script = powershellInitialization(
          host,
          program,
          url,
          options.resumeThreadId,
          !!issued?.hookToken,
          options.resumeCwd,
          options.researchLaunch,
          options.claudePeerChannel,
          options.run,
        );
        const startup = powershellStartup(script);
        args = startup.args;
        Object.assign(env, startup.env);
      } else if (program !== "shell") {
        command = program.startsWith("claude")
          ? "claude"
          : host.codexPath || "codex";
        args = program.startsWith("claude")
          ? [
              ...cliApprovalArgs(host, "claude"),
              ...claudeArguments(
                undefined,
                options.resumeThreadId,
                program === "claude-resume",
              ),
            ]
          : [
              ...cliApprovalArgs(host, "codex"),
              ...codexArguments(program, undefined, options.resumeThreadId),
            ];
      } else {
        if (host.cliApprovalMode === "full-access")
          throw new Error(
            "이 로컬 셸에는 AI 실행 승인 설정을 자동 적용할 수 없습니다. Codex·Claude로 직접 시작하거나 CLI 옵션을 지정하세요.",
          );
        command = process.env.SHELL || "/bin/bash";
        args = ["-l"];
      }
    } else {
      if (program === "shell" && host.cliApprovalMode === "full-access")
        throw new Error(
          "현재 SSH 인증 방식에서는 승인 설정을 적용하는 셸 연결을 사용할 수 없습니다. 저장된 SSH 인증으로 연결하거나 CLI 설정 사용으로 바꾸세요.",
        );
      command = process.platform === "win32" ? "ssh.exe" : "ssh";
      info.persistent = false;
      info.persistenceDetail =
        "연결이 끊기면 이 터미널의 작업도 종료될 수 있습니다.";
      args = [
        ...sshArgs(host, true),
        remoteTerminalCommand(host, cwd, program, options.resumeThreadId),
      ];
    }
    return spawnLocalPty(command, args, {
      useConptyDll: process.platform === "win32",
      name: "xterm-256color",
      cols: size.cols,
      rows: size.rows,
      cwd: host.kind === "local" ? cwd : process.cwd(),
      env,
    });
  }
  /** Output and exit of this process only: one reopened in place (a CLI
   * update) replaces it, and the old one's last events are dropped. */
  private attachLocal(entry: Entry, child: LocalPty) {
    entry.process = child;
    entry.ended = new Promise((resolve) => child.onExit(() => resolve()));
    child.onData((data) => {
      if (entry.process === child) this.receive(entry, data);
    });
    child.onExit(({ exitCode }) => {
      if (entry.process === child) this.exited(entry, exitCode);
    });
  }
  private state(
    entry: Entry,
    state: NonNullable<TerminalInfo["connectionState"]>,
    category?: DisconnectCategory,
  ) {
    entry.info.connectionState = state;
    if (category) {
      entry.info.connectionIssue = category;
      const reasons: Record<DisconnectCategory, string> = {
        network:
          "네트워크 연결이 끊겼습니다.",
        timeout:
          "서버가 응답하지 않습니다.",
        authentication:
          "SSH 인증을 다시 확인하세요.",
        forwarding:
          "서버와의 연결을 복구하지 못했습니다. 다시 연결하세요.",
        "remote-missing":
          "서버에서 이 세션을 찾을 수 없습니다. 서버가 재부팅됐는지 확인하세요.",
        capability: "서버에 tmux와 bash가 필요합니다.",
        management:
          "서버의 세션을 확인하지 못했습니다. tmux와 접근 권한을 확인하세요.",
        transport:
          "SSH 연결이 끊겼습니다.",
        "remote-exit": "서버의 셸이 종료됐습니다.",
        "backend-stop": "Harbor 연결을 분리했습니다. 서버 작업은 유지됩니다.",
      };
      entry.info.disconnectReason = reasons[category];
      entry.info.lastDisconnectedAt = Date.now();
      this.registry?.diagnose(
        entry.info.id,
        category,
        entry.info.reconnectAttempt,
        state,
      );
    } else {
      if (state === "connected") {
        delete entry.info.disconnectReason;
        delete entry.info.connectionIssue;
      }
      this.registry?.trace(entry.info.id, "state", {
        state,
        attempt: entry.info.reconnectAttempt,
      });
    }
    this.persist(entry);
    this.emit("change");
  }
  private persist(entry: Entry) {
    if (entry.durable && !entry.info.exited) {
      const { agentCompletion: _completion, ...savedInfo } = entry.info;
      entry.durable.record.info = savedInfo;
      try {
        this.registry?.put(entry.durable.record);
      } catch {
        /* Another program holds the file for a moment. Many of these come from
           a timer or the line, where an error ends Harbor and all terminals on
           this PC. The registry keeps it, and the next change saves it too. */
      }
    }
  }
  private async forward(
    connection: Client,
    sockets: Set<Socket>,
    requested = 0,
    owner?: { id: string; record: DurableRecord },
  ) {
    if (!this.bridge) return 0;
    const request = () =>
      new Promise<number>((resolve, reject) =>
        connection.forwardIn("127.0.0.1", requested, (error, port) =>
          error ? reject(error) : resolve(port),
        ),
      );
    let remotePort: number;
    try {
      remotePort = await request();
    } catch {
      remotePort =
        requested && owner
          ? await this.releaseStaleForward(connection, owner, request)
          : 0;
      if (!remotePort)
        throw new DurableSshError(
          "forwarding",
          "SSH TCP forwarding을 사용할 수 없습니다. 서버 연결 설정을 확인하세요.",
        );
    }
    if (requested && requested !== remotePort)
      throw new DurableSshError(
        "forwarding",
        "서버와의 연결을 복구하지 못했습니다. 다시 연결하세요.",
      );
    connection.on("tcp connection", (details, accept, reject) => {
      if (details.destIP !== "127.0.0.1" || details.destPort !== remotePort) {
        reject();
        return;
      }
      const socket = tcpConnect({ host: "127.0.0.1", port: this.bridge!.port });
      sockets.add(socket);
      const stream = accept();
      socket.on("error", () => stream.destroy());
      stream.on("error", () => socket.destroy());
      socket.on("close", () => {
        sockets.delete(socket);
        stream.destroy();
      });
      stream.on("close", () => socket.destroy());
      stream.pipe(socket).pipe(stream);
    });
    return remotePort;
  }
  /**
   * The previous port is still taken. If this terminal's own earlier SSH
   * connection holds it (the PC lost power and the server has not noticed),
   * end that connection and ask again. Any other holder is left alone and the
   * reconnect keeps retrying as before. Returns 0 when the port stays taken.
   */
  private async releaseStaleForward(
    connection: Client,
    owner: { id: string; record: DurableRecord },
    request: () => Promise<number>,
  ) {
    let holders: number[];
    try {
      holders = await staleForwardHolders(
        connection,
        owner.record,
        owner.record.remotePort,
      );
    } catch {
      return 0;
    }
    if (!holders.length) return 0;
    for (const pid of holders)
      await endStaleForward(connection, pid).catch(() => undefined);
    this.registry?.trace(owner.id, "stale-forward");
    // sshd lets the port go once it has closed the connection.
    for (const wait of [200, 400, 800, 1600, 3000]) {
      await new Promise((resolve) => setTimeout(resolve, wait));
      try {
        return await request();
      } catch {
        /* Not released yet. */
      }
    }
    return 0;
  }
  private durableInitialization(
    host: HostConfig,
    info: TerminalInfo,
    remotePort: number,
    secrets?: DurableSecrets,
    resumeCwd?: string,
    researchLaunch?: TerminalOptions["researchLaunch"],
    run?: TerminalOptions["run"],
  ) {
    if (!secrets)
      return (
        remoteTerminalCommand(
          host,
          info.cwd,
          info.program || "shell",
          info.resumeThreadId,
        ) + "\n"
      );
    return bashInitialization(
      host,
      info.cwd,
      info.program || "shell",
      {
        token: secrets.token,
        url: `http://127.0.0.1:${remotePort}${secrets.path}`,
        ...(secrets.hookToken && secrets.hookPath
          ? {
              hook: {
                token: secrets.hookToken,
                url: `http://127.0.0.1:${remotePort}${secrets.hookPath}`,
              },
            }
          : {}),
      },
      info.resumeThreadId,
      resumeCwd,
      researchLaunch,
      info.claudePeerChannel,
      this.notesInUse(),
      run,
    );
  }

  private async remote(
    host: HostConfig,
    info: TerminalInfo,
    connection: Client,
    colors?: TerminalColors,
    resumeCwd?: string,
    researchLaunch?: TerminalOptions["researchLaunch"],
    password?: string,
    run?: TerminalOptions["run"],
  ) {
    const sockets = new Set<Socket>();
    let remotePort = 0;
    try {
      try {
        remotePort = await this.forward(connection, sockets);
      } catch (error) {
        if (researchLaunch) throw error;
      }
      try {
        await execRemote(
          connection,
          "command -v tmux >/dev/null 2>&1 || exit 72; command -v bash >/dev/null 2>&1 || exit 73",
        );
      } catch (error) {
        if (
          !(error instanceof DurableSshError) ||
          error.category !== "capability"
        )
          throw error;
        throw new DurableSshError(
          "capability",
          "이 서버에 tmux와 bash가 필요합니다. 설치 후 다시 시도하거나 SSH 세션 방식을 ‘일반 SSH’로 선택하세요.",
        );
      }
      const secrets = remotePort ? this.bridge?.issue(info.id) : undefined;
      if (
        !secrets &&
        (info.program || "shell") === "shell" &&
        host.cliApprovalMode === "full-access"
      )
        throw new Error(
          "서버가 SSH TCP forwarding을 막아 AI 실행 승인 설정을 적용할 수 없습니다. CLI 설정 사용으로 바꾸거나 서버 설정을 확인하세요.",
        );
      const record: DurableRecord = {
        info,
        target: hostFingerprint(host),
        ...durableNames(info.id),
        remotePort,
      };
      info.persistent = true;
      info.persistenceDetail = secrets
        ? "연결이 끊겨도 작업이 유지됩니다. 터미널을 종료하면 작업도 종료됩니다."
        : "연결이 끊겨도 작업이 유지됩니다. 서버가 SSH TCP forwarding을 막아 AI 연동은 쓸 수 없습니다.";
      info.connectionState = "connecting";
      const initialization = this.durableInitialization(
        host,
        info,
        remotePort,
        secrets,
        resumeCwd,
        researchLaunch,
        run,
      );
      const entry = this.durableEntry(
        host,
        info,
        record,
        colors,
        password,
        secrets,
      );
      entry.connection = connection;
      entry.durable!.sockets = sockets;
      // Without it Harbor could not find the session again: nothing is started.
      try {
        this.registry?.put(record);
      } catch (error) {
        this.registry?.remove(info.id);
        throw error;
      }
      this.entries.set(info.id, entry);
      this.state(entry, "connecting");
      try {
        entry.durable!.launching = createDurableSession(
          connection,
          record,
          initialization,
          secrets,
        );
        await entry.durable!.launching;
      } catch (error) {
        if (
          error instanceof DurableSshError &&
          (error.category === "capability" ||
            error.category === "remote-missing")
        ) {
          this.entries.delete(info.id);
          this.registry?.remove(info.id);
          entry.buffer.dispose();
          throw error;
        }
        // A dropped acknowledgement may follow a successful remote launch.
        // Keep its identity visible and recover; never launch a second CLI.
        this.disconnected(entry, error);
        return info;
      } finally {
        delete entry.durable!.launching;
      }
      if (entry.durable!.stopped) return info;
      try {
        await this.attach(entry, connection);
      } catch (error) {
        this.disconnected(entry, error);
      }
      return info;
    } catch (error) {
      connection.end();
      for (const socket of sockets) socket.destroy();
      throw error;
    }
  }
  private durableEntry(
    host: HostConfig,
    info: TerminalInfo,
    record: DurableRecord,
    colors?: TerminalColors,
    password?: string,
    secrets?: DurableSecrets,
  ): Entry {
    const entry: Entry = {
      info,
      buffer: new TerminalScreen(),
      colors: new TerminalColorResponder(colors),
      cwdObserver: new TerminalCwdObserver(),
      durable: {
        record,
        host,
        password,
        secrets,
        stopped: false,
        generation: 0,
        cols: 100,
        rows: 30,
        sockets: new Set(),
        ...(info.agentKind === "claude" && info.agentSessionId
          ? {
              peerRuntime: {
                kind: "claude" as const,
                sessionId: info.agentSessionId,
                state:
                  info.agentState === "working"
                    ? ("working" as const)
                    : ("idle" as const),
                delivery: info.peerDelivery || "hook",
              },
            }
          : info.agentKind === "codex" &&
              info.agentSessionId &&
              (info.peerDelivery === "shared" ||
                isLegacySharedCodex(info.peerDetail))
            ? {
                peerRuntime: {
                  kind: "codex" as const,
                  sessionId: info.agentSessionId,
                  state: info.agentState || "idle",
                  delivery: "shared" as const,
                },
              }
            : {}),
      },
      process: {
        write: (data) => {
          if (info.connectionState !== "connected" || !entry.durable?.channel)
            throw new Error(
              "SSH에 다시 연결하는 중입니다. 연결된 뒤 다시 입력하세요.",
            );
          entry.durable.channel.write(data);
        },
        resize: (cols, rows) => {
          entry.durable!.cols = cols;
          entry.durable!.rows = rows;
          if (info.connectionState === "connected")
            entry.durable?.channel?.setWindow(rows, cols, 0, 0);
        },
        kill: () => {
          void this.close(info.id);
        },
      },
    };
    return entry;
  }
  private async attach(entry: Entry, connection: Client) {
    const durable = entry.durable!;
    entry.connection = connection;
    const status = await checkDurableSession(connection, durable.record, true);
    if (status.bootId) durable.record.bootId = status.bootId;
    this.observeNativeAgy(entry, status.agySession);
    if (status.cwd && !durable.rebootPending) entry.info.cwd = status.cwd;
    if (status.dead) {
      await this.checkServerShutdown(connection, durable.record);
      this.finishRemote(entry, status.code, status.signal);
      return;
    }
    // Repair pre-1.8.3 sessions too. This changes only our dedicated tmux
    // session's input routing; it never restarts a CLI or sends it a prompt.
    await execRemote(
      connection,
      `${tmux(durable.record)} set-option -t ${tmuxTarget(durable.record)} mouse on`,
    );
    const generation = ++durable.generation;
    const channel = await new Promise<ClientChannel>((resolve, reject) =>
      connection.exec(
        `exec ${tmux(durable.record)} attach-session -t ${tmuxTarget(durable.record)}`,
        {
          pty: {
            term: "xterm-256color",
            cols: durable.cols,
            rows: durable.rows,
          },
        },
        (error, result) => (error ? reject(error) : resolve(result)),
      ),
    );
    if (durable.stopped) {
      channel.close();
      connection.end();
      return;
    }
    entry.connection = connection;
    durable.channel = channel;
    entry.info.integration = durable.secrets ? "ready" : "unavailable";
    entry.info.reconnectAttempt = 0;
    channel.setEncoding("utf8");
    channel.stderr.setEncoding("utf8");
    const current = () => !durable.stopped && generation === durable.generation;
    channel.on("data", (data: string) => {
      if (current()) this.receive(entry, data);
    });
    channel.stderr.on("data", (data: string) => {
      if (current()) this.receive(entry, data);
    });
    const lost = (error?: Error) => {
      if (current()) this.disconnected(entry, error);
    };
    this.scheduleAgyRedraw(entry);
    channel.once("error", lost);
    channel.once("close", () => lost());
    connection.once("error", lost);
    connection.once("close", () => lost());
    // A dead pane is retained by tmux so normal exit remains distinguishable from transport loss.
    let checking = false;
    durable.monitor = setInterval(() => {
      if (checking) return;
      checking = true;
      void checkDurableSession(connection, durable.record)
        .then(async (status) => {
          if (!current()) return;
          if (status.dead) {
            await this.checkServerShutdown(connection, durable.record);
            if (current()) this.finishRemote(entry, status.code, status.signal);
          } else this.observeNativeAgy(entry, status.agySession);
          if (!status.dead && status.cwd && status.cwd !== entry.info.cwd) {
            entry.info.cwd = status.cwd;
            this.persist(entry);
            this.emit("change");
          }
        })
        .catch(lost)
        .finally(() => {
          checking = false;
        });
    }, this.monitorInterval);
    durable.monitor.unref();
    this.state(entry, "connected");
    this.emit("reconnected", entry.info.id);
    if (durable.peerRuntime)
      this.emit("peer-runtime-restored", entry.info.id, {
        ...durable.peerRuntime,
        ...(entry.info.agentSessionId
          ? { sessionId: entry.info.agentSessionId }
          : {}),
      });
  }
  private finishRemote(entry: Entry, code: number, signal?: string) {
    const durable = entry.durable!;
    this.reportReboot(entry, "failed");
    durable.stopped = true;
    if (signal) {
      entry.info.exitSignal = signal;
      entry.info.disconnectReason = `서버의 셸이 ${signal} 신호로 종료됐습니다.`;
    } else if (code < 0)
      entry.info.disconnectReason =
        "서버의 셸이 종료됐지만 정상 종료 코드를 확인할 수 없습니다.";
    durable.generation++;
    clearTimeout(durable.timer);
    clearInterval(durable.monitor);
    this.registry?.diagnose(entry.info.id, "remote-exit");
    this.registry?.remove(entry.info.id);
    if (entry.connection)
      void execRemote(
        entry.connection,
        `${tmux(durable.record)} kill-session -t ${tmuxTarget(durable.record)} 2>/dev/null || true`,
      )
        .finally(() => entry.connection?.end())
        .catch(() => undefined);
    for (const socket of durable.sockets) socket.destroy();
    this.exited(entry, code);
  }
  private disconnected(entry: Entry, error?: unknown) {
    const durable = entry.durable!;
    if (
      durable.stopped ||
      entry.info.connectionState === "reconnecting" ||
      entry.info.connectionState === "disconnected"
    )
      return;
    durable.generation++;
    clearInterval(durable.monitor);
    durable.channel?.close();
    durable.channel = undefined;
    entry.connection?.destroy();
    entry.connection = undefined;
    for (const socket of durable.sockets) socket.destroy();
    durable.sockets.clear();
    const category = disconnectCategory(error);
    this.state(entry, "reconnecting", category);
    this.scheduleReconnect(entry);
  }
  private scheduleReconnect(entry: Entry) {
    const durable = entry.durable!;
    if (durable.stopped) return;
    const attempt = entry.info.reconnectAttempt || 0;
    durable.timer = setTimeout(
      () => {
        void this.reconnect(entry.info.id).catch(() => undefined);
      },
      Math.min(30000, 1000 * 2 ** Math.min(attempt, 5)),
    );
    durable.timer.unref();
  }
  // SessionEnd can arrive before SSH disconnects during an orderly reboot.
  private rememberShutdownExit(entry: Entry) {
    const d = entry.durable,
      connection = entry.connection;
    const id = entry.info.agentSessionId || entry.info.resumeThreadId,
      kind = entry.info.agentKind;
    if (!d?.record.bootId || !connection || !id || !kind) return;
    const bootId = d.record.bootId;
    void execRemote(connection, "systemctl is-system-running 2>/dev/null || :")
      .then((state) => {
        if (
          state.trim() === "stopping" &&
          this.entries.get(entry.info.id) === entry &&
          !d.stopped &&
          d.record.bootId === bootId &&
          !entry.info.agentSessionId
        ) {
          d.record.shutdownConversation = { bootId, kind, id };
          this.persist(entry);
        }
      })
      .catch(() => {
        /* An unconfirmed exit does not authorize reopening a CLI. */
      });
  }
  private scheduleAgyRedraw(entry: Entry) {
    const durable=entry.durable, conn=entry.connection, id=entry.info.nativeAgySessionId;
    if(!durable?.channel || !conn || !id || durable.stopped) return;
    clearTimeout(durable.redrawTimer);
    durable.redrawTimer=setTimeout(()=>{
      if(durable.stopped || entry.connection!==conn || entry.info.nativeAgySessionId!==id || !durable.channel) return;
      const service=tmux(durable.record);
      // The attached client can retain partial cursor edits across a PTY resize.
      // Redraw only clients of this session. No keys are sent to the pane.
      void execRemote(conn,service+" list-clients -t "+tmuxTarget(durable.record)+
        " -F '#{client_name}' | while IFS= read -r client; do "+service+' refresh-client -t "$client"; done').catch(()=>{});
    },180);
    durable.redrawTimer.unref();
  }

  private observeNativeAgy(entry: Entry, id: string | null | undefined) {
    if (
      id === undefined ||
      (!id && !entry.info.nativeAgySessionId) ||
      (id &&
        id === entry.info.nativeAgySessionId &&
        entry.info.agentKind === "antigravity" &&
        entry.info.agentSessionId === id)
    )
      return;
    const t = entry.info;
    if (id) {
      t.nativeAgySessionId = id;
      t.agentKind = "antigravity";
      t.agentSessionId = id;
      t.agentConnected = false;
      delete t.agentState;
      delete t.agentCompletion;
      this.confirmReboot(entry, "antigravity", id);
      this.scheduleAgyRedraw(entry);
    } else {
      if (
        t.agentKind === "antigravity" &&
        t.agentSessionId === t.nativeAgySessionId
      ) {
        delete t.agentSessionId;
        delete t.agentKind;
        delete t.agentState;
        if (t.resumeThreadId === t.nativeAgySessionId) delete t.resumeThreadId;
      }
      delete t.nativeAgySessionId;
    }
    this.persist(entry);
    this.emit("change");
  }

  private async checkServerShutdown(connection: Client, record: DurableRecord) {
    if (!record.bootId) return;
    const state = await execRemote(
      connection,
      "systemctl is-system-running 2>/dev/null || :",
    );
    if (state.trim() === "stopping")
      throw new DurableSshError(
        "network",
        "서버가 종료되는 중입니다. 다시 켜지면 대화를 복구합니다.",
      );
  }
  private reportReboot(
    entry: Entry,
    outcome: import("./terminal-notices.js").RebootOutcome,
  ) {
    const d = entry.durable;
    if (!d?.rebootPending) return;
    this.emit(
      "host-reboot",
      d.host.id,
      d.host.name,
      d.rebootPending.boot,
      entry.info.id,
      outcome,
    );
    if (outcome !== "opening") delete d.rebootPending;
  }
  private confirmReboot(
    entry: Entry,
    kind: TerminalInfo["agentKind"],
    nativeId: string,
  ) {
    const pending = entry.durable?.rebootPending;
    if (pending && pending.kind === kind)
      this.reportReboot(
        entry,
        pending.nativeId === nativeId ? "ready" : "failed",
      );
  }
  private readonly rebootClaims = new Set<string>();
  private async resumeAfterReboot(
    entry: Entry,
    connection: Client,
    host: HostConfig,
    missing: DurableSshError,
  ) {
    const durable = entry.durable!;
    const boot = await readLinuxBootId(connection);
    if (boot && boot === durable.record.bootId && !durable.stopped) {
      await this.checkServerShutdown(connection, durable.record);
      // A session positively found missing on the original boot was removed externally.
      delete durable.record.bootId;
      this.persist(entry);
      throw missing;
    }
    const plan = rebootResume(durable.record, entry.info, boot);
    if (!boot || durable.stopped) throw missing;
    if (!plan) {
      this.emit(
        "host-reboot",
        host.id,
        host.name,
        boot,
        entry.info.id,
        "failed",
      );
      throw missing;
    }
    const key = JSON.stringify([host.id, plan.id]);
    if (
      this.rebootClaims.has(key) ||
      [...this.entries.values()].some(
        (e) =>
          e !== entry &&
          !e.info.exited &&
          e.info.hostId === host.id &&
          (e.info.connectionState === "connected" ||
            (e.info.connectionState === "reconnecting" &&
              e.durable?.record.bootId === boot)) &&
          (e.info.agentSessionId || e.info.resumeThreadId) === plan.id,
      )
    ) {
      this.emit(
        "host-reboot",
        host.id,
        host.name,
        boot,
        entry.info.id,
        "failed",
      );
      throw missing;
    }
    this.rebootClaims.add(key);
    try {
      const port = durable.record.remotePort
        ? await this.forward(connection, durable.sockets)
        : 0;
      if (durable.stopped) throw missing;
      const secrets = port ? this.bridge?.issue(entry.info.id) : undefined;
      if (port && !secrets)
        throw new DurableSshError(
          "forwarding",
          "서버와의 연결을 복구하지 못했습니다. 다시 연결하세요.",
        );
      const info = {
        ...entry.info,
        program: plan.program,
        resumeThreadId: plan.id,
      };
      const launch = this.durableInitialization(
        { ...host, cliApprovalMode: info.cliApprovalMode },
        info,
        port,
        secrets,
        info.cwd,
      );
      durable.rebootPending = {
        boot,
        nativeId: plan.id,
        kind:
          plan.program === "resume"
            ? "codex"
            : plan.program === "claude-resume"
              ? "claude"
              : "antigravity",
      };
      durable.record.remotePort = port;
      durable.peerRuntime = undefined;
      durable.secrets = secrets;
      entry.info.resumeThreadId = plan.id;
      entry.info.agentKind = durable.rebootPending.kind;
      entry.info.agentConnected = false;
      delete entry.info.peerDelivery;
      delete entry.info.peerDetail;
      delete entry.info.agentState;
      delete entry.info.agentCompletion;
      this.persist(entry);
      await createDurableSession(
        connection,
        durable.record,
        (info.cwd ? `cd -- ${shellDirectory(info.cwd)} || exit 1\n` : "") +
          launch,
        secrets,
        boot,
      );
      durable.record.bootId = boot;
      delete durable.record.shutdownConversation;
      this.persist(entry);
    } finally {
      this.rebootClaims.delete(key);
    }
  }

  async reconnect(id: string, password?: string): Promise<TerminalInfo> {
    const entry = this.entries.get(id),
      durable = entry?.durable;
    if (!entry || !durable || durable.stopped || entry.info.exited)
      throw new Error("유지 중인 SSH 세션을 찾을 수 없습니다.");
    if (entry.info.connectionState === "connected") return entry.info;
    if (durable.reconnecting) return durable.reconnecting;
    clearTimeout(durable.timer);
    durable.reconnecting = (async () => {
      let connection: Client | undefined;
      try {
        const host =
          this.recovery
            ?.hosts()
            .find((host) => host.id === entry.info.hostId) || durable.host;
        if (hostFingerprint(host) !== durable.record.target)
          throw new DurableSshError(
            "authentication",
            "서버 설정이 변경되어 연결을 멈췄습니다. 설정을 되돌린 뒤 다시 연결하세요.",
          );
        entry.info.reconnectAttempt = (entry.info.reconnectAttempt || 0) + 1;
        this.state(entry, "reconnecting");
        const secret =
          password ??
          durable.password ??
          (this.recovery
            ? await this.recovery.password(host)
            : durable.password);
        connection = await this.connect(host, secret);
        if (durable.stopped) {
          connection.end();
          return entry.info;
        }
        let recreated = false;
        try {
          await checkDurableSession(connection, durable.record);
        } catch (error) {
          if (
            !(error instanceof DurableSshError) ||
            error.category !== "remote-missing" ||
            !durable.record.bootId
          )
            throw error;
          durable.launching = this.resumeAfterReboot(
            entry,
            connection,
            host,
            error,
          );
          await durable.launching;
          recreated = true;
        }
        if (durable.stopped) {
          connection.end();
          return entry.info;
        }
        if (!recreated && durable.record.remotePort) {
          await this.forward(
            connection,
            durable.sockets,
            durable.record.remotePort,
            { id, record: durable.record },
          );
          if (!durable.secrets) {
            durable.secrets = await restoreDurableSecrets(
              connection,
              durable.record,
            );
            if (
              durable.secrets.peerRuntime &&
              entry.info.agentKind === "codex" &&
              durable.peerRuntime?.delivery !== "shared"
            )
              durable.peerRuntime = durable.secrets.peerRuntime;
            if (!this.bridge?.restore)
              throw new DurableSshError(
                "forwarding",
                "서버와의 연결을 복구하지 못했습니다. 다시 연결하세요.",
              );
            this.bridge.restore(id, durable.secrets);
          }
        }
        if (password) durable.password = password;
        await this.attach(entry, connection);
        this.reportReboot(entry, entry.info.exited ? "failed" : "opening");
        return entry.info;
      } catch (error) {
        connection?.destroy();
        for (const socket of durable.sockets) socket.destroy();
        durable.sockets.clear();
        if (durable.stopped) return entry.info;
        const category = disconnectCategory(error);
        this.state(entry, "disconnected", category);
        // An unverified disappearance or an authentication failure requires user action.
        if (
          category !== "authentication" &&
          category !== "remote-missing" &&
          category !== "capability"
        )
          this.scheduleReconnect(entry);
        throw error;
      } finally {
        durable.reconnecting = undefined;
      }
    })();
    return durable.reconnecting;
  }
  async restore() {
    if (!this.registry || !this.recovery) return;
    for (const record of this.registry.list()) {
      if (this.entries.has(record.info.id) || this.entries.size >= 16) continue;
      const host =
        this.recovery.hosts().find((host) => host.id === record.info.hostId) ||
        ({
          id: record.info.hostId,
          name: "삭제된 서버",
          kind: "ssh",
          address: "",
          username: "",
          port: 22,
          identityFile: "",
          codexPath: "codex",
          defaultCwd: "~",
          mode: "auto",
          color: "#888888",
          createdAt: 0,
        } as HostConfig);
      const info: TerminalInfo = {
        ...record.info,
        exited: false,
        persistent: true,
        connectionState: "disconnected",
      };
      const entry = this.durableEntry(host, info, record);
      this.entries.set(info.id, entry);
      if (host.kind !== "ssh" || hostFingerprint(host) !== record.target) {
        this.state(entry, "disconnected", "authentication");
        info.persistenceDetail =
          "서버 설정이 변경되거나 삭제되어 연결을 멈췄습니다. 설정을 되돌린 뒤 다시 연결하세요.";
        this.persist(entry);
        continue;
      }
      // Do not block application startup on offline hosts or credential prompts.
      void this.reconnect(info.id).catch(() => undefined);
    }
    this.emit("change");
  }
  private async ephemeralRemote(
    host: HostConfig,
    info: TerminalInfo,
    connection: Client,
    colors?: TerminalColors,
    resumeCwd?: string,
    researchLaunch?: TerminalOptions["researchLaunch"],
    run?: TerminalOptions["run"],
  ) {
    const sockets = new Set<Socket>();
    let remotePort: number | undefined;
    let issued: ReturnType<TerminalBridge["issue"]> | undefined;
    try {
      if (this.bridge) {
        try {
          remotePort = await new Promise<number>((resolve, reject) =>
            connection.forwardIn("127.0.0.1", 0, (error, port) =>
              error ? reject(error) : resolve(port),
            ),
          );
          issued = this.bridge.issue(info.id);
          connection.on("tcp connection", (details, accept, reject) => {
            if (
              details.destIP !== "127.0.0.1" ||
              details.destPort !== remotePort
            ) {
              reject();
              return;
            }
            const socket = tcpConnect({
              host: "127.0.0.1",
              port: this.bridge!.port,
            });
            sockets.add(socket);
            const stream = accept();
            socket.on("error", () => stream.destroy());
            stream.on("error", () => socket.destroy());
            socket.on("close", () => {
              sockets.delete(socket);
              stream.destroy();
            });
            stream.on("close", () => socket.destroy());
            stream.pipe(socket).pipe(stream);
          });
        } catch {
          /* Servers can disable TCP forwarding; retain an ordinary terminal. */
        }
      }
      const marker = `HARBOR_READY_${randomUUID().replaceAll("-", "")}`;
      const unavailableMarker = `HARBOR_PLAIN_${randomUUID().replaceAll("-", "")}`;
      const managed = issued && remotePort;
      if (
        !managed &&
        (info.program || "shell") === "shell" &&
        host.cliApprovalMode === "full-access"
      )
        throw new Error(
          "서버가 SSH TCP forwarding을 막아 AI 실행 승인 설정을 적용할 수 없습니다. CLI 설정 사용으로 바꾸거나 서버 설정을 확인하세요.",
        );
      if (researchLaunch && !managed)
        throw new Error(
          "서버가 SSH TCP forwarding을 막아 공동 작업을 할 수 없습니다. 서버 연결 설정을 확인하세요.",
        );
      const noBash = researchLaunch
        ? "printf 'Remote research requires Bash. Install bash on this server.\\n' >&2; exit 1"
        : remoteTerminalCommand(
            host,
            info.cwd,
            info.program || "shell",
            info.resumeThreadId,
          );
      const launch = managed
        ? `if command -v bash >/dev/null 2>&1; then stty -echo -icanon min 1 time 0 && printf '${marker}\\n' && exec bash --noprofile --norc +x +v +i -s; else printf '${unavailableMarker}\\n'; ${noBash}; fi`
        : remoteTerminalCommand(
            host,
            info.cwd,
            info.program || "shell",
            info.resumeThreadId,
          );
      const channel = await new Promise<ClientChannel>((resolve, reject) =>
        connection.exec(
          launch,
          { pty: { term: "xterm-256color", cols: 100, rows: 30 } },
          (error, result) => (error ? reject(error) : resolve(result)),
        ),
      );
      const entry: Entry = {
        info,
        connection,
        buffer: new TerminalScreen(),
        colors: new TerminalColorResponder(colors),
        cwdObserver: new TerminalCwdObserver(),
        process: {
          write: (data) => {
            if (finished || !channel.writable)
              throw new Error(
                "SSH 연결이 끊겼습니다. 새 터미널로 다시 연결하세요.",
              );
            if (awaitingMarker)
              throw new Error(
                "SSH 터미널을 준비하고 있습니다. 잠시 뒤 입력하세요.",
              );
            channel.write(data);
          },
          resize: (cols, rows) => {
            if (!finished) channel.setWindow(rows, cols, 0, 0);
          },
          kill: () => {
            userClosing = true;
            channel.close();
            connection.end();
            for (const socket of sockets) socket.destroy();
          },
        },
      };
      this.entries.set(info.id, entry);
      let awaitingMarker = !!managed;
      let pending = "";
      let exitCode: number | undefined;
      let exitSignal: string | undefined;
      let finished = false;
      let userClosing = false;
      channel.setEncoding("utf8");
      channel.stderr.setEncoding("utf8");
      const receive = (data: string) => {
        if (finished) return;
        if (!awaitingMarker) {
          this.receive(entry, data);
          return;
        }
        pending += data;
        const plainAt = pending.indexOf(unavailableMarker);
        if (plainAt >= 0) {
          awaitingMarker = false;
          this.bridge?.revoke(info.id);
          this.receive(
            entry,
            pending.slice(0, plainAt) +
              pending
                .slice(plainAt + unavailableMarker.length)
                .replace(/^\r?\n/, ""),
          );
          pending = "";
          return;
        }
        const at = pending.indexOf(marker);
        if (at < 0) {
          if (pending.length > 16000) {
            awaitingMarker = false;
            this.receive(entry, pending);
            pending = "";
          }
          return;
        }
        awaitingMarker = false;
        this.receive(
          entry,
          pending.slice(0, at) +
            pending.slice(at + marker.length).replace(/^\r?\n/, ""),
        );
        pending = "";
        info.integration = "ready";
        channel.write(
          bashInitialization(
            host,
            info.cwd,
            info.program || "shell",
            {
              token: issued!.token,
              url: `http://127.0.0.1:${remotePort}${issued!.path}`,
              ...(issued!.hookToken && issued!.hookPath
                ? {
                    hook: {
                      token: issued!.hookToken,
                      url: `http://127.0.0.1:${remotePort}${issued!.hookPath}`,
                    },
                  }
                : {}),
            },
            info.resumeThreadId,
            resumeCwd,
            researchLaunch,
            info.claudePeerChannel,
            this.notesInUse(),
            run,
          ),
        );
        this.emit("change");
      };
      channel.on("data", receive);
      channel.stderr.on("data", receive);
      channel.on("exit", (code: number | null, signal?: string) => {
        if (typeof code === "number") exitCode = code;
        if (signal && /^(?:SIG)?[A-Z][A-Z0-9]{0,19}$/.test(signal))
          exitSignal = signal;
      });
      const finish = (
        source: "ssh-error" | "ssh-close" | "channel-error" | "channel-close",
        error?: unknown,
      ) => {
        if (finished) return;
        finished = true;
        const normalExit = exitCode !== undefined || !!exitSignal;
        const category = normalExit ? "remote-exit" : disconnectCategory(error);
        if (exitSignal) info.exitSignal = exitSignal;
        if (!userClosing) {
          info.connectionIssue = category;
          info.disconnectReason = normalExit
            ? exitSignal
              ? `서버의 셸이 ${exitSignal} 신호로 종료됐습니다.`
              : `서버의 셸이 종료됐습니다 (종료 코드 ${exitCode}).`
            : "SSH 연결이 끊겼습니다. 새 터미널로 다시 연결하세요. 실행하던 프로그램은 종료됐을 수 있습니다.";
        }
        this.registry?.trace(info.id, userClosing ? "user-close" : category, {
          state: "exited",
          source,
          ...safeSshErrorDetails(error),
        });
        for (const socket of sockets) socket.destroy();
        this.exited(entry, exitCode ?? -1);
        connection.end();
      };
      channel.once("close", () => finish("channel-close"));
      channel.on("error", (error: Error) => finish("channel-error", error));
      connection.once("close", () => finish("ssh-close"));
      connection.on("error", (error) => finish("ssh-error", error));
      this.registry?.trace(info.id, "state", { state: "connected" });
      this.emit("change");
      return info;
    } catch (error) {
      connection.end();
      for (const socket of sockets) socket.destroy();
      throw error;
    }
  }
  setColors(id: string, colors: TerminalColors) {
    const entry = this.entries.get(id);
    if (!entry || entry.info.exited) throw new Error("종료된 터미널입니다.");
    entry.colors.update(colors);
  }
  rename(id: string, title: string) {
    const entry = this.entries.get(id);
    if (!entry) throw new Error("터미널을 찾을 수 없습니다.");
    entry.info.title = title;
    this.persist(entry);
    this.emit("change");
    return entry.info;
  }
  buffer(id: string) {
    return this.entries.get(id)?.buffer.history.read() || "";
  }
  async agyModelSettings(id:string) {return this.entries.get(id)?.buffer.agyModelSettings();}
  async sideContext(id: string) {
    return this.entries.get(id)?.buffer.sideContext() || "";
  }
  async bufferSnapshot(id: string) {
    return (
      this.entries.get(id)?.buffer.snapshot() || {
        data: "",
        replay: { cols: 100, rows: 30, resizes: [] },
      }
    );
  }
  write(id: string, data: string) {
    const entry = this.entries.get(id);
    if (!entry || entry.info.exited) throw new Error("종료된 터미널입니다.");
    if (data.length > 64000) throw new Error("터미널 입력이 너무 깁니다.");
    const typed = !isTerminalProtocolResponse(data);
    if (typed && entry.holding) {
      entry.holding.push(data);
      return;
    }
    entry.lastInput = Date.now();
    if (typed) entry.lastTyped = entry.lastInput;
    entry.process.write(data);
    if (typed && data.includes("\r")) this.emit("entered", id);
    if (data && entry.info.startupPlaceholder) {
      delete entry.info.startupPlaceholder;
      this.emit("change");
    }
  }
  /**
   * Enters what another session says in the CLI's input box and sends it, as
   * the user would (submit-message.ts). Only in an empty box, and not while
   * the user types: what comes meanwhile waits and follows the message.
   * `begin` is asked right before the first letter.
   */
  async enter(
    id: string,
    text: string,
    begin: () => boolean,
  ): Promise<"sent" | "left" | "draft" | "busy" | "dialog"> {
    const entry = this.entries.get(id);
    if (
      !entry ||
      entry.info.exited ||
      entry.suspended ||
      entry.holding ||
      entry.info.connectionState !== "connected" ||
      Date.now() - (entry.lastTyped ?? 0) < 1_500
    )
      return "busy";
    const screen = () => entry.buffer.messageScreen();
    const before = await screen();
    if (before?.state === "draft") return "draft";
    if (before?.state !== "empty" || before.answering) return "dialog";
    // Codex would take it into the turn that runs.
    if (await this.codexWorks(id)) return "busy";
    if (entry.holding || !begin()) return "busy";
    entry.holding = [];
    try {
      return await submitMessage({
        text,
        cli: true,
        bracketed: true,
        screen,
        write: (data) => entry.process.write(data),
        check: () => {
          if (entry.info.exited || this.entries.get(id) !== entry)
            throw new Error("종료된 터미널입니다.");
        },
      });
    } finally {
      const held = entry.holding;
      entry.holding = undefined;
      if (!entry.info.exited) for (const data of held) this.write(id, data);
    }
  }
  resize(id: string, cols: number, rows: number) {
    const entry = this.entries.get(id);
    if (!entry || entry.info.exited) return;
    cols = Math.min(500, Math.max(10, Math.floor(cols)));
    rows = Math.min(200, Math.max(3, Math.floor(rows)));
    entry.size = { cols, rows };
    if (!entry.buffer.resize(cols, rows)) return;
    entry.process.resize(cols, rows);
    this.scheduleAgyRedraw(entry);
    this.emit("resize", id, cols, rows);
  }
  /**
   * `abandon` is the user's choice after a server terminal could not be
   * closed because Harbor cannot reach the server: the terminal leaves the
   * list and its tmux session is left as it is on the server.
   */
  close(id: string, options: { abandon?: boolean } = {}): Promise<void> {
    const entry = this.entries.get(id);
    if (!entry) return Promise.resolve();
    if (entry.durable)
      return options.abandon
        ? this.abandonDurable(entry)
        : this.closeDurable(entry);
    this.registry?.trace(id, "user-close");
    this.bridge?.revoke(id);
    if (!entry.info.exited) entry.process.kill();
    entry.buffer.dispose();
    this.entries.delete(id);
    this.emit("change");
    // Only a user close ends a terminal; a backend shutdown keeps its records.
    this.emit("closed", id);
    return Promise.resolve();
  }
  private async closeDurable(entry: Entry) {
    const durable = entry.durable!;
    if (durable.stopped && !entry.info.exited)
      throw new Error("SSH 세션 종료를 처리하고 있습니다.");
    const priorState = entry.info.connectionState;
    durable.stopped = true;
    durable.generation++;
    clearTimeout(durable.timer);
    clearInterval(durable.monitor);
    let connection = entry.connection;
    try {
      // A close during initial startup must wait for that one launch before
      // killing it; otherwise a late tmux acknowledgement could hide a new job.
      if (durable.launching) await durable.launching.catch(() => undefined);
      if (!entry.info.exited) {
        if (!connection) {
          const host =
            this.recovery
              ?.hosts()
              .find((host) => host.id === entry.info.hostId) || durable.host;
          if (hostFingerprint(host) !== durable.record.target)
            throw new DurableSshError(
              "authentication",
              "서버 대상이 바뀌어 이전 세션을 종료할 수 없습니다.",
            );
          connection = await this.connect(
            host,
            durable.password ??
              (this.recovery ? await this.recovery.password(host) : undefined),
          );
        }
        try {
          await execRemote(
            connection,
            `${tmux(durable.record)} kill-session -t ${tmuxTarget(durable.record)} 2>/dev/null`,
          );
        } catch (killError) {
          // Verified absence can be dismissed; permission/binary/socket errors
          // must never be mistaken for successfully terminating a live job.
          try {
            await checkDurableSession(connection, durable.record);
          } catch (error) {
            if (
              !(error instanceof DurableSshError) ||
              error.category !== "remote-missing"
            )
              throw killError;
            this.removeClosedDurable(entry, connection);
            return;
          }
          throw killError;
        }
      }
      this.removeClosedDurable(entry, connection);
    } catch (error) {
      connection?.destroy();
      entry.connection = undefined;
      durable.stopped = false;
      entry.info.connectionState =
        priorState === "connected" ? "disconnected" : priorState;
      const category = disconnectCategory(error);
      this.state(entry, "disconnected", category);
      if (
        !["authentication", "remote-missing", "capability"].includes(category)
      )
        this.scheduleReconnect(entry);
      throw new Error(
        "서버 작업 종료를 확인하지 못했습니다. 목록을 보존했습니다. SSH 연결을 복구한 뒤 다시 닫아 주세요.",
      );
    }
  }
  private async abandonDurable(entry: Entry) {
    const durable = entry.durable!;
    // A reachable server gets a real close; nothing is left behind there.
    if (entry.connection && entry.info.connectionState === "connected")
      return this.closeDurable(entry);
    if (durable.stopped && !entry.info.exited)
      throw new Error("SSH 세션 종료를 처리하고 있습니다.");
    durable.stopped = true;
    durable.generation++;
    clearTimeout(durable.timer);
    clearInterval(durable.monitor);
    // A reconnect that lands late sees `stopped` and ends its own connection.
    if (durable.launching) await durable.launching.catch(() => undefined);
    this.removeClosedDurable(entry, entry.connection, "user-abandon");
  }
  private removeClosedDurable(
    entry: Entry,
    connection?: Client,
    reason: "user-close" | "user-abandon" = "user-close",
  ) {
    connection?.end();
    for (const socket of entry.durable!.sockets) socket.destroy();
    this.bridge?.revoke(entry.info.id);
    this.registry?.trace(entry.info.id, reason, { state: "exited" });
    this.registry?.remove(entry.info.id);
    entry.buffer.dispose();
    this.entries.delete(entry.info.id);
    this.emit("change");
    this.emit("closed", entry.info.id);
  }
  /** This PC's terminals with a resumable AI conversation, for the nightly
   * CLI update. Research lab terminals belong to their lab. */
  agentSessions() {
    return [...this.entries.values()].flatMap((entry) => {
      const info = entry.info;
      const session = info.agentSessionId || info.resumeThreadId;
      if (
        !entry.local ||
        entry.durable ||
        entry.suspended ||
        info.exited ||
        info.researchSettings ||
        !info.agentKind ||
        !session
      )
        return [];
      return [
        {
          id: info.id,
          title: info.title,
          kind: info.agentKind,
          sessionId: session,
          pid: entry.process.monitorPid,
          state: info.agentState,
          working: this.screenWorking(entry),
          jobs: !!entry.jobs || (entry.wakesAt ?? 0) > Date.now(),
          lastInput: entry.lastInput ?? 0,
          lastOutput: entry.lastOutput ?? 0,
        },
      ];
    });
  }
  /** The CLI's input box on screen: empty, a typed draft, or not shown. */
  promptInput(id: string) {
    const entry = this.entries.get(id);
    return entry && !entry.info.exited
      ? entry.buffer.promptInput()
      : Promise.resolve("unknown" as const);
  }
  /** Whether a terminal's AI works, by its own word or by its screen. */
  works(id: string) {
    const entry = this.entries.get(id);
    return (
      !!entry &&
      !entry.info.exited &&
      (entry.info.agentState === "working" || this.screenWorking(entry))
    );
  }
  /** Whether Codex's screen shows a running turn. */
  async codexWorks(id: string) {
    const entry = this.entries.get(id);
    return (
      entry?.info.agentKind === "codex" &&
      (await entry.buffer.codexState()).working
    );
  }
  /** When a terminal last drew anything. */
  lastOutput(id: string) {
    return this.entries.get(id)?.lastOutput;
  }
  /** The input box and paste mode, for sending a message (submit-message.ts). */
  messageScreen(id: string) {
    const entry = this.entries.get(id);
    return entry && !entry.info.exited
      ? entry.buffer.messageScreen()
      : Promise.resolve(undefined);
  }
  /**
   * Stops a local AI terminal's process for a CLI update and keeps the tab:
   * its id, screen and viewers stay. Returns how resumeLocal reopens the
   * conversation, or nothing when this terminal cannot be reopened.
   */
  async suspendLocal(
    id: string,
    note: string,
  ): Promise<LocalSessionRecord | undefined> {
    const entry = this.entries.get(id);
    if (
      !entry?.local ||
      entry.durable ||
      entry.suspended ||
      entry.info.exited ||
      entry.info.researchSettings
    )
      return;
    const plan = localSessionRecord(entry.info);
    if (!plan?.resumeThreadId || plan.program === "shell") return;
    const old = entry.process,
      ended = entry.ended;
    entry.suspended = true;
    // Input and replies go nowhere until the conversation reopens.
    entry.process = { write() {}, resize() {}, kill() {} };
    this.bridge?.revoke(id);
    this.announce(entry, note);
    old.kill();
    await Promise.race([ended, new Promise((r) => setTimeout(r, 10000))]);
    this.emit("change");
    return plan;
  }
  /** Reopens a suspended terminal's conversation in the same tab. */
  async resumeLocal(
    id: string,
    host: HostConfig | undefined,
    plan: LocalSessionRecord,
    note?: string,
  ): Promise<boolean> {
    const entry = this.entries.get(id);
    if (!entry?.suspended) return false;
    if (host?.kind !== "local") {
      // Never left half closed: the tab shows its terminal ended.
      entry.suspended = false;
      this.exited(entry, -1);
      return false;
    }
    const info = entry.info;
    info.program = plan.program;
    info.resumeThreadId = plan.resumeThreadId;
    info.agentConnected = false;
    info.integration = "unavailable";
    for (const key of [
      "agentKind",
      "agentState",
      "agentSessionId",
      "agentCompletion",
      "peerDelivery",
      "peerDetail",
      "exitCode",
      "exitSignal",
    ] as const)
      delete info[key];
    entry.workingConversation = undefined;
    entry.workingPrompt = undefined;
    entry.screenAgent = undefined;
    const folder = (() => {
      try {
        return isAbsolute(plan.cwd) && statSync(plan.cwd).isDirectory();
      } catch {
        return false;
      }
    })();
    const cwd = folder ? plan.cwd : homedir();
    try {
      if (note) this.announce(entry, note);
      const child = await this.spawnTerminal(
        host,
        info,
        plan.program,
        {
          program: plan.program,
          resumeThreadId: plan.resumeThreadId,
          resumeCwd: cwd,
          claudePeerChannel: plan.claudePeerChannel,
        },
        cwd,
        entry.size,
      );
      if (!this.entries.has(id) || this.entries.get(id) !== entry) {
        // Closed by the user meanwhile.
        child.kill();
        return false;
      }
      if (process.platform === "win32")
        entry.queries = new ConsoleQueryResponder();
      entry.suspended = false;
      this.attachLocal(entry, child);
      this.emit("change");
      return true;
    } catch {
      entry.suspended = false;
      this.exited(entry, -1);
      return false;
    }
  }
  /** A line from Harbor in a terminal, after the CLI's screen modes end. */
  private announce(entry: Entry, note: string) {
    const text =
      "\x1b[?1049l\x1b[?1l\x1b>\x1b[?2004l\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?1004l\x1b[<u\x1b[?25h\x1b[0m\r\n" +
      `\x1b[2m[Harbor] ${note.replace(/[\x00-\x1f\x7f]/g, " ")}\x1b[0m\r\n`;
    entry.buffer.append(text);
    this.emit("data", entry.info.id, text);
  }
  dismissStartup(id: string): boolean {
    const entry = this.entries.get(id);
    if (
      !entry?.info.startupPlaceholder ||
      entry.info.program !== "shell" ||
      entry.info.agentConnected
    )
      return false;
    this.close(id);
    return true;
  }
  shutdown(options: { preserveRemote?: boolean } = { preserveRemote: true }) {
    const closing: Promise<void>[] = [];
    for (const [id, entry] of this.entries) {
      if (entry.durable && options.preserveRemote !== false) {
        const durable = entry.durable;
        durable.stopped = true;
        durable.generation++;
        clearTimeout(durable.timer);
        clearInterval(durable.monitor);
        this.state(entry, "disconnected", "backend-stop");
        durable.channel?.close();
        entry.connection?.end();
        for (const socket of durable.sockets) socket.destroy();
        entry.buffer.dispose();
        this.entries.delete(id);
      } else closing.push(this.close(id));
    }
    return Promise.allSettled(closing).then(() => undefined);
  }
}
