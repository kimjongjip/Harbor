import assert from "node:assert/strict";
import test from "node:test";
import { defaultTeamLimits, type Team, type TeamEvent, type TeamMember } from "../shared/team.js";
import { DayLog } from "./day-log.js";
import { collectDay, type JournalConversation } from "./journal-source.js";
import { readTeamChat, teamChatId, teamOfChat } from "./journal-team.js";
import { materialTexts } from "./journal-write.js";
import { teamShort } from "./team-shell.js";

const at = (time: string, date = "2026-12-22") => new Date(`${date}T${time}:00`).getTime();
const member = (id: string, name: string, role: TeamMember["role"]): TeamMember => ({
  id,
  name,
  role,
  job: "",
  duty: "",
  provider: id === "m2" ? "codex" : "claude",
  animal: "cat",
  outfit: 0,
  state: "asleep",
  place: "own",
  cwd: "/copies/" + id,
  turns: 0,
  workedMs: 0,
  tokens: { input: 0, cached: 0, output: 0 },
  joinedAt: 0,
  addedBy: "user",
});
const team: Team = {
  id: "t1",
  title: "검색을 빠르게",
  goal: "검색이 너무 느려. 빠르게 해 줘",
  rules: "외부 서비스는 쓰지 않는다",
  hostId: "local",
  cwd: "/work/shop",
  access: "full",
  copies: true,
  status: "done",
  phase: "wrap",
  limits: defaultTeamLimits(),
  createdAt: at("09:00", "2026-12-21"),
  updatedAt: at("16:00"),
  members: [member("m1", "가온", "leader"), member("m2", "마루", "maker"), member("m3", "다솔", "critic")],
  tasks: [
    {
      id: "T1", title: "색인 만들기", detail: "", state: "done", owner: "m2", after: [], by: "m1",
      result: "찾는 데 8 ms 걸린다 (bench.md)", createdAt: 0,
    },
    { id: "T2", title: "캐시 붙이기", detail: "", state: "dropped", after: [], by: "m1", why: "색인으로 충분하다", createdAt: 0 },
  ],
  opinions: [
    {
      id: "O1", text: "역색인을 쓰자", by: "m2", at: 0, state: "kept", decision: "가장 빠르다",
      stances: [
        { member: "m3", stance: "against", text: "메모리를 두 배 쓴다", at: 0 },
        { member: "m1", stance: "for", text: "쓸 만하다", at: 0 },
      ],
    },
  ],
  gatherings: [
    { id: "G1", topic: "왜 느린가?", by: "m1", members: ["m1", "m2"], stage: "over", ready: [], at: 0, conclusion: "글자마다 두 번 찾는다" },
  ],
  questions: [
    { id: "Q1", member: "m2", kind: "question", text: "초성 검색도 넣을까요?", state: "answered", answer: "나중에", at: 0 },
    { id: "Q2", member: "m2", kind: "permission", text: "명령", detail: "git push", state: "answered", answer: "거절", at: 0 },
    { id: "Q3", member: "m3", kind: "question", text: "운영 서버에서도 잴까요?", state: "gone", unanswered: true, at: 0 },
    { id: "Q4", member: "m2", kind: "permission", text: "명령", detail: "npm publish", state: "gone", unanswered: true, at: 0 },
  ],
  checks: [{ id: "C1", command: "npm test", by: "harbor", startedAt: 0, code: 1 }],
  result: { text: "검색이 40배 빨라졌다.", files: [], at: at("16:00") },
  usage: [],
  seq: 0,
  rev: 1,
  seen: 0,
};
const log: TeamEvent[] = (
  [
    { at: at("09:01", "2026-12-21"), kind: "state", who: "harbor", what: "started" },
    { at: at("09:10", "2026-12-21"), kind: "note", who: "m1", what: "plan", text: "먼저 왜 느린지 재고 색인을 만든다" },
    { at: at("10:00"), kind: "gather", who: "m1", ref: "G1", what: "over" },
    { at: at("10:05"), kind: "opinion", who: "m2", ref: "O1", what: "offered", text: "역색인을 쓰자" },
    { at: at("10:06"), kind: "say", who: "m3", to: "m2", text: "메모리를 재 봤어?" },
    { at: at("10:20"), kind: "opinion", who: "m1", ref: "O1", what: "kept", text: "역색인을 쓰자", why: "가장 빠르고 메모리는 남는다" },
    { at: at("10:40"), kind: "note", who: "m2", what: "trial", text: "n-gram 색인을 써 봄", why: "3배 빠르지만 디스크를 9배 쓴다" },
    { at: at("10:41"), kind: "note", who: "m1", what: "check", text: "검사 명령: npm test" },
    { at: at("11:00"), kind: "user", who: "user", to: "all", text: "한글 띄어쓰기도 봐 줘" },
    { at: at("11:30"), kind: "question", who: "user", ref: "Q1", what: "answered" },
    { at: at("11:31"), kind: "question", who: "user", ref: "Q2", what: "answered" },
    { at: at("12:00"), kind: "task", who: "m2", ref: "T1", what: "done" },
    { at: at("12:30"), kind: "task", who: "m1", ref: "T2", what: "dropped", text: "캐시 붙이기" },
    { at: at("13:00"), kind: "check", who: "harbor", ref: "C1", what: "failed" },
    { at: at("15:00"), kind: "verdict", who: "m3", what: "back", text: "빈 검색어에서 멈춘다" },
    { at: at("16:00"), kind: "question", who: "m3", ref: "Q3", what: "unanswered", text: "운영 서버에서도 잴까요?" },
    { at: at("16:00"), kind: "question", who: "m2", ref: "Q4", what: "unanswered", text: "명령", why: "npm publish" },
    { at: at("16:00"), kind: "state", who: "harbor", what: "done" },
  ] satisfies Omit<TeamEvent, "seq">[]
).map((event, index) => ({ seq: index + 1, ...event }));
/** Pages of two entries, as a team that has worked for days gives them. */
const book = {
  get: (id: string) => {
    if (id !== "t1") throw Object.assign(new Error("팀을 찾을 수 없습니다."), { status: 404 });
    return team;
  },
  log: (_id: string, { before = Infinity, kinds }: { before?: number; kinds?: string[] }) => {
    const all = log.filter((event) => event.seq < before && (!kinds || kinds.includes(event.kind)));
    return { log: all.slice(-2), more: all.length > 2 };
  },
};
function collect(
  date: string,
  chat: Partial<JournalConversation> = {},
  tasks: DayLog["between"] = () => [],
  read = (id: string, cursor: string | undefined, to: number) => readTeamChat(book, id, cursor, to),
  until = "23:50",
) {
  return collectDay(
    {
      tasks: (from, to) => tasks(date, from, to),
      recorded: () => true,
      conversations: async () => ({
        found: [{ hostId: "local", provider: "claude", sessionId: teamChatId("t1"), title: "팀 · 검색을 빠르게", cwd: "/work/shop", ...chat }],
        missed: 0,
      }),
      read: async (one, cursor, _activity, to) => read(teamOfChat(one.sessionId)!, cursor, to),
      project: () => ({ id: "p1", name: "가게" }),
      hostName: () => "이 컴퓨터",
      goal: () => [],
      notes: () => [],
      picture: async () => undefined,
    },
    date,
    at("00:00", date),
    at(until, date),
    { before: () => [] },
    AbortSignal.timeout(5000),
  );
}

test("a day of a team is told by its decisions, its results and the user's words", async () => {
  const [text] = materialTexts(await collect("2026-12-22"));
  assert.deepEqual(text.split("\n").slice(3), [
    "## S1 · 이 컴퓨터 · 팀 · 검색을 빠르게",
    "AI: 모여서 생각한 것: 왜 느린가? 결론: 글자마다 두 번 찾는다",
    "AI: 채택한 의견 (마루): 역색인을 쓰자. 정한 이유 (가온): 가장 빠르고 메모리는 남는다. 반대한 말: 다솔: 메모리를 두 배 쓴다",
    "AI: 해 본 것 (마루): n-gram 색인을 써 봄. 3배 빠르지만 디스크를 9배 쓴다",
    "[11:00] 사용자: 한글 띄어쓰기도 봐 줘",
    "[11:30] 사용자: “초성 검색도 넣을까요?”라는 물음에: 나중에",
    "AI: 끝난 일 (마루): 색인 만들기. 결과: 찾는 데 8 ms 걸린다 (bench.md)",
    "AI: 하지 않기로 한 일 (가온): 캐시 붙이기. 이유: 색인으로 충분하다",
    "AI: 검사 실패: npm test",
    "AI: 결과를 검토한 말 (다솔, 반박하는 이): 다시 하도록 돌려보냄. 빈 검색어에서 멈춘다",
    "AI: 답을 받지 않고 끝난 물음 (다솔): 운영 서버에서도 잴까요?",
    "AI: 허락을 받지 않아 실행하지 않은 명령 (마루): npm publish",
    "AI: 팀의 결과: 검색이 40배 빨라졌다.",
  ]);
  // The day it began has the goal, and none of what came later.
  const [first] = materialTexts(await collect("2026-12-21"));
  assert.deepEqual(first.split("\n").slice(4), [
    "[09:00] 사용자: 검색이 너무 느려. 빠르게 해 줘. 바꿀 수 없는 조건: 외부 서비스는 쓰지 않는다",
    "AI: 계획 (가온): 먼저 왜 느린지 재고 색인을 만든다",
  ]);
  assert.equal((await collect("2026-12-23")).chats.length, 0);
});

test("a day on which a team only worked shows when, on what and what it waits for", async () => {
  const now = at("21:00");
  const live: Team = {
    ...team,
    status: "working",
    line: "느린 까닭은 찾았고 색인을 만들고 있다",
    result: undefined,
    tasks: [
      { ...team.tasks[0], state: "doing", result: undefined },
      { ...team.tasks[1], state: "open" },
    ],
    questions: [{ id: "Q3", member: "m3", kind: "question", text: "운영 서버에서도 잴까요?", state: "open", at: 0 }],
    members: team.members.map((one) => (one.id === "m2" ? { ...one, turn: "u9", turnStartedAt: at("20:30") } : one)),
  };
  const turns: TeamEvent[] = [
    // Over midnight: only its part of this day.
    { seq: 1, at: at("00:40"), kind: "turn", who: "m2", what: "over", turn: "u1", ms: 2 * 3600_000 },
    { seq: 2, at: at("09:00"), kind: "turn", who: "m2", what: "over", turn: "u2", ms: 3600_000, text: "아직 만드는 중" },
    { seq: 3, at: at("09:30"), kind: "turn", who: "m3", what: "cut", turn: "u3", ms: 3600_000 },
    { seq: 4, at: at("10:00"), kind: "question", who: "m3", what: "asked", ref: "Q3", text: "운영 서버에서도 잴까요?" },
  ];
  const day = new DayLog(undefined, {
    terminals: () => [], lastOutput: () => undefined, requests: () => [], hostName: () => "", project: () => undefined, read: async () => [], clock: () => now,
  });
  day.record({
    teamId: "t1", title: team.title, taskId: "T0", ask: "느린 까닭 찾기", result: "글자마다 두 번 찾는다", outcome: "done",
    hostId: "local", cwd: team.cwd, provider: "codex", files: ["src/index.ts", `/harbor/teams-files/${teamShort("t1")}/bench.md`],
    startedAt: at("08:10"), endedAt: at("08:20"),
  });
  const teams = { get: () => live, log: () => ({ log: turns, more: false }) };
  const page = async (until: string, writtenAt: number) => {
    const read = (id: string, cursor: string | undefined, to: number) =>
      readTeamChat(teams, id, cursor, to, writtenAt);
    return materialTexts(
      await collect("2026-12-22", {}, (...args) => day.between(...args), read, until),
    )[0];
  };
  // The page's end is set before the team is read.
  const text = await page("21:00", now + 5000);
  // 00:00~00:40, 08:00~09:30 and the turn that still runs.
  assert.match(text, /AI가 일한 시간 2시간 40분/);
  assert.deepEqual(text.split("\n").slice(3), [
    "## S1 · 이 컴퓨터 · 팀 · 검색을 빠르게",
    "AI: 사용자의 답을 기다리는 물음 (다솔): 운영 서버에서도 잴까요?",
    "AI: 아직 일하는 중. 하고 있는 일: 색인 만들기 (마루). 기다리는 할 일: 1개. 지금까지: 느린 까닭은 찾았고 색인을 만들고 있다",
    // Its results stand in the talk; a second time they would only cost.
    "기록: 바뀐 파일: src/index.ts, bench.md",
  ]);
  // What it is at days later does not belong to this page.
  assert.doesNotMatch(await page("23:50", at("09:00", "2026-12-25")), /아직 일하는 중/);
});

test("a deleted team is told by the day's record: the user's goal, its result and what its AIs did for it", async () => {
  let now = at("20:00", "2026-12-21");
  const day = new DayLog(undefined, {
    terminals: () => [],
    lastOutput: () => undefined,
    requests: () => [],
    hostName: () => "연구 서버",
    project: () => ({ id: "p1", name: "가게" }),
    read: async () => [],
    clock: () => now,
  });
  const entry = { title: "검색을 빠르게", hostId: "s1", cwd: "/work/shop", provider: "codex" as const, outcome: "done" as const, files: ["src/index.ts"] };
  const goal = { text: "검색이 너무 느려. 빠르게 해 줘", at: at("10:50", "2026-12-21") };
  day.record({ ...entry, teamId: "gone", taskId: "T1", ask: "느린 까닭 찾기", result: "두 번 찾는다", startedAt: at("11:00", "2026-12-21"), endedAt: at("12:00", "2026-12-21") }, [], goal);
  now = at("20:00");
  day.record({ ...entry, teamId: "gone", taskId: "T2", ask: "색인 만들기", result: "8 ms", startedAt: at("11:00"), endedAt: at("12:00") }, [], goal);
  day.record({ ...entry, teamId: "gone", taskId: "team", ask: goal.text, result: "40배 빨라졌다", startedAt: goal.at, endedAt: at("12:10") });
  const told = async (date: string) => {
    const material = await collect(date, { hostId: "s1" }, (...args) => day.between(...args));
    assert.equal(material.missed, undefined);
    const chat = material.chats.find(({ place }) => place.sessionId === "team:gone")!;
    return { ...chat, spans: material.projects[0].spans };
  };
  const first = await told("2026-12-21");
  assert.deepEqual([first.label, first.turns, first.record], [
    "이 컴퓨터 · 팀 · 검색을 빠르게",
    [{ at: goal.at, ask: goal.text, answer: "" }],
    ["팀이 나눠 한 일 (끝남): 느린 까닭 찾기. 두 번 찾는다", "바뀐 파일: src/index.ts"],
  ]);
  // The goal is told on the day it was set.
  const second = await told("2026-12-22");
  assert.deepEqual([second.turns, second.record, second.spans], [
    [],
    ["AI가 적은 결과 (끝남): 검색을 빠르게. 40배 빨라졌다", "팀이 나눠 한 일 (끝남): 색인 만들기. 8 ms", "바뀐 파일: src/index.ts"],
    [[at("11:00"), at("12:00")]],
  ]);
});
