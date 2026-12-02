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
  "a pasted path keeps the reader, and a native menu keeps reply markers typeset on the real terminal",
  { skip: process.platform !== "win32", timeout: 90000 },
  async () => {
    const root = resolve(".cache/reader-menu-browser-tests");
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(join(root, "run-"));
    const text = [
      "# 조판된 답변",
      "",
      "이 답변은 **조판 층**으로 그려집니다.",
      "",
      ...Array.from({ length: 6 }, (_, i) => `- 항목 ${i + 1}`),
    ].join("\n");
    const code = `
import React,{useEffect,useRef,useState}from'react';import{createRoot}from'react-dom/client';
import{Terminal}from'@xterm/xterm';import'@xterm/xterm/css/xterm.css';
import{TerminalReader}from'./src/client/TerminalReader';
import{TypographyProvider}from'./src/client/Typography';import{ThemeProvider}from'./src/client/Theme';
import'./src/client/styles.css';import'./src/client/themes.css';import'./src/client/rich-content.css';import'./src/client/typography.css';
Object.defineProperty(document,'visibilityState',{get:()=>'visible'});
window.harborDesktop={workspaceTabs:()=>({})};
const text=${JSON.stringify(text)};const id='0123456789abcdef0123';
const rule='─'.repeat(100);
function Fixture(){const mount=useRef(null),blockRef=useRef(null);const[term,setTerm]=useState(null),[block,setBlock]=useState(null);
useEffect(()=>{const t=new Terminal({cols:100,rows:30,fontSize:14,scrollback:1000,allowProposedApi:true});t.open(mount.current);window.term=t;
window.write=data=>new Promise(done=>t.write(data,done));
let current={id,requestId:'fixture',sessionId:'session',text,columns:100,viewportRows:30,cwd:'/fixture',createdAt:1,state:'pending',marker:'~HBR:'+id+'~',renderer:'rows-v2'};blockRef.current=current;setBlock(current);setTerm(t);
// Claude's screen: the question, the reply's reserved rows, then the framed composer.
window.paint=(composer,shift=0)=>{const b=blockRef.current;const rows=Math.min(b.rows,14);
return window.write('\\x1bc'+'\\r\\n'.repeat(shift)+'❯ Explain the fixture\\r\\n'+Array.from({length:rows},(_,i)=>'  '+'~HBR:'+id+':'+i+'~').join('\\r\\n')+'\\r\\n\\r\\n'+rule+'\\r\\n'+composer+'\\r\\n'+rule+'\\r\\n  ? for shortcuts\\x1b['+(rows+4+shift)+';'+(composer.length+1)+'H');};
const nativeFetch=window.fetch;window.fetch=async(input,options)=>{const url=String(input);
if(url.includes('/rich/')){const body=JSON.parse(options.body);if(body.available){current={...blockRef.current,rows:blockRef.current.rows||body.rows,state:'ready'};blockRef.current=current;setBlock(current);await window.paint('❯ ');window.painted=true;}return new Response('{}',{status:200,headers:{'Content-Type':'application/json'}});}
const timeline=[{id:'q',kind:'user',text:'Explain the fixture',turnId:'turn'},{id:'a',kind:'assistant',text,turnId:'turn'}];
return new Response(JSON.stringify({thread:{id:'session',hostId:'fixture',cwd:'/fixture'},items:timeline,timeline,nextCursor:null}),{headers:{'Content-Type':'application/json'}});};
return()=>{window.fetch=nativeFetch;t.dispose();};},[]);
return <><div ref={mount} className="terminal-mount" style={{position:'relative',width:1000,height:640,margin:10}}/>{term&&block&&<TerminalReader term={term} raw={false} active historySessionId="session" info={{id:'terminal',hostId:'fixture',cwd:'/fixture',title:'Reader fixture',agentKind:'claude',agentSessionId:'session',agentState:'idle'}} blocks={[block]}/>}</>;}
createRoot(document.getElementById('root')).render(<ThemeProvider><TypographyProvider><Fixture/></TypographyProvider></ThemeProvider>);
`;
    await build({
      stdin: {
        contents: code,
        resolveDir: process.cwd(),
        sourcefile: "reader-menu-fixture.tsx",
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
          '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>',
        ),
    );
    const server = createServer(app);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const main = join(directory, "main.cjs");
    await writeFile(
      main,
      `const{app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, "profile"))});app.commandLine.appendSwitch('disable-gpu');app.whenReady().then(()=>new BrowserWindow({show:false,width:1100,height:760,webPreferences:{backgroundThrottling:false,contextIsolation:true,sandbox:true}}).loadURL('http://127.0.0.1:${(server.address() as { port: number }).port}'));app.on('window-all-closed',()=>app.quit());`,
    );
    let desktop: Awaited<ReturnType<typeof _electron.launch>> | undefined;
    try {
      const env = Object.fromEntries(
        Object.entries(process.env).filter(
          (entry): entry is [string, string] => entry[1] !== undefined,
        ),
      );
      delete env.ELECTRON_RUN_AS_NODE;
      desktop = await _electron.launch({ args: [main], env });
      const page = await desktop.firstWindow();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.waitForFunction(() => (window as any).painted === true);
      const reader = page.locator(".terminal-conversation");
      await reader.waitFor();
      const menuOpen = () =>
        reader.evaluate((node) => node.hasAttribute("data-native-menu"));
      // Typeset reply blocks on the real terminal, not hidden or stale.
      const typeset = page.locator(
        '.terminal-rich-layer article[data-terminal-rich="true"][data-rich-block="0123456789abcdef0123"]',
      );
      const markerTop = (row: number) =>
        page.evaluate((row) => {
          const w = window as any;
          const screen = w.term.element.querySelector(".xterm-screen");
          const rect = screen.getBoundingClientRect();
          return rect.top + (row * rect.height) / w.term.rows;
        }, row);

      // 1. A pasted absolute path is a draft: the reader stays.
      await page.evaluate(() =>
        (window as any).paint(
          "❯ /home/fixture/LP6/Draft Length Explorer (1).pptx 이거 양식처럼",
        ),
      );
      await page.waitForTimeout(400);
      assert.equal(await menuOpen(), false, "a path is not a slash menu");
      assert.equal(await reader.isVisible(), true);

      // 2. A real slash command hands the screen to the native terminal.
      await page.evaluate(() => (window as any).paint("❯ /model"));
      await page.waitForFunction(() =>
        document
          .querySelector(".terminal-conversation")
          ?.hasAttribute("data-native-menu"),
      );
      assert.equal(await reader.isVisible(), false);
      await typeset.first().waitFor({ state: "visible" });
      const firstTop = await typeset
        .first()
        .evaluate((node) => node.getBoundingClientRect().top);
      // Row 1 is the reply's first reserved row (after the question row).
      assert.ok(
        Math.abs(firstTop - (await markerTop(1))) < 3,
        `typeset block sits on its markers (${firstTop} vs ${await markerTop(1)})`,
      );
      assert.match(await typeset.first().innerText(), /조판된 답변/);
      const coversMarkers = await page.evaluate(() => {
        const block = document.querySelector<HTMLElement>(
          '.terminal-rich-layer article[data-terminal-rich="true"]',
        )!;
        const rect = block.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.left + 40, rect.top + 6);
        return !!hit && block.contains(hit);
      });
      assert.equal(coversMarkers, true, "the block is on top of the raw marker rows");

      // 3. While the menu is open the layer follows native redraws.
      await page.evaluate(() => (window as any).paint("❯ /model", 3));
      await page.waitForFunction(
        (expected) => {
          const block = document.querySelector<HTMLElement>(
            '.terminal-rich-layer article[data-terminal-rich="true"]',
          );
          return (
            !!block &&
            Math.abs(block.getBoundingClientRect().top - expected) < 3
          );
        },
        await markerTop(4),
        { timeout: 3000 },
      );

      // 4. Back to an ordinary composer, the reader returns.
      await page.evaluate(() => (window as any).paint("❯ "));
      await page.waitForFunction(
        () =>
          !document
            .querySelector(".terminal-conversation")
            ?.hasAttribute("data-native-menu"),
      );
      assert.equal(await reader.isVisible(), true);
      assert.deepEqual(errors, []);
    } finally {
      await desktop?.close();
      server.close();
    }
  },
);
