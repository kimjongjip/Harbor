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
  "one page shows today, every day and every week; it writes, copies and saves, also in a window of its own",
  { skip: process.platform !== "win32", timeout: 150000 },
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
        projects: [{
          key: "P1", headline: "안내 문구를 넣었습니다", about: "옷을 파는 쇼핑몰", summary: "주문 중복이 끝났습니다", now: ["안내 문구를 확인하고 있습니다"],
          talks: [{ chat: "S1", title: "안내 문구를 둘 곳", said: ["사용자: 안내 문구를 넣어 달라고 했습니다", "AI: 결제 창 안에 넣었습니다"], decided: ["결제 창 안에 두기로 했습니다"], open: ["영어 문구는 정하지 않았습니다"] }],
          works: [{ title: "안내 문구", outcome: "done", result: "결제 창 안에 보입니다" }],
          left: ["영어 문구 쓰기"], decide: ["영어 문구도 넣을지"],
        }],
      }),
      JSON.stringify({ headline: ["안내 문구까지 끝났습니다"], projects: [{ key: "P1", summary: "쇼핑몰이 끝났습니다", talked: ["안내 문구를 결제 창 안에 두기로 했습니다"], did: ["안내 문구를 넣었습니다"] }] }),
    ];
    const asked: string[] = [];
    let release = () => {},
      gate = new Promise<void>((done) => (release = done)),
      unread = "";
    const journal = new Journal(join(directory, "journal"), {
      settings: () => ({ remind: true, journal: true, tidy: true, nightAt: 1430, tidyProvider: "claude" }),
      recordedDays: () => ["2026-12-24"],
      brief: () => ({ line: "안내 문구", worked: 3_600_000 }),
      recorded: () => true,
      tasks: () => [task],
      hostName: () => "이 컴퓨터",
      project: () => ({ id: "shop", name: "쇼핑몰" }),
      projectName: () => undefined,
      goal: () => [],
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
        await gate;
        return answers[Math.min(asked.length, answers.length) - 1];
      },
      clock: () => now,
    } as unknown as JournalDependencies);
    void journal.tick();
    const opened: string[] = [];
    const routes = createJournalRouter(journal, {
      open: (target) => void opened.push(target),
      address: () => "http://harbor.example/journal",
    });
    const app = express();
    app.use(express.json({ limit: "30mb" }));
    app.get("/api/bootstrap", (_req, res) => void res.json({ token: "fixture-token" }));
    app.use("/api/journal", (req, res, next) =>
      req.get("X-Harbor-Token") === "fixture-token" || req.method === "GET" ? next() : void res.sendStatus(401),
    );
    app.use("/api/journal", (req, res, next) =>
      unread && req.url.includes(unread) ? void res.status(500).json({ error: "읽지 못했습니다" }) : next(),
    );
    app.use("/api/journal", routes.router);
    app.use("/api/journal-files", routes.files);
    const answered: unknown[] = [];
    app.get("/api/day", (req, res) => {
      const date = String(req.query.date || "2026-12-24"),
        today = date === "2026-12-24";
      const [from, to] = dayBounds(date);
      res.json({
        date, today: "2026-12-24", now, from, to, revision: 1, days: ["2026-12-24"], tasks: today ? [task] : [],
        questions: answered.length || !today
          ? []
          : [{ id: "q1", requestId: "r1", terminalId: "t1", provider: "claude", tab: "주문 오류", group: "쇼핑몰", title: "문구를 어디에 둘까요?", since: now, options: [{ id: "1", label: "결제 창 안" }], free: true }],
      } satisfies DayView);
    });
    app.post("/api/requests/:id/respond", (req, res) => {
      answered.push([req.params.id, req.body]);
      res.json({ ok: true });
    });
    app.use((error: Error & { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) =>
      void res.status(error.status || 500).json({ error: error.message }),
    );

    const code = `import React,{useState,useEffect}from'react';import{createRoot}from'react-dom/client';
import{JournalPage,JournalList,useJournal}from'./src/client/Journal';import{journalActions,journalLoad}from'./src/client/journal-client';
import JournalWindow,{isJournalWindow}from'./src/client/JournalWindow';
import{setToken}from'./src/client/api';import{ThemeProvider}from'./src/client/Theme';
import'./src/client/styles.css';import'./src/client/workspace.css';import'./src/client/themes.css';import'./src/client/harbor.css';
const page=isJournalWindow(new URLSearchParams(location.search).get('page'));
function Fixture(){const[revision,setRevision]=useState();
useEffect(()=>{const timer=setInterval(async()=>setRevision((await(await fetch('/api/journal')).json()).revision),150);return()=>clearInterval(timer)},[]);
const journal=useJournal(journalLoad,{journal:revision});window.again=journal.again;const[wide,setWide]=useState(innerWidth>900);useEffect(()=>{addEventListener('resize',()=>setWide(innerWidth>900))},[]);
return <div className="harbor-app" style={{height:'100vh',display:'flex'}}>{wide&&<aside className="harbor-sidebar" style={{width:240}}><JournalList journal={journal}/></aside>}
<main className="harbor-content" style={{flex:1,minWidth:0,display:'flex'}}><div className="journal-scroll"><JournalPage journal={journal} image={journalLoad.image} listed={wide} open={()=>{}} answer={async()=>{}} actions={{...journalActions,settings:()=>{window.settings=true}}}/></div></main></div>}
if(!page)setToken('fixture-token');
createRoot(document.getElementById('root')).render(<ThemeProvider>{page?<JournalWindow/>:<Fixture/>}</ThemeProvider>);`;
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
      const title = page.locator("h1"),
        sheet = page.locator(".journal-page"),
        scroll = page.locator(".journal-scroll"),
        list = page.getByRole("navigation", { name: "지난 일지" }),
        go = (name: string) => list.getByRole("button", { name }).click(),
        at_ = (text: string) => title.filter({ hasText: text }).waitFor();

      // It opens on today; every day and week is in the list, older days only
      // when their week is open.
      await at_("12월 24일 목요일");
      // Opened, it is brought up to date at once.
      const busy = sheet.getByText("정리 중입니다. 몇 분 걸립니다.");
      await busy.waitFor();
      assert.deepEqual(
        (await list.getByRole("button").allInnerTexts()).map((text) => text.replace(/\s+/g, " ")),
        [
          "오늘 답할 것 1개",
          "번역 앱 12/23",
          "쇼핑몰 12/22",
          "주간 상품 검색을 0.14초로 줄였습니다",
          "23 수 새 모델이 기존보다 정확합니다",
          "22 화 상품 검색이 0.82초에서 0.14초로 빨라졌습니다",
          "주간 모아 보기",
          "16 수 쇼핑몰 문서를 하나로 합쳤습니다",
          "12월 둘째 주 7~13일",
        ],
      );
      // Until it is written: what was asked, and where the project stood.
      const shop = page.getByRole("region", { name: "쇼핑몰" });
      assert.match(await shop.innerText(), /어디까지 왔나\s+검색은 끝났고[^]*다음에 할 것\s+안내 문구 정하기\s+12월 22일 기준\s+나눈 얘기\s+주문 오류\s+9:00\s+“안내 문구를 넣어줘”/);
      const others = page.getByRole("region", { name: "그 밖에 진행 중인 일" });
      assert.match(await others.innerText(), /^그 밖에 진행 중인 일\s+번역 앱\s+새 모델을 쓰기로 했습니다/);
      await shot("today");

      // A day as Claude wrote it.
      await go("상품 검색이 0.82초에서");
      await at_("12월 22일 화요일");
      // Its first lines are known from the list; the rest is read then.
      await sheet.getByText("주문 중복 안내 문구를 무엇으로 할지").waitFor();
      assert.match(await sheet.innerText(), /12월 22일 화요일[^]*이날의 핵심\s+상품 검색이 0\.82초에서 0\.14초로[^]*내가 정할 것\s+주문 중복 안내 문구를 무엇으로 할지/);
      // Each project in the same three columns, side by side in the whole width.
      assert.deepEqual(await shop.getByRole("heading", { level: 3 }).allInnerTexts(), ["어디까지 왔나", "나눈 얘기", "한 일과 결과"]);
      assert.match(await shop.innerText(), /주문 오류\s+9:10~11:40\s+검색이 느린 이유\s+나\s+상품이 많으면 검색이[^]*AI\s+상품 이름을 매번[^]*정한 것\s+상품 이름 색인을[^]*안 풀린 것\s+상품이 열 배가/);
      // Which AI it was, on which server, shows under the pointer.
      await shop.getByTitle("Codex, GPU 서버").getByText("주문 오류").waitFor();
      const fills = await shop.evaluate((e) => {
        const page = e.closest(".journal-scroll")!;
        return (e as HTMLElement).offsetWidth / page.clientWidth;
      });
      assert.ok(fills > 0.94, `the page is filled: ${fills}`);
      assert.match(await shop.innerText(), /안 됨[^]*검색 결과 미리 저장[^]*이유\s+저장해 둔 결과가/);
      assert.match(await shop.innerText(), /검색 시간\s+820 → 140 ms/);
      await shop.getByTitle("근거: bench/result.json").getByText("140 ms").waitFor();
      assert.equal(await shop.locator("figure svg").count(), 2);
      await page.waitForFunction(() => document.querySelector<HTMLImageElement>(".journal-image img")?.naturalWidth === 640);
      await sheet.getByText("12월 22일 23:53 작성").waitFor();
      await shot("day");

      // Its week, on the same page; a day of it leads back.
      await sheet.getByRole("button", { name: "12월 넷째 주" }).click();
      await at_("12월 넷째 주");
      await sheet.getByText("상품 검색을 0.14초로 줄였습니다").waitFor();
      assert.match(await shop.innerText(), /안 됨\s+검색 결과 미리 저장\s+재고 변경을 늦게 따라갔습니다/);
      const daysOf = page.getByRole("region", { name: "날마다" });
      assert.match((await daysOf.innerText()).replace(/\s+/g, " "), /^날마다 21일 월 일지 쓰기 22일 화 .*새 모델을 학습하고 있습니다.* 23일 수 .* 24일 목 안내 문구/);
      await shot("week");

      // One project of all; the choice goes along to the day.
      const filter = page.getByRole("group", { name: "프로젝트 고르기" });
      await filter.getByRole("button", { name: "번역 앱" }).click();
      assert.equal(await shop.count(), 0);
      assert.match((await daysOf.innerText()).replace(/\s+/g, " "), /^날마다 22일 화 새 모델 학습 3시간 40분 23일 수 새 모델 평가 1시간 30분$/);
      await daysOf.getByRole("button", { name: "22일 화" }).click();
      await at_("12월 22일 화요일");
      assert.equal(await shop.count(), 0);
      await sheet.getByText("밤새 돌고 있습니다").waitFor();
      await filter.getByRole("button", { name: "전체" }).click();
      await shop.waitFor();

      // The day before, over an empty week's end; an older week shows its days.
      await page.getByTitle("앞선 날").click();
      await at_("12월 16일 수요일");
      // A week that cannot be read says only that, and comes back by itself.
      unread = "2026-12-07";
      await go("12월 둘째 주");
      await at_("12월 둘째 주");
      const trouble = sheet.getByText("최신 내용을 불러오지 못했습니다. 읽지 못했습니다");
      await trouble.waitFor();
      assert.equal(await sheet.getByText(/아직 정리하지 않았습니다|불러오는 중/).count(), 0);
      unread = "";
      await sheet.getByText("아직 정리하지 않았습니다.").waitFor();
      assert.equal(await trouble.count(), 0);
      // It has no text of its own, so its days are put together.
      assert.match(await page.getByRole("region", { name: "번역 앱" }).innerText(), /첫 화면: 첫 화면이 열립니다/);
      await go("번역 앱을 시작했습니다");
      await sheet.getByText("첫 화면이 열립니다").waitFor();
      assert.equal(await page.getByTitle("앞선 날").count(), 0, "it is the oldest");

      // A project with all its days, the newest first; its name leads there.
      await page.getByRole("region", { name: "번역 앱" }).getByRole("button", { name: "번역 앱" }).click();
      await at_("번역 앱");
      await sheet.getByText("12월 8일부터 3일, AI가 일한 시간 7시간 10분").waitFor();
      assert.match(await page.getByRole("region", { name: "지금 어디까지 왔나" }).innerText(), /새 모델을 쓰기로 했습니다/);
      assert.deepEqual(await sheet.locator(".journal-project h2").allInnerTexts(), ["12월 23일 수", "12월 22일 화", "12월 8일 화"]);
      await shot("place");
      await sheet.getByRole("button", { name: "12월 22일 화" }).click();
      await at_("12월 22일 화요일");
      await go("쇼핑몰 12/22");
      await at_("쇼핑몰");
      await sheet.getByText("상품 이름 색인을 새로 만들기로 했습니다").waitFor();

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
      await go("상품 검색을 0.14초로");
      await sheet.getByRole("button", { name: "글 복사" }).click();
      await sheet.getByRole("button", { name: "복사했습니다" }).waitFor();
      const copied = await page.evaluate(() => (window as any).copied);
      assert.match(copied["text/plain"], /^2026년 12월 넷째 주\n/);
      assert.match(copied["text/html"], /<h1>2026년 12월 넷째 주<\/h1>/);
      await sheet.getByRole("button", { name: "그림 복사" }).first().click();
      await page.waitForFunction(() => (window as any).copied["image/png"] > 1000);

      // Saved as a Word document with its drawings, one day of it.
      await desktop.evaluate(({ session }, target) => {
        (globalThis as any).saved = new Promise((done) =>
          session.defaultSession.on("will-download", (_event, item) => {
            item.setSavePath(target);
            item.once("done", (_done, state) => done([state, item.getFilename(), item.getReceivedBytes()]));
          }),
        );
      }, join(directory, "saved.docx"));
      await go("상품 검색이 0.82초에서");
      await shop.waitFor();
      await sheet.getByRole("button", { name: "Word로 저장" }).click();
      const [state, name, size] = await desktop.evaluate(() => (globalThis as any).saved);
      assert.deepEqual([state, name], ["completed", "2026-12-22 일지.docx"]);
      assert.ok(size > 10_000, `${size}`);

      // What is seldom needed is behind one button. Its files and the same page
      // in a browser are opened by the server.
      const more = page.locator(".act-more"),
        pick = async (name: string) => {
          await more.locator("summary").click();
          await more.getByRole("button", { name, exact: true }).click();
          assert.equal(await more.evaluate((e) => (e as HTMLDetailsElement).open), false);
        };
      await pick("파일 폴더");
      await pick("브라우저로 열기");
      for (let n = 0; n < 50 && opened.length < 2; n++) await page.waitForTimeout(50);
      assert.deepEqual(opened, [journal.readable(), "http://harbor.example/journal"]);
      await pick("설정");
      assert.equal(await page.evaluate(() => (window as any).settings), true);
      await more.locator("summary").click();
      await page.keyboard.press("Escape");
      assert.equal(await more.evaluate((e) => (e as HTMLDetailsElement).open), false);

      // The text of today comes: what does not fit the form is asked for once
      // more. An answer that is being typed stays, and so does a line that was
      // opened.
      await list.getByRole("button").first().click();
      await at_("12월 24일 목요일");
      const typing = sheet.getByLabel("직접 답하기"),
        records = sheet.locator(".journal-records"),
        line = sheet.locator(".journal-task");
      assert.equal(await line.isVisible(), false, "the record is folded");
      await records.getByText("기록 1개").click();
      await line.locator("summary").click();
      await typing.fill("두 줄로");
      await busy.waitFor();
      release();
      await sheet.getByText("안내 문구를 넣었습니다").first().waitFor();
      assert.equal(asked.length, 2);
      await sheet.getByText("15:00까지 정리").waitFor();
      assert.equal(await sheet.getByRole("button", { name: "지금 정리" }).count(), 0, "there is nothing newer");
      assert.match(await shop.innerText(), /옷을 파는 쇼핑몰[^]*주문 중복이 끝났습니다\s+하는 중\s+안내 문구를 확인하고[^]*안내 문구를 둘 곳[^]*정한 것\s+결제 창 안에 두기로[^]*안 풀린 것\s+영어 문구는/);
      assert.match(await page.getByRole("region", { name: "내가 정할 것" }).innerText(), /영어 문구도 넣을지/);
      assert.equal(await typing.inputValue(), "두 줄로");
      assert.equal(await line.evaluate((e) => (e as HTMLDetailsElement).open), true);
      await shot("written");
      // What is asked after that is there at once, in its conversation.
      spans.push([at("2026-12-24", "15:01"), at("2026-12-24", "15:02"), "work"]);
      task.more = ["영어 문구도 넣어줘"];
      now = at("2026-12-24", "15:03");
      await page.evaluate(() => (window as any).again());
      await shop.getByText("15:00 뒤에 시킨 말").waitFor();
      assert.match(await shop.innerText(), /15:01\s+“영어 문구도 넣어줘”/);
      await sheet.getByRole("button", { name: "지금 정리" }).waitFor();

      // Another page says which one is written, until it is.
      gate = new Promise((done) => (release = done));
      await go("상품 검색을 0.14초로");
      await sheet.getByRole("button", { name: "다시 쓰기" }).click();
      await busy.waitFor();
      await go("새 모델이 기존보다 정확합니다");
      const elsewhere = sheet.getByText("12월 넷째 주 일지를 쓰는 중입니다.");
      await elsewhere.waitFor();
      release();
      await elsewhere.waitFor({ state: "detached" });
      await list.getByText("안내 문구까지 끝났습니다").waitFor();
      await list.getByRole("button").first().click();
      await at_("12월 24일 목요일");

      // Nothing spills on a narrow window; there the list is behind a button.
      for (const width of [360, 620, 780, 960, 1300, 1920, 2560]) {
        await desktop.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 900), width);
        await page.waitForFunction((w) => innerWidth === w, width);
        await sheet.getByRole("button", { name: "다른 날" }).waitFor({ state: width > 900 ? "detached" : "visible" });
        if (width === 360) {
          await sheet.getByRole("button", { name: "다른 날" }).click();
          await go("상품 검색이 0.82초에서");
          await at_("12월 22일 화요일");
        }
        const drawn = sheet.locator(".journal-drawing");
        await drawn.first().locator("svg").waitFor();
        const spill = await scroll.evaluate((e) => e.scrollWidth - e.clientWidth);
        assert.ok(spill <= 0, `${width}: ${spill}`);
        // A drawing is no wider than its place, once it follows the window.
        await page.waitForFunction(() =>
          [...document.querySelectorAll<HTMLElement>(".journal-drawing")].every(
            (e) => e.scrollWidth <= e.clientWidth && e.offsetHeight === e.clientHeight,
          ),
        );
        await more.locator("summary").click();
        const menu = (await more.locator("> div").boundingBox())!;
        assert.ok(menu.x >= 0 && menu.x + menu.width <= width, `${width}: ${JSON.stringify(menu)}`);
        await page.keyboard.press("Escape");
      }

      // A window of its own has the list beside the page; its older address
      // still leads there.
      now = at("2026-12-24", "15:30");
      for (const address of ["journal", "today"]) {
        await page.goto(`${base}/?preview=1&page=${address}`);
        await at_("12월 24일 목요일");
        assert.equal(await page.title(), "일지 · Harbor");
      }
      const question = page.getByRole("region", { name: "내가 답할 것" });
      await question.getByText("문구를 어디에 둘까요?").waitFor();
      await list.getByText("답할 것 1개").waitFor();
      await shot("window");
      await question.getByRole("button", { name: "결제 창 안" }).click();
      await question.getByText("답을 보냈습니다.").waitFor();
      assert.deepEqual(answered, [["r1", { text: "", optionId: "1" }]]);
      // In a browser, its conversation opens in a new tab with Harbor.
      await page.evaluate(() => {
        window.open = (address) => {
          (window as any).went = address;
          return null;
        };
      });
      await shop.getByRole("button", { name: "주문 오류" }).click();
      assert.equal(await page.evaluate(() => (window as any).went), "/?focus=t1");
      await more.locator("summary").click();
      assert.deepEqual(await more.getByRole("button").allInnerTexts(), ["파일 폴더", "설정"], "it is a window already");
      assert.deepEqual(errors, []);
    } finally {
      await desktop.close().catch(() => undefined);
      journal.stop();
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  },
);
