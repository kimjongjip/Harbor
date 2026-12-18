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
import { sampleDocument, sampleWorkbook, MARKUP } from "./office/test-office.js";

test(
  "Ctrl+clicking an Excel path opens its sheets, and a Word file opens as a page",
  { skip: process.platform !== "win32", timeout: 120000 },
  async () => {
    const root = resolve(".cache/office-browser-tests");
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(join(root, "run-"));
    const docs = join(directory, "docs");
    await mkdir(docs, { recursive: true });
    const bookPath = join(docs, "분기 실적 (최종).xlsx");
    const docPath = join(docs, "연구 보고서.docx");
    await writeFile(bookPath, sampleWorkbook());
    await writeFile(docPath, sampleDocument());
    const host = { id: "fixture", name: "Office fixture", kind: "local", defaultCwd: docs } as HostConfig;
    const files = new Files(() => undefined);
    const line = `❯ ${bookPath}`;
    const code = `import React,{useEffect,useRef,useState}from'react';import{createRoot}from'react-dom/client';
import{Terminal}from'@xterm/xterm';import'@xterm/xterm/css/xterm.css';
import{PreviewProvider,usePreview}from'./src/client/ResourcePreview';import{installTerminalLinks}from'./src/client/terminalLinks';
import{ThemeProvider}from'./src/client/Theme';import{TypographyProvider}from'./src/client/Typography';import{setToken}from'./src/client/api';
import'./src/client/styles.css';import'./src/client/themes.css';import'./src/client/rich-content.css';
setToken('fixture-only');
function Term(){const open=usePreview();const mount=useRef(null);const[hint,setHint]=useState('');
useEffect(()=>{const t=new Terminal({cols:120,rows:8,fontSize:14});t.open(mount.current);window.cell=()=>{const box=mount.current.querySelector('.xterm-screen').getBoundingClientRect();return{left:box.left,top:box.top,width:box.width/t.cols,height:box.height/t.rows};};
window.openPreview=(path)=>open(path,{hostId:'fixture',cwd:${JSON.stringify(docs)}});
const dispose=installTerminalLinks(t,href=>open(href,{hostId:'fixture',cwd:${JSON.stringify(docs)}}),setHint);
t.write(${JSON.stringify(line)},()=>{window.written=true;});return()=>{dispose();t.dispose();};},[]);
return <><div ref={mount} style={{width:1100,height:200}}/><p id="hint">{hint}</p></>;}
const target=new URLSearchParams(location.hash.slice(1)).get('target');
createRoot(document.getElementById('root')).render(<ThemeProvider><TypographyProvider><PreviewProvider hosts={[${JSON.stringify(host)}]} onFolder={()=>{}} standalone={!!target} initialTarget={target?JSON.parse(target):undefined}>{!target&&<Term/>}</PreviewProvider></TypographyProvider></ThemeProvider>);`;
    await build({
      stdin: { contents: code, resolveDir: process.cwd(), sourcefile: "office-fixture.tsx", loader: "tsx" },
      bundle: true,
      outfile: join(directory, "fixture.js"),
      format: "esm",
      external: ["/fonts/*"],
      loader: { ".woff": "file", ".woff2": "file", ".ttf": "file" },
      logLevel: "silent",
    });
    const app = express();
    app.get("/api/hosts/fixture/files/preview", async (req, res) =>
      res.json(await files.preview(host, String(req.query.path), String(req.query.cwd))),
    );
    app.get("/api/hosts/fixture/files/download", async (req, res) => {
      if (req.query.token !== "fixture-only") {
        res.status(403).json({ error: "token" });
        return;
      }
      const file = await files.download(host, String(req.query.path));
      res.attachment(file.name);
      res.setHeader("Content-Length", file.size);
      res.setHeader("Content-Type", "application/octet-stream");
      await pipeline(file.read(), res);
    });
    app.use("/fonts", express.static(resolve("public/fonts")));
    app.use(express.static(directory));
    app.get("/", (_req, res) =>
      res.type("html").send('<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script>'),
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
      Object.entries(process.env).filter(([key, value]) => key !== "ELECTRON_RUN_AS_NODE" && value !== undefined),
    ) as Record<string, string>;
    let desktop: Awaited<ReturnType<typeof _electron.launch>> | undefined;
    try {
      desktop = await _electron.launch({ args: [join(directory, "main.cjs"), "--force-device-scale-factor=1"], env });
      const main = await desktop.firstWindow();
      await main.waitForFunction(() => (window as any).written === true);
      // Hover inside the name, after its first space: the whole path is one link.
      const cell = await main.evaluate(() => (window as any).cell());
      const column = line.indexOf("(최종)") + 1;
      const x = cell.left + (column + 0.5) * cell.width;
      const y = cell.top + 0.5 * cell.height;
      await main.mouse.move(x - 4, y);
      await main.mouse.move(x, y);
      await main.locator("#hint").getByText(`Ctrl+클릭으로 열기 · ${bookPath}`, { exact: true }).waitFor({ timeout: 10000 });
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
      const grid = page.locator(".sheet-grid");
      await grid.locator('[data-cell="A1"]').getByText("분기 실적 보고").waitFor({ timeout: 20000 });
      await page.evaluate("window.__name = (f) => f");
      const sheet = await page.evaluate(() => {
        const td = (ref: string) => document.querySelector(`[data-cell="${ref}"]`) as HTMLTableCellElement | null;
        const style = (ref: string) => getComputedStyle(td(ref)!);
        return {
          tabs: [...document.querySelectorAll(".sheet-tabs [role=tab]")].map((t) => [t.textContent, t.getAttribute("aria-selected"), t.classList.contains("hidden-sheet")]),
          columns: [...document.querySelectorAll(".sheet-grid thead th")].map((t) => t.textContent),
          rows: [...document.querySelectorAll(".sheet-grid tbody th")].map((t) => t.textContent),
          titleSpan: td("A1")?.colSpan,
          titleSize: style("A1").fontSize,
          money: td("B3")?.textContent,
          percent: td("C3")?.textContent,
          decimal: td("C5")?.textContent,
          decimalFill: style("C5").backgroundColor,
          date: td("B7")?.textContent,
          formulaValue: td("B5")?.textContent,
          headerFill: style("B2").backgroundColor,
          headerColor: style("B2").color,
          headerWeight: style("B2").fontWeight,
          headerAlign: style("B2").textAlign,
          moneyAlign: style("B3").textAlign,
          bottomLine: style("B3").borderBottomStyle + " " + style("B3").borderBottomWidth + " " + style("B3").borderBottomColor,
          wrapped: style("A8").whiteSpace,
          wrappedHeight: td("A8")!.getBoundingClientRect().height,
          markup: td("A9")?.textContent,
          boolean: td("B9")?.textContent,
          error: td("C9")?.textContent,
          hiddenColumn: !!td("D3"),
          spill: style("A11").overflow,
          frozen: style("A2").position,
          note: document.querySelector(".sheet-note")?.textContent,
          pwned: (window as any).pwned,
          images: document.querySelectorAll(".sheet-grid img").length,
        };
      });
      assert.deepEqual(sheet.tabs, [["요약", "true", false], ["데이터", "false", false], ["숨김", "false", true]]);
      // Hidden column D and hidden row 10 are left out, as Excel shows them.
      assert.deepEqual(sheet.columns, ["", "A", "B", "C", "E"]);
      assert.deepEqual(sheet.rows, ["1", "2", "3", "4", "5", "6", "7", "8", "9", "11"]);
      assert.equal(sheet.titleSpan, 3);
      assert.equal(sheet.titleSize, "18.6667px");
      assert.equal(sheet.money, "1,234,567원");
      assert.equal(sheet.percent, "25.60%");
      assert.equal(sheet.decimal, "1,234.50");
      assert.equal(sheet.decimalFill, "rgb(255, 242, 204)");
      assert.equal(sheet.date, "2023년 3월 15일");
      assert.equal(sheet.formulaValue, "500,000원");
      assert.equal(sheet.headerFill, "rgb(68, 114, 196)");
      assert.equal(sheet.headerColor, "rgb(255, 255, 255)");
      assert.equal(sheet.headerWeight, "700");
      assert.equal(sheet.headerAlign, "center");
      assert.equal(sheet.moneyAlign, "right");
      assert.equal(sheet.bottomLine, "solid 2px rgb(220, 38, 38)");
      assert.equal(sheet.wrapped, "pre-wrap");
      assert.ok(sheet.wrappedHeight >= 60, `wrapped row ${sheet.wrappedHeight}`);
      assert.equal(sheet.markup, MARKUP);
      assert.equal(sheet.boolean, "TRUE");
      assert.equal(sheet.error, "#DIV/0!");
      assert.equal(sheet.hiddenColumn, false);
      assert.equal(sheet.spill, "visible");
      assert.equal(sheet.frozen, "sticky");
      assert.match(sheet.note || "", /그림·차트 1개/);
      assert.equal(sheet.pwned, undefined);
      assert.equal(sheet.images, 0);
      // The formula bar shows the formula behind a value.
      await grid.locator('[data-cell="B5"]').click();
      await page.locator(".sheet-formula-bar").getByText("=B3-B4", { exact: true }).waitFor();
      assert.equal(await page.locator(".sheet-address").textContent(), "B5");
      await grid.locator('[data-cell="C3"]').click();
      assert.equal(await page.locator(".sheet-input").textContent(), "0.256");
      await page.screenshot({ path: join(directory, "sheet.png") });
      // A long sheet shows its first rows, then more on request.
      await page.getByRole("tab", { name: "데이터" }).click();
      await grid.locator('[data-cell="B500"]').getByText("1000", { exact: true }).waitFor();
      assert.equal(await grid.locator("tbody tr").count(), 500);
      await page.getByRole("button", { name: "다음 700행 보기" }).click();
      await grid.locator('[data-cell="A1200"]').waitFor();
      assert.equal(await grid.locator("tbody tr").count(), 1200);
      // Rows on either side of each parsing slice are all there, in order.
      const misplaced = await page.evaluate(() =>
        [...document.querySelectorAll(".sheet-grid tbody tr")]
          .map((tr, i) => [tr.children[1]?.textContent, tr.children[2]?.textContent, String(i + 1), String((i + 1) * 2)])
          .filter(([a, b, ea, eb]) => a !== ea || b !== eb).length,
      );
      assert.equal(misplaced, 0);
      await page.getByRole("tab", { name: "숨김" }).click();
      await grid.locator('[data-cell="A1"]').getByText("비밀").waitFor();
      assert.deepEqual(errors, []);

      // A Word document opens as a page.
      const second = main.waitForEvent("popup");
      await main.evaluate((path) => (window as any).openPreview(path), docPath);
      const word = await second;
      const wordErrors: string[] = [];
      word.on("pageerror", (error) => wordErrors.push(error.message));
      word.on("console", (message) => {
        if (message.type() === "error") wordErrors.push(message.text());
      });
      const pageEl = word.locator(".docx-page");
      await pageEl.getByText("마지막 문단").waitFor({ timeout: 20000 });
      await word.evaluate("window.__name = (f) => f");
      await word.waitForFunction(() => (document.querySelector(".docx-page img") as HTMLImageElement | null)?.complete);
      const doc = await word.evaluate(() => {
        const page = document.querySelector(".docx-page")!;
        const spans = [...page.querySelectorAll("span")];
        const span = (text: string) => spans.find((s) => s.textContent === text)!;
        const style = (el: Element) => getComputedStyle(el);
        const heading = page.querySelector("h1:not(.docx-title)")!;
        const image = page.querySelector("img") as HTMLImageElement;
        const cells = [...page.querySelectorAll(".docx-table td")] as HTMLTableCellElement[];
        return {
          title: page.querySelector("h1.docx-title")?.textContent,
          heading: heading.textContent,
          headingColor: style(heading).color,
          headingSize: style(heading).fontSize,
          bold: style(span("굵은 글씨")).fontWeight,
          italic: style(span("기울임")).fontStyle,
          red: style(span("빨간 글씨")).color,
          highlight: style(span("형광")).backgroundColor,
          superscript: style(span("2")).verticalAlign,
          noteRef: page.querySelector(".docx-note-ref")?.textContent,
          notes: page.querySelector(".docx-notes")?.textContent,
          markers: [...page.querySelectorAll(".docx-marker")].map((m) => m.textContent),
          link: (page.querySelector("a") as HTMLAnchorElement | null)?.href,
          linkText: page.querySelector("a")?.textContent,
          markup: page.textContent?.includes('<img src=x onerror="window.pwned=1">'),
          pwned: (window as any).pwned,
          field: page.textContent?.includes("현재 쪽: 7 · 추가된 글"),
          instruction: page.textContent?.includes("PAGE"),
          deleted: page.textContent?.includes("삭제된 글"),
          cells: cells.map((c) => [c.textContent, c.rowSpan, c.colSpan]),
          firstFill: cells[0] && style(cells[0]).backgroundColor,
          bordered: page.querySelector(".docx-table")?.classList.contains("bordered"),
          imageSource: image?.src.slice(0, 5),
          imageWidth: image?.naturalWidth,
          imageShown: image?.getBoundingClientRect().width,
          imageAlt: image?.alt,
          pageBreak: !!page.querySelector(".docx-page-break"),
          pageWidth: (page as HTMLElement).style.width,
        };
      });
      assert.equal(doc.title, "연구 보고서");
      assert.equal(doc.heading, "개요");
      assert.equal(doc.headingColor, "rgb(47, 84, 150)");
      assert.equal(doc.headingSize, "21.3333px");
      assert.equal(doc.bold, "700");
      assert.equal(doc.italic, "italic");
      assert.equal(doc.red, "rgb(220, 38, 38)");
      assert.equal(doc.highlight, "rgb(255, 255, 0)");
      assert.equal(doc.superscript, "super");
      assert.equal(doc.noteRef, "1");
      assert.match(doc.notes || "", /각주 내용입니다\./);
      assert.deepEqual(doc.markers, ["•", "•", "1.", "a)", "2."]);
      assert.equal(doc.link, "https://example.com/docs");
      assert.equal(doc.linkText, "공식 문서");
      assert.equal(doc.markup, true);
      assert.equal(doc.pwned, undefined);
      assert.equal(doc.field, true);
      assert.equal(doc.instruction, false);
      assert.equal(doc.deleted, false);
      assert.deepEqual(doc.cells, [
        ["구분", 1, 1], ["항목", 1, 1], ["값", 1, 1],
        ["그룹", 2, 1], ["A", 1, 1], ["1", 1, 1],
        ["B", 1, 1], ["2", 1, 1],
        ["합계", 1, 2], ["3", 1, 1],
      ]);
      assert.equal(doc.firstFill, "rgb(217, 226, 243)");
      assert.equal(doc.bordered, true);
      assert.equal(doc.imageSource, "blob:");
      assert.equal(doc.imageWidth, 40);
      assert.equal(doc.imageShown, 40);
      assert.equal(doc.imageAlt, "파란 막대");
      assert.equal(doc.pageBreak, true);
      assert.match(doc.pageWidth, /^793\.7\d*px$/);
      await word.screenshot({ path: join(directory, "document.png") });
      assert.deepEqual(wordErrors, []);
    } finally {
      await desktop?.close();
      server.close();
      files.shutdown();
    }
  },
);
