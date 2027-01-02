import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import test from "node:test";
import express from "express";
import { build } from "esbuild";
import { _electron } from "playwright";

/** Made-up screens of the three CLIs, each with its own kind of input. What is
 * typed is echoed there, a moment later as from a program of its own, and
 * Enter sends it. */
const page = `
import React,{useEffect,useRef,useState}from'react';import{createRoot}from'react-dom/client';import{Terminal}from'@xterm/xterm';import'@xterm/xterm/css/xterm.css';
import{TerminalConversation}from'./src/client/TerminalConversation';
import'./src/client/styles.css';import'./src/client/themes.css';import'./src/client/terminal-layout.css';
const rule='─'.repeat(100),band=text=>'\\x1b[48;2;238;238;238m'+text.padEnd(100)+'\\x1b[0m';
const write=(mark,text)=>text.split('\\n').map((line,i)=>(i?'  ':mark)+line);
const inputs={
  claude:text=>[rule,...write('❯\\u00a0',text).map((row,i,all)=>i===all.length-1?row+'\\x1b[7m \\x1b[27m':row),rule,'  ? for shortcuts'],
  codex:text=>[band(''),...write('› ',text||'Ask Codex to do anything').map(band),band(''),'  gpt-fixture high · /fixture','  ? for shortcuts'],
  agy:text=>[rule,...write('> ',text),rule,'? for shortcuts'.padEnd(60)+'auto · Gemini 4 · high'],
};
const asked={
  claude:long=>[rule,' Bash command','',...Array.from({length:long?45:1},(_,i)=>'   npm test '+i),'',' Do you want to proceed?',' ❯ 1. Yes','   2. No','',' Esc to cancel'],
  codex:()=>[band('  Which color?'),band(''),band('  › 1. Red'),band('    2. Blue'),band(''),band('  enter submit   ctrl+] skip')],
};
const lists={claude:['    + a.ts','    * reader (agent)   Reads'],codex:['  Mentions','  Files and tasks','',band('› a.ts   ./'),'  b.ts   ./','','  enter/tab insert · esc close · ↑/↓ select'],agy:[]};
window.draw=()=>{const{kind,draft,printed,asks}=window.cli,above=['저장된 답입니다.','',...printed,...(printed.length?['']:[]),...(!asks&&draft.endsWith('@')?lists[kind]:[])];
  const shown=asks?asked[kind](asks==='long'):inputs[kind](draft),rows=[...above,...shown],lines=draft.split('\\n');
  const row=asks?rows.length:above.length+1+lines.length,column=asks?1:3+lines.at(-1).length;
  return new Promise(done=>window.term.write('\\x1b[?2026h\\x1b[H'+rows.map(line=>line+'\\x1b[K').join('\\r\\n')+'\\x1b[J\\x1b['+row+';'+column+'H\\x1b[?2026l',done));};
function Cli({kind,session}){const mount=useRef(null);const[term,setTerm]=useState(null),[line,connect]=useState(0);window.connect=()=>connect(n=>n+1);
useEffect(()=>{const t=new Terminal({cols:100,rows:60,fontSize:14,lineHeight:1.25,allowProposedApi:true});t.open(mount.current);window.term=t;if(!line)window.cli={kind,session,draft:'',printed:[],sent:[],keys:[],asks:false};
  t.onData(data=>{const c=window.cli,pasted=/^\\x1b\\[200~([^]*)\\x1b\\[201~$/.exec(data);c.keys.push(data);
    if(data==='\\t'&&kind==='codex'){c.sent.push(c.draft);c.draft='';}
    else if(data==='\\r'&&/[\\\\@]$/.test(c.draft))c.draft=c.draft.endsWith('@')?c.draft+'a.ts ':c.draft.slice(0,-1)+'\\n';
    else if(data==='\\r'){c.sent.push(c.draft);c.draft='';}
    else if(data==='\\x7f')c.draft=c.draft.slice(0,-1);
    else if(pasted)c.draft+=pasted[1].replace(/\\r/g,'\\n');
    else if(!/[\\x00-\\x1f]/.test(data))c.draft+=data;
    setTimeout(window.draw,1);});
  t.write('\\x1b[?2004h');void window.draw();setTerm(t);return()=>t.dispose();},[line]);
const info={id:kind,hostId:'fixture',cwd:'/fixture',title:'Synthetic',agentKind:kind==='agy'?'antigravity':kind,agentSessionId:session,agentState:'idle'};
return <div className="terminal-instance active" style={{height:'100vh'}}><div ref={mount} className="terminal-mount" style={{position:'relative',height:'100%'}}/>{term&&<TerminalConversation term={term} info={info} mode="auto" blocks={[]}/>}</div>;}
function App(){const[[kind,session],show]=useState(['claude','synthetic']);window.show=(...next)=>show(next);return <Cli key={kind+session} kind={kind} session={session}/>;}
createRoot(document.getElementById('root')).render(<App/>);`;

/** What the reader sees of the input, and where the conversation stands. */
const look = () => {
  const body = document.querySelector<HTMLElement>(".terminal-conversation-body")!,
    input = body.querySelector<HTMLElement>(".terminal-flow-input")!,
    caret = input.querySelector("[data-native-cursor]")?.getBoundingClientRect(),
    place = input.getBoundingClientRect(),
    view = body.getBoundingClientRect();
  return {
    following: document.querySelector<HTMLElement>(".terminal-conversation")!.dataset.following === "true",
    scroll: body.scrollTop,
    pinned: input.hasAttribute("data-pinned"),
    text: input.textContent!,
    top: Math.round(place.top),
    below: Math.round(view.bottom - place.bottom),
    share: place.height / view.height,
    caret: !!caret && caret.top >= place.top - 1 && caret.bottom <= place.bottom + 1,
    button: document.querySelector(".conversation-bottom")?.textContent?.trim(),
    selected: getSelection()!.toString().length,
  };
};
type Look = ReturnType<typeof look>;

test(
  "the input of each CLI stays in sight while somebody reads further up, and typing there does not take them away",
  { skip: process.platform !== "win32", timeout: 120000 },
  async () => {
    const root = resolve(".cache/pinned-input-tests");
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(join(root, "run-"));
    await build({
      stdin: { contents: page, resolveDir: process.cwd(), sourcefile: "pinned.tsx", loader: "tsx" },
      bundle: true,
      outfile: join(directory, "page.js"),
      format: "esm",
      external: ["/fonts/*"],
      loader: { ".woff": "file", ".woff2": "file", ".ttf": "file" },
      logLevel: "silent",
    });
    const timeline = Array.from({ length: 30 }, (_, i) => [
      { id: `q${i}`, kind: "user", turnId: `t${i}`, text: `물음 ${i}` },
      {
        id: `a${i}`,
        kind: "assistant",
        turnId: `t${i}`,
        text: `답 ${i}\n\n둘째 문단.`,
        phase: "final_answer",
        turnStatus: "completed",
      },
    ]).flat();
    const app = express();
    app.get("/api/hosts/fixture/history/:id", ({ params: { id } }, res) => {
      const items = id === "short" ? timeline.slice(0, 2) : timeline;
      res.json({ thread: { id, hostId: "fixture", cwd: "/fixture" }, items, timeline: items, nextCursor: null });
    });
    app.use(express.static(directory));
    app.get("/", (_req, res) =>
      res
        .type("html")
        .send(
          '<!doctype html><html><meta charset="utf-8"><link rel="stylesheet" href="/page.css"><body style="margin:0"><div id="root"></div><script type="module" src="/page.js"></script></body></html>',
        ),
    );
    const server = createServer(app).listen(0, "127.0.0.1");
    await once(server, "listening");
    const main = join(directory, "main.cjs");
    await writeFile(
      main,
      `const{app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, "profile"))});app.whenReady().then(()=>new BrowserWindow({show:false,width:1000,height:700,webPreferences:{offscreen:true,backgroundThrottling:false,contextIsolation:true,sandbox:true}}).loadURL('http://127.0.0.1:${(server.address() as AddressInfo).port}/'));app.on('window-all-closed',()=>app.quit());`,
    );
    const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env as Record<string, string>;
    const desktop = await _electron.launch({ args: [main], env });
    try {
      const window = await desktop.firstWindow();
      const errors: string[] = [];
      window.on("pageerror", (error) => errors.push(error.message));
      const reader = window.locator(".terminal-conversation");
      await reader.locator('[data-rich-block="conversation-assistant-a29"]').waitFor();
      /** Look until it is so; what was last seen says what is wrong. */
      const see = async (what: string, is: (at: Look) => unknown) => {
        let at = await window.evaluate(look);
        for (const until = Date.now() + 8000; !is(at); at = await window.evaluate(look)) {
          if (Date.now() > until)
            assert.fail(`${await window.evaluate(() => (globalThis as any).cli.kind)}: ${what}: ${JSON.stringify(at)}`);
          await window.waitForTimeout(30);
        }
        return at;
      };
      const change = (next: object) =>
        window.evaluate((next) => {
          Object.assign((globalThis as any).cli, next);
          return (globalThis as any).draw();
        }, next);
      const readAbove = async () => {
        await window.mouse.move(300, 120);
        await window.mouse.wheel(0, -400);
        return see("reading further up", (at) => !at.following);
      };
      for (const kind of ["claude", "codex", "agy"] as const) {
        if (kind !== "claude") await window.evaluate((kind) => (globalThis as any).show(kind, "synthetic"), kind);
        await window.waitForFunction((kind) => (globalThis as any).cli.kind === kind, kind);
        await window.evaluate(() => (globalThis as any).term.focus());
        const end = await see("the input at the end", (at) => at.following && at.pinned && at.caret && at.scroll > 900);

        // It does not move when somebody begins to read, nor for what they type.
        const reading = await readAbove();
        await window.waitForTimeout(250);
        const place = ({ pinned, top, below }: Look) => ({ pinned, top, below });
        assert.deepEqual(place(await window.evaluate(look)), place(end), kind);
        const { scroll } = await window.evaluate(look);
        assert.ok(scroll < end.scroll - 300, `${kind} ${scroll}`);
        assert.equal(reading.button, "맨 아래로", kind);

        // A text can begin like a choice, a quote or a prompt.
        await window.evaluate(() => (globalThis as any).term.paste("1. 하나\n> 인용\n› 둘\n❯ 셋"));
        const odd = await see("a list and quotes", (at) => at.text.includes("셋"));
        await window.waitForTimeout(250);
        assert.match(odd.text, /1\. 하나[^]*> 인용[^]*› 둘[^]*❯ 셋/, kind);
        assert.deepEqual(
          Object.values(await window.evaluate(look)).slice(0, 3).concat((await window.evaluate(look)).button as never),
          [false, scroll, true, "맨 아래로"],
          kind,
        );
        // The terminal is connected anew: the same place, and the input goes on.
        await window.evaluate(() => (globalThis as any).connect());
        await change({ draft: "" });
        await see("an empty input", (at) => !at.text.includes("셋") && at.pinned && at.scroll === scroll);
        await window.evaluate(() => (globalThis as any).term.focus());
        await window.keyboard.type("read this");
        const typed = await see("what is typed", (at) => at.text.includes("read this"));
        assert.deepEqual(
          [typed.following, typed.scroll, typed.caret, typed.button, typed.top],
          [false, scroll, true, "맨 아래로", end.top],
          kind,
        );
        for (let i = 0; i < 4; i++) await window.keyboard.press("Backspace");
        await see("a correction", (at) => at.text.includes("read ") && !at.text.includes("this") && at.scroll === scroll);

        // The CLI writes: that waits below, and the input goes on.
        await change({ printed: ["새로 나온 줄"] });
        await see("news", (at) => at.button === "새 출력 · 맨 아래로" && at.scroll === scroll && at.pinned);
        // The terminal below has a scroll bar of its own, which shows as it writes.
        const bar = window.locator(".xterm .scrollbar.vertical");
        assert.equal(await bar.evaluate((node) => getComputedStyle(node).visibility), "hidden", kind);

        // A long text leaves half of the room, and its last line is in sight.
        const long = Array.from({ length: 24 }, (_, i) => `line ${i}`).join("\n");
        await window.evaluate((long) => (globalThis as any).term.paste(long), long);
        const pasted = await see("a long text", (at) => at.text.includes("line 23"));
        assert.ok(pasted.share > 0.35 && pasted.share <= 0.5, `${kind} ${JSON.stringify(pasted)}`);
        assert.deepEqual([pasted.caret, pasted.scroll, pasted.following, pasted.below], [true, scroll, false, 12], kind);
        // Enter can also begin a new line, or take what is suggested.
        await window.keyboard.type("\\");
        await window.keyboard.press("Enter");
        await window.keyboard.type("see @");
        // What can be taken is listed above it.
        const lists = { claude: /\+ a\.ts[^]*\(agent\)[^]*see @/, codex: /Mentions[^]*a\.ts[^]*esc close[^]*see @/, agy: /see @/ };
        await see("a new line", (at) => lists[kind].test(at.text) && at.caret && at.scroll === scroll);
        await window.keyboard.press("Enter");
        const taken = await see("what was suggested", (at) => at.text.includes("see @a.ts"));
        await window.waitForTimeout(200);
        assert.deepEqual([taken.following, taken.scroll, taken.caret], [false, scroll, true], kind);
        await window.screenshot({ path: join(root, `${kind}.png`) });

        // Once it is sent, the newest is of interest.
        await window.keyboard.press("Enter");
        const sent = await see("after it is sent", (at) => at.following && !at.text.includes("line 23"));
        assert.ok(sent.scroll > scroll && sent.pinned && sent.button === undefined, `${kind} ${JSON.stringify(sent)}`);
        assert.match((await window.evaluate(() => (globalThis as any).cli.sent)).join(), /^read line 0\n[^]*line 23\nsee @a\.ts $/, kind);

        // Text that is selected ends at the input, and does not go on behind it.
        await readAbove();
        await window.waitForTimeout(200);
        const text = (
          await reader.getByText("둘째 문단.").evaluateAll((all) =>
            all.map((node) => node.getBoundingClientRect()).filter(({ top }) => top > 150).map(({ left, top }) => ({ left, top })),
          )
        )[0];
        await window.mouse.move(text.left + 2, text.top + 6);
        await window.mouse.down();
        await window.mouse.move(text.left + 90, sent.top + 30, { steps: 6 });
        const dragged = await window.evaluate(look);
        await window.mouse.up();
        assert.ok(dragged.selected > 20 && dragged.selected < 400, `${kind} ${JSON.stringify(dragged)}`);
        await window.evaluate(() => {
          getSelection()!.removeAllRanges();
          (globalThis as any).term.focus();
        });

        // What the CLI asks can be longer than the window: it is told about,
        // and any key goes there.
        if (kind === "agy") continue;
        if (kind === "codex") {
          // This has a message wait until Codex is ready for it.
          await readAbove();
          await window.keyboard.type("and then");
          await see("the next message", (at) => at.text.includes("and then") && !at.following);
          await window.keyboard.press("Tab");
          await see("after it is queued", (at) => at.following && !at.text.includes("and then"));
        }
        await readAbove();
        // Also while something of the input is selected.
        await reader.getByText("? for shortcuts").evaluate((node) => getSelection()!.selectAllChildren(node));
        await change({ asks: true, keys: [] });
        await see("a question", (at) => !at.pinned && !at.following && at.button === "질문 · 맨 아래로");
        // The first key only shows what it would have answered.
        await window.keyboard.press("ArrowDown");
        await see("the question itself", (at) => at.following && /1\. (Yes|Red)/.test(at.text));
        const keys = () => window.evaluate(() => (globalThis as any).cli.keys.filter((key: string) => /[AB]$/.test(key)).length);
        assert.equal(await keys(), 0, kind);
        await window.keyboard.press("ArrowDown");
        assert.equal(await keys(), 1, kind);
      }

      // A long question is read from above and answered elsewhere. All is in
      // sight then, and nobody is left with a page that has stopped.
      await window.evaluate(() => (globalThis as any).show("claude", "short"));
      await window.waitForFunction(() => (globalThis as any).cli.session === "short");
      await reader.locator('[data-rich-block="conversation-assistant-a0"]').waitFor();
      await change({ asks: "long" });
      await see("a long question", (at) => at.following && at.scroll > 300 && at.text.includes("npm test 44"));
      await readAbove();
      await change({ asks: false });
      await see("all of it", (at) => at.following && at.pinned && at.scroll === 0);

      // A long text beside a short conversation gives way to it, and what is
      // read does not go away again.
      await window.evaluate((long) => (globalThis as any).term.paste(long), Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n"));
      await see("a long text", (at) => at.following && at.scroll > 60 && at.text.includes("line 29"));
      await readAbove();
      await window.waitForTimeout(400);
      const beside = await window.evaluate(look);
      assert.deepEqual([beside.following, beside.scroll, beside.caret], [false, 0, true], JSON.stringify(beside));
      assert.ok(beside.below >= 0 && beside.below < 60, JSON.stringify(beside));
      await window.mouse.wheel(0, 200);
      await see("the end again", (at) => at.following && at.scroll > 60);

      // A property that all of a long transcript inherits would style it anew
      // for each line that is typed.
      for (const part of [".terminal-conversation", ".terminal-conversation-body", ".terminal-conversation-document"])
        assert.doesNotMatch((await window.locator(part).getAttribute("style")) ?? "", /--/, part);
      assert.deepEqual(errors, []);
    } finally {
      await desktop.close();
      server.closeAllConnections();
      server.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
    }
  },
);
