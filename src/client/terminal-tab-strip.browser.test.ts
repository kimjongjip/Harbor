import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp } from "node:fs/promises";
import { join, resolve } from "node:path";
import { sampleTeam, teamWindow } from "../test/team-window";

test(
  "the open tab stands in the strip, however many tabs there are",
  { skip: process.platform !== "win32", timeout: 120000 },
  async () => {
    const root = resolve(".cache/terminal-tab-strip-tests");
    await mkdir(root, { recursive: true });
    const teams = Array.from({ length: 8 }, (_, n) =>
      sampleTeam(n + 1, { title: `${n + 1}번 팀의 조금 긴 이름` }),
    );
    const w = await teamWindow({
      directory: await mkdtemp(join(root, "run-")),
      teams,
      saved: { "harbor.roomTabs": JSON.stringify(teams.map(({ id }) => `team:${id}`)) },
    });
    const { page } = w;
    /** The whole tab of the team can be seen, and it is the marked one. */
    const inSight = (title: string) =>
      page.waitForFunction((title) => {
        const tab = document.querySelector(".terminal-tab.active")!;
        const [strip, box] = [tab.parentElement!, tab].map((one) => one.getBoundingClientRect());
        return (
          tab.textContent!.includes(title) &&
          box.left > strip.left - 1 &&
          box.right < strip.right + 1
        );
      }, title);
    try {
      await page.locator(".harbor-side-switch button", { hasText: "팀" }).click();
      for (const { title } of [teams[7], teams[0], teams[5]]) {
        await page.locator(".teams-side-list button", { hasText: title }).click();
        await inSight(title);
      }
      // It grows with its name.
      const title = "이제 이름이 훨씬 길어진 여섯 번째 팀입니다";
      w.state.teams = { revision: 2, teams: teams.map((t, n) => (n === 5 ? { ...t, title } : t)) };
      w.push();
      await inSight(title);

      // No scroll bar lies across the tabs. The wheel moves them.
      const strip = page.locator(".terminal-tabs");
      assert.equal(await strip.evaluate((e: HTMLElement) => e.offsetHeight - e.clientHeight), 0);
      await strip.hover();
      await page.mouse.wheel(0, -5000);
      await page.waitForFunction(() => !document.querySelector(".terminal-tabs")!.scrollLeft);
      assert.deepEqual(w.errors, []);
    } finally {
      await w.close();
    }
  },
);
