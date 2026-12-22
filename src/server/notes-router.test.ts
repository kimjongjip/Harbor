import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import express from "express";
import type { Notes } from "./notes.js";
import { createNotesRouter } from "./notes-router.js";

test("the notes page reaches the folder, the answer, problems and refused lines", async (t) => {
  const calls: unknown[][] = [];
  let answered = false;
  const notes = {
    place: async (id: string) => {
      calls.push(["place", id]);
      return { hostId: "gpu", path: "/srv/demo" };
    },
    answer: async (...input: unknown[]) => {
      await new Promise((done) => setTimeout(done, 20));
      if (input[0] === "gone")
        throw Object.assign(new Error("닫힌 터미널"), { status: 404 });
      answered = true;
      calls.push(["answer", ...input]);
    },
    summary: () => ({ answered }),
    dismissProblem: (id: string) => void calls.push(["dismissProblem", id]),
    dismissAll: () => void calls.push(["dismissAll"]),
    dismiss: (id: string) => void calls.push(["dismiss", id]),
    store: { remove: (id: string) => void calls.push(["remove", id]) },
  } as unknown as Notes;
  const app = express();
  app.use(
    "/notes",
    express.json(),
    createNotesRouter(notes, { run: async () => ({}) as never }, () => undefined),
  );
  app.use(((error, _req, res, _next) => {
    res.status(error.status || 400).json({ error: error.message });
  }) as express.ErrorRequestHandler);
  const server = createServer(app).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const { port } = server.address() as { port: number };
  const request = async (method: string, path: string, body?: object) => {
    const response = await fetch(`http://127.0.0.1:${port}/notes${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return [response.status, await response.json()];
  };
  assert.deepEqual(await request("GET", "/terminals/t1"), [
    200,
    { hostId: "gpu", path: "/srv/demo" },
  ]);
  assert.deepEqual(
    await request("POST", "/terminals/t1", { action: "ignore" }),
    [200, { answered: true }],
    "the answer is stored before the new state is sent",
  );
  assert.deepEqual(await request("POST", "/terminals/gone", { action: "ignore" }), [
    404,
    { error: "닫힌 터미널" },
  ]);
  for (const path of ["/problems/state", "/rejected", "/rejected/r1", "/p1"])
    assert.deepEqual(await request("DELETE", path), [200, { ok: true }]);
  assert.deepEqual(calls, [
    ["place", "t1"],
    ["answer", "t1", { action: "ignore" }],
    ["dismissProblem", "state"],
    ["dismissAll"],
    ["dismiss", "r1"],
    ["remove", "p1"],
  ]);
});
