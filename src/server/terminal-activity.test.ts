import test from "node:test";
import assert from "node:assert/strict";
import { Terminals } from "./terminals.js";
import { TerminalScreen } from "./terminal-screen.js";
import { claudeHookSchema, type ClaudeHookEvent } from "./claude-hooks.js";
import { claudeWorkingFooter } from "../shared/claude-working-footer.js";
import { codexWorkingFooter } from "../shared/codex-working-footer.js";
import { tabActivity } from "../client/terminal-activity.js";
import { mobileActivity } from "../client/mobile/session-activity.js";
import type { TerminalInfo } from "../shared/types.js";

const info = (id: string, extra: Partial<TerminalInfo> = {}): TerminalInfo => ({
  id,
  hostId: "fixture",
  title: id,
  cwd: "/fixture",
  exited: false,
  connectionState: "connected",
  ...extra,
});

test("a tab is red while its AI works, orange when it asks and green when it waits for input", () => {
  assert.equal(tabActivity(info("a", { agentKind: "claude", agentState: "working" })), "working");
  assert.equal(tabActivity(info("b", { agentKind: "codex", agentState: "idle" })), "ready");
  // It goes on only with an approval or an answer.
  assert.equal(tabActivity(info("c", { agentKind: "claude", agentState: "waiting" })), "asking");
  // Codex that only shows its working footer on screen.
  assert.equal(tabActivity(info("d", { agentKind: "codex", screenWorking: true })), "working");
  assert.equal(tabActivity(info("e", { agentKind: "codex" })), "ready");
  assert.equal(tabActivity(info("f")), "shell");
  assert.equal(tabActivity(info("g", { agentKind: "claude", agentState: "working", connectionState: "reconnecting" })), "offline");
  assert.equal(tabActivity(info("h", { agentKind: "claude", exited: true })), "offline");
  // It has ended its turn, and goes on when another session answers.
  assert.equal(tabActivity(info("i", { agentKind: "antigravity", awaitsPeer: true })), "talking");
  assert.equal(tabActivity(info("j", { agentKind: "claude", agentState: "waiting", awaitsPeer: true })), "asking");
  assert.equal(tabActivity(info("k", { agentKind: "antigravity", screenAsks: true, awaitsPeer: true })), "asking");
  // It tells of its work, and has a question on the screen.
  assert.equal(tabActivity(info("l", { agentKind: "antigravity", agentState: "working", screenAsks: true })), "asking");
});

test("the phone's list shows an AI in the same state as its tab on the PC", () => {
  const names: Record<string, string> = { asking: "waiting" };
  for (const agentKind of ["claude", "codex", "antigravity"] as const)
    for (const agentState of [undefined, "idle", "working", "waiting"] as const)
      for (const screen of [{}, { screenWorking: true }, { screenAsks: true }])
        for (const awaitsPeer of [undefined, true]) {
          const one = info("a", { agentKind, agentState, awaitsPeer, ...screen });
          const tab = tabActivity(one);
          assert.equal(mobileActivity(one, false, false), names[tab] ?? tab, JSON.stringify(one));
        }
});

test("the desktop list marks an AI working from its screen only for the conversation it has open", () => {
  const terminals = new Terminals();
  // View state only: no user terminal or native process is created.
  const entries = (terminals as any).entries as Map<string, unknown>;
  const codex = info("codex", { agentKind: "codex", agentSessionId: "s1", agentState: "idle" });
  const stale = info("stale", { agentKind: "codex", agentSessionId: "s2", agentState: "idle" });
  const asking = info("asking", { agentKind: "codex", agentSessionId: "s3", agentState: "waiting" });
  const claude = info("claude", { agentKind: "claude", agentSessionId: "s4", agentState: "idle" });
  entries.set("codex", { info: codex, workingConversation: "s1" });
  entries.set("stale", { info: stale, workingConversation: "older" });
  entries.set("asking", { info: asking, workingConversation: "s3" });
  entries.set("claude", { info: claude, workingConversation: "s4" });
  const listed = Object.fromEntries(terminals.activityList().map((t) => [t.id, t]));
  assert.equal(listed.codex.screenWorking, true);
  assert.equal(listed.codex.agentState, "idle", "the reported state is unchanged");
  assert.equal(listed.stale.screenWorking, undefined);
  assert.equal(listed.asking.screenWorking, undefined);
  // Since 2.0.82 Claude's screen counts too: its hooks can lag a turn.
  assert.equal(listed.claude.screenWorking, true);
  assert.equal(codex.screenWorking, undefined, "the stored terminal is not changed");
  // The phone keeps its own view of the same signal.
  const phone = Object.fromEntries(terminals.mobileList().map((t) => [t.id, t]));
  assert.equal(phone.codex.agentState, "working");
  assert.equal(phone.stale.agentState, "idle");
});

test("a Codex whose launch never reached Harbor is recognised on screen, working or waiting", async () => {
  const terminals = new Terminals();
  const screen = new TerminalScreen();
  const unbound = info("unbound");
  // View state only: a headless screen fed with synthetic output; no shell,
  // Codex or user terminal is involved.
  const entry: any = { info: unbound, buffer: screen };
  (terminals as any).entries.set("unbound", entry);
  const changes: string[] = [];
  terminals.on("mobileActivity", () => changes.push("change"));
  const watch = () => (terminals as any).watchScreenAgent(entry);
  const listed = () => terminals.activityList().find((t) => t.id === "unbound")!;
  const draw = (rows: string[]) => {
    screen.append("\x1b[2J");
    rows.forEach((row, i) => screen.append(`\x1b[${30 - rows.length + i + 1};1H${row}`));
  };
  // A plain shell first.
  screen.append("$ ls\r\nnotes.txt\r\n$ ");
  await watch();
  assert.equal(listed().screenAgent, undefined);
  // Codex opens its full-screen view: composer, status line and hints.
  screen.append("\x1b[?1049h\x1b[?2004h");
  draw([
    "› Ask Codex to do anything",
    "",
    "  gpt-6.2 high · ~/project · 합성 연구 대화 · Main [default]",
    "  ← for agents · ? for shortcuts",
  ]);
  await watch();
  assert.equal(listed().screenAgent, "codex");
  assert.equal(listed().screenWorking, undefined);
  assert.equal(tabActivity(listed()), "ready");
  // A turn runs.
  draw([
    "• Working (12s • esc to interrupt)",
    "",
    "› ",
    "  gpt-6.2 high · ~/project · 합성 연구 대화",
    "  tab to queue message",
  ]);
  await watch();
  assert.equal(listed().screenWorking, true);
  assert.equal(tabActivity(listed()), "working");
  // An overlay hides the status line: still Codex, still known.
  draw(["  Select model", "  1. gpt-6.2", "  esc to close"]);
  await watch();
  assert.equal(listed().screenAgent, "codex");
  // Codex exits back to the shell.
  screen.append("\x1b[?2004l\x1b[?1049l$ ");
  await watch();
  assert.equal(listed().screenAgent, undefined);
  assert.equal(tabActivity(listed()), "shell");
  assert.ok(changes.length >= 3);
  // Another full-screen program is not taken for Codex.
  screen.append("\x1b[?1049h\x1b[?2004h");
  draw(["~", "~", "-- INSERT --  notes.txt · 3 lines"]);
  await watch();
  assert.equal(listed().screenAgent, undefined);
  // Once Harbor knows the agent, the screen guess is not used.
  screen.append("\x1b[2J\x1b[29;1H  gpt-6.2 high · ~/project · 합성 연구 대화\r\n  ? for shortcuts");
  await watch();
  unbound.agentKind = "claude";
  assert.equal(listed().screenAgent, undefined);
  screen.dispose();
});

test("output that lands while the screen is being read is read again", async () => {
  const terminals = new Terminals();
  const screen = new TerminalScreen();
  // Synthetic output through the same path a PTY uses; no process runs.
  const entry: any = {
    info: info("late"),
    buffer: screen,
    process: { write() {}, resize() {}, kill() {} },
    colors: { consume: (output: string) => ({ output, replies: [] }) },
    cwdObserver: { consume: () => [] },
  };
  (terminals as any).entries.set("late", entry);
  const receive = (data: string) => (terminals as any).receive(entry, data);
  const listed = () => terminals.activityList().find((t) => t.id === "late")!;
  const settle = async () => {
    for (let i = 0; i < 40 && (entry.checkingMobileActivity || entry.recheckScreen); i++)
      await new Promise((done) => setTimeout(done, 50));
  };
  const frame = (top: string) =>
    `\x1b[2J\x1b[26;1H${top}\x1b[28;1H› \x1b[29;1H  gpt-6.2 high · ~/project · 합성 대화\x1b[30;1H  ? for shortcuts`;
  receive("\x1b[?1049h\x1b[?2004h" + frame("• Working (3s • esc to interrupt)"));
  await settle();
  assert.equal(listed().screenAgent, "codex");
  assert.equal(listed().screenWorking, true);
  // The turn ends exactly while the next read is running.
  const read = screen.codexScreen.bind(screen);
  let injected = false;
  screen.codexScreen = async () => {
    const result = await read();
    if (!injected) {
      injected = true;
      receive(frame("• Worked for 4s"));
    }
    return result;
  };
  receive(frame("• Working (4s • esc to interrupt)"));
  await settle();
  assert.ok(injected);
  assert.equal(listed().screenWorking, undefined, "the final redraw is not missed");
  assert.equal(tabActivity(listed()), "ready");
  // The phone keeps showing an unrecognised terminal as before.
  receive(frame("• Working (5s • esc to interrupt)"));
  await settle();
  assert.equal(listed().screenWorking, true);
  assert.equal(
    terminals.mobileList().find((t) => t.id === "late")!.agentState,
    undefined,
  );
  screen.dispose();
});

test("AgY on a server is red while its screen shows a turn, and orange at a question", async () => {
  const terminals = new Terminals();
  const screen = new TerminalScreen();
  // Synthetic output through the PTY receive path; no process runs.
  const entry: any = {
    info: info("agy", { agentKind: "antigravity", agentSessionId: "agy-session", program: "shell" }),
    buffer: screen,
    process: { write() {}, resize() {}, kill() {} },
    colors: { consume: (output: string) => ({ output, replies: [] }) },
    cwdObserver: { consume: () => [] },
  };
  (terminals as any).entries.set("agy", entry);
  const states: string[] = [];
  terminals.on("mobileActivity", () => states.push(tabActivity(listed())));
  const listed = () => terminals.activityList().find((t) => t.id === "agy")!;
  const draw = async (rows: string[], wait = 300) => {
    (terminals as any).receive(entry, "\x1b[2J\x1b[H" + rows.join("\r\n"));
    await new Promise((done) => setTimeout(done, wait));
  };
  const rule = "─".repeat(90);
  const box = (hint: string) => [rule, ">", rule, `${hint}                    Gemini 4 Carbon · high`];
  // A new conversation leaves most of the screen empty.
  await draw(box("? for shortcuts"));
  assert.equal(tabActivity(listed()), "ready");
  await draw(["⣾  Running tool... 40s", ...box("esc to cancel")]);
  assert.equal(tabActivity(listed()), "working");
  assert.equal(terminals.works("agy"), true);
  assert.equal(terminals.mobileList()[0].screenWorking, true);
  // Half a frame says nothing.
  await draw(["⣽  Running tool... 41s", rule, ">"]);
  await draw(["⣽  Running tool... 41s", ...box("Press up to edit queued messages")]);
  assert.deepEqual(states, ["working"]);
  // A permission takes the place of the box, with the same hint below.
  const asks = ["Command", rule, "", "Requesting permission for:", "   ls", "", "Run this command?", "> 1. Yes, run command", "  2. No, cancel", "", "  ↑/↓ Navigate · tab Amend", "esc to cancel                    Gemini 4 Carbon · high"];
  await draw(asks, 1700);
  assert.equal(tabActivity(listed()), "asking");
  await draw(["● Ran (ls)", ...box("esc to cancel")]);
  assert.equal(tabActivity(listed()), "working");
  await draw(["  끝났습니다.", ...box("? for shortcuts")]);
  assert.equal(tabActivity(listed()), "ready");
  assert.equal(terminals.works("agy"), false);
  assert.deepEqual(states, ["working", "asking", "working", "ready"]);
  screen.dispose();
});

test("a Claude turn on screen stays red when a hook state lags: after a compaction or an approval", async () => {
  const terminals = new Terminals();
  const screen = new TerminalScreen();
  const claude = info("claude", {
    agentKind: "claude",
    agentConnected: true,
    agentSessionId: "claude-session",
    agentState: "working",
  });
  // Synthetic output through the PTY receive path; no process runs.
  const entry: any = {
    info: claude,
    buffer: screen,
    process: { write() {}, resize() {}, kill() {} },
    colors: { consume: (output: string) => ({ output, replies: [] }) },
    cwdObserver: { consume: () => [] },
  };
  (terminals as any).entries.set("claude", entry);
  const receive = (data: string) => (terminals as any).receive(entry, data);
  const listed = () => terminals.activityList().find((t) => t.id === "claude")!;
  const settle = async () => {
    await new Promise((done) => setTimeout(done, 250));
    for (let i = 0; i < 40 && (entry.checkingMobileActivity || entry.recheckScreen); i++)
      await new Promise((done) => setTimeout(done, 50));
  };
  const rule = "─".repeat(60);
  // Claude Code draws its live area at the bottom of the normal screen:
  // spinner, prompt box, then the hint row. The cursor sits in the prompt.
  const live = (rows: string[], cursorRow: number) =>
    "\x1b[2J" +
    rows.map((row, i) => `\x1b[${30 - rows.length + i + 1};1H${row}`).join("") +
    `\x1b[${cursorRow};3H`;
  const working = live(
    [
      "⏺ 합성 결과를 읽었습니다.",
      "",
      "✢ Razzmatazzing… (1m 41s · ↓ 1.3k tokens · still thinking with xhigh effort)",
      "",
      rule,
      "❯ ",
      rule,
      "  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt",
    ],
    28,
  );
  const idle = live(
    [
      "⏺ 합성 답변을 마쳤습니다. 중단하려면 esc to interrupt 라고 적혀 있었습니다.",
      "",
      "✻ Worked for 1m 41s",
      "",
      rule,
      "❯ ",
      rule,
      "  ⏵⏵ auto mode on (shift+tab to cycle)",
    ],
    28,
  );
  const approval = live(
    [
      "⏺ Bash(ls synthetic)",
      "",
      "╭" + "─".repeat(58) + "╮",
      "│ Bash command                                             │",
      "│ Do you want to proceed?                                  │",
      "│ ❯ 1. Yes                                                 │",
      "│   2. No, and tell Claude what to do differently (esc)    │",
      "╰" + "─".repeat(58) + "╯",
    ],
    28,
  );
  const event = (hook_event_name: ClaudeHookEvent["hook_event_name"], extra: Partial<ClaudeHookEvent> = {}) =>
    terminals.markClaudeEvent(
      "claude",
      claudeHookSchema.parse({ hook_event_name, session_id: "claude-session", ...extra }),
    );

  // An automatic compaction restarts the session in the middle of a turn.
  event("SessionStart", { source: "compact" } as any);
  assert.equal(claude.agentState, "working", "a compaction does not end the turn");
  // A fresh start or /clear still waits for input.
  event("SessionStart", { source: "clear" } as any);
  assert.equal(claude.agentState, "idle");

  // A hook state that says idle while the screen runs a turn: red.
  receive(working);
  await settle();
  assert.equal(listed().screenWorking, true);
  assert.equal(tabActivity(listed()), "working");
  // The turn ends; quoting the hint in an answer is not the hint row.
  receive(idle);
  await settle();
  assert.equal(listed().screenWorking, undefined);
  assert.equal(tabActivity(listed()), "ready");

  // A permission request waits for the user: orange, the dialog has no hint.
  event("PermissionRequest", { tool_name: "Bash" });
  receive(approval);
  await settle();
  assert.equal(listed().screenWorking, undefined);
  assert.equal(tabActivity(listed()), "asking");
  // Approved: the tool runs before any hook reports it.
  receive(working);
  await settle();
  assert.equal(claude.agentState, "waiting");
  assert.equal(listed().screenWorking, true);
  assert.equal(tabActivity(listed()), "working");
  // A timer alone, without the prompt hint, does not outrank waiting.
  receive(live(["✢ Razzmatazzing… (2m 3s · ↓ 2k tokens)", "", "  synthetic overlay"], 30));
  await settle();
  assert.equal(listed().screenWorking, undefined);
  // But it does outrank a lagging idle.
  event("Stop");
  receive(live(["✢ Razzmatazzing… (2m 4s · ↓ 2k tokens)", "", "  synthetic overlay"], 30));
  await settle();
  assert.equal(listed().screenWorking, true);
  // Another conversation's screen is not this session's.
  event("SessionStart", { session_id: "other-session" } as any);
  assert.equal(listed().screenWorking, undefined);
  screen.dispose();
});

test("Claude's working signs across versions, and what is not one", () => {
  const signs = (lines: string[], cursorY: number, title = "") =>
    claudeWorkingFooter(
      {
        baseY: 0,
        cursorY,
        getLine: (i) =>
          i < lines.length ? { translateToString: () => lines[i] } : undefined,
      },
      Math.max(lines.length, 30),
      title,
    );
  const read = (lines: string[], cursorY: number) => {
    const { working, prompt } = signs(lines, cursorY);
    return { working, prompt };
  };
  const rule = "─".repeat(40);
  // Current: the timer on the spinner and the hint under the prompt box.
  assert.deepEqual(
    read(["✢ Razzmatazzing… (1m 41s · ↓ 1.3k tokens)", "", rule, "❯ ", rule, "  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt"], 3),
    { working: true, prompt: true },
  );
  assert.deepEqual(read([rule, "❯ draft", rule, "  ⏸ manual mode on · esc to interrupt"], 1), { working: true, prompt: true });
  // Older: the hint inside the spinner, the shortcuts hint under the box.
  assert.deepEqual(read(["✻ Thinking… (esc to interrupt)", rule, "❯ ", rule, "  ? for shortcuts"], 2), { working: true, prompt: false });
  // A tall draft keeps the hint row far below the cursor.
  const tall = Array.from({ length: 40 }, (_, i) => `  draft line ${i}`);
  assert.deepEqual(read(["✻ Working… (3s)", rule, "❯ first", ...tall, rule, "  esc to interrupt"], 2), { working: true, prompt: true });
  // A Mods pane docked on the right shares the rows.
  const pane = (row: string) => row.padEnd(48) + "│ 합성 패널 │";
  assert.deepEqual(read([pane("✻ Working… (3s)"), pane(rule), pane("❯ "), pane(rule), pane("  esc to interrupt")], 2), { working: true, prompt: true });
  // A narrow window cuts the hint row.
  assert.deepEqual(read(["* Working on the", "synthetic step", "", rule, "❯ ", rule, "  ⏸ manual mode on · esc to interrupt…"], 0), { working: true, prompt: true });
  // Not working: the summary after a turn, a quoted hint, a dialog.
  assert.deepEqual(read(["✻ Worked for 1m 41s", rule, "❯ ", rule, "  ? for shortcuts"], 2), { working: false, prompt: false });
  assert.deepEqual(read(["⏺ Press esc to interrupt a turn · esc to interrupt", "", rule, "❯ ", rule, "  ? for shortcuts"], 3), { working: false, prompt: false });
  assert.deepEqual(
    read(["╭" + "─".repeat(38) + "╮", "│ Do you want to proceed?             │", "│ ❯ 1. Yes                             │", "╰" + "─".repeat(38) + "╯", "  Esc to cancel"], 2),
    { working: false, prompt: false },
  );
  // At rest: the prompt box is there, and nothing says that a turn runs.
  const box = (input: string, edge = rule) => [edge, input, rule, "  ⏸ manual mode on · ? for shortcuts"];
  const stopped = "  ⎿  Interrupted · What should Claude do instead?";
  const rests = (...lines: string[]) => signs(lines, lines.length - 3).rest;
  assert.equal(rests(stopped, "", ...box("❯ ")), true);
  assert.equal(rests(stopped, "", ...box("❯ 다시 해 줘")), true);
  assert.equal(rests("✻ Worked for 1m 41s", "", ...box("❯ ", `${"─".repeat(30)} synthetic ──`)), true, "a named session");
  assert.equal(rests("✻ Thinking…", "", ...box("❯ ")), false, "too narrow for the timer");
  assert.equal(rests("✻ Thinking… (3s)", "", ...box("❯ ")), false);
  assert.equal(rests("⏺ 합성", "", rule, "❯ ", rule, "  ⏸ manual mode on · esc to interrupt"), false);
  assert.equal(rests("⏺ 합성", "", ...box("❯ 1. Yes")), false, "a choice");
  assert.equal(rests("⏺ 합성", "", "  Showing detailed transcript · ctrl+o to toggle"), false, "another view");
  assert.equal(rests("⏺ 합성", "", rule, "❯ ", rule, "  ⏸ manual mode on · esc to in…"), false, "a cut hint");
  // A draft takes the hint's place, so without a title only the note counts.
  const draft = box("❯ 쓰다 만 글");
  assert.equal(rests("∷ Interrupted · What should Claude do instead?", "", ...draft), true);
  assert.equal(rests("✻ 529 synthetic failure · retrying in 7s · attempt 5/10", "", ...draft), false);

  // The window title tells, whatever the rows show.
  const titled = (title: string, ...lines: string[]) => signs(lines, lines.length - 3, title).rest;
  for (const busy of ["◐ 합성", "◑ 합성", "⠂ 합성"]) {
    assert.equal(titled(busy, "  - fact 54        Jump to bottom (ctrl+end) ↓", "", ...draft), false, "read further up");
    assert.equal(titled(busy, "● Honking… (6s · ↓ 59 tokens)", "", ...draft), false, "reduced motion");
    assert.equal(titled(busy, stopped, "", ...draft), false);
  }
  assert.equal(titled("✳ 합성", "✻ Cooked for 3s", "", ...draft), true, "Esc before an answer puts the message back in the box");
  assert.equal(titled("✳ 합성", "❯ 1. 파랑", "  2. 빨강", "Enter to select · Esc to cancel"), false, "a question");
  assert.equal(titled("1 awaiting input · claude agents", ...box("❯ describe a task for a new session")), false, "the list of agents");
});

test("the row under Claude's prompt box counts the jobs that would end with it", () => {
  const rule = "─".repeat(60);
  const jobs = (...lines: string[]) =>
    claudeWorkingFooter(
      { baseY: 0, cursorY: lines.length - 3, getLine: (i) => ({ translateToString: () => lines[i] ?? "" }) },
      lines.length,
      "✳ 합성",
    );
  const box = (hint: string, input = "❯ ") => jobs("⏺ 합성", "", rule, input, rule, `  ⏸ manual mode on${hint}`);
  assert.deepEqual(box(" · 1 shell · ↓ to manage"), { working: false, prompt: false, rest: true, jobs: true });
  assert.equal(box(" · 1 shell · esc to interrupt · ↓ to manage").jobs, true);
  for (const hint of [" · 2 shells · ↓ to manage", " · 1 monitor · ↓ to man…", " · 1 shell, 1 monitor · ↓ to manage", " · 1 sh…"])
    assert.equal(box(hint).jobs, true, hint);
  for (const hint of ["", " · ← for agents", " · /tasks to see subagents", " · esc to interrupt"])
    assert.equal(box(hint).jobs, false, hint);
  assert.equal(jobs("- 순서 · 1 shell", "", rule, "❯ ", rule, "  ⏸ manual mode on").jobs, false, "said in an answer");
});

test("a Claude that waits to go on by itself is not closed for an update", () => {
  const terminals = new Terminals();
  const entry = {
    info: info("claude", { agentKind: "claude", agentSessionId: "s1" }),
    buffer: {},
    process: {},
    local: true,
  };
  (terminals as any).entries.set("claude", entry);
  const waits = () => terminals.agentSessions()[0].jobs;
  const schedule = (tool_input: Record<string, unknown>) => {
    terminals.markClaudeEvent(
      "claude",
      claudeHookSchema.parse({ hook_event_name: "PostToolUse", session_id: "s1", tool_name: "ScheduleWakeup", tool_input }),
    );
    terminals.markClaudeEvent("claude", claudeHookSchema.parse({ hook_event_name: "Stop", session_id: "s1" }));
  };
  const clock = Date.now;
  try {
    let now = clock();
    Date.now = () => now;
    assert.equal(waits(), false);
    schedule({ delaySeconds: 1200, prompt: "빌드를 본다" });
    assert.equal(waits(), true);
    now += 1250_000;
    assert.equal(waits(), true, "it goes on a moment late");
    now += 60_000;
    assert.equal(waits(), false);
    schedule({ delaySeconds: 1200 });
    schedule({ stop: true });
    assert.equal(waits(), false, "the loop is over");
  } finally {
    Date.now = clock;
  }
});

test("a background agent keeps Claude's tab working only as long as its title says so", async () => {
  const terminals = new Terminals();
  const screen = new TerminalScreen();
  const claude = info("claude", { agentKind: "claude", agentSessionId: "s1", agentState: "idle" });
  const entry: any = {
    info: claude,
    buffer: screen,
    process: { write() {}, resize() {}, kill() {} },
    colors: { consume: (output: string) => ({ output, replies: [] }) },
    cwdObserver: { consume: () => [] },
  };
  Object.assign(terminals as any, { claudeRestMs: 200, persist() {} });
  (terminals as any).entries.set("claude", entry);
  const rested: unknown[] = [];
  terminals.on("rest", (...from: unknown[]) => rested.push(from));
  const rule = "─".repeat(60);
  const show = async (title: string) => {
    if (title) (terminals as any).receive(entry, `\x1b]0;${title}\x07`);
    (terminals as any).receive(entry, `\x1b[2J\x1b[26;1H${rule}\x1b[27;1H❯ \x1b[28;1H${rule}\x1b[29;1H  ⏸ manual mode on\x1b[27;3H`);
    await wait(50);
  };
  const hook = (hook_event_name: string, more = {}) =>
    terminals.markClaudeEvent("claude", claudeHookSchema.parse({ hook_event_name, session_id: "s1", ...more }));
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
  const tool = { tool_name: "Bash", tool_input: { command: "sleep 6" }, agent_id: "agent-1" };

  // No title: Claude has answered, and its agents' tools change nothing.
  await show("");
  hook("UserPromptSubmit");
  hook("Stop");
  hook("PostToolUse", tool);
  assert.equal(claude.agentState, "idle");
  // One that waited for a permission goes on, and Claude is at rest again.
  hook("PermissionRequest", tool);
  hook("PostToolUse", tool);
  assert.equal(claude.agentState, "working");
  await wait(900);
  assert.equal(claude.agentState, "idle");
  assert.deepEqual(rested, [["claude", "s1"]]);

  // The title turns until the last agent is done.
  await show("◐ 합성");
  hook("PostToolUse", tool);
  assert.equal(claude.agentState, "working");
  await wait(900);
  assert.equal(claude.agentState, "working");
  await show("✳ 합성");
  await wait(900);
  assert.equal(claude.agentState, "idle");
  assert.equal(rested.length, 2);
  screen.dispose();
});

test("Esc ends Claude's turn and closes its question, though no hook tells", async () => {
  const terminals = new Terminals();
  const screen = new TerminalScreen();
  const claude = info("claude", { agentKind: "claude", agentSessionId: "s1", agentState: "idle" });
  const entry: any = {
    info: claude,
    buffer: screen,
    process: { write() {}, resize() {}, kill() {} },
    colors: { consume: (output: string) => ({ output, replies: [] }) },
    cwdObserver: { consume: () => [] },
  };
  Object.assign(terminals as any, { claudeRestMs: 400, persist() {} });
  (terminals as any).entries.set("claude", entry);
  const rule = "─".repeat(60);
  const show = (...rows: string[]) =>
    (terminals as any).receive(
      entry,
      "\x1b[2J" + rows.map((row, i) => `\x1b[${30 - rows.length + i + 1};1H${row}`).join("") + "\x1b[28;3H",
    );
  const box = (hint: string) => [rule, "❯ ", rule, `  ⏸ manual mode on · ${hint}`];
  const hook = (hook_event_name: string, more = {}) =>
    terminals.markClaudeEvent("claude", claudeHookSchema.parse({ hook_event_name, session_id: "s1", ...more }));
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
  const until = async (state: string) => {
    for (let i = 0; i < 60 && claude.agentState !== state; i++) await wait(50);
    assert.equal(claude.agentState, state);
  };

  // The prompt is still at rest when the hook comes, just before the work.
  show(...box("? for shortcuts"));
  hook("UserPromptSubmit");
  await wait(150);
  show("✢ Razzmatazzing… (1s)", "", ...box("esc to interrupt"));
  await wait(900);
  assert.equal(claude.agentState, "working");
  let changes = 0;
  terminals.on("change", () => changes++);
  show("  ⎿  Interrupted · What should Claude do instead?", "", ...box("? for shortcuts"));
  await until("idle");
  assert.equal(changes, 1);

  // While the user reads further up with a draft in the box, no row tells
  // that Claude works; its window title does.
  hook("UserPromptSubmit");
  (terminals as any).receive(entry, "\x1b]0;◐ 합성\x07");
  const draft = [rule, "❯ 쓰다 만 글", rule, "  ⏸ manual mode on"];
  show("  - 합성 줄        Jump to bottom (ctrl+end) ↓", "", ...draft);
  await wait(900);
  assert.equal(claude.agentState, "working");
  // Esc before an answer leaves no note: the message is back in the box.
  (terminals as any).receive(entry, "\x1b]0;✳ 합성\x07");
  show("✻ Cooked for 3s", "", ...draft);
  await until("idle");

  // A question stays open for as long as the user needs.
  hook("PermissionRequest", { tool_name: "AskUserQuestion" });
  show(rule, " ☐ 색", "", "어느 색으로 할까요?", "", "❯ 1. 파랑", "  2. 빨강", "", "Enter to select · Esc to cancel");
  await wait(900);
  assert.equal(claude.agentState, "waiting");
  show("  ⎿  Interrupted · What should Claude do instead?", "", ...box("? for shortcuts"));
  await until("idle");

  // What a hook says counts anew, whatever the screen showed before.
  hook("PostToolUse", { tool_name: "Bash" });
  await wait(100);
  assert.equal(claude.agentState, "working");
  await until("idle");
  screen.dispose();
});

test("a question of Claude's stays open until its title turns, whatever ends meanwhile", async () => {
  const terminals = new Terminals();
  const screen = new TerminalScreen();
  const claude = info("claude", { agentKind: "claude", agentSessionId: "s1", agentState: "idle" });
  const entry: any = {
    info: claude,
    buffer: screen,
    process: { write() {}, resize() {}, kill() {} },
    colors: { consume: (output: string) => ({ output, replies: [] }) },
    cwdObserver: { consume: () => [] },
  };
  Object.assign(terminals as any, { claudeRestMs: 200, persist() {} });
  (terminals as any).entries.set("claude", entry);
  const rule = "─".repeat(60);
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
  const show = async (title: string, ...rows: string[]) => {
    (terminals as any).receive(entry, `${title && `\x1b]0;${title}\x07`}\x1b[2J\x1b[${31 - rows.length};1H${rows.join("\r\n")}`);
    await wait(50);
  };
  const box = [rule, "❯ ", rule, "  ⏸ manual mode on"];
  const asks = ["  어느 색으로 할까요?", "", "  ❯ 1. 파랑", "    2. 빨강", "", "  ↑/↓ to navigate · enter to select · esc to cancel"];
  const hook = (hook_event_name: string, more = {}) =>
    terminals.markClaudeEvent("claude", claudeHookSchema.parse({ hook_event_name, session_id: "s1", ...more }));
  const agent = { tool_name: "Bash", tool_input: { command: "node wait.mjs" }, agent_id: "agent-1" };

  // The order of a recording: the hook of a message that was sent at the last
  // moment and those of an agent come while the question is open.
  await show("◐ 합성", ...box);
  hook("UserPromptSubmit");
  await show("✳ 합성", ...asks);
  hook("PermissionRequest", { tool_name: "AskUserQuestion" });
  hook("UserPromptSubmit");
  assert.equal(claude.agentState, "waiting");
  hook("PostToolUse", agent);
  await wait(900);
  assert.equal(claude.agentState, "waiting");
  // The answer. Its hook can come before the title.
  hook("PostToolUse", { tool_name: "AskUserQuestion" });
  assert.equal(claude.agentState, "waiting");
  await show("◐ 합성", ...box);
  await wait(500);
  assert.equal(claude.agentState, "working");

  // The title first, as it mostly is.
  await show("✳ 합성", ...asks);
  hook("PermissionRequest", { tool_name: "Write" });
  await show("◐ 합성", ...box);
  hook("PostToolUse", { tool_name: "Write" });
  assert.equal(claude.agentState, "working");

  // Without a title the hooks decide.
  await show("", ...box);
  (terminals as any).receive(entry, "\x1b]0;합성\x07");
  await wait(50);
  hook("PermissionRequest", { tool_name: "Write" });
  hook("PostToolUse", agent);
  assert.equal(claude.agentState, "working");
  screen.dispose();
});

test("the phone keeps Claude's hook state, which its answer notice waits on", () => {
  const terminals = new Terminals();
  const claude = info("claude", { agentKind: "claude", agentSessionId: "s1", agentState: "idle" });
  (terminals as any).entries.set("claude", { info: claude, workingConversation: "s1", workingPrompt: true });
  assert.equal(terminals.activityList()[0].screenWorking, true);
  assert.equal(terminals.mobileList()[0].agentState, "idle");
  assert.equal(terminals.mobileList()[0].screenWorking, true, "its screen is told beside it");
});

test("Claude's reminder that it is at rest asks for nothing", () => {
  const terminals = new Terminals();
  (terminals as any).persist = () => {};
  (terminals as any).entries.set("claude", {
    info: info("claude", { agentKind: "claude", agentSessionId: "s1" }),
    buffer: new TerminalScreen(),
  });
  const after = (hook_event_name: string, more = {}) => {
    terminals.markClaudeEvent("claude", { hook_event_name, session_id: "s1", ...more } as any);
    return terminals.list()[0].agentState;
  };
  assert.equal(after("Stop"), "idle");
  assert.equal(after("Notification", { notification_type: "idle_prompt" }), "idle");
  assert.equal(after("Notification", { notification_type: "permission_prompt" }), "waiting");
  assert.equal(after("Notification"), "waiting");
});

test("Codex's working line counts with hints after its timer, as newer versions draw it", () => {
  const read = (lines: string[], cursorY: number) =>
    codexWorkingFooter(
      {
        baseY: 0,
        cursorY,
        getLine: (i) =>
          i < lines.length ? { translateToString: () => lines[i] } : undefined,
      },
      lines.length,
    );
  const live = (working: string) => [
    "• Ran ls synthetic",
    "",
    working,
    "  └ Tip: Type / to open the command popup; Tab autocompletes slash commands.",
    "",
    "› Ask Codex to do anything",
    "",
    "  gpt-6.2 high · ~/project · 합성 대화 · Main [default]",
    "  ← for agents · ? for shortcuts                ⚠ 1 warning · f2 to view",
  ];
  assert.equal(
    read(live("• Working (1m 48s • esc to interrupt) · 1 background terminal running · /ps to view · /stop to close"), 5),
    true,
  );
  assert.equal(read(live("• Working (12s • esc to interrupt)"), 5), true);
  // Finished: the summary line ends the search.
  assert.equal(read(live("• Worked for 1m 48s · 1 background terminal running"), 5), false);
  // A parenthesis after the hints is not Codex's line.
  assert.equal(read(live("• Working (3s) · see (notes) here"), 5), false);
});

test("Codex that writes a text works, though its working line is gone meanwhile", async () => {
  const screen = new TerminalScreen(),
    draw = (hints: string, draft = "Ask Codex to do anything") => {
      const rows = [
        "• 첫 문단을 쓰고 있습니다. Working (12s • esc to interrupt)이라는 말도 글에 나옵니다.",
        "",
        "",
        `› ${draft}`,
        "",
        "  gpt-6.2 high · ~/project · 합성 대화 · Main [default]",
        `  ${hints}`,
      ];
      screen.append(`\x1b[?1049h\x1b[?2004h\x1b[2J${rows.map((row, i) => `\x1b[${30 - rows.length + i + 1};1H${row}`).join("")}\x1b[27;3H`);
      return screen.codexScreen();
    };
  assert.deepEqual(await draw("← for agents · esc to interrupt"), {
    alternate: true,
    status: true,
    working: true,
    asks: false,
    ending: undefined,
  });
  assert.equal((await draw("esc to interrupt")).working, true);
  assert.equal((await draw("← for agents · esc to interrupt                ⚠ 1 warning · f2 to view")).working, true);
  // At rest, also with these words in a draft or in the text above.
  assert.deepEqual(await draw("← for agents · ? for shortcuts"), {
    alternate: true,
    status: true,
    working: false,
    asks: false,
    ending: undefined,
  });
  assert.equal((await draw("← for agents · ? for shortcuts", "1. 하나")).asks, false, "a draft with a list");
  assert.equal((await draw("← for agents · ? for shortcuts", "esc to interrupt")).working, false);
  // The keys of a question end with these words too, in a narrow window alone.
  screen.append("\x1b[2J\x1b[26;1H  › 1. Red\x1b[27;1H    2. Blue\x1b[29;1H  tab to add notes | enter to submit answer\x1b[30;1H  esc to interrupt\x1b[26;3H");
  const { working, asks } = await screen.codexScreen();
  assert.deepEqual({ working, asks }, { working: false, asks: true });
  screen.dispose();
});

test("an unbound Codex with a background terminal turns its tab red while it works", async () => {
  const terminals = new Terminals();
  const screen = new TerminalScreen();
  const entry: any = { info: info("unbound-bg"), buffer: screen };
  (terminals as any).entries.set("unbound-bg", entry);
  const listed = () => terminals.activityList().find((t) => t.id === "unbound-bg")!;
  screen.append("\x1b[?1049h\x1b[?2004h\x1b[2J");
  const rows = [
    "• Working (1m 48s • esc to interrupt) · 1 background terminal running · /ps to view · /stop to close",
    "  └ Tip: Type / to open the command popup; Tab autocompletes slash commands.",
    "",
    "› Ask Codex to do anything",
    "",
    "  gpt-6.2 high · ~/project · 합성 대화 · Main [default]",
    "  ← for agents · ? for shortcuts",
  ];
  rows.forEach((row, i) => screen.append(`\x1b[${30 - rows.length + i + 1};1H${row}`));
  screen.append("\x1b[27;3H");
  await (terminals as any).watchScreenAgent(entry);
  assert.equal(listed().screenAgent, "codex");
  assert.equal(listed().screenWorking, true);
  assert.equal(tabActivity(listed()), "working");
  screen.dispose();
});

test("Codex compacting or titling its reasoning still counts as working", async () => {
  const read = (working: string) => {
    const lines = [
      "• Ran ls synthetic",
      "",
      working,
      "  └ Making room to continue.",
      "  └ Tip: Use /permissions to control when Codex asks for confirmation.",
      "",
      "› Ask Codex to do anything",
      "",
      "  gpt-6.2 high · ~/project · 합성 대화 · Main [default]",
      "  ← for agents · ? for shortcuts",
    ];
    return codexWorkingFooter(
      {
        baseY: 0,
        cursorY: 6,
        getLine: (i) =>
          i < lines.length ? { translateToString: () => lines[i] } : undefined,
      },
      lines.length,
    );
  };
  // Codex shows its own header before the timer; the interrupt hint marks
  // the line whatever the header says.
  assert.equal(read("• Compacting context (2m 06s • esc to interrupt)"), true);
  assert.equal(read("• Inspecting the synthetic logs (12s • esc to interrupt)"), true);
  assert.equal(read("• Compacting context (2m 06s)"), true);
  // Without the hint an unknown header is not Codex's line.
  assert.equal(read("• Inspecting the synthetic logs (12s)"), false);
  assert.equal(read("(2m 06s • esc to interrupt)"), false);

  const terminals = new Terminals();
  const screen = new TerminalScreen();
  const entry: any = { info: info("unbound-compact"), buffer: screen };
  (terminals as any).entries.set("unbound-compact", entry);
  const listed = () => terminals.activityList().find((t) => t.id === "unbound-compact")!;
  screen.append("\x1b[?1049h\x1b[?2004h\x1b[2J");
  const rows = [
    "• Compacting context (2m 06s • esc to interrupt)",
    "  └ Making room to continue.",
    "  └ Tip: Use /permissions to control when Codex asks for confirmation.",
    "",
    "› Ask Codex to do anything",
    "",
    "  gpt-6.2 high · ~/project · 합성 대화 · Main [default]",
    "  ← for agents · ? for shortcuts",
  ];
  rows.forEach((row, i) => screen.append(`\x1b[${30 - rows.length + i + 1};1H${row}`));
  screen.append("\x1b[27;3H");
  await (terminals as any).watchScreenAgent(entry);
  assert.equal(listed().screenAgent, "codex");
  assert.equal(listed().screenWorking, true);
  assert.equal(tabActivity(listed()), "working");
  screen.dispose();
});

test("the phones are told how many questions Codex has open, not by a half-drawn frame", async () => {
  const terminals = new Terminals();
  const entry: any = {
    info: info("codex", { agentKind: "codex", agentSessionId: "s", agentState: "working" }),
    buffer: new TerminalScreen(),
    process: { write() {}, resize() {}, kill() {} },
    colors: { consume: (output: string) => ({ output, replies: [] }) },
    cwdObserver: { consume: () => [] },
  };
  (terminals as any).entries.set("codex", entry);
  let told = 0;
  terminals.on("mobileActivity", () => told++);
  const draw = (...list: string[]) =>
    (terminals as any).receive(
      entry,
      `\x1b[2J\x1b[H${["• Working (3s • esc to interrupt)", "", ...list, "", "› Ask Codex to do anything", "", "  gpt-6 high · /fixture"].join("\r\n")}`,
    );
  const count = () => terminals.mobileList()[0].questions;
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
  draw("• Queued follow-up inputs", "  ? 2 questions", "    ctrl+↑ to answer");
  await wait(500);
  assert.equal(count(), 2);
  assert.equal(terminals.activityList()[0].questions, undefined, "nothing of it is for the PC");
  const before = told;
  draw();
  await wait(400);
  assert.equal(count(), 2);
  draw("• Queued follow-up inputs", "  ? 2 questions", "    ctrl+↑ to answer");
  await wait(1500);
  assert.equal(count(), 2);
  assert.equal(told, before);
  draw();
  await wait(2200);
  assert.equal(count(), undefined);
  assert.equal(told, before + 1);
});
