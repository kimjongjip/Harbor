import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { isDeepStrictEqual } from "node:util";

const electron = createRequire(import.meta.url)("electron") as unknown as string;

// The real desktop program with a backend that only says what the test wants. Its
// pages listen to `beforeunload`, as Harbor's own do. Its windows are fully
// transparent, have no button in the taskbar and never take the keyboard;
// balloons and questions are written down and not shown. The test talks to it
// directly: Playwright makes every page believe it is looked at.
const main = `
const electron = require("electron");
const { app, BrowserWindow, Tray, dialog } = electron;
const fs = require("node:fs");
const seen = (global.seen = { balloons: [], questions: [], answers: [] });
const { showInactive } = BrowserWindow.prototype;
BrowserWindow.prototype.show = function () {
  this.setOpacity(0);
  this.setSkipTaskbar(true);
  this.setIgnoreMouseEvents(true);
  showInactive.call(this);
};
BrowserWindow.prototype.focus = function () {};
const { setToolTip, setContextMenu, destroy } = Tray.prototype;
Tray.prototype.setToolTip = function (text) { seen.tip = text; setToolTip.call(this, text); };
Tray.prototype.setContextMenu = function (menu) { seen.menu = menu; setContextMenu.call(this, menu); };
Tray.prototype.destroy = function () { seen.tip = undefined; destroy.call(this); };
Tray.prototype.displayBalloon = function ({ title }) { seen.balloons.push(title); };
dialog.showMessageBox = async (...given) => {
  const answer = seen.answers.shift();
  const { message, cancelId } = given.pop();
  // A user needs a moment to answer. Without its window a question is gone.
  if (answer) await new Promise((resolve) => setTimeout(resolve, 300));
  seen.questions.push(message);
  if (!answer) throw new Error("no answer prepared");
  return given[0]?.isDestroyed() ? { response: cancelId } : answer;
};
dialog.showErrorBox = (title, text) => fs.writeFileSync(process.env.FIXTURE_ERROR, title + "\\n" + text);
app.on("will-quit", () => fs.writeFileSync(process.env.FIXTURE_LAST, JSON.stringify(seen, ["tip", "questions"])));
if (process.send)
  process.on("message", async ({ id, code, given }) => {
    try {
      process.send({ id, value: await eval("(" + code + ")")(electron, given) });
    } catch (error) {
      process.send({ id, error: String(error) });
    }
  });
require("./desktop/main.cjs");
`;
const server = (version: string) => `
import { createServer } from "node:http";
import { appendFileSync, writeFileSync } from "node:fs";
import path from "node:path";
const file = (name) => path.join(process.env.HARBOR_DATA_DIR, name);
const server = createServer((req, res) => {
  if (req.url === "/api/health") return res.end(JSON.stringify({ ok: true, name: "codex-harbor", version: ${JSON.stringify(version)} }));
  if (req.url === "/api/terminals/ids") return res.end("[]");
  if (req.url === "/say") {
    let text = "";
    return req.on("data", (part) => (text += part)).on("end", () => { process.send({ type: "harbor:background", ...JSON.parse(text) }); res.end(); });
  }
  if (req.url === "/page.js") return res.setHeader("Content-Type", "text/javascript").end('addEventListener("beforeunload", (event) => window.text && event.preventDefault())');
  res.setHeader("Content-Type", "text/html");
  res.end('<h1>Harbor</h1><script src="/page.js"></script>');
});
server.listen(Number(process.env.HARBOR_PORT), "127.0.0.1", () => writeFileSync(file("fixture-server.json"), JSON.stringify({ pid: process.pid, parent: process.ppid })));
process.on("message", ({ type }) => {
  appendFileSync(file("heard.txt"), type + "\\n");
  if (type === "harbor:teams-stop") setTimeout(() => process.send({ type: "harbor:teams-stopped" }), 200);
  if (type === "harbor:shutdown") server.close(() => process.exit(0));
});
process.on("disconnect", () => process.exit(0));
`;

const running = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async <T>(what: string, look: () => Promise<T | false>): Promise<T> => {
  for (let i = 0; ; i++) {
    const value = await look().catch(() => undefined);
    if (value) return value;
    assert.ok(i < 150, what);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
};

const inTime = <T>(one: Promise<T>, what: string) => {
  let timer: NodeJS.Timeout;
  return Promise.race([one, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(what)), 20_000)))]).finally(() => clearTimeout(timer));
};
const options = { skip: process.platform !== "win32", timeout: 120_000 };
const hang = "for (const end = Date.now() + 5000; Date.now() < end; );";
const oneTeam = { teams: 1, working: 1, waiting: 0, titles: ["화면 고치기"], keepAwake: true };

/** Harbor with one open window and its own data and port. The given files replace its own. */
async function desktop(t: TestContext, files: Record<string, string> = {}) {
  const root = path.resolve(".cache/desktop-background-tests");
  await mkdir(root, { recursive: true });
  const fixture = await mkdtemp(path.join(root, "run-"));
  const { version } = JSON.parse(await readFile("package.json", "utf8"));
  const install = async (name: string, version: string) => {
    const folder = path.join(fixture, name);
    await mkdir(path.join(folder, "dist"), { recursive: true });
    await cp("desktop", path.join(folder, "desktop"), { recursive: true });
    await writeFile(path.join(folder, "package.json"), JSON.stringify({ name: "harbor-background-fixture", version, main: "fixture-main.cjs" }));
    await writeFile(path.join(folder, "fixture-main.cjs"), main);
    await writeFile(path.join(folder, "dist", "server.mjs"), server(version));
    return folder;
  };
  const app = await install("app", version);
  for (const [file, text] of Object.entries(files)) await writeFile(path.join(app, file), text);
  const state = path.join(fixture, "state");
  await mkdir(state);
  const reservation = createServer();
  await new Promise<void>((resolve) => reservation.listen(0, "127.0.0.1", resolve));
  const { port } = reservation.address() as { port: number };
  await new Promise<void>((resolve) => reservation.close(() => resolve()));
  const { ELECTRON_RUN_AS_NODE: _, ...inherited } = process.env as Record<string, string>;
  const env = {
    ...inherited,
    HARBOR_PORT: String(port),
    HARBOR_DATA_DIR: state,
    HARBOR_DESKTOP_PROFILE: path.join(fixture, "profile"),
    HARBOR_NODE: process.execPath,
    FIXTURE_ERROR: path.join(state, "error.txt"),
    FIXTURE_LAST: path.join(state, "last.json"),
    NODE_ENV: "production",
  };
  const backend = async () => JSON.parse(await readFile(path.join(state, "fixture-server.json"), "utf8")) as { pid: number; parent: number };
  const heard = async () => (await readFile(path.join(state, "heard.txt"), "utf8")).trim().split("\n");
  /** What was seen when Harbor quit. */
  const last = async () => JSON.parse(await readFile(env.FIXTURE_LAST, "utf8")) as { tip?: string; questions: string[] };
  const say = (what: object) => fetch(`http://127.0.0.1:${port}/say`, { method: "POST", body: JSON.stringify(what) });

  const child = spawn(electron, [app], { env, stdio: ["ignore", "ignore", "ignore", "ipc"] });
  const ended = new Promise((resolve) => child.once("exit", resolve));
  t.after(async () => {
    child.kill();
    await ended;
    assert.ok(fixture.startsWith(root + path.sep));
    await rm(fixture, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  let calls = 0;
  /** Runs a function in the main process of the desktop. */
  const run = <T, G = undefined>(work: (electron: typeof import("electron"), given: G) => T, given?: G) =>
    new Promise<Awaited<T>>((resolve, reject) => {
      const id = ++calls;
      const answer = (message: any) => {
        if (message.id !== id) return;
        child.off("message", answer);
        message.error ? reject(new Error(message.error)) : resolve(message.value);
      };
      child.on("message", answer);
      child.send({ id, code: String(work), given }, (error) => error && reject(error));
    });
  /** From the oldest to the newest. */
  const windows = () => run(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((win) => ({ id: win.id, visible: win.isVisible() })).sort((a, b) => a.id - b.id));
  const visible = async () => (await windows())[0]!.visible;
  /** These windows are there and no other, all of them visible or none. */
  const left = (ids: number[], visible: boolean) => until(`${visible ? "visible" : "hidden"} and nothing else: ${ids}`, async () => isDeepStrictEqual(await windows(), ids.map((id) => ({ id, visible }))));
  const inPage = async (code: string, id?: number) =>
    run(({ BrowserWindow }, { id, code }) => BrowserWindow.fromId(id)!.webContents.executeJavaScript(code, true) as Promise<unknown>, { id: id ?? (await windows())[0]!.id, code });
  const isOpen = async (id?: number) => (await inPage("document.title + document.body.innerText", id)) === "Harbor";
  /** Opens another window as a page does. */
  const open = async (address = "/") => {
    const before = (await windows()).map(({ id }) => id);
    await inPage(`void window.open("${address}")`);
    return until("another window is open", async () => {
      const [id] = (await windows()).map(({ id }) => id).filter((id) => !before.includes(id));
      return id !== undefined && (await isOpen(id)) && id;
    });
  };
  /** Closes these windows in the same moment. */
  const close = async (...ids: number[]) =>
    run(({ BrowserWindow }, ids) => ids.forEach((id) => BrowserWindow.fromId(id)!.close()), ids.length ? ids : [(await windows())[0]!.id]);
  const seen = () =>
    run(() => {
      const { menu, ...rest } = (global as any).seen;
      return { ...rest, labels: menu?.items.map((item: any) => item.label) } as { tip?: string; labels: string[]; balloons: string[]; questions: string[] };
    });
  const answer = (response: number, checkboxChecked = false) => run((_, given) => void (global as any).seen.answers.push(given), { response, checkboxChecked });
  /** Does what leads to a question, which gets this answer. */
  const asks = async (work: () => Promise<unknown>, response: number, checkboxChecked = false) => {
    const { length } = (await seen()).questions;
    await answer(response, checkboxChecked);
    await work();
    await until("a question", async () => (await seen()).questions.length > length);
  };
  const crash = (id?: number) => run(({ BrowserWindow }, id) => (id ? BrowserWindow.fromId(id)! : BrowserWindow.getAllWindows()[0]!).webContents.forcefullyCrashRenderer(), id);
  const startAgain = async (folder: string) => {
    const second = spawn(electron, [folder], { env, stdio: "ignore" });
    try {
      assert.equal(await inTime(new Promise((resolve) => second.once("exit", resolve)), "the second start did not end"), 0);
    } finally {
      second.kill();
    }
  };
  await until("the page is open", async () => (await visible()) && (await isOpen()));
  return { app, install, state, child, ended, backend, heard, last, say, run, windows, visible, left, inPage, open, close, crash, seen, answer, asks, startAgain };
}

test("a team keeps Harbor alive behind its icon, a second start opens it again, and quitting leaves nothing", options, async (t) => {
  const { app, install, state, child, ended, backend, heard, last, say, run, visible, inPage, close, seen, answer, startAgain } = await desktop(t);
  const looks = () => inPage("document.visibilityState");
  const awake = () => run(({ powerSaveBlocker }) => [0, 1, 2, 3, 4].filter((id) => powerSaveBlocker.isStarted(id)).length);
  assert.equal(await looks(), "visible");
  assert.deepEqual([(await seen()).tip, await awake()], [undefined, 0]);

  await say(oneTeam);
  await until("the icon is there", async () => (await seen()).tip === "Harbor · 팀 1개 · 일하는 중");
  assert.ok((await seen()).labels.includes("화면 고치기"));
  assert.equal(await awake(), 1);

  // Closing hides, and the page knows that nobody looks at it.
  await answer(0, true);
  await close();
  await until("the window is hidden", async () => !(await visible()));
  await until("the page is hidden", async () => (await looks()) === "hidden");
  assert.deepEqual((await seen()).questions, ["팀이 일하고 있습니다. 창을 닫아도 계속할까요?"]);
  assert.deepEqual((await seen()).balloons, ["Harbor가 계속 켜져 있습니다"]);
  assert.deepEqual(JSON.parse(await readFile(path.join(state, "last-window.json"), "utf8")), { lastWindow: "hide" });
  const first = await backend();
  assert.equal(first.parent, child.pid);
  assert.ok(running(first.pid));
  await say({ ...oneTeam, waiting: 1 });
  await until("a question is told", async () => (await seen()).balloons.includes("팀이 답을 기다립니다"));

  // Starting Harbor again brings the same window back.
  await startAgain(app);
  await until("the window is back", visible);
  await until("the page is visible", async () => (await looks()) === "visible");
  // As before: a window that is only covered or minimized goes on at full speed.
  assert.equal(await run(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.getBackgroundThrottling()), false);
  assert.equal((await backend()).pid, first.pid);

  // So does a newer Harbor, which cannot use this backend.
  await close();
  await until("hidden without a question", async () => !(await visible()));
  await startAgain(await install("newer", "99.0.0"));
  await until("the older window is back", visible);
  assert.match(await readFile(path.join(state, "error.txt"), "utf8"), /99\.0\.0[\s\S]*작업 표시줄 오른쪽의 Harbor 아이콘/);
  assert.equal((await seen()).questions.length, 1);

  // A crash behind the icon: the backend comes back, the app never left.
  await close();
  await until("hidden again", async () => !(await visible()));
  process.kill(first.pid);
  const second = await until("a new backend", async () => {
    const now = await backend();
    return now.pid !== first.pid && (await say(oneTeam)).ok && now;
  });
  assert.equal(second.parent, child.pid);
  assert.equal(await visible(), false);
  assert.equal((await seen()).tip, "Harbor · 팀 1개 · 일하는 중");

  // Unsaved text: the window comes back and nothing is lost by accident.
  await inPage("window.text = 'mine'");
  await answer(2);
  await run(() => (global as any).seen.menu.items.at(-1).click());
  await until("the text is shown", visible);
  await until("the question", async () => (await seen()).questions.at(-1) === "팀 1개가 일하고 있습니다. Harbor를 종료할까요?");
  assert.ok(running(second.pid) && child.exitCode === null);

  // The end: the turns first, then the backend, then the window with it.
  await answer(1);
  await run(({ Menu }) => Menu.getApplicationMenu()!.items[0]!.submenu!.items.at(-1)!.click());
  assert.equal(await inTime(ended, "Harbor did not quit"), 0);
  assert.equal((await last()).tip, undefined, "no dead icon stays behind");
  await until("the backend has ended", async () => !running(second.pid));
  assert.deepEqual(await heard(), ["harbor:teams-stop", "harbor:shutdown"]);
});

test("closing all windows at once does the same as closing the last one", options, async (t) => {
  const { app, backend, heard, say, run, windows, left, inPage, open, close, seen, asks, startAgain } = await desktop(t);
  await say(oneTeam);
  await until("the icon is there", async () => Boolean((await seen()).tip));

  // One question for all of them, and one window stays.
  const first = (await windows())[0]!.id;
  const second = await open();
  await asks(() => close(first, second), 0);
  await left([second], false);
  await startAgain(app);
  await left([second], true);

  // Another one that its page keeps goes behind the icon as well, with its text.
  const third = await open();
  await inPage("window.text = 'mine'", third);
  await asks(() => close(third, second), 2);
  await left([second, third], true);
  await asks(() => close(third, second), 0, true);
  await left([second, third], false);
  await startAgain(app);
  await left([second, third], true);
  assert.equal(await inPage("window.text", third), "mine");

  // A preview goes, whether it is closed together with the last one or after it.
  await close(second);
  await left([third], true);
  await close(third, await open("/?preview=1"));
  await left([third], false);
  await run(() => (global as any).seen.menu.items[0].click());
  await left([third], true);
  assert.equal(await inPage("window.text", third), "mine");
  await inPage("window.text = ''", third);
  const preview = await open("/?preview=1");
  await close(third);
  await left([preview], true);
  await close(preview);

  // A workspace waits behind the icon and does not come forward by itself, also
  // when a window gets lost.
  await left([preview + 1], false);
  await until("its page is open", async () => /^\?workspace=[\w-]+ hidden$/.test(String(await inPage("location.search + ' ' + document.visibilityState"))));
  await run(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.emit("ready-to-show"));
  await left([preview + 1], false);
  await run(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.destroy());
  await left([preview + 2], false);

  // Only a window hears that Windows ends.
  const { pid } = await backend();
  await run(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((win) => win.emit("session-end")));
  await until("the backend has ended", async () => !running(pid));
  assert.deepEqual(await heard(), ["harbor:shutdown"]);
  assert.deepEqual((await seen()).questions, Array(3).fill("팀이 일하고 있습니다. 창을 닫아도 계속할까요?"));
});

test("unsaved text goes only if the user says so, and nothing asks twice", options, async (t) => {
  const { ended, last, run, windows, left, inPage, open, close, crash, answer, asks } = await desktop(t);
  // Closing one of two windows. A page that hangs cannot say whether it has
  // some, and clicking again does not ask again.
  const first = (await windows())[0]!.id;
  const second = await open();
  await inPage("window.text = 'mine'", second);
  void inPage(hang, second);
  await asks(async () => {
    await close(second);
    await new Promise((resolve) => setTimeout(resolve, 500));
    await close(second);
  }, 1);
  assert.equal(await inPage("window.text", second), "mine");
  await asks(() => close(second), 0);
  await left([first], true);

  // Loading the page again, more than once in the life of a window.
  const reload = () =>
    run(({ BrowserWindow, Menu }) => {
      const [win] = BrowserWindow.getAllWindows();
      Menu.getApplicationMenu()!.items[2]!.submenu!.items[0]!.click({}, win, win!.webContents);
    });
  const loaded = () => until("the page is loaded again", async () => (await inPage("document.body.innerText + window.text")) === "Harborundefined");
  for (let i = 0; i < 2; i++) {
    await inPage("window.text = 'mine'");
    await asks(reload, 1);
    assert.equal(await inPage("window.text"), "mine");
    await asks(reload, 0);
    await loaded();
  }
  // After a crash there is nothing left to ask about.
  await inPage("window.text = 'mine'");
  await asks(crash, 0);
  await reload();
  await loaded();

  // Quitting has its own question, and needs no other.
  const third = await open();
  await inPage("window.text = 'mine'", third);
  void inPage(hang, first);
  await answer(0);
  await close(third, first);
  assert.equal(await inTime(ended, "Harbor did not quit"), 0);
  assert.deepEqual((await last()).questions, [
    ...Array(6).fill("저장하지 않은 내용이 있습니다. 버리고 계속할까요?"),
    "화면이 중단됐습니다.",
    "저장하지 않은 내용이 있습니다. Harbor를 종료할까요?",
  ]);
});

test("the restart of an update asks nothing, and a crashed page does not hold it up", options, async (t) => {
  const { app, ended, heard, last, say, run, inPage, open, crash, seen, answer, asks } = await desktop(t, {
    "desktop/updater.cjs": `module.exports = {
      DesktopUpdater: class { constructor(options) { global.updater = options; } },
      installationRoot: (root) => root,
      preparedNode: async () => process.env.HARBOR_NODE,
    }`,
    "desktop/update-restart.cjs": `process.on("disconnect", () => process.exit()); process.send({ type: "ready" })`,
  });
  await mkdir(path.join(app, ".runtime"));
  const restart = () => run((_, app) => (global as any).updater.restart(app, { sha: "a".repeat(40), version: "99.0.0" }) as Promise<void>, app);
  await say(oneTeam);
  await until("the icon is there", async () => Boolean((await seen()).tip));
  const [second, third] = [await open(), await open()];
  await inPage("window.text = 'mine'", second);
  await assert.rejects(restart(), /저장한 뒤 다시 시작을 눌러주세요/);

  // One page has crashed, and another one does while it is asked.
  await asks(() => crash(second), 0);
  void inPage(hang, third);
  void restart().catch(() => {});
  await answer(0);
  await crash(third);
  assert.equal(await inTime(ended, "the restart did not end Harbor"), 0);
  assert.deepEqual(new Set((await last()).questions), new Set(["화면이 중단됐습니다."]));
  assert.deepEqual(await heard(), ["harbor:teams-hold", "harbor:shutdown"]);
});
