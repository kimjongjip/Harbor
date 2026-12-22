import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { CliProgress } from "./cli-progress.js";
import {
  debaterRole,
  divergent,
  exploring,
  ideating,
  moderatorAccess,
  moderatorRole,
  seekingIdeas,
} from "./debate-roles.js";
import {
  attributeGpu,
  gpuByIndex,
  type GpuProbe,
  type GpuTurn,
} from "./gpu-usage.js";
import {
  DEBATE_BRIEF_ORIGINAL,
  DEBATE_MAX_PARTICIPANTS,
  DEBATE_MAX_ROUNDS,
  DEBATE_MODERATOR_NAME,
  DEBATE_SCRIBE_NAME,
  DEBATE_TEXT_LIMIT,
  debateAccesses,
  debateAddressees,
  debateBrief,
  debateCriticStance,
  debateDecision,
  debateDivergentRounds,
  debateGoals,
  debateEffortAllowed,
  debateIdeaStage,
  debateOpeningSpeakers,
  debatePosition,
  debateReservedNames,
  debateProviderName,
  debateProviders,
  debateProviderTool,
  debateRecordFile,
  debateRecordFileValid,
  debateRelay,
  debateTitle,
  type Debate,
  type DebateGpu,
  type DebateMessage,
  type DebateModerator,
  type DebateParticipant,
  type DebateParticipantStatus,
  type DebateScribe,
  type DebateScribeStatus,
  type DebateSummary,
} from "../shared/debate.js";

export const DEBATES_TOTAL = 60;
const MESSAGES_PER_DEBATE = 600;
const STORE_CHARACTERS = 6000000;
const FILE_BYTES = 48 * 1024 * 1024;
/** Every turn resends the discussion, so older turns give way to newer ones.
 * The user's own words are never cut: a long question carries the
 * constraints and the answer format the debaters must follow. */
const PROMPT_CHARACTERS = 60000;
const MESSAGE_PROMPT_CHARACTERS = 8000;
const USER_PROMPT_CHARACTERS = 60000;
/** 을 after a final consonant, 를 after a vowel. */
const objectParticle = (word: string) => {
  const code = word.charCodeAt(word.length - 1) - 0xac00;
  return code >= 0 && code < 11172 && code % 28 ? "을" : "를";
};
/** How often the GPU watch looks at the servers a turn uses. */
const GPU_INTERVAL = 15000;
/** Extra rounds after a finished topic stop here. */
const ROUND_CEILING = DEBATE_MAX_ROUNDS + 4;

export type DebateRunInput = {
  hostId: string;
  cwd: string;
  /** A participant, or the scribe under its own name. */
  agent: Pick<DebateParticipant, "provider" | "model" | "effort" | "name">;
  /** "edit" is the scribe's: files only, no commands. */
  access: "full" | "read" | "edit" | "none";
  /** The role card, sent as the CLI's system prompt (see debate-roles). */
  system?: string;
  prompt: string;
  /** Runs the answer apart from Harbor under this id; a restarted Harbor
   * passes the same id to pick it up again. */
  job: string;
};
export type DebateRun = (
  input: DebateRunInput,
  signal: AbortSignal,
  progress: (event: CliProgress) => void,
) => Promise<{ text: string; model?: string }>;
type Dependencies = {
  run: DebateRun;
  /** A topic ended: its summary, or the last answer when only one spoke. */
  concluded?: (debate: Debate, text: string) => void;
  /** Resolves and checks a folder on the host; throws when it is unusable. */
  resolve: (hostId: string, cwd: string) => Promise<string>;
  /** Shows which server and GPU a turn's jobs use (see gpu-usage). */
  gpu?: {
    /** The Harbor servers a shell command connects to with ssh. */
    hosts(command: string): string[];
    /** The server's name and the user's GPU processes there. */
    probe(hostId: string): Promise<{ host: string; probe: GpuProbe } | undefined>;
    interval?: number;
  };
};

const fail = (message: string, status: number) =>
  Object.assign(new Error(message), { status });
const turnKey = (debateId: string, participantId: string) =>
  debateId + "\0" + participantId;
/** After a restart: keep when the answer started, forget what the CLI
 * last printed. */
function settleLive(status: { activityAt?: number; activity?: string; warning?: string }) {
  delete status.activityAt;
  delete status.activity;
  delete status.warning;
}
/** Fields that only describe a running turn. */
function clearLive(
  status: Pick<
    DebateParticipantStatus,
    "startedAt" | "activityAt" | "activity" | "warning" | "gpu"
  >,
) {
  delete status.startedAt;
  delete status.activityAt;
  delete status.activity;
  delete status.warning;
  delete status.gpu;
}

const scribeIdle = (): DebateScribeStatus => ({
  state: "idle",
  recorded: 0,
  runs: 0,
  workedMs: 0,
});

const nameSchema = z
  .string()
  .trim()
  .min(1, "참여자 이름을 입력하세요.")
  .max(24, "참여자 이름은 24자까지 쓸 수 있습니다.")
  .regex(/^[^\s@:：*[\]]+$/, "참여자 이름에는 공백, @, :, *, [ ]를 쓸 수 없습니다.")
  .refine(
    (name) => !debateReservedNames.includes(name),
    `${debateReservedNames.join("·")}는 역할 이름이라 참여자 이름으로 쓸 수 없습니다.`,
  );
const modelSchema = z
  .string()
  .trim()
  .max(150)
  .refine(
    (value) => !value || /^[a-zA-Z0-9][a-zA-Z0-9._:/@+\-[\]]*$/.test(value),
    "모델 ID에는 공백이나 셸 제어 문자를 쓸 수 없습니다.",
  );
const participantInput = z
  .object({
    id: z.string().uuid().optional(),
    provider: z.enum(debateProviders),
    name: nameSchema.optional(),
    model: modelSchema.optional(),
    effort: z.string().trim().max(20).optional(),
    stance: z.string().trim().max(200).optional(),
    afterOpening: z.boolean().optional(),
  })
  .strict();
const settingsInput = z
  .object({
    maxRounds: z.number().int().min(1).max(DEBATE_MAX_ROUNDS),
    progress: z.enum(["auto", "step"]),
    order: z.enum(["turns", "parallel"]),
    files: z.enum(debateAccesses),
    summarizerId: z.string().uuid(),
    goal: z.enum(debateGoals),
  })
  .partial()
  .strict();
const recordFile = z
  .string()
  .trim()
  .max(200)
  .refine(
    (file) => !file || debateRecordFileValid(file),
    "기록 파일은 토론 폴더 안의 상대 경로이고 .md로 끝나야 합니다.",
  );
const scribeInput = z
  .object({
    provider: z.enum(debateProviders),
    model: modelSchema.optional(),
    effort: z.string().trim().max(20).optional(),
    file: recordFile.optional(),
  })
  .strict();
const moderatorInput = z
  .object({
    provider: z.enum(debateProviders),
    model: modelSchema.optional(),
    effort: z.string().trim().max(20).optional(),
  })
  .strict();
const textInput = z
  .string()
  .max(DEBATE_TEXT_LIMIT, `한 번에 ${DEBATE_TEXT_LIMIT}자까지 보낼 수 있습니다.`)
  .refine((text) => Boolean(text.trim()), "내용을 입력하세요.");
export const debateCreate = z
  .object({
    title: z.string().trim().max(80).optional(),
    hostId: z.string().min(1).max(128),
    cwd: z.string().trim().max(1024).optional(),
    participants: z
      .array(participantInput)
      .min(1)
      .max(DEBATE_MAX_PARTICIPANTS)
      .optional(),
    settings: settingsInput.optional(),
    moderator: moderatorInput.optional(),
    question: textInput.optional(),
  })
  .strict();
export const debateUpdate = z
  .object({
    title: z.string().trim().max(80).optional(),
    hostId: z.string().min(1).max(128).optional(),
    cwd: z.string().trim().max(1024).optional(),
    participants: z
      .array(participantInput)
      .min(1, "참여자는 한 명 이상이어야 합니다.")
      .max(
        DEBATE_MAX_PARTICIPANTS,
        `참여자는 ${DEBATE_MAX_PARTICIPANTS}명까지 넣을 수 있습니다.`,
      )
      .optional(),
    settings: settingsInput.optional(),
    /** null removes the scribe. */
    scribe: scribeInput.nullable().optional(),
    /** null removes the moderator. */
    moderator: moderatorInput.nullable().optional(),
  })
  .strict();
export const debateSend = z.object({ text: textInput }).strict();
export const debateBegin = z
  .object({
    brief: z
      .string()
      .max(DEBATE_TEXT_LIMIT, `주제안은 ${DEBATE_TEXT_LIMIT}자까지 쓸 수 있습니다.`)
      .refine((text) => Boolean(text.trim()), "주제안을 입력하세요."),
  })
  .strict();
const gpuSchema = z.object({
  hostId: z.string().max(128),
  host: z.string().max(120),
  gpu: z.number().int().nonnegative(),
  memoryMiB: z.number().nonnegative(),
  task: z.string().max(160).optional(),
});

const statusSchema = z.object({
  state: z.enum(["idle", "queued", "working", "done", "failed"]),
  startedAt: z.number().optional(),
  turns: z.number().int().nonnegative(),
  workedMs: z.number().nonnegative(),
  characters: z.number().int().nonnegative(),
  lastModel: z.string().max(200).optional(),
  lastAnswerAt: z.number().optional(),
  position: z.enum(["settled", "open", "question"]).optional(),
  error: z.string().max(500).optional(),
  job: z.string().max(64).optional(),
  aside: z.boolean().optional(),
});
const messageSchema = z.object({
  id: z.string().min(1).max(64),
  kind: z.enum(["user", "answer", "moderator", "summary", "notice"]),
  stage: z.enum(["framing", "aside"]).optional(),
  relay: z.boolean().optional(),
  brief: z.string().max(DEBATE_TEXT_LIMIT).optional(),
  framed: z.boolean().optional(),
  gpu: z.array(gpuSchema).max(16).optional(),
  topic: z.number().int().nonnegative(),
  round: z.number().int().nonnegative(),
  at: z.number(),
  participantId: z.string().max(64).optional(),
  speaker: z.string().max(40).optional(),
  text: z.string().max(64000),
  to: z.array(z.string().max(64)).max(DEBATE_MAX_PARTICIPANTS).optional(),
  position: z.enum(["settled", "open", "question"]).optional(),
  decision: z.enum(["continue", "conclude"]).optional(),
  model: z.string().max(200).optional(),
  effort: z.string().max(20).optional(),
  ms: z.number().nonnegative().optional(),
  failed: z.boolean().optional(),
});
const debateSchema = z.object({
  id: z.string().uuid(),
  title: z.string().max(120),
  hostId: z.string().min(1).max(128),
  cwd: z.string().max(1024),
  createdAt: z.number(),
  updatedAt: z.number(),
  participants: z
    .array(
      z.object({
        id: z.string().uuid(),
        provider: z.enum(debateProviders),
        name: z.string().min(1).max(40),
        model: z.string().max(150).optional(),
        effort: z.string().max(20).optional(),
        stance: z.string().max(200).optional(),
        afterOpening: z.boolean().optional(),
      }),
    )
    .max(DEBATE_MAX_PARTICIPANTS),
  status: z.enum(["draft", "framing", "running", "paused", "done", "stopped"]),
  topic: z.number().int().nonnegative(),
  round: z.number().int().nonnegative(),
  phase: z
    .enum(["framing", "opening", "answer", "moderate", "summary"])
    .optional(),
  summaryRequested: z.boolean().optional(),
  settings: z.object({
    maxRounds: z.number().int().min(1).max(DEBATE_MAX_ROUNDS),
    progress: z.enum(["auto", "step"]),
    order: z.enum(["turns", "parallel"]),
    files: z.enum(debateAccesses),
    summarizerId: z.string().max(64).optional(),
    goal: z.enum(debateGoals).optional(),
  }),
  messages: z.array(messageSchema).max(MESSAGES_PER_DEBATE),
  participantStatus: z.record(z.string(), statusSchema),
  scribe: z
    .object({
      provider: z.enum(debateProviders),
      model: z.string().max(150).optional(),
      effort: z.string().max(20).optional(),
      file: z.string().max(200).optional(),
    })
    .optional(),
  scribeStatus: z
    .object({
      state: z.enum(["idle", "working", "done", "failed"]),
      startedAt: z.number().optional(),
      error: z.string().max(500).optional(),
      recorded: z.number().int().nonnegative(),
      recordedAt: z.number().optional(),
      note: z.string().max(300).optional(),
      runs: z.number().int().nonnegative(),
      workedMs: z.number().nonnegative(),
      job: z.string().max(64).optional(),
    })
    .optional(),
  moderator: z
    .object({
      id: z.string().uuid(),
      provider: z.enum(debateProviders),
      model: z.string().max(150).optional(),
      effort: z.string().max(20).optional(),
    })
    .optional(),
});

const characters = (d: Debate) =>
  d.messages.reduce((n, m) => n + m.text.length, 0);
const label = (p: Pick<DebateParticipant, "model" | "effort">) =>
  [p.model, p.effort].filter(Boolean).join(" · ");
const rosterLine = (x: DebateParticipant, waits = false) =>
  `- ${x.name}: ${debateProviderTool[x.provider]}${label(x) ? ` (${label(x)})` : ""}${x.stance ? ` · role: ${x.stance}` : ""}${waits ? " · joins from round 2" : ""}`;
type Row = {
  speaker: string;
  topic: number;
  round: number;
  text: string;
  /** The speaker's own closing [입장] line. */
  position?: string;
};
const positionWord = { settled: "합의", open: "이견", question: "질문" } as const;
/** A turn: the moderator's opening is round 0 of its topic. */
type At = {
  topic: number;
  round: number;
  phase: "framing" | "opening" | "answer" | "moderate" | "summary" | "aside";
};
/** The newest messages that fit, oldest first. The user's messages are
 * kept whole; an AI's long answer is cut. */
function discussionRows(
  messages: readonly DebateMessage[],
  budget = PROMPT_CHARACTERS,
) {
  const rows: Row[] = [];
  let omitted = false;
  for (const m of [...messages].reverse()) {
    const text = (m.failed ? "(답변 실패)" : m.text).slice(
      0,
      m.kind === "user" ? USER_PROMPT_CHARACTERS : MESSAGE_PROMPT_CHARACTERS,
    );
    if (text.length > budget) {
      omitted = true;
      break;
    }
    budget -= text.length;
    rows.unshift({
      speaker:
        m.kind === "user"
          ? "user"
          : m.kind === "moderator"
            ? `${DEBATE_MODERATOR_NAME} (moderator${m.relay ? ", relaying the user" : ""})`
            : (m.speaker || "participant") + (m.kind === "summary" ? " (summary)" : ""),
      topic: m.topic,
      round: m.round,
      text,
      ...(m.position ? { position: positionWord[m.position] } : {}),
    });
  }
  return { rows, omitted };
}

/** The record file's full path on the debate's host. */
export const debateRecordPath = (d: Debate, file: string) =>
  d.cwd.replace(/[\\/]+$/, "") + "/" + file.replace(/\\/g, "/");

/** The text the scribe receives: what is new since its last update. */
export function scribePrompt(d: Debate, file: string, from: number) {
  // The topic's question carries what came of shaping it with the moderator.
  const fresh = d.messages
    .slice(from)
    .filter((m) => m.kind !== "notice" && !m.stage);
  const { rows, omitted } = discussionRows(fresh);
  return [
    `You are the scribe (${DEBATE_SCRIBE_NAME}) of a roundtable discussion that Harbor runs for its user. You do not take part in the discussion; you keep its written record.`,
    `Discussion title: ${d.title}`,
    "Participants:\n" + d.participants.map((x) => rosterLine(x)).join("\n"),
    `Record file: ${debateRecordPath(d, file)}`,
    [
      "Rules:",
      "- Read the record file first if it exists, then update it in place so that it covers the whole discussion up to now. Create it, and its folder, if it does not exist yet.",
      "- Write Markdown in the language the user writes in.",
      `- Layout: a title line, then a short header with the date and the participants (their CLI, model and effort). For each topic a section with the user's question, then one section per round with one bullet per participant: their main points, the evidence or files they relied on, files they changed or commands they ran, questions they asked (@Name) and answers they gave, and whether their position changed. End each round with one line on where things stand (agreement, disagreement, open questions). User messages added during a round belong to that round. When the discussion has a moderator (${DEBATE_MODERATOR_NAME}), record its opening and its note after each round briefly: the issues it named, the tasks it gave and its call. When a summary exists, add its conclusion under the topic.`,
      "- Record faithfully what was said. Do not add your own opinions or new arguments. Keep the earlier sections as they are, except to correct a mistake.",
      "- Change no other file and run no commands.",
      "- When you are done, reply with one short line saying what you recorded.",
    ].join("\n"),
    (from
      ? "Earlier messages are already in the record file. "
      : "This is the first update. ") +
      (omitted ? "Some older new messages were omitted for length. " : "") +
      "New since the last update (oldest first, JSON):\n" +
      JSON.stringify(rows),
  ].join("\n\n");
}

/** Who can still answer a question `p` asks in this turn. Nobody in the
 * opening, where everyone answers at once without seeing the others. In the
 * last round only those who still speak after `p` (turn order); otherwise
 * anyone, in this round or first in the next. */
export function questionTargets(d: Debate, p: DebateParticipant, at: At) {
  // Generating rounds only add ideas; questions start the judging early.
  if (at.phase !== "answer" || at.round <= 1 || divergent(d, at.round)) return [];
  const others = d.participants.filter((x) => x.id !== p.id);
  if (at.round < d.settings.maxRounds) return others;
  if (d.settings.order !== "turns") return [];
  return others.filter(
    (x) =>
      !d.messages.some(
        (m) =>
          m.kind === "answer" &&
          !m.failed &&
          m.participantId === x.id &&
          m.topic === at.topic &&
          m.round === at.round,
      ),
  );
}

/** The discussion as one speaker sees it: the topic's question in full on
 * its own, then the newest messages that fit. Shaping the topic with the
 * moderator stays out; the question carries what came of it. */
function discussionFor(d: Debate, at: At, hide: (m: DebateMessage) => boolean) {
  const visible = d.messages.filter(
    (m) => m.kind !== "notice" && !m.stage && !hide(m),
  );
  const question = visible.find(
    (m) => m.kind === "user" && m.topic === at.topic,
  );
  const asked = question?.text.slice(0, USER_PROMPT_CHARACTERS) || "";
  const { rows, omitted } = discussionRows(
    visible.filter((m) => m !== question),
    Math.max(20000, PROMPT_CHARACTERS - asked.length),
  );
  return [
    question
      ? `The user's question for this discussion, in full (follow its constraints and any answer format it asks for):\n<<<\n${asked}\n>>>`
      : "",
    (omitted ? "Earlier messages were omitted for length.\n" : "") +
      `Discussion so far without that question (oldest first, JSON; "position" is the speaker's own closing line):\n` +
      JSON.stringify(rows),
  ]
    .filter(Boolean)
    .join("\n\n");
}

const moderatorLine = (d: Debate) =>
  d.moderator
    ? `Moderator: ${DEBATE_MODERATOR_NAME} · ${debateProviderTool[d.moderator.provider]}${label(d.moderator) ? ` (${label(d.moderator)})` : ""}`
    : "";
/** A user message added while this round runs. */
const userInRound = (d: Debate, at: At) =>
  d.messages.some(
    (m) =>
      m.kind === "user" &&
      !m.stage &&
      m.topic === at.topic &&
      m.round === at.round &&
      at.round > 1,
  );

/** Participants with a critic role. From round 2 they speak first in a turn
 * order, so the others answer their points in the same round. */
const criticsOf = (d: Debate) =>
  d.settings.order === "turns"
    ? d.participants.filter((x) => debateCriticStance(x.stance))
    : [];
/** Critics who review first in this round: none while ideas are generated,
 * since a dedicated critic held back originality there. */
const reviewersIn = (d: Debate, round: number) =>
  divergent(d, round) ? [] : criticsOf(d);

/** Starting angles for the first ideas in an "ideate" room, one per
 * debater, so the first ideas spread out without anyone choosing where to
 * look. Operations rather than personas: persona prompts did less for idea
 * diversity than asking for bolder, more different ideas, and "experts
 * from different fields" even narrowed it. */
const ideaLenses = [
  "Follow the cost: find where the time, cost or effort actually goes in what the user has now, and attack the largest part in a way nobody has tried.",
  "Reframe the problem: question what is being optimized or what the unit of work is, and look for ideas that only appear under a different framing.",
  "Remove a constraint: drop one condition the user fixed, see what becomes possible, then look for a way to keep most of that gain within the conditions.",
  "Borrow a mechanism: take a mechanism that solved a similar problem in another kind of system or another field, name it, and adapt it here.",
  "Invert or go to an extreme: do the opposite of what the current approach does, or push one parameter to an extreme, and see what design that suggests.",
  "Combine: join two existing mechanisms, from the user's work or elsewhere, that are not used together yet.",
];
/** What a generating round after the first asks of each debater. */
const ideaMoves = {
  build:
    "develop each into a stronger idea: add a mechanism, carry it to a new case, or combine it with another idea",
  twist:
    "push each somewhere unexpected: invert it, take it to an extreme, drop a condition the user fixed, connect it with something from a distant field, or join two ideas that look unrelated",
  widen:
    "either develop each into a stronger idea (add a mechanism, carry it to a new case, combine it with another idea) or push it somewhere unexpected (invert it, take it to an extreme, drop a fixed condition, borrow from a distant field)",
};
const ideaRoundName = {
  build: "build on the others' ideas",
  twist: "twist and invert the ideas",
  widen: "build on and twist the others' ideas",
};
/** An "ideate" summary keeps what was generated but not tested: an empty
 * ranking after the tests should not throw the pool away. */
const ideaSummaryHeadings =
  "유망한 아이디어, 검증하지 못한 후보, 조건을 바꾸면 열리는 아이디어, 기각된 아이디어, 다음에 해 볼 것";
const ideaSummaryRules = [
  "유망한 아이디어: the candidates that held up in testing, ranked; for each, what it is, why it ranks there, the evidence for and against it, and the next experiment. If none held up, say so in one line.",
  "검증하지 못한 후보: the generated ideas nobody tested, the most promising first, each with one line on why it could matter and its cheapest first check; do not drop an idea only because nobody tested it.",
  "조건을 바꾸면 열리는 아이디어: ideas that change a condition the user fixed, with the condition and what changing it would buy; the user decides on them.",
  "기각된 아이디어: one line each with the reason, so the user does not try it again in the same form.",
  "다음에 해 볼 것: the cheapest experiments that would change the ranking, in order.",
  "Rank tested ideas by the strength of the evidence and untested ones by judgment, and say which is which; never rank by who proposed an idea, how many back it or which model said it.",
];
/** Whether `p` already answered in this round. */
const spokeIn = (d: Debate, id: string, at: At) =>
  d.messages.some(
    (m) =>
      m.kind === "answer" &&
      !m.failed &&
      m.participantId === id &&
      m.topic === at.topic &&
      m.round === at.round,
  );
/** The moderator's task or direction for `p` in this turn, from its note on
 * the last round, or from its opening in round 1. */
const assignedTo = (d: Debate, p: DebateParticipant, at: At) =>
  at.phase === "answer" &&
  d.messages.some(
    (m) =>
      m.kind === "moderator" &&
      !m.stage &&
      m.topic === at.topic &&
      m.round === at.round - 1 &&
      m.to?.includes(p.id),
  );

/** The moderator passed on a direction from the user since `p` last
 * answered in this topic. */
const relayedSince = (d: Debate, p: DebateParticipant, at: At) => {
  let last = -1;
  d.messages.forEach((m, i) => {
    if (m.kind === "answer" && !m.failed && m.participantId === p.id && m.topic === at.topic)
      last = i;
  });
  return d.messages.some((m, i) => i > last && m.relay && m.topic === at.topic);
};

/** The message one participant receives for its turn; how it debates is
 * in its role card (debaterRole). */
export function debatePrompt(d: Debate, p: DebateParticipant, at: At) {
  const ideate = ideating(d);
  const explore = exploring(d) || ideate;
  // An "ideate" room's round: generating (invent, build, twist, widen) or
  // testing (verify).
  const stage =
    ideate && at.phase === "answer"
      ? debateIdeaStage(d.settings.maxRounds, at.round)
      : undefined;
  const generating = !!stage && stage !== "verify";
  const openers = debateOpeningSpeakers(d.participants, d.settings.maxRounds);
  const roster = d.participants
    .map(
      (x) =>
        rosterLine(x, !openers.includes(x)) + (x.id === p.id ? "  ← you" : ""),
    )
    .join("\n");
  // A participant that sat out the opening speaks for the first time.
  const joining =
    at.phase === "answer" &&
    at.round > 1 &&
    !openers.includes(p) &&
    !d.messages.some(
      (m) =>
        m.kind === "answer" &&
        !m.failed &&
        m.participantId === p.id &&
        m.topic === at.topic,
    );
  const opening = at.phase === "answer" && at.round === 1;
  // Opening answers stay independent of each other.
  const discussion = discussionFor(
    d,
    at,
    (m) =>
      opening && m.kind === "answer" && m.topic === at.topic && m.round === 1,
  );
  const max = d.settings.maxRounds;
  const final = at.phase === "answer" && !opening && at.round >= max;
  const targets = questionTargets(d, p, at);
  const assigned = assignedTo(d, p, at);
  const critics =
    at.phase === "answer" && !opening ? reviewersIn(d, at.round) : [];
  const critic = critics.some((x) => x.id === p.id);
  // Critics who reviewed before this participant in this round.
  const reviewed = critic
    ? []
    : critics.filter((x) => spokeIn(d, x.id, at)).map((x) => x.name);
  const rules = [
    "This turn:",
    relayedSince(d, p, at)
      ? `- Since your last turn the moderator passed on a direction from the user (its message from "${DEBATE_MODERATOR_NAME} (moderator, relaying the user)"). It is the user's word: follow it ahead of other tasks, and say briefly how you took it up.`
      : "",
    opening
      ? "- This is the opening round. Give your own answer and do not address the other participants: they answer at the same time and see your answer only in round 2. Do not ask them questions yet; note open questions in your answer instead, and do not add an [입장] line."
      : "",
    generating
      ? `- This is a generating round: add ideas, do not judge them. Do not run experiments, simulators or benchmarks, and do not argue for or against ideas; reading a file to understand the system is fine. ${opening ? 'Add no "현재 제안" line.' : 'Ask the other participants no questions, and add neither a "현재 제안" line nor an [입장] line.'}`
      : "",
    at.phase === "answer" && !opening && !generating
      ? !final
        ? `- To ask one participant something, write it on its own line as "@Name: question". Answer questions addressed to you (@${p.name}) first.`
        : targets.length
          ? `- This is the last round before the summary. Only ${targets.map((x) => x.name).join(", ")} still speak${targets.length === 1 ? "s" : ""} after you in this round, so ask a question ("@Name: question" on its own line) only to ${targets.length === 1 ? "that participant" : "them"}; nobody else can answer before the summary. Answer questions addressed to you (@${p.name}) first.`
          : `- This is the last round before the summary and nobody can answer a new question now, so do not ask any. Answer questions addressed to you (@${p.name}) first and give your final view.`
      : "",
    at.phase === "answer" && !generating
      ? explore
        ? `- ${opening ? "End your answer with" : "Just before the position line, give"} one line that starts with "현재 제안:" (or the same words in the user's language): the idea you now find most promising, by its label (yours or another participant's), and why in a few words.`
        : `- ${opening ? "End your answer with" : "Just before the position line, give"} your current proposal in one line that starts with "현재 제안:" (or the same words in the user's language).${opening ? "" : " It may be your own, revised, or another participant's that you now support."}`
      : "",
    at.phase === "answer" && !opening && !generating
      ? `- End with one final line that is exactly one of: [입장: 합의] if you now agree with the emerging conclusion${targets.length ? ", [입장: 이견] if a real disagreement remains, or [입장: 질문] if you are waiting for an answer to your question." : " or [입장: 이견] if a real disagreement remains."}`
      : "",
  ]
    .filter(Boolean)
    .join("\n");
  const summaryTask = ideate
    ? `Your task: you are the summarizer. Write the final summary for the user in their language under these headings: ${ideaSummaryHeadings}. ${ideaSummaryRules.join(" ")} Stay faithful to what the participants actually said and add no new ideas or arguments. Do not add an [입장] line.`
    : explore
    ? 'Your task: you are the summarizer. Write the final summary for the user in their language under these headings: 유망한 아이디어 (ranked; for each what it is, why it ranks there, the evidence and the next experiment), 보완하면 살아날 아이디어 (what would have to change), 기각된 아이디어 (one line each with the reason), 남은 이견, 다음에 해 볼 것 (the cheapest experiments that would change the ranking). Rank by evidence and arguments, not by who proposed an idea. Stay faithful to what the participants actually said and add no new arguments. Do not add an [입장] line.'
    : 'Your task: you are the summarizer. Write the final summary for the user in their language under these headings: 결론, 합의한 점, 남은 이견 (who holds which view and why), 확인이 필요한 것. Base the conclusion on each participant\'s latest proposal (their last "현재 제안" line) and note criticism that changed a proposal. Stay faithful to what the participants actually said and add no new arguments. Do not add an [입장] line.';
  const lens = ideaLenses[Math.max(0, openers.indexOf(p)) % ideaLenses.length];
  const openingTask = ideate
    ? [
        `Your task: round 1 of ${max}, a generating round. Nobody judges ideas in this round, and you cannot see the others' ideas yet.`,
        `Start from this angle: ${lens} Leave it for an idea that is clearly better.`,
        "Work in two steps. First list for yourself as many short candidate ideas as you can, eight or more; the list need not appear in your answer. Then keep the 4 to 6 that differ most from each other and from what the user already has, and rewrite each to be bolder and more specific. Write only that final set.",
        'For each idea give its label, then 2 to 4 lines: what it is, what is new compared with what the user already has, and why it could matter a lot if it works. Mark an idea that changes a condition the user fixed with "(조건 변경: which condition)". This answer may run to about 450 words.',
      ].join("\n")
    : explore
    ? `Your task: round 1 of ${max} (opening). Propose 2 or 3 distinct candidate ideas for the user's question${assigned ? `, starting from the direction the moderator gave you (@${p.name}); you may add an idea from elsewhere if it is clearly better` : d.moderator ? ", keeping in mind the issues the moderator listed" : ""}. The other participants answer at the same time, and you cannot see their opening answers yet.`
    : `Your task: round 1 of ${max} (opening). Give your own independent answer to the user's latest question${d.moderator ? ", keeping in mind the issues the moderator listed" : ""}. The other participants answer at the same time, and you cannot see their opening answers yet.`;
  const roundTask = [
    `Your task: round ${at.round}${at.round > max ? " (extra round)" : ` of ${max}`}.`,
    joining
      ? `You sat out the opening round on purpose, so this is your first turn: read the opening answers above and respond to them${p.stance ? ` in your role (${p.stance})` : ""}. Name the specific claims you examine.`
      : "",
    critic
      ? `You speak first in this round, so the others answer your review in this round. Read the latest ${explore ? "ideas" : "answers"}${d.moderator ? " and the moderator's note" : ""} above and review ${ideate ? "the candidates under test" : "them"} one by one: the strongest objection to each, with how to fix it or the cheapest check that would settle it; say what has been fixed since your last review and which ${explore ? "idea" : "proposal"} holds up best.`
      : `Read the latest answers${d.moderator ? ` and the moderator's note${ideate ? " (its shortlist of candidates to test and the reserve)" : ""}` : ""} above.`,
    // Without a moderator nobody shortlists the generated ideas.
    ideate && !d.moderator && at.round === debateDivergentRounds(max) + 1 && !critic
      ? "Nobody has shortlisted the ideas yet: first name, one line each, the 2 or 3 ideas on the board you would test first and why, then test them."
      : "",
    assigned ? `First do the task the moderator gave you (@${p.name}).` : "",
    "Answer questions addressed to you first.",
    reviewed.length
      ? `${reviewed.join(", ")} reviewed the ${explore ? "ideas" : "proposals"} first in this round; deal with ${reviewed.length === 1 ? "its" : "their"} points on yours: accept and revise, or rebut once with evidence.`
      : critic
        ? ""
        : `Then deal with the criticism of your ${explore ? "ideas" : "proposal"}: accept and revise, or rebut once with evidence.`,
    critic
      ? ""
      : ideate
        ? "Then take the testing further: run the cheapest check that decides whether a candidate survives, then fix, narrow or drop it. When a candidate dies, take up a variant that avoids the cause or the next idea in reserve. Keep each idea's label and give the full format for the candidates you work on."
        : explore
        ? "Then take the exploration further: strengthen, combine or narrow the most promising ideas, drop the ones the evidence has killed, or bring a new idea if the field has run dry. Keep each idea's label."
        : "Then take the discussion further with your current best proposal: new, revised, or another participant's that you now support and improve.",
    targets.length
      ? 'Ask a clarifying question with "@Name:" only if something is truly ambiguous.'
      : "",
    critic ? "" : `Say briefly whether and why your ${explore ? "view of the ideas" : "proposal"} changed.`,
    userInRound(d, at) ? "The user added a message in this round; address it." : "",
  ]
    .filter(Boolean)
    .join(" ");
  const others = d.participants.filter((x) => x.id !== p.id);
  const generateTask =
    stage && stage !== "invent" && stage !== "verify"
      ? [
          `Your task: round ${at.round} of ${max}, a generating round: ${ideaRoundName[stage]}.`,
          joining ? "You sat out round 1, so this is your first turn." : "",
          `Read all the ideas above${d.moderator ? " and the moderator's note" : ""}.`,
          assigned ? `Start with the ideas the moderator gave you (@${p.name}).` : "",
          `Take 2 or 3 ideas from other participants${stage === "twist" ? ", including ideas built in the last round" : ""}, preferring ones nobody has taken further yet, and ${ideaMoves[stage]}.`,
          `Give each result a new label of your own and name its source ("${p.name}-7 ← ${others[0]?.name || "Other"}-2"). You may add one new idea of your own that is unlike everything above.`,
          "Use the round 1 format, 2 to 4 lines per idea. When an idea looks like it would fail, build the version that would work instead of criticizing it.",
          userInRound(d, at) ? "The user added a message in this round; take it into account." : "",
        ]
          .filter(Boolean)
          .join(" ")
      : "";
  const task =
    at.phase === "summary"
      ? summaryTask
      : opening
        ? openingTask
        : generateTask || roundTask;
  return [
    `You are "${p.name}" in this roundtable; your role card says how to debate.`,
    ["Participants:", roster, moderatorLine(d)].filter(Boolean).join("\n"),
    rules,
    discussion,
    task,
  ].join("\n\n");
}

/** The message the moderator receives for its opening, its note after a
 * round, or the summary; how it chairs is in its role card (moderatorRole). */
export function moderatorPrompt(d: Debate, at: At) {
  const ideate = ideating(d);
  const explore = exploring(d);
  const openers = debateOpeningSpeakers(d.participants, d.settings.maxRounds);
  const roster = d.participants
    .map((x) => rosterLine(x, !openers.includes(x)))
    .join("\n");
  const max = d.settings.maxRounds;
  const next = at.round + 1;
  const critics = criticsOf(d).map((x) => x.name);
  const firstNote = critics.length
    ? ` ${critics.join(", ")} (critic role) speak${critics.length === 1 ? "s" : ""} first in every round anyway; a debater you give a task speaks right after.`
    : ` A debater you give a task speaks first in round ${next}.`;
  const opening = explore
    ? `Your task: open the discussion before round 1. In at most about 150 words: list the 2 to 4 issues that decide which ideas are worth having, then give each first-round debater (${openers.map((x) => x.name).join(", ")}) a different direction to start from, each on its own line as "@Name: direction", so their first ideas spread out. A direction is an angle to search (a mechanism, a part of the system, a kind of change), not an answer; favour no idea. Do not restate the user's question: the debaters read it in full. Add no [진행] line.`
    : 'Your task: open the discussion before round 1. In at most about 120 words: list the 2 to 4 issues the answer depends on, each with what would settle it (a fact to check, a measurement, a file to read, a trade-off to decide). Do not restate the user\'s question: the debaters read it in full. Do not answer the question or favour an option, do not address debaters with "@", and add no [진행] line.';
  // An "ideate" room: notes on the pool while ideas are generated, the
  // screen after the last generating round, then the board while testing.
  const generated = debateDivergentRounds(max);
  const lastNote = next >= max ? ` Round ${next} is the last round before the summary.` : "";
  const ideaNote =
    at.round < generated
      ? [
          `Your task: round ${at.round} of ${max} has ended. It was a generating round, and round ${next} generates too (${ideaRoundName[debateIdeaStage(max, next) as "build" | "twist" | "widen"]}). Write your note in at most about 300 words, under these labels:`,
          '- 아이디어 풀: every idea so far, one line each: its label, who proposed it, what it builds on if anything, and the idea in a phrase. Put near-duplicates on one line ("Claude-2 ≈ Codex-1"). Do not judge, rank or reject ideas yet.',
          `- 다음 라운드: for each debater, on its own line as "@Name: ...", 2 or 3 ideas by other debaters to take further in round ${next}, so that every idea is picked up by someone other than its author and the least developed ones get attention. Favour no idea.`,
          setRight(true),
          "- 진행 점검: only when a debater judged or criticized ideas, or ran experiments, in a generating round; say so in one line.",
          "End with one final line that is exactly [진행: 계속]: the generating rounds always go on.",
        ]
      : at.round === generated
        ? [
            `Your task: round ${at.round} of ${max} has ended; it was the last generating round. Screen the ideas for testing, in at most about 400 words, under these labels:`,
            "- 아이디어 풀: a Markdown table with one row per idea after merging near-duplicates: | 아이디어 | 낸 쪽 | 한 줄 요약 | 새로운 점 | 기대 이득 |.",
            "- 검증 후보: compare the ideas two at a time on how much they would gain if they work, how new they are against what the user has and the closest prior work the debaters named, and how well they fit the user's criteria. Pick 3 or 4 candidates to test first, best first, with one line each on why. Include at least one bold idea with a large possible gain even if it is risky. Your comparison only orders the tests; the tests decide.",
            "- 예비 후보: the next ideas in order, to promote when a candidate dies.",
            "- 조건 변경: ideas that change a condition the user fixed, kept apart; put one up for testing only if the user allowed changing that condition.",
            "- 바로잡기: ideas that left the user's question, one line each with why; keep them off the shortlist and the reserve. Leave the label out when nothing applies.",
            `- 다음 라운드: the tasks for round ${next}, each on its own line as "@Name: task", at most one per debater: the cheapest check that decides whether a candidate survives.${firstNote}${lastNote}`,
            "End with one final line that is exactly [진행: 계속]: the candidates are tested next.",
          ]
        : [
            `Your task: round ${at.round} of ${max} has ended; it was a testing round. Write your note in at most about 250 words, under these labels:`,
            "- 아이디어 보드: a Markdown table with one row per candidate under test and each variant: | 아이디어 | 낸 쪽 | 상태 | 근거와 남은 질문 |. 상태 is one of 유망, 보완 중, 보류, 기각. Keep rejected rows with the reason in one phrase.",
            setRight(false),
            "- 진행 점검: only when something in principle 4 of your card applies; name it and say what to do instead.",
            `- 다음 라운드: the tasks for round ${next}, each on its own line as "@Name: task", at most one per debater, aimed at the check or fix most likely to change the ranking.${firstNote} If fewer than two candidates are 유망 or 보완 중, promote the next ideas from the reserve (예비 후보) instead of asking for new ones; ask for a variant only when it avoids the reason an idea failed.${lastNote}`,
            "End with one final line that is exactly [진행: 계속] or [진행: 정리]. Choose [진행: 정리] when the candidates and the promoted reserve have been tested as far as this discussion can and more rounds would only repeat. Choose [진행: 계속] when another round can test, fix or promote an idea that would change the ranking.",
          ];
  const moderate = ideate
    ? ideaNote
    : explore
    ? [
        `Your task: round ${at.round} of ${max} has ended. Write your note on it in at most about 250 words, under these labels:`,
        "- 아이디어 보드: a Markdown table with one row per idea raised so far: | 아이디어 | 낸 쪽 | 상태 | 근거와 남은 질문 |. 상태 is one of 유망, 보완 중, 보류, 기각. Keep rejected ideas on the board with the reason in one phrase.",
        setRight(false),
        "- 진행 점검: only when something in principle 4 of your card applies; name it and say what to do instead.",
        `- 다음 라운드: the tasks for round ${next}, each on its own line as "@Name: task", at most one per debater, aimed at the check or fix most likely to change the ranking.${firstNote} If fewer than two ideas are 유망 or 보완 중, make round ${next} widen the field: ask for new ideas that avoid the reasons the rejected ones failed.${next >= max ? ` Round ${next} is the last round before the summary.` : ""}`,
        "End with one final line that is exactly [진행: 계속] or [진행: 정리]. Choose [진행: 정리] when the board has stopped changing: the promising ideas have been tested as far as this discussion can, and more rounds would only repeat. Choose [진행: 계속] when another round can test, fix or add an idea that would change the ranking.",
      ]
    : [
        `Your task: round ${at.round} of ${max} has ended. Write your note on it in at most about 200 words, under these labels:`,
        '- 현재 입장: one line per debater who spoke: their current proposal (their "현재 제안" line) and, if it changed this round, what changed it.',
        "- 쟁점: what is now agreed and what is still open; for each open issue, what evidence or argument would settle it.",
        setRight(false),
        "- 진행 점검: only when something in principle 4 of your card applies; name it and say what to do instead.",
        `- 다음 라운드: the tasks for round ${next}, each on its own line as "@Name: task", at most one per debater, aimed at the open issue most likely to change the answer.${firstNote}${next >= max ? ` Round ${next} is the last round before the summary.` : ""}`,
        "End with one final line that is exactly [진행: 계속] or [진행: 정리]. Choose [진행: 정리] when the debaters agree for stated reasons and no open issue would change the answer, or when the remaining disagreement has stopped producing new evidence; the summary records it. Choose [진행: 계속] when another round can settle an issue that matters.",
      ];
  if (userInRound(d, at))
    moderate.push("The user added a message during this round; make sure the next round takes it up.");
  const talk = privateTalk(d, at.topic);
  const summary = ideate
    ? [
        `Your task: the discussion is over. Write the final summary for the user in their language under these headings: ${ideaSummaryHeadings}.`,
        ...ideaSummaryRules.map((rule) => "- " + rule),
        "Stay faithful to what was said and add no new ideas or arguments. Add no [진행] or [입장] line.",
      ]
    : explore
    ? [
        "Your task: the discussion is over. Write the final summary for the user in their language under these headings: 유망한 아이디어, 보완하면 살아날 아이디어, 기각된 아이디어, 남은 이견, 다음에 해 볼 것.",
        "- 유망한 아이디어: ranked; for each, what it is, why it ranks there, the evidence for and against it, and the next experiment.",
        "- 보완하면 살아날 아이디어: what would have to change for each.",
        "- 기각된 아이디어: one line each with the reason, so the user does not try it again in the same form.",
        "- 다음에 해 볼 것: the cheapest experiments that would change the ranking, in order.",
        "- Rank by the strength of the evidence and the arguments, not by who proposed an idea, how many back it or which model said it.",
        "- Stay faithful to what was said and add no new ideas or arguments. Add no [진행] or [입장] line.",
      ]
    : [
        "Your task: the discussion is over. Write the final summary for the user in their language under these headings: 결론, 합의한 점, 남은 이견 (who holds which view and why), 확인이 필요한 것.",
        '- Base the conclusion on the strength of the arguments and the evidence given and on each debater\'s latest proposal (their last "현재 제안" line), not on how many hold a view or which model said it.',
        "- Where the evidence given clearly favours one side of a remaining disagreement, say so and why; otherwise say that it is undecided and what would decide it.",
        "- Note criticism that changed a proposal.",
        "- Stay faithful to what was said and add no new arguments. Add no [진행] or [입장] line.",
      ];
  const task =
    at.phase === "opening"
      ? opening
      : at.phase === "moderate"
        ? moderate.join("\n")
        : summary.join("\n");
  return [
    `You are the moderator (${DEBATE_MODERATOR_NAME}) of this roundtable; your role card says how to chair it.`,
    `Discussion: ${d.title}`,
    `Debaters:\n${roster}`,
    ideate
      ? `Format: up to ${max} round${max === 1 ? "" : "s"}. Round${generated === 1 ? " 1 generates" : `s 1 to ${generated} generate`} ideas without judging: in round 1 the debaters write ideas independently without seeing each other${generated > 1 ? `; from round 2 they ${d.settings.order === "turns" ? "speak in turn" : "answer at the same time"}, read everything said before and build on and twist each other's ideas, critics included` : ""}.${max > generated ? ` From round ${generated + 1} the shortlisted candidates are tested.${critics.length ? ` ${critics.join(", ")} (critic role) speak${critics.length === 1 ? "s" : ""} first in every testing round, so the others answer the criticism in the same round.` : ""}` : ""}`
      : `Format: up to ${max} round${max === 1 ? "" : "s"}. In round 1 the debaters answer independently without seeing each other; from round 2 they ${d.settings.order === "turns" ? "speak in turn" : "answer at the same time"} and read everything said before.${critics.length ? ` ${critics.join(", ")} (critic role) speak${critics.length === 1 ? "s" : ""} first in every round from round 2, so the others answer the criticism in the same round.` : ""}`,
    discussionFor(d, at, () => false),
    talk.length
      ? `Your private conversation with the user during this topic (oldest first, JSON; the debaters saw only what you relayed):\n${JSON.stringify(talk)}\nFollow what the user asked there in this ${at.phase === "summary" ? "summary" : at.phase === "opening" ? "opening" : "note and in the next round's tasks"}; do not quote their private words unless the debaters need them.`
      : "",
    task,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** A note's 바로잡기 label: what went off track and is set right. While
 * ideas are generated only drift and unmarked changes of the user's
 * conditions count; a bold or strange idea is welcome there. */
const setRight = (generating: boolean) =>
  generating
    ? '- 바로잡기: only when an idea left the user\'s question or changed a condition the user fixed without marking it "(조건 변경: …)"; one line each: who, which idea, why. A bold or strange idea is not off track. Leave the label out when nothing applies.'
    : "- 바로잡기: only when something this round went off track (principle 7 of your card); one line each: who, which idea or claim, why in one phrase. The task you give that debater in 다음 라운드 brings it back. Leave the label out when nothing applies.";

/** The moderator's private conversation with the user during a topic and
 * what it relayed from it, oldest first. */
function privateTalk(d: Debate, topic: number) {
  return d.messages
    .filter(
      (m) =>
        m.topic === topic &&
        m.kind !== "notice" &&
        !m.failed &&
        (m.stage === "aside" || m.relay),
    )
    .map((m) => ({
      speaker:
        m.kind === "user"
          ? "user"
          : `${DEBATE_MODERATOR_NAME} (you${m.relay ? ", relayed to the debaters" : ""})`,
      round: m.round,
      text: m.text.slice(0, USER_PROMPT_CHARACTERS),
    }));
}

/** Where the topic stands, for the moderator's private reply. */
function standing(d: Debate) {
  const max = d.settings.maxRounds;
  const answering = d.participants
    .filter((p) => d.participantStatus[p.id]?.state === "working")
    .map((p) => p.name);
  const where =
    d.phase === "opening"
      ? "You are about to open the topic, before round 1."
      : d.phase === "moderate"
        ? `Round ${d.round} of ${max} has ended; your note on it comes next.`
        : `Round ${d.round} of ${max} is running${answering.length ? `; ${answering.join(", ")} ${answering.length === 1 ? "is" : "are"} answering now` : ""}.`;
  return d.status === "paused"
    ? `${where} The discussion is paused until the user resumes it.`
    : where;
}

/** The moderator's reply to the user's private message while a topic runs;
 * it relays to the debaters only what they need to act on. */
export function asidePrompt(d: Debate) {
  const at: At = { topic: d.topic, round: d.round, phase: "aside" };
  return [
    `You are the moderator (${DEBATE_MODERATOR_NAME}) of this roundtable; your role card says how to chair it. While the discussion runs, the user writes to you privately; the debaters do not see this conversation.`,
    `Discussion: ${d.title}`,
    `Debaters:\n${d.participants.map((x) => rosterLine(x)).join("\n")}`,
    `Where it stands: ${standing(d)}`,
    discussionFor(d, at, () => false),
    `Your private conversation with the user during this topic (oldest first, JSON):\n${JSON.stringify(privateTalk(d, d.topic))}`,
    [
      "Your task, in the user's language: answer the user's latest message.",
      "- Ground what you say in the discussion: who proposed or argued what, which ideas stand where, what the evidence shows. When you give your own judgment of how the discussion is going, say that it is yours.",
      '- When the user wants something in the discussion to change (its direction or scope, a condition, an idea to drop, pursue or test, something a debater should stop or start doing), pass it on: end your reply with what the debaters need, between a line "[참여자에게]" and a line "[/참여자에게]". Write it as the moderator, addressed to the debaters, and say that it is the user\'s decision when it is one, so they give it that weight. Put a task for one debater on its own line as "@Name: task". The debaters read it from their next turn. Pass on only what they need to act on, never the user\'s private remarks, and add no proposals of your own to it.',
      "- When the user only asks or comments, answer without that block.",
      "- Say in one line what you passed on, if anything. Your next note on a round also follows this conversation.",
      d.settings.files === "none"
        ? "- Work from the discussion."
        : "- You may read the project files to answer; never change them.",
    ].join("\n"),
  ].join("\n\n");
}

/** The brief's last heading. Generating ideas starts from what already
 * exists, so new ideas go beyond it; a list of issues would fence the
 * search in. */
const lastHeading = (d: Debate) =>
  ideating(d)
    ? "이미 나온 것 (what the user already has, tried or ruled out, so the ideas go beyond it)"
    : "살펴볼 쟁점";

/** The moderator's reply while the user shapes the next topic with it. */
export function framingPrompt(d: Debate) {
  const explore = seekingIdeas(d);
  const topic = d.topic + 1;
  const rows = d.messages
    .filter((m) => m.stage === "framing" && m.topic === topic && !m.failed && m.kind !== "notice")
    .map((m) => ({
      speaker: m.kind === "user" ? "user" : `${DEBATE_MODERATOR_NAME} (you)`,
      text: m.text.slice(0, USER_PROMPT_CHARACTERS),
      ...(m.brief ? { brief: m.brief } : {}),
    }));
  if (d.topic >= 1) return resultsPrompt(d, rows);
  return [
    `You are the moderator (${DEBATE_MODERATOR_NAME}) of a roundtable that has not started this topic yet. The user is shaping it with you first. When the user is satisfied they press a button, and the debaters receive your latest brief followed by the user's own messages from this conversation, verbatim.`,
    `Debaters who will take part:\n${d.participants.map((x) => rosterLine(x)).join("\n")}`,
    `This roundtable ${ideating(d) ? "generates ideas: the debaters first write many distinct ideas without judging them and build on each other's, then the most promising are tested and ranked" : explore ? "explores ideas: the debaters propose several distinct ideas, test them against each other and rank them" : "argues toward one well-supported conclusion"}. It runs up to ${d.settings.maxRounds} round${d.settings.maxRounds === 1 ? "" : "s"}; ${debateAccessNote(d)}`,
    `Conversation so far (oldest first, JSON; "brief" is a brief you proposed):\n${JSON.stringify(rows)}`,
    [
      "Your task, in the user's language:",
      "1. In one or two sentences, say what you understand the user wants from this debate.",
      "2. Ask at most 3 short questions about what is missing or unclear and would change the debate: the goal, constraints that must not change, what a good answer looks like, the scope, what was already tried or ruled out, the form of the answer. Skip anything the user already said. You may read the project files to understand the context; do not ask what you can find there. If nothing important is missing, say that the brief is ready to start.",
      `3. End with the brief, between a line "[주제안]" and a line "[/주제안]". The debaters read the user's own messages right after it, so do not copy long details from them; point to them instead. Write the brief under these headings: 목표, 정한 것 (answers and decisions from this conversation; mark your own assumptions with "가정:"), 좋은 답의 기준, 답의 형식${explore ? " (what to write for each idea)" : ""}, ${lastHeading(d)}. Keep it under about 250 words. Never drop or soften a constraint the user gave, and add none they did not give except as a marked assumption.`,
      "Do not answer the question yourself and do not start the debate.",
    ].join("\n"),
  ].join("\n\n");
}

/** After a topic ends the user talks its results over with the moderator,
 * who has the whole discussion and its summary. A brief for another topic
 * comes only when there is something for the debaters to take further. */
function resultsPrompt(
  d: Debate,
  rows: { speaker: string; text: string; brief?: string }[],
) {
  const explore = seekingIdeas(d);
  return [
    `You are the moderator (${DEBATE_MODERATOR_NAME}) of this roundtable. The discussion of topic ${d.topic} is over; your summary, if there is one, is its last message below. The user now talks the results over with you: ${explore ? "the ideas, their ranking and what to try first" : "the conclusion, the disagreements left and what to do next"}.`,
    `Debaters:\n${d.participants.map((x) => rosterLine(x)).join("\n")}`,
    discussionFor(d, { topic: d.topic, round: d.round, phase: "summary" }, () => false),
    privateTalk(d, d.topic).length
      ? `What the user told you privately while the discussion ran (oldest first, JSON):\n${JSON.stringify(privateTalk(d, d.topic))}`
      : "",
    `Your conversation with the user since then (oldest first, JSON; "brief" is a brief you proposed):\n${JSON.stringify(rows)}`,
    [
      "Your task, in the user's language: answer the user's latest message.",
      "- Ground what you say in the discussion: who proposed or argued what, the evidence and measurements given, why an idea ranks where it does or was rejected. When you add your own judgment beyond the discussion, say that it is yours.",
      `- Go as deep as the user asks: how to try an idea, what to measure first, the risks, how ideas combine, what the summary left out. ${d.settings.files === "none" ? "Work from the discussion." : "You may read the project files; do not ask what you can find there."}`,
      "- If the user shows that the summary got something wrong, or the conversation changes the ranking or the conclusion, say plainly what changes and give the corrected part.",
      "- If the user brings a new topic for the debaters, shape it as before a debate: say what you understand they want and ask at most 3 short questions about what is missing and would change the debate.",
      `- Only when the user wants the debaters to take something further or brings a new topic, or a question comes up that another debate would settle better than you can, end with a brief for the next topic between a line "[주제안]" and a line "[/주제안]", under these headings: 목표, 정한 것 (what this conversation settled; mark your own assumptions with "가정:"), 좋은 답의 기준, 답의 형식${explore ? " (what to write for each idea)" : ""}, ${lastHeading(d)}; under about 250 words. If the user starts it, the debaters get this discussion, then your brief and the user's messages from this conversation. Otherwise write no brief.`,
      "Do not start a debate yourself.",
    ].join("\n"),
  ]
    .filter(Boolean)
    .join("\n\n");
}
const debateAccessNote = (d: Debate) =>
  d.settings.files === "full"
    ? `the debaters may read and change files under ${d.cwd} and run commands there.`
    : d.settings.files === "read"
      ? `the debaters may read files under ${d.cwd}.`
      : "the debaters answer from the discussion only, without files.";

export class Debates {
  private debates = new Map<string, Debate>();
  private drivers = new Map<string, AbortController>();
  /** The running turn of each debate participant, for skipping it. */
  private turns = new Map<string, AbortController>();
  /** Each debate's moderator work: its turns and private replies queue. */
  private chairs = new Map<string, Promise<void>>();
  /** Each debate's private reply in progress, to cancel with the room. */
  private asides = new Map<string, AbortController>();
  /** Each debate's running scribe update; `again` asks for one more. */
  private scribes = new Map<
    string,
    { controller: AbortController; again: boolean }
  >();
  private readonly file?: string;
  constructor(
    directory: string | undefined,
    private deps: Dependencies,
  ) {
    if (!directory) return;
    mkdirSync(directory, { recursive: true });
    this.file = join(directory, "debates.json");
    let saved: Debate[] = [];
    try {
      if (statSync(this.file).size > FILE_BYTES)
        throw new Error("debate snapshot is too large");
      saved = z
        .object({
          version: z.literal(1),
          debates: z.array(debateSchema).max(DEBATES_TOTAL),
        })
        .parse(JSON.parse(readFileSync(this.file, "utf8"))).debates as Debate[];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      const aside = `${this.file}.unreadable-${Date.now()}`;
      try {
        renameSync(this.file, aside);
      } catch {
        /* the next save writes a fresh file */
      }
      console.warn(`Debates could not be read and were moved to ${aside}`);
      return;
    }
    let changed = false;
    const resume: Debate[] = [],
      records: Debate[] = [];
    for (const d of saved) {
      // Claude and Codex answers run apart from Harbor and are picked up
      // again; without one, a running debate stops and waits for the user.
      const carried = Object.values(d.participantStatus).some(
        (s) => s.state === "working" && s.job,
      );
      if (d.status === "framing") {
        // The moderator's reply on the topic is picked up again; without a
        // job the user's last message waits for another send.
        if (carried) resume.push(d);
        else if (
          d.moderator &&
          d.participantStatus[d.moderator.id]?.state === "working"
        )
          this.push(d, {
            kind: "notice",
            stage: "framing",
            topic: d.topic + 1,
            round: 0,
            text: "Harbor가 다시 시작되어 사회자의 답을 받지 못했습니다. 다시 보내 주세요.",
          });
        changed = true;
      } else if (d.status === "running") {
        if (carried) resume.push(d);
        else d.status = "stopped";
        // AgY answers over ACP with Harbor, so its turn starts over.
        const again = d.participants
          .filter(
            (p) =>
              p.provider === "antigravity" &&
              d.participantStatus[p.id]?.state === "working",
          )
          .map((p) => p.name);
        this.push(d, {
          kind: "notice",
          text: carried
            ? "Harbor가 다시 시작됐습니다. 실행 중이던 CLI의 답을 이어서 받습니다." +
              (again.length ? ` ${again.join(", ")}는 처음부터 다시 답합니다.` : "")
            : "Harbor가 다시 시작되어 토론이 멈췄습니다. 이어가기를 누르면 계속합니다.",
        });
        changed = true;
      }
      // A private reply to the user is not picked up after a restart.
      if (this.asideOpen(d)) {
        this.push(d, {
          kind: "notice",
          stage: "aside",
          text: "Harbor가 다시 시작되어 사회자의 답을 받지 못했습니다. 다시 보내 주세요.",
        });
        changed = true;
      }
      for (const status of Object.values(d.participantStatus)) {
        delete status.aside;
        const keep = carried && status.state === "working" && status.job;
        if (status.state === "working" || status.state === "queued")
          status.state = "idle";
        if (keep) settleLive(status);
        else {
          clearLive(status);
          delete status.job;
        }
      }
      const scribe = d.scribeStatus;
      if (scribe?.state === "working") {
        scribe.state = "idle";
        changed = true;
        if (scribe.job && d.scribe) {
          settleLive(scribe);
          records.push(d);
        } else clearLive(scribe);
      }
      if (scribe && !records.includes(d)) delete scribe.job;
      if (d.scribe && !d.scribeStatus) d.scribeStatus = scribeIdle();
      this.debates.set(d.id, d);
    }
    if (changed) this.save();
    for (const d of resume) this.start(d);
    for (const d of records) this.scribe(d);
  }

  list(): DebateSummary[] {
    return [...this.debates.values()]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((d) => ({
        id: d.id,
        title: d.title,
        hostId: d.hostId,
        status: d.status,
        updatedAt: d.updatedAt,
        topic: d.topic,
        round: d.round,
        participants: d.participants.map(({ id, provider, name }) => ({
          id,
          provider,
          name,
        })),
        working: Object.values(d.participantStatus).filter(
          (s) => s.state === "working",
        ).length,
      }));
  }

  get(id: string) {
    const d = this.debates.get(id);
    if (!d) throw fail("토론방을 찾지 못했습니다. 목록을 다시 확인하세요.", 404);
    return d;
  }

  async create(input: z.infer<typeof debateCreate>) {
    if (this.debates.size >= DEBATES_TOTAL)
      throw fail(
        `토론방은 ${DEBATES_TOTAL}개까지 보관합니다. 지난 토론방을 지운 뒤 만드세요.`,
        409,
      );
    const cwd = await this.deps.resolve(input.hostId, input.cwd || "~");
    const participants = this.participants(
      input.participants || [
        { provider: "claude" },
        { provider: "codex" },
        { provider: "antigravity" },
      ],
      [],
    );
    const now = Date.now();
    const d: Debate = {
      id: randomUUID(),
      title: input.title || "새 토론",
      hostId: input.hostId,
      cwd,
      createdAt: now,
      updatedAt: now,
      participants,
      status: "draft",
      topic: 0,
      round: 0,
      // New rooms generate ideas first and test them after: three
      // generating rounds and two testing rounds.
      settings: {
        maxRounds: 5,
        progress: "auto",
        order: "turns",
        files: "full",
        goal: "ideate",
        ...input.settings,
      },
      messages: [],
      participantStatus: {},
      ...(input.moderator
        ? { moderator: this.moderatorConfig(input.moderator) }
        : {}),
    };
    this.statuses(d);
    this.checkSummarizer(d);
    this.debates.set(d.id, d);
    if (input.question) return this.post(d.id, input.question);
    this.touch(d);
    return d;
  }

  async update(id: string, input: z.infer<typeof debateUpdate>) {
    const d = this.get(id);
    const active =
      d.status === "running" ||
      d.status === "paused" ||
      (d.status === "framing" && this.drivers.has(id));
    if ((input.hostId || input.cwd !== undefined) && active)
      throw fail("토론이 진행 중일 때는 서버와 폴더를 바꿀 수 없습니다. 먼저 멈추세요.", 409);
    let cwd = d.cwd;
    if (input.hostId || input.cwd !== undefined)
      cwd = await this.deps.resolve(input.hostId || d.hostId, input.cwd || "~");
    let participants = d.participants;
    if (input.participants) {
      participants = this.participants(input.participants, d.participants);
      for (const old of d.participants)
        if (
          d.participantStatus[old.id]?.state === "working" &&
          !participants.some((p) => p.id === old.id)
        )
          throw fail(`${old.name}가 답변하는 중이라 지금은 뺄 수 없습니다.`, 409);
    }
    const moderatorWorking =
      !!d.moderator &&
      d.participantStatus[d.moderator.id]?.state === "working";
    if (input.moderator === null && moderatorWorking)
      throw fail(`${DEBATE_MODERATOR_NAME}가 진행하는 중이라 지금은 뺄 수 없습니다.`, 409);
    const moderator =
      input.moderator === null
        ? undefined
        : input.moderator
          ? this.moderatorConfig(input.moderator, d.moderator)
          : d.moderator;
    if (input.title !== undefined) d.title = input.title || d.title;
    if (input.hostId) d.hostId = input.hostId;
    if (moderator) d.moderator = moderator;
    else delete d.moderator;
    d.cwd = cwd;
    d.participants = participants;
    if (input.settings) d.settings = { ...d.settings, ...input.settings };
    if (input.scribe === null) {
      this.scribes.get(id)?.controller.abort();
      this.scribes.delete(id);
      delete d.scribe;
      delete d.scribeStatus;
    } else if (input.scribe) d.scribe = this.scribeConfig(input.scribe, d.scribe);
    if (d.scribe && !d.scribeStatus) d.scribeStatus = scribeIdle();
    this.statuses(d);
    this.checkSummarizer(d);
    this.touch(d);
    return d;
  }

  /** A moderator keeps its id, and so its status, across edits. */
  private moderatorConfig(
    input: z.infer<typeof moderatorInput>,
    previous?: DebateModerator,
  ): DebateModerator {
    const effort =
      input.effort && input.effort !== "default" ? input.effort : undefined;
    if (effort && !debateEffortAllowed(input.provider, effort))
      throw fail(
        `${debateProviderName[input.provider]}에서 쓸 수 없는 effort입니다: ${effort}`,
        400,
      );
    return {
      id: previous?.id || randomUUID(),
      provider: input.provider,
      ...(input.model ? { model: input.model } : {}),
      ...(effort ? { effort } : {}),
    };
  }

  private scribeConfig(
    input: z.infer<typeof scribeInput>,
    previous?: DebateScribe,
  ): DebateScribe {
    const effort =
      input.effort && input.effort !== "default" ? input.effort : undefined;
    if (effort && !debateEffortAllowed(input.provider, effort))
      throw fail(
        `${debateProviderName[input.provider]}에서 쓸 수 없는 effort입니다: ${effort}`,
        400,
      );
    const file = input.file !== undefined ? input.file : previous?.file;
    return {
      provider: input.provider,
      ...(input.model ? { model: input.model } : {}),
      ...(effort ? { effort } : {}),
      ...(file ? { file } : {}),
    };
  }

  /** Updates the record now when something is missing from it. */
  record(id: string) {
    const d = this.get(id);
    if (!d.scribe) throw fail("서기를 먼저 두세요.", 409);
    if (!this.unrecorded(d))
      throw fail("기록할 새 내용이 없습니다.", 409);
    this.scribe(d);
    return d;
  }

  /** Stops the scribe's running update; the next round's update catches up. */
  skipScribe(id: string) {
    const d = this.get(id);
    const job = this.scribes.get(id);
    if (!job || d.scribeStatus?.state !== "working")
      throw fail("서기가 지금 기록하고 있지 않습니다.", 409);
    job.controller.abort();
    return d;
  }

  private unrecorded(d: Debate) {
    return d.messages
      .slice(d.scribeStatus?.recorded || 0)
      .some((m) => m.kind !== "notice");
  }

  /** Starts a scribe update in the background, or queues one more after the
   * running one; it never holds up the rounds. */
  private scribe(d: Debate) {
    if (!d.scribe) return;
    const running = this.scribes.get(d.id);
    if (running) {
      running.again = true;
      return;
    }
    const job = { controller: new AbortController(), again: false };
    this.scribes.set(d.id, job);
    void (async () => {
      try {
        do {
          job.again = false;
          await this.writeRecord(d, job.controller.signal);
        } while (
          job.again &&
          !job.controller.signal.aborted &&
          this.debates.get(d.id) === d
        );
      } finally {
        if (this.scribes.get(d.id) === job) this.scribes.delete(d.id);
      }
    })();
  }

  private async writeRecord(d: Debate, signal: AbortSignal) {
    const scribe = d.scribe;
    if (!scribe || !this.unrecorded(d) || signal.aborted) return;
    const status = (d.scribeStatus ||= scribeIdle());
    const resumed = !!status.job;
    const from = status.recorded,
      upto = d.messages.length,
      started = resumed && status.startedAt ? status.startedAt : Date.now();
    status.job ||= randomUUID();
    if (!scribe.file) scribe.file = debateRecordFile(d.title);
    const file = scribe.file;
    status.state = "working";
    status.startedAt = started;
    delete status.error;
    this.touch(d);
    const progress = (event: CliProgress) => {
      if (d.scribeStatus !== status || status.state !== "working") return;
      status.activityAt = Date.now();
      if (event.activity) status.activity = event.activity.slice(0, 160);
      if (event.warning) status.warning = event.warning.slice(0, 300);
    };
    try {
      const reply = await this.deps.run(
        {
          hostId: d.hostId,
          cwd: d.cwd,
          agent: { ...scribe, name: DEBATE_SCRIBE_NAME },
          access: "edit",
          prompt: scribePrompt(d, file, from),
          job: status.job,
        },
        signal,
        progress,
      );
      if (d.scribeStatus !== status) return;
      status.state = "done";
      status.recorded = Math.max(status.recorded, upto);
      status.recordedAt = Date.now();
      status.runs++;
      const note = reply.text.trim().split("\n").at(-1)?.trim();
      if (note) status.note = note.slice(0, 300);
      else delete status.note;
    } catch (error) {
      if (d.scribeStatus !== status) return;
      if (signal.aborted) {
        status.state = "idle";
        return;
      }
      const message =
        String((error as Error)?.message || error).slice(0, 500) ||
        "기록하지 못했습니다.";
      status.state = "failed";
      status.error = message;
      this.push(d, {
        kind: "notice",
        speaker: DEBATE_SCRIBE_NAME,
        text: `${DEBATE_SCRIBE_NAME}가 기록하지 못했습니다: ${message}`,
        failed: true,
        ms: Date.now() - started,
      });
    } finally {
      status.workedMs += Date.now() - started;
      delete status.job;
      clearLive(status);
      if (this.debates.get(d.id) === d) this.touch(d);
    }
  }

  /** A question starts a new topic; while one runs, the message joins it.
   * While the topic is being shaped with the moderator, a question starts
   * the debate right away with the user's own words. */
  post(id: string, text: string) {
    const d = this.get(id);
    this.capacity(d, text.length);
    if (d.status === "running" || d.status === "paused") {
      this.push(d, { kind: "user", text });
      if (d.status === "paused") {
        d.status = "running";
        this.start(d);
      }
      this.touch(d);
      return d;
    }
    if (!d.participants.length) throw fail("참여자를 먼저 추가하세요.", 409);
    this.endFraming(d);
    if (d.title === "새 토론") d.title = debateTitle(text);
    this.open(d, text);
    return d;
  }

  /** Starts a topic with its question. */
  private open(d: Debate, text: string, framed = false) {
    d.topic++;
    d.round = 1;
    // A moderator opens the topic with the issues to settle. Generating
    // ideas starts right away: each debater gets its own angle instead.
    d.phase = d.moderator && !ideating(d) ? "opening" : "answer";
    delete d.summaryRequested;
    for (const status of Object.values(d.participantStatus)) {
      status.state = "idle";
      delete status.position;
    }
    this.push(d, { kind: "user", text, ...(framed ? { framed: true } : {}) });
    d.status = "running";
    this.touch(d);
    this.start(d);
  }

  /** The user's message while shaping the next topic with the moderator,
   * who answers with questions and a brief for the debaters. */
  frame(id: string, text: string) {
    const d = this.get(id);
    if (d.status === "running" || d.status === "paused")
      throw fail("토론이 진행 중입니다. 끝나거나 멈춘 뒤 다음 주제를 다듬으세요.", 409);
    if (!d.moderator) throw fail("사회자를 먼저 두세요.", 409);
    if (d.status === "framing" && this.drivers.has(id))
      throw fail("사회자가 답하는 중입니다. 답을 받은 뒤 보내세요.", 409);
    this.capacity(d, text.length);
    if (d.title === "새 토론") d.title = debateTitle(text);
    this.push(d, {
      kind: "user",
      stage: "framing",
      topic: d.topic + 1,
      round: 0,
      text,
    });
    d.status = "framing";
    d.phase = "framing";
    delete d.summaryRequested;
    this.touch(d);
    this.start(d);
    return d;
  }

  /** The user's private message to the moderator while a topic runs. The
   * moderator answers the user, and passes on to the debaters only what
   * they need, in its own words; they never see this conversation. */
  aside(id: string, text: string) {
    const d = this.get(id);
    if (!d.moderator) throw fail("사회자를 먼저 두세요.", 409);
    if ((d.status !== "running" && d.status !== "paused") || !d.topic)
      throw fail("진행 중인 토론에서만 사회자에게 따로 말할 수 있습니다.", 409);
    if (d.phase === "summary" || d.summaryRequested)
      throw fail("사회자가 정리를 쓰는 중입니다. 정리가 끝나면 결과를 두고 이야기하세요.", 409);
    if (this.asideOpen(d))
      throw fail("사회자가 답하는 중입니다. 답을 받은 뒤 보내세요.", 409);
    this.capacity(d, text.length);
    this.push(d, { kind: "user", stage: "aside", text });
    this.touch(d);
    const moderator = this.moderatorOf(d)!;
    const controller = new AbortController();
    this.asides.set(d.id, controller);
    void this.chair(d.id, () => this.turn(d, moderator, "aside", controller.signal))
      .catch(() => undefined)
      .finally(() => {
        if (this.asides.get(d.id) === controller) this.asides.delete(d.id);
        // A reply that never came ends the wait.
        if (this.debates.get(d.id) === d && this.asideOpen(d)) {
          this.push(d, {
            kind: "notice",
            stage: "aside",
            text: "사회자의 답을 받지 못했습니다. 다시 보내 주세요.",
          });
          this.touch(d);
        }
      });
    return d;
  }

  /** The user's last private message in this topic still waits for the
   * moderator. A notice (failed, skipped, restarted) ends the wait. */
  private asideOpen(d: Debate) {
    return (
      d.messages.filter((m) => m.stage === "aside" && m.topic === d.topic).at(-1)
        ?.kind === "user"
    );
  }

  /** The moderator does one thing at a time: its turns in the discussion
   * and its replies to the user's private messages take turns. */
  private chair<T>(id: string, work: () => Promise<T>): Promise<T> {
    const result = (this.chairs.get(id) ?? Promise.resolve()).then(work);
    const done = result.then(
      () => undefined,
      () => undefined,
    );
    this.chairs.set(id, done);
    void done.then(() => {
      if (this.chairs.get(id) === done) this.chairs.delete(id);
    });
    return result;
  }

  /** Starts the debate on the agreed brief. The debaters get the brief and
   * then the user's own framing messages word for word, so nothing the
   * user wrote is lost in the moderator's summary. */
  begin(id: string, brief: string) {
    const d = this.get(id);
    if (d.status !== "framing")
      throw fail("다듬고 있는 주제가 없습니다. 질문을 보내 토론을 시작하세요.", 409);
    if (!d.participants.length) throw fail("참여자를 먼저 추가하세요.", 409);
    const own = d.messages
      .filter(
        (m) =>
          m.stage === "framing" &&
          m.kind === "user" &&
          m.topic === d.topic + 1,
      )
      .map((m) => m.text);
    const text = (
      brief.trim() +
      (own.length ? DEBATE_BRIEF_ORIGINAL + own.join("\n\n---\n\n") : "")
    ).slice(0, 60000);
    this.capacity(d, text.length);
    this.endFraming(d);
    this.open(d, text, true);
    return d;
  }

  /** Stops the moderator's framing reply, if any, before a topic starts. */
  private endFraming(d: Debate) {
    if (d.status !== "framing") return;
    const driver = this.drivers.get(d.id);
    this.drivers.delete(d.id);
    driver?.abort();
    const moderator = d.moderator && d.participantStatus[d.moderator.id];
    if (moderator?.state === "working") {
      moderator.state = "idle";
      clearLive(moderator);
      delete moderator.job;
    }
  }

  /** Continue after a pause, resume a stopped debate or add one more round. */
  next(id: string) {
    const d = this.get(id);
    if (d.status === "running") throw fail("토론이 이미 진행 중입니다.", 409);
    if (d.status === "framing") {
      if (!d.topic)
        throw fail("다듬고 있는 주제가 있습니다. 그 주제로 시작하거나 질문을 보내세요.", 409);
      // Talking a finished topic over does not close it: one more round
      // continues it once the moderator has answered.
      if (this.drivers.has(id))
        throw fail("사회자가 답하는 중입니다. 답을 받은 뒤 이어가세요.", 409);
      this.endFraming(d);
      d.status = "done";
      delete d.phase;
    }
    if (d.status === "draft" || !d.topic)
      throw fail("먼저 토론할 질문을 입력하세요.", 409);
    if (d.status === "done" || !d.phase) {
      if (d.round >= ROUND_CEILING)
        throw fail("이 주제는 라운드를 더 늘릴 수 없습니다. 새 질문으로 이어가세요.", 409);
      this.capacity(d, 0);
      d.round++;
      d.phase = "answer";
    }
    d.status = "running";
    this.touch(d);
    this.start(d);
    return d;
  }

  summarize(id: string) {
    const d = this.get(id);
    if (d.status === "draft" || d.status === "framing" || !d.topic)
      throw fail("먼저 토론할 질문을 입력하세요.", 409);
    if (d.participants.length < 2)
      throw fail("참여자가 두 명 이상일 때 정리할 수 있습니다.", 409);
    if (d.status === "running") d.summaryRequested = true;
    else {
      d.phase = "summary";
      d.status = "running";
      this.start(d);
    }
    this.touch(d);
    return d;
  }

  stop(id: string) {
    const d = this.get(id);
    if (d.status === "framing") {
      if (!this.drivers.has(id)) return d;
      this.endFraming(d);
      this.push(d, {
        kind: "notice",
        stage: "framing",
        topic: d.topic + 1,
        round: 0,
        text: "사회자의 답을 멈췄습니다. 다시 보내면 이어서 다듬습니다.",
      });
      this.touch(d);
      return d;
    }
    if (d.status !== "running" && d.status !== "paused") return d;
    const driver = this.drivers.get(id);
    this.drivers.delete(id);
    driver?.abort();
    d.status = "stopped";
    delete d.summaryRequested;
    for (const status of Object.values(d.participantStatus))
      if (
        (status.state === "working" || status.state === "queued") &&
        !status.aside
      ) {
        status.state = "idle";
        clearLive(status);
      }
    this.push(d, {
      kind: "notice",
      text: "토론을 멈췄습니다. 이어가기를 누르면 이어서 진행합니다.",
    });
    this.touch(d);
    return d;
  }

  /** Ends one participant's running turn; the others go on. */
  skip(id: string, participantId: string) {
    const d = this.get(id);
    const turn = this.turns.get(turnKey(id, participantId));
    if (!turn || d.participantStatus[participantId]?.state !== "working")
      throw fail("지금 답하고 있는 참여자가 아닙니다.", 409);
    turn.abort();
    return d;
  }

  remove(id: string) {
    this.get(id);
    const driver = this.drivers.get(id);
    this.drivers.delete(id);
    driver?.abort();
    this.asides.get(id)?.abort();
    this.asides.delete(id);
    this.scribes.get(id)?.controller.abort();
    this.scribes.delete(id);
    this.debates.delete(id);
    this.save();
  }

  private participants(
    input: z.infer<typeof participantInput>[],
    existing: DebateParticipant[],
  ): DebateParticipant[] {
    const used = new Set<string>();
    const result: DebateParticipant[] = [];
    for (const item of input) {
      const previous = item.id
        ? existing.find((p) => p.id === item.id)
        : undefined;
      if (item.id && !previous)
        throw fail("참여자 정보가 바뀌었습니다. 화면을 새로 고친 뒤 다시 시도하세요.", 409);
      let name = item.name;
      if (!name) {
        const base = debateProviderName[item.provider];
        name = base;
        for (let n = 2; used.has(name.toLowerCase()); n++) name = base + n;
      }
      if (used.has(name.toLowerCase()))
        throw fail(`참여자 이름 "${name}"이 겹칩니다. 다른 이름을 쓰세요.`, 400);
      used.add(name.toLowerCase());
      const effort = item.effort && item.effort !== "default" ? item.effort : undefined;
      if (effort && !debateEffortAllowed(item.provider, effort))
        throw fail(
          `${debateProviderName[item.provider]}에서 쓸 수 없는 effort입니다: ${effort}`,
          400,
        );
      result.push({
        id: previous?.id || randomUUID(),
        provider: item.provider,
        name,
        ...(item.model ? { model: item.model } : {}),
        ...(effort ? { effort } : {}),
        ...(item.stance ? { stance: item.stance } : {}),
        ...(item.afterOpening !== undefined
          ? { afterOpening: item.afterOpening }
          : {}),
      });
    }
    return result;
  }

  private statuses(d: Debate) {
    const next: Record<string, DebateParticipantStatus> = {};
    for (const p of [...d.participants, ...(d.moderator ? [d.moderator] : [])])
      next[p.id] = d.participantStatus[p.id] || {
        state: "idle",
        turns: 0,
        workedMs: 0,
        characters: 0,
      };
    d.participantStatus = next;
  }

  private checkSummarizer(d: Debate) {
    if (
      !d.settings.summarizerId ||
      !d.participants.some((p) => p.id === d.settings.summarizerId)
    )
      d.settings.summarizerId = d.participants[0]?.id;
  }

  private capacity(d: Debate, adding: number) {
    if (d.messages.length + d.participants.length * 2 + 2 > MESSAGES_PER_DEBATE)
      throw fail("이 토론방이 너무 길어졌습니다. 새 토론방에서 이어가세요.", 413);
    let stored = adding;
    for (const other of this.debates.values()) stored += characters(other);
    if (stored > STORE_CHARACTERS)
      throw fail("보관한 토론이 너무 많습니다. 지난 토론방을 지운 뒤 다시 시도하세요.", 409);
  }

  private start(d: Debate) {
    if (this.drivers.has(d.id)) return;
    const controller = new AbortController();
    this.drivers.set(d.id, controller);
    void this.drive(d.id, controller.signal)
      .catch((error: unknown) => {
        const current = this.debates.get(d.id);
        if (!current || controller.signal.aborted) return;
        current.status = "stopped";
        this.push(current, {
          kind: "notice",
          text:
            "토론 진행 중 오류가 났습니다: " +
            String((error as Error)?.message || error).slice(0, 300),
        });
        this.touch(current);
      })
      .finally(() => {
        if (this.drivers.get(d.id) === controller) this.drivers.delete(d.id);
      });
  }

  private live(d: Debate, signal: AbortSignal) {
    return (
      !signal.aborted &&
      this.debates.get(d.id) === d &&
      (d.status === "running" ||
        (d.status === "framing" && d.phase === "framing"))
    );
  }

  /** The user's last framing message still waits for the moderator. */
  private framingPending(d: Debate) {
    const last = d.messages
      .filter(
        (m) => m.stage === "framing" && m.topic === d.topic + 1 && m.kind !== "notice",
      )
      .at(-1);
    return last?.kind === "user";
  }

  private async drive(id: string, signal: AbortSignal) {
    for (;;) {
      const d = this.debates.get(id);
      if (!d || !this.live(d, signal)) return;
      if (d.status === "framing") {
        // One reply to the user, then the topic waits for them.
        const moderator = this.moderatorOf(d);
        if (moderator && this.framingPending(d))
          await this.chair(d.id, () => this.turn(d, moderator, "framing", signal));
        return;
      }
      if (d.phase === "summary" || d.summaryRequested) {
        d.phase = "summary";
        delete d.summaryRequested;
        if (d.participants.length > 1) await this.summary(d, signal);
        if (!this.live(d, signal)) return;
        d.phase = undefined;
        d.status = "done";
        this.touch(d);
        this.scribe(d);
        const last = (kind: DebateMessage["kind"]) =>
          d.messages.filter((m) => m.topic === d.topic && m.kind === kind).at(-1);
        const conclusion =
          last("summary") ||
          (d.participants.length === 1 ? last("answer") : undefined);
        if (conclusion) this.deps.concluded?.(d, conclusion.text);
        return;
      }
      if (d.phase === "opening") {
        const moderator = this.moderatorOf(d);
        if (moderator && !this.spoke(d, moderator, 0))
          await this.chair(d.id, () => this.turn(d, moderator, "opening", signal));
        if (!this.live(d, signal)) return;
        d.phase = "answer";
        this.touch(d);
        continue;
      }
      if (d.phase === "moderate") {
        const moderator = this.moderatorOf(d);
        if (moderator && !this.spoke(d, moderator, d.round))
          await this.chair(d.id, () => this.turn(d, moderator, "moderate", signal));
        if (!this.live(d, signal)) return;
        this.scribe(d);
        // Without a call from the moderator (it failed, was skipped or left
        // the line out) the participants' positions decide, as without one.
        const call = d.messages.find(
          (m) =>
            m.kind === "moderator" &&
            !m.stage &&
            !m.relay &&
            m.topic === d.topic &&
            m.round === d.round &&
            !m.failed,
        )?.decision;
        // Ideas are generated for the set rounds and tested after; only the
        // user cuts that short.
        if (
          d.summaryRequested ||
          (!this.generating(d) &&
            (call ? call === "conclude" : this.settled(d)))
        )
          d.phase = "summary";
        else {
          d.round++;
          d.phase = "answer";
        }
        if (d.settings.progress === "step" && !d.summaryRequested) {
          d.status = "paused";
          this.touch(d);
          return;
        }
        this.touch(d);
        continue;
      }
      if (d.messages.length + d.participants.length > MESSAGES_PER_DEBATE) {
        d.status = "stopped";
        this.push(d, {
          kind: "notice",
          text: "이 토론방이 너무 길어져 멈췄습니다. 새 토론방에서 이어가세요.",
        });
        this.touch(d);
        return;
      }
      await this.round(d, signal);
      if (!this.live(d, signal)) return;
      // The record of this round is written while the next one runs.
      this.scribe(d);
      const settled = d.round >= 2 && !this.generating(d) && this.settled(d);
      const last =
        d.summaryRequested ||
        d.round >= d.settings.maxRounds ||
        d.participants.length < 2;
      // The moderator sums up the round and calls the next step; after the
      // last round it writes the summary instead.
      if (!last && d.moderator) {
        d.phase = "moderate";
        this.touch(d);
        continue;
      }
      if (last || settled) {
        d.phase = "summary";
        if (settled && d.round < d.settings.maxRounds)
          this.push(d, {
            kind: "notice",
            text: "모두 합의해서 남은 라운드를 건너뛰고 정리합니다.",
          });
      } else d.round++;
      if (d.settings.progress === "step" && !d.summaryRequested) {
        d.status = "paused";
        this.touch(d);
        return;
      }
      this.touch(d);
    }
  }

  /** A generating round with more rounds to come. */
  private generating(d: Debate) {
    return divergent(d, d.round) && d.round < d.settings.maxRounds;
  }

  private settled(d: Debate) {
    const answers = d.messages.filter(
      (m) =>
        m.kind === "answer" &&
        !m.failed &&
        m.topic === d.topic &&
        m.round === d.round,
    );
    return (
      answers.length >= 2 &&
      answers.every((m) => m.position === "settled" && !m.to?.length)
    );
  }

  /** The moderator as the speaker of its turns. */
  private moderatorOf(d: Debate): DebateParticipant | undefined {
    return d.moderator && { ...d.moderator, name: DEBATE_MODERATOR_NAME };
  }

  /** Whether the moderator already spoke at this point of the topic, so a
   * resumed debate does not ask again. Its replies while the topic was
   * being shaped share round 0 with the opening but are not it. */
  private spoke(d: Debate, moderator: DebateParticipant, round: number) {
    return d.messages.some(
      (m) =>
        m.kind === "moderator" &&
        !m.failed &&
        !m.stage &&
        !m.relay &&
        m.participantId === moderator.id &&
        m.topic === d.topic &&
        m.round === round,
    );
  }

  private answered(d: Debate, participantId: string) {
    return d.messages.some(
      (m) =>
        m.kind === "answer" &&
        !m.failed &&
        m.participantId === participantId &&
        m.topic === d.topic &&
        m.round === d.round,
    );
  }

  private async round(d: Debate, signal: AbortSignal) {
    // A resumed round only asks the participants that have not answered yet.
    // Critics sit out the opening and read the first answers instead.
    const speakers =
      d.round === 1
        ? debateOpeningSpeakers(d.participants, d.settings.maxRounds)
        : d.participants;
    const people = speakers.filter((p) => !this.answered(d, p.id));
    for (const p of people) d.participantStatus[p.id].state = "queued";
    this.touch(d);
    const round = d.round;
    if (round === 1 || d.settings.order === "parallel") {
      await Promise.all(people.map((p) => this.turn(d, p, "answer", signal)));
      return;
    }
    // Critics review first, so their points are answered in this round.
    // Then whoever the moderator gave a task, then whoever was asked a
    // question in the previous round. While ideas are generated nobody
    // reviews, so critics take their turn like everyone else.
    const reviewing = !divergent(d, round);
    const critic = (p: DebateParticipant) =>
      reviewing && debateCriticStance(p.stance);
    const asked: string[] = [];
    for (const kind of ["moderator", "answer"])
      for (const m of d.messages)
        if (
          m.topic === d.topic &&
          m.round === round - 1 &&
          m.kind === kind &&
          !m.stage
        )
          for (const target of m.to || [])
            if (!asked.includes(target)) asked.push(target);
    const queue = [
      ...people.filter(critic),
      ...asked.flatMap((id) => people.filter((p) => p.id === id && !critic(p))),
      ...people.filter((p) => !asked.includes(p.id) && !critic(p)),
    ];
    while (queue.length) {
      if (!this.live(d, signal)) return;
      const p = queue.shift()!;
      if (!d.participants.some((x) => x.id === p.id)) continue;
      const before = d.messages.length;
      await this.turn(d, p, "answer", signal);
      const answer = d.messages.slice(before).find((m) => m.kind === "answer");
      // A participant asked in this turn answers next, while the round
      // lasts, after any critic still to speak.
      const lead = () => {
        let n = 0;
        while (n < queue.length && critic(queue[n])) n++;
        return n;
      };
      for (const target of [...(answer?.to || [])].reverse()) {
        const index = queue.findIndex((q) => q.id === target);
        const front = critic(queue[index] || p) ? 0 : lead();
        if (index > front) queue.splice(front, 0, ...queue.splice(index, 1));
      }
    }
  }

  /** The moderator writes the summary; when it fails, the summarizer does. */
  private async summary(d: Debate, signal: AbortSignal) {
    const moderator = this.moderatorOf(d);
    const p =
      d.participants.find((x) => x.id === d.settings.summarizerId) ||
      d.participants[0];
    if (moderator) {
      await this.chair(d.id, () => this.turn(d, moderator, "summary", signal));
      if (
        !this.live(d, signal) ||
        d.participantStatus[moderator.id]?.state !== "failed" ||
        !p
      )
        return;
      this.push(d, {
        kind: "notice",
        text: `${DEBATE_MODERATOR_NAME} 대신 ${p.name}가 정리합니다.`,
      });
    }
    if (p) await this.turn(d, p, "summary", signal);
  }

  /** One CLI answer: a participant's answer or summary, or the moderator's
   * framing reply, opening, note on a round, summary or private reply. */
  private async turn(
    d: Debate,
    p: DebateParticipant,
    phase: At["phase"],
    signal: AbortSignal,
  ) {
    // A private reply goes on while the debate runs, waits or has stopped,
    // and is never picked up after a restart.
    const aside = phase === "aside";
    const alive = () =>
      aside
        ? !signal.aborted && this.debates.get(d.id) === d
        : this.live(d, signal);
    if (!alive()) return;
    const status = d.participantStatus[p.id];
    if (!status) return;
    const moderating = p.id === d.moderator?.id;
    const framing = phase === "framing";
    // A job that outlived a restart keeps its id and start time.
    const resumed = !aside && !!status.job;
    // Framing belongs to the topic that has not started yet; the moderator
    // opens a topic before its first round.
    const topic = framing ? d.topic + 1 : d.topic,
      round = framing || phase === "opening" ? 0 : d.round,
      started = resumed && status.startedAt ? status.startedAt : Date.now();
    const at: At = { topic, round, phase };
    const what =
      phase === "answer"
        ? "이번 차례"
        : phase === "summary"
          ? "정리"
          : phase === "opening"
            ? "시작 발언"
            : framing || aside
              ? "답"
              : "라운드 정리";
    const job = aside ? randomUUID() : (status.job ||= randomUUID());
    if (aside) status.aside = true;
    status.state = "working";
    status.startedAt = started;
    delete status.error;
    this.touch(d);
    // No time limit: a high effort answer can take well over half an hour.
    // The turn ends when the CLI ends, reports an error, its connection
    // drops, or the user skips it.
    const key = turnKey(d.id, p.id);
    const skip = new AbortController();
    this.turns.set(key, skip);
    // A debater's GPU jobs, on its own server or one it reaches with ssh.
    const watch =
      phase === "answer" && this.deps.gpu
        ? this.watchGpu(key, d, status, started)
        : undefined;
    // Progress only changes memory; the room reads it while it polls.
    const progress = (event: CliProgress) => {
      if (d.participantStatus[p.id] !== status || status.state !== "working")
        return;
      status.activityAt = Date.now();
      if (event.activity) status.activity = event.activity.slice(0, 160);
      if (event.warning) status.warning = event.warning.slice(0, 300);
      if (watch && event.command) this.touchGpu(watch, event.command);
    };
    try {
      const reply = await this.deps.run(
        {
          hostId: d.hostId,
          cwd: d.cwd,
          agent: p,
          access: moderating ? moderatorAccess(d) : d.settings.files,
          system: moderating ? moderatorRole(d) : debaterRole(d, p),
          prompt: framing
            ? framingPrompt(d)
            : aside
              ? asidePrompt(d)
              : moderating
                ? moderatorPrompt(d, at)
                : debatePrompt(d, p, at),
          job,
        },
        AbortSignal.any([signal, skip.signal]),
        progress,
      );
      if (!alive()) return;
      const parsed =
        phase === "answer"
          ? debatePosition(reply.text)
          : { text: reply.text.trim(), position: undefined };
      // The moderator's note ends with its call on the next step, and its
      // framing reply with the brief it proposes.
      const { text: said, decision: called } =
        phase === "moderate"
          ? debateDecision(parsed.text)
          : { text: parsed.text, decision: undefined };
      // Generating rounds always go on, whatever the note's last line says.
      const decision =
        called && phase === "moderate" && this.generating(d) ? "continue" : called;
      const { text: talk, brief } = framing
        ? debateBrief(said)
        : { text: said, brief: undefined };
      // A private reply ends with what the moderator passes on.
      const { text: reply_, relay } = aside
        ? debateRelay(talk)
        : { text: talk, relay: undefined };
      const text =
        reply_ ||
        (brief ? "주제안을 정리했습니다." : relay ? "참여자에게 전했습니다." : "");
      if (!text) throw Error("빈 답변을 받았습니다.");
      // Only those who can still answer are asked: nobody in the opening,
      // and in the last round only who speaks later in it. The moderator's
      // tasks go to the next round, unless it wraps up; when exploring, its
      // opening gives each first-round debater a direction.
      const targets = questionTargets(d, p, at).map((x) => x.id);
      const openers = debateOpeningSpeakers(d.participants, d.settings.maxRounds).map(
        (x) => x.id,
      );
      const to =
        phase === "answer"
          ? debateAddressees(text, d.participants, p.id).filter((id) =>
              targets.includes(id),
            )
          : phase === "moderate" && decision !== "conclude"
            ? debateAddressees(text, d.participants)
            : phase === "opening" && exploring(d)
              ? debateAddressees(text, d.participants).filter((id) =>
                  openers.includes(id),
                )
              : [];
      // The opening has no shared conclusion to agree with yet, and
      // generating rounds have none at all.
      const position =
        phase !== "answer" || round <= 1 || divergent(d, round)
          ? undefined
          : parsed.position === "question" &&
              !to.length &&
              round >= d.settings.maxRounds
            ? "open"
            : parsed.position;
      const gpu = watch ? [...watch.used.values()] : [];
      const ms = Date.now() - started;
      this.push(d, {
        kind:
          phase === "answer"
            ? "answer"
            : phase === "summary"
              ? "summary"
              : "moderator",
        ...(framing
          ? { stage: "framing" as const }
          : aside
            ? { stage: "aside" as const }
            : {}),
        topic,
        round,
        participantId: p.id,
        speaker: p.name,
        text: text.slice(0, 64000),
        ...(brief ? { brief: brief.slice(0, DEBATE_TEXT_LIMIT) } : {}),
        ...(to.length ? { to } : {}),
        ...(position ? { position } : {}),
        ...(decision ? { decision } : {}),
        ...(gpu.length ? { gpu: gpu.slice(0, 16) } : {}),
        ...(reply.model || p.model ? { model: reply.model || p.model } : {}),
        ...(p.effort ? { effort: p.effort } : {}),
        ms,
      });
      // What the moderator passes on reaches the debaters from their next
      // turn, while the topic it was about is still open.
      if (
        relay &&
        d.topic === topic &&
        ["running", "paused", "stopped"].includes(d.status)
      )
        this.push(d, {
          kind: "moderator",
          relay: true,
          topic,
          round: d.round,
          participantId: p.id,
          speaker: p.name,
          text: relay.slice(0, 64000),
        });
      status.state = "done";
      status.turns++;
      status.workedMs += ms;
      status.characters += text.length;
      status.lastAnswerAt = Date.now();
      if (reply.model) status.lastModel = reply.model.slice(0, 200);
      if (phase === "answer") status.position = position;
    } catch (error) {
      if (!alive()) return;
      const where = framing
        ? { stage: "framing" as const, topic, round }
        : aside
          ? { stage: "aside" as const, topic, round }
          : { topic, round };
      if (skip.signal.aborted) {
        status.state = "idle";
        status.workedMs += Date.now() - started;
        this.push(d, {
          kind: "notice",
          ...where,
          participantId: p.id,
          speaker: p.name,
          text: `${p.name}의 ${what}${objectParticle(what)} 건너뛰었습니다.`,
          ms: Date.now() - started,
        });
        return;
      }
      const message =
        String((error as Error)?.message || error).slice(0, 500) ||
        "답변을 받지 못했습니다.";
      status.state = "failed";
      status.error = message;
      status.workedMs += Date.now() - started;
      this.push(d, {
        kind: phase === "answer" ? "answer" : "notice",
        ...where,
        participantId: p.id,
        speaker: p.name,
        text:
          phase === "answer"
            ? message
            : `${p.name}의 ${what}${objectParticle(what)} 받지 못했습니다: ${message}`,
        failed: true,
        ms: Date.now() - started,
      });
    } finally {
      if (this.turns.get(key) === skip) this.turns.delete(key);
      if (watch) this.unwatchGpu(key);
      // A private reply never owned a job a restart could pick up.
      if (!aside) delete status.job;
      delete status.aside;
      clearLive(status);
      if (this.debates.get(d.id) === d) this.touch(d);
    }
  }

  /** Running turns the GPU watch follows, by turn key. */
  private gpuTurns = new Map<
    string,
    {
      d: Debate;
      status: DebateParticipantStatus;
      turn: GpuTurn;
      /** Each GPU the turn used: the most memory seen, program names. */
      used: Map<string, DebateGpu>;
    }
  >();
  private gpuTimer?: ReturnType<typeof setInterval>;
  private gpuSoon?: ReturnType<typeof setTimeout>;
  private gpuLooking = false;

  /** Follows a debater's turn. Its own server counts from the start; a
   * server it reaches with ssh counts from then on. */
  private watchGpu(key: string, d: Debate, status: DebateParticipantStatus, started: number) {
    const entry = {
      d,
      status,
      turn: { key, started, touches: new Map([[d.hostId, started]]) },
      used: new Map<string, DebateGpu>(),
    };
    this.gpuTurns.set(key, entry);
    if (!this.gpuTimer) {
      this.gpuTimer = setInterval(
        () => void this.lookAtGpus(),
        this.deps.gpu?.interval ?? GPU_INTERVAL,
      );
      this.gpuTimer.unref?.();
    }
    return entry;
  }

  private touchGpu(entry: { turn: GpuTurn }, command: string) {
    const hosts = this.deps.gpu?.hosts(command) || [];
    if (!hosts.length) return;
    for (const id of hosts) entry.turn.touches.set(id, Date.now());
    // A job started over ssh shows up a few seconds later.
    if (!this.gpuSoon) {
      this.gpuSoon = setTimeout(() => {
        this.gpuSoon = undefined;
        void this.lookAtGpus();
      }, Math.min(5000, this.deps.gpu?.interval ?? GPU_INTERVAL));
      this.gpuSoon.unref?.();
    }
  }

  private unwatchGpu(key: string) {
    this.gpuTurns.delete(key);
    if (this.gpuTurns.size) return;
    clearInterval(this.gpuTimer);
    clearTimeout(this.gpuSoon);
    this.gpuTimer = this.gpuSoon = undefined;
  }

  /** One look at every server a running turn uses. */
  private async lookAtGpus() {
    const gpu = this.deps.gpu;
    if (!gpu || this.gpuLooking || !this.gpuTurns.size) return;
    this.gpuLooking = true;
    try {
      const entries = [...this.gpuTurns.values()];
      const hosts = new Set(entries.flatMap((e) => [...e.turn.touches.keys()]));
      const changed = new Set<Debate>();
      for (const hostId of hosts) {
        let seen: Awaited<ReturnType<typeof gpu.probe>>;
        try {
          seen = await gpu.probe(hostId);
        } catch {
          continue;
        }
        if (!seen) continue;
        const live = [...this.gpuTurns.values()];
        const owners = attributeGpu(hostId, seen.probe, live.map((e) => e.turn));
        for (const e of live) {
          if (!e.turn.touches.has(hostId) || e.status.state !== "working") continue;
          const now = gpuByIndex(hostId, seen.host, owners.get(e.turn.key) || []);
          const next = [...(e.status.gpu || []).filter((g) => g.hostId !== hostId), ...now];
          if (JSON.stringify(next) !== JSON.stringify(e.status.gpu || [])) {
            if (next.length) e.status.gpu = next;
            else delete e.status.gpu;
            changed.add(e.d);
          }
          for (const g of now) {
            const slot = `${hostId}\0${g.gpu}`;
            const old = e.used.get(slot);
            const tasks = [...new Set([old?.task, g.task].filter(Boolean).join(", ").split(", "))]
              .filter(Boolean)
              .slice(0, 3);
            e.used.set(slot, {
              ...g,
              memoryMiB: Math.max(old?.memoryMiB || 0, g.memoryMiB),
              ...(tasks.length ? { task: tasks.join(", ").slice(0, 160) } : {}),
            });
          }
        }
      }
      for (const d of changed) if (this.debates.get(d.id) === d) this.touch(d);
    } finally {
      this.gpuLooking = false;
    }
  }

  private push(
    d: Debate,
    message: Omit<DebateMessage, "id" | "at" | "topic" | "round"> &
      Partial<Pick<DebateMessage, "topic" | "round">>,
  ) {
    d.messages.push({
      id: randomUUID(),
      at: Date.now(),
      topic: d.topic,
      round: d.round,
      ...message,
    });
  }

  private touch(d: Debate) {
    d.updatedAt = Date.now();
    this.save();
  }

  private save() {
    if (!this.file) return;
    const temporary = `${this.file}.tmp`;
    writeFileSync(
      temporary,
      JSON.stringify({ version: 1, debates: [...this.debates.values()] }),
      { mode: 0o600 },
    );
    renameSync(temporary, this.file);
  }
}
