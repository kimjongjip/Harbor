import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import type { HostConfig } from "../shared/types.js";
import { fakeServer, hasServerShell, serverPath } from "../test/fake-ssh-server.js";
import { createTeamShell, onServer, outputTail, readable, teamShort } from "./team-shell.js";

const windows = process.platform === "win32";
const root = mkdtempSync(join(realpathSync.native(tmpdir()), "harbor-team-shell-"));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

type Side = "local" | "server";
function scene(side: Side) {
  const dir = mkdtempSync(join(root, `${side}-`));
  const project = join(dir, "내 프로젝트"),
    home = join(dir, "home 폴더");
  mkdirSync(project);
  mkdirSync(home);
  const server = fakeServer(home);
  const host = { id: side, kind: side === "server" ? "ssh" : "local" } as HostConfig;
  const deps = {
    data: join(dir, "data"),
    host: (id: string) => (id === side ? host : undefined),
    remote: server.remote,
  };
  const there = (path: string) => (side === "server" ? serverPath(path) : path);
  const write = (name: string, content: string) => {
    mkdirSync(dirname(join(project, name)), { recursive: true });
    writeFileSync(join(project, name), content);
  };
  const shell = createTeamShell(deps);
  const node = `"${there(process.execPath)}"`;
  return {
    side,
    dir,
    project,
    home,
    server,
    deps,
    there,
    write,
    shell,
    node,
    team: { teamId: "0a1b2c3d-1111-4111-8111-111111111111", hostId: side, cwd: there(project) },
    run: (command: string, { timeoutMs = 60000, signal = new AbortController().signal, cwd = there(project) } = {}) =>
      shell.run({ hostId: side, cwd, command, timeoutMs }, signal),
  };
}
type Scene = ReturnType<typeof scene>;

const until = async (ready: () => boolean) => {
  for (const end = Date.now() + 30000; !ready(); await new Promise((done) => setTimeout(done, 50)))
    if (Date.now() > end) throw new Error("It did not happen in time.");
};
const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
// Starts itself once more and goes on for ever.
const SLEEPER = `import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
if (process.argv[2]) spawn(process.execPath, ["sleeper.mjs"], { stdio: "inherit" });
appendFileSync("pids.txt", process.pid + "\\n");
console.log("시작함");
setInterval(() => {}, 1000);
`;
const pidsOf = ({ project }: Scene) =>
  existsSync(join(project, "pids.txt")) ? readFileSync(join(project, "pids.txt"), "utf8").split("\n").filter(Boolean).map(Number) : [];

for (const side of ["local", "server"] as const)
  describe(`a team's shell on ${side === "server" ? "a server" : "this computer"}`, { concurrency: 4 }, () => {
    const on = (name: string, work: (s: Scene) => Promise<void>) =>
      test(name, { skip: side === "server" && !hasServerShell && "no shell for the server" }, () => work(scene(side)));

    on("what a check prints and how it ends", async (s) => {
      s.write("한글 이름.mjs", `console.log("\\x1b[32m통과\\x1b[0m 1\\r통과 2"); console.error("경고"); process.exit(+process.argv[2]);`);
      const passed = await s.run(`${s.node} "한글 이름.mjs" 0`);
      assert.deepEqual([passed.code, passed.tail.split("\n").sort()], [0, ["경고", "통과 2"]]);
      assert.ok(passed.ms > 0 && passed.ms < 60000);
      assert.equal((await s.run(`${s.node} "한글 이름.mjs" 3`)).code, 3);
      // All lines have to be right.
      const lines = await s.run(`${s.node} -e "console.log('one')"\n${s.node} "한글 이름.mjs" 4\n${s.node} -e "console.log('three')"\n`);
      assert.equal(lines.code, 4);
      assert.match(lines.tail, /^one$/m);
      assert.doesNotMatch(lines.tail, /three/);
      assert.equal((await s.run("no-such-program-anywhere")).code === 0, false);
      const nowhere = await s.run("echo x", { cwd: s.there(join(s.dir, "없는 폴더")) });
      assert.equal(nowhere.code, null);
      assert.match(nowhere.tail, /폴더를 찾을 수 없습니다: .*없는 폴더/);
      await assert.rejects(s.shell.run({ hostId: "nobody", cwd: "/", command: "x", timeoutMs: 1 }, new AbortController().signal), /서버를 찾을 수 없/);
    });

    on("only the end of a long output is kept", async (s) => {
      s.write("long.mjs", `for (let i = 0; i < 20000; i++) console.log("줄 " + i + " ................");`);
      const { code, tail } = await s.run(`${s.node} long.mjs`);
      assert.equal(code, 0);
      assert.match(tail, /^줄 \d+ \.+\n/);
      assert.match(tail, /\n줄 19999 \.+$/);
      assert.ok(tail.length > 3000 && tail.length <= 4000);
    });

    on("a check that does not end is ended with all it started", async (s) => {
      s.write("sleeper.mjs", SLEEPER);
      const { code, tail, ms } = await s.run(`${s.node} sleeper.mjs more`, { timeoutMs: 3000 });
      assert.equal(code, null);
      assert.match(tail, /시작함/);
      assert.ok(ms >= 2900 && ms < 30000, String(ms));
      const pids = pidsOf(s);
      assert.equal(pids.length, 2);
      await until(() => !pids.some(alive));
    });

    on("stopping a check", async (s) => {
      s.write("sleeper.mjs", SLEEPER);
      const stop = new AbortController();
      const running = s.run(`${s.node} sleeper.mjs more`, { signal: stop.signal });
      await until(() => pidsOf(s).length === 2);
      stop.abort();
      assert.equal((await running).code, null);
      await until(() => !pidsOf(s).some(alive));
      // Stopped before it began: nothing runs.
      assert.deepEqual(await s.run(`${s.node} sleeper.mjs more`, { signal: stop.signal }), { code: null, tail: "", ms: 0 });
      assert.equal(pidsOf(s).length, 2);
    });

    on("what a check leaves in the background does not hold it up", async (s) => {
      s.write("sleeper.mjs", SLEEPER);
      s.write("leave.mjs", `import { spawn } from "node:child_process"; import { existsSync } from "node:fs";
spawn(process.execPath, ["sleeper.mjs"], { stdio: "inherit"${windows ? ", detached: true, windowsHide: true" : ""} }).unref();
const wait = setInterval(() => existsSync("pids.txt") && (clearInterval(wait), process.exit(0)), 50);`);
      const { code, tail, ms } = await s.run(`${s.node} leave.mjs`);
      assert.equal(code, 0);
      assert.match(tail, /시작함/);
      assert.ok(ms < 30000);
      const [pid] = pidsOf(s);
      // Windows does not know any more whose child it was.
      if (windows) process.kill(pid);
      await until(() => !alive(pid));
    });

    on("the team's folder for files", async (s) => {
      assert.deepEqual(await s.shell.files(s.team), []);
      const folder = await s.shell.folder(s.team);
      assert.equal(await s.shell.folder(s.team), folder);
      const here = side === "server" ? join(s.home, ".harbor/team/files/0a1b2c3d") : folder;
      assert.ok(existsSync(here));
      const put = (name: string, content: string, minute: number) => {
        mkdirSync(dirname(join(here, name)), { recursive: true });
        writeFileSync(join(here, name), content);
        utimesSync(join(here, name), new Date(), new Date(2026, 0, 1, 0, minute));
      };
      put("결과 요약.md", "abc", 3);
      put("그림/하나.png", "12345", 5);
      put("node_modules/x.js", "x", 9);
      s.write("secret.txt", "s");
      symlinkSync(s.project, join(here, "link"), "junction");
      const at = (minute: number) => new Date(2026, 0, 1, 0, minute).getTime();
      assert.deepEqual(await s.shell.files(s.team), [
        { path: "그림/하나.png", size: 5, at: at(5) },
        { path: "결과 요약.md", size: 3, at: at(3) },
      ]);
      for (let i = 0; i < 510; i++) put(`many/${i}.txt`, "", 10 + (i % 40));
      const files = await s.shell.files(s.team);
      assert.equal(files.length, 500);
      assert.ok(files.every((file, i) => !i || files[i - 1].at >= file.at));
      const other = { ...s.team, teamId: "ffffffff-1111-4111-8111-111111111111" };
      await s.shell.folder(other);
      await s.shell.remove(s.team);
      assert.ok(!existsSync(here));
      assert.ok(existsSync(join(dirname(here), "ffffffff")));
      assert.equal(readFileSync(join(s.project, "secret.txt"), "utf8"), "s");
      await s.shell.remove(s.team);
      await s.shell.remove({ ...s.team, hostId: "nobody" });
    });

    if (side === "local")
      on("a check does not see Harbor's own settings", async (s) => {
        Object.assign(process.env, { HARBOR_DATA_DIR: "x", CLAUDECODE: "1", GIT_DIR: "x", TEAM_SHELL_TEST: "seen" });
        s.write("env.mjs", `console.log(["HARBOR_DATA_DIR", "CLAUDECODE", "GIT_DIR", "TEAM_SHELL_TEST"].map((k) => process.env[k]).join());`);
        const { tail } = await s.run(`${s.node} env.mjs`);
        for (const key of ["HARBOR_DATA_DIR", "CLAUDECODE", "GIT_DIR", "TEAM_SHELL_TEST"]) delete process.env[key];
        assert.equal(tail, ",,,seen");
        assert.equal(await s.shell.name("local"), windows ? "cmd.exe" : "bash");
      });

    if (side === "server") {
      on("a lost connection does not end a check", async (s) => {
        assert.equal(await s.shell.name("server"), "bash");
        s.write("slow.mjs", `import { appendFileSync } from "node:fs"; appendFileSync("runs.txt", "x");
setTimeout(() => { console.log("끝"); process.exit(5); }, 5000);`);
        // The answer to the start is lost: it must not be started twice.
        const { remote } = s.server;
        s.deps.remote = async (...args) => {
          s.deps.remote = remote;
          await remote(...args);
          throw new Error("연결 끊김");
        };
        const running = s.run(`${s.node} slow.mjs`);
        await until(() => existsSync(join(s.project, "runs.txt")));
        s.server.unplug();
        setTimeout(() => (s.server.offline = false), 1500);
        const { code, tail } = await running;
        assert.deepEqual([code, tail], [5, "끝"]);
        assert.equal(readFileSync(join(s.project, "runs.txt"), "utf8"), "x");
        const checks = join(s.home, ".harbor/team/checks");
        assert.deepEqual(existsSync(checks) && (await import("node:fs")).readdirSync(checks), []);
      });
      on("a program's code, output and errors come back from a server", async (s) => {
        const at = s.there(s.project);
        const ran = await onServer(s.deps, "server", at, ["sh", "-c", `cat; echo "잘못 '1'" >&2; exit 7`], { input: "a\n\n'b' \0c\n" });
        assert.deepEqual(ran, { code: 7, out: "a\n\n'b' \0c\n", err: "잘못 '1'\n" });
        const cut = await onServer(s.deps, "server", at, ["sh", "-c", "yes 가나다"], { cut: true, limit: 99 });
        assert.equal(cut.out, "가나다\n".repeat(9) + "가나다");
        assert.equal((await onServer(s.deps, "server", `${at}/없음`, ["pwd"])).code === 0, false);
        s.server.offline = true;
        await assert.rejects(onServer(s.deps, "server", at, ["pwd"]), /연결/);
      });
    }
  });

test("the short name of a team, and text as people read it", () => {
  assert.equal(teamShort("0A1B2C3D-1111-4111-8111-111111111111"), "0a1b2c3d");
  assert.match(teamShort("../../x"), /^[0-9a-f]{8}$/);
  assert.notEqual(teamShort("team one"), teamShort("team two"));
  assert.equal(outputTail("\x1b]0;title\x07a\x1b[2K\x1b[1;31mb\x1b[m\r\n10%\r50%\r100%\r\n\x07끝\n\n"), "ab\n100%\n끝");
  assert.equal(outputTail(`${"x".repeat(100)}\n`.repeat(100)).length, 100 * 39 + 38);
  assert.equal(outputTail("y".repeat(9000)).length, 4000);
  assert.equal(readable(Buffer.concat([Buffer.from("한글\n"), Buffer.from([0xc7, 0xd1, 0xb1, 0xdb])])), "한글\n한글");
  assert.equal(readable(Buffer.alloc(0)), "");
});
