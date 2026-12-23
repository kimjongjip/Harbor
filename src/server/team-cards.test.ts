import assert from "node:assert/strict";
import test from "node:test";
import { defaultTeamLimits, type Team, type TeamMember, type TeamOpinion, type TeamTask } from "../shared/team.js";
import { board, pushed, roleCard, turnPrompt, whyLabel, type News, type Place, type TurnPromptInput } from "./team-cards.js";

const member = (id: string, name: string, extra: Partial<TeamMember> = {}): TeamMember => ({
  id,
  name,
  role: "maker",
  job: "색인",
  duty: "색인을 만들고 시험한다",
  provider: "claude",
  animal: "cat",
  outfit: 0,
  state: "asleep",
  place: "own",
  cwd: `C:/rooms/x/${id}`,
  turns: 0,
  workedMs: 0,
  tokens: { input: 0, cached: 0, output: 0 },
  joinedAt: 0,
  addedBy: "m1",
  ...extra,
});
const task = (id: string, extra: Partial<TeamTask> = {}): TeamTask => ({
  id,
  title: `일 ${id}`,
  detail: `${id}을 한다`,
  state: "open",
  after: [],
  by: "m1",
  createdAt: 0,
  ...extra,
});
const opinion = (id: string, by: string, extra: Partial<TeamOpinion> = {}): TeamOpinion => ({
  id,
  text: `${id}의 내용`,
  title: `${id}의 제목`,
  by,
  at: 0,
  state: "open",
  stances: [],
  ...extra,
});
function team(extra: Partial<Team> = {}): Team {
  return {
    id: "team-1",
    title: "검색 넣기",
    goal: "기록을 빨리 찾게 해 줘",
    rules: "파일 형식은 그대로",
    hostId: "local",
    cwd: "C:/project",
    access: "full",
    copies: true,
    status: "working",
    phase: "work",
    limits: defaultTeamLimits(),
    createdAt: 0,
    updatedAt: 0,
    members: [
      member("m1", "가온", { role: "leader", place: "shared", cwd: "C:/rooms/x/shared", job: "", duty: "" }),
      member("m2", "나래"),
      member("m3", "다솔", { role: "critic", provider: "codex", place: "shared", addedBy: "user", job: "반박" }),
    ],
    tasks: [],
    opinions: [],
    gatherings: [],
    questions: [],
    checks: [],
    usage: [],
    seq: 5,
    rev: 1,
    seen: 0,
    code: { repository: "C:/project", base: "abcdef1234567890", branch: "harbor/x/shared", shared: "C:/rooms/x/shared" },
    ...extra,
  } as Team;
}
const place: Place = {
  cwd: "C:/rooms/x/m2",
  shared: "C:/rooms/x/shared",
  branch: "harbor/x/m2",
  sharedBranch: "harbor/x/shared",
  userFolder: "C:/project",
  files: "C:/files",
  shell: "cmd.exe",
  server: "이 컴퓨터",
  providers: ["claude", "codex"],
};
const news = (extra: Partial<News>): News => ({ seq: 12, from: "다솔", kind: "say", text: "내용", at: 0, ...extra }) as News;
const turn = (of: Team, who: string, extra: Partial<TurnPromptInput>) =>
  turnPrompt({ team: of, member: of.members.find((m) => m.id === who)!, place, reason: "first", now: 0, news: [], ...extra });

test("the card of a member says where it works and what it may do", () => {
  const t = team();
  const [lead, maker] = t.members;
  const card = roleCard(t, maker, place);
  assert.match(card, /You are 나래, maker/);
  assert.match(card, /your own Git copy \(branch harbor\/x\/m2\)/);
  assert.match(card, /merge harbor\/x\/shared yourself/);
  assert.match(roleCard(t, lead, { ...place, cwd: place.shared! }), /This is the shared copy/);

  const edits = roleCard(team({ access: "edit" }), maker, place);
  assert.match(edits, /Commands are switched off/);
  assert.doesNotMatch(edits, /merge harbor\/x\/shared yourself|git stash/);
  assert.match(roleCard(team({ access: "read" }), maker, place), /may only read/);

  const here = roleCard(t, { ...maker, place: "project", cwd: place.userFolder }, { ...place, cwd: place.userFolder });
  assert.match(here, /Everybody works in this same folder/);
  assert.doesNotMatch(here, /your own Git copy/);
  assert.match(roleCard(t, { ...maker, provider: "codex" }, place), /tools\.mcp__team__say/);
  // It stands in front of every turn of every member.
  assert.ok(card.length < 9_000, `${card.length} characters`);
});

test("the leader begins with the goal, the limits and the members the user chose", () => {
  const t = team({ check: "npm test", checkBy: "user" });
  const text = turn(t, "m1", { context: "어제 색인 얘기를 했다" });
  for (const part of [t.goal, t.rules!, "어제 색인 얘기를 했다", "npm test", "set by the user", "Up to 6 members"]) assert.ok(text.includes(part), part);
  assert.match(text, /The user chose these members: 다솔 \(critic, 반박, Codex\)/);
  assert.doesNotMatch(text, /나래/);
});

test("a member hears of its task, what came before it, and what was asked", () => {
  const t = team({
    tasks: [task("T1", { state: "done", owner: "m3", result: "한 줄에 하나씩", files: ["format.md"] }), task("T2", { after: ["T1"], owner: "m2" })],
    opinions: [opinion("O1", "m3", { state: "kept" }), opinion("O2", "m3", { state: "dropped" })],
  });
  const first = turn(t, "m2", { task: t.tasks[1] });
  assert.match(first, /T1 \(일 T1\) was finished by 다솔: 한 줄에 하나씩 Files: format\.md/);
  assert.match(first, /O1의 제목/);
  assert.doesNotMatch(first, /O2/);
  const asked = turn(t, "m2", { reason: "mail", task: t.tasks[1], news: [news({ kind: "ask", question: true, text: "동시에 쓰면요?" })] });
  assert.match(asked, /#12 다솔 \(asks you\): 동시에 쓰면요\?/);
  assert.match(asked, /Answer what was asked of you with `reply`[^]*go on with T2/);
  assert.match(turn(t, "m2", { reason: "mail", news: [news({ from: "사용자", kind: "user" })] }), /The user wrote to you/);
});

test("nobody sees the others' answers before everybody has thought", () => {
  const gathering = { id: "G1", topic: "무엇부터?", by: "m1", at: 0, stage: "first", members: ["m2", "m3"], views: [] };
  const t = team({
    gatherings: [gathering] as unknown as Team["gatherings"],
    opinions: [opinion("O1", "m3", { gathering: "G1" }), opinion("O2", "m2", { gathering: "G1" })],
  });
  const at = (stage: string) => {
    t.gatherings[0].stage = stage as never;
    return turn(t, "m2", { reason: "gather", gathering: t.gatherings[0], views: stage === "first" ? [] : [{ name: "다솔", text: "색인부터" }] });
  };
  assert.doesNotMatch(at("first"), /O1/);
  assert.doesNotMatch(board(t, t.members[1]), /O1/);
  assert.match(board(t, t.members[1]), /O2의 제목/);
  assert.match(at("answer"), /색인부터[^]*O1 \(다솔[^]*O1의 제목/);
  assert.match(board(t, t.members[1]), /O1의 제목/);
  assert.doesNotMatch(board(t, t.members[0]), /finished by/);
  t.limits.until = Date.UTC(2026, 0, 5, 9);
  assert.match(board(t, t.members[0]), /The user wants it finished by 1월 5일/);
});

test("many opinions and tasks do not fill a conversation", () => {
  const long = "아주 긴 설명입니다. ".repeat(150);
  const gathering = { id: "G1", topic: "아이디어", by: "m1", at: 0, stage: "decide", members: ["m2", "m3"], views: [] };
  const t = team({
    gatherings: [gathering] as unknown as Team["gatherings"],
    tasks: Array.from({ length: 200 }, (_, i) => task(`T${i + 1}`, { state: "done", owner: "m2", result: long })),
    opinions: Array.from({ length: 80 }, (_, i) => opinion(`O${i + 1}`, "m2", { gathering: "G1", text: long, reason: long })),
  });
  const views = Array.from({ length: 15 }, (_, i) => ({ name: `손${i}`, text: long }));
  const text = turn(t, "m1", { reason: "gather", gathering: t.gatherings[0], views });
  assert.ok(text.includes("O80의 제목"), "all ideas are named");
  assert.ok(text.length < 80_000, `${text.length} characters`);
  assert.ok(board(t, t.members[0]).length < 25_000, `${board(t, t.members[0]).length} characters`);
});

test("what is handed over during the work says who speaks and how to answer", () => {
  assert.match(pushed(news({ from: "사용자", kind: "user", text: "한글도 되게" })), /#12 사용자: 한글도 되게\n\(The user speaks to you.*`reply` to "#12"/);
  assert.match(pushed(news({ kind: "ask", question: true })), /Answer with `reply` to "#12"/);
  assert.doesNotMatch(pushed(news({ to: "모두" })), /reply/);
  const toAll = news({ from: "사용자", kind: "user", to: "모두", text: "한글도 되게" });
  assert.match(pushed(toAll), /The user speaks to everybody.*The leader answers/);
  assert.match(pushed(toAll, true), /The user speaks to you.*`reply` to "#12"/);
  assert.equal(whyLabel("mail", [news({}), news({ from: "사용자" })]), "내가 한 말");
  assert.equal(whyLabel("mail", [news({ kind: "ask", question: true })]), "다솔의 질문");
  assert.equal(whyLabel("cut", []), "끊긴 곳부터 다시");
});
