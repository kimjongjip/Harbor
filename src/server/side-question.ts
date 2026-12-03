import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { PassThrough, type Readable, type Writable } from "node:stream";
import { z } from "zod";
import { installedClaudeExecutable } from "./ide-chat-claude.js";
import { passwordConnection } from "./ssh-connect.js";
import { remoteCodexCommand } from "./ssh.js";
import { askAntigravitySide } from "./side-antigravity.js";
import { CliStream, outputTail, type CliProgress } from "./cli-progress.js";
import { localJob, remoteJob, type CliJob, type RemoteExec } from "./cli-jobs.js";
import type { HostConfig, TerminalInfo } from "../shared/types.js";
import type { HistoryDetail } from "../shared/history.js";
import {
  sideBinding,
  type SideBinding,
  type SideReply,
} from "../shared/side-question.js";

export const sideBindingSchema = z.object({
  hostId: z.string(),
  provider: z.enum(["claude", "codex", "antigravity"]),
  sessionId: z.string(),
  cwd: z.string(),
});
export const sideInput = z
  .object({
    binding: sideBindingSchema,
    messages: z
      .array(
        z.object({
          role: z.enum(["user", "assistant"]),
          text: z.string().min(1).max(64000),
        }),
      )
      .min(1)
      .max(100),
  })
  .strict();
type Input = z.infer<typeof sideInput>;
/** `instructions` goes in as the CLI's system prompt: Claude appends it to
 * its own, Codex reads it as developer instructions, and AgY, which has no
 * such option, gets it at the top of the message. */
type Settings = { model?: string; effort?: string; instructions?: string };
type Dependencies = {
  terminal: (id: string) => TerminalInfo | undefined;
  host: (id: string) => HostConfig;
  password: (id: string) => Promise<string | undefined>;
  history: (
    binding: SideBinding,
    host: HostConfig,
    password?: string,
  ) => Promise<HistoryDetail>;
  screen: (id: string) => Promise<string>;
  settings: (
    binding: SideBinding,
    host: HostConfig,
    password?: string,
  ) => Promise<Settings>;
};
export function sidePrompt(
  messages: Input["messages"],
  history?: HistoryDetail,
  screen = "",
) {
  const parent: { role: string; text: string }[] = [];
  let remaining = 32000;
  for (const item of [
    ...(history?.timeline || history?.items || []),
  ].reverse()) {
    if (remaining <= 0) break;
    if (
      !item.text ||
      !["assistant", "user", "command", "change", "tool"].includes(item.kind)
    )
      continue;
    const text = [item.text, item.detail]
      .filter(Boolean)
      .join("\n")
      .slice(-Math.min(remaining, 8000));
    parent.push({ role: item.kind, text });
    remaining -= text.length;
    if (parent.length === 32) break;
  }
  return [
    "You are answering a separate side chat. Use the supplied parent records as reference only. Do not continue the parent task, change files or run commands. Reply directly to the last side-chat user in their language.",
    "Parent records (recent snapshot): " + JSON.stringify(parent.reverse()),
    ...(screen
      ? ["Parent terminal output (reference only): " + JSON.stringify(screen)]
      : []),
    "Side chat: " + JSON.stringify(messages),
  ].join("\n");
}

// Only provider reply events are eligible for display or insertion into the parent.
export function sideAnswer(provider: "codex" | "claude", output: string) {
  const stream = new CliStream(provider);
  for (const line of output.split("\n")) stream.line(line);
  return stream.answer();
}
export type CliTarget = Pick<SideBinding, "provider" | "cwd">;
/** A single output line past this size is not a CLI event any more. */
const LINE_BYTES = 16 * 1024 * 1024;
/** What a one-off CLI answer may do in its folder: nothing, read files,
 * read and edit files, or everything the CLI can do (commands included). */
export type CliAccess = "none" | "read" | "edit" | "full";
const claudeAccess: Record<CliAccess, string[]> = {
  none: ["--tools", ""],
  read: ["--tools", "Read,Grep,Glob"],
  edit: ["--tools", "Read,Grep,Glob,Edit,Write", "--permission-mode", "acceptEdits"],
  full: ["--permission-mode", "bypassPermissions"],
};
const codexSandbox: Record<CliAccess, string> = {
  none: "read-only",
  read: "read-only",
  edit: "workspace-write",
  full: "danger-full-access",
};
/**
 * Where a role card (`instructions`) goes. Locally Claude gets it as its
 * system prompt option and Codex as developer instructions; Codex's value is
 * one JSON line, so it also crosses SSH. Over SSH Claude's card has line
 * breaks, and a remote command line is quoted again for the login shell,
 * which cannot carry them (shellQuote refuses), so there the card heads the
 * message, which reaches the CLI through a file or stdin. AgY has no such
 * option and always reads it at the top of the message.
 */
export function cardDelivery(
  provider: CliTarget["provider"],
  hostKind: HostConfig["kind"],
  instructions: string | undefined,
  prompt: string,
): { args: string[]; prompt: string } {
  if (!instructions) return { args: [], prompt };
  if (provider === "codex")
    return {
      args: ["-c", "developer_instructions=" + JSON.stringify(instructions)],
      prompt,
    };
  if (provider === "claude" && hostKind === "local")
    return { args: ["--append-system-prompt", instructions], prompt };
  return { args: [], prompt: `${instructions}\n\n---\n\n${prompt}` };
}

/** One non-interactive answer from the server's CLI. Nothing is saved as a
 * native conversation; "read" lets Claude read files, never edit them.
 * With `progress`, each output line reports what the CLI is doing, and an
 * error the CLI reports ends the run at once instead of after a time limit. */
export async function cliTextReply(
  host: HostConfig,
  password: string | undefined,
  b: CliTarget,
  settings: Settings,
  prompt: string,
  signal: AbortSignal,
  tools: CliAccess = "none",
  progress?: (event: CliProgress) => void,
  /** Runs Claude or Codex apart from Harbor so the answer survives a
   * restart; the same job id picks a running answer up again. */
  job?: CliJob,
  /** Which of several Claude results is the answer (see CliStream.answer). */
  prefer?: (text: string) => boolean,
) {
  const { model, effort, instructions } = settings;
  if (b.provider === "antigravity")
    return askAntigravitySide(
      host,
      password,
      model,
      cardDelivery(b.provider, host.kind, instructions, prompt).prompt,
      signal,
      effort,
      progress,
      tools === "edit" || tools === "full"
        ? { cwd: b.cwd, access: tools }
        : undefined,
    );
  const claude = b.provider === "claude";
  const executable = claude
    ? host.kind === "local"
      ? await installedClaudeExecutable()
      : "claude"
    : host.codexPath || "codex";
  const args = claude
    ? [
        "--print",
        "--output-format",
        "stream-json",
        "--verbose",
        ...(progress ? ["--include-partial-messages"] : []),
        ...claudeAccess[tools],
        "--strict-mcp-config",
        "--no-session-persistence",
      ]
    : [
        "exec",
        "--json",
        "--ephemeral",
        "--sandbox",
        codexSandbox[tools],
        "--skip-git-repo-check",
        "-c",
        'approval_policy="never"',
      ];
  if (model) args.push("--model", model);
  if (effort && effort !== "default")
    args.push(
      ...(claude
        ? ["--effort", effort]
        : ["-c", "model_reasoning_effort=" + JSON.stringify(effort)]),
    );
  const card = cardDelivery(b.provider, host.kind, instructions, prompt);
  args.push(...card.args);
  prompt = card.prompt;
  if (!claude) args.push("-");
  const ssh =
    host.kind === "ssh" && !job
      ? await passwordConnection(host, password)
      : undefined;
  let kill: () => void | Promise<void> = () => {};
  let cleanup = async () => {};
  const errors = outputTail();
  const js = /\.(?:js|cjs|mjs)$/i.test(executable);
  const env = { ...process.env };
  for (const key of [
    "CLAUDECODE",
    "CODEX_THREAD_ID",
    "HARBOR_SESSION_TOKEN",
    "HARBOR_HOOK_TOKEN",
    "HARBOR_HOOK_URL",
    "HARBOR_AGY_BRIDGE",
  ])
    delete env[key];
  if (js) env.ELECTRON_RUN_AS_NODE = "1";
  try {
    signal.throwIfAborted();
    let stdout: Readable, stdin: Writable, closed: Promise<number | null>;
    if (job) {
      const proc =
        host.kind === "ssh"
          ? await remoteJob(
              job.id,
              async () => {
                const client = await passwordConnection(host, password);
                client.on("error", () => {});
                return { exec: sshExec(client), end: () => client.end() };
              },
              remoteCodexCommand({ codexPath: executable }, args, b.cwd),
              prompt,
              (attempt) =>
                progress?.({
                  warning: `SSH 연결이 끊겨 다시 연결하는 중 (${attempt}번째) · CLI는 서버에서 계속 실행됩니다`,
                }),
            )
          : await localJob(job, {
              command: js ? process.execPath : executable,
              args: js ? [executable, ...args] : args,
              cwd: b.cwd || undefined,
              env,
              prompt,
            });
      if (proc.attached) progress?.({ activity: "실행 중인 CLI에 다시 연결함" });
      stdout = proc.stdout;
      // The prompt is already in the job folder.
      stdin = new PassThrough().resume();
      closed = proc.closed.then((code) => {
        errors.add(proc.errors());
        return code;
      });
      kill = () => proc.kill();
      cleanup = () => proc.cleanup();
    } else if (ssh) {
      const ch = await new Promise<import("ssh2").ClientChannel>(
        (resolve, reject) =>
          ssh.exec(
            remoteCodexCommand({ codexPath: executable }, args, b.cwd),
            (err, c) => (err ? reject(err) : resolve(c)),
          ),
      );
      stdout = ch;
      stdin = ch;
      ch.stderr.on("data", errors.add);
      kill = () => {
        try {
          ch.signal("TERM");
        } finally {
          ch.close();
        }
      };
      closed = new Promise((resolve, reject) => {
        ch.once("close", resolve);
        ch.once("error", reject);
      });
    } else {
      const proc = spawn(
        js ? process.execPath : executable,
        js ? [executable, ...args] : args,
        {
          cwd: b.cwd || undefined,
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"],
          env,
        },
      );
      stdout = proc.stdout;
      stdin = proc.stdin;
      proc.stderr.on("data", errors.add);
      kill = () => {
        proc.kill();
      };
      closed = new Promise((resolve, reject) => {
        proc.once("close", resolve);
        proc.once("error", reject);
      });
    }
    const stream = new CliStream(b.provider);
    const decoder = new StringDecoder("utf8");
    let pending = "";
    // Throws when the CLI reported a fatal error, which ends the run now.
    const read = (text: string) => {
      pending += text;
      if (pending.length > LINE_BYTES) throw Error("CLI 출력이 너무 큽니다.");
      const lines = pending.split("\n");
      pending = lines.pop()!;
      for (const line of lines) {
        const event = stream.line(line);
        if (event) progress?.(event);
      }
    };
    const done = new Promise<void>((resolve, reject) => {
      const abort = () => reject(Error("요청이 취소되었습니다."));
      signal.addEventListener("abort", abort, { once: true });
      const clear = () => signal.removeEventListener("abort", abort);
      closed.then(
        (code) => {
          clear();
          try {
            read(decoder.end() + "\n");
          } catch (error) {
            reject(error);
            return;
          }
          if (code === 0) {
            resolve();
            return;
          }
          const reason = stream.reason() || errors.last();
          reject(
            Error(
              reason
                ? `CLI가 오류로 끝났습니다${code === null || code === undefined ? "" : `(종료 코드 ${code})`}: ${reason}`
                : "CLI 실행이 실패로 끝났습니다. CLI 로그인이나 모델·effort 설정을 확인하세요.",
            ),
          );
        },
        (e) => {
          clear();
          reject(e);
        },
      );
      stdout.on("error", reject);
      stdin.on("error", reject);
      stdout.on("data", (chunk: Buffer) => {
        try {
          read(decoder.write(chunk));
        } catch (error) {
          reject(error);
        }
      });
      if (signal.aborted) abort();
      else stdin.end(prompt);
    });
    await done;
    kill = () => {}; // A successful close already released the process or channel.
    return { text: stream.answer(prefer), model };
  } finally {
    try {
      await kill();
    } finally {
      ssh?.end();
      await cleanup().catch(() => {});
    }
  }
}

/** SSH exec as a job's remote shell. */
function sshExec(client: import("ssh2").Client): RemoteExec {
  return (command, input) =>
    new Promise((resolve, reject) =>
      client.exec(command, (err, channel) => {
        if (err) return reject(err);
        const closed = new Promise((done, failed) => {
          channel.once("close", done);
          channel.once("error", failed);
        });
        closed.catch(() => {});
        channel.end(input);
        resolve({
          stdout: channel,
          stderr: channel.stderr,
          closed,
          close: () => channel.close(),
        });
      }),
    );
}
export function createSideQuestions(deps: Dependencies, run = cliTextReply) {
  const busy = new Set<string>();
  return async (
    id: string,
    input: Input,
    signal: AbortSignal,
    authorize: () => void,
    // Separate side chats of one terminal may run at the same time.
    slot = id,
  ): Promise<SideReply> => {
    const b = input.binding;
    const guard = () => {
      signal.throwIfAborted();
      authorize();
      const t = deps.terminal(id),
        bound = t && sideBinding(t);
      if (
        !bound ||
        bound.hostId !== b.hostId ||
        bound.provider !== b.provider ||
        bound.sessionId !== b.sessionId ||
        bound.cwd !== b.cwd
      )
        throw Object.assign(Error("원래 터미널의 대화가 변경됐습니다."), {
          status: 409,
        });
    };
    guard();
    if (
      input.messages.at(-1)?.role !== "user" ||
      input.messages.reduce((n, m) => n + m.text.length, 0) > 100000
    )
      throw Error("옆 대화의 질문 또는 길이를 확인하세요.");
    if (busy.has(slot))
      throw Object.assign(Error("이 옆 대화의 질문이 아직 진행 중입니다."), {
        status: 409,
      });
    busy.add(slot);
    try {
      const host = deps.host(b.hostId),
        password = await deps.password(b.hostId);
      guard();
      const [history, settings] = b.sessionId
        ? await Promise.all([
            deps.history(b, host, password).catch(() => undefined),
            deps.settings(b, host, password).catch((): Settings => ({})),
          ])
        : [undefined, {} as Settings];
      if (
        history &&
        (history.thread.hostId !== b.hostId ||
          history.thread.id !== b.sessionId)
      )
        throw Error("본 대화 기록이 일치하지 않습니다.");
      const screen = history?.items.length ? "" : await deps.screen(id);
      guard();
      const reply = await run(
        host,
        password,
        b,
        settings,
        sidePrompt(input.messages, history, screen),
        signal,
      );
      guard();
      if (!reply.text.trim() || reply.text.length > 64000)
        throw Error("옆 답변 길이를 확인하세요.");
      return {
        text: reply.text,
        model: reply.model,
        effort: settings.effort,
        context: !!(history?.items.length || screen),
      };
    } finally {
      busy.delete(slot);
    }
  };
}

export type SideQuestions = ReturnType<typeof createSideQuestions>;
