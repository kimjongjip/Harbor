import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import type { TerminalInfo } from "../shared/types.js";
import {
  NOTE_FIELD_LIMIT,
  NOTE_METRIC_NAME_LIMIT,
  NOTE_POST_LIMIT,
  NOTE_TEXT_LIMIT,
  NOTE_TOPIC_LIMIT,
  NOTE_TO_LIMIT,
  NOTE_UNIT_LIMIT,
  NOTE_WORK_LIMIT,
} from "../shared/notes.js";
import {
  noteExchange,
  notePythonPattern,
  noteReplyMarker,
  noteScript,
} from "./note-script.js";
import { NoteStore, type NoteInput } from "./note-store.js";
import { Notes, noteHostKey } from "./notes.js";
import { NotesSync } from "./notes-sync.js";

// Servers run python3. A Windows PC has none, so name one to run these there.
const python =
  process.env.HARBOR_TEST_PYTHON ||
  (process.platform === "win32" ? undefined : "python3");
const skip = python ? false : "HARBOR_TEST_PYTHON is not set";
/** Makes a Windows Python look like the server's for what the scripts use. */
const server = `import os, time
if not hasattr(os,'getuid'):
    os.getuid=lambda: os.stat(os.path.expanduser('~')).st_uid
    os.chmod=lambda *a: None
    def patient(a, b, replace=os.replace):
        # Windows refuses it while another process has one of the files open.
        for _ in range(100):
            try:
                return replace(a, b)
            except PermissionError:
                time.sleep(0.02)
        replace(a, b)
    os.replace=patient
if os.environ.get('FIXTURE_CWD'):
    os.getcwd=lambda: os.environ['FIXTURE_CWD']
    os.path.realpath=lambda p,**k: p
if os.environ.get('FIXTURE_CWD')=='gone':
    def gone(): raise FileNotFoundError('gone')
    os.getcwd=gone
`;

function run(
  code: string,
  home: string,
  { args = [], input = "", cwd = "", token = "", env = {} }: { args?: string[]; input?: string; cwd?: string; token?: string; env?: Record<string, string> } = {},
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((done, reject) => {
    const child = spawn(python!, ["-X", "utf8", "-c", server + code, ...args], {
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        PWD: cwd,
        FIXTURE_CWD: cwd,
        HARBOR_SESSION_TOKEN: token,
        ...env,
      },
      windowsHide: true,
    });
    let stdout = "",
      stderr = "";
    child.stdout.setEncoding("utf8").on("data", (d) => (stdout += d));
    child.stderr.setEncoding("utf8").on("data", (d) => (stderr += d));
    child.on("error", reject);
    child.on("close", (status) =>
      done({
        status,
        stdout: stdout.replaceAll("\r\n", "\n"),
        stderr: stderr.replaceAll("\r\n", "\n"),
      }),
    );
    child.stdin.end(input);
  });
}

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const terminal = (id: string, hostId: string, session: string): TerminalInfo =>
  ({
    id,
    hostId,
    title: `Tab ${id}`,
    cwd: "/srv/demo",
    agentKind: "codex",
    agentSessionId: session,
    connectionState: "connected",
  }) as TerminalInfo;

type Exchange = (hostId: string, command: string, input: string) => Promise<string>;
function setup(
  exchange: Exchange,
  {
    terminals = [terminal("t1", "gpu", "s1"), terminal("t2", "gpu", "s2")],
    tokens = { t1: "token-one", t2: "token-two" } as Record<string, string>,
    directory = undefined as string | undefined,
    deleted = new Set<string>(),
    /** Two entries of one server have the same. */
    address = (id: string) => id,
    results = undefined as { source: any; line: any }[] | undefined,
  } = {},
) {
  let now = Date.UTC(2026, 0, 5, 3);
  const notes = new Notes(directory, {
    terminals: () => terminals,
    host: (id) =>
      deleted.has(id)
        ? undefined
        : { id, name: id.toUpperCase(), kind: id === "pc" ? "local" : "ssh", address: address(id) },
    probe: async () => ({ root: "/srv/demo", home: "/home/demo" }),
    exists: async () => "found",
    clock: () => now,
    ...(results ? { result: (source: unknown, line: unknown) => void results.push({ source, line }) } : {}),
  });
  const sync = new NotesSync({
    notes,
    terminals: () => terminals,
    scope: (id) => (tokens[id] ? hash(tokens[id]) : undefined),
    exchange,
    clock: () => now,
  });
  return { notes, sync, terminals, tokens, tick: (ms: number) => (now += ms), now: () => now };
}
/** The server's side, in a folder of this computer. */
const onServer =
  (home: string): Exchange =>
  async (_host, _command, input) => {
    const answer = await run(noteExchange, home, { input });
    assert.equal(answer.status, 0, answer.stderr);
    return answer.stdout;
  };
/** The same over a connection that can be lost. */
function unstable(home: string) {
  let until = Infinity;
  const lost: string[] = [];
  const exchange: Exchange = async (host, command, input) => {
    if (--until) return onServer(home)(host, command, input);
    lost.push(input);
    throw new Error("connection lost");
  };
  return {
    exchange,
    /** Loses the next exchange, or a later one. */
    lose: (nth = 1) => (until = nth),
    /** The server does only now what the lost ones asked. */
    async late() {
      for (const input of lost) await onServer(home)("", "", input);
    },
  };
}
const answer = (reply: object) =>
  noteReplyMarker + JSON.stringify({ inbox: [], missing: [], removed: [], more: false, ...reply });
const inboxOf = (home: string) => {
  const folder = join(home, ".harbor", "notes", "inbox");
  return existsSync(folder)
    ? readdirSync(folder).map((name) => JSON.parse(readFileSync(join(folder, name), "utf8")))
    : [];
};
const demo = { hostId: "gpu", path: "/srv/demo" };

function temporaryHome() {
  const parent = resolve(".cache/notes-sync-tests");
  mkdirSync(parent, { recursive: true });
  const home = mkdtempSync(join(parent, "home-"));
  return { home, clean: () => rmSync(home, { recursive: true, force: true }) };
}

test(
  "a server gets a copy of its project, and lines written there while Harbor was away come back once",
  { skip, timeout: 60_000 },
  async () => {
    const { home, clean } = temporaryHome();
    try {
      let exchanges = 0;
      const f = setup(async (_host, _command, input) => {
        exchanges++;
        const answer = await run(noteExchange, home, { input });
        assert.equal(answer.status, 0, answer.stderr);
        return answer.stdout;
      });
      const project = f.notes.store.createProject("데모");
      f.notes.store.link(project.id, { hostId: "gpu", path: "/srv/demo" });
      f.notes.store.describe(project.id, "정확도 90%", "데이터는 그대로");
      f.notes.store.add(project.id, { kind: "fact", text: "학습은 2시간 걸린다" }, { by: "user" });
      f.notes.store.add(project.id, { kind: "post", text: "모두 확인하세요" }, { by: "user" });
      const other = f.notes.store.createProject("다른 프로젝트");
      f.notes.store.link(other.id, { hostId: "pc", path: "C:\\work" });
      await f.sync.sync("gpu");
      assert.equal(f.notes.view().copies[0].error, undefined);
      const root = join(home, ".harbor", "notes");
      assert.ok(existsSync(join(root, project.id, "NOTES.md")));
      assert.ok(!existsSync(join(root, other.id)), "another project stays off this server");

      const script = readFileSync(join(home, ".harbor", "notes.py"), "utf8");
      assert.equal(script, noteScript);
      const inside = { cwd: "/srv/demo/src", token: "token-one" };
      const cli = (args: string[], options = inside) => run(script, home, { args, ...options });
      const read = await cli(["read"]);
      assert.equal(read.status, 0, read.stderr);
      assert.match(read.stdout, /정확도 90%/);
      assert.match(read.stdout, /학습은 2시간 걸린다/);

      const evidence = join(home, "result.json");
      writeFileSync(evidence, "{}");
      const saved = await Promise.all([
        cli(["add", "fact", "배치 64는 메모리가 부족하다", "--topic", "메모리"]),
        cli([
          "add", "trial", "학습률 두 배", "--outcome", "dropped", "--result", "발산",
          "--reason", "손실이 커짐", "--metric", "정확도=71.5 % (기준 80)", "--evidence", evidence,
        ]),
        cli(["add", "fact", "GPU는 두 장이다", "--server"], { cwd: "/srv/demo", token: "" }),
        cli(["post", "데이터를 옮겼습니다", "--to", "Tab t2"], { cwd: "/srv/demo", token: "token-two" }),
        cli(["work", "start", "학습률 실험"]),
      ]);
      for (const item of saved) assert.equal(item.status, 0, item.stderr);
      assert.match(saved[4].stdout, /지금 하는 일/);
      const waiting = await cli(["search", "배치"]);
      assert.match(waiting.stdout, /아직 합쳐지지 않음.*배치 64/);
      assert.equal(readdirSync(join(root, "inbox")).length, 5);

      f.tick(61_000);
      const before = exchanges;
      await f.sync.sync("gpu");
      assert.equal(exchanges - before, 2, "one to collect, one to confirm and refresh");
      const notebook = f.notes.store.get(project.id);
      const fact = notebook.entries.find((e) => e.text.startsWith("배치"))!;
      assert.equal(fact.topic, "메모리");
      assert.equal(fact.author.title, "Tab t1");
      assert.equal(fact.author.sessionId, "s1");
      assert.equal(fact.author.host, "GPU");
      const trial = notebook.entries.find((e) => e.kind === "trial")!;
      assert.deepEqual(trial.metrics, [{ name: "정확도", value: 71.5, unit: "%", baseline: 80 }]);
      assert.equal(notebook.entries.find((e) => e.to)?.author.title, "Tab t2");
      assert.equal(notebook.work[0].text, "학습률 실험");
      const serverNotes = f.notes.store.hostIfAny("gpu")!;
      assert.equal(serverNotes.entries[0].text, "GPU는 두 장이다");
      assert.equal(serverNotes.entries[0].author.title, undefined);
      assert.deepEqual(readdirSync(join(root, "inbox")), []);
      assert.match(
        readFileSync(join(root, project.id, "NOTES.md"), "utf8"),
        /배치 64는 메모리가 부족하다/,
      );
      assert.match((await cli(["read"])).stdout, /# 이 서버[\s\S]*GPU는 두 장이다/);

      const done = await cli(["work", "done"]);
      assert.equal(done.status, 0, done.stderr);
      f.tick(61_000);
      await f.sync.sync("gpu");
      assert.equal(f.notes.store.get(project.id).work.length, 0);

      // Nothing changed: the same minute costs no exchange at all.
      const quiet = exchanges;
      await f.sync.sync("gpu");
      assert.equal(exchanges, quiet);

      // A copy someone deleted or changed comes back.
      const copy = join(root, project.id, "NOTES.md");
      const whole = readFileSync(copy, "utf8");
      for (const other of [undefined, "# 다른 내용\n"]) {
        rmSync(join(root, project.id), { recursive: true, force: true });
        if (other) {
          mkdirSync(join(root, project.id));
          writeFileSync(copy, other);
        }
        f.tick(61_000);
        await f.sync.sync("gpu");
        assert.equal(readFileSync(copy, "utf8"), whole);
      }

      // Unlinked: the server gives the project up.
      f.notes.store.unlink(project.id, { hostId: "gpu", path: "/srv/demo" });
      assert.deepEqual(f.notes.copyHosts(), ["gpu"]);
      await f.sync.sync("gpu");
      assert.ok(!existsSync(join(root, project.id)));
      assert.deepEqual(f.notes.copyHosts(), []);
      const refused = await cli(["read"]);
      assert.equal(refused.status, 1);
      assert.match(refused.stderr, /연결되지 않았습니다/);
    } finally {
      clean();
    }
  },
);

test(
  "the server script refuses what Harbor would refuse, and says why",
  { skip, timeout: 60_000 },
  async () => {
    const { home, clean } = temporaryHome();
    try {
      const root = join(home, ".harbor", "notes");
      mkdirSync(join(root, "aaaaaaaaaa"), { recursive: true });
      const index = (host: string, value: object) =>
        writeFileSync(
          join(root, `index-${noteHostKey(host)}.json`),
          JSON.stringify({ host: noteHostKey(host), folders: [], terminals: {}, ...value }),
        );
      // Two servers of Harbor that share one home folder.
      index("one", {
        folders: [{ path: "/srv/demo", id: "aaaaaaaaaa" }, { path: "/srv/both", id: "eeeeeeeeee" }, { path: "/home/demo", id: "bbbbbbbbbb", exact: true }],
        terminals: { [hash("one")]: {}, [hash("off")]: { project: null } },
      });
      index("two", {
        folders: [{ path: "/srv/demo", id: "cccccccccc" }, { path: "/srv/both", id: "eeeeeeeeee" }],
        terminals: { [hash("two")]: {}, [hash("picked")]: { project: "dddddddddd" } },
      });
      const cli = (args: string[], token = "one", cwd = "/srv/demo") =>
        run(noteScript, home, { args, cwd, token });
      const inbox = () =>
        existsSync(join(root, "inbox"))
          ? readdirSync(join(root, "inbox")).map((name) =>
              JSON.parse(readFileSync(join(root, "inbox", name), "utf8")),
            )
          : [];
      const refused = await Promise.all([
        cli(["add", "trial", "아이디어"]),
        cli(["add", "trial", "아이디어", "--outcome", "dropped"]),
        cli(["add", "trial", "아이디어", "--outcome", "kept", "--metric", "정확도=1"]),
        cli(["add", "fact", "사실", "--evidence", join(home, "none.json")]),
        cli(["add", "fact", "키는 sk-" + "a".repeat(30)]),
        cli(["add", "fact", "사실"], "off"),
        cli(["add", "fact", "사실"], "one", "/home/demo/elsewhere"),
        // A new tab: neither has it yet, and each has its own project here.
        cli(["add", "fact", "사실"], "new"),
      ]);
      const why = [/--outcome/, /--reason/, /--evidence/, /찾지 못했습니다/, /토큰/, /연결되지/, /연결되지/, /아직 확인되지/];
      refused.forEach((answer, i) => {
        assert.equal(answer.status, 1);
        assert.match(answer.stderr, why[i]);
      });
      assert.deepEqual(inbox(), []);
      for (const [token, cwd] of [["one"], ["two"], ["picked"], ["new", "/srv/both"], [""]])
        assert.equal((await cli(["add", "fact", `from ${token}`], token, cwd)).status, 0);
      const written = Object.fromEntries(
        inbox().map((item) => [item.note.text, [item.project, item.host]]),
      );
      assert.deepEqual(written["from one"], ["aaaaaaaaaa", noteHostKey("one")]);
      assert.deepEqual(written["from two"], ["cccccccccc", noteHostKey("two")]);
      assert.deepEqual(written["from picked"], ["dddddddddd", noteHostKey("two")]);
      assert.equal(written["from new"][0], "eeeeeeeeee");
      assert.ok(written.from, "a shell of the user has no token");
    } finally {
      clean();
    }
  },
);

test("a line that cannot be kept is set aside for the user, and a failure waits before the next try", async () => {
  const inbox = [
    { id: "0000000000001-aaaa", project: "zzzzzzzzzz", at: 1, action: "add", note: { kind: "fact", text: "사라진 프로젝트" } },
    { id: "0000000000002-bbbb", broken: "{cut off" },
    { id: "0000000000003-cccc", project: "", at: 1, action: "add", note: { kind: "fact", text: "password: hunter22" } },
  ];
  const sent: { done: string[] }[] = [];
  let fail = false;
  const f = setup(async (_host, _command, input) => {
    if (fail) throw Object.assign(new Error("not found"), { exitCode: 127 });
    const request = JSON.parse(input);
    sent.push(request);
    return answer({ inbox: request.done.length ? [] : inbox });
  });
  const project = f.notes.store.createProject("데모");
  inbox[2].project = project.id;
  f.notes.store.link(project.id, { hostId: "gpu", path: "/srv/demo" });
  await f.sync.sync("gpu");
  assert.deepEqual(sent[1].done, inbox.map((item) => item.id));
  const { rejected } = f.notes.view();
  assert.equal(rejected.length, 3);
  assert.doesNotMatch(rejected[0].text, /hunter22/);
  assert.equal(rejected[1].text, "{cut off");
  assert.match(rejected[2].text, /사라진 프로젝트/);
  assert.equal(f.notes.store.get(project.id).entries.length, 0);
  f.tick(61_000);
  fail = true;
  await f.sync.sync("gpu");
  assert.match(f.notes.view().copies[0].error!, /python3/);
  fail = false;
  f.tick(61_000);
  await f.sync.sync("gpu");
  assert.equal(f.notes.view().copies[0].error, undefined);
  assert.equal(f.notes.view().rejected.length, 3, "a repeated line is not reported twice");
});

test(
  "two Harbors that use one server account leave each other's lines and files alone",
  { skip, timeout: 60_000 },
  async () => {
    const { home, clean } = temporaryHome();
    try {
      const harbor = (name: string) => {
        const f = setup(onServer(home), {
          terminals: [terminal("t1", `gpu-${name}`, "s1")],
          tokens: { t1: `token-${name}` },
        });
        const project = f.notes.store.createProject(name);
        f.notes.store.link(project.id, { hostId: `gpu-${name}`, path: "/srv/demo" });
        return { ...f, project, host: `gpu-${name}`, texts: () => f.notes.store.get(project.id).entries.map((e) => e.text) };
      };
      const a = harbor("a"),
        b = harbor("b");
      await Promise.all([a.sync.sync(a.host), b.sync.sync(b.host)]);
      assert.equal(a.notes.view().copies[0].error, undefined);
      assert.equal(b.notes.view().copies[0].error, undefined);
      for (const name of ["a", "b"])
        assert.equal(
          (await run(noteScript, home, { args: ["add", "fact", `from ${name}`], cwd: "/srv/demo", token: `token-${name}` })).status,
          0,
        );
      a.tick(61_000);
      await a.sync.sync(a.host);
      assert.deepEqual(a.texts(), ["from a"]);
      assert.deepEqual(a.notes.view().rejected, []);
      assert.deepEqual(inboxOf(home).map((i) => i.note.text), ["from b"]);
      a.notes.store.unlink(a.project.id, { hostId: a.host, path: "/srv/demo" });
      await a.sync.sync(a.host);
      const root = join(home, ".harbor", "notes");
      assert.ok(!existsSync(join(root, a.project.id)));
      assert.ok(existsSync(join(root, b.project.id, "NOTES.md")));
      b.tick(61_000);
      await b.sync.sync(b.host);
      assert.deepEqual(b.texts(), ["from b"]);
      assert.deepEqual(inboxOf(home), []);
    } finally {
      clean();
    }
  },
);

test(
  "a server registered twice keeps the lines of the entry that was deleted, and its index goes",
  { skip, timeout: 60_000 },
  async () => {
    const { home, clean } = temporaryHome();
    try {
      const deleted = new Set<string>();
      const terminals = [terminal("t1", "gpu", "s1"), terminal("t9", "old", "s9")];
      const { exchange, lose, late } = unstable(home);
      const f = setup(exchange, { terminals, tokens: { t1: "one", t9: "nine" }, deleted, address: () => "same" });
      const project = f.notes.store.createProject("데모");
      const only = f.notes.store.createProject("옛 서버에만");
      f.notes.store.link(project.id, demo);
      f.notes.store.link(project.id, { hostId: "old", path: "/srv/demo" });
      f.notes.store.link(only.id, { hostId: "old", path: "/srv/only" });
      await f.sync.sync("gpu");
      await f.sync.sync("old");
      const root = join(home, ".harbor", "notes");
      for (const cwd of ["/srv/demo", "/srv/only"])
        assert.equal((await run(noteScript, home, { args: ["add", "fact", `in ${cwd}`], cwd, token: "nine" })).status, 0);
      f.tick(61_000);
      await f.sync.sync("gpu");
      assert.equal(inboxOf(home).length, 2, "the other entry fetches its own lines");

      f.notes.store.describe(only.id, "새 목표", "");
      lose();
      await f.sync.sync("old");
      deleted.add("old");
      terminals.pop();
      f.tick(61_000);
      // The lines come, and the server does not hear that they did.
      lose(2);
      await f.sync.sync("gpu");
      assert.match(f.notes.view().copies.find((c) => c.hostId === "gpu")!.error!, /connection lost/);
      assert.equal(inboxOf(home).length, 2);
      assert.ok(existsSync(join(root, only.id)), "the old index still names it");
      f.tick(61_000);
      await f.sync.sync("gpu");
      assert.deepEqual(f.notes.store.get(project.id).entries.map((e) => e.text), ["in /srv/demo"]);
      assert.deepEqual(f.notes.store.get(only.id).entries.map((e) => e.text), ["in /srv/only"]);
      assert.deepEqual(inboxOf(home), []);
      assert.ok(!existsSync(join(root, `index-${noteHostKey("old")}.json`)));
      assert.ok(!existsSync(join(root, only.id)));
      assert.ok(existsSync(join(root, project.id, "NOTES.md")));
      assert.deepEqual(f.notes.leftovers("gpu"), []);
      const there = readdirSync(root).sort();
      await late();
      assert.deepEqual(readdirSync(root).sort(), there, "nothing of the deleted entry comes back");
    } finally {
      clean();
    }
  },
);

test(
  "lines under a deleted entry come in over another address of the same home folder",
  { skip, timeout: 60_000 },
  async () => {
    const { home, clean } = temporaryHome();
    try {
      const deleted = new Set<string>();
      const f = setup(onServer(home), {
        deleted,
        terminals: [terminal("t1", "gpu", "s1"), terminal("t9", "old", "s9")],
        tokens: { t1: "one", t9: "nine" },
      });
      const { id } = f.notes.store.createProject("데모");
      f.notes.store.link(id, demo);
      f.notes.store.link(id, { hostId: "old", path: "/srv/demo" });
      const add = async (text: string, token = "") =>
        assert.equal((await run(noteScript, home, { args: ["add", "fact", text], cwd: "/srv/demo", token })).status, 0);
      // An AI outside Harbor's tabs is taken for one of the entry looked at last.
      const orders = [["gpu", "old"], ["old", "gpu"]];
      for (const order of orders) {
        for (const hostId of order) {
          f.tick(61_000);
          await f.sync.sync(hostId);
        }
        await add(`밖에서 적은 사실 ${order[1]}`);
        assert.deepEqual(inboxOf(home).map((line) => line.host), [noteHostKey(order[1])]);
        await f.sync.sync(order[1]);
        f.tick(61_000);
        await f.sync.sync(order[1]);
        assert.deepEqual(inboxOf(home), []);
      }
      await add("지운 등록의 탭에서 적은 사실", "nine");
      deleted.add("old");
      f.terminals.pop();
      for (let i = 0; i < 3; i++) {
        f.tick(61_000);
        await f.sync.sync("gpu");
      }
      assert.deepEqual(inboxOf(home), []);
      assert.equal(f.notes.store.get(id).entries.at(-1)!.text, "지운 등록의 탭에서 적은 사실");
      const root = join(home, ".harbor", "notes");
      assert.ok(!existsSync(join(root, `index-${noteHostKey("old")}.json`)));
      assert.ok(existsSync(join(root, id, "NOTES.md")));
      assert.deepEqual(f.notes.leftovers("gpu"), []);
    } finally {
      clean();
    }
  },
);

test(
  "a deleted entry's projects go from its home folder, except those another entry there still has",
  { skip, timeout: 60_000 },
  async () => {
    const here = temporaryHome(),
      elsewhere = temporaryHome();
    try {
      const deleted = new Set<string>();
      const f = setup(
        (hostId, ...rest) => onServer(hostId === "far" ? elsewhere.home : here.home)(hostId, ...rest),
        {
          terminals: ["gpu", "old", "login", "far"].map((id) => terminal(`t-${id}`, id, `s-${id}`)),
          deleted,
          // "login" has another address and the same home folder.
          address: (id) => (id === "old" ? "gpu" : id),
        },
      );
      const project = (name: string, ...hosts: string[]) => {
        const { id } = f.notes.store.createProject(name);
        for (const hostId of hosts) f.notes.store.link(id, { hostId, path: `/srv/${name}` });
        return id;
      };
      const all = [project("one", "gpu"), project("two", "old", "far"), project("three", "old", "login")];
      for (const hostId of ["old", "login", "far"]) await f.sync.sync(hostId);
      const there = ({ home }: typeof here) =>
        all.map((id) => existsSync(join(home, ".harbor", "notes", id)));
      assert.deepEqual(there(here), [false, true, true]);
      deleted.add("old");
      await f.sync.sync("gpu");
      assert.deepEqual(there(here), [true, false, true]);
      assert.deepEqual(there(elsewhere), [false, true, false]);
      assert.deepEqual(f.notes.leftovers("gpu"), []);
    } finally {
      here.clean();
      elsewhere.clean();
    }
  },
);

test(
  "a project that two entries of one server use stays there until both gave it up",
  { skip, timeout: 60_000 },
  async () => {
    const { home, clean } = temporaryHome();
    try {
      const f = setup(onServer(home), { terminals: [terminal("t1", "one", "s1"), terminal("t2", "two", "s2")] });
      const project = f.notes.store.createProject("데모");
      f.notes.store.describe(project.id, "정확도 90%", "");
      for (const hostId of ["one", "two"]) {
        f.notes.store.link(project.id, { hostId, path: "/srv/demo" });
        await f.sync.sync(hostId);
      }
      f.notes.store.unlink(project.id, { hostId: "two", path: "/srv/demo" });
      await f.sync.sync("two");
      const read = await run(noteScript, home, { args: ["read", "goal"], cwd: "/srv/demo", token: "token-one" });
      assert.match(read.stdout, /정확도 90%/);
      f.notes.store.unlink(project.id, { hostId: "one", path: "/srv/demo" });
      await f.sync.sync("one");
      assert.ok(!existsSync(join(home, ".harbor", "notes", project.id)));
    } finally {
      clean();
    }
  },
);

test(
  "an exchange that Harbor gave up on brings nothing back when the server gets to it later",
  { skip, timeout: 60_000 },
  async () => {
    const { home, clean } = temporaryHome();
    try {
      const { exchange, lose, late } = unstable(home);
      const f = setup(exchange);
      const project = f.notes.store.createProject("데모");
      f.notes.store.link(project.id, demo);
      const root = join(home, ".harbor", "notes");
      const copy = () => readFileSync(join(root, project.id, "NOTES.md"), "utf8");
      const add = (line: string) => f.notes.store.add(project.id, { kind: "fact", text: line }, { by: "user" });
      await f.sync.sync("gpu");
      add("첫째 줄");
      lose();
      await f.sync.sync("gpu");
      add("둘째 줄");
      await f.sync.sync("gpu");
      await late();
      assert.match(copy(), /둘째 줄/);

      // A later one begins while this one is writing.
      const begins = `def chmod(path, mode):
    if mode == 0o400:
        with open(mark(data['mine'][0]), 'w') as f:
            f.write('9' * 13)
os.chmod=chmod
`;
      const input = { number: f.now() + 1000, mine: [noteHostKey("gpu")], files: { [`notes/${project.id}/NOTES.md`]: "old" } };
      const slow = await run(begins + noteExchange, home, { input: JSON.stringify(input) });
      assert.equal(slow.status, 1);
      assert.match(copy(), /둘째 줄/);

      add("셋째 줄");
      lose();
      await f.sync.sync("gpu");
      f.notes.store.unlink(project.id, demo);
      await f.sync.sync("gpu");
      assert.deepEqual(f.notes.copyHosts(), []);
      await late();
      assert.ok(!existsSync(join(root, project.id)));
    } finally {
      clean();
    }
  },
);

test(
  "what a failed exchange left on a server goes when the project was unlinked meanwhile",
  { skip, timeout: 60_000 },
  async () => {
    const { home, clean } = temporaryHome();
    try {
      let exchanges = 0;
      const f = setup(async (...request) => {
        const first = !exchanges++;
        const output = await onServer(home)(...request);
        if (first) throw new Error("timed out");
        return output;
      });
      const project = f.notes.store.createProject("데모");
      f.notes.store.link(project.id, demo);
      await f.sync.sync("gpu");
      const folder = join(home, ".harbor", "notes", project.id);
      assert.ok(existsSync(folder));
      f.notes.store.unlink(project.id, demo);
      assert.deepEqual(f.notes.copyHosts(), []);
      f.tick(61_000);
      (f.sync as unknown as { tick(): void }).tick();
      assert.equal(exchanges, 2);
      await f.sync.sync("gpu");
      assert.ok(!existsSync(folder));
    } finally {
      clean();
    }
  },
);

test(
  "a line that cannot be read for a moment waits on the server",
  { skip, timeout: 60_000 },
  async () => {
    const { home, clean } = temporaryHome();
    try {
      let trouble = "";
      const f = setup(async (_host, _command, input) => {
        const answer = await run(trouble + noteExchange, home, { input });
        assert.equal(answer.status, 0, answer.stderr);
        return answer.stdout;
      });
      const project = f.notes.store.createProject("데모");
      f.notes.store.link(project.id, demo);
      await f.sync.sync("gpu");
      assert.equal((await run(noteScript, home, { args: ["add", "fact", "멀쩡한 메모"], cwd: "/srv/demo", token: "token-one" })).status, 0);
      trouble = `import builtins, errno
def troubled(path, *args, open=open, **more):
    if 'inbox' in str(path):
        raise OSError(errno.EIO, 'Input/output error')
    return open(path, *args, **more)
builtins.open=troubled
`;
      f.tick(61_000);
      await f.sync.sync("gpu");
      assert.deepEqual(f.notes.view().rejected, []);
      assert.equal(inboxOf(home).length, 1);
      trouble = "";
      f.tick(61_000);
      await f.sync.sync("gpu");
      assert.deepEqual(f.notes.store.get(project.id).entries.map((e) => e.text), ["멀쩡한 메모"]);
      assert.deepEqual(inboxOf(home), []);
    } finally {
      clean();
    }
  },
);

test(
  "half an emoji in a text never stops an exchange, and is not sent again and again",
  { skip, timeout: 60_000 },
  async () => {
    const { home, clean } = temporaryHome();
    try {
      const f = setup(onServer(home));
      const project = f.notes.store.createProject("데모");
      f.notes.store.link(project.id, demo);
      const { copyBooks } = f.notes;
      f.notes.copyBooks = (hostId) =>
        copyBooks.call(f.notes, hostId).map((book) => ({ ...book, goal: "정확도 \ud83d 90%" }));
      await f.sync.sync("gpu");
      assert.equal(f.notes.view().copies[0].error, undefined);
      const name = `notes/${project.id}/NOTES.md`;
      assert.match(readFileSync(join(home, ".harbor", name), "utf8"), /정확도  90%/);
      const input = { number: f.now() + 1000, mine: [noteHostKey("gpu")], files: { [name]: "정확도 \ud83d 90%" } };
      const raw = await run(noteExchange, home, { input: JSON.stringify(input) });
      assert.equal(raw.status, 0, raw.stderr);
    } finally {
      clean();
    }
  },
);

test(
  "a very large notebook keeps its trials and its board in the copy, and a search says what is missing",
  { skip, timeout: 60_000 },
  async () => {
    const { home, clean } = temporaryHome();
    try {
      const f = setup(onServer(home));
      const project = f.notes.store.createProject("데모");
      f.notes.store.link(project.id, demo);
      f.notes.store.change(project.id, "add", { by: "user" }, "많이", (draft) => {
        const more = { author: { by: "user" as const }, at: 1 };
        for (let n = 0; n < 1100; n++) draft.create({ kind: "fact", text: "가".repeat(950), ...more });
        draft.create({ kind: "trial", text: "큰 배치", outcome: "dropped", reason: "메모리 부족", ...more });
        draft.create({ kind: "post", text: "데이터를 옮겼습니다", ...more });
      });
      await f.sync.sync("gpu");
      const cli = async (...args: string[]) =>
        (await run(noteScript, home, { args, cwd: "/srv/demo", token: "token-one" })).stdout;
      assert.match(await cli("read", "facts"), /여기서 잘렸습니다[^\n]*\n$/);
      assert.match(await cli("read", "trials"), /큰 배치/);
      assert.match(await cli("read", "board"), /데이터를 옮겼습니다/);
      assert.match(await cli("search", "없는", "말"), /찾은 항목이 없습니다[^]*오래된 줄이 빠져/);
    } finally {
      clean();
    }
  },
);

test(
  "a damaged or odd file in the inbox never stops the others",
  { skip, timeout: 60_000 },
  async () => {
    const { home, clean } = temporaryHome();
    try {
      const f = setup(onServer(home));
      const project = f.notes.store.createProject("데모");
      f.notes.store.link(project.id, demo);
      await f.sync.sync("gpu");
      const inbox = join(home, ".harbor", "notes", "inbox");
      const item = (text: string, more: object = {}) =>
        JSON.stringify({ id: "ignored-id", project: project.id, at: f.now(), host: noteHostKey("gpu"), action: "add", note: { kind: "fact", text }, ...more });
      const files: Record<string, string> = {
        "0000000000001-infinity": item("x").replace('"at":', '"extra":Infinity,"at":'),
        "0000000000002-cut": item("잘린 메모").slice(0, -8),
        "0000000000003-list": "[1,2]",
        "0000000000004-deep": `{"a":${"[".repeat(3000)}${"]".repeat(3000)}}`,
        "0000000000005-large": item("y".repeat(70_000)),
        "0000000000006-other": item("다른 Harbor", { host: "0123456789" }),
        "0000000000007-good": item("멀쩡한 메모"),
      };
      for (const [name, text] of Object.entries(files)) writeFileSync(join(inbox, `${name}.json`), text);
      mkdirSync(join(inbox, "0000000000008-folder.json"));
      const reply = await run(noteExchange, home, {
        input: JSON.stringify({ number: f.now() + 1000, mine: [noteHostKey("gpu")], skip: ["0000000000003-list"] }),
      });
      assert.equal(reply.status, 0, reply.stderr);
      const { inbox: found, more } = JSON.parse(reply.stdout.slice(noteReplyMarker.length));
      assert.equal(more, false);
      assert.deepEqual(
        found.map((i: { id: string; broken?: string }) => [i.id, i.broken?.length]),
        [
          ["0000000000001-infinity", files["0000000000001-infinity"].length],
          ["0000000000002-cut", files["0000000000002-cut"].length],
          ["0000000000004-deep", 4000],
          ["0000000000005-large", 4000],
          ["0000000000007-good", undefined],
        ],
      );
      f.tick(61_000);
      await f.sync.sync("gpu");
      assert.equal(f.notes.view().copies[0].error, undefined);
      assert.deepEqual(f.notes.store.get(project.id).entries.map((e) => e.text), ["멀쩡한 메모"]);
      assert.equal(f.notes.view().rejected.length, 5);
      assert.deepEqual(readdirSync(inbox).sort(), ["0000000000006-other.json", "0000000000008-folder.json"]);

      // More than one answer holds: the rest comes in the same run.
      for (let i = 100; i < 330; i++)
        writeFileSync(join(inbox, `0000000000${i}-many.json`), item(`메모 ${i}`));
      f.tick(61_000);
      await f.sync.sync("gpu");
      assert.equal(f.notes.store.get(project.id).entries.length, 231);
    } finally {
      clean();
    }
  },
);

test(
  "a notebook this PC cannot read keeps its copy and its lines on the server",
  { skip, timeout: 60_000 },
  async () => {
    const { home, clean } = temporaryHome();
    try {
      const directory = join(home, "notes");
      const open = () => setup(onServer(home), { directory });
      const first = open();
      const project = first.notes.store.createProject("데모");
      first.notes.store.link(project.id, demo);
      first.notes.store.add(first.notes.store.common().id, { kind: "fact", text: "공통 사실" }, { by: "user" });
      await first.sync.sync("gpu");
      first.notes.close();
      const cli = (args: string[]) => run(noteScript, home, { args, cwd: "/srv/demo", token: "token-one" });
      assert.equal((await cli(["add", "fact", "기다리는 메모"])).status, 0);

      const file = join(directory, `${project.id}.json`);
      const saved = readFileSync(file, "utf8");
      writeFileSync(file, JSON.stringify({ ...JSON.parse(saved), kind: "from a newer Harbor" }));
      const second = open();
      assert.deepEqual(second.notes.held(), [project.id]);
      second.tick(61_000);
      await second.sync.sync("gpu");
      assert.equal(second.notes.view().copies[0].error, undefined);
      const read = await cli(["read"]);
      assert.match(read.stdout, /기다리는 메모[^]*공통 사실/);
      second.notes.close();

      writeFileSync(file, saved);
      // The clock of this PC was set back since.
      const third = open();
      await third.sync.sync("gpu");
      assert.equal(third.notes.view().copies[0].error, undefined);
      assert.deepEqual(third.notes.store.get(project.id).entries.map((e) => e.text), ["기다리는 메모"]);
      assert.deepEqual(inboxOf(home), []);
      third.notes.close();
    } finally {
      clean();
    }
  },
);

test(
  "the server script keeps and refuses the same lines as Harbor's own check",
  { skip, timeout: 120_000 },
  async () => {
    const { home, clean } = temporaryHome();
    try {
      const result = join(home, "result.json");
      writeFileSync(result, "{}");
      const root = join(home, ".harbor", "notes");
      mkdirSync(root, { recursive: true });
      writeFileSync(
        join(root, "index-0000000000.json"),
        JSON.stringify({ host: "0000000000", folders: [{ path: "/srv/demo", id: "aaaaaaaaaa" }], terminals: {} }),
      );
      const long = (limit: number, extra = 0) => "가".repeat(limit + extra);
      const face = "\u{1f600}";
      const trial = (extra: object): NoteInput => ({ kind: "trial", text: "시도", outcome: "kept", ...extra });
      const inputs: [NoteInput, string[]][] = [
        ...[
          long(NOTE_TEXT_LIMIT), long(NOTE_TEXT_LIMIT, 1),
          face.repeat(NOTE_TEXT_LIMIT), face.repeat(NOTE_TEXT_LIMIT) + "a",
          "", " \u00a0\u3000", " 가\u3000\u00a0나\n\t다 ", "가\u0085나\u001c",
          "password: hunter22", "비밀번호 = 가나다", "PASSWORD:\u00a0abcd", "password: a\u3000bcd", `password: ${face}${face}`,
          "ghp_" + "a".repeat(30), "-----BEGIN RSA " + "PRIVATE KEY-----", "키는sk-" + "a".repeat(20),
        ].map((text): [NoteInput, string[]] => [{ kind: "fact", text }, ["add", "fact", text]]),
        ...[long(NOTE_TOPIC_LIMIT), long(NOTE_TOPIC_LIMIT, 1), ""].map((topic): [NoteInput, string[]] => [
          { kind: "fact", text: "사실", topic },
          ["add", "fact", "사실", "--topic", topic],
        ]),
        ...[long(NOTE_FIELD_LIMIT), long(NOTE_FIELD_LIMIT, 1), "password: hunter22"].flatMap((value): [NoteInput, string[]][] => [
          [trial({ result: value }), ["add", "trial", "시도", "--outcome", "kept", "--result", value]],
          [trial({ reason: value }), ["add", "trial", "시도", "--outcome", "kept", "--reason", value]],
        ]),
        [trial({ outcome: "dropped", reason: " " }), ["add", "trial", "시도", "--outcome", "dropped", "--reason", " "]],
        ...[
          { name: long(NOTE_METRIC_NAME_LIMIT), value: 1234.5, unit: long(NOTE_UNIT_LIMIT), baseline: -2e-3 },
          { name: long(NOTE_METRIC_NAME_LIMIT, 1), value: 1 },
          { name: "값", value: 1, unit: long(NOTE_UNIT_LIMIT, 1) },
          { name: "값", value: Infinity },
        ].map((m): [NoteInput, string[]] => [
          trial({ metrics: [m], evidence: [result] }),
          [
            "add", "trial", "시도", "--outcome", "kept", "--evidence", result, "--metric",
            `${m.name}=${m.value === Infinity ? "1e999" : m.value} ${m.unit || ""}${m.baseline ? ` (기준 ${m.baseline})` : ""}`,
          ],
        ]),
        [trial({ metrics: Array(13).fill({ name: "값", value: 1 }), evidence: [result] }),
          ["add", "trial", "시도", "--outcome", "kept", "--evidence", result, ...Array(13).fill(["--metric", "값=1"]).flat()]],
        [{ kind: "fact", text: "사실", evidence: Array(6).fill(result) },
          ["add", "fact", "사실", ...Array(6).fill(["--evidence", result]).flat()]],
        ...[long(NOTE_POST_LIMIT), long(NOTE_POST_LIMIT, 1), "\r\n첫 줄\r\n\r둘째  줄\u3000\n", "  "].map((text): [NoteInput, string[]] => [
          { kind: "post", text },
          ["post", text],
        ]),
        ...[long(NOTE_TO_LIMIT), long(NOTE_TO_LIMIT, 1)].map((to): [NoteInput, string[]] => [
          { kind: "post", text: "글", to },
          ["post", "글", "--to", to],
        ]),
      ];
      let kept = 0;
      for (const [input, args] of inputs) {
        const store = new NoteStore();
        const project = store.createProject("데모");
        let expected: object | undefined;
        try {
          const { entry } = store.add(project.id, input, { by: "agent" });
          const { id: _id, author: _author, at: _at, evidence, ...fields } = entry;
          expected = { ...fields, ...(evidence ? { evidence: evidence.map((e) => e.path) } : {}) };
        } catch {
          /* refused */
        }
        const answer = await run(noteScript, home, { args, cwd: "/srv/demo" });
        const label = args.join(" ").slice(0, 80);
        const items = inboxOf(home);
        assert.equal(answer.status, expected ? 0 : 1, `${label}: ${answer.stderr}`);
        assert.doesNotMatch(answer.stderr, /Traceback/);
        assert.deepEqual(items.map((i) => i.note), expected ? [expected] : [], label);
        if (expected) kept++;
        rmSync(join(root, "inbox"), { recursive: true, force: true });
      }
      assert.ok(kept > 10 && kept < inputs.length - 10);
    } finally {
      clean();
    }
  },
);

test(
  "the server script says what is wrong with an option, a number or a folder",
  { skip, timeout: 60_000 },
  async () => {
    const { home, clean } = temporaryHome();
    try {
      const root = join(home, ".harbor", "notes");
      mkdirSync(join(root, "aaaaaaaaaa"), { recursive: true });
      writeFileSync(join(home, "result.json"), "{}");
      writeFileSync(
        join(root, "index-0000000000.json"),
        JSON.stringify({ host: "0000000000", folders: [{ path: "/srv/demo", id: "aaaaaaaaaa" }], terminals: { [hash("tab")]: { project: "aaaaaaaaaa" } } }),
      );
      writeFileSync(
        join(root, "aaaaaaaaaa", "NOTES.md"),
        "# 데모\n\n## 목표 (사용자가 정함)\n\n정확도\n\n## 고정 조건 (사용자가 정함)\n\n데이터는 그대로\n\n## 지금 하는 일\n\n(없음)\n",
      );
      const cli = (args: string[], options: object = {}) => run(noteScript, home, { args, cwd: "/srv/demo", ...options });
      const trial = ["add", "trial", "시도", "--outcome", "kept", "--evidence", "~/result.json"];
      const refused: [string[], RegExp][] = [
        [["add", "fact", "사실", "--result", "좋음"], /--result.*add trial/],
        [["add", "fact", "사실", "--outcome", "kept"], /--outcome.*add trial/],
        [["add", "fact", "사실", "--metric", "값=1"], /--metric.*add trial/],
        [[...trial, "--topic", "주제"], /--topic.*fact/],
        [[...trial, "--server"], /--server/],
        [["add", "fact", "가".repeat(NOTE_TEXT_LIMIT + 1)], /내용: 1001자입니다. 1000자/],
        [["work", "start", "가".repeat(NOTE_WORK_LIMIT + 1)], /하는 일: 301자/],
        [["add", "fact", "사실", "--disagrees", "T1"], /F12/],
        ...["값=nan", "값=1.2.3", "값=1,23", "값=1e5.2", "값=1 (기준 80.1.2)", "값=1 (기준 높음)", "값", "=1", "값=1e999", "값=1 (기준 1e999)"].map(
          (metric): [string[], RegExp] => [[...trial, "--metric", metric], /숫자/],
        ),
      ];
      for (const [args, why] of refused) {
        const answer = await cli(args);
        assert.equal(answer.status, 1, args.join(" "));
        assert.match(answer.stderr, why);
        assert.doesNotMatch(answer.stderr, /Traceback/);
      }
      assert.deepEqual(inboxOf(home), []);

      assert.equal((await cli([...trial, "--metric", "처리량=1,234.5e1 img/s (기준: 80 img/s)"])).status, 0);
      const [{ note }] = inboxOf(home);
      assert.deepEqual(note.metrics, [{ name: "처리량", value: 12345, unit: "img/s", baseline: 80 }]);
      assert.equal(resolve(note.evidence[0]), resolve(home, "result.json"));

      // Files that are no lines do not stop reading.
      for (const [name, text] of [["1", "[1]"], ["2", '{"project":"aaaaaaaaaa","note":{"text":5,"result":["x"]}}'], ["3", '{"project":"aaaaaaaaaa","note":"x"}'], ["4", "["]])
        writeFileSync(join(root, "inbox", `${name}.json`), text);
      const read = await cli(["read"], { env: { PYTHONUTF8: "0", PYTHONIOENCODING: "ascii" } });
      assert.equal(read.status, 0, read.stderr);
      assert.match(read.stdout, /아직 합쳐지지 않음\) 시도 kept/);
      const goal = await cli(["read", "goal"]);
      assert.match(goal.stdout, /정확도[^]*데이터는 그대로/);
      assert.doesNotMatch(goal.stdout, /지금 하는 일|합쳐지지/);

      const gone = { cwd: "gone", token: "tab" };
      assert.equal((await cli(["add", "fact", "폴더가 없어진 뒤"], gone)).status, 0);
      const lost = await cli(["add", "fact", "사실", "--evidence", "out.json"], gone);
      assert.match(lost.stderr, /찾지 못했습니다|전체 경로/);
      assert.doesNotMatch(lost.stderr, /Traceback/);

      rmSync(join(root, "inbox"), { recursive: true, force: true });
      writeFileSync(join(root, "inbox"), "a file in its place");
      const full = await cli(["add", "fact", "사실"]);
      assert.equal(full.status, 1);
      assert.match(full.stderr, /적지 못했습니다/);
      assert.doesNotMatch(full.stderr, /Traceback/);
    } finally {
      clean();
    }
  },
);

test("JavaScript's white space is written out for Python, inside a set too", () => {
  assert.match(notePythonPattern(/a\s*[\s,]\\s/i), /^\("a\[\\\\t-.*\]\*\[\\\\t-.*,\]\\\\\\\\s", re\.I\)$/);
  assert.match(notePythonPattern(/\S/), /^\("\[\\\\x00-.*\]", 0\)$/);
});

test("an answer is found behind what a login script printed, and none is a clear error", async () => {
  let output = "Welcome!\nHARBOR-NOTES: not ours\n" + answer({}).trimStart() + "\nbye\n";
  const f = setup(async () => output);
  f.notes.store.link(f.notes.store.createProject("데모").id, demo);
  await f.sync.sync("gpu");
  assert.equal(f.notes.view().copies[0].error, undefined);
  for (output of ["Welcome!\n", noteReplyMarker + '{"inbox":[', noteReplyMarker + "null"]) {
    f.tick(61_000);
    await f.sync.sync("gpu");
    assert.match(f.notes.view().copies[0].error!, /제대로 답하지 않았습니다/);
  }
});

test("large copies go in parts, and a file that never stays is an error that waits", async () => {
  const requests: { files: Record<string, string>; expect: Record<string, string> }[] = [];
  let missing: string[] = [];
  const f = setup(async (_host, _command, input) => {
    requests.push(JSON.parse(input));
    return answer({ missing });
  });
  for (let i = 0; i < 3; i++) {
    const { id } = f.notes.store.createProject(`데모 ${i}`);
    f.notes.store.link(id, { hostId: "gpu", path: `/srv/demo${i}` });
    f.notes.store.change(id, "add", { by: "user" }, "많이", (draft) => {
      for (let n = 0; n < 300; n++)
        draft.create({ kind: "post", text: "a".repeat(3000), author: { by: "user" }, at: 1 });
    });
  }
  await f.sync.sync("gpu");
  assert.equal(requests.length, 3);
  for (const { files, expect } of requests) {
    assert.ok(Buffer.byteLength(Object.values(files).join("")) <= 1_500_000);
    for (const name of Object.keys(files)) assert.ok(name in expect);
  }
  const sent = requests.flatMap((r) => Object.keys(r.files));
  assert.deepEqual(sent.sort(), Object.keys(f.sync.files("gpu")).sort());
  assert.equal(new Set(sent).size, sent.length);
  assert.ok(!(`notes/index-${noteHostKey("gpu")}.json` in requests[0].expect));

  requests.length = 0;
  missing = ["notes.py"];
  f.tick(61_000);
  await f.sync.sync("gpu");
  assert.equal(requests.length, 2);
  assert.match(f.notes.view().copies[0].error!, /notes\.py/);
  (f.sync as unknown as { tick(): void }).tick();
  assert.equal(requests.length, 2, "it is not tried again at once");
});

test("nothing is acknowledged when merging fails, and a line that will not go is taken once a run", async () => {
  const requests: { done: string[]; skip: string[] }[] = [];
  const f = setup(async (_host, _command, input) => {
    requests.push(JSON.parse(input));
    // A server that cannot delete, and does not skip either.
    return answer({
      inbox: [{ id: "0000000000001-aaaa", project: project.id, at: f.now(), host: noteHostKey("gpu"), action: "add", note: { kind: "fact", text: "메모" } }],
    });
  });
  const project = f.notes.store.createProject("데모");
  f.notes.store.link(project.id, demo);
  const { copyDone } = f.notes;
  f.notes.copyDone = () => {
    throw new Error("disk full");
  };
  await f.sync.sync("gpu");
  assert.equal(requests.length, 1);
  assert.match(f.notes.view().copies[0].error!, /disk full/);
  f.notes.copyDone = copyDone;
  f.tick(61_000);
  await f.sync.sync("gpu");
  assert.deepEqual(requests.map((r) => r.done), [[], [], ["0000000000001-aaaa"]]);
  assert.deepEqual(requests[2].skip, ["0000000000001-aaaa"]);
  assert.equal(f.notes.store.get(project.id).entries.length, 1);
});

test("a line is taken only with an id as the script gives them", async () => {
  const requests: { done: string[] }[] = [];
  const f = setup(async (_host, _command, input) => {
    requests.push(JSON.parse(input));
    const ids = ["a".repeat(65), "../../notes", "", 7, "0000000000001-aaaa"];
    return answer({ inbox: ids.map((id) => ({ id, broken: "{cut off" })) });
  });
  f.notes.store.link(f.notes.store.createProject("데모").id, demo);
  await f.sync.sync("gpu");
  assert.deepEqual(requests[1].done, ["0000000000001-aaaa"]);
  assert.equal(f.notes.view().rejected.length, 1);
});

test("a server hears nothing of projects that only others have or had", async () => {
  const requests: string[] = [];
  const deleted = new Set<string>();
  const f = setup(
    async (hostId, _command, input) => {
      if (hostId === "gpu") requests.push(input);
      return answer({});
    },
    { deleted, terminals: [terminal("t1", "gpu", "s1"), terminal("t2", "old", "s2")] },
  );
  const own = f.notes.store.createProject("데모");
  const secret = f.notes.store.createProject("다른 서버의 것");
  f.notes.store.link(own.id, demo);
  f.notes.store.link(secret.id, { hostId: "old", path: "/srv/demo" });
  await f.sync.sync("old");
  deleted.add("old");
  await f.sync.sync("gpu");
  f.notes.held = () => [secret.id, own.id];
  f.tick(61_000);
  await f.sync.sync("gpu");
  assert.deepEqual(JSON.parse(requests[1]).hold, [own.id]);
  assert.ok(!requests.join().includes(secret.id));
  assert.ok(!requests.join().includes(noteHostKey("old")));
});

test("lines are merged one by one while the windows go on, and the server hears of it after the last", async () => {
  const merged: number[] = [];
  const count = () => f.notes.store.get(project.id).entries.length;
  const f = setup(async (_host, _command, input) => {
    merged.push(count());
    const items = Array.from({ length: 25 }, (_, i) => ({
      id: `0000000000${100 + i}-many`,
      project: project.id,
      at: f.now(),
      host: noteHostKey("gpu"),
      action: "add",
      note: { kind: "fact", text: `메모 ${i}` },
    }));
    return answer({ inbox: JSON.parse(input).done.length ? [] : items });
  });
  const project = f.notes.store.createProject("데모");
  f.notes.store.link(project.id, demo);
  const seen: number[] = [];
  let busy = true;
  const look = () => {
    seen.push(count());
    if (busy) setImmediate(look);
  };
  look();
  await f.sync.sync("gpu");
  busy = false;
  assert.deepEqual(merged, [0, 25]);
  assert.ok(new Set(seen).size > 15, "a turn after every line or two");
});

test(
  "a newer Harbor's script on a server stays, an older one is replaced",
  { skip, timeout: 60_000 },
  async () => {
    const { home, clean } = temporaryHome();
    try {
      let commands = 0;
      const f = setup((...input) => (commands++, onServer(home)(...input)));
      f.notes.store.link(f.notes.store.createProject("데모").id, demo);
      await f.sync.sync("gpu");
      const file = join(home, ".harbor", "notes.py");
      assert.equal(readFileSync(file, "utf8"), noteScript);
      for (const [version, stays] of [["99.0.0", true], ["1.99.99", false]] as const) {
        const other = noteScript.replace(/^HARBOR = '.*'$/m, `HARBOR = '${version}'`);
        assert.notEqual(other, noteScript);
        rmSync(file);
        writeFileSync(file, other);
        f.tick(61_000);
        commands = 0;
        await f.sync.sync("gpu");
        assert.equal(readFileSync(file, "utf8"), stays ? other : noteScript, version);
        assert.equal(commands, stays ? 1 : 2, version);
        // So does the first exchange of a Harbor that has not been there.
        rmSync(file);
        writeFileSync(file, other);
        const second = setup(onServer(home), { terminals: [terminal("t1", "two", "s1")] });
        second.notes.store.link(second.notes.store.createProject("데모").id, { hostId: "two", path: "/srv/demo" });
        await second.sync.sync("two");
        assert.equal(readFileSync(file, "utf8"), stays ? other : noteScript, version);
      }
    } finally {
      clean();
    }
  },
);

test("a server that keeps failing is given nothing and is left alone once its project is gone", async () => {
  const requests: { files: object; remove: string[] }[] = [];
  const f = setup(async (_host, _command, input) => {
    requests.push(JSON.parse(input));
    throw new Error("refused");
  });
  const { id } = f.notes.store.createProject("데모");
  f.notes.store.link(id, demo);
  await f.sync.sync("gpu");
  assert.ok("notes.py" in requests[0].files);
  f.notes.store.unlink(id, demo);
  const { tick } = f.sync as unknown as { tick(): void };
  for (let i = 0; i < 100; i++) {
    f.tick(10 * 60_000);
    tick.call(f.sync);
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(requests.length, 3);
  for (const { files, remove } of requests.slice(1)) {
    assert.deepEqual(files, {});
    assert.ok(remove.includes(`notes/${id}/NOTES.md`));
    assert.ok(!remove.includes("notes.py"), "others may use it");
  }
});

test("the timer survives notes that throw", (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const f = setup(async () => answer({}));
  f.notes.copyHosts = () => {
    throw new Error("fixture");
  };
  const { tick } = f.sync as unknown as { tick(): void };
  for (let i = 0; i < 3; i++) tick.call(f.sync);
  assert.equal(warn.mock.callCount(), 1, "said once a minute");
});

test(
  "a result line written on a server reaches the day with its conversation, and a long one is refused there",
  { skip, timeout: 60_000 },
  async () => {
    const { home, clean } = temporaryHome();
    try {
      const results: { source: any; line: any }[] = [];
      const f = setup(onServer(home), { results });
      const project = f.notes.store.createProject("데모");
      f.notes.store.link(project.id, { hostId: "gpu", path: "/srv/demo" });
      await f.sync.sync("gpu");
      const cli = (args: string[], token = "token-one") => run(noteScript, home, { args, cwd: "/srv/demo", token });
      const long = await cli(["result", "학습", "가".repeat(61)]);
      assert.equal(long.status, 1);
      assert.match(long.stderr, /60/);
      const unproven = await cli(["result", "학습", "정확도가 올랐습니다", "--metric", "정확도=90 %"]);
      assert.equal(unproven.status, 1);
      const evidence = join(home, "result.json");
      const missing = await cli(["result", "학습", "정확도가 올랐습니다", "--metric", "정확도=90 %", "--evidence", evidence]);
      assert.match(missing.stderr, /결과 파일을 찾지 못했습니다/);
      writeFileSync(evidence, "{}");
      const saved = await cli(["result", "학습률 두 배", "정확도가 올랐습니다", "--metric", "정확도=71.5 % (기준 68)", "--evidence", evidence]);
      assert.equal(saved.status, 0, saved.stderr);
      const failed = await cli(["result", "큰 배치", "메모리가 부족해 멈췄습니다", "--outcome", "failed"], "");
      assert.equal(failed.status, 0, failed.stderr);
      assert.equal(readdirSync(join(home, ".harbor", "notes", "inbox")).length, 2);
      f.tick(61_000);
      await f.sync.sync("gpu");
      const byTitle = Object.fromEntries(results.map((item) => [item.line.title, item]));
      assert.equal(results.length, 2);
      const { source, line } = byTitle["학습률 두 배"];
      assert.deepEqual([source.terminalId, source.sessionId, source.hostId, source.cwd], ["t1", "s1", "gpu", "/srv/demo"]);
      const { at, ...rest } = line;
      assert.ok(at > 0);
      assert.deepEqual(rest, {
        title: "학습률 두 배", text: "정확도가 올랐습니다", outcome: "done",
        number: { name: "정확도", value: 71.5, from: 68, unit: "%", evidence },
      });
      assert.deepEqual([byTitle["큰 배치"].source.terminalId, byTitle["큰 배치"].line.outcome], [undefined, "failed"]);
      assert.deepEqual(f.notes.store.get(project.id).entries, [], "the day's line is no note");
      assert.deepEqual(readdirSync(join(home, ".harbor", "notes", "inbox")), []);
    } finally {
      clean();
    }
  },
);
