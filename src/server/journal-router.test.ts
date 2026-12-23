import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import express from "express";
import { samplePng, sampleJournal } from "../test/journal-fixture.js";
import { Journal, type JournalDependencies } from "./journal.js";
import { createJournalRouter } from "./journal-router.js";

test("the journal's addresses read, save and open, and only on Harbor's own PC", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "harbor-journal-router-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  sampleJournal(directory);
  const settings = { remind: true, journal: true, tidy: true, nightAt: 1430, tidyProvider: "claude" as const };
  const journal = new Journal(directory, {
    settings: () => settings,
    recordedDays: () => [],
    tasks: () => [],
    projectName: (id: string) => (id === "shop" ? "새 쇼핑몰" : undefined),
    clock: () => new Date("2026-12-24T12:00:00").getTime(),
  } as unknown as JournalDependencies);
  let remote = false;
  const opened: string[] = [];
  const { router, files } = createJournalRouter(journal, {
    remote: () => remote,
    open: (target) => void opened.push(target),
    address: () => "http://127.0.0.1:1/journal",
  });
  const app = express();
  app.use(express.json({ limit: "20mb" }));
  app.use("/journal", router);
  app.use("/files", files);
  app.use((error: Error & { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) =>
    void res.status(error.status || 400).json({ error: error.message }),
  );
  const server = createServer(app).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((done) => (server.closeAllConnections(), server.close(done))));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const post = (path: string, body: unknown = {}) =>
    fetch(`${base}/journal${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  const index = await (await fetch(`${base}/journal`)).json();
  assert.deepEqual(index.weeks.map((week: { monday: string; line?: string }) => [week.monday, week.line]), [
    ["2026-12-21", "상품 검색을 0.14초로 줄였습니다"],
    ["2026-12-14", undefined],
    ["2026-12-07", undefined],
  ]);
  assert.deepEqual(index.projects, [
    { name: "번역 앱", projectId: "translate", date: "2026-12-23", summary: "새 모델을 쓰기로 했습니다", left: [] },
    { name: "새 쇼핑몰", projectId: "shop", date: "2026-12-22", summary: "검색은 끝났고, 주문 중복은 안내 문구만 남았습니다", left: ["안내 문구 정하기"] },
  ], "a renamed project has its new name");
  const place = await (await fetch(`${base}/journal/places?name=${encodeURIComponent("새 쇼핑몰")}`)).json();
  assert.deepEqual(place.days.map((day: { date: string }) => day.date), ["2026-12-22", "2026-12-16"]);
  assert.equal((await fetch(`${base}/journal/places`)).status, 400);
  const week = await (await fetch(`${base}/journal/weeks/2026-12-21`)).json();
  assert.deepEqual(week.days.map((day: { date: string }) => day.date), ["2026-12-23", "2026-12-22"]);
  assert.equal((await fetch(`${base}/journal/weeks/nonsense`)).status, 400);

  const picture = await fetch(`${base}/files/images/curve.png`);
  assert.equal(picture.headers.get("content-type"), "image/png");
  assert.ok(Buffer.from(await picture.arrayBuffer()).equals(samplePng(640, 360)));
  for (const name of ["none.png", "..%2Fstate.json", "..%5Cdays%5C2026-12-22.json", "curve.svg"])
    assert.equal((await fetch(`${base}/files/images/${name}`)).status, 404, name);

  const made = await (
    await post("/document", {
      monday: "2026-12-21",
      date: "2026-12-22",
      drawings: { "2026-12-22:time": `data:image/png;base64,${samplePng(1440, 100).toString("base64")}` },
    })
  ).json();
  assert.equal(made.name, "2026-12-22 일지.docx");
  const saved = await fetch(`${base}/files/documents/${made.id}`);
  assert.match(saved.headers.get("content-disposition")!, /attachment; .*filename\*=UTF-8''2026-12-22%20/);
  assert.equal(Buffer.from(await saved.arrayBuffer()).toString("latin1", 0, 2), "PK");
  assert.equal((await fetch(`${base}/files/documents/unknown`)).status, 404);

  assert.equal((await post("/open")).status, 200);
  // The address is Harbor's own, whatever is sent.
  assert.equal((await post("/browser", { page: "http://elsewhere.example" })).status, 200);
  assert.deepEqual(opened, [journal.readable(), "http://127.0.0.1:1/journal"]);
  assert.ok(existsSync(opened[0]), "the folder is there before the first page is written");
  // On another PC the page is there, but this PC opens nothing for it.
  remote = true;
  assert.equal((await post("/open")).status, 409);
  assert.equal((await post("/browser")).status, 409);
  assert.equal(opened.length, 2);

  // What cannot be written is told at once.
  assert.match((await (await post("/days/2027-01-01")).json()).error, /날짜를 확인하세요/);
  assert.match((await (await post("/weeks/2026-12-22")).json()).error, /날짜를 확인하세요/);
});

test("the page hears whether there is anything to write, however long the search takes", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "harbor-journal-router-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const midday = new Date("2026-12-24T12:00:00").getTime();
  let work = false,
    write = (_text: string) => {};
  const journal = new Journal(directory, {
    settings: () => ({ remind: true, journal: true, tidy: true, nightAt: 1430, tidyProvider: "claude" as const }),
    recordedDays: () => [],
    recorded: () => true,
    tasks: () => [],
    hostName: () => "이 컴퓨터",
    project: () => undefined,
    projectName: () => undefined,
    notes: () => [],
    conversations: async () => {
      // Longer than the page's own look at the journal.
      await new Promise((done) => setTimeout(done, 400));
      return { found: work ? [{ hostId: "local", provider: "claude", sessionId: "s1", title: "주문", cwd: "/work/shop" }] : [], missed: 0 };
    },
    read: async () => ({
      items: [
        { id: "m1", kind: "user", text: "고쳐줘", at: midday - 60_000 },
        { id: "m2", kind: "assistant", text: "고쳤습니다", at: midday - 30_000, phase: "final_answer", turnStatus: "completed" },
      ],
      nextCursor: null,
    }),
    picture: async () => undefined,
    exists: async () => "found",
    ask: () => new Promise<string>((done) => (write = done)),
    clock: () => midday,
  } as unknown as JournalDependencies);
  const app = express();
  app.use(express.json());
  app.use("/journal", createJournalRouter(journal).router);
  app.use((error: Error & { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) =>
    void res.status(error.status || 400).json({ error: error.message }),
  );
  const server = createServer(app).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((done) => (server.closeAllConnections(), server.close(done))));
  const ask = async () => {
    const answer = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/journal/days/2026-12-24`, { method: "POST" });
    return [answer.status, (await answer.json()).error];
  };
  assert.deepEqual(await ask(), [409, "이날은 기록된 일이 없습니다."]);
  assert.equal(journal.summary().writing, undefined);
  // It answers as soon as the AI has the material, not when the page is done.
  work = true;
  assert.deepEqual(await ask(), [200, undefined]);
  assert.equal(journal.summary().writing, "2026-12-24");
  assert.match((await ask())[1], /다른 일지를 쓰는 중입니다/);
  write(JSON.stringify({ headline: ["주문을 고쳤습니다"], projects: [{ key: "P1", summary: "고쳤습니다", works: [{ title: "주문", outcome: "done", result: "됩니다" }] }], decide: [] }));
  for (let n = 0; n < 100 && journal.summary().writing; n++) await new Promise((done) => setTimeout(done, 20));
  assert.equal(journal.index().weeks[0].days[0].written, true);
});
