import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { crc32, inflateRawSync } from "node:zlib";
import type { DayTaskView } from "../shared/day.js";
import {
  journalCut,
  mondayOf,
  spanLabel,
  weekLabel,
  weekRange,
} from "../shared/journal.js";
import { JOURNAL_LOOK } from "../shared/journal-file.js";
import { drawBars, drawFlow, drawingSvg, drawTime, paperColors } from "../shared/journal-figure.js";
import { journalBlocks, journalHtml, journalPlain } from "../shared/journal-text.js";
import type { MessageItem } from "../shared/types.js";
import { Journal, READABLE, type JournalDependencies } from "./journal.js";
import { chatDay, collectDay, picturePaths, pictureShape, type JournalConversation } from "./journal-source.js";
import { NightWork } from "./night.js";
import { samplePng } from "../test/journal-fixture.js";

const MINUTE = 60_000,
  HOUR = 60 * MINUTE;
const at = (date: string, time: string) => new Date(`${date}T${time}:00`).getTime();

const says = (id: string, kind: "user" | "assistant", text: string, when?: number): MessageItem => ({
  id,
  kind,
  text,
  ...(when === undefined ? {} : { at: when }),
  ...(kind === "assistant" ? { phase: "final_answer", turnStatus: "completed" as const } : {}),
});
const task = (more: Partial<DayTaskView> & Pick<DayTaskView, "spans">): DayTaskView => ({
  id: "t1",
  terminalId: "term-1",
  sessionId: "chat-1",
  provider: "claude",
  hostId: "local",
  host: "이 컴퓨터",
  tab: "모델 학습",
  cwd: "/work/demo",
  ask: "학습률을 바꿔서 다시 돌려줘",
  more: [],
  open: false,
  files: ["train.py"],
  checks: [{ text: "npm test", ok: true }],
  tools: 4,
  group: "데모",
  projectId: "p1",
  state: "done",
  talk: false,
  live: false,
  ...more,
});

const goodDay = {
  projects: [
    {
      key: "P1",
      headline: "학습률을 낮춰 정확도가 0.87에서 0.91로 올랐다",
      about: "사진에서 물건을 찾는 모델",
      summary: "가장 나은 설정을 찾았다",
      now: ["배치를 줄인 실험을 준비하는 중"],
      talks: [
        {
          chat: "S1",
          title: "학습률을 얼마로 할지",
          said: ["사용자: 학습률을 바꿔 다시 돌려 달라고 함", "AI: 0.001이 0.01보다 정확함"],
          decided: ["0.001을 쓴다"],
          open: ["큰 배치도 필요한지"],
        },
      ],
      works: [
        { title: "학습률 비교 실험", outcome: "done", result: "0.001에서 정확도 0.91", did: "세 값을 같은 데이터로 비교" },
        { title: "큰 배치 실험", outcome: "failed", result: "끝까지 돌지 못함", why: "메모리가 모자람" },
      ],
      numbers: [{ name: "정확도", value: 0.91, from: 0.87, evidence: "results/run2.json" }],
      figures: [
        {
          kind: "bars",
          title: "학습률마다 정확도",
          evidence: "results/run2.json",
          items: [
            { label: "0.01", value: 0.87 },
            { label: "0.001", value: 0.91 },
          ],
        },
        {
          kind: "flow",
          title: "실험 순서",
          nodes: [
            { id: "a", label: "학습" },
            { id: "b", label: "평가" },
          ],
          edges: [{ from: "a", to: "b", label: "가중치" }],
        },
      ],
      images: [{ key: "IMG1", caption: "학습 곡선" }],
      left: ["배치를 줄여 다시 돌리기"],
      decide: ["다음 실험에 쓸 데이터를 정하기"],
    },
  ],
};
const headline = goodDay.projects[0].headline;
const goodWeek = {
  headline: ["학습률 실험으로 정확도 0.91을 얻었다"],
  projects: [
    {
      key: "P1",
      summary: "가장 나은 학습률을 안다",
      talked: ["학습률을 얼마로 할지: 0.001로 정함"],
      did: ["학습률을 비교해 0.001을 골랐다"],
      numbers: ["N1"],
      figures: ["G1", "G3"],
      failed: [{ what: "큰 배치 실험", why: "메모리가 모자람" }],
      left: ["배치를 줄여 다시 돌리기"],
    },
  ],
};

/** Every link of every page leads to a file that is there. */
function linksWork(folder: string) {
  let links = 0;
  for (const name of readdirSync(folder, { recursive: true }) as string[])
    if (name.endsWith(".html"))
      for (const [, href] of readFileSync(join(folder, name), "utf8").matchAll(/<a href="([^"]+)"/g)) {
        const target = join(folder, dirname(name), decodeURIComponent(href));
        assert.ok(existsSync(target), `${name} → ${target}`);
        links++;
      }
  return links;
}
function fixture(t: TestContext, more: Partial<JournalDependencies> = {}) {
  const directory = mkdtempSync(join(tmpdir(), "harbor-journal-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const f = {
    directory,
    now: at("2026-12-22", "23:55"),
    settings: { remind: true, journal: true, tidy: true, nightAt: 23 * 60 + 50, tidyProvider: "claude" as const },
    tasks: [] as DayTaskView[],
    chats: [] as JournalConversation[],
    items: new Map<string, MessageItem[]>(),
    /** The days Harbor kept a record of, the newest first. */
    recorded: ["2026-12-22"],
    prompts: [] as string[],
    answers: [] as (string | Error)[],
    asked: [] as { from: number; to: number; all: boolean }[],
    deps: undefined as unknown as JournalDependencies,
    open: () => new Journal(join(directory, "journal"), f.deps),
  };
  f.deps = {
    settings: () => f.settings,
    recordedDays: () => f.recorded,
    brief: (date) => (f.recorded.includes(date) ? { line: "시킨 일 1개", worked: 40 * MINUTE } : undefined),
    recorded: (date) => f.recorded.some((day) => day < date),
    tasks: (from, to) =>
      f.tasks.flatMap((one) => {
        const spans = one.spans.flatMap(([a, b, kind]): DayTaskView["spans"] =>
          a < to && b > from ? [[Math.max(a, from), Math.min(b, to), kind]] : [],
        );
        return spans.length ? [{ ...one, spans }] : [];
      }),
    conversations: async (from, to, all) => {
      f.asked.push({ from, to, all });
      return { found: f.chats, missed: 0 };
    },
    read: async (chat) => {
      const items = f.items.get(chat.sessionId);
      if (!items) throw new Error("no record");
      return { items, nextCursor: null };
    },
    project: (_host, cwd) => (cwd === "/work/demo" ? { id: "p1", name: "데모" } : undefined),
    projectName: () => undefined,
    hostName: () => "이 컴퓨터",
    goal: () => ["사용자가 적은 목표: 정확도 0.95"],
    notes: () => ["학습 데이터는 1200장"],
    picture: async () => undefined,
    exists: async () => "found",
    ask: async (_provider, prompt) => {
      f.prompts.push(prompt);
      const answer = f.answers.shift();
      if (answer instanceof Error) throw answer;
      return answer ?? JSON.stringify(prompt.includes("page of the week") ? goodWeek : goodDay);
    },
    clock: () => f.now,
    ...more,
  };
  return f;
}
/** A day of work with everything the good answer names. */
function work(f: ReturnType<typeof fixture>, date = "2026-12-22") {
  f.tasks.push(task({ id: date, spans: [[at(date, "10:00"), at(date, "11:30"), "work"]] }));
  f.items.set("chat-1", [
    ...(f.items.get("chat-1") || []),
    says(`${date}-1`, "user", "학습률을 바꿔서 다시 돌려줘", at(date, "10:00")),
    says(
      `${date}-2`,
      "assistant",
      "학습률 0.01은 0.87, 0.001은 0.91입니다. 결과는 results/run2.json, 곡선은 plots/curve.png에 있습니다. 큰 배치는 메모리가 모자라 멈췄습니다.",
      at(date, "11:30"),
    ),
  ]);
}

test("weeks have a name, a range and a night on which they end", () => {
  assert.equal(mondayOf("2026-12-27"), "2026-12-21");
  assert.equal(mondayOf("2026-12-21"), "2026-12-21");
  assert.equal(weekLabel("2026-12-21"), "12월 넷째 주");
  assert.equal(weekRange("2026-12-21"), "12월 21일 ~ 27일");
  // It belongs to the month of its Thursday.
  assert.equal(weekLabel("2026-12-28"), "12월 다섯째 주");
  assert.equal(weekRange("2026-12-28"), "12월 28일 ~ 1월 3일");
  assert.equal(weekLabel("2027-01-04"), "1월 첫째 주");
  assert.equal(journalCut("2026-12-22", 23 * 60 + 50), at("2026-12-22", "23:50"));
  // An hour in the morning belongs to the night after the day.
  assert.equal(journalCut("2026-12-22", 3 * 60), at("2026-12-23", "03:00"));
  assert.equal(spanLabel(95 * MINUTE), "1시간 35분");
});

test("a night writes the day's page from the record, with its numbers, drawings and pictures", async (t) => {
  const f = fixture(t, {
    picture: async (_host, path) =>
      path === "plots/curve.png"
        ? { bytes: samplePng(300, 200), modifiedAt: at("2026-12-22", "11:20") }
        : undefined,
    exists: async (_host, path) => (path === "results/run2.json" ? "missing" : "found"),
  });
  work(f);
  const journal = f.open();
  f.now = at("2026-12-22", "23:49");
  await journal.tick();
  assert.equal(f.prompts.length, 0, "not before its time");
  f.now = at("2026-12-22", "23:50");
  await journal.tick();
  assert.equal(f.prompts.length, 1);
  const [prompt] = f.prompts;
  assert.match(prompt, /P1 · 데모 · AI가 일한 시간 1시간 30분/);
  assert.match(prompt, /\[10:00\] 사용자: 학습률을 바꿔서 다시 돌려줘/);
  assert.match(prompt, /노트에 적힌 것: 학습 데이터는 1200장/);
  assert.match(prompt, /그림 파일 IMG1: plots\/curve\.png/);
  assert.match(prompt, /기록: 통과한 검사: npm test/);
  const { days } = journal.week("2026-12-21");
  assert.equal(days.length, 1);
  const [day] = days;
  assert.equal(day.date, "2026-12-22");
  assert.deepEqual([day.from, day.to], [at("2026-12-21", "23:50"), at("2026-12-22", "23:50")]);
  assert.deepEqual([day.headline, day.decide, day.draft], [[headline], goodDay.projects[0].decide, undefined]);
  assert.match(prompt, /사용자가 적은 목표: 정확도 0\.95/);
  assert.deepEqual(day.counts, { conversations: 1, files: 1, checks: 1, failed: 0 });
  const [project] = day.projects;
  assert.equal(project.name, "데모");
  assert.deepEqual([project.about, project.now], [goodDay.projects[0].about, goodDay.projects[0].now]);
  const { chat: _chat, ...topic } = goodDay.projects[0].talks[0];
  assert.deepEqual(project.talks, [
    {
      ...topic,
      provider: "claude",
      tab: "모델 학습",
      hostId: "local",
      sessionId: "chat-1",
      from: at("2026-12-22", "10:00"),
      to: at("2026-12-22", "11:30"),
    },
  ]);
  assert.deepEqual(project.spans, [[at("2026-12-22", "10:00"), at("2026-12-22", "11:30")]]);
  assert.deepEqual(project.numbers, [
    { name: "정확도", value: 0.91, from: 0.87, evidence: "results/run2.json", missing: true },
  ]);
  assert.deepEqual(project.figures.map((figure) => figure.kind), ["bars", "flow", "image"]);
  const image = project.figures[2];
  assert.ok(image.kind === "image");
  assert.deepEqual([image.width, image.height, image.path], [300, 200, "plots/curve.png"]);
  assert.ok(journal.picture(image)!.bytes.equals(samplePng(300, 200)), "it keeps its own copy");
  // Readable without Harbor.
  const folder = join(journal.readable()!, "2026-12-21 12월 넷째 주");
  assert.deepEqual(readdirSync(folder), ["2026-12-22 화요일.html"]);
  const html = readFileSync(join(folder, "2026-12-22 화요일.html"), "utf8");
  assert.match(html, /<h1>12월 22일 화요일<\/h1><p class="sum">/);
  assert.match(html, /data:image\/png;base64/);
  assert.match(html, /<svg/);
  assert.doesNotMatch(html, /NaN|undefined/);
  linksWork(journal.readable()!);
  // Once is enough, also for a Harbor that starts again.
  await journal.tick();
  await f.open().tick();
  assert.equal(f.prompts.length, 1);
  assert.deepEqual(f.open().week("2026-12-21").days, days);
});

test("an answer that breaks the rules is asked for again, and what stays wrong is left out", async (t) => {
  const f = fixture(t);
  work(f);
  const long = "가".repeat(300);
  const wrong = structuredClone(goodDay);
  wrong.projects[0].headline = "정확도가 0.97까지 올랐다";
  wrong.projects[0].summary = long;
  wrong.projects[0].talks.push({ ...wrong.projects[0].talks[0], chat: "S7" });
  wrong.projects[0].numbers.push({ name: "손실", value: 0.33, from: 0.87, evidence: "results/run2.json" });
  wrong.projects[0].numbers.push({ name: "정확도", value: 0.91, from: 0.87, evidence: "elsewhere/run9.json" });
  f.answers = [`여기 있습니다.\n${JSON.stringify(wrong)}`, JSON.stringify(wrong)];
  const journal = f.open();
  await journal.tick();
  assert.equal(f.prompts.length, 2);
  assert.match(f.prompts[1], /P1\.headline: the record does not have the number 0\.97/);
  assert.match(f.prompts[1], /P1\.summary: 300 characters, the limit is 240/);
  assert.match(f.prompts[1], /P1\.talks\[1\]: this project has no conversation S7/);
  assert.match(f.prompts[1], /numbers\[1\]: the record does not have the number 0\.33/);
  assert.match(f.prompts[1], /numbers\[2\]: evidence must be the path of a file in the record/);
  const [day] = journal.week("2026-12-21").days;
  assert.deepEqual(day.headline, []);
  assert.equal([...day.projects[0].summary].length, 240);
  assert.equal(day.projects[0].talks!.length, 1);
  assert.equal(day.projects[0].numbers.length, 1);
});

test("a corrected second answer is taken as it is, and a broken second one does not lose the first", async (t) => {
  const f = fixture(t);
  work(f);
  const wrong = structuredClone(goodDay);
  wrong.projects[0].now = ["정확도 0.97을 재는 중", "배치를 줄이는 중"];
  f.answers = [JSON.stringify(wrong), JSON.stringify(goodDay)];
  const journal = f.open();
  await journal.write("2026-12-22");
  assert.deepEqual(journal.week("2026-12-21").days[0].projects[0].now, goodDay.projects[0].now);
  f.answers = [JSON.stringify(wrong), new Error("한도를 다 썼습니다.")];
  await journal.write("2026-12-22");
  assert.deepEqual(journal.week("2026-12-21").days[0].projects[0].now, ["배치를 줄이는 중"]);
});

test("a failure is told, tried again later, and does not go on all night", async (t) => {
  const f = fixture(t);
  work(f);
  const journal = f.open();
  f.answers = ["모르겠습니다", "모르겠습니다", new Error("사용량 한도"), new Error("사용량 한도")];
  await journal.tick();
  assert.equal(journal.index().problems[0].key, "2026-12-22");
  assert.match(journal.index().problems[0].text, /읽지 못했습니다/);
  await journal.tick();
  assert.equal(f.prompts.length, 2, "not at once");
  f.now += 11 * MINUTE;
  await journal.tick();
  f.now += 11 * MINUTE;
  await journal.tick();
  assert.equal(f.prompts.length, 4);
  assert.match(journal.index().problems[0].text, /사용량 한도/);
  f.now += 11 * MINUTE;
  await journal.tick();
  assert.equal(f.prompts.length, 4, "three times a night");
  // The next night has it, and the older page comes first.
  work(f, "2026-12-23");
  f.now = at("2026-12-23", "23:51");
  await journal.tick();
  assert.deepEqual(journal.index().weeks, [
    {
      monday: "2026-12-21",
      days: ["2026-12-23", "2026-12-22"].map((date) => ({
        date,
        written: true,
        line: headline,
        worked: 90 * MINUTE,
      })),
    },
  ]);
  assert.deepEqual(journal.index().problems, []);
});

test("days Harbor was off are made up for, and days without work are skipped", async (t) => {
  const f = fixture(t);
  work(f, "2026-12-22");
  work(f, "2026-12-24");
  f.now = at("2026-12-25", "09:00");
  const journal = f.open();
  await journal.tick();
  assert.deepEqual(journal.index().weeks[0].days.map((day) => day.date), ["2026-12-24", "2026-12-22"]);
  assert.equal(f.prompts.length, 2);
  // The first day Harbor recorded only partly: there the CLIs' own lists help.
  assert.deepEqual(f.asked.map((one) => one.all), [true, false, false]);
  f.now = at("2026-12-25", "10:00");
  await f.open().tick();
  assert.equal(f.asked.length, 3, "an empty day is not looked at again");
});

test("work after the hour goes on the next page, and one written early is completed at night", async (t) => {
  const f = fixture(t);
  work(f);
  f.tasks.push(
    task({ id: "late", ask: "밤 작업", spans: [[at("2026-12-22", "23:52"), at("2026-12-23", "00:20"), "work"]] }),
  );
  f.now = at("2026-12-22", "18:00");
  const journal = f.open();
  await journal.write("2026-12-22");
  assert.equal(journal.week("2026-12-21").days[0].to, at("2026-12-22", "18:00"));
  f.now = at("2026-12-22", "23:59");
  await journal.tick();
  assert.equal(journal.week("2026-12-21").days[0].to, at("2026-12-22", "23:50"));
  assert.equal(readdirSync(join(f.directory, "journal", "old")).length, 1, "the early one is kept");
  f.now = at("2026-12-23", "23:51");
  await journal.tick();
  const [next] = journal.week("2026-12-21").days;
  assert.equal(next.date, "2026-12-23");
  assert.deepEqual(next.projects[0].spans, [[at("2026-12-22", "23:52"), at("2026-12-23", "00:20")]]);
});

test("a look at the page asks no AI where nothing is scheduled", async (t) => {
  const f = fixture(t);
  f.recorded = ["2026-12-23"];
  work(f, "2026-12-23");
  f.now = at("2026-12-23", "12:40");
  const journal = f.open();
  journal.seen();
  assert.equal(journal.summary().writing, undefined);
  assert.equal(f.prompts.length, 0);
  await journal.tick();
  assert.equal(f.prompts.length, 1);
  f.now += 5 * MINUTE;
  await journal.write("2026-12-23", false, undefined, true);
  assert.equal(f.prompts.length, 1, "without news it is only looked through");
  assert.equal(journal.week("2026-12-21").days[0].to, f.now);
});

test("today's page grows with the day, and only what is new is read", async (t) => {
  const f = fixture(t);
  const other = { ...task({ spans: [] }), sessionId: "chat-2", tab: "문서", cwd: "/work/docs", group: "docs", projectId: undefined };
  const said = (chat: string, n: number, ask: string, answer: string, from: string, to: string) =>
    f.items.set(chat, [
      ...(f.items.get(chat) || []),
      says(`${chat}-${n}a`, "user", ask, at("2026-12-23", from)),
      says(`${chat}-${n}b`, "assistant", answer, at("2026-12-23", to)),
    ]);
  const ran = (one: DayTaskView, id: string, from: string, to: string) =>
    f.tasks.push({ ...one, id, spans: [[at("2026-12-23", from), at("2026-12-23", to), "work"]] });
  const read: string[] = [];
  const { read: from } = f.deps;
  f.deps.read = async (chat, ...rest) => {
    read.push(chat.sessionId);
    return from(chat, ...rest);
  };
  f.recorded = ["2026-12-23", "2026-12-22"];
  f.deps.project = (_host, cwd) => (cwd === "/work/demo" ? { id: "p1", name: "데모" } : undefined);
  const at_ = async (time: string) => {
    f.now = at("2026-12-23", time);
    await journal.tick();
  };
  const part = (key: string, title: string, chat = "S1") => ({
    key,
    headline: `${title} 끝남`,
    summary: `${title} 상태`,
    talks: [{ chat, title, said: [`${title}에 대해 물음`] }],
    works: [{ title, outcome: "done", result: "됨" }],
  });
  const journal = f.open();
  await at_("00:10");
  said("chat-1", 1, "학습률을 비교해줘", "비교했습니다", "09:00", "09:20");
  ran(task({ spans: [] }), "a", "09:00", "09:20");
  said("chat-2", 1, "설명서를 써줘", "썼습니다", "09:05", "09:25");
  ran(other, "b", "09:05", "09:25");
  await at_("09:50");
  assert.equal(f.prompts.length, 0, "an hour after the work began");
  f.answers = [JSON.stringify({ projects: [part("P1", "학습률"), part("P2", "설명서", "S2")] })];
  await at_("10:01");
  assert.equal(f.prompts.length, 1, "small projects share a question");
  const today = () => journal.week("2026-12-21").days[0];
  assert.equal(today().draft, true);
  assert.deepEqual(today().projects.map((one) => one.name), ["데모", "docs"]);
  await at_("12:00");
  assert.equal(f.prompts.length, 1, "nothing new, nothing asked");

  // Only the conversation that went on is read, and only its new part.
  said("chat-1", 2, "배치도 비교해줘", "배치 64가 낫습니다", "12:10", "12:30");
  ran(task({ spans: [] }), "c", "12:10", "12:30");
  read.length = 0;
  const grown = part("P1", "학습률");
  grown.talks.push({ chat: "S1", title: "배치", said: ["배치 64가 낫다"] });
  f.answers = [JSON.stringify({ projects: [grown] })];
  await at_("12:40");
  assert.deepEqual(read, ["chat-1"]);
  assert.match(f.prompts[1], /오늘 이 일지에 이미 적은 것: \{"headline":"학습률 끝남"/);
  assert.match(f.prompts[1], /배치도 비교해줘/);
  assert.doesNotMatch(f.prompts[1], /사용자: 학습률을 비교해줘|설명서/);
  assert.deepEqual(today().projects.map((one) => [one.name, one.talks!.length]), [["데모", 2], ["docs", 1]]);
  assert.deepEqual(today().headline, ["학습률 끝남", "설명서 끝남"]);
  assert.deepEqual(readdirSync(join(f.directory, "journal", "old")), [], "a growing page leaves no copies");

  // On a screen it is sooner, and at once when it is opened after a while.
  said("chat-2", 2, "표도 넣어줘", "넣었습니다", "12:45", "12:50");
  ran(other, "d", "12:45", "12:50");
  f.answers = [JSON.stringify({ projects: [{ ...part("P2", "설명서", "S2"), talks: [] }] })];
  await at_("12:55");
  assert.equal(f.prompts.length, 2);
  journal.seen();
  while (journal.summary().writing) await new Promise((done) => setTimeout(done, 5));
  assert.equal(f.prompts.length, 3);
  assert.equal(today().projects[1].talks!.length, 1, "an answer without a topic does not lose it");
  assert.equal(today().to, at("2026-12-23", "12:55"));
  // It stays open: half an hour is enough then, and an hour when nobody looks.
  said("chat-1", 3, "정리해줘", "정리했습니다", "12:56", "12:58");
  ran(task({ spans: [] }), "e", "12:56", "12:58");
  for (const time of ["12:56", "12:58", "13:00"]) {
    f.now = at("2026-12-23", time);
    journal.seen();
  }
  await at_("13:01");
  assert.equal(f.prompts.length, 3, "it was read all the time");
  f.answers = [JSON.stringify({ projects: [grown] })];
  await at_("13:26");
  assert.equal(f.prompts.length, 3, "nobody looks any more");
  await at_("13:56");
  assert.equal(f.prompts.length, 4);

  // The night has the whole day again, with what was written before.
  f.answers = [JSON.stringify({ projects: [grown, part("P2", "설명서", "S2")] })];
  read.length = 0;
  f.now = at("2026-12-23", "23:51");
  await journal.tick();
  assert.deepEqual(read, ["chat-1", "chat-2"]);
  assert.match(f.prompts[4], /사용자: 학습률을 비교해줘[^]*사용자: 배치도 비교해줘/);
  assert.match(f.prompts[4], /이미 적은 것/);
  assert.equal(today().draft, undefined);
  assert.equal(readdirSync(join(f.directory, "journal", "old")).length, 1, "the last one of the day is kept");
  await journal.tick();
  assert.equal(f.prompts.length, 5);

  // Everything of one project, by its name.
  const place = journal.place("데모");
  assert.deepEqual(place.days.map((one) => one.date), ["2026-12-23"]);
  assert.deepEqual(journal.index().projects.map(({ name, date, summary }) => [name, date, summary]), [
    ["데모", "2026-12-23", "학습률 상태"],
    ["docs", "2026-12-23", "설명서 상태"],
  ]);
  assert.equal(journal.document(undefined, { place: "데모" }, {}).name, "일지 데모.docx");
  assert.throws(() => journal.document(undefined, { place: "없음" }, {}), /저장할 일지가 없습니다/);
});

test("a large project is asked about alone, and what came out is not asked twice", async (t) => {
  const f = fixture(t);
  f.deps.project = (_host, cwd) => ({ id: cwd, name: cwd });
  for (const [n, cwd] of ["/a", "/b"].entries()) {
    f.tasks.push(task({ id: cwd, cwd, projectId: cwd, group: cwd, sessionId: cwd, spans: [[at("2026-12-22", "10:00"), at("2026-12-22", n ? "11:00" : "12:00"), "work"]] }));
    f.items.set(cwd, Array.from({ length: 40 }, (_, turn) => [
      says(`${turn}a`, "user", "질문 ".repeat(200), at("2026-12-22", "10:10")),
      says(`${turn}b`, "assistant", "대답 ".repeat(600), at("2026-12-22", "10:20")),
    ]).flat());
  }
  const answer = (key: string, chat: string) => JSON.stringify({ projects: [{ key, summary: key, talks: [{ chat, title: key, said: ["물음"] }] }] });
  f.deps.ask = async (_provider, prompt) => {
    f.prompts.push(prompt);
    assert.ok(prompt.length < 110_000, `${prompt.length}`);
    if (prompt.includes("# P2") && f.prompts.length < 3) throw new Error("사용량 한도");
    return prompt.includes("# P1") ? answer("P1", "S1") : answer("P2", "S2");
  };
  const journal = f.open();
  await journal.tick();
  assert.equal(f.prompts.length, 2);
  assert.match(journal.index().problems[0].text, /사용량 한도/);
  f.now += 11 * MINUTE;
  await journal.tick();
  assert.equal(f.prompts.length, 3, "only the part that failed");
  assert.deepEqual(journal.week("2026-12-21").days[0].projects.map((one) => one.name), ["/a", "/b"]);
});

test("Sunday night adds the page of the week, made from its days", async (t) => {
  const f = fixture(t, {
    picture: async () => ({ bytes: samplePng(300, 200), modifiedAt: at("2026-12-22", "11:20") }),
  });
  work(f);
  const journal = f.open();
  await journal.tick();
  f.now = at("2026-12-27", "23:49");
  await journal.tick();
  assert.equal(journal.week("2026-12-21").week, undefined);
  f.now = at("2026-12-27", "23:51");
  await journal.tick();
  const { week } = journal.week("2026-12-21");
  assert.ok(week);
  assert.deepEqual(week.days, ["2026-12-22"]);
  assert.deepEqual(week.projects[0].did, goodWeek.projects[0].did);
  assert.equal(week.projects[0].numbers[0].evidence, "results/run2.json");
  assert.deepEqual(week.projects[0].figures.map((figure) => figure.kind), ["bars", "image"]);
  assert.deepEqual([week.projects[0].summary, week.projects[0].talked], [goodWeek.projects[0].summary, goodWeek.projects[0].talked]);
  assert.match(f.prompts.at(-1)!, /나눈 얘기: 학습률을 얼마로 할지\. 사용자: [^]*\n정한 것: 0\.001을 쓴다\n안 풀린 것: 큰 배치도/);
  assert.match(f.prompts.at(-1)!, /숫자 N1: 정확도 0\.87 → 0\.91 \(results\/run2\.json\)/);
  const week1 = readFileSync(join(journal.readable()!, "2026-12-21 12월 넷째 주", "주간 정리.html"), "utf8");
  assert.match(week1, /<h1>12월 넷째 주<\/h1>/);
  assert.match(week1, /학습률을 비교해 0\.001을 골랐다/);
  assert.equal(linksWork(journal.readable()!), 2 + 2 + 2, "list, week and day lead to each other");
  const asked = f.prompts.length;
  f.now = at("2026-12-28", "23:51");
  await journal.tick();
  assert.equal(f.prompts.length, asked);
});

test("the list has every day with a page or a record, and says which is which", async (t) => {
  const f = fixture(t);
  work(f);
  f.recorded = ["2026-12-23", "2026-12-22", "2026-12-20"];
  const journal = f.open();
  await journal.write("2026-12-22");
  // A day on which no AI worked has a record too, but nothing to show.
  f.deps.brief = (date) => (date === "2026-12-20" ? undefined : { line: "상품 검색 속도", worked: HOUR });
  assert.deepEqual(journal.index().weeks, [
    {
      monday: "2026-12-21",
      days: [
        { date: "2026-12-23", written: false, line: "상품 검색 속도", worked: HOUR },
        { date: "2026-12-22", written: true, line: headline, worked: 90 * MINUTE },
      ],
    },
  ]);
});

test("the readable pages of an older Harbor get the new look once, and only its own font goes", async (t) => {
  const f = fixture(t);
  work(f);
  const journal = f.open();
  await journal.tick();
  const folder = journal.readable()!,
    day = join(folder, "2026-12-21 12월 넷째 주", "2026-12-22 화요일.html"),
    font = join(folder, "글꼴"),
    state = join(f.directory, "journal", "state.json");
  const now = readFileSync(day, "utf8");
  const older = () => {
    writeFileSync(day, "an older look");
    mkdirSync(font, { recursive: true });
    writeFileSync(join(font, "MaruBuri-Bold.woff2"), "font");
    writeFileSync(join(font, "OFL.txt"), "license");
    const { look: _look, ...rest } = JSON.parse(readFileSync(state, "utf8"));
    writeFileSync(state, JSON.stringify(rest));
  };
  older();
  writeFileSync(join(folder, "내 메모.txt"), "mine");
  await f.open().tick();
  assert.equal(readFileSync(day, "utf8"), now);
  assert.equal(existsSync(font), false);
  assert.equal(readFileSync(join(folder, "내 메모.txt"), "utf8"), "mine");
  // What someone put beside the font stays.
  older();
  writeFileSync(join(font, "other.woff2"), "mine");
  await f.open().tick();
  assert.deepEqual(readdirSync(font), ["other.woff2"]);
  // Once: a page the user changed after that is left alone.
  writeFileSync(day, "changed by hand");
  await f.open().tick();
  assert.equal(readFileSync(day, "utf8"), "changed by hand");
  assert.equal(f.prompts.length, 1, "no AI is asked for it");
});

test("a readable page that is in use holds up neither the others nor the writing", async (t) => {
  const f = fixture(t);
  work(f);
  await f.open().tick();
  const folder = f.open().readable()!,
    list = join(folder, "일지 목록.html"),
    monday = join(folder, "2026-12-21 12월 넷째 주"),
    day = join(monday, "2026-12-22 화요일.html"),
    state = join(f.directory, "journal", "state.json");
  const now = readFileSync(day, "utf8");
  const { look: _look, ...rest } = JSON.parse(readFileSync(state, "utf8"));
  writeFileSync(state, JSON.stringify(rest));
  writeFileSync(list, "an older look");
  // Nothing can take the place of a folder, as of a file that Word holds.
  rmSync(day);
  mkdirSync(day);
  f.now = at("2026-12-23", "23:55");
  work(f, "2026-12-23");
  const journal = f.open();
  await journal.tick();
  assert.equal(f.prompts.length, 2, "the next day is written all the same");
  assert.ok(existsSync(join(monday, "2026-12-23 수요일.html")));
  assert.match(readFileSync(list, "utf8"), /<html/);
  writeFileSync(list, "changed by hand");
  assert.deepEqual(readdirSync(monday).filter((name) => name.endsWith(".tmp")), []);
  rmdirSync(day);
  f.now += MINUTE;
  await journal.tick();
  assert.equal(existsSync(day), false, "not every minute");
  assert.equal(readFileSync(list, "utf8"), "changed by hand");
  assert.equal(JSON.parse(readFileSync(state, "utf8")).look, undefined, "after a restart it is tried again");
  f.now += 10 * MINUTE;
  await journal.tick();
  assert.equal(readFileSync(day, "utf8"), now);
  assert.equal(JSON.parse(readFileSync(state, "utf8")).look, JOURNAL_LOOK);
});

test("nothing is ever deleted, however old", async (t) => {
  const f = fixture(t);
  work(f);
  const journal = f.open();
  await journal.tick();
  f.now = at("2028-12-22", "23:55");
  const later = f.open();
  await later.tick();
  assert.equal(later.week("2026-12-21").days.length, 1);
  assert.equal(later.index().weeks.at(-1)!.monday, "2026-12-21");
});

test("switched off it owes no day, and a damaged page is left alone", async (t) => {
  const f = fixture(t);
  work(f);
  f.settings = { ...f.settings, journal: false };
  await f.open().tick();
  f.now = at("2026-12-23", "09:00");
  await f.open().tick();
  f.settings = { ...f.settings, journal: true };
  await f.open().tick();
  assert.equal(f.prompts.length, 0);
  writeFileSync(join(f.directory, "journal", "days", "2026-12-20.json"), "{");
  t.mock.method(console, "warn", () => {});
  f.recorded = [];
  assert.deepEqual(f.open().index().weeks, []);
  assert.equal(readFileSync(join(f.directory, "journal", "days", "2026-12-20.json"), "utf8"), "{");
});

test("what cannot be written is refused at once", async (t) => {
  const f = fixture(t);
  const journal = f.open();
  await assert.rejects(journal.write("2026-12-22"), /기록된 일이 없습니다/);
  await assert.rejects(journal.write("2026-12-24"), /날짜를 확인하세요/);
  await assert.rejects(journal.write("week:2026-12-22"), /날짜를 확인하세요/);
  await assert.rejects(journal.write("week:2026-12-21"), /아직 일지가 없습니다/);
  assert.deepEqual(journal.index().problems, []);
  work(f);
  let ready = (_answer: (text: string) => void) => {};
  const asked = new Promise<(text: string) => void>((resolve) => (ready = resolve));
  f.deps.ask = () => new Promise((resolve) => ready(resolve));
  const writing = journal.write("2026-12-22");
  assert.equal(journal.summary().writing, "2026-12-22");
  await assert.rejects(journal.write("2026-12-22"), /다른 일지를 쓰는 중/);
  (await asked)(JSON.stringify(goodDay));
  await writing;
  assert.equal(journal.summary().writing, undefined);
});

test("a conversation gives the part of its turns that lies in the time", () => {
  const items = [
    says("1", "user", "어제 일", at("2026-12-21", "22:00")),
    says("2", "assistant", "어제 답", at("2026-12-21", "22:10")),
    says("3", "user", "밤새 돌려줘", at("2026-12-21", "23:40")),
    { ...says("4", "assistant", "도는 중", at("2026-12-21", "23:45")), phase: "commentary" },
    says("5", "assistant", "끝났습니다", at("2026-12-22", "00:10")),
    says("6", "user", "다음 날", at("2026-12-22", "23:55")),
  ];
  const day = chatDay(items, at("2026-12-21", "23:50"), at("2026-12-22", "23:50"), "/work/demo");
  assert.deepEqual(
    day.turns.map(({ ask, answer }) => [ask, answer]),
    [["밤새 돌려줘", "끝났습니다"]],
  );
  // Without times only the newest turns are known to be new.
  const untimed = items.map(({ at: _at, ...item }) => item);
  assert.deepEqual(
    chatDay(untimed, 0, 1, "", 2).turns.map((turn) => turn.ask),
    ["밤새 돌려줘", "다음 날"],
  );
  assert.deepEqual(chatDay(untimed, 0, 1, "").turns, []);
});

test("a command of the project is what the user typed, not its tags", () => {
  const day = chatDay(
    [
      says("1", "user", "<command-message>check</command-message>\n<command-name>/check</command-name>\n<command-args>검색</command-args>", at("2026-12-22", "10:00")),
      says("2", "assistant", "검색을 확인했습니다", at("2026-12-22", "10:10")),
    ],
    at("2026-12-22", "00:00"),
    at("2026-12-22", "23:50"),
    "/work/demo",
  );
  assert.deepEqual(day.turns.map(({ ask, answer }) => [ask, answer]), [["/check 검색", "검색을 확인했습니다"]]);
});

test("what the user added while the AI worked belongs to that turn", () => {
  const added = (id: string, text: string, when: string, more: Partial<MessageItem> = {}): MessageItem => ({
    ...says(id, "user", text, at("2026-12-22", when)),
    midTurn: true,
    ...more,
  });
  const day = chatDay(
    [
      says("1", "user", "검색을 고쳐줘", at("2026-12-22", "10:00")),
      { ...says("2", "assistant", "찾는 중", at("2026-12-22", "10:01")), phase: "commentary" },
      added("3", "정렬도 같이", "10:02"),
      added("4", "다른 AI의 말", "10:03", { origin: "channel" }),
      says("5", "assistant", "검색과 정렬을 고쳤습니다", at("2026-12-22", "10:10")),
      // A notice began this turn, and nothing has come out yet.
      { ...says("6", "user", "작업이 끝났습니다", at("2026-12-22", "11:00")), origin: "notification" },
      added("7", "결과를 표로 보여줘", "11:01"),
    ],
    at("2026-12-22", "00:00"),
    at("2026-12-22", "23:50"),
    "/work/demo",
  );
  assert.deepEqual(
    day.turns.map(({ ask, more, answer }) => ({ ask, more, answer })),
    [
      { ask: "검색을 고쳐줘", more: ["정렬도 같이"], answer: "검색과 정렬을 고쳤습니다" },
      { ask: "", more: ["결과를 표로 보여줘"], answer: "" },
    ],
  );
});

test("a day Harbor recorded only partly is filled in from the conversation", async () => {
  const command = (text: string, when: string, status = "completed"): MessageItem =>
    ({ id: text, kind: "command", text, status, turnStatus: "completed", at: at("2026-12-22", when) }) as MessageItem;
  const items = [
    says("1", "user", "학습률을 비교해줘", at("2026-12-22", "10:00")),
    command("npm test", "10:20"),
    says("2", "assistant", "비교했습니다", at("2026-12-22", "10:30")),
    says("3", "user", "표로 정리해줘", at("2026-12-22", "22:00")),
    command("npm run lint", "22:05", "failed"),
    says("4", "assistant", "정리했습니다", at("2026-12-22", "22:10")),
  ];
  const evening = task({ ask: "표로 정리해줘", files: ["table.md"], checks: [{ text: "npm run lint", ok: false }], spans: [[at("2026-12-22", "22:00"), at("2026-12-22", "22:10"), "work"]] });
  const collect = (recorded: boolean) => {
    const asked: boolean[] = [];
    return collectDay(
      {
        tasks: () => [evening],
        recorded: () => recorded,
        conversations: async () => ({ found: [], missed: 0 }),
        read: async (_chat, _cursor, activity) => {
          asked.push(activity);
          return { items: activity ? items : items.filter((item) => item.kind !== "command"), nextCursor: null };
        },
        project: () => ({ id: "p1", name: "데모" }),
        hostName: () => "이 컴퓨터",
        goal: () => [],
        notes: () => [],
        picture: async () => undefined,
      },
      "2026-12-22",
      at("2026-12-22", "00:00"),
      at("2026-12-22", "23:50"),
      { before: () => [] },
      AbortSignal.timeout(5000),
    ).then((material) => ({ material, asked }));
  };
  const part = await collect(false);
  assert.deepEqual(part.asked, [true]);
  assert.deepEqual(part.material.projects[0].spans, [
    [at("2026-12-22", "10:00"), at("2026-12-22", "10:30")],
    [at("2026-12-22", "22:00"), at("2026-12-22", "22:10")],
  ]);
  assert.deepEqual(part.material.counts, { conversations: 1, files: 1, checks: 2, failed: 1 });
  assert.deepEqual(part.material.chats[0].record, ["통과한 검사: npm test", "실패한 검사: npm run lint", "바뀐 파일: table.md"]);
  // A whole record is not mixed with anything.
  const whole = await collect(true);
  assert.deepEqual(whole.asked, [false]);
  assert.deepEqual(whole.material.projects[0].spans, [[at("2026-12-22", "22:00"), at("2026-12-22", "22:10")]]);
  assert.deepEqual(whole.material.counts, { conversations: 1, files: 1, checks: 1, failed: 1 });
});

test("pictures are found by their path, and only real ones have a size", () => {
  assert.deepEqual(
    picturePaths([
      "곡선은 `plots/curve.png`와 C:\\work\\out\\loss curve.jpg, /home/me/a.jpeg에 있습니다.",
      "https://example.com/logo.png, ~/runs/b.gif, ./c.png:12, x.pngx, /a/harbor/attachments/1/s.png",
    ]),
    ["plots/curve.png", "curve.jpg", "/home/me/a.jpeg", "~/runs/b.gif", "./c.png"],
  );
  assert.deepEqual(pictureShape(samplePng(12, 7)), { type: "png", width: 12, height: 7 });
  assert.deepEqual(
    pictureShape(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc2, 0, 17, 8, 0, 90, 1, 44, 3, 0, 0])),
    { type: "jpg", width: 300, height: 90 },
  );
  assert.equal(pictureShape(Buffer.from("<html></html> not a picture")), undefined);
});

test("drawings hold any text safely and stay inside their frame", () => {
  const bars = drawBars(
    { title: "비교", unit: "%", items: [{ label: "아주 긴 이름의 실험 하나 <b>", value: -3 }, { label: "나", value: 91.5 }] },
    paperColors,
  );
  const svg = drawingSvg(bars, "#fff");
  assert.match(svg, /&lt;b&gt;/);
  assert.match(svg, />91\.5%</);
  assert.doesNotMatch(svg, /NaN|undefined/);
  const node = (id: string) => ({ id, label: `단계 ${id} 설명이 조금 긴 상자` });
  for (const flow of [
    { title: "고리", nodes: ["a", "b", "c"].map(node), edges: [{ from: "a", to: "b" }, { from: "b", to: "c" }, { from: "c", to: "a", label: "다시" }] },
    { title: "긴 줄", nodes: [..."abcdefgh"].map(node), edges: [..."abcdefg"].map((id, n) => ({ from: id, to: "bcdefgh"[n] })) },
    { title: "갈래", nodes: [..."abcde"].map(node), edges: [..."bcde"].map((id) => ({ from: "a", to: id })) },
  ]) {
    const drawing = drawFlow(flow, paperColors);
    assert.ok(drawing.width <= 760, `${flow.title}: ${drawing.width}`);
    for (const shape of drawing.shapes)
      if (shape.tag === "rect") {
        assert.ok(Number(shape.at.x) >= -1 && Number(shape.at.y) >= -1, flow.title);
        assert.ok(Number(shape.at.x) + Number(shape.at.width) <= drawing.width + 1, flow.title);
        assert.ok(Number(shape.at.y) + Number(shape.at.height) <= drawing.height + 1, flow.title);
      }
    assert.doesNotMatch(drawingSvg(drawing), /NaN|undefined/);
  }
  const time = drawTime([{ name: "데모", spans: [[at("2026-12-22", "09:10"), at("2026-12-22", "17:40")]] }], paperColors);
  assert.match(time.label, /데모 9:10~17:40/);
});

/** The files in a zip, read by its own directory. */
function unzip(bytes: Buffer) {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  const files = new Map<string, Buffer>();
  let place = bytes.readUInt32LE(end + 16);
  for (let n = bytes.readUInt16LE(end + 10); n > 0; n--) {
    const length = bytes.readUInt16LE(place + 28);
    const name = bytes.toString("utf8", place + 46, place + 46 + length);
    const start = bytes.readUInt32LE(place + 42);
    const from = start + 30 + bytes.readUInt16LE(start + 26) + bytes.readUInt16LE(start + 28);
    const body = bytes.subarray(from, from + bytes.readUInt32LE(place + 20));
    const data = bytes.readUInt16LE(place + 10) === 8 ? inflateRawSync(body) : body;
    assert.equal(crc32(data), bytes.readUInt32LE(place + 16), name);
    files.set(name, data);
    place += 46 + length;
  }
  return files;
}
test("a week leaves as text and as a Word document, whole or one project of it", async (t) => {
  const f = fixture(t, {
    picture: async () => ({ bytes: samplePng(300, 200), modifiedAt: at("2026-12-22", "11:20") }),
  });
  work(f);
  const journal = f.open();
  await journal.tick();
  f.now = at("2026-12-27", "23:51");
  await journal.tick();
  const view = journal.week("2026-12-21");
  const blocks = journalBlocks(view);
  const text = journalPlain(blocks);
  assert.match(text, /^2026년 12월 넷째 주\n12월 21일 ~ 27일/);
  assert.match(text, /- 정확도: 0\.87 → 0\.91 \(results\/run2\.json\)/);
  assert.match(text, /나눈 얘기:\n- 학습률을 얼마로 할지 \(모델 학습, Claude Code\)\n[^]*정한 것: 0\.001을 쓴다/);
  assert.match(text, /- \(안 됨\) 큰 배치 실험: 끝까지 돌지 못함\n {2}이유: 메모리가 모자람/);
  assert.doesNotMatch(journalHtml(blocks), /<svg|<img/, "copied text carries no pictures");
  const keys = blocks.flatMap((block) => (block.kind === "drawing" ? [block.key] : []));
  assert.equal(new Set(keys).size, keys.length);
  const drawings = Object.fromEntries(keys.map((key) => [key, samplePng(1440, 200)]));
  const { name, bytes } = journal.document("2026-12-21", {}, drawings);
  assert.equal(name, "2026-12-21 12월 넷째 주 일지.docx");
  const files = unzip(bytes);
  const xml = files.get("word/document.xml")!.toString("utf8");
  assert.match(xml, /학습률 비교 실험/);
  assert.equal((xml.match(/<w:drawing>/g) || []).length, keys.length + 2);
  assert.equal([...files.keys()].filter((file) => file.startsWith("word/media/")).length, keys.length + 2);
  assert.match(xml, /cx="5760000"/, "a wide drawing fits the page");
  assert.equal(
    journal.document("2026-12-21", { date: "2026-12-22", place: view.days[0].projects[0].name }, {}).name,
    "2026-12-22 일지 데모.docx",
  );
  assert.throws(() => journal.document("2026-12-21", { place: "nothing" }, {}), /저장할 일지가 없습니다/);
});

test("the night does one thing after another, the notes less often", async () => {
  const done: string[] = [];
  let now = 0,
    finish = () => {};
  const night = new NightWork(
    {
      tick: () => {
        done.push("journal");
        return new Promise<void>((resolve) => (finish = resolve));
      },
      stop: () => done.push("stop"),
    },
    { tick: async () => void done.push("notes"), stop: () => {} },
    () => now,
  );
  const first = night.run();
  await night.run();
  assert.deepEqual(done, ["journal"], "never two at a time");
  finish();
  await first;
  now = 5 * MINUTE;
  const second = night.run();
  finish();
  await second;
  now = HOUR;
  const third = night.run();
  finish();
  await third;
  assert.deepEqual(done, ["journal", "notes", "journal", "journal", "notes"]);
  night.stop();
  assert.equal(done.at(-1), "stop");
  assert.equal(READABLE, "Harbor 일지");
});
