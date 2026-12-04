import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import { build } from "esbuild";
import { _electron } from "playwright";
import { WebSocketServer, type WebSocket } from "ws";

test(
  "the Harbor panel's shell view opens a shell on the same server, types only into it and survives switching views",
  { skip: process.platform !== "win32", timeout: 120000 },
  async () => {
    const root = resolve(".cache/terminal-side-shell-browser-tests");
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(join(root, "run-"));
    const parent = "11111111-2222-4333-8444-555555555555";
    await build({
      stdin: {
        contents: `import React from'react';import{createRoot}from'react-dom/client';import{TerminalUsageBar}from'./src/client/TerminalUsageBar';import'./src/client/terminal-layout.css';
function App(){return <main className="terminal-instance terminal-with-footer active" style={{height:'100vh'}}><div className="terminal-surface"><div className="terminal-mount" style={{position:'relative',padding:16}}><textarea aria-label="AI 입력" defaultValue="AI에게 보낼 초안" style={{width:'100%',height:90,boxSizing:'border-box'}}/></div><TerminalUsageBar terminalId="${parent}" cwd="/srv/project" hostId="fixture" provider="codex" sessionId="fixture-session" active={true} working={false}/></div><div className="terminal-footer">연결됨</div></main>}
createRoot(document.getElementById('root')).render(<App/>);`,
        resolveDir: process.cwd(),
        sourcefile: "side-shell-fixture.tsx",
        loader: "tsx",
      },
      bundle: true,
      outfile: join(directory, "fixture.js"),
      format: "esm",
      logLevel: "silent",
      loader: { ".ttf": "file", ".woff": "file", ".woff2": "file" },
    });
    let shell: { id: string; exited: boolean } | null = null;
    let created = 0;
    const opened: unknown[] = [],
      closed: number[] = [];
    const messages: { type: string; id?: string; data?: string; terminals?: string[] }[] = [];
    const sockets = new Set<WebSocket>();
    const app = express();
    app.use(express.json());
    app.get(`/api/terminals/${parent}/shell`, (_req, res) => res.json({ shell }));
    app.post(`/api/terminals/${parent}/shell`, (req, res) => {
      opened.push(req.body);
      if (!shell || shell.exited)
        shell = {
          id: `33333333-2222-4333-8444-${String(++created).padStart(12, "0")}`,
          exited: false,
        };
      res.json({
        shell: { ...shell, hostId: "fixture", cwd: "/srv/project", title: "셸", program: "shell" },
      });
    });
    app.delete(`/api/terminals/${parent}/shell`, (_req, res) => {
      closed.push(Date.now());
      shell = null;
      res.json({ ok: true });
    });
    app.use("/api", (_req, res) => res.json({}));
    app.use(express.static(directory));
    app.get("/", (_req, res) =>
      res
        .type("html")
        .send(
          '<!doctype html><html><head><link rel="stylesheet" href="/fixture.css"><style>:root{--border:#dce1e9;--muted:#667184;--text:#273247;--panel:#f4f6f9;--bg:#ffffff;--ui-font-size:14px}body{margin:0;font-family:Arial,sans-serif;background:white;color:var(--text)}</style></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>',
        ),
    );
    const server = createServer(app);
    const wss = new WebSocketServer({ server, path: "/ws" });
    const write = (id: string, data: string) => {
      for (const socket of sockets)
        socket.send(JSON.stringify({ type: "terminal-data", id, data }));
    };
    wss.on("connection", (socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
      socket.on("message", (raw) => {
        const message = JSON.parse(raw.toString());
        messages.push(message);
        if (message.type === "subscribe")
          for (const id of message.terminals)
            socket.send(
              JSON.stringify({
                type: "terminal-data",
                id,
                data: "user@fixture:/srv/project$ ",
                replay: { cols: 80, rows: 24, resizes: [] },
              }),
            );
        if (message.type === "terminal-input") write(message.id, message.data);
      });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const main = join(directory, "electron.cjs");
    await writeFile(
      main,
      `const{app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, "profile"))});app.commandLine.appendSwitch('disable-gpu');app.whenReady().then(()=>new BrowserWindow({show:false,width:1200,height:800,webPreferences:{backgroundThrottling:false,contextIsolation:true,sandbox:true}}).loadURL('http://127.0.0.1:${(server.address() as { port: number }).port}/'));app.on('window-all-closed',()=>app.quit());`,
    );
    let desktop: Awaited<ReturnType<typeof _electron.launch>> | undefined;
    try {
      const env = Object.fromEntries(
        Object.entries(process.env).filter(
          (v): v is [string, string] => v[1] !== undefined,
        ),
      );
      delete env.ELECTRON_RUN_AS_NODE;
      desktop = await _electron.launch({ args: [main], env });
      const page = await desktop.firstWindow(),
        errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const panelWidth = () =>
        page.evaluate(() => document.querySelector(".terminal-usage")!.getBoundingClientRect().width);
      const shellText = () =>
        page.evaluate(() => document.querySelector(".terminal-side-shell-mount .xterm-rows")?.textContent || "");
      const subscribes = () => messages.filter((m) => m.type === "subscribe").length;

      // The status view comes first; nothing is opened until asked.
      await page.getByRole("tab", { name: "상태" }).waitFor();
      assert.equal(await page.getByRole("tab", { name: "상태" }).getAttribute("aria-selected"), "true");
      const statusWidth = await panelWidth();
      await page.getByRole("tab", { name: "셸" }).click();
      await page.getByRole("button", { name: "셸 열기" }).waitFor();
      assert.match(await page.locator(".terminal-side-shell-start").innerText(), /\/srv\/project/);
      assert.equal(opened.length, 0, "choosing the view opens no shell");
      assert.equal(subscribes(), 0);
      // The shell view keeps its own, wider width.
      assert.ok((await panelWidth()) > statusWidth + 100, "the shell view is wider");

      await page.getByRole("button", { name: "셸 열기" }).click();
      await page.waitForFunction(() =>
        document.querySelector(".terminal-side-shell-mount .xterm-rows")?.textContent?.includes("user@fixture"),
      );
      assert.deepEqual(Object.keys(opened[0] as object), ["colors"]);
      const id = shell!.id;
      assert.deepEqual(
        messages.find((m) => m.type === "subscribe")?.terminals,
        [id],
        "the view subscribes to the shell only",
      );
      // The keyboard is the shell's after opening it.
      await page.waitForFunction(() =>
        !!document.activeElement?.closest(".terminal-side-shell-mount"),
      );
      await page.keyboard.type("git status");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Control+c");
      await page.waitForFunction(() =>
        document.querySelector(".terminal-side-shell-mount .xterm-rows")?.textContent?.includes("git status"),
      );
      const typed = messages.filter((m) => m.type === "terminal-input");
      assert.ok(typed.every((m) => m.id === id), "input goes to the shell only");
      assert.equal(typed.map((m) => m.data).join(""), "git status\r\x03");
      assert.equal(await page.getByLabel("AI 입력").inputValue(), "AI에게 보낼 초안");
      assert.ok(messages.some((m) => m.type === "terminal-resize" && m.id === id));

      // Switching views or collapsing keeps the same screen and connection.
      const before = subscribes();
      await page.getByRole("tab", { name: "상태" }).click();
      assert.equal(await page.locator(".terminal-side-shell").isVisible(), false);
      assert.ok(Math.abs((await panelWidth()) - statusWidth) < 2, "the status width returns");
      await page.getByRole("button", { name: "상태 패널 접기" }).click();
      await page.getByRole("button", { name: "상태 패널 펼치기" }).click();
      await page.getByRole("tab", { name: "셸" }).click();
      assert.match(await shellText(), /git status/);
      assert.equal(subscribes(), before, "no reconnect for switching");
      assert.equal(opened.length, 1);

      // `exit` in the shell: offer a new one.
      for (const socket of sockets)
        socket.send(JSON.stringify({ type: "terminal-exit", id, exitCode: 0 }));
      shell!.exited = true;
      await page.getByRole("button", { name: "새 셸 열기" }).click();
      await page.waitForFunction(
        (old) => document.querySelector(".terminal-side-shell-bar") && !document.body.innerText.includes("셸이 종료됐습니다") && old,
        id,
      );
      assert.notEqual(shell!.id, id);
      await page.waitForFunction(() => document.querySelector(".terminal-side-shell-mount .xterm-rows")?.textContent?.includes("user@fixture"));
      assert.deepEqual(messages.filter((m) => m.type === "subscribe").at(-1)?.terminals, [shell!.id]);

      // Harbor restarted: the shell is gone, and the view says so.
      shell = null;
      for (const socket of sockets) socket.close();
      await page.getByText("셸 연결이 끝났습니다.").waitFor({ timeout: 15000 });
      await page.getByRole("button", { name: "새 셸 열기" }).waitFor();

      // Closing ends it on the server and returns to the start card.
      await page.getByRole("button", { name: "새 셸 열기" }).click();
      await page.getByRole("button", { name: "셸 닫기" }).click();
      await page.getByRole("button", { name: "셸 열기" }).waitFor();
      assert.equal(closed.length, 1);
      assert.deepEqual(errors, []);
    } finally {
      await desktop?.close().catch(() => {});
      for (const socket of sockets) socket.terminate();
      wss.close();
      server.close();
    }
  },
);
