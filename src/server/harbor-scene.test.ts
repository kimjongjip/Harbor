import assert from "node:assert/strict";
import test from "node:test";
import { drawHarbor, lightAt, nightAt, type Scene, type SceneLane } from "../shared/harbor-scene.js";
import { drawingSvg, textWidth, type Shape } from "../shared/journal-figure.js";
import { journalCalmScene, journalDayScene, journalWeekScene } from "../shared/journal-scene.js";
import type { JournalDay } from "../shared/journal.js";

const HOUR = 3_600_000;
const at = (hour: number, date = "2026-12-22") => new Date(`${date}T00:00:00`).getTime() + hour * HOUR;
const lanes: SceneLane[] = [
  { name: "학습률 비교", note: "Claude Code", sail: "claude", spans: [[at(9.1), at(11)], [at(11), at(11.4), "wait"], [at(13), at(14.4)]], state: "working", end: "일하는 중" },
  { name: "아주 긴 이름을 가진 터미널이라서 다 쓸 수 없는 것", note: "Codex", sail: "codex", spans: [[at(10), at(10.01)]], end: "1분" },
  { name: "배포", sail: "antigravity", spans: [[at(12), at(14.4), "wait"]], state: "waiting", end: "답 기다림" },
];
const scene = (more: Partial<Scene> = {}): Scene => ({
  id: "s",
  width: 1100,
  from: at(9),
  to: at(15),
  now: at(14.4),
  sky: 180,
  marks: [9, 10, 11, 12, 13, 14, 15].map((hour) => ({ at: at(hour), label: `${hour}시` })),
  lanes,
  ...more,
});
const all = (shapes: (Shape | string)[]): Shape[] =>
  shapes.flatMap((shape) => (typeof shape === "string" ? [] : [shape, ...all(shape.in || [])]));

test("the light goes around the clock without a jump", () => {
  let before = lightAt(0);
  for (let hour = 0; hour <= 24; hour += 0.1) {
    const light = lightAt(Math.min(24, hour));
    for (const [name, color] of Object.entries(light)) {
      assert.match(color, /^#[0-9a-f]{6}$/);
      const change = [1, 3, 5].map((n) =>
        Math.abs(parseInt(color.slice(n, n + 2), 16) - parseInt(before[name as keyof typeof light].slice(n, n + 2), 16)),
      );
      assert.ok(Math.max(...change) < 26, `${name} at ${hour}`);
    }
    before = light;
  }
  assert.deepEqual(lightAt(24), lightAt(0));
  assert.deepEqual([0, 12, 23].map(nightAt), [1, 0, 1]);
});

test("the harbour shows the same day alike at every width, and nothing runs over", () => {
  for (const more of [
    {},
    { width: 390, narrow: true },
    { width: 320, narrow: true, now: at(9.2) },
    { width: 1700, pad: 290 },
    { width: 640, now: undefined },
    { plain: true, marks: [] },
    { lanes: [], now: at(9) },
  ] as Partial<Scene>[]) {
    const wanted = scene(more),
      drawing = drawHarbor(wanted);
    const name = JSON.stringify({ ...more, lanes: undefined });
    assert.equal(drawingSvg(drawing), drawingSvg(drawHarbor(wanted)), "the same picture every time");
    assert.doesNotMatch(drawingSvg(drawing), /NaN|undefined|Infinity/, name);
    assert.equal(drawing.tracks.length, wanted.lanes.length);
    const texts = all(drawing.shapes)
      .filter((shape) => shape.tag === "text")
      .map((shape) => {
        const size = Number(shape.at["font-size"]),
          wide = textWidth(String(shape.in![0]), size),
          x = Number(shape.at.x),
          left = { middle: x - wide / 2, end: x - wide }[String(shape.at["text-anchor"])] ?? x;
        return { text: shape.in![0], left, right: left + wide, y: Number(shape.at.y) };
      });
    for (const one of texts) {
      assert.ok(one.left >= -2 && one.right <= drawing.width + 2, `${name}: ${one.text}`);
      assert.ok(one.y <= drawing.height, `${name}: ${one.text}`);
      for (const other of texts)
        if (one !== other && one.y === other.y)
          assert.ok(one.right <= other.left + 1 || other.right <= one.left + 1, `${name}: ${one.text} / ${other.text}`);
    }
  }
});

test("the present is marked, and its hour gives way", () => {
  const texts = (now: number) =>
    all(drawHarbor(scene({ now })).shapes).flatMap((shape) => (shape.tag === "text" ? shape.in : []));
  assert.ok(texts(at(14.4)).includes("지금"));
  assert.ok(texts(at(14.4)).includes("14시"));
  assert.ok(!texts(at(14.05)).includes("14시"));
  assert.ok(!texts(at(20)).includes("지금"), "a past day has no present");
});

const day = (date: string, from: number, to: number, outcome: "done" | "ongoing" = "done"): JournalDay => ({
  date,
  from: at(0, date),
  to: at(23.8, date),
  writtenAt: at(23.9, date),
  provider: "claude",
  headline: ["한 일"],
  projects: [
    { name: "데모", projectId: "p1", summary: "", works: [{ title: "일", outcome, result: "" }], numbers: [], figures: [], left: [], spans: [[at(from, date), at(to, date)]] },
    { name: "조용한 것", summary: "", works: [], numbers: [], figures: [], left: [], spans: [] },
  ],
  decide: [],
  counts: { conversations: 1, files: 0, checks: 0, failed: 0 },
});
test("a page of the journal has the hours of its work, a week its seven days", () => {
  const one = journalDayScene(day("2026-12-22", 9.5, 10.2));
  assert.deepEqual([one.from, one.to], [at(9), at(12)], "never fewer than three hours");
  assert.deepEqual(one.lanes.map((lane) => [lane.name, lane.end, lane.state]), [["데모", "42분", undefined]]);
  const none = journalDayScene({ ...day("2026-12-22", 9, 10), projects: [] });
  assert.deepEqual([none.lanes, none.marks], [[], []]);
  assert.doesNotMatch(drawingSvg(drawHarbor({ ...none, id: "n", width: 900, sky: 100 })), /NaN/);
  const week = journalWeekScene("2026-12-21", [day("2026-12-23", 9, 10, "ongoing"), day("2026-12-22", 14, 15.5)]);
  assert.deepEqual(week.marks.map((mark) => mark.label), ["월 21", "화 22", "수 23", "목 24", "금 25", "토 26", "일 27"]);
  assert.deepEqual(week.lanes.map((lane) => [lane.name, lane.end, lane.state]), [["데모", "2시간 30분", "working"]]);
  const calm = journalCalmScene(at(23.8), "x");
  assert.ok(calm.now! < calm.to && calm.now! > calm.from);
});

test("on a past day the moon keeps clear of the lighthouse", () => {
  for (const more of [{ width: 1100 }, { width: 390, narrow: true }, { width: 800 }])
    for (let from = 0; from < 20; from++) {
      const wanted = scene({ from: at(from), to: at(Math.min(24, from + 14)), now: undefined, lanes: [], marks: [], ...more });
      const moons = drawHarbor(wanted).shapes.filter((shape) => shape.tag === "circle" && Number(shape.at.r) === 15);
      const lighthouse = wanted.width - (wanted.narrow ? 110 : 190);
      for (const moon of moons) assert.ok(Math.abs(Number(moon.at.cx) - lighthouse) >= 34);
    }
});
