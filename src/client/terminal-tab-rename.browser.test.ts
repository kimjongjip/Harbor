import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import express from "express";
import { build } from "esbuild";
import { _electron } from "playwright";

test(
  "a terminal tab is renamed in place by double-click or F2, and Esc or an empty name keeps it",
  { skip: process.platform !== "win32", timeout: 90000 },
  async () => {
    const root = resolve(".cache/tab-rename-browser-tests");
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(join(root, "run-"));
    const code = `import React,{useState}from'react';import{createRoot}from'react-dom/client';
import TerminalWorkspace from'./src/client/TerminalWorkspace';import{ThemeProvider}from'./src/client/Theme';import{TypographyProvider}from'./src/client/Typography';
import'./src/client/styles.css';import'./src/client/themes.css';import'./src/client/harbor.css';
localStorage.clear();
class QuietSocket{constructor(){this.readyState=0;setTimeout(()=>{this.readyState=3;this.onclose?.({code:1006});},10);}send(){}close(){}addEventListener(){}removeEventListener(){}}
window.WebSocket=QuietSocket;
const terminal=(id,title)=>({id,hostId:'local',title,cwd:'/fixture',program:'shell',exited:false,integration:'unavailable',connectionState:'connected'});
window.renames=[];
function Fixture(){const[terminals,setTerminals]=useState([terminal('t1','compiler 1'),terminal('t2','compiler 2')]);const[active,setActive]=useState('t1');
window.fetch=async(input,options)=>{const url=String(input);const m=/\\/api\\/terminals\\/(t\\d)\\/rename$/.exec(url);
if(m){const body=JSON.parse(options.body);window.renames.push([m[1],body.title]);
// The new name arrives by the change event a moment after the reply.
setTimeout(()=>setTerminals(list=>list.map(t=>t.id===m[1]?{...t,title:body.title}:t)),400);
return new Response(JSON.stringify(terminal(m[1],body.title)),{headers:{'Content-Type':'application/json'}});}
return new Response(JSON.stringify({blocks:[],items:[],timeline:[],notices:[],reports:[]}),{headers:{'Content-Type':'application/json'}});};
return <TerminalWorkspace terminals={terminals} hosts={[{id:'local',name:'compiler',kind:'local',defaultCwd:'/fixture',connected:true}]} activeId={active} visible popoutId={null} ready onFocus={id=>{setActive(id);requestAnimationFrame(()=>document.querySelector('[data-terminal-id="'+id+'"] .xterm-helper-textarea')?.focus({preventScroll:true}));}} onCloseTerminal={()=>{}} onNew={()=>{}} onFiles={()=>{}} onError={m=>{window.lastError=m;}} onMessages={()=>{}}/>;}
createRoot(document.getElementById('root')).render(<ThemeProvider><TypographyProvider><div className="harbor-app" style={{height:'100vh',display:'flex',flexDirection:'column'}}><Fixture/></div></TypographyProvider></ThemeProvider>);`;
    await build({
      stdin: {
        contents: code,
        resolveDir: process.cwd(),
        sourcefile: "tab-rename-fixture.tsx",
        loader: "tsx",
      },
      bundle: true,
      outfile: join(directory, "fixture.js"),
      format: "esm",
      external: ["/fonts/*"],
      loader: { ".woff": "file", ".woff2": "file", ".ttf": "file" },
      logLevel: "silent",
    });
    const app = express();
    app.use("/fonts", express.static(resolve("public/fonts")));
    app.use(express.static(directory));
    app.get("/", (_req, res) =>
      res
        .type("html")
        .send(
          '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script>',
        ),
    );
    const server = createServer(app);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const main = join(directory, "main.cjs");
    await writeFile(
      main,
      `const{app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, "profile"))});app.whenReady().then(()=>new BrowserWindow({show:false,width:1200,height:760,webPreferences:{contextIsolation:true,sandbox:true,backgroundThrottling:false}}).loadURL('http://127.0.0.1:${(server.address() as { port: number }).port}'));app.on('window-all-closed',()=>app.quit());`,
    );
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key, value]) => key !== "ELECTRON_RUN_AS_NODE" && value !== undefined,
      ),
    ) as Record<string, string>;
    let desktop: Awaited<ReturnType<typeof _electron.launch>> | undefined;
    try {
      desktop = await _electron.launch({ args: [main], env });
      const page = await desktop.firstWindow();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const tab = (name: string) =>
        page.locator(".terminal-tab > button", { hasText: name });
      const renames = () => page.evaluate(() => (window as any).renames);
      await tab("compiler 1").waitFor();

      // Double-click: the name is selected, typing replaces it, Enter saves.
      await tab("compiler 1").dblclick();
      const field = page.getByLabel("탭 이름: compiler 1", { exact: true });
      await field.waitFor();
      assert.equal(
        await field.evaluate(
          (e) => (e as HTMLInputElement).selectionEnd! - (e as HTMLInputElement).selectionStart!,
        ),
        "compiler 1".length,
      );
      assert.equal(
        await page.locator('.terminal-tab[data-terminal-tab="t1"]').getAttribute("draggable"),
        "false",
      );
      await page.keyboard.type("컴파일러 빌드");
      await page.keyboard.press("Enter");
      // Until the new name comes back, the field keeps it: the old one never returns.
      assert.equal(await tab("compiler 1").count(), 0);
      assert.equal(await field.inputValue(), "컴파일러 빌드");
      await tab("컴파일러 빌드").waitFor();
      assert.equal(await page.locator(".terminal-title-input").count(), 0);
      assert.deepEqual(await renames(), [["t1", "컴파일러 빌드"]]);

      // F2 on the focused tab opens the field; Esc keeps the old name.
      await tab("compiler 2").focus();
      await page.keyboard.press("F2");
      await page.getByLabel("탭 이름: compiler 2", { exact: true }).waitFor();
      await page.keyboard.type("임시");
      await page.keyboard.press("Escape");
      await tab("compiler 2").waitFor();
      // An empty name is not saved either.
      await tab("compiler 2").dblclick();
      await page.keyboard.press("Backspace");
      await page.keyboard.press("Enter");
      await tab("compiler 2").waitFor();
      assert.deepEqual(await renames(), [["t1", "컴파일러 빌드"]]);

      // Leaving the field saves, like other in-place editors.
      await tab("compiler 2").dblclick();
      await page.keyboard.type("로그 보기");
      await page.locator(".terminal-toolbar").first().click({ position: { x: 5, y: 5 } }).catch(async () => {
        await page.mouse.click(600, 700);
      });
      await tab("로그 보기").waitFor();
      assert.deepEqual(await renames(), [
        ["t1", "컴파일러 빌드"],
        ["t2", "로그 보기"],
      ]);

      // With split panes, a pane's name is renamed from its header too.
      await page.getByTitle("2분할 보기", { exact: true }).click();
      const header = page.locator(".terminal-card-title b", { hasText: "컴파일러 빌드" });
      // The fixture lacks the app shell, so its toolbar overlaps the header.
      await header.dispatchEvent("dblclick");
      await page.getByLabel("탭 이름: 컴파일러 빌드", { exact: true }).waitFor();
      await page.keyboard.type("빌드 서버");
      await page.keyboard.press("Enter");
      await page.locator(".terminal-card-title b", { hasText: "빌드 서버" }).waitFor();
      await tab("빌드 서버").waitFor();
      assert.equal((await renames()).length, 3);
      assert.equal(await page.evaluate(() => (window as any).lastError), undefined);
      await page.screenshot({ path: join(directory, "renamed.png") });
      assert.deepEqual(errors, []);
    } finally {
      await desktop?.close();
      server.close();
    }
  },
);
