import assert from "node:assert/strict";
import test from "node:test";
import { idleGroups } from "./crew-poses";
import { bubblePlaces, keepOrder, sceneLayout } from "./team-scene-layout";
import { sceneMember } from "./team-scene-member";
import { TEAM_MEMBERS_MAX, type Team, type TeamEvent, type TeamMember } from "../shared/team";

const EM = 15;
const names = Array.from({ length: TEAM_MEMBERS_MAX }, (_, i) => `m${i}`);
const now = 1_800_000_000_000;
/** The first `desks` of `count` at work, the others at their break. */
function office(count: number, desks: number, width: number, height = 700, em = EM) {
  const resting = names.slice(desks, count);
  const groups = idleGroups(
    resting.map((id) => ({ id, since: 0 })),
    now + count * 90_000,
  );
  return sceneLayout({ desks: names.slice(0, desks), resting, groups, width, height, em });
}

test("everybody has a place of its own in the office, for a team of any size at any width", () => {
  for (const [em, height] of [
    [13, 340],
    [EM, 500],
    [18, 700],
  ])
    for (let width = 300; width <= 2400; width += 35)
      for (let count = 1; count <= names.length; count++) {
        const rooms = names
          .slice(0, count + 1)
          .map((_, desks) => office(count, desks, width, height, em));
        const first = rooms[0];
        for (const [desks, room] of rooms.entries()) {
          const what = `${count} members, ${desks} at work, ${width} px`;
          assert.equal(!room, !first, what);
          if (!room || !first) continue;
          assert.ok(room.height <= height, what);
          // Nothing grows or shrinks when somebody goes from work to a break.
          assert.deepEqual(
            [room.cell, room.figure, room.place, room.height, room.rows],
            [first.cell, first.figure, first.place, first.height, first.rows],
            what,
          );
          const places = names.slice(0, count).map((id) => ({ id, ...room.at[id] }));
          for (const [i, one] of places.entries()) {
            assert.ok(one.x >= 0 && one.x + room.cell <= width, `${what}: ${one.id} at ${one.x}`);
            assert.ok(one.y > 0 && one.y + room.place <= room.height, what);
            for (const other of places.slice(i + 1))
              assert.ok(
                one.row !== other.row || Math.abs(one.x - other.x) >= room.cell,
                `${what}: ${one.id} and ${other.id}`,
              );
          }
          const { corner } = room;
          assert.equal(!!corner, desks < count, what);
          for (const one of places) {
            const inside = !!corner && one.x >= corner.x && one.x < corner.x + corner.width;
            assert.equal(inside, Number(one.id.slice(1)) >= desks, `${what}: ${one.id}`);
            if (inside) assert.ok(one.y + room.place <= corner.y + corner.height, what);
          }
          for (const group of room.groups)
            for (const [i, id] of group.ids.entries())
              assert.deepEqual(room.at[id], {
                x: group.x + i * room.cell,
                y: group.y,
                row: group.row,
              });
        }
      }
});
test("an office as large as the room allows, and a list where it could not be read", () => {
  /** The rows, and about how wide a figure is. */
  const sizes = (count: number, width: number, height: number) => {
    const room = office(count, count >> 1, width, height);
    return room && [room.rows, Math.round(room.figure / 10) * 10];
  };
  // The figures grow with the room and stop before they fill it.
  assert.deepEqual(sizes(4, 540, 460), [1, 110]);
  assert.deepEqual(sizes(4, 980, 400), [1, 210]);
  assert.deepEqual(sizes(1, 1600, 700), [1, 210]);
  // Another row only when they are much larger then, and when there is height for it.
  assert.deepEqual(sizes(5, 540, 460), [1, 90]);
  assert.deepEqual(sizes(6, 540, 460), [2, 110]);
  assert.deepEqual(sizes(12, 1150, 500), [2, 130]);
  assert.deepEqual(sizes(12, 1150, 400), [1, 90]);
  assert.deepEqual(sizes(12, 540, 700), [3, 90]);
  // Too low, too narrow, too many.
  assert.equal(sizes(6, 540, 340), undefined);
  assert.equal(sizes(4, 480, 190), undefined);
  assert.equal(sizes(12, 540, 460), undefined);
  assert.equal(sizes(24, 1150, 500), undefined);
});
test("who stays at work keeps the place among the others", () => {
  assert.deepEqual(keepOrder([], ["a", "b", "c"]), ["a", "b", "c"]);
  const had = ["a", "b", "c"];
  assert.equal(keepOrder(had, ["c", "a", "b"]), had);
  assert.deepEqual(keepOrder(had, ["d", "c", "a"]), ["a", "c", "d"]);
});

test("a bubble is over the head of the one who speaks and covers no other", () => {
  const long = "표에 빠진 값이 세 군데 있어서 원본을 다시 보고 있습니다. 오늘 안에 끝내겠습니다.";
  for (let width = 420; width <= 1700; width += 40)
    for (let count = 1; count <= names.length; count++) {
      const room = office(count, Math.ceil(count * 0.7), width);
      if (!room) continue;
      for (let from = 0; from + 1 < Math.max(2, count); from++) {
        const words = names.slice(from, Math.min(count, from + 3)).map((member, i) => ({
          id: `${i}`,
          member,
          text: ["네", long, "좋습니다. 먼저 잽니다."][(i + from) % 3],
          to: i ? names[from] : "all",
        }));
        const bubbles = bubblePlaces(words, room, width, EM * 0.8667);
        const what = `${count} members, ${width} px, from ${from}`;
        const boxes = words.map((one) => ({ ...bubbles[one.id], ...room.at[one.member] }));
        for (const [i, box] of boxes.entries()) {
          assert.ok(box.left >= 0 && box.left + box.width <= width, what);
          const head = box.x + room.cell / 2;
          assert.ok(Math.abs(box.left + box.tail - head) <= 1, `${what}: point`);
          assert.ok(box.tail >= 12 && box.tail <= box.width - 12, `${what}: over its head`);
          assert.ok(box.bottom < box.y + room.figure * 0.06 && box.width >= 44, what);
          for (const other of boxes.slice(i + 1))
            assert.ok(
              box.row !== other.row ||
                box.left + box.width < other.left ||
                other.left + other.width < box.left,
              `${what}: two bubbles`,
            );
        }
      }
    }
});
test("a small arrow points to the one it is for", () => {
  const room = sceneLayout({
    desks: names.slice(0, 4),
    resting: [],
    groups: [],
    width: 420,
    height: 700,
    em: EM,
  })!;
  assert.equal(room.rows, 2);
  const towards = (member: string, to: string) =>
    bubblePlaces([{ id: "1", member, text: "네", to }], room, 420, EM)["1"].towards;
  assert.equal(towards("m0", "m2"), 0);
  assert.equal(towards("m2", "m0"), 180);
  assert.equal(towards("m0", "m1"), 90);
  assert.equal(towards("m1", "m0"), -90);
  assert.equal(towards("m0", "all"), undefined);
  assert.equal(towards("m0", "user"), undefined);
});

const member = (more: Partial<TeamMember> = {}): TeamMember => ({
  id: "m1",
  name: "가온",
  role: "maker",
  job: "색인 만들기",
  duty: "",
  provider: "codex",
  animal: "fox",
  outfit: 2,
  state: "asleep",
  place: { kind: "folder" } as unknown as TeamMember["place"],
  cwd: "C:/work",
  turns: 1,
  workedMs: 0,
  tokens: { input: 0, cached: 0, output: 0 },
  joinedAt: 1000,
  addedBy: "user",
  ...more,
});
const other = member({ id: "m2", name: "나래", role: "leader", animal: "cat", outfit: 0 });
const team = (more: Partial<Team> = {}) =>
  ({
    status: "working",
    members: [member(), other],
    questions: [],
    opinions: [],
    gatherings: [],
    ...more,
  }) as unknown as Team;
const view = (who: Partial<TeamMember>, more: Partial<Team> = {}, last?: Partial<TeamEvent>) =>
  sceneMember(
    team(more),
    member(who),
    undefined,
    last && ({ seq: 7, at: now - 1000, who: "m1", kind: "say", ...last } as TeamEvent),
    now,
  );

test("what a member does is what its CLI shows, short enough for its place", () => {
  const doing = (text: string) => {
    const { look, scene, doing } = view({ state: "working", doing: text });
    return [look, scene, doing];
  };
  assert.deepEqual(doing("src/client/TeamScene.tsx 고치는 중"), [
    "working",
    "write",
    "TeamScene.tsx 고치는 중",
  ]);
  assert.deepEqual(doing("C:\\work\\shop\\index.ts 읽는 중"), [
    "working",
    "read",
    "index.ts 읽는 중",
  ]);
  assert.deepEqual(doing("docs.python.org/3/library/re.html 읽는 중"), [
    "working",
    "read",
    "docs.python.org 읽는 중",
  ]);
  assert.deepEqual(doing("npm test 실행 중"), ["working", "run", "npm test 실행 중"]);
  assert.deepEqual(doing("node --test tests/word-list.ts 실행 중"), [
    "working",
    "run",
    "node -\u2060-\u2060test word-list.ts 실행 중",
  ]);
  assert.deepEqual(doing("그림 만드는 중"), ["working", "type", "그림 만드는 중"]);
  assert.deepEqual(doing("src에서 색인 찾는 중"), ["working", "search", "src에서 색인 찾는 중"]);
  assert.deepEqual(doing("생각하는 중"), ["thinking", undefined, undefined]);
  assert.equal(view({ state: "working" }).look, "thinking");
});
test("the newest state counts, not the one the team was loaded with", () => {
  const live = { state: "working", doing: "npm test 실행 중" } as const;
  assert.equal(sceneMember(team(), member(), live, undefined, now).look, "working");
});
test("a member that needs the user calls", () => {
  assert.equal(view({ waitsFor: "user" }).look, "calling");
  const asked = { id: "Q1", member: "m1", state: "open" } as unknown as Team["questions"][number];
  assert.equal(
    view({ state: "working", doing: "표 읽는 중" }, { questions: [asked] }).look,
    "calling",
  );
  assert.equal(
    view({}, { questions: [{ ...asked, state: "answered" }] as Team["questions"] }).look,
    "asleep",
  );
  assert.equal(
    view({}, { questions: [{ ...asked, member: "m2" }] as Team["questions"] }).look,
    "asleep",
  );
});
test("a break says whom it waits for; a finished, paused or stopped team looks so", () => {
  assert.equal(view({}).doing, undefined);
  assert.equal(view({ waitsFor: "m2" }).doing, "나래의 답을 기다림");
  assert.equal(view({ state: "queued" }).look, "queued");
  assert.deepEqual(
    [
      view({ state: "failed", error: "연결이 끊겼습니다." }).look,
      view({ state: "failed", error: "끊김" }).doing,
    ],
    ["failed", "끊김"],
  );
  const done = view({ lastAt: 5000 }, { status: "done", endedAt: 9000 });
  assert.deepEqual([done.look, done.since], ["done", 9000]);
  assert.equal(view({}, { status: "paused" }).look, "paused");
  assert.equal(
    view({ state: "working", doing: "표 읽는 중" }, { status: "paused" }).look,
    "working",
  );
  assert.deepEqual(
    [view({}, { status: "stopped" }).look, view({}, { status: "stopped" }).doing],
    ["paused", "그만둠"],
  );
  assert.equal(view({ lastAt: 5000 }).since, 5000);
  assert.equal(view({}).since, 1000);
});
test("words stand over a head for a while, without the marks of their text", () => {
  const says = (last: Partial<TeamEvent>) => view({}, {}, last).says;
  assert.deepEqual(
    says({ to: "m2", text: "**색인**은 `src/a.ts`에\n[있습니다](https://a.example)." }),
    {
      id: "7",
      text: "색인은 src/a.ts에 있습니다.",
      to: "m2",
    },
  );
  assert.equal(
    says({ text: "## 결과\n- 2 * 3 * 4번 잼\n> 평균 | 80ms\n```ts\nconst a = 1;\n```" })!.text,
    "결과 2 * 3 * 4번 잼 평균 80ms const a = 1;",
  );
  assert.deepEqual(says({ text: "모두 보세요" }), { id: "7", text: "모두 보세요" });
  assert.equal(says({ text: "오래된 말", at: now - 60_000 }), undefined);
  assert.equal(says({ text: "가".repeat(900) })!.text.length, 240);
  assert.equal(view({}).says, undefined);
});
test("a question stands over a head only as long as it waits for an answer", () => {
  const says = (state: string) =>
    view(
      {},
      { questions: [{ id: "Q1", member: "m1", state }] as Team["questions"] },
      { kind: "question", what: "asked", ref: "Q1", text: "어디에 둘까요?" },
    ).says;
  assert.equal(says("open")!.text, "어디에 둘까요?");
  assert.equal(says("answered"), undefined);
  assert.equal(says("gone"), undefined);
});
