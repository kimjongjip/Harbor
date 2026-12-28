import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { _electron, type Locator, type Page } from "playwright";
import { desktopBrowserProxy } from "../test/desktop-browser-proxy";
import { mobileFixture } from "../test/mobile-fixture";

const skip = process.platform !== "win32";
type Fixture = Awaited<ReturnType<typeof mobileFixture>>;

/** The phone app in a hidden window, connected to a made-up PC. */
async function phone(
  use: (page: Page, f: Fixture, size: (w: number, h: number) => Promise<unknown>) => Promise<void>,
) {
  const f = await mobileFixture();
  const proxy = await desktopBrowserProxy(f.url);
  const address = new URL("/mobile/", proxy.url).href;
  const main = join(f.directory, "electron-teams.cjs");
  await writeFile(
    main,
    `const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(f.directory, "profile"))});app.commandLine.appendSwitch('disable-gpu');app.whenReady().then(()=>{const w=new BrowserWindow({show:false,width:390,height:844,useContentSize:true,webPreferences:{backgroundThrottling:false,nodeIntegration:false,contextIsolation:true,sandbox:true}});w.loadURL('${address}${new URL(f.access.pairing().url).hash}');});app.on('window-all-closed',()=>app.quit());`,
  );
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;
  try {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      ),
    );
    delete env.ELECTRON_RUN_AS_NODE;
    app = await _electron.launch({ args: [main], env });
    const page = await app.firstWindow();
    page.setDefaultTimeout(10_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const size = async (w: number, h: number) => {
      await app!.evaluate(
        ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h),
        [w, h],
      );
      await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [w, h]);
    };
    await page.getByRole("button", { name: "이 기기 연결", exact: true }).click();
    await page.getByRole("button", { name: /테스트 Codex/ }).waitFor();
    await use(page, f, size);
    assert.deepEqual(f.writes, [], "nothing was typed into a terminal");
    assert.deepEqual(errors, []);
  } finally {
    await app?.close().catch(() => undefined);
    await proxy.close();
    await f.close();
  }
}
const shots = process.env.HARBOR_TEAM_SHOTS;
async function shot(page: Page, name: string) {
  if (!shots) return;
  await mkdir(shots, { recursive: true });
  await page.waitForTimeout(150);
  await page.screenshot({ path: join(shots, `${name}.png`) });
}
/** Leaves `height` pixels above the keyboard, or closes it. */
const keyboard = (page: Page, height?: number) =>
  page.evaluate((height) => {
    if (height)
      Object.defineProperty(visualViewport, "height", { configurable: true, value: height });
    else Reflect.deleteProperty(visualViewport!, "height");
    visualViewport!.dispatchEvent(new Event("resize"));
  }, height);
/** Nothing reaches over the side, and a finger hits every button. */
async function fits(page: Page, what: string) {
  const seen = await page.evaluate(() => {
    const root = document.querySelector("main:not([hidden])")!;
    const wide = [...document.querySelectorAll<HTMLElement>("body *")].filter(
      (e) => e.getBoundingClientRect().right > innerWidth + 1 && !e.closest("pre, table, .katex"),
    );
    const small = [...root.querySelectorAll<HTMLElement>("button, summary, select, textarea")]
      .filter((e) => e.offsetHeight && e.offsetHeight < 40)
      .map((e) => `${e.tagName} ${e.textContent}`);
    return {
      spill: document.documentElement.scrollWidth - innerWidth,
      wide: wide.map((e) => e.className),
      small,
    };
  });
  assert.deepEqual(seen, { spill: 0, wide: [], small: [] }, what);
}
/** The buttons that a finger reaches only after scrolling. */
const outOfReach = (buttons: Locator) =>
  buttons.evaluateAll((all) =>
    all
      .filter((button) => {
        const { left, top, bottom, width } = button.getBoundingClientRect();
        return [top + 3, bottom - 3].some(
          (y) => document.elementFromPoint(left + width / 2, y) !== button,
        );
      })
      .map((button) => button.textContent),
  );

test(
  "a team on the phone: seen in the list, followed, answered, spoken to, paused and finished",
  { skip, timeout: 120_000 },
  () =>
    phone(async (page, f, size) => {
      const section = page.getByRole("region", { name: "팀" });
      assert.equal(await section.count(), 0, "without teams there is nothing of them");
      const t = f.teams();
      f.gateway.changed();
      await section.waitFor();
      const cards = section.getByRole("button");
      assert.equal(await cards.count(), 2, "not the one that ended last week");
      const card = cards.first();
      assert.match(
        (await card.textContent())!,
        /상품 검색 빠르게바다: 이 명령을 실행해도 될까요\? \(폴더째 지우기\)/s,
        "what needs the user takes the place of how it stands",
      );
      assert.match(
        (await cards.last().textContent())!,
        /결제 오류 원인 찾기.*끝남 · 아직\s내\s폴더에\s넣지\s않음/s,
      );
      const nav = page.locator("nav button");
      assert.deepEqual(await nav.locator("span").allTextContents(), [
        "세션",
        "일지",
        "터미널",
        "설정",
      ]);
      // Two of the teams, and the one of a terminal.
      await page.getByLabel("답할 것 3개").waitFor();
      for (const [w, h] of [
        [390, 844],
        [320, 640],
      ]) {
        await size(w, h);
        await fits(page, `list ${w}`);
        await shot(page, `list-${w}`);
      }
      await size(390, 844);
      // The same field that finds sessions finds teams.
      const search = page.getByRole("searchbox").or(page.getByPlaceholder(/검색/)).first();
      await search.fill("결제");
      assert.equal(await cards.count(), 1);
      assert.equal(await page.getByText("검색 결과가 없습니다.").count(), 0);
      await search.fill("");

      await card.click();
      const open = page.getByRole("main", { name: "상품 검색 빠르게" });
      await open.waitFor();
      assert.equal(await nav.count(), 4);
      assert.equal(await nav.first().getAttribute("aria-current"), "page");
      const talk = page.getByRole("log", { name: "오가는 말" });
      await talk.getByText("240개 가운데 238개는").waitFor();
      await talk.getByText("여기부터 새 소식").waitFor({ state: "attached" });
      // A command is shown as it is, not as formatted text.
      await talk.getByText("npm test -- src/search_*_test.ts").waitFor({ state: "attached" });
      const [{ part, detail }] = t.busy.questions;
      assert.equal(await talk.locator("pre").textContent(), part);
      const asks = page.getByRole("region", { name: "답할 것" });
      const held = asks.getByRole("article", { name: "바다 · 허락이 필요한 명령" });
      const question = asks.getByRole("article", { name: "마루의 질문" });
      // Of a long command first what was held back; all of it after a tap. The
      // answers are there without scrolling.
      assert.match((await held.textContent())!, /^바다.*\(폴더째 지우기\)rm -rf/);
      assert.deepEqual(await held.locator("pre").allTextContents(), [part, detail]);
      const whole = held.getByText("명령 전체 보기");
      for (const [w, h] of [
        [390, 844],
        [320, 640],
        // On its side it scrolls as a whole, with the questions first.
        [844, 390],
      ]) {
        await size(w, h);
        await fits(page, `asking ${w}`);
        assert.ok(await held.getByText(part!, { exact: true }).isVisible());
        assert.equal(await held.getByText("# 상품 100만 개로 재기").isVisible(), false);
        assert.deepEqual(await outOfReach(held.getByRole("button")), [], `answers ${w}`);
        await shot(page, `asking-${w}`);
        await whole.click();
        await held.getByText("# 상품 100만 개로 재기").waitFor();
        assert.deepEqual(await outOfReach(held.getByRole("button")), [], `all of it ${w}`);
        await shot(page, `asking-whole-${w}`);
        await whole.click();
      }
      assert.ok((await talk.boundingBox())!.height >= 200);
      await size(390, 844);
      // The PC learns that everything was seen.
      await until(() => t.busy.seen === t.busy.seq);

      // Permission takes one of its answers, a question also other words.
      assert.equal(await held.getByRole("textbox").count(), 0);
      const own = question.getByRole("textbox", { name: "마루에게 직접 답하기" });
      await own.fill("사전은 다음에 하고, 이번에는 순서만 맞춰 주세요.");
      // The keyboard leaves room for one thing: what is being written.
      const field = page.getByRole("textbox", { name: "모두에게 말하기" });
      await keyboard(page, 470);
      await field.waitFor({ state: "hidden" });
      assert.ok(await own.isVisible());
      await fits(page, "answering with the keyboard");
      await shot(page, "keyboard-question-390");
      await keyboard(page);
      await field.focus();
      await keyboard(page, 470);
      await asks.waitFor({ state: "hidden" });
      assert.ok(await talk.isVisible());
      await shot(page, "keyboard-talk-390");
      await field.blur();
      await keyboard(page);
      await asks.waitFor();
      await held.getByRole("button", { name: "이번만 허용" }).click();
      await held.waitFor({ state: "detached" });
      const last = (what: string) =>
        t.asked
          .filter(([name]) => name === what)
          .at(-1)
          ?.slice(2);
      assert.deepEqual(last("answer"), ["Q1", "이번만 허용"]);
      assert.match(await own.inputValue(), /순서만/, "what is written elsewhere stays");
      await shot(page, "answering-390");
      await question.getByRole("button", { name: "답 보내기" }).click();
      await asks.waitFor({ state: "detached" });
      assert.deepEqual(last("answer"), ["Q2", "사전은 다음에 하고, 이번에는 순서만 맞춰 주세요."]);

      // Who does what: those at work, and everybody after a tap.
      const crew = page.locator(".team-crew");
      await crew.getByText("npm run compare -- --words 240 실행 중").first().waitFor();
      for (const [w, h] of [
        [390, 844],
        [320, 640],
      ]) {
        await size(w, h);
        await fits(page, `talk ${w}`);
        await shot(page, `talk-${w}`);
      }
      await crew.locator("summary").click();
      await crew.getByText("실험 담당").or(crew.getByText("속도 재기")).first().waitFor();
      await fits(page, "crew 320");
      await shot(page, "crew-320");
      await size(390, 844);
      await shot(page, "crew-390");
      await crew.locator("summary").click();

      // News comes by itself, also what somebody does right now.
      t.live.m4 = { state: "working", doing: "src/search.ts 고치는 중", doingAt: Date.now() };
      t.tell(t.busy.id, {
        kind: "say",
        who: "m4",
        to: "all",
        text: "이름순을 더해서 이제 모두 같습니다.",
      });
      await talk.getByText("이제 모두 같습니다.").waitFor();
      await crew.getByText("src/search.ts 고치는 중").first().waitFor();

      // To everybody, then to one. After a failure the text stays, and the
      // second try carries the same key.
      const send = page.getByRole("button", { name: "보내기", exact: true });
      await field.fill("끝나면 전후 속도를 표로 보여 주세요.");
      await page.route("**/say", (route) => route.abort());
      await send.click();
      await page.getByRole("alert").getByText("PC와 연결되지 않았습니다").waitFor();
      assert.match(await field.inputValue(), /표로/);
      await shot(page, "offline-390");
      await page.unroute("**/say");
      const say = f.operations.teams!.say;
      const keys: (string | undefined)[] = [];
      f.operations.teams!.say = (id, input) => {
        keys.push(input.key);
        if (keys.length > 1) return say(id, input);
        throw Object.assign(new Error("잠시 바쁩니다."), { status: 503 });
      };
      await send.click();
      await page.getByRole("alert").getByText("잠시 바쁩니다.").waitFor();
      await send.click();
      await talk.getByText("전후 속도를 표로").waitFor();
      assert.equal(await field.inputValue(), "");
      assert.ok(keys[0] && keys[0] === keys[1]);
      await page.getByLabel("받는 사람").selectOption({ label: "라온 · 결과 순서 확인" });
      await page.getByRole("textbox", { name: "라온에게 말하기" }).fill("두 개는 어떤 말이었나요?");
      await send.click();
      await talk.getByText("두 개는 어떤 말이었나요?").waitFor();
      assert.equal((last("say")![0] as { to: string }).to, "m4");

      // Pause, go on, finish after one question back. Who writes to a team that
      // stands still learns when it will be read.
      await page.getByLabel("받는 사람").selectOption({ label: "모두" });
      await page.getByRole("button", { name: "멈춤", exact: true }).click();
      await page.getByPlaceholder(/^이어서를 누르면/).waitFor();
      for (const [w, h] of [
        [320, 640],
        [390, 844],
      ]) {
        await size(w, h);
        await shot(page, `paused-${w}`);
      }
      await page.getByRole("button", { name: "이어서", exact: true }).click();
      await page.getByPlaceholder("모두에게 말하기").waitFor();
      await page.getByRole("button", { name: "멈춤", exact: true }).waitFor();
      const finish = page.getByRole("button", { name: "끝내기", exact: true });
      await finish.click();
      const sure = page.getByRole("group", { name: "끝내기" });
      await shot(page, "finish-390");
      await sure.getByRole("button", { name: "취소" }).click();
      await finish.click();
      await size(320, 640);
      await fits(page, "finish 320");
      await sure.getByRole("button", { name: "끝내기" }).click();
      await sure.waitFor({ state: "detached" });
      await finish.waitFor({ state: "detached" });
      assert.deepEqual(
        t.asked.filter(([name]) => name === "control").map((args) => args[2]),
        ["pause", "resume", "finish"],
      );

      // What came of it.
      for (const [name, text] of [
        ["의견", "비슷한 말 사전을 만들어"],
        ["할 일", "상품 100만 개로 재 보기"],
      ]) {
        await page.getByRole("button", { name: new RegExp(`^${name}`) }).click();
        await open.getByText(text).first().waitFor();
        for (const [w, h] of [
          [320, 640],
          [390, 844],
        ]) {
          await size(w, h);
          await fits(page, `${name} ${w}`);
          await shot(page, `${name === "의견" ? "opinions" : "tasks"}-${w}`);
        }
      }
      // Everything was seen: what comes from now on is not marked as missed.
      await page.getByRole("button", { name: "세션 목록" }).click();
      // Nothing is asked any more: the card says how the team stands.
      assert.match((await card.textContent())!, /상품 검색 빠르게마무리하는\s중 · 할\s일\s2\/5/);
      await card.click();
      await talk.getByText("두 개는 어떤 말이었나요?").waitFor();
      t.tell(t.busy.id, { kind: "say", who: "m4", to: "user", text: "'무선'과 '충전기'였습니다." });
      await talk.getByText("'무선'과 '충전기'였습니다.").waitFor();
      assert.equal(await talk.getByText("여기부터 새 소식").count(), 0);
    }),
);

test(
  "a finished team shows its result, older talk comes above the reader, and a draft and the page outlive a reload",
  { skip, timeout: 120_000 },
  () =>
    phone(async (page, f, size) => {
      const t = f.teams();
      for (let n = 1; n <= 90; n++)
        t.log(t.done.id).splice(n, 0, {
          ...{ seq: 0, at: t.log(t.done.id)[0].at, kind: "say", who: "m2", to: "all" },
          text: `이른 말 ${n}`,
        });
      t.log(t.done.id).forEach((event, n) => (event.seq = n + 1));
      t.touch(t.done.id);
      await page.getByRole("button", { name: /결제 오류 원인 찾기/ }).click();
      await page.getByRole("main", { name: "결제 오류 원인 찾기" }).waitFor();
      await page.getByText("검사 통과 · 다른 AI가 확인함", { exact: true }).waitFor();
      const take = page.getByText("PC에서 내 폴더에 넣을 수 있습니다");
      assert.ok(await take.isVisible());
      // What it left open: a question without its answer, a command that never ran.
      const result = page.locator(".team-result");
      const [command, choice] = t.done.questions;
      assert.match(
        (await result.textContent())!,
        new RegExp(`답을 받지 않고 끝남${choice.text.slice(0, 20)}`),
      );
      assert.match((await result.textContent())!, /허락을 받지 않아 실행하지 않음rm -rf/);
      assert.equal(await result.locator("pre").textContent(), command.part);
      assert.equal(await page.getByRole("button", { name: /^(멈춤|끝내기)$/ }).count(), 0);
      for (const [w, h] of [
        [320, 640],
        [390, 844],
      ]) {
        await size(w, h);
        await fits(page, `result ${w}`);
        await shot(page, `result-${w}`);
        await result.evaluate((e) => e.scrollTo(0, e.scrollHeight));
        await shot(page, `result-end-${w}`);
        await result.evaluate((e) => e.scrollTo(0, 0));
      }
      // Taken over on the PC.
      t.done.code!.appliedAt = Date.now();
      t.touch(t.done.id);
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await take.waitFor({ state: "detached" });
      await page.getByRole("button", { name: "말", exact: true }).click();
      const talk = page.getByRole("log", { name: "오가는 말" });
      await talk.getByText("결과를 냅니다.").waitFor();
      const older = talk.getByRole("button", { name: "이전 보기" });
      await older.scrollIntoViewIfNeeded();
      const first = talk.locator("[data-message-key]").first();
      const key = await first.getAttribute("data-message-key");
      const top = (await first.boundingBox())!.y;
      await older.click();
      await page.waitForFunction(
        (key) =>
          document.querySelector("[data-message-key]")!.getAttribute("data-message-key") !== key,
        key,
      );
      const now = (await talk.locator(`[data-message-key="${key}"]`).boundingBox())!.y;
      assert.ok(Math.abs(now - top) < 90, `the reader stays where he read (${top} → ${now})`);
      await shot(page, "older-390");
      while (await older.count()) {
        const before = await talk.locator("[data-message-key]").count();
        await older.click();
        await page.waitForFunction(
          (n) =>
            document.querySelectorAll("[data-message-key]").length > n ||
            !document.querySelector(".team-older"),
          before,
        );
      }
      await talk.getByText("이른 말 1", { exact: true }).waitFor({ state: "attached" });
      await page.getByRole("button", { name: "맨 아래로" }).click();
      await page.getByRole("button", { name: "맨 아래로" }).waitFor({ state: "detached" });

      // A long text shows its beginning; unfolding it moves nothing above it.
      await page.getByRole("button", { name: "세션 목록" }).click();
      await page.getByRole("button", { name: /상품 검색 빠르게/ }).click();
      t.tell(t.busy.id, {
        kind: "say",
        who: "m3",
        to: "all",
        text: Array.from({ length: 40 }, (_, n) => `${n + 1}번째 줄입니다.`).join("\n\n"),
      });
      const long = talk.locator("[data-message-key]").last();
      await long.getByText("1번째 줄입니다.", { exact: true }).waitFor();
      const at = (await long.boundingBox())!.y;
      await long.getByRole("button", { name: "더 보기" }).click();
      await page.waitForTimeout(200);
      assert.ok(Math.abs((await long.boundingBox())!.y - at) < 2, "it grows downwards");
      await long.getByText("40번째 줄입니다.").waitFor();
      await shot(page, "long-390");

      // A new version of the app waits until nothing is typed, and comes back here.
      const field = page.getByRole("textbox", { name: "모두에게 말하기" });
      const typing = () => page.evaluate(() => (window as any).typing as boolean | undefined);
      await field.fill("아직 쓰는 중");
      await page.evaluate(() => ((window as any).typing = true));
      f.state.version = "9.9.9";
      f.gateway.changed();
      await page.waitForTimeout(1500);
      assert.equal(await typing(), true);
      await field.fill("");
      await page.waitForFunction(() => !(window as any).typing);
      await page.getByRole("main", { name: "상품 검색 빠르게" }).waitFor();
      // Also when the phone itself drops the page, the text is there again.
      await field.fill("다시 쓰는 중");
      await page.reload();
      await page.getByRole("main", { name: "상품 검색 빠르게" }).waitFor();
      assert.equal(await field.inputValue(), "다시 쓰는 중");

      // A notice opens its team, also one that is gone.
      const at2 = new URL(page.url());
      at2.search = `?team=${t.done.id}`;
      await page.goto(at2.href);
      await page.getByText("다른 AI가 확인함").waitFor();
      at2.search = "?team=00000000-0000-4000-8000-000000000000";
      await page.goto(at2.href);
      await page.getByText("팀을 찾을 수 없습니다.").waitFor();
      await shot(page, "gone-390");
      await page.getByRole("status").getByRole("button", { name: "세션 목록" }).click();
      await page.getByRole("region", { name: "팀" }).waitFor();
      assert.equal(new URL(page.url()).search.includes("team"), false);
    }),
);

async function until(done: () => boolean) {
  for (let n = 0; n < 100 && !done(); n++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(done());
}
