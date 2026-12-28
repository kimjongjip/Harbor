import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { pipeline } from "node:stream/promises";
import express from "express";
import { build } from "esbuild";
import { _electron } from "playwright";
import { Files } from "../server/files.js";
import type { HostConfig } from "../shared/types.js";
import { sampleDeck } from "./pptx/test-deck.js";

test(
  "Ctrl+clicking a pasted .pptx path with spaces opens its slides in the preview window",
  { skip: process.platform !== "win32", timeout: 90000 },
  async () => {
    const root = resolve(".cache/slides-browser-tests");
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(join(root, "run-"));
    const docs = join(directory, "docs");
    await mkdir(docs, { recursive: true });
    const deckPath = join(docs, "Quarterly Review – Team + AI Plan (1).pptx");
    await writeFile(deckPath, sampleDeck());
    const host = {
      id: "fixture",
      name: "Slides fixture",
      kind: "local",
      defaultCwd: docs,
    } as HostConfig;
    const files = new Files(() => undefined);
    const line = `❯ ${deckPath}`;
    const code = `import React,{useEffect,useRef,useState}from'react';import{createRoot}from'react-dom/client';
import{Terminal}from'@xterm/xterm';import'@xterm/xterm/css/xterm.css';
import{PreviewProvider,usePreview}from'./src/client/ResourcePreview';import{installTerminalLinks}from'./src/client/terminalLinks';
import{ThemeProvider}from'./src/client/Theme';import{TypographyProvider}from'./src/client/Typography';import{setToken}from'./src/client/api';
import'./src/client/styles.css';import'./src/client/themes.css';import'./src/client/rich-content.css';
setToken('fixture-only');
function Term(){const open=usePreview();const mount=useRef(null);const[hint,setHint]=useState('');
useEffect(()=>{const t=new Terminal({cols:120,rows:8,fontSize:14});t.open(mount.current);window.cell=()=>{const box=mount.current.querySelector('.xterm-screen').getBoundingClientRect();return{left:box.left,top:box.top,width:box.width/t.cols,height:box.height/t.rows};};
const dispose=installTerminalLinks(t,href=>open(href,{hostId:'fixture',cwd:${JSON.stringify(docs)}}),setHint);
t.write(${JSON.stringify(line)},()=>{window.written=true;});return()=>{dispose();t.dispose();};},[]);
return <><div ref={mount} style={{width:1100,height:200}}/><p id="hint">{hint}</p></>;}
const target=new URLSearchParams(location.hash.slice(1)).get('target');
createRoot(document.getElementById('root')).render(<ThemeProvider><TypographyProvider><PreviewProvider hosts={[${JSON.stringify(host)}]} onFolder={()=>{}} standalone={!!target} initialTarget={target?JSON.parse(target):undefined}>{!target&&<Term/>}</PreviewProvider></TypographyProvider></ThemeProvider>);`;
    await build({
      stdin: {
        contents: code,
        resolveDir: process.cwd(),
        sourcefile: "slides-fixture.tsx",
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
    let downloads = 0;
    app.get("/api/hosts/fixture/files/preview", async (req, res) =>
      res.json(
        await files.preview(host, String(req.query.path), String(req.query.cwd)),
      ),
    );
    app.get("/api/hosts/fixture/files/download", async (req, res) => {
      if (req.query.token !== "fixture-only") {
        res.status(403).json({ error: "token" });
        return;
      }
      downloads++;
      const file = await files.download(host, String(req.query.path));
      res.attachment(file.name);
      res.setHeader("Content-Length", file.size);
      res.setHeader("Content-Type", "application/octet-stream");
      await pipeline(file.read(), res);
    });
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
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    // The desktop app's own policy: same-origin requests and blob: pictures only.
    await writeFile(
      join(directory, "main.cjs"),
      `const{app,BrowserWindow,session}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, "profile"))});app.whenReady().then(()=>{
session.defaultSession.webRequest.onHeadersReceived({urls:[${JSON.stringify(origin + "/*")}]},(d,cb)=>{const headers={...d.responseHeaders};if(d.resourceType==='mainFrame')headers['Content-Security-Policy']=["default-src 'self';script-src 'self' 'wasm-unsafe-eval';style-src 'self' 'unsafe-inline';font-src 'self' data:;img-src 'self' data: blob: https: http:;connect-src 'self';object-src 'none';frame-src 'self';base-uri 'none'"];cb({responseHeaders:headers});});
const w=new BrowserWindow({show:false,width:1100,height:850,webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true}});w.webContents.setWindowOpenHandler(()=>({action:'allow',overrideBrowserWindowOptions:{show:false,width:1100,height:850}}));w.loadURL(${JSON.stringify(origin)});});app.on('window-all-closed',()=>app.quit());`,
    );
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key, value]) => key !== "ELECTRON_RUN_AS_NODE" && value !== undefined,
      ),
    ) as Record<string, string>;
    let desktop: Awaited<ReturnType<typeof _electron.launch>> | undefined;
    try {
      desktop = await _electron.launch({
        args: [join(directory, "main.cjs"), "--force-device-scale-factor=1"],
        env,
      });
      const main = await desktop.firstWindow();
      await main.waitForFunction(() => (window as any).written === true);
      // Hover inside the name, after its first space: the whole path is one link.
      const cell = await main.evaluate(() => (window as any).cell());
      const column = line.indexOf("Plan") + 1;
      // In a deep checkout the path wraps, and "Plan" stands on the next row.
      const x = cell.left + ((column % 120) + 0.5) * cell.width;
      const y = cell.top + (Math.floor(column / 120) + 0.5) * cell.height;
      await main.mouse.move(x - 4, y);
      await main.mouse.move(x, y);
      await main
        .locator("#hint")
        .getByText(`Ctrl+클릭으로 열기 · ${deckPath}`, { exact: true })
        .waitFor({ timeout: 10000 });
      const opened = main.waitForEvent("popup");
      await main.keyboard.down("Control");
      await main.mouse.click(x, y);
      await main.keyboard.up("Control");
      const page = await opened;
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text());
      });
      await page
        .getByText("슬라이드 1 / 2", { exact: true })
        .waitFor({ timeout: 20000 });
      const first = page.locator('[data-slide="0"] .pptx-slide');
      await first.getByText("분기 보고 · Q3", { exact: true }).waitFor();
      assert.equal(downloads, 1);

      // tsx names the helper functions below; give the page its no-op helper.
      await page.evaluate("window.__name = (f) => f");
      const facts = await page.evaluate(() => {
        const slide = document.querySelector('[data-slide="0"] .pptx-slide')!;
        const spans = [...slide.querySelectorAll("span")];
        const span = (text: string) => spans.find((s) => s.textContent === text)!;
        const holder = (text: string) => span(text).closest(".pptx-shape") as HTMLElement;
        const style = (el: Element) => getComputedStyle(el);
        const fill = (text: string) =>
          holder(text).querySelector(".pptx-geometry path")?.getAttribute("fill");
        const image = slide.querySelector(".pptx-picture img") as HTMLImageElement;
        const cells = [...slide.querySelectorAll(".pptx-table td")] as HTMLElement[];
        const dot = [...slide.querySelectorAll(".pptx-shape")].find(
          (s) => s.querySelector("path")?.getAttribute("fill") === "rgb(22, 163, 74)",
        ) as HTMLElement | undefined;
        const second = document.querySelector('[data-slide="1"]')!;
        return {
          titleFont: style(span("분기 보고 · Q3")).fontFamily,
          titleColor: style(span("분기 보고 · Q3")).color,
          titleSize: style(span("분기 보고 · Q3")).fontSize,
          bodyWidth: holder("첫 번째 요점").style.width,
          bullets: [...slide.querySelectorAll(".pptx-bullet")].map((b) => b.textContent),
          bold: style(span("요점")).fontWeight,
          calloutFill: fill("강조 상자"),
          calloutText: style(span("강조 상자")).color,
          footerFill: fill("MASTER FOOTER"),
          masterPlaceholders: spans.some((s) => /Master|Layout/.test(s.textContent || "")),
          imageWidth: image?.naturalWidth,
          imageSource: image?.src.slice(0, 5),
          images: slide.querySelectorAll("img").length,
          markup: spans.some((s) => s.textContent === '<img src=x onerror="window.pwned=1">'),
          pwned: (window as any).pwned,
          headerBackground: cells[0] && style(cells[0]).backgroundColor,
          headerColor: cells[0] && style(cells[0].querySelector("span")!).color,
          cells: cells.map((c) => c.textContent),
          dotWidth: dot?.style.width,
          chart: slide.textContent?.includes("표시할 수 없는 차트"),
          secondHidden: second.classList.contains("hidden-slide"),
          captions: [...document.querySelectorAll(".slides-item > figcaption")].map((c) => c.textContent),
          secondBackground: (second.querySelector(".pptx-slide") as HTMLElement | null)?.style.background,
          numbers: [...second.querySelectorAll(".pptx-bullet")].map((b) => b.textContent),
          download: !!document.querySelector('a[download="Quarterly Review – Team + AI Plan (1).pptx"]'),
        };
      });
      assert.match(facts.titleFont, /^"?Georgia/);
      assert.equal(facts.titleColor, "rgb(31, 41, 55)");
      assert.ok(Math.abs(parseFloat(facts.titleSize) - (44 * 4) / 3) < 0.01);
      // The body placeholder takes the layout's narrower box, not the master's.
      assert.equal(facts.bodyWidth, "544px");
      assert.deepEqual(facts.bullets, ["•", "–", "•"]);
      assert.equal(facts.bold, "700");
      assert.equal(facts.calloutFill, "rgb(37, 99, 235)");
      assert.equal(facts.calloutText, "rgb(255, 255, 255)");
      assert.equal(facts.footerFill, "rgb(220, 38, 38)");
      assert.equal(facts.masterPlaceholders, false);
      assert.equal(facts.imageWidth, 40);
      assert.equal(facts.imageSource, "blob:");
      assert.equal(facts.images, 1);
      assert.equal(facts.markup, true);
      assert.equal(facts.pwned, undefined);
      assert.equal(facts.headerBackground, "rgb(37, 99, 235)");
      assert.equal(facts.headerColor, "rgb(255, 255, 255)");
      assert.deepEqual(facts.cells, ["항목", "값", "매출", "120", "비용", "80"]);
      assert.equal(facts.dotWidth, "48px");
      assert.equal(facts.chart, true);
      assert.equal(facts.secondHidden, true);
      assert.deepEqual(facts.captions, ["1", "2 · 숨김 슬라이드"]);
      assert.match(facts.secondBackground || "", /rgb\(17, 24, 39\)/);
      assert.deepEqual(facts.numbers, ["1.", "2."]);
      assert.equal(facts.download, true);

      // The whole slide fits the window and keeps its 16:9 shape.
      const frame = await page.locator('[data-slide="0"] .slides-frame').boundingBox();
      const list = await page.locator(".slides-list").boundingBox();
      assert.ok(frame && list);
      assert.ok(frame.width > 500 && frame.width <= list.width);
      assert.ok(frame.height <= list.height);
      assert.ok(Math.abs(frame.width / frame.height - 16 / 9) < 0.01);
      await page.screenshot({ path: join(directory, "slides.png") });

      await page.getByRole("button", { name: "다음 슬라이드", exact: true }).click();
      await page
        .getByText("슬라이드 2 / 2", { exact: true })
        .waitFor({ timeout: 5000 });
      await page.screenshot({ path: join(directory, "slides-2.png") });
      assert.deepEqual(errors, []);
    } finally {
      await desktop?.close();
      server.close();
      files.shutdown();
    }
  },
);
