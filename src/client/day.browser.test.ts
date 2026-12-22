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
import { Requests } from "../server/requests";
import type { TerminalInfo } from "../shared/types";

test(
  "the page of the day answers questions, shows each piece of work in fixed fields and goes back to earlier days",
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
    let now = noon - 24 * 60 * MIN;
    const day = new DayLog(join(directory, "day"), {
      terminals: () => terminals,
      lastOutput: () => undefined,
      requests: () => requests.list(),
      hostName: () => "이 컴퓨터",
      project: (_host, cwd) => ({ id: cwd, name: cwd.endsWith("shop") ? "쇼핑몰" : "번역 앱" }),
      read: async () => [],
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

    const code = `import React,{useState,useEffect}from'react';import{createRoot}from'react-dom/client';
import{DayPage,DaySidebar,useDay}from'./src/client/DayView';import{ThemeProvider}from'./src/client/Theme';
import'./src/client/styles.css';import'./src/client/workspace.css';import'./src/client/themes.css';import'./src/client/harbor.css';
const get=async p=>{const r=await fetch(p);return r.json()};
function Fixture(){const[date,setDate]=useState('');const[revision,setRevision]=useState();
useEffect(()=>{const timer=setInterval(async()=>setRevision((await get('/summary')).revision),100);return()=>clearInterval(timer)},[]);
const day=useDay(d=>get('/api/day'+(d?'?date='+d:'')),date,revision);
return <div className="harbor-app" style={{height:'100vh',display:'flex'}}><aside className="harbor-sidebar" style={{width:220}}><DaySidebar day={day.day} onDate={setDate}/></aside>
<main className="harbor-content" style={{flex:1,minWidth:0,display:'flex'}}><div className="day-scroll"><DayPage day={day.day} error={day.error} now={day.now} onDate={setDate} open={id=>{window.opened=id}}
answer={async(q,a)=>{const r=await fetch('/respond/'+q.requestId,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(a)});if(!r.ok)throw Error((await r.json()).error)}}/></div></main></div>}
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
      const band = page.getByRole("region", { name: "내가 답해야 하는 것" });
      await band.getByText("안내 문구를 어디에 보여줄까요?").waitFor();
      assert.match((await band.textContent())!, /쇼핑몰, 주문 오류, Claude Code, \d+:\d\d부터 기다림/);
      const title = page.locator("h1");
      assert.equal(await title.innerText(), "내 답을 기다리는 질문이 1개 있습니다");
      const work = page.locator(".day-task").filter({ hasText: "주문이 두 번" });
      assert.match((await work.textContent())!, /^\s*답 기다림/);
      await shot("question");
      await band.getByRole("button", { name: "알림 줄" }).click();
      await band.getByText("안내 문구를 어디에 보여줄까요?").waitFor({ state: "detached" });
      assert.equal(requests.result("t1", ask.id).answer?.text, "알림 줄");
      set("t1", { agentState: "working", screenWorking: true });
      day.watch();
      await page.getByText("지금 답할 것은 없습니다.").waitFor();
      assert.equal(await title.innerText(), "지금 AI 하나가 일하고 있습니다");
      await page.waitForFunction(() => /^\s*진행 중/.test(document.querySelector(".day-task")?.textContent || ""));

      // One line per piece of work: state, name, result, number, time.
      const search = page.locator(".day-task").filter({ hasText: "상품 검색 속도" });
      assert.equal(
        await search.locator("summary").innerText().then((text) => text.replace(/\s+/g, " ")),
        "끝남 상품 검색 속도 색인을 새로 만들었습니다 검색 시간 820 → 140 ms 50분",
      );
      assert.equal(await search.getByText("상품 검색이 느린데").isVisible(), false);
      await search.locator("summary").click();
      const more = search.locator(".day-more");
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
      assert.equal(await page.getByText("이게 뭐야?").first().isVisible(), false);
      await page.getByText("짧은 대화 1개").click();
      await page.getByText("이게 뭐야?").first().waitFor();
      await shot("work");

      // The harbour: one boat per conversation, and a press opens it.
      const harbor = page.locator(".scene svg").first(),
        boats = page.locator(".scene-press");
      assert.equal(await boats.count(), 3);
      assert.equal(await page.locator(".scene-boat:not(.still)").count(), 1, "one is at work");
      assert.match((await harbor.getAttribute("aria-label"))!, /느린 검색 \(Codex\) 12:00~12:50\./);
      await page.getByRole("button", { name: "느린 검색 대화 열기" }).click();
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
      await page.waitForFunction(() =>
        / 답 기다림/.test(document.querySelector(".scene svg")?.getAttribute("aria-label") || ""),
      );
      assert.equal(await page.locator(".scene-lamp").count(), 1);

      // Several answers, and words of one's own.
      const both = requests.createNative("t1", {
        title: "포함할 것", question: "무엇을 넣을까요?", multi: true,
        options: [{ id: "1", label: "표" }, { id: "2", label: "그림" }, { id: "3", label: "목차" }],
      });
      day.watch();
      day.end("none", "none");
      day.prompt("t3", { sessionId: "s3", provider: "antigravity", text: "새 버전을 올려줘" });
      const card = band.locator(".day-question").filter({ hasText: "무엇을 넣을까요?" });
      await card.getByRole("button", { name: "표" }).click();
      await card.getByRole("button", { name: "목차" }).click();
      await card.getByLabel("직접 답하기").fill("부록도");
      await card.getByRole("button", { name: "보내기" }).click();
      await card.waitFor({ state: "detached" });
      assert.equal(requests.result("t1", both.id).answer?.text, "표, 목차, 부록도");

      // One project at a time.
      await page.getByRole("button", { name: "번역 앱" }).click();
      assert.equal(await boats.count(), 1);
      assert.equal(await page.getByText("상품 검색 속도").count(), 0);
      await page.getByRole("button", { name: "전체" }).click();

      // Nothing spills on a narrow window.
      for (const width of [390, 560, 1200]) {
        await desktop.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 900), width);
        await page.waitForFunction((w) => innerWidth === w, width);
        const spill = await page.locator(".day-scroll").evaluate((e) => e.scrollWidth - e.clientWidth);
        assert.ok(spill <= 0, `${width}: ${spill}`);
      }

      // Yesterday is still there, and no question belongs to it.
      await page.getByRole("button", { name: "앞선 날" }).click();
      await page.getByText("세 문서를 하나로 합쳤습니다").waitFor();
      assert.equal(await band.count(), 0);
      await shot("yesterday");
      await page.getByRole("button", { name: "다음 날" }).click();
      await page.getByText("상품 검색 속도").first().waitFor();
      assert.deepEqual(errors, []);
    } finally {
      await desktop.close().catch(() => undefined);
      day.close();
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  },
);
