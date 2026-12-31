import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { castAgents, crewCharacters, crewEdition, crewOf } from "./crew-cast";
import {
  crewFrame,
  crewScores,
  idleGroups,
  restPose,
  statePose,
  workPose,
  type CrewPose,
} from "./crew-poses";
import { FRAME_HEIGHT, FRAME_WIDTH } from "./CrewCharacter";
import { crewGallery } from "./CrewDemo";

const MINUTE = 60_000;
const poses = Object.keys(crewScores) as CrewPose[];

test("there is a strip of four pictures for everybody and everything they do, and nothing else", () => {
  const files = crewCharacters.flatMap((kind) => [
    `${kind}-face.webp`,
    ...poses.map((pose) => `${kind}-${pose}.webp`),
  ]);
  assert.deepEqual(readdirSync("public/crew").sort(), files.sort());
  let all = 0;
  const edition = createHash("sha256");
  for (const file of files.sort()) {
    const bytes = readFileSync(`public/crew/${file}`);
    all += bytes.length;
    edition.update(file).update(bytes);
    // The extended form, the one with transparency, begins with the size.
    assert.equal(bytes.toString("latin1", 8, 16), "WEBPVP8X", file);
    const size = [bytes.readUIntLE(24, 3) + 1, bytes.readUIntLE(27, 3) + 1];
    assert.deepEqual(size, file.endsWith("-face.webp") ? [96, 96] : [FRAME_WIDTH * 4, FRAME_HEIGHT]);
  }
  assert.ok(all < 6_000_000, `${all} bytes`);
  assert.equal(crewEdition, edition.digest("hex").slice(0, 8), "the pictures have changed");
});
test("a strip is shown in the order and for the time that its score says", () => {
  for (const pose of poses) {
    const score = crewScores[pose];
    const shown = new Set<number>();
    for (let i = 0; i < score.length; i += 2) {
      assert.ok(score[i] >= 0 && score[i] <= 3, pose);
      assert.notEqual(score[i], score[i + 2], `${pose}: the same picture twice`);
      assert.equal(score[i + 1] % 60, 0, pose);
      shown.add(score[i]);
    }
    assert.ok(shown.size >= 3, `${pose}: ${[...shown]}`);
  }
  assert.deepEqual(crewFrame([0, 120, 2, 240], 0), [0, 120]);
  assert.deepEqual(crewFrame([0, 120, 2, 240], 119), [0, 1]);
  assert.deepEqual(crewFrame([0, 120, 2, 240], 120), [2, 240]);
  assert.deepEqual(crewFrame([0, 120, 2, 240], 3600 + 200), [2, 160]);
});

test("a break looks like the time it has taken", () => {
  const at = (minutes: number) =>
    [...new Set(Array.from({ length: 40 }, (_, i) => restPose(`agent-${i}`, minutes * MINUTE)))].sort();
  assert.deepEqual(at(0), ["stretch"]);
  assert.deepEqual(at(0.9), ["stretch"]);
  assert.deepEqual(at(1), ["coffee"]);
  assert.deepEqual(at(5), ["phone", "snack"]);
  assert.deepEqual(at(20), ["book", "game", "plant"]);
  assert.deepEqual(at(45), ["doze"]);
  assert.deepEqual(at(90), ["nap"]);
  assert.deepEqual(at(5 * 60), ["bed"]);
  assert.deepEqual(at(25 * 60), ["holiday"]);
  assert.deepEqual(at(40 * 24 * 60), ["holiday"]);
  // A clock that is a little behind the server's.
  assert.deepEqual(at(-0.05), ["stretch"]);
});
test("one figure does everything in its turn, and changes seldom", () => {
  for (let i = 0; i < 40; i++) {
    const seen: CrewPose[] = [];
    for (let s = 0; s < 26 * 3600; s += 30) {
      const pose = restPose(`agent-${i}`, s * 1000);
      if (seen.at(-1) !== pose) seen.push(pose);
    }
    assert.equal(new Set(seen).size, seen.length, "nothing twice");
    assert.equal(seen.length, 11);
  }
});

test("somebody at work does what its CLI says", () => {
  const does: [string | undefined, CrewPose][] = [
    ["Read", "read"],
    ["WebFetch", "read"],
    ["read_file", "read"],
    ["코드 검토", "read"],
    ["Grep", "search"],
    ["WebSearch", "search"],
    ["codebase_search", "search"],
    ["Edit", "write"],
    ["MultiEdit", "write"],
    ["파일 수정", "write"],
    ["Bash", "run"],
    ["PowerShell", "run"],
    ["명령 실행", "run"],
    ["Run checks", "run"],
    ["harbor_ask", "talk"],
    ["TodoWrite", "write"],
    ["Update Plan", "write"],
    ["생각하는 중", "think"],
    ["thread pool", "type"],
    ["", "type"],
    [undefined, "type"],
  ];
  for (const [words, pose] of does) assert.equal(workPose(words), pose, words);
  assert.equal(statePose("working", "Read"), "read");
  assert.equal(statePose("waiting", "Read"), "call");
  assert.equal(statePose("completed"), "cheer");
  assert.equal(statePose("failed"), "oops");
  assert.equal(statePose("stopped"), "coffee");
});
test("the preview shows everything that one of them does alone", () => {
  const shown = crewGallery.flatMap(([, list]) => list.map(([pose]) => pose));
  assert.equal(new Set(shown).size, shown.length);
  assert.deepEqual(
    [...shown, "walk", "pingpong", "chat"].sort(),
    [...poses].sort(),
  );
  const [, rests] = crewGallery.at(-1)!;
  assert.deepEqual(
    rests.map(([, since]) => since),
    ["방금", "1분", "5분", "5분", "15분", "15분", "15분", "40분", "1시간", "4시간", "하루 넘게"],
  );
});

test("at most two groups play, each with people that rest for a while", () => {
  const now = 1_800_000_000_000;
  const seen = new Set<string>();
  for (let count = 0; count <= 16; count++) {
    let played = 0;
    for (let round = 0; round < 40; round++) {
      const time = now + round * 90_000;
      const resting = Array.from({ length: count }, (_, i) => ({
        id: `m${i}`,
        since: time - 5 * MINUTE,
      }));
      const groups = idleGroups(resting, time);
      assert.deepEqual(idleGroups([...resting].reverse(), time + 60_000), groups, "same round");
      assert.ok(groups.length <= 2);
      const ids = groups.flatMap((group) => group.ids);
      assert.equal(new Set(ids).size, ids.length, "nobody plays twice");
      for (const { play, ids } of groups) {
        seen.add(play);
        assert.ok(ids.length >= 2 && ids.length <= (play === "chat" ? 3 : 2));
      }
      played += groups.length;
    }
    // Often, but not always: each has also something to do alone.
    const most = count < 2 ? 0 : count < 4 ? 40 : 80;
    assert.ok(played >= most * 0.6 && (!most || played < most), `${count}: ${played} groups`);
  }
  assert.deepEqual([...seen].sort(), ["chat", "pingpong"]);
});
test("who has just come to rest is not asked to play, and nobody is woken for it", () => {
  const began = 20_000_000 * 90_000;
  const alone = (since: number[]) => {
    const resting = since.map((ago, i) => ({ id: `m${i}`, since: began - ago }));
    for (let s = 0; s < 90; s += 5) assert.deepEqual(idleGroups(resting, began + s * 1000), []);
  };
  alone([60_000, 39_000, -10_000]);
  alone([60_000, 40 * MINUTE, 300 * MINUTE]);
});

test("each AI has a character of its own, and everybody in a list keeps its animal", () => {
  assert.deepEqual(crewOf, { claude: "cat", codex: "robot", antigravity: "fox" });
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
