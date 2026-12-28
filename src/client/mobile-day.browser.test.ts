import test from "node:test";
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { WebSocketServer, WebSocket } from "ws";
import { _electron, type Locator } from "playwright";
import { mobileFixture, origin } from "../test/mobile-fixture";
import { sampleJournal } from "../test/journal-fixture";
import { dayBounds, dayKey, type DayTaskView, type DayView } from "../shared/day";
import { Journal, type JournalDependencies } from "../server/journal";

test(
  "the phone shows today and the journal on one page, answers a question from there and opens its conversation",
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
          task("team", {
            team: "t1", terminalId: "team:t1", sessionId: "team:t1", live: false, tab: "팀 · 검색을 빠르게", group: "쇼핑몰",
            ask: "검색이 너무 느려. 빠르게 해 줘", askedAt: start,
            result: { title: "검색을 빠르게", text: "검색이 40배 빨라졌습니다.", outcome: "done", at: end },
            parts: [{ title: "상품 이름 색인 만들기", text: "이름마다 색인이 있습니다.", outcome: "done", at: end }],
          }),
        ],
      } satisfies DayView;
    };
    f.state.day = { revision: 1, questions: 1, working: 0 };
    sampleJournal(join(f.directory, "journal"));
    const pages = new Journal(join(f.directory, "journal"), {
      settings: () => ({ remind: true, journal: true, tidy: true, nightAt: 1430, tidyProvider: "claude" }),
      projectName: () => undefined,
      tasks: () => [],
      recordedDays: () => [today],
      brief: () => ({ line: "긴 문장 잘림", worked: 90 * MIN }),
    } as unknown as JournalDependencies);
    f.operations.journal = () => pages;
    f.state.journal = pages.summary();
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
      const tab = page.locator("nav button").filter({ hasText: "일지" });
      await tab.locator(".nav-count").getByText("1").waitFor();
      // The day is read only while it is on screen.
      assert.deepEqual(asked, []);
      await tab.click();
      const band = page.getByRole("region", { name: "내가 답할 것" }),
        sheet = page.locator("main.journal-tab");
      await band.getByText("어느 항목을 먼저 확인할까요?").waitFor();
      // Of a team only its goal is the user's; its AIs' tasks stand below the result.
      const shop = sheet.getByRole("region", { name: "쇼핑몰" });
      const flat = async (part: Locator) => (await part.innerText()).replace(/\s+/g, " ").trim();
      assert.match(await flat(shop.locator(".journal-chat")), /^팀 · 검색을 빠르게 [\d:]+ “검색이 너무 느려\. 빠르게 해 줘” [\d:]+ 검색이 40배 빨라졌습니다\.$/);
      assert.equal(await flat(shop.locator(".journal-work")), "끝남 검색을 빠르게 검색이 40배 빨라졌습니다. 나눠 한 일 상품 이름 색인 만들기: 이름마다 색인이 있습니다.");
      await shop.scrollIntoViewIfNeeded();
      await shot("team");
      const records = page.getByText("기록 3개");
      await records.click();
      await page.locator(".journal-task").first().locator("summary").click();
      await shot("day");
      for (const width of [390, 320]) {
        await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 844), width);
        await page.waitForFunction((w) => innerWidth === w, width);
        const seen = await sheet.evaluate((e) => ({
          spill: e.scrollWidth - e.clientWidth,
          // The names in the table and in the filter reach further than they look.
          small: [...e.querySelectorAll<HTMLElement>("button, summary")]
            .filter((b) => b.offsetHeight && b.offsetHeight + 2 * -parseFloat(getComputedStyle(b, "::before").top || "0") < 40)
            .map((b) => b.textContent),
        }));
        assert.ok(seen.spill <= 0, `${width}: ${seen.spill}`);
        assert.deepEqual(seen.small, [], "every button is big enough for a finger");
      }
      // The other days are one press away, and are only read here.
      await sheet.getByRole("button", { name: "다른 날" }).click();
      await shot("list");
      await sheet.getByRole("button", { name: "상품 검색을 0.14초로" }).click();
      await sheet.getByRole("heading", { name: "12월 넷째 주" }).waitFor();
      await shot("week");
      await sheet.getByRole("button", { name: "22일 화" }).click();
      await page.getByRole("heading", { name: "12월 22일 화요일" }).waitFor();
      const picture = page.locator(".journal-image img");
      await picture.scrollIntoViewIfNeeded();
      await page.waitForFunction(() => document.querySelector<HTMLImageElement>(".journal-image img")?.naturalWidth === 640);
      await sheet.getByText("상품이 많으면 검색이 왜 느린지 물었습니다").waitFor();
      for (const name of ["다시 쓰기", "Word로 저장", "글 복사", "설정", "파일 폴더"])
        assert.equal(await sheet.getByRole("button", { name }).count(), 0, name);
      for (const width of [390, 320]) {
        await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 844), width);
        await page.waitForFunction((w) => innerWidth === w, width);
        await sheet.evaluate((e) => e.scrollTo(0, 0));
        await shot(`journal-${width}`);
        const spill = await sheet.evaluate((e) => e.scrollWidth - e.clientWidth);
        assert.ok(spill <= 0, `${width}: ${spill}`);
      }
      // A project with all its days.
      await sheet.getByRole("region", { name: "번역 앱" }).getByRole("button", { name: "번역 앱" }).click();
      await sheet.getByRole("heading", { name: "번역 앱", level: 1 }).waitFor();
      await sheet.getByText("첫 화면이 열립니다").waitFor();
      await sheet.getByRole("button", { name: "다른 날" }).click();
      await sheet.getByRole("button", { name: "오늘" }).first().click();
      await band.waitFor();
      // Answered from here: input is borrowed for a moment and given back.
      await band.getByRole("button", { name: "첫 항목" }).click();
      await page.waitForFunction(() => !document.querySelector(".journal-question form"));
      assert.equal(waiting.status, "answered");
      assert.equal(waiting.answer?.optionId, "first");
      assert.deepEqual(f.writes, [], "nothing was typed into the terminal");
      // A closed terminal cannot be opened, a running one can.
      await records.click();
      const closed = page.locator(".journal-task").filter({ hasText: "용어집을" });
      await closed.locator("summary").click();
      await closed.getByText("한 AI", { exact: true }).waitFor();
      // What it was told stands in its line already.
      assert.equal(await closed.getByText("시킨 말").count(), 0);
      assert.equal(await closed.getByRole("button", { name: "이 대화 열기" }).count(), 0);
      await shot("closed");
      const running = page.locator(".journal-task").filter({ hasText: "긴 문장 잘림" });
      await running.locator("summary").click();
      await running.getByRole("button", { name: "이 대화 열기" }).click();
      await page.locator(".terminal-page").waitFor();
      assert.equal(await sheet.isVisible(), false);
      assert.deepEqual(errors, []);
    } finally {
      await app?.close().catch(() => undefined);
      await new Promise<void>((done) => proxy.close(() => done()));
      await f.close();
    }
  },
);
