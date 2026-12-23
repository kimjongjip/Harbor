import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { noteAuthorLabel } from "../shared/notes.js";
import { Notes } from "./notes.js";
import { createTeamNotes, projectFile } from "./team-notes.js";

function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "harbor-team-notes-"));
  const notes = new Notes(directory, {
    terminals: () => [],
    host: (id) => ({ id, name: "연구 서버", kind: "ssh" }),
    probe: async () => ({}) as never,
    exists: async () => "missing",
  });
  t.after(() => {
    notes.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const project = notes.store.createProject("가게");
  notes.store.link(project.id, { hostId: "s1", path: "/work/shop" });
  return { notes, project: project.id, team: createTeamNotes(notes, () => "연구 서버") };
}
const team = { id: "t1", title: "검색을 빠르게", hostId: "s1", cwd: "/work/shop" };
const member = { id: "m2", name: "하람", provider: "codex" as const, cwd: "/work/.harbor-team/t1/m2" };

test("a member reads what the project knows and is told that it can add to it", (t) => {
  const { notes, project, team: port } = fixture(t);
  notes.store.describe(project, "검색을 100 ms 안에", "외부 서비스를 쓰지 않는다");
  notes.store.add(
    project,
    { kind: "trial", text: "전체 훑기", outcome: "dropped", reason: "1초가 넘는다" },
    { by: "user" },
  );
  const text = port.digest("s1", "/work/shop/packages/search");
  assert.match(text, /^\[Harbor 노트 · 가게\]/);
  assert.match(text, /Your tool `note` adds/);
  assert.match(text, /검색을 100 ms 안에/);
  assert.match(text, /전체 훑기/);
  // The debate's own head says that the reader cannot write.
  assert.doesNotMatch(text, /cannot change them|harbor_notes/);
  assert.equal(port.digest("s1", "/other"), "");
  assert.equal(port.digest("s2", "/work/shop"), "");
});

test("a member's fact and trial are saved in its name, for the folder of the user", (t) => {
  const { notes, project, team: port } = fixture(t);
  assert.equal(
    port.save(team, member, {
      kind: "fact",
      text: "상품은 1,200개다.\n이름은 겹치지 않는다.",
      files: [`${member.cwd}/data/items.csv`, "docs/items.md", "/data/raw.csv", "~/notes.txt"],
    }),
    "Saved in the notes of 가게 as F1.",
  );
  assert.match(
    port.save(team, member, { kind: "fact", text: "상품은 1,200개다. 이름은 겹치지 않는다." }),
    /say this already \(F1\)/,
  );
  assert.equal(
    port.save(team, member, {
      kind: "trial",
      text: "역색인",
      outcome: "kept",
      result: `8 ms. ${"측정 ".repeat(600)}`,
    }),
    "Saved in the notes of 가게 as T1.",
  );
  const [fact, trial] = notes.store.get(project).entries;
  assert.deepEqual(
    fact.evidence?.map((one) => one.path),
    ["/work/shop/data/items.csv", "/work/shop/docs/items.md", "/data/raw.csv", "~/notes.txt"],
  );
  assert.equal(noteAuthorLabel(fact.author), "연구 서버 · Codex · 하람 (팀 검색을 빠르게)");
  assert.ok(trial.result!.length <= 1000 && trial.result!.length > 990);
  assert.match(trial.result!, /…$/);
});

test("what cannot be saved is said to the member instead of failing its call", (t) => {
  const { notes, project, team: port } = fixture(t);
  assert.match(port.save(team, member, { kind: "trial", text: "학습" }), /^Not saved: say with `outcome`/);
  assert.match(port.save(team, member, { kind: "trial", text: "학습", outcome: "dropped" }), /^Not saved: .*이유/);
  assert.match(port.save(team, member, { kind: "fact", text: "password: hunter2hunter2" }), /^Not saved: .*비밀번호/);
  assert.match(port.save({ ...team, cwd: "/other" }, member, { kind: "fact", text: "사실" }), /no project notes/);
  assert.equal(notes.store.get(project).entries.length, 0);
});

test("the team's result stands once on the project's board", (t) => {
  const { notes, project, team: port } = fixture(t);
  assert.equal(port.conclude(team, "40배 빨라졌습니다.", "/files/result.md"), true);
  assert.equal(port.conclude(team, "40배 빨라졌습니다.", "/files/result.md"), true);
  const { entries } = notes.store.get(project);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].text, "팀 결과: 검색을 빠르게\n\n40배 빨라졌습니다.");
  assert.equal(noteAuthorLabel(entries[0].author), "팀");
  assert.equal(port.conclude({ ...team, cwd: "/other" }, "결과"), false);
});

test("a file of a member's copy is named as in the project", () => {
  const copies = ["C:\\Data\\team-work\\t1\\m2", undefined, "/srv/.harbor-team/t1/shared"];
  assert.equal(projectFile("c:\\data\\team-work\\T1\\m2\\src\\a.ts", copies), "src/a.ts");
  assert.equal(projectFile("C:/Data/team-work/t1/m2/src/a.ts", copies), "src/a.ts");
  assert.equal(projectFile("C:\\Data\\team-work\\t1\\m22\\a.ts", copies), "C:\\Data\\team-work\\t1\\m22\\a.ts");
  assert.equal(projectFile("/srv/.harbor-team/t1/shared/b.py", copies), "b.py");
  assert.equal(projectFile(" src/c.ts ", copies), "src/c.ts");
});
