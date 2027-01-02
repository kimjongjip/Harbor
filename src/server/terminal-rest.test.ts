import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeHookSchema } from "./claude-hooks.js";
import { TerminalScreen } from "./terminal-screen.js";
import { noteRest, type WorkSeen } from "./terminal-rest.js";
import { Terminals } from "./terminals.js";
import type { TerminalInfo } from "../shared/types.js";

/* How long an AI has had nothing to do, and how its last work ended. */

const info = (id: string, extra: Partial<TerminalInfo> = {}): TerminalInfo => ({
  id,
  hostId: "fixture",
  title: id,
  cwd: "/fixture",
  exited: false,
  connectionState: "connected",
  ...extra,
});
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const rule = "─".repeat(60);

/** A terminal fed with synthetic output: no shell, no CLI, no user terminal. */
function open(terminals: Terminals, one: TerminalInfo, more: object = {}) {
  const screen = new TerminalScreen();
  const entry: any = {
    info: one,
    buffer: screen,
    process: { write() {}, resize() {}, kill() {} },
    colors: { consume: (output: string) => ({ output, replies: [] }) },
    cwdObserver: { consume: () => [] },
    ...more,
  };
  (terminals as any).entries.set(one.id, entry);
  return {
    entry,
    screen,
    /** The rows at the bottom of a screen of 30, the cursor in the input. */
    async draw(rows: string[], cursor = 27) {
      (terminals as any).receive(
        entry,
        `\x1b[2J${rows.map((row, i) => `\x1b[${30 - rows.length + i + 1};1H${row}`).join("")}\x1b[${cursor};3H`,
      );
      await wait(300);
    },
    seen() {
      const { agentState, screenWorking, screenAsks, restsSince, restsAfter } = terminals
        .activityList()
        .find((t) => t.id === one.id)!;
      return screenWorking || agentState === "working"
        ? "works"
        : screenAsks || agentState === "waiting"
          ? "asks"
          : restsSince
            ? `rests ${restsAfter ?? "after work"}`
            : "nothing known";
    },
  };
}
const agy = (hint: string) => [rule, ">", rule, `${hint}                    Gemini 4 Carbon · high`];
const codex = (...above: string[]) => [
  ...above,
  "",
  "› Ask Codex to do anything",
  "",
  "  gpt-6.2 high · ~/project · Main [default]",
  "  ← for agents · ? for shortcuts",
];
const command = ["  Would you like to run the following command?", "", "  $ npm test", ""];
const choices = ["› 1. Yes, proceed (y)", "  2. No (esc)", "", "  Press enter to confirm or esc to cancel"];

test("a rest is counted from the end of the last work, however it became known", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const terminals = new Terminals();
  const entries = (terminals as any).entries as Map<string, any>;
  const claude = info("claude", { agentKind: "claude", agentSessionId: "s1", agentState: "idle" });
  const other = info("codex", { agentKind: "codex", agentSessionId: "s2" });
  const seen: any = { info: other };
  entries.set("claude", { info: claude }).set("codex", seen);
  const at = (time: number, change: () => void, event = "change") => {
    t.mock.timers.setTime(time);
    change();
    terminals.emit(event);
    return [claude.restsSince, other.restsSince];
  };
  assert.deepEqual(at(1_010_000, () => {}), [undefined, undefined], "nobody saw it work");
  // Its hooks tell of Claude, the screen of a Codex that reports nothing.
  assert.deepEqual(at(1_020_000, () => (claude.agentState = "working")), [undefined, undefined]);
  assert.deepEqual(at(1_030_000, () => (seen.workingConversation = "s2"), "mobileActivity"), [
    undefined,
    undefined,
  ]);
  assert.deepEqual(at(1_040_000, () => (claude.agentState = "idle")), [1_040_000, undefined]);
  assert.deepEqual(at(1_050_000, () => (seen.workingConversation = undefined), "mobileActivity"), [
    1_040_000, 1_050_000,
  ]);
  assert.deepEqual(at(1_900_000, () => {}), [1_040_000, 1_050_000], "it goes on");
  // The desktop hears of it in the same message as of the rest itself.
  const told: unknown[] = [];
  terminals.on("change", () => told.push(terminals.activityList()[0].restsSince));
  at(2_000_000, () => (claude.agentState = "waiting"));
  at(2_100_000, () => (claude.agentState = "idle"));
  assert.deepEqual(told, [undefined, 2_100_000]);
  // Another conversation, and another AI that is opened here later, have done
  // nothing yet.
  assert.deepEqual(at(2_200_000, () => (claude.agentSessionId = "s9")), [undefined, 1_050_000]);
  at(2_300_000, () => (claude.agentState = "working"));
  assert.deepEqual(at(2_400_000, () => (claude.agentState = "idle")), [2_400_000, 1_050_000]);
  assert.deepEqual(
    at(2_500_000, () => {
      delete claude.agentKind;
      delete claude.agentState;
    }),
    [undefined, 1_050_000],
  );
  assert.deepEqual(
    at(2_600_000, () => Object.assign(claude, { agentKind: "claude", agentState: "idle" })),
    [undefined, 1_050_000],
  );
});

test("the end of work that nobody saw has no time", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 5_000 });
  const one = info("a", { agentSessionId: "s" });
  const seen: WorkSeen = {};
  const look = (works: boolean, line: TerminalInfo["connectionState"] = "connected", clear = true) => {
    one.connectionState = line;
    noteRest(one, seen, { kind: "claude", works, clear });
    return one.restsSince;
  };
  look(true);
  look(true, "reconnecting");
  look(false, "disconnected");
  assert.equal(look(false), undefined, "it ended while the line was down");
  look(true);
  assert.equal(look(false), 5_000);
  t.mock.timers.setTime(9_000);
  look(false, "reconnecting");
  assert.equal(look(false), 5_000, "a rest goes on without the line");
  // The input box is away: neither work nor its end can be told.
  look(true);
  assert.equal(look(false, "connected", false), undefined);
  t.mock.timers.setTime(12_000);
  assert.equal(look(false), 12_000);
});

test("AgY's and Codex's questions that only the screen shows are no rest", async () => {
  const terminals = new Terminals();
  const one = open(terminals, info("agy", { agentKind: "antigravity", agentSessionId: "a", program: "shell" }));
  const two = open(
    terminals,
    info("codex", { agentKind: "codex", agentConnected: true, agentSessionId: "c", agentState: "idle" }),
  );
  // Its launch never reached Harbor.
  const three = open(terminals, info("unbound"));
  for (const { screen } of [two, three]) screen.append("\x1b[?1049h\x1b[?2004h");
  const both = async (...rows: string[]) => {
    await Promise.all([two.draw(rows), three.draw(rows)]);
    return [two.seen(), three.seen()];
  };
  try {
    // A list that the user has opened at rest is no question of theirs.
    assert.deepEqual(await both(...command, ...choices), ["nothing known", "nothing known"]);
    assert.deepEqual(await both(...codex()), ["nothing known", "nothing known"]);
    await one.draw(["⣾  Running tool... 40s", ...agy("esc to cancel")]);
    assert.deepEqual(await both(...codex("• Working (12s • esc to interrupt)")), ["works", "works"]);
    assert.equal(one.seen(), "works");
    // The question takes the place of the input box.
    const question = [
      "Requesting permission for:",
      "   ls",
      "",
      "Run this command?",
      "> 1. Yes, run command",
      "  2. No, cancel",
      "",
      "  ↑/↓ Navigate · tab Amend",
      "esc to cancel                    Gemini 4 Carbon · high",
    ];
    const asks = one.draw(question);
    assert.deepEqual(await both(...command, ...choices), ["asks", "asks"]);
    await asks;
    await wait(1500);
    assert.equal(one.seen(), "asks");
    // The phone hears of it too. A Codex known from its screen alone is a shell there.
    for (const t of terminals.mobileList()) assert.equal(!!t.screenAsks, !!t.agentKind);
    // It is drawn again, in another size: for a moment nothing is there.
    await Promise.all([one.draw([""]), two.draw([""]), three.draw([""])]);
    await Promise.all([one.draw(question), both(...command, ...choices)]);
    assert.deepEqual([one, two, three].map((terminal) => terminal.seen()), ["asks", "asks", "asks"]);
    await one.draw(["● Ran (ls)", ...agy("esc to cancel")]);
    assert.equal(one.seen(), "works");
    assert.deepEqual(await both(...codex("• Working (19s • esc to interrupt)")), ["works", "works"]);
    await one.draw(["  다 했습니다.", ...agy("? for shortcuts")]);
    assert.equal(one.seen(), "rests after work");
    assert.deepEqual(await both(...codex("• 다 했습니다.", "")), ["rests after work", "rests after work"]);
  } finally {
    for (const { screen } of [one, two, three]) screen.dispose();
  }
});

test("it is told apart whether work is done, has failed, or was stopped", async () => {
  const terminals = new Terminals();
  (terminals as any).claudeRestMs = 150;
  const claude = open(terminals, info("claude", { agentKind: "claude", agentSessionId: "s" }));
  const screen = open(terminals, info("codex", { agentKind: "codex", agentSessionId: "c", agentState: "idle" }));
  const runtime = open(terminals, info("bound", { agentKind: "codex", agentSessionId: "t", agentState: "idle" }));
  const agy_ = open(terminals, info("agy", { agentKind: "antigravity", program: "shell" }));
  // Its launch never reached Harbor.
  const unbound = open(terminals, info("unbound"));
  unbound.screen.append("\x1b[?1049h\x1b[?2004h");
  const hook = (hook_event_name: string, more = {}) =>
    terminals.markClaudeEvent("claude", claudeHookSchema.parse({ hook_event_name, session_id: "s", ...more }));
  const box = (hint: string) => [rule, "❯ ", rule, `  ⏸ manual mode on · ${hint}`];
  const codexWorks = codex("• Working (12s • esc to interrupt)");
  try {
    hook("UserPromptSubmit");
    hook("Stop");
    assert.equal(claude.seen(), "rests after work");
    const since = claude.entry.info.restsSince;
    hook("Notification", { notification_type: "idle_prompt" });
    hook("Notification", { notification_type: "auth_success" });
    assert.equal(claude.entry.info.restsSince, since, "a notice begins no new rest");
    hook("UserPromptSubmit");
    hook("StopFailure");
    assert.equal(claude.seen(), "rests failed");
    // No hook tells of Esc.
    const works = ["✢ Razzmatazzing… (9s · ↓ 1k tokens)", "", ...box("esc to interrupt")];
    hook("UserPromptSubmit");
    await claude.draw(works);
    assert.equal(claude.seen(), "works");
    await claude.draw(["  ⎿  Interrupted · What should Claude do instead?", "", ...box("? for shortcuts")]);
    await wait(300);
    assert.equal(claude.seen(), "rests stopped");
    // A hook is faster than the screen, which still shows the work.
    for (const [end, seen] of [["StopFailure", "rests failed"], ["Stop", "rests after work"]]) {
      hook("UserPromptSubmit");
      await claude.draw(works);
      hook("StopFailure", { agent_id: "an agent of its own" });
      assert.equal(claude.seen(), "works");
      hook(end);
      assert.equal(claude.seen(), "works");
      await claude.draw(["● 다 했습니다.", "", ...box("? for shortcuts")]);
      assert.equal(claude.seen(), seen);
    }

    // Codex says it on its screen, in one row or in several.
    for (const [words, seen] of [
      [["■ Conversation interrupted - tell the model what to do differently."], "rests stopped"],
      [["■ Conversation interrupted - tell the model what", "to do differently."], "rests stopped"],
      [["■ You've hit your usage limit. Try again at 15:00."], "rests failed"],
      [["• 다 했습니다."], "rests after work"],
    ] as const) {
      await Promise.all([screen.draw(codexWorks), unbound.draw(codexWorks)]);
      assert.deepEqual([screen.seen(), unbound.seen()], ["works", "works"]);
      const end = codex(...words, "");
      await Promise.all([screen.draw(end), unbound.draw(end)]);
      assert.deepEqual([screen.seen(), unbound.seen()], [seen, seen], words[0]);
    }
    // Its own connection tells right after the end.
    const told = (state: "working" | "idle") =>
      terminals.markPeerRuntime("bound", { kind: "codex", sessionId: "t", state, delivery: "automatic" });
    for (const [ending, seen] of [
      ["stopped", "rests stopped"],
      ["failed", "rests failed"],
      [undefined, "rests after work"],
    ] as const) {
      told("working");
      assert.equal(runtime.seen(), "works");
      told("idle");
      if (ending) terminals.markTurnEnding("bound", "t", ending);
      assert.equal(runtime.seen(), seen);
    }
    // The end of the turn before is on the screen until the new one is drawn.
    told("working");
    await runtime.draw(codex("■ Conversation interrupted - tell the model what to do differently.", ""));
    told("idle");
    assert.equal(runtime.seen(), "rests after work");
    // A message that waited goes on at once, and the screen shows no rest.
    told("working");
    await runtime.draw(codexWorks);
    told("idle");
    terminals.markTurnEnding("bound", "t", "failed");
    told("working");
    told("idle");
    await runtime.draw(codex("• 다 했습니다.", ""));
    assert.equal(runtime.seen(), "rests after work");
    // AgY's hook says only that it did not come to an end.
    await agy_.draw(["⣾  Running tool... 40s", ...agy("esc to cancel")]);
    terminals.markTurnEnding("agy", "a", "stopped");
    assert.equal(agy_.seen(), "works");
    await agy_.draw(["  멈췄습니다.", ...agy("? for shortcuts")]);
    assert.equal(agy_.seen(), "rests stopped");
    terminals.markTurnEnding("bound", "another conversation", "failed");
    assert.equal(runtime.seen(), "rests after work");
  } finally {
    for (const { screen: one } of [claude, screen, runtime, unbound, agy_]) one.dispose();
  }
});

test("the AI after AgY in a terminal has rests of its own", async () => {
  const terminals = new Terminals();
  const one = open(terminals, info("one", { agentKind: "antigravity", program: "shell" }));
  try {
    await one.draw(agy("? for shortcuts"));
    // It ended, and until Harbor knows, a shell stands where its input was.
    await one.draw(["user@server:~$ "]);
    await wait(1200);
    delete one.entry.info.agentKind;
    terminals.emit("change");
    const hook = (hook_event_name: string) =>
      terminals.markClaudeEvent("one", claudeHookSchema.parse({ hook_event_name, session_id: "s" }));
    hook("UserPromptSubmit");
    hook("Stop");
    assert.equal(one.seen(), "rests after work");
  } finally {
    one.screen.dispose();
  }
});

test("a conversation that gets its name while it works goes on working", async () => {
  const terminals = new Terminals();
  const one = open(terminals, info("codex", { agentKind: "codex", agentState: "idle" }));
  try {
    await one.draw(codex("• Working (2s • esc to interrupt)"));
    assert.equal(one.seen(), "works");
    terminals.markPeerRuntime("codex", { kind: "codex", sessionId: "named", state: "idle", delivery: "poll" });
    assert.equal(one.seen(), "works");
    // The next AI here takes over nothing of it.
    terminals.markAgentConnected("codex", "claude");
    assert.equal(one.seen(), "nothing known");
  } finally {
    one.screen.dispose();
  }
});

test("a list of terminals that cannot be written ends neither Harbor nor the rest", () => {
  const directory = mkdtempSync(join(tmpdir(), "harbor-rest-"));
  const errors: unknown[] = [];
  const failed = (error: unknown) => errors.push(error);
  try {
    const terminals = new Terminals({ directory });
    const id = "0a0a0a0a-1111-4222-8333-444444444444";
    const one = info(id, { agentKind: "claude", agentSessionId: "s", agentState: "working" });
    const record = {
      info: one,
      target: "b".repeat(64),
      socket: `harbor-${"c".repeat(32)}`,
      session: `h-${id}`,
      remotePort: 0,
    };
    (terminals as any).entries.set(id, { info: one, durable: { record } });
    const registry = (terminals as any).registry,
      put = registry.put.bind(registry);
    terminals.emit("change");
    registry.put = () => {
      throw Object.assign(new Error("held"), { code: "EPERM" });
    };
    process.on("uncaughtException", failed);
    one.agentState = "idle";
    terminals.emit("change");
    assert.ok(one.restsSince);
    registry.put = put;
    // The next change writes it too, and it outlives Harbor.
    one.title = "another name";
    one.agentState = "waiting";
    terminals.emit("change");
    one.agentState = "idle";
    terminals.emit("change");
    const saved = JSON.parse(readFileSync(join(directory, "durable-terminals.json"), "utf8"));
    assert.equal(saved.terminals[0].info.restsSince, one.restsSince);
    assert.deepEqual(errors, []);
  } finally {
    process.off("uncaughtException", failed);
    rmSync(directory, { recursive: true, force: true });
  }
});
