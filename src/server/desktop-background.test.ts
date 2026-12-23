import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

const { Background } = createRequire(import.meta.url)("../../desktop/background.cjs");

type Question = { message: string; detail: string; buttons: string[]; defaultId: number; cancelId: number; checkboxLabel?: string; win?: object };
type Item = { label?: string; type?: string; enabled?: boolean; click?(): void };
type Icon = EventEmitter & { tip?: string; items?: Item[]; menus: number };
class Backend extends EventEmitter {
  exitCode: number | null = null;
  signalCode: string | null = null;
  connected = true;
  sent: string[] = [];
  send({ type }: { type: string }) {
    this.sent.push(type);
  }
  says(teams: number, more: Partial<{ working: number; waiting: number; titles: string[]; keepAwake: boolean }> = {}) {
    const titles = Array.from({ length: teams }, (_, i) => `팀 이름 ${i + 1}`);
    this.emit("message", { type: "harbor:background", teams, working: teams, waiting: 0, titles, keepAwake: teams > 0, ...more });
  }
  crash() {
    this.exitCode = 1;
    this.connected = false;
    this.emit("exit", 1, null);
  }
}

/** Harbor with one window, in which nothing of Electron is real. */
function desktop(t: TestContext, options: { file?: string; tray?: boolean } = {}) {
  const directory = options.file ? "" : mkdtempSync(join(tmpdir(), "harbor-background-"));
  if (directory) t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = options.file ?? join(directory, "data", "last-window.json");
  const log = { quits: 0, shows: 0, hides: 0, retries: 0, balloons: [] as string[], questions: [] as Question[], awake: [] as string[] };
  const answers: { response: number; checkboxChecked?: boolean }[] = [];
  const world = { unsaved: false, battery: false, visible: true };
  let icon: Icon | undefined;
  let blockers = 0;
  const background = new Background({
    file,
    createTray: () => {
      if (options.tray === false) throw new Error("no tray here");
      assert.equal(icon, undefined, "one icon only");
      const own: Icon = Object.assign(new EventEmitter(), {
        menus: 0,
        setToolTip(text: string) {
          own.tip = text;
        },
        setContextMenu(items: Item[]) {
          own.items = items;
          own.menus++;
        },
        displayBalloon: ({ title, content }: { title: string; content: string }) => log.balloons.push(`${title}: ${content}`),
        destroy: () => (icon = undefined),
      });
      return (icon = own);
    },
    createMenu: (items: Item[]) => items,
    blocker: {
      start: (type: string) => {
        assert.equal(type, "prevent-app-suspension");
        log.awake.push("start " + ++blockers);
        return blockers;
      },
      stop: (id: number) => log.awake.push("stop " + id),
    },
    ask: async (question: Question, win?: object) => {
      log.questions.push({ ...question, win });
      const answer = answers.shift();
      assert.ok(answer, `an unexpected question: ${question.message}`);
      return { checkboxChecked: false, ...answer };
    },
    hide: () => {
      log.hides++;
      world.visible = false;
    },
    show: () => {
      log.shows++;
      world.visible = true;
      background.shown();
    },
    quit: () => log.quits++,
    retry: () => log.retries++,
    unsaved: async () => world.unsaved,
    onBattery: () => world.battery,
  });
  const backend = new Backend();
  background.watch(backend);
  return {
    background,
    backend,
    log,
    answers,
    world,
    file,
    icon: () => icon,
    labels: () => icon!.items!.map((item) => item.label ?? "---"),
    click: (label: string) => icon!.items!.find((item) => item.label === label)!.click!(),
  };
}
const settle = () => new Promise((done) => setImmediate(done));

test("without a team everything ends with the last window, as always", async (t) => {
  const { background, backend, log, icon } = desktop(t);
  await background.close();
  await background.askAndQuit();
  assert.deepEqual([log.quits, log.questions.length], [2, 0]);
  backend.says(2);
  assert.ok(icon(), "the icon is there while a team works, to be learned");
  backend.says(0);
  await settle();
  assert.equal(icon(), undefined);
  await background.close();
  assert.deepEqual([log.quits, log.hides, log.questions.length], [3, 0, 0]);
});

test("the first time Harbor asks what closing means, and remembers it", async (t) => {
  const first = desktop(t);
  first.backend.says(1);
  first.answers.push({ response: 2, checkboxChecked: true });
  await first.background.close();
  assert.deepEqual([first.log.hides, first.log.quits, existsSync(first.file)], [0, 0, false], "cancel changes nothing");
  const [question] = first.log.questions;
  assert.equal(question!.message, "팀이 일하고 있습니다. 창을 닫아도 계속할까요?");
  assert.deepEqual(question!.buttons, ["창만 닫고 계속", "Harbor 종료", "취소"]);
  assert.equal(question!.checkboxLabel, "다음부터 묻지 않기");

  first.answers.push({ response: 0 });
  await first.background.close();
  assert.equal(first.log.hides, 1);
  assert.equal(existsSync(first.file), false, "only if the user wants it");
  assert.deepEqual(first.log.balloons, ["Harbor가 계속 켜져 있습니다: 누르면 창이 다시 열립니다."]);
  first.icon()!.emit("click");
  assert.equal(first.log.shows, 1);

  first.answers.push({ response: 0, checkboxChecked: true });
  await first.background.close();
  assert.deepEqual(JSON.parse(readFileSync(first.file, "utf8")), { lastWindow: "hide" });
  assert.equal(first.log.balloons.length, 1, "told once");
  assert.equal(first.log.quits, 0);

  // The next start knows it, and the menu can take it back.
  const second = desktop(t, { file: first.file });
  second.backend.says(1);
  await second.background.close();
  assert.deepEqual([second.log.hides, second.log.questions.length], [1, 0]);
  second.click("창을 닫을 때 다시 묻기");
  assert.ok(!second.labels().includes("창을 닫을 때 다시 묻기"));
  second.background.shown();
  second.answers.push({ response: 1, checkboxChecked: true });
  await second.background.close();
  assert.deepEqual([second.log.quits, second.log.questions.length], [1, 1], "whoever chose to quit is not asked about the teams again");

  const third = desktop(t, { file: first.file });
  third.backend.says(1);
  await third.background.close();
  assert.deepEqual([third.log.quits, third.log.questions.length], [1, 0]);
});

test("a team that only waits for the user keeps Harbor as well", async (t) => {
  const { background, backend, log, answers } = desktop(t);
  backend.says(1, { working: 0, waiting: 1 });
  answers.push({ response: 0 });
  await background.close();
  assert.equal(log.questions[0]!.message, "끝나지 않은 팀이 있습니다. 창을 닫아도 계속할까요?");
  assert.deepEqual([log.hides, log.quits], [1, 0], "the answer can come from the phone");
});

test("the menu says what goes on, and is replaced only when that changes", (t) => {
  const { backend, icon, labels, click, log } = desktop(t);
  backend.says(2, { titles: ["로그인 화면 & 검색", "아주 긴 제목 ".repeat(20)] });
  assert.equal(icon()!.tip, "Harbor · 팀 2개 · 일하는 중");
  const [open, , first, second] = labels();
  assert.equal(open, "Harbor 열기");
  assert.equal(first, "로그인 화면 && 검색");
  assert.ok(second!.length <= 40 && second!.endsWith("…"));
  assert.equal(labels().at(-1), "Harbor 종료");
  const { menus } = icon()!;
  backend.says(2, { titles: ["로그인 화면 & 검색", "아주 긴 제목 ".repeat(20)] });
  assert.equal(icon()!.menus, menus, "an open menu stays open");
  backend.says(7, { waiting: 2 });
  assert.equal(icon()!.tip, "Harbor · 팀 7개 · 2개가 답을 기다립니다");
  assert.ok(labels().includes("그 밖에 2개"));
  click("답을 기다리는 팀 2개");
  assert.equal(log.shows, 1);
  backend.says(1, { working: 0 });
  assert.equal(icon()!.tip, "Harbor · 팀 1개 · 사용량이 풀리기를 기다리는 중");
});

test("behind the icon the user hears of a question and of the end, and Harbor stays", async (t) => {
  const { background, backend, log, answers, icon } = desktop(t);
  backend.says(2, { titles: ["가 & 나", "다"], waiting: 1 });
  assert.deepEqual(log.balloons, [], "the window shows it itself");
  answers.push({ response: 0 });
  await background.close();
  log.balloons.length = 0;
  backend.says(2, { titles: ["가 & 나", "다"], waiting: 1 });
  assert.deepEqual(log.balloons, []);
  backend.says(2, { titles: ["가 & 나", "다"], waiting: 2 });
  backend.says(1, { titles: ["다"] });
  backend.says(0);
  assert.deepEqual(log.balloons, ["팀이 답을 기다립니다: 누르면 Harbor가 열립니다.", "팀이 끝났거나 멈췄습니다: 가 & 나", "팀이 끝났거나 멈췄습니다: 다"]);
  assert.equal(log.quits, 0, "terminals must not end unseen");
  assert.equal(icon()!.tip, "Harbor");
  icon()!.emit("balloon-click");
  assert.equal(log.shows, 1);
  assert.ok(icon(), "an icon is not removed in the middle of its own click");
  await settle();
  assert.equal(icon(), undefined, "nothing is left to come back to");
});

test("quitting while a team works asks once, and can end its turns first", async (t) => {
  const { background, backend, log, answers } = desktop(t);
  backend.says(3, { working: 2, waiting: 1 });
  answers.push({ response: 2 });
  await background.askAndQuit();
  assert.equal(log.quits, 0);
  const [question] = log.questions;
  assert.equal(question!.message, "팀 2개가 일하고 있습니다. Harbor를 종료할까요?");
  assert.equal(question!.detail, "종료해도 지금 하던 차례는 끝까지 합니다. '팀 멈추고 종료'는 그 차례도 바로 멈춥니다.\nHarbor를 다시 켜면 이어서 합니다.");
  assert.deepEqual(question!.buttons, ["종료", "팀 멈추고 종료", "취소"]);
  assert.deepEqual([question!.defaultId, question!.cancelId], [0, 2]);

  answers.push({ response: 0 });
  await background.askAndQuit();
  assert.equal(log.quits, 1);
  assert.deepEqual(backend.sent, []);

  answers.push({ response: 1 });
  const quitting = background.askAndQuit();
  await settle();
  void background.askAndQuit();
  void background.close();
  await settle();
  assert.deepEqual([backend.sent, log.quits, log.questions.length], [["harbor:teams-stop"], 1, 3], "it waits, and asks nothing meanwhile");
  backend.emit("message", { type: "harbor:teams-stopped" });
  await quitting;
  assert.equal(log.quits, 2);

  // Nothing runs: there is nothing to stop.
  backend.says(1, { working: 0, waiting: 1 });
  answers.push({ response: 1 });
  await background.askAndQuit();
  assert.equal(log.questions.at(-1)!.message, "끝나지 않은 팀이 있습니다. Harbor를 종료할까요?");
  assert.equal(log.questions.at(-1)!.detail, "Harbor를 다시 켜면 이어서 합니다.");
  assert.deepEqual(log.questions.at(-1)!.buttons, ["종료", "취소"]);
  assert.equal(log.quits, 2);
});

test("a backend that does not answer or ends does not keep Harbor from quitting", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { background, backend, log, answers } = desktop(t);
  backend.says(1);
  for (const end of [() => t.mock.timers.tick(15_000), () => backend.crash()]) {
    const { quits } = log;
    answers.push({ response: 1 });
    const quitting = background.askAndQuit();
    await settle();
    assert.equal(log.quits, quits);
    end();
    await quitting;
    assert.equal(log.quits, quits + 1);
  }
});

test("unsaved text is asked about before anything is closed", async (t) => {
  const { background, backend, log, answers, world } = desktop(t);
  world.unsaved = true;
  answers.push({ response: 1 });
  await background.close();
  const [question] = log.questions;
  assert.equal(question!.message, "저장하지 않은 내용이 있습니다. Harbor를 종료할까요?");
  assert.deepEqual(question!.buttons, ["종료", "취소"]);
  assert.equal(question!.defaultId, question!.cancelId);
  assert.equal(log.quits, 0);
  answers.push({ response: 0 });
  await background.askAndQuit();
  assert.equal(log.quits, 1);

  // Hidden behind the icon: the window comes back, so that it can be saved.
  backend.says(1);
  answers.push({ response: 0 });
  await background.close();
  answers.push({ response: 2 });
  await background.askAndQuit();
  assert.equal(log.shows, 1);
  assert.match(log.questions.at(-1)!.detail, /이어서 합니다\.\n저장하지 않은 편집 내용/);
  assert.equal(log.quits, 1);
});

test("a window asks about its own text once, and not beside a question about all of Harbor", async (t) => {
  const { background, backend, log, answers } = desktop(t);
  const [one, other] = [{}, {}];
  answers.push({ response: 1 }, { response: 0 });
  const gone = await Promise.all([one, one, other].map((win) => background.discard(win)));
  assert.deepEqual(gone.map(Boolean), [false, false, true]);
  assert.equal(log.questions.length, 2);
  assert.ok(log.questions[0]!.win === one && log.questions[1]!.win === other);
  const [question] = log.questions;
  assert.equal(question!.message, "저장하지 않은 내용이 있습니다. 버리고 계속할까요?");
  assert.deepEqual(question!.buttons, ["버리고 계속", "취소"]);
  assert.deepEqual([question!.defaultId, question!.cancelId], [1, 1]);

  // All windows are closed at once, and go behind the icon with their text.
  backend.says(1);
  answers.push({ response: 0 });
  const hiding = background.close();
  assert.ok(!(await background.discard(one)));
  await hiding;
  assert.ok(!(await background.discard(one)));
  assert.deepEqual([log.hides, log.quits, log.questions.length], [1, 0, 3]);
});

test("the PC stays awake only while a team needs it, and not on battery", (t) => {
  const { background, backend, log, world } = desktop(t);
  backend.says(1);
  backend.says(2);
  assert.deepEqual(log.awake, ["start 1"]);
  backend.says(2, { keepAwake: false });
  backend.says(2, { keepAwake: false });
  assert.deepEqual(log.awake, ["start 1", "stop 1"]);
  backend.says(1);
  world.battery = true;
  background.update();
  world.battery = false;
  background.update();
  assert.deepEqual(log.awake.slice(2), ["start 2", "stop 2", "start 3"]);
  background.dispose();
  backend.says(1);
  background.update();
  assert.deepEqual(log.awake.slice(5), ["stop 3"], "nothing starts again while Harbor ends");
});

test("a crash of the backend behind the icon is no quit, and is mended without the user", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { background, backend, log, answers, icon } = desktop(t);
  backend.says(1);
  answers.push({ response: 0 });
  await background.close();
  log.balloons.length = 0;
  const status = (phase: string) => background.backendStatus({ phase });
  backend.crash();
  await status("recovering");
  assert.ok(icon());
  // An attempt that fails is not the end yet: the supervisor goes on at once.
  void status("failed");
  await status("recovering");
  assert.equal(icon()!.tip, "Harbor · 팀 1개 · 일하는 중");
  const next = new Backend();
  background.watch(next);
  await status("ready");
  backend.says(0);
  next.says(1);
  assert.deepEqual(log.balloons, [], "the old one has nothing to say any more");
  assert.equal(icon()!.tip, "Harbor · 팀 1개 · 일하는 중");

  next.crash();
  await status("failed");
  assert.equal(icon()!.tip, "Harbor · 서버가 멈췄습니다");
  for (let i = 1; i <= 3; i++) {
    t.mock.timers.tick(5 * 60_000);
    assert.equal(log.retries, i);
    await status("recovering");
    await status("failed");
  }
  assert.deepEqual(log.balloons, ["Harbor 서버가 멈췄습니다: 5분마다 다시 켜 봅니다. 누르면 Harbor가 열립니다."], "told once, not every five minutes");
  background.shown();
  t.mock.timers.tick(60 * 60_000);
  assert.equal(log.retries, 3, "the open window has a button for it");
});

test("what another program's backend or a strange message says changes nothing", async (t) => {
  const { background, backend, log, icon } = desktop(t);
  for (const message of [null, "x", { type: "harbor:background" }, { type: "harbor:background", teams: -1, titles: "x" }, { type: "harbor:background", teams: 1.5 }, { type: "other", teams: 1 }])
    backend.emit("message", message);
  assert.equal(icon(), undefined);
  backend.says(2);
  backend.crash();
  // Something else answers on the port now, and does not end with this app.
  await background.backendStatus({ phase: "ready" });
  await settle();
  assert.equal(icon(), undefined);
  await background.close();
  assert.deepEqual([log.quits, log.questions.length], [1, 0]);
});

test("where there is no tray nothing is hidden behind it", async (t) => {
  const { background, backend, log, answers } = desktop(t, { tray: false });
  backend.says(1);
  answers.push({ response: 2 });
  await background.close();
  assert.deepEqual([log.hides, log.quits], [0, 0]);
  assert.equal(log.questions[0]!.message, "팀 1개가 일하고 있습니다. Harbor를 종료할까요?");
});
