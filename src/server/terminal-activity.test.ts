import test from "node:test";
import assert from "node:assert/strict";
import { Terminals } from "./terminals.js";
import { TerminalScreen } from "./terminal-screen.js";
import { claudeHookSchema, type ClaudeHookEvent } from "./claude-hooks.js";
import { claudeWorkingFooter } from "../shared/claude-working-footer.js";
import { codexWorkingFooter } from "../shared/codex-working-footer.js";
import { tabActivity } from "../client/terminal-activity.js";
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

test("a tab is red while its AI works and green when it waits for input", () => {
  assert.equal(tabActivity(info("a", { agentKind: "claude", agentState: "working" })), "working");
  assert.equal(tabActivity(info("b", { agentKind: "codex", agentState: "idle" })), "ready");
  // Asking for approval or an answer is waiting for the user as well.
  assert.equal(tabActivity(info("c", { agentKind: "claude", agentState: "waiting" })), "ready");
  // Codex that only shows its working footer on screen.
  assert.equal(tabActivity(info("d", { agentKind: "codex", screenWorking: true })), "working");
  assert.equal(tabActivity(info("e", { agentKind: "codex" })), "ready");
  assert.equal(tabActivity(info("f")), "shell");
  assert.equal(tabActivity(info("g", { agentKind: "claude", agentState: "working", connectionState: "reconnecting" })), "offline");
  assert.equal(tabActivity(info("h", { agentKind: "claude", exited: true })), "offline");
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

  // A permission request waits for the user: green, the dialog has no hint.
  event("PermissionRequest", { tool_name: "Bash" });
  receive(approval);
  await settle();
  assert.equal(listed().screenWorking, undefined);
  assert.equal(tabActivity(listed()), "ready");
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
  const read = (lines: string[], cursorY: number) =>
    claudeWorkingFooter(
      {
        baseY: 0,
        cursorY,
        getLine: (i) =>
          i < lines.length ? { translateToString: () => lines[i] } : undefined,
      },
      Math.max(lines.length, 30),
    );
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
  // Not working: the summary after a turn, a quoted hint, a dialog.
  assert.deepEqual(read(["✻ Worked for 1m 41s", rule, "❯ ", rule, "  ? for shortcuts"], 2), { working: false, prompt: false });
  assert.deepEqual(read(["⏺ Press esc to interrupt a turn · esc to interrupt", "", rule, "❯ ", rule, "  ? for shortcuts"], 3), { working: false, prompt: false });
  assert.deepEqual(
    read(["╭" + "─".repeat(38) + "╮", "│ Do you want to proceed?             │", "│ ❯ 1. Yes                             │", "╰" + "─".repeat(38) + "╯", "  Esc to cancel"], 2),
    { working: false, prompt: false },
  );
});

test("the phone keeps Claude's hook state, which its answer notice waits on", () => {
  const terminals = new Terminals();
  const claude = info("claude", { agentKind: "claude", agentSessionId: "s1", agentState: "idle" });
  (terminals as any).entries.set("claude", { info: claude, workingConversation: "s1", workingPrompt: true });
  assert.equal(terminals.activityList()[0].screenWorking, true);
  assert.equal(terminals.mobileList()[0].agentState, "idle");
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
