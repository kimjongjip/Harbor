import test from "node:test";
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { WebSocketServer, WebSocket } from "ws";
import { _electron } from "playwright";
import { mobileFixture, origin } from "../test/mobile-fixture";

test(
  "a message sent from the phone while the AI works stays in the chat as the user's own",
  { skip: process.platform !== "win32", timeout: 120000 },
  async () => {
    const f = await mobileFixture();
    f.state.requests = [];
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
    const main = join(f.directory, "electron-sent.cjs");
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

      const said = "색은 빼고 다시 그려줘";
      const turn = { turnId: "11", turnStatus: "inProgress" as const };
      const saved: any[] = [
        { id: "q11", kind: "user", text: "표를 만들어줘", ...turn },
        { id: "r1", kind: "assistant", text: "먼저 자료를 셉니다.", ...turn },
      ];
      let between: any[] | undefined, queued: string[] | undefined, reads = 0;
      const conversation = f.operations.conversation!;
      f.operations.conversation = async (...args) => {
        const page = { ...(await conversation(args[0], args[1], between ? undefined : args[2])), waiting: queued };
        if (!args[2]) reads++;
        if (between)
          return args[2]
            ? { ...page, items: between, nextCursor: null }
            : { ...page, items: structuredClone(saved), nextCursor: "between" };
        return args[2] ? page : { ...page, items: [...page.items, ...structuredClone(saved)] };
      };
      const screen = (rows = "") => {
        const text = `\x1b[2J\x1b[H• Ran npm test\r\n  └ 214 passed\r\n\r\n• Working (3s • esc to interrupt)\r\n\r\n${rows}› Ask Codex to do anything\r\n`;
        f.screen.append(text);
        f.gateway.output(f.id, text);
      };

      await page.getByRole("button", { name: "이 기기 연결", exact: true }).click();
      await page.getByRole("button", { name: /테스트 Codex/ }).click();
      const chat = page.locator(".chat-scroll"),
        card = page.locator(".chat-live"),
        waiting = chat.locator(".message-waiting"),
        own = chat.locator(".message-user .question-text").getByText(said, { exact: true });
      await chat.getByText("먼저 자료를 셉니다.").waitFor();
      f.state.terminals[0].agentState = "working";
      f.gateway.changed();
      screen();
      await card.getByText("└ 214 passed").waitFor();

      await page.evaluate(`
        window.most = 0;
        (function look() {
          const same = [...document.querySelectorAll(".chat-content .question-text")];
          window.most = Math.max(window.most, same.filter((el) => el.textContent === ${JSON.stringify(said)}).length);
          requestAnimationFrame(look);
        })();
      `);
      await page.getByLabel("터미널에 보낼 입력").fill(said);
      await page.getByRole("button", { name: "보내기 ↵" }).click();
      // The CLI holds it back, and nothing of it is saved.
      await waiting.getByText(said, { exact: true }).waitFor();
      screen(`• Messages to be submitted after next tool call\r\n  ↳ ${said}\r\n\r\n`);
      await page.waitForTimeout(500);
      assert.equal(await card.getByText(/Messages to be submitted|색은/).count(), 0, "it is not a line of the work");
      saved.push({ id: "r2", kind: "assistant", text: "중간 결과를 살폈습니다.", ...turn });
      await chat.getByText("중간 결과를 살폈습니다.").waitFor();
      assert.equal(await waiting.count(), 1);

      // Taken into the running turn: the saved message stands at its place.
      saved.push({ id: "q12", kind: "user", text: said, midTurn: true, ...turn });
      saved.push({ id: "r3", kind: "assistant", text: "색 없이 다시 그렸습니다.", ...turn });
      saved.push({ id: "n1", turnId: "12", kind: "user", text: "끝난 작업", origin: "notification" });
      await chat.getByText("색 없이 다시 그렸습니다.").waitFor();
      assert.equal(await waiting.count(), 0);
      assert.equal(await own.count(), 1);
      assert.equal(await page.evaluate("window.most"), 1, "it is never there twice");
      assert.deepEqual((await chat.locator(".conversation-message").allInnerTexts()).slice(-4), [
        // The name stands once, above the first text of a turn.
        "중간 결과를 살폈습니다.",
        said,
        "Codex\n\n색 없이 다시 그렸습니다.",
        // Not a bubble of the user's.
        "알림\n끝난 작업",
      ]);

      // Back after more texts than one page holds: the part between is not left
      // out, and does not come before what was said earlier.
      const lines = async () =>
        (await chat.locator(".conversation-message").allInnerTexts()).map((text) => text.split("\n").at(-1));
      const earlier = (await lines()).slice(0, -saved.length);
      assert.ok(earlier.length > 10);
      saved.push({ id: "z0", kind: "assistant", text: "그사이의 글", ...turn });
      const wanted = [...earlier, ...saved.map((item) => item.text), "아주 나중의 글"];
      // That page reaches further back than the chat does.
      between = [
        { id: "a0", kind: "user", text: "훨씬 전의 질문", turnId: "1" },
        ...saved.splice(0, saved.length, { id: "z1", kind: "assistant", text: "아주 나중의 글", ...turn }),
      ];
      await chat.getByText("아주 나중의 글").waitFor();
      assert.deepEqual(await lines(), wanted);

      // A long silent stretch fills the newest page: the chat stays as it is.
      await page.evaluate(`
        window.least = Infinity;
        (function look() {
          window.least = Math.min(window.least, document.querySelectorAll(".conversation-message").length);
          requestAnimationFrame(look);
        })();
      `);
      const pages = async (more: number) => {
        for (const until = reads + more; reads < until; ) await page.waitForTimeout(100);
        await page.waitForTimeout(300);
      };
      between.push(...saved.splice(0));
      await pages(3);
      assert.equal(await page.evaluate("window.least"), wanted.length);
      saved.push({ id: "z2", kind: "assistant", text: "오래 뒤의 글", ...turn });
      await chat.getByText("오래 뒤의 글").waitFor();
      assert.deepEqual(await lines(), [...wanted, "오래 뒤의 글"]);

      // The same words twice: the second waits on when the first is read.
      for (let i = 1; i <= 2; i++) {
        await page.getByLabel("터미널에 보낼 입력").fill("계속해줘");
        await page.getByRole("button", { name: "보내기 ↵" }).click();
        await waiting.nth(i - 1).waitFor();
      }
      saved.push({ id: "q20", kind: "user", text: "계속해줘", midTurn: true, ...turn });
      await chat.locator(".message-user:not(.message-waiting)").getByText("계속해줘").waitFor();
      await pages(2);
      assert.equal(await waiting.count(), 1);

      // Claude's record names what waits: also what was typed on the PC, and
      // not a second time what was sent from here.
      queued = ["계속해줘", "PC에서 친 말"];
      await waiting.getByText("PC에서 친 말").waitFor();
      assert.deepEqual(await waiting.locator(".question-text").allInnerTexts(), queued);
      // Esc puts it back into the input box, and no hook tells that the work ended.
      queued = [];
      saved.push({ id: "i1", kind: "user", text: "[Request interrupted by user]", origin: "interrupt", ...turn });
      await chat.getByText("[Request interrupted by user]").waitFor();
      assert.equal(await waiting.count(), 0);
      assert.equal(await card.count(), 0, "nothing works any more");
      assert.deepEqual(errors, []);
    } finally {
      await app?.close();
      proxy.closeAllConnections();
      proxy.close();
      sockets.close();
      await f.close();
    }
  },
);
