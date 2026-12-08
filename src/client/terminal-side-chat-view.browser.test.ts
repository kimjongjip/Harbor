import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import { build } from "esbuild";
import { _electron } from "playwright";

test(
  "the side chat keeps a reader's place while a reply is polled, and its panel can be resized",
  { skip: process.platform !== "win32", timeout: 90000 },
  async () => {
    const root = resolve(".cache/terminal-side-chat-browser-tests");
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(join(root, "view-"));
    await build({
      stdin: {
        contents: `
import React from'react';import{createRoot}from'react-dom/client';
import{TerminalSideChat}from'./src/client/TerminalSideChat';
import'./src/client/styles.css';import'./src/client/themes.css';
const messages=[];for(let i=0;i<14;i++)messages.push({role:'user',text:'합성 질문 '+i},{role:'assistant',text:Array.from({length:4},(_,j)=>'합성 답변 '+i+'의 '+j+'번째 줄입니다.').join('\\n')});
const chat={id:'side',terminalId:'one',provider:'claude',createdAt:1,updatedAt:2,messages,pending:{text:'더 알려 주세요',startedAt:Date.now()}};
window.lists=0;
window.finish=()=>{chat.messages=[...chat.messages,{role:'user',text:'더 알려 주세요'},{role:'assistant',text:'마지막 합성 답변입니다.'}];delete chat.pending;chat.updatedAt++;};
const client={
 list:async()=>{window.lists++;return [JSON.parse(JSON.stringify(chat))];},
 send:async text=>{chat.pending={text,startedAt:Date.now()};chat.updatedAt++;return JSON.parse(JSON.stringify(chat));},
 cancel:async()=>{delete chat.pending;return JSON.parse(JSON.stringify(chat));},
 remove:async()=>{},
};
createRoot(document.getElementById('root')).render(
 <div className="terminal-instance active" style={{position:'relative',width:1000,height:700,border:'1px solid gray'}}>
  <div style={{position:'absolute',bottom:0,left:0}}>
   <TerminalSideChat scope="one" binding={{hostId:'fixture',provider:'claude',sessionId:'native',cwd:'/fixture'}} client={client} insert={()=>{}} renderAnswer={text=><div style={{whiteSpace:'pre-wrap'}}>{text}</div>}/>
  </div>
 </div>);`,
        resolveDir: process.cwd(),
        sourcefile: "terminal-side-chat-view-fixture.tsx",
        loader: "tsx",
      },
      bundle: true,
      outfile: join(directory, "fixture.js"),
      format: "esm",
      logLevel: "silent",
      loader: { ".woff": "file", ".woff2": "file", ".ttf": "file" },
    });
    const app = express();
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
    const main = join(directory, "electron.cjs");
    await writeFile(
      main,
      `const{app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, "profile"))});app.commandLine.appendSwitch('disable-gpu');app.whenReady().then(()=>{new BrowserWindow({show:false,width:1100,height:820,webPreferences:{backgroundThrottling:false,contextIsolation:true,sandbox:true}}).loadURL('http://127.0.0.1:${(server.address() as { port: number }).port}/');});app.on('window-all-closed',()=>app.quit());`,
    );
    let desktop: Awaited<ReturnType<typeof _electron.launch>> | undefined;
    try {
      const env = Object.fromEntries(
        Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
      );
      delete env.ELECTRON_RUN_AS_NODE;
      desktop = await _electron.launch({ args: [main], env });
      const page = await desktop.firstWindow();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.getByRole("button", { name: "옆 대화", exact: true }).click();
      const chat = page.getByRole("dialog", { name: "옆 대화" });
      const log = chat.getByRole("log");
      await chat.getByText("합성 답변 13의 3번째 줄입니다.").waitFor();
      const gap = () =>
        log.evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight);
      const polls = async (count: number) => {
        const from = await page.evaluate(() => (window as any).lists);
        await page.waitForFunction((n) => (window as any).lists >= n, from + count, {
          timeout: 6000,
        });
        await page.waitForTimeout(100);
      };

      // It opens at the bottom.
      assert.ok((await gap()) < 2);
      // A reader who scrolled up stays there while the pending reply polls.
      await log.evaluate((node) => (node.scrollTop = 0));
      await polls(2);
      assert.equal(await log.evaluate((node) => node.scrollTop), 0);
      // Back at the bottom, the arriving reply is followed.
      await log.evaluate((node) => (node.scrollTop = node.scrollHeight));
      await page.evaluate(() => (window as any).finish());
      await chat.getByText("마지막 합성 답변입니다.").waitFor({ timeout: 6000 });
      await page.waitForTimeout(100);
      assert.ok((await gap()) < 2);
      // Sending from anywhere shows the new question at the bottom.
      await log.evaluate((node) => (node.scrollTop = 0));
      await chat.getByRole("textbox", { name: "옆 질문" }).fill("합성 후속 질문");
      await chat.getByRole("textbox", { name: "옆 질문" }).press("Enter");
      await chat.getByText("합성 후속 질문", { exact: true }).waitFor();
      await page.waitForTimeout(100);
      assert.ok((await gap()) < 2);

      // The default panel is larger than before and grows up and to the left.
      const box = () => chat.boundingBox().then((value) => value!);
      const start = await box();
      assert.equal(Math.round(start.width), 440);
      assert.equal(Math.round(start.height), 540);
      const corner = chat.getByRole("separator", { name: "옆 대화 크기" });
      const grip = (await corner.boundingBox())!;
      await page.mouse.move(grip.x + 9, grip.y + 9);
      await page.mouse.down();
      await page.mouse.move(grip.x + 9 - 200, grip.y + 9 - 60, { steps: 6 });
      await page.mouse.up();
      const dragged = await box();
      assert.equal(Math.round(dragged.width), 640);
      assert.equal(Math.round(dragged.height), 600);
      assert.equal(Math.round(dragged.x + dragged.width), Math.round(start.x + start.width));
      assert.equal(Math.round(dragged.y + dragged.height), Math.round(start.y + start.height));
      assert.deepEqual(
        await page.evaluate(() => JSON.parse(localStorage.getItem("harbor.sideChatSize")!)),
        { width: 640, height: 600 },
      );
      // The panel never leaves its terminal.
      await page.mouse.move(dragged.x + 9, dragged.y + 9);
      await page.mouse.down();
      await page.mouse.move(0, 0, { steps: 4 });
      await page.mouse.up();
      const terminal = (await page.locator(".terminal-instance").boundingBox())!;
      const pulled = await box();
      assert.ok(pulled.x >= terminal.x + 7, `left edge ${pulled.x} stays inside ${terminal.x}`);
      assert.ok(pulled.y >= terminal.y + 7, `top edge ${pulled.y} stays inside ${terminal.y}`);
      // The keyboard resizes too.
      await corner.focus();
      await corner.press("Home");
      await corner.press("ArrowLeft");
      await corner.press("ArrowUp");
      const keyed = await box();
      assert.equal(Math.round(keyed.width), 460);
      assert.equal(Math.round(keyed.height), 560);

      // "Wide" fills the terminal and returns to the chosen size.
      await chat.getByRole("button", { name: "옆 대화 크게 보기" }).click();
      const wide = await box();
      assert.ok(wide.width > 960 && wide.height > 620, `${wide.width}x${wide.height}`);
      // A press on the corner without a drag keeps it wide and the chosen size.
      const wideCorner = (await corner.boundingBox())!;
      await page.mouse.click(wideCorner.x + 9, wideCorner.y + 9);
      assert.equal(Math.round((await box()).width), Math.round(wide.width));
      assert.deepEqual(
        await page.evaluate(() => JSON.parse(localStorage.getItem("harbor.sideChatSize")!)),
        { width: 460, height: 560 },
      );
      await chat.getByRole("button", { name: "옆 대화 원래 크기로" }).click();
      assert.equal(Math.round((await box()).width), 460);

      // The size survives closing the panel.
      await chat.getByRole("button", { name: "옆 대화 닫기" }).click();
      await page.getByRole("button", { name: "옆 대화", exact: true }).click();
      const reopened = await box();
      assert.equal(Math.round(reopened.width), 460);
      assert.equal(Math.round(reopened.height), 560);
      // Dragging a wide panel starts from the size it shows.
      await chat.getByRole("button", { name: "옆 대화 크게 보기" }).click();
      const shown = await box();
      const shownCorner = (await corner.boundingBox())!;
      await page.mouse.move(shownCorner.x + 9, shownCorner.y + 9);
      await page.mouse.down();
      await page.mouse.move(shownCorner.x + 9 + 300, shownCorner.y + 9 + 200, { steps: 6 });
      await page.mouse.up();
      const shrunk = await box();
      assert.equal(Math.round(shrunk.width), Math.round(shown.width - 300));
      assert.equal(Math.round(shrunk.height), Math.round(shown.height - 200));
      await chat.getByRole("button", { name: "옆 대화 크게 보기" }).waitFor();
      // A double click restores the default.
      await chat.getByRole("separator", { name: "옆 대화 크기" }).dblclick();
      assert.equal(Math.round((await box()).width), 440);
      assert.equal(Math.round((await box()).height), 540);
      await page.screenshot({ path: join(directory, "side-chat.png") });
      assert.deepEqual(errors, []);
    } finally {
      await desktop?.close();
      server.close();
    }
  },
);
