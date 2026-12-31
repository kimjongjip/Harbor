import { agyId, agyPresenceProbe } from "./native-agy-transcript.js";
import { createHash, randomUUID } from "node:crypto";
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Client, ClientChannel } from "ssh2";
import type {
  HostConfig,
  TerminalInfo,
  TerminalConnectionIssue,
} from "../shared/types.js";
import { shellQuote } from "./ssh.js";
import { peerRuntimeSchema, type PeerRuntime } from "./peer-delivery.js";

export type DisconnectCategory = TerminalConnectionIssue;
export function safeSshErrorDetails(error: unknown): {
  code?: string;
  level?: string;
} {
  const value = error as { code?: unknown; level?: unknown } | undefined;
  const codes = [
    "ECONNRESET",
    "ECONNREFUSED",
    "EHOSTUNREACH",
    "ENETUNREACH",
    "EPIPE",
    "ETIMEDOUT",
    "ENOTFOUND",
    "EAI_AGAIN",
    "ERR_SOCKET_CLOSED",
    "ERR_STREAM_DESTROYED",
  ];
  const levels = [
    "client-socket",
    "client-timeout",
    "client-authentication",
    "client-ssh",
    "client-dns",
    "protocol",
  ];
  return {
    ...(typeof value?.code === "string" && codes.includes(value.code)
      ? { code: value.code }
      : {}),
    ...(typeof value?.level === "string" && levels.includes(value.level)
      ? { level: value.level }
      : {}),
  };
}
export class DurableSshError extends Error {
  constructor(
    readonly category: DisconnectCategory,
    message: string,
  ) {
    super(message);
  }
}
export function disconnectCategory(error: unknown): DisconnectCategory {
  if (error instanceof DurableSshError) return error.category;
  const value = error as { code?: string; level?: string; message?: string };
  if (
    value?.level === "client-authentication" ||
    /authentication|인증/i.test(value?.message || "")
  )
    return "authentication";
  if (
    /TIMEOUT|TIMEDOUT/.test(value?.code || "") ||
    /timed out|timeout/i.test(value?.message || "")
  )
    return "timeout";
  if (
    /ECONNRESET|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|EPIPE/.test(
      value?.code || "",
    )
  )
    return "network";
  return "transport";
}
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export interface DurableRecord {
  bootId?: string;
  shutdownConversation?: {bootId:string; kind:NonNullable<TerminalInfo["agentKind"]>; id:string};
  info: TerminalInfo;
  target: string;
  socket: string;
  session: string;
  remotePort: number;
}
export const hostFingerprint = (host: HostConfig) =>
  createHash("sha256")
    .update(
      JSON.stringify([
        host.id,
        host.address,
        host.username,
        host.port,
        host.identityFile,
      ]),
    )
    .digest("hex");

/** Private metadata contains identifiers only; bridge secrets stay in tmux's environment. */
export class DurableRegistry {
  private records = new Map<string, DurableRecord>();
  /** False after a write that failed: the next one tries again. */
  private saved = true;
  private readonly file: string;
  private readonly diagnostics: string;
  constructor(readonly directory: string) {
    mkdirSync(directory, { recursive: true });
    this.file = join(directory, "durable-terminals.json");
    this.diagnostics = join(directory, "terminal-disconnects.jsonl");
    try {
      const data = JSON.parse(readFileSync(this.file, "utf8"));
      if (data.version !== 1 || !Array.isArray(data.terminals))
        throw Error("Invalid durable terminal registry");
      for (const record of data.terminals) {
        if (
          !/^[a-f0-9-]{36}$/.test(record.info?.id || "") ||
          !/^[a-f0-9]{64}$/.test(record.target || "") ||
          !/^harbor-[a-f0-9]{32}$/.test(record.socket || "") ||
          record.session !== `h-${record.info.id}` ||
          !Number.isInteger(record.remotePort) ||
          record.remotePort < 0 ||
          record.remotePort > 65535
        )
          throw Error("Invalid durable terminal record");
        this.records.set(record.info.id, record);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        throw new Error(
          "유지 중인 SSH 세션 목록을 읽지 못했습니다. Harbor 데이터 폴더의 durable-terminals.json을 확인하세요.",
        );
    }
  }
  list() {
    return [...this.records.values()].map((record) => structuredClone(record));
  }
  put(record: DurableRecord) {
    // Every tool that a CLI ran comes here, and most of them change nothing.
    if (this.saved && isDeepStrictEqual(this.records.get(record.info.id), record))
      return;
    this.records.set(record.info.id, structuredClone(record));
    this.save();
  }
  /** Another program can hold the file for a moment. The terminal is closed all
   * the same, and the next change takes it out of the file too. */
  remove(id: string) {
    this.records.delete(id);
    try {
      this.save();
    } catch {
      /* `saved` keeps in mind that the file is behind. */
    }
  }
  private save() {
    this.saved = false;
    const temp = `${this.file}.tmp`;
    writeFileSync(
      temp,
      JSON.stringify({ version: 1, terminals: [...this.records.values()] }),
      { mode: 0o600 },
    );
    renameSync(temp, this.file);
    this.saved = true;
  }
  diagnose(
    id: string,
    category: DisconnectCategory,
    attempt = 0,
    state?: TerminalInfo["connectionState"],
  ) {
    this.trace(id, category, { attempt, state });
  }
  trace(
    id: string,
    category:
      | DisconnectCategory
      | "power-suspend"
      | "power-resume"
      | "user-close"
      | "user-abandon"
      | "stale-forward"
      | "state",
    detail: {
      at?: number;
      attempt?: number;
      state?: TerminalInfo["connectionState"];
      source?: "ssh-error" | "ssh-close" | "channel-error" | "channel-close";
      code?: string;
      level?: string;
    } = {},
  ) {
    // Never log exception messages, addresses, credentials, commands or terminal output.
    try {
      // Bound the diagnostic journal; it is a reason trace, not a terminal transcript.
      try {
        if (readFileSync(this.diagnostics).length > 256 * 1024)
          writeFileSync(this.diagnostics, "", { mode: 0o600 });
      } catch {
        /* first event */
      }
      appendFileSync(
        this.diagnostics,
        `${JSON.stringify({ at: detail.at ?? Date.now(), terminalId: id, category, ...(detail.attempt !== undefined ? { attempt: detail.attempt } : {}), ...(detail.state ? { state: detail.state } : {}), ...(detail.source ? { source: detail.source } : {}), ...safeSshErrorDetails(detail) })}\n`,
        { mode: 0o600 },
      );
    } catch {
      /* A full disk must not kill a running remote job. */
    }
  }
}

export function durableNames(id: string) {
  return {
    socket: `harbor-${randomUUID().replaceAll("-", "")}`,
    session: `h-${id}`,
  };
}
/**
 * When the PC loses power, a server keeps its SSH connections, and with each
 * one the Harbor port its terminal's CLI reaches Harbor through, until it
 * notices the PC is gone. That can take hours. A reconnecting terminal must
 * get the same port back, so it looks for its own earlier connection: an sshd
 * process of this user that listens on the port and has a child using this
 * terminal's tmux socket. Every terminal has its own random socket name, and
 * a tmux client keeps that name in its process title or arguments. Prints
 * "stale PID" for each such process and nothing for any other listener.
 */
export function staleForwardScript(
  record: Pick<DurableRecord, "socket">,
  port: number,
  proc = "/proc",
) {
  return (
    [
      "# harbor-stale-forward",
      `port=${Math.trunc(port)}`,
      `root=${shellQuote(proc)}`,
      `socket=${shellQuote(record.socket)}`,
      `for pid in $(ss -ltnp "sport = :$port" 2>/dev/null | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u); do`,
      `  case "$(cat "$root/$pid/comm" 2>/dev/null)" in sshd*) ;; *) continue ;; esac`,
      `  for status in $(grep -l "^PPid:[[:space:]]*$pid\$" "$root"/[0-9]*/status 2>/dev/null); do`,
      `    if tr '\\000' ' ' < "\${status%/status}/cmdline" 2>/dev/null | grep -Fq -e "$socket"; then`,
      `      echo "stale $pid"`,
      `      break`,
      `    fi`,
      `  done`,
      `done`,
      `exit 0`,
    ].join("\n") + "\n"
  );
}
export async function staleForwardHolders(
  connection: Client,
  record: Pick<DurableRecord, "socket">,
  port: number,
) {
  const output = await execRemote(
    connection,
    "sh -s",
    staleForwardScript(record, port),
  );
  return [
    ...new Set(
      output
        .split("\n")
        .map((line) => Number(/^stale ([0-9]+)$/.exec(line.trim())?.[1]))
        .filter((pid) => Number.isSafeInteger(pid) && pid > 1),
    ),
  ];
}
/** Ends an earlier connection found by staleForwardHolders. */
export async function endStaleForward(connection: Client, pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return;
  await execRemote(
    connection,
    "sh -s",
    `# harbor-stale-forward-end\nkill -TERM ${pid} 2>/dev/null\nexit 0\n`,
  );
}
export function tmux(record: Pick<DurableRecord, "socket">) {
  return `tmux -L ${shellQuote(record.socket)} -f /dev/null`;
}
/** The colon disambiguates an exact session from a window target in tmux. */
export function tmuxTarget(record: Pick<DurableRecord, "session">) {
  return shellQuote(`=${record.session}:`);
}
/** tmux reads a short-lived mode-600 file, never capability values in argv. */
export function durableEnvironmentScript(
  record: DurableRecord,
  name: "HARBOR_SESSION_TOKEN" | "HARBOR_HOOK_TOKEN" | "HARBOR_CODEX_RUNTIME",
  value: string,
) {
  if (!/^[A-Za-z0-9+/_=-]{1,4096}$/.test(value))
    throw new Error("Invalid private terminal capability");
  const line = `set-environment -t ${tmuxTarget(record)} ${name} ${shellQuote(value)}`;
  return `(umask 077; harbor_env=$(mktemp) || exit 1; trap 'rm -f -- "$harbor_env"' EXIT; printf '%s\\n' ${shellQuote(line)} > "$harbor_env"; ${tmux(record)} source-file "$harbor_env")`;
}
export function execRemote(
  connection: Client,
  command: string,
  input?: string,
  limit = 64 * 1024,
): Promise<string> {
  return new Promise((resolve, reject) => {
    let channel: ClientChannel | undefined,
      settled = false,
      output = "",
      code: number | undefined;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      connection.off("close", closed);
      if (error) {
        channel?.close();
        reject(error);
      } else resolve(output);
    };
    const closed = () =>
      finish(
        new DurableSshError(
          "transport",
          "SSH 연결이 끊겼습니다.",
        ),
      );
    const timer = setTimeout(
      () =>
        finish(
          new DurableSshError("timeout", "서버가 응답하지 않습니다."),
        ),
      20000,
    );
    timer.unref();
    connection.once("close", closed);
    connection.exec(command, (error, stream) => {
      if (error) return finish(error);
      if (settled) {
        stream.close();
        return;
      }
      channel = stream;
      stream.setEncoding("utf8");
      stream.stderr.resume();
      stream.on("data", (data: string) => {
        output += data;
        if (output.length > limit)
          finish(new Error("SSH 관리 응답이 너무 큽니다."));
      });
      stream.once("error", finish);
      stream.once("exit", (value) => {
        code = value;
      });
      stream.once("close", () => {
        if (code === 72)
          finish(
            new DurableSshError(
              "capability",
              "서버에 tmux가 필요합니다. 설치한 뒤 다시 연결하세요.",
            ),
          );
        else if (code === 73)
          finish(
            new DurableSshError(
              "capability",
              "서버에 bash가 필요합니다.",
            ),
          );
        else if (code === 74)
          finish(
            new DurableSshError(
              "remote-missing",
              "서버에서 이 세션을 찾을 수 없습니다. 서버가 재부팅됐는지 확인하세요.",
            ),
          );
        else if (code !== 0)
          finish(
            new DurableSshError(
              "management",
              "서버의 세션을 확인하지 못했습니다.",
            ),
          );
        else finish();
      });
      stream.end(input);
    });
  });
}

export interface DurableSecrets {
  token: string;
  path: string;
  hookToken?: string;
  hookPath?: string;
  peerRuntime?: PeerRuntime;
}
export async function readLinuxBootId(connection: Client) {
  const value = (
    await execRemote(
      connection,
      "cat /proc/sys/kernel/random/boot_id 2>/dev/null || :",
    )
  ).trim();
  return uuid.test(value) ? value : undefined;
}

export function rebootResume(
  record: DurableRecord,
  info: TerminalInfo,
  bootId?: string,
) {
  if (
    !bootId ||
    !uuid.test(bootId) ||
    !record.bootId ||
    !uuid.test(record.bootId) ||
    record.bootId === bootId
  )
    return;
  const closing = record.shutdownConversation?.bootId === record.bootId ? record.shutdownConversation : undefined;
  const liveId = info.agentSessionId || info.resumeThreadId;
  const id = liveId || closing?.id;
  if (!id || !uuid.test(id)) return;
  const kind =
    (liveId ? info.agentKind : closing?.kind) ||
    (info.program === "claude-resume"
      ? "claude"
      : info.program === "resume"
        ? "codex"
        : undefined);
  const program =
    kind === "claude"
      ? "claude-resume"
      : kind === "codex"
        ? "resume"
        : kind === "antigravity"
          ? "antigravity-cli"
          : undefined;
  return program ? ({ program, id } as const) : undefined;
}

export async function createDurableSession(
  connection: Client,
  record: DurableRecord,
  initialization: string,
  secrets?: DurableSecrets,
  expectedBoot?: string,
) {
  const command = tmux(record),
    target = tmuxTarget(record);
  // Only authenticated stdin carries the script and tokens. No secrets in ps/argv.
  const script =
    [
      "set +x +v; set -eu; umask 077",
      ...(expectedBoot ? [`[ "$(cat /proc/sys/kernel/random/boot_id)" = ${shellQuote(expectedBoot)} ] || exit 1`] : []),
      "command -v tmux >/dev/null 2>&1 || exit 72",
      "command -v bash >/dev/null 2>&1 || exit 73",
      `if ${command} has-session -t ${target} 2>/dev/null; then exit 75; fi`,
      'harbor_dir="$HOME/.codex/harbor/terminal-startup"; mkdir -p -- "$harbor_dir"; chmod 700 "$harbor_dir"',
      `harbor_file="$harbor_dir/${record.info.id}.bash"`,
      `printf '%s' ${shellQuote(Buffer.from(`rm -f -- "\${BASH_SOURCE[0]}"\nexport TERM=xterm-256color COLORTERM=truecolor\n${initialization}`).toString("base64"))} | base64 -d > "$harbor_file"`,
      `trap 'rm -f -- "$harbor_file"' EXIT`,
      `${command} new-session -d -s ${shellQuote(record.session)} -x 100 -y 30 'exec bash --noprofile --norc +x +v "$HOME/.codex/harbor/terminal-startup/${record.info.id}.bash"'`,
      `${command} set-option -t ${target} status off`,
      `${command} set-option -t ${target} remain-on-exit on`,
      // Fullscreen CLIs keep their conversation in an alternate screen and
      // need wheel events. Harbor's Shift-selection bridge still owns drags.
      `${command} set-option -t ${target} mouse on`,
      `${command} set-option -t ${target} prefix None`,
      `${command} set-option -g escape-time 0`,
      `${command} set-option -g default-terminal xterm-256color`,
      ...(secrets
        ? [
            durableEnvironmentScript(
              record,
              "HARBOR_SESSION_TOKEN",
              secrets.token,
            ),
            ...(secrets.hookToken
              ? [
                  durableEnvironmentScript(
                    record,
                    "HARBOR_HOOK_TOKEN",
                    secrets.hookToken,
                  ),
                ]
              : []),
          ]
        : []),
      "trap - EXIT",
    ].join("\n") + "\n";
  await execRemote(connection, "sh -s", script);
}
export async function checkDurableSession(
  connection: Client,
  record: DurableRecord,
  includeBoot = false,
): Promise<{ dead: boolean; code: number; signal?: string; cwd?: string; bootId?: string; agySession?: string | null }> {
  // tmux 3.2a wraps ENOENT in parentheses. An unlinked socket can still have
  // a live server, so preserve it when Linux retains that kernel socket.
  const socketStillLive = `if [ -r /proc/net/unix ] && LC_ALL=C grep -F -q -- ${shellQuote(`/${record.socket}`)} /proc/net/unix; then exit 75; fi`;
  const output = await execRemote(
    connection,
    `command -v tmux >/dev/null 2>&1 || exit 72; if ! ${tmux(record)} has-session -t ${tmuxTarget(record)} 2>/dev/null; then harbor_sessions=$(LC_ALL=C ${tmux(record)} list-sessions -F '#{session_name}' 2>&1); harbor_code=$?; if [ "$harbor_code" = 0 ]; then case "
$harbor_sessions
" in *'
${record.session}
'*) exit 1;; *) exit 74;; esac; else case "$harbor_sessions" in 'no server running on '*|'error connecting to '*' (No such file or directory)'|'failed to connect to server: No such file or directory') ${socketStillLive}; exit 74;; *) exit 1;; esac; fi; fi; ${tmux(record)} display-message -p -t ${tmuxTarget(record)} '#{pane_dead}|#{pane_dead_status}|#{pane_dead_signal}\nHARBOR_FOREGROUND=#{pane_pid}|#{pane_current_command}\n#{pane_current_path}'${includeBoot ? " && { printf 'HARBOR_BOOT='; cat /proc/sys/kernel/random/boot_id 2>/dev/null || :; }" : ""}`,
  );
  const [status, second, ...extra] = output.trimEnd().split("\n");
  const foreground=second?.startsWith("HARBOR_FOREGROUND=") ? second : undefined;
  const path=foreground ? extra[0] : second;
  const bootLine=includeBoot ? extra.at(-1) : undefined;
  const bootId = bootLine?.startsWith("HARBOR_BOOT=") ? bootLine.slice(12) : undefined;
  const [dead, code, signal] = status.split("|");
  if (dead !== "0" && dead !== "1")
    throw new DurableSshError(
      "management",
      "서버의 세션을 확인하지 못했습니다.",
    );
  let agySession: string | null | undefined;
  if (foreground) {
    const pane = /^HARBOR_FOREGROUND=([1-9]\d{0,9})\|(.+)$/.exec(foreground);
    const pid = pane?.[1];
    // A foreground child command doesn't prove the bound AgY process exited.
    if (pid && (pane[2] === "agy" || record.info.nativeAgySessionId)) {
      // Discovery is optional. Failure must never disconnect a healthy tmux.
      try {
        const found=(await execRemote(connection,"python3 -c "+shellQuote("import base64;exec(base64.b64decode('"+Buffer.from(agyPresenceProbe).toString("base64")+"'))")+" "+pid)).trim();
        agySession = agyId.test(found) ? found : found === "absent" ? null : undefined;
      } catch { /* An unavailable probe cannot revoke a verified session. */ }
    }
  }
  return {
    ...(agySession!==undefined && {agySession}),
    bootId: bootId && uuid.test(bootId) ? bootId : undefined,
    dead: dead === "1",
    // A signaled process has no normal exit status. Never call that success.
    code: /^\d+$/.test(code || "") ? Number(code) : -1,
    ...(signal && /^(?:SIG)?[A-Z][A-Z0-9]{0,19}$/.test(signal)
      ? { signal }
      : {}),
    ...(path?.startsWith("/") && !/[\x00-\x1f]/.test(path)
      ? { cwd: path }
      : {}),
  };
}
export async function restoreDurableSecrets(
  connection: Client,
  record: DurableRecord,
): Promise<DurableSecrets> {
  const output = await execRemote(
    connection,
    `${tmux(record)} show-environment -t ${tmuxTarget(record)} HARBOR_SESSION_TOKEN; ${tmux(record)} show-environment -t ${tmuxTarget(record)} HARBOR_HOOK_TOKEN 2>/dev/null || true; ${tmux(record)} show-environment -t ${tmuxTarget(record)} HARBOR_CODEX_RUNTIME 2>/dev/null || true`,
  );
  const token = output.match(/^HARBOR_SESSION_TOKEN=([a-f0-9]{64})$/m)?.[1];
  const hookToken = output.match(/^HARBOR_HOOK_TOKEN=([a-f0-9]{64})$/m)?.[1];
  if (!token)
    throw new DurableSshError(
      "forwarding",
      "세션에 다시 연결하지 못했습니다. 서버의 작업은 유지됩니다.",
    );
  let peerRuntime: PeerRuntime | undefined;
  const encoded = output.match(
    /^HARBOR_CODEX_RUNTIME=([A-Za-z0-9+/=]{1,4096})$/m,
  )?.[1];
  if (encoded) {
    try {
      peerRuntime = peerRuntimeSchema.parse(
        JSON.parse(Buffer.from(encoded, "base64").toString("utf8")),
      );
    } catch {
      /* An old/invalid endpoint never becomes a new CLI launch. */
    }
  }
  return {
    token,
    path: "/bridge/mcp",
    ...(hookToken ? { hookToken, hookPath: "/bridge/permission" } : {}),
    ...(peerRuntime ? { peerRuntime } : {}),
  };
}
