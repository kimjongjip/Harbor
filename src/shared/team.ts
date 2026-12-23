import type { AgentProvider } from "./agent-provider.js";

/**
 * A team: several AIs that work together toward one goal while the user
 * watches. Harbor itself is the conductor; a member is one conversation of
 * Claude Code, Codex or Antigravity that Harbor calls one turn at a time.
 */

/** Limits of the store and of what one call may carry. */
export const TEAMS_TOTAL = 100;
/** Asleep, a member costs nothing; how many work at once is another limit. */
export const TEAM_MEMBERS_MAX = 24;
export const TEAM_AT_ONCE_MAX = 10;
export const TEAM_GOAL_SIZE = 20000;
export const TEAM_TEXT_SIZE = 8000;
export const TEAM_TITLE_SIZE = 60;
export const TEAM_DUTY_SIZE = 200;
export const TEAM_JOB_SIZE = 24;

export const teamRoles = [
  "leader",
  "maker",
  "researcher",
  "experimenter",
  "critic",
  "writer",
] as const;
export type TeamRole = (typeof teamRoles)[number];
export const teamRoleNames: Record<TeamRole, string> = {
  leader: "리더",
  maker: "만드는 이",
  researcher: "조사하는 이",
  experimenter: "실험하는 이",
  critic: "반박하는 이",
  writer: "정리하는 이",
};

/** What a member may do. `full` includes commands; Harbor stops the usual
 * dangerous ones and asks the user first. */
export const teamAccesses = ["full", "edit", "read"] as const;
export type TeamAccess = (typeof teamAccesses)[number];
export const teamAccessNames: Record<TeamAccess, string> = {
  full: "명령까지 모두",
  edit: "파일 읽고 고치기",
  read: "읽기만",
};

/** How strong a model the leader asks for. Harbor turns it into a model and
 * an effort of the chosen CLI. */
export const teamStrengths = ["strong", "normal", "light"] as const;
export type TeamStrength = (typeof teamStrengths)[number];

/**
 * starting: Harbor prepares the folders.
 * working:  somebody works, or is about to.
 * waiting:  nothing can go on without the user's answer.
 * resting:  a usage limit is reached; goes on by itself at `restUntil`.
 * paused:   the user paused it.
 * done:     finished with a result.
 * stopped:  ended without finishing.
 */
export const teamStatuses = [
  "starting",
  "working",
  "waiting",
  "resting",
  "paused",
  "done",
  "stopped",
] as const;
export type TeamStatus = (typeof teamStatuses)[number];
export const teamStatusNames: Record<TeamStatus, string> = {
  starting: "준비 중",
  working: "일하는 중",
  waiting: "내 답 기다림",
  resting: "사용량 기다림",
  paused: "잠시 멈춤",
  done: "끝남",
  stopped: "그만둠",
};
/** Teams that go on by themselves. */
export const teamIsLive = (status: TeamStatus) =>
  status === "starting" ||
  status === "working" ||
  status === "waiting" ||
  status === "resting";

/** Which part of the work the team is in, for the header. */
export const teamPhases = ["plan", "work", "check", "review", "wrap"] as const;
export type TeamPhase = (typeof teamPhases)[number];
export const teamPhaseNames: Record<TeamPhase, string> = {
  plan: "계획 짜는 중",
  work: "일하는 중",
  check: "검사하는 중",
  review: "결과를 반박하는 중",
  wrap: "마무리하는 중",
};

export type TeamLimits = {
  /** Members at most, the leader included. */
  members: number;
  /** Members that may work at the same moment. */
  atOnce: number;
  /** Percent of the plan's limit the team leaves alone. */
  keep: { claude: number; codex: number };
  /** The team ends at this time, whatever it has. */
  until?: number;
};
export const defaultTeamLimits = (): TeamLimits => ({
  members: 6,
  atOnce: 4,
  keep: { claude: 20, codex: 20 },
});

/**
 * own:     a separate Git copy of the project for this member alone.
 * shared:  the copy where finished work is put together.
 * project: the user's folder itself.
 */
export type TeamPlace = "own" | "shared" | "project";

export type TeamMemberState = "asleep" | "queued" | "working" | "failed" | "left";
export const teamMemberStateNames: Record<TeamMemberState, string> = {
  asleep: "쉼",
  queued: "차례 기다림",
  working: "일하는 중",
  failed: "오류",
  left: "나감",
};

export type TeamTokens = { input: number; cached: number; output: number };

export type TeamMember = {
  id: string;
  name: string;
  role: TeamRole;
  /** The work in a few words, shown beside the name: "색인 만들기". */
  job: string;
  /** What this member is for, in one or two sentences. */
  duty: string;
  provider: AgentProvider;
  model?: string;
  effort?: string;
  strength?: TeamStrength;
  /** The figure on the team page. It stays the same for good. */
  animal: string;
  outfit: number;
  state: TeamMemberState;
  place: TeamPlace;
  cwd: string;
  branch?: string;
  /** The task in hand. */
  task?: string;
  /** Whom a sleeping member waits for: a member's id, "user" or "time". */
  waitsFor?: string;
  wakeAt?: number;
  /** Set while a turn runs. */
  turn?: string;
  turnStartedAt?: number;
  /** What the CLI shows right now, and when it last showed something. */
  doing?: string;
  doingAt?: number;
  warning?: string;
  turns: number;
  workedMs: number;
  tokens: TeamTokens;
  /** The sentence its last turn ended with. */
  last?: string;
  lastAt?: number;
  error?: string;
  joinedAt: number;
  leftAt?: number;
  /** "user" or the id of the member that asked for it. */
  addedBy: string;
};

export type TeamTaskState = "open" | "doing" | "merging" | "done" | "blocked" | "dropped";
export const teamTaskStateNames: Record<TeamTaskState, string> = {
  open: "기다림",
  doing: "하는 중",
  merging: "합치는 중",
  done: "끝남",
  blocked: "막힘",
  dropped: "안 함",
};
export type TeamTask = {
  id: string;
  title: string;
  detail: string;
  state: TeamTaskState;
  owner?: string;
  role?: TeamRole;
  /** Tasks that must be over first. */
  after: string[];
  by: string;
  result?: string;
  files?: string[];
  /** Why it is blocked or was dropped. */
  why?: string;
  /** The user dropped it: only the user opens it again. */
  unwanted?: boolean;
  createdAt: number;
  startedAt?: number;
  endedAt?: number;
};

export type TeamStance = {
  member: string;
  stance: "for" | "against" | "changed";
  text: string;
  at: number;
};
export type TeamOpinionState = "open" | "disputed" | "kept" | "dropped";
export const teamOpinionStateNames: Record<TeamOpinionState, string> = {
  open: "정해지기 전",
  disputed: "다투는 중",
  kept: "채택",
  dropped: "버림",
};
export type TeamOpinion = {
  id: string;
  /** What it says in one short line, for lists. */
  title?: string;
  text: string;
  reason?: string;
  by: string;
  at: number;
  task?: string;
  gathering?: string;
  state: TeamOpinionState;
  stances: TeamStance[];
  decidedBy?: string;
  decidedAt?: number;
  /** Why it was kept or dropped. */
  decision?: string;
};

/** Members think about one question on their own first, then answer each other. */
export type TeamGathering = {
  id: string;
  topic: string;
  by: string;
  members: string[];
  stage: "first" | "answer" | "decide" | "over";
  /** Members that finished the present stage. */
  ready: string[];
  at: number;
  endedAt?: number;
  conclusion?: string;
};
export const teamGatherRoundNames: Record<TeamGathering["stage"], string> = {
  first: "각자 생각하는 중",
  answer: "서로 답하는 중",
  decide: "정하는 중",
  over: "끝남",
};

export type TeamQuestion = {
  id: string;
  member: string;
  /** question: the AI asks. permission: Harbor held a command back. */
  kind: "question" | "permission";
  text: string;
  /** The held command, whole. */
  detail?: string;
  /** Of a long command: what in it was held back. */
  part?: string;
  options?: string[];
  /** What the member was at when it asked. */
  task?: string;
  state: "open" | "answered" | "gone";
  /** The team ended without the answer. */
  unanswered?: boolean;
  answer?: string;
  at: number;
  answeredAt?: number;
};
/** The answers a held command takes. */
/** The second holds for exactly this command, for every member. */
export const teamPermissionAnswers = ["이번만 허용", "이 명령은 계속 허용", "거절"] as const;

export type TeamCheck = {
  id: string;
  command: string;
  by: string;
  /** Whether it decides about finishing. */
  final?: boolean;
  startedAt: number;
  endedAt?: number;
  /** Exit code; null when it did not end by itself. */
  code?: number | null;
  tail?: string;
};

export type TeamResult = {
  text: string;
  files: string[];
  at: number;
  /** undefined: nobody could check it. */
  checked?: boolean;
  reviewed?: boolean;
  /** What a critic still objected to when the user ended it. */
  objections?: string[];
};

/** What a team would find in a folder, before it is started. */
export type TeamLook = {
  cwd: string;
  exists: boolean;
  code: { repository: string } | null;
  providers: AgentProvider[];
  /** The shell its commands run in. */
  shell: string;
  usage: TeamUsageLeft[];
};

export type TeamCode = {
  repository: string;
  /** The commit everybody started from. */
  base: string;
  /** The branch with everything that was put together. */
  branch: string;
  shared: string;
  /** Files of the user's folder that the copies do not have. */
  missing?: string[];
  /** Files the user had not committed when the team began. The copies have
   * them, so what is pushed from there holds them too. */
  uncommitted?: string[];
  /** When work was last put together. */
  mergedAt?: number;
  /** Set when the user took the work over into the project folder. */
  appliedAt?: number;
  /** Set while it is being written there. */
  applying?: number;
};
/** What became of taking the work over. Without `ok` nothing was written. */
export type TeamTaken = {
  ok: boolean;
  files: number;
  /** The user has changed these meanwhile. */
  conflicts?: string[];
  /** These cannot be written: another program has them, or no permission. */
  held?: string[];
  /** The team removed these, but the user's Git never had them: they stay. */
  kept?: string[];
  /** Repositories inside the project, which are not taken over. */
  skipped?: string[];
};
/** There is code that the user's folder does not have yet. */
export const teamCodeWaits = ({ code }: { code?: TeamCode }) => !!code?.mergedAt && (code.appliedAt ?? 0) < code.mergedAt;

export type TeamUsageLeft = {
  provider: "claude" | "codex";
  /** Percent left of the tightest window. */
  left?: number;
  resetsAt?: number;
  /** What was left when the team began. */
  atStart?: number;
  at?: number;
};

/** Everything the team page needs except the log. */
export type Team = {
  id: string;
  title: string;
  goal: string;
  /** Conditions the user fixed. No member may change them. */
  rules?: string;
  hostId: string;
  cwd: string;
  access: TeamAccess;
  /** Whether makers work in copies of their own. */
  copies: boolean;
  status: TeamStatus;
  phase: TeamPhase;
  /** Why it waits, rests or stopped, in words for the user. */
  why?: string;
  restUntil?: number;
  limits: TeamLimits;
  createdAt: number;
  startedAt?: number;
  endedAt?: number;
  updatedAt: number;
  /** Where the work stands: the leader's last sentence. */
  line?: string;
  /** The leader's plan as it is now; `seq` is its entry in the log. */
  plan?: { seq: number; at: number; text: string };
  members: TeamMember[];
  tasks: TeamTask[];
  opinions: TeamOpinion[];
  gatherings: TeamGathering[];
  questions: TeamQuestion[];
  checks: TeamCheck[];
  /** The command that shows whether the work is right. */
  check?: string;
  /** "user" when the user set it: then no member may change it. */
  checkBy?: string;
  code?: TeamCode;
  /** The folder where members put files for each other and the user. */
  files?: string;
  result?: TeamResult;
  usage: TeamUsageLeft[];
  /** The last log entry; grows by one with each. */
  seq: number;
  /** Changes with everything, also with what is not in the log. */
  rev: number;
  /** The last entry the user has seen, on any device, and when. */
  seen: number;
  seenAt?: number;
};

export const teamEventKinds = [
  "say",
  "ask",
  "reply",
  "user",
  "task",
  "opinion",
  "gather",
  "member",
  "turn",
  "check",
  "question",
  "merge",
  "finish",
  "verdict",
  "state",
  "note",
] as const;
export type TeamEventKind = (typeof teamEventKinds)[number];

/**
 * One line of the team's log. `what` says what happened:
 * task     added | started | done | blocked | dropped | reopened | changed
 * opinion  offered | for | against | changed | kept | dropped
 * gather   called | answers | deciding | over
 * member   joined | left | failed | changed
 * turn     over | cut (it ended without an answer)
 * check    passed | failed
 * question asked | held | answered | gone | unanswered
 * merge    merged | conflict | left | applied
 * finish   proposed | accepted | back
 * verdict  pass | back
 * state    started | paused | resumed | resting | waiting | awake | done | stopped
 */
export type TeamEvent = {
  seq: number;
  at: number;
  kind: TeamEventKind;
  /** A member's id, "user" or "harbor". */
  who: string;
  /** A member's id, "all" or a task's id. */
  to?: string;
  what?: string;
  /** What it is about: T3, O2, G1, Q4, C1, or #12 for another entry. */
  ref?: string;
  text?: string;
  /** Why, for decisions and objections. */
  why?: string;
  task?: string;
  turn?: string;
  /** Extras of single kinds. */
  ms?: number;
  code?: number | null;
  files?: string[];
  /** A finished turn in numbers. */
  did?: { files: number; commands: number; reads: number; searches: number };
};

/** One thing a member did during a turn, for the page of that member. */
export type TeamStepKind =
  | "think"
  | "read"
  | "search"
  | "web"
  | "edit"
  | "command"
  | "tool"
  | "text"
  | "message"
  | "warning";
export type TeamStep = {
  n: number;
  at: number;
  kind: TeamStepKind;
  text: string;
  /** The whole command, what it printed, or what was written. */
  detail?: string;
  ok?: boolean;
  /** What a message tells of. `text` has it as the AI was told. */
  entry?: TeamEvent;
};

export type TeamTurn = {
  id: string;
  member: string;
  /** Why the member was called, in a few words for the user. */
  why: string;
  task?: string;
  startedAt: number;
  endedAt?: number;
  /** undefined while it runs. */
  how?: "done" | "stopped" | "lost" | "limit" | "login" | "failed";
  text?: string;
  error?: string;
  did?: TeamEvent["did"];
  tokens?: TeamTokens;
};

/** An open question, short enough to travel with every list. */
export type TeamAsk = {
  id: string;
  /** The member's name. */
  who: string;
  kind: TeamQuestion["kind"];
  text: string;
  /** Without its middle when it is very long. */
  detail?: string;
  part?: string;
  options?: string[];
  at: number;
};
/** A member as the lists draw it. */
export type TeamFace = Pick<TeamMember, "id" | "name" | "animal" | "outfit" | "state"> & { leader?: boolean };

/** The short form for lists, badges and the phone. */
export type TeamSummary = {
  id: string;
  title: string;
  status: TeamStatus;
  phase: TeamPhase;
  why?: string;
  restUntil?: number;
  hostId: string;
  cwd: string;
  createdAt: number;
  updatedAt: number;
  endedAt?: number;
  members: number;
  working: number;
  tasksDone: number;
  tasks: number;
  /** Open questions for the user. */
  asking: TeamAsk[];
  crew: TeamFace[];
  line?: string;
  /** How the result begins. */
  result?: string;
  /** There is code that the user's folder does not have yet. */
  codeWaits?: boolean;
  /** Entries the user has not seen. */
  unseen: number;
};
export type TeamsState = {
  revision: number;
  teams: TeamSummary[];
  /** Teams whose file could not be read, and why. */
  lost?: { id: string; error: string }[];
};

/** What an open page asks for again and again. Without news only `live`. */
export type TeamChanges = {
  team?: Team;
  log: TeamEvent[];
  /** Entries before the first one here exist. */
  more?: boolean;
  seq: number;
  rev: number;
  live: Record<string, { state: TeamMemberState; doing?: string; doingAt?: number; warning?: string }>;
};

/** What the user missed, counted by Harbor, not written by an AI. */
export type TeamAway = {
  /** When the user last looked. */
  since: number;
  tasksDone: string[];
  kept: string[];
  dropped: string[];
  disputed: string[];
  questions: string[];
  checks: { passed: number; failed: number };
  joined: string[];
  left: string[];
  said: number;
};

export type TeamCodeChange = { path: string; added: number; removed: number; state: "new" | "changed" | "gone" };

/** A member the user sets up by hand. */
export type TeamMemberInput = {
  name?: string;
  role: TeamRole;
  job?: string;
  duty?: string;
  provider: AgentProvider;
  model?: string;
  effort?: string;
};
export type TeamInput = {
  goal: string;
  title?: string;
  rules?: string;
  hostId: string;
  cwd: string;
  check?: string;
  access?: TeamAccess;
  copies?: boolean;
  limits?: Partial<Omit<TeamLimits, "keep">> & { keep?: Partial<TeamLimits["keep"]> };
  leader?: { provider: AgentProvider; model?: string; effort?: string };
  /** Without this the leader puts the team together. */
  members?: TeamMemberInput[];
  /** Text from a conversation that asked for the team. */
  context?: string;
};

/** Names Harbor gives to members, short enough for a speech bubble. */
export const teamNames = [
  "가온",
  "나래",
  "다솔",
  "라온",
  "마루",
  "바다",
  "새벽",
  "아람",
  "자람",
  "초롱",
  "하람",
  "해솔",
  "단비",
  "은별",
  "이든",
  "한결",
  "누리",
  "도담",
  "미르",
  "보람",
  "여울",
  "노을",
  "슬기",
  "소담",
  "윤슬",
  "겨울",
] as const;

/** The entries since the user last looked, as facts. */
export function teamAway(
  team: Pick<Team, "opinions" | "questions" | "seen" | "seenAt" | "createdAt">,
  log: TeamEvent[],
): TeamAway {
  const news = log.filter((e) => e.seq > team.seen);
  const refs = (kind: TeamEventKind, what: string) => [
    ...new Set(news.filter((e) => e.kind === kind && e.what === what && e.ref).map((e) => e.ref!)),
  ];
  return {
    since: team.seenAt || team.createdAt,
    tasksDone: refs("task", "done"),
    kept: refs("opinion", "kept"),
    dropped: refs("opinion", "dropped"),
    disputed: team.opinions.filter((o) => o.state === "disputed").map((o) => o.id),
    questions: team.questions.filter((q) => q.state === "open").map((q) => q.id),
    checks: {
      passed: news.filter((e) => e.kind === "check" && e.what === "passed").length,
      failed: news.filter((e) => e.kind === "check" && e.what === "failed").length,
    },
    joined: news.filter((e) => e.kind === "member" && e.what === "joined").map((e) => e.who),
    left: news.filter((e) => e.kind === "member" && e.what === "left").map((e) => e.who),
    said: news.filter((e) => e.kind === "say" || e.kind === "ask" || e.kind === "reply").length,
  };
}

/** A name for lists when the user gave none: the start of the goal. */
export function teamTitle(goal: string): string {
  const line =
    goal
      .split(/\r?\n/)
      .map((l) => l.replace(/^[#>*\-\s]+/, "").trim())
      .find(Boolean) || "새 팀";
  return line.length > 40 ? line.slice(0, 39).trimEnd() + "…" : line;
}
