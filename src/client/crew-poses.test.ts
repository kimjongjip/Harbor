import assert from "node:assert/strict";
import test from "node:test";
import { castAgents, crewCharacters } from "./crew-figure";
import { breakCaption, crewBreaks, idleGroups, idlePose } from "./crew-poses";
import { crewDeskScene } from "./CrewCharacter";
import { crewDemoFrame } from "./CrewDemo";

const MINUTE = 60_000;
/** What a figure does from second to second, as [pose, seconds] one after the other. */
function day(seed: string, kind: (typeof crewCharacters)[number], minutes: number) {
  const parts: [string, number][] = [];
  for (let s = 0; s < minutes * 60; s++) {
    const pose = idlePose(seed, s * 1000, kind);
    if (parts.at(-1)?.[0] === pose) parts.at(-1)![1]++;
    else parts.push([pose, 1]);
  }
  return parts;
}

test("a break begins with a coffee and then brings something else every 30 to 60 seconds", () => {
  for (const kind of crewCharacters)
    for (let i = 0; i < 40; i++) {
      const parts = day(`agent-${i}`, kind, 6);
      assert.equal(parts[0][0], "coffee");
      assert.ok(parts[0][1] >= 40 && parts[0][1] <= 100, `${kind} ${i}: ${parts[0]}`);
      for (const [pose, seconds] of parts.slice(1, -1))
        assert.ok(seconds >= 30 && seconds <= 60, `${kind} ${i}: ${pose} for ${seconds} s`);
      // In six minutes one sees at least five different things.
      assert.ok(new Set(parts.map(([pose]) => pose)).size >= 5, `${kind} ${i}: ${parts}`);
    }
});
test("after six minutes a figure sleeps, and gets up for a while now and then", () => {
  for (const kind of crewCharacters)
    for (let i = 0; i < 20; i++) {
      const seed = `agent-${i}`;
      assert.equal(idlePose(seed, 6 * MINUTE, kind), "nap");
      let asleep = 0,
        awake = new Set<string>();
      for (let s = 6 * 60; s < 90 * 60; s++) {
        const pose = idlePose(seed, s * 1000, kind);
        if (pose === "nap") asleep++;
        else awake.add(pose);
      }
      assert.ok(asleep / (84 * 60) > 0.75, `${kind} ${i} sleeps ${asleep} s`);
      assert.ok(awake.size >= 5, `${kind} ${i}: ${[...awake]}`);
    }
});
test("the same figure does the same at the same time, others do other things", () => {
  const at = 3 * MINUTE;
  assert.equal(idlePose("a", at, "cat"), idlePose("a", at, "cat"));
  const now = new Set(Array.from({ length: 30 }, (_, i) => idlePose(`a${i}`, at, "cat")));
  assert.ok(now.size >= 5, [...now].join());
});
test("each pose of a break has a line of its own", () => {
  for (const kind of crewCharacters) {
    const lines = crewBreaks.map((pose) => breakCaption(pose, kind));
    assert.equal(new Set(lines).size, crewBreaks.length);
    assert.ok(lines.every((line) => /있어요$/.test(line)));
  }
  assert.equal(new Set(crewCharacters.map((kind) => breakCaption("habit", kind))).size, 7);
});

test("at most two groups play, each with people that rest for a while", () => {
  const now = 1_800_000_000_000;
  const seen = new Set<string>();
  for (let count = 0; count <= 16; count++) {
    let played = 0;
    for (let round = 0; round < 40; round++) {
      const time = now + round * 90_000;
      const resting = Array.from({ length: count }, (_, i) => ({ id: `m${i}`, since: now - 1e7 }));
      const groups = idleGroups(resting, time);
      assert.deepEqual(idleGroups([...resting].reverse(), time + 60_000), groups, "same round");
      assert.ok(groups.length <= 2);
      const ids = groups.flatMap((group) => group.ids);
      assert.equal(new Set(ids).size, ids.length, "nobody plays twice");
      for (const { play, ids } of groups) {
        seen.add(play);
        assert.ok(ids.length >= 2 && ids.length <= (play === "gym" ? 4 : play === "chat" ? 3 : 2));
      }
      played += groups.length;
    }
    // Often, but not always: each has also something to do alone.
    const most = count < 2 ? 0 : count < 4 ? 40 : 80;
    assert.ok(played >= most * 0.6 && (!most || played < most), `${count}: ${played} groups`);
  }
  assert.deepEqual([...seen].sort(), ["catch", "chat", "gym", "pingpong"]);
});
test("who has just come to rest has a coffee before it is asked to play", () => {
  const began = 20_000_000 * 90_000;
  const rested = [
    { id: "a", since: began - 60_000 },
    { id: "b", since: began - 39_000 },
    { id: "c", since: began + 10_000 },
  ];
  for (let s = 0; s < 90; s += 5) assert.deepEqual(idleGroups(rested, began + s * 1000), []);
});

test("the desk shows what a CLI says it does", () => {
  const scenes: [string | undefined, string][] = [
    ["Read", "read"],
    ["WebFetch", "read"],
    ["read_file", "read"],
    ["Grep", "read"],
    ["코드 검토", "read"],
    ["Edit", "write"],
    ["MultiEdit", "write"],
    ["파일 수정", "write"],
    ["Bash", "test"],
    ["명령 실행", "test"],
    ["Run checks", "test"],
    ["thread pool", "code"],
    ["", "code"],
    [undefined, "code"],
  ];
  for (const [activity, scene] of scenes) assert.equal(crewDeskScene(activity), scene, activity);
});
test("everybody in the list keeps its animal", () => {
  const people = (ids: string) => [...ids].map((id) => ({ id, role: id }));
  const animals = (cast: ReturnType<typeof castAgents>) =>
    Object.fromEntries(cast.map((one) => [one.id, one.kind]));
  const first = castAgents([], people("abc"));
  assert.deepEqual(animals(first), { a: "cat", b: "robot", c: "fox" });
  assert.equal(castAgents(first, people("abc")), first, "nothing new, nothing drawn");
  // One goes, one comes in front of the others.
  const next = castAgents(first, people("xbc"));
  assert.equal(animals(next).b, "robot");
  assert.equal(animals(next).c, "fox");
  assert.equal(animals(next).x, "cat");
  assert.equal(new Set(castAgents([], people("abcdefg")).map((one) => one.kind)).size, 7);
  // A list without ids: the row of a role that got a new text is still the same helper.
  const row = (role: string, text: string) => ({ id: `${role}\n${text}`, role });
  const rows = castAgents(
    [],
    [row("reviewer", "one"), row("writer", "two"), row("writer", "three")],
  );
  const later = castAgents(rows, [
    row("writer", "three"),
    row("reviewer", "new"),
    row("writer", "x"),
  ]);
  assert.deepEqual(
    later.map((one) => one.kind),
    ["fox", "cat", "robot"],
  );
});
test("the demo shows every state and in the end every kind of break", () => {
  const poses = new Set<string | undefined>();
  for (let frame = 0; frame < 24; frame++) {
    const team = crewDemoFrame(frame, "dog");
    assert.equal(team.length, 8);
    assert.deepEqual(
      team.map((one) => one.leader),
      [true, ...Array(7).fill(false)],
    );
    assert.ok(team.some((one) => one.state === "working"));
    for (const { state, pose, character } of team) {
      assert.equal(character, "dog");
      assert.equal(!!pose, state === "idle");
      if (pose) poses.add(pose);
    }
  }
  assert.deepEqual([...poses].sort(), [...crewBreaks].sort());
});
