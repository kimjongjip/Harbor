import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { resolve, join, sep } from "node:path";
import { Store } from "./store.js";
import { Hub } from "./hub.js";

test("removing a server forgets it and its app sessions, keeps the default and survives a failed save", async (t) => {
  const root = resolve(".cache/host-remove-tests");
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, "store-"));
  t.after(async () => {
    assert.ok(dir.startsWith(root + sep));
    await rm(dir, { recursive: true, force: true });
  });
  const store = new Store(dir),
    hub = new Hub(store);
  const local = hub.host("local");
  const base = { ...local, kind: "ssh" as const, address: "fixture.invalid" };
  const kept = hub.addHost({ ...base, name: "Fixture server" });
  const duplicate = hub.addHost({ ...base, name: "Fixture server" });
  const session = (id: string, hostId: string) => ({
    id,
    hostId,
    threadId: `thread-${id}`,
    title: "Fixture session",
    cwd: "/fixture",
    model: "",
    permission: "workspace-write" as const,
    createdAt: 1,
    updatedAt: 1,
  });
  store.session(session("on-duplicate", duplicate.id));
  store.session(session("on-kept", kept.id));
  const reopened = new Hub(new Store(dir));
  assert.equal(reopened.sessions.size, 2);

  // A failed save leaves the server registered, in memory and on disk.
  const save = t.mock.method(reopened.store, "save", () => {
    throw new Error("fixture disk failure");
  });
  assert.throws(() => reopened.removeHost(duplicate.id), /fixture disk failure/);
  assert.ok(reopened.hosts.has(duplicate.id));
  assert.equal(reopened.store.data.hosts.length, 3);
  assert.equal(reopened.sessions.size, 2);
  save.mock.restore();

  reopened.passwords.set(duplicate.id, "fixture-password");
  reopened.removeHost(duplicate.id);
  assert.equal(reopened.hosts.has(duplicate.id), false);
  assert.equal(reopened.passwords.has(duplicate.id), false);
  assert.deepEqual([...reopened.sessions.keys()], ["on-kept"]);
  assert.throws(() => reopened.host(duplicate.id), /서버를 찾을 수 없습니다/);
  const saved = new Store(dir).data;
  assert.deepEqual(
    saved.hosts.map((host) => host.id),
    ["local", kept.id],
  );
  assert.deepEqual(
    saved.sessions.map((item) => item.id),
    ["on-kept"],
  );
  assert.match(saved.activities[0].text, /Fixture server 서버 삭제/);

  // The default server stays, and so does the last one left.
  assert.throws(() => reopened.removeHost("local"), /삭제할 수 없습니다/);
  reopened.removeHost(kept.id);
  assert.deepEqual([...reopened.hosts.keys()], ["local"]);
  assert.throws(() => reopened.removeHost("missing"), /서버를 찾을 수 없습니다/);
});

test("removing a server refuses while its app connection runs work", async (t) => {
  const root = resolve(".cache/host-remove-tests");
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, "store-"));
  t.after(async () => {
    assert.ok(dir.startsWith(root + sep));
    await rm(dir, { recursive: true, force: true });
  });
  const store = new Store(dir),
    hub = new Hub(store);
  const remote = hub.addHost({
    ...hub.host("local"),
    kind: "ssh",
    name: "Busy fixture",
  });
  store.session({
    id: "busy",
    hostId: remote.id,
    threadId: "thread-busy",
    title: "Busy",
    cwd: "/fixture",
    model: "",
    permission: "workspace-write",
    createdAt: 1,
    updatedAt: 1,
  });
  const busy = new Hub(new Store(dir));
  busy.host(remote.id).status = "connected";
  busy.session("busy").status = "running";
  assert.throws(() => busy.removeHost(remote.id), /실행 중인 작업/);
  assert.ok(busy.hosts.has(remote.id));
  busy.host(remote.id).status = "connecting";
  assert.throws(() => busy.removeHost(remote.id), /연결 확인이 끝난 뒤/);
  busy.host(remote.id).status = "connected";
  busy.session("busy").status = "idle";
  busy.removeHost(remote.id);
  assert.equal(busy.hosts.has(remote.id), false);
});
