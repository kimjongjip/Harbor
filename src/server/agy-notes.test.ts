import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createSocketServer } from "node:net";
import { join, resolve } from "node:path";
import test from "node:test";
import { agyNotesScript } from "./antigravity-approval.js";

const python =
  process.env.HARBOR_TEST_PYTHON ||
  (process.platform === "win32" ? undefined : "python3");

function fixture() {
  const parent = resolve(".cache/agy-notes-tests");
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, "run-"));
  const script = join(dir, "harbor-notes.py");
  writeFileSync(script, agyNotesScript);
  const hook = async (input: object, port: number) => {
    const child = spawn(python!, [script], {
      env: {
        ...process.env,
        HARBOR_HOOK_URL: `http://127.0.0.1:${port}/bridge/permission`,
        HARBOR_HOOK_TOKEN: "fixture",
      },
      windowsHide: true,
    });
    let out = "";
    child.stdout.on("data", (data) => (out += data));
    child.stdin.end(JSON.stringify(input));
    const [status] = await once(child, "close");
    assert.equal(status, 0);
    return JSON.parse(out);
  };
  return {
    hook,
    quiet: join(dir, "harbor-notes.quiet"),
    clean: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test(
  "the AgY notes hook sends no conversation text, passes Harbor's answer on, and changes nothing when Harbor is away",
  { skip: python ? false : "HARBOR_TEST_PYTHON is not set", timeout: 30000 },
  async () => {
    const seen: { url?: string; authorization?: string; body: Record<string, unknown> }[] = [];
    let reply = "{}";
    const server = createServer(async (req, res) => {
      let body = "";
      for await (const data of req) body += data;
      seen.push({ url: req.url, authorization: req.headers.authorization, body: JSON.parse(body) });
      res.end(reply);
    }).listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as { port: number };
    const f = fixture();
    const hook = (input: object) => f.hook(input, port);
    try {
      const steps = { injectSteps: [{ systemMessage: { systemMessage: "notes" } }] };
      reply = JSON.stringify(steps);
      assert.deepEqual(
        await hook({ hookEventName: "PreInvocation", conversationId: "c1", cwd: "/srv/demo", prompt: "PRIVATE" }),
        steps,
      );
      reply = JSON.stringify({ decision: "continue", reason: "save" });
      assert.deepEqual(
        await hook({ hookEventName: "Stop", conversationId: "c1", terminationReason: "NO_TOOL_CALL", lastMessage: "PRIVATE" }),
        { decision: "continue", reason: "save" },
      );
      assert.deepEqual(seen.map((s) => s.body), [
        { event: "PreInvocation", conversationId: "c1", cwd: "/srv/demo" },
        { event: "Stop", conversationId: "c1", continued: false, finished: true },
      ]);
      assert.ok(seen.every((s) => s.url === "/bridge/antigravity" && s.authorization === "Bearer fixture"));
      // Anything unexpected from the address, or no answer, changes nothing.
      for (const odd of ['{"decision":"continue","allow":true}', "[]", "not json", ""]) {
        reply = odd;
        assert.deepEqual(await hook({ hookEventName: "Stop", conversationId: "c1" }), {});
      }
      server.closeAllConnections();
      server.close();
      await once(server, "close");
      assert.deepEqual(await hook({ hookEventName: "PreInvocation", conversationId: "c1" }), {});
    } finally {
      f.clean();
      server.closeAllConnections();
      server.close();
    }
  },
);

test(
  "a server that never answers costs the AgY hook one short wait in two minutes",
  { skip: python ? false : "HARBOR_TEST_PYTHON is not set", timeout: 60000 },
  async () => {
    let calls = 0;
    const dead = createSocketServer((socket) => {
      calls++;
      socket.on("error", () => {});
    }).listen(0, "127.0.0.1");
    const missed: unknown[] = [];
    const alive = createServer(async (req, res) => {
      calls++;
      let body = "";
      for await (const data of req) body += data;
      missed.push(JSON.parse(body).missed);
      res.end('{"decision":"continue"}');
    }).listen(0, "127.0.0.1");
    await Promise.all([once(dead, "listening"), once(alive, "listening")]);
    const port = (server: typeof dead | typeof alive) => (server.address() as { port: number }).port;
    const f = fixture();
    const input = { hookEventName: "PreInvocation", conversationId: "c1" };
    try {
      const started = Date.now();
      assert.deepEqual(await f.hook(input, port(dead)), {});
      const waited = Date.now() - started;
      assert.ok(waited > 2500 && waited < 9000, `${waited} ms`);
      assert.ok(existsSync(f.quiet));
      assert.deepEqual(await f.hook(input, port(alive)), {});
      assert.equal(calls, 1, "it does not try again yet");
      const past = Date.now() / 1000 - 130;
      utimesSync(f.quiet, past, past);
      assert.deepEqual(await f.hook(input, port(alive)), { decision: "continue" });
      assert.ok(!existsSync(f.quiet));
      assert.equal(calls, 2);
      // What the first one asked for never came: Harbor has to know.
      await f.hook(input, port(alive));
      assert.deepEqual(missed, [true, undefined]);
    } finally {
      f.clean();
      dead.close();
      alive.closeAllConnections();
      alive.close();
    }
  },
);

test(
  "an answer that trickles in does not hold AgY longer than one that never comes",
  { skip: python ? false : "HARBOR_TEST_PYTHON is not set", timeout: 30000 },
  async () => {
    // Every byte is in time for a read, the whole answer would take 9 s.
    const answer = '{"decision":"continue"}';
    const slow = createServer((_req, res) => {
      res.writeHead(200, { "Content-Length": answer.length });
      let sent = 0;
      const drip = setInterval(() => {
        if (sent < 6) res.write(answer[sent++]);
        else res.end(answer.slice(sent));
      }, 1500);
      res.on("close", () => clearInterval(drip));
    }).listen(0, "127.0.0.1");
    await once(slow, "listening");
    const f = fixture();
    try {
      const started = Date.now();
      const { port } = slow.address() as { port: number };
      assert.deepEqual(await f.hook({ hookEventName: "PreInvocation", conversationId: "c1" }, port), {});
      const waited = Date.now() - started;
      assert.ok(waited < 7000, `${waited} ms`);
      assert.ok(existsSync(f.quiet));
    } finally {
      f.clean();
      slow.closeAllConnections();
      slow.close();
    }
  },
);
