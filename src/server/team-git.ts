import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { TeamCodeChange, TeamTaken } from "../shared/team.js";
import {
  above,
  aServer,
  each,
  failure,
  HalfWritten,
  inRoom,
  SLOW,
  thisComputer,
  type Computer,
  type GitOptions,
} from "./team-computer.js";
import type { CodeState, Delivery, TeamGit, TeamRef } from "./team-ports.js";
import { isServer, teamShort, type Ran, type TeamComputers } from "./team-shell.js";

/** New files that still go into a copy: each one, their number, all together. */
const FILE_BYTES = 20 * 1024 * 1024;
const NEW_FILES = 5000;
const NEW_BYTES = 500 * 1024 * 1024;
const DIFFERENCE = 200 * 1024;
/** Names of files left out that a team is told. */
const NAMED = 40;
/** Names of files that the user's last commit does not have. */
const UNCOMMITTED = 200;
/** Enough to count changes. */
const COUNT = { cut: true, limit: 4 * 1024 * 1024 };
/** How long a lock of another Git command is respected. */
const LOCK_SECONDS = 15;

const SHARED = "shared";
const APPLY = "apply";
const branchOf = (team: TeamRef, name: string) => `harbor/team-${teamShort(team.teamId)}/${name}`;
/** A member's folder and the end of its branch. */
const copyName = (id: string) =>
  /^[a-z0-9][a-z0-9-]{0,40}$/i.test(id) && id !== SHARED && id !== APPLY ? id : `m-${teamShort(id)}`;

/** Runs Git. The lock of another Git command is waited for. One that stays
 * was left by a program that was ended: in a copy, or on a branch of ours,
 * it is taken away; in the user's own repository never. */
async function git(pc: Computer, cwd: string, args: string[], options?: GitOptions): Promise<Ran> {
  for (let tries = 1; ; tries++) {
    const ran = await pc.git(cwd, args, options);
    const lock = ran.code ? /Unable to create '(.+\.lock)': File exists/.exec(ran.err)?.[1] : undefined;
    if (!lock || tries > LOCK_SECONDS) return ran;
    if (tries < LOCK_SECONDS) await new Promise((done) => setTimeout(done, 1000));
    else if (/\/refs\/heads\/harbor\/team-/.test(lock) || (inRoom(cwd) && lock.includes("/worktrees/")))
      await pc.unlock(lock);
    else return ran;
  }
}
/** Runs Git and expects it to work; gives back what it printed. */
async function must(
  pc: Computer,
  cwd: string,
  args: string[],
  what = "Git의 상태를 읽지 못했습니다.",
  options?: GitOptions,
) {
  const ran = await git(pc, cwd, args, options);
  if (ran.code) throw failure(what, ran);
  return ran.out;
}
/** The same computer with a setting for every Git command. */
const having = (pc: Computer, setting: string): Computer => ({
  ...pc,
  git: (cwd, args, options) => pc.git(cwd, ["-c", setting, ...args], options),
});
const names = (out: string) => out.split("\0").filter(Boolean);
const listed = (list: string[]) => list.map((name) => `${name}\0`).join("");
/** Only the lists that hold something. */
const filled = <K extends string>(lists: Record<K, string[]>) =>
  Object.fromEntries(Object.entries<string[]>(lists).filter(([, list]) => list.length)) as Partial<typeof lists>;

type Place = { top: string; inside: string };
type Project = Place & { head: string; branch?: string };
async function project(pc: Computer, cwd: string): Promise<Project | undefined> {
  if (!(await pc.ready())) return;
  const where = await git(pc, cwd, ["rev-parse", "--is-inside-work-tree", "--show-toplevel", "--show-prefix"]);
  const [inWork, top, prefix = ""] = where.out.split("\n");
  if (where.code || inWork !== "true") return;
  const [ignored, head, branch] = await Promise.all([
    git(pc, cwd, ["check-ignore", "-q", "."]),
    git(pc, cwd, ["rev-parse", "-q", "--verify", "HEAD^{commit}"]),
    git(pc, cwd, ["symbolic-ref", "-q", "--short", "HEAD"]),
  ]);
  // A folder that the repository around it ignores, such as one below a home
  // folder kept in Git, has none of its files in there.
  if (!ignored.code) return;
  return {
    top: pc.path.normalize(top),
    inside: prefix.replace(/\/$/, ""),
    head: head.out.trim(),
    ...(branch.code ? {} : { branch: branch.out.trim() }),
  };
}

/** The folder that holds the repository itself, for a linked worktree too. */
async function gitFolder(pc: Computer, cwd: string) {
  const { code, out } = await git(pc, cwd, ["rev-parse", "--git-common-dir"]);
  return code ? undefined : pc.path.resolve(cwd, out.trim());
}

/** A new file that stays out, or a folder with all its new files. */
type Left = {
  path: string;
  why: "big" | "repository" | "installed" | "unreadable";
  /** So many new files are in the folder. */
  count?: number;
  /** Another one means that the file has changed. */
  stamp?: string;
};
export const inWords = ({ path: name, why, count }: Left) => {
  if (count) return `${name === "./" ? "맨 위 폴더" : name} (새 파일 ${count}개)`;
  if (why === "repository") return `${name}/ (다른 Git 저장소)`;
  return why === "unreadable" ? `${name} (이름을 읽을 수 없음)` : name;
};

type NewFile = { path: string; size: number; at: number };
/** Leaves out the folder that holds too much, the smallest and deepest one
 * that is enough, so that the sources beside a data set still come along. */
function lighten(files: NewFile[], weigh: (file: NewFile) => number, limit: number, left: Left[]) {
  for (;;) {
    const total = files.reduce((sum, file) => sum + weigh(file), 0);
    if (total <= limit) return files;
    const whole = new Map<string, number>(),
      direct = new Map<string, number>();
    for (const file of files) {
      const folders = above(file.path);
      for (const folder of folders) whole.set(folder, (whole.get(folder) || 0) + weigh(file));
      const own = folders.at(-1) || "";
      direct.set(own, (direct.get(own) || 0) + weigh(file));
    }
    const [enough] = [...whole]
      .filter(([, weight]) => weight >= total - limit)
      .sort((a, b) => a[1] - b[1] || b[0].length - a[0].length);
    const [heaviest] = [...direct].sort((a, b) => b[1] - a[1]);
    const [folder] = enough || heaviest;
    const goes = (file: NewFile) =>
      enough ? file.path.startsWith(`${folder}/`) : (above(file.path).at(-1) || "") === folder;
    left.push({ path: `${folder || "."}/`, why: "big", count: files.filter(goes).length });
    files = files.filter((file) => !goes(file));
  }
}

const INSTALLED = /^((?:.*?\/)?(?:node_modules|\.venv|venv))\//;
const DULL =
  /(^|\/)(__pycache__|\.pytest_cache|\.mypy_cache|\.ruff_cache|\.tox|\.ipynb_checkpoints|\.harbor|\.harbor-team)\//;
/** Which new files are worth a place in the project's history, and what is
 * left out. The sizes are asked only for what is left. */
export async function chooseNew(
  found: string[],
  sizesOf: (names: string[]) => ReturnType<Computer["sizes"]>,
): Promise<{ take: string[]; left: Left[] }> {
  const left = new Map<string, Left>();
  const leave = (one: Left) => left.set(one.path, one);
  const plain: NewFile[] = [];
  for (const name of found) {
    if (DULL.test(name)) continue;
    const installed = INSTALLED.exec(name)?.[1];
    if (installed) leave({ path: `${installed}/`, why: "installed" });
    // Git gives bytes; what is not UTF-8 cannot be named to it again, and a
    // server names one file on each line.
    else if (/[\ufffd\n]/.test(name)) leave({ path: name, why: "unreadable" });
    // Git shows a folder only when it is a repository of its own.
    else if (name.endsWith("/")) leave({ path: name.slice(0, -1), why: "repository" });
    else plain.push({ path: name, size: 0, at: 0 });
  }
  const more: Left[] = [];
  const few = lighten(plain, () => 1, NEW_FILES, more);
  const sizes = await sizesOf(few.map((file) => file.path));
  const sized = few.flatMap(({ path: name }) => (sizes.has(name) ? [{ path: name, ...sizes.get(name)! }] : []));
  for (const { path: name, size, at } of sized)
    if (size > FILE_BYTES) leave({ path: name, why: "big", stamp: `${size} ${at}` });
  const take = lighten(sized.filter((file) => file.size <= FILE_BYTES), (file) => file.size, NEW_BYTES, more);
  return { take: take.map((file) => file.path), left: [...left.values(), ...more] };
}

/** `left`: what stays out. `locked`: files that could not be read, such as one
 * that is open in Excel; they stay as they were. */
type Stage = { left: Left[]; locked: string[] };
/** Puts a folder into an index as it lies there: changed and deleted files,
 * and new ones below `inside`. */
async function stage(pc: Computer, { top, inside }: Place, env?: Record<string, string>): Promise<Stage> {
  const what = "폴더의 파일을 읽지 못했습니다.";
  const options = { env, timeoutMs: SLOW };
  const tracked = await git(pc, top, ["add", "-u", "--ignore-errors"], options);
  const locked = [...tracked.err.matchAll(/unable to index file '?(.+?)'?$/gm)].map((match) => match[1]);
  if (tracked.code && !locked.length) throw failure(what, tracked);
  const found = await must(
    pc,
    top,
    ["--literal-pathspecs", "ls-files", "-o", "-z", "--exclude-standard", ...(inside ? ["--", inside] : [])],
    what,
    options,
  );
  const { take, left } = await chooseNew(names(found), (list) => pc.sizes(top, list));
  const next = new Set(take);
  while (next.size) {
    const ran = await git(pc, top, ["update-index", "--add", "--remove", "--replace", "-z", "--stdin"], {
      ...options,
      input: listed([...next]),
    });
    if (!ran.code) break;
    const stuck = /Unable to process path (.+)$/m.exec(ran.err)?.[1];
    if (!stuck || !next.delete(stuck) || locked.push(stuck) > 100) throw failure(what, ran);
  }
  return { left, locked };
}

type Look = Stage & { tree: string; env: Record<string, string> };
async function lookAgain(pc: Computer, place: Place, env: Record<string, string>): Promise<Look> {
  const staged = await stage(pc, place, env);
  const tree = await must(pc, place.top, ["write-tree"], "폴더의 파일을 읽지 못했습니다.", { env });
  return { ...staged, tree: tree.trim(), env };
}
/** A folder as it is now, as a Git tree. Works on a copy of the index in
 * `desk`, so the folder's own index stays untouched. */
async function lookAt(
  pc: Computer,
  place: Place,
  desk: string,
  { all = false, apart = false } = {},
): Promise<Look> {
  const { top } = place;
  const where = await must(pc, top, ["rev-parse", "--absolute-git-dir", "--git-path", "objects"]);
  const [gitDir, store] = where.split("\n");
  await pc.desk(gitDir, desk);
  const env: Record<string, string> = { GIT_INDEX_FILE: pc.path.join(desk, "index") };
  if (apart) {
    // Only for a look: what Git stores goes away with the desk.
    const objects = pc.path.resolve(top, store);
    env.GIT_OBJECT_DIRECTORY = pc.path.join(desk, "objects");
    env.GIT_ALTERNATE_OBJECT_DIRECTORIES = objects.includes(pc.path.delimiter)
      ? `"${objects.replace(/["\\]/g, "\\$&")}"`
      : objects;
  }
  if (all) {
    // Files the user told Git to overlook count too as soon as they are there.
    const marked = names(await must(pc, top, ["ls-files", "-v", "-z"], undefined, { env }))
      .filter((line) => /^[a-zS] /.test(line))
      .map((line) => line.slice(2));
    const there = [...(await pc.sizes(top, marked)).keys()];
    for (const flag of there.length ? ["--no-assume-unchanged", "--no-skip-worktree"] : [])
      await must(pc, top, ["update-index", flag, "-z", "--stdin"], undefined, { env, input: listed(there) });
  }
  return lookAgain(pc, place, env);
}

/** A file that is not the same on both sides. A side is written as Git writes
 * an entry of its index, "<mode> <id>"; all zeros: it is not there. */
type Difference = { path: string; before: string; after: string };
const absent = (side: string) => /^0+ /.test(side);
/** Only the name of a commit of another repository. */
const foreign = (side: string) => side.startsWith("160000 ");
const RAW = ["-r", "-z", "--raw", "--no-renames"];
const parsed = (out: string): Difference[] =>
  [...out.matchAll(/:(\d+) (\d+) (\S+) (\S+) [A-Z]\0([^\0]+)/g)].map(([, was, is, from, to, name]) => ({
    path: name,
    before: `${was} ${from}`,
    after: `${is} ${to}`,
  }));
/** What `diff-tree` or `diff-index` finds. */
const differences = async (pc: Computer, cwd: string, command: string, ...sides: string[]) =>
  parsed(await must(pc, cwd, [command, ...RAW, ...sides, "--"], "바뀐 파일을 읽지 못했습니다."));
/** The files of an index as they are on one side of these differences. */
const setEntries = (pc: Computer, cwd: string, list: Difference[], side: "before" | "after", env?: Record<string, string>) =>
  must(pc, cwd, ["update-index", "-z", "--index-info"], "바뀐 파일을 정리하지 못했습니다.", {
    env,
    input: listed(list.map((file) => `${file[side]}\t${file.path}`)),
  });
/** What changed, for people, with the number of lines. */
async function compare(
  pc: Computer,
  cwd: string,
  from: string,
  to: string,
  env?: Record<string, string>,
): Promise<TeamCodeChange[]> {
  const out = await must(pc, cwd, ["diff-tree", ...RAW, "--numstat", from, to, "--"], "바뀐 파일을 읽지 못했습니다.", { env });
  const lines = new Map(
    [...out.matchAll(/(\d+|-)\t(\d+|-)\t([^\0]+)/g)].map(([, added, removed, name]) => [
      name,
      { added: Number(added) || 0, removed: Number(removed) || 0 },
    ]),
  );
  return parsed(out)
    .filter(({ after }) => !foreign(after))
    .map(({ path: name, before, after }) => ({
      path: name,
      added: 0,
      removed: 0,
      ...lines.get(name),
      state: absent(before) ? "new" : absent(after) ? "gone" : "changed",
    }));
}

const commitTree = async (pc: Computer, cwd: string, tree: string, parents: string[], message: string) =>
  (
    await must(pc, cwd, ["commit-tree", tree, ...parents.flatMap((parent) => ["-p", parent])], "저장하지 못했습니다.", {
      input: message,
    })
  ).trim();
const commitAt = async (pc: Computer, cwd: string, name: string) =>
  (await must(pc, cwd, ["rev-parse", "--verify", `${name}^{commit}`], "팀의 브랜치를 찾지 못했습니다.")).trim();
const contains = async (pc: Computer, cwd: string, commit: string, tip: string) => {
  const ran = await git(pc, cwd, ["merge-base", "--is-ancestor", commit, tip]);
  if (ran.code > 1) throw failure("사본의 상태를 읽지 못했습니다.", ran);
  return !ran.code;
};
/** Files with a conflict that nobody has solved yet. */
const conflicts = async (pc: Computer, cwd: string) => [
  ...new Set(names(await must(pc, cwd, ["ls-files", "-u", "-z"])).map((line) => line.slice(line.indexOf("\t") + 1))),
];
/** Merges into the folder. Returns the files that stand against it. */
async function merge(pc: Computer, cwd: string, commit: string, options: string[]): Promise<string[]> {
  const ran = await git(pc, cwd, ["merge", "-q", "--no-stat", "--no-verify-signatures", ...options, commit], {
    timeoutMs: SLOW,
  });
  if (!ran.code) return [];
  const open = await conflicts(pc, cwd);
  if (open.length) return open;
  const [, inWay = ""] = /would be overwritten by merge:\n((?:\t.*\n?)+)/.exec(ran.err) || [];
  if (!inWay) throw failure("합치지 못했습니다.", ran);
  return inWay.split("\n").map((line) => line.trim()).filter(Boolean);
}

// Git for Windows usually writes CRLF, but what editors and AIs made in the
// folder is often LF. Then the copies get LF too, or the linters and scripts
// that work in the folder would fail in the copies.
const LF = "core.autocrlf=input";
async function hasPlainEnds(pc: Computer, top: string, env: Record<string, string>): Promise<boolean> {
  if (pc.path !== path.win32) return false;
  const all = names(await must(pc, top, ["ls-files", "-z"], undefined, { env }));
  const every = Math.ceil(all.length / 150);
  let room = 20000; // Windows takes 32,000 characters in one command.
  const some = [...all.filter((name) => name.endsWith(".sh")).slice(0, 50), ...all.filter((_, i) => i % every === 0)];
  const sample = some.filter((name) => (room -= name.length + 3) > 0);
  const [auto, ends] = await Promise.all([
    git(pc, top, ["config", "--type=bool", "--get", "core.autocrlf"]),
    git(pc, top, ["--literal-pathspecs", "ls-files", "--eol", "--", ...sample], { env }),
  ]);
  const converted = auto.out.trim() === "true" ? "(text=auto|text)?" : "(text=auto|text)";
  return new RegExp(`^i/lf\\s+w/lf\\s+attr/${converted}\\s*\\t`, "m").test(ends.out);
}
/** Files of this computer whose content matches. */
async function matching(folder: string, files: string[], pattern: RegExp): Promise<Set<string>> {
  const found = new Set<string>();
  await each(files, async (name) => {
    if (pattern.test(await fs.readFile(path.join(folder, name), "latin1").catch(() => ""))) found.add(name);
  });
  return found;
}

/** What Harbor remembers about a team's copies, in the team's own folder. */
type Saved = {
  version: 1;
  team: string;
  repository: string;
  inside: string;
  /** The folder that holds the repository itself, for a linked worktree too,
   * and the drive it lies on. */
  gitDir: string;
  drive: string;
  base: string;
  missing: string[];
  uncommitted: string[];
  /** The files in the folder have LF where Git would write CRLF. */
  lf: boolean;
  /** Copies that were made completely. */
  copies: string[];
  /** For each copy the files that its member knows to stay out. */
  left: Record<string, Record<string, string>>;
  /** The shared commit the user last took over. */
  applied?: string;
  /** Set while one is written into the user's folder: which, and where the
   * originals are. */
  writing?: { tip: string; keep: string };
};
/** `pc` works in the copies as they should be written there. */
type Open = { pc: Computer; room: string; saved: Saved };

export function createTeamGit(deps: TeamComputers): TeamGit {
  const computers = new Map<string, Computer>();
  const computer = (hostId: string) => {
    if (!isServer(deps, hostId)) hostId = "";
    // Another address under the same name is another machine.
    const { address, port, username } = (hostId && deps.host(hostId)) || {};
    const key = [hostId, address, port, username].join("|");
    if (!computers.has(key)) computers.set(key, hostId ? aServer(deps, hostId) : thisComputer(deps));
    return computers.get(key)!;
  };
  // Copies, merges and the folder itself: one thing at a time for each team.
  const queues = new Map<string, Promise<unknown>>();
  const inTurn = <T>(key: string, work: () => Promise<T>): Promise<T> => {
    const run = (queues.get(key) || Promise.resolve()).then(work);
    const quiet = run.catch(() => {});
    queues.set(key, quiet);
    void quiet.then(() => queues.get(key) === quiet && queues.delete(key));
    return run;
  };

  const opened = new Map<string, Open>();
  const enter = (team: TeamRef, room: string, saved: Saved): Open => {
    const pc = computer(team.hostId);
    const at = { pc: saved.lf ? having(pc, LF) : pc, room, saved };
    opened.set(team.teamId, at);
    return at;
  };
  const load = async (pc: Computer, room: string, team: TeamRef): Promise<Saved | undefined> => {
    const text = await pc.read(pc.path.join(room, "team.json"));
    const saved = text ? (JSON.parse(text) as Saved) : undefined;
    if (saved && saved.team !== team.teamId) throw new Error("다른 팀의 사본이 같은 자리에 있습니다.");
    return saved;
  };
  const save = ({ pc, room, saved }: Open) =>
    pc.write(pc.path.join(room, "team.json"), JSON.stringify(saved, null, 1));
  const open = async (team: TeamRef): Promise<Open> => {
    const known = opened.get(team.teamId);
    if (known) return known;
    const pc = computer(team.hostId);
    const room = await pc.find(team);
    const saved = room ? await load(pc, room, team) : undefined;
    if (!room || !saved) throw new Error("이 팀에는 Git 사본이 없습니다.");
    return enter(team, room, saved);
  };
  /** Gives the work a folder of its own in the team's folder for a while. */
  const withDesk = async <T>(pc: Computer, room: string, work: (desk: string) => Promise<T>) => {
    const desk = pc.path.join(room, `tmp-${randomUUID().slice(0, 8)}`);
    let keep = false;
    try {
      return await work(desk);
    } catch (error) {
      keep = error instanceof HalfWritten;
      throw error;
    } finally {
      if (!keep) await pc.wipe(desk).catch(() => {});
    }
  };

  const dropCopy = async (pc: Computer, repository: string, folder: string) => {
    // The files first and by ourselves: Git for Windows stumbles over a
    // linked folder, such as node_modules, inside a copy.
    await pc.wipe(folder);
    await git(pc, repository, ["worktree", "remove", "--force", "--force", folder]);
  };
  /** A copy in the team's folder, on its branch, made when it is not there. */
  const copyOf = async (team: TeamRef, at: Open, name: string) => {
    const { pc, room, saved } = at;
    const folder = pc.path.join(room, name),
      branch = branchOf(team, name);
    if (saved.copies.includes(name)) {
      const top = await git(pc, folder, ["rev-parse", "--show-prefix"]);
      if (!top.code && !top.out.trim()) return { folder, branch };
      if ((await pc.sizes(room, [name])).size) throw failure(`사본을 열지 못했습니다: ${folder}`, top);
      // Somebody removed the folder. What was saved is still on the branch.
    }
    await dropCopy(pc, saved.repository, folder);
    const exists = !(await git(pc, saved.repository, ["rev-parse", "-q", "--verify", `refs/heads/${branch}`])).code;
    const from = exists
      ? [folder, branch]
      : ["-b", branch, folder, name === SHARED ? saved.base : await sharedTip(team, at)];
    await must(pc, saved.repository, ["worktree", "add", "-q", ...from], "사본을 만들지 못했습니다.", {
      timeoutMs: SLOW,
    });
    if (saved.inside) await pc.make(pc.path.join(folder, saved.inside));
    if (!saved.copies.includes(name)) {
      saved.copies.push(name);
      await save(at);
    }
    return { folder, branch };
  };
  const memberCopy = async (team: TeamRef, member: { id: string }) => {
    const at = await open(team);
    const name = copyName(member.id);
    if (!at.saved.copies.includes(name)) throw new Error("이 팀원에게는 자기 사본이 없습니다.");
    return { ...at, ...(await copyOf(team, at, name)) };
  };
  const sharedTip = (team: TeamRef, { pc, saved }: Open) => commitAt(pc, saved.repository, branchOf(team, SHARED));

  /** Brings a commit into a copy. On a conflict the copy is as before, or
   * its files keep both versions, marked. */
  const bring = async (pc: Computer, folder: string, commit: string, marked = false) => {
    const against = await merge(pc, folder, commit, ["--ff", "-m", "다른 팀원의 작업을 합침"]);
    if (against.length && !marked) await git(pc, folder, ["merge", "--abort"]);
    return against;
  };
  const commitCopy = (pc: Computer, folder: string, message: string) =>
    must(pc, folder, ["commit", "-q", "--no-verify", "-F", "-"], "사본의 변경을 저장하지 못했습니다.", {
      input: message,
      timeoutMs: SLOW,
    });
  /** Takes repositories inside a copy out of its index again. The others would
   * get only their name, which nobody can open. */
  const leaveRepositories = async (pc: Computer, folder: string, changes: Difference[]): Promise<Left[]> => {
    const inside = changes.filter(({ after }) => foreign(after));
    if (inside.length) await setEntries(pc, folder, inside, "before");
    return inside.map((file) => ({ path: file.path, why: "repository" }));
  };
  /** Commits what lies in a copy, on its own branch, so that it can be merged.
   * `against`: files of a merge that the member began and has not solved.
   * `left`: what stays out. */
  const settle = async (
    pc: Computer,
    folder: string,
    branch: string,
    message: string,
  ): Promise<{ against: string[]; left: Left[] }> => {
    const gitDir = (await must(pc, folder, ["rev-parse", "--absolute-git-dir"])).trim();
    const [half, open, on] = await Promise.all([
      pc.sizes(gitDir, ["MERGE_HEAD", "rebase-merge", "rebase-apply"]),
      conflicts(pc, folder),
      git(pc, folder, ["symbolic-ref", "-q", "--short", "HEAD"]),
    ]);
    if (half.has("rebase-merge") || half.has("rebase-apply"))
      throw new Error("사본에서 rebase가 끝나지 않았습니다. 끝내거나 취소한 뒤 다시 하세요.");
    const marked: string[] = [];
    for (let i = 0; i < open.length; i += 50) {
      const search = ["--literal-pathspecs", "grep", "-l", "-z", "-E", "-e", "^(<<<<<<<|>>>>>>>)( |$)", "--"];
      marked.push(...names((await git(pc, folder, [...search, ...open.slice(i, i + 50)])).out));
    }
    if (marked.length) return { against: marked, left: [] };
    // The member may have gone to another branch, or looked at an old state.
    // It can be a branch of the user's, so nothing is committed there.
    const elsewhere = on.out.trim() !== branch;
    if (elsewhere) await must(pc, folder, ["update-ref", "--no-deref", "HEAD", "HEAD"]);
    const { left, locked } = await stage(pc, { top: folder, inside: "" });
    if (locked.length) throw new Error(`사본에 읽을 수 없는 파일이 있습니다: ${locked.join(", ")}`);
    const changes = await differences(pc, folder, "diff-index", "--cached", "HEAD");
    const inside = await leaveRepositories(pc, folder, changes);
    if (changes.length > inside.length || half.has("MERGE_HEAD")) await commitCopy(pc, folder, message);
    left.push(...inside);
    if (!elsewhere) return { against: [], left };
    const head = await commitAt(pc, folder, "HEAD");
    const ahead = await contains(pc, folder, `refs/heads/${branch}`, head);
    await must(pc, folder, ["checkout", "-q", ...(ahead ? ["-B"] : []), branch], "사본의 브랜치로 돌아가지 못했습니다.", {
      timeoutMs: SLOW,
    });
    return { against: await bring(pc, folder, head), left };
  };
  /** Moves what a copy holds beyond the shared one to a branch of its own.
   * `open`: it stands in the middle of a merge. That is kept as it is. */
  const putAside = async (team: TeamRef, { pc, folder, branch, saved }: Open & { folder: string; branch: string }, name: string, open: boolean) => {
    if (open) {
      await stage(pc, { top: folder, inside: "" });
      await commitCopy(pc, folder, "하던 일");
    }
    const tip = await commitAt(pc, saved.repository, branchOf(team, SHARED));
    const from = (await must(pc, folder, ["merge-base", "HEAD", tip])).trim();
    const files = (await compare(pc, folder, from, "HEAD")).map((file) => file.path);
    if (!files.length) return;
    const taken = async (one: string) => !(await git(pc, folder, ["rev-parse", "-q", "--verify", `refs/heads/${one}`])).code;
    const wanted = branchOf(team, name);
    let away = wanted;
    for (let i = 2; await taken(away); i++) away = `${wanted}-${i}`;
    await must(pc, folder, ["branch", "--no-track", away, "HEAD"], "하던 일을 따로 두지 못했습니다.");
    // A program can still hold one of the files: then everything stays together.
    if (!(await git(pc, folder, ["checkout", "-q", "-B", branch, tip], { timeoutMs: SLOW })).code) return { branch: away, files };
    await git(pc, folder, ["branch", "-q", "-D", away]);
  };
  /** An outcome with what stays out, as far as the member does not know it: a
   * file counts again once it has changed. */
  const withLeft = async (at: Open, name: string, delivery: Delivery, left: Left[], again = false): Promise<Delivery> => {
    const known = (at.saved.left[name] ||= {});
    const news = left.flatMap(({ path: file, why, stamp = "" }) => {
      if ((why !== "big" && why !== "repository") || (known[file] === stamp && !again)) return [];
      known[file] = stamp;
      return [{ path: file, why }];
    });
    if (!news.length) return delivery;
    await save(at);
    return { ...delivery, left: news };
  };

  /** Deliveries whose outcome was told to the conductor. */
  const told = new Set<string>();
  /** Work that is in the shared branch already, although nobody was told:
   * Harbor or the connection was cut off after the last step. */
  const untold = async ({ pc, saved }: Open, folder: string, tip: string, text: string) => {
    const head = await commitAt(pc, folder, "HEAD");
    const log = ["-c", "log.showSignature=false", "log", "-z", "--first-parent", "--format=%H %P%n%B", `${saved.base}..${tip}`];
    for (const entry of names(await must(pc, folder, log))) {
      const [commits, ...message] = entry.split("\n");
      const [commit, before, work] = commits.split(" ");
      if (work === head && message.join("\n").trim() === text && !told.has(commit)) return { commit, before };
    }
  };

  /** Merges the team's work with the folder as it is now, in a copy apart.
   * `from` is the state in which both had the same. */
  const combineFrom = async (pc: Computer, room: string, top: string, from: string, now: string, tip: string) => {
    const folder = pc.path.join(room, APPLY);
    await dropCopy(pc, top, folder);
    const mine = await commitTree(pc, top, now, [from], "지금 폴더");
    const theirs = await commitTree(pc, top, `${tip}^{tree}`, [from], "팀의 작업");
    const what = "합칠 자리를 만들지 못했습니다.";
    // Without a checkout only what the merge changes is written there.
    await must(pc, top, ["worktree", "add", "-q", "--no-checkout", "--detach", folder, mine], what);
    await must(pc, folder, ["read-tree", "HEAD"], what);
    // Where one side has renamed a folder, a new file of the other stays where
    // it is and is no conflict.
    const against = await merge(having(pc, "merge.directoryRenames=false"), folder, theirs, ["--no-ff", "--no-commit"]);
    if (against.length) return { against, changes: [] };
    const tree = (await must(pc, folder, ["write-tree"], "합치지 못했습니다.")).trim();
    return { against, changes: await differences(pc, top, "diff-tree", now, tree) };
  };
  /** The newest state of the team's work that the user has had: taken over, or
   * merged with Git, which the page advises after a conflict. */
  const lastTaken = async (pc: Computer, { repository, base, applied = base }: Saved, tip: string) => {
    const merged = (await git(pc, repository, ["merge-base", "HEAD", tip])).out.trim();
    return merged && (await contains(pc, repository, applied, merged)) ? merged : applied;
  };
  /** What is new for the folder. Only newer work comes: what the user has undone
   * stays undone. When there is none, the user wants all of it once more. */
  const combine = async (pc: Computer, { room, saved }: Open, now: string, tip: string, index: string) => {
    const { repository: top, base } = saved;
    const states = [await lastTaken(pc, saved, tip), base];
    const [from, other] = saved.applied === tip ? states.reverse() : states;
    const found = await combineFrom(pc, room, top, from, now, tip);
    if (!found.against.length || from === other) return found;
    // The team has gone on with a file that was undone, or the user with one
    // that was taken over. Such a file counts from the other state.
    const apart = new Set(found.against);
    const files = (await differences(pc, top, "diff-tree", from, other)).filter((file) => apart.has(file.path));
    const env = { GIT_INDEX_FILE: index };
    await must(pc, top, ["read-tree", from], undefined, { env });
    await setEntries(pc, top, files, "after", env);
    const tree = (await must(pc, top, ["write-tree"], undefined, { env })).trim();
    return combineFrom(pc, room, top, await commitTree(pc, top, tree, [], "지난번에 넣은 것"), now, tip);
  };
  /** One try to bring the team's work into the user's folder. undefined: the
   * folder changed meanwhile. */
  const takeOver = async (
    pc: Computer,
    at: Open,
    place: Place,
    now: Look,
    keep: string,
    tip: string,
  ): Promise<TeamTaken | undefined> => {
    const { room, saved } = at;
    const { top } = place;
    const { against, changes } = await combine(pc, at, now.tree, tip, `${keep}.index`);
    if (against.length) return { ok: false, files: 0, conflicts: against };

    const skipped = changes.filter(({ before, after }) => foreign(before) || foreign(after)).map((file) => file.path);
    const files = changes.filter((file) => !skipped.some((name) => `${file.path}/`.startsWith(`${name}/`)));
    const pick = (which: (file: Difference) => boolean) => files.filter(which).map((file) => file.path);
    const fresh = pick(({ before }) => absent(before)),
      removed = pick(({ after }) => absent(after)),
      changed = pick(({ before, after }) => !absent(before) && !absent(after));
    // On Windows "readme.md" makes room for "README.md".
    const fold = (name: string) => (pc.path === path.win32 ? name.toLowerCase() : name);
    // What the user's own Git never had would be nowhere any more.
    const has = new Set([...names(await must(pc, top, ["ls-files", "-z"])), ...fresh].map(fold));
    const kept = removed.filter((name) => !has.has(fold(name)));
    const gone = removed.filter((name) => has.has(fold(name)));
    const old = [...gone, ...changed];
    const there = await pc.sizes(top, old);
    const held = [
      // A sparse folder does not have them all.
      ...old.filter((name) => !there.has(name)),
      ...[...old, ...fresh].filter((name) => name.includes("\n") || now.locked.includes(name)),
    ];
    if (held.length) return { ok: false, files: 0, held };
    const outcome = { ok: true, files: old.length + fresh.length, ...filled({ kept, skipped }) };
    if (!outcome.files) return outcome;

    const from = pc.path.join(room, APPLY);
    const write = async (list: string[], ...settings: string[]) => {
      if (list.length)
        await must(
          pc,
          from,
          [...settings, "checkout-index", "-f", "-q", "-z", "--stdin"],
          "바뀐 파일을 준비하지 못했습니다.",
          { input: listed(list), timeoutMs: SLOW },
        );
    };
    await write([...changed, ...fresh]);
    if (pc.path === path.win32) {
      // A file keeps the line ends it has in the folder, and a script that
      // starts with "#!" works only with LF.
      const written = await matching(from, [...changed, ...fresh], /\r\n/);
      const ours = fresh.filter((name) => written.has(name)),
        theirs = changed.filter((name) => written.has(name));
      const crlf = await matching(top, theirs, /\r\n/);
      const scripts = saved.lf ? ours : await matching(from, ours, /^#!/);
      const plain = [...theirs.filter((name) => !crlf.has(name)), ...scripts];
      // Git leaves a file alone that is as its index says.
      await Promise.all(plain.map((name) => fs.rm(path.join(from, name))));
      await write(plain, "-c", LF);
    }
    const going = new Set(gone.map(fold)),
      emptied = new Set(gone.flatMap((name) => above(fold(name))));
    const free = fresh.filter((name) => {
      const own = fold(name);
      return !going.has(own) && !emptied.has(own) && !above(own).some((folder) => going.has(folder));
    });
    const stay = pc.path.join(top, saved.inside);
    // The user may have gone on working in the meantime.
    const still = async () => (await lookAgain(pc, place, now.env)).tree === now.tree;
    saved.writing = { tip, keep };
    await save(at);
    const stands = await pc.put({ top, stay, from, keep, gone, changed, fresh, free, still });
    if (stands?.conflicts.length || stands?.held.length) return { ok: false, files: 0, ...filled(stands) };
    return stands && outcome;
  };
  /** Settles a write into the user's folder that was cut off, because Harbor
   * ended or the connection was lost: it is complete after all, or taken back. */
  const recover = async (pc: Computer, at: Open) => {
    const { room, saved } = at;
    if (!saved.writing) return;
    const { tip, keep } = saved.writing;
    if (await pc.takeBack({ top: saved.repository, from: pc.path.join(room, APPLY), keep })) saved.applied = tip;
    delete saved.writing;
    await save(at);
    await pc.wipe(pc.path.dirname(keep)).catch(() => {});
  };

  /** Removes what a repository knows of a team. Returns the branches that are
   * left because it cannot be reached. A branch that the user has open stays. */
  const forget = async (team: TeamRef, pc: Computer, saved?: Saved): Promise<string[]> => {
    const all = (saved?.copies || []).map((name) => branchOf(team, name));
    if (!(await pc.ready())) return all;
    const short = teamShort(team.teamId);
    const dir = saved ? await pc.reach(saved.gitDir, short) : await gitFolder(pc, team.cwd);
    if (!dir) return saved && (await pc.drive(saved.gitDir)) !== saved.drive ? all : [];
    // The project's own folder may be gone.
    const there = (...args: string[]) => git(pc, dir, ["--git-dir", dir, "--work-tree", dir, ...args]);
    const list = await there("worktree", "list", "--porcelain");
    if (list.code) return all;
    for (const [, folder] of list.out.matchAll(/^worktree (.+)$/gm))
      if (inRoom(folder) && folder.split(/[\\/]/).at(-2) === short)
        await there("worktree", "remove", "--force", "--force", folder);
    const { out } = await there("for-each-ref", "--format=%(refname)", `refs/heads/${branchOf(team, "")}`);
    const branches = out.split("\n").filter(Boolean);
    if (branches.length) await there("branch", "-q", "-D", ...branches.map((ref) => ref.slice("refs/heads/".length)));
    return [];
  };
  /** Removes a team's copies and branches. Returns the branches that are left. */
  const clear = async (team: TeamRef): Promise<string[]> => {
    const pc = computer(team.hostId);
    const room = await pc.find(team);
    const saved = room ? await load(pc, room, team) : undefined;
    opened.delete(team.teamId);
    if (room && saved) {
      await recover(pc, { pc, room, saved });
      // The record goes last: a program can still hold one of the copies.
      for (const name of [...saved.copies, APPLY]) await pc.wipe(pc.path.join(room, name));
    }
    const left = await forget(team, pc, saved);
    if (room) await pc.wipe(room);
    return left;
  };
  /** The team's record, and at the first time what it stands for: the folder
   * as it is now, as a commit. */
  const begin = async (team: TeamRef, pc: Computer, found: Project, room: string): Promise<Saved> => {
    const { top, inside, head } = found;
    const { tree, left, locked, lf } = await withDesk(pc, room, async (desk) => {
      const now = await lookAt(pc, found, desk);
      return { ...now, lf: await hasPlainEnds(pc, top, now.env) };
    });
    // Without a commit everything is compared with an empty tree.
    const headTree = (await must(pc, top, head ? ["rev-parse", `${head}^{tree}`] : ["mktree"])).trim();
    const base =
      head && tree === headTree ? head : await commitTree(pc, top, tree, head ? [head] : [], "팀이 시작할 때의 폴더");
    const uncommitted = (await differences(pc, top, "diff-tree", headTree, tree))
      .filter(({ after }) => !absent(after) && !foreign(after))
      // Those that Git has never seen come first.
      .sort((a, b) => Number(absent(b.before)) - Number(absent(a.before)))
      .map((file) => file.path);
    const gitDir = (await gitFolder(pc, top))!;
    const [modules, seen] = await Promise.all([
      git(pc, top, ["config", "-z", "--file", ".gitmodules", "--get-regexp", "\\.path$"]),
      // New files elsewhere in the repository are not the user's choice.
      inside ? git(pc, top, ["status", "--porcelain", "-z", "--no-renames", "--ignore-submodules=all"], COUNT) : undefined,
    ]);
    const nested = names(modules.out).map((line) => line.slice(line.indexOf("\n") + 1));
    const checkedOut = await pc.sizes(top, nested.map((name) => `${name}/.git`));
    const outside = names(seen?.out || "")
      .filter((line) => line.startsWith("?? "))
      .map((line) => line.slice(3))
      .filter((name) => !name.startsWith(`${inside}/`) && !`${inside}/`.startsWith(name));
    const missing = [
      ...left.map(inWords),
      ...locked.map((name) => `${name} (읽을 수 없음)`),
      ...nested.filter((name) => checkedOut.has(`${name}/.git`)).map((name) => inWords({ path: name, why: "repository" })),
      ...outside.map((name) => `${name} (고른 폴더 밖의 새 파일)`),
    ];
    if (missing.length > NAMED) missing.push(`그 밖에 ${missing.splice(NAMED).length}개`);
    // A start that was cut off may have left the branch at another state.
    await dropCopy(pc, top, pc.path.join(room, SHARED));
    await git(pc, top, ["branch", "-q", "-D", branchOf(team, SHARED)]);
    return {
      version: 1,
      team: team.teamId,
      repository: top,
      inside,
      gitDir,
      drive: await pc.drive(gitDir),
      base,
      missing,
      uncommitted: uncommitted.slice(0, UNCOMMITTED),
      lf,
      copies: [],
      left: {},
    };
  };

  return {
    async look(hostId, cwd): Promise<CodeState | undefined> {
      const pc = computer(hostId);
      const found = await project(pc, cwd);
      if (!found) return;
      const { top, inside, branch, head } = found;
      const status = ["status", "--porcelain", "-z", "--no-renames", "--untracked-files=no", "--ignore-submodules=dirty"];
      const changed = await Promise.all([
        git(pc, top, status, COUNT),
        git(pc, cwd, ["ls-files", "-o", "-z", "--exclude-standard"], COUNT),
      ]).catch(() => []);
      return {
        repository: top,
        inside,
        ...(branch ? { branch } : {}),
        head,
        changed: changed.reduce((sum, { out }) => sum + out.split("\0").length - 1, 0),
      };
    },

    prepare: (team) =>
      inTurn(team.teamId, async () => {
        const pc = computer(team.hostId);
        const found = await project(pc, team.cwd);
        if (!found) throw new Error("Git 프로젝트가 아니거나 Git이 없어 사본을 만들 수 없습니다.");
        const room = (await pc.find(team)) || (await pc.room(team, found.top));
        const known = await load(pc, room, team);
        try {
          const saved = known || (await begin(team, pc, found, room));
          const { folder, branch } = await copyOf(team, enter(team, room, saved), SHARED);
          return {
            repository: saved.repository,
            base: saved.base,
            branch,
            shared: pc.path.join(folder, saved.inside),
            missing: saved.missing,
            ...filled({ uncommitted: saved.uncommitted }),
          };
        } catch (error) {
          // Perhaps nobody tries again: nothing half made stays behind.
          if (!known) await clear(team).catch(() => {});
          throw error;
        }
      }),

    copy: (team, member) =>
      inTurn(team.teamId, async () => {
        const at = await open(team);
        const { folder, branch } = await copyOf(team, at, copyName(member.id));
        return { cwd: at.pc.path.join(folder, at.saved.inside), branch };
      }),

    refresh: (team, member, marked, aside) =>
      inTurn(team.teamId, async () => {
        const at = await memberCopy(team, member);
        const { pc, folder } = at;
        let { against } = await settle(pc, folder, at.branch, "하던 일");
        if (aside) {
          const away = await putAside(team, at, aside, against.length > 0);
          if (away) return { state: "updated" as const, aside: away };
        }
        if (!against.length) {
          const tip = await sharedTip(team, at);
          if (await contains(pc, folder, tip, "HEAD")) return { state: "current" as const };
          against = await bring(pc, folder, tip, marked);
        }
        return against.length ? { state: "conflict" as const, conflicts: against } : { state: "updated" as const };
      }),

    deliver: (team, member, message) =>
      inTurn(team.teamId, async (): Promise<Delivery> => {
        const at = await memberCopy(team, member);
        const { pc, folder } = at;
        const text = message.trim().slice(0, 4000) || "팀 작업";
        const settled = await settle(pc, folder, at.branch, text);
        const { left } = settled;
        let { against } = settled;
        const answer = (delivery: Delivery, again = false) => withLeft(at, copyName(member.id), delivery, left, again);
        const tip = await sharedTip(team, at);
        if (!against.length) {
          if (await contains(pc, folder, "HEAD", tip)) {
            const done = await untold(at, folder, tip, text);
            if (!done) return answer({ state: "nothing", files: [] });
            const files = await compare(pc, folder, done.before, done.commit);
            const delivery = await answer({ state: "merged", commit: done.commit, files }, true);
            told.add(done.commit);
            return delivery;
          }
          against = await bring(pc, folder, tip);
        }
        if (against.length) return answer({ state: "conflict", files: [], conflicts: against });
        // A member may have committed a repository itself.
        const inside = await leaveRepositories(pc, folder, await differences(pc, folder, "diff-tree", tip, "HEAD"));
        if (inside.length) await commitCopy(pc, folder, text);
        left.push(...inside);
        const head = await commitAt(pc, folder, "HEAD");
        const files = await compare(pc, folder, tip, head);
        if (!files.length) return answer({ state: "nothing", files });
        const shared = await copyOf(team, at, SHARED);
        const commit = await commitTree(pc, folder, "HEAD^{tree}", [tip, head], text);
        // Nobody works in the shared copy: whatever lies there gives way.
        const moved = await git(pc, shared.folder, ["checkout", "-q", "-f", "-B", shared.branch, commit], {
          timeoutMs: SLOW,
        });
        // A file that a running check holds open is written with the next work.
        if (moved.code && (await sharedTip(team, at)) !== commit) throw failure("팀의 사본에 넣지 못했습니다.", moved);
        const delivery = await answer({ state: "merged", commit, files });
        told.add(commit);
        return delivery;
      }),

    async inHand(team, member) {
      const { pc, room, saved } = await open(team);
      const name = copyName(member.id);
      if (!saved.copies.includes(name)) return [];
      const folder = pc.path.join(room, name);
      return withDesk(pc, room, async (desk) => {
        const from = await must(pc, folder, ["merge-base", "HEAD", branchOf(team, SHARED)]);
        const now = await lookAt(pc, { top: folder, inside: "" }, desk, { apart: true });
        return compare(pc, folder, from.trim(), now.tree, now.env);
      });
    },

    async changes(team) {
      const at = await open(team);
      return compare(at.pc, at.saved.repository, at.saved.base, await sharedTip(team, at));
    },

    async difference(team, name) {
      const at = await open(team);
      const { pc, saved } = at;
      const how = ["-r", "-p", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-color"];
      const { out } = await git(
        pc,
        saved.repository,
        ["--literal-pathspecs", "diff-tree", ...how, saved.base, await sharedTip(team, at), "--", name],
        { cut: true, limit: DIFFERENCE + 1 },
      );
      if (/^Binary files .* differ$/m.test(out.split("\n@@", 1)[0])) return "이진 파일입니다";
      if (Buffer.byteLength(out) <= DIFFERENCE) return out;
      return `${out.slice(0, out.lastIndexOf("\n"))}\n… 여기까지만 보입니다. 전체는 팀의 사본에서 보세요.`;
    },

    async apply(team) {
      const at = await open(team);
      const { room, saved } = at;
      const pc = having(computer(team.hostId), "core.sparseCheckout=false");
      const place = { top: saved.repository, inside: saved.inside };
      const work = async (): Promise<TeamTaken> => {
        const tip = await sharedTip(team, at);
        await recover(pc, at);
        /** What became of the write is certain. */
        const close = async (taken = false) => {
          if (taken) saved.applied = tip;
          delete saved.writing;
          await save(at);
        };
        try {
          return await withDesk(pc, room, async (desk) => {
            let now = await lookAt(pc, place, desk, { all: true });
            for (let tries = 0; tries < 3; tries++) {
              const outcome = await takeOver(pc, at, place, now, pc.path.join(desk, `keep-${tries}`), tip);
              await close(outcome?.ok);
              if (outcome) return outcome;
              now = await lookAgain(pc, place, now.env);
            }
            throw new Error("폴더의 파일이 계속 바뀌고 있어 넣지 못했습니다. 잠시 뒤 다시 하세요.");
          });
        } catch (error) {
          if (saved.writing && !(error instanceof HalfWritten)) await close();
          throw error;
        } finally {
          // As long as it is not certain, the new contents are needed.
          if (!saved.writing) await dropCopy(pc, saved.repository, pc.path.join(room, APPLY)).catch(() => {});
        }
      };
      // Two teams of one project must not write into it at the same time.
      return inTurn(`${team.hostId}|${saved.repository}`, () => inTurn(team.teamId, work));
    },

    remove: (team) =>
      inTurn(team.teamId, async () => {
        // A server that was taken out of Harbor cannot be reached any more.
        return deps.host(team.hostId) ? clear(team) : [];
      }),
  };
}
