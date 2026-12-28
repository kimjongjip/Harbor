import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp } from "node:fs/promises";
import { join, resolve } from "node:path";
import { sampleTeam as openTeam, teamServer } from "../test/team-room-fixture";
import { sampleAsk, sampleTeam, teamId, teamWindow } from "../test/team-window";

const options = { skip: process.platform !== "win32", timeout: 120000 };
async function folder() {
  const root = resolve(".cache/team-page-browser-tests");
  await mkdir(root, { recursive: true });
  return mkdtemp(join(root, "run-"));
}
const HOUR = 3600_000;

test("the tab 팀 starts a team, keeps what was typed and answers questions", options, async () => {
  const w = await teamWindow({
    directory: await folder(),
    teams: [
      sampleTeam(1, {
        title: "찾기 넣기",
        status: "waiting",
        line: "색인은 끝났습니다.",
        tasks: 12,
        tasksDone: 5,
        asking: [sampleAsk()],
      }),
      sampleTeam(2, {
        title: "라이브러리 바꾸기",
        status: "done",
        states: "aa",
        endedAt: Date.now() - HOUR,
        line: "검사를 돌리는 중",
        result: "넷을 바꿨습니다.",
        codeWaits: true,
      }),
    ],
    state: {
      notices: [
        {
          id: "n1",
          terminalId: "",
          teamId: teamId(2),
          title: "라이브러리 바꾸기",
          body: "팀이 끝났습니다.",
          at: Date.now(),
          read: false,
        },
      ],
    },
  });
  const { page, calls } = w;
  const tab = (name: string) => page.locator(".harbor-side-switch button", { hasText: name });
  const sent = (path: string) => calls.filter((call) => call.path === path);
  try {
    // The count of open questions stands on the tab and on the inbox.
    assert.equal(await tab("팀").locator(".harbor-count").innerText(), "1");
    assert.equal(await tab("받은함").locator(".harbor-count").innerText(), "1");
    await tab("팀").click();
    const now = page.getByRole("region", { name: "끝나지 않은 팀" });
    const over = page.getByRole("region", { name: "끝난 팀" });
    await now.getByText("색인은 끝났습니다.").waitFor();
    await now.getByText("할 일 5/12").waitFor();
    // A finished team shows its result, not what it did last.
    await over.getByText("넷을 바꿨습니다.").waitFor();
    await over.getByText("아직 내 폴더에 넣지 않음").waitFor();
    assert.equal(await page.getByText("검사를 돌리는 중").count(), 0);

    // Typing goes on while Harbor sends its state again and again.
    const goal = page.getByLabel("목표", { exact: true });
    const go = page.getByRole("button", { name: "시작", exact: true });
    assert.equal(await go.isDisabled(), true);
    await goal.click();
    await page.keyboard.type("첫 줄");
    for (let n = 0; n < 5; n++) {
      w.state.teams = { revision: n + 2, teams: structuredClone(w.state.teams!.teams) };
      w.push();
      await page.keyboard.type(` ${n}`);
    }
    assert.equal(await goal.inputValue(), "첫 줄 0 1 2 3 4");
    assert.equal(await goal.evaluate((field) => field === document.activeElement), true);

    // The folder is looked at, and the settings survive another tab. Only a
    // folder without copies of its own for each member needs a word.
    await page.getByText("Claude 62%, Codex 81% 남음").waitFor();
    const place = page.locator(".teams-place");
    assert.equal(await place.innerText(), "");
    const { code } = w.look;
    w.look.code = null;
    await page.getByLabel("폴더").fill("C:/work/papers");
    await place.getByText("Git이 아닙니다. 팀원이 한 폴더를 함께 고칩니다.").waitFor();
    w.look.code = code;
    // A pasted text that is too long stays whole, and the page says so.
    assert.equal(await go.isEnabled(), true);
    await goal.fill("가".repeat(23_411));
    await page.getByText("목표는 20,000자까지인데 지금 23,411자입니다.").waitFor();
    assert.equal((await goal.inputValue()).length, 23_411);
    assert.equal(await go.isDisabled(), true);
    await goal.fill("첫 줄 0 1 2 3 4");
    assert.equal(await go.isEnabled(), true);
    await page.getByLabel("인원").selectOption("2");
    assert.equal(await page.getByLabel("동시에").inputValue(), "2");
    await page.getByLabel("남길 사용량").selectOption("30");
    await page.getByLabel("검사 명령").fill("npm test");
    // Enter ends a field; it does not start anything.
    await page.keyboard.press("Enter");
    await page.getByLabel("폴더").fill("C:/work/reader");
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "바꿀 수 없는 조건 적기" }).click();
    await page.keyboard.type("API는 그대로 둔다");
    await page.keyboard.press("Enter");
    await page.keyboard.type("옛 파일도 읽는다");
    await tab("서버").click();
    await goal.waitFor({ state: "detached" });
    await tab("팀").click();
    assert.equal(await goal.inputValue(), "첫 줄 0 1 2 3 4");
    const rules = "API는 그대로 둔다\n옛 파일도 읽는다";
    assert.equal(await page.getByLabel("바꿀 수 없는 조건").inputValue(), rules);
    // Coming back to the page takes the keyboard from nobody.
    assert.equal(await goal.evaluate((field) => field === document.activeElement), false);

    // Members set up by hand: more of them than the limit raise the limit.
    await page.getByRole("button", { name: "팀원 직접 정하기" }).click();
    await page.getByText("나머지는 리더가 정합니다.").waitFor();
    await page.getByLabel("리더 모델").selectOption("claude-opus-5-6");
    await page.getByLabel("리더 effort").selectOption("max");
    const add = page.getByRole("button", { name: "팀원 더하기" });
    await add.click();
    await add.click();
    assert.equal(await page.getByLabel("팀원 1 AI").inputValue(), "codex");
    await page.getByLabel("팀원 1 맡을 일").fill("색인 만들기");
    // A model that is not in the list is typed.
    await page.getByLabel("팀원 1 모델").selectOption({ label: "직접 입력…" });
    await page.keyboard.type("gpt-6-nova");
    await page.keyboard.press("Enter");
    assert.equal(await page.getByLabel("팀원 1 모델").inputValue(), "gpt-6-nova");
    await page.getByLabel("팀원 2 역할").selectOption("critic");
    // Another model does not keep an effort that it does not have.
    await page.getByLabel("팀원 2 effort").selectOption("max");
    await page.getByLabel("팀원 2 모델").selectOption("claude-haiku-5");
    assert.equal(await page.getByLabel("팀원 2 effort").inputValue(), "");
    assert.equal(await page.getByLabel("팀원 2 effort").isDisabled(), true);
    assert.equal(await page.getByLabel("인원").inputValue(), "3");
    await page.getByRole("button", { name: "리더에게 맡기기" }).click();
    assert.equal(await page.getByLabel("팀원 1 AI").count(), 0);
    await page.getByRole("button", { name: "팀원 직접 정하기" }).click();
    assert.equal(sent("/teams").length, 0);

    await goal.click();
    await page.keyboard.press("Control+Enter");
    const opened = page.locator("[data-team-tab]");
    await opened.waitFor();
    assert.deepEqual(sent("/teams")[0].body, {
      goal: "첫 줄 0 1 2 3 4",
      hostId: "local",
      cwd: "C:/work/reader",
      access: "full",
      limits: { members: 3, atOnce: 3, keep: { claude: 30, codex: 30 } },
      check: "npm test",
      rules,
      leader: { provider: "claude", model: "claude-opus-5-6", effort: "max" },
      members: [
        {
          role: "maker",
          job: "색인 만들기",
          duty: "색인 만들기",
          provider: "codex",
          model: "gpt-6-nova",
        },
        { role: "critic", provider: "claude", model: "claude-haiku-5" },
      ],
    });
    assert.equal(await opened.locator(".team-tab-title").innerText(), "첫 줄 0 1 2 3 4");
    // The next team begins without a goal and with the same choices.
    await tab("팀").click();
    assert.equal(await goal.inputValue(), "");
    assert.equal(await page.getByLabel("검사 명령").inputValue(), "npm test");
    assert.equal(await page.getByLabel("팀원 1 맡을 일").inputValue(), "색인 만들기");

    // A question is answered where it stands.
    await now.getByText("예전 형식의 파일도 계속 읽을 수 있어야 하나요?").waitFor();
    await now.getByRole("button", { name: "계속 읽는다" }).click();
    await page.waitForFunction(() => !document.querySelector(".ask-box"));
    const answers = `/teams/${teamId(1)}/questions/`;
    assert.deepEqual(sent(`${answers}Q1`)[0].body, { answer: "계속 읽는다" });

    // The inbox has the same controls, the whole held command and the way in.
    w.state.teams!.teams.find((t) => t.id === teamId(1))!.asking = [
      sampleAsk({
        id: "Q2",
        kind: "permission",
        text: "폴더를 지웁니다.",
        detail: "rm -r build",
        options: undefined,
      }),
      sampleAsk({ id: "Q3", who: "마루", text: "이름을 무엇으로 할까요?", options: undefined }),
    ];
    w.push();
    await tab("받은함").click();
    const inbox = page.locator(".workspace-inbox");
    await inbox.getByRole("group", { name: "하람 · 허락이 필요한 명령" }).waitFor();
    assert.equal(await inbox.locator("pre").innerText(), "rm -r build");
    assert.equal(await inbox.getByRole("tab", { name: "요청" }).locator("b").innerText(), "2");
    await inbox.getByLabel("마루에게 직접 답하기").fill("찾기");
    await page.keyboard.press("Enter");
    await inbox.getByLabel("마루에게 직접 답하기").waitFor({ state: "detached" });
    assert.deepEqual(sent(`${answers}Q3`)[0].body, { answer: "찾기" });
    await inbox.getByRole("button", { name: "거절" }).click();
    await inbox.getByText("대기 중인 요청이 없습니다").waitFor();
    assert.deepEqual(sent(`${answers}Q2`)[0].body, { answer: "거절" });

    // A notice of a team opens the team and is read with it.
    await inbox.getByRole("tab", { name: "알림" }).click();
    await inbox.locator('.inbox-notice[title="팀 열기"]').click();
    await page.locator(`[data-team-pane="${teamId(2)}"].focused`).waitFor();
    assert.deepEqual(sent("/notices/read")[0].body, { terminalId: teamId(2) });
    assert.deepEqual(w.errors, []);
  } finally {
    await w.close();
  }
});

test(
  "teams and debates are tabs beside the terminals, and a page in the IDE view",
  options,
  async () => {
    const w = await teamWindow({
      directory: await folder(),
      teams: [
        sampleTeam(1, { title: "찾기 넣기", states: "wwa" }),
        sampleTeam(2, { title: "말뭉치 고르기", status: "waiting", asking: [sampleAsk()] }),
      ],
      // Tabs from before 2.6.0; the second debate is gone meanwhile.
      saved: { "harbor.debateTabs": JSON.stringify([teamId(71), teamId(72)]) },
    });
    const { page } = w;
    w.setDebates([
      {
        ...{ id: teamId(71), title: "캐시를 어디에 둘까", hostId: "local", status: "draft" },
        ...{ updatedAt: Date.now(), topic: 0, round: 0, participants: [], working: 0 },
      },
    ]);
    const side = (name: string) => page.locator(".harbor-side-switch button", { hasText: name });
    const pane = (n: number) => page.locator(`[data-team-pane="${teamId(n)}"]`);
    const active = () => page.locator(".terminal-tab.active").innerText();
    const focused = () =>
      page.evaluate(
        () =>
          document.activeElement?.closest<HTMLElement>("[data-terminal-id]")?.dataset.terminalId,
      );
    try {
      await page.locator("[data-debate-tab]", { hasText: "캐시를 어디에 둘까" }).waitFor();
      await page.waitForFunction(() => document.querySelectorAll("[data-debate-tab]").length === 1);

      await side("팀").click();
      await page.locator(".teams-row-name button", { hasText: "찾기 넣기" }).click();
      await pane(1).getByLabel("팀에게 말하기").fill("잘하고 있어");
      assert.match(await active(), /찾기 넣기/);
      // Its tab names it; the line at the top names servers only.
      assert.equal(await page.locator(".harbor-breadcrumb").innerText(), "");
      assert.equal(await page.locator(".team-tab-icon[data-working]").count(), 1);
      await page.locator(".teams-side-list button", { hasText: "말뭉치 고르기" }).click();
      await pane(2).locator("textarea").waitFor();
      assert.equal(await page.locator(".team-tab-icon[data-waiting]").count(), 1);
      // The other one waits behind its tab with everything that was typed.
      assert.equal(await pane(1).isVisible(), false);
      await page
        .locator("[data-team-tab]", { hasText: "찾기 넣기" })
        .locator("button")
        .first()
        .click();
      assert.equal(await pane(1).getByLabel("팀에게 말하기").inputValue(), "잘하고 있어");

      // What goes wrong in a room stays in the room.
      await page.locator(".teams-side-list button", { hasText: "말뭉치 고르기" }).click();
      await pane(2).getByRole("button", { name: "고장 내기" }).click();
      await pane(2).getByText("이 화면을 그리지 못했습니다.").waitFor();
      assert.equal(await page.locator('[data-terminal-id="t1"]').count(), 1);
      await pane(2).getByRole("button", { name: "다시 열기" }).click();
      await pane(2).getByLabel("팀에게 말하기").waitFor();

      // A new terminal comes to the front, with the keyboard.
      await page.getByRole("button", { name: "새 터미널", exact: true }).first().click();
      await page.getByLabel("세션 이름").fill("서버");
      await page.getByRole("button", { name: "터미널 열기" }).click();
      await page.waitForFunction(
        () =>
          document.activeElement
            ?.closest("[data-terminal-id]")
            ?.getAttribute("data-terminal-id") === "t3",
      );
      assert.match(await active(), /서버/);
      // News about teams leave the keyboard where it is.
      await page.locator('[data-terminal-id="t3"]').getByText("PS C:").waitFor();
      w.state.teams!.teams[0].tasks = 4;
      w.push();
      await page.waitForTimeout(100);
      await page.keyboard.type("ls");
      assert.equal(await focused(), "t3");
      const typed = () => w.typed.map((t) => t.id + t.data).join("");
      for (let n = 0; n < 50 && typed() !== "t3lt3s"; n++) await page.waitForTimeout(100);
      assert.equal(typed(), "t3lt3s");

      // The tabs are there after a restart, without the team that was deleted.
      w.state.teams!.teams = w.state.teams!.teams.filter((t) => t.id !== teamId(2));
      await page.reload();
      await page.locator("[data-team-tab]", { hasText: "찾기 넣기" }).waitFor();
      await page.waitForFunction(() => document.querySelectorAll("[data-team-tab]").length === 1);
      assert.equal(await page.locator("[data-debate-tab]").count(), 1);

      // The IDE view has no tabs; there the page shows one team and a way back.
      await page.getByRole("button", { name: "IDE", exact: true }).click();
      await page.getByRole("button", { name: "IDE 서버 관리" }).click();
      await side("팀").click();
      await page.locator(".teams-row-name button", { hasText: "찾기 넣기" }).click();
      await page.locator(`.teams-alone [data-room="${teamId(1)}"]`).waitFor();
      await page.getByRole("button", { name: "목록으로" }).click();
      await page.locator(".teams-page").waitFor();
      await page.locator(".teams-row-name button", { hasText: "찾기 넣기" }).click();
      // Deleted there: back to the list, and its tab is gone too.
      await page.getByRole("button", { name: "팀 지우기" }).click();
      await page.locator(".teams-page").waitFor();
      await page.waitForFunction(
        () => localStorage.getItem("harbor.roomTabs")?.includes("team:") === false,
      );

      // Neither has a window with one terminal, and it leaves the tabs of the
      // others alone.
      const tabs = await page.evaluate(() => localStorage.getItem("harbor.roomTabs"));
      await page.goto(new URL("?terminal=t1", page.url()).href);
      await page.getByRole("button", { name: "사이드바 펼치기" }).click();
      await side("팀").click();
      await page.locator(".teams-side-list button", { hasText: "찾기 넣기" }).click();
      await page.locator(".teams-alone [data-room]").waitFor();
      await side("서버").click();
      await page.locator('[data-terminal-id="t1"]').waitFor();
      assert.equal(await page.evaluate(() => localStorage.getItem("harbor.roomTabs")), tabs);
      assert.deepEqual(w.errors, []);
    } finally {
      await w.close();
    }
  },
);

test("the page of an open team fills its pane and can be written to", options, async () => {
  const room = await teamServer(openTeam({ id: teamId(1), entries: 40 }));
  const w = await teamWindow({
    directory: await folder(),
    teams: [sampleTeam(1, { title: "쇼핑몰 검색" })],
    room: room.url,
  });
  const { page } = w;
  try {
    await page.locator(".harbor-side-switch button", { hasText: "팀" }).click();
    await page.locator(".teams-row-name button", { hasText: "쇼핑몰 검색" }).click();
    const pane = page.locator("[data-team-pane]");
    const say = pane.getByRole("textbox", { name: /말하기/ });
    await say.click();
    for (const word of ["지금 ", "어디까지 ", "했어?"]) {
      await page.keyboard.type(word);
      w.state.teams!.teams[0].tasksDone++;
      w.push();
    }
    assert.equal(await say.inputValue(), "지금 어디까지 했어?");
    const [outer, inner] = await pane.evaluate((pane) =>
      [pane, pane.querySelector(".team-room")!].map((e) => {
        const { width, height } = e.getBoundingClientRect();
        return { width, height };
      }),
    );
    assert.ok(
      outer.width - inner.width < 6 && outer.height - inner.height < 6,
      "it fills the pane",
    );
    await page.keyboard.press("Enter");
    await pane.getByText("지금 어디까지 했어?").waitFor();
    const sent = room.calls.find((call) => call.path === "/say")?.body as { text: string };
    assert.equal(sent.text, "지금 어디까지 했어?");
    assert.deepEqual(w.errors, []);
  } finally {
    await w.close();
    await room.close();
  }
});

test("without teams the tab says what to do, also over an older Harbor", options, async () => {
  const w = await teamWindow({ directory: await folder(), state: { teams: undefined } });
  const { page } = w;
  try {
    await page.locator(".harbor-side-switch button", { hasText: "팀" }).click();
    await page.getByText("Harbor를 완전히 껐다 켜면 팀을 쓸 수 있습니다.").waitFor();
    const goal = page.getByLabel("목표", { exact: true });
    assert.equal(await goal.count(), 0);
    // The debates are there all the same.
    await page.locator(".teams-parts").getByRole("button", { name: "토론방" }).click();
    await page.getByRole("button", { name: "새 토론방" }).first().waitFor();

    // After the restart a team can be started; the empty lists beside it have
    // nothing but the way to a new one.
    w.state.teams = { revision: 1, teams: [] };
    w.push();
    await page.locator(".teams-parts").getByRole("button", { name: "팀", exact: true }).click();
    await goal.waitFor();
    const side = page.locator(".teams-side");
    assert.deepEqual(await side.getByRole("button").allInnerTexts(), ["", ""], "only the two +");
    assert.deepEqual((await side.innerText()).split(/\s+/).filter(Boolean), ["팀", "토론방"]);
    assert.deepEqual(w.errors, []);
  } finally {
    await w.close();
  }
});

test("the page of the teams fits every width", options, async () => {
  const w = await teamWindow({
    directory: await folder(),
    teams: [
      sampleTeam(1, {
        title: "아주 긴 이름을 가진 팀이 창이 좁을 때에도 다른 칸을 밀어내지 않는지 보는 일",
        status: "waiting",
        states: "wwwwaaaq",
        tasks: 120,
        tasksDone: 118,
        line: "띄어쓰기가없는아주긴낱말".repeat(12),
        asking: [
          sampleAsk({ kind: "permission", detail: "npm run ".repeat(60), options: undefined }),
        ],
      }),
      sampleTeam(2, {
        title: "둘",
        status: "done",
        result: "끝".repeat(900),
        codeWaits: true,
        endedAt: Date.now(),
      }),
    ],
  });
  const { page } = w;
  try {
    // A team whose file is broken is named, the others stay as they are.
    const error =
      "읽을 수 없어 C:\\data\\" + "teams".repeat(60) + ".unreadable-1 이름으로 옮겨 두었습니다.";
    w.state.teams = { ...w.state.teams!, revision: Date.now(), lost: [{ id: teamId(3), error }] };
    w.push();
    await page.locator(".harbor-side-switch button", { hasText: "팀" }).click();
    await page.getByText("읽지 못한 팀 1개").click();
    await page.getByText(error).waitFor();
    await page.getByRole("button", { name: "팀원 직접 정하기" }).click();
    await page.getByRole("button", { name: "팀원 더하기" }).click();
    await page.getByLabel("끝낼 시각").selectOption("date");
    for (const [width, height] of [
      [700, 900],
      [1024, 768],
      [1360, 900],
      [2200, 1200],
    ]) {
      await w.size(width, height);
      const wide = await page.locator(".teams-scroll").evaluate((page) => {
        const out = page.getBoundingClientRect().right;
        return {
          scroll: page.scrollWidth - page.clientWidth,
          past: [...page.querySelectorAll("*")]
            .filter((e) => e.getBoundingClientRect().right > out + 1)
            .map((e) => e.className),
          sheet:
            page.querySelector(".teams-sheet")!.getBoundingClientRect().width / page.clientWidth,
          lines: [...page.querySelectorAll<HTMLElement>(".teams-row-state small")].map((state) =>
            Math.round(state.offsetHeight / parseFloat(getComputedStyle(state).lineHeight)),
          ),
        };
      });
      assert.equal(wide.scroll, 0, `at ${width}`);
      assert.deepEqual(wide.past, [], `at ${width}`);
      assert.ok(wide.sheet > 0.9, `the sheet fills the page at ${width}`);
      assert.deepEqual(wide.lines, [1], `the state stays in one line at ${width}`);
    }
    assert.deepEqual(w.errors, []);
  } finally {
    await w.close();
  }
});
