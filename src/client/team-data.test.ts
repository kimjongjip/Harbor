import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "./api";
import { keep, LOG_KEPT, TeamFeed } from "./team-data";
import {
  awayParts,
  blocksOf,
  chunksOf,
  claimOf,
  commandOf,
  gatheringTalk,
  heardOf,
  hearerOf,
  isMilestone,
  isTalk,
  lastWords,
  lineOf,
  memberStanding,
  missingCount,
  opinionGroups,
  overLimit,
  peopleOf,
  readsWhen,
  resultFacts,
  rowsOf,
  saidOf,
  sides,
  soFar,
  stepGroups,
  talkWord,
  taskGroups,
  threads,
  toldOf,
  topicOf,
  wholeCommandOf,
  type Row,
} from "./team-words";
import { teamAway, type TeamEvent } from "../shared/team";
import { sampleTeam } from "../test/team-room-fixture";

const start = Date.UTC(2026, 11, 23, 3);
const say = (seq: number, more: Partial<TeamEvent> = {}): TeamEvent => ({
  seq,
  at: start + seq * 1000,
  kind: "say",
  who: "m1",
  to: "all",
  text: `말 ${seq}`,
  ...more,
});
const everything = () => true;
const keys = (rows: Row[]) => rows.map((row) => row.key);

test("what did not change stays the same object", () => {
  const before = { a: [{ x: 1 }, { x: 2 }], b: { c: "d" } };
  assert.equal(keep(before, structuredClone(before)), before);
  const next = keep(before, { a: [{ x: 1 }, { x: 3 }], b: { c: "d" } });
  assert.notEqual(next, before);
  assert.equal(next.a[0], before.a[0]);
  assert.notEqual(next.a[1], before.a[1]);
  assert.equal(next.b, before.b);
  assert.deepEqual(keep([1, 2, 3], [1, 2]), [1, 2]);
  assert.deepEqual(keep({ a: 1 }, { b: 1 }), { b: 1 });
  assert.deepEqual(keep({ a: 1 }, [1]), [1]);
});

test("the log becomes rows: who speaks, what it answers, new days, and what is new", () => {
  const nextDay = 86_400_000;
  const rows = rowsOf(
    [
      say(1),
      say(2),
      say(3, { to: "m2" }),
      { seq: 4, at: start + 4000, kind: "task", what: "done", who: "m1", ref: "T1" },
      say(5, { kind: "ask", to: "m2" }),
      say(6, { kind: "reply", who: "m2", to: "m1", ref: "#5" }),
      say(7, { kind: "reply", who: "m3", to: "m1", ref: "#3" }),
      say(8, { what: "first", ref: "G1" }),
      say(9, { at: start + nextDay }),
    ],
    everything,
    6,
  );
  assert.deepEqual(keys(rows), ["1", "2", "3", "4", "5", "6", "new", "7", "8", "day9", "9"]);
  const talk = (key: string) => rows.find((row) => row.key === key) as Row & { kind: "talk" };
  assert.equal(talk("1").head, true);
  assert.equal(talk("2").head, false, "the same person goes on");
  assert.equal(talk("3").head, true, "to somebody else");
  assert.deepEqual([talk("6").about?.seq, talk("6").under], [5, true]);
  assert.deepEqual([talk("7").about?.seq, talk("7").under], [3, false]);
  const together = ["1 2", "3", "4", "5 6", "new", "7", "8", "day9", "9"];
  assert.deepEqual(
    blocksOf(rows).map((block) => keys(block).join(" ")),
    together,
  );
  assert.equal(talk("8").head, true, "a view in a gathering names the gathering");
  // What the user said after the goal is another text.
  const goal = say(0, { kind: "user", what: "goal", who: "user" });
  const words = say(1, { kind: "user", who: "user" });
  assert.deepEqual(
    rowsOf([goal, words], everything).map((row) => row.kind === "talk" && row.head),
    [true, true],
  );
  // Without the entries that are not shown the marks still stand at their place.
  const talkOnly = rowsOf(
    [say(1), { ...say(2), kind: "turn", what: "over" }, say(3)],
    (e) => e.kind === "say",
    1,
  );
  assert.deepEqual(keys(talkOnly), ["1", "new", "3"]);
});

test("answers can stand under their question", () => {
  const rows = rowsOf(
    [
      say(1, { kind: "ask", to: "m2" }),
      say(2, { who: "m3" }),
      say(3, { kind: "reply", who: "m2", ref: "#1" }),
      say(4, { kind: "reply", who: "m1", to: "m2", ref: "#3" }),
      say(5, { kind: "reply", who: "m4", ref: "#99" }),
    ],
    everything,
  );
  const placed = threads(rows);
  assert.deepEqual(keys(placed), ["1", "3", "4", "2", "5"]);
  assert.deepEqual(
    placed.map((row) => row.kind === "talk" && row.under),
    [false, true, true, false, false],
  );
});

test("a new entry touches only the last piece of a long list", () => {
  const log = Array.from({ length: 200 }, (_, n) => say(n + 1, { who: `m${n % 3}` }));
  const first = chunksOf(rowsOf(log, everything), 40, []);
  assert.equal(first.length, 6);
  const again = chunksOf(rowsOf(log, everything), 40, first);
  assert.equal(again, first, "nothing new, the same list");
  const more = chunksOf(rowsOf([...log, say(201)], everything), 40, first);
  assert.deepEqual(
    more.map((chunk, i) => chunk === first[i]),
    [true, true, true, true, true, false],
  );
  // Older entries before them leave the pieces that are full alone.
  const late = chunksOf(rowsOf(log.slice(90), everything), 40, []);
  const all = chunksOf(rowsOf(log, everything), 40, late);
  assert.deepEqual(
    all.slice(-2).map((chunk) => late.includes(chunk)),
    [true, true],
  );
  // An answer stays in the piece of its question.
  const answer = say(80, { kind: "reply", who: "m2", ref: "#79" });
  const asked = rowsOf([say(79, { kind: "ask", to: "m2" }), answer, say(81)], everything);
  assert.deepEqual(
    chunksOf(asked, 40, []).map((chunk) => keys(chunk.rows)),
    [["79", "80"], ["81"]],
  );
});

test("the end of a task and of the turn that finished it are one row", () => {
  const entry = (seq: number, kind: TeamEvent["kind"], what: string, more = {}): TeamEvent => ({
    ...{ seq, at: start + seq * 1000, kind, what, who: "m1" },
    ...more,
  });
  const over = entry(3, "turn", "over", { task: "T1", text: "검색이 빨라졌습니다.", ms: 90_000 });
  const done = entry(6, "task", "done", { ref: "T1", text: "평균 0.09초. 시험 14개 통과." });
  const ends = (log: TeamEvent[], mark?: number) =>
    rowsOf(log, everything, mark).map((row) =>
      row.kind === "line" ? [row.key, row.event.kind, row.turn?.seq] : row.key,
    );

  // In a copy of the code the task ends when its work is merged, after the turn.
  const files = entry(4, "merge", "left", { ref: "T1", files: ["a.log"] });
  const log = [over, files, say(5, { who: "m2" }), done];
  assert.deepEqual(ends(log), [["3", "task", 3], ["4", "merge", undefined], "5"]);
  assert.deepEqual(
    chunksOf(rowsOf(log, everything), 4, []).map((chunk) => keys(chunk.rows)),
    [["3"], ["4", "5"]],
    "it stays in the piece of its place",
  );
  // Without copies it ends during the turn. The next turn is another one.
  const later = entry(8, "turn", "over", { text: "문서도 고쳤습니다.", ms: 5000 });
  const next = entry(99, "turn", "over", { text: "더 할 일이 없습니다.", ms: 95_000 });
  assert.deepEqual(ends([done, say(7), later, next]), [
    ["6", "task", 8],
    "7",
    ["99", "turn", undefined],
  ]);
  // Another task, a merge that took long, and what is new stay by themselves.
  const alone = [
    ["3", "turn", undefined],
    ["6", "task", undefined],
  ];
  assert.deepEqual(ends([over, { ...done, ref: "T2" }]), alone);
  assert.deepEqual(ends([over, { ...done, at: over.at + 600_000 }]), alone);
  assert.deepEqual(ends([over, done], 3), [alone[0], "new", alone[1]]);

  // The user reads the words that are for the user, and what the team got below.
  const { more, whole } = lineOf(done, undefined, over);
  assert.deepEqual([more, whole], [over.text, done.text]);
  const same = lineOf({ ...done, text: `${over.text} 평균 0.09초.` }, undefined, over);
  assert.deepEqual([same.more, same.whole], ["검색이 빨라졌습니다. 평균 0.09초.", ""]);
});

test("every entry of a team has its words", () => {
  const { team, log } = sampleTeam();
  for (const event of log) {
    const line = lineOf(event, team);
    assert.ok(line.text || saidOf(event, team), JSON.stringify(event));
    assert.doesNotMatch(
      `${line.text} ${line.more || ""} ${talkWord(event)}`,
      /undefined|NaN|\[object/,
    );
  }
  const find = (kind: string, what?: string) =>
    log.find((e) => e.kind === kind && (!what || e.what === what))!;
  assert.equal(lineOf(find("check", "failed"), team).text, "검사 실패 · 2분");
  assert.equal(lineOf(find("check", "failed"), team).tone, "bad");
  assert.match(lineOf(find("turn", "over"), team).text, /^\d+분( · 파일 \d+개 고침)?$/);
  assert.match(
    lineOf(find("merge", "conflict"), team).text,
    /^T7 초성 검색 · 합치다 다른 일과 부딪힘$/,
  );
  assert.equal(talkWord(find("opinion", "against")), "반대 · O1");
  assert.equal(talkWord(find("say", "first")), "모임에서 먼저 낸 생각 · G1");
  const held = find("question", "held");
  assert.match(commandOf(held, team), /^docker restart/);
  assert.equal(hearerOf(held, team), "user");
  // Entries that only name what they are about take its words.
  assert.equal(
    saidOf({ seq: 1, at: 1, kind: "gather", what: "over", who: "m1", ref: "G1" }, team),
    team.gatherings[0].conclusion,
  );
  assert.equal(
    hearerOf({ seq: 1, at: 1, kind: "question", what: "answered", who: "user", ref: "Q2" }, team),
    "m6",
  );
  assert.equal(
    lineOf(
      {
        seq: 1,
        at: 1,
        kind: "merge",
        what: "applied",
        who: "user",
        text: "파일 3개를 내 폴더에 넣음",
      },
      team,
    ).text,
    "파일 3개를 내 폴더에 넣음",
  );
  // Known only by name, like after a change of the format.
  assert.equal(
    lineOf({ seq: 1, at: 1, kind: "task", what: "done", who: "m1", ref: "T99" }, team).text,
    "T99 · 끝남",
  );
  assert.equal(
    lineOf({ seq: 1, at: 1, kind: "state", what: "resting", who: "harbor" }, undefined).tone,
    "wait",
  );
  assert.deepEqual(
    lineOf(
      {
        seq: 1,
        at: 1,
        kind: "merge",
        what: "left",
        who: "m4",
        ref: "T7",
        files: ["data/all.parquet", "vendor/tokenizer"],
      },
      team,
    ),
    {
      who: "m4",
      text: "T7 초성 검색 · 함께 넣지 않은 파일 2개",
      more: "data/all.parquet\nvendor/tokenizer",
    },
  );
  const failed = {
    seq: 1,
    at: 1,
    kind: "member",
    what: "failed",
    who: "m4",
    why: "답이 없음",
  } as const;
  assert.deepEqual(lineOf(failed, team), {
    who: "m4",
    text: "오류",
    more: "답이 없음",
    tone: "bad",
  });
});

test("a question the team ended without is told as such, not asked again", () => {
  const { team } = sampleTeam();
  const question = say(1, { kind: "question", what: "unanswered", text: "몇 개까지 보여 줄까요?" });
  const told = (event: TeamEvent) => {
    const [row] = rowsOf([event], (event) => isTalk(event) || isMilestone(event));
    assert.equal(row?.kind, "line");
    const { text, more } = lineOf(event, team);
    return [text, more];
  };
  assert.deepEqual(told(question), ["답을 받지 않고 끝남", "몇 개까지 보여 줄까요?"]);
  assert.deepEqual(told({ ...question, text: "실행해도 될까요?", why: "git push" }), [
    "허락을 받지 않아 실행하지 않음",
    "git push",
  ]);
});

test("of a long command that was held back, the part that stopped it is shown", () => {
  const { team } = sampleTeam();
  const [question] = team.questions.filter((one) => one.kind === "permission");
  Object.assign(question, { detail: `cat > a.md <<'EOF'\n${"글 ".repeat(300)}\nEOF\nrm -rf old` });
  const held = {
    seq: 1,
    at: 1,
    kind: "question",
    what: "held",
    who: "m3",
    ref: question.id,
  } as const;
  const answer = { ...held, what: "answered", who: "user", text: "거절" } as const;
  assert.match(commandOf(held, team), /^cat/);
  assert.equal(wholeCommandOf(held, team), "", "it stands there whole");
  question.part = "rm -rf old";
  assert.equal(commandOf(held, team), "rm -rf old");
  assert.equal(wholeCommandOf(held, team), question.detail);
  assert.equal(topicOf(answer, team), "rm -rf old");
});

test("a text that is too long is told with its length", () => {
  assert.equal(overLimit("가".repeat(8000), 8000), "");
  assert.equal(overLimit(`${"가".repeat(8000)}\n`, 8000), "", "what is sent has no empty ends");
  assert.equal(
    overLimit("가".repeat(12_311), 8000),
    "8,000자까지 쓸 수 있는데 지금 12,311자입니다.",
  );
});

test("the first minute of something is no number", () => {
  assert.equal(soFar(0), "방금 시작");
  assert.equal(soFar(59_000), "방금 시작");
  assert.equal(soFar(3 * 60_000), "3분째");
});

test("the user's words say when they are read, while the team stands still", () => {
  const { team } = sampleTeam();
  const state = (seq: number, what: string) => say(seq, { kind: "state", what, text: undefined });
  const words = (seq: number, to = "m4") => say(seq, { kind: "user", who: "user", to });
  const log = [
    state(1, "started"),
    words(2),
    state(3, "paused"),
    words(4, "all"),
    words(5),
    words(6, "m5"),
    // m5 was still at work when it was told, and has ended its turn since.
    say(7, { kind: "turn", what: "over", who: "m5", ms: 4000 }),
    words(8, "m5"),
  ];
  const when = (seq: number, status: typeof team.status, live = {}) =>
    readsWhen(log[seq - 1], { team: { ...team, status }, log, live });
  assert.deepEqual(
    log.map((event) => event.seq).filter((seq) => when(seq, "paused")),
    [4, 5, 8],
  );
  assert.equal(when(5, "paused"), "이어서를 누르면 읽습니다.");
  assert.equal(when(5, "resting"), "사용량이 풀리면 읽습니다.");
  assert.equal(when(5, "starting"), "준비가 끝나면 읽습니다.");
  assert.equal(when(5, "working"), "");
  assert.equal(when(5, "paused", { m4: { state: "working" } }), "", "it reads while it works");
});

test("tasks, opinions, gatherings and members in groups and words", () => {
  const { team, log } = sampleTeam();
  assert.deepEqual(
    taskGroups(team.tasks).map((group) => [group.id, group.tasks.length]),
    [
      ["doing", 5],
      ["blocked", 1],
      ["next", 8],
      ["over", 11],
    ],
  );
  assert.deepEqual(
    opinionGroups(team.opinions).map((group) => [group.id, group.opinions.length]),
    [
      ["disputed", 2],
      ["open", 2],
      ["kept", 7],
      ["dropped", 3],
    ],
  );
  // Where somebody stands is their last word.
  assert.deepEqual(sides(team.opinions[2].stances), {
    for: ["m11"],
    against: ["m5"],
    changed: ["m8"],
  });
  const talk = gatheringTalk(team.gatherings[0], log);
  assert.deepEqual([talk.first.length, talk.answers.length], [4, 4]);
  const people = peopleOf(team);
  assert.equal(memberStanding({ state: "asleep", waitsFor: "m5" }, people), "마루의 답을 기다림");
  assert.equal(memberStanding({ state: "asleep", waitsFor: "user" }, people), "내 답을 기다림");
  assert.equal(memberStanding({ state: "working", waitsFor: "user" }, people), "일하는 중");
  const steps = (["read", "read", "search", "command", "read"] as const).map((kind, n) => ({
    n: n + 1,
    at: 1,
    kind,
    text: "x",
  }));
  assert.deepEqual(
    stepGroups(steps).map((group) => group.steps.length),
    [3, 1, 1],
  );
});

test("a long opinion has one line that says it", () => {
  assert.deepEqual(claimOf({ text: "초성은 따로 두자." }), {
    title: "초성은 따로 두자.",
    more: "",
  });
  assert.deepEqual(claimOf({ text: "0.2초를 넘지 말자. 지금은 0.31초다.\n\n- 느린 곳" }), {
    title: "0.2초를 넘지 말자.",
    more: "지금은 0.31초다.\n\n- 느린 곳",
  });
  assert.deepEqual(claimOf({ text: "색인을 나누자\n그러면 빠르다." }), {
    title: "색인을 나누자",
    more: "그러면 빠르다.",
  });
  assert.deepEqual(claimOf({ title: "색인 나누기", text: "색인을 나누자." }), {
    title: "색인 나누기",
    more: "색인을 나누자.",
  });
  // A first sentence as long as a page, and one that ends inside something bold.
  const page = `${"색인 ".repeat(60)}끝.`;
  assert.deepEqual(claimOf({ text: page }), { title: "", more: page });
  const bold = "**색인을 나누자. 그러면 빠르다.** 끝.";
  assert.deepEqual(claimOf({ text: bold }), { title: "", more: bold });
});

test("the last words of a turn are said once, in full", () => {
  const step = (n: number, kind: "text" | "command", text: string) => ({ n, at: 1, kind, text });
  const words = step(3, "text", "**고쳤습니다.**\n\n- 시험 14개 통과");
  const steps = [step(1, "text", "먼저 봅니다."), step(2, "command", "npm test"), words];
  assert.equal(lastWords(steps, "**고쳤습니다.** - 시험 14개 통과"), words);
  assert.equal(lastWords(steps, "다른 말"), undefined);
  assert.equal(lastWords(steps), undefined);
});

test("what a member told its team reads as words", () => {
  const people = peopleOf(sampleTeam().team);
  const told = (...values: unknown[]) =>
    toldOf(values.map((v) => (typeof v === "string" ? v : JSON.stringify(v))).join("\n"), people);
  assert.deepEqual(told("O3", false, "세 글자부터는 틀립니다."), {
    about: ["O3", "버림"],
    text: "세 글자부터는 틀립니다.",
    files: [],
  });
  assert.deepEqual(told("O2", "against", "0.4초가 걸립니다.").about, ["O2", "반대"]);
  assert.deepEqual(told("나래", "몇 개였어요?").about, ["나래"]);
  assert.deepEqual(told("#41", "네.\n\n둘 다요."), {
    about: [],
    text: "네.\n\n둘 다요.",
    files: [],
  });
  assert.deepEqual(told(30, "학습이 끝나기를 기다립니다.").about, ["30분 뒤"]);
  assert.deepEqual(told("all", "합계\n820").text, "합계\n820");
  assert.deepEqual(told(false, "하나 틀렸습니다.", ["빈 검색어에서 멈춥니다."]), {
    about: ["틀린 곳이 있음"],
    text: "하나 틀렸습니다.\n- 빈 검색어에서 멈춥니다.",
    files: [],
  });
  assert.deepEqual(told("끝났습니다.", ["results/after.csv", "C:\\가게\\보고서.md"]).files, [
    "results/after.csv",
    "C:\\가게\\보고서.md",
  ]);
  const tasks = [
    { title: "색인 '만들기'", detail: '두 글자씩 "나눈다".', after: ["T1"] },
    { title: "다시 재기", detail: "같은 조건으로" },
  ];
  assert.equal(told(tasks).text, "- 색인 '만들기'\n- 다시 재기");
  // A call too long to keep ends in the middle.
  const whole = JSON.stringify(tasks);
  const cut = whole.slice(0, whole.indexOf("다시") + 1) + "…";
  assert.equal(toldOf(cut, people).text, "- 색인 '만들기'");
  assert.equal(told('["아이" 옷]은 두 낱말입니다.').text, '["아이" 옷]은 두 낱말입니다.');
});

test("what reached a member says who it is from", () => {
  const heard = (text: string, detail?: string) =>
    heardOf({ n: 1, at: start, kind: "message", text, detail });
  assert.deepEqual(heard("해솔: objects: 너무 느립니다. (O3: 다시 읽자)"), {
    who: "해솔",
    how: "반대",
    text: "너무 느립니다. (O3: 다시 읽자)",
  });
  assert.deepEqual(heard("가온: Dropped: 다시 읽자. Reason: 세 배 느립니다."), {
    who: "가온",
    how: "버림",
    text: "다시 읽자.\n이유: 세 배 느립니다.",
  });
  assert.equal(heard("사용자: answers Q2 (몇 개까지 보여 줄까요?): 20개").text, "20개");
  assert.deepEqual(heard('라온: finished "초성 검색": 붙였습니다. Files: a.ts, b.ts'), {
    who: "라온",
    how: "끝냄: 초성 검색",
    text: "붙였습니다.\n파일: a.ts, b.ts",
  });
  assert.deepEqual(heard("나래: offers: 색인을 만들자. Because: 이름 훑기가 9할입니다."), {
    who: "나래",
    how: "의견",
    text: "색인을 만들자.\n이유: 이름 훑기가 9할입니다.",
  });
  assert.deepEqual(heard("사용자: added T9: 쓰는 법 적기"), {
    who: "나",
    how: "할 일 더함",
    text: "T9: 쓰는 법 적기",
  });
  assert.deepEqual(heard("가온: took T4 (자동 완성) off the list. Stop working on it."), {
    who: "가온",
    how: "T4 (자동 완성) 뺌",
    text: "",
  });
  assert.equal(heard("사용자: You may run commands now.").who, "Harbor");
  assert.deepEqual(heard("사용자: 순서를 바꿔 줘: 검…", "순서를 바꿔 줘: 검색 먼저"), {
    who: "나",
    how: undefined,
    text: "순서를 바꿔 줘: 검색 먼저",
  });
});

test("a result says how it was looked at, and not before it was", () => {
  const { code: _, ...sample } = sampleTeam().team;
  const team = { ...sample, status: "working" as const, check: "npm test" };
  const result = { text: "됩니다.", files: [], at: start };
  const facts = (more: object) => resultFacts({ ...team, ...more });
  assert.deepEqual(resultFacts({ ...team, result: undefined }), []);
  assert.deepEqual(facts({ result, phase: "check" }), ["검사하는 중"]);
  assert.deepEqual(facts({ result, phase: "review" }), ["다른 AI가 확인하는 중"]);
  assert.deepEqual(facts({ result, status: "stopped" }), [
    "검사하지 않음",
    "다른 AI가 확인하지 않음",
  ]);
  assert.deepEqual(
    facts({ result: { ...result, reviewed: false }, status: "done", check: undefined }),
    ["검사 명령이 없었음", "다른 AI가 확인하지 않음"],
  );
  assert.deepEqual(facts({ result: { ...result, checked: true, reviewed: true } }), [
    "검사 통과",
    "다른 AI가 확인함",
  ]);
});

test("files that are missing in the copies are all counted", () => {
  assert.equal(missingCount(["a.bin (31 MB)"]), 1);
  assert.equal(missingCount(["a.bin (31 MB)", "b.bin (40 MB)", "그 밖에 12개"]), 14);
});

test("what was missed is counted in a few words", () => {
  const { team, log } = sampleTeam();
  const parts = awayParts(teamAway({ ...team, seen: 100 }, log)).map((part) => part.text);
  assert.ok(
    parts.some((text) => /^할 일 \d+개 끝남$/.test(text)),
    parts.join(),
  );
  assert.ok(
    parts.some((text) => /^의견 \d+개 채택, \d+개 버림$/.test(text)),
    parts.join(),
  );
  // The questions stand below it themselves.
  assert.deepEqual(
    parts.filter((text) => /검사|질문/.test(text)),
    ["검사 1번 실패"],
  );
  assert.deepEqual(
    awayParts({
      since: 0,
      tasksDone: [],
      kept: [],
      dropped: [],
      disputed: [],
      questions: [],
      checks: { passed: 2, failed: 0 },
      joined: [],
      left: [],
      said: 0,
    }),
    [{ text: "검사 2번 통과", go: "checks" }],
  );
});

/* ---- the feed ------------------------------------------------------------------ */

/** Harbor's answers from memory, with a clock the test moves. */
function harbor(t: TestContext, entries: number) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: start });
  const { team, log, live } = sampleTeam({ entries, now: start });
  const server = {
    team,
    log,
    live,
    down: false,
    gone: false,
    /** Holds the next answer back until it is called. */
    hold: undefined as undefined | Promise<void>,
    asked: [] as string[],
    seen: [] as number[],
    push(more: Partial<TeamEvent> = {}) {
      log.push(say(log.length + 1, { at: Date.now(), ...more }));
      team.seq = log.length;
      team.rev++;
    },
    call: (async (
      path: string,
      body?: { seq?: number; title?: string },
      method = body ? "POST" : "GET",
      signal?: AbortSignal,
    ) => {
      server.asked.push(`${method} ${path.replace(/^\/teams\/[^/?]+/, "")}`);
      if (server.down) throw new TypeError("fetch failed");
      if (server.gone) throw new ApiError("팀을 찾을 수 없습니다.", 404);
      const url = new URL(path, "http://harbor");
      const number = (name: string, or: number) =>
        url.searchParams.has(name) ? Number(url.searchParams.get(name)) : or;
      const page = url.pathname.split("/")[3];
      let answer: unknown;
      if (page === "changes") {
        const after = number("after", -1);
        const list = log.filter((event) => event.seq > after).slice(-200);
        answer = {
          ...(number("rev", -1) === team.rev ? {} : { team }),
          log: list,
          ...(list.length && list[0].seq > Math.max(after, 0) + 1 ? { more: true } : {}),
          seq: team.seq,
          rev: team.rev,
          live: server.live,
        };
      } else if (page === "log") {
        const list = log.filter((event) => event.seq < number("before", Infinity));
        answer = {
          log: list.slice(-number("limit", 200)),
          more: list.length > number("limit", 200),
        };
      } else if (page === "away") answer = teamAway(team, log);
      else if (page === "seen") {
        server.seen.push(body!.seq!);
        team.seen = body!.seq!;
        team.seenAt = Date.now();
        team.rev++;
        answer = { ok: true };
      } else {
        Object.assign(team, body);
        team.rev++;
        answer = { team };
      }
      // An answer is what Harbor knew when it was asked.
      const said = structuredClone(answer);
      await server.hold;
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      return said;
    }) as unknown as ConstructorParameters<typeof TeamFeed>[1],
    /** Lets time pass and everything that waits for it happen. */
    async pass(ms: number) {
      for (let left = ms; left >= 0; left -= 500) {
        for (let i = 0; i < 12; i++) await Promise.resolve();
        if (left) t.mock.timers.tick(Math.min(500, left));
        await new Promise((done) => setImmediate(done));
      }
    },
  };
  const feed = new TeamFeed("shopsearch", server.call);
  let told = 0;
  feed.subscribe(() => told++);
  return {
    server,
    feed,
    /** How often the page was told something since the last time. */
    told() {
      const n = told;
      told = 0;
      return n;
    },
  };
}

test("a poll without news tells nobody; news come in order and only once", async (t) => {
  const { server, feed, told } = harbor(t, 90);
  const stop = feed.watch();
  await server.pass(0);
  assert.equal(feed.team?.title, "쇼핑몰 검색 빠르게");
  assert.equal(feed.log.length, 90);
  assert.equal(feed.more, false);
  assert.equal(told(), 1);
  const { team, log, live } = feed;

  await server.pass(5000);
  assert.ok(server.asked.filter((path) => path.startsWith("GET /changes?after=90")).length >= 5);
  assert.equal(told(), 0, "nothing new, nobody is told");

  // Only numbers that nobody sees have moved.
  server.team.rev++;
  server.team.updatedAt++;
  server.live = { ...server.live };
  await server.pass(1000);
  assert.equal(told(), 0);
  assert.equal(feed.team, team);
  assert.equal(feed.log, log);
  assert.equal(feed.live, live);

  // What one member does changes nothing else.
  server.live = { ...server.live, m4: { ...server.live.m4, doing: "npm test 실행 중" } };
  await server.pass(1000);
  assert.equal(told(), 1);
  assert.equal(feed.team, team);
  assert.equal(feed.live.m5, live.m5);
  assert.notEqual(feed.live.m4, live.m4);

  server.push();
  server.push({ who: "m2" });
  server.team.tasks = server.team.tasks.map((task) =>
    task.id === "T8" ? { ...task, state: "done" } : task,
  );
  await server.pass(1000);
  assert.equal(told(), 1);
  assert.deepEqual(
    feed.log.map((event) => event.seq),
    Array.from({ length: 92 }, (_, n) => n + 1),
  );
  assert.equal(feed.team!.members, team!.members, "the members are the same list");
  assert.notEqual(feed.team!.tasks, team!.tasks);
  assert.equal(feed.team!.tasks[0], team!.tasks[0]);

  stop();
  const asked = server.asked.length;
  await server.pass(5000);
  assert.equal(server.asked.length, asked, "nothing is asked any more");
});

test("a long log stays short in memory, and older entries come back page by page", async (t) => {
  const { server, feed } = harbor(t, 900);
  feed.watch();
  await server.pass(0);
  assert.equal(feed.log.length, 200);
  assert.equal(feed.more, true);
  feed.read("end");
  for (let i = 0; i < 300; i++) server.push();
  await server.pass(1000);
  // More came than one answer carries: the list goes on from there.
  assert.deepEqual([feed.log[0].seq, feed.log.length, feed.more], [1001, 200, true]);
  for (let round = 0; round < 3; round++) {
    for (let i = 0; i < 150; i++) server.push();
    await server.pass(1000);
  }
  assert.equal(feed.log.length, LOG_KEPT);
  assert.equal(feed.log.at(-1)!.seq, 1650);

  feed.read("back");
  void feed.older();
  await server.pass(0);
  assert.deepEqual([feed.log.length, feed.log[0].seq], [600, 1051]);
  // While somebody reads older ones nothing is taken away from them.
  for (let i = 0; i < 150; i++) server.push();
  await server.pass(1000);
  assert.equal(feed.log[0].seq, 1051);
  // It looks further until there is one that is shown.
  void feed.older((event) => event.seq === 500);
  await server.pass(0);
  assert.ok(feed.log[0].seq <= 500 && feed.log[0].seq > 200, String(feed.log[0].seq));
  assert.deepEqual(
    feed.log.map((event) => event.seq),
    Array.from({ length: feed.log.length }, (_, n) => n + feed.log[0].seq),
  );
  feed.read("end");
  assert.equal(feed.log.length, LOG_KEPT);
  assert.equal(feed.more, true);
});

test("a lost connection is said once and ends by itself; a deleted team is noticed", async (t) => {
  const { server, feed, told } = harbor(t, 90);
  feed.watch();
  await server.pass(0);
  told();
  server.down = true;
  await server.pass(20_000);
  assert.match(feed.error, /다시 잇는 중/);
  assert.equal(told(), 1);
  assert.equal(feed.log.length, 90, "what is known stays on the screen");
  server.down = false;
  await server.pass(11_000);
  assert.equal(feed.error, "");
  // Harbor was started again and lost the last entries: everything is read anew.
  server.log.length = 80;
  server.team.seq = 80;
  await server.pass(2000);
  assert.equal(feed.log.length, 80);
  server.gone = true;
  await server.pass(2000);
  assert.equal(feed.missing, true);
  const asked = server.asked.length;
  await server.pass(20_000);
  assert.equal(server.asked.length, asked);
});

test("a team that is being deleted is left alone, unless that fails", async (t) => {
  const { server, feed } = harbor(t, 90);
  feed.read("end");
  const leave = feed.watch();
  await server.pass(3000);
  server.push();
  await server.pass(1000);
  server.down = true;
  await assert.rejects(feed.act("", undefined, "DELETE"));
  server.down = false;
  const before = server.asked.length;
  await server.pass(3000);
  assert.ok(server.asked.length > before, "it is followed again");
  assert.equal(server.seen.at(-1), 91);

  server.push();
  let done = () => {};
  server.hold = new Promise((resolve) => (done = resolve));
  const deleted = feed.act("", undefined, "DELETE");
  const asked = server.asked.length;
  await server.pass(20_000);
  done();
  await deleted;
  leave();
  assert.deepEqual(server.asked.slice(asked), []);
});

test("an action shows at once, and an older answer does not take it back", async (t) => {
  const { server, feed } = harbor(t, 90);
  feed.watch();
  await server.pass(0);
  let answer = () => {};
  server.hold = new Promise((done) => (answer = done));
  await server.pass(1000);
  // That poll waits with the old title while the user renames the team.
  server.hold = undefined;
  await feed.act("", { title: "검색" }, "PATCH");
  assert.equal(feed.team!.title, "검색");
  answer();
  await server.pass(0);
  assert.equal(feed.team!.title, "검색");
  await assert.rejects(async () => {
    server.down = true;
    await feed.act("", { title: "다른 이름" }, "PATCH");
  });
  assert.equal(feed.team!.title, "검색");
});

test("who comes back after a while hears what happened; what is on the screen counts as seen", async (t) => {
  const { server, feed } = harbor(t, 90);
  server.team.seen = 40;
  server.team.seenAt = start - 3 * 3_600_000;
  const stop = feed.watch();
  await server.pass(0);
  assert.equal(feed.mark, 40);
  assert.equal(feed.away!.since, start - 3 * 3_600_000);
  assert.deepEqual(feed.away!.questions, ["Q2", "Q3"]);
  assert.deepEqual(server.seen, [], "no list shows the end yet");
  feed.read("end");
  await server.pass(3000);
  assert.deepEqual(server.seen, [90]);
  assert.ok(feed.away, "it stays until it was read");
  feed.dismissAway();
  assert.equal(feed.away, undefined);

  // Reading older entries: what comes meanwhile was not seen.
  feed.read("back");
  server.push();
  await server.pass(4000);
  assert.deepEqual(server.seen, [90]);
  feed.read("end");
  await server.pass(3000);
  assert.deepEqual(server.seen, [90, 91]);
  stop();

  // Back after some minutes, or with little news: no strip.
  for (let i = 0; i < 20; i++) server.push();
  await server.pass(5 * 60_000);
  const again = feed.watch();
  await server.pass(1000);
  assert.equal(feed.away, undefined);
  again();
});
