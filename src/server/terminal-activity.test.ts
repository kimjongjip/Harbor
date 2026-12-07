import test from "node:test";
import assert from "node:assert/strict";
import { Terminals } from "./terminals.js";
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

test("the desktop list marks Codex working from its screen only for the conversation it has open", () => {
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
  assert.equal(listed.claude.screenWorking, undefined);
  assert.equal(codex.screenWorking, undefined, "the stored terminal is not changed");
  // The phone keeps its own view of the same signal.
  const phone = Object.fromEntries(terminals.mobileList().map((t) => [t.id, t]));
  assert.equal(phone.codex.agentState, "working");
  assert.equal(phone.stale.agentState, "idle");
});
