import type { DayCheck } from "../shared/day.js";
import type { MessageItem } from "../shared/types.js";

/** What one turn left in a CLI's own record: the files it changed and the
 * checks it ran. Nothing here is guessed; what the record does not say stays
 * empty. */
export interface TurnWork {
  /** What the user typed to start it. */
  ask?: string;
  /** Started by a notice or another AI, not by the user. */
  generated?: boolean;
  files: string[];
  checks: DayCheck[];
  tools: number;
  status?: MessageItem["turnStatus"];
}

const runners = String.raw`(?:(?:npx|bunx|pnpm exec|yarn exec|uv run|poetry run|pipenv run|bundle exec|time|nohup|sudo|timeout\s+\S+|nice(?:\s+-n\s*\S+)?)\s+)*`;
const checkCommand = new RegExp(
  `^${runners}(?:${[
    String.raw`(?:npm|pnpm|yarn|bun)(?:\.cmd)?\s+(?:run\s+)?(?:test|tst|t|build|lint|typecheck|type-check|check|e2e)(?=[\s:]|$)`,
    String.raw`(?:\S*[\\/])?(?:pytest|tox|nox|jest|vitest|mocha|ctest|rspec|phpunit|tsc|eslint|mypy|pyright|flake8|pylint|clang-tidy|shellcheck)(?:\.(?:cmd|exe))?(?=\s|$)`,
    String.raw`(?:\S*[\\/])?python[\d.]*\s+-m\s+(?:pytest|unittest|mypy|tox|compileall)(?=\s|$)`,
    String.raw`(?:\S*[\\/])?(?:node|tsx|bun)\s(?:.*\s)?--test(?=\s|$)`,
    String.raw`(?:\S*[\\/])?node\s+\S*[\\/](?:tsc|jest|vitest|mocha|eslint)(?:\.js)?(?=\s|$)`,
    String.raw`ruff\s+(?:check|format\s+--check)`,
    String.raw`(?:black|prettier)\s(?:.*\s)?--check(?=\s|$)`,
    String.raw`(?:playwright|deno|dart|flutter|swift|mix|sbt|bazel)\s+(?:test|build|analyze)(?=\s|$)`,
    String.raw`cargo\s+(?:test|nextest|build|check|clippy)(?=\s|$)`,
    String.raw`go\s+(?:test|build|vet)(?=\s|$)`,
    String.raw`dotnet\s+(?:test|build)(?=\s|$)`,
    String.raw`(?:make|ninja|scons)(?=\s|$)`,
    String.raw`cmake\s+--build(?=\s|$)`,
    String.raw`(?:mvnw?|\./mvnw|gradle|\./gradlew)(?=\s|$)`,
  ].join("|")})`,
);

interface Part {
  text: string;
  /** What comes after it: && || ; | newline, or nothing. */
  then: string;
}
/** The commands of one shell line, without looking inside quotes. */
function commands(line: string): Part[] {
  const parts: Part[] = [];
  let text = "",
    quote = "";
  const end = (then: string) => {
    if (text.trim()) parts.push({ text: text.trim(), then });
    text = "";
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === "\\" && quote === '"') text += c + (line[++i] ?? "");
      else {
        if (c === quote) quote = "";
        text += c;
      }
    } else if (c === '"' || c === "'") {
      quote = c;
      text += c;
    } else if (c === "\\") {
      const next = line[++i] ?? "";
      text += next === "\n" ? " " : c + next;
    } else if ((c === "&" || c === "|") && line[i + 1] === c) {
      end(c + c);
      i++;
    } else if (c === ";" || c === "\n" || c === "|") end(c);
    else text += c;
  }
  end("");
  return parts;
}
/** Codex starts every command through a shell: bash -lc '…', or
 * "C:\\…\\powershell.exe" -Command '…'. */
const launcher =
  /^(?:"[^"]*[\\/](?:powershell|pwsh|bash|zsh|sh|cmd)(?:\.exe)?"|(?:\S*[\\/])?(?:powershell|pwsh|bash|zsh|sh|cmd)(?:\.exe)?)(?:\s+-\w+(?:\s+(?!-)[\w.]+)?)*?\s+(?:-l?i?c|-Command|\/c)\s+([^]+)$/i;
function started(command: string): string {
  const inside = launcher.exec(command.trim())?.[1].trim();
  if (!inside) return command;
  const quote = inside[0];
  if (quote !== "'" && quote !== '"') return inside;
  // A long command is cut in the record, with its closing quote.
  const close = inside.lastIndexOf(quote);
  const text = inside.slice(1, close > 0 ? close : undefined);
  return quote === '"' ? text.replace(/\\(["\\$`])/g, "$1") : text.replace(/'\\''|'"'"'/g, "'");
}
const bare = (command: string) =>
  command
    .replace(/^[({]\s*/, "")
    .replace(/^(?:[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|\S*)\s+)+/, "");
const short = (text: string, limit = 60) =>
  text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text;

/** The tests, builds and linters in a shell command. `ok` is how the whole
 * command ended, when it is known; it is given to a check only when no pipe or
 * later command hides the check's own result. */
export function checksIn(command: string, ok?: boolean): DayCheck[] {
  if (command.length > 20_000) return [];
  const parts = commands(started(command));
  const found = parts.flatMap((part, index) => {
    const text = bare(part.text);
    if (!checkCommand.test(text)) return [];
    return [
      {
        index,
        text: short(
          text
            .replace(/\s+(?:\d?>&\d|[&*]?\d?>>?\s*\S+)/g, "")
            .replace(/\s*[)}]?\s*&?$/, "")
            .replace(/\s+/g, " "),
        ),
      },
    ];
  });
  return found.map(({ index, text }) => {
    const seen = parts.slice(index, -1).every((part) => part.then === "&&");
    // In a chain that failed, only a check that stands alone surely failed.
    const known = ok !== undefined && seen && (ok || found.length === 1);
    return { text, ...(known ? { ok } : {}) };
  });
}

export const CHECKS_LIMIT = 8;
/** The newest outcome of a check counts, and it stays where it was. */
export function addChecks(checks: DayCheck[], more: DayCheck[]): DayCheck[] {
  const all = checks.map((check) => ({ ...check }));
  for (const check of more) {
    const same = all.findIndex((c) => c.text === check.text);
    if (same < 0) all.push({ ...check });
    else all[same] = { ...check };
  }
  return all.slice(-CHECKS_LIMIT);
}

const slashes = (path: string) => path.replace(/\\/g, "/");
/** A path as the user knows it: inside the folder the conversation works in,
 * without that folder. */
export function shownPath(path: string, cwd: string): string {
  const file = slashes(path.trim()),
    base = slashes(cwd).replace(/\/+$/, "");
  // Only Windows paths ignore case.
  const fold = (text: string) =>
    /^[a-z]:/i.test(base) ? text.toLowerCase() : text;
  return base && fold(file).startsWith(`${fold(base)}/`)
    ? file.slice(base.length + 1)
    : file.replace(/^\.\//, "");
}
export function addFiles(files: string[], more: string[], cwd: string) {
  const all = [...files];
  for (const path of more) {
    const shown = shownPath(path, cwd).slice(0, 400);
    if (shown && !all.includes(shown)) all.push(shown);
  }
  return all;
}
/** The tools with which Claude Code and AgY write a file. */
export const editTool = /^(?:Edit|MultiEdit|Write|NotebookEdit)$/;
const agyEdit = /^(?:write_to_file|(?:multi_)?replace_file_content) (.+)/s;
const claudeShell = /^(?:Bash|PowerShell)$/;
const field = (detail: string | undefined, name: string) =>
  new RegExp(`^${name}: (.+)$`, "m").exec(detail || "")?.[1].trim();

const plain = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 120);

/** Reads the newest turn from a page of a saved conversation. `ask` is what
 * the turn began with, when Harbor heard it: the user can have sent a go-ahead
 * since, which begins a turn of the CLI but no new work. */
export function turnWork(items: MessageItem[], ask?: string): TurnWork {
  let start = -1;
  const wanted = ask && plain(ask);
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.kind !== "user" || item.midTurn) continue;
    if (["command", "command-output", "interrupt"].includes(item.origin || ""))
      continue;
    if (start < 0) start = i;
    if (!wanted) break;
    if (plain(item.text) === wanted) {
      start = i;
      break;
    }
  }
  // A long turn can have begun before this page.
  const first = items[start] ?? items.find((item) => item.midTurn && !item.origin);
  const turn = items.slice(start + 1);
  const results = new Map<string, string | undefined>();
  for (const item of turn)
    if (item.toolUseId && item.status !== "started")
      results.set(item.toolUseId, item.status);
  const files: string[] = [];
  let checks: DayCheck[] = [],
    tools = 0;
  for (const item of turn) {
    // A call and its result are two items; Codex keeps both in one.
    if (!["command", "change", "tool"].includes(item.kind)) continue;
    if (item.kind === "tool" && ["도구 결과", "추론"].includes(item.text)) continue;
    tools++;
    const status = item.toolUseId ? results.get(item.toolUseId) : item.status;
    const ok =
      status === "completed" ? true : status === "failed" ? false : undefined;
    if (item.kind === "command") {
      const command = claudeShell.test(item.text)
        ? /^command: ([^]*?)(?:\ndescription: [^\n]*)?$/.exec(item.detail || "")?.[1]
        : item.text;
      if (command) checks = addChecks(checks, checksIn(command, ok));
    } else if (status === "failed" || status === "declined") continue;
    else if (item.kind === "change") files.push(...item.text.split("\n"));
    else if (editTool.test(item.text)) {
      const path = field(item.detail, "file_path") || field(item.detail, "notebook_path");
      if (path) files.push(path);
    } else {
      const path = agyEdit.exec(item.text)?.[1];
      if (path) files.push(path);
    }
  }
  const status = turn.filter((item) => item.turnStatus).at(-1)?.turnStatus;
  return {
    ...(first && !first.origin && first.text.trim() ? { ask: first.text } : {}),
    ...(first?.origin ? { generated: true } : {}),
    files: files.map((path) => path.trim()).filter(Boolean),
    checks,
    tools,
    ...(status ? { status } : {}),
  };
}
