import test from "node:test";
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { WebSocketServer, WebSocket } from "ws";
import { _electron } from "playwright";
import { mobileFixture, origin } from "../test/mobile-fixture";
import { dayBounds, dayKey, type DayTaskView, type DayView } from "../shared/day";

test(
  "the phone shows the day's work, answers a question from there and opens its conversation",
  { skip: process.platform !== "win32", timeout: 90000 },
  async () => {
    const f = await mobileFixture();
    const terminal = f.state.terminals[0],
      waiting = f.state.requests[0];
    const today = dayKey(Date.now()),
      MIN = 60_000;
    const [from, to] = dayBounds(today);
    // Always inside today, also just after midnight.
    const end = Date.now(),
      start = Math.max(from, end - 90 * MIN);
    const task = (id: string, more: Partial<DayTaskView>): DayTaskView => ({
      id, terminalId: terminal.id, sessionId: "native-fixture", provider: "codex", hostId: "fixture",
      host: "테스트 서버", tab: terminal.title, cwd: "/fixture", ask: "", more: [], spans: [[start, end, "work"]],
      open: false, files: [], checks: [], tools: 3, group: "번역 앱", state: "done", talk: false, live: true, ...more,
    });
    const asked: string[] = [];
    f.operations.day = (date) => {
      asked.push(date || "");
      const pending = f.state.requests.filter((r) => r.status === "pending");
      return {
        date: date || today, today, now: Date.now(), from, to, revision: 1, days: [today],
        questions: pending.map((r) => ({
          id: r.id, requestId: r.id, terminalId: terminal.id, provider: "codex" as const, tab: terminal.title,
          group: "번역 앱", title: r.question, since: end, options: r.options || [], free: true,
        })),
        tasks: [
          task("a", {
            ask: "긴 문장이 중간에 잘리는데 고쳐줘", files: ["split/sentence.ts"], checks: [{ text: "npm test", ok: true }],
            result: { title: "긴 문장 잘림", text: "문장을 나누는 규칙을 고쳐 끝까지 번역됩니다", outcome: "done", at: end,
              number: { name: "잘린 문장", value: 0, from: 37, unit: "개", evidence: "/fixture/out/check.json" } },
          }),
          task("b", { ask: "용어집을 엑셀로 내보내게 해줘", state: "stopped", live: false, terminalId: "gone", provider: "antigravity" }),
        ],
      } satisfies DayView;
    };
    f.state.day = { revision: 1, questions: 1, working: 0 };
    const proxy = createServer((req, res) => {
      const upstream = request(
        f.url + req.url,
        { method: req.method, headers: { ...req.headers, host: new URL(origin).host, ...(req.headers.origin ? { origin } : {}) } },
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
    const main = join(f.directory, "electron-day.cjs");
    await writeFile(
      main,
      `const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(f.directory, "profile"))});app.commandLine.appendSwitch('disable-gpu');app.whenReady().then(()=>{const w=new BrowserWindow({show:false,width:390,height:844,useContentSize:true,webPreferences:{backgroundThrottling:false,nodeIntegration:false,contextIsolation:true,sandbox:true}});w.loadURL('http://127.0.0.1:${port}/mobile/${code}');});app.on('window-all-closed',()=>app.quit());`,
    );
    let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;
    try {
      const env = Object.fromEntries(
        Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
      );
      delete env.ELECTRON_RUN_AS_NODE;
      app = await _electron.launch({ args: [main], env });
      const page = await app.firstWindow();
      page.setDefaultTimeout(10000);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const shot = async (name: string) => {
        if (process.env.HARBOR_DAY_SHOTS)
          await page.screenshot({ path: join(process.env.HARBOR_DAY_SHOTS, `phone-${name}.png`) });
      };
      await page.getByRole("button", { name: "이 기기 연결", exact: true }).click();
      const tab = page.locator("nav button").filter({ hasText: "오늘" });
      await tab.locator(".nav-count").getByText("1").waitFor();
      // The day is read only while it is on screen.
      assert.deepEqual(asked, []);
      await tab.click();
      const band = page.getByRole("region", { name: "내가 답해야 하는 것" });
      await band.getByText("어느 항목을 먼저 확인할까요?").waitFor();
      await page.locator(".day-task").first().locator("summary").click();
      await shot("day");
      for (const width of [390, 320]) {
        await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 844), width);
        await page.waitForFunction((w) => innerWidth === w, width);
        const seen = await page.locator("main.day-tab").evaluate((e) => ({
          spill: e.scrollWidth - e.clientWidth,
          small: [...e.querySelectorAll<HTMLElement>("button")].filter((b) => b.offsetHeight && b.offsetHeight < 40).map((b) => b.textContent),
        }));
        assert.ok(seen.spill <= 0, `${width}: ${seen.spill}`);
        assert.deepEqual(seen.small, [], "every button is big enough for a finger");
      }
      // Answered from here: input is borrowed for a moment and given back.
      await band.getByRole("button", { name: "첫 항목" }).click();
      await page.waitForFunction(() => !document.querySelector(".day-question form"));
      assert.equal(waiting.status, "answered");
      assert.equal(waiting.answer?.optionId, "first");
      assert.deepEqual(f.writes, [], "nothing was typed into the terminal");
      // A closed terminal cannot be opened, a running one can.
      const closed = page.locator(".day-task").filter({ hasText: "용어집을" });
      await closed.locator("summary").click();
      await closed.getByText("이 대화의 터미널은 닫혔습니다.").waitFor();
      await shot("closed");
      await page.getByRole("button", { name: "이 대화 열기" }).click();
      await page.locator(".terminal-page").waitFor();
      assert.equal(await page.locator("main.day-tab").isVisible(), false);
      assert.deepEqual(errors, []);
    } finally {
      await app?.close().catch(() => undefined);
      await new Promise<void>((done) => proxy.close(() => done()));
      await f.close();
    }
  },
);
