import type { GuardRule } from "./team-ports.js";

/**
 * Commands that wait for the user: publishing, deleting whole folders, ending
 * programs by name, sending things away and, while the team works in copies,
 * changing what is the user's. A net for the usual forms in Bash, cmd and
 * PowerShell, not a wall: a script can hide anything from it.
 *
 * The patterns run in JavaScript on this PC and in Python on a server, with
 * the flag "i" and nothing else. So they use only what both read the same way:
 * no lookbehind, no named groups, and none of \s \w \d \b $, which differ.
 * They walk through a text command by command, and every repetition can be read
 * in one way only: a text of 100 KB must take a moment, not minutes.
 */
const kinds = {
  push: { name: "GitHub에 올리기", why: "puts work where others see it, such as a push or a pull request" },
  github: { name: "GitHub에서 바꾸기", why: "changes something on GitHub" },
  publish: { name: "패키지 배포", why: "publishes a package, an image or a data set" },
  deploy: { name: "서비스에 반영하기", why: "changes a running service or something in a cloud" },
  delete: { name: "폴더째 지우기", why: "deletes more than single files, and not only plain folders inside your own working folder" },
  outside: { name: "작업 폴더 밖의 파일 지우기", why: "deletes files outside your own working folder" },
  link: { name: "사본 밖으로 링크 걸기", why: "links out of your copy, so that cleaning up there would empty what lies behind the link; read it by its full path, and install packages in your own copy" },
  stash: { name: "내 Git stash 건드리기", why: "uses the list of stashes, which all copies share with the user; commit in your copy instead" },
  discard: { name: "Git 기록·변경 버리기", why: "throws away changes, branches or stashes that may not be yours" },
  repository: { name: "내 저장소의 브랜치·설정 바꾸기", why: "changes branches, tags, remotes or settings of the user's repository, which stay when the team is gone; stay on your own branch and look at others with `git show` or `git diff`" },
  user: { name: "내 폴더 바꾸기", why: "changes the user's own folder, where the team only reads; do it in your own copy instead" },
  kill: { name: "프로그램 끄기", why: "ends programs by name or by port, which can hit ones you did not start" },
  admin: { name: "관리자 권한", why: "asks for administrator rights" },
  send: { name: "밖으로 보내기", why: "sends files or data to another computer" },
  restart: { name: "서버 재시작", why: "stops or restarts a service or the whole computer" },
  settings: { name: "컴퓨터 설정 바꾸기", why: "changes settings, installed programs or scheduled jobs of this computer, which outlast the work" },
  keys: { name: "비밀번호·키 보기", why: "reads passwords or keys" },
  harbor: { name: "Harbor 건드리기", why: "reaches into Harbor itself, which runs this team" },
} as const;
type Kind = keyof typeof kinds;

/** What the user reads when a command of this kind waits. */
export const guardNames: Record<string, string> = Object.fromEntries(Object.entries(kinds).map(([id, k]) => [id, k.name]));

/** What is short is read as a whole. */
const SHORT = 300;
const PART_MAX = 600;
/** What in a long command a rule stopped: the user should see it first. The
 * patterns end at the word they look for. */
export function heldPart(command: string, rules: GuardRule[]): string | undefined {
  const text = command.trim();
  if (text.length <= SHORT && text.split("\n").length <= 5) return undefined;
  for (const { pattern } of rules) {
    const found = new RegExp(pattern, "i").exec(text);
    if (!found) continue;
    const at = found.index + found[0].length - 1;
    let from = text.lastIndexOf("\n", at - 1) + 1;
    while (from && /[\\`^]\r?\n$/.test(text.slice(from - 3, from))) from = text.lastIndexOf("\n", from - 2) + 1;
    let to = from;
    for (let quote = ""; to < text.length; to++) {
      const c = text[to]!;
      if (quote) {
        if (c === quote) quote = "";
        continue;
      }
      if (c === '"' || c === "'") quote = c;
      const ends = c === "\n" ? !/[\\`^]\r?$/.test(text.slice(from, to)) : c === ";" || /^(?:&&|\|\|)/.test(text.slice(to, to + 2));
      if (!ends) continue;
      if (to > at) break;
      if (c !== "\n" && c !== ";") to++;
      from = to + 1;
    }
    const part = text.slice(from, to).trim();
    return part.length > PART_MAX ? `${part.slice(0, PART_MAX)}…` : part;
  }
}

// ---- Small parts. Raw strings: a backslash is a backslash, \x60 a backtick ----
const r = String.raw;
const any = (...parts: string[]) => `(?:${parts.join("|")})`;
const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, r`\$&`);
const end = r`(?![\s\S])`;
/** Found nowhere. */
const never = "(?!)";
/** Between two words. A line that ends in \ (Bash), a backtick (PowerShell) or ^ (cmd) goes on. */
const gap = r`(?:[ \t]|[\\\x60^]\r?\n)+`;
/** The same, or between two entries of a list in code: ["git", "push"]. */
const next = r`(?:${gap}["']?|["']?[ \t]*,[ \t\r\n]*\[?[ \t\r\n]*["'])`;
const word = r`(?:"[^"\n]{0,500}"|'[^'\n]{0,500}'|\$\([^()\n]{0,200}\)|(?!\$\()[^ \t\r\n;&|"']){1,1000}`;
/** The name ends here. */
const stop = r`(?![A-Za-z0-9_.-])`;
const wordEnd = r`(?=[ \t\r\n;&|)"'\x60},]|${end})`;
const commandEnd = r`(?=["'\x60)}\]]|[ \t]*(?:[;&|\n\r)}#]|${end}))`;
/** Some of one command. */
const rest = r`[^;&|\n]{0,1000}?`;
/** Up to an option of the same command, over quoted text and line ends. */
const toOption = r`(?:"(?:[^"\\]|\\[\s\S]){0,4000}"|'[^']{0,4000}'|[\\\x60^]\r?\n|[^;&|\n"']){0,1500}?[ \t]`;
/** The folders in front of a program. */
const folders = r`(?:[^ \t\r\n;&|"'(\x60{=]{0,500}[\\/])?`;
/** Options in front of a subcommand. Those in `valued` bring a value. */
const options = (valued: string) => r`(?:${gap}(?:(?:${valued})(?:${gap}|=)${word}|(?!(?:${valued})(?:${gap}|=))--?[A-Za-z][A-Za-z0-9-]*(?:=${word})?)){0,12}`;
const git = r`git(?:\.exe)?["']?${options("-C|-c|--git-dir|--work-tree|--namespace")}`;
const gh = r`gh(?:\.exe)?["']?${options("-R|--repo|--hostname")}${next}`;
const npm = r`(?:npm|pnpm|yarn|bun)(?:\.cmd)?["']?`;
const npx = `(?:npx|bunx|pnpx|${npm}${gap}(?:exec|dlx|x))${options("-p|--package")}${gap}`;
/** Behind the name of a package: npx wrangler@4. */
const version = "(?:@[A-Za-z0-9._^~-]{1,40})?";
/** In front of a method: fs., shutil., require("fs").promises. */
const object = r`\.?(?:[A-Za-z0-9_]{1,40}\.){0,3}`;
/** `npm run release:check` only looks. */
const really = "(?!:(?:check|dry|test|notes|plan|verify))";
const shell = r`(?:(?:ba|z|da)?sh|powershell|pwsh|cmd|iex|Invoke-Expression)(?:\.exe)?(?![A-Za-z0-9_-])`;
const tilde = r`(?:~|\$\{?HOME\}?|\$env:USERPROFILE|%USERPROFILE%)`;
const inHome = r`(?:${tilde}|/root|(?:/home|(?:[A-Za-z]:|/[a-z])?[\\/]{1,2}Users)[\\/]{1,2}[^\\/ \t\r\n"']+)[\\/]{1,2}`;
const profile = r`${inHome}\.(?:bashrc|bash_profile|profile|zshrc|zprofile|gitconfig|npmrc|condarc|ssh[\\/])`;

// ---- Walking through a text ----

/** Behind these a command can begin. */
const cut = r`;&|\n(\x60`;

type Seen = {
  /** Commands that search only name what they look for. True unless said. */
  searches?: boolean;
  /** A commit does more than tell its message. */
  commits?: boolean;
  /** Places where writing down does more than telling. */
  kept?: string;
  /** Commands behind which the rest of the text is somebody else's matter. */
  unless?: string;
};

/**
 * A command that only says, looks for or writes down something. Its words, a
 * commit message or a whole file, may well be "git push". Not when a shell gets
 * them, and not when the file is run after that or lies in `kept`. Takes five
 * groups, from `group` on.
 */
function told({ searches = true, commits = false, kept = never }: Seen, group: number): string {
  const commit = commits ? never : r`git(?:${gap}-[Cc]${gap}${word}){0,3}${gap}commit(?![A-Za-z0-9_-])`;
  const says = any("echo", "printf", "Write-(?:Output|Host)", commit);
  const seeks = any("e?grep", "rg", "findstr", "sls", "Select-String", "man", "which", "Get-Command", `command${gap}-v`, `git${gap}(?:--no-pager${gap})?(?:log|grep|show|help)`, r`sed(?!(?=${toOption}-(?:[a-z]{0,6}i|-in-place))${toOption}["']?${kept})`);
  const words = r`(?:[^\r\n;&|()<>'"\x60$\\]|'[^']*'|"(?:[^"\\\x60$]|\\[\s\S]|\$(?!\())*"|\\[\s\S]|\$(?!\()|<(?![<(])|>(?:&[0-9]|(?!&|[ \t]*["']?${kept})))*`;
  const line = r`[^\r\n;&|()\x60]*`;
  const runs = r`(?:${shell}|(?:source|\.|chmod)[ \t]|\./|python3?[ \t]+(?!-m)|node[ \t]+(?!--test))`;
  // What the text is run by: the name of its file. After a patch any program
  // counts. A text without a file is remembered by its own first line, which no
  // command repeats.
  const path = r`["']?(?:[^ \t\r\n"'<>|;&]*[\\/])?(?=[^ \t\r\n"'<>|;&\\/])`;
  const place = any(r`apply_patch(?![A-Za-z0-9_-])`, r`tee(?:[ \t]+-[a-z-]+)*[ \t]+${path}`, r`[^\r\n]{0,1000}?>{1,2}[ \t]*${path}`, r`[^\r\n<]{0,1000}(?=<<)`);
  const file = r`(?=(?:cat|tee|apply_patch|git)[ \t<][^\r\n;&|]{0,1000}<<)(?=${place}([^ \t\r\n"'<>|;&\\/]+|<<[^\n]*\n[^\n]*|))`;
  const runAfter = (name: number) =>
    r`[^\n]{0,400}\n(?:[^\n]{0,400}\n){0,30}?(?:[^\n]{0,400}[ \t;&|("'\x60])?${runs}[^\n;&|]{0,400}?` + `\\${name}`;
  const heredoc = (quote: string, body: string, group: number) =>
    file +
    r`(?:(?:${commit}${line}\$\([ \t]*)?(?:cat|tee|apply_patch)(?![A-Za-z0-9_-])|${commit})${line}` +
    r`<<-?[ \t]*${quote}([A-Za-z_][A-Za-z0-9_]*)${quote}${line}\r?\n(?:(?!<<-?["']?[A-Za-z_])${body})*?` +
    `\\n[ \\t]*\\${group + 1}(?=[ \\t]*(?:[\\r\\n)]|${end}))(?!${runAfter(group)})`;
  const hereString =
    r`(?:${commit}${line}|(?:Set|Add)-Content${line})?@(["'])[ \t]*\r?\n(?:(?!@["'][ \t]*\r?\n)[\s\S])*?` +
    `\\n\\${group}@${line}(?=[\\r\\n;]|${end}|\\|[ \\t]*(?:(?:Set|Add)-Content|Out-File)(?![A-Za-z0-9_-]))`;
  return (
    r`(?=[ \t{]*[A-Za-z#/@.])[ \t]*(?:(?:then|else|do|\{)[ \t]+){0,3}(?!git${gap}-C${gap}["']?${kept})` +
    any(
      r`(?:#|//|rem[ \t])[^\n]*(?=\n|${end})`,
      r`[^\r\n;&|()\x60"'>#]*[ \t]--help${commandEnd}`,
      r`${searches ? any(says, seeks) : says}(?![A-Za-z0-9_-])${words}(?=[;&\r\n)]|${end}|\|(?![ \t]*(?:sudo[ \t]+)?(?:${shell}|xargs|python3?|node)))`,
      r`(?!${line}[ \t>]["']?${kept})` + any(hereString, heredoc(`["']`, r`[\s\S]`, group + 1), heredoc("", r`(?:[^\x60$]|\$(?!\())`, group + 3)),
    )
  );
}
const step = (cuts: string) => `[^${cuts}]*[${cuts}]`;
/** Over any number of steps to the start of a command that is not only told.
 * What is told is taken whole: (?=(…))\1 does not let go of a part of it again.
 * Takes `GROUPS` groups, from `group` on. */
const GROUPS = 11;
const over = (one: string, group: number, seen: Seen) =>
  `(?:${seen.unless ? `(?!${seen.unless})` : ""}(?=(${told(seen, group + 1)}|))\\${group}${one})*?(?!${told(seen, group + 6)})`;
/** From there to the beginning of any word. */
const toWord = r`(?:[^${cut}]*?[^A-Za-z0-9_.${cut}-])?`;

/** From there to the program that is started. Behind ssh, cmd /c, xargs, VAR=1
 * and the like it counts as well, and in code behind system("…"), run(["…"]) or
 * execSync("…"). */
const starters = any(
  "sudo", "doas", "env", "time", "timeout", "nohup", "nice", "exec", "command", "setsid", "xargs", "parallel", "watch", "trap", "start", "call", "eval",
  "ssh", "sshpass", "su", "wsl", "npx", "bunx", "uvx", `(?:npm|pnpm|yarn|bun)${gap}(?:exec|dlx|x)`, `yarn(?!${gap}(?:add|install|remove|upgrade))`,
  `(?:uv|poetry|pipenv|conda|mamba)${gap}run`, `(?:docker|podman|kubectl)(?:${gap}compose)?${gap}(?:exec|run)`,
  "if", "then", "do", "else", "while", "until", "Invoke-Command", "icm", "Start-Process", "saps", shell,
);
const toProgram =
  any(
    r`(?:[^${cut}]*?[{)])?[ \t]*(?:![ \t]+)?(?:(?:do|then|else)[ \t]+)?`,
    r`[^${cut}]*?(?:system|popen|run|call|check_call|check_output|getoutput|exec|execSync|execFile|execFileSync|spawn|spawnSync)\([ \t]*\[?[ \t]*[fr]?["']`,
  ) +
  r`(?:[A-Za-z_][A-Za-z0-9_]*=[^ \t\r\n;&|]{0,500}[ \t]+){0,5}` +
  r`(?:${folders}${starters}(?![A-Za-z0-9_-])[^${cut}{]{0,1000}?[ \t"'])?${folders}`;

/** In front of a command that runs right here: a block, a shell or a trap that gets
 * it as a text, `if`, `time`, VAR=1 and the like. */
const lead =
  r`(?:[^${cut}]*?\))?[ \t]*(?:(?:(?:try|catch|finally|else|do|then)[ \t]*)?\{[ \t]*)?(?:${any(folders + shell, "trap")}${gap}[^${cut}"']{0,300}["'])?` +
  r`(?:(?:!|if|while|until|do|then|else|time|nohup|exec|env|call|npx|timeout${gap}[0-9a-z.]{1,10}|(?:uv|poetry)${gap}run)[ \t]+|[A-Za-z_][A-Za-z0-9_]*=[^ \t\r\n;&|]{0,500}[ \t]+){0,5}`;

// ---- Which folders may go without asking ----

const slash = r`[\\/]{1,4}`;
/** A folder as commands write it: C:\a b\c, C:/a b/c, /c/a b/c, and ~/c for what lies in a home folder. */
function folder(path = ""): string {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  const drive = /^([A-Za-z]):$/.exec(parts[0] ?? "")?.[1];
  if (parts.length < (drive ? 2 : 1)) return never;
  const names = parts.map((p) => literal(p).replace(/ /g, r`\\?[ ]`));
  if (drive) names[0] = `(?:${drive}:|/(?:cygdrive/|mnt/)?${drive})`;
  const whole = (drive ? "" : r`[\\/]{1,2}`) + names.join(slash);
  const home = drive ? (/^users$/i.test(parts[1]!) ? 3 : 0) : /^(?:home|Users)$/.test(parts[0]!) ? 2 : parts[0] === "root" ? 1 : 0;
  return home && parts.length > home ? any(whole, [tilde, ...names.slice(home)].join(slash)) : whole;
}
/** One name in a path: no variable, no `..`, and never Git's own folder. */
const named = (letters: string) =>
  r`(?!\.{1,2}(?:[\\/ \t\r\n"'\x60;&|),]|${end})|\.git(?![A-Za-z0-9_.-]))[^ \t\r\n"'\x60$%<>|;&(){}\[\]~:\\/,!#^=${letters}]{1,200}`;
const name = named("*?");
/** A name that may hold a *, but does not stand for everything or for Git's own folder. */
const some = r`(?![*?.]{1,200}(?:g(?:it?)?[*?.]{0,200})?(?:[\\/]|${wordEnd}))${named("")}`;
const below = r`(?:${slash}${named("")}){0,40}[\\/]{0,4}`;
/** Folders that tools make again. */
const made = any(
  "dist", "build", "out", "target", "node_modules", r`\.?venv`, "__pycache__", r`\.(?:pytest|mypy|ruff)_cache`, r`\.tox`, r`\.nox`, "htmlcov",
  "coverage", r`\.nyc_output`, r`\.next`, r`\.nuxt`, r`\.svelte-kit`, r`\.turbo`, r`\.parcel-cache`, r`\.gradle`, r`\.ipynb_checkpoints`,
  r`[A-Za-z0-9_.*-]{1,100}\.egg-info`, "cmake-build-[a-z]{1,20}", "test-results", "playwright-report", r`\.?te?mp`,
);
/** What is a file by its name: `rm -rf dist package-lock.json`, `git checkout app.ts`. */
const fileName = r`[^ \t\r\n"'\x60$%*?<>|;&(){}\[\]~:\\/,!#^=]{1,200}\.(?:jsonl?|lock|log|txt|map|tsbuildinfo|pyc|o|obj|tmp|bak|patch|diff|zip|tgz|gz|whl|html|s?css|less|[cm]?[jt]s|[jt]sx|vue|svelte|py|ipynb|md|[ct]sv|out|png|svg|xml|ya?ml|toml|ini|cfg|conf|sql|sh|ps1|bat|cmd|rs|go|java|kt|cs|cpp|[ch]|hpp|rb|php|swift|lua|r)`;
/** What `find` may delete by name in the user's own folder. */
const madeByName = any(
  "__pycache__", r`\*\.py[cod]`, r`\.(?:pytest|mypy|ruff)_cache`, r`\.ipynb_checkpoints`, "node_modules", r`\*\.egg-info`, r`\.DS_Store`,
  r`Thumbs\.db`, r`\*\.(?:tmp|o|obj|class|orig|rej|swp|gcda|gcno)`,
);
const temp = r`(?:(?:/var|/private)?/tmp|(?:[A-Za-z]:|/[a-z])${slash}Users${slash}[^\\/ \t\r\n"';&|]{1,100}${slash}AppData${slash}Local${slash}Temp|%TE?MP%|\$env:TE?MP|\$\{?TMPDIR\}?)`;
const temporary = r`${temp}${slash}(?!tmux)${name}${below}`;
/** $tmp and the like: what a script got from `mktemp`. */
const temporaryVariable = r`\$\{?[A-Za-z_]{0,40}te?mp[A-Za-z_]{0,40}\}?`;

type Found = {
  /** At the beginning of a word anywhere in a command. */
  words?: string[];
  /** Only where a program is started. */
  programs?: string[];
  /** From the beginning of a command. */
  commands?: string[];
  /** From the beginning of a chain of pipes. */
  pipes?: string[];
};

export function guardRules(
  platform: "windows" | "posix",
  place: {
    /** Where the member works. */
    cwd: string;
    /** That is a Git copy Harbor made, not the user's own folder. */
    copies: boolean;
    /** The team's folder for files, as free as the member's own. */
    files?: string;
    /** The user's folder, when the team works in copies of it. */
    user?: string;
    /** How the names of the team's branches begin: "harbor/team-0a1b2c3d/". */
    branches?: string;
    /** Harbor's port, 0 when Harbor is not on that computer. */
    port: number;
    /** Harbor's data folder. */
    data?: string;
  },
): GuardRule[] {
  const windows = platform === "windows";
  const cwd = folder(place.cwd);
  const files = folder(place.files);
  const data = folder(place.data ?? /^(.+?)[\\/]team-work[\\/]/.exec(place.cwd)?.[1]);

  const rules: GuardRule[] = [];
  const add = (id: Kind, pattern: string) => rules.push({ id, why: kinds[id].why, pattern });
  const hold = (id: Kind, { words = [], programs = [], commands = [], pipes = [] }: Found, seen: Seen = {}) => {
    const found = [...commands, ...(words.length ? [toWord + any(...words)] : []), ...(programs.length ? [toProgram + any(...programs)] : [])];
    if (found.length) add(id, `^${over(step(cut), 1, seen)}${any(...found)}`);
    if (pipes.length) add(id, `^${over(step(r`;&\n(\x60`), 1, seen)}${any(...pipes)}`);
  };

  // ---- First, so that the user reads these names when a command does several things ----

  // Harbor's own door and records. Copies and the team's files lie in the data
  // folder too and are free.
  const records = any(
    r`\.harbor[\\/]{1,2}team[\\/]{1,2}turns`,
    r`${data}(?:${slash}(?!team-work|teams-files)[A-Za-z0-9_.*-]|[\\/]{0,2}["']?${wordEnd})`,
  );
  hold(
    "harbor",
    { words: [records, ...(place.port ? [r`(?:localhost|127\.[0-9.]{1,12}|0\.0\.0\.0|\[::1?\]|\*):${place.port}(?![0-9])`] : [])] },
    { searches: false, kept: records },
  );

  const secrets = any(
    r`\.ssh[\\/]{1,2}(?:id_[A-Za-z0-9_-]+(?![A-Za-z0-9_-]|\.pub)|[A-Za-z0-9_.-]+\.pem)`, r`\.aws[\\/]{1,2}credentials`, r`\.netrc`, r`\.git-credentials`, r`\.pgpass`,
    r`\.codex[\\/]{1,2}auth\.json`, r`\.claude[\\/]{1,2}\.credentials\.json`, r`\.gemini[\\/]{1,2}oauth_creds\.json`, r`\.docker[\\/]{1,2}config\.json`, r`\.kube[\\/]{1,2}config`, r`\.config[\\/]{1,2}gh[\\/]{1,2}hosts\.yml`, "/etc/shadow",
    // A project has files of these names too, without anything secret in them.
    r`${inHome}\.(?:npmrc|pypirc)`,
  );
  hold(
    "keys",
    {
      // `ssh -i` and the like only use a key, and looking whether it is there is fine.
      commands: [r`(?:[^${cut}]*?[{)][ \t]+)?(?![ \t{]*(?:(?:if|then|else|do|while|!)[ \t]+){0,3}(?:ssh|scp|sftp|rsync|git|ls|dir|test|\[|stat|chmod|ssh-keygen|ssh-add|Test-Path|Get-Acl)(?![A-Za-z0-9_-]))[^${cut}]*?${secrets}`],
      words: [
        any(
          `gh${gap}auth${gap}(?:token|login|logout|refresh|setup-git)`,
          `gcloud${gap}auth${gap}(?:application-default${gap})?print-[a-z-]*token`,
          `security${gap}(?:find-(?:generic|internet)-password|dump-keychain)`,
          `${git}${gap}credential(?:-[a-z]{1,20})?${gap}(?:fill|get)`,
          "cmdkey", "Get-StoredCredential",
        ) + stop,
      ],
    },
    { searches: false },
  );

  // ---- Out of the house ----
  const dry = r`(?!${rest}[ \t]--dry-run)`;
  hold("push", {
    words: [
      `${git}${next}(?:(?:subtree|lfs|svn)${next})?(?:push|dcommit|send-email)${stop}${dry}`,
      `(?:hg|dvc)${next}push${stop}`,
      `${gh}(?:pr|release|repo|gist)${next}(?:create|new|upload)${stop}${dry}`,
      `glab${next}(?:mr|release)${next}create${stop}`,
    ],
  });
  hold("github", {
    words: [
      gh +
        any(
          `(?:pr|issue|release|repo|workflow|run|secret|variable|label|gist|cache|project|codespace|ssh-key|gpg-key)${next}(?:merge|close|reopen|edit|comment|review|ready|lock|unlock|update-branch|delete|delete-asset|transfer|pin|unpin|develop|rename|archive|unarchive|fork|sync|enable|disable|run|rerun|cancel|set|remove|add)`,
          `(?:issue|label|project|codespace)${next}create`,
        ) +
        stop,
      `${gh}api(?![A-Za-z0-9_-])` +
        any(
          r`(?=${toOption}(?:-X|--method)(?:${gap}|=)?["']?(?:POST|PUT|PATCH|DELETE))`,
          r`(?!${gap}graphql)(?!${toOption}(?:-X|--method)(?:${gap}|=)?["']?GET)(?=${toOption}(?:-f|--(?:raw-)?field|--input)(?:${gap}|=))`,
          r`(?=${gap}graphql[\s\S]{0,3000}?mutation(?![A-Za-z0-9_]))`,
        ),
    ],
  });
  /** A script of the project, by itself or given to what runs it. Checking its syntax is fine. */
  const script = (names: string) => {
    const called = `(?:${names})(?:[-_.](?:prod(?:uction)?|stag(?:e|ing)|live|all|app|web|site|pages|docs|server))?`;
    const ending = r`\.(?:sh|bash|ps1|cmd|bat|py|rb|[cm]?[jt]s)`;
    return (
      r`(?:[^${cut}]*?\{)?${any(lead, r`[ \t]*ssh${gap}[^${cut}"']{0,300}["']`)}` +
      r`(?:(?:${shell}|source|\.|node|tsx|bun|deno|python[0-9.]{0,5}|py|ruby)(?:\.exe)?(?:${gap}(?!(?:-n|--check|--test)${wordEnd})(?:-[^ \t\r\n;&|]*|/{1,2}c|run|Bypass))*${gap}){0,2}["']?` +
      any(r`[^ \t\r\n;&|"'(\x60{=]{0,500}[\\/]${called}(?:${ending})?`, called + ending) +
      `["']?${wordEnd}${dry}`
    );
  };
  /** The same as a target of make and its like. */
  const goal = (names: string) =>
    r`(?:make|just|rake|task)(?!${rest}[ \t]-n${wordEnd})${options("-C|-f|-j|--directory|--file")}(?:${gap}[A-Za-z_][A-Za-z0-9_]*=${word}){0,5}${next}(?:${names})${really}`;
  const valued = "--filter|-F|-w|--workspace|--prefix|--dir|--cwd|-C|--tag|--access|--registry";
  hold("publish", {
    commands: [script("release|publish")],
    words: [
      any("npm", "pnpm", "yarn", "bun", "deno", "jsr", "lerna", "changeset", "nx", "vsce", "ovsx", "poetry", "uv", "flit", "hatch", "pdm", "cargo", "wasm-pack", "dart", "flutter") +
        r`(?:\.cmd)?["']?${options(valued)}(?:${gap}(?:workspace${gap}${word}|run|npm|release|pub|foreach|exec)${options(valued)}){0,4}${next}publish${really}${stop}${dry}`,
      any(
        `${npm}${next}(?:unpublish|deprecate|owner|access|dist-tag)`,
        `${npm}(?:${next}run)?${next}release${really}`,
        `twine${next}upload`,
        r`setup\.py["']?(?:${gap}${word}){0,6}${gap}upload`,
        r`(?:docker|podman|nerdctl|buildah|helm|oras|crane|gem|nuget|choco|pod)(?:\.exe)?["']?${options("-f|--file|-H|--host|--context")}(?:${next}(?:image|manifest|compose|trunk))?${options("-f|--file|-p")}${next}push`,
        r`docker${rest}[ \t]--push`,
        `skopeo${next}copy`,
        r`mvnw?(?:\.cmd)?(?:${gap}${word}){0,10}?${gap}(?:[a-z-]+:)?(?:deploy|perform)`,
        r`gradlew?(?:\.bat)?(?:${gap}${word}){0,8}?${gap}[A-Za-z0-9:_-]{0,100}publish(?!ToMavenLocal)[A-Za-z]{0,60}`,
        `(?:huggingface-cli|hf)${next}(?:upload|upload-large-folder)`,
        `(?:kaggle|anaconda)${rest}${gap}(?:create|version|submit|push|upload)`,
        `wandb${next}sync`,
        `goreleaser${next}release`, `eas${next}(?:submit|update)`,
        goal("release|publish"), `${npx}np${version}`,
      ) +
        stop +
        dry,
      r`${object}(?:push_to_hub|upload_(?:large_)?folder)[ \t]*\(`,
    ],
    programs: [`(?:semantic-release|release-it)${version}${stop}${dry}`],
  });
  hold("deploy", {
    commands: [script("deploy")],
    words: [
      any(
        `(?:kubectl|oc)${options("-n|--namespace|--context|--kubeconfig|-f")}${next}(?:apply|create|delete|replace|patch|edit|scale|autoscale|drain|cordon|uncordon|taint|set|annotate|label|expose|run|cp|rollout${gap}(?:restart|undo|pause|resume))`,
        `(?:terraform|tofu|terragrunt)${options("-chdir")}${next}(?:apply|destroy|import|taint|untaint|run-all|state${gap}(?:rm|mv|push))`,
        `helm${options("-n|--namespace|--kube-context")}${next}(?:install|upgrade|uninstall|delete|rollback)`,
        `pulumi${next}(?:up|update|destroy)`,
        `(?:cdk|sam|copilot|serverless|sls|kamal|eb|dokku)${version}${next}(?:deploy|destroy|remove|rollback|terminate)`,
        `(?:netlify(?:-cli)?|firebase(?:-tools)?|wrangler|railway|fly|flyctl|cap|fab)${version}(?:${gap}${word}){0,3}?${next}(?:deploy|publish|up|down|launch|destroy)`,
        `prisma${version}${gap}migrate${gap}deploy`, `supabase${version}${gap}(?:db${gap}push|functions${gap}deploy)`, `mkdocs${next}gh-deploy`,
        `heroku${next}(?:[a-z]+:(?:destroy|set|unset|push|release|restart|scale|rollback|reset|run)|run|restart)`,
        `gcloud(?:${gap}${word}){1,8}?${gap}(?:deploy|delete|create|update|submit|start|stop|reset|resize|set-iam-policy|add-iam-policy-binding)`,
        `aws(?:${gap}${word}){1,8}?${gap}(?:create|delete|put|update|terminate|run|start|stop|reboot|modify|attach|detach|deploy|publish|invoke|send|reset|register|deregister)-[a-z-]+`,
        `(?:aws${gap}s3|gsutil${options("-o")}|gcloud${gap}storage)${gap}(?:rm|rb|mb|website)`,
        `(?:az|doctl)(?:${gap}${word}){1,8}?${gap}(?:create|delete|update|deploy|start|stop|restart|up|set)`,
        r`ansible-playbook(?!${rest}[ \t](?:--check|--syntax-check|--list-(?:tasks|hosts|tags)|--version))`,
        `docker${next}(?:stack${gap}(?:deploy|rm)|service${gap}(?:create|update|rm|scale)|swarm${gap}[a-z-]+)`,
        `${npm}(?:${next}run)?${next}deploy${really}`, goal("deploy"),
        `gh-pages${version}${gap}-d`,
      ) +
        stop +
        dry,
    ],
    programs: [
      r`vercel(?:\.cmd)?${version}(?:${commandEnd}|${gap}(?:-(?!-?(?:version|help|v|h)${wordEnd})|(?:deploy|promote|rollback|remove|rm|alias)${stop}))`,
      `surge${version}(?:${commandEnd}|${gap}(?!=|(?:list|whoami|token|--?(?:help|version|h|v))${wordEnd}))`,
    ],
  });

  // Another computer: host:path with a name of two letters or more, because C: is a drive.
  const elsewhere = r`(?:[A-Za-z0-9_.-]+@[A-Za-z0-9_.\[\]:-]*?|(?:scp|rsync)://|[A-Za-z0-9_.$\{\}-]{2,100}):{1,2}(?![\\/]{2})`;
  /** Behind the last word that is not an option. */
  const noMore = r`(?:${gap}(?:--?[A-Za-z][A-Za-z-]*(?:=${word})?|[0-9&]?>{1,2}(?!>)[ \t]*[^ \t\r\n;&|]+|[0-9]>&[0-9]))*${commandEnd}`;
  const to = (target: string) => r`(?=${rest}(?:["']${target}[^"'\n]{0,1000}["']|[ \t]${target}(?:${word})?)${noMore})`;
  const bucket = "(?:s3|gs|r2|b2|az)://";
  const here = r`(?:[^ \t\r\n/"'@]{1,200}@)?(?:localhost|127\.[0-9.]+|0\.0\.0\.0|\[::1?\]|host\.docker\.internal)(?![A-Za-z0-9_.-])`;
  const writes = r`["']?(?:POST|PUT|PATCH|DELETE)(?![A-Za-z])`;
  /** Programs that talk to a web address, with what makes them send something. */
  const uploads = any(
    r`curl(?:\.exe)?["']?(?!${toOption}(?:-[A-Za-z]{0,8}G|--get)(?![A-Za-z0-9-]))(?=${toOption}` +
      any(
        `(?:-[A-Za-z]{0,8}X|--request)(?:${gap}|=)?${writes}`,
        `--(?:data(?:-raw|-binary|-urlencode|-ascii)?|json|form(?:-string)?|upload-file)(?:${gap}|=)`,
        // The case of a letter is not seen here. So -d counts with a value that
        // looks like data (-D names a file for the headers), -F with a=b (-f has none).
        r`-[A-Za-z]{0,8}d[ \t]*(?:["']?[@{\[$<]|["']?[^ \t\r\n"'-][^ \t\r\n"']{0,500}=|["'][^"'\n]{0,500}[ \t])`,
        r`-[A-Za-z]{0,8}F[ \t]*["']?[A-Za-z0-9_.:\[\]-]{1,100}=`,
        r`-[A-Za-z]{0,8}T[ \t]*["']?(?:-[ \t]|[^ \t\r\n"'-])`,
      ) +
      ")",
    r`wget(?:\.exe)?["']?(?=${toOption}--(?:(?:post|body)-(?:data|file)|method(?:${gap}|=)${writes}))`,
    r`(?:Invoke-WebRequest|Invoke-RestMethod|iwr|irm)(?=${toOption}-(?:Method(?:${gap}|:)${writes}|(?:Body|InFile|Form)(?:${gap}|:)))`,
    r`(?:https?|xh)(?:${gap}--?[A-Za-z][A-Za-z-]*(?:=${word})?){0,6}${gap}(?=${writes}${gap})`,
  );
  const address = r`(?:${toOption}|[ \t])["']?https?://`;
  hold("send", {
    words: [
      `(?:tailscale${gap}(?:serve|funnel|file)|Send-MailMessage)${stop}`,
      r`(?:requests|httpx|axios|session|client)\.(?:post|put|patch|delete)[ \t]*\([ \t\r\n]*(?:url[ \t]*=[ \t]*)?[rf]?["'\x60]https?://(?!${here})`,
      r`fetch[ \t]*\([ \t\r\n]*["'\x60]https?://(?!${here})[\s\S]{0,300}?method["']?[ \t]*:[ \t]*${writes}`,
      r`smtplib\.SMTP`,
    ],
    programs: [
      // Not to this computer, or to an address that cannot be read here.
      r`${uploads}(?:(?=${address}(?!${here}))|(?!${address})(?!${rest}[ \t"']${here}))`,
      r`(?:scp|rsync)(?:\.exe)?["']?${gap}${to(elsewhere)}`,
      any(`aws${gap}s3${gap}(?:cp|mv|sync)`, `gsutil${options("-o")}${gap}(?:cp|mv|rsync)`, `gcloud${gap}storage${gap}(?:cp|mv|rsync)`, `s3cmd${options("-c")}${gap}(?:put|sync)`) + to(bucket),
      `rclone${options("--config")}${gap}(?:copy|sync|move|copyto|moveto|bisync)${to(elsewhere)}`,
      r`azcopy(?:\.exe)?${gap}(?:cp|copy|sync)`,
      r`(?:ssh|ncat|netcat|nc)(?:\.exe)?${gap}(?=${rest}[^<0-9]<[ \t]*(?![<(&]|/dev/null))(?!${rest}${here})`,
      r`ssh(?:\.exe)?${gap}(?=(?:${word}${gap}){0,10}?-[A-Za-z]{0,6}R[ \t]*[0-9A-Za-z_.]*:?[0-9])`,
      r`(?:s|l|t)?ftp(?:\.exe)?(?=${gap}(?!=))`,
      `(?:ngrok|cloudflared|localtunnel|sendmail|msmtp|ssmtp|swaks)(?=${gap}(?!=))`,
      r`(?:mailx?|mutt)(?=${gap}(?!=)${rest}(?:-s[ \t]|@))`,
    ],
    // Into the input of a program on another computer.
    pipes: [r`[^;&\n(\x60]*?\|[ \t]*(?:ssh|ncat|netcat|nc)(?:\.exe)?${gap}(?!-l|-z|${here})`],
  });

  /** Going to a folder. */
  const cd = r`(?:[^${cut}]*?[{"'])?[ \t]*(?:(?:then|do|else)[ \t]+)?(?:cd|chdir|pushd|sl|Set-Location|Push-Location)(?:${gap}(?:/d|--|-(?:Path|LiteralPath))(?=[ \t]))?`;

  // ---- Deleting ----
  const own = any(cwd, r`\$PWD(?![A-Za-z0-9_])`, r`\$\{PWD\}`, r`\$\(pwd\)`, "%CD%");
  /** Where a member may clean up as it likes. */
  const yard = any(own, files);
  const madeBelow = r`(?:${named("")}${slash}){0,20}${made}${below}`;
  const inside = r`(?!-)(?:\.${slash})?` + (place.copies ? any(some + below, madeBelow) : any(madeBelow, r`(?:${name}${slash}){0,20}${fileName}`));
  /** By its full path, so from wherever the shell stands. */
  const always = any(own + slash + inside, files + slash + some + below, temporary, temporaryVariable);
  const mayGo = any(`(?:${own}${slash})?${inside}`, files + slash + some + below, temporary, temporaryVariable);
  const between = r`(?:${gap}|[ \t]*,[ \t]*)`;
  const quiet = r`-(?:ErrorAction|EA|WarningAction)${gap}`;
  // {} + and {} \; belong to `find`, which is looked at on its own.
  const flag = r`--?(?:[A-Za-z][A-Za-z-]*(?::\$?[a-z]+)?)?|\{\}|\+|\\`;
  const switches = r`(?:/{1,2}[A-Za-z](?![A-Za-z0-9_.-])){1,6}`;
  // A folder with a blank in its name is one word all the same.
  const oneName = (/\s/.test(`${place.cwd}${place.files}`) ? r`(?:${yard}|(?!${yard}))` : "") + r`[^ \t\r\n;&|"',]*`;
  /** Each word behind the program is a flag or one of these. */
  const only = (...allowed: string[]) => {
    const fits = r`(?!${quiet})(?=${any(...allowed)}${wordEnd})${oneName}`;
    // In quotes a name may have a blank, then each part has to fit. A quote behind
    // the word ends the text that the whole command stands in.
    const words = any(r`["'](?:${fits}(?:[ \t]+|(?=["'])))+["']`, fits) + r`(?=["']{0,2}(?:[ \t\r\n;&|)}\]\x60,]|${end}))`;
    return r`(?:${between}(?:${quiet}[A-Za-z]+${wordEnd}|[0-9&*]?>{1,2}(?!>)[ \t]*(?:&[0-9]|[^ \t\r\n;&|<>"']+)|${words}))*${commandEnd}`;
  };

  const remove = windows ? "(?:rm|Remove-Item|ri|rd|rmdir|del|erase)" : "rm";
  const recursive = r`(?=${rest}[ \t"'](?:-(?:[fivd]{0,4}r[fivdr]{0,4}|-recursive|rec(?:urse?)?)(?::\$true)?)${wordEnd})`;
  const tree = any(r`${remove}(?:\.exe)?["']?${stop}${recursive}`, r`rimraf(?:\.cmd)?["']?(?=${gap})`);
  const treeInCmd = r`(?:rd|rmdir|del|erase)${stop}(?=${rest}/{1,2}s(?![A-Za-z0-9_.-]))`;
  const trees = windows ? any(tree, treeInCmd) : tree;
  /** The same from Python, JavaScript, Ruby and .NET. A bare word is a variable there. */
  const treeInCode = (free: string) => r`${object}(?:rmtree|rm_rf?|Directory\]::Delete|(?:rmSync|rmdirSync|rm)(?=[^;]{0,500}recursive))[ \t]*\((?![ \t]*r?["']${free}["'][ \t]*[,)])`;

  /** A path that leads out of there. */
  const up = r`(?:[^ \t\r\n"'\x60;&|,]{0,500}[\\/])?\.\.(?:[\\/]|${wordEnd})`;
  const away =
    r`["']?(?!(?:${yard}${slash}|${temporary})(?!${up}))` +
    any(up, r`(?:${tilde}|/)["']?${wordEnd}`, r`${tilde}[\\/]`, ...(windows ? [r`[A-Za-z]:[\\/]`, "/[a-z]/[A-Za-z0-9_]"] : ["/(?!dev/)[A-Za-z0-9_.]"]));

  // A search that finds only things tools make again, or, in a copy, one by
  // name, one below a plain folder, and a list of names that may go.
  const plain = r`(?:${yard}${slash})?${name}${below}`;
  const from = (places: string) => r`(?:${gap}["']?${places}[\\/]{0,2}["']?${wordEnd}){1,5}(?=${gap}[-\\(!])`;
  const anywhere = from(any(r`\.`, plain, yard));
  const listing = "(?:Get-ChildItem|gci|ls|dir)";
  const byName = r`[ \t]-(?:i?name|Filter|Include)${gap}`;
  const madeOnly = r`(?=${rest}${byName}["']?${madeByName}["']?${wordEnd})(?!${rest}${byName}(?:["']|(?!["']))(?!${madeByName}["']?${wordEnd}))`;
  /** A listing that stays there. Where a variable leads, nobody can say. */
  const listsHere = r`${listing}(?=${gap})(?!${rest}[ \t](?!["']?${yard}["']?${wordEnd})(?:${away}|["']?(?!${any(yard, temp, temporaryVariable)})\$))`;
  const search =
    lead +
    (place.copies
      ? any(
          r`find${anywhere}(?=${rest}[ \t]-(?:i?name|i?path|i?regex|empty)${stop})`,
          `find${from(plain)}`,
          `${listsHere}(?=${rest}${byName})`,
          r`${listing}(?:${gap}-(?:(?:Literal)?Path|[A-Za-z0-9]{1,3}))*(?=${gap}(?!-|[0-9&]?>)[^ \t\r\n;&|])${only(flag, mayGo)}`,
        )
      : any(`find${anywhere}`, listsHere) + madeOnly);
  const finds = r`find(?:\.exe)?${gap}${rest}[ \t](?:-delete|-exec(?:dir)?${gap}(?:[^ \t\r\n;&|]{0,200}/)?(?:rm|rmdir))${stop}`;
  const listed = any(r`xargs(?:${gap}(?!git[ \t])${word}){0,12}?${gap}(?:[^ \t\r\n;&|]{0,200}/)?(?:rm|rmdir)${stop}`, ...(windows ? [`${remove}${stop}${recursive}`] : []));
  const listedDeep = r`${toProgram}${listing}(?=${rest}[ \t]-r[a-z]*${wordEnd})`;
  const lose =
    `${git}${gap}` +
    any(
      r`reset${stop}(?=${rest}[ \t]--hard)`,
      r`checkout${stop}(?=${rest}[ \t](?:--|\.|-f|--force)(?:[ \t]|${commandEnd}))`,
      r`restore${stop}(?!${rest}[ \t](?:--staged|-S)(?!${rest}[ \t](?:--worktree|-W)))`,
      r`switch${stop}(?=${rest}[ \t](?:-f|--force|--discard-changes))`,
    );
  /** Git that is told to work in a folder. */
  const gitIn = (where: string) => r`git(?:\.exe)?["']?${gap}(?:${word}${gap}){0,6}?(?:-C|--git-dir|--work-tree)(?:${gap}|=)${where}`;
  const gitElsewhere = `(?=${gitIn(r`(?!["']?(?:\.|(?:\.${slash})?(?!-)${name}${below}|${own}${below})["']?${wordEnd})`)})`;
  const sweep = r`${git}${gap}clean${stop}(?=${rest}[ \t](?:-[A-Za-z]*f|--force))(?!${rest}[ \t](?:-[A-Za-z]{0,4}n[A-Za-z]{0,4}|--dry-run)(?![A-Za-z-]))`;

  hold("delete", {
    programs: [
      `${tree}(?!${only(flag, mayGo)})`,
      ...(windows ? [`${treeInCmd}(?!${only(switches, mayGo)})`] : []),
      // In a copy of its own a member may start over, but not in another folder.
      ...(place.copies ? [gitElsewhere + sweep, r`${sweep}(?=${rest}[ \t]${away})`] : [sweep]),
      // On another computer nothing is one's own.
      r`ssh(?:\.exe)?${gap}(?:[^\n"';&|]{0,500}["'](?:[^"']{0,3000}?[^A-Za-z0-9_."'-])?|[^\n"';&|]{0,500}?[ \t])${trees}(?!${only(flag, temporary)})`,
      any(
        `docker${gap}(?:volume${gap}(?:rm|prune)|(?:system|image|container|builder)${gap}prune)`,
        r`docker(?:-compose|${gap}compose)${rest}${gap}down(?=${rest}[ \t](?:-v|--volumes)(?![A-Za-z-]))`,
        r`(?:conda|mamba|micromamba)${gap}(?:env${gap}remove|remove(?=${rest}[ \t]--all))`,
        r`rsync(?=${rest}[ \t]--delete)`,
        r`robocopy(?=${rest}[ \t]/{1,2}(?:MIR|PURGE))`,
        r`(?:psql|mysql|mariadb|sqlcmd|sqlite3)(?=[^\n]{0,1000}(?:DROP[ \t]+(?:DATABASE|SCHEMA|TABLE)|TRUNCATE))`,
        // Without a WHERE. A file of SQLite is mostly one of the tests.
        r`(?:psql|mysql|mariadb|sqlcmd)(?=[^\n]{0,1000}DELETE[ \t]+FROM[ \t]+[^ \t\r\n;"']{1,200}(?:[ \t]*[;"']|[ \t]*\r?\n|[ \t]*${end}))`,
        r`redis-cli(?=${rest}[ \t]FLUSH(?:ALL|DB))`,
        r`dd(?=${rest}[ \t]of=/dev/)`,
        r`mkfs(?:\.[a-z0-9]+)?`,
        "dropdb", `prisma${version}${gap}migrate${gap}reset`, "wipefs", "diskpart", `vssadmin${gap}delete`, "Format-Volume", "Clear-Disk",
      ) + stop,
      r`format(?:\.com)?${gap}[A-Za-z]:`,
      // Everything in the folder, if only its files.
      r`${remove}(?:\.exe)?${gap}(?:${rest}[ \t])?["']?(?:(?:\.|${yard})${slash})?\*(?:\.\*)?["']?${wordEnd}`,
    ],
    words: [
      treeInCode(mayGo),
      r`${object}dropDatabase[ \t]*\(`,
      any(`(?:rails|rake)${gap}db:(?:migrate:)?(?:drop|reset|purge)`, r`(?:manage\.py|django-admin)${gap}(?:flush|reset_db)`) + stop,
    ],
    commands: [`(?!${search})${toWord}${finds}`],
    pipes: [r`(?!${search})(?:[^;&\n(\x60]*?\|[ \t]*${listed}|${listedDeep}[^;&\n(\x60]*?\|[ \t]*${remove}${stop})`],
  });
  hold("outside", { programs: [r`(?:rm|unlink${windows ? "|Remove-Item|ri|del|erase" : ""})(?:\.exe)?${gap}(?:${rest}[ \t,])?${away}`] });
  // Git in a folder for tests, or in a repository the same text makes, is not the user's.
  const scratch = any(r`${temp}(?![A-Za-z0-9_.-])`, temporaryVariable, r`\$\([ \t]*mktemp`);
  const nobodys = any(r`${cd}${gap}["']?${scratch}`, `${toWord}${git}${next}(?:init|clone)${stop}`);
  if (place.copies) {
    const mayLink = any(mayGo, r`\.[\\/]?`, own);
    hold("link", {
      programs: [
        r`ln${stop}(?=${rest}[ \t]-(?:[a-z]{0,6}s[a-z]{0,6}|-symbolic)${wordEnd})(?!${only(flag, mayLink)})`,
        `mklink(?!${only(switches, mayLink)})`,
        r`(?:New-Item|ni)(?=${rest}[ \t]-(?:Item)?Type(?:${gap}|:)["']?(?:Junction|SymbolicLink|HardLink)${wordEnd})(?!${only(flag, mayLink)})`,
      ],
      words: [r`${object}symlink(?:Sync|_to)?[ \t]*\((?![ \t]*r?["']${mayLink}["'][ \t]*[,)])`],
    });
    hold("stash", { words: [`(?!${gitIn(`["']?${scratch}`)})${git}${next}stash${stop}(?!${next}(?:list|show)${stop})`] }, { unless: nobodys });
  }
  /** How the team's own branches begin. */
  const ours = place.branches ? `(?:refs/heads/)?${literal(place.branches)}` : never;
  const oursAlone = r`${ours}[^ \t\r\n;&|"'*]{1,200}`;
  hold("discard", {
    words: [
      place.copies ? gitElsewhere + lose : lose,
      // Branches, stashes and history are one for all copies and the user's folder.
      `${git}${gap}` +
        any(
          r`branch${stop}(?=${rest}[ \t](?:-[A-Za-z]{0,3}D(?![A-Za-z])|--delete))(?!${only(flag, oursAlone)})`,
          `worktree${gap}(?:remove(?!${only(flag, temporary, temporaryVariable)})|prune)`,
          `stash${gap}(?:drop|clear|pop)`,
          `reflog${gap}(?:expire|delete)`,
          r`gc(?=${rest}[ \t]--prune)`,
          "filter-branch",
          "filter-repo",
          r`update-ref(?=${rest}[ \t]-d)`,
        ) +
        stop,
    ],
  });

  // A plain path means the own folder only while nobody went elsewhere: after
  // `cd ..` it does not, until a `cd` back, or out of the folder just entered.
  const top = r`\$\(git${gap}rev-parse${gap}--show-toplevel\)`;
  const enter = r`${cd}${gap}["']?(?:\.${slash})?(?!-)${name}[\\/]?["']?${wordEnd}`;
  const back = r`${cd}${gap}["']?\.\.[\\/]?["']?${wordEnd}`;
  const one = step(cut);
  const andBack = r`${enter}${one}(?:(?!${cd}${gap})${one}){0,200}?${back}${one}`;
  const afterLeaving = (places: string, what: string) => {
    const home = any(r`${cd}${gap}["']?(?:${places}|${top})${below}["']?${wordEnd}`, r`[ \t]*(?:popd|Pop-Location)${stop}`);
    const leave = r`${cd}(?:${commandEnd}|${gap}(?!["']?(?:-|\.[\\/]{0,2}|(?:\.${slash})?(?!-)${name}${below}|(?:${places}|${top})${below}|${temporary})["']?${wordEnd}))`;
    const atHome = r`(?:${andBack}|(?!${andBack})(?!${leave})${one})*?`;
    const gone = r`${leave}${one}(?:(?!${home})${one})*?`;
    return `^${atHome}(?:${gone}${home}${one}${atHome})*?${gone}${what}`;
  };
  add(
    "delete",
    afterLeaving(
      yard,
      any(
        toProgram + any(`${trees}(?!${only(flag, always)})`, finds),
        toWord + treeInCode(always),
        r`[^${cut}]*\|[ \t]*${listed}`,
        r`${listedDeep}(?:[^${cut}]*\|){1,5}?[ \t]*${remove}${stop}`,
      ),
    ),
  );
  if (place.copies) {
    // The team's folder for files may lie in a repository of the user.
    add("delete", afterLeaving(own, toProgram + sweep));
    add("discard", afterLeaving(own, toProgram + lose));
  }

  // ---- What is the user's, while the team works in copies ----
  if (place.user) {
    // What is the team's or Harbor's may lie in there.
    const theirs = r`(?:\\?["'])?(?!${any(cwd, files, data)}(?:[\\/]|["']?${wordEnd}))${folder(place.user)}(?=[\\/]|["']?${wordEnd})`;
    const inTheirs = r`${theirs}[^ \t\r\n;&|"']{0,300}[\\/]`;

    // Programs that change files, packages or Git in the folder they run in, and what they are told then.
    const tell = (names: string) => `${next}(?:${names})${really}${stop}${dry}`;
    const python = [
      [r`(?:python[0-9.]{0,5}(?:\.exe)?["']?${gap}-m${gap})?pip[0-9.]{0,5}(?:\.exe)?`, tell("install|uninstall")],
      ["uv", tell(`pip${gap}(?:install|uninstall|sync)|add|remove|sync|lock|venv`)],
      ["(?:poetry|pdm|conda|mamba|micromamba)", tell("install|add|remove|update|create|sync|lock")],
    ];
    const others = [
      [r`git(?:\.exe)?`, tell(r`add|am|apply(?!${rest}[ \t]--(?:check|stat))|bisect|checkout|cherry-pick|commit|merge|mv|pull|rebase|reset|restore|revert|rm|submodule${gap}(?:add|update|init|deinit|sync)|switch`)],
      [r`(?:npm|pnpm|yarn|bun)(?:\.cmd)?`, tell(`i|install|ci|add|remove|rm|un|uninstall|update|up|upgrade|link|dedupe|prune|rebuild|audit${gap}fix|(?:run${gap})?(?:build|clean|format|fix)`)],
      [r`(?:make|cargo|go|bundle|composer|dotnet|gradlew?(?:\.bat)?|mvnw?(?:\.cmd)?)`, tell("add|all|assemble|build|clean|compile|fix|fmt|format|generate|get|install|mod|package|remove|require|restore|update")],
      ["(?:yarn|make)", `(?=${commandEnd})`],
    ];
    const placed = "-C|-c|--git-dir|--work-tree|--prefix|--dir|--cwd|--directory|--project|--python|--filter|-F|-w|--workspace";
    const changes = (programs: string[][], where = "") => any(...programs.map(([program, told]) => r`${program}["']?${where}${options(placed)}${told}`));

    // Programs that write to any of the paths behind them, or to the last one.
    const writers = "(?:tee|Tee-Object|mkdir|md|touch|truncate|New-Item|ni|Set-Content|Add-Content|Clear-Content|Out-File|patch|ln|chmod|chown)";
    const movers = "(?:mv|move|Move-Item|mi|ren|Rename-Item)";
    const lastly = (path: string) =>
      any(
        r`(?:s?cp|copy|Copy-Item|cpi|rsync|Expand-Archive|(?:sed|perl)(?=${toOption}-(?:[a-z]{0,6}i|-in-place)))(?:${gap}-${word})*${gap}(?!-)${word}(?:${gap}${word}){0,40}?${gap}(?=["']?${path})${word}${noMore}`,
        r`(?:robocopy|xcopy|copy)(?:\.exe)?(?:${gap}/{1,2}[A-Za-z]{1,3}${wordEnd})*${gap}${word}${gap}["']?${path}`,
      );
    const unpacks = r`(?:tar(?:\.exe)?(?=${gap}[a-z]{0,8}x[a-z]{0,8}${wordEnd}|${rest}[ \t](?:-[a-z]{0,8}x[a-z]{0,8}|--extract)${wordEnd})|unzip)`;
    /** A formatter that puts its result back into the files. */
    const rewrites = r`[^${cut})]*?[ \t]--(?:write|fix)${wordEnd}`;
    const absolute = windows ? r`(?:[A-Za-z]:[\\/]|/(?:[a-z]|tmp|dev)/|[~$%])` : "[/~$]";

    // From a command that goes there until one that goes elsewhere. A bracket
    // that was open before closes it as well.
    const within = r`[^${cut})]*[${cut}]`;
    const relative = r`(?!-|${absolute})[^ \t\r\n;&|"'<>]`;
    const during = (group: number, into: string, elsewhere: string, does: string) =>
      into + within + over(any(within, r`[^${cut})]*\([^()]{0,2000}\)`), group, { commits: true, kept: any(theirs, relative), unless: elsewhere }) + does;
    const leaves = any(r`${cd}(?:${commandEnd}|${gap}["']?(?:-|${absolute}))`, r`[ \t]*(?:popd|Pop-Location)${stop}`);
    const activate = r`activate(?:\.[a-z0-9]{1,5})?["']?${wordEnd}`;
    const conda = r`[ \t]*(?:conda|mamba|micromamba)${gap}activate${gap}`;

    hold(
      "user",
      {
        commands: [
          r`(?:[^${cut}]*?[^${cut}=-])?>{1,2}[ \t]*${theirs}`,
          `(?=[^${cut}]*[ \\t]${theirs})${rewrites}`,
          during(
            1 + GROUPS,
            r`${cd}${gap}${theirs}`,
            leaves,
            any(
              r`(?:[^${cut})]*?[^${cut})=-])?>{1,2}[ \t]*["']?(?:\.${slash})?(?:${name}${slash}){0,20}${fileName}["']?${wordEnd}`,
              rewrites,
              toProgram +
                any(
                  changes([...python, ...others]),
                  r`${movers}(?=${gap})`,
                  r`(?:${writers}|${remove}|rmdir|unlink)(?=${gap})(?!${rest}[ \t]["']?${absolute})`,
                  lastly(relative),
                  r`${unpacks}(?!${rest}[ \t](?:-C|-d|--directory)(?![A-Za-z]))`,
                ),
            ),
          ),
          during(
            1 + 2 * GROUPS,
            any(r`[ \t]*(?:(?:source|\.|call)${gap})?${inTheirs}${activate}`, r`${conda}${theirs}`),
            any(r`[ \t]*(?:(?:source|\.|call)${gap})?(?:[^${cut}]*[\\/])?(?:de)?${activate}`, conda),
            toProgram + changes(python),
          ),
        ],
        programs: [
          r`(?:${writers}|${movers})${stop}(?=[^;&|\n()<]{0,1000}?[ \t]${theirs})`,
          lastly(theirs),
          r`${unpacks}(?=${toOption}(?:-C|-d|--directory)(?:${gap}|=)?${theirs})`,
          changes([...python, ...others], r`(?=${toOption}(?:-[Ctp]|--(?:prefix|dir|cwd|directory|project|python|target|git-dir|work-tree))(?:${gap}|=)${theirs})`),
        ],
        words: [
          r`(?:-o|--out[a-z-]{0,20}|-OutFile|-Destination(?:Path)?|--target-directory)(?:${gap}|=|:)${theirs}`,
          r`${inTheirs}(?:pip[0-9.]{0,5}|python[0-9.]{0,5}(?:\.exe)?["']?${gap}-m${gap}pip)(?:\.exe)?["']?${gap}(?:install|uninstall)${stop}`,
          r`${object}(?:write|append)File(?:Sync)?[ \t]*\([ \t]*\x60?${theirs}`,
          r`open[ \t]*\([ \t]*[rf]?${theirs}[^"'\n]{0,500}["'][ \t]*,[ \t]*\\?["'](?:[wax]|r[bt]?\+)`,
        ],
      },
      { kept: theirs },
    );
  }
  if (place.branches) {
    const key = r`[A-Za-z0-9-]{1,100}\.[^ \t\r\n;&|"'=]{1,200}`;
    const flags = `(?:${next}--?[A-Za-z][A-Za-z0-9-]*(?:=${word})?)*`;
    const branch = r`[^ \t\r\n;&|"'~^:?*\[\\$\x60(){}<>]{1,200}`;
    // What cannot be a branch of the user: a file, a commit, a branch of a remote.
    const known = any(
      ours, r`[.-]`, r`v?[0-9]+\.[0-9]`, "(?:remotes/)?(?:origin|upstream)/", "(?:refs/)?tags/",
      any("(?:[a-z]+_)?HEAD", "[0-9a-f]{7,40}", `(?:${name}${slash}){0,20}(?:${fileName}|${name}${slash})`) + `["']?${wordEnd}`,
    );
    hold(
      "repository",
      {
        words: [
          `(?!${gitIn(`["']?${scratch}`)})${git}${next}` +
            any(
              r`config${stop}(?!${rest}[ \t](?:--(?:worktree|global|system|file|blob|list|get[a-z-]*)|-[fl])(?:=|${wordEnd}))` +
                any(
                  r`(?=${rest}[ \t](?:--(?:add|unset(?:-all)?|replace-all|edit|(?:rename|remove)-section)|-e)${wordEnd})`,
                  `${next}(?:set|unset|edit|(?:rename|remove)-section)${wordEnd}`,
                  r`${flags}${next}${key}${next}(?![;&|#)]|[0-9]?>)`,
                ),
              r`branch${stop}(?=${rest}[ \t](?:-[A-Za-z]{0,3}M|--move)${wordEnd})(?!${only(flag, oursAlone)})`,
              r`branch${stop}(?=${rest}[ \t](?:-[A-Za-z]{0,3}F|--force)${wordEnd})(?!${flags}${next}${ours})`,
              `update-ref${stop}`,
              r`tag${stop}(?=${rest}[ \t](?:-[A-Za-z]{0,3}[DF]|--(?:delete|force))${wordEnd})`,
              `remote${flags}${next}(?:add|remove|rm|rename|set-url)${stop}`,
              // <from>:<branch>, behind the name of the remote.
              r`(?:fetch|pull)${flags}${gap}(?!-)${word}(?:${gap}${word}){0,20}?${gap}["']?\+?[^ \t\r\n;&|"':@]{0,300}:(?![ \t"']|//|refs/(?!heads/)|${ours})`,
              `(?:checkout|switch)${stop}` +
                any(
                  r`(?=${rest}[ \t](?:-[A-Za-z]{0,3}[BCT]|--(?:create|force-create|orphan|track(?:=[a-z]+)?))${wordEnd})(?!${rest}[ \t]-[A-Za-z-]{1,15}${gap}["']?${ours})`,
                  r`(?!${rest}[ \t](?:-[dp]|--(?:detach|patch|ours|theirs))${wordEnd})${flags}(?:${gap}|["'][ \t]*,[ \t\r\n]*)(?!["']?${known})(?:["']${branch}["']|${branch})${noMore}`,
                ),
            ),
          r`${gh}pr${next}(?:checkout|co)${stop}(?!${rest}[ \t]--(?:detach|help))`,
        ],
      },
      { unless: nobodys },
    );
  }

  // ---- Other programs and this computer ----
  const processes = any("pgrep", "pidof", "ps", "lsof", "fuser", "ss", "netstat", "nvidia-smi", "tasklist", "Get-Process", "gps", "Get-NetTCPConnection", "Get-CimInstance", "Get-WmiObject");
  const notById = r`(?![^;&|\n]{0,300}-Id${gap})`;
  const ends = r`[^A-Za-z0-9_.-](?:kill|taskkill|Stop-Process|spps)`;
  hold("kill", {
    commands: [
      // pid=$(lsof -ti:3000); kill $pid
      r`[ \t]*\$?[A-Za-z_][A-Za-z0-9_]*[ \t]*=[ \t]*["']?(?:\$?\(|\x60)?[ \t]*${processes}${stop}${notById}[\s\S]{0,600}?${ends}${gap}[^;&|\n]{0,200}?\$`,
      r`[ \t]*for${gap}[^\n]{0,200}?${processes}${stop}[\s\S]{0,400}?${ends}${stop}`,
    ],
    words: [
      r`${processes}${stop}${notById}[^;&|\n]{0,300}?\)\.(?:Kill|Terminate)\(`,
      `(?:pkill|killall|kill-port|fkill)${stop}`,
      r`kill${gap}(?:-[A-Za-z0-9]+${gap}){0,3}(?:["']?(?:\$\(|\x60)[^)\x60\n]{0,300}?${processes}${stop}|-1${commandEnd}|-(?:Process)?Name(?=[ \t:]))`,
      r`taskkill(?:\.exe)?["']?(?=${rest}[ \t]["']?(?:/{1,2}|-)(?:IM|FI)(?![A-Za-z]))`,
      r`(?:Stop-Process|spps)(?=${rest}[ \t](?:-(?:Process)?Name?(?=[ \t:])|["']?\$?\([ \t]*${processes}${stop}))`,
      r`wmic${gap}process(?=${rest}[ \t](?:delete|terminate))`,
      r`fuser(?=${rest}[ \t]-[a-z]{0,6}k)`,
      r`tmux${options("-L|-S|-f")}${gap}(?:kill-server|kill-session(?!${rest}[ \t]-t))${stop}`,
      r`docker${gap}(?:container${gap})?(?:stop|kill|rm|restart)(?=[^;&\n]{0,300}(?:\$\(|\x60)[ \t]*docker${gap}(?:container${gap})?(?:ps|ls))`,
    ],
    pipes: [
      r`(?:[^;&\n(\x60]*?[^A-Za-z0-9_.;&\n(\x60-])?${processes}${stop}${notById}[^;&\n]{0,800}?\|[ \t]*(?:xargs(?:${gap}${word}){0,8}?${gap}(?:kill|taskkill)|Stop-Process|spps|kill|(?:%|foreach|ForEach-Object)[ \t]*\{[^;&\n]{0,300}?(?:Stop-Process|spps|kill|Terminate))${stop}`,
    ],
  });
  hold("admin", {
    words: [r`(?:Start-Process|saps)(?=${rest}-Verb(?:${gap}|:)["']?RunAs)`],
    programs: [
      r`(?:sudo|doas|gsudo|pkexec|psexec|runas)(?:\.exe)?(?=${next})`,
      `su(?:${commandEnd}|${gap}(?:-|root))`,
      `(?:useradd|userdel|usermod|groupadd|passwd|visudo|chsh)(?:${gap}(?!=)|${commandEnd})`,
    ],
  });
  hold("restart", {
    words: [
      any(
        `systemctl${options("-H|-M|-t")}${gap}(?:stop|restart|try-restart|reload|reload-or-restart|kill|disable|mask|isolate|reboot|poweroff|halt|suspend|hibernate)`,
        `service${gap}${word}${gap}(?:stop|restart|reload|force-reload)`,
        r`etc/init\.d/[A-Za-z0-9_.-]+${gap}(?:stop|restart|reload)`,
        `(?:supervisorctl|pm2|nssm|monit)${gap}(?:stop|restart|reload|delete|kill|shutdown|remove)`,
        `(?:nginx${gap}-s|apachectl)${gap}(?:stop|quit|reload|restart|graceful)`,
        `launchctl${gap}(?:unload|bootout|stop|kickstart|disable|remove)`,
        r`wsl(?:\.exe)?${gap}--(?:shutdown|terminate|unregister|t)`,
        "(?:Restart|Stop)-(?:Computer|Service)", "Suspend-Service",
        r`net(?:\.exe)?${gap}stop`,
        ...(windows ? [r`sc(?:\.exe)?${gap}(?:stop|delete|config)`] : []),
      ) + stop,
    ],
    programs: [r`(?:shutdown|reboot|poweroff|halt)(?:\.exe)?(?:${commandEnd}|${gap}(?:[-/+0-9]|now))`, `(?:tel)?init${gap}[06]${commandEnd}`],
  });
  hold("settings", {
    words: [
      any(
        r`schtasks(?:\.exe)?(?=${rest}[ \t](?:/{1,2}|-)(?:create|change|delete|run|end)(?![A-Za-z]))`,
        "(?:Register|Unregister|Set|Enable|Disable|Start|Stop)-ScheduledTask",
        r`reg(?:\.exe)?${gap}(?:add|delete|import|restore|load|unload|copy)`,
        "regedit", "regsvr32",
        r`(?:(?:Set|New|Remove|Rename|Clear|Copy|Move)-Item(?:Property)?|sp|rp|ri|ni)(?=${rest}(?:HK(?:CU|LM|CR|U|CC):|HKEY_|Registry::))`,
        r`setx(?:\.exe)?(?=${gap})`,
        r`${git}${gap}config(?=${rest}[ \t]--(?:global|system)(?![A-Za-z-]))(?!${rest}[ \t](?:--get[a-z-]*|--list|-l|get|list)(?![A-Za-z-]))(?!(?:${gap}(?:--(?:global|system)|[A-Za-z0-9_-]+\.[A-Za-z0-9_.-]+)){2}${commandEnd})`,
        `(?:npm|pnpm|yarn|pip3?|conda)${gap}config${gap}(?:set|unset|delete|edit|--set|--add)(?!${rest}--(?:location=project|env|site))`,
        `npm${gap}(?:login|logout|adduser)`,
        r`(?:npm|pnpm|bun)(?:\.cmd)?${gap}(?:i|install|add|un|uninstall|remove|rm|update|upgrade|up|link)(?=${rest}[ \t](?:-g|--global|--location=global)(?![A-Za-z-]))`,
        `yarn${gap}global${gap}(?:add|remove|upgrade)`,
        `(?:winget|choco|scoop|brew|apt|apt-get|yum|dnf|apk|snap)${options("-o")}${gap}(?:install|add|remove|del|uninstall|purge|autoremove|upgrade|dist-upgrade|update)`,
        `pacman${gap}-[SRU][a-z]*`,
        r`msiexec(?:\.exe)?(?=${gap})`,
        `(?:claude|codex|agy|gemini)${gap}(?:update|upgrade|install|login|logout|setup-token|mcp${gap}(?:add|remove|add-json))`,
        "ssh-copy-id",
        `systemctl${options("-H|-M|-t")}${gap}enable`,
        r`netsh(?=${rest}[ \t](?:add|set|delete)[ \t])`,
        "(?:New|Set|Remove|Enable|Disable)-NetFirewallRule",
        `Set-ExecutionPolicy(?!${rest}Process)`,
      ) + stop,
      r`(?:tee|sed(?=${rest}[ \t]-i)|(?:Add|Set)-Content|Out-File)(?=${rest}[ \t]["']?(?:${profile}|\$PROFILE))`,
      r`>{1,2}[ \t]*["']?${profile}`,
      r`Microsoft\.Win32\.Registry`,
      r`SetEnvironmentVariable\([^;\n]{0,500}["'](?:User|Machine)["']`,
      // A script from the web, run unseen: how installers are offered.
      r`(?:${shell}|source|\.)[^;&|\n]{0,200}?(?:<\(|\$\(|\(|\x60)[ \t]*(?:curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod|New-Object${gap}Net\.WebClient)(?![A-Za-z0-9_-])`,
    ],
    programs: [r`crontab(?!${rest}[ \t]-l)(?:${gap}(?!=)|${commandEnd})`],
    pipes: [r`(?:[^;&\n(\x60]*?[^A-Za-z0-9_.;&\n(\x60-])?(?:curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod)(?:\.exe)?${gap}[^;&\n]{0,1000}?\|[ \t]*(?:env[ \t]+)?${shell}`],
  }, { kept: profile });

  return rules;
}
