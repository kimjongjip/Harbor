import type { AgentProvider } from "../shared/agent-provider";
import { agyQueuedStart, agyStatusFooter } from "../shared/agy-status-footer";
import { codexQueue } from "../shared/codex-queue";
import { codexWorkingRow } from "../shared/codex-working-footer";
import { workPose, type CrewPose } from "./crew-poses";
import { nativeCrewFooter } from "./native-crew-footer";
import { belowQuestion, waitingNote } from "./terminal-live-tail";
import { claudeInputBox } from "./terminal-native-chrome";

/* What the AI of a terminal does at this moment, read from its screen: all
   three CLIs print a line for each tool, the newest one lowest. */

const rule = /^\s*[─━]{8,}\s*$/;
/** The row below the work: the input box, or what the CLI lists above it. -1
 * where no box is, as in a frame that is only half drawn. */
function workEnd(provider: AgentProvider, lines: readonly string[]) {
  let end = lines.length;
  while (end > 0 && !lines[end - 1].trim()) end--;
  if (provider === "claude") {
    const top = claudeInputBox(lines, end, 0)?.top;
    if (top === undefined) return -1;
    // Its list of helpers stands there too.
    return nativeCrewFooter(provider, lines.slice(0, top))?.start ?? top;
  }
  if (provider === "antigravity") {
    const footer = agyStatusFooter(lines, end);
    let top = footer ? footer.start - 2 : -1;
    while (top >= 0 && !rule.test(lines[top])) top--;
    return top < 0 ? top : agyQueuedStart(lines, top, 0);
  }
  const queue = codexQueue(lines);
  if (queue.panel) return -1;
  if (queue.end > queue.start) return queue.start;
  let box = end - 1;
  while (box >= 0 && !/^›(?:\s|$)/.test(lines[box])) box--;
  return box;
}

/** What a tool has answered. The lower edge of a table is none. */
const result = /^\s*(?:⎿|└\s)/;

/** A message of the user. Where an answer quotes one, it is indented. */
const asked = /^[❯›>](?:\s|$)/;
/** Where the messages begin that Claude has not been given yet. They stand one
 * after another, a shell command among them, and only the last has the note. */
function waitingStart(lines: readonly string[], note: number, filled: (row: number) => boolean) {
  const typed = /^[❯!](?:\s|$)/;
  let start = note;
  for (let row = note - 1; row >= 0; row--) {
    if (!lines[row].trim() || belowQuestion(lines[row])) continue;
    // A command that runs has its output below it.
    const own = filled(row)
      ? filled
      : (at: number) => !!lines[at].trim() && !result.test(lines[at + 1]);
    while (row > 0 && !typed.test(lines[row]) && own(row - 1)) row--;
    if (!typed.test(lines[row])) break;
    start = row;
  }
  return start;
}
/** The line that counts the time, or tells what agy waits for. */
const status: Record<AgentProvider, (line: string) => boolean> = {
  claude: (line) => /^[·✢✳✶✻✽✦✧*∗]\s+\S.*…/u.test(line),
  codex: (line) => codexWorkingRow(line) || /^•\s+Starting MCP server/.test(line),
  antigravity: (line) => /^[\u2800-\u28ff]\s/u.test(line),
};
/** Claude's last word on a turn: "✻ Baked for 12s". */
const over = /^[·✢✳✶✻✽✦✧*∗]\s+\S+ for \d/u;
/** Claude says in it that the model thinks, behind the word that it turns. Once
 * that is over it says for how long, also while a tool runs. */
const thinks = /….*[·(]\s*thinking\b/i;
/** agy says "Running command... 3s" in it, or what the model thinks about. */
const agyState = /^\S+\s+([A-Z][a-z]+ing(?: [a-z0-9]+){0,2})(?:\.{3}|…)/u;
/** A row of an answer that Harbor sets itself. */
const typeset = /^\s*~HBR:/;

const bullet = /^\s{0,3}[●⏺•◦○∷]\s+|^\s{0,6}[▸▹►]\s+/;
/** "Bash(npm test)", "Web Search("…")", "harbor - harbor_ask (MCP)(…)", and
 * agy's "Ran (npm test)". A sentence goes on after the bracket. Claude can
 * show the name alone until it knows the rest. */
const call =
  /^(?:([A-Z][\w-]*(?: [A-Z]\w+){0,3})|[\w.:-]+ - ([\w.:-]+) \(MCP\))\((?:[^)]*$|.*\)(?:\s*\([^()]*\))?\s*$)/;
const agyCall = /^([A-Z][a-z]+) ?\(/;
/** Not every word: an answer has headings. */
const nameAlone =
  /^(?:Bash|PowerShell|Read|Write|Update|Edit(?: Notebook)?|Search|Glob|Grep|Fetch|Web (?:Search|Fetch)|Agent|Explore|Task|Skill|Monitor)$/;
/** Claude, for one or several calls: "Reading 2 files…", "Read 3 files, ran 2
 * shell commands (ctrl+o to expand)", and agy: "Explored 1 file (a.txt)". An
 * answer says "All 12 tests pass." */
const counted =
  /^[A-Z][a-z]+ing\b[^.!?]*…|^(?:Read|Ran|Wrote|Search|List|Edit|Creat|Updat|Delet|Fetch|Call|Recall|Explor)(?:ed|ing)? (?:for )?\d+ [a-z]|\(ctrl\+o to expand\)\s*$/;
/** Codex: "Running npm test", "2 tool calls · Running npm test", "Edited a.ts
 * (+1 -2)", "Searched the web". */
const report =
  /^(?:\d+ tool calls? · )?((?:Search|Read|List|View|Edit|Add|Delet|Mov|Writ|Updat|Creat|Generat|Runn|Call|Wait|Interact|Spawn)(?:ed|ing|s)?|Ran|Wrote)\b/;

const known = (words: string, otherwise: CrewPose): CrewPose => {
  const pose = workPose(words);
  return pose === "type" ? otherwise : pose;
};
/** What a line tells of a tool. `below` are the lines down to the next thing;
 * `marked` says that it has a bullet: that of a tool that runs blinks. */
function toolPose(
  provider: AgentProvider,
  text: string,
  below: readonly string[],
  marked: boolean,
): CrewPose | undefined {
  if (provider === "codex") {
    if (!marked) return undefined;
    if (/^Updated? Plan\b/.test(text)) return "think";
    // "Called harbor.harbor_ask({…})", and "Explored" with a line for each step.
    const called = /^Call(?:ed|ing) [\w-]+[.:/]([\w-]+)/.exec(text);
    if (called) return known(called[1], "run");
    if (/^Explor(?:ed|ing)\b/.test(text)) {
      const steps = below.flatMap((line) => /^\s{2,}(?:└\s*)?(Read|Search|List)\b/.exec(line) || []);
      return known(steps.at(-1) || "Search", "search");
    }
    const what = report.exec(text);
    return what ? known(what[1], "run") : undefined;
  }
  const ran = below.length > 0 && result.test(below[0]);
  const tool = call.exec(text) || (provider === "antigravity" && agyCall.exec(text));
  if (tool) {
    // Code in an answer looks like one: "Number(value)".
    const name = tool[1] || tool[2];
    return marked || ran || workPose(name) !== "type" ? known(name, "run") : undefined;
  }
  if (ran || counted.test(text))
    return /^Explor\w+ \d+ files?\b/.test(text) ? "read" : known(/^\S+/.exec(text)![0], "run");
  const pose = nameAlone.test(text) ? workPose(text) : "type";
  return pose === "type" ? undefined : pose;
}

/**
 * What the screen shows the AI doing. `lines` are its rows, and `filled` says
 * which of them have a background from the first column on, as the messages of
 * the user do. Undefined where the screen does not tell, as in a frame that is
 * only half drawn.
 */
export function screenPose(
  provider: AgentProvider,
  lines: readonly string[],
  filled: (row: number) => boolean = () => false,
): CrewPose | undefined {
  const agy = provider === "antigravity";
  let end = workEnd(provider, lines),
    wrote = false,
    waits = false,
    says: CrewPose | undefined;
  if (end < 0) return undefined;
  for (let row = end - 1; row >= 0; row--) {
    const line = lines[row];
    if (!line.trim()) continue;
    if (provider === "claude" && waitingNote(line)) {
      // They wait below the work.
      end = row = waitingStart(lines, row, filled);
      waits = true;
      continue;
    }
    if (asked.test(line)) {
      // Is there more than what the user wrote? Codex keeps its first row above
      // a long answer.
      const own = filled(row) ? filled : (at: number) => !!lines[at].trim();
      while (row < end && own(row)) row++;
      return lines.slice(row, end).some((line) => line.trim()) ? "type" : says || "think";
    }
    if (status[provider](line)) {
      // Its end can stand in the next row.
      if (thinks.test(lines.slice(row, Math.min(end, row + 3)).join(" "))) return "think";
      if (agy) {
        const state = agyState.exec(line),
          pose = state ? workPose(state[1]) : "think";
        says = pose === "type" ? undefined : pose;
      }
      end = row;
      continue;
    }
    if (typeset.test(line)) return "type";
    if (result.test(line)) continue;
    // The first of those that seem to wait has begun the next one.
    if (provider === "claude" && over.test(line)) return wrote ? "type" : waits ? "think" : undefined;
    if (agy) {
      // Its own rows stand at the margin and hide what a tool has printed. All
      // others are its answer, and what it says about a tool can be old then.
      if (!/^[●○▸]\s/u.test(line)) {
        wrote = true;
        continue;
      }
      const text = line.slice(1).trim();
      return wrote
        ? "type"
        : says || toolPose(provider, text, [], true) || known(/^\S*/.exec(text)![0], "run");
    }
    const marked = bullet.test(line);
    // Further in stands what a tool printed, or the code of an answer.
    if (!marked && !/^\s{0,2}\S/.test(line)) continue;
    wrote = true;
    const pose = toolPose(provider, line.replace(bullet, "").trim(), lines.slice(row + 1, end), marked);
    if (pose || marked) return pose || "type";
  }
  return wrote ? "type" : undefined;
}
