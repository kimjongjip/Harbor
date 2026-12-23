import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  promises,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { after, describe, test, type TestContext } from "node:test";
import type { HostConfig } from "../shared/types.js";
import { fakeServer, hasServerShell, serverPath } from "../test/fake-ssh-server.js";
import { aServer, failure, thisComputer, type Put } from "./team-computer.js";
import { chooseNew, createTeamGit, inWords } from "./team-git.js";
import type { TeamGit, TeamRef } from "./team-ports.js";

const windows = process.platform === "win32";
const root = mkdtempSync(join(realpathSync.native(tmpdir()), "harbor-team-git-"));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

type Files = Record<string, string | Buffer | null>;
/** Writes files; null deletes one. */
function write(folder: string, files: Files) {
  for (const [name, content] of Object.entries(files)) {
    const file = join(folder, name);
    // A path of the fake server leads somewhere else on this computer.
    assert.ok(file.startsWith(root), `${file} is not in the test's folder`);
    if (content === null) rmSync(file);
    else {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, content);
    }
  }
}
/** Goes through all files of a folder. Links are not followed. */
function each(folder: string, seen: (name: string, file: string, link: boolean) => void, skip?: RegExp) {
  const walk = (inside: string) => {
    for (const entry of readdirSync(join(folder, inside), { withFileTypes: true })) {
      const name = inside ? `${inside}/${entry.name}` : entry.name;
      if (skip?.test(name)) continue;
      if (entry.isDirectory()) walk(name);
      else seen(name, join(folder, name), entry.isSymbolicLink());
    }
  };
  walk("");
}
const contents = (folder: string) => {
  const files: Record<string, string> = {};
  each(folder, (name, file) => (files[name] = readFileSync(file, "utf8")), /^\.git$/);
  return files;
};

// Only these settings count, not the user's. Every hook and every signature
// makes Git fail, so a commit of ours that asks for one is noticed.
const hooks = join(root, "hooks");
for (const name of ["pre-commit", "commit-msg", "post-checkout", "pre-merge-commit", "post-merge", "reference-transaction"])
  write(hooks, { [name]: `#!/bin/sh\necho ${name} >> "$(dirname "$0")/ran"\nexit 1\n` });
for (const name of readdirSync(hooks)) chmodSync(join(hooks, name), 0o755);
write(root, {
  gitconfig: `[user]\n\tname = Fixture\n\temail = fixture@example.test\n[init]\n\tdefaultBranch = main
[core]\n\tautocrlf = false\n\thooksPath = ${hooks.replaceAll("\\", "/")}
[commit]\n\tgpgSign = true\n[gpg]\n\tprogram = no-such-program\n[merge]\n\tff = only\n`,
});
process.env.GIT_CONFIG_GLOBAL = join(root, "gitconfig");
process.env.GIT_CONFIG_NOSYSTEM = "1";
process.env.GIT_OPTIONAL_LOCKS = "0";
after(() => assert.ok(!existsSync(join(hooks, "ran")), "a hook ran"));

/** Git as the user or a member runs it, without the traps from above. */
const run = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgSign=false", "-c", "merge.ff=true", ...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  }).trimEnd();
const fails = (cwd: string, ...args: string[]) => assert.throws(() => run(cwd, ...args));

const m1 = { id: "m1", name: "하람" };
const m2 = { id: "m2", name: "마루" };
const OURS = /^\.git\/(objects|worktrees|refs\/heads\/harbor|logs\/refs\/heads\/harbor)$/;
type Side = "local" | "server";

function scene(side: Side, { name = "내 프로젝트", bare = false } = {}) {
  const dir = mkdtempSync(join(root, `${side}-`));
  const project = join(dir, name),
    home = join(dir, "home");
  mkdirSync(project);
  mkdirSync(home);
  if (!bare) run(project, "init", "-q");
  const server = fakeServer(home);
  const host = { id: side, kind: side === "server" ? "ssh" : "local", address: "server.example.test" };
  const deps = {
    data: join(dir, "data"),
    host: (id: string) => (id === side ? (host as HostConfig) : undefined),
    remote: server.remote,
  };
  /** A path as the team's computer writes it, and back. */
  const there = (path: string) => (side === "server" ? serverPath(path) : path);
  const here = (path: string) =>
    side === "server" && windows ? path.replace(/^\/([a-z])\//, (_, d: string) => `${d.toUpperCase()}:/`) : path;
  /** Everything that is the user's: files, index, HEAD, branches, stash. */
  const watched = [project];
  const sight = () => {
    const seen: Record<string, string> = {};
    for (const folder of watched) {
      each(
        folder,
        (name, file, link) => {
          const { mode } = lstatSync(file);
          const content = link ? readlinkSync(file) : createHash("sha1").update(readFileSync(file)).digest("hex");
          seen[`${folder}/${name}`] = `${mode.toString(8)} ${content}`;
        },
        OURS,
      );
      if (existsSync(join(folder, ".git"))) seen[folder] = run(folder, "status", "--porcelain", "--ignored");
    }
    return seen;
  };
  const fresh = () => {
    const made = createTeamGit(deps);
    return new Proxy(made, {
      get: (target, key: keyof TeamGit) => {
        if (key === "apply") return target.apply;
        return async (...args: unknown[]) => {
          const before = sight();
          try {
            return await (target[key] as (...a: unknown[]) => Promise<unknown>)(...args);
          } finally {
            assert.deepEqual(sight(), before, `${key} changed something of the user's`);
          }
        };
      },
    });
  };
  const team: TeamRef = { teamId: "0a1b2c3d-1111-4111-8111-111111111111", hostId: side, cwd: there(project) };
  return {
    dir,
    project,
    home,
    server,
    deps,
    team,
    there,
    here,
    watched,
    sight,
    /** A Harbor that was started again. */
    fresh,
    git: fresh(),
    commit(files: Files, message = "기록") {
      write(project, files);
      run(project, "add", "-A");
      run(project, "commit", "-qm", message);
      return run(project, "rev-parse", "HEAD");
    },
    /** `apply`, and what it changed in the user's folder. */
    async apply(git: TeamGit, which = team) {
      const before = sight();
      const outcome = await git.apply(which);
      const now = sight();
      const changed = [...new Set([...Object.keys(before), ...Object.keys(now)])]
        .filter((name) => before[name] !== now[name] && !watched.includes(name))
        .map((name) => name.slice(project.length + 1));
      return { outcome, changed: changed.sort() };
    },
  };
}
type Scene = ReturnType<typeof scene>;

const suites: Record<Side, [string, (s: Scene, t: TestContext) => Promise<void>][]> = { local: [], server: [] };
type Options = Parameters<typeof scene>[1];
/** On this computer, and where it says so on a server too. */
function on(sides: Side[], name: string, work: (s: Scene, t: TestContext) => Promise<void>, options?: Options) {
  for (const side of sides) suites[side].push([name, (_, t) => work(scene(side, options), t)]);
}
const both: Side[] = ["local", "server"];

on(both, "a team's way: copies of the folder as it is, work put together, taken over, removed", async (s) => {
  const { project, git, team, here, there } = s;
  const head = s.commit({
    "a.txt": "1\n2\n3\n4\n5\n6\n7\n8\n9\n",
    "지울 것.txt": "x\n",
    "옛 이름.txt": "같은 내용\n같은 내용\n",
    "폴더 하나/한글 [이름] #1 $HOME 'x'.txt": "가\n나\n다\n",
    ".gitignore": "비밀/\n",
  });
  write(project, { "감춘 것.txt": "s\n" });
  run(project, "stash", "-u");
  write(project, {
    "a.txt": "1\n2\n3\n4\n5\n6\n7\n8\n9 user\n",
    "지울 것.txt": null,
    "새 폴더/새 파일.txt": "새것\n",
    "비밀/열쇠.txt": "secret\n",
    "staged.txt": "1\n",
  });
  run(project, "add", "staged.txt");
  write(project, { "staged.txt": "1\n2\n" });
  assert.deepEqual(await git.look(team.hostId, team.cwd), {
    repository: windows && s.team.hostId === "local" ? project : there(project),
    inside: "",
    branch: "main",
    head,
    changed: 4,
  });

  const start = await git.prepare(team);
  const shared = here(start.shared);
  assert.equal(start.branch, "harbor/team-0a1b2c3d/shared");
  assert.deepEqual(start.missing, []);
  // What would go out with a push, though the user has never committed it.
  assert.deepEqual(start.uncommitted, ["staged.txt", "새 폴더/새 파일.txt", "a.txt"]);
  const asItIs = {
    ".gitignore": "비밀/\n",
    "a.txt": "1\n2\n3\n4\n5\n6\n7\n8\n9 user\n",
    "staged.txt": "1\n2\n",
    "새 폴더/새 파일.txt": "새것\n",
    "옛 이름.txt": "같은 내용\n같은 내용\n",
    "폴더 하나/한글 [이름] #1 $HOME 'x'.txt": "가\n나\n다\n",
  };
  assert.deepEqual(contents(shared), asItIs);
  assert.equal(run(project, "rev-parse", `${start.base}^`), head);
  assert.equal(run(project, "log", "-1", "--format=%an <%ae>", start.base), "Harbor <team@harbor.invalid>");
  // The same again after a restart.
  const again = s.fresh();
  assert.deepEqual(await again.prepare(team), start);

  const first = await git.copy(team, m1),
    second = await git.copy(team, m2);
  assert.equal(first.branch, "harbor/team-0a1b2c3d/m1");
  assert.deepEqual(contents(here(first.cwd)), asItIs);
  assert.deepEqual(await again.copy(team, m1), first);

  write(here(first.cwd), {
    "a.txt": "1 하람\n2\n3\n4\n5\n6\n7\n8\n9 user\n",
    "옛 이름.txt": null,
    "새 이름.txt": "같은 내용\n같은 내용\n",
    "만든 것/깊이/하나.txt": "m1\n",
    "-n.txt": "-\n",
    "비밀/이것도.txt": "ignored\n",
  });
  const byFirst = [
    { path: "-n.txt", added: 1, removed: 0, state: "new" as const },
    { path: "a.txt", added: 1, removed: 1, state: "changed" as const },
    { path: "만든 것/깊이/하나.txt", added: 1, removed: 0, state: "new" as const },
    { path: "새 이름.txt", added: 2, removed: 0, state: "new" as const },
    { path: "옛 이름.txt", added: 0, removed: 2, state: "gone" as const },
  ];
  assert.deepEqual(await git.inHand(team, m1), byFirst);
  const delivery = await git.deliver(team, m1, "T1 첫 일");
  assert.deepEqual(delivery, { state: "merged", commit: run(project, "rev-parse", start.branch), files: byFirst });
  assert.equal(readFileSync(join(shared, "만든 것/깊이/하나.txt"), "utf8"), "m1\n");
  assert.ok(!existsSync(join(shared, "옛 이름.txt")));

  // The same line: nothing moves until the member has solved it.
  const inWork = { ...asItIs, "a.txt": "1 마루\n2\n3\n4\n5\n6\n7\n8\n9 user\n" };
  write(here(second.cwd), { "a.txt": inWork["a.txt"] });
  assert.deepEqual(await git.deliver(team, m2, "T2"), { state: "conflict", files: [], conflicts: ["a.txt"] });
  assert.deepEqual(contents(here(second.cwd)), inWork);
  assert.equal(run(here(second.cwd), "status", "--porcelain"), "");
  assert.equal(run(project, "rev-parse", start.branch), delivery.commit);
  fails(here(second.cwd), "merge", "-q", start.branch);
  assert.deepEqual(await git.deliver(team, m2, "T2"), { state: "conflict", files: [], conflicts: ["a.txt"] });
  write(here(second.cwd), { "a.txt": "1 하람, 마루\n2\n3\n4\n5\n6\n7\n8\n9 user\n" });
  // Whatever somebody left in the shared copy gives way.
  write(shared, { "a.txt": "junk\n", "빌드.log": "stays\n" });
  assert.equal((await git.deliver(team, m2, "T2 둘째 일")).state, "merged");
  assert.equal(readFileSync(join(shared, "a.txt"), "utf8"), "1 하람, 마루\n2\n3\n4\n5\n6\n7\n8\n9 user\n");
  assert.equal(
    run(project, "log", "--first-parent", "--format=%an %s", `${start.base}..${start.branch}`),
    "Harbor T2 둘째 일\nHarbor T1 첫 일",
  );
  assert.deepEqual(await git.refresh(team, m1), { state: "updated" });
  assert.equal(readFileSync(join(here(first.cwd), "a.txt"), "utf8"), "1 하람, 마루\n2\n3\n4\n5\n6\n7\n8\n9 user\n");

  assert.deepEqual(await git.changes(team), byFirst);
  const difference = await git.difference(team, "a.txt");
  assert.match(difference, /^-1$/m);
  assert.match(difference, /^\+1 하람, 마루$/m);
  assert.doesNotMatch(difference, /하나\.txt/);

  // The user went on meanwhile, in the same file too.
  write(project, { "a.txt": "1\n2\n3\n4\n5 또\n6\n7\n8\n9 user\n", "내 것.txt": "mine\n" });
  const { outcome, changed } = await s.apply(git);
  assert.deepEqual(outcome, { ok: true, files: 5 });
  // Files only: the index, HEAD, the branches and the stash are the same.
  assert.deepEqual(changed, byFirst.map((file) => file.path));
  assert.deepEqual(contents(project), {
    "-n.txt": "-\n",
    ".gitignore": "비밀/\n",
    "a.txt": "1 하람, 마루\n2\n3\n4\n5 또\n6\n7\n8\n9 user\n",
    "staged.txt": "1\n2\n",
    "내 것.txt": "mine\n",
    "만든 것/깊이/하나.txt": "m1\n",
    "비밀/열쇠.txt": "secret\n",
    "새 이름.txt": "같은 내용\n같은 내용\n",
    "새 폴더/새 파일.txt": "새것\n",
    "폴더 하나/한글 [이름] #1 $HOME 'x'.txt": "가\n나\n다\n",
  });

  await git.remove(team);
  assert.equal(run(project, "for-each-ref", "refs/heads/harbor"), "");
  assert.equal(run(project, "worktree", "list", "--porcelain").match(/^worktree /gm)?.length, 1);
  assert.ok(!existsSync(shared));
  assert.ok(!existsSync(join(s.dir, ".harbor-team")));
  assert.equal(run(project, "stash", "list").split("\n").length, 1);
  await assert.rejects(git.changes(team), /사본이 없습니다/);
});

on(["local"], "calling again changes nothing", async (s) => {
  s.commit({ "a.txt": "a\n" });
  const start = await s.git.prepare(s.team);
  assert.equal(start.uncommitted, undefined);
  assert.equal(start.base, run(s.project, "rev-parse", "HEAD"));
  assert.deepEqual(await s.git.prepare(s.team), start);
  const { cwd } = await s.git.copy(s.team, m1);
  assert.deepEqual(await s.git.deliver(s.team, m1, "T"), { state: "nothing", files: [] });
  assert.deepEqual(await s.git.refresh(s.team, m1), { state: "current" });
  await s.git.copy(s.team, m2);
  write(cwd, { "a.txt": "a1\n" });
  assert.equal((await s.git.deliver(s.team, m1, "T1")).state, "merged");
  assert.deepEqual(await s.git.deliver(s.team, m1, "T1"), { state: "nothing", files: [] });
  assert.deepEqual(await s.git.inHand(s.team, m1), []);
  const { cwd: other } = await s.git.copy(s.team, m2);
  write(other, { "a.txt": "a2\n" });
  assert.deepEqual(await s.git.refresh(s.team, m2), { state: "conflict", conflicts: ["a.txt"] });
  assert.deepEqual(contents(other), { "a.txt": "a2\n" });
  assert.deepEqual((await s.apply(s.git)).changed, ["a.txt"]);
  assert.deepEqual(await s.apply(s.git), { outcome: { ok: true, files: 0 }, changed: [] });
  await s.git.remove(s.team);
  await s.git.remove(s.team);
});

on(both, "both versions of a conflict can stay in a copy until its member has written them together", async (s) => {
  s.commit({ "a.txt": "one\ntwo\nthree\n" });
  await s.git.prepare(s.team);
  const first = s.here((await s.git.copy(s.team, m1)).cwd),
    second = s.here((await s.git.copy(s.team, m2)).cwd);
  write(first, { "a.txt": "one\nTWO\nthree\n" });
  write(second, { "a.txt": "one\n2\nthree\n", "b.txt": "b\n" });
  assert.equal((await s.git.deliver(s.team, m1, "T1")).state, "merged");
  const against = { state: "conflict", conflicts: ["a.txt"] };
  assert.deepEqual(await s.git.deliver(s.team, m2, "T2"), { ...against, files: [] });
  assert.equal(contents(second)["a.txt"], "one\n2\nthree\n");
  assert.deepEqual(await s.git.refresh(s.team, m2, true), against);
  assert.match(contents(second)["a.txt"], /^one\n<<<<<<< [^\n]*\n2\n=======\nTWO\n>>>>>>> [^\n]*\nthree\n$/);
  // Until the marks are gone nothing of it is handed in, and nothing changes.
  const marked = contents(second);
  assert.deepEqual(await s.git.deliver(s.team, m2, "T2"), { ...against, files: [] });
  assert.deepEqual(await s.git.refresh(s.team, m2, true), against);
  assert.deepEqual(contents(second), marked);
  write(second, { "a.txt": "one\nTWO, or 2\nthree\n" });
  const { state, files } = await s.git.deliver(s.team, m2, "T2");
  assert.deepEqual([state, files.map((f) => f.path).sort()], ["merged", ["a.txt", "b.txt"]]);
  assert.deepEqual((await s.apply(s.git)).changed.sort(), ["a.txt", "b.txt"]);
  assert.equal(contents(s.project)["a.txt"], "one\nTWO, or 2\nthree\n");
});

on(["local"], "members who hand in at the same time come one after the other", async (s) => {
  s.commit({ "a.txt": "a\n" });
  await s.git.prepare(s.team);
  const members = Array.from({ length: 5 }, (_, i) => ({ id: `m${i}`, name: `팀원 ${i}` }));
  const copies = await Promise.all(members.map((m) => s.git.copy(s.team, m)));
  copies.forEach(({ cwd }, i) => write(cwd, { [`${i}.txt`]: `${i}\n` }));
  const all = await Promise.all(members.map((m, i) => s.git.deliver(s.team, m, `T${i}`)));
  assert.deepEqual(all.map((d) => d.files.map((f) => f.path)), members.map((_, i) => [`${i}.txt`]));
  assert.deepEqual((await s.git.changes(s.team)).map((c) => c.path), members.map((_, i) => `${i}.txt`));
});

on(["local"], "what members do with Git in their copies does not get lost", async (s) => {
  s.commit({ "a.txt": "a\n", "b.txt": "b\n" });
  const { base } = await s.git.prepare(s.team);
  const { cwd, branch } = await s.git.copy(s.team, m1);
  const paths = async () => (await s.git.deliver(s.team, m1, "T")).files.map((file) => file.path);
  // Own commits, a new branch, and more that is not committed.
  write(cwd, { "a.txt": "a1\n" });
  run(cwd, "commit", "-qam", "mine");
  run(cwd, "switch", "-qc", "fix/one");
  write(cwd, { "c.txt": "c\n" });
  assert.deepEqual(await paths(), ["a.txt", "c.txt"]);
  assert.equal(run(cwd, "branch", "--show-current"), branch);
  // Work on a branch of the user's gets in without moving that branch.
  run(s.project, "branch", "develop");
  run(cwd, "switch", "-q", "develop");
  write(cwd, { "on develop.txt": "d\n" });
  assert.deepEqual(await paths(), ["on develop.txt"]);
  assert.equal(run(s.project, "rev-parse", "develop"), run(s.project, "rev-parse", "main"));
  // Looking at an old state and forgetting to come back.
  write(cwd, { "d.txt": "d\n" });
  run(cwd, "add", ".");
  run(cwd, "commit", "-qm", "d");
  run(cwd, "checkout", "-q", "--detach", base);
  write(cwd, { "e.txt": "e\n" });
  assert.deepEqual(await paths(), ["d.txt", "e.txt"]);
  // A merge that is solved and staged but not committed.
  const other = await s.git.copy(s.team, m2);
  write(other.cwd, { "b.txt": "b2\n" });
  assert.equal((await s.git.deliver(s.team, m2, "T")).state, "merged");
  write(cwd, { "b.txt": "b1\n" });
  run(cwd, "commit", "-qam", "b1");
  fails(cwd, "merge", "-q", "harbor/team-0a1b2c3d/shared");
  write(cwd, { "b.txt": "b1 b2\n" });
  run(cwd, "add", "b.txt");
  assert.deepEqual(await paths(), ["b.txt"]);
  assert.equal(run(cwd, "status", "--porcelain"), "");
  // Half a rebase is nothing to hand in.
  write(cwd, { "b.txt": "b3\n" });
  run(cwd, "commit", "-qam", "b3");
  fails(cwd, "rebase", "-q", base);
  await assert.rejects(s.git.deliver(s.team, m1, "T"), /rebase가 끝나지 않았습니다/);
});

on(["local"], "looking at what a member has in hand leaves nothing behind", async (s) => {
  s.commit({ "a.txt": "a\n" });
  await s.git.prepare(s.team);
  const { cwd } = await s.git.copy(s.team, m1);
  write(cwd, { "a.txt": "b\n", "new.txt": "n\n" });
  run(cwd, "add", "new.txt");
  const stored = () => [run(s.project, "count-objects"), readFileSync(join(s.project, ".git/worktrees/m1/index")).toString("hex")];
  const before = stored();
  assert.deepEqual((await s.git.inHand(s.team, m1)).map((c) => [c.path, c.state]), [
    ["a.txt", "changed"],
    ["new.txt", "new"],
  ]);
  assert.deepEqual(stored(), before);
  assert.deepEqual(readdirSync(join(s.deps.data, "team-work/0a1b2c3d")).sort(), ["m1", "shared", "team.json"]);
  assert.deepEqual(await s.git.inHand(s.team, m2), []);
});

on(["local"], "differences: binary, long, and in the old code page", async (s) => {
  // "한글" in CP949.
  const old = Buffer.from([0xc7, 0xd1, 0xb1, 0xdb, 0x0a]);
  s.commit({ "그림.bin": Buffer.from([0, 1, 2]), "긴 것.txt": "x\n", "옛 글.txt": "x\n", "gone.txt": "1\n" });
  await s.git.prepare(s.team);
  const { cwd } = await s.git.copy(s.team, m1);
  const long = Array.from({ length: 40000 }, (_, i) => `줄 ${i}\n`).join("");
  write(cwd, { "그림.bin": Buffer.from([0, 3]), "긴 것.txt": long, "옛 글.txt": old, "gone.txt": null });
  await s.git.deliver(s.team, m1, "T");
  assert.deepEqual((await s.git.changes(s.team)).find((c) => c.path === "그림.bin"), {
    path: "그림.bin",
    added: 0,
    removed: 0,
    state: "changed",
  });
  assert.equal(await s.git.difference(s.team, "그림.bin"), "이진 파일입니다");
  assert.match(await s.git.difference(s.team, "옛 글.txt"), /^\+한글$/m);
  assert.match(await s.git.difference(s.team, "gone.txt"), /^-1$/m);
  assert.equal(await s.git.difference(s.team, "*"), "");
  const cut = await s.git.difference(s.team, "긴 것.txt");
  assert.ok(Buffer.byteLength(cut) < 201 * 1024 && cut.length > 90000);
  assert.match(cut, /\+줄 \d+\n… 여기까지만 보입니다/);
});

on(["local"], "taking over: a conflict writes nothing, and the rest is not lost", async (s) => {
  s.commit({ "a.txt": "1\n2\n3\n", "b.txt": "b\n", "c.txt": "c\n" });
  await s.git.prepare(s.team);
  const { cwd } = await s.git.copy(s.team, m1);
  write(cwd, { "a.txt": "1\n2 team\n3\n", "b.txt": null, "new.txt": "n\n", "deep/er/x.txt": "x\n" });
  await s.git.deliver(s.team, m1, "T1");
  write(s.project, { "a.txt": "1\n2 user\n3\n" });
  assert.deepEqual(await s.apply(s.git), { outcome: { ok: false, files: 0, conflicts: ["a.txt"] }, changed: [] });
  write(s.project, { "a.txt": "1\n2\n3\n", "b.txt": "b user\n" });
  assert.deepEqual(await s.apply(s.git), { outcome: { ok: false, files: 0, conflicts: ["b.txt"] }, changed: [] });
  // Files Git does not know, ignored ones too, stand in the way.
  write(s.project, { "b.txt": "b\n", "new.txt": "mine\n", ".git/info/exclude": "deep\n", deep: "a file\n" });
  assert.deepEqual(await s.apply(s.git), {
    outcome: { ok: false, files: 0, conflicts: ["new.txt"] },
    changed: [],
  });
  rmSync(join(s.project, "new.txt"));
  assert.deepEqual(await s.apply(s.git), {
    outcome: { ok: false, files: 0, conflicts: ["deep/er/x.txt"] },
    changed: [],
  });
  rmSync(join(s.project, "deep"));
  assert.deepEqual((await s.apply(s.git)).changed, ["a.txt", "b.txt", "deep/er/x.txt", "new.txt"]);

  // The user goes on from there, and so does the team, on the same line.
  write(s.project, { "a.txt": "1\n2 team, user\n3\n" });
  write(cwd, { "c.txt": "c team\n" });
  await s.git.deliver(s.team, m1, "T2");
  if (windows || process.getuid?.()) {
    chmodSync(join(s.project, "c.txt"), 0o444);
    assert.deepEqual(await s.apply(s.git), { outcome: { ok: false, files: 0, held: ["c.txt"] }, changed: [] });
    chmodSync(join(s.project, "c.txt"), 0o666);
  }
  assert.deepEqual((await s.apply(s.fresh())).changed, ["c.txt"]);
  assert.equal(readFileSync(join(s.project, "a.txt"), "utf8"), "1\n2 team, user\n3\n");
});

on(both, "taking over: a file that only the folder has stays, though the team removed it", async (s) => {
  s.commit({ "app.js": "1\n", "old.js": "x\n" });
  write(s.project, { ".env": "KEY=1\n", "data/표.csv": "1,2\n", "notes.txt": "n\n" });
  await s.git.prepare(s.team);
  const cwd = s.here((await s.git.copy(s.team, m1)).cwd);
  write(cwd, { ".env": null, "data/표.csv": null, "old.js": null, ".gitignore": ".env\ndata/\n" });
  // For Windows another spelling is the same file.
  const spelled = windows && s.team.hostId === "local";
  if (spelled) run(cwd, "mv", "notes.txt", "Notes.txt");
  await s.git.deliver(s.team, m1, "T");
  assert.deepEqual(await s.apply(s.git), {
    outcome: { ok: true, files: spelled ? 4 : 2, kept: [".env", "data/표.csv"] },
    changed: [".gitignore", ...(spelled ? ["Notes.txt", "notes.txt"] : []), "old.js"],
  });
});

on(["local"], "taking over again brings what is new, not what the user has undone", async (s) => {
  s.commit({ "search.js": "1\n2\n3\n", "config.js": "timeout = 10\n", "old.js": "x\n", "lib/a.js": "a\n" });
  await s.git.prepare(s.team);
  const { cwd } = await s.git.copy(s.team, m1);
  write(cwd, { "search.js": "1\n2 fast\n3\n", "config.js": "timeout = 99\n", "old.js": null, "extra.js": "e\n" });
  await s.git.deliver(s.team, m1, "T1");
  assert.equal((await s.git.apply(s.team)).files, 4);
  run(s.project, "checkout", "-q", ".");
  rmSync(join(s.project, "extra.js"));
  write(cwd, { "later.js": "l\n" });
  await s.git.deliver(s.team, m1, "T2");
  assert.deepEqual(await s.apply(s.git), { outcome: { ok: true, files: 1 }, changed: ["later.js"] });
  // The team goes on with one of them: that comes whole, the others stay undone.
  write(cwd, { "search.js": "1\n2 faster\n3\n" });
  await s.git.deliver(s.team, m1, "T3");
  assert.deepEqual(await s.apply(s.git), { outcome: { ok: true, files: 1 }, changed: ["search.js"] });
  assert.equal(readFileSync(join(s.project, "search.js"), "utf8"), "1\n2 faster\n3\n");
  // A folder that the user has renamed is no reason to refuse a new file in it.
  renameSync(join(s.project, "lib"), join(s.project, "source"));
  write(cwd, { "lib/b.js": "b\n" });
  await s.git.deliver(s.team, m1, "T4");
  assert.deepEqual(await s.apply(s.git), { outcome: { ok: true, files: 1 }, changed: ["lib/b.js"] });
  // With nothing new it means all of it, once more.
  const again = { outcome: { ok: true, files: 3 }, changed: ["config.js", "extra.js", "old.js"] };
  assert.deepEqual(await s.apply(s.git), again);
  assert.deepEqual(await s.apply(s.git), { outcome: { ok: true, files: 0 }, changed: [] });
});

on(["local"], "taking over after a merge with Git, and when the user goes on with the team's lines", async (s) => {
  s.commit({ "a.txt": "1\n2\n3\n" });
  await s.git.prepare(s.team);
  const { cwd } = await s.git.copy(s.team, m1);
  write(cwd, { "a.txt": "1\n2 team\n3\n", "new.txt": "n\n" });
  await s.git.deliver(s.team, m1, "T1");
  s.commit({ "a.txt": "1\n2 user\n3\n" });
  assert.deepEqual((await s.git.apply(s.team)).conflicts, ["a.txt"]);
  // What the page advises then.
  fails(s.project, "merge", "-q", "harbor/team-0a1b2c3d/shared");
  s.commit({ "a.txt": "1\n2 both\n3\n" });
  assert.deepEqual(await s.apply(s.git), { outcome: { ok: true, files: 0 }, changed: [] });
  write(s.project, { "a.txt": "1\n2 later\n3\n" });
  write(cwd, { "later.txt": "l\n" });
  await s.git.deliver(s.team, m1, "T2");
  assert.deepEqual(await s.apply(s.git), { outcome: { ok: true, files: 1 }, changed: ["later.txt"] });
  assert.deepEqual(await s.apply(s.git), { outcome: { ok: true, files: 0 }, changed: [] });
});

on(["local"], "taking over: a linked folder stays, and nothing new goes through it", async (s, t) => {
  if (!windows) return t.skip("elsewhere Git keeps the link itself");
  const store = join(s.dir, "자료");
  write(store, { "old.csv": "1\n", "2024/old.csv": "2\n" });
  symlinkSync(store, join(s.project, "data"), "junction");
  s.commit({ "a.txt": "a\n" });
  await s.git.prepare(s.team);
  const { cwd } = await s.git.copy(s.team, m1);
  write(cwd, { "data/old.csv": null, "data/2024/old.csv": null, "a.txt": "a2\n" });
  await s.git.deliver(s.team, m1, "T1");
  assert.deepEqual(await s.git.apply(s.team), { ok: true, files: 3 });
  assert.deepEqual(readdirSync(store), []);
  assert.ok(lstatSync(join(s.project, "data")).isSymbolicLink());
  write(cwd, { "data/2025/new.csv": "3\n", "a.txt": "a3\n" });
  await s.git.deliver(s.team, m1, "T2");
  mkdirSync(join(store, "2025"));
  assert.deepEqual(await s.apply(s.git), { outcome: { ok: false, files: 0, held: ["data/2025/new.csv"] }, changed: [] });
});

on(["local"], "taking over that was cut off in the middle is finished by the next Harbor", async (s, t) => {
  const many = (name: (i: number) => string, content: string | null) =>
    Object.fromEntries(Array.from({ length: 12 }, (_, i) => [name(i), content]));
  const old = many((i) => `old ${i}/x.txt`, "x\n"),
    text = many((i) => `text/${i}.txt`, "1\n2\n3\n4\n5\n"),
    team = many((i) => `text/${i}.txt`, "1 team\n2\n3\n4\n5\n"),
    fresh = many((i) => `new ${i}/n.txt`, "new\n");
  s.commit({ ...old, ...text, "name.txt": "1\n2\n3\n4\n5\n" } as Files);
  await s.git.prepare(s.team);
  const { cwd } = await s.git.copy(s.team, m1);
  write(cwd, { ...many((i) => `old ${i}/x.txt`, null), ...team, ...fresh });
  write(cwd, { "name.txt": null, "other name.txt": "1\n2\n3\n4\n5 team\n" });
  await s.git.deliver(s.team, m1, "T");
  // From some new files on nothing goes on any more, as when Harbor is ended.
  const { mkdir } = promises;
  await new Promise<void>((ended) => {
    let stuck = 0;
    t.mock.method(promises, "mkdir", (...args: Parameters<typeof mkdir>) => {
      if (!/new [4-9]$/.test(String(args[0]))) return mkdir(...args);
      if (++stuck === 4) ended();
      return new Promise(() => {});
    });
    void s.git.apply(s.team);
  });
  t.mock.restoreAll();
  assert.ok(!existsSync(join(s.project, "old 3")) && existsSync(join(s.project, "new 1/n.txt")));
  // Two files are written by half, and the user goes on with another one, which
  // has the team's change by now.
  write(s.project, { "text/4.txt": "1 te3\n4\n5\n", "new 1/n.txt": "ne" });
  write(s.project, { "text/5.txt": "1 team\n2\n3\n4\n5 user\n" });
  assert.deepEqual(await s.fresh().apply(s.team), { ok: true, files: 37 });
  assert.deepEqual(contents(s.project), {
    ...team,
    ...fresh,
    "text/5.txt": "1 team\n2\n3\n4\n5 user\n",
    "other name.txt": "1\n2\n3\n4\n5 team\n",
  });
  assert.deepEqual(readdirSync(join(s.deps.data, "team-work/0a1b2c3d")).sort(), ["m1", "shared", "team.json"]);
});

on(["local"], "taking over: files become folders, folders files, and empty folders go", async (s) => {
  s.commit({ one: "file\n", "two/x.txt": "x\n", "three/four/x.txt": "x\n", "five/x.txt": "x\n", ".gitignore": "*.log\n" });
  write(s.project, { "five/keep.log": "log\n" });
  await s.git.prepare(s.team);
  const { cwd } = await s.git.copy(s.team, m1);
  write(cwd, { one: null, "two/x.txt": null, "three/four/x.txt": null, "five/x.txt": null });
  rmSync(join(cwd, "two"), { recursive: true });
  write(cwd, { "one/x.txt": "x\n", two: "file\n" });
  await s.git.deliver(s.team, m1, "T");
  assert.equal((await s.apply(s.git)).outcome.ok, true);
  assert.deepEqual(contents(s.project), {
    ".gitignore": "*.log\n",
    "five/keep.log": "log\n",
    "one/x.txt": "x\n",
    two: "file\n",
  });
  assert.ok(!existsSync(join(s.project, "three")));
});

on(["local"], "the user who goes on working while the files are taken over", async (s) => {
  // A filter that changes the user's file at the worst moment.
  const script = join(s.dir, "filter.sh"),
    armed = join(s.dir, "armed");
  const slashes = (path: string) => path.replaceAll("\\", "/");
  write(s.dir, {
    "filter.sh": `if [ -e "${slashes(armed)}" ]; then
  [ "$(cat "${slashes(armed)}")" = always ] || rm "${slashes(armed)}"
  echo later >> "${slashes(join(s.project, "a.txt"))}"
fi
cat\n`,
  });
  s.commit({ "a.txt": "a\n", "x.slow": "x\n", ".gitattributes": "*.slow filter=slow\n" });
  run(s.project, "config", "filter.slow.smudge", `sh "${slashes(script)}"`);
  await s.git.prepare(s.team);
  const { cwd } = await s.git.copy(s.team, m1);
  write(cwd, { "x.slow": "x2\n" });
  await s.git.deliver(s.team, m1, "T");
  writeFileSync(armed, "always");
  await assert.rejects(s.git.apply(s.team), /계속 바뀌고 있어/);
  assert.equal(readFileSync(join(s.project, "x.slow"), "utf8"), "x\n");
  const before = readFileSync(join(s.project, "a.txt"), "utf8");
  writeFileSync(armed, "once");
  assert.deepEqual(await s.git.apply(s.team), { ok: true, files: 1 });
  assert.equal(readFileSync(join(s.project, "a.txt"), "utf8"), `${before}later\n`);
  assert.equal(readFileSync(join(s.project, "x.slow"), "utf8"), "x2\n");
});

on(both, "a folder below the repository", async (s) => {
  const { git, here } = s;
  s.commit({ "packages/나/a.txt": "a\n", "packages/b/b.txt": "b\n", ".gitignore": "node_modules/\n" });
  write(s.project, { "packages/나/new.txt": "n\n", "packages/b/other.txt": "o\n", "packages/b/b.txt": "b2\n" });
  run(s.project, "add", "packages/나/new.txt");
  const team = { ...s.team, cwd: s.there(join(s.project, "packages/나")) };
  const seen = await git.look(team.hostId, team.cwd);
  assert.equal(seen?.inside, "packages/나");
  assert.equal(seen?.changed, 2);
  const start = await git.prepare(team);
  assert.ok(here(start.shared).replaceAll("\\", "/").endsWith("/0a1b2c3d/shared/packages/나"));
  assert.deepEqual(start.missing, ["packages/b/other.txt (고른 폴더 밖의 새 파일)"]);
  assert.deepEqual(start.uncommitted, ["packages/나/new.txt", "packages/b/b.txt"]);
  assert.deepEqual(contents(here(start.shared)), { "a.txt": "a\n", "new.txt": "n\n" });
  const { cwd } = await git.copy(team, m1);
  assert.equal(readFileSync(join(here(cwd), "../b/b.txt"), "utf8"), "b2\n");
  // All files of the chosen folder go, the folder itself stays.
  write(here(cwd), { "a.txt": null, "new.txt": null, "../b/b.txt": "b3\n" });
  await git.deliver(team, m1, "T");
  assert.deepEqual((await s.apply(git, team)).changed, ["packages/b/b.txt", "packages/나/a.txt", "packages/나/new.txt"]);
  assert.deepEqual(readdirSync(join(s.project, "packages/나")), []);
  await git.remove(team);
});

on(["local"], "repositories that are not plain", async (s) => {
  const { git, team } = s;
  // Without a commit.
  write(s.project, { "a.txt": "a\n" });
  assert.deepEqual(await git.look("local", team.cwd), {
    repository: s.project,
    inside: "",
    branch: "main",
    head: "",
    changed: 1,
  });
  assert.deepEqual((await git.prepare(team)).uncommitted, ["a.txt"]);
  const { cwd } = await git.copy(team, m1);
  write(cwd, { "a.txt": "a2\n" });
  await git.deliver(team, m1, "T");
  assert.deepEqual((await s.apply(git)).changed, ["a.txt"]);
  await git.remove(team);

  // Another repository inside, a submodule, a detached HEAD.
  s.commit({ "a.txt": "a\n" });
  const inner = join(s.dir, "안쪽");
  mkdirSync(inner);
  run(inner, "init", "-q");
  write(inner, { "i.txt": "i\n" });
  run(inner, "add", ".");
  run(inner, "commit", "-qm", "inner");
  const url = pathToFileURL(inner).href;
  run(s.project, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", url, "lib/모듈");
  run(s.project, "commit", "-qm", "module");
  run(s.project, "-c", "protocol.file.allow=always", "clone", "-q", inner, "곁다리");
  run(s.project, "checkout", "-q", "--detach");
  assert.equal((await git.look("local", team.cwd))?.branch, undefined);
  const start = await git.prepare(team);
  assert.deepEqual(start.missing, ["곁다리/ (다른 Git 저장소)", "lib/모듈/ (다른 Git 저장소)"]);
  const copy = await git.copy(team, m1);
  write(copy.cwd, { "a.txt": "a3\n" });
  await git.deliver(team, m1, "T");
  assert.deepEqual((await s.apply(git)).changed, ["a.txt"]);

  // The member clones one and commits it, and takes the module to a newer state:
  // the others would only get the names. Its own work goes along, each time.
  run(copy.cwd, "-c", "protocol.file.allow=always", "clone", "-q", url, "ref");
  run(copy.cwd, "-c", "protocol.file.allow=always", "submodule", "--quiet", "update", "--init");
  run(join(copy.cwd, "lib/모듈"), "commit", "-q", "--allow-empty", "-m", "newer");
  write(copy.cwd, { "a.txt": "a4\n" });
  run(copy.cwd, "add", "a.txt", "ref");
  run(copy.cwd, "commit", "-qm", "mine");
  const { state, files, left } = await git.deliver(team, m1, "T2");
  assert.deepEqual([state, files.map((f) => f.path)], ["merged", ["a.txt"]]);
  assert.deepEqual(left?.sort((a, b) => a.path.localeCompare(b.path)), [
    { path: "lib/모듈", why: "repository" },
    { path: "ref", why: "repository" },
  ]);
  assert.deepEqual(await git.deliver(team, m1, "T2"), { state: "nothing", files: [] });
  assert.deepEqual(await git.inHand(team, m1), []);
  assert.deepEqual(await s.apply(git), { outcome: { ok: true, files: 1 }, changed: ["a.txt"] });
  // Without the module the project's own folder of it stays.
  run(copy.cwd, "rm", "-qf", "lib/모듈");
  await git.deliver(team, m1, "T3");
  assert.deepEqual(await s.apply(git), { outcome: { ok: true, files: 1, skipped: ["lib/모듈"] }, changed: [".gitmodules"] });
  assert.ok(existsSync(join(s.project, "lib/모듈/i.txt")));
  await git.remove(team);
});

on(["local"], "a user in the middle of a merge", async (s) => {
  s.commit({ "a.txt": "1\n", "b.txt": "b\n" });
  run(s.project, "switch", "-qc", "side");
  s.commit({ "a.txt": "side\n" });
  run(s.project, "switch", "-q", "main");
  s.commit({ "a.txt": "main\n" });
  fails(s.project, "merge", "-q", "side");
  const { shared } = await s.git.prepare(s.team);
  assert.match(readFileSync(join(shared, "a.txt"), "utf8"), /^<<<<<<< HEAD\nmain\n=======\nside\n>>>>>>> side\n$/);
  const { cwd } = await s.git.copy(s.team, m1);
  write(cwd, { "b.txt": "b2\n" });
  assert.equal((await s.git.deliver(s.team, m1, "T")).state, "merged");
  assert.deepEqual((await s.apply(s.git)).changed, ["b.txt"]);
  assert.equal(run(s.project, "status", "--porcelain"), "UU a.txt\n M b.txt");
});

on(["local"], "a folder that is a worktree itself, and a sparse one", async (s) => {
  s.commit({ "a/a.txt": "a\n", "b/b.txt": "b\n", "c.txt": "c\n" });
  const side = join(s.dir, "곁");
  run(s.project, "worktree", "add", "-q", "-b", "side", side);
  s.watched.push(side);
  run(side, "sparse-checkout", "set", "--cone", "a");
  write(side, { "a/a.txt": "a side\n" });
  const team = { ...s.team, cwd: side };
  assert.deepEqual((({ repository, branch, changed }) => [repository, branch, changed])((await s.git.look("local", side))!), [
    side,
    "side",
    1,
  ]);
  await s.git.prepare(team);
  const { cwd } = await s.git.copy(team, m1);
  write(cwd, { "a/a.txt": "a team\n", "a/new.txt": "n\n" });
  await s.git.deliver(team, m1, "T");
  assert.deepEqual((await s.git.changes(team)).map((c) => c.path), ["a/a.txt", "a/new.txt"]);
  const { ok } = await s.git.apply(team);
  assert.equal(ok, true);
  assert.deepEqual(contents(side), { "a/a.txt": "a team\n", "a/new.txt": "n\n", "c.txt": "c\n" });
  assert.equal(run(side, "status", "--porcelain"), " M a/a.txt\n?? a/new.txt");
  // The branches are in the repository, also when the folder is deleted.
  rmSync(side, { recursive: true });
  s.watched.pop();
  assert.deepEqual(await s.git.remove(team), []);
  assert.equal(run(s.project, "for-each-ref", "refs/heads/harbor"), "");
  assert.equal(run(s.project, "worktree", "list", "--porcelain").match(/^worktree /gm)?.length, 2);
});

on(both, "folders that are no Git project", async (s) => {
  const { git, team, there } = s;
  assert.equal(await git.look(team.hostId, team.cwd), undefined);
  await assert.rejects(git.prepare(team), /Git 프로젝트가 아니/);
  assert.equal(await git.look(team.hostId, there(join(s.dir, "없는 폴더"))), undefined);
  // A home folder kept in Git ignores what is not a setting.
  run(s.project, "init", "-q");
  write(s.project, { ".gitignore": "*\n", "work/x.txt": "x\n" });
  assert.equal(await git.look(team.hostId, there(join(s.project, "work"))), undefined);
  assert.equal(await git.look(team.hostId, there(join(s.project, ".git"))), undefined);
  await git.remove(team);
  await assert.rejects(git.look("nobody", team.cwd), /서버를 찾을 수 없습니다/);
  await git.remove({ ...team, hostId: "nobody" });
}, { bare: true });

on(["local"], "new files that are too big stay out and are named", async (s) => {
  s.commit({ "a.txt": "a\n" });
  write(s.project, { "모델/큰 것.bin": "", "모델/작은 것.txt": "s\n", "node_modules/x/i.js": "x\n", "p/__pycache__/x.pyc": "x\n" });
  truncateSync(join(s.project, "모델/큰 것.bin"), 21 * 1024 * 1024);
  const { shared, missing } = await s.git.prepare(s.team);
  assert.deepEqual(missing, ["node_modules/", "모델/큰 것.bin"]);
  assert.deepEqual(contents(shared), { "a.txt": "a\n", "모델/작은 것.txt": "s\n" });
  // The team makes the same file: the user's stays.
  const { cwd } = await s.git.copy(s.team, m1);
  write(cwd, { "모델/큰 것.bin": "small\n" });
  assert.equal((await s.git.deliver(s.team, m1, "T")).left, undefined);
  assert.deepEqual((await s.git.apply(s.team)).conflicts, ["모델/큰 것.bin"]);
  assert.equal(lstatSync(join(s.project, "모델/큰 것.bin")).size, 21 * 1024 * 1024);

  // A member's own is named once, and again when it has changed.
  const left = [{ path: "결과.bin", why: "big" }];
  write(cwd, { "결과.bin": "", "node_modules/x.js": "x\n", "a.txt": "a2\n" });
  truncateSync(join(cwd, "결과.bin"), 21 * 1024 * 1024);
  const { state, files, ...rest } = await s.git.deliver(s.team, m1, "T2");
  assert.deepEqual([state, files.map((f) => f.path), rest.left], ["merged", ["a.txt"], left]);
  assert.deepEqual(await s.fresh().deliver(s.team, m1, "T3"), { state: "nothing", files: [] });
  truncateSync(join(cwd, "결과.bin"), 22 * 1024 * 1024);
  assert.deepEqual(await s.git.deliver(s.team, m1, "T4"), { state: "nothing", files: [], left });
});

on(both, "removing takes only what belongs to the team", async (s) => {
  const { git, team, here } = s;
  s.commit({ "a.txt": "a\n" });
  const other = { ...team, teamId: "ffffffff-2222-4222-8222-222222222222" };
  await git.prepare(other);
  const start = await git.prepare(team);
  const { cwd } = await git.copy(team, m1);
  const mine = join(s.dir, "내 사본");
  run(s.project, "worktree", "add", "-q", "-b", "harbor/mine", mine);
  // A member linked the user's folder into its copy.
  symlinkSync(s.project, join(here(cwd), "연결"), "junction");
  // The user looks at the team's branch in the own folder.
  run(s.project, "switch", "-q", "--ignore-other-worktrees", start.branch);
  await git.remove(team);
  assert.ok(!existsSync(here(cwd)) && !existsSync(here(start.shared)));
  assert.equal(readFileSync(join(s.project, "a.txt"), "utf8"), "a\n");
  assert.equal(
    run(s.project, "for-each-ref", "--format=%(refname:short)", "refs/heads"),
    ["harbor/mine", start.branch, "harbor/team-ffffffff/shared", "main"].sort().join("\n"),
  );
  assert.deepEqual(await git.changes(other), []);
  await git.remove(other);
  assert.equal(run(s.project, "worktree", "list", "--porcelain").match(/^worktree /gm)?.length, 2);
});

on(["local"], "removing while a program still works in a copy", async (s, t) => {
  if (!windows) return t.skip("only Windows keeps such a folder");
  s.commit({ "deep/er/a.txt": "a\n" });
  await s.git.prepare(s.team);
  const { cwd } = await s.git.copy(s.team, m1);
  const program = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    cwd: join(cwd, "deep/er"),
    windowsHide: true,
    stdio: "ignore",
  });
  await once(program, "spawn");
  const began = Date.now();
  await assert.rejects(s.git.remove(s.team), /아직 쓰는 프로그램이 있어 다 지우지 못했습니다/);
  assert.ok(Date.now() - began < 20000);
  program.kill();
  await once(program, "exit");
  await s.git.remove(s.team);
  assert.deepEqual(readdirSync(join(s.deps.data, "team-work")), []);
  assert.equal(run(s.project, "for-each-ref", "refs/heads/harbor"), "");
});

on(["local"], "removing when the project is gone, and starting again after a crash", async (s) => {
  s.commit({ "a.txt": "a\n" });
  // A start that was cut off: the folder and the branch, but no record.
  run(s.project, "worktree", "add", "-q", "-b", "harbor/team-0a1b2c3d/shared", join(s.deps.data, "team-work/0a1b2c3d/shared"));
  write(s.project, { "a.txt": "a later\n" });
  const { shared } = await s.git.prepare(s.team);
  assert.deepEqual(contents(shared), { "a.txt": "a later\n" });
  // Somebody deletes a copy: what was committed there is still on its branch.
  const { cwd } = await s.git.copy(s.team, m1);
  write(cwd, { "b.txt": "b\n" });
  run(cwd, "add", ".");
  run(cwd, "commit", "-qm", "b");
  rmSync(cwd, { recursive: true });
  assert.deepEqual((await s.git.deliver(s.team, m1, "T")).files.map((f) => f.path), ["b.txt"]);
  const away = `${s.project} (옮김)`;
  renameSync(s.project, away);
  mkdirSync(s.project);
  await s.git.remove(s.team);
  assert.ok(!existsSync(shared));
  assert.deepEqual(readdirSync(s.project), []);
  assert.equal(run(away, "for-each-ref", "refs/heads/harbor"), "");
  // Of a repository that is deleted nothing is left to name.
  rmSync(s.project, { recursive: true });
  renameSync(away, s.project);
  await s.git.prepare(s.team);
  rmSync(s.project, { recursive: true });
  s.watched.pop();
  assert.deepEqual(await s.git.remove(s.team), []);
});

on(both, "removing when the project has another name, or its drive is not there", async (s) => {
  // It is looked for around its old place, where the other tests have theirs.
  const id = randomUUID();
  const team = { ...s.team, teamId: id };
  s.commit({ "a.txt": "a\n" });
  await s.git.prepare(team);
  await s.git.copy(team, m1);
  s.watched.pop();
  const renamed = join(s.dir, "새 이름");
  renameSync(s.project, renamed);
  assert.deepEqual(await s.git.remove(team), []);
  assert.equal(run(renamed, "for-each-ref", "refs/heads/harbor"), "");
  assert.equal(run(renamed, "worktree", "list", "--porcelain").match(/^worktree /gm)?.length, 1);

  renameSync(renamed, s.project);
  const room = dirname(s.here((await s.git.prepare(team)).shared));
  await s.git.copy(team, m1);
  const record = JSON.parse(readFileSync(join(room, "team.json"), "utf8"));
  write(room, { "team.json": JSON.stringify({ ...record, drive: "another" }) });
  mkdirSync(join(s.dir, "뽑은 드라이브"));
  renameSync(s.project, join(s.dir, "뽑은 드라이브/프로젝트"));
  const left = ["shared", "m1"].map((name) => `harbor/team-${id.slice(0, 8)}/${name}`);
  assert.deepEqual(await s.fresh().remove(team), left);
  assert.ok(!existsSync(room));
});

on(["local"], "a start that fails leaves nothing behind", async (s) => {
  s.commit({ "a.txt": "a\n", "x.slow": "x\n", ".gitattributes": "*.slow filter=slow\n" });
  run(s.project, "config", "filter.slow.smudge", "no-such-program");
  run(s.project, "config", "filter.slow.clean", "cat");
  run(s.project, "config", "filter.slow.required", "true");
  await assert.rejects(s.git.prepare(s.team), /사본을 만들지 못했습니다/);
  assert.deepEqual(readdirSync(join(s.deps.data, "team-work")), []);
  assert.equal(run(s.project, "for-each-ref", "refs/heads/harbor"), "");
  run(s.project, "config", "filter.slow.smudge", "cat");
  assert.deepEqual((await s.git.prepare(s.team)).missing, []);
});

on(["local"], "a lock that a stopped program left in a copy", async (s) => {
  s.commit({ "a.txt": "a\n" });
  await s.git.prepare(s.team);
  const { cwd } = await s.git.copy(s.team, m1);
  write(cwd, { "a.txt": "b\n" });
  write(s.project, { ".git/worktrees/m1/index.lock": "" });
  assert.equal((await s.git.deliver(s.team, m1, "T")).state, "merged");
});

on(["local"], "line ends on Windows are those of the folder", async (s, t) => {
  if (!windows) return t.skip("only on Windows");
  run(s.project, "config", "core.autocrlf", "true");
  s.commit({ "crlf.txt": "1\r\n2\r\n", "lf.txt": "1\n2\n", "gone.txt": "x\n" });
  const start = await s.git.prepare(s.team);
  const lf = { "crlf.txt": "1\n2\n", "gone.txt": "x\n", "lf.txt": "1\n2\n" };
  assert.deepEqual(contents(start.shared), lf);
  const { cwd } = await s.git.copy(s.team, m1);
  write(cwd, { "crlf.txt": "1\n2\n3\n", "lf.txt": "1\n2\n3\n", "new.txt": "n\r\n" });
  assert.equal((await s.git.deliver(s.team, m1, "T")).files.length, 3);
  assert.equal(readFileSync(join(start.shared, "new.txt"), "utf8"), "n\n");
  assert.equal((await s.git.apply(s.team)).ok, true);
  assert.deepEqual(contents(s.project), {
    "crlf.txt": "1\r\n2\r\n3\r\n",
    "gone.txt": "x\n",
    "lf.txt": "1\n2\n3\n",
    "new.txt": "n\n",
  });
  await s.git.remove(s.team);

  // A folder as Git writes it: the copies are like that too, but for scripts.
  write(s.project, { "lf.txt": null, "gone.txt": null, "new.txt": null });
  s.commit({ ".gitattributes": "*.sh eol=lf\n", "do.sh": "#!/bin/sh\n" });
  rmSync(join(s.project, ".gitattributes"));
  run(s.project, "checkout", "-q", ".");
  const again = await s.git.prepare(s.team);
  assert.equal(readFileSync(join(again.shared, "crlf.txt"), "utf8"), "1\r\n2\r\n3\r\n");
  const copy = await s.git.copy(s.team, m1);
  write(copy.cwd, { "new.txt": "n\n", "tool.py": "#!/usr/bin/env python3\nprint()\n" });
  await s.git.deliver(s.team, m1, "T");
  await s.git.apply(s.team);
  assert.equal(readFileSync(join(s.project, "new.txt"), "utf8"), "n\r\n");
  assert.equal(readFileSync(join(s.project, "tool.py"), "utf8"), "#!/usr/bin/env python3\nprint()\n");
});

on(["server"], "a server that goes away in between", async (s) => {
  s.commit({ "a.txt": "a\n", "gone.txt": "g\n" });
  await s.git.prepare(s.team);
  const { cwd } = await s.git.copy(s.team, m1);
  // The connection breaks at one command: before the server did it, or after,
  // when only the answer is lost.
  const { remote } = s.server;
  const lose = (command: string, after: boolean) => {
    s.deps.remote = async (...args) => {
      if (!args[1].includes(command)) return remote(...args);
      s.deps.remote = remote;
      if (after) await remote(...args);
      throw new Error("SSH 연결이 종료되었습니다.");
    };
  };
  for (const after of [false, true]) {
    write(s.here(cwd), { "a.txt": `${after}\n`, [`${after}.txt`]: "n\n" });
    // When the shared copy moves.
    lose("'checkout'", after);
    await assert.rejects(s.git.deliver(s.team, m1, `T ${after}`), /SSH 연결이 종료/);
    const { state, commit, files } = await s.git.deliver(s.team, m1, `T ${after}`);
    assert.deepEqual([state, files.map((file) => file.path)], ["merged", ["a.txt", `${after}.txt`]]);
    assert.equal(commit, run(s.project, "rev-parse", "harbor/team-0a1b2c3d/shared"));
    assert.equal((await s.git.deliver(s.team, m1, `T ${after}`)).state, "nothing");
  }
  for (const after of [false, true]) {
    // When it writes into the user's folder.
    lose("stay=$4", after);
    const error: Error = await s.git.apply(s.team).then(() => assert.fail("no error"), (e) => e);
    const [, originals] = /알 수 없습니다.* 원래 파일은 (.+\/old)에 있습니다/.exec(error.message) || [];
    assert.deepEqual(contents(s.here(originals)), { "a.txt": "a\n" });
    assert.equal(readFileSync(join(s.project, "a.txt"), "utf8"), after ? "true\n" : "a\n");
  }
  assert.deepEqual(await s.apply(s.git), { outcome: { ok: true, files: 0 }, changed: [] });
  // The shell on the server ends in the middle: after what goes and what is
  // changed, before what is new.
  write(s.here(cwd), { "a.txt": "end\n", "gone.txt": null, "end.txt": "n\n" });
  await s.git.deliver(s.team, m1, "T end");
  s.deps.remote = (id, command, ...rest) =>
    remote(id, command.replace('above "$name" || stuck', (step) => `kill -9 $$; ${step}`), ...rest);
  await assert.rejects(s.git.apply(s.team), /일부는 되돌리지 못했습니다/);
  s.deps.remote = remote;
  assert.deepEqual(contents(s.project), { "a.txt": "end\n", "false.txt": "n\n", "true.txt": "n\n" });
  assert.deepEqual(await s.apply(s.git), { outcome: { ok: true, files: 3 }, changed: ["end.txt"] });
  s.server.offline = true;
  await assert.rejects(s.git.look(s.team.hostId, s.team.cwd), /SSH 연결이 종료/);
  await assert.rejects(s.git.remove(s.team), /SSH 연결이 종료/);
  s.server.offline = false;
  assert.equal((await s.git.look(s.team.hostId, s.team.cwd))?.changed, 5);
});

// The writing itself, on both computers, without Git.
for (const side of both)
  suites[side].push([
    "writing into the user's folder is all or nothing",
    async (_, t) => {
      const s = scene(side, { bare: true });
      const pc = side === "server" ? aServer(s.deps, side) : thisComputer(s.deps);
      const from = join(s.dir, "from");
      write(from, { "a.txt": "a2\n", "new/deep/n.txt": "n\n", "z.txt": "z2\n", "one/x.txt": "x\n" });
      const files = { "a.txt": "a\n", "sub/gone.txt": "g\n", "stay/gone.txt": "g\n", "z.txt": "z\n", one: "1\n" };
      write(s.project, files);
      const put = (job: Partial<Put>) =>
        pc.put({
          top: s.there(s.project),
          stay: s.there(join(s.project, "stay")),
          from: s.there(from),
          keep: s.there(mkdtempSync(join(s.dir, "keep-"))),
          gone: [],
          changed: [],
          fresh: [],
          free: job.fresh || [],
          still: async () => true,
          ...job,
        });
      const all = { gone: ["sub/gone.txt", "stay/gone.txt", "one"], changed: ["a.txt", "z.txt"], fresh: ["new/deep/n.txt", "one/x.txt"] };
      const before = s.sight();
      // In the way: the file itself, or a file where a folder must be.
      assert.deepEqual(await put({ fresh: ["a.txt", "z.txt/x.txt", "new/deep/n.txt"] }), {
        conflicts: ["a.txt", "z.txt/x.txt"],
        held: [],
      });
      assert.deepEqual(s.sight(), before);
      // The last source is missing: everything before it is taken back.
      const free = ["new/deep/n.txt", "missing.txt"];
      await assert.rejects(put({ ...all, fresh: [...all.fresh, "missing.txt"], free }), /아무것도 바꾸지 않았습니다/);
      assert.deepEqual(s.sight(), before);
      assert.ok(!existsSync(join(s.project, "new")));
      // The user goes on working: before the last look, and right after it.
      const changes = { ...all, free: ["new/deep/n.txt"] };
      assert.equal(await put({ ...changes, still: async () => false }), undefined);
      assert.equal(await put({ ...changes, changed: ["a.txt", "vanished.txt"] }), undefined);
      assert.deepEqual(s.sight(), before);
      for (const name of ["z.txt", "one"]) {
        const still = async () => (write(s.project, { [name]: "the user's\n" }), true);
        assert.equal(await put({ ...changes, still }), undefined);
        assert.deepEqual(contents(s.project), { ...files, [name]: "the user's\n" });
        write(s.project, { [name]: files[name as "z.txt"] });
      }
      // So it is when a file cannot be written.
      if (windows || process.getuid?.()) {
        chmodSync(join(s.project, "z.txt"), 0o444);
        const locked = s.sight();
        assert.deepEqual(await put({ ...all, free: ["new/deep/n.txt"] }), { conflicts: [], held: ["z.txt"] });
        assert.deepEqual(s.sight(), locked);
        chmodSync(join(s.project, "z.txt"), 0o666);
      }
      if (side === "local") {
        // Even the way back is blocked: the originals stay where the text says.
        const { open } = promises;
        let opened = 0;
        const mock = t.mock.method(promises, "open", (...args: Parameters<typeof open>) =>
          String(args[0]) === join(s.project, "a.txt") && ++opened > 2 ? Promise.reject(new Error("no")) : open(...args),
        );
        await assert.rejects(put({ changed: ["a.txt"], fresh: ["missing.txt"] }), /원래 파일은 .*old에 있습니다/);
        mock.mock.restore();
        write(s.project, { "a.txt": "a\n" });
      }
      const written = { "a.txt": "a2\n", "new/deep/n.txt": "n\n", "one/x.txt": "x\n", "z.txt": "z2\n" };
      const keep = mkdtempSync(join(s.dir, "keep-"));
      const job = { ...all, free: ["new/deep/n.txt"], keep: s.there(keep) };
      assert.deepEqual(await put(job), { conflicts: [], held: [] });
      assert.deepEqual(contents(s.project), written);
      assert.deepEqual(readdirSync(s.project).sort(), ["a.txt", "new", "one", "stay", "z.txt"]);
      // Cut off just before its end, which a server notes in "over", it is taken
      // back, but for what the user did since.
      rmSync(join(keep, "over"), { force: true });
      write(s.project, { "z.txt": "the user's\n", "new/mine.txt": "m\n" });
      const folders = { top: s.there(s.project), from: s.there(from), keep: s.there(keep) };
      assert.equal(await pc.takeBack(folders), false);
      assert.deepEqual(contents(s.project), { ...files, "z.txt": "the user's\n", "new/mine.txt": "m\n" });
      await assert.rejects(pc.wipe(s.there(s.project)), /팀 폴더가 아닌/);
      await assert.rejects(pc.wipe(`${s.there(s.dir)}/.harbor-team/0a1b2c3d/../../x`), /팀 폴더가 아닌/);
    },
  ]);

on(both, "what was begun for another task moves out of the way", async (s) => {
  s.commit({ "a.txt": "1\n", "b.txt": "1\n", ".gitignore": "out/\n" });
  const { git, team, here, project } = s;
  const shared = here((await git.prepare(team)).shared);
  const one = here((await git.copy(team, m1)).cwd);
  const two = here((await git.copy(team, m2)).cwd);
  assert.deepEqual(await git.refresh(team, m1, false, "left-T1"), { state: "current" }, "nothing was begun");

  write(one, { "a.txt": "half\n", "out/x.txt": "built\n" });
  run(one, "commit", "-qam", "the member's own");
  write(one, { "b.txt": "half\n", "new.txt": "1\n" });
  write(two, { "d.txt": "1\n" });
  await git.deliver(team, m2, "T3");
  const branch = "harbor/team-0a1b2c3d/left-T1";
  assert.deepEqual(await git.refresh(team, m1, false, "left-T1"), { state: "updated", aside: { branch, files: ["a.txt", "b.txt", "new.txt"] } });
  assert.deepEqual(contents(one), { ...contents(shared), "out/x.txt": "built\n" });
  assert.equal(run(project, "show", `${branch}:b.txt`), "half");
  write(one, { "c.txt": "1\n" });
  assert.deepEqual((await git.deliver(team, m1, "T2")).files.map((file) => file.path), ["c.txt"]);

  // It was in the middle of a merge, and the name is taken.
  write(two, { "a.txt": "two\n" });
  await git.deliver(team, m2, "T4");
  write(one, { "a.txt": "one\n" });
  assert.deepEqual(await git.refresh(team, m1, true), { state: "conflict", conflicts: ["a.txt"] });
  assert.deepEqual(await git.refresh(team, m1, true, "left-T1"), { state: "updated", aside: { branch: `${branch}-2`, files: ["a.txt"] } });
  assert.match(run(project, "show", `${branch}-2:a.txt`), /^<{7} [^]*one[^]*two/);
  assert.equal(readFileSync(join(one, "a.txt"), "utf8"), "two\n");
  assert.equal(run(one, "status", "--porcelain"), "");
  await git.remove(team);
  assert.equal(run(project, "branch", "--list", "harbor/*"), "");
});

for (const side of both)
  describe(`a team's Git on ${side === "server" ? "a server" : "this computer"}`, { concurrency: 4 }, () => {
    const skip = side === "server" && !hasServerShell && "no shell for the server";
    for (const [name, work] of suites[side]) test(name, { skip }, (t) => work(undefined as never, t));
  });

test("which new files go into the copies", async () => {
  const choose = async (found: string[], sizeOf: (name: string) => number) => {
    const { take, left } = await chooseNew(found, async (list) => new Map(list.map((name) => [name, { size: sizeOf(name), at: 1 }])));
    return { take, left: left.map(inWords) };
  };
  const sizes = (name: string) => (name.includes("big") ? 30 << 20 : 1000);
  const many = (folder: string, count: number) => Array.from({ length: count }, (_, i) => `${folder}/${i}.txt`);
  assert.deepEqual(await choose([], sizes), { take: [], left: [] });
  assert.deepEqual(
    await choose(["a.txt", "x/big.bin", "web/node_modules/a/b.js", "web/node_modules/c.js", "sub/", ".mypy_cache/x"], sizes),
    { take: ["a.txt"], left: ["web/node_modules/", "sub/ (다른 Git 저장소)", "x/big.bin"] },
  );
  // A data set goes whole, the sources beside it stay.
  const mixed = [...many("app/src", 300), ...many("app/data/train", 6000), ...many("app/data/test", 500)];
  const chosen = await choose(mixed, sizes);
  assert.deepEqual(chosen.left, ["app/data/train/ (새 파일 6000개)"]);
  assert.equal(chosen.take.length, 800);
  const flat = await choose([...Array.from({ length: 5001 }, (_, i) => `${i}.txt`), "src/a.ts"], sizes);
  assert.deepEqual(flat, { take: ["src/a.ts"], left: ["맨 위 폴더 (새 파일 5001개)"] });
  // Too much together, though no file is big by itself.
  const heavy = (name: string) => (name.startsWith("v/") ? 15 << 20 : 10);
  const { take, left } = await choose([...many("v", 40), "a.txt"], heavy);
  assert.deepEqual([take, left], [["a.txt"], ["v/ (새 파일 40개)"]]);
  const odd = ["\ufffd\ufffd.txt", "two\nlines.txt"];
  assert.deepEqual(await choose(odd, sizes), { take: [], left: odd.map((name) => `${name} (이름을 읽을 수 없음)`) });
  // What vanished since Git named it is no matter.
  assert.deepEqual(await chooseNew(["gone.txt"], async () => new Map()), { take: [], left: [] });
});

test("the usual reasons why Git fails are said in plain words", () => {
  const said = (err: string) => failure("합치지 못했습니다.", { code: 1, out: "", err }).message;
  assert.equal(
    said("error: unable to unlink old 'src/a.ts': Permission denied\nfatal: could not reset index\n"),
    "합치지 못했습니다. 파일을 쓸 수 없습니다. 다른 프로그램이 열어 두었거나 쓸 권한이 없습니다. (src/a.ts)",
  );
  assert.equal(
    said("fatal: Unable to create 'C:/p/.git/index.lock': File exists.\n\nAnother git process seems to be running\n"),
    "합치지 못했습니다. 이 폴더에서 다른 Git 작업이 끝나지 않았습니다. (C:/p/.git/index.lock)",
  );
  assert.equal(said("error: unable to write file x: No space left on device"), "합치지 못했습니다. 디스크에 자리가 없습니다.");
  assert.equal(said("hint: look here\nfatal: something nobody knows\n"), "합치지 못했습니다. fatal: something nobody knows");
});
