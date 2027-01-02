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

/** A made-up screen of Claude Code: its caret is the inverted cell. The cursor
 * of the terminal is put where it was seen with several versions of it. */
const page = `
import React,{useEffect,useRef,useState}from'react';import{createRoot}from'react-dom/client';import{Terminal}from'@xterm/xterm';import'@xterm/xterm/css/xterm.css';
import{TerminalConversation}from'./src/client/TerminalConversation';
import'./src/client/styles.css';import'./src/client/themes.css';import'./src/client/terminal-layout.css';
const rule='─'.repeat(100);
window.inputs=[];
const cells=text=>[...text].reduce((n,c)=>n+(/[ㄱ-ㆎ가-힣]/.test(c)?2:1),0);
/** The row of the caret, and the other rows of the input above and below it. */
window.paint=(typed='',{cursor='caret',caret=true,native=false,working=false,above=[],below=[],mark='❯\\u00a0',top=rule,bottom=rule,footer='  ? for shortcuts'}={})=>{
  const own=(above.length||mark==='  '?'  ':mark)+typed,line=5+above.length;
  const rows=['● 저장된 답입니다.','',working?'✻ Baking… (12s · ↓ 340 tokens)':'','',top,...above.map((text,i)=>(i?'  ':mark)+text),own+(caret?'\\x1b[7m \\x1b[27m':''),...below.map(text=>'  '+text),bottom,footer];
  const first=24,width=cells(own);
  const [row,column]={caret:[line,width],'one behind':[line,1+width],'last column':[line,99],spinner:[2,3],below:[rows.length+2,0],top:[-first,0]}[cursor];
  window.term.write('\\x1b[?2026h\\x1b[?25'+(native?'h':'l')+'\\x1b[2J'+rows.map((line,r)=>'\\x1b['+(first+r+1)+';1H'+line).join('')+'\\x1b['+(first+row+1)+';'+(column+1)+'H\\x1b[?2026l');
};
function Fixture(){const mount=useRef(null);const[term,setTerm]=useState(null);
useEffect(()=>{const t=new Terminal({cols:100,rows:40,fontSize:14,lineHeight:1.25,allowProposedApi:true});t.open(mount.current);window.term=t;t.onData(d=>window.inputs.push(d));t.write('\\x1b[?1049h\\x1b[?2004h');window.paint();setTerm(t);return()=>t.dispose()},[]);
const info={id:'fixture',hostId:'fixture',cwd:'/fixture',title:'Synthetic',agentKind:'claude',agentSessionId:'synthetic',agentState:'idle'};
return <div className="terminal-instance active" style={{height:760}}><div ref={mount} className="terminal-mount" style={{position:'relative',height:'100%'}}/>{term&&<TerminalConversation term={term} info={info} mode="auto" blocks={[]}/>}</div>}
createRoot(document.getElementById('root')).render(<Fixture/>);`;

test(
  "a Korean syllable is seen in Claude's input from its first letter, wherever the terminal has its cursor",
  { skip: process.platform !== "win32", timeout: 90000 },
  async () => {
    const root = resolve(".cache/native-ime-tests");
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(join(root, "run-"));
    await build({
      stdin: { contents: page, resolveDir: process.cwd(), sourcefile: "ime.tsx", loader: "tsx" },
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
    app.get("/api/hosts/fixture/history/synthetic", (_req, res) =>
      res.json({
        thread: { id: "synthetic", hostId: "fixture", cwd: "/fixture" },
        items: timeline,
        timeline,
        nextCursor: null,
      }),
    );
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
      `const{app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, "profile"))});app.whenReady().then(()=>new BrowserWindow({show:false,width:1100,height:800,webPreferences:{offscreen:true,backgroundThrottling:false,contextIsolation:true,sandbox:true}}).loadURL('http://127.0.0.1:${(server.address() as AddressInfo).port}/'));app.on('window-all-closed',()=>app.quit());`,
    );
    const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env as Record<string, string>;
    const desktop = await _electron.launch({ args: [main], env });
    try {
      const window = await desktop.firstWindow();
      const errors: string[] = [];
      window.on("pageerror", (error) => errors.push(error.message));
      await window.locator('[data-rich-block="conversation-assistant-a29"]').waitFor();
      await window.locator(".terminal-flow-composer").getByText("❯").waitFor();
      await window.evaluate(() => (globalThis as any).term.focus());
      const ime = await window.context().newCDPSession(window);
      const compose = (text: string) =>
        ime.send("Input.imeSetComposition", {
          text,
          selectionStart: text.length,
          selectionEnd: text.length,
        });
      const paint = async (typed: string, how: object = {}) => {
        await window.evaluate(([typed, how]) => (globalThis as any).paint(typed, how), [
          typed,
          how,
        ] as const);
        await window.waitForTimeout(120);
      };
      /** Where the letter is, and what stands before it in the input. */
      const seen = () =>
        window.evaluate(() => {
          const view = document.querySelector<HTMLElement>(".composition-view")!;
          const letters = document.createRange();
          letters.selectNodeContents(view);
          const at = letters.getBoundingClientRect();
          const cursors = [...document.querySelectorAll("[data-native-cursor]")];
          const row =
            cursors[0]?.closest(".terminal-flow-composer .terminal-native-row") ??
            document.querySelector(".terminal-flow-composer .terminal-native-row")!;
          const input = row.getBoundingClientRect();
          // What is on top there: the letter itself takes no pointer.
          view.style.pointerEvents = "auto";
          const top = document.elementFromPoint(at.left + 2, at.top + 2) === view;
          view.style.removeProperty("pointer-events");
          const caret = cursors[0]?.getBoundingClientRect();
          const before = document.createRange();
          before.selectNodeContents(row);
          if (cursors[0]) before.setEndBefore(cursors[0]);
          return {
            text: view.textContent,
            top,
            inRow: at.top >= input.top - 2 && at.bottom <= input.bottom + 2,
            fromCaret: caret && Math.round(at.left - caret.left),
            cursors: cursors.length,
            before: before.toString(),
          };
        });

      for (const typed of ["", "표를 봐 줘 "])
        for (const how of [
          { cursor: "caret" },
          { cursor: "caret", caret: false, native: true },
          { cursor: "one behind" },
          { cursor: "last column" },
          { cursor: "spinner", working: true },
          { cursor: "below" },
          { cursor: "top" },
        ]) {
          await paint(typed, how);
          const what = `${typed} ${JSON.stringify(how)}`;
          for (const text of ["ㅎ", "하", "한"]) {
            await compose(text);
            await window.waitForTimeout(40);
            assert.deepEqual(
              await seen(),
              { text, top: true, inRow: true, fromCaret: 0, cursors: 1, before: "❯\u00a0" + typed },
              `${what} ${text}`,
            );
          }
          await compose("");
          await window.waitForTimeout(30);
          assert.equal(await window.locator(".terminal-native-ime").count(), 0, what);
        }

      // What was typed can look like the edge of the input or like its prompt,
      // and Claude writes on the rules. Seen with Claude Code 2.1.358.
      const rule = "─".repeat(100),
        shell = { mark: "!\u00a0", footer: "  ! for shell mode" };
      const inputs: [string, string, object][] = [
        ["below a line of dashes", "뒤 줄 ", { above: ["앞 줄", "------------"] }],
        ["below a pasted rule", "뒤 줄 ", { above: ["앞 줄", "─".repeat(40)] }],
        ["above a line of dashes", "앞 줄 ", { below: ["____________", "뒤 줄"] }],
        ["above a quoted line", "이 말을 ", { below: ["> 인용한 줄"] }],
        ["below a quoted line", "뒤 줄 ", { above: ["앞 줄", "> 인용한 줄"] }],
        ["a named conversation", "표를 ", { top: "─".repeat(88) + " synthetic ─" }],
        ["the first rows are out of sight", "줄 20 ", { mark: "  ", top: "─── ↑ 5 more " + "─".repeat(87) }],
        ["the last ones too", "줄 10 ", { mark: "  ", top: "─── ↑ 2 more " + "─".repeat(87), below: ["줄 11"], bottom: "─── ↓ 3 more " + "─".repeat(87) }],
        ["a shell command", "echo ", shell],
      ];
      for (const [name, typed, input] of inputs)
        for (const how of [
          { cursor: "caret" },
          { cursor: "last column" },
          { cursor: "spinner", working: true },
          { cursor: "caret", working: true },
        ]) {
          await paint(typed, { ...input, ...how });
          await window.waitForTimeout(80);
          await compose("하");
          await window.waitForTimeout(40);
          const at = await seen();
          assert.deepEqual(
            { ...at, before: at.before.slice(2) },
            { text: "하", top: true, inRow: true, fromCaret: 0, cursors: 1, before: typed },
            `${name} ${JSON.stringify(how)}`,
          );
          assert.equal(
            (await window.locator(".terminal-claude-footer").textContent())!.trim(),
            input === shell ? "! for shell mode" : "? for shortcuts",
            name,
          );
          await compose("");
          await window.waitForTimeout(30);
        }

      // A question whose chosen answer is a field to type in.
      for (const cursor of ["5;12", "40;100"]) {
        await window.evaluate(
          ([rule, cursor]) =>
            (globalThis as any).term.write(
              "\x1b[?2026h\x1b[2J" +
                [rule, " Do you want to proceed?", "   1. Yes", " ❯ 2. No, 다른 \x1b[7m \x1b[27m", "", " esc to cancel"]
                  .map((line, row) => `\x1b[${30 + row};1H${line}`)
                  .join("") +
                `\x1b[${cursor}H\x1b[?2026l`,
            ),
          [rule, cursor] as const,
        );
        await window.waitForTimeout(400);
        await compose("하");
        await window.waitForTimeout(60);
        const at = await window.evaluate(() => {
          const letter = document.createRange();
          letter.selectNodeContents(document.querySelector(".composition-view")!);
          const caret = document.querySelector("[data-native-cursor]")!;
          const { left, top } = letter.getBoundingClientRect(),
            own = caret.getBoundingClientRect();
          return {
            row: caret.closest(".terminal-native-row")!.textContent!.trim(),
            away: [Math.round(left - own.left), Math.abs(top - own.top) < 3],
          };
        });
        assert.deepEqual(at, { row: "❯ 2. No, 다른", away: [0, true] }, cursor);
        await compose("");
        await window.waitForTimeout(30);
      }

      // While Claude works, its screen is drawn again and again, for a moment
      // without the input: the letter stays where it is.
      await paint("표 ", { cursor: "spinner", working: true });
      await compose("ㅂ");
      await window.waitForTimeout(60);
      await window.evaluate(() => (globalThis as any).term.write("\x1b[29;30H\x1b[J\x1b[3;1H"));
      for (let i = 0; i < 12; i++) {
        await window.waitForTimeout(25);
        const raised = await window.evaluate(() => {
          const view = document.querySelector<HTMLElement>(".composition-view")!;
          return !!view.closest(".terminal-native-ime");
        });
        assert.ok(raised, `gone after ${i * 25} ms`);
      }
      await paint("표 ", { cursor: "below", working: true });
      const after = await seen();
      assert.deepEqual([after.before, after.fromCaret, after.top], ["❯\u00a0표 ", 0, true]);
      await ime.send("Input.insertText", { text: "봐" });
      await window.waitForTimeout(60);
      assert.equal((await window.evaluate(() => (globalThis as any).inputs)).join(""), "봐");

      // Somebody reads further up: the input stays below what they read, with
      // the letter in it, also while the page moves and the CLI draws again.
      await paint("");
      const body = window.locator(".terminal-conversation-body");
      const scroll = () => body.evaluate((node) => node.scrollTop);
      await body.hover();
      await window.mouse.wheel(0, -900);
      await window.waitForSelector('.terminal-conversation[data-following="false"]');
      await window.waitForTimeout(200);
      const above = await scroll();
      for (const text of ["ㄱ", "그"]) {
        await compose(text);
        await window.waitForTimeout(60);
        const at = await seen();
        assert.deepEqual([at.text, at.top, at.inRow, at.fromCaret], [text, true, true, 0]);
      }
      assert.equal(await scroll(), above);
      await window.mouse.wheel(0, -200);
      await window.waitForTimeout(250);
      await paint("", { cursor: "spinner", working: true });
      const below = await seen();
      assert.deepEqual([below.text, below.top, below.inRow, below.fromCaret], ["그", true, true, 0]);
      assert.ok((await scroll()) < above);
      assert.equal(await window.locator('.terminal-conversation[data-following="false"]').count(), 1);
      assert.equal((await window.evaluate(() => (globalThis as any).inputs)).join(""), "봐");
      await window.screenshot({ path: join(root, "composing.png") });
      assert.deepEqual(errors, []);
    } finally {
      await desktop.close();
      server.closeAllConnections();
      server.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
    }
  },
);
