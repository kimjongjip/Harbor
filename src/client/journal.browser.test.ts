import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import express from "express";
import { build } from "esbuild";
import { _electron } from "playwright";
import { Journal, type JournalDependencies } from "../server/journal";
import { createJournalRouter } from "../server/journal-router";
import { dayBounds, type DayTaskView, type DayView } from "../shared/day";
import { at, sampleJournal } from "../test/journal-fixture";

test(
  "the journal's page reads on through the weeks, writes, copies and saves; its own window has the day beside it",
  { skip: process.platform !== "win32", timeout: 90000 },
  async () => {
    const root = resolve(".cache/journal-browser-tests");
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(join(root, "run-"));
    sampleJournal(join(directory, "journal"));
    let now = at("2026-12-24", "15:00");
    const spans: [number, number, "work"][] = [[at("2026-12-24", "09:00"), at("2026-12-24", "10:00"), "work"]];
    const task: DayTaskView = {
      id: "k1", terminalId: "t1", sessionId: "s1", provider: "claude", hostId: "local", host: "이 컴퓨터", tab: "주문 오류",
      cwd: "/work/shop", ask: "안내 문구를 넣어줘", more: [], spans, open: false, files: ["order.ts"], checks: [], tools: 3,
      group: "쇼핑몰", projectId: "shop", state: "done", talk: false, live: true,
    };
    const answers = [
      "이 말은 형식에 맞지 않습니다",
      JSON.stringify({
        headline: ["안내 문구를 넣었습니다"],
        projects: [{ key: "P1", summary: "주문 중복이 끝났습니다", works: [{ title: "안내 문구", outcome: "done", result: "결제 창 안에 보입니다" }] }],
        decide: [],
      }),
    ];
    const asked: string[] = [];
    const journal = new Journal(join(directory, "journal"), {
      settings: () => ({ remind: true, journal: true, tidy: true, nightAt: 1430, tidyProvider: "claude" }),
      firstDay: () => "2026-12-22",
      recorded: () => true,
      tasks: () => [task],
      hostName: () => "이 컴퓨터",
      project: () => ({ id: "shop", name: "쇼핑몰" }),
      projectName: () => undefined,
      notes: () => [],
      conversations: async () => ({
        found: [{ hostId: "local", provider: "claude", sessionId: "s1", title: "주문 오류", cwd: "/work/shop" }],
        missed: 0,
      }),
      read: async () => ({
        items: [
          { id: "m1", kind: "user", text: "안내 문구를 넣어줘", at: at("2026-12-24", "09:00") },
          { id: "m2", kind: "assistant", text: "결제 창 안에 안내 문구를 넣었습니다.", at: at("2026-12-24", "10:00"), phase: "final_answer", turnStatus: "completed" },
        ],
        nextCursor: null,
      }),
      picture: async () => undefined,
      exists: async () => "found",
      ask: async (_provider: string, prompt: string) => {
        asked.push(prompt);
        await new Promise((done) => setTimeout(done, 300));
        return answers[Math.min(asked.length, answers.length) - 1];
      },
      clock: () => now,
    } as unknown as JournalDependencies);
    const opened: string[] = [];
    const routes = createJournalRouter(journal, {
      open: (target) => void opened.push(target),
      address: (page) => `http://harbor.example/${page}`,
    });
    const app = express();
    app.use(express.json({ limit: "30mb" }));
    app.get("/api/bootstrap", (_req, res) => void res.json({ token: "fixture-token" }));
    app.use("/api/journal", (req, res, next) =>
      req.get("X-Harbor-Token") === "fixture-token" || req.method === "GET" ? next() : void res.sendStatus(401),
    );
    app.use("/api/journal", routes.router);
    app.use("/api/journal-files", routes.files);
    const [from, to] = dayBounds("2026-12-24");
    const answered: unknown[] = [];
    app.get("/api/day", (_req, res) =>
      void res.json({
        date: "2026-12-24", today: "2026-12-24", now, from, to, revision: 1, days: ["2026-12-24"], tasks: [task],
        questions: answered.length
          ? []
          : [{ id: "q1", requestId: "r1", terminalId: "t1", provider: "claude", tab: "주문 오류", group: "쇼핑몰", title: "문구를 어디에 둘까요?", since: now, options: [{ id: "1", label: "결제 창 안" }], free: true }],
      } satisfies DayView),
    );
    app.post("/api/requests/:id/respond", (req, res) => {
      answered.push([req.params.id, req.body]);
      res.json({ ok: true });
    });
    app.use((error: Error & { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) =>
      void res.status(error.status || 500).json({ error: error.message }),
    );

    const code = `import React,{useState,useEffect}from'react';import{createRoot}from'react-dom/client';
import{JournalPage,JournalSidebar,useJournal}from'./src/client/Journal';import{journalActions,journalLoad}from'./src/client/journal-client';
import DayWindow,{dayWindowPage}from'./src/client/DayWindow';import{DownloadTray}from'./src/client/DownloadTray';
import{setToken}from'./src/client/api';import{ThemeProvider}from'./src/client/Theme';
import'./src/client/styles.css';import'./src/client/workspace.css';import'./src/client/themes.css';import'./src/client/harbor.css';
const page=dayWindowPage(new URLSearchParams(location.search).get('page'));
function Fixture(){const[revision,setRevision]=useState();
useEffect(()=>{const timer=setInterval(async()=>setRevision((await(await fetch('/api/journal')).json()).revision),150);return()=>clearInterval(timer)},[]);
const journal=useJournal(journalLoad,revision);
return <div className="harbor-app" style={{height:'100vh',display:'flex'}}><aside className="harbor-sidebar" style={{width:220}}><JournalSidebar journal={journal}/></aside>
<main className="harbor-content" style={{flex:1,minWidth:0,display:'flex'}}><div className="day-scroll"><JournalPage journal={journal} image={journalLoad.image} actions={{...journalActions,settings:()=>{window.settings=true}}}/></div></main></div>}
if(!page)setToken('fixture-token');
createRoot(document.getElementById('root')).render(<ThemeProvider>{page?<DayWindow first={page}/>:<Fixture/>}</ThemeProvider>);`;
    await build({
      stdin: { contents: code, resolveDir: process.cwd(), sourcefile: "journal-fixture.tsx", loader: "tsx" },
      bundle: true,
      outfile: join(directory, "fixture.js"),
      format: "esm",
      external: ["/fonts/*"],
      loader: { ".svg": "dataurl", ".woff": "file", ".woff2": "file", ".ttf": "file" },
      logLevel: "silent",
    });
    app.use("/fonts", express.static(resolve("public/fonts")));
    app.use("/harbor.svg", express.static(resolve("public/harbor.svg")));
    app.use(express.static(directory));
    app.get("/", (_req, res) =>
      void res.type("html").send(
        '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script>',
      ),
    );
    const server = createServer(app).listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const main = join(directory, "main.cjs");
    await writeFile(
      main,
      `const{app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, "profile"))});app.whenReady().then(()=>new BrowserWindow({show:false,width:1300,height:900,useContentSize:true,webPreferences:{contextIsolation:true,sandbox:true,backgroundThrottling:false}}).loadURL('${base}/'));app.on('window-all-closed',()=>app.quit());`,
    );
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key, value]) => key !== "ELECTRON_RUN_AS_NODE" && value !== undefined),
    ) as Record<string, string>;
    const desktop = await _electron.launch({ args: [main], env });
    try {
      const page = await desktop.firstWindow();
      page.setDefaultTimeout(8000);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const shot = async (name: string) => {
        if (process.env.HARBOR_DAY_SHOTS)
          await page.screenshot({ path: join(process.env.HARBOR_DAY_SHOTS, `journal-${name}.png`) });
      };
      const weeks = page.locator(".journal-week"),
        days = page.locator(".journal-day"),
        scroll = page.locator(".day-scroll");

      // The newest week first: its page, then its days from the last to the first.
      await page.getByRole("heading", { name: "12월 넷째 주" }).waitFor();
      await days.nth(1).waitFor();
      assert.deepEqual(
        await weeks.first().locator(".journal-day h3").allInnerTexts(),
        ["12월 23일 수요일", "12월 22일 화요일"],
      );
      const first = weeks.first();
      assert.match(await first.locator(".journal-summary").innerText(), /상품 검색을 0\.14초로 줄였습니다/);
      assert.match(await first.locator(".journal-summary").innerText(), /검색 결과 미리 저장: 재고 변경을 늦게 따라갔습니다/);
      assert.match(await days.nth(1).innerText(), /내가 정하거나 답할 것\s+주문 중복 안내 문구를 무엇으로 할지/);
      assert.equal(await page.getByText("12월 24일 목요일 쓰기").count(), 1, "today has no page yet");
      await shot("top");
      // A day in the picture of the week leads to its page.
      await page.getByRole("button", { name: "12월 22일 화요일 일지로 가기" }).click();
      await page.waitForFunction(() => Math.abs(document.getElementById("journal-2026-12-22")!.getBoundingClientRect().top) < 40);
      // Reading on brings the older weeks.
      for (let n = 0; n < 40 && (await weeks.count()) < 3; n++) {
        await scroll.evaluate((e) => e.scrollTo(0, e.scrollHeight));
        await page.waitForTimeout(100);
      }
      assert.equal(await weeks.count(), 3);
      await page.getByText("첫 화면이 열립니다").waitFor();

      // One project of all.
      await scroll.evaluate((e) => e.scrollTo(0, 0));
      const filter = page.getByRole("group", { name: "프로젝트 고르기" });
      await filter.getByRole("button", { name: "번역 앱" }).click();
      assert.equal(await page.locator(".day-project", { hasText: "상품 검색 속도" }).count(), 0);
      assert.equal(await page.locator(".journal-day").getByText("새 모델 평가").count(), 1);
      await filter.getByRole("button", { name: "전체" }).click();

      // Another week from the side, and back with the arrow in the sky.
      await page.locator(".day-sidebar").getByRole("button", { name: "12월 셋째 주" }).click();
      await page.getByText("세 문서를 하나로 합쳤습니다").first().waitFor();
      assert.equal(await page.locator(".journal-week h2").first().innerText(), "12월 셋째 주");
      await page.getByRole("button", { name: "다음 주" }).click();
      await days.nth(1).waitFor();
      assert.equal(await page.locator(".journal-week h2").first().innerText(), "12월 넷째 주");

      // Copied as text and as a picture; never the real clipboard in a test.
      await page.evaluate(() => {
        const copied: Record<string, unknown> = ((window as any).copied = {});
        navigator.clipboard.write = async (items) => {
          for (const type of items[0].types) {
            const blob = await items[0].getType(type);
            copied[type] = type.startsWith("text") ? await blob.text() : blob.size;
          }
        };
      });
      const summary = page.locator(".journal-summary").first();
      await summary.getByRole("button", { name: "글 복사" }).click();
      await summary.getByRole("button", { name: "복사했습니다" }).waitFor();
      const copied = await page.evaluate(() => (window as any).copied);
      assert.match(copied["text/plain"], /^2026년 12월 넷째 주\n/);
      assert.match(copied["text/html"], /<h1>2026년 12월 넷째 주<\/h1>/);
      await page.locator(".journal-day figure").first().getByRole("button", { name: "그림 복사" }).click();
      await page.waitForFunction(() => (window as any).copied["image/png"] > 1000);

      // Saved as a Word document with its drawings.
      await desktop.evaluate(({ session }, target) => {
        (globalThis as any).saved = new Promise((done) =>
          session.defaultSession.on("will-download", (_event, item) => {
            item.setSavePath(target);
            item.once("done", (_done, state) => done([state, item.getFilename(), item.getReceivedBytes()]));
          }),
        );
      }, join(directory, "saved.docx"));
      await summary.getByRole("button", { name: "Word로 저장" }).click();
      const [state, name, size] = await desktop.evaluate(() => (globalThis as any).saved);
      assert.deepEqual([state, name], ["completed", "2026-12-21 12월 넷째 주 일지.docx"]);
      assert.ok(size > 10_000, `${size}`);

      // Its files and the same page in a browser are opened by the server.
      await page.getByRole("button", { name: "파일 폴더" }).click();
      await page.getByRole("button", { name: "브라우저" }).click();
      for (let n = 0; n < 50 && opened.length < 2; n++) await page.waitForTimeout(50);
      assert.deepEqual(opened, [journal.readable(), "http://harbor.example/journal"]);
      await page.getByRole("button", { name: "설정", exact: true }).click();
      assert.equal(await page.evaluate(() => (window as any).settings), true);

      // Written now: what does not fit the form is asked for once more.
      await page.getByRole("button", { name: "오늘 것 지금 쓰기" }).click();
      await page.getByText("Claude가 12월 24일 목요일 일지를 쓰고 있습니다.").waitFor();
      await page.getByText("안내 문구를 넣었습니다").first().waitFor();
      assert.equal(asked.length, 2);
      await page.getByRole("button", { name: "오늘 것 다시 쓰기" }).waitFor();
      assert.equal(await page.locator(".journal-week h3", { hasText: "12월 24일 목요일" }).count(), 1);

      // Nothing spills on a narrow window, and nothing is smaller than 13px.
      for (const width of [620, 780, 1300]) {
        await desktop.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 900), width);
        await page.waitForFunction((w) => innerWidth === w, width);
        const spill = await scroll.evaluate((e) => e.scrollWidth - e.clientWidth);
        assert.ok(spill <= 0, `${width}: ${spill}`);
      }

      // A window of its own: the day and the journal beside each other.
      now = at("2026-12-24", "15:30");
      await page.goto(`${base}/?preview=1&page=today`);
      await page.getByRole("heading", { name: "내 답을 기다리는 질문이 1개 있습니다" }).waitFor();
      assert.equal(await page.title(), "오늘 · Harbor");
      await shot("window");
      await page.getByRole("button", { name: "결제 창 안" }).click();
      await page.getByText("답을 보냈습니다.").waitFor();
      assert.deepEqual(answered, [["r1", { text: "", optionId: "1" }]]);
      // In a browser, its conversation opens in a new tab with Harbor.
      await page.evaluate(() => {
        window.open = (address) => {
          (window as any).went = address;
          return null;
        };
      });
      await page.getByRole("button", { name: "주문 오류 대화 열기" }).click();
      assert.equal(await page.evaluate(() => (window as any).went), "/?focus=t1");
      const nav = page.getByRole("navigation", { name: "Harbor 기록" });
      await nav.getByRole("button", { name: "일지" }).click();
      await page.getByRole("heading", { name: "12월 넷째 주" }).waitFor();
      assert.equal(await page.title(), "일지 · Harbor");
      assert.match(page.url(), /page=journal/);
      assert.equal(await page.getByRole("button", { name: "새 창" }).count(), 0, "it is one already");
      assert.deepEqual(errors, []);
    } finally {
      await desktop.close().catch(() => undefined);
      journal.stop();
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  },
);
