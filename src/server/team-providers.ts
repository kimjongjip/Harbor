import { access } from "node:fs/promises";
import { delimiter, isAbsolute, join } from "node:path";
import type { AgentProvider } from "../shared/agent-provider.js";
import type { HostConfig } from "../shared/types.js";
import { findAntigravity } from "./antigravity.js";
import { installedClaudeExecutable } from "./ide-chat-claude.js";
import { remoteCodexCommand } from "./ssh.js";

/** A CLI is installed or removed rarely, and asking a server takes seconds. */
const KEPT_MS = 5 * 60_000;

async function installed(name: string) {
  const folders = isAbsolute(name)
    ? [""]
    : (process.env.PATH || "")
        .split(delimiter)
        .map((folder) => folder.replace(/^"|"$/g, ""))
        .filter((folder) => isAbsolute(folder));
  const endings = process.platform === "win32" ? [".exe", ".cmd", ""] : [""];
  for (const folder of folders)
    for (const ending of endings)
      if (await access(join(folder, name + ending)).then(() => true, () => false)) return true;
  return false;
}

/** Which AIs a computer can run: what a team may be made of there. */
export function createTeamProviders(deps: {
  host(id: string): HostConfig | undefined;
  remote(hostId: string, command: string, input: string, options: { timeoutMs: number }): Promise<string>;
  now?(): number;
}) {
  const now = deps.now ?? Date.now;
  const kept = new Map<string, { at: number; found: Promise<AgentProvider[]> }>();

  const onServer = async (hostId: string, name: string) => {
    try {
      // The same way a turn is started, so what answers here can work there.
      await deps.remote(hostId, remoteCodexCommand({ codexPath: name }, ["--version"]), "", { timeoutMs: 30_000 });
      return true;
    } catch (error) {
      if (typeof (error as { exitCode?: unknown }).exitCode === "number") return false;
      throw error;
    }
  };
  const look = async (host: HostConfig): Promise<AgentProvider[]> => {
    const codex = host.codexPath || "codex";
    const found: [AgentProvider, boolean][] =
      host.kind === "ssh"
        ? [
            ["claude", await onServer(host.id, "claude")],
            ["codex", await onServer(host.id, codex)],
          ]
        : [
            ["claude", await installedClaudeExecutable().then(() => true, () => false)],
            ["codex", await installed(codex)],
            ["antigravity", !!findAntigravity()],
          ];
    return found.flatMap(([provider, there]) => (there ? [provider] : []));
  };

  return (hostId: string): Promise<AgentProvider[]> => {
    const host = deps.host(hostId);
    if (!host) return Promise.reject(new Error("서버를 찾을 수 없습니다."));
    const key = JSON.stringify([host.id, host.address, host.username, host.port, host.codexPath]);
    const known = kept.get(key);
    if (known && now() - known.at < KEPT_MS) return known.found;
    const found = look(host);
    kept.set(key, { at: now(), found });
    // Nothing found may mean that it is being installed right now.
    void found.then((list) => list.length || kept.delete(key), () => kept.delete(key));
    return found;
  };
}
