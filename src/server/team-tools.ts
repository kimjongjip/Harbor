import { z } from "zod";
import {
  TEAM_DUTY_SIZE,
  TEAM_JOB_SIZE,
  TEAM_MEMBERS_MAX,
  TEAM_TITLE_SIZE,
  teamRoles,
  teamStrengths,
  type Team,
  type TeamMember,
} from "../shared/team.js";
import type { TeamToolSpec } from "./team-ports.js";

/**
 * What a member can do in its team. One table: the words the AI reads, the
 * check of what it sends, and who gets the tool.
 */

const id = (letter: string, example: string) =>
  z
    .string()
    .trim()
    .transform((v) => v.toUpperCase())
    .pipe(z.string().regex(new RegExp(`^${letter}\\d{1,5}$`), `Use the number as shown, such as ${example}.`));
const text = (max: number) => z.string().trim().min(1).max(max);
const whom = z.string().trim().min(1).max(40);
/** What the user reads in every list. */
const headline = text(160).describe(
  "The opinion itself in one short line, at most 60 letters, in the user's language: what you claim or propose, not what it is about.",
);
const paths = z.array(z.string().trim().min(1).max(400)).max(30);

const role = z.enum(teamRoles);
const taskInput = z.strictObject({
  title: text(TEAM_TITLE_SIZE).describe("What to do, in one short line the user understands."),
  detail: text(4000).describe(
    "Everything the member needs to work alone: what to do, where, what counts as finished, how to check it.",
  ),
  role: role.optional().describe("Which kind of member it is for."),
  owner: whom.optional().describe("A member's name, only when it has to be that one."),
  after: z.array(z.string().trim().max(8)).max(12).optional().describe('Tasks that must be finished first: ["T1"].'),
});

type Who = (member: TeamMember, team: Team) => boolean;
const everybody: Who = () => true;
const leader: Who = (m) => m.role === "leader";
const notLeader: Who = (m) => m.role !== "leader";
const critic: Who = (m) => m.role === "critic";

function tool<const Name extends string, Input extends z.ZodType>(
  name: Name,
  who: Who,
  description: string,
  input: Input,
  reads = false,
) {
  return { name, who, description, input, reads };
}

const table = [
  tool(
    "say",
    everybody,
    "Tell the others something they need: what you found out, what you changed that touches them, what to watch for. Nobody has to answer. Working members see it at their next step when it is for them alone, otherwise at their next call. A few plain sentences; long material goes into a file in the team's folder and you name the file here.",
    z.strictObject({
      to: whom.describe('"all", a member\'s name, or a task such as "T3" for everybody who works on it.'),
      text: text(3000),
    }),
  ),
  tool(
    "ask",
    everybody,
    "Ask one member something you need for your work. A sleeping member is woken for it. You get the answer as a message; until then go on with what does not depend on it, or end your turn: you are called when it comes. Do not ask what the files, `board` or `read` can tell you.",
    z.strictObject({ to: whom.describe("A member's name."), text: text(3000) }),
  ),
  tool(
    "reply",
    everybody,
    "Answer a message: a question a member asked you, or something the user wrote.",
    z.strictObject({
      to: z.string().trim().min(1).max(40).describe('The number of the message, such as "#41".'),
      text: text(3000),
    }),
  ),
  tool(
    "offer",
    everybody,
    "Put an idea or an opinion before the team that is worth deciding on: a way to build it, a reading of a result, a hypothesis, a direction. One per call. It gets a number (O4); others support or object, then it is kept or dropped and the user can follow why.",
    z.strictObject({
      title: headline,
      text: text(1200).describe("The same in full, in two to four sentences, understandable without your work in front of the reader."),
      reason: text(1500).optional().describe("Why, with what you saw or measured."),
      task: id("T", "T3").optional(),
    }),
  ),
  tool(
    "stance",
    everybody,
    "Support an opinion, object to it, or say that you changed your mind about it. An objection needs a reason that somebody can check. Only when you have something to add.",
    z.strictObject({
      id: id("O", "O4"),
      stance: z.enum(["for", "against", "changed"]),
      text: text(1500),
    }),
  ),
  tool(
    "decide",
    everybody,
    "Decide an opinion: keep it or drop it, and say why. The leader decides; you may drop an opinion of your own. A kept opinion holds for the whole team.",
    z.strictObject({
      id: id("O", "O4"),
      keep: z.boolean(),
      why: text(1500).describe("The reason, for the ones who thought otherwise and for the user."),
    }),
  ),
  tool(
    "add_tasks",
    everybody,
    "Add work for the team. A task is something one member finishes alone, with a result that can be checked. Harbor gives each to exactly one member as soon as the tasks before it are finished. If you find work outside your own task, add it here instead of doing it.",
    z.strictObject({ tasks: z.array(taskInput).min(1).max(12) }),
  ),
  tool(
    "change_task",
    leader,
    "Change a task that is not finished, for example give it to another member or open a blocked one again.",
    z.strictObject({
      id: id("T", "T3"),
      title: text(TEAM_TITLE_SIZE).optional(),
      detail: text(4000).optional(),
      role: role.optional(),
      owner: whom.optional(),
      after: z.array(z.string().trim().max(8)).max(12).optional(),
      reopen: z.boolean().optional().describe("true: a blocked, dropped or finished task is open again."),
      why: text(600).optional(),
    }),
  ),
  tool(
    "drop_task",
    leader,
    "Take a task off the list. One that the user put there goes only when the user agrees: Harbor asks and tells you the answer.",
    z.strictObject({ id: id("T", "T3"), why: text(600) }),
  ),
  tool(
    "done",
    everybody,
    "Your task is finished. Call it only when the result is really there and you checked it. If you worked in a copy of your own, Harbor saves your changes and puts them together with the others' work; you are told when that does not fit.",
    z.strictObject({
      result: text(2500).describe("What came out, first the answer, then how you checked it. Numbers with the file they come from."),
      files: paths.optional().describe("Files with the result."),
    }),
  ),
  tool(
    "blocked",
    everybody,
    "You cannot finish your task and nothing you can do yourself will change that. The leader decides what happens with it.",
    z.strictObject({ why: text(1500), needs: text(600).optional().describe("What would unblock it.") }),
  ),
  tool(
    "gather",
    everybody,
    "Call members together to think about one question. First each one answers alone without seeing the others, then all answer each other, then you decide. Good for questions where several heads help: ideas, a design, a hypothesis, a failure nobody understands. Not for passing on news.",
    z.strictObject({
      topic: text(2000).describe("The question, with what one needs to know to think about it."),
      members: z.array(whom).min(1).max(TEAM_MEMBERS_MAX - 1).optional().describe("Names. Without it everybody takes part."),
    }),
  ),
  tool(
    "view",
    everybody,
    "Your part in a gathering you were called to. In the first round what you think, on your own. In the second your answer to what the others wrote; use `stance` for single opinions before it.",
    z.strictObject({
      id: id("G", "G1"),
      text: text(3000),
      ideas: z
        .array(z.strictObject({ title: headline, text: text(1200), reason: text(1500).optional() }))
        .max(8)
        .optional()
        .describe("Opinions or ideas worth deciding on, each on its own."),
    }),
  ),
  tool(
    "conclude",
    everybody,
    "End a gathering you called: first decide its opinions with `decide`, then say here what follows from it.",
    z.strictObject({ id: id("G", "G1"), text: text(3000) }),
  ),
  tool(
    "plan",
    leader,
    "Write down the plan so that the user and the members can read it: how you understood the goal, what the team will do, how you will know that it is reached. Again whenever the direction changes.",
    z.strictObject({
      title: text(40).describe("A short name of the whole work for the user's list."),
      text: text(4000),
    }),
  ),
  tool(
    "hire",
    leader,
    "Bring members into the team. Take as many as the work really has independent parts, not more, and give each a clear duty. Different companies' AIs see different things: mix them when it helps.",
    z.strictObject({
      members: z
        .array(
          z.strictObject({
            role: role.exclude(["leader"]),
            job: text(TEAM_JOB_SIZE).describe("What it does in two or three words, shown beside its name."),
            duty: text(TEAM_DUTY_SIZE).describe("What it is responsible for, one or two sentences."),
            provider: z.enum(["claude", "codex", "antigravity"]).optional().describe("Which company's AI. Without it Harbor mixes."),
            strength: z
              .enum(teamStrengths)
              .optional()
              .describe("strong: hard thinking. normal: most work. light: simple, much of it."),
          }),
        )
        .min(1)
        .max(TEAM_MEMBERS_MAX - 1),
    }),
  ),
  tool(
    "dismiss",
    leader,
    "Let a member go that is no longer needed. Its unfinished task is open again.",
    z.strictObject({ name: whom, why: text(600) }),
  ),
  tool(
    "set_check",
    leader,
    "Agree on the command that shows whether the work is right (tests, a build, a script that measures). Harbor runs it itself before the team can finish, in the shared copy; see your first message for the folder and the shell.",
    z.strictObject({ command: text(1000), why: text(600) }),
  ),
  tool(
    "run_check",
    (m) => m.role === "leader" || m.role === "critic",
    "Let Harbor run the agreed check on the shared copy now. You get the outcome as a message.",
    z.strictObject({}),
  ),
  tool(
    "ask_user",
    everybody,
    "Ask the user. Only for what the team cannot find out or decide itself: a wish, a permission, something only the user has. The user may answer hours later, so go on with everything that does not depend on it. You are called when the answer comes.",
    z.strictObject({
      text: text(1500).describe("One question in plain words, understandable without knowing your work."),
      options: z.array(text(80)).min(2).max(5).optional().describe("Answers to choose from. The user can also write an own one."),
    }),
  ),
  tool(
    "take_back",
    everybody,
    "Take back a question to the user that needs no answer any more, also one about a command that was held back.",
    z.strictObject({ id: id("Q", "Q2") }),
  ),
  tool(
    "note",
    everybody,
    "Save something in the project's notes that later work needs: a lasting fact, or a finished trial with its outcome, also when it failed. Not progress, not plans.",
    z.strictObject({
      kind: z.enum(["fact", "trial"]),
      text: text(1200).describe("One or two sentences, understandable without this team."),
      outcome: z.enum(["kept", "dropped", "open"]).optional().describe("For a trial."),
      result: text(1000).optional().describe("For a trial: what came out, numbers with the file they come from."),
      reason: text(1000).optional().describe("Why it was dropped."),
      files: paths.optional(),
    }),
  ),
  tool(
    "wake_me",
    everybody,
    "You wait for something that runs without you, such as a training or a long download. Start it so that it goes on after your turn, call this, then end your turn. You are called again after the given time.",
    z.strictObject({
      minutes: z.number().min(1).max(1440),
      why: text(300).describe("What you wait for."),
    }),
  ),
  tool(
    "finish",
    leader,
    "The goal is reached. Harbor then runs the agreed check, and a member that did not do the work tries to find what is wrong with the result. If both pass, the team is finished. Otherwise you get what was found.",
    z.strictObject({
      result: text(8000).describe(
        "The result for the user, in plain words: what came out, where it is, what is uncertain or was not checked, and what was left out because it was not allowed or a question stayed open. Open questions close with the team: do not ask the user to answer them.",
      ),
      files: paths.optional().describe("The files the user should open."),
      unchecked: text(600).optional().describe("Only when no check command makes sense for this work: why."),
    }),
  ),
  tool(
    "verdict",
    critic,
    "Your judgment of the finished result, once, at the end of the review you were asked for.",
    z.strictObject({
      pass: z.boolean().describe("false when something is wrong that the user would mind."),
      text: text(3000).describe("What you looked at and what you found."),
      objections: z.array(text(1000)).max(10).optional().describe("Each fault on its own, with how to see it."),
    }),
  ),
  tool(
    "board",
    everybody,
    "Shows where the team stands: members, tasks, opinions, questions.",
    z.strictObject({}),
    true,
  ),
  tool(
    "read",
    everybody,
    "Shows one thing in full: a message (#41), a task (T3), an opinion with everything said about it (O4), a gathering (G1), a check (C2) or the plan.",
    z.strictObject({ ref: z.string().trim().min(1).max(20) }),
    true,
  ),
] as const;

type Entry = (typeof table)[number];
export type TeamToolName = Entry["name"];
/** A checked call: `{ tool: "say", input: { to, text } }`. */
export type TeamCall = { [K in Entry as K["name"]]: { tool: K["name"]; input: z.output<K["input"]> } }[Entry["name"]];
export type TeamCallInput<Name extends TeamToolName> = Extract<TeamCall, { tool: Name }>["input"];

/** The tools this member has. */
export function toolSpecs(team: Team, member: TeamMember): TeamToolSpec[] {
  return table
    .filter((t) => t.who(member, team))
    .map((t) => {
      const { $schema: _, ...inputSchema } = z.toJSONSchema(t.input, { io: "input" }) as Record<string, unknown>;
      return { name: t.name, description: t.description, inputSchema, ...(t.reads ? { reads: true } : {}) };
    });
}

/** Checks what an AI sent. A refusal names the field, so that it can repair
 * the call by itself. */
export function readCall(
  team: Team,
  member: TeamMember,
  name: string,
  args: unknown,
): { call: TeamCall } | { problem: string } {
  const entry = table.find((t) => t.name === name);
  if (!entry) return { problem: `There is no tool "${name}".` };
  if (!entry.who(member, team)) return { problem: `"${name}" is not yours. ${entry.who === leader ? "Only the leader uses it." : ""}`.trim() };
  const parsed = entry.input.safeParse(args ?? {});
  if (parsed.success) return { call: { tool: entry.name, input: parsed.data } as TeamCall };
  const what = parsed.error.issues
    .slice(0, 4)
    .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
    .join(" · ");
  return { problem: `The call was not carried out. ${what}` };
}

/** Tools that end a member's work on its task or say why it is not over. */
export const taskEnds: TeamToolName[] = ["done", "blocked", "wake_me", "ask", "ask_user"];
export { notLeader };
