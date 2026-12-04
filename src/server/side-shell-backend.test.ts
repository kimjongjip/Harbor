import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, resolve, relative } from "node:path";
import { WebSocket } from "ws";

async function port() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const value = (server.address() as { port: number }).port;
  await new Promise<void>((r) => server.close(() => r()));
  return value;
}

test(
  "built backend runs a side shell beside a terminal, unlisted, typed into over the websocket and closed with it",
  { timeout: 90000 },
  async () => {
    const parent = resolve(".cache/side-shell-backend-tests");
    await mkdir(parent, { recursive: true });
    const directory = await mkdtemp(join(parent, "run-")),
      localPort = await port(),
      local = `http://127.0.0.1:${localPort}`;
    const child = spawn(process.execPath, [resolve("dist/server.mjs")], {
      env: {
        ...process.env,
        HARBOR_DATA_DIR: directory,
        HARBOR_PORT: String(localPort),
        HARBOR_AUTO_CONNECT: "0",
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let log = "";
    child.stdout.on("data", (b) => (log += b));
    child.stderr.on("data", (b) => (log += b));
    let ws: WebSocket | undefined;
    try {
      let bootstrap: any;
      for (let n = 0; n < 150; n++) {
        if (child.exitCode !== null)
          throw new Error(`Fixture backend exited: ${log}`);
        try {
          bootstrap = await (await fetch(local + "/api/bootstrap")).json();
          break;
        } catch {
          await new Promise((r) => setTimeout(r, 50));
        }
      }
      assert.ok(bootstrap?.token, log);
      const call = async (path: string, body?: unknown, method = "POST") => {
        const response = await fetch(local + "/api" + path, {
          method,
          headers: {
            "Content-Type": "application/json",
            "X-Harbor-Token": bootstrap.token,
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        return { status: response.status, data: await response.json() };
      };
      const terminal = (await call("/terminals", { hostId: "local" })).data;
      assert.ok(terminal.id, JSON.stringify(terminal));

      assert.deepEqual((await call(`/terminals/${terminal.id}/shell`, undefined, "GET")).data, {
        shell: null,
      });
      const opened = await call(`/terminals/${terminal.id}/shell`, {
        colors: { foreground: "#111111", background: "#ffffff" },
      });
      assert.equal(opened.status, 200, JSON.stringify(opened.data));
      const shell = opened.data.shell;
      assert.notEqual(shell.id, terminal.id);
      assert.equal(shell.program, "shell");
      assert.equal(shell.cwd, terminal.cwd, "starts in the terminal's folder");
      // A second view gets the same shell.
      assert.equal((await call(`/terminals/${terminal.id}/shell`, {})).data.shell.id, shell.id);
      // It is not one of the workspace's terminals.
      const state = (await (await fetch(local + "/api/bootstrap")).json()).state;
      assert.deepEqual(
        state.terminals.map((t: { id: string }) => t.id),
        [terminal.id],
      );

      ws = new WebSocket(`ws://127.0.0.1:${localPort}/ws?token=${bootstrap.token}`, {
        headers: { origin: local },
      });
      await once(ws, "open");
      let output = "",
        parentOutput = "",
        replayed = false;
      ws.on("message", (raw) => {
        const event = JSON.parse(String(raw));
        if (event.type !== "terminal-data") return;
        if (event.id === shell.id) {
          if (event.replay) replayed = true;
          output += event.data;
        }
        if (event.id === terminal.id) parentOutput += event.data;
      });
      ws.send(
        JSON.stringify({
          type: "subscribe",
          sessions: [],
          terminals: [shell.id, terminal.id],
          state: false,
        }),
      );
      const until = async (check: () => boolean, what: string) => {
        for (let n = 0; n < 300 && !check(); n++)
          await new Promise((r) => setTimeout(r, 100));
        assert.ok(check(), `${what}\n${output.slice(-2000)}\n${log.slice(-2000)}`);
      };
      await until(() => replayed, "the shell's screen is replayed");
      ws.send(JSON.stringify({ type: "terminal-resize", id: shell.id, cols: 90, rows: 20 }));
      // Wait for a prompt before typing, then print a word the input lacks.
      await until(() => /[>$#] ?$/m.test(output.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").trimEnd() + " "), "prompt");
      const command =
        process.platform === "win32"
          ? "Write-Output ('SIDE' + '_SHELL_OK')\r"
          : "echo SIDE''_SHELL_OK\r";
      ws.send(JSON.stringify({ type: "terminal-input", id: shell.id, data: command }));
      await until(() => output.includes("SIDE_SHELL_OK"), "the shell runs the command");
      assert.ok(!parentOutput.includes("SIDE"), "the terminal beside it gets nothing");

      // Closing the terminal closes its shell.
      assert.equal((await call(`/terminals/${terminal.id}/close`, {})).status, 200);
      for (let n = 0; n < 50; n++) {
        const current = await call(`/terminals/${terminal.id}/shell`, undefined, "GET");
        if (current.data.shell === null) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      assert.deepEqual((await call(`/terminals/${terminal.id}/shell`, undefined, "GET")).data, {
        shell: null,
      });
      const refused = await call(`/terminals/${terminal.id}/shell`, {});
      assert.equal(refused.status, 409);
    } finally {
      ws?.terminate();
      if (child.exitCode === null) {
        const exited = once(child, "exit");
        child.kill();
        await exited;
      }
      const path = relative(parent, directory);
      if (!path || path.startsWith("..")) throw new Error("Unsafe fixture path");
      await rm(directory, { recursive: true, force: true }).catch(() => {});
    }
  },
);
