import test from "node:test";
import assert from "node:assert/strict";
import { teamCodeWaits, type Team, type TeamSummary } from "../shared/team";
import {
  longSpan,
  teamLists,
  teamPeople,
  teamSays,
  teamStanding,
  whenLabel,
  withoutMarks,
} from "./team-list";
import { resultFacts } from "./team-words";

const now = new Date(2026, 11, 23, 15, 0).getTime();
const hour = 3600_000;
const team = (extra: Partial<TeamSummary>): TeamSummary => ({
  id: "t",
  title: "팀",
  status: "working",
  phase: "work",
  hostId: "local",
  cwd: "/work/app",
  createdAt: now - hour,
  updatedAt: now,
  members: 4,
  working: 0,
  tasksDone: 0,
  tasks: 0,
  asking: [],
  crew: [],
  unseen: 0,
  ...extra,
});
const ask = { id: "Q1", who: "하람", kind: "question" as const, text: "?", at: now };

test("those that wait for the user come first, the finished ones apart", () => {
  const { now: going, over } = teamLists([
    team({ id: "old", createdAt: 1 }),
    team({ id: "stopped", status: "stopped", endedAt: 5 }),
    team({ id: "new", createdAt: 9 }),
    team({ id: "asks", createdAt: 3, asking: [ask] }),
    team({ id: "paused", status: "paused", createdAt: 2 }),
    team({ id: "done", status: "done", endedAt: 8 }),
  ]);
  assert.deepEqual(
    going.map((t) => t.id),
    ["asks", "new", "paused", "old"],
  );
  assert.deepEqual(
    over.map((t) => t.id),
    ["done", "stopped"],
  );
});

test("a time says as much as is needed", () => {
  const at = (...date: [number, number, number, number, number]) => new Date(...date).getTime();
  assert.equal(whenLabel(at(2026, 11, 23, 9, 5), now), "9:05");
  assert.equal(whenLabel(at(2026, 11, 22, 23, 59), now), "어제 23:59");
  assert.equal(whenLabel(at(2026, 11, 24, 8, 0), now), "내일 8:00");
  assert.equal(whenLabel(at(2026, 11, 1, 8, 0), now), "12월 1일");
  assert.equal(whenLabel(at(2025, 11, 1, 8, 0), now), "2025년 12월 1일");
  assert.equal(longSpan(hour * 5 + 60_000 * 3), "5시간 3분");
  assert.equal(longSpan(hour * 72), "3일");
  assert.equal(longSpan(hour * 77), "3일 5시간");
});

test("a row says how the team stands and what it does", () => {
  assert.deepEqual(teamStanding(team({}), now), { word: "일하는 중", more: "" });
  assert.deepEqual(teamStanding(team({ phase: "review" }), now), {
    word: "결과를 반박하는 중",
    more: "",
  });
  assert.equal(
    teamStanding(team({ status: "resting", restUntil: now + 2 * hour }), now).more,
    "17:00에 이어서",
  );
  assert.equal(teamStanding(team({ status: "done", unseen: 3 }), now).more, "아직 안 봄");
  assert.equal(teamStanding(team({ status: "done" }), now).more, "");
  assert.equal(teamSays(team({ line: "색인을 비교합니다." })), "색인을 비교합니다.");
  assert.equal(
    teamSays(team({ status: "paused", why: "잠시 멈췄습니다.", line: "x" })),
    "잠시 멈췄습니다.",
  );
  assert.equal(
    teamSays(team({ status: "waiting", why: "답을 기다립니다.", line: "x", asking: [ask] })),
    "x",
    "the question itself stands below",
  );
  assert.equal(teamSays(team({ why: "저장할 수 없습니다.", line: "x" })), "저장할 수 없습니다.");
  assert.equal(teamSays(team({ status: "done", result: "끝냈습니다.", line: "x" })), "끝냈습니다.");
  assert.equal(teamSays(team({ status: "starting" })), "", "its state says it");
  assert.equal(teamStanding(team({ status: "starting" }), now).word, "준비 중");
  assert.equal(
    teamSays(team({ status: "done", result: "## 결과 | 방법 | 점수 | |---|---:| | A | 1 |" })),
    "결과",
  );
  assert.equal(teamSays(team({ line: "- **색인**을 나눕니다." })), "색인을 나눕니다.");
  assert.equal(teamSays(team({ phase: "plan" })), "");
  assert.equal(teamStanding(team({ phase: "plan" }), now).word, "계획 짜는 중");
  assert.equal(teamPeople(team({ working: 2 })), "4명 중 2명 일하는 중");
  assert.equal(teamPeople(team({ working: 4 })), "4명 일하는 중");
  assert.equal(teamPeople(team({})), "4명");
});

test("a finished team says that its code is not in the user's folder yet", () => {
  const more = (extra: Partial<TeamSummary>) => teamStanding(team(extra), now).more;
  assert.equal(more({ status: "done", codeWaits: true, unseen: 2 }), "아직 내 폴더에 넣지 않음");
  assert.equal(more({ status: "stopped", codeWaits: true }), "아직 내 폴더에 넣지 않음");
  assert.equal(more({ codeWaits: true }), "", "at work there is always more to come");
  const waits = (code?: object) => teamCodeWaits({ code } as unknown as Team);
  assert.equal(waits({ mergedAt: 5 }), true);
  assert.equal(waits({ mergedAt: 5, appliedAt: 9 }), false);
  assert.equal(waits(), false, "a team without copies has nothing to take over");
  // The page of the result says it beside the button that takes the code over.
  const result = { text: "됩니다.", files: [], at: now, checked: true, reviewed: true };
  const over = { status: "done", phase: "work", result, code: { mergedAt: 5 } };
  assert.deepEqual(resultFacts(over as unknown as Team), ["검사 통과", "다른 AI가 확인함"]);
});

test("what an AI wrote loses its marks, and nothing that only looks like one", () => {
  for (const [written, shown] of [
    ["**검색**이 `0.4초`에서 **0.1초**로", "검색이 0.4초에서 0.1초로"],
    ["## 결과\n[안내서](docs/guide.md)를 고쳤습니다", "결과\n안내서를 고쳤습니다"],
    ["- `npm test`\n- **`npm run build`**", "- npm test\n- npm run build"],
    ["```sh\nnpm test\n```", "\nnpm test\n"],
    ["끝이 잘린 **굵은 글", "끝이 잘린 굵은 글"],
    ["끝이 잘린 [안내서](docs/gui…", "끝이 잘린 안내서"],
  ])
    assert.equal(withoutMarks(written), shown);
  for (const same of [
    "src/**/*.ts와 test/**/*.ts",
    "a ** b, 2**10",
    "C# 12 - 3 = 9",
    "__init__.py",
  ])
    assert.equal(withoutMarks(same), same);
});
