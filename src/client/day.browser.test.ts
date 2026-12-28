import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import express from "express";
import { build } from "esbuild";
import { _electron } from "playwright";
import { DayLog } from "../server/day-log";
import { createDayRouter } from "../server/day-router";
import { Journal, type JournalDependencies } from "../server/journal";
import { createJournalRouter } from "../server/journal-router";
import { Requests } from "../server/requests";
import type { TerminalInfo } from "../shared/types";

test(
  "today's page answers questions, shows each piece of work in fixed fields and goes back to earlier days",
  { skip: process.platform !== "win32", timeout: 90000 },
  async () => {
    const root = resolve(".cache/day-browser-tests");
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(join(root, "run-"));
    const S = 1000,
      MIN = 60 * S;
    let terminals = [
      { id: "t1", title: "주문 오류", cwd: "/work/shop", agentKind: "claude", agentSessionId: "s1", agentState: "working", screenWorking: true },
      { id: "t2", title: "느린 검색", cwd: "/work/shop", agentKind: "codex", agentSessionId: "s2" },
      { id: "t3", title: "배포 점검", cwd: "/work/translate", agentKind: "antigravity", agentSessionId: "s3" },
    ].map((t) => ({ hostId: "local", exited: false, connectionState: "connected", ...t })) as TerminalInfo[];
    const set = (id: string, more: Partial<TerminalInfo>) =>
      (terminals = terminals.map((t) => (t.id === id ? { ...t, ...more } : t)));
    const requests = new Requests(directory, {
      terminal: (id) => terminals.find((t) => t.id === id),
      host: () => ({ id: "local", name: "이 컴퓨터" }),
    });
    // Noon, whatever the time is now: the page needs one whole day behind it.
    const noon = new Date().setHours(12, 0, 0, 0);
    let now = noon - 24 * 60 * MIN,
      nightAt = 1430;
    const day = new DayLog(join(directory, "day"), {
      terminals: () => terminals,
      lastOutput: () => undefined,
      requests: () => requests.list(),
      hostName: () => "이 컴퓨터",
      project: (_host, cwd) => ({ id: cwd, name: cwd.endsWith("shop") ? "쇼핑몰" : "번역 앱" }),
      read: async () => [],
      doing: (id) => (id === "t1" ? "주문 번호를 먼저 만들게 고치는 중" : undefined),
      clock: () => now,
    });
    requests.on("change", () => day.watch());
    const from = { hostId: "local", cwd: "/work/shop" };
    const pass = (ms: number) => {
      for (const end = now + ms; now < end; ) {
        now = Math.min(end, now + 10 * S);
        day.watch();
      }
    };
    day.prompt("t1", { sessionId: "s1", provider: "claude", text: "문서를 정리해줘" });
    pass(20 * MIN);
    day.result("t1", { title: "문서 정리", text: "세 문서를 하나로 합쳤습니다", outcome: "done" }, from);
    day.end("t1", "s1");
    now = noon;
    set("t1", { agentState: "idle", screenWorking: false });
    set("t2", { agentState: "working" });
    day.prompt("t2", { sessionId: "s2", provider: "codex", text: "상품 검색이 느린데 원인을 찾아서 빠르게 해줘" });
    pass(50 * MIN);
    day.tool("t2", "s2", { file: "/work/shop/search/query.ts", checks: [{ text: "npm test", ok: true }, { text: "npm run lint", ok: false }, { text: "make" }] });
    day.result("t2", { title: "상품 검색 속도", text: "색인을 새로 만들었습니다", outcome: "done", number: { name: "검색 시간", value: 140, from: 820, unit: "ms", evidence: "/work/shop/bench.json" } }, from);
    day.end("t2", "s2");
    set("t2", { agentState: "idle" });
    day.prompt("t3", { sessionId: "s3", provider: "antigravity", text: "이게 뭐야?" });
    pass(30 * S);
    day.end("t3", "s3");
    set("t1", { agentState: "working", screenWorking: true });
    day.prompt("t1", { sessionId: "s1", provider: "claude", text: "주문이 두 번 들어가는 문제를 고쳐줘" });
    pass(30 * MIN);
    day.end("t2", "s2");
    set("t1", { agentState: "waiting", screenWorking: false });
    const ask = requests.createNative("t1", {
      title: "문구 위치", question: "안내 문구를 어디에 보여줄까요?",
      options: [{ id: "1", label: "결제 창 안", description: "바로 보임" }, { id: "2", label: "알림 줄" }],
    });
    day.watch();

    const journal = new Journal(join(directory, "journal"), {
      settings: () => ({ remind: true, journal: true, tidy: true, nightAt, tidyProvider: "claude" }),
      recordedDays: () => day.dates(),
      brief: (date: string) => day.brief(date),
      projectName: () => undefined,
      tasks: () => [],
      clock: () => now,
    } as unknown as JournalDependencies);

    const code = `import React,{useState,useEffect}from'react';import{createRoot}from'react-dom/client';
import{JournalPage,JournalList,useJournal}from'./src/client/Journal';import{journalActions,journalLoad}from'./src/client/journal-client';
import{setToken}from'./src/client/api';import{ThemeProvider}from'./src/client/Theme';
import'./src/client/styles.css';import'./src/client/workspace.css';import'./src/client/themes.css';import'./src/client/harbor.css';
const get=async p=>{const r=await fetch(p);return r.json()};
function Fixture(){const[live,setLive]=useState();
useEffect(()=>{const timer=setInterval(async()=>setLive(await get('/summary')),100);return()=>clearInterval(timer)},[]);
const journal=useJournal(journalLoad,{day:live?.revision,live});window.again=journal.again;
return <div className="harbor-app" style={{height:'100vh',display:'flex'}}><aside className="harbor-sidebar" style={{width:220}}><JournalList journal={journal}/></aside>
<main className="harbor-content" style={{flex:1,minWidth:0,display:'flex'}}><div className="journal-scroll"><JournalPage journal={journal} image={journalLoad.image} listed open={id=>{window.opened=id}}
actions={{...journalActions,settings:()=>{}}}
answer={async(q,a)=>{const r=await fetch('/respond/'+q.requestId,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(a)});if(!r.ok)throw Error((await r.json()).error)}}/></div></main></div>}
setToken('fixture-token');
createRoot(document.getElementById('root')).render(<ThemeProvider><Fixture/></ThemeProvider>);`;
    await build({
      stdin: { contents: code, resolveDir: process.cwd(), sourcefile: "day-fixture.tsx", loader: "tsx" },
      bundle: true,
      outfile: join(directory, "fixture.js"),
      format: "esm",
      external: ["/fonts/*"],
      loader: { ".svg": "dataurl", ".woff": "file", ".woff2": "file", ".ttf": "file" },
      logLevel: "silent",
    });
    const app = express();
    app.use("/api/day", createDayRouter(day));
    app.use("/api/journal", createJournalRouter(journal).router);
    app.get("/summary", (_req, res) => void res.json(day.summary()));
    app.post("/respond/:id", express.json(), (req, res) => {
      try {
        res.json(requests.respond(req.params.id, req.body));
      } catch (error) {
        res.status(400).json({ error: (error as Error).message });
      }
    });
    app.use("/fonts", express.static(resolve("public/fonts")));
    app.use(express.static(directory));
    app.get("/", (_req, res) =>
      void res.type("html").send(
        '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script>',
      ),
    );
    const server = createServer(app).listen(0, "127.0.0.1");
    await once(server, "listening");
    const main = join(directory, "main.cjs");
    await writeFile(
      main,
      `const{app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, "profile"))});app.whenReady().then(()=>new BrowserWindow({show:false,width:1200,height:1000,useContentSize:true,webPreferences:{contextIsolation:true,sandbox:true,backgroundThrottling:false}}).loadURL('http://127.0.0.1:${(server.address() as { port: number }).port}/'));app.on('window-all-closed',()=>app.quit());`,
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
          await page.screenshot({ path: join(process.env.HARBOR_DAY_SHOTS, `${name}.png`) });
      };

      // The question is first, and one press answers it.
      const band = page.getByRole("region", { name: "내가 답할 것" });
      await band.getByText("안내 문구를 어디에 보여줄까요?").waitFor();
      assert.match((await band.textContent())!, /쇼핑몰, 주문 오류.*\d+:\d\d부터/);
      assert.doesNotMatch((await band.textContent())!, /Claude Code/);
      const title = page.locator(".journal-title"),
        list = page.getByRole("navigation", { name: "지난 일지" });
      assert.match(await title.innerText(), /^\d+월 \d+일 .요일\s+오늘, /);
      // The list says it for the other pages; here the question itself stands below.
      await list.getByText("답할 것 1개").waitFor();
      assert.doesNotMatch(await title.innerText(), /답할 것|작업 중/);
      await page.getByText("기록 3개").click();
      const work = page.locator(".journal-task").filter({ hasText: "주문이 두 번" });
      assert.match((await work.textContent())!, /^\s*답 기다림/);
      await shot("question");
      await band.getByRole("button", { name: "알림 줄" }).click();
      await band.getByText("안내 문구를 어디에 보여줄까요?").waitFor({ state: "detached" });
      assert.equal(requests.result("t1", ask.id).answer?.text, "알림 줄");
      set("t1", { agentState: "working", screenWorking: true });
      day.watch();
      await list.getByText("작업 중 1개").waitFor();
      // Nothing to answer, nothing to say about it.
      await band.waitFor({ state: "detached" });
      await page.waitForFunction(() => /^\s*진행 중/.test(document.querySelector(".journal-task")?.textContent || ""));
      // What goes on now, in its AI's words; what I asked is behind them, and a
      // press opens it.
      const going = page.getByRole("region", { name: "지금 하는 중" }),
        flat = async (of: { innerText(): Promise<string> }) => (await of.innerText()).replace(/\s+/g, " ");
      assert.equal(
        await flat(going),
        "지금 하는 중 진행 중 주문 번호를 먼저 만들게 고치는 중 쇼핑몰, 주문 오류 30분째",
      );
      assert.equal(
        await going.getByTitle("“주문이 두 번 들어가는 문제를 고쳐줘”").innerText(),
        "주문 번호를 먼저 만들게 고치는 중",
      );
      await going.getByRole("button").click();
      assert.equal(await page.evaluate(() => (window as any).opened), "t1");

      // One line per piece of work: state, name, result, number, time.
      const search = page.locator(".journal-task").filter({ hasText: "상품 검색 속도" });
      assert.equal(
        await search.locator("summary").innerText().then((text) => text.replace(/\s+/g, " ")),
        "끝남 상품 검색 속도 색인을 새로 만들었습니다 검색 시간 820 → 140 ms 50분",
      );
      assert.equal(await search.getByText("상품 검색이 느린데").isVisible(), false);
      await search.locator("summary").click();
      const more = search.locator(".journal-facts");
      const fields = await more.locator("dl").innerText();
      for (const text of ["상품 검색이 느린데 원인을 찾아서 빠르게 해줘", "Codex, 느린 검색, 이 컴퓨터", "12:00~12:50", "npm test", "search/query.ts", "/work/shop/bench.json"])
        assert.ok(fields.includes(text), `${text} in ${fields}`);
      assert.deepEqual(
        await more.locator("dd svg").evaluateAll((all) => all.map((e) => e.getAttribute("aria-label"))),
        ["통과", "실패", "통과했는지 알 수 없음"],
      );
      await more.getByRole("button", { name: "이 대화 열기" }).click();
      assert.equal(await page.evaluate(() => (window as any).opened), "t2");
      // Talk that changed nothing stays folded.
      const talk = page.locator(".journal-records").getByText("이게 뭐야?").first();
      assert.equal(await talk.isVisible(), false);
      await page.getByText("짧은 대화 1개").click();
      await talk.waitFor();
      await shot("work");

      // A sheet for each project: when it was worked on, what I asked for in
      // each conversation, and what came out.
      const projects = page.locator(".journal-project"),
        shop = page.getByRole("region", { name: "쇼핑몰" });
      assert.equal(await projects.count(), 2);
      await shop.getByRole("img", { name: /^12:00~12:50 일함, 12:50~13:20 일함/ }).waitFor();
      const shopText = await flat(shop);
      for (const text of [
        "느린 검색 12:00 “상품 검색이 느린데 원인을 찾아서 빠르게 해줘”",
        "주문 오류 12:50 “주문이 두 번 들어가는 문제를 고쳐줘”",
        "한 일과 결과 끝남 상품 검색 속도 색인을 새로 만들었습니다 나온 숫자 검색 시간 820 → 140 ms",
      ])
        assert.ok(shopText.includes(text), `${text} in ${shopText}`);
      // Which AI it was and where a number comes from show under the pointer.
      await shop.getByTitle("이 대화 열기 (Codex)").getByText("느린 검색").waitFor();
      await shop.getByTitle(/^근거: \/work\/shop\/bench\.json/).getByText("140 ms").waitFor();
      await page.evaluate(() => delete (window as any).opened);
      await shop.getByRole("button", { name: "느린 검색" }).click();
      assert.equal(await page.evaluate(() => (window as any).opened), "t2");
      now += 2 * MIN;
      set("t1", { agentState: "waiting", screenWorking: false });
      day.asking("t1", "s1", { text: "계획대로 진행할까요?", options: [] });
      day.watch();
      // Only its own terminal can answer this one.
      await band.getByRole("button", { name: "터미널에서 답하기" }).click();
      assert.equal(await page.evaluate(() => (window as any).opened), "t1");
      now += 10 * MIN;
      day.watch();
      await going.getByText("답 기다림").waitFor();
      await shop.getByRole("img", { name: /답을 기다림$/ }).waitFor();

      // Several answers, and words of one's own.
      const both = requests.createNative("t1", {
        title: "포함할 것", question: "무엇을 넣을까요?", multi: true,
        options: [{ id: "1", label: "표" }, { id: "2", label: "그림" }, { id: "3", label: "목차" }],
      });
      day.watch();
      day.end("none", "none");
      day.prompt("t3", { sessionId: "s3", provider: "antigravity", text: "새 버전을 올려줘" });
      const card = band.locator(".journal-question").filter({ hasText: "무엇을 넣을까요?" });
      await card.getByRole("button", { name: "표" }).click();
      await card.getByRole("button", { name: "목차" }).click();
      await card.getByLabel("직접 답하기").fill("부록도");
      await card.getByRole("button", { name: "보내기" }).click();
      await card.waitFor({ state: "detached" });
      assert.equal(requests.result("t1", both.id).answer?.text, "표, 목차, 부록도");

      // One project at a time.
      const filter = page.getByRole("group", { name: "프로젝트 고르기" });
      await filter.getByRole("button", { name: "번역 앱" }).click();
      assert.equal(await projects.count(), 1);
      assert.equal(await page.locator(".journal-page").getByText("상품 검색 속도").count(), 0);
      await band.getByText("계획대로 진행할까요?").waitFor();
      await filter.getByRole("button", { name: "전체" }).click();

      const fits = async (name: string) => {
        for (const width of [390, 560, 1200]) {
          await desktop.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 900), width);
          await page.waitForFunction((w) => innerWidth === w, width);
          const [spill, ...who] = await page.locator(".journal-scroll").evaluate((e) => {
            const edge = e.getBoundingClientRect().left + e.clientWidth + 0.5;
            return [
              e.scrollWidth - e.clientWidth,
              ...[...e.querySelectorAll("*")]
                .filter((one) => one.getBoundingClientRect().right > edge)
                .map((one) => `${one.tagName} ${one.className} ${one.textContent?.slice(0, 20)}`),
            ] as [number, ...string[]];
          });
          assert.ok(spill <= 0, `${width}: ${spill} ${who.join("; ")}`);
          await shot(`${name}-${width}`);
        }
      };
      // Nothing spills on a narrow window.
      await fits("work");

      // Yesterday is still there, and no question belongs to it.
      await list.getByRole("button", { name: "문서 정리" }).click();
      await page.getByText("세 문서를 하나로 합쳤습니다").first().waitFor();
      assert.equal(await band.count(), 0);
      assert.doesNotMatch(await title.innerText(), /오늘/);
      await title.getByText("아직 정리하지 않았습니다.").waitFor();
      await shot("yesterday");
      const write = page.getByRole("button", { name: "지금 쓰기" });
      assert.equal(await write.count(), 1);
      // Work after the nightly hour belongs to the next day's page: nothing
      // can be written here.
      nightAt = 12 * 60;
      await page.evaluate(() => (window as any).again());
      await page.getByText("뒤에 한 일은 다음 날 일지에 들어갑니다.").waitFor();
      assert.equal(await write.count(), 0);
      nightAt = 1430;
      await page.evaluate(() => (window as any).again());
      await write.waitFor();
      await page.getByTitle("다음 날").click();
      await page.locator(".journal-page").getByText("상품 검색 속도").first().waitFor();
      await title.getByText("아직 정리하지 않았습니다.").waitFor();
      assert.equal(
        await title.getByRole("button", { name: "지금 정리" }).getAttribute("title"),
        "누르지 않아도 한 시간 안에 정리합니다.",
      );

      // Midnight: the page becomes that of the new day, and a half typed answer
      // stays in its field.
      requests.createNative("t1", {
        title: "더 적을 것", question: "보고서에 무엇을 더 적을까요?", multi: true,
        options: [{ id: "1", label: "없음" }, { id: "2", label: "비용" }],
      });
      day.watch();
      const typing = band.locator(".journal-question").filter({ hasText: "무엇을 더 적을까요?" }).getByLabel("직접 답하기");
      await typing.fill("두 줄로");
      now = new Date(noon).setHours(24, 1);
      day.watch();
      await page.evaluate(() => (window as any).again());
      await title.getByText(`${new Date(now).getMonth() + 1}월 ${new Date(now).getDate()}일`).waitFor();
      await title.getByText(/^오늘, /).waitFor();
      assert.equal(await typing.inputValue(), "두 줄로");
      assert.equal(await typing.evaluate((e) => e === document.activeElement), true);
      await band.getByRole("button", { name: "보내기" }).click();
      await typing.waitFor({ state: "detached" });

      // A team is one thing I asked for. What its AIs gave each other to do is
      // told below its result, never as words of mine.
      const midnight = new Date(noon).setHours(24),
        goal = { text: "검색이 너무 느려. 빠르게 해 줘", at: midnight - 20 * MIN };
      const team = {
        teamId: "11111111-2222-4333-8444-555555555555", title: "검색을 빠르게", hostId: "local", cwd: "/work/shop",
        provider: "codex" as const, outcome: "done" as const, files: ["/work/shop/search/index.ts"],
      };
      now = midnight + 30 * MIN;
      const count = `기록 ${day.view().tasks.length + 1}개`;
      day.record({ ...team, taskId: "T1", ask: "상품 이름 색인 만들기", result: "이름마다 색인이 있습니다.", startedAt: midnight + 10 * MIN, endedAt: now }, [], goal);
      await page.getByText(count, { exact: true }).waitFor();
      const made = shop.locator(".journal-work").filter({ hasText: "검색을 빠르게" });
      assert.match(await flat(made), /^진행 중 팀 · 검색을 빠르게 나눠 한 일 상품 이름 색인 만들기: 이름마다 색인이 있습니다\.$/);
      assert.match(await flat(going), /진행 중 “검색이 너무 느려\. 빠르게 해 줘” 쇼핑몰, 팀 · 검색을 빠르게 50분째/);
      const { month, day: date } = { month: new Date(goal.at).getMonth() + 1, day: new Date(goal.at).getDate() },
        talked = shop.locator(".journal-chat").filter({ hasText: "팀 · 검색을 빠르게" });
      assert.equal(await flat(talked), `팀 · 검색을 빠르게 ${month}월 ${date}일 “${goal.text}”`);
      await shot("team-working");
      now += 5 * MIN;
      day.record({ ...team, taskId: "T2", ask: "자주 찾는 말 먼저 보기", result: "표를 만들었습니다.", startedAt: midnight + 12 * MIN, endedAt: now }, [], goal);
      day.record({ ...team, taskId: "team", ask: goal.text, result: "검색이 40배 빨라졌습니다.", startedAt: goal.at, endedAt: now });
      await talked.getByText("검색이 40배 빨라졌습니다.").waitFor();
      assert.equal(await flat(talked), `팀 · 검색을 빠르게 ${month}월 ${date}일 “${goal.text}” 0:35 검색이 40배 빨라졌습니다.`);
      assert.equal(
        await flat(made),
        "끝남 검색을 빠르게 검색이 40배 빨라졌습니다. 나눠 한 일 상품 이름 색인 만들기: 이름마다 색인이 있습니다. 자주 찾는 말 먼저 보기: 표를 만들었습니다.",
      );
      assert.equal(await going.getByText("검색을 빠르게").count(), 0);
      await page.getByText(count, { exact: true }).waitFor();
      const whole = page.locator(".journal-task").filter({ hasText: "검색을 빠르게" });
      assert.equal(await whole.count(), 1, "one line of the record");
      await page.locator(".journal-records > summary").click();
      await whole.locator("summary").click();
      assert.match(
        await flat(whole.locator("dl")),
        /^시킨 말 검색이 너무 느려\. 빠르게 해 줘 나눠 한 일 상품 이름 색인 만들기: .* 한 팀 팀 · 검색을 빠르게, 이 컴퓨터 시각 0:10~0:35 바뀐 파일 search\/index\.ts$/,
      );
      await fits("team");
      assert.deepEqual(errors, []);
    } finally {
      await desktop.close().catch(() => undefined);
      day.close();
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  },
);
