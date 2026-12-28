import test from "node:test";
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { WebSocketServer, WebSocket } from "ws";
import { _electron } from "playwright";
import { mobileFixture, origin } from "../test/mobile-fixture";

test(
  "an AI session reads as a chat on the phone, fits the screen, shows live work and hands choices to the terminal",
  { skip: process.platform !== "win32", timeout: 120000 },
  async () => {
    const f = await mobileFixture();
    f.state.requests = [];
    const answerId = "0123456789abcdef0123";
    const saved = f.operations.answers;
    f.operations.answers = (id) => [
      {
        id: answerId,
        marker: `~HBR:${answerId}~`,
        requestId: "synthetic-chat-answer",
        sessionId: "native-fixture",
        text: "**합성 답변**의 첫 줄입니다.\n\n둘째 문단입니다.",
        columns: 100,
        viewportRows: 30,
        rows: 3,
        renderer: "rows-v2",
        createdAt: 1,
        state: "ready",
      },
      ...(saved(id) as unknown[]),
    ];
    const proxy = createServer((req, res) => {
      const upstream = request(
        f.url + req.url,
        {
          method: req.method,
          headers: {
            ...req.headers,
            host: new URL(origin).host,
            ...(req.headers.origin ? { origin } : {}),
          },
        },
        (response) => {
          res.writeHead(response.statusCode!, response.headers);
          response.pipe(res);
        },
      );
      upstream.on("error", () => {
        res.statusCode = 502;
        res.end();
      });
      req.pipe(upstream);
    });
    const sockets = new WebSocketServer({ noServer: true });
    proxy.on("upgrade", (req, socket, head) =>
      sockets.handleUpgrade(req, socket, head, (client) => {
        const remote = new WebSocket(f.url.replace("http:", "ws:") + "/mobile-ws", {
          headers: { host: new URL(origin).host, origin, cookie: req.headers.cookie || "" },
        });
        const pending: string[] = [];
        client.on("message", (data) => {
          if (remote.readyState === WebSocket.OPEN) remote.send(String(data));
          else pending.push(String(data));
        });
        remote.on("open", () => pending.forEach((data) => remote.send(data)));
        remote.on("message", (data) => {
          if (client.readyState === WebSocket.OPEN) client.send(String(data));
        });
        remote.on("close", (code) => client.close(code === 1006 ? 1011 : code));
        client.on("close", () => remote.close());
        remote.on("error", () => client.close());
        client.on("error", () => remote.close());
      }),
    );
    await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));
    const port = (proxy.address() as { port: number }).port;
    const code = new URL(f.access.pairing().url).hash;
    const main = join(f.directory, "electron-chat.cjs");
    await writeFile(
      main,
      `const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(f.directory, "profile"))});app.commandLine.appendSwitch('disable-gpu');app.whenReady().then(()=>{const w=new BrowserWindow({show:false,width:390,height:844,webPreferences:{backgroundThrottling:false,nodeIntegration:false,contextIsolation:true,sandbox:true}});w.loadURL('http://127.0.0.1:${port}/mobile/${code}');});app.on('window-all-closed',()=>app.quit());`,
    );
    let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;
    try {
      const env = Object.fromEntries(
        Object.entries(process.env).filter(
          (entry): entry is [string, string] => entry[1] !== undefined,
        ),
      );
      delete env.ELECTRON_RUN_AS_NODE;
      app = await _electron.launch({ args: [main], env });
      const page = await app.firstWindow();
      page.setDefaultTimeout(15000);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.getByRole("button", { name: "이 기기 연결", exact: true }).click();
      await page.getByRole("button", { name: /테스트 Codex/ }).click();
      await page.waitForFunction(
        () => document.querySelector("[role=status]")?.textContent === "연결됨",
      );
      // The chat is the default for an AI session; the mirror is hidden.
      const toggle = page.getByRole("group", { name: "보기 방식" });
      assert.equal(await toggle.getByRole("button", { name: "대화" }).getAttribute("aria-pressed"), "true");
      const chat = page.locator(".chat-scroll");
      await chat.locator(".message-assistant h1").getByText("완료 답변").waitFor();
      assert.equal(await page.locator(".terminal-scroll").isVisible(), false);
      await chat.locator(".message-user").getByText(/질문 10:/).waitFor();
      await chat.locator("table").getByText("통과").waitFor();
      // Bottom-up scroller: the newest line is in view without any jump.
      assert.equal(await chat.evaluate((el) => [getComputedStyle(el).flexDirection, el.scrollTop].join()), "column-reverse,0");
      await chat.locator(".katex").first().waitFor();
      const measure = () =>
        page.evaluate(() => {
          const scroll = document.querySelector<HTMLElement>(".chat-scroll")!;
          const content = document.querySelector<HTMLElement>(".chat-content")!;
          return {
            font: parseFloat(getComputedStyle(content).fontSize),
            overflow: scroll.scrollWidth - scroll.clientWidth,
            bubble: document.querySelector(".chat-content .message-user")!.getBoundingClientRect().width / scroll.clientWidth,
          };
        });
      let size = await measure();
      await mkdir(resolve(".cache/mobile-chat-review"), { recursive: true });
      await page.screenshot({ path: resolve(".cache/mobile-chat-review/chat.png") });
      assert.ok(size.font >= 15 && size.font <= 17.5, `font ${size.font}`);
      assert.ok(size.overflow <= 0, `no horizontal scroll (${size.overflow})`);
      assert.ok(size.bubble <= 0.9, "the question is a right-hand bubble");
      // Live work shows as a small card with the latest terminal lines.
      f.state.terminals[0].agentState = "working";
      f.gateway.changed();
      const working = "\x1b[2J\x1b[H› 질문 11\r\n\r\n• Ran npm test\r\n  └ 214 passed\r\n\r\n• Working (3s • esc to interrupt)\r\n\r\n› Ask Codex to do anything\r\n";
      f.screen.append(working);
      f.gateway.output(f.id, working);
      const live = page.locator(".chat-live");
      await live.getByText("작업 중").waitFor();
      await live.getByText("• Working (3s • esc to interrupt)").waitFor();
      await live.getByText("└ 214 passed").waitFor();
      await page.screenshot({ path: resolve(".cache/mobile-chat-review/working.png") });
      // On Claude's screen an answer that Harbor typesets is rows without words.
      // The chat has it at once, so the card tells only of the work after it.
      f.state.terminals[0].agentKind = "claude";
      f.gateway.changed();
      const rule = "─".repeat(60);
      const typeset = `\x1b[2J\x1b[H  ~HBR:${answerId}:0~\r\n  ~HBR:${answerId}:1~\r\n  ~HBR:${answerId}:2~\r\n\r\n  Running 1 shell command…\r\n  ⎿  $ npm test\r\n\r\n· Thinking… (3s · ↓ 40 tokens)\r\n\r\n${rule}\r\n❯ \r\n${rule}\r\n`;
      f.screen.append(typeset);
      f.gateway.output(f.id, typeset);
      await chat.locator(".message-writing").getByText("합성 답변").waitFor();
      await live.getByText("✻ Thinking… (3s · ↓ 40 tokens)", { exact: true }).waitFor();
      assert.deepEqual(await live.locator(".chat-live-line").allInnerTexts(), [
        "● Running 1 shell command…",
        "⎿ $ npm test",
        "✻ Thinking… (3s · ↓ 40 tokens)",
      ]);
      // The turn ends, and its answer is saved a moment later. The card stays
      // until the answer is here, and the phone does not wait for its slow poll.
      // A report that is read first is not that answer.
      const conversation = f.operations.conversation!;
      const ended = Date.now();
      f.operations.conversation = async (...args) => {
        const saved = await conversation(...args);
        if (args[2]) return saved;
        const done = Date.now() - ended >= 400,
          turnStatus = done ? ("completed" as const) : ("unknown" as const),
          texts = ["질문 11의 중간 보고", ...(done ? ["질문 11의 마지막 답변"] : [])];
        return {
          ...saved,
          items: [
            ...saved.items,
            ...texts.map((text, index) => ({ id: `reply-11-${index}`, turnId: "11", kind: "assistant" as const, text, turnStatus })),
          ],
        };
      };
      await page.evaluate(`
        window.gaps = [];
        (function look() {
          const card = document.querySelector(".chat-live"),
            answer = document.querySelector(".chat-content")?.textContent.includes("질문 11의 마지막 답변");
          if (!card === !answer) window.gaps.push(card ? "both" : "neither");
          if (!answer) requestAnimationFrame(look);
        })();
      `);
      f.state.terminals[0].agentState = "idle";
      f.gateway.changed();
      await chat.locator(".message-assistant").getByText("질문 11의 마지막 답변").waitFor({ timeout: 5000 });
      await live.waitFor({ state: "detached" });
      assert.deepEqual(await page.evaluate(() => (window as any).gaps), []);
      f.state.terminals[0].agentState = "working";
      f.gateway.changed();
      await live.getByText("작업 중").waitFor();
      // Another answer is saved while the screen still shows the turn. The
      // card has nothing to wait for when that ends too.
      const before = f.operations.conversation!;
      f.operations.conversation = async (...args) => {
        const saved = await before(...args);
        return args[2]
          ? saved
          : { ...saved, items: [...saved.items, { id: "reply-12", turnId: "12", kind: "assistant" as const, text: "질문 12의 답변", turnStatus: "completed" as const }] };
      };
      Object.assign(f.state.terminals[0], { agentState: "idle", screenWorking: true });
      f.gateway.changed();
      await chat.locator(".message-assistant").getByText("질문 12의 답변").waitFor();
      assert.equal(await live.count(), 1);
      // The AI is named once in a turn: turn 11 has two texts, turn 12 one.
      assert.deepEqual(
        await chat
          .locator(".message-assistant:not(.message-writing)")
          .evaluateAll((all) => all.slice(-3).map((one) => !!one.querySelector(":scope > header"))),
        [true, false, true],
      );
      await page.evaluate(`
        window.gone = new Promise((done) => {
          const from = performance.now();
          (function look() {
            if (document.querySelector(".chat-live") && performance.now() - from < 5000) requestAnimationFrame(look);
            else done(performance.now() - from);
          })();
        });
        0;
      `);
      f.state.terminals[0].screenWorking = false;
      f.gateway.changed();
      const late = await page.evaluate(() => (window as any).gone as Promise<number>);
      assert.ok(late < 1500, `the card left ${Math.round(late)} ms after the end`);
      f.state.terminals[0].agentState = "working";
      f.gateway.changed();
      await live.getByText("작업 중").waitFor();
      // A choice the CLI asks for is handed to the terminal view.
      const choice = "\x1b[2J\x1b[HAllow command?\r\n› 1. Yes, proceed\r\n  2. No\r\n\r\n  Press enter to confirm · esc to cancel\r\n";
      f.screen.append(choice);
      f.gateway.output(f.id, choice);
      await live.getByText("터미널에서 고를 항목이 있습니다.").waitFor();
      await live.getByRole("button", { name: /터미널에서 보기/ }).click();
      await page.locator(".terminal-scroll").waitFor();
      assert.equal(await chat.count(), 0);
      assert.equal(await toggle.getByRole("button", { name: "터미널" }).getAttribute("aria-pressed"), "true");
      // Answering one prompt there does not change the view sessions open in.
      assert.notEqual(
        await page.evaluate(() => localStorage.getItem("harbor.mobile.view")),
        "terminal",
      );
      await toggle.getByRole("button", { name: "대화" }).click();
      await chat.locator(".message-user").getByText(/질문 10:/).waitFor();
      // A+ enlarges the chat text; rotation keeps it fitted.
      await page.getByLabel("글자 크기 설정", { exact: true }).click();
      await page.getByLabel("글자 크게", { exact: true }).click();
      await page.getByLabel("글자 크게", { exact: true }).click();
      const larger = await measure();
      assert.ok(Math.abs(larger.font - (size.font + 2)) < 0.6, `A+ adds 2px (${size.font} → ${larger.font})`);
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(844, 390));
      await page.waitForFunction(() => innerWidth > innerHeight);
      size = await measure();
      assert.ok(size.overflow <= 0, "landscape keeps the chat inside the screen");
      // The chosen view is remembered.
      await toggle.getByRole("button", { name: "터미널" }).click();
      await page.reload();
      await page.waitForFunction(
        () => document.querySelector("[role=status]")?.textContent === "연결됨",
      );
      assert.equal(
        await page.getByRole("group", { name: "보기 방식" }).getByRole("button", { name: "터미널" }).getAttribute("aria-pressed"),
        "true",
      );
      // App code cached from another release reloads into the backend's
      // version once, then only offers a manual refresh (no reload loop).
      await page.evaluate(() => ((window as any).beforeUpdate = true));
      f.state.version = "9.9.9";
      f.gateway.changed();
      await page.getByText(/새 버전 9\.9\.9이 있습니다/).waitFor();
      assert.equal(await page.evaluate(() => (window as any).beforeUpdate), undefined, "the page reloaded");
      await page.waitForTimeout(1500);
      assert.equal(await page.getByText(/새 버전 9\.9\.9이 있습니다/).count(), 1);
      assert.equal(await page.evaluate(() => sessionStorage.getItem("harbor.mobile.reloadedFor")), "9.9.9");
      await page.getByText("테스트 Codex").first().waitFor();
      assert.deepEqual(f.writes, [], "reading never sends input");
      assert.deepEqual(errors, []);
    } finally {
      await app?.close();
      proxy.closeAllConnections();
      await new Promise<void>((done) => proxy.close(() => done()));
      await f.close();
    }
  },
);
