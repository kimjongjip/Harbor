import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { HostConfig } from "../shared/types.js";
import { createTeamProviders } from "./team-providers.js";

const host = (id: string, more: Partial<HostConfig> = {}) =>
  ({ id, name: id, kind: id === "local" ? "local" : "ssh", address: `${id}.invalid`, username: "", port: 22, codexPath: "codex", ...more }) as HostConfig;

/** Only what the test puts there is installed. */
function emptyPath(t: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), "harbor-providers-"));
  const before = { ...process.env };
  for (const name of ["LOCALAPPDATA", "APPDATA", "USERPROFILE", "HOME"]) process.env[name] = folder;
  process.env.PATH = folder;
  t.after(() => {
    for (const name of ["LOCALAPPDATA", "APPDATA", "USERPROFILE", "HOME", "PATH"])
      if (before[name] === undefined) delete process.env[name];
      else process.env[name] = before[name];
    rmSync(folder, { recursive: true, force: true });
  });
  return folder;
}
const windows = process.platform === "win32";

test("on this computer the CLIs in the path count, and are looked for again after a while", async (t) => {
  const folder = emptyPath(t);
  let time = 0;
  const providers = createTeamProviders({
    host: (id) => (id === "local" ? host("local") : undefined),
    remote: () => Promise.reject(new Error("not a server")),
    now: () => time,
  });
  assert.deepEqual(await providers("local"), []);
  // Nothing was found, so the next question looks again at once.
  writeFileSync(join(folder, windows ? "codex.cmd" : "codex"), "");
  assert.deepEqual(await providers("local"), ["codex"]);
  const claude = join(folder, "node_modules", "@anthropic-ai", "claude-code");
  mkdirSync(claude, { recursive: true });
  writeFileSync(join(claude, "cli.js"), "");
  writeFileSync(join(folder, windows ? "agy.exe" : "agy"), "", { mode: 0o755 });
  assert.deepEqual(await providers("local"), ["codex"]);
  time += 6 * 60_000;
  assert.deepEqual(await providers("local"), ["claude", "codex", "antigravity"]);
  await assert.rejects(providers("gone"), /서버를 찾을 수 없습니다/);
});

test("a server is asked through its login shell, once, and a lost connection is no missing CLI", async () => {
  const commands: string[] = [];
  let lost = false;
  const providers = createTeamProviders({
    host: (id) => host(id, { codexPath: "~/bin/codex" }),
    remote: async (_host, command, input, { timeoutMs }) => {
      commands.push(command);
      assert.equal(input, "");
      assert.ok(timeoutMs >= 10_000);
      if (lost) throw new Error("SSH 연결이 종료되었습니다.");
      if (command.includes("claude")) throw Object.assign(new Error("not found"), { exitCode: 127 });
      return "codex-cli 1.0.0\n";
    },
  });
  lost = true;
  await assert.rejects(providers("server"), /SSH 연결/);
  lost = false;
  assert.deepEqual(await Promise.all([providers("server"), providers("server")]), [["codex"], ["codex"]]);
  assert.equal(commands.length, 3);
  assert.match(commands[2], /"\$HOME"\/.*bin\/codex/);
  assert.match(commands[2], /--version/);
});
