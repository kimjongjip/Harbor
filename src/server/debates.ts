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
import { debaterRole, moderatorAccess, moderatorRole } from "./debate-roles.js";
import {
  DEBATE_MAX_PARTICIPANTS,
  DEBATE_MAX_ROUNDS,
  DEBATE_MODERATOR_NAME,
  DEBATE_SCRIBE_NAME,
  DEBATE_TEXT_LIMIT,
  debateAccesses,
  debateAddressees,
  debateDecision,
  debateEffortAllowed,
  debateOpeningSpeakers,
  debatePosition,
  debateReservedNames,
  debateProviderName,
  debateProviders,
  debateProviderTool,
  debateRecordFile,
  debateRecordFileValid,
  debateTitle,
  type Debate,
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
/** Every turn resends the discussion, so older turns give way to newer ones. */
const PROMPT_CHARACTERS = 60000;
const MESSAGE_PROMPT_CHARACTERS = 6000;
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
  /** Resolves and checks a folder on the host; throws when it is unusable. */
  resolve: (hostId: string, cwd: string) => Promise<string>;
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
    "startedAt" | "activityAt" | "activity" | "warning"
  >,
) {
  delete status.startedAt;
  delete status.activityAt;
  delete status.activity;
  delete status.warning;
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
});
const messageSchema = z.object({
  id: z.string().min(1).max(64),
  kind: z.enum(["user", "answer", "moderator", "summary", "notice"]),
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
  status: z.enum(["draft", "running", "paused", "done", "stopped"]),
  topic: z.number().int().nonnegative(),
  round: z.number().int().nonnegative(),
  phase: z.enum(["opening", "answer", "moderate", "summary"]).optional(),
  summaryRequested: z.boolean().optional(),
  settings: z.object({
    maxRounds: z.number().int().min(1).max(DEBATE_MAX_ROUNDS),
    progress: z.enum(["auto", "step"]),
    order: z.enum(["turns", "parallel"]),
    files: z.enum(debateAccesses),
    summarizerId: z.string().max(64).optional(),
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
  phase: "opening" | "answer" | "moderate" | "summary";
};
/** The newest messages that fit, oldest first. */
function discussionRows(messages: readonly DebateMessage[]) {
  const rows: Row[] = [];
  let budget = PROMPT_CHARACTERS,
    omitted = false;
  for (const m of [...messages].reverse()) {
    const text = (m.failed ? "(답변 실패)" : m.text).slice(
      0,
      MESSAGE_PROMPT_CHARACTERS,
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
            ? `${DEBATE_MODERATOR_NAME} (moderator)`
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
  const fresh = d.messages.slice(from).filter((m) => m.kind !== "notice");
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
  if (at.phase !== "answer" || at.round <= 1) return [];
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

/** The discussion as one speaker sees it, with the topic's question kept
 * when older messages give way. */
function discussionFor(d: Debate, at: At, hide: (m: DebateMessage) => boolean) {
  const visible = d.messages.filter((m) => m.kind !== "notice" && !hide(m));
  const { rows, omitted } = discussionRows(visible);
  const question = visible.find(
    (m) => m.kind === "user" && m.topic === at.topic,
  );
  if (
    question &&
    !rows.some((r) => r.speaker === "user" && r.topic === at.topic)
  )
    rows.unshift({
      speaker: "user",
      topic: question.topic,
      round: question.round,
      text: question.text.slice(0, MESSAGE_PROMPT_CHARACTERS),
    });
  return (
    (omitted ? "Earlier messages were omitted for length.\n" : "") +
    'Discussion so far (oldest first, JSON; "position" is the speaker\'s own closing line):\n' +
    JSON.stringify(rows)
  );
}

const moderatorLine = (d: Debate) =>
  d.moderator
    ? `Moderator: ${DEBATE_MODERATOR_NAME} · ${debateProviderTool[d.moderator.provider]}${label(d.moderator) ? ` (${label(d.moderator)})` : ""}`
    : "";
/** A user message added while this round runs. */
const userInRound = (d: Debate, at: At) =>
  d.messages.some(
    (m) => m.kind === "user" && m.topic === at.topic && m.round === at.round && at.round > 1,
  );

/** The message one participant receives for its turn; how it debates is
 * in its role card (debaterRole). */
export function debatePrompt(d: Debate, p: DebateParticipant, at: At) {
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
  // The moderator's task for this participant from its note on the last round.
  const assigned =
    at.phase === "answer" &&
    d.messages.some(
      (m) =>
        m.kind === "moderator" &&
        m.topic === at.topic &&
        m.round === at.round - 1 &&
        m.to?.includes(p.id),
    );
  const rules = [
    "This turn:",
    opening
      ? "- This is the opening round. Give your own answer and do not address the other participants: they answer at the same time and see your answer only in round 2. Do not ask them questions yet; note open questions in your answer instead, and do not add an [입장] line."
      : "",
    at.phase === "answer" && !opening
      ? !final
        ? `- To ask one participant something, write it on its own line as "@Name: question". Answer questions addressed to you (@${p.name}) first.`
        : targets.length
          ? `- This is the last round before the summary. Only ${targets.map((x) => x.name).join(", ")} still speak${targets.length === 1 ? "s" : ""} after you in this round, so ask a question ("@Name: question" on its own line) only to ${targets.length === 1 ? "that participant" : "them"}; nobody else can answer before the summary. Answer questions addressed to you (@${p.name}) first.`
          : `- This is the last round before the summary and nobody can answer a new question now, so do not ask any. Answer questions addressed to you (@${p.name}) first and give your final view.`
      : "",
    at.phase === "answer"
      ? `- ${opening ? "End your answer with" : "Just before the position line, give"} your current proposal in one line that starts with "현재 제안:" (or the same words in the user's language).${opening ? "" : " It may be your own, revised, or another participant's that you now support."}`
      : "",
    at.phase === "answer" && !opening
      ? `- End with one final line that is exactly one of: [입장: 합의] if you now agree with the emerging conclusion${targets.length ? ", [입장: 이견] if a real disagreement remains, or [입장: 질문] if you are waiting for an answer to your question." : " or [입장: 이견] if a real disagreement remains."}`
      : "",
  ]
    .filter(Boolean)
    .join("\n");
  const task =
    at.phase === "summary"
      ? "Your task: you are the summarizer. Write the final summary for the user in their language under these headings: 결론, 합의한 점, 남은 이견 (who holds which view and why), 확인이 필요한 것. Base the conclusion on each participant's latest proposal (their last \"현재 제안\" line) and note criticism that changed a proposal. Stay faithful to what the participants actually said and add no new arguments. Do not add an [입장] line."
      : opening
        ? `Your task: round 1 of ${max} (opening). Give your own independent answer to the user's latest question${d.moderator ? ", keeping in mind the issues the moderator listed" : ""}. The other participants answer at the same time, and you cannot see their opening answers yet.`
        : `Your task: round ${at.round}${at.round > max ? " (extra round)" : ` of ${max}`}.${joining ? ` You sat out the opening round on purpose, so this is your first turn: read the opening answers above and respond to them${p.stance ? ` in your role (${p.stance})` : ""}. Name the specific claims you examine.` : ""} Read the latest answers${d.moderator ? " and the moderator's note" : ""} above.${assigned ? ` First do the task the moderator gave you (@${p.name}).` : ""} Answer questions addressed to you first. Then deal with the criticism of your proposal: accept and revise, or rebut once with evidence. Then take the discussion further with your current best proposal: new, revised, or another participant's that you now support and improve.${targets.length ? ' Ask a clarifying question with "@Name:" only if something is truly ambiguous.' : ""} Say briefly whether and why your proposal changed.${userInRound(d, at) ? " The user added a message in this round; address it." : ""}`;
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
  const openers = debateOpeningSpeakers(d.participants, d.settings.maxRounds);
  const roster = d.participants
    .map((x) => rosterLine(x, !openers.includes(x)))
    .join("\n");
  const max = d.settings.maxRounds;
  const next = at.round + 1;
  const task =
    at.phase === "opening"
      ? "Your task: open the discussion before round 1. In at most about 120 words: restate the user's question in one sentence as the debaters should understand it, with any constraint the user gave; then list the 2 to 4 issues the answer depends on, each with what would settle it (a fact to check, a measurement, a file to read, a trade-off to decide). Do not answer the question or favour an option, do not address debaters with \"@\", and add no [진행] line."
      : at.phase === "moderate"
        ? [
            `Your task: round ${at.round} of ${max} has ended. Write your note on it in at most about 200 words, under these labels:`,
            '- 현재 입장: one line per debater who spoke: their current proposal (their "현재 제안" line) and, if it changed this round, what changed it.',
            "- 쟁점: what is now agreed and what is still open; for each open issue, what evidence or argument would settle it.",
            "- 진행 점검: only when something in principle 4 of your card applies; name it and say what to do instead.",
            `- 다음 라운드: the tasks for round ${next}, each on its own line as "@Name: task", at most one per debater, aimed at the open issue most likely to change the answer. A debater you give a task speaks first in round ${next}.${next >= max ? ` Round ${next} is the last round before the summary.` : ""}`,
            "End with one final line that is exactly [진행: 계속] or [진행: 정리]. Choose [진행: 정리] when the debaters agree for stated reasons and no open issue would change the answer, or when the remaining disagreement has stopped producing new evidence; the summary records it. Choose [진행: 계속] when another round can settle an issue that matters.",
            userInRound(d, at)
              ? "The user added a message during this round; make sure the next round takes it up."
              : "",
          ]
            .filter(Boolean)
            .join("\n")
        : [
            "Your task: the discussion is over. Write the final summary for the user in their language under these headings: 결론, 합의한 점, 남은 이견 (who holds which view and why), 확인이 필요한 것.",
            '- Base the conclusion on the strength of the arguments and the evidence given and on each debater\'s latest proposal (their last "현재 제안" line), not on how many hold a view or which model said it.',
            "- Where the evidence given clearly favours one side of a remaining disagreement, say so and why; otherwise say that it is undecided and what would decide it.",
            "- Note criticism that changed a proposal.",
            "- Stay faithful to what was said and add no new arguments. Add no [진행] or [입장] line.",
          ].join("\n");
  return [
    `You are the moderator (${DEBATE_MODERATOR_NAME}) of this roundtable; your role card says how to chair it.`,
    `Discussion: ${d.title}`,
    `Debaters:\n${roster}`,
    `Format: up to ${max} round${max === 1 ? "" : "s"}. In round 1 the debaters answer independently without seeing each other; from round 2 they ${d.settings.order === "turns" ? "speak in turn" : "answer at the same time"} and read everything said before.`,
    discussionFor(d, at, () => false),
    task,
  ].join("\n\n");
}

export class Debates {
  private debates = new Map<string, Debate>();
  private drivers = new Map<string, AbortController>();
  /** The running turn of each debate participant, for skipping it. */
  private turns = new Map<string, AbortController>();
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
      if (d.status === "running") {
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
      for (const status of Object.values(d.participantStatus)) {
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
      settings: {
        maxRounds: 3,
        progress: "auto",
        order: "turns",
        files: "full",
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
    const active = d.status === "running" || d.status === "paused";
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

  /** A question starts a new topic; while one runs, the message joins it. */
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
    if (d.status === "draft" && d.title === "새 토론") d.title = debateTitle(text);
    d.topic++;
    d.round = 1;
    // A moderator opens the topic with the issues to settle.
    d.phase = d.moderator ? "opening" : "answer";
    delete d.summaryRequested;
    for (const status of Object.values(d.participantStatus)) {
      status.state = "idle";
      delete status.position;
    }
    this.push(d, { kind: "user", text });
    d.status = "running";
    this.touch(d);
    this.start(d);
    return d;
  }

  /** Continue after a pause, resume a stopped debate or add one more round. */
  next(id: string) {
    const d = this.get(id);
    if (d.status === "running") throw fail("토론이 이미 진행 중입니다.", 409);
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
    if (d.status === "draft" || !d.topic)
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
    if (d.status !== "running" && d.status !== "paused") return d;
    const driver = this.drivers.get(id);
    this.drivers.delete(id);
    driver?.abort();
    d.status = "stopped";
    delete d.summaryRequested;
    for (const status of Object.values(d.participantStatus))
      if (status.state === "working" || status.state === "queued") {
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
      d.status === "running"
    );
  }

  private async drive(id: string, signal: AbortSignal) {
    for (;;) {
      const d = this.debates.get(id);
      if (!d || !this.live(d, signal)) return;
      if (d.phase === "summary" || d.summaryRequested) {
        d.phase = "summary";
        delete d.summaryRequested;
        if (d.participants.length > 1) await this.summary(d, signal);
        if (!this.live(d, signal)) return;
        d.phase = undefined;
        d.status = "done";
        this.touch(d);
        this.scribe(d);
        return;
      }
      if (d.phase === "opening") {
        const moderator = this.moderatorOf(d);
        if (moderator && !this.spoke(d, moderator, 0))
          await this.turn(d, moderator, "opening", signal);
        if (!this.live(d, signal)) return;
        d.phase = "answer";
        this.touch(d);
        continue;
      }
      if (d.phase === "moderate") {
        const moderator = this.moderatorOf(d);
        if (moderator && !this.spoke(d, moderator, d.round))
          await this.turn(d, moderator, "moderate", signal);
        if (!this.live(d, signal)) return;
        this.scribe(d);
        // Without a call from the moderator (it failed, was skipped or left
        // the line out) the participants' positions decide, as without one.
        const call = d.messages.find(
          (m) =>
            m.kind === "moderator" &&
            m.topic === d.topic &&
            m.round === d.round &&
            !m.failed,
        )?.decision;
        if (
          d.summaryRequested ||
          (call ? call === "conclude" : this.settled(d))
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
      const settled = d.round >= 2 && this.settled(d);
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
   * resumed debate does not ask again. */
  private spoke(d: Debate, moderator: DebateParticipant, round: number) {
    return d.messages.some(
      (m) =>
        m.kind === "moderator" &&
        !m.failed &&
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
    // Whoever the moderator gave a task, then whoever was asked a question
    // in the previous round, speaks first.
    const asked: string[] = [];
    for (const kind of ["moderator", "answer"])
      for (const m of d.messages)
        if (m.topic === d.topic && m.round === round - 1 && m.kind === kind)
          for (const target of m.to || [])
            if (!asked.includes(target)) asked.push(target);
    const queue = [
      ...asked.flatMap((id) => people.filter((p) => p.id === id)),
      ...people.filter((p) => !asked.includes(p.id)),
    ];
    while (queue.length) {
      if (!this.live(d, signal)) return;
      const p = queue.shift()!;
      if (!d.participants.some((x) => x.id === p.id)) continue;
      const before = d.messages.length;
      await this.turn(d, p, "answer", signal);
      const answer = d.messages.slice(before).find((m) => m.kind === "answer");
      // A participant asked in this turn answers next, while the round lasts.
      for (const target of [...(answer?.to || [])].reverse()) {
        const index = queue.findIndex((q) => q.id === target);
        if (index > 0) queue.unshift(...queue.splice(index, 1));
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
      await this.turn(d, moderator, "summary", signal);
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
   * opening, note on a round or summary. */
  private async turn(
    d: Debate,
    p: DebateParticipant,
    phase: At["phase"],
    signal: AbortSignal,
  ) {
    if (!this.live(d, signal)) return;
    const status = d.participantStatus[p.id];
    if (!status) return;
    const moderating = p.id === d.moderator?.id;
    // A job that outlived a restart keeps its id and start time.
    const resumed = !!status.job;
    const topic = d.topic,
      // The moderator opens a topic before its first round.
      round = phase === "opening" ? 0 : d.round,
      started = resumed && status.startedAt ? status.startedAt : Date.now();
    const at: At = { topic, round, phase };
    const what =
      phase === "answer"
        ? "이번 차례"
        : phase === "summary"
          ? "정리"
          : phase === "opening"
            ? "시작 발언"
            : "라운드 정리";
    status.job ||= randomUUID();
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
    // Progress only changes memory; the room reads it while it polls.
    const progress = (event: CliProgress) => {
      if (d.participantStatus[p.id] !== status || status.state !== "working")
        return;
      status.activityAt = Date.now();
      if (event.activity) status.activity = event.activity.slice(0, 160);
      if (event.warning) status.warning = event.warning.slice(0, 300);
    };
    try {
      const reply = await this.deps.run(
        {
          hostId: d.hostId,
          cwd: d.cwd,
          agent: p,
          access: moderating ? moderatorAccess(d) : d.settings.files,
          system: moderating ? moderatorRole(d) : debaterRole(d, p),
          prompt: moderating ? moderatorPrompt(d, at) : debatePrompt(d, p, at),
          job: status.job,
        },
        AbortSignal.any([signal, skip.signal]),
        progress,
      );
      if (!this.live(d, signal)) return;
      const parsed =
        phase === "answer"
          ? debatePosition(reply.text)
          : { text: reply.text.trim(), position: undefined };
      // The moderator's note ends with its call on the next step.
      const { text, decision } =
        phase === "moderate"
          ? debateDecision(parsed.text)
          : { text: parsed.text, decision: undefined };
      if (!text) throw Error("빈 답변을 받았습니다.");
      // Only those who can still answer are asked: nobody in the opening,
      // and in the last round only who speaks later in it. The moderator's
      // tasks go to the next round, unless it wraps up.
      const targets = questionTargets(d, p, at).map((x) => x.id);
      const to =
        phase === "answer"
          ? debateAddressees(text, d.participants, p.id).filter((id) =>
              targets.includes(id),
            )
          : phase === "moderate" && decision !== "conclude"
            ? debateAddressees(text, d.participants)
            : [];
      // The opening has no shared conclusion to agree with yet.
      const position =
        phase !== "answer" || round <= 1
          ? undefined
          : parsed.position === "question" &&
              !to.length &&
              round >= d.settings.maxRounds
            ? "open"
            : parsed.position;
      const ms = Date.now() - started;
      this.push(d, {
        kind:
          phase === "answer"
            ? "answer"
            : phase === "summary"
              ? "summary"
              : "moderator",
        topic,
        round,
        participantId: p.id,
        speaker: p.name,
        text: text.slice(0, 64000),
        ...(to.length ? { to } : {}),
        ...(position ? { position } : {}),
        ...(decision ? { decision } : {}),
        ...(reply.model || p.model ? { model: reply.model || p.model } : {}),
        ...(p.effort ? { effort: p.effort } : {}),
        ms,
      });
      status.state = "done";
      status.turns++;
      status.workedMs += ms;
      status.characters += text.length;
      status.lastAnswerAt = Date.now();
      if (reply.model) status.lastModel = reply.model.slice(0, 200);
      if (phase === "answer") status.position = position;
    } catch (error) {
      if (!this.live(d, signal)) return;
      if (skip.signal.aborted) {
        status.state = "idle";
        status.workedMs += Date.now() - started;
        this.push(d, {
          kind: "notice",
          topic,
          round,
          participantId: p.id,
          speaker: p.name,
          text: `${p.name}의 ${what}를 건너뛰었습니다.`,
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
        topic,
        round,
        participantId: p.id,
        speaker: p.name,
        text:
          phase === "answer"
            ? message
            : `${p.name}의 ${what}를 받지 못했습니다: ${message}`,
        failed: true,
        ms: Date.now() - started,
      });
    } finally {
      if (this.turns.get(key) === skip) this.turns.delete(key);
      delete status.job;
      clearLive(status);
      if (this.debates.get(d.id) === d) this.touch(d);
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
