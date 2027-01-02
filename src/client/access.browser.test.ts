import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir } from "node:fs/promises";
import { resolve, join } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import express from "express";
import { build } from "esbuild";
import { chromium } from "playwright";

// What every screen owes to the keyboard and to weak eyes: docs/maintainer-guide.md.
test("tabs, windows and buttons work with the keyboard and show what is possible", { timeout: 90000 }, async () => {
  const root = resolve(".cache/access-browser-tests");
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, "run-"));
  await build({
    stdin: {
      contents: `import React,{useState}from'react';import{createRoot}from'react-dom/client';
import{Modal}from'./src/client/Dialogs';import{NewTerminalDialog}from'./src/client/TerminalWorkspace';import{tabKeys,tabStop}from'./src/client/tab-keys';
import'./src/client/harbor.css';import'./src/client/styles.css';import'./src/client/themes.css';import'./src/client/access.css';
window.fetch=async()=>new Response('{}',{headers:{'Content-Type':'application/json'}});
function Fixture(){const[tab,setTab]=useState('a'),[open,setOpen]=useState(''),[off,setOff]=useState(false),[over,setOver]=useState(false);
return <><div role="tablist" onKeyDown={tabKeys}>{['a','b','c'].map(k=><button key={k} role="tab" aria-selected={tab===k} tabIndex={tabStop(tab===k)} onClick={()=>setTab(k)}>{k}</button>)}</div>
<button onClick={()=>setOpen('window')}>open window</button><button onClick={()=>setOpen('terminal')}>open terminal</button>
<button className="button primary" disabled>blocked</button><button className="button primary">ready</button><button className="insights-heading">low</button>
{open==='window'&&<Modal title="Window" onClose={()=>setOpen('')}><input aria-label="name"/><button disabled={off} onClick={()=>setOff(true)}>once</button><button onClick={()=>setOver(true)}>over</button></Modal>}
{over&&<Modal title="Over" onClose={()=>setOver(false)}><button>inner</button></Modal>}
{open==='terminal'&&<NewTerminalDialog hosts={[{id:'remote',kind:'ssh',name:'Fixture SSH',address:'fixture.invalid'}]} initialHostId="remote" credentialStorageAvailable onClose={()=>setOpen('')} onCreated={()=>{}}/>}</>}
createRoot(document.getElementById('root')).render(<Fixture/>);`,
      resolveDir: process.cwd(),
      sourcefile: "access-fixture.tsx",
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
  app.use(express.static(directory));
  app.get("/", (_req, res) =>
    res
      .type("html")
      .send('<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script>'),
  );
  const server = createServer(app);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(10000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${(server.address() as { port: number }).port}/`);
    const chosen = () => page.locator('[role="tab"][aria-selected="true"]').textContent();
    const focused = () =>
      page.evaluate(() => document.activeElement?.getAttribute("aria-label") || document.activeElement?.textContent);

    // One Tab stop for the row; the arrows go round in it.
    await page.keyboard.press("Tab");
    assert.equal(await focused(), "a");
    for (const [key, expected] of [
      ["ArrowRight", "b"],
      ["End", "c"],
      ["ArrowRight", "a"],
      ["ArrowLeft", "c"],
      ["Home", "a"],
    ]) {
      await page.keyboard.press(key);
      assert.equal(await chosen(), expected, key);
      assert.equal(await focused(), expected, key);
    }
    assert.notEqual(
      await page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle),
      "none",
      "the keyboard's place is seen",
    );
    await page.keyboard.press("Tab");
    assert.equal(await focused(), "open window");

    // A window: the keyboard stays in it, also when what it stood on is switched off.
    await page.keyboard.press("Enter");
    await page.getByRole("dialog").waitFor();
    assert.equal(await focused(), "name", "the first field is ready to write in");
    assert.equal(
      await page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle),
      "none",
      "a field shows it on its edge alone",
    );
    await page.getByRole("button", { name: "once" }).click();
    await page.getByRole("button", { name: "once", disabled: true }).waitFor();
    await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
    await page.keyboard.press("Tab");
    assert.equal(await focused(), "창 닫기");
    // Esc that ends a syllable is not one for the window.
    await page.getByLabel("name").focus();
    await page.evaluate(() =>
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, isComposing: true }),
      ),
    );
    await page.waitForTimeout(50);
    assert.equal(await page.getByRole("dialog").count(), 1);
    // A window over a window: the keyboard stays in the upper one, and Esc closes only that.
    await page.getByRole("button", { name: "over" }).click();
    await page.getByRole("dialog", { name: "Over" }).waitFor();
    assert.equal(await focused(), "창 닫기");
    for (const expected of ["inner", "창 닫기", "inner"]) {
      await page.keyboard.press("Tab");
      assert.equal(await focused(), expected);
    }
    await page.keyboard.press("Escape");
    await page.getByRole("dialog", { name: "Over" }).waitFor({ state: "detached" });
    assert.equal(await page.getByRole("dialog").count(), 1);
    assert.equal(await focused(), "over");
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "detached" });
    assert.equal(await focused(), "open window", "back to where it was opened");

    // The words beside a box belong to the box.
    await page.getByRole("button", { name: "open terminal" }).click();
    const save = page.getByRole("checkbox", { name: "이 컴퓨터에 로그인 저장" });
    const before = await save.isChecked();
    await page.getByText("이 컴퓨터에 로그인 저장").click();
    assert.equal(await save.isChecked(), !before);
    await page.keyboard.press("Escape");

    // Blue is the next step; what cannot be pressed is not blue.
    const look = (name: string) =>
      page.getByRole("button", { name, exact: true }).evaluate((e) => getComputedStyle(e).backgroundColor);
    assert.equal(await look("ready"), "rgb(32, 112, 232)");
    assert.notEqual(await look("blocked"), "rgb(32, 112, 232)");

    // Low words take a press in the space above and below them as well.
    const low = (await page.getByRole("button", { name: "low" }).boundingBox())!;
    assert.ok(low.height < 28);
    for (const y of [low.y + low.height / 2 - 13, low.y + low.height / 2 + 13])
      assert.equal(await page.evaluate(([x, top]) => document.elementFromPoint(x, top)?.textContent, [low.x + 5, y]), "low");
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    server.close();
  }
});
