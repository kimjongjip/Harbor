import assert from "node:assert/strict";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import test, { type TestContext } from "node:test";
import {
  NOTE_EVIDENCE_LIMIT, NOTE_METRICS_LIMIT, NOTE_PATH_LIMIT, NOTE_TO_LIMIT, NOTE_WORK_LIMIT,
  noteFolderMatch, noteRepository, type NoteAuthor, type Notebook,
} from "../shared/notes.js";
import { NoteStore, maskNoteSecrets, noteSecret, type NoteInput } from "./note-store.js";
import { noteArchive, noteDelta, noteDigest, noteDocument, noteSearch } from "./note-render.js";

const claude: NoteAuthor = {
  by: "agent", provider: "claude", title: "탭 A", host: "서버 1", hostId: "one",
  terminalId: "t1", sessionId: "s1",
};
const codex: NoteAuthor = { ...claude, provider: "codex", title: "탭 B", terminalId: "t2", sessionId: "s2" };
const user: NoteAuthor = { by: "user" };

function folder(t: TestContext) {
  const parent = resolve(".cache/note-store-tests");
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, "run-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  t.mock.method(console, "warn", () => {});
  return dir;
}
const saved = (file: string): Notebook => JSON.parse(readFileSync(file, "utf8"));
type Refusal = Error & { status?: number; repeated?: boolean };

test("a folder belongs to the closest linked project, on its own server", () => {
  const outer = { id: "outer", folders: [{ hostId: "one", path: "/srv/demo" }] };
  const inner = { id: "inner", folders: [{ hostId: "one", path: "/srv/demo/lib/" }] };
  const home = { id: "home", folders: [{ hostId: "one", path: "/home/demo", exact: true }] };
  const windows = { id: "windows", folders: [{ hostId: "pc", path: "C:\\Work\\Demo" }] };
  const all = [outer, inner, home, windows];
  const match = (host: string, path: string) => noteFolderMatch(all, host, path)?.notebook.id;
  assert.equal(match("one", "/srv/demo/src"), "outer");
  assert.equal(match("one", "/srv/demo/lib/x"), "inner");
  assert.equal(match("one", "/srv/demolition"), undefined);
  assert.equal(match("two", "/srv/demo"), undefined);
  assert.equal(match("one", "/home/demo"), "home");
  assert.equal(match("one", "/home/demo/other"), undefined);
  assert.equal(match("pc", "c:/work/demo/src"), "windows");
});

test("one repository has one name however it was cloned, without credentials", () => {
  for (const remote of [
    "https://github.com/owner/name.git",
    "https://person:token" + "@github.com/owner/name",
    "git@github.com:owner/name.git",
    "ssh://git@github.com:22/owner/name.git",
  ])
    assert.equal(noteRepository(remote), "github.com/owner/name");
  for (const local of ["/srv/git/name.git", "C:\\repo", "", "../name"])
    assert.equal(noteRepository(local), undefined);
});

test("notes keep who wrote what, refuse unsupported numbers, reasons and secrets, and survive a restart", (t) => {
  const dir = folder(t);
  let now = 1_000_000_000_000;
  const store = new NoteStore(dir, () => now);
  const { id } = store.createProject("  데모  프로젝트 ");
  assert.equal(store.get(id).name, "데모 프로젝트");
  assert.throws(() => store.createProject("데모프로젝트"), /같은 이름/);
  const fact = store.add(id, { kind: "fact", text: "학습은 두 시간 걸린다", topic: "학습" }, claude);
  assert.equal(fact.entry.id, "F1");
  assert.equal(fact.entry.author.host, "서버 1");
  const again = store.add(id, { kind: "fact", text: "학습은 두 시간 걸린다." }, codex);
  assert.equal(again.duplicate, true);
  assert.throws(
    () => store.add(id, { kind: "trial", text: "배치 두 배", outcome: "kept", metrics: [{ name: "정확도", value: 80 }] }, claude),
    /결과 파일/,
  );
  assert.throws(
    () => store.add(id, { kind: "trial", text: "배치 두 배", outcome: "dropped" }, claude),
    /이유/,
  );
  assert.throws(() => store.add(id, { kind: "fact", text: "토큰 ghp_" + "a".repeat(36) }, claude), /토큰/);

  // The same measurement with a different number: both stay, both marked.
  const first = store.add(id, {
    kind: "trial", text: "배치 두 배", outcome: "kept",
    metrics: [{ name: "정확도", value: 80, unit: "%" }], evidence: ["/srv/a.json"],
  }, claude).entry;
  const second = store.add(id, {
    kind: "trial", text: "배치 두 배", outcome: "dropped", reason: "나빠짐",
    metrics: [{ name: "정확도", value: 60, unit: "%" }], evidence: ["/srv/b.json"],
  }, codex);
  assert.deepEqual(second.conflicts, [first.id]);
  const line = () => store.get(id).entries.find((e) => e.id === first.id)!;
  assert.deepEqual(line().conflicts, [second.entry.id]);
  store.settle(id, second.entry.id, true);
  assert.equal(line().archived?.by, "user");
  assert.equal(store.get(id).entries.find((e) => e.id === second.entry.id)?.conflicts, undefined);

  // An AI cannot change the user's or pinned lines, nor bring back what the user removed.
  const mine = store.add(id, { kind: "fact", text: "데이터는 바꾸지 않는다" }, user).entry;
  assert.throws(() => store.edit(id, mine.id, { text: "바꾼다" }, claude), /사용자/);
  store.pin(id, fact.entry.id, true);
  assert.throws(() => store.archive(id, [fact.entry.id], codex, "낡음"), /고정/);
  store.archive(id, [mine.id], user);
  now += 100 * 24 * 3600_000;
  assert.throws(() => store.add(id, { kind: "fact", text: "데이터는 바꾸지 않는다" }, claude), /보관함/);

  const reopened = new NoteStore(dir, () => now);
  assert.deepEqual(reopened.get(id), store.get(id));
  assert.deepEqual(reopened.problems(), []);
});

test("a sign, a symbol or a capital letter makes another line, a full stop does not", () => {
  const store = new NoteStore();
  const [id, away] = ["데모", "보관"].map((name) => store.createProject(name).id);
  const add = (text: string, to = id) => store.add(to, { kind: "fact", text }, claude);
  for (const [first, second] of [
    ["정확도 변화는 +3.2%", "정확도 변화는 -3.2%"],
    ["학습률은 1e-3", "학습률은 1e3"],
    ["5 ms > 한도면 재시도", "5 ms < 한도면 재시도"],
    ["모듈은 C로 쓴다", "모듈은 C++로 쓴다"],
    ["srun -N 2로 돌린다", "srun -n 2로 돌린다"],
    ["클래스 1 2만 쓴다", "클래스 12만 쓴다"],
  ]) {
    const { entry } = add(first);
    assert.equal(add(` ${first} .`).entry.id, entry.id);
    assert.equal(add(second).duplicate, undefined, second);
    // Nor does the first stand for the second after the user put it away.
    store.archive(away, [add(first, away).entry.id], user);
    assert.throws(() => add(`${first}.`, away), (e: Refusal) => e.repeated === true);
    assert.equal(add(second, away).duplicate, undefined, second);
  }
  const trial = (text: string, value: number) =>
    store.add(id, { kind: "trial", text, outcome: "open", metrics: [{ name: "정확도", value }], evidence: ["/r"] }, claude);
  const { entry } = trial("학습률 1e-3", 80);
  assert.deepEqual(trial("학습률 1e3", 10).conflicts, []);
  assert.deepEqual(trial("학습률 1e-3.", 60).conflicts, [entry.id]);
});

test("a line is a repeat only when an earlier one says all of it", () => {
  const store = new NoteStore();
  const { id } = store.createProject("데모");
  const dropped: NoteInput = {
    kind: "trial", text: "배치 크기 64", outcome: "dropped", reason: "발산", result: "멈춤",
    metrics: [{ name: "정확도", value: 41 }, { name: "시간", value: 2 }], evidence: ["/srv/r.json"],
  };
  const fact: NoteInput = { kind: "fact", text: "데이터는 두 벌", topic: "데이터", evidence: ["/srv/d"] };
  const add = (input: NoteInput) => store.add(id, input, codex);
  const news: NoteInput[] = [
    { ...dropped, outcome: "kept" },
    { ...dropped, reason: "큰 GPU에서도 발산" },
    { ...dropped, result: "느림" },
    { ...dropped, metrics: [{ name: "정확도", value: 93 }] },
  ];
  const more: NoteInput[] = [
    { ...dropped, evidence: ["/srv/r.json", "/srv/new.json"] },
    { ...fact, evidence: ["/srv/e"] },
    { ...fact, disagreesWith: ["F1"] },
  ];
  const less: NoteInput[] = [
    dropped, { ...dropped, metrics: [{ name: "시간", value: 2 }], result: "" },
    { ...fact, topic: "준비" }, { kind: "fact", text: "데이터는 두 벌" },
  ];
  store.add(id, { kind: "fact", text: "앞의 사실" }, claude);
  const first = [dropped, fact].map((input) => add(input).entry.id);
  for (const input of less) assert.ok(first.includes(add(input).entry.id));
  for (const input of [...news, ...more]) assert.equal(add(input).duplicate, undefined, JSON.stringify(input));

  // Put away by the user: other results are news, the same words are not.
  store.archive(id, store.get(id).entries.map((e) => e.id), user, "낡음");
  const refused = (input: NoteInput) => {
    let error: Refusal | undefined;
    assert.throws(() => add(input), (e: Refusal) => !!(error = e) && e.status === 409);
    return error!.repeated;
  };
  assert.deepEqual(less.map(refused), [true, true, true, true]);
  assert.equal(refused({ ...fact, evidence: ["/srv/unknown"] }), false, "its new file is not in the archive");
  assert.equal(add({ ...dropped, outcome: "kept", metrics: [{ name: "정확도", value: 95 }] }).duplicate, undefined);
});

test("any change can be undone until the same line changes again", () => {
  const store = new NoteStore();
  const { id } = store.createProject("데모");
  store.describe(id, "목표 하나", "조건 하나");
  const { entry } = store.add(id, { kind: "fact", text: "처음" }, claude);
  store.edit(id, entry.id, { text: "고침" }, codex);
  const revision = store.get(id).revision;
  store.evidence(id, entry.id, {});
  store.edit(id, entry.id, { text: "다시 고침" }, claude);
  assert.throws(() => store.undo(id, revision), /더 최근/);
  store.undo(id, revision + 1);
  assert.equal(store.get(id).entries[0].text, "고침");
  store.undo(id, revision);
  assert.equal(store.get(id).entries[0].text, "처음");
  store.undo(id, 2);
  assert.equal(store.get(id).entries.length, 0);
  store.undo(id, 1);
  assert.equal(store.get(id).goal, "");
  assert.throws(() => store.undo(id, 1), /이미/);
  // Numbers are never given out twice, so an old reference stays unambiguous.
  assert.equal(store.add(id, { kind: "fact", text: "새 줄" }, claude).entry.id, "F2");
});

test("a full archive lets go of what was put away longest ago, never of the change's own lines", () => {
  let now = 1_000_000_000_000;
  const store = new NoteStore(undefined, () => now);
  const { id } = store.createProject("데모");
  store.add(id, { kind: "fact", text: "처음 적은 사실" }, claude);
  store.change(id, "tidy", { by: "harbor" }, "많이", (draft) => {
    for (let i = 2; i <= 3001; i++)
      draft.create({
        kind: "fact", text: `보관 ${i}`, author: claude, at: now,
        archived: { at: i === 9 ? now - 2 : i === 10 ? now - 1 : now, by: "harbor" },
      });
  });
  now += 1000;
  const change = store.archive(id, ["F1"], claude, "낡음")!;
  const find = (entry: string) => store.get(id).entries.find((e) => e.id === entry);
  assert.equal(store.get(id).entries.length, 3000);
  assert.deepEqual([!!find("F1"), !!find("F2"), !!find("F9")], [true, true, false]);
  store.undo(id, change.revision);
  assert.equal(find("F1")!.archived, undefined);
  // The oldest one, back in a full archive because its return was undone.
  const back = store.restore(id, "F10", user)!;
  store.add(id, { kind: "fact", text: "새 사실" }, claude);
  store.archive(id, ["F1", "F3002"], user);
  store.undo(id, back.revision);
  assert.equal(find("F10")!.archived!.at, now - 1001);
});

test("a correction with a field its kind does not have is refused and says what to do", () => {
  const store = new NoteStore();
  const { id } = store.createProject("데모");
  for (const kind of ["fact", "post"] as const) store.add(id, { kind, text: "줄" }, claude);
  store.add(id, { kind: "trial", text: "시도", outcome: "open" }, claude);
  const { revision } = store.get(id);
  for (const [entry, patch, why] of [
    ["F1", { result: "정확도 93%", reason: "다시 잼" }, /result, reason 칸이 없어 F1.*text에.*trial/],
    ["F1", { text: "고친 줄", metrics: [{ name: "정확도", value: 93 }] }, /metrics/],
    ["B1", { outcome: "kept" }, /outcome.*text에/],
    ["T1", { topic: "학습" }, /topic.*빼고/],
  ] as const)
    assert.throws(() => store.edit(id, entry, { ...patch } as object, claude), why);
  assert.equal(store.get(id).revision, revision);
  // An empty one asks for nothing.
  store.edit(id, "F1", { text: "고친 줄", topic: "학습", result: " ", metrics: [] }, claude);
  assert.equal(store.get(id).entries[0].topic, "학습");
});

test("a conversation gets the goal and the newest lines in a bounded text, then only what others changed", () => {
  const store = new NoteStore();
  const { id } = store.createProject("데모");
  store.describe(id, "정확도 90%", "데이터는 그대로");
  for (let i = 0; i < 120; i++) {
    store.add(id, { kind: "fact", text: `사실 번호 ${i} ` + "내용 ".repeat(40) }, claude);
    store.add(id, { kind: "trial", text: `시도 번호 ${i} ` + "설명 ".repeat(40), outcome: "dropped", reason: "느림" }, claude);
  }
  store.add(id, { kind: "post", text: "B에게만", to: "탭 B" }, claude);
  store.startWork(id, "긴 실험", claude);
  const digest = (title: string, terminalId: string) =>
    noteDigest({ project: store.get(id), access: "tools", title, terminalId, first: true });
  const text = digest("탭 B", "t2");
  assert.ok(text.length <= 7600, `${text.length}`);
  assert.match(text, /정확도 90%/);
  assert.match(text, /데이터는 그대로/);
  assert.match(text, /사실 번호 119/);
  assert.match(text, /시도 번호 119/);
  assert.match(text, /더 있음/);
  assert.match(text, /긴 실험/);
  assert.match(text, /B에게만/);
  assert.doesNotMatch(digest("탭 A", "t1"), /긴 실험|B에게만/, "not its own work, nor a post for another tab");
  assert.doesNotMatch(noteDigest({ project: store.get(id), access: "read" }), /harbor_notes_add/);

  const seen = store.get(id).revision;
  store.add(id, { kind: "fact", text: "A가 새로 앎" }, claude);
  store.describe(id, "정확도 95%", "데이터는 그대로");
  const delta = (session: string) =>
    noteDelta(store.get(id), seen, (a) => a.sessionId === session, { title: "탭" });
  assert.match(delta("s2"), /A가 새로 앎/);
  assert.match(delta("s2"), /정확도 95%/);
  assert.doesNotMatch(delta("s1"), /A가 새로 앎/);
  assert.equal(noteDelta(store.get(id), store.get(id).revision, () => false), "");
  assert.equal(noteSearch(store.get(id), "번호 119 느림")[0].kind, "trial");
  assert.match(noteDocument(store.get(id)), /사실 번호 0 /);
});

test("a file that cannot be read is left alone, blocks a second server notebook and comes back later", (t) => {
  const dir = folder(t);
  let now = 1_000_000_000_000;
  const first = new NoteStore(dir, () => now);
  const { id } = first.createProject("데모");
  const file = join(dir, `${id}.json`);
  const text = readFileSync(file, "utf8");
  // A folder in the file's place cannot be read, like a file another program holds.
  rmSync(file);
  mkdirSync(file);

  const store = new NoteStore(dir, () => now);
  const told: string[] = [];
  store.onChange((n) => told.push(n.id));
  assert.equal(store.unreadable(id), true);
  assert.deepEqual(store.unreadableIds(), [id]);
  assert.match(store.problems()[0].text, /읽지 못했습니다/);
  assert.equal(store.list().length, 0);
  assert.ok(existsSync(file));
  for (const make of [() => store.common(), () => store.host("one", "서버 1")])
    assert.throws(make, (e: Refusal) => e.status === 409 && /잠시 뒤/.test(e.message));
  store.createProject("다른 프로젝트");
  told.length = 0;

  now += 60_000;
  assert.equal(store.retry(), false, "still held");
  rmSync(file, { recursive: true });
  writeFileSync(file, text);
  now += 59_000;
  assert.equal(store.retry(), false, "at most once a minute");
  now += 1_000;
  assert.equal(store.retry(), true);
  assert.deepEqual(told, [id]);
  assert.equal(store.get(id).name, "데모");
  assert.deepEqual(store.problems(), []);
  assert.equal(store.retry(), false);
  assert.equal(store.common().kind, "common");
  assert.equal(store.host("one", "서버 1").hostId, "one");
});

test("a damaged file goes back to its backup, and without one it stays where it is", (t) => {
  const dir = folder(t);
  let now = 1_000_000_000_000;
  const first = new NoteStore(dir, () => now);
  const { id } = first.createProject("데모");
  now += 1000;
  first.add(id, { kind: "fact", text: "첫째" }, claude);
  now += 2 * 3600_000;
  first.add(id, { kind: "fact", text: "둘째" }, claude);
  const alone = first.createProject("백업 없음").id;
  const file = join(dir, `${id}.json`),
    other = join(dir, `${alone}.json`);
  const cut = readFileSync(file, "utf8").slice(0, 200);
  writeFileSync(file, cut);
  writeFileSync(other, "{broken");

  const store = new NoteStore(dir, () => now);
  assert.deepEqual(store.get(id).entries.map((e) => e.text), ["첫째"]);
  assert.deepEqual(saved(file), store.get(id));
  const aside = readdirSync(dir).filter((n) => n.startsWith(`${id}.json.unreadable-`));
  assert.equal(aside.length, 1);
  assert.equal(readFileSync(join(dir, aside[0]), "utf8"), cut);
  const problem = store.problems().find((p) => p.id === id)!;
  assert.equal(problem.restored, true);
  assert.equal(problem.name, "데모");
  const then = new Date(1_000_000_001_000);
  const two = (n: number) => String(n).padStart(2, "0");
  assert.ok(
    problem.text.includes(
      `${then.getFullYear()}년 ${then.getMonth() + 1}월 ${then.getDate()}일 ${two(then.getHours())}:${two(then.getMinutes())}`,
    ),
    problem.text,
  );
  assert.equal(store.unreadable(id), false);
  store.dismissProblem(id);
  assert.equal(store.get(id).name, "데모");

  assert.deepEqual(store.unreadableIds(), [alone]);
  assert.equal(readFileSync(other, "utf8"), "{broken");
  now += 3600_000;
  assert.equal(store.retry(), false, "reading it again would not help");
  assert.throws(() => store.common(), (e: Refusal) => e.status === 409 && /목록에서/.test(e.message));
  store.dismissProblem(alone);
  assert.deepEqual(store.problems(), []);
  assert.equal(store.common().kind, "common");
  assert.equal(existsSync(other), false);
  assert.ok(readdirSync(join(dir, "removed")).some((n) => n.startsWith(alone)));
  assert.deepEqual(new NoteStore(dir, () => now).problems(), []);
});

test("notes of a newer Harbor are not touched, whatever a backup holds", (t) => {
  const dir = folder(t);
  const first = new NoteStore(dir);
  const { id } = first.createProject("데모");
  first.add(id, { kind: "fact", text: "사실" }, claude);
  const file = join(dir, `${id}.json`);
  const newer = JSON.stringify({ ...saved(file), entries: [{ id: "Q1", kind: "question" }] });
  writeFileSync(file, newer);
  const store = new NoteStore(dir);
  assert.equal(store.unreadable(id), true);
  assert.equal(store.problems()[0].name, "데모");
  assert.match(store.problems()[0].text, /업데이트/);
  assert.equal(store.find(id), undefined);
  store.createProject("데모");
  assert.equal(readFileSync(file, "utf8"), newer);
  assert.equal(store.common().kind, "common", "a project's file is no other notebook");
});

test("no second server or common notebook is made while a newer Harbor's file holds the first", (t) => {
  const dir = folder(t);
  const first = new NoteStore(dir);
  for (const { id } of [first.host("one", "서버 1"), first.common()]) {
    const file = join(dir, `${id}.json`);
    writeFileSync(file, JSON.stringify({ ...saved(file), entries: [{ id: "Q1", kind: "question" }] }));
  }
  const store = new NoteStore(dir);
  for (const make of [() => store.common(), () => store.host("one", "서버 1")])
    assert.throws(make, (e: Refusal) => e.status === 409 && /업데이트/.test(e.message));
  assert.equal(store.host("two", "서버 2").hostId, "two");
});

test("a file taken off the list is read once more first", (t) => {
  const dir = folder(t);
  const first = new NoteStore(dir);
  const { id } = first.createProject("데모");
  first.add(id, { kind: "fact", text: "사실" }, claude);
  const file = join(dir, `${id}.json`);
  const text = readFileSync(file, "utf8");
  /** Held at the start, with this in it a moment later. */
  const held = (content: string) => {
    rmSync(file);
    mkdirSync(file);
    const store = new NoteStore(dir);
    assert.equal(store.unreadable(id), true);
    rmSync(file, { recursive: true });
    writeFileSync(file, content);
    return store;
  };
  const store = held(text);
  const told: string[] = [];
  store.onChange((n) => told.push(n.id));
  store.dismissProblem(id);
  assert.equal(store.get(id).entries.length, 1);
  assert.deepEqual([store.problems(), told], [[], [id]]);
  assert.equal(readFileSync(file, "utf8"), text);
  // That it went back to its backup is news the user has not seen.
  const damaged = held("{broken");
  damaged.dismissProblem(id);
  assert.deepEqual(damaged.problems().map((p) => p.restored), [true]);
  assert.equal(damaged.get(id).name, "데모");
});

test("a folder keeps its project when moving it to another fails or stops halfway", (t) => {
  const dir = folder(t);
  const store = new NoteStore(dir);
  const [a, b] = ["하나", "둘"].map((name) => store.createProject(name).id);
  const place = { hostId: "one", path: "/srv/demo" };
  const owner = (s: NoteStore) => noteFolderMatch(s.list(), "one", "/srv/demo/src")?.notebook.id;
  store.link(a, place);
  for (const id of [a, b]) {
    // A folder in its place: this notebook cannot be written.
    const temp = join(dir, `${id}.json.tmp`);
    mkdirSync(temp);
    assert.throws(() => store.link(b, place));
    rmSync(temp, { recursive: true });
    assert.deepEqual([owner(store), owner(new NoteStore(dir))], [a, a]);
    assert.deepEqual(store.get(b).folders, []);
  }
  const between: unknown[] = [];
  store.onChange(() => between.push(owner(new NoteStore(dir))));
  store.link(b, place);
  assert.ok(between.length > 1 && between.every(Boolean), "linked after every write");
  assert.deepEqual([owner(store), store.get(a).folders], [b, []]);
});

test("the version before is backed up once after a start and then hourly, and never stops a save", (t) => {
  const dir = folder(t);
  let now = 1_000_000_000_000;
  let store = new NoteStore(dir, () => now);
  const { id } = store.createProject("데모");
  const backup = join(dir, "backup", `${id}.json`);
  const held = () => saved(backup).entries.length;
  const add = (text: string) => store.add(id, { kind: "fact", text }, claude);
  assert.equal(existsSync(backup), false);
  add("하나");
  assert.equal(held(), 0);
  now += 3599_000;
  add("둘");
  assert.equal(held(), 0);
  now += 1_000;
  add("셋");
  assert.equal(held(), 2);
  store = new NoteStore(dir, () => now);
  add("넷");
  assert.equal(held(), 3);

  rmSync(backup);
  mkdirSync(backup);
  now += 3600_000;
  add("다섯");
  assert.equal(saved(join(dir, `${id}.json`)).entries.length, 5);
  rmSync(backup, { recursive: true });
  add("여섯");
  assert.equal(held(), 5);
  store.remove(id);
  assert.equal(existsSync(backup), false);
  assert.equal(store.list().length, 0);
  assert.equal(readdirSync(join(dir, "removed")).length, 1);
});

test("lines an undone tidy-up brings back are marked to stay, and the mark is no later change", (t) => {
  const dir = folder(t);
  const store = new NoteStore(dir);
  const { id } = store.createProject("데모");
  for (const kind of ["fact", "post"] as const) store.add(id, { kind, text: "줄" }, claude);
  store.add(id, { kind: "trial", text: "시도", outcome: "open", evidence: ["/srv/a"] }, claude);
  store.edit(id, "F1", { text: "고친 줄" }, claude);
  const edited = store.get(id).revision;
  const tidy = store.change(id, "tidy", { by: "harbor" }, "밤 정리", (draft) => {
    for (const entry of [...draft.entries]) store.putAway(draft, entry, "harbor", "정리");
  })!;
  store.evidence(id, "T1", { "/srv/a": "found" });
  store.undo(id, tidy.revision);
  const keep = () =>
    Object.fromEntries(new NoteStore(dir).get(id).entries.map((e) => [e.id, e.keep]));
  assert.deepEqual(keep(), { F1: true, B1: true, T1: true });
  store.undo(id, edited);
  assert.equal(store.get(id).entries.find((e) => e.id === "F1")?.text, "줄");
  assert.equal(keep().F1, true);
});

test("the user's own headings stay below the notes' sections", () => {
  const store = new NoteStore();
  const { id } = store.createProject("데모");
  store.describe(id, "# 게시판\n#태그\n##### 깊음", "## 시도 기록");
  const project = store.get(id);
  for (const text of [
    noteDocument(project),
    noteDigest({ project, access: "tools" }),
    noteDelta(project, 0, () => false),
  ]) {
    assert.match(text, /^### 게시판$/m);
    assert.match(text, /^#태그$/m);
    assert.match(text, /^###### 깊음$/m);
    assert.match(text, /^#### 시도 기록$/m);
  }
  assert.equal(project.goal, "# 게시판\n#태그\n##### 깊음");
});

test("no stored text keeps half of an emoji, and no cut makes one", (t) => {
  const dir = folder(t);
  const store = new NoteStore(dir);
  const face = "\u{1f600}";
  const half = face[0];
  const author = { ...claude, title: `탭${half}` };
  const { id } = store.createProject(`데모${half}`);
  const host = store.host("one", `서버 1${half}`).id;
  store.describe(id, `목표${half}`, "가".repeat(999) + face.repeat(2000));
  for (const n of [330, 331]) {
    const text = "가".repeat(n) + face.repeat(400);
    const path = `/srv/${half}${text}${"끝".repeat(n - 330)}`;
    const fact: NoteInput = { kind: "fact", text, topic: `주제${half}`, evidence: [path] };
    store.add(host, fact, author);
    assert.equal(store.add(host, fact, author).duplicate, true);
    store.add(id, { kind: "post", text, to: `탭 B${half}` }, author);
    const metrics = [{ name: `값${half}`, value: n, unit: `초${half}` }];
    store.add(id, { kind: "trial", text: text + half, outcome: "dropped", reason: half + text, metrics, evidence: ["/r"] }, author);
  }
  store.startWork(id, "실".repeat(280) + face.repeat(15), author);
  store.change(id, "tidy", author, "가".repeat(299) + face, (draft) => {
    store.putAway(draft, draft.create({ kind: "fact", text: `정리${half}`, author, at: 1 }), "harbor", `이유${half}`);
  });
  assert.throws(() => store.add(id, { kind: "fact", text: half }, claude));
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".json")))
    assert.doesNotMatch(readFileSync(join(dir, name), "utf8"), /\\ud[89a-f]/i);
  const project = store.get(id);
  const server = store.get(host);
  for (const text of [
    noteDocument(project),
    noteArchive(project),
    ...[5000, 5001, 7000].map((limit) =>
      noteDigest({ project, host: server, access: "tools", title: "탭 B", limit }),
    ),
    ...[400, 401, 2500, 2501].flatMap((limit) =>
      [project, server].map((n) => noteDelta(n, 0, () => false, { title: "탭 B", limit })),
    ),
  ])
    assert.doesNotMatch(text, /\p{Cs}/u);
  // As many characters as the store accepts are shown whole.
  assert.ok(noteDocument(project).includes("실".repeat(280) + face.repeat(15) + " ("));
});

test("one long line hides no others, and a long new goal is cut, not left out", () => {
  const store = new NoteStore();
  const { id } = store.createProject("데모");
  const host = store.host("one", "서버 1").id,
    common = store.common().id;
  store.describe(id, "목표 ".repeat(500), "조건 ".repeat(500));
  const long = "학습 환경 설명 ".repeat(45);
  const evidence = Array.from({ length: 5 }, (_, i) => `/data/${"깊은/".repeat(150)}결과-${i}.json`);
  for (const n of [host, common, id])
    for (const text of ["GPU 2번은 고장", "CUDA 12.1", long, `${long}2`])
      store.add(n, { kind: "fact", text: `${text} ${n}`, ...(text.startsWith(long) ? { evidence } : {}) }, claude);
  const given = (limit?: number) =>
    noteDigest({
      project: store.get(id), host: store.get(host), common: store.get(common),
      access: "tools", first: true, limit,
    });
  const text = given();
  assert.ok(text.length <= 7000, `${text.length}`);
  for (const n of [host, common, id]) assert.ok(text.includes(`GPU 2번은 고장 ${n}`) && text.includes(`CUDA 12.1 ${n}`));
  for (const limit of [2100, 2300, 3000, 4000, 5500]) assert.ok(given(limit).length <= limit, `${limit}`);
  assert.match(text, /근거 ….{100,120}결과-0\.json/);
  assert.doesNotMatch(text, /근거 \/data/);
  assert.ok(noteDocument(store.get(id)).includes(evidence[4]), "the copy names the whole path");
  // A long list of the server's uses the room nothing else needs.
  const facts = Array.from({ length: 12 }, (_, i) => `서버 사실 ${i} ${"가".repeat(90)}`);
  const server = store.host("two", "서버 2").id;
  for (const text of facts) store.add(server, { kind: "fact", text }, claude);
  const other = noteDigest({ project: store.createProject("다른 데모"), host: store.get(server), access: "tools" });
  assert.deepEqual(facts.filter((text) => !other.includes(text)), []);

  const seen = store.get(id).revision;
  store.add(id, { kind: "fact", text: "짧은 새 사실" }, claude);
  store.describe(id, "새 목표 " + "가".repeat(5000), "새 조건 " + "나".repeat(700));
  const delta = noteDelta(store.get(id), seen, () => false);
  assert.match(delta, /새 목표 가{1500,}\n\(뒤가 잘렸습니다/);
  assert.match(delta, /새 조건 나{700}$/m);
  store.describe(id, "새 목표", "");
  assert.match(noteDelta(store.get(id), seen, () => false), /새 목표$[^]*\(비움\)$[^]*짧은 새 사실/m);
});

test("secrets are found in every text inside a value and can be masked", () => {
  const key = "sk-" + "a".repeat(24);
  assert.equal(noteSecret({ metrics: [{ name: "정확도", unit: key }] }), true);
  assert.equal(noteSecret(["첫 줄\n" + key]), true, "right after a line break");
  assert.equal(noteSecret({ text: "암호: abcd1234" }), true);
  assert.equal(noteSecret({ text: "평범한 줄", password: 1234, none: null }), false);
  const pem = (body: string) => `-----BEGIN RSA ${"PRIVATE"} KEY-----\n${body}`;
  assert.equal(
    maskNoteSecrets(`앞 ${key} 가운데 ${key} ${pem("abc\n-----END RSA PRIVATE KEY-----")} 뒤`),
    "앞 (가린 내용) 가운데 (가린 내용) (가린 내용) 뒤",
  );
  assert.equal(maskNoteSecrets("앞 " + pem("abc\ndef")), "앞 (가린 내용)");
  assert.equal(maskNoteSecrets("평범한 줄"), "평범한 줄");
});

test("a line a server sends again is not added twice, and one in the archive says so", (t) => {
  const dir = folder(t);
  let now = 1_000_000_000_000;
  let store = new NoteStore(dir, () => now);
  const { id } = store.createProject("데모");
  const post = (at?: number, text = "모두 확인") =>
    store.add(id, { kind: "post", text }, claude, at);
  const { entry } = post(now - 5000);
  assert.deepEqual([post(now - 5000).duplicate, post(now - 5000).entry.id], [true, entry.id]);
  store.archive(id, [entry.id], user);
  assert.equal(post(now - 5000).duplicate, true);
  assert.equal(post(now - 4000).duplicate, undefined);
  assert.equal(post().duplicate, undefined);
  assert.equal(post().duplicate, undefined, "a tab may post the same text again");
  // Its server's clock is ahead, or years behind, and Harbor stopped.
  for (const written of [now + 60_000, 5000]) {
    const { entry: late } = post(written);
    assert.equal(late.at, now);
    now += 5000;
    store = new NoteStore(dir, () => now);
    assert.deepEqual([post(written).entry.id, post(written).duplicate], [late.id, true]);
    assert.equal(post(written + 1).duplicate, undefined);
  }
  const fact = store.add(id, { kind: "fact", text: "사실" }, claude).entry.id;
  store.archive(id, [fact], user);
  assert.throws(
    () => store.add(id, { kind: "fact", text: "사실" }, claude, now - 5000),
    (e: Refusal) => e.status === 409 && e.repeated === true,
  );
});

test("work replaces the earlier work of its terminal or key and keeps its own start", (t) => {
  const dir = folder(t);
  const store = new NoteStore(dir);
  const { id } = store.createProject("데모");
  store.startWork(id, "탭의 일", claude);
  store.startWork(id, "서버의 일", { by: "agent" }, { at: 5000, key: "pane-1" });
  store.startWork(id, "다른 일", { by: "agent" }, { key: "pane-2" });
  store.startWork(id, "서버의 다음 일", { by: "agent" }, { at: 6000, key: "pane-1" });
  store.startWork(id, "탭의 다음 일", claude);
  const { work } = new NoteStore(dir).get(id);
  assert.deepEqual(work.map((w) => [w.text, w.key]), [
    ["다른 일", "pane-2"], ["서버의 다음 일", "pane-1"], ["탭의 다음 일", undefined],
  ]);
  assert.equal(work[1].startedAt, 6000);
});

test("lengths follow the shared limits", () => {
  const store = new NoteStore();
  const { id } = store.createProject("데모");
  const trial = (metrics: number, evidence: string[]) =>
    store.add(id, {
      kind: "trial", text: `시도 ${metrics} ${evidence.length} ${evidence[0]?.length}`, outcome: "open",
      metrics: Array.from({ length: metrics }, (_, i) => ({ name: `값 ${i}`, value: i })), evidence,
    }, claude);
  const paths = (n: number) => Array.from({ length: n }, (_, i) => `/srv/${i}`);
  trial(NOTE_METRICS_LIMIT, paths(NOTE_EVIDENCE_LIMIT));
  trial(1, ["/".repeat(NOTE_PATH_LIMIT)]);
  assert.throws(() => trial(NOTE_METRICS_LIMIT + 1, paths(1)));
  assert.throws(() => trial(1, paths(NOTE_EVIDENCE_LIMIT + 1)));
  assert.throws(() => trial(1, ["/".repeat(NOTE_PATH_LIMIT + 1)]));
  store.add(id, { kind: "post", text: "글", to: "가".repeat(NOTE_TO_LIMIT) }, claude);
  assert.throws(() => store.add(id, { kind: "post", text: "글", to: "가".repeat(NOTE_TO_LIMIT + 1) }, claude));
  store.startWork(id, "일".repeat(NOTE_WORK_LIMIT), claude);
  assert.throws(() => store.startWork(id, "일".repeat(NOTE_WORK_LIMIT + 1), claude));
});

test("a line written once more does not reopen a difference the user has settled", (t) => {
  for (const right of [false, true]) {
    const dir = folder(t);
    let store = new NoteStore(dir);
    const { id } = store.createProject("데모");
    store.add(id, { kind: "fact", text: "서버 포트는 8080" }, claude);
    const line = { kind: "fact" as const, text: "서버 포트는 9090", disagreesWith: ["F1"] };
    assert.deepEqual(store.add(id, line, claude).conflicts, ["F1"]);
    store.settle(id, "F2", right);
    store = new NoteStore(dir);
    const again = store.add(id, line, claude);
    assert.equal(again.duplicate, true);
    assert.equal(again.entry.id, "F2");
    const { entries } = store.get(id);
    assert.deepEqual(entries.map((e) => [e.id, e.conflicts, !!e.archived]), [["F1", undefined, right], ["F2", undefined, false]]);
    // A difference with another line is still news.
    store.add(id, { kind: "fact", text: "서버 포트는 7070" }, claude);
    assert.deepEqual(store.add(id, { ...line, disagreesWith: ["F3"] }, claude).conflicts, ["F3"]);
  }
});
