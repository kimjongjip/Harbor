import { posix, win32 } from "node:path";
import { z } from "zod";
import { providerName } from "../shared/agent-provider.js";
import { noteFolderCovers, noteFolderKey } from "../shared/notes.js";
import {
  TEAM_TITLE_SIZE,
  teamOpinionStateNames,
  teamPhaseNames,
  teamRoleNames,
  teamStatusNames,
  teamTaskStateNames,
  type Team,
  type TeamEventKind,
  type TeamInput,
  type TeamStatus,
  type TeamSummary,
} from "../shared/team.js";
import type { TerminalInfo } from "../shared/types.js";
import type { Teams } from "./teams.js";

/**
 * What an AI in a terminal can do about teams. The terminal its call comes
 * from decides the server and the folder. A team in the same project is found
 * without an id; an id is known only to those who started it or were told.
 */

const text = (max: number) => z.string().trim().min(1).max(max);
const teamId = z.string().trim().min(1).max(64);
const startSchema = z.strictObject({
  requestId: text(100).describe(
    "A short name you choose for this request. When no answer came, call again with the same one: that never makes a second team.",
  ),
  goal: text(8000).describe("What the user wants, and what counts as finished. In the user's language."),
  context: z
    .string()
    .trim()
    .max(16000)
    .describe(
      "Everything from this conversation the team needs and cannot find in the files: decisions and why, conditions the user set, what was tried and how it went, which files matter. Long material goes into a file in the project: name it here.",
    ),
  title: text(TEAM_TITLE_SIZE).optional().describe("A name for the team in a few words, in the user's language."),
  check: text(1000)
    .optional()
    .describe("One command that shows whether the work is right, such as npm test. Leave it out when you are not sure: the team agrees on one."),
  cwd: text(4096)
    .optional()
    .describe("The full path of the project's folder: the one you work in, when the user names no other."),
});
const statusSchema = z.strictObject({ teamId: teamId.optional() });
const saySchema = z.strictObject({
  teamId,
  to: text(40).optional().describe("A member's name. Without it everybody gets it."),
  text: text(6000),
});
const controlSchema = z.strictObject({ teamId, action: z.enum(["pause", "resume", "finish", "stop"]) });

export const terminalTeamTools = [
  {
    name: "harbor_team_start",
    description:
      'Only when the user asks for a team of AIs ("이거 팀으로 해줘", "팀을 만들어서 해줘"): start one for the project. Harbor then runs several Claude and Codex members by itself, for minutes or days. They plan, share the work, try things, write code in copies of their own, check it and argue about the result. They know nothing of this conversation except what you write into goal and context. When it has started, tell the user so in a sentence and go on with other work or end your turn: the user follows the team in Harbor\'s tab 팀. Do not do its work yourself and do not wait for it.',
    inputSchema: z.toJSONSchema(startSchema),
  },
  {
    name: "harbor_team_status",
    description:
      "Look at the teams of this project, or at one team: members, tasks, opinions, questions that wait for the user, and the result. Use it when the user asks about a team or when you need its result. Do not poll: the user sees everything live in Harbor's tab 팀.",
    inputSchema: z.toJSONSchema(statusSchema),
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "harbor_team_say",
    description:
      "Tell a team what the user wants it to know, or a fact from this conversation that it needs. Members that work see it during their turn. It is shown with this terminal's name. Do not answer a team's questions to the user with it unless the user told you the answer.",
    inputSchema: z.toJSONSchema(saySchema),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "harbor_team_control",
    description:
      "Only when the user asks for it: pause a team, let it go on (resume), have it finish now with what it has (finish), or end it for good without a result (stop).",
    inputSchema: z.toJSONSchema(controlSchema),
  },
];

export type TerminalTeamStart = Pick<TeamInput, "goal" | "context" | "title" | "check" | "leader" | "members"> & {
  requestId: string;
  hostId?: string;
  cwd?: string;
};
export type TerminalTeams = ReturnType<typeof createTerminalTeams>;

const talk: TeamEventKind[] = ["say", "ask", "reply", "user", "verdict"];
const cut = (value: string | undefined, size: number) =>
  value && value.length > size ? `${value.slice(0, size - 1).trimEnd()}…` : value || undefined;
const isOver = (status: TeamStatus) => status === "done" || status === "stopped";
const stateOf = ({ status, phase, why }: Pick<Team, "status" | "phase" | "why">) =>
  (status === "working" ? teamPhaseNames[phase] : teamStatusNames[status]) + (why ? ` (${why})` : "");

const brief = (team: TeamSummary) => ({
  teamId: team.id,
  title: team.title,
  state: stateOf(team),
  folder: team.cwd,
  tasks: `${team.tasksDone}/${team.tasks}`,
  openQuestions: team.asking.length || undefined,
  line: cut(team.line, 200),
  result: cut(team.result, 200),
});

/** A team in as few words as an AI needs to tell the user about it. */
function whole(team: Team, log: ReturnType<Teams["log"]>["log"]) {
  const name = (id?: string) =>
    !id || id === "harbor"
      ? "Harbor"
      : id === "user"
        ? "사용자"
        : id === "all"
          ? "모두"
          : team.members.find((member) => member.id === id)?.name || id;
  const over = team.tasks.filter((task) => task.state === "done" || task.state === "dropped");
  const check = team.checks.at(-1);
  return {
    teamId: team.id,
    title: team.title,
    state: stateOf(team),
    restUntil: team.restUntil && new Date(team.restUntil).toISOString(),
    folder: team.cwd,
    goal: cut(team.goal, 600),
    line: cut(team.line, 400),
    result: team.result && {
      text: cut(team.result.text, 4000),
      files: team.result.files.slice(0, 40),
      checked: team.result.checked,
      reviewed: team.result.reviewed,
      objections: team.result.objections?.map((one) => cut(one, 300)),
    },
    members: team.members
      .filter((member) => member.state !== "left")
      .map((member) => ({
        name: member.name,
        role: teamRoleNames[member.role],
        job: member.job || undefined,
        ai: providerName(member.provider),
        task: member.task,
        doing: member.state === "working" ? member.doing || "일하는 중" : undefined,
        error: cut(member.error, 200),
      })),
    tasks: [...team.tasks.filter((task) => !over.includes(task)).slice(0, 30), ...over.slice(-10)].map((task) => ({
      id: task.id,
      title: task.title,
      state: teamTaskStateNames[task.state],
      owner: task.owner && name(task.owner),
      result: cut(task.result, 300),
      why: cut(task.why, 300),
    })),
    opinions: team.opinions.slice(-12).map((opinion) => ({
      id: opinion.id,
      by: name(opinion.by),
      text: cut(opinion.text, 240),
      state: teamOpinionStateNames[opinion.state],
      why: cut(opinion.decision, 240),
    })),
    questionsForTheUser: team.questions
      .filter((question) => question.state === "open")
      .map((question) => ({
        who: name(question.member),
        text: cut(question.text, 600),
        command: cut(question.detail, 300),
        options: question.options,
      })),
    lastCheck: check && {
      command: check.command,
      passed: check.endedAt === undefined ? undefined : check.code === 0,
      output: check.code ? cut(check.tail, 600) : undefined,
    },
    talk: log.map((entry) => `${name(entry.who)}${entry.to ? ` → ${name(entry.to)}` : ""}: ${cut(entry.text, 240) ?? ""}`),
    branch: team.code?.branch,
    codeFolder: team.code?.shared,
    takenOver: team.code ? !!team.code.appliedAt : undefined,
    teamFiles: team.files,
    note: "States and numbers are Harbor's record; results and opinions are what the members say. Only the user answers open questions and takes the code over, in Harbor's tab 팀.",
  };
}

export function createTerminalTeams(options: {
  teams: Teams;
  /** An open terminal. */
  terminal(id: string): TerminalInfo | undefined;
  /** The project whose notes belong to a folder. */
  project(hostId: string, cwd: string): { id: string } | undefined;
}) {
  const { teams } = options;
  const asked = new Map<string, Promise<Team>>();

  const from = (terminalId: string) => {
    const terminal = options.terminal(terminalId);
    if (!terminal) throw new Error("이 터미널이 닫혔습니다.");
    return terminal;
  };
  /** The newest first. */
  const inProject = ({ hostId, cwd }: TerminalInfo) => {
    const project = options.project(hostId, cwd)?.id;
    return teams
      .list()
      .teams.filter(
        (team) =>
          noteFolderCovers({ hostId, path: cwd }, team.hostId, team.cwd) ||
          noteFolderCovers({ hostId: team.hostId, path: team.cwd }, hostId, cwd) ||
          (project && team.hostId === hostId && options.project(hostId, team.cwd)?.id === project),
      )
      .sort((a, b) => b.updatedAt - a.updatedAt);
  };

  async function start(terminalId: string, { requestId, hostId: chosen, cwd: typed, ...input }: TerminalTeamStart) {
    const terminal = from(terminalId);
    const hostId = chosen || terminal.hostId;
    const paths = /^(?:[a-z]:[\\/]|\\\\)/i.test(terminal.cwd) ? win32 : posix;
    const cwd =
      typed && !/^~(?:[\\/]|$)/.test(typed) && hostId === terminal.hostId
        ? paths.resolve(terminal.cwd, typed)
        : typed || terminal.cwd;
    const key = `${terminalId}\n${requestId}`;
    const create = () => {
      const made = teams.create({ ...input, hostId, cwd });
      asked.set(key, made);
      made.catch(() => asked.delete(key));
      return made;
    };
    // After a restart of Harbor the goal tells that this request has its team.
    const same = teams
      .list()
      .teams.find(
        (team) =>
          team.hostId === hostId &&
          !isOver(team.status) &&
          noteFolderKey(team.cwd) === noteFolderKey(cwd) &&
          teams.get(team.id).goal === input.goal,
      );
    const earlier = asked.get(key);
    const id = same?.id ?? (earlier && (await earlier).id);
    const again = !!id && teams.list().teams.some((team) => team.id === id);
    const team = again ? teams.get(id) : await create();
    return {
      teamId: team.id,
      title: team.title,
      folder: team.cwd,
      state: stateOf(team),
      note: again
        ? "This request has its team already; no second one was made and its goal is unchanged. Tell it more with harbor_team_say. Another team needs another requestId."
        : "The team works by itself now. Tell the user that it has started and can be followed in Harbor's tab 팀, then go on with other work or end your turn.",
    };
  }

  function status(terminalId: string, id?: string) {
    const show = (one: string) => whole(teams.get(one), teams.log(one, { limit: 15, kinds: talk }).log);
    const terminal = from(terminalId);
    if (id) return show(id);
    const found = inProject(terminal);
    if (!found.length) return { teams: [], note: "This project has no team." };
    const live = found.filter((team) => !isOver(team.status));
    const [first, ...more] = live.length ? live : found;
    // Mostly there is one team that can be meant: a list would cost a second call.
    return more.length
      ? { teams: found.slice(0, 20).map(brief), note: "Give a teamId to see one of them whole." }
      : { ...show(first.id), others: found.filter((team) => team !== first).slice(0, 10).map(brief) };
  }

  function say(terminalId: string, { teamId: id, to = "all", text: said }: z.output<typeof saySchema>) {
    const terminal = from(terminalId);
    const team = teams.get(id);
    const members = team.members.filter((member) => member.state !== "left");
    const member = members.find((one) => one.name === to || one.id === to);
    if (!member && to !== "all" && to !== "모두")
      throw new Error(`이 팀에 ${to}라는 팀원이 없습니다. 팀원: ${members.map((one) => one.name).join(", ")}`);
    // To the team this is a message of the user: it has to see who really wrote it.
    const sender = `[터미널 ${terminal.title.slice(0, 80)}의 ${terminal.agentKind ? providerName(terminal.agentKind) : "AI"}]`;
    teams.say(id, { to: member?.id ?? "all", text: `${sender} ${said}` });
    return {
      teamId: id,
      state: stateOf(teams.get(id)),
      note: "Handed over. What the team makes of it shows in Harbor's tab 팀 and in harbor_team_status.",
    };
  }

  return {
    start,
    call(terminalId: string, tool: string, args: unknown): unknown {
      switch (tool) {
        case "harbor_team_start":
          return start(terminalId, startSchema.parse(args));
        case "harbor_team_status":
          return status(terminalId, statusSchema.parse(args).teamId);
        case "harbor_team_say":
          return say(terminalId, saySchema.parse(args));
        case "harbor_team_control": {
          const input = controlSchema.parse(args);
          from(terminalId);
          const team = teams.control(input.teamId, input.action);
          return { teamId: team.id, title: team.title, state: stateOf(team) };
        }
        default:
          throw new Error("Unknown team tool");
      }
    },
  };
}
