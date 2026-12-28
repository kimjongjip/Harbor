import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import type { Client, ClientChannel } from "ssh2";
import { findAntigravity } from "./antigravity.js";
import { acpProgress, type CliProgress } from "./cli-progress.js";
import { passwordConnection } from "./ssh-connect.js";
import { remoteCodexCommand, shellQuote } from "./ssh.js";
import type { HostConfig } from "../shared/types.js";

// Antigravity discovers workspace agents under .agents/agents (Google CLI
// "Custom subagents"). The side chat answers from the context supplied in its request.
const agent = "harbor-side-reviewer";
const definition = [
  "---",
  "name: " + agent,
  "description: Review the supplied material.",
  "mainAgent: true",
  "subagent: false",
  "tools: []",
  "commandExecutionPolicy: off",
  "mcpServers: []",
  "---",
  "Analyze the material supplied by the user.",
].join("\n");
const args = ["acp", "--stdio", "--agent", agent, "--sandbox"];
function sshExec(client: Client, command: string) {
  return new Promise<ClientChannel>((resolve, reject) =>
    client.exec(command, (e, c) => (e ? reject(e) : resolve(c))),
  );
}
async function prepareRemote(client: Client) {
  const channel = await sshExec(
    client,
    'umask 077 && d=$(mktemp -d /tmp/harbor-side-XXXXXXXXXX) && mkdir -p "$d/.agents/agents" && printf %s ' +
      shellQuote(Buffer.from(definition).toString("base64")) +
      ' | base64 -d > "$d/.agents/agents/' +
      agent +
      '.md" && printf %s "$d"',
  );
  let path = "";
  channel.on("data", (d: Buffer) => {
    path = (path + d).slice(-256);
  });
  await new Promise<void>((resolve, reject) => {
    channel.on("error", reject);
    channel.on("close", (code: number) =>
      code === 0
        ? resolve()
        : reject(Error("Gemini 검토 폴더를 준비하지 못했습니다.")),
    );
  });
  if (!/^\/tmp\/harbor-side-[a-zA-Z0-9]+$/.test(path))
    throw Error("잘못된 Gemini 임시 작업 경로입니다.");
  return path;
}
/** Where an AgY answer may work. Without one it gets no tools at all. With
 * `ask` AgY asks before it changes something, and whoever runs it answers. */
export type AcpWorkspace = {
  cwd: string;
  access: "edit" | "full";
  ask?: boolean;
  /** For AgY and the commands it runs. */
  env?: Record<string, string>;
};
/** Runs one ACP exchange in a throwaway folder that holds only Harbor's
 * tool-less agent definition, locally or over SSH, and removes it afterwards.
 * With a workspace it runs in that folder with AgY's own tools instead, and
 * its permission requests are granted. `client` is the connection to a server. */
export async function withAcp<T>(
  host: HostConfig,
  password: string | undefined,
  signal: AbortSignal,
  use: (
    source: Readable,
    sink: Writable,
    dir: string,
    client?: Client,
  ) => Promise<T>,
  workspace?: AcpWorkspace,
): Promise<T> {
  let client: Client | undefined,
    dir = "",
    stop: () => void = () => {},
    source: Readable,
    sink: Writable;
  signal.throwIfAborted();
  const open = workspace
    ? [
        "acp",
        "--stdio",
        ...(workspace.ask ? [] : ["--dangerously-skip-permissions"]),
        // AgY's sandbox restricts its terminal, which an editing-only run
        // does not need.
        ...(workspace.access === "edit" ? ["--sandbox"] : []),
      ]
    : args;
  try {
    if (workspace) {
      if (host.kind === "local") {
        const exe = findAntigravity();
        if (!exe) throw Error("Antigravity 실행 파일을 찾지 못했습니다.");
        const proc = spawn(exe, open, {
          cwd: workspace.cwd,
          env: { ...process.env, ...workspace.env },
          windowsHide: true,
          stdio: ["pipe", "pipe", "ignore"],
        });
        proc.on("error", (error) => proc.stdout.destroy(error));
        source = proc.stdout;
        sink = proc.stdin;
        stop = () => {
          // Whoever stops it also wants an end of the commands it runs. They
          // are found only as long as AgY itself is there.
          if (signal.aborted && process.platform === "win32") {
            spawn("taskkill", ["/PID", String(proc.pid), "/T", "/F"], {
              windowsHide: true,
              stdio: "ignore",
            }).on("error", () => proc.kill());
            return;
          }
          proc.stdin.end();
          proc.kill();
        };
      } else {
        client = await passwordConnection(host, password);
        client.on("error", () => {});
        signal.throwIfAborted();
        const env = Object.entries(workspace.env || {})
          .map(([name, value]) => `export ${name}=${shellQuote(value)}; `)
          .join("");
        const channel = await sshExec(
          client,
          env + remoteCodexCommand({ codexPath: "agy" }, open, workspace.cwd),
        );
        channel.stderr.resume();
        source = channel;
        sink = channel;
        stop = () => {
          try {
            channel.signal("TERM");
          } finally {
            channel.close();
          }
        };
      }
      return await use(source, sink, workspace.cwd, client);
    }
    if (host.kind === "local") {
      const exe = findAntigravity();
      if (!exe) throw Error("Antigravity 실행 파일을 찾지 못했습니다.");
      dir = await mkdtemp(join(tmpdir(), "harbor-side-"));
      const root = join(dir, ".agents", "agents");
      await mkdir(root, { recursive: true });
      await writeFile(join(root, agent + ".md"), definition);
      signal.throwIfAborted();
      const proc = spawn(exe, args, {
        cwd: dir,
        windowsHide: true,
        stdio: ["pipe", "pipe", "ignore"],
      });
      proc.on("error", (error) => proc.stdout.destroy(error));
      source = proc.stdout;
      sink = proc.stdin;
      stop = () => {
        proc.stdin.end();
        proc.kill();
      };
    } else {
      client = await passwordConnection(host, password);
      client.on("error", () => {});
      signal.throwIfAborted();
      dir = await prepareRemote(client);
      signal.throwIfAborted();
      const channel = await sshExec(
        client,
        remoteCodexCommand({ codexPath: "agy" }, args, dir),
      );
      channel.stderr.resume();
      source = channel;
      sink = channel;
      stop = () => {
        try {
          channel.signal("TERM");
        } finally {
          channel.close();
        }
      };
    }
    return await use(source, sink, dir);
  } finally {
    stop();
    if (client) {
      // Only files created by this turn are removed. The directory is validated
      // above; native-created additional files are left to the remote tmp policy.
      if (dir)
        await new Promise<void>((done) => {
          const timer = setTimeout(done, 1500);
          client!.exec(
            "rm -f " +
              shellQuote(dir + "/.agents/agents/" + agent + ".md") +
              "; rmdir " +
              [dir + "/.agents/agents", dir + "/.agents", dir]
                .map(shellQuote)
                .join(" "),
            (e, c) => {
              if (e) {
                clearTimeout(timer);
                done();
                return;
              }
              c.resume();
              c.once("close", () => {
                clearTimeout(timer);
                done();
              });
            },
          );
        }).catch(() => {});
      client.end();
    } else if (dir)
      await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(
        () => {},
      );
  }
}

export async function askAntigravitySide(
  host: HostConfig,
  password: string | undefined,
  model: string | undefined,
  prompt: string,
  signal: AbortSignal,
  effort?: string,
  progress?: (event: CliProgress) => void,
  workspace?: AcpWorkspace,
) {
  return withAcp(host, password, signal, async (source, sink, dir) => {
    let nativeId = "",
      actualModel = "";
    const text = await readAcpAnswer(
      source,
      sink,
      dir,
      model,
      prompt,
      signal,
      (id, m) => {
        nativeId = id;
        actualModel = m;
      },
      effort,
      progress,
      !!workspace,
    );
    return { text, nativeId, model: actualModel };
  }, workspace);
}

type AcpOption = {
  id?: string;
  category?: string;
  currentValue?: unknown;
  options?: { value?: unknown; name?: unknown }[];
};
/** Models and thinking levels this server's AgY account offers. It opens an
 * empty ACP session and never sends a prompt or changes a setting. */
export async function antigravityCatalog(
  host: HostConfig,
  password: string | undefined,
  signal: AbortSignal,
) {
  return withAcp(host, password, signal, async (source, sink, dir) => {
    const reader = createInterface({ input: source });
    let seq = 0;
    const waiting = new Map<number, (m: any) => void>();
    let failure: Error | undefined;
    const fail = (error: Error) => {
      failure = error;
      for (const done of waiting.values()) done({ error });
      waiting.clear();
    };
    const send = (m: unknown) => sink.write(JSON.stringify(m) + "\n");
    reader.on("line", (line) => {
      try {
        const m = JSON.parse(line);
        if (m.method && m.id !== undefined)
          send({
            jsonrpc: "2.0",
            id: m.id,
            error: { code: -32601, message: "Unsupported catalog capability" },
          });
        else if (!m.method && waiting.has(m.id)) {
          const done = waiting.get(m.id)!;
          waiting.delete(m.id);
          done(m);
        }
      } catch {
        fail(Error("Gemini의 응답을 읽지 못했습니다. 다시 시도하세요."));
      }
    });
    reader.once("close", () => fail(Error("Gemini 연결이 종료됐습니다.")));
    const aborted = () => fail(Error("Gemini 모델 확인이 중단됐습니다."));
    signal.addEventListener("abort", aborted, { once: true });
    const call = (method: string, params: unknown) =>
      new Promise<any>((ok, reject) => {
        if (failure) return reject(failure);
        const id = ++seq;
        waiting.set(id, (m) =>
          m.error
            ? reject(
                m.error instanceof Error
                  ? m.error
                  : Error(String(m.error.message || "Gemini 오류").slice(0, 300)),
              )
            : ok(m.result),
        );
        send({ jsonrpc: "2.0", id, method, params });
      });
    try {
      await call("initialize", {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: "harbor-debate", version: "1" },
      });
      const opened = await call("session/new", { cwd: dir, mcpServers: [] });
      return antigravityModels(opened?.configOptions, opened?.models);
    } finally {
      signal.removeEventListener("abort", aborted);
      reader.close();
    }
  });
}

/** AgY advertises base models and thinking levels as config options, and the
 * combinations it accepts as "<model>-<level>" IDs. */
export function antigravityModels(configOptions: unknown, models: unknown) {
  const options = (Array.isArray(configOptions) ? configOptions : []) as AcpOption[];
  const model = options.find((o) => o.id === "model" || o.category === "model");
  const level = options.find(
    (o) => o.id === "thought_level" || o.category === "thought_level",
  );
  const levels = (level?.options || [])
    .map((o) => o.value)
    .filter((v): v is string => typeof v === "string");
  const available = (
    Array.isArray((models as any)?.availableModels)
      ? (models as any).availableModels
      : []
  )
    .map((m: any) => m?.modelId)
    .filter((id: unknown): id is string => typeof id === "string");
  return {
    models: (model?.options || []).flatMap((o) =>
      typeof o.value === "string"
        ? [
            {
              id: o.value,
              name: typeof o.name === "string" ? o.name : o.value,
              isDefault: o.value === model?.currentValue,
              efforts: available.length
                ? levels.filter((l) => available.includes(o.value + "-" + l))
                : levels,
              ...(o.value === model?.currentValue &&
              typeof level?.currentValue === "string"
                ? { defaultEffort: level.currentValue }
                : {}),
            },
          ]
        : [],
    ),
    efforts: levels,
  };
}

/** AgY reports a used-up quota as the whole answer ("⚠ Individual quota
 * reached. … Resets in 126h27m27s."); that is a failure, not an answer. */
export function antigravityLimit(answer: string) {
  const text = answer.trim();
  return text.length < 400 &&
    ((/^⚠/.test(text) && /quota/i.test(text)) ||
      /quota (?:reached|exceeded)[\s\S]*resets in/i.test(text))
    ? text.replace(/^⚠\s*/, "").replace(/\s+/g, " ")
    : undefined;
}

/** The option that allows a tool call once, or else always. */
export function permissionGrant(options: unknown) {
  const list = Array.isArray(options) ? options : [];
  const pick =
    list.find((o: any) => o?.kind === "allow_once") ||
    list.find((o: any) => o?.kind === "allow_always");
  return typeof pick?.optionId === "string" ? pick.optionId : undefined;
}

/** Talks with an ACP agent over its input and output, one question at a time.
 * `permit` answers a permission request with an option, or refuses it. */
export function acpLink(
  source: Readable,
  sink: Writable,
  signal: AbortSignal,
  {
    update,
    permit,
  }: {
    update: (params: any) => void;
    permit?: (params: any) => string | undefined;
  },
) {
  let seq = 0;
  const reader = createInterface({ input: source });
  let pending:
    | { id: number; ok: (r: any) => void; fail: (error: Error) => void }
    | undefined;
  let failure: Error | undefined;
  const fail = (e: Error) => {
    failure = e;
    pending?.fail(e);
  };
  const end = () =>
    fail(
      Object.assign(Error("Gemini 응답 전에 연결이 종료됐습니다."), {
        code: "ACP_CLOSED",
      }),
    );
  const aborted = () => fail(Error("Gemini 질문이 중단됐습니다."));
  const send = (m: unknown) => sink.write(JSON.stringify(m) + "\n");
  const call = (method: string, params: unknown) =>
    new Promise<any>((ok, reject) => {
      if (failure || signal.aborted) {
        reject(failure || Error("질문이 중단됐습니다."));
        return;
      }
      pending = { id: ++seq, ok, fail: reject };
      send({ jsonrpc: "2.0", id: seq, method, params });
    });
  signal.addEventListener("abort", aborted, { once: true });
  source.on("error", fail);
  sink.on("error", fail);
  reader.on("error", fail);
  reader.once("close", end);
  reader.on("line", (line) => {
    try {
      const m = JSON.parse(line);
      if (m.method && m.id !== undefined) {
        const grant =
          m.method === "session/request_permission"
            ? permit?.(m.params)
            : undefined;
        send(
          m.method === "session/request_permission"
            ? {
                jsonrpc: "2.0",
                id: m.id,
                result: {
                  outcome: grant
                    ? { outcome: "selected", optionId: grant }
                    : { outcome: "cancelled" },
                },
              }
            : {
                jsonrpc: "2.0",
                id: m.id,
                error: {
                  code: -32601,
                  message: "Unsupported review capability",
                },
              },
        );
      } else if (m.method === "session/update") update(m.params);
      else if (!m.method && pending && m.id === pending.id) {
        const target = pending;
        pending = undefined;
        if (m.error)
          target.fail(
            Error(String(m.error.message || "Gemini 오류").slice(0, 600)),
          );
        else target.ok(m.result);
      }
    } catch {
      fail(Error("Gemini의 응답을 읽지 못했습니다. 다시 시도하세요."));
    }
  });
  return {
    call,
    fail,
    notify: (method: string, params: unknown) =>
      send({ jsonrpc: "2.0", method, params }),
    close() {
      signal.removeEventListener("abort", aborted);
      reader.off("close", end);
      reader.close();
    },
  };
}

/** Opens a conversation with the wanted model and thinking level. `servers`
 * are the MCP servers it gets, if this AgY takes them. */
export async function openAcpSession(
  call: (method: string, params: unknown) => Promise<any>,
  cwd: string,
  requested: string | undefined,
  effort: string | undefined,
  servers: { type: "http"; name: string; url: string; headers: unknown[] }[] = [],
): Promise<{ sessionId: string; model: string }> {
  const init = await call("initialize", {
    protocolVersion: 1,
    clientCapabilities: {},
    clientInfo: { name: "harbor-side", version: "2" },
  });
  if (init.protocolVersion !== 1) throw Error("이 Antigravity CLI 버전은 지원하지 않습니다. 업데이트하세요.");
  if (servers.length && !init.agentCapabilities?.mcpCapabilities?.http)
    throw Error("이 Antigravity CLI는 팀 도구를 쓸 수 없습니다. 업데이트해 주세요.");
  const opened = await call("session/new", { cwd, mcpServers: servers });
  const sessionId = opened.sessionId;
  if (typeof sessionId !== "string" || !sessionId)
    throw Error("Gemini 대화 ID가 없습니다.");
  const opt = opened.configOptions?.find(
    (o: any) => o.id === "model" || o.category === "model",
  );
  const current = opt?.currentValue || opened.models?.currentModelId;
  const model = requested || (typeof current === "string" ? current : "");
  let options: any[] = opened.configOptions || [];
  if (model && current !== model) {
    if (!opt) throw Error("Gemini 모델 설정을 확인할 수 없습니다.");
    const set = await call("session/set_config_option", {
      sessionId,
      configId: opt.id,
      value: model,
    });
    const applied = set.configOptions?.find(
      (o: any) => o.id === opt.id,
    )?.currentValue;
    const effort = set.configOptions?.find(
      (o: any) => o.id === "thought_level" || o.category === "thought_level",
    )?.currentValue;
    // agy models advertises combined IDs. ACP may acknowledge a successful
    // selection as separate model and thought_level values.
    if (
      applied !== model &&
      !(
        typeof applied === "string" &&
        typeof effort === "string" &&
        applied + "-" + effort === model
      )
    )
      throw Error("요청한 Gemini 모델이 적용되지 않았습니다.");
    options = set.configOptions || [];
  }
  if (effort && effort !== "default") {
    // The thinking level is per model; AgY rejects one the model lacks.
    const level = options.find(
      (o: any) => o.id === "thought_level" || o.category === "thought_level",
    );
    if (!level)
      throw Error(
        "이 Gemini 모델은 effort를 고를 수 없습니다. CLI 기본 설정을 선택하세요.",
      );
    if (level.currentValue !== effort) {
      const set = await call("session/set_config_option", {
        sessionId,
        configId: level.id,
        value: effort,
      }).catch((error: Error) => {
        throw Error("Gemini effort를 적용하지 못했습니다: " + error.message);
      });
      if (
        set.configOptions?.find((o: any) => o.id === level.id)
          ?.currentValue !== effort
      )
        throw Error("요청한 Gemini effort가 적용되지 않았습니다.");
    }
  }
  return { sessionId, model };
}

export async function readAcpAnswer(
  source: Readable,
  sink: Writable,
  cwd: string,
  requested: string | undefined,
  prompt: string,
  signal: AbortSignal,
  confirmed?: (sessionId: string, model: string) => void,
  effort?: string,
  progress?: (event: CliProgress) => void,
  /** Grant the agent's permission requests instead of refusing them. */
  allow = false,
) {
  let sessionId = "",
    answer = "";
  const link = acpLink(source, sink, signal, {
    permit: (params) =>
      allow ? permissionGrant(params?.options) : undefined,
    update(params) {
      if (params?.sessionId !== sessionId) return;
      const u = params.update;
      progress?.(acpProgress(u));
      if (
        u?.sessionUpdate === "agent_message_chunk" &&
        u.content?.type === "text"
      )
        answer += u.content.text;
      if (answer.length > 128000)
        link.fail(Error("Gemini 응답이 보관 한도를 초과했습니다."));
    },
  });
  try {
    const opened = await openAcpSession(link.call, cwd, requested, effort);
    sessionId = opened.sessionId;
    confirmed?.(sessionId, opened.model);
    const result = await link.call("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: prompt }],
    });
    if (result.stopReason !== "end_turn")
      throw Error("Gemini 응답이 중단됐습니다: " + String(result.stopReason));
    const limit = antigravityLimit(answer);
    if (limit) throw Error("Gemini 사용 한도에 도달했습니다: " + limit);
    return answer;
  } finally {
    link.close();
  }
}
