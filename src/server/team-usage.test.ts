import assert from "node:assert/strict";
import test from "node:test";
import type { AccountQuota } from "../shared/host-insights.js";
import type { LimitReading } from "./team-ports.js";
import { createTeamUsage } from "./team-usage.js";

const minute = 60_000;
const hour = 60 * minute;
const start = 1_800_000_000_000;

function rig(answer: (hostId: string) => Partial<Record<"codex" | "claude", Partial<AccountQuota>>>) {
  const clock = { now: start };
  const asked: string[] = [];
  const usage = createTeamUsage({
    now: () => clock.now,
    quota: async (hostId) => {
      asked.push(hostId);
      const given = answer(hostId);
      return (["codex", "claude"] as const).map((provider) => ({
        provider,
        account: "somebody@example.invalid",
        windows: [],
        updatedAt: clock.now,
        ...given[provider],
      }));
    },
  });
  return { usage, asked, clock };
}
const turn = (at: number, windows: LimitReading["windows"], state: LimitReading["state"] = "open"): LimitReading => ({
  provider: "claude",
  hostId: "local",
  state,
  windows,
  at,
});

test("the account's windows are told apart by their label, and nobody's address gets through", async () => {
  const { usage, asked } = rig(() => ({
    codex: {
      windows: [
        { label: "5시간 한도", remaining: 70, resetsAt: start + hour },
        { label: "codex 7일 한도", remaining: 92, resetsAt: start + 50 * hour },
        { label: "30일 한도", remaining: 40 },
        { label: "Fixture Spark 7일 한도", remaining: 0 },
        { label: "Fixture Spark 5시간 한도", remaining: 0 },
      ],
    },
    claude: {
      session: { label: "5시간 한도", remaining: 55 },
      windows: [
        { label: "7일 한도", remaining: 31, resetsAt: start + 24 * hour },
        { label: "7일 Fable 한도", remaining: 1 },
      ],
    },
  }));
  assert.equal(usage.known("local", "claude"), undefined);
  const [codex, claude] = await Promise.all([usage.read("local", "codex"), usage.read("local", "claude")]);
  assert.deepEqual(asked, ["local"], "one read serves both companies");
  assert.deepEqual(codex, {
    provider: "codex",
    hostId: "local",
    state: "open",
    windows: [
      { kind: "week", left: 92, resetsAt: start + 50 * hour },
      { kind: "session", left: 70, resetsAt: start + hour },
      { kind: "other", left: 40 },
    ],
    at: start,
  });
  assert.deepEqual(
    claude.windows,
    [
      { kind: "session", left: 55 },
      { kind: "week", left: 31, resetsAt: start + 24 * hour },
    ],
    "the limit of a single model does not count for all",
  );
  assert.ok(!JSON.stringify([codex, claude, usage.known("local", "claude")]).includes("example.invalid"));
  assert.deepEqual(usage.known("local", "claude"), claude);
});

test("a server is asked at most every two minutes, one read at a time, each server on its own", async () => {
  const { usage, asked, clock } = rig(() => ({ claude: { windows: [{ label: "7일 한도", remaining: 50 }] } }));
  await Promise.all([usage.read("local", "claude"), usage.read("local", "claude"), usage.read("far", "claude")]);
  assert.deepEqual(asked, ["local", "far"]);
  clock.now += 2 * minute - 1;
  await usage.read("local", "claude");
  assert.equal(asked.length, 2);
  clock.now += 1;
  assert.equal((await usage.read("local", "claude")).at, clock.now);
  assert.equal(asked.length, 3);
  // Codex gave nothing: still no second question within two minutes.
  assert.equal((await usage.read("local", "codex")).state, "unknown");
  clock.now += minute;
  await usage.read("local", "codex");
  assert.equal(asked.length, 3);
});

test("what a turn reports comes first, and only what it leaves out is asked for", async () => {
  let session = 80;
  const { usage, asked, clock } = rig(() => ({
    claude: {
      session: { label: "5시간 한도", remaining: session },
      windows: [{ label: "7일 한도", remaining: 60 }],
    },
  }));
  usage.observe(turn(start, [{ kind: "week", left: 57 }]));
  assert.equal((await usage.read("local", "claude")).windows[0]!.left, 57);
  assert.equal(asked.length, 0);
  clock.now += 3 * minute;
  // Newer than the turn: the account's numbers count, for both windows.
  assert.deepEqual(
    (await usage.read("local", "claude")).windows.map((w) => [w.kind, w.left]),
    [
      ["week", 60],
      ["session", 80],
    ],
  );
  // A late value of an earlier moment changes nothing.
  usage.observe(turn(start + minute, [{ kind: "week", left: 90 }]));
  assert.equal(usage.known("local", "claude")!.windows[0]!.left, 60);
  // Turns keep the week fresh, but the 5-hour window would grow old unseen.
  session = 12;
  clock.now += 2 * minute;
  usage.observe(turn(clock.now, [{ kind: "week", left: 55 }]));
  assert.deepEqual(
    (await usage.read("local", "claude")).windows.map((w) => [w.kind, w.left]),
    [
      ["week", 60],
      ["session", 12],
    ],
  );
  assert.equal(asked.length, 2);
});

test("a refusal holds until its reset, then the account is asked again", async () => {
  let left = 0;
  const reset = start + 3 * hour;
  const { usage, asked, clock } = rig(() => ({
    claude: { windows: [{ label: "7일 한도", remaining: 40 }], session: { label: "5시간 한도", remaining: left, resetsAt: reset } },
  }));
  usage.observe(turn(start, [{ kind: "session", left: 0, resetsAt: reset }, { kind: "week", left: 40 }], "reached"));
  assert.equal(usage.known("local", "claude")!.state, "reached");
  clock.now += 10 * minute;
  assert.equal((await usage.read("local", "claude")).state, "reached", "0 left is no way back");
  assert.equal(asked.length, 1);
  clock.now = reset;
  assert.deepEqual(usage.known("local", "claude")!.windows, [{ kind: "week", left: 40 }], "a window whose reset has passed says nothing");
  left = 100;
  const after = await usage.read("local", "claude");
  assert.equal(asked.length, 2);
  assert.equal(after.state, "open");
});

test("a refusal ends early when a turn gets through or the account shows room, and without a reset after 15 minutes", async () => {
  const { usage, clock } = rig(() => ({ claude: { windows: [{ label: "7일 한도", remaining: 90 }] } }));
  const refused = (at: number) => usage.observe(turn(at, [{ kind: "week", left: 0, resetsAt: start + 100 * hour }], "reached"));
  refused(start);
  usage.observe(turn(start - 1, [], "open"));
  assert.equal(usage.known("local", "claude")!.state, "reached", "an earlier answer does not lift it");
  usage.observe(turn(start + 1, [{ kind: "week", left: 30 }]));
  assert.equal(usage.known("local", "claude")!.state, "open");

  refused(start + 2);
  clock.now += 3 * minute;
  assert.equal((await usage.read("local", "claude")).state, "open", "the account was reset early");

  const other = rig(() => ({}));
  other.usage.observe(turn(start, [], "reached"));
  other.clock.now += 15 * minute - 1;
  assert.equal(other.usage.known("local", "claude")!.state, "reached");
  other.clock.now += 1;
  assert.equal(other.usage.known("local", "claude")!.state, "unknown");
});

test("the used-up week of a single model does not stop the members on other models", async () => {
  const { usage, clock } = rig(() => ({}));
  const week = { kind: "week" as const, left: 60, resetsAt: start + 90 * hour };
  const model = { kind: "model-week" as const, left: 0, resetsAt: start + 100 * hour };
  usage.observe(turn(start, [week, model]));
  assert.deepEqual(usage.known("local", "claude"), turn(start, [week]));
  // Refused because of it: a while, not until its reset in four days.
  usage.observe(turn(start, [week, model], "reached"));
  assert.deepEqual(usage.known("local", "claude"), turn(start, [week], "reached"));
  clock.now += 15 * minute;
  assert.notEqual((await usage.read("local", "claude")).state, "reached");
  // Nothing else reported: that is no knowledge about the rest.
  const { usage: blank } = rig(() => ({ claude: { windows: [{ label: "7일 Fable 한도", remaining: 0 }] } }));
  blank.observe(turn(start, [model]));
  assert.deepEqual(blank.known("local", "claude"), turn(start, [], "unknown"));
  assert.deepEqual((await blank.read("local", "claude")).windows, []);
});

test("a plan under a new name still counts", async () => {
  const { usage } = rig(() => ({ codex: { windows: [{ label: "Fixture 7일 한도", remaining: 8 }] } }));
  assert.deepEqual((await usage.read("local", "codex")).windows, [{ kind: "week", left: 8 }]);
});

test("an old value is unknown, but still says how much is left at most until its reset", async () => {
  let works = true;
  const clock = { now: start };
  const usage = createTeamUsage({
    now: () => clock.now,
    quota: async () => {
      if (!works) throw new Error("no connection");
      return [{ provider: "claude", windows: [{ label: "7일 한도", remaining: 5, resetsAt: start + 24 * hour }], updatedAt: clock.now }];
    },
  });
  assert.equal((await usage.read("local", "claude")).state, "open");
  works = false;
  clock.now += 15 * minute;
  const later = await usage.read("local", "claude");
  assert.equal(later.state, "unknown");
  assert.equal(later.windows[0]!.left, 5);
  assert.equal(later.at, start);
  clock.now = start + 24 * hour;
  assert.deepEqual((await usage.read("local", "claude")).windows, []);
});

test("no answer, a failing or a hanging server give 'unknown' and never an error", async (t) => {
  const broken = createTeamUsage({
    quota: () => {
      throw new Error("서버를 찾을 수 없습니다.");
    },
  });
  assert.equal((await broken.read("gone", "codex")).state, "unknown");
  assert.equal((await broken.read("gone", "antigravity")).state, "unknown");

  t.mock.timers.enable({ apis: ["setTimeout"] });
  let answer!: (value: AccountQuota[]) => void;
  const slow = createTeamUsage({ quota: () => new Promise((resolve) => (answer = resolve)) });
  const waiting = slow.read("far", "claude");
  t.mock.timers.tick(20_000);
  assert.equal((await waiting).state, "unknown");
  answer([{ provider: "claude", windows: [{ label: "7일 한도", remaining: 44 }], updatedAt: Date.now() }]);
  await new Promise((done) => setImmediate(done));
  assert.equal(slow.known("far", "claude")!.windows[0]!.left, 44, "a late answer is kept for the next turn");
});

test("agy is asked on its own, and its everyday family counts", async () => {
  let reads = 0;
  const usage = createTeamUsage({
    now: () => start,
    quota: async () => assert.fail("not for agy"),
    agy: async () => {
      reads++;
      return {
        provider: "antigravity",
        updatedAt: start,
        windows: [
          { label: "Gemini · 7일", remaining: 80 },
          { label: "Gemini · 5시간", remaining: 60 },
          { label: "Claude · GPT · 7일", remaining: 0 },
        ],
      };
    },
  });
  const [a, b] = await Promise.all([usage.read("local", "antigravity"), usage.read("local", "antigravity")]);
  assert.deepEqual(a, b);
  assert.equal(reads, 1);
  assert.deepEqual(a.windows, [
    { kind: "week", left: 80 },
    { kind: "session", left: 60 },
  ]);
});
