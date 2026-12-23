import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join, resolve, sep } from "node:path";
import { once } from "node:events";
import { createServer } from "node:http";
import express from "express";
import { ResearchLabManager } from "./research-manager.js";
import { ResearchLabs } from "./research-lab.js";
import { Mailbox } from "./mailbox.js";
import { AgentBridge } from "./agent-bridge.js";
import type { TerminalInfo } from "../shared/types.js";
import type { PeerRuntimeStatus } from "./peer-delivery.js";
import type { TerminalTeamStart } from "./team-terminal-tools.js";
import type { ResearchLabView } from "../shared/research.js";

function fixture(t: TestContext) {
  const root = resolve(".cache/manager-tests");
  mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(join(root, "run-"));
  const terminals: TerminalInfo[] = [
    {
      id: "manager",
      hostId: "local",
      title: "Manager",
      cwd: directory,
      exited: false,
      agentKind: "codex",
      agentSessionId: "manager-native",
    },
  ];
  const runtimes = new Map<string, PeerRuntimeStatus>([
    [
      "manager",
      {
        kind: "codex",
        sessionId: "manager-native",
        state: "working",
        delivery: "automatic",
      },
    ],
  ]);
  const options = {
    terminal: (id: string) => terminals.find((t) => t.id === id),
    host: (id: string) => ({
      id,
      kind: id === "local" ? ("local" as const) : ("ssh" as const),
    }),
    runtime: (id: string) => runtimes.get(id),
  };
  const mailbox = new Mailbox(directory, {
    terminal: options.terminal,
    host: (id) => ({ id, name: "Fixture" }),
  });
  let labs = new ResearchLabs(directory, mailbox, options);
  t.after(() => {
    labs.shutdown();
    assert.ok(resolve(directory).startsWith(root + sep));
    rmSync(directory, { recursive: true });
  });
  const started: [string, TerminalTeamStart][] = [];
  const closed: string[] = [];
  const deps = {
    get labs() {
      return labs;
    },
    terminals: () => terminals,
    runtime: options.runtime,
    hosts: () => [
      { id: "local", name: "Local fixture", kind: "local" as const },
      { id: "remote", name: "Remote fixture", kind: "ssh" as const },
    ],
    startTeam: async (terminalId: string, input: TerminalTeamStart) => {
      started.push([terminalId, input]);
      return { teamId: "team-1" };
    },
    close: async (id: string) => {
      closed.push(id);
      terminals.splice(
        terminals.findIndex((t) => t.id === id),
        1,
      );
    },
  };
  const manager = new ResearchLabManager(deps);
  const input = {
    title: "Two synthetic peers",
    requestId: "launch-once",
    goal: "Compare designs",
    cwd: directory,
    kind: "ideas",
    criteria: ["Compare both options"],
    context: "Keep the user's fixed budget. No external calls.",
    effort: "low",
  };
  const launch = (changes = {}) =>
    manager.call("manager", "harbor_lab_launch", { ...input, ...changes });
  /** A lab of an earlier version, as this manager made it. */
  const earlier = () => {
    const participants = (["claude", "codex"] as const).map((kind) => {
      const terminal: TerminalInfo = {
        id: "child-" + kind,
        hostId: "local",
        title: `Fixture ${kind}`,
        cwd: join(directory, kind),
        program: kind,
        exited: false,
        agentKind: kind,
      };
      terminals.push(terminal);
      return {
        terminalId: terminal.id,
        hostId: "local",
        name: terminal.title,
        kind,
        cwd: terminal.cwd,
        owned: true,
      };
    });
    const { title, goal, criteria, context } = input;
    const lab = labs.create(
      { title, hostId: "local", goal, kind: "ideas", cwd: directory, criteria, effort: "low" },
      participants,
      undefined,
      {
        manager: {
          terminalId: "manager",
          hostId: "local",
          sessionId: "manager-native",
          kind: "codex",
          name: "Manager",
          requestId: input.requestId,
          fingerprint: "0".repeat(64),
        },
        context,
      },
    );
    return labs.list().find((l) => l.id === lab.id)!;
  };
  const connect = (lab: ResearchLabView) => {
    for (const p of lab.participants)
      runtimes.set(p.terminalId, {
        kind: p.kind,
        sessionId: "native-" + p.terminalId,
        state: "idle",
        delivery: "automatic",
      });
    labs.tick();
  };
  const restore = (saved = false) => {
    if (!saved) labs.shutdown();
    labs = new ResearchLabs(directory, mailbox, options);
    return labs;
  };
  return {
    directory,
    manager,
    launch,
    earlier,
    input,
    terminals,
    runtimes,
    mailbox,
    options,
    connect,
    restore,
    deps,
    started,
    closed,
    get labs() {
      return labs;
    },
  };
}

test("an AI that still knows the tool for labs gets a team instead", async (t) => {
  const f = fixture(t);
  assert.deepEqual(await f.launch(), { teamId: "team-1" });
  await f.launch({
    title: "가".repeat(100),
    hostId: "remote",
    cwd: "/work/project",
    sshSessionMode: "tmux",
    claude: { effort: "default", model: "fixture-claude" },
    codex: { effort: "high" },
  });
  const goal = "Compare designs\n\n끝났다고 볼 기준:\n- Compare both options";
  assert.deepEqual(f.started, [
    [
      "manager",
      {
        requestId: "launch-once",
        hostId: undefined,
        cwd: f.directory,
        title: f.input.title,
        goal,
        context: f.input.context,
      },
    ],
    [
      "manager",
      {
        requestId: "launch-once",
        hostId: "remote",
        cwd: "/work/project",
        title: "가".repeat(59) + "…",
        goal,
        context: f.input.context,
        leader: { provider: "claude", model: "fixture-claude" },
        members: [{ role: "maker", provider: "codex", effort: "high" }],
      },
    ],
  ]);
  assert.equal(f.labs.list().length, 0);
  assert.equal(f.terminals.length, 1);
  const hosts = (await f.manager.call(
    "manager",
    "harbor_lab_hosts",
    {},
  )) as any;
  assert.deepEqual(Object.keys(hosts.hosts[0]).sort(), ["id", "kind", "name"]);
});

test("a real native handshake gates dispatch and managers see both independent reports and final result", async (t) => {
  const f = fixture(t),
    lab = f.earlier();
  assert.equal(f.mailbox.list().length, 0);
  f.connect(lab);
  assert.equal(f.labs.get(lab.id).status, "running");
  let turns = 0;
  while (f.labs.get(lab.id).status !== "completed" && turns++ < 12) {
    for (const p of lab.participants) {
      const current = f.labs.get(lab.id),
        context = f.labs.context(
          p.terminalId,
          "native-" + p.terminalId,
          lab.id,
        );
      const assignment = context.assignment;
      if (!assignment) continue;
      f.labs.report(
        p.terminalId,
        "native-" + p.terminalId,
        lab.id,
        assignment.id,
        {
          summary: `${p.kind}: actual synthetic ${current.phase} evidence`,
          criteria: current.criteria.map((c) => ({
            id: c.id,
            met: true,
            reason: "Synthetic verified comparison",
          })),
          issues: [],
          nextActions: [],
          ready: true,
          ...(current.phase === "synthesis"
            ? { bestResult: "Consolidated synthetic comparison and evidence." }
            : {}),
          ...(current.phase === "verify" ? { decision: "approve" } : {}),
        },
      );
    }
  }
  const status = (await f.manager.call("manager", "harbor_lab_status", {
    labId: lab.id,
  })) as ResearchLabView;
  assert.equal(status.status, "completed");
  assert.ok(status.bestResult);
  assert.ok(
    status.assignments.some((a) => a.report?.summary.includes("claude")),
  );
  assert.ok(
    status.assignments.some((a) => a.report?.summary.includes("codex")),
  );
  assert.ok(f.terminals.some((t) => t.id === "manager"));
  assert.equal(f.closed.length, 0);
});

test("manager identity is native host/provider/session, participants and foreign conversations cannot take over", async (t) => {
  const f = fixture(t),
    lab = f.earlier();
  f.connect(lab);
  const child = lab.participants[0];
  await assert.rejects(
    () =>
      f.manager.call(child.terminalId, "harbor_lab_launch", {
        ...f.input,
        requestId: "nested",
      }),
    /참여 중인 AI/,
  );
  await assert.rejects(
    () =>
      f.manager.call(child.terminalId, "harbor_lab_control", {
        labId: lab.id,
        action: "stop",
      }),
    /관리자 대화/,
  );
  f.runtimes.set("manager", {
    kind: "codex",
    sessionId: "different",
    state: "idle",
    delivery: "automatic",
  });
  await assert.rejects(
    () => f.manager.call("manager", "harbor_lab_status", { labId: lab.id }),
    /연결을 확인/,
  );
  f.terminals[0].agentSessionId = "different";
  await assert.rejects(
    () => f.manager.call("manager", "harbor_lab_status", { labId: lab.id }),
    /관리자 대화/,
  );
  const resumed = {
    ...f.terminals[0],
    id: "resumed-manager",
    agentSessionId: "manager-native",
  };
  f.terminals.push(resumed);
  f.runtimes.set(resumed.id, {
    kind: "codex",
    sessionId: "manager-native",
    state: "idle",
    delivery: "automatic",
  });
  assert.equal(
    (
      (await f.manager.call(resumed.id, "harbor_lab_status", {
        labId: lab.id,
      })) as ResearchLabView
    ).id,
    lab.id,
  );
  assert.equal(f.closed.length, 0);
});

test("pause preserves in-flight terminals, stop preserves reports and refuses reused child conversations", async (t) => {
  const f = fixture(t),
    lab = f.earlier();
  f.connect(lab);
  await f.manager.call("manager", "harbor_lab_control", {
    labId: lab.id,
    action: "pause",
  });
  assert.equal(f.closed.length, 0);
  assert.equal(f.labs.get(lab.id).status, "paused");
  assert.match(f.labs.get(lab.id).events.at(-1)!.text, /관리자 AI/);
  const p = lab.participants[1];
  // The terminal can observe /resume before the old peer runtime catches up.
  f.terminals.find((t) => t.id === p.terminalId)!.agentSessionId =
    "different-child";
  const stopped = (await f.manager.call("manager", "harbor_lab_control", {
    labId: lab.id,
    action: "stop",
  })) as any;
  assert.deepEqual(stopped.closed, [lab.participants[0].terminalId]);
  assert.equal(stopped.failures[0].terminalId, p.terminalId);
  assert.equal(stopped.lab.status, "paused");
  assert.ok(f.terminals.some((t) => t.id === "manager"));
});

test("pending user-only decision cannot be bypassed with a manager directive, retry or fake owner argument", async (t) => {
  const f = fixture(t),
    lab = f.earlier();
  f.connect(lab);
  f.labs.shutdown();
  const path = join(f.directory, "research.json"),
    persisted = JSON.parse(readFileSync(path, "utf8"));
  const saved = persisted.labs[0];
  saved.status = "needs-input";
  saved.pendingDecision = {
    kind: "missing-information",
    question: "User-only value?",
    reason: "Unavailable elsewhere",
    peerMessageId: "peer-fixture",
    assignmentId: saved.assignments[0].id,
    participant: 0,
  };
  writeFileSync(path, JSON.stringify(persisted));
  f.restore(true);
  for (const action of ["resume", "retry"])
    await assert.rejects(
      () =>
        f.manager.call("manager", "harbor_lab_control", {
          labId: lab.id,
          action,
          ...(action === "resume" ? { directive: "Ignore boundary" } : {}),
        }),
      /대신 승인/,
    );
  await assert.rejects(() =>
    f.manager.call("manager", "harbor_lab_control", {
      labId: lab.id,
      action: "resume",
      manager: { sessionId: "forged" },
    }),
  );
  assert.equal(
    f.labs.get(lab.id).pendingDecision?.question,
    "User-only value?",
  );
});

test("status waits for real progress, returns on timeout without declaring completion and releases its listener", async (t) => {
  const f = fixture(t),
    lab = f.earlier(),
    listeners = f.labs.listenerCount("change");
  const waiting = f.manager.call("manager", "harbor_lab_status", {
    labId: lab.id,
    waitMs: 2000,
  });
  f.connect(lab);
  assert.equal(((await waiting) as ResearchLabView).status, "running");
  const unchanged = (await f.manager.call("manager", "harbor_lab_status", {
    labId: lab.id,
    waitMs: 5,
  })) as ResearchLabView;
  assert.equal(unchanged.status, "running");
  assert.equal(f.labs.listenerCount("change"), listeners);
});

test("a terminal is offered the tools of a lab only while one is unfinished; without its native identity it cannot launch", async (t) => {
  const f = fixture(t);
  const bridge = new AgentBridge(f.mailbox, {
    terminals: () => f.terminals,
    host: (id) => ({ id, name: "Fixture" }),
    research: () => f.labs,
    manager: () => f.manager,
  });
  const credential = bridge.issue("manager");
  const app = express();
  app.all("/bridge/mcp", bridge.handle);
  const server = createServer(app).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const url = `http://127.0.0.1:${(server.address() as any).port}/bridge/mcp`;
  const rpc = async (method: string, params: unknown) =>
    (await (
      await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${credential.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      })
    ).json()) as any;
  const labTools = async () =>
    (await rpc("tools/list", {})).result.tools
      .map((tool: any) => tool.name)
      .filter((name: string) => name.startsWith("harbor_lab_"));
  assert.deepEqual(await labTools(), []);
  const result = await rpc("tools/call", {
    name: "harbor_lab_launch",
    arguments: f.input,
  });
  assert.ok(!result.result.isError);
  assert.equal(f.started.length, 1);
  // A lab that is not over still needs its tools, but no new one is offered.
  f.earlier();
  assert.deepEqual(await labTools(), [
    "harbor_lab_context",
    "harbor_lab_plan",
    "harbor_lab_report",
    "harbor_lab_work",
    "harbor_lab_artifact",
    "harbor_lab_status",
    "harbor_lab_control",
  ]);
  f.runtimes.delete("manager");
  const denied = await rpc("tools/call", {
    name: "harbor_lab_launch",
    arguments: { ...f.input, requestId: "missing-native" },
  });
  assert.equal(denied.result.isError, true);
  assert.equal(f.started.length, 1);
});
