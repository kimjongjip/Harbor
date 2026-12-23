import test from "node:test";
import assert from "node:assert/strict";
import { teamInput } from "../server/teams-router";
import {
  defaultSettings,
  newRow,
  placeName,
  places,
  readDraft,
  readStarts,
  remember,
  samePlace,
  settingsFor,
  startInput,
  tooLong,
  untilTime,
  type SavedStart,
} from "./team-start";

const place = { hostId: "local", cwd: "C:\\work\\sample-app" };
const other = { hostId: "server", cwd: "/data/other" };

test("a goal alone starts a team with the usual limits and no more", () => {
  assert.deepEqual(startInput({ goal: "  고쳐 줘\n", place, settings: defaultSettings() }, 0), {
    goal: "고쳐 줘",
    hostId: "local",
    cwd: "C:\\work\\sample-app",
    access: "full",
    limits: { members: 6, atOnce: 4, keep: { claude: 20, codex: 20 } },
  });
});

test("everything the user chose is sent", () => {
  const input = startInput(
    {
      goal: "고쳐 줘",
      place,
      settings: {
        ...defaultSettings(),
        members: 3,
        atOnce: 8,
        keep: 0,
        until: "180",
        check: " npm test ",
        access: "read",
        rules: " 의존성은 그대로 ",
      },
    },
    1000,
  );
  assert.deepEqual(input.limits, {
    members: 3,
    atOnce: 3,
    keep: { claude: 0, codex: 0 },
    until: 1000 + 180 * 60000,
  });
  assert.equal(input.check, "npm test");
  assert.equal(input.rules, "의존성은 그대로");
  assert.equal(input.access, "read");
  assert.equal(input.leader, undefined);
  assert.equal(input.members, undefined);
  assert.deepEqual(teamInput.parse(input), input, "Harbor takes it as it is");
});

test("a leader alone still puts the team together; more rows are the team", () => {
  const leader = { ...newRow("leader", "codex"), model: "m-1", effort: "high", duty: "ignored" };
  const only = startInput(
    { goal: "g", place, settings: { ...defaultSettings(), crew: [leader] } },
    0,
  );
  assert.deepEqual(only.leader, { provider: "codex", model: "m-1", effort: "high" });
  assert.equal(only.members, undefined);
  const long = "색인을 두 가지 방법으로 만들어 속도와 크기를 재고 표로 비교하기";
  const crew = [
    leader,
    { ...newRow("maker", "claude"), duty: " 색인 만들기 " },
    newRow("critic", "antigravity"),
    { ...newRow("experimenter", "codex"), duty: long },
  ];
  const team = startInput(
    { goal: "g", place, settings: { ...defaultSettings(), members: 2, atOnce: 4, crew } },
    0,
  );
  assert.deepEqual(team.members?.slice(0, 2), [
    { role: "maker", job: "색인 만들기", duty: "색인 만들기", provider: "claude" },
    { role: "critic", provider: "antigravity" },
  ]);
  assert.equal(team.members?.[2].job, "색인을 두 가지 방법으로 만들어 속도와…");
  assert.equal(team.members?.[2].duty, long);
  assert.equal(team.limits?.members, 4, "the limit holds everybody the user named");
  assert.equal(team.limits?.atOnce, 4);
  assert.deepEqual(teamInput.parse(team), team, "Harbor takes it as it is");
});

test("an end is a time from now or a date the user picked", () => {
  assert.equal(untilTime("", 5), undefined);
  assert.equal(untilTime("60", 5), 5 + 3600000);
  assert.equal(untilTime("2026-12-24T09:30", 5), new Date(2026, 11, 24, 9, 30).getTime());
  assert.equal(untilTime("someday", 5), undefined);
});

test("a project keeps its settings, and another one does not inherit its check", () => {
  const mine = { ...defaultSettings(), atOnce: 2, check: "npm test", rules: "빠르게", until: "60" };
  let saved = remember([], { place, settings: mine });
  assert.deepEqual(saved[0].settings, mine);
  const back = settingsFor(
    saved,
    other,
    { hostId: "local", cwd: "c:/work/sample-app/" },
    defaultSettings(),
  );
  assert.equal(back.check, "npm test");
  const away = settingsFor(saved, place, other, mine);
  assert.deepEqual([away.check, away.rules, away.atOnce], ["", "", 2]);
  // What the user has just typed is not taken away.
  const typed = settingsFor(saved, place, other, { ...mine, check: "make test" });
  assert.equal(typed.check, "make test");
  saved = remember(saved, { place: other, settings: { ...mine, until: "2026-12-24T09:30" } });
  assert.deepEqual(
    saved.map((s) => s.place),
    [other, place],
  );
  assert.equal(saved[0].settings.until, "", "a date is for one team only");
  saved = remember(saved, { place, settings: defaultSettings() });
  assert.equal(saved.length, 2);
  assert.equal(saved[0].settings.check, "");
  for (let n = 0; n < 30; n++)
    saved = remember(saved, { place: { hostId: "local", cwd: `/p/${n}` }, settings: mine });
  assert.equal(saved.length, 20);
});

test("places are compared as folders, not as text", () => {
  assert.ok(samePlace(place, { hostId: "local", cwd: "c:/Work/sample-app/" }));
  assert.ok(!samePlace(other, { hostId: "server", cwd: "/data/Other" }));
  assert.ok(!samePlace(place, { ...place, hostId: "server" }));
  assert.ok(samePlace({ hostId: "h", cwd: "/" }, { hostId: "h", cwd: "/" }));
  assert.equal(placeName("C:\\work\\sample-app\\"), "sample-app");
  assert.equal(placeName("/data/other"), "other");
  assert.equal(placeName("~"), "~");
  assert.deepEqual(
    places(
      [place],
      [{ hostId: "local", cwd: "C:/work/sample-app" }, other],
      [
        { hostId: "", cwd: "/x" },
        { hostId: "local", cwd: " " },
      ],
    ),
    [place, other],
  );
});

test("a text that is too long is told and never cut", () => {
  const letters = (n: number) => "가".repeat(n);
  const settings = { ...defaultSettings(), rules: letters(8000), check: letters(1000) };
  const most = { goal: ` ${letters(20000)}\n`, place, settings };
  assert.equal(tooLong({ goal: most.goal, ...settings }), "");
  assert.ok(teamInput.safeParse(startInput(most, 0)).success, "Harbor takes as much");
  assert.equal(
    tooLong({ goal: letters(23411), ...settings }),
    "목표는 20,000자까지인데 지금 23,411자입니다.",
  );
  assert.equal(tooLong({ rules: letters(8001) }), "조건은 8,000자까지인데 지금 8,001자입니다.");
  assert.match(tooLong({ check: letters(1001) }), /^검사 명령은 1,000자까지/);
  assert.match(
    tooLong({ crew: [{ duty: "" }, { duty: letters(201) }] }),
    /^맡을 일은 200자까지인데 지금 201자/,
  );
  // It is all there when the window opens again.
  const draft = { goal: letters(23411), place, settings: { ...settings, rules: letters(9000) } };
  assert.deepEqual(readDraft(JSON.stringify(draft)), draft);
});

test("saved settings of another version cannot break the form", () => {
  assert.deepEqual(readStarts(null), []);
  assert.deepEqual(readStarts("{oops"), []);
  assert.deepEqual(readStarts('{"a":1}'), []);
  const [start] = readStarts(
    JSON.stringify([
      {
        place,
        settings: {
          members: 99,
          atOnce: "4",
          keep: -3,
          access: "root",
          check: 5,
          crew: [
            { role: "leader", provider: "claude" },
            { role: "boss", provider: "claude" },
            null,
          ],
        },
      },
      { place: { hostId: "", cwd: "" }, settings: {} },
    ] satisfies unknown[]),
  );
  const { crew, ...rest } = start.settings;
  assert.deepEqual(rest, defaultSettings());
  assert.equal(crew?.length, 1);
  // Without a leader in front the rows make no team.
  const saved: unknown = [{ place, settings: { crew: [{ role: "maker", provider: "codex" }] } }];
  assert.equal(readStarts(JSON.stringify(saved))[0].settings.crew, undefined);
  const draft = { goal: "적던 글", place, settings: defaultSettings() };
  assert.deepEqual(readDraft(JSON.stringify(draft)), draft);
  assert.equal(readDraft("null"), undefined);
  assert.equal(readDraft('{"goal":"x"}'), undefined);
  const again: SavedStart[] = readStarts(JSON.stringify(readStarts(JSON.stringify([draft]))));
  assert.deepEqual(again[0].place, place);
});
