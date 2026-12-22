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
    projectName: (id: string) => (id === "shop" ? "새 쇼핑몰" : undefined),
    clock: () => new Date("2026-12-24T12:00:00").getTime(),
  } as unknown as JournalDependencies);
  let remote = false;
  const opened: string[] = [];
  const { router, files } = createJournalRouter(journal, {
    remote: () => remote,
    open: (target) => void opened.push(target),
    address: (page) => `http://127.0.0.1:1/${page}`,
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
  assert.deepEqual(index.weeks.map((week: { monday: string; written: boolean }) => [week.monday, week.written]), [
    ["2026-12-21", true],
    ["2026-12-14", false],
    ["2026-12-07", false],
  ]);
  assert.deepEqual(index.projects, [
    { name: "번역 앱", projectId: "translate" },
    { name: "새 쇼핑몰", projectId: "shop" },
  ], "a renamed project has its new name");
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
  assert.equal((await post("/browser", { page: "today" })).status, 200);
  assert.deepEqual(opened, [journal.readable(), "http://127.0.0.1:1/today"]);
  assert.ok(existsSync(opened[0]), "the folder is there before the first page is written");
  assert.equal((await post("/browser", { page: "http://elsewhere.example" })).status, 400);
  // On another PC the page is there, but this PC opens nothing for it.
  remote = true;
  assert.equal((await post("/open")).status, 409);
  assert.equal((await post("/browser", { page: "journal" })).status, 409);
  assert.equal(opened.length, 2);

  // What cannot be written is told at once.
  assert.match((await (await post("/days/2027-01-01")).json()).error, /날짜를 확인하세요/);
  assert.match((await (await post("/weeks/2026-12-22")).json()).error, /날짜를 확인하세요/);
});
