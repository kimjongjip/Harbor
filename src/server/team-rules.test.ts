import assert from "node:assert/strict";
import test from "node:test";
import type { AgentProvider } from "../shared/agent-provider.js";
import {
  TEAM_MEMBERS_MAX,
  defaultTeamLimits,
  type Team,
  type TeamEvent,
  type TeamGathering,
  type TeamMember,
  type TeamOpinion,
  type TeamTask,
  type TeamTurn,
} from "../shared/team.js";
import type { LimitReading, LimitWindow } from "./team-ports.js";
import * as rules from "./team-rules.js";
import { freshMember, freshOwn, type Mail, type Own, type OwnGathering, type OwnMember } from "./team-store.js";
import { CONVERSATION_GONE } from "./team-stream.js";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const NOW = new Date(2026, 11, 25, 9, 0).getTime();

const member = (id: string, name: string, more: Partial<TeamMember> = {}): TeamMember => ({
  id,
  name,
  role: id === "m1" ? "leader" : "maker",
  job: "만들기",
  duty: "",
  provider: "claude",
  animal: "cat",
  outfit: 0,
  place: id === "m1" ? "shared" : "own",
  cwd: `/copies/${id}`,
  state: "asleep",
  turns: 1,
  workedMs: 0,
  tokens: { input: 0, cached: 0, output: 0 },
  joinedAt: NOW,
  addedBy: "user",
  ...more,
});
const task = (id: string, more: Partial<TeamTask> = {}): TeamTask => ({ id, title: `일 ${id}`, detail: "", state: "open", after: [], by: "m1", createdAt: NOW, ...more });
const opinion = (id: string, more: Partial<TeamOpinion> = {}): TeamOpinion => ({ id, text: "표를 쓰자", by: "m2", at: NOW, state: "open", stances: [], ...more });
const gathering = (more: Partial<TeamGathering> = {}): TeamGathering => ({ id: "G1", topic: "왜?", by: "m1", members: ["m2", "m3"], stage: "first", ready: [], at: NOW, ...more });
const teamOf = (more: Partial<Team> = {}): Team => ({
  id: "team-one-1",
  title: "작은 팀",
  goal: "해 보자",
  hostId: "local",
  cwd: "/work/project",
  access: "full",
  copies: true,
  status: "working",
  phase: "work",
  limits: defaultTeamLimits(),
  createdAt: NOW - HOUR,
  updatedAt: NOW,
  members: [member("m1", "가온"), member("m2", "나래"), member("m3", "다솔")],
  tasks: [],
  opinions: [],
  gatherings: [],
  questions: [],
  checks: [],
  usage: [],
  seq: 0,
  rev: 0,
  seen: 0,
  ...more,
});
/** Everybody has worked before and knows its part. */
const ownOf = (team: Team, more: Partial<Own> = {}, members: Record<string, Partial<OwnMember>> = {}): Own => ({
  ...freshOwn(),
  members: Object.fromEntries(team.members.map(({ id }) => [id, { ...freshMember(), begun: true, ...members[id] }])),
  ...more,
});
let mails = 0;
const mail = (more: Partial<Mail> = {}): Mail => ({ id: `mail-${++mails}`, from: "m3", kind: "say", text: "안녕", at: NOW, ...more });
const nowMail = (more: Partial<Mail> = {}) => mail({ wake: "now", push: true, ...more });
/** Why this member is called now, if it is. */
const why = (id: string, set: { team?: Partial<Team>; own?: Partial<Own>; mine?: Partial<OwnMember>; me?: Partial<TeamMember>; now?: number } = {}) => {
  const team = teamOf(set.team);
  Object.assign(team.members.find((m) => m.id === id)!, set.me);
  return rules.callFor(team, ownOf(team, set.own, { [id]: set.mine || {} }), team.members.find((m) => m.id === id)!, set.now ?? NOW)?.reason;
};

test("texts are cut without breaking a letter", () => {
  assert.equal(rules.cut("  가나다  ", 3), "가나다");
  assert.equal(rules.cut("가나다라", 3), "가나…");
  assert.equal(rules.cut("ab😀cd", 4), "ab…", "half a character is none");
  assert.equal(rules.oneLine("하나\n\n 둘\t셋", 20), "하나 둘 셋");
  assert.equal(rules.flat(["가", undefined, false, "", "나"], "; "), "가; 나");
});

test("members and tasks by what an AI writes", () => {
  const team = teamOf({ members: [member("m1", "가온"), member("m2", "나래", { state: "left" }), member("m3", "Dana"), member("m4", "나래")] });
  for (const [text, id] of [["나래", "m4"], ["@나래", "m4"], ["나래 (maker)", "m4"], ["dana", "m3"], ["m3", "m3"], ["m2", "m2"], ["leader", "m1"], ["리더", "m1"], ["없음", undefined]] as const)
    assert.equal(rules.memberNamed(team, text)?.id, id, text);
  assert.deepEqual(["T3", "t3", "3", "#3", "T03", "T3 (색인)", "셋", "O3"].map(rules.taskId), ["T3", "T3", "T3", "T3", "T3", "T3", undefined, undefined]);
  assert.deepEqual(["user", "harbor", "all", "m3", "m9"].map((id) => rules.shownName(team, id)), ["사용자", "Harbor", "모두", "Dana", "m9"]);
});

test("mail starts a turn at once, a little later, or not at all", () => {
  const { calledAt, BUNDLE_MS, BUNDLE_MAX_MS } = rules;
  assert.equal(calledAt([]), undefined);
  assert.equal(calledAt([mail(), mail({ push: true })]), undefined);
  assert.equal(calledAt([mail({ wake: "soon", at: NOW }), nowMail({ at: NOW + 5 })]), NOW + 5);
  assert.equal(calledAt([mail({ wake: "soon", at: NOW })]), NOW + BUNDLE_MS);
  // Each new piece makes it wait again, but not for ever.
  const each = Array.from({ length: 10 }, (_, i) => mail({ wake: "soon", at: NOW + i * 15 * SECOND }));
  assert.equal(calledAt(each.slice(0, 3)), NOW + 30 * SECOND + BUNDLE_MS);
  assert.equal(calledAt(each), NOW + BUNDLE_MAX_MS);
  const { userToOne, said, leaderToAll, memberToAll, news, report } = rules.hears as Record<string, { wake?: string; push?: boolean }>;
  assert.deepEqual([userToOne, said, leaderToAll, memberToAll, news, report], [{ wake: "now", push: true }, { push: true }, { push: true }, {}, {}, { wake: "soon" }]);
});

test("the news of a prompt: the user whole, what waits first, the rest short", () => {
  const team = teamOf();
  const me = team.members[1];
  const pack = (mails: Mail[]) => rules.packNews(team, me, mails);
  assert.deepEqual(pack([]), { news: [], more: 0 });
  const few = pack([mail({ seq: 4, from: "m1", to: "m2" }), mail({ seq: 5, to: "all", question: true, ref: "T1", what: "x" })]);
  assert.deepEqual(few, {
    news: [
      { seq: 4, from: "가온", kind: "say", text: "안녕", at: NOW },
      { seq: 5, from: "다솔", to: "모두", kind: "say", what: "x", ref: "T1", text: "안녕", at: NOW, question: true },
    ],
    more: 0,
  });

  const long = "가나다라 ".repeat(2000).trim();
  const user = pack([mail({ from: "user", kind: "user", text: long })]);
  assert.equal(user.news.map((n) => n.text).join(""), long);
  assert.ok(user.news.every((n) => n.text.length <= 2900), "a prompt line holds each piece");

  // Sixty of them: the question from the beginning, then the newest.
  const flood = Array.from({ length: 60 }, (_, i) => mail({ seq: i, text: `${i} ${"말 ".repeat(400)}`, ...(i === 2 ? { question: true, wake: "now" } : {}) }));
  const { news, more } = pack(flood);
  assert.deepEqual([news.length, more], [rules.NEWS_ENTRIES, 30]);
  assert.deepEqual(news.map((n) => n.seq), [2, ...Array.from({ length: 29 }, (_, i) => 31 + i)], "in the order they came");
  assert.ok(news.reduce((sum, n) => sum + n.text.length, 0) <= rules.NEWS_SIZE);
  assert.ok(news[0].text.length > 700 && news.at(-1)!.text.length > 700, "what matters most is whole");
  assert.ok(news[1].text.length <= 160 && news[1].text.endsWith("…"));
});

test("whom to call and why", () => {
  const doing = { team: { tasks: [task("T1", { state: "doing", owner: "m2" })] }, me: { task: "T1" } } satisfies Parameters<typeof why>[1];
  const cases: [string, string | undefined, Parameters<typeof why>[1]?, string?][] = [
    ["nothing to do", undefined],
    ["a message that can wait", undefined, { mine: { mail: [mail({ push: true })] } }],
    ["a question", "mail", { mine: { mail: [nowMail({ question: true })] } }],
    ["works already", undefined, { mine: { mail: [nowMail()] }, me: { turn: "t" } }],
    ["left", undefined, { mine: { mail: [nowMail()] }, me: { state: "left" } }],
    ["failed", undefined, { mine: { mail: [nowMail()] }, me: { state: "failed" } }],
    ["pauses after a failure", undefined, { mine: { mail: [nowMail()], retryAt: NOW + 1 } }],
    ["the pause is over", "mail", { mine: { mail: [nowMail()], retryAt: NOW } }],
    ["a new task", "task", doing],
    ["its task is not over", "again", { ...doing, mine: { told: "T1" } }],
    ["a question comes before a new task", "mail", { ...doing, mine: { mail: [nowMail({ question: true })] } }],
    ["an answer comes with the new task", "task", { ...doing, mine: { mail: [nowMail()] } }],
    ["its work is being put together", undefined, { team: { tasks: [task("T1", { state: "merging", owner: "m2" })] }, me: { task: "T1" }, mine: { told: "T1", mail: [nowMail()] } }],
    ["waits for an answer", undefined, { ...doing, mine: { told: "T1" }, own: { asks: [{ seq: 1, from: "m2", to: "m3", tries: 0 }] } }],
    ["waits for the user", undefined, { ...doing, mine: { told: "T1" }, team: { ...doing.team, questions: [{ id: "Q1", member: "m2", kind: "question", text: "?", task: "T1", state: "open", at: NOW }] } }],
    ["the user was asked about earlier work", "again", { ...doing, mine: { told: "T1" }, team: { ...doing.team, questions: [{ id: "Q1", member: "m2", kind: "question", text: "?", task: "T9", state: "open", at: NOW }] } }],
    ["waits for the time", undefined, { ...doing, mine: { told: "T1" }, me: { task: "T1", wakeAt: NOW + 1 } }],
    ["the time has come", "time", { ...doing, mine: { told: "T1" }, me: { task: "T1", wakeAt: NOW } }],
    ["was cut off", "cut", { mine: { cut: true } }],
    ["cut off with a new question", "cut", { mine: { cut: true, mail: [nowMail({ question: true })] } }],
    ["stopped by the user", undefined, { ...doing, mine: { cut: true, halted: true } }],
    ["stopped, then spoken to", "cut", { ...doing, mine: { cut: true, halted: true, mail: [nowMail()] } }],
    ["never did anything, nothing to do", undefined, { mine: { begun: false } }],
    ["never did anything, a task", "first", { ...doing, mine: { begun: false } }],
    ["never did anything, a question", "first", { mine: { begun: false, mail: [nowMail({ question: true })] } }],
    ["a new conversation, nothing to do", undefined, { mine: { begun: false, retell: true } }],
    ["a new conversation, its task goes on", "again", { ...doing, mine: { begun: false, retell: true, told: "T1" } }],
  ];
  for (const [name, reason, set] of cases) assert.equal(why("m2", set), reason, name);

  const soon = [mail({ wake: "soon", at: NOW - 30 * SECOND })];
  assert.equal(why("m1", { mine: { begun: false } }), "first", "the leader begins by itself");
  assert.equal(why("m1", { mine: { mail: soon } }), "lead");
  assert.equal(why("m1", { mine: { mail: soon }, now: NOW - 15 * SECOND }), undefined, "more may come");
  assert.equal(why("m1", { mine: { mail: [...soon, nowMail({ question: true })] } }), "mail");
  assert.equal(why("m1", { mine: { mail: [nowMail({ from: "user", kind: "user" })] } }), "lead");

  // A gathering, the critic's part, the end time.
  const round = { team: { gatherings: [gathering({ ready: ["m3"] })] }, own: { gathering: { id: "G1", since: 0, told: {}, turns: {}, views: [], answers: [] } } };
  assert.deepEqual(["m1", "m2", "m3"].map((id) => why(id, round)), [undefined, "gather", undefined]);
  assert.equal(why("m2", { ...round, own: { gathering: { ...round.own.gathering, turns: { m2: rules.VIEW_TURNS } } } }), undefined);
  const decide = { ...round, team: { gatherings: [gathering({ stage: "decide" })] } };
  assert.deepEqual(["m1", "m2", "m3"].map((id) => why(id, decide)), ["gather", undefined, undefined]);
  const finish = { step: "review", text: "", files: [], at: NOW, critic: "m3", tries: 0, silent: [] } as const;
  assert.deepEqual(["m1", "m2", "m3"].map((id) => why(id, { own: { finish: { ...finish, files: [], silent: [] } } })), [undefined, undefined, "review"]);

  const late = (spent: number, calls = 0) => ({ late: { spent, by: "clock" as const, calls } });
  assert.equal(why("m1", { own: late(0) }), "late");
  const busy = [member("m1", "가온"), member("m2", "나래", { turn: "t" })];
  assert.equal(why("m1", { own: late(0), team: { members: busy } }), undefined, "the others hand in first");
  assert.equal(why("m1", { own: late(rules.LATE_CALL_MS), team: { members: busy } }), "late");
  assert.equal(why("m1", { own: late(0, 1), team: { members: busy } }), "late", "the second time without waiting");
  assert.equal(why("m1", { own: late(0, rules.LATE_CALLS) }), undefined);
});

test("the user's word goes first, then the leader, then who waits longest", () => {
  const team = teamOf({ members: [1, 2, 3, 4, 5].map((n) => member(`m${n}`, `이름${n}`)) });
  const own = ownOf(team, {}, {
    m1: { mail: [nowMail({ at: NOW - 1 })] },
    m2: { mail: [nowMail({ at: NOW - 5 * SECOND })] },
    m3: { mail: [nowMail({ at: NOW - 9 * SECOND })] },
    m4: { mail: [nowMail({ at: NOW, from: "user", kind: "user" })] },
  });
  const calls = team.members.flatMap((m) => rules.callFor(team, own, m, NOW) || []);
  assert.deepEqual(rules.inOrder(calls).map((c) => c.member), ["m4", "m1", "m3", "m2"]);
});

test("who gets which task", () => {
  const members = [
    member("m1", "가온"),
    member("m2", "나래"),
    member("m3", "다솔", { role: "researcher", place: "shared" }),
    member("m4", "라온", { role: "critic", place: "shared" }),
    member("m5", "마루"),
  ];
  const give = (tasks: TeamTask[], more: Partial<Team> = {}, own: Partial<Own> = {}, mine: Record<string, Partial<OwnMember>> = {}) => {
    const team = teamOf({ members: structuredClone(members), tasks, ...more });
    return rules.assignments(team, ownOf(team, own, mine), NOW).map(({ task: t, member: m }) => `${t.id} ${m.id}`);
  };
  assert.deepEqual(give([task("T1"), task("T2"), task("T3"), task("T4")]), ["T1 m2", "T2 m5"], "work without a role needs an own copy");
  assert.deepEqual(give([task("T1", { role: "researcher" }), task("T2", { role: "critic" })]), ["T1 m3", "T2 m4"]);
  assert.deepEqual(give([task("T1", { role: "writer" })]), ["T1 m2"], "nobody has the role: somebody does it");
  assert.deepEqual(give([task("T1", { owner: "m1" }), task("T2", { owner: "m5" })]), ["T1 m1", "T2 m5"]);
  assert.deepEqual(give([task("T1", { owner: "m2" }), task("T2", { owner: "m2" })]), ["T1 m2"], "one at a time");
  // Order: what waits for others, what waits for something dropped.
  assert.deepEqual(give([task("T1", { after: ["T2"] }), task("T2", { after: ["T3"] }), task("T3", { state: "dropped" })]), ["T2 m2"]);
  assert.deepEqual(give([task("T1", { after: ["T2"] }), task("T2", { state: "done", owner: "m5" })]), ["T1 m5"], "rather the one that knows it");
  assert.deepEqual(give([task("T1"), task("T2", { state: "done", owner: "m2" })]), ["T1 m5"], "rather the one that did less");
  // Not to one that is busy, stopped, locked or pausing.
  assert.deepEqual(give([task("T1")], {}, {}, { m2: { halted: true }, m5: { locked: true } }), []);
  assert.deepEqual(give([task("T1")], {}, {}, { m2: { retryAt: NOW + 1 }, m5: { retryAt: NOW } }), ["T1 m5"]);
  assert.deepEqual(give([task("T1")], { members: members.map((m) => ({ ...m, task: "T0" })) }), []);
  assert.deepEqual(give([task("T1")], { members: members.map((m) => ({ ...m, turn: "t" })) }), []);
  assert.deepEqual(give([task("T1")], {}, { late: { spent: 0, by: "user", calls: 0 } }), []);
  // The leader works only when the user wants nobody else.
  const [leader] = members;
  assert.deepEqual(give([task("T1")], { members: [leader] }), []);
  assert.deepEqual(give([task("T1")], { members: [leader], limits: { ...defaultTeamLimits(), members: 1 } }), ["T1 m1"]);
  // Without copies everybody works in the folder.
  assert.deepEqual(give([task("T1"), task("T2"), task("T3")], { members: members.map((m) => ({ ...m, place: "project" })) }), ["T1 m2", "T2 m3", "T3 m5"]);
});

test("tasks that wait for each other", () => {
  assert.equal(rules.circleIn([task("T1"), task("T2", { after: ["T1", "T9"] }), task("T3", { after: ["T1", "T2"] })]), undefined);
  assert.deepEqual(rules.circleIn([task("T1", { after: ["T3"] }), task("T2", { after: ["T1"] }), task("T3", { after: ["T2"] })]), ["T1", "T3", "T2", "T1"]);
  assert.deepEqual(rules.circleIn([task("T1", { after: ["T1"] })]), ["T1", "T1"]);
  // Every task after all earlier ones: must not walk each way there is.
  const many = Array.from({ length: 300 }, (_, i) => task(`T${i}`, { after: Array.from({ length: i }, (_, j) => `T${j}`) }));
  assert.equal(rules.circleIn(many), undefined);
});

test("an opinion is disputed as long as somebody is against it", () => {
  const stances = (...said: string[]) => said.map((text) => ({ member: text.split(" ")[0], stance: text.split(" ")[1] as "for" }));
  const state = (...said: string[]) => rules.opinionState("m2", stances(...said));
  assert.equal(state(), "open");
  assert.equal(state("m3 for"), "open");
  assert.equal(state("m3 against", "m4 for"), "disputed", "a vote for it does not end the dispute");
  assert.equal(state("m3 against", "m3 changed"), "open");
  assert.equal(state("m3 against", "m4 against", "m3 changed"), "disputed");
  assert.equal(state("m3 for", "m3 changed"), "disputed");
  assert.equal(state("m2 changed"), "disputed", "the one who offered it does not want it any more");
  assert.equal(state("m3 changed"), "open", "nothing was said that could change");
  assert.deepEqual(rules.against("m2", stances("m3 against", "m4 against", "m4 for")), ["m3"]);
});

test("a round of a gathering ends", () => {
  const over = (g: Partial<TeamGathering>, own: Partial<OwnGathering>, awake: number, members?: TeamMember[]) =>
    rules.roundIsOver(teamOf(members ? { members } : {}), gathering(g), { id: "G1", since: 0, told: {}, turns: {}, views: [], answers: [], ...own }, awake);
  assert.equal(over({}, {}, 0), false);
  assert.equal(over({ ready: ["m2"] }, {}, 0), false);
  assert.equal(over({ ready: ["m2", "m3"] }, {}, 0), true);
  assert.equal(over({ ready: ["m2"] }, { turns: { m3: rules.VIEW_TURNS } }, 0), true, "it ended two turns without a word");
  const told = { told: { m2: MINUTE, m3: 0 } };
  assert.equal(over({ ready: ["m2"] }, told, rules.VIEW_MS), true);
  assert.equal(over({ ready: ["m3"] }, told, rules.VIEW_MS), false, "it was told a minute later");
  assert.equal(over({ ready: ["m2"] }, {}, rules.VIEW_MS), false, "it could not be told yet");
  assert.equal(over({ ready: ["m2"] }, {}, rules.VIEW_UNTOLD_MS), true);
  assert.equal(over({ ready: ["m2"] }, {}, 0, [member("m2", "나래"), member("m3", "다솔", { state: "left" })]), true);
});

test("whether a turn may start with what is left", () => {
  const reset = NOW + 3 * HOUR;
  const window = (left: number, more: Partial<LimitWindow> = {}): LimitWindow => ({ kind: "week", left, resetsAt: reset, ...more });
  const reading = (windows: LimitWindow[], more: Partial<LimitReading> = {}): LimitReading => ({ provider: "claude", hostId: "local", at: NOW, state: "open", windows, ...more });
  const gate = (r: LimitReading | undefined, keep = 20, rest?: { until: number; exact: boolean }) => rules.gate(r, keep, rest, NOW);
  const old = NOW - 20 * MINUTE;

  assert.deepEqual(gate(undefined), { go: true, blind: true });
  assert.deepEqual(gate(reading([], { state: "unknown" })), { go: true, blind: true });
  assert.deepEqual(gate(reading([window(80)])), { go: true, blind: false });
  assert.deepEqual(gate(reading([window(80)], { at: old })), { go: true, blind: true });
  assert.deepEqual(gate(reading([window(24)])), { go: true, single: true }, "near the limit one after another");
  const kept = (left: number) => ({ kept: { left, keep: 20 } });
  assert.deepEqual(gate(reading([window(20)])), { go: false, until: reset, exact: true, window: "week", ...kept(20) });
  assert.deepEqual(gate(reading([window(20)]), 19), { go: true, single: true }, "the user allows more");
  // Every window counts, and the latest end.
  const both = [window(5, { kind: "session", resetsAt: NOW + HOUR }), window(10)];
  assert.deepEqual(gate(reading(both)), { go: false, until: reset, exact: true, window: "week", ...kept(10) });
  assert.deepEqual(gate(reading([both[0], window(90)])), { go: false, until: NOW + HOUR, exact: true, window: "session", ...kept(5) });
  // A value from before the reset says nothing after it. One before it still counts, however old.
  assert.deepEqual(gate(reading([window(3, { resetsAt: NOW - 1 })])), { go: true, blind: true });
  assert.deepEqual(gate(reading([window(3)], { at: old })), { go: false, until: reset, exact: true, window: "week", ...kept(3) });
  // Nobody knows when it ends: look again later.
  const endless = { kind: "week", left: 3 } as const;
  assert.deepEqual(gate(reading([endless])), { go: false, until: NOW + rules.UNKNOWN_REST_MS, exact: false, window: "week", ...kept(3) });
  assert.deepEqual(gate(reading([endless], { at: old })), { go: true, single: true }, "by now it may be over");
  assert.equal(gate(reading([], { state: "reached" })).go, false);
  // Used up, and not only down to what the user keeps.
  assert.equal(gate(reading([window(0)])).kept, undefined);
  assert.equal(gate(reading([window(4)], { state: "reached" })).kept, undefined);
  // The service refused a turn: that counts more than any number.
  assert.deepEqual(gate(reading([window(80)]), 20, { until: NOW + 5, exact: true }), { go: false, until: NOW + 5, exact: true });
  assert.equal(gate(reading([window(80)]), 20, { until: NOW, exact: true }).go, true);

  assert.equal(rules.restWhy("claude", { go: false, until: reset, exact: true, window: "week" }, NOW), "Claude 7일 한도에 닿을 만큼 썼습니다. 12:00에 이어서 합니다.");
  assert.equal(rules.restWhy("codex", { go: false, until: NOW + 24 * HOUR, exact: true, window: "session" }, NOW), "Codex 5시간 한도에 닿을 만큼 썼습니다. 12월 26일 09:00에 이어서 합니다.");
  assert.equal(rules.restWhy("codex", { go: false, until: NOW, exact: false }, NOW), "Codex 한도에 닿을 만큼 썼습니다. 풀리면 이어서 합니다.");
  assert.equal(
    rules.restWhy("claude", { go: false, until: reset, exact: true, window: "week", ...kept(19) }, NOW),
    "Claude 7일 한도가 19% 남아 쉽니다(남길 사용량 20%). 12:00에 이어서 합니다.",
  );
  assert.equal(rules.tightest(reading([window(50), window(30), window(1, { resetsAt: NOW - 1 })]), NOW)?.left, 30);
  assert.equal(rules.tightest(reading([]), NOW), undefined);
});

test("new members: names, figures, companies, places", () => {
  const names: { name: string }[] = [];
  for (let i = 0; i < 60; i++) names.push({ name: rules.newName(names, "seed") });
  assert.equal(new Set(names.map((m) => m.name)).size, 60);
  assert.notEqual(rules.newName([], "team-a"), rules.newName([], "team-b"));

  const figures: { animal: string; outfit: number }[] = [];
  for (let i = 0; i < TEAM_MEMBERS_MAX; i++) figures.push(rules.newFigure(figures, "seed"));
  assert.equal(new Set(figures.slice(0, 7).map((f) => f.animal)).size, 7);
  assert.equal(figures[6].animal, "human");
  assert.equal(new Set(figures.map((f) => `${f.animal} ${f.outfit}`)).size, TEAM_MEMBERS_MAX);

  const next = (providers: AgentProvider[], available: AgentProvider[], role: "maker" | "critic" | "researcher" = "maker") =>
    rules.newProvider({ members: providers.map((provider, i) => member(`m${i + 1}`, `이름${i}`, { provider })) }, available, role);
  const both: AgentProvider[] = ["antigravity", "claude", "codex"];
  const team: AgentProvider[] = ["claude"];
  for (let i = 0; i < 5; i++) team.push(next(team, both)!);
  assert.deepEqual(team, ["claude", "codex", "claude", "codex", "claude", "codex"]);
  assert.equal(next(["codex", "claude", "claude"], both, "critic"), "claude", "another company than the leader's");
  assert.equal(next(["claude"], ["claude"]), "claude");
  assert.equal(next(["claude"], ["claude", "antigravity"]), "claude");
  assert.equal(next(["claude"], ["claude", "antigravity"], "critic"), "antigravity");
  assert.equal(next(["claude", "antigravity"], ["claude", "antigravity"], "researcher"), "claude", "but only one");
  assert.equal(next(["antigravity"], ["antigravity"]), "antigravity");
  assert.equal(next([], []), undefined);
  assert.deepEqual([both, ["antigravity", "codex"], ["antigravity"], []].map((x) => rules.leaderProvider(x as AgentProvider[])), ["claude", "codex", "antigravity", undefined]);
  assert.deepEqual(
    [["claude", "strong"], ["claude", "normal"], ["claude", "light"], ["codex", "strong"], ["codex", "normal"], ["codex", "light"], ["antigravity", "light"]].map(([p, s]) => rules.modelFor(p as "claude", s as "light")),
    [{}, { model: "sonnet" }, { model: "haiku" }, {}, { effort: "medium" }, { effort: "low" }, {}],
  );
  assert.deepEqual([rules.placeFor("maker", true, false), rules.placeFor("critic", true, false), rules.placeFor("leader", true, true), rules.placeFor("maker", false, false)], ["own", "shared", "own", "project"]);
});

test("why the team cannot be finished yet, and who judges it", () => {
  assert.equal(rules.notFinished(teamOf({ tasks: [task("T1", { state: "done" }), task("T2", { state: "dropped" }), task("T3", { state: "blocked" })], opinions: [opinion("O1")], gatherings: [gathering({ stage: "over" })] })), undefined);
  const text = rules.notFinished(
    teamOf({
      tasks: [task("T1", { state: "doing" }), task("T2", { state: "merging" }), ...Array.from({ length: 8 }, (_, i) => task(`T${i + 3}`))],
      opinions: [opinion("O1", { state: "disputed" })],
      gatherings: [gathering()],
    }),
  );
  assert.equal(
    text,
    "Not yet. T1, T2 still being worked on: wait for it, or `drop_task`; T3, T4, T5, T6, T7, T8 and 2 more not started: `drop_task` what is not needed; O1 disputed: `decide`; G1 is running.",
  );

  const critic = (id: string, provider: AgentProvider, more: Partial<TeamMember> = {}) => member(id, id, { role: "critic", provider, ...more });
  const team = teamOf({ members: [member("m1", "가온"), member("m2", "나래"), critic("m3", "claude"), critic("m4", "codex"), critic("m5", "codex", { state: "failed" })] });
  assert.equal(rules.criticFor(team, [])?.id, "m4", "another company");
  assert.equal(rules.criticFor(team, [], "m3")?.id, "m3", "the one that knows it");
  assert.equal(rules.criticFor(team, ["m4"])?.id, "m3");
  assert.equal(rules.criticFor(team, ["m3", "m4"]), undefined);
  assert.equal(rules.criticFor({ ...team, tasks: [task("T1", { state: "done", owner: "m4" })] }, [])?.id, "m3", "nobody judges its own work");
});

test("what is left when nobody works", () => {
  const still = (more: Partial<Team> = {}, own: Partial<Own> = {}, mine: Record<string, Partial<OwnMember>> = {}) => {
    const team = teamOf(more);
    return rules.standstill(team, ownOf(team, own, mine), NOW);
  };
  const question = { id: "Q1", member: "m2", kind: "question", text: "?", state: "open", at: NOW } as const;
  assert.equal(still(), "idle");
  assert.equal(still({ questions: [question] }), "waiting");
  assert.equal(still({ questions: [{ ...question, state: "gone" }] }), "idle");
  assert.equal(still({ tasks: [task("T1", { state: "merging" })] }), "busy");
  assert.equal(still({ gatherings: [gathering()] }), "busy");
  assert.equal(still({ checks: [{ id: "C1", command: "x", by: "m1", startedAt: NOW }] }), "busy");
  assert.equal(still({}, { late: { spent: 0, by: "user", calls: 0 } }), "busy");
  assert.equal(still({}, {}, { m1: { mail: [mail({ wake: "soon" })] } }), "busy", "it is called in a moment");
  assert.equal(still({}, {}, { m2: { retryAt: NOW + 1 } }), "busy");
  assert.equal(still({}, {}, { m2: { mail: [nowMail()], halted: true } }), "busy", "a word wakes the one the user stopped");
  assert.equal(still({}, {}, { m2: { mail: [mail({ wake: "soon" })], halted: true, retryAt: NOW + 1 } }), "idle", "nothing else does");
  assert.equal(still({ members: [member("m1", "가온"), member("m2", "나래", { wakeAt: NOW + HOUR })] }), "busy");
  const finish = { text: "", files: [], at: NOW, tries: 0, silent: [] };
  assert.deepEqual([still({}, { finish: { ...finish, step: "check" } }), still({ questions: [question] }, { finish: { ...finish, step: "ask" } })], ["busy", "waiting"]);

  const over = (late: Own["late"], more: Partial<Team> = {}) => rules.lateIsOver(teamOf(more), ownOf(teamOf(more), { late }));
  assert.equal(over(undefined), false);
  assert.equal(over({ spent: rules.LATE_END_MS - 1, by: "clock", calls: 1 }), false);
  assert.equal(over({ spent: rules.LATE_END_MS, by: "clock", calls: 1 }), true);
  assert.equal(over({ spent: 0, by: "clock", calls: rules.LATE_CALLS }), true);
  assert.equal(over({ spent: 0, by: "clock", calls: rules.LATE_CALLS }, { tasks: [task("T1", { state: "merging" })] }), false);
});

test("what kind of failure it is", () => {
  const error = (message: string, more: object = {}) => Object.assign(new Error(message), more);
  for (const one of [
    error("connect ECONNREFUSED 192.0.2.1:22", { code: "ECONNREFUSED" }),
    error("read ECONNRESET"),
    error("Timed out while waiting for handshake", { level: "client-timeout" }),
    error("서버와의 연결이 끊겼습니다."),
    error("서버가 제때 답하지 않았습니다."),
    error("exit", { exitCode: undefined }),
  ])
    assert.equal(rules.isOffline(one), true, one.message);
  for (const one of [error("fatal: not a git repository", { exitCode: 128 }), error("read ECONNRESET", { exitCode: 1 }), error("디스크가 가득 찼습니다"), "nothing", undefined, null])
    assert.equal(rules.isOffline(one), false);
  assert.equal(rules.isUnauthorized(error("no", { level: "client-authentication" })), true);
  assert.equal(rules.isUnauthorized(undefined), false);
  assert.deepEqual([rules.isGone(CONVERSATION_GONE), rules.isGone("다른 이유"), rules.isGone(undefined)], [true, false, false]);
});

test("which file a step changed", () => {
  assert.deepEqual(
    ["src/a.ts +3 −1", "src/a b.ts 지움", "a.ts +12", "a.ts −2", "a.ts", "안 지움.md 지움"].map(rules.editedFile),
    ["src/a.ts", "src/a b.ts", "a.ts", "a.ts", "a.ts", "안 지움.md"],
  );
  assert.deepEqual(["src/a.ts", "a.ts", "/etc/hosts", "C:/x/y.ts", "c:\\x", "…/a.ts", "~/a.ts", "\\\\server\\x"].map(rules.isInside), [true, true, false, false, false, false, false, false]);
});

test("the short form of a team", () => {
  const team = teamOf({
    status: "waiting",
    why: "답을 기다립니다.",
    line: `${"말 ".repeat(300)}`,
    tasks: [task("T1", { state: "done" }), task("T2"), task("T3", { state: "dropped" })],
    members: [member("m1", "가온", { state: "working" }), member("m2", "나래"), member("m3", "다솔", { state: "left" })],
    questions: [
      { id: "Q1", member: "m2", kind: "permission", text: "해도 될까요?", detail: "x".repeat(5000), options: ["네"], state: "open", at: NOW },
      { id: "Q2", member: "harbor", kind: "question", text: "?", state: "answered", at: NOW },
    ],
    seq: 30,
    seen: 12,
    result: { text: "아직 아니다", files: [], at: NOW },
  });
  const short = rules.summarize(team);
  assert.deepEqual([short.members, short.working, short.tasksDone, short.tasks, short.unseen, short.result], [2, 1, 1, 2, 18, undefined]);
  assert.deepEqual(short.crew.map((m) => [m.name, m.leader]), [["가온", true], ["나래", undefined]]);
  assert.deepEqual(short.asking.map((q) => [q.id, q.who, q.detail]), [["Q1", "나래", `${"x".repeat(800)}\n… (가운데 3000자 줄임) …\n${"x".repeat(1200)}`]]);
  assert.equal(short.line!.length <= 200, true);
  assert.equal(rules.summarize({ ...team, status: "done", endedAt: NOW }).result, "아직 아니다");
});

test("how a result begins", () => {
  const begin = (text: string, max = 60) => rules.opening(text, max);
  assert.equal(begin("## 결과\n\n검색이 **빨라졌습니다**.\n평균 78 ms입니다.\n\n- 하나\n- 둘"), "검색이 **빨라졌습니다**. 평균 78 ms입니다.");
  assert.equal(begin("알림은 쓰지 않습니다.\n1. 마지막으로 한 날\n2. 다음 날"), "알림은 쓰지 않습니다.");
  assert.equal(begin("첫 문장은 스무 글자가 조금 넘게 적습니다. 둘째 문장은 여기에 다 들어가지 못할 만큼 길게 적어 둡니다.", 40), "첫 문장은 스무 글자가 조금 넘게 적습니다.");
  assert.equal(begin("1.5배 빨라졌고 " + "가".repeat(100)).length, 60);
  assert.equal(begin("- 하나\n- 둘"), "- 하나 - 둘", "nothing but a list");
  assert.equal(begin(""), "");
});

test("what a member is told of its own past", () => {
  const team = teamOf({ tasks: [task("T1", { state: "done", owner: "m2", result: "표를 만들었다" }), task("T2", { state: "done", owner: "m3", result: "남의 일" })] });
  const turn = (id: string, who: string, text: string): TeamTurn => ({ id, member: who, why: "", startedAt: NOW, text });
  const event = (seq: number, more: Partial<TeamEvent>): TeamEvent => ({ seq, at: NOW, kind: "say", who: "m2", ...more });
  const log = [event(1, { text: "모두에게", to: "all" }), event(2, { who: "m3", to: "m2", kind: "ask", text: "됐어?" }), event(3, { who: "m3", to: "m1", text: "몰래" }), event(4, { kind: "task", text: "x" })];
  const past = rules.pastOf(team, team.members[1], [turn("a", "m2", "끝냈다"), turn("b", "m3", "남의 말")], log);
  assert.equal(past, "Your finished tasks:\n- T1 일 T1: 표를 만들었다\nHow your last turns ended:\n- 끝냈다\nWhat was said between you and the others:\n- #1 나래 → 모두: 모두에게\n- #2 다솔 → 나래: 됐어?");
  assert.equal(rules.pastOf(team, team.members[0], [], []), "");
  team.plan = { seq: 7, at: NOW, text: "먼저 표, 다음에 그림" };
  assert.equal(rules.pastOf(team, team.members[0], [], []), "The plan you wrote (#7):\n먼저 표, 다음에 그림");
  assert.equal(rules.pastOf(team, team.members[1], [], []).includes("plan"), false, "it is the leader's");
  const long = Array.from({ length: 50 }, (_, i) => event(i + 1, { text: "아주 긴 말 ".repeat(200) }));
  assert.ok(rules.pastOf(team, team.members[1], [], long).length <= 12_000);
});

test("a conversation that has grown large ends where new work begins", () => {
  const large = { ...freshMember(), begun: true, size: rules.LARGE_CONVERSATION + 1, told: "T1" };
  const ends = (reason: Parameters<typeof rules.outgrown>[2], inHand?: string, mine: OwnMember = large) => rules.outgrown(member("m2", "나래", { task: inHand }), mine, reason);
  assert.deepEqual([ends("task", "T2"), ends("lead"), ends("idle")], [true, true, true]);
  for (const reason of ["again", "cut", "time", "mail", "lead", "gather"] as const) assert.equal(ends(reason, "T1"), false, reason);
  for (const reason of ["mail", "gather", "review", "late"] as const) assert.equal(ends(reason), false, reason);
  assert.equal(ends("task", "T2", { ...large, size: rules.LARGE_CONVERSATION }), false);
  assert.equal(ends("task", "T2", { ...large, size: undefined }), false);
});

test("what an AI can read in full", () => {
  const team = teamOf();
  assert.equal(
    rules.entryText(team, { seq: 7, at: NOW, kind: "task", who: "m2", what: "done", ref: "T1", text: "됐다", why: "시간", files: ["a.ts", "b.ts"] }),
    "#7 나래 (task: done T1)\n됐다\nWhy: 시간\nFiles: a.ts, b.ts",
  );
  assert.match(rules.taskDetail(team, task("T1", { owner: "m2", role: "maker", after: ["T0"], detail: "자세히", state: "blocked", why: "막힘" })), /^T1 일 T1 · .* · 나래 · for maker · after T0\n자세히\nWhy: 막힘$/);
  assert.match(
    rules.opinionDetail(team, opinion("O1", { reason: "빠르다", stances: [{ member: "m3", stance: "against", text: "크다", at: NOW }], state: "kept", decidedBy: "user", decision: "그래도" })),
    /^O1 by 나래 · .*\n표를 쓰자\nBecause: 빠르다\n- 다솔 \(against\): 크다\nDecided by 사용자: 그래도$/,
  );
  const check = { id: "C1", command: "npm test", by: "m1", startedAt: NOW };
  assert.deepEqual(
    [check, { ...check, endedAt: NOW, code: 0 }, { ...check, endedAt: NOW, code: null }, { ...check, endedAt: NOW, code: 2, tail: "빨강" }].map(rules.checkDetail),
    ["C1 npm test\nStill running.", "C1 npm test\nPassed.", "C1 npm test\nDid not end by itself.", "C1 npm test\nFailed with code 2.\nLast output:\n빨강"],
  );
});
