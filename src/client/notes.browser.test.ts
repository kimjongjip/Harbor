import test from "node:test";
import assert from "node:assert/strict";
import { copyFile, mkdtemp, mkdir, readdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import express from "express";
import { build } from "esbuild";
import { _electron } from "playwright";
import { NoteStore } from "../server/note-store";
import { Notes } from "../server/notes";
import { createNotesRouter } from "../server/notes-router";
import type { TerminalInfo } from "../shared/types";

test(
  "a terminal asks for its project once, and the notes page shows, corrects, settles and undoes what AIs wrote",
  { skip: process.platform !== "win32", timeout: 120000 },
  async () => {
    const root = resolve(".cache/notes-browser-tests");
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(join(root, "run-"));
    const terminals = [
      { id: "t1", hostId: "gpu", title: "학습 실험", cwd: "/srv/demo", agentKind: "claude", agentSessionId: "s1", agentConnected: true },
      { id: "t2", hostId: "gpu", title: "평가 코드", cwd: "/srv/demo/eval", agentKind: "codex", agentSessionId: "s2", agentConnected: true },
      { id: "t3", hostId: "gpu", title: "셸", cwd: "/srv" },
    ].map((t) => ({ program: "shell", exited: false, integration: "ready", connectionState: "connected", ...t })) as TerminalInfo[];
    const hosts = [{ id: "gpu", name: "서버 1", kind: "ssh", defaultCwd: "/srv", connected: true }];
    // One file is damaged for good, one has a backup.
    const folder = join(directory, "notes");
    const backedUp = new NoteStore(folder).host("gpu", "서버 1").id;
    await mkdir(join(folder, "backup"), { recursive: true });
    await copyFile(join(folder, `${backedUp}.json`), join(folder, "backup", `${backedUp}.json`));
    await writeFile(join(folder, `${backedUp}.json`), '{"id":"');
    await writeFile(join(folder, "brokennote.json"), '{"name":"');
    const notes = new Notes(folder, {
      terminals: () => terminals,
      host: (id) => ({ id, name: "서버 1", kind: "ssh" }),
      probe: async () => ({ root: "/srv/demo", home: "/home/demo" }),
      exists: async () => "missing",
    });
    let tidied = 0;
    const code = `import React,{useEffect,useState}from'react';import{createRoot}from'react-dom/client';
import TerminalWorkspace from'./src/client/TerminalWorkspace';import{NotesPage,NotesSidebar}from'./src/client/Notes';import{NotesContext}from'./src/client/notes-context';import{ThemeProvider}from'./src/client/Theme';import{TypographyProvider}from'./src/client/Typography';
import'./src/client/styles.css';import'./src/client/workspace.css';import'./src/client/themes.css';import'./src/client/harbor.css';
class QuietSocket{constructor(){this.readyState=0;setTimeout(()=>{this.readyState=3;this.onclose?.({code:1006});},10);}send(){}close(){}addEventListener(){}removeEventListener(){}}
window.WebSocket=QuietSocket;
const real=window.fetch.bind(window);
window.fetch=async(input,options)=>String(input).includes('/api/notes')?real(input,options):new Response(JSON.stringify({blocks:[],items:[],timeline:[],notices:[],reports:[]}),{headers:{'Content-Type':'application/json'}});
const terminals=${JSON.stringify(terminals)},hosts=${JSON.stringify(hosts)};
const onError=m=>{window.lastError=m;};
function Fixture(){const[state,setState]=useState();const[id,setId]=useState('');const[active,setActive]=useState('t1');
useEffect(()=>{let last='';const timer=setInterval(async()=>{const text=await(await real('/api/notes-state')).text();if(text!==last){last=text;setState(JSON.parse(text));}},100);return()=>clearInterval(timer);},[]);
const shown=id||state?.notebooks.find(n=>n.kind==='project')?.id||'';
return <NotesContext.Provider value={{state,open:setId}}>
<div className="harbor-app" style={{height:'100vh',display:'flex'}}>
<aside className="harbor-sidebar" style={{width:260,display:'flex',flexDirection:'column'}}><NotesSidebar state={state} selectedId={shown} onSelect={setId} onError={onError}/></aside>
<main style={{flex:1,minWidth:0,display:'flex',flexDirection:'column'}}>
<div style={{height:200,display:'flex',flexDirection:'column'}}><TerminalWorkspace terminals={terminals} hosts={hosts} activeId={active} visible popoutId={null} ready onFocus={setActive} onCloseTerminal={()=>{}} onNew={()=>{}} onFiles={()=>{}} onError={onError} onMessages={()=>{}}/></div>
<div style={{flex:1,minHeight:0,display:'flex'}}><NotesPage id={shown} state={state} hosts={hosts} onSelect={setId} onError={onError}/></div>
</main></div></NotesContext.Provider>;}
createRoot(document.getElementById('root')).render(<ThemeProvider><TypographyProvider><Fixture/></TypographyProvider></ThemeProvider>);`;
    await build({
      stdin: { contents: code, resolveDir: process.cwd(), sourcefile: "notes-fixture.tsx", loader: "tsx" },
      bundle: true,
      outfile: join(directory, "fixture.js"),
      format: "esm",
      external: ["/fonts/*"],
      loader: { ".svg": "dataurl", ".woff": "file", ".woff2": "file", ".ttf": "file" },
      logLevel: "silent",
    });
    const app = express();
    app.get("/api/notes-state", (_req, res) => {
      res.json(notes.summary());
    });
    // Holds the next answer for one address back until it is released.
    const held: { path: string; body?: object; gate: Promise<void>; asked(): void }[] = [];
    const holdNext = (path: string, body?: object) => {
      let release = () => {},
        asked = () => {};
      const gate = new Promise<void>((done) => (release = done));
      const waiting = new Promise<void>((done) => (asked = done));
      held.push({ path, body, gate, asked });
      return { waiting, release };
    };
    app.use("/api/notes", (req, res, next) => {
      const mine = held.find((h) => req.method === "GET" && h.path === req.path);
      if (mine) {
        held.splice(held.indexOf(mine), 1);
        res.json = (body) => {
          const text = JSON.stringify(mine.body || body);
          void mine.gate.then(() => res.type("json").send(text));
          mine.asked();
          return res;
        };
      }
      next();
    });
    app.use("/api/notes", express.json(), createNotesRouter(notes, {
      run: async (id) => {
        tidied++;
        return { at: 1, notebookId: id, ok: true, added: 0, merged: 0, retired: 0, skipped: 0 };
      },
    }, () => "서버 1"));
    app.use("/api", ((error, _req, res, _next) => {
      res.status(error.status || 400).json({ error: error.message });
    }) as express.ErrorRequestHandler);
    app.use("/fonts", express.static(resolve("public/fonts")));
    app.use(express.static(directory));
    app.get("/", (_req, res) =>
      res.type("html").send(
        '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script>',
      ),
    );
    const server = createServer(app);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
    const main = join(directory, "main.cjs");
    await writeFile(
      main,
      `const{app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, "profile"))});app.whenReady().then(()=>new BrowserWindow({show:false,width:1400,height:1000,webPreferences:{contextIsolation:true,sandbox:true,backgroundThrottling:false}}).loadURL(${JSON.stringify(url)}));app.on('window-all-closed',()=>app.quit());`,
    );
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key, value]) => key !== "ELECTRON_RUN_AS_NODE" && value !== undefined,
      ),
    ) as Record<string, string>;
    const shot = async (name: string) => {
      if (process.env.HARBOR_NOTES_SHOTS)
        await page.screenshot({ path: join(process.env.HARBOR_NOTES_SHOTS, `${name}.png`) });
    };
    const desktop = await _electron.launch({ args: [main], env });
    const page = await desktop.firstWindow();
    try {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.setDefaultTimeout(8000);

      // Files that could not be read are said once, and kept.
      await page.getByRole("heading", { name: "프로젝트 노트" }).waitFor();
      const problems = page.locator(".notes-problem");
      const restored = problems.filter({ has: page.getByRole("button", { name: "확인" }) });
      const unreadable = problems.filter({ has: page.getByRole("button", { name: "목록에서 빼기" }) });
      await restored.waitFor();
      await unreadable.getByText("빼도 파일은 이 PC에 남습니다.").waitFor();
      await shot("0-problems");
      await restored.getByRole("button").click();
      await restored.waitFor({ state: "detached" });
      await unreadable.getByRole("button").click();
      await page.waitForFunction(() => !document.querySelector(".notes-problem"));
      assert.ok((await readdir(join(folder, "removed"))).some((name) => name.startsWith("brokennote")));
      // The file with the choices is no notebook that could leave the list.
      notes["stateProblem"] = { id: "state", text: "연결 정보를 읽지 못했습니다." };
      await page.getByText("연결 정보를 읽지 못했습니다.").waitFor();
      assert.equal(await unreadable.count(), 0);
      await restored.getByRole("button").click();
      await restored.waitFor({ state: "detached" });

      // The question waits in the header without covering the terminal.
      const ask = page.locator(".terminal-project.asking").first();
      await ask.waitFor();
      await shot("1-ask");
      // The folder comes from the server; an answer that arrives after the
      // dialog was closed is not shown in another terminal's dialog.
      const latePlace = holdNext("/terminals/t1", { hostId: "gpu", path: "/srv/late" });
      await ask.click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("heading", { name: "프로젝트 선택" }).waitFor();
      await latePlace.waiting;
      await dialog.getByText("서버 1 · 폴더 확인 중…").waitFor();
      await dialog.getByLabel("새 프로젝트 이름").fill("모델");
      assert.ok(await dialog.getByRole("button", { name: "만들기" }).isEnabled());
      await dialog.getByRole("button", { name: "나중에" }).click();
      const terminalTab = (name: string) =>
        page.locator(".terminal-tabs, [role=tablist]").getByText(name, { exact: true }).first();
      await terminalTab("평가 코드").click();
      await page.locator('.terminal-project[aria-label$="평가 코드"]').click();
      await dialog.getByText("서버 1 · /srv/demo", { exact: true }).waitFor();
      latePlace.release();
      await page.waitForTimeout(300);
      assert.equal(await dialog.getByText("/srv/late").count(), 0);
      await dialog.getByRole("button", { name: "나중에" }).click();
      await terminalTab("학습 실험").click();
      await page.locator('.terminal-project[aria-label$="학습 실험"]').click();
      await dialog.getByText("서버 1 · /srv/demo", { exact: true }).waitFor();
      await shot("2-dialog");
      await dialog.getByLabel("새 프로젝트 이름").fill("모델 비교");
      await dialog.getByRole("button", { name: "만들기" }).click();
      await dialog.waitFor({ state: "detached" });
      // The folder inside belongs to it too, so nothing is asked again.
      await page.waitForFunction(() => !document.querySelector(".terminal-project.asking"));
      assert.equal(await page.locator(".terminal-project span").first().innerText(), "모델 비교");
      const id = notes.summary().terminals.t2;
      assert.equal(id, notes.summary().terminals.t1);

      // What AIs write appears by itself.
      const by = (index: number) => notes.author(terminals[index]);
      notes.store.describe(id, "검증 정확도 90% 이상", "평가 데이터는 바꾸지 않는다\n한 실험은 6시간을 넘기지 않는다");
      notes.store.add(id, { kind: "fact", text: "학습은 GPU 한 장에서 두 시간 걸린다", topic: "학습" }, by(0));
      const metric = (value: number) => [{ name: "정확도", value, unit: "%", baseline: 82 }];
      notes.store.add(id, { kind: "trial", text: "학습률 두 배", outcome: "kept", result: "더 빨리 수렴", metrics: metric(86.1), evidence: ["runs/a.json"] }, by(0));
      notes.store.add(id, { kind: "trial", text: "학습률 두 배", outcome: "dropped", reason: "손실이 튐", metrics: metric(71), evidence: ["runs/b.json"] }, by(1));
      notes.store.evidence(id, "T1", { "runs/a.json": "found" });
      notes.store.evidence(id, "T2", { "runs/b.json": "missing" });
      notes.store.add(id, { kind: "post", text: "평가 코드 바꿨습니다. 다시 받으세요." }, by(1));
      notes.store.startWork(id, "배치 크기 실험", by(0));
      await page.getByText("학습은 GPU 한 장에서 두 시간 걸린다").waitFor();
      await page.locator(".notes-work").getByText("배치 크기 실험").waitFor();
      await shot("3-facts");
      await page.getByRole("tab", { name: /시도 기록 2/ }).click();
      await page.getByText("결과가 다른 항목: T1").waitFor();
      assert.equal(await page.locator(".notes-entry .missing").count(), 1);
      await shot("4-trials");
      await page.locator(".notes-entry", { hasText: "runs/a.json" }).getByRole("button", { name: "이것이 맞음" }).click();
      await page.getByRole("tab", { name: /시도 기록 1/ }).waitFor();
      assert.equal(await page.locator(".notes-conflict").count(), 0);

      // Writing, correcting, and undoing by hand.
      await page.getByRole("tab", { name: /알아낸 사실/ }).click();
      // A list asked for before the user's line arrives after it, and the next
      // one is not there yet.
      const lateList = holdNext(`/${id}`);
      const nextList = holdNext(`/${id}`);
      notes.store.add(id, { kind: "post", text: "늦게 도착하는 목록" }, by(1));
      await lateList.waiting;
      await page.getByRole("button", { name: "직접 적기" }).click();
      await page.getByLabel("내용").fill("결과는 runs 폴더에 모은다");
      await page.getByRole("button", { name: "저장" }).click();
      const mine = page.locator(".notes-entry", { hasText: "runs 폴더에 모은다" });
      await mine.waitFor();
      lateList.release();
      await nextList.waiting;
      await page.waitForTimeout(300);
      assert.equal(await mine.count(), 1);
      nextList.release();
      await page.getByRole("tab", { name: /게시판 2/ }).waitFor();
      assert.match(await mine.innerText(), /직접 작성/);
      await mine.hover();
      await mine.getByRole("button", { name: /고치기/ }).click();
      await page.getByLabel("내용").fill("결과는 results 폴더에 모은다");
      await page.getByRole("button", { name: "저장" }).click();
      await page.getByText("결과는 results 폴더에 모은다").waitFor();
      await page.getByRole("tab", { name: "변경 이력" }).click();
      await page.locator(".notes-history li", { hasText: "F2 수정" }).getByRole("button", { name: "되돌리기" }).click();
      await page.locator(".notes-history li.undone").waitFor();
      await shot("5-history");
      await page.getByRole("tab", { name: /알아낸 사실/ }).click();
      await page.getByText("결과는 runs 폴더에 모은다").waitFor();

      // Search looks through every list, the archive included.
      await page.getByLabel("노트에서 찾기").fill("손실이 튐");
      await page.locator(".notes-entry", { hasText: "T2" }).getByRole("button", { name: /되돌리기/ }).waitFor();
      await page.getByLabel("노트에서 찾기").fill("");

      await page.getByRole("button", { name: "지금 정리" }).click();
      await page.waitForFunction(() => !(window as { lastError?: string }).lastError);
      await page.getByRole("button", { name: "노트 설정" }).click();
      await page.getByRole("dialog").getByLabel("시작 시각").fill("05:30");
      await shot("6-settings");
      await page.getByRole("dialog").getByRole("button", { name: "저장" }).click();
      await page.getByRole("dialog").waitFor({ state: "detached" });
      assert.equal(notes.settings.nightAt, 5 * 60 + 30);
      assert.equal(tidied, 1);

      // Lines a server sent that could not be kept stay readable until cleared.
      await notes.receive(
        "gpu",
        ["첫째", "둘째"].map((word, index) => ({
          id: `rejected-${index}`,
          project: "nosuchbook",
          at: Date.now(),
          action: "add",
          note: { kind: "trial", text: `${word} 시도`, outcome: "dropped", reason: "느림" },
        })),
        () => undefined,
      );
      const rejected = page.locator(".notes-rejected li");
      await rejected.nth(1).waitFor();
      assert.match(await rejected.filter({ hasText: "첫째 시도" }).locator("p").innerText(), /첫째 시도[^]*\n[^]*느림/);
      await rejected.first().scrollIntoViewIfNeeded();
      await shot("7-rejected");
      await page.getByRole("button", { name: "모두 지우기" }).click();
      await rejected.first().waitFor({ state: "detached" });
      assert.deepEqual(notes.view().rejected, []);
      await page.getByRole("button", { name: "공통 노트 만들기" }).waitFor();

      // One conversation can stay out.
      holdNext("/terminals/t1", { hostId: "gpu", path: "/home/demo", home: true }).release();
      await page.locator(".terminal-project").first().click();
      await page.getByRole("dialog").getByText("안쪽 폴더에는 적용되지 않습니다.").waitFor();
      await page.getByRole("dialog").getByRole("button", { name: "이 대화만" }).click();
      await page.getByRole("dialog").getByRole("button", { name: "이 대화는 노트 쓰지 않기" }).click();
      await page.locator(".terminal-project.none").first().waitFor();
      assert.equal(notes.summary().chosen.t1, null);

      await page.getByRole("button", { name: "프로젝트 지우기" }).click();
      await page.getByRole("dialog").getByRole("button", { name: "지우기", exact: true }).click();
      await page.getByRole("heading", { name: "프로젝트 노트" }).waitFor();
      assert.deepEqual(notes.store.list().map((n) => n.id), [backedUp]);
      assert.deepEqual(errors, []);
      assert.equal(await page.evaluate(() => (window as { lastError?: string }).lastError), undefined);
    } catch (error) {
      await shot("failed");
      throw error;
    } finally {
      await desktop.close();
      server.closeAllConnections();
      server.close();
    }
  },
);
