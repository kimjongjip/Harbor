import { isAbsolute } from "node:path";
import type { AgentProvider } from "../shared/agent-provider.js";
import type { HostConfig, TerminalInfo } from "../shared/types.js";
import type { OpenedPeer } from "./agent-bridge.js";
import type { PeerRuntimeStatus } from "./peer-delivery.js";
import { remoteStartFolder, type TerminalOptions } from "./terminal-shell.js";

const names: Record<AgentProvider, string> = {
  codex: "Codex",
  claude: "Claude",
  antigravity: "agy",
};

export interface PeerOpenPorts {
  terminals(): TerminalInfo[];
  host(id: string): HostConfig;
  create(
    host: HostConfig,
    cwd: string,
    options: TerminalOptions,
  ): Promise<TerminalInfo>;
  runtime(terminalId: string): PeerRuntimeStatus | undefined;
  /** The CLI's input box: "unknown" while it starts or shows a question. */
  input(terminalId: string): Promise<"empty" | "draft" | "unknown">;
}

/**
 * Opens a session for the AI of another one, when its user wants the two to
 * work together: on the same computer, in the same folder, as if the user had
 * opened a terminal beside it and typed the CLI's name. Harbor answers nothing
 * there, so a question about the folder's trust stays the user's.
 */
export class PeerOpener {
  constructor(
    private readonly ports: PeerOpenPorts,
    private readonly patience = 40_000,
    private readonly step = 250,
  ) {}

  async open(
    callerId: string,
    input: { agent: AgentProvider; name?: string; cwd?: string },
  ): Promise<OpenedPeer> {
    const caller = this.ports
      .terminals()
      .find((t) => t.id === callerId && !t.exited);
    if (!caller) throw new Error("이 세션을 찾을 수 없습니다.");
    const host = this.ports.host(caller.hostId);
    const local = host.kind === "local";
    const cwd = input.cwd || caller.cwd;
    if (local ? !isAbsolute(cwd) : !remoteStartFolder(cwd))
      throw new Error("폴더는 전체 경로로 적으세요.");
    const kind = input.agent;
    const opened = await this.ports.create(host, cwd, {
      title: this.title(input.name || names[kind]),
      // On this PC agy runs in Harbor's own adapter, which has the messages.
      ...(local && kind === "antigravity"
        ? { program: "antigravity" as const }
        : {
            program: "shell" as const,
            run: kind === "antigravity" ? ("agy" as const) : kind,
          }),
      ...(local
        ? { resumeCwd: cwd }
        : {
            startIn: cwd,
            sshSessionMode: caller.persistent ? "tmux" : "direct",
          }),
      openedBy: callerId,
    });
    const ready = await this.ready(opened.id, kind);
    return {
      id: opened.id,
      name: opened.title,
      kind,
      ready,
      ...(ready
        ? {}
        : {
            note: "It is open, but it has not come to its input box: it may still start, or ask its user something first, such as whether to trust the folder or to log in. Tell the user to look at its terminal. A question sent to it with harbor_ask waits until it can take it.",
          }),
    };
  }

  /** A name of its own, as the AI calls it by that. */
  private title(wanted: string): string {
    const taken = new Set(
      this.ports
        .terminals()
        .filter((t) => !t.exited)
        .map((t) => t.title.toLocaleLowerCase()),
    );
    if (!taken.has(wanted.toLocaleLowerCase())) return wanted;
    for (let n = 2; ; n++) {
      const title = `${wanted} ${n}`;
      if (!taken.has(title.toLocaleLowerCase())) return title;
    }
  }

  private async ready(id: string, kind: AgentProvider): Promise<boolean> {
    const end = Date.now() + this.patience;
    while (Date.now() < end) {
      await new Promise((done) => setTimeout(done, this.step));
      const terminal = this.ports.terminals().find((t) => t.id === id);
      if (!terminal || terminal.exited) return false;
      const runtime = this.ports.runtime(id);
      const known =
        kind === "antigravity" && terminal.program === "shell"
          ? terminal.agentKind === "antigravity"
          : runtime?.kind === kind &&
            runtime.state !== "offline" &&
            !!runtime.sessionId;
      if (!known) continue;
      if (
        kind === "codex" ||
        terminal.program === "antigravity" ||
        (await this.ports.input(id)) === "empty"
      )
        return true;
    }
    return false;
  }
}
