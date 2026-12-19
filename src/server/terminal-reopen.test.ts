import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Terminals } from "./terminals.js";
import { spawnLocalPty } from "./local-pty.js";
import type { HostConfig } from "../shared/types.js";

const local: HostConfig = {
  id: "local",
  name: "이 컴퓨터",
  kind: "local",
  address: "fixture",
  username: "",
  port: 22,
  identityFile: "",
  codexPath: "codex",
  defaultCwd: tmpdir(),
  mode: "auto",
  color: "#c5ed92",
  createdAt: 0,
} as HostConfig;

const until = async (check: () => boolean, ms = 20000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
};

/** Closes this test's terminals and waits for their processes to end. */
async function closeAll(terminals: Terminals, folder: string) {
  const pids = terminals.list().map((t) => terminals.monitorPid(t.id));
  for (const terminal of terminals.list()) await terminals.close(terminal.id);
  await until(() => pids.every((pid) => !pid || !alive(pid)), 10000).catch(() => undefined);
  rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test(
  "a CLI update reopens a local conversation in the same tab: same id, screen and viewers, a new process",
  { skip: process.platform !== "win32" },
  async (t) => {
    const folder = mkdtempSync(join(tmpdir(), "harbor-reopen-"));
    const terminals = new Terminals();
    t.after(() => closeAll(terminals, folder));
    // A throwaway PowerShell terminal of this test only.
    const info = await terminals.create(local, folder, undefined, {
      program: "shell",
      resumeCwd: folder,
    });
    let output = "";
    const events: string[] = [];
    terminals.on("data", (id, data) => {
      if (id === info.id) output += data;
    });
    terminals.on("exit", (id) => id === info.id && events.push("exit"));
    terminals.on("closed", (id) => id === info.id && events.push("closed"));
    await until(() => output.includes("PS ") || output.length > 200);
    terminals.resize(info.id, 90, 24);
    const firstPid = terminals.monitorPid(info.id)!;
    // As if Codex had reported its conversation in this shell.
    const entry = (terminals as any).entries.get(info.id);
    entry.info.agentKind = "codex";
    entry.info.agentSessionId = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
    entry.info.agentState = "idle";
    assert.equal(terminals.agentSessions().length, 1);
    // The reopened program is a harmless command here, never a real CLI.
    const launched: unknown[] = [];
    (terminals as any).spawnTerminal = async (
      _host: HostConfig,
      _info: unknown,
      program: string,
      options: { resumeThreadId?: string },
      cwd: string,
      size: { cols: number; rows: number },
    ) => {
      launched.push({ program, thread: options.resumeThreadId, cwd, size });
      return spawnLocalPty("cmd.exe", ["/d", "/k", `echo reopened ${options.resumeThreadId}`], {
        useConptyDll: true,
        name: "xterm-256color",
        cols: size.cols,
        rows: size.rows,
        cwd,
        env: process.env,
      });
    };
    const plan = await terminals.suspendLocal(info.id, "Codex 9.9.9 설치를 위해 이 대화를 잠시 닫습니다.");
    assert.equal(plan?.program, "resume");
    assert.equal(plan?.resumeThreadId, "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b");
    await until(() => !alive(firstPid));
    // Typing while it is closed goes nowhere and does not throw.
    terminals.write(info.id, "ignored\r");
    assert.equal(terminals.agentSessions().length, 0, "a suspended tab is not offered twice");
    assert.equal(await terminals.resumeLocal(info.id, local, plan!, "Codex 9.9.9(으)로 이 대화를 다시 엽니다."), true);
    await until(() => output.includes("reopened 0190a1b2"));
    assert.deepEqual(launched, [
      {
        program: "resume",
        thread: "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b",
        cwd: folder,
        size: { cols: 90, rows: 24 },
      },
    ]);
    const after = terminals.list().find((t) => t.id === info.id)!;
    assert.equal(after.exited, false);
    assert.equal(after.program, "resume");
    assert.equal(after.resumeThreadId, "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b");
    assert.equal(after.agentKind, undefined, "the reopened CLI reports itself again");
    assert.notEqual(terminals.monitorPid(info.id), firstPid);
    assert.deepEqual(events, [], "viewers never saw the tab end");
    assert.match(output, /\[Harbor\] Codex 9\.9\.9 설치를 위해 이 대화를 잠시 닫습니다\./);
    terminals.write(info.id, "echo typed-after\r");
    await until(() => output.includes("typed-after"));
    assert.doesNotMatch(output, /ignored/);
    assert.match(await terminals.buffer(info.id), /reopened 0190a1b2/);
  },
);

test(
  "a tab closed while its CLI is updated is not reopened",
  { skip: process.platform !== "win32" },
  async (t) => {
    const folder = mkdtempSync(join(tmpdir(), "harbor-reopen-"));
    const terminals = new Terminals();
    t.after(() => closeAll(terminals, folder));
    const info = await terminals.create(local, folder, undefined, { program: "shell" });
    const lab = await terminals.create(local, folder, undefined, { program: "shell" });
    const entry = (terminals as any).entries.get(info.id);
    entry.info.agentKind = "claude";
    entry.info.agentSessionId = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c";
    let launched = 0;
    (terminals as any).spawnTerminal = async () => {
      launched++;
      throw new Error("must not start");
    };
    const plan = await terminals.suspendLocal(info.id, "잠시 닫습니다.");
    assert.equal(plan?.program, "claude-resume");
    await terminals.close(info.id);
    assert.equal(await terminals.resumeLocal(info.id, local, plan!), false);
    assert.equal(launched, 0);
    // Research lab terminals belong to their lab.
    const labEntry = (terminals as any).entries.get(lab.id);
    labEntry.info.agentKind = "codex";
    labEntry.info.agentSessionId = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5d";
    labEntry.info.researchSettings = { model: "default", effort: "default" };
    assert.equal(terminals.agentSessions().length, 0);
    assert.equal(await terminals.suspendLocal(lab.id, "x"), undefined);
  },
);
