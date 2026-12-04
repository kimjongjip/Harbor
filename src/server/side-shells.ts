import type {
  HostConfig,
  TerminalColors,
  TerminalInfo,
} from "../shared/types.js";
import { Terminals } from "./terminals.js";

/**
 * A plain shell beside an AI terminal: the same server, starting in that
 * terminal's folder, for a quick `git pull` or `rm` without opening another
 * terminal tab.
 *
 * Shells live in their own terminal manager. It has no bridge, so a shell
 * carries no Harbor hook, peer identity or session token, and no registry, so
 * it is not restored after Harbor restarts. Nothing that lists terminals
 * (tabs, sessions, the phone, research, local session memory) sees it. One
 * shell per AI terminal; it closes with that terminal.
 */
export class SideShells {
  readonly terminals: Terminals;
  private shells = new Map<string, string>();
  private parents = new Map<string, string>();
  private opening = new Map<string, Promise<TerminalInfo>>();
  private closed = new Set<string>();
  constructor(
    private readonly options: {
      parent(id: string): TerminalInfo | undefined;
      host(id: string): HostConfig;
      password(hostId: string): Promise<string | undefined>;
      terminals?: Terminals;
    },
  ) {
    this.terminals = options.terminals ?? new Terminals();
  }
  /** The AI terminal a shell belongs to; undefined for any other id. */
  parentOf(id: string) {
    return this.parents.get(id);
  }
  get(parentId: string) {
    const id = this.shells.get(parentId);
    return id ? this.terminals.list().find((t) => t.id === id) : undefined;
  }
  /** The running shell for this terminal, or a new one. */
  open(parentId: string, colors?: TerminalColors) {
    const pending = this.opening.get(parentId);
    if (pending) return pending;
    const current = this.get(parentId);
    if (current && !current.exited) return Promise.resolve(current);
    const parent = this.options.parent(parentId);
    if (!parent || parent.exited)
      return Promise.reject(
        Object.assign(
          new Error("원래 터미널이 종료되어 셸을 열 수 없습니다."),
          { status: 409 },
        ),
      );
    this.closed.delete(parentId);
    const run = (async () => {
      if (current) await this.forget(parentId);
      // The shell is for commands, not AI runs: a host's approval setting
      // for Codex and Claude does not apply to it.
      const host: HostConfig = {
        ...this.options.host(parent.hostId),
        cliApprovalMode: "native",
      };
      const shell = await this.terminals.create(
        host,
        parent.cwd,
        host.kind === "ssh" ? await this.options.password(host.id) : undefined,
        {
          program: "shell",
          title: `${parent.title} · 셸`,
          colors,
          sshSessionMode: "direct",
          ...(host.kind === "ssh"
            ? { startIn: parent.cwd }
            : { resumeCwd: parent.cwd }),
        },
      );
      const still = this.options.parent(parentId);
      if (!still || still.exited || this.closed.has(parentId)) {
        await this.terminals.close(shell.id).catch(() => undefined);
        throw Object.assign(new Error("원래 터미널이 닫혀 셸을 닫았습니다."), {
          status: 409,
        });
      }
      this.shells.set(parentId, shell.id);
      this.parents.set(shell.id, parentId);
      return shell;
    })().finally(() => this.opening.delete(parentId));
    this.opening.set(parentId, run);
    return run;
  }
  /** Ends this terminal's shell, also one still starting. */
  async close(parentId: string) {
    this.closed.add(parentId);
    await this.opening.get(parentId)?.catch(() => undefined);
    await this.forget(parentId);
    this.closed.delete(parentId);
  }
  /** Closes the shells of AI terminals that are gone or have ended. */
  retain(parents: Iterable<TerminalInfo>) {
    const alive = new Set(
      [...parents].filter((t) => !t.exited).map((t) => t.id),
    );
    for (const parentId of [...this.shells.keys(), ...this.opening.keys()])
      if (!alive.has(parentId)) void this.close(parentId).catch(() => {});
  }
  shutdown() {
    return this.terminals.shutdown({ preserveRemote: false });
  }
  private async forget(parentId: string) {
    const id = this.shells.get(parentId);
    if (!id) return;
    this.shells.delete(parentId);
    this.parents.delete(id);
    await this.terminals.close(id);
  }
}
