import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import test from "node:test";
import express from "express";
import { build } from "esbuild";
import { _electron, type Page } from "playwright";
import { idleGroups } from "./crew-poses";

/** The page's clock starts at a time at which two groups of nine play, now and
 * in the next minute and a half. */
const nine = (since: number) => Array.from({ length: 9 }, (_, i) => ({ id: `m${i}`, since }));
let start = 1_800_000_000_000;
while ([0, 90_000].some((later) => idleGroups(nine(start - 3e5), start + later).length < 2))
  start += 90_000;

/** A made-up team; one letter for what each one does. */
const page = `
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { TeamScene } from "./src/client/TeamScene";
import "./src/client/themes.css";
Date.now = () => ${start} + performance.now();
const names = ["가온", "나래", "다온", "라온", "마루", "바다", "보람", "새봄", "소담", "아라", "여울", "이든", "지음", "하늘", "한결", "해솔"];
const jobs = ["팀 이끌기", "색인 만들기", "자료 조사", "속도 재기", "결과 반박", "글 정리", "화면 그리기", "파서 고치기"];
const kinds = ["cat", "robot", "fox", "human", "penguin", "dog", "frog"];
const looks = { w: "working", t: "thinking", c: "calling", q: "queued", f: "failed", a: "asleep", d: "done", p: "paused" };
const began = Date.now();
const team = (letters, says = {}) => [...letters].map((letter, i) => ({
  id: "m" + i, name: names[i], job: jobs[i % 8], animal: kinds[i % 7], outfit: i > 6 ? 1 : 0, leader: !i,
  look: looks[letter], since: letter === "a" ? began - 3e5 : began,
  ...(letter === "w" ? { scene: "write", doing: "TeamScene.tsx 고치는 중" } : {}),
  ...(says[i] ? { says: { id: String(100 + i), ...says[i] } } : {}),
}));
window.picked = [];
const pick = (id) => window.picked.push(id);
function App() {
  const [{ letters, says, width, height, motion, selected, away }, set] = useState({ letters: "wwcaaaq", says: {}, width: 1100, height: 700, motion: true });
  window.show = (next) => set((had) => ({ ...had, ...next }));
  const [members, setMembers] = useState([]);
  const key = letters + JSON.stringify(says);
  const [drawn, setDrawn] = useState("");
  if (drawn !== key) { setDrawn(key); setMembers(team(letters, says)); }
  return <div id="view" style={{ height: 700, overflow: "auto" }}>
    <div style={{ height: away ? 3000 : 0 }} />
    <div style={{ width, fontSize: 15 }}><TeamScene members={members} height={height} motion={motion} selected={selected} onPick={pick} /></div>
  </div>;
}
createRoot(document.getElementById("root")).render(<App />);
`;

async function openScene() {
  const root = resolve(".cache/team-scene-tests");
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, "run-"));
  await build({
    stdin: {
      contents: page,
      resolveDir: process.cwd(),
      sourcefile: "team-scene.tsx",
      loader: "tsx",
    },
    bundle: true,
    outfile: join(directory, "page.js"),
    jsx: "automatic",
    logLevel: "silent",
  });
  await writeFile(
    join(directory, "index.html"),
    '<!doctype html><html lang="ko"><meta charset="utf-8"><link rel="stylesheet" href="page.css"><style>body{margin:0}</style><div id="root"></div><script src="page.js"></script></html>',
  );
  const app = express();
  app.use("/crew", express.static(resolve("public/crew")));
  app.use(express.static(directory));
  const server = createServer(app).listen(0, "127.0.0.1");
  await once(server, "listening");
  const main = join(directory, "electron.cjs");
  // Drawn off the screen: a hidden window makes no frames, and nobody would walk.
  await writeFile(
    main,
    `const{app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, "user"))});app.disableHardwareAcceleration();
app.whenReady().then(()=>{const w=new BrowserWindow({show:false,width:1700,height:800,useContentSize:true,webPreferences:{offscreen:true,backgroundThrottling:false,contextIsolation:true,sandbox:true}});w.webContents.setFrameRate(30);w.webContents.on('paint',()=>{});w.loadURL('http://127.0.0.1:${(server.address() as AddressInfo).port}/')})`,
  );
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env as Record<string, string>;
  const desktop = await _electron.launch({ args: [main], env });
  const window = await desktop.firstWindow();
  const errors: string[] = [];
  window.on("pageerror", (error) => errors.push(error.message));
  window.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await window.waitForSelector(".team-scene[data-view]");
  return {
    window,
    errors,
    show: async (next: object) => {
      await window.evaluate((next) => (globalThis as any).show(next), next);
      // The width is known one frame later.
      await window.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      );
    },
    async close() {
      await desktop.close();
      server.closeAllConnections();
      server.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
    },
  };
}
/** How often a figure changes its picture in a second and a half, and what else moves. */
const running = (window: Page, only = "*") =>
  window.evaluate(
    (only) =>
      new Promise<number>((done) => {
        let changes =
          only === "*"
            ? document.getAnimations().filter((one) => one.playState === "running").length
            : 0;
        const watch = new MutationObserver(
          (all) => (changes += all.filter((one) => (one.target as Element).matches(only)).length),
        );
        watch.observe(document.querySelector(".team-scene")!, {
          subtree: true,
          attributes: true,
          attributeFilter: ["x", "cx", "cy"],
        });
        setTimeout(() => done(changes), 1500);
      }),
    only,
  );

test(
  "the office of a team: who does what, words over heads, walks, play, and no motion that nobody sees",
  { skip: process.platform !== "win32", timeout: 120000 },
  async () => {
    const { window, errors, show, close } = await openScene();
    try {
      const seat = (id: string) => window.locator(`.team-seat[data-member="${id}"]`);
      assert.match(await seat("m0").innerText(), /가온\s*팀 이끌기\s*TeamScene\.tsx\s*고치는 중/);
      assert.match(await seat("m2").innerText(), /다온\s*자료 조사\s*내 답 기다림/);
      assert.match(await seat("m6").innerText(), /차례 기다림/);
      assert.match(await seat("m3").innerText(), /라온\s*속도 재기\s*쉼/);
      assert.equal(await seat("m2").locator(".crew-art").getAttribute("data-pose"), "call");
      assert.equal(await window.locator("[data-leader]").count(), 1);
      assert.match(
        await window
          .locator("[data-leader]")
          .evaluate((one) => getComputedStyle(one, "::before").clipPath),
        /^polygon/,
        "the one who leads has a crown",
      );
      assert.equal(
        await window.getByRole("group", { name: "팀원" }).getByRole("button").count(),
        7,
      );

      // One place for each, and every text inside its own.
      for (const [letters, width] of [
        ["w", 420],
        ["wcaa", 420],
        ["wwcaaaq", 490],
        ["wwcaaaq", 760],
        ["wwcaaaqwfaaa", 760],
        ["wwcaaaqwfaaawwaa", 1100],
        ["wwcaaaqwfaaawwaa", 1600],
      ] as const) {
        await show({ letters, width });
        await window.waitForFunction(
          (n) => document.querySelectorAll(".team-seat").length === n,
          letters.length,
        );
        const wrong = await window.evaluate(() => {
          const room = document.querySelector(".team-space")!.getBoundingClientRect();
          const boxes = [...document.querySelectorAll<HTMLElement>(".team-seat")].map((seat) => {
            // Where it goes, not where it is on the way.
            const [, x, y] = seat.style.transform
              .match(/translate\((\d+)px, (\d+)px\)/)!
              .map(Number);
            const at = seat.getBoundingClientRect();
            const inner = [...seat.querySelectorAll(".team-name-line, .team-doing > span")].map(
              (one) => one.getBoundingClientRect(),
            );
            return {
              id: seat.dataset.member,
              x,
              y,
              right: x + seat.offsetWidth,
              bottom: y + seat.offsetHeight,
              out: inner.some(
                (one) =>
                  one.left < at.left - 2 || one.right > at.right + 2 || one.bottom > at.bottom + 1,
              ),
            };
          });
          return boxes.flatMap((one, i) => [
            ...(one.out ? [`${one.id}: text outside`] : []),
            ...(one.x < 0 || one.right > room.width || one.bottom > room.height
              ? [`${one.id}: outside the room`]
              : []),
            ...boxes
              .slice(i + 1)
              .filter(
                (other) =>
                  one.x < other.right &&
                  other.x < one.right &&
                  one.y < other.bottom &&
                  other.y < one.bottom,
              )
              .map((other) => `${one.id} over ${other.id}`),
          ]);
        });
        assert.deepEqual(wrong, [], `${letters} at ${width}`);
      }

      // The newest three of the real words; a click on somebody or its words opens it.
      await show({
        letters: "wwcaaaq",
        width: 1100,
        says: {
          0: { text: "먼저 말한 것", to: "all" },
          1: { text: "색인은 제가 맡을게요.", to: "m2" },
          3: { text: "네", to: "m1" },
          4: { text: "표가 하나 빠졌습니다. ".repeat(12), to: "user" },
        },
      });
      const sayings = window.locator(".team-saying");
      assert.deepEqual(
        await sayings.evaluateAll((all) => all.map((one) => (one as HTMLElement).dataset.from)),
        ["m4", "m3", "m1"],
      );
      assert.match(await sayings.nth(2).innerText(), /^다온\s+색인은 제가 맡을게요\.$/);
      assert.match(await sayings.nth(0).innerText(), /^나에게\s+표가/);
      assert.equal(
        await sayings
          .nth(2)
          .locator("svg")
          .evaluate((one) => one.style.transform),
        "rotate(0deg)",
      );
      assert.ok(
        await sayings
          .nth(0)
          .evaluate(
            (one) =>
              one.getBoundingClientRect().top >=
              document.querySelector(".team-scene")!.getBoundingClientRect().top,
          ),
      );
      await seat("m2").click();
      await sayings.nth(1).click();
      assert.deepEqual(await window.evaluate(() => (globalThis as any).picked), ["m2", "m3"]);
      await show({ says: {}, selected: "m2" });
      assert.equal(await sayings.count(), 0);
      assert.equal(await seat("m2").getAttribute("aria-pressed"), "true");

      // Who comes from its break walks to its desk and works there.
      await show({ letters: "wwwaaaa", selected: undefined });
      await window.waitForFunction(() => !document.querySelector("[data-way]"));
      const x = (id: string) => seat(id).evaluate((one) => one.getBoundingClientRect().x);
      const before = await x("m4");
      await show({ letters: "wwwawaa" });
      assert.equal(await seat("m4").getAttribute("data-way"), "walk");
      assert.equal(
        await seat("m4").locator(".team-figure > .crew-art").getAttribute("data-pose"),
        "walk",
      );
      assert.equal(
        await seat("m4")
          .locator(".team-name-line")
          .evaluate((one) => getComputedStyle(one).opacity),
        "1",
        "its name comes along",
      );
      await window.waitForFunction(() => !document.querySelector("[data-way]"), undefined, {
        timeout: 5000,
      });
      assert.ok((await x("m4")) < before);
      const toNext = (await x("m1")) - (await x("m0"));
      assert.ok(Math.abs((await x("m4")) - (await x("m2")) - toNext) < 1, "the next free desk");
      assert.equal(await seat("m4").locator(".crew-art").getAttribute("data-pose"), "write");

      // Some of nine at rest play together: in one picture, over their names.
      await show({ letters: "aaaaaaaaa", width: 1600 });
      const plays = await window.waitForFunction(
        () => {
          const scenes = [...document.querySelectorAll(".team-play")];
          if (scenes.length < 2 || document.querySelector("[data-way]")) return false;
          return scenes.map((scene) => {
            const { a, e } = scene.querySelector<SVGSVGElement>(".crew-scene")!.getScreenCTM()!;
            return [...scene.querySelectorAll<SVGSVGElement>(".crew-player")].map((one) =>
              Math.round((one.x.baseVal.value + one.width.baseVal.value / 2) * a + e),
            );
          });
        },
        undefined,
        { timeout: 20000 },
      );
      const groups = (await plays.jsonValue()) as number[][];
      assert.ok(groups.length === 2 && groups.every((one) => one.length >= 2 && one.length <= 3));
      const away = await window.locator(".team-seat:has([data-away])").evaluateAll((all) =>
        all.map((one) => {
          const box = one.getBoundingClientRect();
          return [
            Math.round(box.left + box.width / 2),
            getComputedStyle(one.querySelector(".team-figure")!).visibility,
          ];
        }),
      );
      assert.equal(away.length, groups.flat().length);
      assert.ok(
        away.every(([, seen]) => seen === "hidden"),
        "nobody is there twice",
      );
      for (const [i, x] of groups
        .flat()
        .sort((a, b) => a - b)
        .entries())
        assert.ok(
          Math.abs(x - away.map(([x]) => x as number).sort((a, b) => a - b)[i]) < 60,
          `${groups} ${away}`,
        );

      // Nothing moves that nobody sees or wants.
      assert.ok((await running(window)) > 0);
      assert.ok((await running(window, "image")) > 0, "the players, not only the ball");
      for (const [how, back] of [
        [{ motion: false }, { motion: true }],
        [{ away: true }, { away: false }],
      ] as const) {
        await show(how);
        await window.waitForFunction(
          () => document.querySelector(".team-scene")!.getAttribute("data-crew-motion") === "off",
        );
        assert.equal(await running(window), 0, JSON.stringify(how));
        await show(back);
        await window.waitForFunction(
          () => document.querySelector(".team-scene")!.getAttribute("data-crew-motion") === "on",
        );
      }

      // Where the system asks for calm nobody walks or plays, and the breaks go on.
      await window.emulateMedia({ reducedMotion: "reduce" });
      await show({ motion: false });
      await window.waitForFunction(() => !document.querySelector(".team-play"));
      assert.equal(await window.locator("[data-away], [data-way]").count(), 0);
      assert.equal(await running(window), 0);
      const breaks = () =>
        window
          .locator(".team-seat .crew-art")
          .evaluateAll((all) => all.map((one) => (one as unknown as HTMLElement).dataset.pose));
      assert.ok((await breaks()).every((pose) => ["phone", "snack"].includes(pose!)));
      await window.evaluate(() => {
        const now = Date.now;
        Date.now = () => now() + 3 * 3_600_000;
      });
      await window.waitForFunction(
        () => document.querySelectorAll('.team-seat .crew-art[data-pose="nap"]').length === 9,
        undefined,
        { timeout: 8000 },
      );
      await window.emulateMedia({ reducedMotion: "no-preference" });
      await show({ motion: true });

      // Too low or too narrow for an office: a line for each, in columns where there is room.
      for (const [width, height, columns] of [
        [1100, 200, 2],
        [300, 700, 1],
      ]) {
        await show({ letters: "wwcaaaqf", width, height });
        await window.waitForSelector('.team-scene[data-view="list"]');
        const lines = await window.locator(".team-seat").evaluateAll((all) =>
          all.map((one) => {
            const { x, height } = one.getBoundingClientRect();
            return { x, height };
          }),
        );
        assert.equal(new Set(lines.map((one) => one.x)).size, columns);
        assert.ok(lines.every((one) => one.height < 34));
      }
      assert.match(await seat("m0").innerText(), /가온\s*팀 이끌기\s*TeamScene\.tsx 고치는 중/);
      assert.match(await seat("m7").innerText(), /새봄\s*파서 고치기\s*오류/);
      await seat("m7").click();
      assert.equal(await window.evaluate(() => (globalThis as any).picked.at(-1)), "m7");
      assert.deepEqual(errors, []);
    } finally {
      await close();
    }
  },
);
