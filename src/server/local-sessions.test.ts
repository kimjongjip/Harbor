import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import type { TerminalInfo } from "../shared/types.js";
import { LocalSessions, localSessionRecord } from "./local-sessions.js";

const base = (patch: Partial<TerminalInfo> = {}): TerminalInfo => ({
  id: "11111111-2222-4333-8444-555555555555",
  hostId: "local",
  title: "이 컴퓨터 1",
  cwd: "D:\\work\\lab",
  program: "shell",
  exited: false,
  ...patch,
});

test("a local terminal comes back resuming the conversation it showed", () => {
  assert.deepEqual(localSessionRecord(base()), {
    id: base().id,
    hostId: "local",
    title: "이 컴퓨터 1",
    cwd: "D:\\work\\lab",
    program: "shell",
  });
  const claude = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  assert.deepEqual(
    localSessionRecord(base({ agentKind: "claude", agentSessionId: claude, claudePeerChannel: true })),
    { ...localSessionRecord(base())!, program: "claude-resume", resumeThreadId: claude, claudePeerChannel: true },
  );
  assert.equal(
    localSessionRecord(base({ agentKind: "codex", resumeThreadId: "thread-1" }))?.program,
    "resume",
  );
  assert.equal(
    localSessionRecord(base({ agentKind: "antigravity", agentSessionId: claude, program: "antigravity-cli" }))?.program,
    "antigravity-cli",
  );
  assert.equal(
    localSessionRecord(base({ agentKind: "antigravity", agentSessionId: claude, program: "antigravity" }))?.program,
    "antigravity",
  );
  // A CLI that exited leaves an ordinary shell in that folder.
  assert.equal(localSessionRecord(base({ agentKind: "claude" }))?.program, "shell");
  // Exited, lab and untouched startup terminals are not reopened.
  assert.equal(localSessionRecord(base({ exited: true })), undefined);
  assert.equal(localSessionRecord(base({ startupPlaceholder: true })), undefined);
  assert.equal(
    localSessionRecord(base({ researchSettings: { model: "x", effort: "high" } } as Partial<TerminalInfo>)),
    undefined,
  );
});

test("the saved list follows changes, keeps only local terminals and freezes at shutdown", async (t) => {
  const root = resolve(".cache/local-sessions-tests");
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, "run-"));
  t.after(async () => {
    assert.ok(resolve(dir).startsWith(root + sep));
    await rm(dir, { recursive: true, force: true });
  });
  const sessions = new LocalSessions(dir);
  assert.deepEqual(sessions.load(), []);
  let terminals: TerminalInfo[] = [
    base(),
    base({ id: "22222222-2222-4333-8444-555555555555", hostId: "server" }),
  ];
  const isLocal = (id: string) => id === "local";
  const settle = () => new Promise((done) => setTimeout(done, 600));
  sessions.schedule(() => terminals, isLocal);
  await settle();
  assert.deepEqual(sessions.load().map((item) => item.id), [base().id]);
  // A user close removes it.
  terminals = [];
  sessions.schedule(() => terminals, isLocal);
  await settle();
  assert.deepEqual(sessions.load(), []);
  terminals = [base()];
  sessions.schedule(() => terminals, isLocal);
  await settle();
  // At shutdown the terminals exit with the backend; the list must survive.
  sessions.stop();
  terminals = [base({ exited: true })];
  sessions.schedule(() => terminals, isLocal);
  await settle();
  assert.deepEqual(new LocalSessions(dir).load().map((item) => item.id), [base().id]);
  // A damaged file or record is ignored rather than failing the start.
  await writeFile(join(dir, "local-terminals.json"), "{not json");
  assert.deepEqual(new LocalSessions(dir).load(), []);
  await writeFile(
    join(dir, "local-terminals.json"),
    JSON.stringify({ version: 1, terminals: [{ id: "bad" }, localSessionRecord(base())] }),
  );
  assert.deepEqual(new LocalSessions(dir).load().map((item) => item.id), [base().id]);
  assert.match(await readFile(join(dir, "local-terminals.json"), "utf8"), /"version":1/);
});
