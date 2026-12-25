import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { resolve, join, sep } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import express from "express";
import { WebSocketServer } from "ws";
import { build } from "esbuild";
import { _electron } from "playwright";
import { TerminalControl } from "../server/terminal-control";
import { TerminalScreen } from "../server/terminal-screen";

test(
  "an unbound shared Codex terminal recovers Markdown without changing PTY input or connection",
  { skip: process.platform !== "win32", timeout: 90000 },
  async () => {
    const root = resolve(".cache/terminal-history-session-browser-tests");
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(join(root, "run-"));
    const id = "synthetic-shared-terminal",
      session = "11111111-2222-4333-8444-555555555555";
    const control = new TerminalControl(() => undefined),
      screen = new TerminalScreen();
    // Codex names threads after their first message, so a second conversation
    // shares the title: a fresh fork ends in the same answer, another opened
    // with the same message ends elsewhere.
    const fork = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    let title = "Ambiguous shared conversation",
      ambiguous = true,
      sibling: "same" | "other" = "same",
      hold = false;
    let release: () => void = () => {},
      socketsOpened = 0,
      claims = 0,
      dimensions = { cols: 120, rows: 35 };
    const requests: { method: string; path: string }[] = [],
      received: string[] = [],
      sizes: unknown[] = [];
    const ending =
      "This completed response has a distinctive ending that must match the actual native terminal before its saved conversation can be displayed safely. The native input stays in the same place and keeps the current unsent draft while the saved Markdown answer appears in the reader above it.";
    // A long turn: the last answer has scrolled away, and the saved history
    // reports the still running turn as interrupted.
    const runningItems = [
      { id: "q0", kind: "user", text: "Start the long check", turnId: "zero" },
      {
        id: "a0",
        kind: "assistant",
        text: "An earlier answer that a long running turn has pushed off the screen, so it cannot identify this conversation.",
        turnId: "zero",
        phase: "final_answer",
        turnStatus: "completed",
      },
      { id: "q", kind: "user", text: "Show the shared conversation", turnId: "one", turnStatus: "interrupted" },
      { id: "c", kind: "assistant", text: "Checking the shared state.", turnId: "one", phase: "commentary", turnStatus: "interrupted" },
    ];
    const markdown = `## Rendered shared answer\n\n| Item | State |\n| --- | --- |\n| Reader | Ready |\n\n${ending}`;
    let shell = false,
      working = false;
    // Codex 0.17x footers: an empty composer shows the shortcuts hint; a draft
    // hides it; a draft while a task runs shows the queue hint instead of the
    // status line; a conversation without a name has no title.
    let footer: "empty" | "draft" | "queued" | "untitled" = "empty";
    const bottom = () => {
      const status = `  GPT-6-Astra xhigh · ~ · ${footer === "untitled" ? "" : `${title.slice(0, 18)}… · `}Main [default]`;
      if (footer === "draft")
        return [status, `${" ".repeat(Math.max(2, dimensions.cols - 30))}⚠ 1 warning · f2 to view`];
      if (footer === "queued")
        return ["", "  tab to queue message    ⚠ 1 warning · f2 to view"];
      return [status, "  ← for agents · ? for shortcuts    Goal paused (/goal resume) · ⚠ 1 warning · f2 to view"];
    };
    const output = () => shell ? "\x1b[?1049l\x1b[2J\x1b[Huser@fixture:~$ " :
      `\x1b[?1049h\x1b[?2004h\x1b[2J\x1b[H${working ? "• Ran check --long\r\n  └ step 1 of the long check finished\r\n  └ step 2 of the long check is running now" : footer === "untitled" ? "  >_ OpenAI Codex" : `Rendered shared answer\r\nItem State\r\nReader Ready\r\n${ending}`}\x1b[${dimensions.rows - 6};1H${working ? "• Working (1m 51s • esc to interrupt)" : "  Worked for 1m 2s"}\x1b[${dimensions.rows - 3};1H› UNSENT DRAFT\x1b[${dimensions.rows - 1};1H${bottom()[0]}\x1b[${dimensions.rows};1H${bottom()[1]}\x1b[${dimensions.rows - 3};15H`;
    screen.resize(dimensions.cols, dimensions.rows);
    screen.append(output());
    await build({
      stdin: {
        contents: `
import React,{useState}from'react';import{createRoot}from'react-dom/client';import{Terminal}from'@xterm/xterm';import TerminalPane from'./src/client/TerminalPane';
import'./src/client/styles.css';import'./src/client/themes.css';import'./src/client/terminal-layout.css';import'./src/client/workspace.css';
Object.defineProperty(document,'visibilityState',{configurable:true,get:()=> 'visible'});
window.mounts=0;window.renders=0;const open=Terminal.prototype.open;Terminal.prototype.open=function(...args){window.term=this;window.mounts++;return open.apply(this,args);};
function Fixture(){const[kind,setKind]=useState('codex'),[screenAgent,setScreenAgent]=useState(undefined),[active,setActive]=useState(true);window.setKind=setKind;window.setScreenAgent=setScreenAgent;window.setActive=setActive;return <div style={{height:'100vh',display:'flex',flexDirection:'column'}}><TerminalPane info={{id:'${id}',hostId:'fixture',title:'Shared Codex',cwd:'/fixture',exited:false,program:'shell',agentKind:kind,screenAgent,agentConnected:!!kind,agentState:'idle',connectionState:'connected',integration:'ready',peerDelivery:'poll'}} active={active}/></div>;}
createRoot(document.getElementById('root')).render(<Fixture/>);`,
        resolveDir: process.cwd(),
        sourcefile: "shared-session-fixture.tsx",
        loader: "tsx",
      },
      bundle: true,
      outfile: join(directory, "fixture.js"),
      format: "esm",
      external: ["/fonts/*"],
      loader: { ".woff": "file", ".woff2": "file", ".ttf": "file" },
      logLevel: "silent",
      plugins: [
        {
          name: "count-transcript-renders",
          setup(builder) {
            builder.onLoad(
              { filter: /[/\\]TranscriptItems\.tsx$/ },
              async ({ path }) => {
                const source = await readFile(path, "utf8"),
                  entry = "}: TranscriptItemsProps) {";
                assert.ok(source.includes(entry));
                return {
                  contents: source.replace(
                    entry,
                    entry + "\n(window as any).renders++;",
                  ),
                  loader: "tsx",
                };
              },
            );
          },
        },
      ],
    });
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      if (req.path.startsWith("/api/"))
        requests.push({ method: req.method, path: req.path });
      next();
    });
    app.get(`/api/terminals/${id}/rich`, (_req, res) =>
      res.json({ blocks: [] }),
    );
    app.get(`/api/terminals/${id}/control`, (_req, res) =>
      res.json({ control: control.view(id) }),
    );
    app.post(`/api/terminals/${id}/control`, (_req, res) => {
      claims++;
      res.json(
        control.change(id, "local", "Host PC", {
          clientId: "local",
          action: "claim",
          takeover: true,
        }),
      );
    });
    const thread = () => ({
      id: session,
      hostId: "fixture",
      title,
      provider: "codex",
      cwd: "/fixture",
      source: "cli",
      active: false,
    });
    app.get("/api/hosts/fixture/history", (_req, res) =>
      res.json({
        data: ambiguous
          ? [
              thread(),
              { ...thread(), id: fork },
            ]
          : [thread()],
        nextCursor: null,
      }),
    );
    app.get(`/api/hosts/fixture/history/${fork}`, (_req, res) =>
      res.json({
        thread: { ...thread(), id: fork },
        items: [
          { id: "q", kind: "user", text: "Show the shared conversation", turnId: "one" },
          {
            id: "a",
            kind: "assistant",
            text:
              sibling === "same"
                ? markdown
                : "Another conversation opened with the same message and finished with a long, different answer that is not on this screen.",
            turnId: "one",
            phase: "final_answer",
            turnStatus: "completed",
          },
        ],
        nextCursor: null,
      }),
    );
    app.get(`/api/hosts/fixture/history/${session}`, (_req, res) => {
      const payload = {
        thread: thread(),
        items: working ? runningItems : [
          {
            id: "q",
            kind: "user",
            text: "Show the shared conversation",
            turnId: "one",
          },
          {
            id: "a",
            kind: "assistant",
            text: markdown,
            turnId: "one",
            phase: "final_answer",
            turnStatus: "completed",
          },
        ],
        nextCursor: null,
      };
      if (hold) {
        hold = false;
        release = () => res.json(payload);
      } else res.json(payload);
    });
    app.use("/fonts", express.static(resolve("public/fonts")));
    app.use(express.static(directory));
    app.get("/", (_req, res) =>
      res
        .type("html")
        .send(
          '<!doctype html><html><head><link rel="stylesheet" href="/fixture.css"></head><body style="margin:0"><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>',
        ),
    );
    const server = createServer(app),
      sockets = new WebSocketServer({ server, path: "/ws" });
    const repaint = () => {
      const data = output();
      screen.append(data);
      for (const socket of sockets.clients)
        socket.send(JSON.stringify({ type: "terminal-data", id, data }));
    };
    sockets.on("connection", (socket) => {
      socketsOpened++;
      socket.on("message", async (raw) => {
        const message = JSON.parse(String(raw));
        if (message.type === "subscribe")
          socket.send(
            JSON.stringify({
              type: "terminal-data",
              id,
              ...(await screen.snapshot()),
            }),
          );
        else if (message.type === "terminal-input") received.push(message.data);
        else if (message.type === "terminal-resize") {
          dimensions = { cols: message.cols, rows: message.rows };
          sizes.push(dimensions);
          screen.resize(dimensions.cols, dimensions.rows);
          repaint();
        }
      });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const main = join(directory, "electron.cjs");
    await writeFile(
      main,
      `const{app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, "profile"))});app.commandLine.appendSwitch('disable-gpu');app.whenReady().then(()=>{new BrowserWindow({show:false,width:1400,height:950,webPreferences:{backgroundThrottling:false,contextIsolation:true,sandbox:true}}).loadURL('http://127.0.0.1:${(server.address() as { port: number }).port}/');});app.on('window-all-closed',()=>app.quit());`,
    );
    let desktop: Awaited<ReturnType<typeof _electron.launch>> | undefined;
    try {
      const env = Object.fromEntries(
        Object.entries(process.env).filter(
          (entry): entry is [string, string] => entry[1] !== undefined,
        ),
      );
      delete env.ELECTRON_RUN_AS_NODE;
      desktop = await _electron.launch({ args: [main], env });
      const page = await desktop.firstWindow(),
        errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.waitForFunction(() => !!(window as any).term);
      assert.ok(await page.evaluate(() => {
        const mount = document.querySelector('.terminal-mount')!.getBoundingClientRect(), panel = document.querySelector('.terminal-usage')!.getBoundingClientRect();
        return mount.right <= panel.left + 1 && Math.abs(mount.top - panel.top) < 16 && panel.bottom > mount.top + mount.height / 2;
      }), "real TerminalPane reserves a right column for the Harbor panel");
      for (
        let i = 0;
        i < 40 &&
        !requests.some((r) => r.path === "/api/hosts/fixture/history");
        i++
      )
        await page.waitForTimeout(100);
      assert.ok(requests.some((r) => r.path === "/api/hosts/fixture/history"));
      for (let i = 0; i < 40 && !requests.some((r) => r.path.endsWith(fork)); i++)
        await page.waitForTimeout(100);
      assert.ok(
        requests.some((r) => r.path.endsWith(session)) &&
          requests.some((r) => r.path.endsWith(fork)),
        "each same-named conversation is checked against the screen",
      );
      await page.waitForTimeout(200);
      assert.equal(
        await page.locator(".terminal-conversation").count(),
        0,
        "a fork ending in the same answer preserves the original CLI",
      );
      await page.getByText("대화 기록 미연결 · 원문 표시", { exact: true }).waitFor();
      await page.getByRole("button", { name: "터미널 원문", exact: true }).click();
      // Raw view replaces reservation markers with each reply's own text.
      assert.equal(await page.locator(".terminal-rich-layer").getAttribute("data-terminal-source"), "true");
      await page.getByRole("button", { name: "기본 표시로", exact: true }).click();
      assert.equal(await page.locator(".terminal-rich-layer").getAttribute("data-terminal-source"), null);
      // Same name, but only this conversation's answer is on the screen. A
      // long turn hides it first: Codex still works under a new title.
      sibling = "other";
      working = true;
      title = "Recovered shared conversation";
      const runningReads = requests.length;
      repaint();
      const detailsRead = () =>
        requests
          .slice(runningReads)
          .filter((r) => r.path.endsWith(session) || r.path.endsWith(fork)).length;
      for (let i = 0; i < 40 && detailsRead() < 2; i++)
        await page.waitForTimeout(100);
      assert.equal(detailsRead(), 2, "both same-named conversations were checked");
      await page.waitForTimeout(300);
      assert.equal(
        await page.locator(".terminal-conversation").count(),
        0,
        "a running turn without the last answer on screen keeps the CLI",
      );
      // The user starts typing while Codex works: the queue hint replaces the
      // status line, so there is no title to read.
      footer = "queued";
      repaint();
      await page.waitForTimeout(300);
      // The turn ends with the draft still in the composer, which hides the
      // shortcuts hint: the status line alone gives the title. Look again at
      // once, not at the next backed-off retry.
      footer = "draft";
      working = false;
      const ended = Date.now();
      repaint();
      await page
        .locator(".terminal-conversation h2")
        .getByText("Rendered shared answer", { exact: true })
        .waitFor({ timeout: 8000 });
      assert.ok(Date.now() - ended < 8000);
      assert.equal(
        await page.locator(".terminal-conversation table").count(),
        1,
      );
      assert.match(
        await page.locator(".terminal-native-flow").last().innerText(),
        /UNSENT DRAFT/,
      );
      await page.waitForTimeout(400);
      const resizeHandle = page.getByRole("separator", { name: "Harbor 패널 너비 조절" });
      const resizeBox = (await resizeHandle.boundingBox())!;
      const terminalBeforeResize = await page.evaluateHandle(() => document.querySelector(".xterm-helper-textarea"));
      const socketsBeforeResize = socketsOpened;
      await page.mouse.move(resizeBox.x + 3, resizeBox.y + 40);
      await page.mouse.down();
      await page.mouse.move(resizeBox.x - 77, resizeBox.y + 40, { steps: 8 });
      await page.mouse.up();
      await page.waitForTimeout(300);
      assert.equal(await page.evaluate(old => old === document.querySelector(".xterm-helper-textarea"), terminalBeforeResize), true);
      assert.equal(socketsOpened, socketsBeforeResize, "resizing reflows the existing terminal without reconnecting");
      assert.equal(await page.evaluate(() => (window as any).mounts), 1);
      await terminalBeforeResize.dispose();
      const baseline = {
        sizes: sizes.length,
        sockets: socketsOpened,
        claims,
        reads: requests.filter((r) => r.path === "/api/hosts/fixture/history")
          .length,
        renders: await page.evaluate(() => (window as any).renders),
      };
      await page.screenshot({
        path: join(root, "recovered-shared-session.png"),
      });
      await page.evaluate(() => (window as any).term.focus());
      await page.keyboard.type("abc");
      for (let i = 0; i < 8; i++) {
        repaint();
        await page.waitForTimeout(40);
      }
      await page.waitForTimeout(550);
      assert.equal(received.join(""), "abc");
      assert.equal(await page.evaluate(() => (window as any).mounts), 1);
      assert.equal(socketsOpened, baseline.sockets);
      assert.equal(sizes.length, baseline.sizes);
      assert.equal(claims, baseline.claims);
      assert.equal(
        requests.filter((r) => r.path === "/api/hosts/fixture/history").length,
        baseline.reads,
        "typing/output never starts repeated history searches",
      );
      assert.equal(
        await page.evaluate(() => (window as any).renders),
        baseline.renders,
      );
      // Typing a draft (and typing while Codex works) changes only the footer.
      // It is still the verified conversation: keep the rendered view.
      for (const state of ["draft", "queued"] as const) {
        footer = state;
        repaint();
        await page.waitForTimeout(400);
        assert.equal(await page.locator(".terminal-conversation table").count(), 1,
          `${state}: typing keeps the rendered conversation`);
      }
      await page.evaluate(() => {
        (window as any).savedReader = document.querySelector(".terminal-conversation");
        (window as any).savedTable = document.querySelector(".terminal-conversation table");
      });
      for (let i = 0; i < 3; i++) {
        await page.evaluate(() => (window as any).setActive(false));
        await page.waitForTimeout(300);
        assert.equal(await page.locator(".terminal-conversation table").count(), 1,
          "hiding a terminal retains its verified reader and saved Markdown");
        hold = true;
        await page.evaluate(() => (window as any).setActive(true));
        await page.waitForTimeout(500);
        assert.equal(await page.evaluate(() =>
          document.querySelector(".terminal-conversation") === (window as any).savedReader &&
          document.querySelector(".terminal-conversation table") === (window as any).savedTable), true,
          "the rendered conversation returns immediately while history refresh is held");
        release();
        await page.waitForTimeout(150);
      }
      assert.equal(requests.filter(r => r.path === "/api/hosts/fixture/history").length, baseline.reads,
        "switching tabs never repeats the title search for a verified session");
      assert.equal(socketsOpened, baseline.sockets);
      assert.equal(await page.evaluate(() => (window as any).mounts), 1);
      assert.equal(sizes.length, baseline.sizes);
      // A new conversation without a name yet is not the verified one, and
      // its fresh screen has nothing to find another conversation by.
      footer = "untitled";
      const untitledReads = requests.length;
      repaint();
      await page.locator(".terminal-conversation").waitFor({ state: "detached" });
      await page.waitForTimeout(600);
      assert.equal(await page.locator(".terminal-conversation").count(), 0);
      assert.ok(
        !requests.slice(untitledReads).some((r) => r.path.endsWith(session) || r.path.endsWith(fork)),
        "a fresh screen reads no saved conversation",
      );
      footer = "empty";
      // A different conversation while hidden must invalidate the retained ID.
      await page.evaluate(() => (window as any).setActive(false));
      hold = true;
      title = "Delayed replacement conversation";
      repaint();
      await page.waitForTimeout(300);
      await page.evaluate(() => (window as any).setActive(true));
      await page
        .locator(".terminal-conversation")
        .waitFor({ state: "detached" });
      await page.waitForTimeout(400);
      title = "Ambiguous replacement conversation";
      ambiguous = true;
      sibling = "same";
      repaint();
      await page.waitForTimeout(400);
      release();
      await page.waitForTimeout(250);
      assert.equal(
        await page.locator(".terminal-conversation").count(),
        0,
        "an aborted history read cannot restore the old reader",
      );
      // A Codex whose launch never reached Harbor leaves the terminal with no
      // AI kind. A plain shell stays untouched; the Codex screen recovers the
      // saved conversation and its raw-view toggle.
      shell = true;
      repaint();
      await page.evaluate(() => (window as any).setKind(undefined));
      await page.waitForTimeout(600);
      const plainReads = requests.filter(
        (r) => r.path === "/api/hosts/fixture/history",
      ).length;
      await page.waitForTimeout(600);
      assert.equal(
        requests.filter((r) => r.path === "/api/hosts/fixture/history").length,
        plainReads,
        "a plain shell never searches Codex history",
      );
      assert.equal(await page.locator(".terminal-conversation").count(), 0);
      assert.equal(
        await page.getByRole("button", { name: "터미널 원문", exact: true }).count(),
        0,
      );
      assert.equal(
        await page.locator(".terminal-usage").count(),
        0,
        "a plain shell has no Harbor status panel",
      );
      ambiguous = false;
      shell = false;
      title = "Unbound Codex conversation";
      repaint();
      await page
        .locator(".terminal-conversation h2")
        .getByText("Rendered shared answer", { exact: true })
        .waitFor();
      await page.getByRole("button", { name: "터미널 원문", exact: true }).waitFor();
      // The server recognises the same Codex from its screen: the status
      // panel with its agents (Mods) opens on the recovered conversation.
      const usageReads = () =>
        requests.filter((r) => r.path === `/api/terminals/${id}/usage`).length;
      const usageBefore = usageReads();
      await page.evaluate(() => (window as any).setScreenAgent("codex"));
      await page.locator(".terminal-usage").waitFor();
      assert.equal(
        await page.locator(".terminal-usage").getAttribute("aria-label"),
        "Codex 컨텍스트 사용량",
      );
      await page.waitForFunction(
        () => document.querySelectorAll(".terminal-crew, .terminal-usage-session").length > 0,
      );
      assert.ok(usageReads() > usageBefore, "the panel reads the recovered conversation");
      await page.evaluate(() => {
        (window as any).setScreenAgent(undefined);
        (window as any).setKind("claude");
      });
      const history = () =>
        requests.filter((r) => r.path.startsWith("/api/hosts/")).length;
      const before = history();
      title = "No longer Codex";
      repaint();
      await page.waitForTimeout(500);
      assert.equal(history(), before, "a Claude terminal never searches Codex history");
      await page.locator(".terminal-conversation").waitFor({ state: "detached" });
      assert.deepEqual(received, ["a", "b", "c"]);
      assert.ok(
        requests.every(
          (r) =>
            r.method === "GET" || r.path === `/api/terminals/${id}/control`,
        ),
      );
      assert.deepEqual(errors, []);
    } finally {
      await desktop?.close();
      sockets.close();
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
      screen.dispose();
      assert.ok(resolve(directory).startsWith(root + sep));
      await rm(directory, { recursive: true, force: true });
    }
  },
);
