import type { AgentProvider } from "./agent-provider.js";

/** A roundtable where several CLI agents answer one question and then discuss it. */
export const debateProviders = ["claude", "codex", "antigravity"] as const;
export type DebateProvider = (typeof debateProviders)[number] & AgentProvider;
export const DEBATE_MAX_PARTICIPANTS = 6;
export const DEBATE_MAX_ROUNDS = 8;
export const DEBATE_TEXT_LIMIT = 20000;

export const debateProviderName: Record<DebateProvider, string> = {
  claude: "Claude",
  codex: "Codex",
  antigravity: "Gemini",
};
export const debateProviderTool: Record<DebateProvider, string> = {
  claude: "Claude Code",
  codex: "Codex CLI",
  antigravity: "Antigravity CLI",
};

export interface DebateParticipant {
  id: string;
  provider: DebateProvider;
  /** Unique in one debate; other participants address it as "@name". */
  name: string;
  /** Empty means the CLI's default model. */
  model?: string;
  /** Empty means the CLI's default effort. */
  effort?: string;
  /** An optional role such as "반대 입장". */
  stance?: string;
  /** Skips the opening round and speaks from round 2, after reading the
   * others' first answers. Unset follows the role (see debateAfterOpening). */
  afterOpening?: boolean;
}

export type DebatePosition = "settled" | "open" | "question";
export type DebateParticipantState =
  | "idle"
  | "queued"
  | "working"
  | "done"
  | "failed";
export interface DebateParticipantStatus {
  state: DebateParticipantState;
  startedAt?: number;
  /** Answers this participant has given in the debate. */
  turns: number;
  workedMs: number;
  characters: number;
  /** The model the CLI reported for the last answer, when it reported one. */
  lastModel?: string;
  lastAnswerAt?: number;
  position?: DebatePosition;
  error?: string;
  /** While working: when the CLI last printed anything. A turn has no time
   * limit; the CLI ending or reporting an error ends it. */
  activityAt?: number;
  /** While working: what the CLI last said it is doing. */
  activity?: string;
  /** While working: a problem the CLI reported and kept going after. */
  warning?: string;
  /** While working: the id of the CLI job that runs apart from Harbor. */
  job?: string;
  /** While working: GPU jobs the turn started on a server Harbor knows. */
  gpu?: DebateGpu[];
  /** The moderator: while working, it answers the user's private message. */
  aside?: boolean;
}

/** A GPU job a turn started: which server and which GPU, seen by Harbor
 * on the servers the turn connected to (see gpu-usage on the server). */
export interface DebateGpu {
  hostId: string;
  /** The server's name in Harbor. */
  host: string;
  /** The GPU index nvidia-smi reports on that server. */
  gpu: number;
  memoryMiB: number;
  /** The program's file name, never its arguments. */
  task?: string;
}

export type DebateDecision = "continue" | "conclude";
export interface DebateMessage {
  id: string;
  /** "moderator": the moderator's opening (round 0) or its note after a round. */
  kind: "user" | "answer" | "moderator" | "summary" | "notice";
  /** "framing": the user and the moderator shaping the next topic before
   * it starts. Debaters never see these; they get the agreed brief.
   * "aside": the user talking privately with the moderator while a topic
   * runs. Debaters never see these; they get what the moderator relays. */
  stage?: "framing" | "aside";
  /** A moderator message that passes on what the user asked for in a
   * private conversation; debaters see it from their next turn. */
  relay?: boolean;
  /** A moderator's framing reply: its proposed brief for the debate. */
  brief?: string;
  /** A topic question composed from the agreed brief and the user's own
   * framing messages (see DEBATE_BRIEF_ORIGINAL). */
  framed?: boolean;
  /** GPU jobs the speaker started during this turn. */
  gpu?: DebateGpu[];
  /** Each user question that starts a new discussion opens a topic. */
  topic: number;
  round: number;
  at: number;
  participantId?: string;
  /** The speaker's display name when the message was written. */
  speaker?: string;
  text: string;
  /** Participants asked a question with "@name". */
  to?: string[];
  position?: DebatePosition;
  /** The moderator's call after a round: one more round or the summary. */
  decision?: DebateDecision;
  model?: string;
  effort?: string;
  ms?: number;
  failed?: boolean;
}

/** "framing": the user is shaping the next topic with the moderator. */
export type DebateStatus =
  | "draft"
  | "framing"
  | "running"
  | "paused"
  | "done"
  | "stopped";
/** What participants may do in the debate folder: everything (edit files,
 * run commands), read files (Claude and Codex), or only talk. */
export const debateAccesses = ["full", "read", "none"] as const;
export type DebateAccess = (typeof debateAccesses)[number];
export const debateAccessLabel: Record<DebateAccess, string> = {
  full: "모든 권한 · 파일 수정·명령 실행",
  read: "읽기만 · Claude·Codex",
  none: "대화 내용만",
};
/** What the roundtable is for. "ideate" generates ideas without judging
 * first and tests the most promising after; "explore" debates ideas from
 * the first round on; "decide" argues toward one conclusion. Unset (older
 * rooms) means "decide". */
export const debateGoals = ["ideate", "explore", "decide"] as const;
export type DebateGoal = (typeof debateGoals)[number];
export const debateGoalLabel: Record<DebateGoal, string> = {
  ideate: "아이디어 발산·검증",
  explore: "아이디어 탐색",
  decide: "결론 내기",
};

/**
 * An "ideate" room's rounds: first it only generates ideas (round 1 alone,
 * then building on and twisting each other's ideas), then it tests a
 * shortlist. Structured ideation work found that a run of divergent steps
 * before one convergent step raised originality, while a dedicated critic
 * did not (Brainwriting vs the Disney method in multi-agent LLMs); idea
 * generation systems keep generating, screening and testing apart.
 */
export type DebateIdeaStage = "invent" | "build" | "twist" | "widen" | "verify";
/** Rounds that only generate ideas: up to three, leaving at least one
 * round for testing when there are two rounds or more. */
export function debateDivergentRounds(maxRounds: number) {
  return maxRounds <= 2 ? 1 : Math.min(3, maxRounds - 1);
}
export function debateIdeaStage(maxRounds: number, round: number): DebateIdeaStage {
  const divergent = debateDivergentRounds(maxRounds);
  if (round <= 1) return "invent";
  if (round > divergent) return "verify";
  return divergent === 2 ? "widen" : round === 2 ? "build" : "twist";
}
export const debateIdeaStageLabel: Record<DebateIdeaStage, string> = {
  invent: "각자 아이디어 내기 · 판단 없이",
  build: "남의 아이디어 키우기",
  twist: "아이디어 비틀기·뒤집기",
  widen: "남의 아이디어 키우고 비틀기",
  verify: "후보 검증",
};
export interface DebateSettings {
  /** Rounds per topic, including the opening round. */
  maxRounds: number;
  goal?: DebateGoal;
  /** "step" pauses after every round until the user continues. */
  progress: "auto" | "step";
  /** Discussion rounds either take turns or answer at the same time. */
  order: "turns" | "parallel";
  files: DebateAccess;
  summarizerId?: string;
}

/** An agent that keeps the debate's written record. It does not speak in
 * the rounds; after each round it updates a Markdown file in the folder. */
export interface DebateScribe {
  provider: DebateProvider;
  model?: string;
  effort?: string;
  /** The record, relative to the debate folder. Chosen at the first update
   * when empty. */
  file?: string;
}
export interface DebateScribeStatus {
  state: "idle" | "working" | "done" | "failed";
  startedAt?: number;
  activityAt?: number;
  activity?: string;
  warning?: string;
  error?: string;
  /** Messages already in the record. */
  recorded: number;
  recordedAt?: number;
  /** The scribe's own one-line report of its last update. */
  note?: string;
  runs: number;
  workedMs: number;
  job?: string;
}
export const DEBATE_SCRIBE_NAME = "서기";

/** An agent that runs the discussion without arguing in it, like the chair
 * of a panel: it opens with the issues to settle, sums up each round, gives
 * the next round's tasks, decides when to wrap up and writes the summary.
 * Its turns are kept with the participants' (participantStatus[id]). */
export interface DebateModerator {
  id: string;
  provider: DebateProvider;
  model?: string;
  effort?: string;
}
export const DEBATE_MODERATOR_NAME = "사회자";
/** Names the roles use, which participants cannot take. */
export const debateReservedNames = [DEBATE_MODERATOR_NAME, DEBATE_SCRIBE_NAME];

/** A record file the user may choose: a relative Markdown path in the folder. */
export function debateRecordFileValid(file: string) {
  return (
    file.length <= 200 &&
    /\.md$/i.test(file) &&
    !/^[\\/]|^[a-zA-Z]:|[\0<>:"|?*]/.test(file) &&
    !file.split(/[\\/]/).some((part) => part === ".." || part === "")
  );
}
/** debates/2026-12-03-제목.md */
export function debateRecordFile(title: string, at = new Date()) {
  const day = [
    at.getFullYear(),
    String(at.getMonth() + 1).padStart(2, "0"),
    String(at.getDate()).padStart(2, "0"),
  ].join("-");
  const name =
    title
      .replace(/[\\/:*?"<>|#%\0\s.]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40)
      .replace(/-+$/, "") || "토론";
  return `debates/${day}-${name === "새-토론" ? "토론" : name}.md`;
}

export interface Debate {
  id: string;
  title: string;
  hostId: string;
  cwd: string;
  createdAt: number;
  updatedAt: number;
  participants: DebateParticipant[];
  status: DebateStatus;
  topic: number;
  round: number;
  /** What runs next or is running now: the moderator shaping the next
   * topic with the user, its opening, the participants' answers, its note
   * on the round, the summary. */
  phase?: "framing" | "opening" | "answer" | "moderate" | "summary";
  summaryRequested?: boolean;
  settings: DebateSettings;
  messages: DebateMessage[];
  participantStatus: Record<string, DebateParticipantStatus>;
  scribe?: DebateScribe;
  scribeStatus?: DebateScribeStatus;
  moderator?: DebateModerator;
}

export interface DebateSummary {
  id: string;
  title: string;
  hostId: string;
  status: DebateStatus;
  updatedAt: number;
  topic: number;
  round: number;
  participants: Pick<DebateParticipant, "id" | "provider" | "name">[];
  working: number;
}

export interface DebateModel {
  id: string;
  name: string;
  isDefault?: boolean;
  /** Efforts this model accepts; empty when the model has no effort choice. */
  efforts?: string[];
  defaultEffort?: string;
}
export interface DebateCatalog {
  provider: DebateProvider;
  models: DebateModel[];
  /** Efforts the CLI accepts when the model list does not say. */
  efforts: string[];
  /** True when the list came from the server's CLI and account. */
  verified: boolean;
  note?: string;
}

export const debateEffortLabel: Record<string, string> = {
  none: "없음",
  minimal: "최소",
  low: "낮음",
  medium: "보통",
  high: "높음",
  xhigh: "매우 높음",
  max: "최대",
  ultra: "울트라",
};
export const claudeDebateEfforts = ["low", "medium", "high", "xhigh", "max"];
export const codexDebateEfforts = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
];
export const antigravityDebateEfforts = ["low", "medium", "high", "xhigh"];
/**
 * Codex models each publish their own effort list (newer ones add max and
 * ultra), so a Codex effort only has to look like one; the CLI is the judge.
 */
export function debateEffortAllowed(provider: DebateProvider, effort: string) {
  return provider === "codex"
    ? /^[a-z][a-z0-9_-]{0,19}$/.test(effort)
    : debateEfforts(provider).includes(effort);
}
export function debateEfforts(provider: DebateProvider) {
  return provider === "claude"
    ? claudeDebateEfforts
    : provider === "codex"
      ? codexDebateEfforts
      : antigravityDebateEfforts;
}

export const debateStances = [
  "반대 입장에서 허점을 찾기",
  "실용성과 비용을 중시하기",
  "사용자 입장에서 보기",
  "근거와 출처를 엄격히 따지기",
];

/** Roles that answer others rather than open with their own answer. From
 * round 2 they speak first, so the criticism is answered in the same round. */
export function debateCriticStance(stance?: string) {
  return !!stance && /허점|반박|비판|반대 입장|devil|critic/i.test(stance);
}
export function debateAfterOpening(
  p: Pick<DebateParticipant, "afterOpening" | "stance">,
) {
  return p.afterOpening ?? debateCriticStance(p.stance);
}
/** Who answers in round 1. Everyone does when nobody else would, or when
 * the debate has a single round. */
export function debateOpeningSpeakers<
  P extends Pick<DebateParticipant, "afterOpening" | "stance">,
>(participants: readonly P[], maxRounds: number) {
  const opening = participants.filter((p) => !debateAfterOpening(p));
  return maxRounds < 2 || !opening.length ? [...participants] : opening;
}

export const debateStatusLabel: Record<DebateStatus, string> = {
  draft: "준비",
  framing: "주제 다듬기",
  running: "진행 중",
  paused: "확인 대기",
  done: "정리 완료",
  stopped: "멈춤",
};

/** "@Name: question" lines, matched against the participants' names. */
export function debateAddressees(
  text: string,
  participants: readonly Pick<DebateParticipant, "id" | "name">[],
  speakerId?: string,
) {
  const found: string[] = [];
  for (const line of text.split("\n")) {
    const match = /^\s*(?:[-*>]\s*)?\**@([^\s:：*]+)\**\s*[:：]/.exec(line);
    if (!match) continue;
    const name = match[1].toLowerCase();
    const target = participants.find(
      (p) => p.name.toLowerCase() === name && p.id !== speakerId,
    );
    if (target && !found.includes(target.id)) found.push(target.id);
  }
  return found;
}

const positionPattern =
  /\n?[ \t]*\[\s*(?:입장|position)\s*[:：]\s*(합의|이견|질문|settled|agree|open|disagree|question)\s*\][ \t]*\s*$/i;
/** Split the closing "[입장: …]" line from an answer. */
export function debatePosition(text: string): {
  text: string;
  position?: DebatePosition;
} {
  const match = positionPattern.exec(text);
  if (!match) return { text: text.trim() };
  const word = match[1].toLowerCase();
  const position: DebatePosition = ["합의", "settled", "agree"].includes(word)
    ? "settled"
    : ["질문", "question"].includes(word)
      ? "question"
      : "open";
  return { text: text.slice(0, match.index).trim(), position };
}

const decisionPattern =
  /\n?[ \t]*\[\s*(?:진행|next)\s*[:：]\s*(계속|정리|continue|conclude|summary|summarize)\s*\][ \t]*\s*$/i;
/** Split the moderator's closing "[진행: 계속|정리]" line from its note. */
export function debateDecision(text: string): {
  text: string;
  decision?: DebateDecision;
} {
  const match = decisionPattern.exec(text);
  if (!match) return { text: text.trim() };
  const word = match[1].toLowerCase();
  return {
    text: text.slice(0, match.index).trim(),
    decision: ["계속", "continue"].includes(word) ? "continue" : "conclude",
  };
}

const briefPattern =
  /(?:^|\n)[ \t]*\[\s*주제안\s*\][ \t]*\n([\s\S]*?)(?:\n[ \t]*\[\s*\/\s*주제안\s*\][ \t]*(?=\n|$)|$)/;
/** Split the moderator's "[주제안] … [/주제안]" brief from its framing reply. */
export function debateBrief(text: string): { text: string; brief?: string } {
  const match = briefPattern.exec(text);
  const brief = match?.[1].trim();
  if (!match || !brief) return { text: text.trim() };
  return {
    text: (text.slice(0, match.index) + text.slice(match.index + match[0].length)).trim(),
    brief,
  };
}
const relayPattern =
  /(?:^|\n)[ \t]*\[\s*참여자에게\s*\][ \t]*\n([\s\S]*?)(?:\n[ \t]*\[\s*\/\s*참여자에게\s*\][ \t]*(?=\n|$)|$)/;
/** Split what the moderator passes on to the debaters, between
 * "[참여자에게]" and "[/참여자에게]", from its private reply to the user. */
export function debateRelay(text: string): { text: string; relay?: string } {
  const match = relayPattern.exec(text);
  const relay = match?.[1].trim();
  if (!match || !relay) return { text: text.trim() };
  return {
    text: (text.slice(0, match.index) + text.slice(match.index + match[0].length)).trim(),
    relay,
  };
}
/** Between the agreed brief and the user's own words in a framed question. */
export const DEBATE_BRIEF_ORIGINAL = "\n\n---\n\n## 원래 요청 (원문)\n\n";

export function debateTitle(text: string) {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 48 ? line.slice(0, 47) + "…" : line || "새 토론";
}
