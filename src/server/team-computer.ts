import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { TeamRef } from "./team-ports.js";
import {
  onServer,
  projectEnvironment,
  readable,
  scriptOnServer,
  teamShort,
  wipeHere,
  type Ran,
  type RunOptions,
  type TeamComputers,
} from "./team-shell.js";

/** For a command that reads or writes a whole project. */
export const SLOW = 15 * 60000;
const LISTS = 64 * 1024 * 1024;

// No hook and no signature of the user's, nothing left running in the
// background that keeps a folder open, no change to the project's settings.
const SETTINGS = [
  "core.hooksPath=/dev/null",
  "core.fsmonitor=false",
  "core.splitIndex=false",
  "core.safecrlf=false",
  "core.quotePath=false",
  "commit.gpgSign=false",
  "gc.auto=0",
  "maintenance.auto=false",
  "rerere.enabled=false",
  "submodule.recurse=false",
  "merge.autoStash=false",
  "worktree.useRelativePaths=false",
  // Several processes write the files of a big project; older ones ignore it.
  "checkout.workers=4",
].flatMap((setting) => ["-c", setting]);
const ENVIRONMENT = {
  GIT_AUTHOR_NAME: "Harbor",
  GIT_AUTHOR_EMAIL: "team@harbor.invalid",
  GIT_COMMITTER_NAME: "Harbor",
  GIT_COMMITTER_EMAIL: "team@harbor.invalid",
  // Without this even `git status` may write the user's index.
  GIT_OPTIONAL_LOCKS: "0",
  GIT_TERMINAL_PROMPT: "0",
  LC_ALL: "C",
};

export type GitOptions = RunOptions & { env?: Record<string, string> };
type Folders = {
  /** The user's project. */
  top: string;
  /** Where the new contents lie, by the same names. */
  from: string;
  /** Takes the originals and what is needed to take the write back. */
  keep: string;
};
/** What goes into the user's folder. All names are below `top`. */
export type Put = Folders & {
  /** The folder the user chose: it stays, even empty. */
  stay: string;
  gone: string[];
  changed: string[];
  fresh: string[];
  /** Those of `fresh` whose place must be free already. For the others
   * something of `gone` makes room. */
  free: string[];
  /** Whether the folder is as it was when the new contents were made. Asked
   * once the originals are kept, so that a later change shows against them. */
  still(): Promise<boolean>;
};
/** What stands against a write. */
export type Against = {
  /** The user has something in the place of a new file. */
  conflicts: string[];
  /** Cannot be written: another program has them, no permission, or a new
   * file inside a linked folder. */
  held: string[];
};
/** A write after which perhaps not all is new and not all as before. The
 * originals have to stay until it is taken back. */
export class HalfWritten extends Error {
  constructor(what: string, keep: string, why: string) {
    super(`${what} 원래 파일은 ${keep}에 있습니다. ${why}`.trim());
  }
}
const STUCK = "파일을 쓰다가 멈췄고 일부는 되돌리지 못했습니다.";
const nothingWritten = (why: string) =>
  new Error(`파일을 쓰지 못해 아무것도 바꾸지 않았습니다. ${why}`.trim());

/** What is different between this computer and a server. */
export interface Computer {
  path: path.PlatformPath;
  /** Whether Git is there and new enough. */
  ready(): Promise<boolean>;
  git(cwd: string, args: string[], options?: GitOptions): Promise<Ran>;
  /** The folder of this team's copies, if there is one. */
  find(team: TeamRef): Promise<string | undefined>;
  /** Makes it. */
  room(team: TeamRef, repository: string): Promise<string>;
  read(file: string): Promise<string | undefined>;
  write(file: string, text: string): Promise<void>;
  make(folder: string): Promise<void>;
  /** Removes something in a team's own folder; links are not followed. */
  wipe(target: string): Promise<void>;
  unlock(file: string): Promise<void>;
  /** The sizes of those files that are there, and when they were written. */
  sizes(folder: string, names: string[]): Promise<Map<string, { size: number; at: number }>>;
  /** Makes a folder with a copy of an index, to work on apart from it. */
  desk(gitDir: string, folder: string): Promise<void>;
  /** Writes into the user's folder: everything, or nothing. Returns what
   * stands against it, or undefined when the user changed something
   * meanwhile. In both cases nothing was written. */
  put(job: Put): Promise<Against | undefined>;
  /** Takes back a write that was cut off in the middle. What the user has
   * changed since stays. True: it has come to its end after all, as it does on
   * a server without us, and everything is written. */
  takeBack(job: Folders): Promise<boolean>;
  /** Where the Git folder is that knows this team's copies: at its place, or
   * where it is now that somebody renamed a folder on the way to it. */
  reach(gitDir: string, short: string): Promise<string | undefined>;
  /** The drive a folder lies on, or would lie on. */
  drive(folder: string): Promise<string>;
}

/** Folders of our own copies, on this computer and on servers. */
const ROOM = /[\\/](team-work|\.harbor-team|\.harbor[\\/]team[\\/]work)[\\/][0-9a-f]{8}([\\/]|$)/;
export const inRoom = (folder: string) => ROOM.test(folder) && !folder.split(/[\\/]/).includes("..");
const foreign = () => new Error("팀 폴더가 아닌 곳은 지우지 않습니다.");

/** Git 2.25 is what Ubuntu 20.04 has; older ones lack half of what we need. */
const usable = (version: string) => {
  const [, major, minor] = /git version (\d+)\.(\d+)/.exec(version) || [];
  return Number(major) > 2 || (Number(major) === 2 && Number(minor) >= 25);
};
const isFolder = (folder: string) => fs.stat(folder).then((s) => s.isDirectory(), () => false);
const there = (file: string) => fs.lstat(file).catch(() => undefined);
/** A file's folders, from the top down. */
export const above = (name: string) => {
  const parts = name.split("/").slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
};

/** As many as Node has threads for files. */
const AT_ONCE = 4;
/** Does something for each, several at once: on Windows a file is slow to open,
 * whatever is in it. After a failure no other begins. */
export async function each<T>(list: T[], work: (one: T) => Promise<unknown>) {
  const rest = list.values();
  const errors: unknown[] = [];
  const run = async () => {
    for (const one of rest) {
      if (errors.length) return;
      await work(one).catch((error) => errors.push(error));
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, run));
  if (errors.length) throw errors[0];
}

/** What a file holds, or where a link leads; nothing for a folder. */
const contentOf = async (file: string) => {
  const info = await there(file);
  if (info?.isSymbolicLink()) return fs.readlink(file, "buffer");
  if (info?.isFile()) return fs.readFile(file);
};
/** Copies a file, or a link itself, to a free place. When it is cut off the
 * beginning of the file is there; with `copyFile` it could be anything. */
async function duplicate(from: string, to: string) {
  const info = await fs.lstat(from);
  await fs.mkdir(path.dirname(to), { recursive: true });
  if (info.isSymbolicLink()) return fs.symlink(await fs.readlink(from), to);
  await fs.writeFile(to, await fs.readFile(from), { flag: "wx", mode: info.mode });
  if (process.platform !== "win32") await fs.chmod(to, info.mode);
}
/** Gives a file the content of another one where it lies, so that its rights
 * and other names stay. A link is replaced, not followed. */
async function lay(from: string, to: string) {
  const [source, target] = await Promise.all([fs.lstat(from), there(to)]);
  if (!source.isFile() || !target?.isFile()) {
    if (target) await fs.unlink(to);
    return duplicate(from, to);
  }
  const content = await fs.readFile(from);
  const open = await fs.open(to, "r+");
  try {
    // In this order the file is at no time empty.
    await open.writeFile(content);
    await open.truncate(content.length);
    if (process.platform === "win32") return;
    const now = (await open.stat()).mode;
    await open.chmod(source.mode & 0o111 ? now | ((now & 0o444) >> 2) : now & ~0o111);
  } finally {
    await open.close();
  }
}

/** What a write does, noted beside the originals before it begins. */
type Steps = Pick<Put, "gone" | "changed" | "fresh"> & {
  /** Folders that have to be made for it. */
  made: string[];
};
const EMPTY = Buffer.alloc(0);
/** Whether a file is what is left when `next` was written over `before`, or
 * `before` over `next` again, no matter where that was cut off. */
const ours = (now: Buffer, next = EMPTY, before = EMPTY) =>
  [[next, before], [before, next]].some(([first, second]) => {
    let same = 0;
    while (same < now.length && now[same] === first[same]) same++;
    return (same === now.length && same === first.length) || now.subarray(same).equals(second.subarray(same));
  });
/** Takes a write back, wherever it stopped. What is neither as it was nor as we
 * write it is the user's by now and stays. False: not all is as before. */
async function undo({ top, from, keep }: Folders, { gone, changed, fresh, made }: Steps) {
  let whole = true;
  const step = (names: string[], work: (name: string) => Promise<unknown>) =>
    each(names, (name) => work(name).catch(() => (whole = false)));
  await step(fresh, async (name) => {
    const [now, next] = await Promise.all([top, from].map((folder) => contentOf(path.join(folder, name))));
    if (now && ours(now, next)) await fs.unlink(path.join(top, name));
  });
  for (const folder of [...made].reverse()) await fs.rmdir(path.join(top, folder)).catch(() => {});
  await step([...gone, ...changed], async (name) => {
    const [place, original] = [path.join(top, name), path.join(keep, "old", name)];
    const [now, next, before] = await Promise.all([place, path.join(from, name), original].map(contentOf));
    if (now && (before?.equals(now) || !ours(now, next, before))) return;
    await lay(original, place);
  });
  return whole;
}
/** Another program has the file, or it may not be written. */
const DENIED = /^(EBUSY|EPERM|EACCES|ETXTBSY|EROFS)$/;

export function thisComputer(deps: TeamComputers): Computer {
  const rooms = path.join(deps.data, "team-work");
  const roomOf = (team: TeamRef) => path.join(rooms, teamShort(team.teamId));
  let ready = false;
  const computer: Computer = {
    path,
    async ready() {
      return (ready ||= await computer.git(homedir(), ["--version"]).then((ran) => usable(ran.out), () => false));
    },
    git: (cwd, args, { env, input = "", timeoutMs = 60000, limit = LISTS, cut } = {}) =>
      new Promise((resolve, reject) => {
        const long = process.platform === "win32" ? ["-c", "core.longpaths=true"] : [];
        const child = execFile(
          "git",
          [...SETTINGS, ...long, "-C", cwd, ...args],
          {
            // Windows would run a git.exe that lies in the project first.
            cwd: homedir(),
            env: { ...projectEnvironment(), ...ENVIRONMENT, ...env },
            encoding: "buffer",
            windowsHide: true,
            timeout: timeoutMs,
            maxBuffer: limit,
          },
          (error, stdout, stderr) => {
            const code: unknown = error ? error.code : 0;
            const full = code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
            if (typeof code === "number" || (full && cut))
              // Names come as UTF-8; a file's text may be in the old code page.
              resolve({ code: Number(code) || 0, out: cut ? readable(stdout) : stdout.toString(), err: readable(stderr) });
            else if (full) reject(new Error("Git이 보낸 내용이 너무 큽니다."));
            else reject(new Error(code === "ENOENT" ? "Git을 찾을 수 없습니다." : "Git이 제때 끝나지 않았습니다."));
          },
        );
        child.stdin!.on("error", () => {});
        child.stdin!.end(input);
      }),
    find: async (team) => ((await isFolder(roomOf(team))) ? roomOf(team) : undefined),
    async room(team) {
      await fs.mkdir(roomOf(team), { recursive: true, mode: 0o700 });
      return roomOf(team);
    },
    read: (file) =>
      fs.readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      }),
    async write(file, text) {
      await fs.writeFile(`${file}.new`, text, { mode: 0o600, flush: true });
      await fs.rename(`${file}.new`, file);
    },
    async make(folder) {
      await fs.mkdir(folder, { recursive: true });
    },
    async wipe(target) {
      if (!inRoom(target) || path.relative(rooms, target).startsWith("..")) throw foreign();
      await wipeHere(target);
    },
    // Windows refuses this while the program that made the lock still runs.
    unlock: (file) => fs.unlink(file).catch(() => {}),
    async sizes(folder, names) {
      const found = new Map<string, { size: number; at: number }>();
      await each(names, async (name) => {
        const info = await there(path.join(folder, name));
        if (info) found.set(name, { size: info.size, at: info.mtimeMs });
      });
      return found;
    },
    async desk(gitDir, folder) {
      const from = path.join(gitDir, "index"),
        to = path.join(folder, "index");
      await fs.mkdir(path.join(folder, "objects"), { recursive: true });
      const info = await fs.stat(from).catch(() => undefined);
      if (!info) return;
      await fs.copyFile(from, to);
      // Git believes the time stamp of a file that is older than the index and
      // looks into the others. A copy that is too young would hide a change.
      const older = Math.floor(info.mtimeMs / 1000) - 1;
      await fs.utimes(to, older, older);
    },
    async put(job) {
      const { top, stay, from, keep, gone, changed, fresh, free, still } = job;
      const at = (name: string) => path.join(top, name);
      const old = (name: string) => path.join(keep, "old", name);
      const against: Against = { conflicts: [], held: [] };
      const needed = new Set(fresh.flatMap(above));
      const steps: Steps = { gone, changed, fresh, made: [] };
      let moved = false,
        begun = false,
        failed = "";
      /** One step for each of these files. True: nothing stands against it. */
      const step = async (names: string[], work: (name: string) => Promise<unknown>) => {
        await each(names, (name) =>
          work(name).catch((error: NodeJS.ErrnoException) => {
            if (!DENIED.test(error.code || "")) throw error;
            against.held.push(name);
          }),
        );
        for (const list of Object.values(against)) list.sort();
        return !moved && !against.conflicts.length && !against.held.length;
      };
      /** The user changed something meanwhile. */
      const userWorks = () => {
        moved = true;
        return false;
      };
      const checkPlace = async (name: string) => {
        for (const folder of above(name)) {
          const info = await there(at(folder));
          if (!info) return;
          if (info.isSymbolicLink()) return against.held.push(name);
          if (!info.isDirectory()) return against.conflicts.push(name);
        }
        if (await there(at(name))) against.conflicts.push(name);
      };
      // So all files that cannot be written are named at once.
      const tryOut = async (name: string) => {
        if ((await there(at(name)))?.isFile()) await (await fs.open(at(name), "r+")).close();
      };
      const preserve = async (name: string) => ((await there(at(name))) ? duplicate(at(name), old(name)) : userWorks());
      const begin = async () => {
        if (!(await still())) return userWorks();
        for (const folder of needed) if (!(await isFolder(at(folder)))) steps.made.push(folder);
        await fs.mkdir(keep, { recursive: true });
        await computer.write(path.join(keep, "steps.json"), JSON.stringify(steps));
        return (begun = true);
      };
      const untouched = async (name: string) => {
        const [now, before] = await Promise.all([contentOf(at(name)), contentOf(old(name))]);
        return (now && before?.equals(now)) || userWorks();
      };
      const take = async (name: string) => (await untouched(name)) && fs.unlink(at(name));
      /** Folders that are empty now go too. A link to a folder stays. */
      const tidy = async () => {
        const left = [...new Set(gone.flatMap(above))].filter((folder) => !needed.has(folder));
        for (const folder of left.map(at).reverse())
          if (path.relative(folder, stay).startsWith("..") && (await there(folder))?.isDirectory())
            await fs.rmdir(folder).catch(() => {});
        return true;
      };
      const change = async (name: string) => (await untouched(name)) && lay(path.join(from, name), at(name));
      const create = (name: string) =>
        duplicate(path.join(from, name), at(name)).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "EEXIST") throw error;
          userWorks();
        });
      try {
        const done =
          (await step(free, checkPlace)) &&
          (await step(changed, tryOut)) &&
          (await step([...gone, ...changed], preserve)) &&
          (await begin()) &&
          (await step(gone, take)) &&
          (await tidy()) &&
          (await step(changed, change)) &&
          (await step(fresh, create));
        if (done) return against;
      } catch (error) {
        failed = (error as Error).message;
      }
      if (begun && !(await undo(job, steps)))
        throw new HalfWritten(STUCK, path.join(keep, "old"), failed || against.held.join(", "));
      if (failed) throw nothingWritten(failed);
      return moved ? undefined : against;
    },
    async takeBack(job) {
      const steps = await computer.read(path.join(job.keep, "steps.json"));
      // Without the note nothing was written yet.
      if (steps && (await isFolder(job.top)) && !(await undo(job, JSON.parse(steps) as Steps)))
        throw new HalfWritten(STUCK, path.join(job.keep, "old"), "");
      return false;
    },
    async reach(gitDir, short) {
      const knows = async (dir: string) => {
        const copies = path.join(dir, "worktrees");
        for (const name of await fs.readdir(copies).catch(() => [])) {
          const leads = await fs.readFile(path.join(copies, name, "gitdir"), "utf8").catch(() => "");
          if (leads.includes(`/${short}/`)) return true;
        }
      };
      if (await knows(gitDir)) return gitDir;
      for (let at = gitDir, below = ""; at !== path.dirname(at); at = path.dirname(at)) {
        for (const name of await fs.readdir(path.dirname(at)).catch(() => [])) {
          const dir = path.join(path.dirname(at), name, below);
          if (await knows(dir)) return dir;
        }
        below = path.join(path.basename(at), below);
      }
      return (await isFolder(gitDir)) ? gitDir : undefined;
    },
    async drive(folder) {
      const info = await fs.stat(folder).catch(() => undefined);
      if (info) return String(info.dev);
      const up = path.dirname(folder);
      return up === folder ? "" : computer.drive(up);
    },
  };
  return computer;
}

// $1 the folder the user chose, $2 the team. The copies lie beside the
// repository, so the way there leads up.
const FIND = `d=$1
while [ "$d" != "\${d%/*}" ]; do
  d=\${d%/*}
  if [ -d "$d/.harbor-team/$2" ]; then printf %s "$d/.harbor-team/$2"; exit; fi
done
if [ -d "$HOME/.harbor/team/work/$2" ]; then printf %s "$HOME/.harbor/team/work/$2"; fi`;
const MAKE_ROOM = `umask 077
for p in "\${1%/*}/.harbor-team" "$HOME/.harbor/team/work"; do
  if mkdir -p "$p/$2" 2>/dev/null && [ -w "$p/$2" ]; then
    [ -e "$p/.gitignore" ] || echo '*' > "$p/.gitignore"
    printf %s "$p/$2"
    exit
  fi
done
exit 1`;
// The last team takes the folder beside the repository with it.
const WIPE = `rm -rf "$1" 2>/dev/null || { chmod -R u+w "$1"; rm -rf "$1" || exit 1; }
p=\${1%/*}
case $p in */.harbor-team) [ -n "$(ls "$p")" ] || { rm -f "$p/.gitignore"; rmdir "$p"; };; esac
exit 0`;
const SIZES = `cd "$1" || exit 1
if stat -c %s . >/dev/null 2>&1; then xargs -0 stat -c '%s %Y %n' --; else xargs -0 stat -f '%z %m %N'; fi 2>/dev/null
exit 0`;
// Prints where the Git folder is that knows a team's copies. $1 its place at the
// beginning, $2 the team.
const REACH = `team=$2
knows() { [ -d "$1/worktrees" ] && grep -qs "/$team/" "$1"/worktrees/*/gitdir && printf %s "$1"; }
knows "$1" && exit
at=$1 below=
while [ -n "$at" ]; do
  for e in "\${at%/*}"/* "\${at%/*}"/.[!.]*; do knows "$e$below" && exit; done
  below=/\${at##*/}$below at=\${at%/*}
done
[ ! -d "$1" ] || printf %s "$1"`;
const DRIVE = `d=$1
while [ -n "$d" ] && [ ! -e "$d" ]; do d=\${d%/*}; done
stat -c %d "\${d:-/}" 2>/dev/null || stat -f %d "\${d:-/}"`;
// The first half of a write: the originals are kept. The list on stdin:
// "? name" must be free, "- name" goes, "* name" gets a new content, "+ name"
// is new. $1 the project, $2 room for the list and the originals. Ends with 3
// when something stands against it, on stdout "? name" for what is in the place
// of a new file and "! name" for what cannot be written; with 6 when a file has
// gone meanwhile.
const KEEP = `keep=$2
mkdir -p "$keep/old" && cat > "$keep/list" && cd "$1" || exit 4
place() {
  d=. rest=$1
  while [ "$rest" != "\${rest#*/}" ]; do
    d=$d/\${rest%%/*} rest=\${rest#*/}
    if [ -L "$d" ]; then printf '! %s\\n' "$1"; return; fi
    [ -d "$d" ] || break
  done
  [ -d "$d" ] && d=./$1
  if [ -e "$d" ] || [ -L "$d" ]; then printf '? %s\\n' "$1"; fi
}
while IFS= read -r line; do
  name=\${line#??}
  case $line in
    '? '*) place "$name";;
    '* '*) [ ! -e "./$name" ] || [ -L "./$name" ] || [ -w "./$name" ] || printf '! %s\\n' "$name";;
  esac
done < "$keep/list" > "$keep/against"
if [ -s "$keep/against" ]; then cat "$keep/against"; exit 3; fi
while IFS= read -r line; do
  name=./\${line#??}
  case $line in '- '*|'* '*)
    [ -e "$name" ] || [ -L "$name" ] || exit 6
    mkdir -p "$keep/old/\${name%/*}" && cp -pP "$name" "$keep/old/$name" || exit 4;;
  esac
done < "$keep/list"
exit 0`;
// How a write is taken back. $1 the project, $2 the new contents, $3 the folder
// of the first half. In its log "- name" is a file that went or got a new
// content, "+ name" something new, each noted before it was done.
const BACK = `trap '' HUP PIPE
export LC_ALL=C
from=$2 keep=$3
# A file keeps its rights and other names; a link is replaced, not followed.
lay() {
  if [ -f "$2" ] && [ ! -L "$2" ] && [ ! -L "$1" ]; then
    cmp -s "$1" "$2" || cat "$1" > "$2" || return 1
    if [ -x "$1" ]; then [ -x "$2" ] || chmod +x "$2"; else [ ! -x "$2" ] || chmod -x "$2"; fi
  else rm -f "$2" && cp -pP "$1" "$2"; fi
}
# Whether $1 is a copy of $2, or one that was cut off in the middle.
copied() {
  if [ -L "$1" ] || [ -L "$2" ]; then [ "$(readlink "$1")" = "$(readlink "$2")" ]
  else [ -f "$1" ] && [ -f "$2" ] && head -c "$(($(wc -c < "$1")))" "$2" | cmp -s - "$1"; fi
}
# The last step first. What is neither as it was nor as we write it is the
# user's by now and stays. Ends with $why, or with 5: not all is as before.
back() {
  sed '1!G;h;$!d' "$keep/log" | {
    while IFS= read -r line; do
      name=\${line#??} old=$keep/old/\${line#??}
      case $line in
        '+ '*)
          if [ -d "$name" ] && [ ! -L "$name" ]; then rmdir "$name" 2>/dev/null || :
          elif copied "$name" "$from/$name"; then rm -f "$name"; fi;;
        *)
          if { [ -f "$name" ] || [ -L "$name" ]; } && ! copied "$name" "$from/$name" && ! copied "$name" "$old"; then :
          else mkdir -p "\${name%/*}" && lay "$old" "$name"; fi;;
      esac || why=5
    done
    exit $why
  }
  exit $?
}`;
// The second half of a write. $4 the folder that stays. Ends with 4: a write
// failed, for the file on stdout, and all is as before; 5: not all is as before;
// 6: the user changed something meanwhile and all is as before. A lost
// connection does not stop it.
const PUT = `${BACK}
stay=$4 why=4
cd "$1" && echo $$ > "$keep/pid" && : > "$keep/log" || exit 4
note() { printf '%s\\n' "$1 $2" >> "$keep/log"; }
above() { [ -d "\${1%/*}" ] || { above "\${1%/*}" && note + "\${1%/*}" && mkdir "\${1%/*}"; }; }
stuck() { printf %s "\${name#./}"; back; }
moved() { why=6; back; }
untouched() {
  if [ -L "$1" ] || [ -L "$keep/old/$1" ]; then [ "$(readlink "$1")" = "$(readlink "$keep/old/$1")" ]
  else cmp -s "$1" "$keep/old/$1"; fi
}
while IFS= read -r line; do
  name=./\${line#??}
  case $line in '- '*)
    untouched "$name" || moved
    note - "$name" && rm -f "$name" || stuck
    d=\${name%/*}
    while [ "$d" != . ]; do
      case "$stay/" in "$d"/*) break;; esac
      rmdir "$d" 2>/dev/null || break
      d=\${d%/*}
    done;;
  esac
done < "$keep/list"
while IFS= read -r line; do
  name=./\${line#??}
  case $line in
    '* '*)
      untouched "$name" || moved
      note - "$name" && lay "$from/$name" "$name" || stuck;;
    '+ '*)
      above "$name" || stuck
      if [ -e "$name" ] || [ -L "$name" ]; then moved; fi
      note + "$name" && cp -pP "$from/$name" "$name" || stuck;;
  esac
done < "$keep/list"
: > "$keep/over"`;
// Takes back a write that was cut off. One that still goes on is waited for, but
// not for ever: another program may have its number by now. Ends with 3: it was
// written completely; 5: not all is as before.
const TAKE_BACK = `${BACK}
cd "$1" 2>/dev/null && [ -e "$keep/log" ] || exit 0
while [ ! -e "$keep/over" ] && kill -0 "$(cat "$keep/pid")" 2>/dev/null && [ -n "$(find "$keep/log" -mmin -10)" ]; do sleep 1; done
[ ! -e "$keep/over" ] || exit 3
echo $$ > "$keep/pid" && touch "$keep/log"
why=0
back`;

/** Git's own words, short, after a sentence the user understands. */
const reasons: [RegExp, string][] = [
  [/No space left on device|Disk quota exceeded/i, "디스크에 자리가 없습니다."],
  [/cannot change to '|can't cd to |cd: .*No such file/, "폴더를 찾을 수 없습니다."],
  [/\.lock': File exists/, "이 폴더에서 다른 Git 작업이 끝나지 않았습니다."],
  [/dubious ownership/, "폴더의 주인이 지금 사용자와 달라서 Git이 열지 않습니다."],
  [/File ?name too long/i, "파일이나 폴더의 이름이 너무 깁니다."],
  [/Permission denied|unable to unlink|Device or resource busy|being used by another process/i, "파일을 쓸 수 없습니다. 다른 프로그램이 열어 두었거나 쓸 권한이 없습니다."],
  [/index file corrupt|bad index file|loose object .* corrupt|object file .* is empty|bad object/, "이 폴더의 Git 기록이 손상되었습니다."],
];
/** The usual reasons in plain words; otherwise the line of Git itself. */
export function failure(what: string, { err }: Ran) {
  const known = reasons.find(([says]) => says.test(err));
  if (known) {
    const file = /(?:unlink|open|write|create|stat)[^\n'"]{0,40}['"]([^\n'"]{1,300})['"]/.exec(err)?.[1];
    return new Error([what, known[1], file && `(${file})`].filter(Boolean).join(" "));
  }
  const lines = err.split("\n").map((line) => line.trim()).filter((line) => line && !/^(hint|warning):/.test(line));
  const line = lines.find((l) => /^(fatal|error):/.test(l)) || lines.pop() || "";
  return new Error(`${what} ${line.slice(0, 300)}`.trim());
}

export function aServer(deps: TeamComputers, hostId: string): Computer {
  const run = (text: string, args: string[], options?: RunOptions) =>
    scriptOnServer(deps, hostId, text, args, options);
  const said = ({ err }: Ran) => err.trim().split("\n").pop()!;
  const must = async (text: string, args: string[], what: string, options?: RunOptions) => {
    const ran = await run(text, args, options);
    if (ran.code) throw failure(what, ran);
    return ran.out;
  };
  // Where the plain Git is missing or too old, the user may have a newer one
  // that only the login shell finds.
  let known: Promise<{ ready: boolean; path?: string }> | undefined;
  const git = () =>
    (known ||= (async () => {
      if (usable((await run("git --version", [])).out)) return { ready: true };
      const login = await run(`"\${SHELL:-/bin/sh}" -lc 'printf "\\nPATH=%s\\n" "$PATH"; git --version'`, []);
      const [, found] = /^PATH=(.+)$/m.exec(login.out) || [];
      return usable(login.out) && found ? { ready: true, path: found } : { ready: false };
    })().catch((error) => {
      known = undefined;
      throw error;
    }));
  return {
    path: path.posix,
    async ready() {
      const { ready } = await git();
      // The user may install one and look again.
      if (!ready) known = undefined;
      return ready;
    },
    async git(cwd, args, { env, ...options } = {}) {
      const { path: found } = await git();
      const words = Object.entries({ ...ENVIRONMENT, ...(found ? { PATH: found } : {}), ...env });
      return onServer(deps, hostId, cwd, ["env", ...words.map((pair) => pair.join("=")), "git", ...SETTINGS, ...args], {
        limit: LISTS,
        ...options,
      });
    },
    find: async (team) => (await run(FIND, [team.cwd, teamShort(team.teamId)])).out || undefined,
    room: (team, repository) =>
      must(MAKE_ROOM, [repository, teamShort(team.teamId)], "서버에 사본을 둘 폴더를 만들지 못했습니다."),
    async read(file) {
      const ran = await run(`[ -e "$1" ] || exit 3; cat "$1"`, [file]);
      if (ran.code && ran.code !== 3) throw failure("서버의 파일을 읽지 못했습니다.", ran);
      return ran.code ? undefined : ran.out;
    },
    async write(file, text) {
      await must(`umask 077; cat > "$1.new" && mv "$1.new" "$1"`, [file], "서버에 파일을 쓰지 못했습니다.", { input: text });
    },
    async make(folder) {
      await must(`mkdir -p "$1"`, [folder], "서버에 폴더를 만들지 못했습니다.");
    },
    async wipe(target) {
      if (!inRoom(target)) throw foreign();
      await must(WIPE, [target], "서버의 사본을 지우지 못했습니다.", { timeoutMs: SLOW });
    },
    async unlock(file) {
      await run(`rm -f "$1"`, [file]);
    },
    async sizes(folder, names) {
      if (!names.length) return new Map();
      const { out } = await run(SIZES, [folder], { input: names.map((name) => `./${name}\0`).join(""), limit: LISTS });
      return new Map(
        out.split("\n").flatMap((line) => {
          const [, size, at, name] = /^(\d+) (\d+) \.\/(.+)$/.exec(line) || [];
          return name ? [[name, { size: Number(size), at: Number(at) * 1000 }] as const] : [];
        }),
      );
    },
    async desk(gitDir, folder) {
      const script = `mkdir -p "$2/objects" && { [ ! -e "$1/index" ] || cp -p "$1/index" "$2/index"; }`;
      await must(script, [gitDir, folder], "프로젝트의 Git 상태를 읽지 못했습니다.");
    },
    async put({ top, stay, from, keep, gone, changed, fresh, free, still }) {
      const lines = (mark: string, names: string[]) => names.map((name) => `${mark} ${name}\n`).join("");
      const list = lines("?", free) + lines("-", gone) + lines("*", changed) + lines("+", fresh);
      const inside = path.posix.relative(top, stay);
      const kept = await run(KEEP, [top, keep], { input: list, timeoutMs: SLOW });
      if (kept.code === 3) {
        const of = (mark: string) => kept.out.split("\n").flatMap((line) => (line.startsWith(mark) ? [line.slice(2)] : []));
        return { conflicts: of("? "), held: of("! ") };
      }
      if (kept.code && kept.code !== 6) throw nothingWritten(said(kept));
      if (kept.code || !(await still())) return;
      const ran = await run(PUT, [top, from, keep, inside ? `./${inside}` : "."], { timeoutMs: SLOW }).catch(
        // It may still be at work there.
        (error: Error) => {
          const what = "서버의 답을 받지 못해 파일이 다 들어갔는지 알 수 없습니다. 다시 한번 넣어 보세요.";
          throw new HalfWritten(what, path.posix.join(keep, "old"), error.message);
        },
      );
      if (ran.code === 6) return;
      if (ran.code && ran.code !== 4) throw new HalfWritten(STUCK, path.posix.join(keep, "old"), said(ran));
      const denied = /Permission denied|busy|not permitted|Read-only file system/i.test(ran.err);
      if (ran.code && !denied) throw nothingWritten(said(ran));
      return { conflicts: [], held: ran.code ? [ran.out] : [] };
    },
    async takeBack({ top, from, keep }) {
      const ran = await run(TAKE_BACK, [top, from, keep], { timeoutMs: SLOW });
      if (ran.code && ran.code !== 3) throw new HalfWritten(STUCK, path.posix.join(keep, "old"), said(ran));
      return ran.code === 3;
    },
    reach: async (gitDir, short) => (await run(REACH, [gitDir, short])).out || undefined,
    drive: async (folder) => (await run(DRIVE, [folder])).out.trim(),
  };
}
