import test from "node:test";
import assert from "node:assert/strict";
import type { Locator, Page } from "playwright";
import {
  finishedTeam,
  gatheringTeam,
  sampleTeam,
  startingTeam,
  type TeamFixture,
} from "../test/team-room-fixture";
import { openTeamRoom } from "../test/team-room-page";
import type { TeamEvent } from "../shared/team";

const windows = { skip: process.platform !== "win32", timeout: 180_000 };
const view = (window: Page, name: string) =>
  window.getByRole("navigation", { name: "팀에서 볼 것" }).getByRole("button", { name }).click();
/** Waits until the page says that something holds. */
const until = (window: Page, holds: string) =>
  window.waitForFunction(holds, undefined, { timeout: 10_000 });
const list = `document.querySelector('.team-stream-list')`;
const atEnd = `(() => { const l = ${list}; return l.scrollHeight - l.scrollTop - l.clientHeight < 3 })()`;

test(
  "a room shows the team, follows what is new and draws nothing without news",
  windows,
  async () => {
    const fixture = sampleTeam({ entries: 5000 });
    const room = await openTeamRoom(fixture, {
      code: "const still=Date.now();Date.now=()=>still;",
    });
    const { window, server, errors } = room;
    try {
      await window.waitForSelector(".team-says .team-talk");
      const head = await window.locator(".team-head").innerText();
      assert.match(
        head,
        /일하는 중[\s\S]*3시간 12분[\s\S]*할 일 9\/23[\s\S]*Claude 62%, Codex 48% 남음/,
      );
      assert.match(
        head,
        /0\.09초가 됐고 .*91%입니다\. 남은 것은 오타/,
        "without the marks of Markdown",
      );
      for (const { name } of fixture.team.members)
        assert.ok(
          await window
            .getByRole("group", { name: "팀원", exact: true })
            .getByText(name, { exact: true })
            .count(),
          name,
        );
      await until(window, atEnd);

      // Nothing is wider than the room, in any view.
      for (const name of ["흐름", "의견", "결과물", "지금"]) {
        await view(window, name);
        await window.waitForTimeout(250);
        const wide = await window.evaluate(() =>
          [
            ...document.querySelectorAll(
              ".team-room, .team-stream-list, .team-left, .team-page, .team-by-task",
            ),
          ]
            .filter((e) => e.scrollWidth > e.clientWidth + 1)
            .map((e) => e.className),
        );
        assert.deepEqual(wide, [], name);
      }

      // Polls without news draw nothing at all. The clock of the page stands
      // still, or a minute that is over would be drawn.
      await window.waitForTimeout(700);
      await window.evaluate("window.drawn.length = 0");
      const asked = server.calls.length;
      const polls = () =>
        server.calls.slice(asked).filter((call) => call.path.includes("/changes")).length;
      while (polls() < 4) await window.waitForTimeout(200);
      assert.deepEqual(await window.evaluate("window.drawn"), []);
      // The window around it is drawn all the time; that is no news either.
      await window.evaluate("for (let i = 0; i < 5; i++) window.drawApp()");
      await window.waitForTimeout(200);
      const drawn = (await window.evaluate("window.drawn")) as string[];
      assert.ok(drawn.includes("TeamRoom"));
      assert.deepEqual(
        drawn.filter((name) => !/^(Fixture|PreviewProvider|ResourcePreview|TeamRoom)$/.test(name)),
        [],
      );

      // News: the list follows at its end, what stood there stays the same element.
      await window.evaluate(
        `window.old = [...document.querySelectorAll('.team-talk')].at(-1); window.old.dataset.mark = 'x'`,
      );
      await window.evaluate("window.drawn.length = 0");
      server.event({ kind: "say", who: "m3", to: "m7", text: "첫 번째 새 말입니다." });
      await window.getByText("첫 번째 새 말입니다.").first().waitFor();
      // One more message draws one message, not the ones before it.
      assert.equal(
        ((await window.evaluate("window.drawn")) as string[]).filter((name) => name === "Talk")
          .length,
        1,
      );
      await until(window, atEnd);
      assert.equal(await window.evaluate("window.old.isConnected && window.old.dataset.mark"), "x");

      // Somebody reads something older: it stays where it is.
      await window.locator(".team-stream-list").hover();
      await window.mouse.wheel(0, -900);
      await window.locator(".team-to-end").waitFor();
      const place = `(() => { const l = ${list}, top = l.getBoundingClientRect().top;
      const row = [...l.querySelectorAll('[data-key]')].find((e) => e.getBoundingClientRect().top >= top);
      return [row.dataset.key, Math.round(row.getBoundingClientRect().top - top)] })()`;
      await window.waitForTimeout(300);
      const reading = await window.evaluate(place);
      server.event({ kind: "say", who: "m4", to: "all", text: "두 번째 새 말입니다." });
      await window.getByRole("button", { name: "새 소식 1개" }).waitFor();
      assert.deepEqual(await window.evaluate(place), reading);
      await window.getByRole("button", { name: "새 소식 1개" }).click();
      await until(window, atEnd);
      assert.equal(await window.locator(".team-to-end").count(), 0);

      // Everything of 5,000 entries, loaded page by page from the top.
      await view(window, "흐름");
      await until(window, atEnd);
      const toTop = async () => {
        await window.evaluate(`${list}.scrollTop = 0`);
        await until(window, `${list}.querySelector('.team-piece').childElementCount > 0`);
      };
      for (let i = 0; i < 40 && (await window.locator(".team-older").count()); i++) {
        await toTop();
        const first = await window.evaluate(`${list}.querySelector('[data-key]').dataset.key`);
        const top = `Math.round(${list}.querySelector('[data-key="${first}"]').getBoundingClientRect().top)`;
        const before = Number(await window.evaluate(top));
        await window.locator(".team-older").click();
        await until(
          window,
          `${list}.querySelector('[data-key]')?.dataset.key !== '${first}' && !document.querySelector('.team-older[disabled]')`,
        );
        // What was read stays on the screen.
        if (i < 3)
          assert.ok(Math.abs(Number(await window.evaluate(top)) - before) < 4, `page ${i}`);
      }
      await toTop();
      const goal = window.locator('.team-talk[data-key="0"]');
      assert.match(await goal.innerText(), /나\s*→ 모두\s*목표[\s\S]*오타나 초성으로 쳐도/);
      const there = Number(await window.evaluate(`${list}.querySelectorAll('[data-key]').length`));
      assert.ok(there < 900, `${there} of 5,000 entries are drawn`);

      // Scrolling through them does not jump: every step moves by what was asked.
      const jumps = await window.evaluate(async () => {
        const l = document.querySelector(".team-stream-list")!;
        const frame = () =>
          new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        const jumps: number[] = [];
        l.scrollTop = l.scrollHeight / 2;
        for (let i = 0; i < 8; i++) await frame();
        for (let i = 0; i < 30; i++) {
          const top = l.getBoundingClientRect().top;
          const row = [...l.querySelectorAll<HTMLElement>("[data-key]")].find(
            (e) => e.getBoundingClientRect().top >= top + 300,
          )!;
          const before = row.getBoundingClientRect().top;
          l.scrollBy(0, -350);
          for (let n = 0; n < 4; n++) await frame();
          if (row.isConnected) jumps.push(Math.abs(row.getBoundingClientRect().top - before - 350));
        }
        return jumps;
      });
      assert.ok(jumps.length > 20 && Math.max(...jumps) < 3, `moved by ${jumps.map(Math.round)}`);

      // Typing with all of them in memory.
      const field = window.getByRole("textbox", { name: "모두에게 말하기" });
      await field.focus();
      await window.evaluate("window.drawn.length = 0");
      const times = await window.evaluate(async () => {
        const field = document.activeElement as HTMLTextAreaElement;
        const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
        const times: number[] = [];
        for (let i = 1; i <= 60; i++) {
          const from = performance.now();
          set.call(field, "가나다라 ".repeat(12).slice(0, i));
          field.dispatchEvent(new InputEvent("input", { bubbles: true }));
          field.getBoundingClientRect();
          times.push(performance.now() - from);
          await new Promise((done) => requestAnimationFrame(done));
        }
        return times.sort((a, b) => a - b);
      });
      const [middle, slow] = [times[30], times[56]];
      console.log(
        `typing with 5,000 entries: ${middle.toFixed(1)} ms in the middle, ${slow.toFixed(1)} ms the slowest of twenty`,
      );
      // The time depends on what else this PC does. What is drawn does not.
      const typed = new Set((await window.evaluate("window.drawn")) as string[]);
      for (const name of ["Stream", "Piece", "RowItem", "Talk", "Line", "Text"])
        assert.ok(!typed.has(name), `typing draws ${name}`);
      assert.ok(middle < 40, `${middle} ms`);

      // News do not take the field away, and a hidden room asks for nothing.
      server.event({ kind: "say", who: "m4", to: "all", text: "세 번째 새 말입니다." });
      await until(window, `/새 소식/.test(document.querySelector('.team-to-end')?.textContent)`);
      assert.equal(await window.evaluate("document.activeElement?.tagName"), "TEXTAREA");
      await window.evaluate("window.show(false)");
      await window.waitForTimeout(300);
      const quiet = server.calls.length;
      await window.waitForTimeout(2500);
      assert.deepEqual(
        server.calls.slice(quiet).map((call) => call.path),
        [],
      );
      assert.deepEqual(errors, []);
    } finally {
      await room.close();
    }
  },
);

test(
  "the user can step in everywhere: speak, answer, decide, change and take the work over",
  windows,
  async () => {
    const fixture = sampleTeam();
    const { team, log } = fixture;
    team.seen = 100;
    team.seenAt = Date.now() - 192 * 60_000;
    const room = await openTeamRoom(fixture);
    const { window, server, errors } = room;
    const sent = (path: string) =>
      server.calls
        .filter((call) => call.method !== "GET" && call.path === path)
        .map((call) => call.body);
    const button = (name: string | RegExp, exact = true) =>
      window.getByRole("button", { name, exact });
    try {
      // Back after three hours.
      const away = window.locator(".team-away");
      await away.waitFor();
      assert.match(
        await away.innerText(),
        /^3시간 12분 동안\s+할 일 \d+개 끝남\s+의견 \d+개 채택, \d+개 버림/,
      );
      assert.equal(
        await window.evaluate("document.activeElement?.tagName"),
        "BODY",
        "nothing takes the focus by itself",
      );
      await away.getByRole("button", { name: /채택/ }).click();
      await window.locator(".team-opinion").first().waitFor();
      await button("봤음").click();
      await away.waitFor({ state: "detached" });
      await view(window, "지금");

      // The first question stands there whole, the others open below it.
      const asks = window.locator(".ask-box");
      assert.equal(await asks.count(), 1);
      await button("질문 1개 더").click();
      assert.equal(await asks.count(), 2);
      await button("질문 1개 더").click();
      assert.equal(await asks.count(), 1);

      // A question, a command that waits for permission.
      await button("빼고 단추로 켜기").click();
      await button("이번만 허용").hover();
      assert.equal(await asks.count(), 1);
      assert.deepEqual(sent("/questions/Q2"), [{ answer: "빼고 단추로 켜기" }]);
      // The second press of a double one was not meant for what came there.
      await window.mouse.down({ clickCount: 2 });
      await window.mouse.up({ clickCount: 2 });
      assert.match(
        await window.locator(".ask-box pre").innerText(),
        /docker restart shop-db && sleep 5 && node scripts\/bench-search\.mjs --cold --out results\/cold\.csv/,
      );
      await button("이번만 허용").click();
      await until(window, `!document.querySelector('.team-attention')`);
      assert.deepEqual(sent("/questions/Q3"), [{ answer: "이번만 허용" }]);

      // Words: the Enter that ends a Korean syllable does not send them.
      const field = window.getByRole("textbox", { name: /말하기$/ });
      await window
        .getByRole("combobox", { name: "받는 사람" })
        .selectOption({ label: "마루에게 · 검색 API" });
      await field.fill("오타는 한 글자까지만 해 줘");
      await field.dispatchEvent("keydown", {
        key: "Enter",
        code: "Enter",
        keyCode: 229,
        isComposing: true,
        bubbles: true,
      });
      await window.waitForTimeout(150);
      assert.deepEqual(sent("/say"), []);
      await field.press("Shift+Enter");
      assert.match(await field.inputValue(), /\n$/);
      await field.press("Backspace");
      await field.press("Enter");
      await until(window, `document.querySelector('.team-composer textarea').value === ''`);
      const [said] = sent("/say") as { to: string; text: string; key: string }[];
      assert.deepEqual([said.to, said.text], ["m5", "오타는 한 글자까지만 해 줘"]);
      assert.ok(said.key.length > 8);
      await window
        .locator(".team-talk[data-mine]", { hasText: "오타는 한 글자까지만 해 줘" })
        .waitFor();

      // A task of the user's own.
      await button("할 일 더하기").click();
      await window.getByRole("textbox", { name: "할 일 이름" }).fill("검색어 추천 끄는 단추");
      await window.getByRole("combobox", { name: "맡을 팀원" }).selectOption("m6");
      await button("더하기").click();
      await window.locator(".team-task", { hasText: "검색어 추천 끄는 단추" }).waitFor();
      assert.deepEqual(sent("/tasks"), [{ title: "검색어 추천 끄는 단추", owner: "m6" }]);
      await window.locator(".team-task > button", { hasText: "결제 기록과 잇기" }).click();
      await button("하지 않기").click();
      await until(window, `!document.querySelector('.team-tasks [data-group=blocked]')`);
      assert.deepEqual(sent("/tasks/T14"), [{ state: "dropped" }]);

      // An opinion: why it was dropped, and the user's own word.
      await view(window, "의견");
      const card = window.locator('.team-opinion[data-id="O3"]');
      assert.match(
        await card.innerText(),
        /오타를 두 글자까지 잡자[\s\S]*반대[\s\S]*91%에서 78%로[\s\S]*찬성[\s\S]*생각을 바꿈/,
      );
      assert.match(
        await window.locator('.team-opinion[data-id="O5"]').innerText(),
        /버림[\s\S]*품절이 하루 늦게 보이는/,
      );
      await card.getByRole("button", { name: "버림", exact: true }).click();
      await card.getByRole("textbox").fill("네 글자 이름이 섞입니다");
      await card.getByRole("button", { name: "버립니다" }).click();
      await until(window, `document.querySelector('[data-id="O3"]').dataset.state === 'dropped'`);
      assert.deepEqual(sent("/opinions/O3"), [{ keep: false, why: "네 글자 이름이 섞입니다" }]);
      assert.match(await card.innerText(), /버림\s*나[\s\S]*네 글자 이름이 섞입니다/);
      await button(/^각자 한 말/, false).click();
      const gathering = window.locator(".team-gathering");
      await gathering.getByText("서로에게 한 답").waitFor();
      assert.equal(await gathering.locator(".team-talk").count(), 8);

      // From a turn in the flow to what was done in it.
      await view(window, "흐름");
      const turn = log.filter((event) => event.kind === "turn" && event.who === "m4").at(-1)!;
      await window
        .locator(`.team-line[data-key="${turn.seq}"]`)
        .getByTitle("이 차례에 한 일 보기")
        .click();
      const member = window.locator(".team-member");
      await member.locator(".team-turn[data-open] .team-step").first().waitFor();
      assert.match(
        await member.innerText(),
        /라온[\s\S]*일하는 중[\s\S]*search\.test\.ts 고치는 중/,
      );
      const open = member.locator(".team-turn[data-open]");
      assert.match(
        await open.innerText(),
        /T7 이어서[\s\S]*파일 4개 읽음[\s\S]*npm test -- search[\s\S]*실패/,
      );
      assert.ok(await open.locator('.team-diff [data-kind="add"]').count());

      // The member itself: another AI, away with it. Its running turn grows while it is watched.
      await member.getByRole("button", { name: "바꾸기", exact: true }).click();
      await member.getByRole("combobox", { name: /모델/ }).selectOption("opus");
      await member.getByRole("button", { name: "바꾸기", exact: true }).last().click();
      await until(window, `/opus/.test(document.querySelector('.team-member-facts').textContent)`);
      assert.equal((sent("/members/m4")[0] as { model: string }).model, "opus");
      await member.locator(".team-turn > button", { hasText: "일하는 중" }).click();
      const running = fixture.turns.find((one) => one.member === "m4" && !one.endedAt)!;
      const steps = fixture.steps.get(running.id)!;
      await member.locator(".team-turn[data-open] .team-step").first().waitFor();
      steps.push({
        n: steps.length + 1,
        at: Date.now(),
        kind: "command",
        text: "npm run lint",
        ok: true,
        detail: "문제 없음",
      });
      await member.locator(".team-step", { hasText: "npm run lint" }).waitFor();
      await member.getByRole("button", { name: "내보내기", exact: true }).click();
      assert.deepEqual(sent("/members/m4/dismiss"), []);
      await member.getByRole("button", { name: "정말 라온 내보내기" }).click();
      await until(window, `/나감/.test(document.querySelector('.team-member').textContent)`);
      assert.equal(sent("/members/m4/dismiss").length, 1);
      await button("팀원 닫기").click();
      await member.waitFor({ state: "detached" });

      // The code: what changed, and into the user's folder, first with a conflict.
      await view(window, "결과물");
      const code = window.locator(".team-code");
      const take = code.locator(".team-take");
      const byHand = "새 파일까지 모두 커밋한 뒤 이 명령을 실행하면 Git이 합칩니다.";
      await code.getByText("파일 13개").waitFor();
      assert.match(
        await take.innerText(),
        /아직 내 폴더에 넣지 않음\s+바뀐 파일만 \/work\/shop에 넣습니다\. 커밋은 하지 않습니다/,
      );
      await code.locator(".team-change", { hasText: "typo.ts" }).first().click();
      await code.locator(".team-file-diff .team-diff").waitFor();
      fixture.applied = { ok: false, files: 0, conflicts: ["src/search/search-products.ts"] };
      await button("내 폴더에 넣기").click();
      await take.getByText(byHand).waitFor();
      assert.match(
        await take.innerText(),
        /아무것도 넣지 않았습니다\.\s+src\/search\/search-products/,
      );
      await window.evaluate(
        "navigator.clipboard.writeText = async (text) => void (window.copied = text)",
      );
      await take.getByRole("button", { name: "복사" }).click();
      await take.getByText("복사했습니다").waitFor();
      assert.equal(await window.evaluate("window.copied"), "git merge harbor/shopsearch");
      fixture.applied = { ok: false, files: 0, held: ["data/shop.db"] };
      await button("내 폴더에 넣기").click();
      await take.getByText("data/shop.db").waitFor();
      assert.match(await take.innerText(), /다른 프로그램이 쓰고 있거나 쓸 수 없는 파일이 있어/);
      assert.equal(await take.getByText(byHand).count(), 0);
      fixture.applied = { ok: true, files: 13, kept: ["memo.md"], skipped: ["vendor/search"] };
      await button("내 폴더에 넣기").click();
      await button("다시 넣기").waitFor();
      assert.match(
        await take.innerText(),
        /\d에 내 폴더에 넣음\s+파일 13개를 넣었습니다\. 커밋은 하지 않았습니다\.\s+팀이 지웠지만 .*\s+memo\.md\s+안에 든 다른 저장소는 .*\s+vendor\/search$/,
      );
      // Harbor can be at it without this page, and the team goes on after it.
      server.change(() => (team.code = { ...team.code!, applying: Date.now() }));
      await button("넣는 중…").waitFor();
      assert.equal(await button("넣는 중…").isDisabled(), true);
      server.change(
        () => (team.code = { ...team.code!, applying: undefined, mergedAt: Date.now() }),
      );
      await take.getByText(/에 넣은 뒤 합친 것은 아직 내 폴더에 넣지 않음/).waitFor();
      await button("내 폴더에 넣기").click();
      await button("다시 넣기").waitFor();
      assert.equal(sent("/apply").length, 4);

      // Who comes back sees at once what was there, however long Harbor takes.
      let answer = () => {};
      const answered = new Promise<void>((resolve) => (answer = resolve));
      await window.route("**/code", async (route) => {
        await answered;
        await route.continue();
      });
      fixture.code.changes = fixture.code.changes.slice(1);
      await view(window, "지금");
      await code.waitFor({ state: "detached" });
      await view(window, "결과물");
      assert.match(await code.innerText(), /파일 13개/);
      answer();
      await code.getByText("파일 12개").waitFor();

      // What the team may do.
      await window.locator(".act-more > summary").click();
      await button("목표와 설정").click();
      const dialog = window.getByRole("dialog");
      await dialog.getByRole("combobox", { name: "동시에" }).selectOption("2");
      const rules = dialog.getByRole("textbox", { name: "바꿀 수 없는 조건" });
      await rules.fill("가".repeat(8001));
      await dialog.getByText("조건은 8,000자까지인데 지금 8,001자입니다.").waitFor();
      assert.equal(await dialog.getByRole("button", { name: "저장" }).isDisabled(), true);
      await rules.fill("주소를 바꾸지 않는다");
      await dialog.getByRole("button", { name: "저장" }).click();
      await dialog.waitFor({ state: "detached" });
      assert.deepEqual(sent("/").at(-1), {
        rules: "주소를 바꾸지 않는다",
        limits: { members: 12, atOnce: 2, keep: { claude: 20, codex: 20 } },
      });
      const title = window.getByRole("textbox", { name: "팀 이름" });
      await title.fill("검색 고치기");
      await title.press("Enter");
      await until(window, `document.querySelector('.team-head h1').dataset.text === '검색 고치기'`);
      assert.deepEqual(sent("/").at(-1), { title: "검색 고치기" });

      // Pause, go on, give up, delete.
      await button("멈춤").click();
      await button("이어서").waitFor();
      assert.match(await window.locator(".team-facts").innerText(), /잠시 멈춤/);
      await button("이어서").click();
      await button("멈춤").waitFor();
      await window.locator(".act-more > summary").click();
      await button("그만두기").click();
      assert.equal((sent("/control") as { action: string }[]).length, 2, "it asks before");
      await window.locator(".team-sure").getByRole("button", { name: "그만두기" }).click();
      await until(window, `/그만둠/.test(document.querySelector('.team-facts').textContent)`);
      assert.deepEqual(sent("/control"), [
        { action: "pause" },
        { action: "resume" },
        { action: "stop" },
      ]);
      assert.equal(await button("끝내기").count(), 0);
      await button("이어서").waitFor();
      await window.locator(".act-more > summary").click();
      await button("지우기").click();
      const sure = window.locator(".team-sure");
      assert.match(await sure.innerText(), /^사본과 브랜치, 기록을 모두 지웁니다\. 내 폴더는/);
      // What the folder does not have yet is lost with the team.
      server.change(() => (team.code = { ...team.code!, mergedAt: Date.now() }));
      await sure.getByText("아직 내 폴더에 없습니다. 지우면 함께 사라집니다.").waitFor();
      assert.deepEqual(await window.evaluate("window.failed"), []);
      fixture.left = ["harbor/team-1a2b/shared"];
      await sure.getByRole("button", { name: "지우기" }).click();
      await until(window, "window.gone > 0");
      assert.deepEqual(await window.evaluate("window.failed"), [
        "프로젝트 폴더에 닿을 수 없어 이 브랜치는 저장소에 남았습니다: harbor/team-1a2b/shared",
      ]);
      assert.deepEqual(errors, []);
    } finally {
      await room.close();
    }
  },
);

test("a team from its first minute to its result", windows, async () => {
  const fixture = startingTeam();
  const { team, log } = fixture;
  const room = await openTeamRoom(fixture);
  const { window, server, errors } = room;
  /** The open team goes on: it is now like another one, whose log it gets. */
  const become = (next: TeamFixture) => {
    const { rev: _, seq: __, seen: ___, seenAt: ____, createdAt: _____, ...now } = next.team;
    fixture.live = next.live;
    server.change(() => Object.assign(team, { startedAt: undefined }, now));
    for (const event of next.log) server.event(event);
  };
  const head = window.locator(".team-head");
  const says = window.locator(".team-says");
  try {
    // Nothing is there yet but what the user asked for.
    await head.getByText("폴더와 사본을 준비하고 있습니다.").waitFor();
    assert.match(await says.innerText(), /나\s*→ 모두\s*목표[\s\S]*오타나 초성으로 쳐도/);
    assert.match(await window.locator(".team-tasks").innerText(), /할 일이 여기에 나옵니다/);
    assert.equal(await window.getByRole("button", { name: "멈춤" }).count(), 0);

    // They talk over how to do it.
    become(gatheringTeam());
    const meeting = window.getByRole("region", { name: "모임 G1" });
    await meeting.getByText("4명 중 2명 답함").waitFor();
    assert.match(await head.innerText(), /계획 짜는 중[\s\S]*일을 나누고 있습니다/);
    assert.match(await meeting.innerText(), /각자 생각하는 중[\s\S]*새 검색을 무엇으로 만들까요\?/);
    assert.deepEqual(await meeting.locator("[data-missing]").allInnerTexts(), ["새벽", "초롱"]);
    const plan = window.locator(".team-plan");
    await plan.getByRole("button", { name: /^계획/ }).click();
    assert.match(await plan.innerText(), /끝났다고 볼 조건: 상품 5만 개에서 95%/);
    await meeting.getByRole("button", { name: "각자 한 말 보기" }).click();
    await until(window, `document.querySelectorAll('.team-gathering .team-talk').length === 2`);

    // It is finished while the user thinks about ending it: the page stays
    // where it is, and nothing asks about an end any more.
    await window.getByRole("button", { name: "끝내기" }).click();
    await window.locator(".team-sure").waitFor();
    become(finishedTeam({ entries: 120 }));
    await until(window, `/끝남/.test(document.querySelector('.team-facts').textContent)`);
    const current = window.locator('.team-tabs [aria-current="page"]');
    assert.equal(await current.innerText(), "의견");
    assert.equal(await window.getByRole("button", { name: "끝내기" }).count(), 0);
    await view(window, "지금");
    assert.equal(await window.locator(".team-meets").count(), 0);

    // Opened later it shows what came out, and that counts as seen.
    Object.assign(team, { seen: 1, seenAt: Date.now() - 20 * 60_000 });
    const asked = server.calls.length;
    await window.reload();
    await window.locator(".team-result").getByText("다른 AI가 확인함").waitFor();
    assert.equal(await current.innerText(), "결과물");
    const card = await window.locator(".team-result").innerText();
    assert.match(card, /검사 통과\s+다른 AI가 확인함\s+아직 내 폴더에 넣지 않음/);
    assert.match(card, /써 보려면[\s\S]*끝까지 남은 반대[\s\S]*4%입니다/);
    // What nobody answered is not lost with the boxes that asked.
    assert.match(card, /답을 받지 않고 끝남\s+검색 결과에서 품절 상품을 뒤로 보낼까요/);
    assert.match(card, /허락을 받지 않아 실행하지 않음\s+docker restart shop-db &&/);
    const seen = () => server.calls.slice(asked).find((call) => call.path === "/seen");
    for (let i = 0; i < 50 && !seen(); i++) await window.waitForTimeout(200);
    assert.deepEqual(seen()?.body, { seq: log.length });

    // The user lets it go on: what came out before stays until there is something new.
    const result = window.locator(".team-result");
    server.change(() =>
      Object.assign(team, { status: "working", phase: "work", endedAt: undefined }),
    );
    await result.getByRole("heading", { name: "지난 결과" }).waitFor();
    server.change(() =>
      Object.assign(team, {
        phase: "check",
        result: { text: "오타도 두 글자까지 찾습니다.", files: [], at: Date.now() },
      }),
    );
    await result.getByText("검사하는 중").waitFor();
    assert.match(await result.innerText(), /^리더가 낸 결과[\s\S]*두 글자까지 찾습니다/);
    assert.deepEqual(errors, []);
  } finally {
    await room.close();
  }
});

test("the view of now fills its room, and a question moves nothing in it", windows, async () => {
  const fixture = sampleTeam();
  const { team } = fixture;
  const { questions } = team;
  team.questions = [];
  const room = await openTeamRoom(fixture, { width: 1920, height: 1100 });
  const { window, server, errors } = room;
  const tasks = window.locator(".team-tasks");
  /** A question comes and goes. Something else stays where it is on the screen. */
  const undisturbed = async (what: Locator) => {
    const top = async () => (await what.boundingBox())!.y;
    const before = await top();
    for (const state of ["attached", "detached"] as const) {
      server.change(() => (team.questions = state === "attached" ? questions : []));
      await window.locator(".ask-box").waitFor({ state });
      await window.waitForTimeout(400);
      assert.ok(Math.abs((await top()) - before) < 2, `${state}: ${before}, now ${await top()}`);
    }
  };
  try {
    // In a large one the figures are large, and nothing is folded.
    await window.getByRole("region", { name: "계획" }).getByText("끝났다고 볼 조건").waitFor();
    await tasks.getByText("상품 5만 개를 옮겼습니다").waitFor();
    const figure = (await window.locator(".team-figure").first().boundingBox())!;
    assert.ok(figure.width > 120, `${figure.width} px`);
    await tasks.evaluate((list) => (list.scrollTop = 300));
    await undisturbed(tasks.locator(".team-task").nth(12));

    // In a small one there is a line for each, and the tasks come right below.
    await room.resize(480, 800);
    const seats = window.locator('.team-scene[data-view="list"] .team-seat');
    await seats.last().waitFor();
    const lines = await seats.evaluateAll((all) => all.map((one) => one.clientHeight));
    assert.equal(lines.length, team.members.length);
    assert.ok(Math.max(...lines) < 34, `${lines}`);
    await tasks.getByRole("button", { name: "할 일 더하기" }).click();
    const title = tasks.getByRole("textbox").first();
    await title.fill("속도를 다시 재기");
    await undisturbed(title);
    assert.deepEqual(errors, []);
  } finally {
    await room.close();
  }
});

test("a narrow room shows one thing at a time and always a way back", windows, async () => {
  const fixture = sampleTeam();
  const room = await openTeamRoom(fixture, { width: 560, height: 860, dark: true });
  const { window, server, errors } = room;
  try {
    await window.waitForSelector(".team-says .team-talk");
    await window.locator(".team-says .team-name", { hasText: "마루" }).last().click();
    const member = window.locator(".team-member");
    await member.locator(".team-step").first().waitFor();
    assert.equal(await window.locator(".team-main").isVisible(), false);
    // What it does now is at the end, and the end is on the screen.
    await until(
      window,
      `(() => { const l = document.querySelector('.team-turns'); return l.scrollHeight - l.scrollTop - l.clientHeight < 3 })()`,
    );
    await member.getByRole("button", { name: "오간 말" }).click();
    await member.locator(".team-talk").first().waitFor();
    await member.getByRole("button", { name: "팀원 닫기" }).click();
    assert.equal(await window.locator(".team-main").isVisible(), true);

    await view(window, "흐름");
    await window.getByRole("combobox", { name: "누구 것만" }).selectOption("m2");
    await window
      .getByRole("log", { name: "한 사람의 흐름" })
      .locator(".team-talk")
      .first()
      .waitFor();
    assert.deepEqual(
      await window.evaluate(
        `[...new Set([...document.querySelectorAll('.team-talk .team-name')].map((e) => e.textContent))].length > 1`,
      ),
      true,
      "also what others said to it",
    );
    const wide = await window.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(wide <= 0, `${wide}px too wide`);

    // A failure is said where failures are said, and the words stay in the field.
    const field = window.getByRole("textbox", { name: "모두에게 말하기" });
    await field.fill("들리나요?");
    server.fail = "지금은 보낼 수 없습니다.";
    await field.press("Enter");
    await window.getByRole("alert").getByText("지금은 보낼 수 없습니다.").waitFor();
    assert.equal(await field.inputValue(), "들리나요?");
    server.fail = "";
    await window.getByRole("button", { name: "보내기", exact: true }).last().click();
    await until(window, `document.querySelector('.team-composer textarea').value === ''`);
    const said = server.calls
      .filter((call) => call.path === "/say")
      .map((call) => (call.body as { key: string }).key);
    assert.equal(said.length, 2);
    assert.equal(said[0], said[1], "the same words are the same message");
    assert.deepEqual(errors, []);
  } finally {
    await room.close();
  }
});

test("the user's words stay whole, and the focus goes on by itself", windows, async () => {
  const fixture = sampleTeam();
  const { team } = fixture;
  // One who has just been called for the first time, and a long talk that is over.
  const fresh = team.members.find((one) => one.id === "m5")!;
  Object.assign(fresh, { turns: 0, workedMs: 0, turnStartedAt: Date.now() });
  const [gathering] = team.gatherings;
  gathering.topic = "무엇으로 만들지 정합니다. ".repeat(40);
  gathering.conclusion = "데이터베이스의 전문 검색으로 갑니다. ".repeat(40);
  const idea = team.opinions.find((one) => one.id === "O14")!;
  idea.stances = ["m2", "m4", "m5", "m7"].map((member) => ({ ...idea.stances[0], member }));
  const room = await openTeamRoom(fixture);
  const { window, server, errors } = room;
  const focused = () =>
    window.evaluate(() => {
      const { activeElement: at } = document;
      return at?.getAttribute("aria-label") || at?.textContent;
    });
  const button = (name: string | RegExp) => window.getByRole("button", { name, exact: true });
  try {
    // An answer by keyboard: on to the next question, then to the field for messages.
    await button("빼고 단추로 켜기").press("Enter");
    await until(window, `document.activeElement.textContent === '이번만 허용'`);
    await button("이번만 허용").press("Enter");
    await until(window, `document.activeElement.ariaLabel === '모두에게 말하기'`);

    // A text that is too long keeps its end, says so and is not sent.
    const field = window.getByRole("textbox", { name: "모두에게 말하기" });
    await window.keyboard.insertText(`${"가".repeat(8000)}끝`);
    assert.match(await field.inputValue(), /가끝$/);
    await window.getByText("8,000자까지 쓸 수 있는데 지금 8,001자입니다.").waitFor();
    assert.equal(await button("보내기").isDisabled(), true);
    await field.press("Enter");
    await field.fill("");

    // Nobody reads while the team stands still.
    assert.match((await field.getAttribute("placeholder"))!, /일하는 팀원도 바로 읽습니다/);
    await button("멈춤").click();
    await window.getByPlaceholder("모두에게 말하기. 이어서를 누르면 읽습니다.").waitFor();
    await field.fill("검색부터 끝내 줘");
    await field.press("Enter");
    const said = window.locator(".team-talk[data-mine]", { hasText: "검색부터 끝내 줘" });
    await said.getByText("이어서를 누르면 읽습니다.").waitFor();
    assert.equal(
      server.calls.filter((call) => call.path === "/say").length,
      1,
      "the long one was not sent",
    );
    await button("이어서").click();
    await said.getByText("이어서를 누르면 읽습니다.").waitFor({ state: "detached" });

    // A member takes the focus and gives it back.
    const seat = window.getByTitle("마루 · 검색 API");
    await seat.press("Enter");
    const member = window.locator(".team-member");
    await member.waitFor();
    assert.equal(await focused(), "팀원 닫기");
    assert.match(await member.locator(".team-member-head").innerText(), /일하는 중\s+방금 시작/);
    assert.doesNotMatch(await member.locator(".team-member-head").innerText(), /차례 \d/);
    const words = member.getByRole("textbox");
    await words.fill("잘 되고 있나요?");
    await words.press("Escape");
    assert.equal(await member.count(), 1, "it stays while something is being written");
    await words.fill("");
    await words.dispatchEvent("keydown", { key: "Escape", keyCode: 229, bubbles: true });
    assert.equal(await member.count(), 1, "it stays while a syllable is being written");
    await words.press("Escape");
    await member.waitFor({ state: "detached" });
    assert.equal(await seat.evaluate((element) => element === document.activeElement), true);

    // What was talked over is short, and a number of people says that it is one.
    await view(window, "의견");
    assert.match(
      await window.locator('.team-opinion[data-id="O14"]').innerText(),
      /(?:찬성|반대|바꿈)\s*4명/,
    );
    const rows = await window
      .locator(".team-gathering .team-text > div")
      .evaluateAll((texts) =>
        texts.map((text) =>
          Math.round(text.clientHeight / parseFloat(getComputedStyle(text).lineHeight)),
        ),
      );
    assert.deepEqual(rows, [2, 3]);
    assert.deepEqual(errors, []);
  } finally {
    await room.close();
  }
});

test(
  "a long held command begins with what was stopped, its answers are there",
  windows,
  async () => {
    const fixture = sampleTeam();
    const { team } = fixture;
    const [held] = team.questions.filter((one) => one.kind === "permission");
    const part = 'rm -rf "$d"';
    const detail = `cat > README.md <<'EOF'\n${"- 상품 이름으로 찾습니다.\n".repeat(60)}EOF\n${part}; git status`;
    team.questions = [{ ...held, part, detail }];
    const room = await openTeamRoom(fixture);
    const { window, errors } = room;
    const box = window.locator(".ask-box");
    try {
      await box.waitFor();
      assert.match(
        await box.innerText(),
        /멈춘 부분\s+rm -rf "\$d"\s+명령 전체 보기 · 1,\d{3}자\s+이번만 허용/,
      );
      for (const width of [1360, 760]) {
        await room.resize(width, 900);
        await until(window, `innerWidth === ${width}`);
        const hidden = await box.getByRole("button").evaluateAll((buttons) =>
          buttons
            .filter((button) => {
              const { left, top, width, height } = button.getBoundingClientRect();
              return document.elementFromPoint(left + width / 2, top + height / 2) !== button;
            })
            .map((button) => button.textContent),
        );
        assert.deepEqual(hidden, [], `${width} px`);
      }
      await box.getByText("명령 전체 보기").click();
      assert.equal(await box.locator("details pre").textContent(), detail);
      assert.deepEqual(errors, []);
    } finally {
      await room.close();
    }
  },
);

test("a wide flow fills two columns, and a finished task is one entry", windows, async () => {
  const fixture = sampleTeam();
  const { log } = fixture;
  const turn = (who: string, task: string, text: string) =>
    ({ kind: "turn", what: "over", who, task, turn: "t99", ms: 60_000, text }) as const;
  const done = (who: string, task: string, text: string) =>
    ({ kind: "task", what: "done", who, task, ref: task, text }) as const;
  const plain = ({ seq, at }: TeamEvent) => ({ seq, at });
  // Work without a word for a while, and a task that ends where a page of the log does.
  for (let n = 520; n < 560; n++)
    log[n] = { ...plain(log[n]), ...turn(`m${(n % 5) + 2}`, "T9", "") };
  log[399] = { ...plain(log[399]), ...turn("m9", "T9", "안내를 다 썼습니다.") };
  log[400] = { ...plain(log[400]), ...done("m9", "T9", "안내를 다 썼습니다. 네 쪽입니다.") };
  const room = await openTeamRoom(fixture);
  const { window, server, errors } = room;
  /** Where the entries of each piece stand in it: one below the other without a
   * hole, and none above an older one. */
  const placed = async (columns: number) => {
    const pieces = await window.locator(".team-rows").evaluateAll((boxes) =>
      boxes.map((box) => {
        const from = box.getBoundingClientRect();
        return [...box.children].map((block) => {
          const { left, top, bottom, width } = block.getBoundingClientRect();
          const whole = width === from.width;
          return { left: left - from.left, top: top - from.top, bottom: bottom - from.top, whole };
        });
      }),
    );
    for (const piece of pieces) {
      let ends = { left: 0, right: 0 };
      let before = 0;
      for (const { left, top, bottom, whole } of piece) {
        const side = left ? "right" : "left";
        assert.ok(top >= before - 1, `${top} above ${before}`);
        assert.ok(whole || top - ends[side] < 2, `${side}: ${top} after ${ends[side]}`);
        before = top;
        ends = whole ? { left: bottom, right: bottom } : { ...ends, [side]: bottom };
      }
      assert.equal(
        piece.every((block) => block.whole),
        columns === 1,
      );
    }
    return pieces;
  };
  try {
    await view(window, "흐름");
    await until(window, atEnd);
    const last = async () => (await placed(2)).slice(-2).flat();
    const before = await last();

    // What comes in later moves nothing.
    for (const text of ["새 말입니다.", "이어서 하는 말입니다.", "긴 말입니다. ".repeat(40)])
      server.event({ kind: "say", who: "m3", to: "all", text });
    await window.getByText("이어서 하는 말입니다.").waitFor();
    assert.deepEqual((await last()).slice(0, before.length), before);

    // The turn, the merge and the end of the task tell the same.
    server.event({
      ...turn("m5", "T8", "두 글자 오타까지 찾습니다."),
      did: { files: 2, commands: 3, reads: 1, searches: 0 },
    });
    const ended = window.locator(".team-line", { hasText: "두 글자 오타까지" });
    await ended.waitFor();
    server.event({ kind: "merge", what: "merged", who: "m5", ref: "T8", task: "T8", files: ["a"] });
    server.event(done("m5", "T8", "두 글자 오타까지 찾습니다. 시험 14개 통과."));
    await ended.getByText("시험 14개 통과").waitFor();
    assert.match(
      await ended.innerText(),
      /T8 .+ · 끝남\s*1분 일함 · 파일 2개 고침 · 명령 3번\s+두 글자 오타까지/,
    );
    assert.equal(await window.locator(".team-line", { hasText: "합침" }).count(), 0);
    // Names of files are no Markdown.
    server.event({ kind: "merge", what: "left", who: "m5", ref: "T8", files: ["app/__init__.py"] });
    const left = window.locator(".team-line", { hasText: "함께 넣지 않은 파일 1개" });
    await left.getByRole("button", { name: "__init__.py", exact: true }).waitFor();

    // Older entries come in above. The first one that was here is a part of one of them.
    await window.evaluate(`${list}.scrollTop = 0`);
    const second = `${list}.querySelector('[data-key="402"]').getBoundingClientRect().top`;
    await until(window, `!!${list}.querySelector('[data-key="402"]')`);
    const top = Number(await window.evaluate(second));
    const moved = async () => Math.abs(Number(await window.evaluate(second)) - top);
    await window.locator(".team-older").click();
    await window.locator('.team-line[data-key="400"]', { hasText: "네 쪽입니다" }).waitFor();
    assert.equal(await window.locator('[data-key="401"]').count(), 0);
    assert.ok((await moved()) < 4, "older ones came in");
    for (const shown of [false, true]) {
      await window.evaluate(`window.show(${shown})`);
      await window.waitForTimeout(300);
    }
    assert.ok((await moved()) < 4, "the room was out of sight for a while");

    // Another width is another order, a narrow one has one column.
    await room.resize(800, 900);
    await until(window, `${list}.clientWidth < 810`);
    await window.waitForTimeout(300);
    await placed(1);
    await room.resize(1900, 900);
    await until(window, `${list}.clientWidth > 1800`);
    await window.waitForTimeout(300);
    await placed(2);
    assert.deepEqual(errors, []);
  } finally {
    await room.close();
  }
});
