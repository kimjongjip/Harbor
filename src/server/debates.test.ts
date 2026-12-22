import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { debaterRole } from "./debate-roles.js";
import {
  Debates,
  debatePrompt,
  debateUpdate,
  framingPrompt,
  type DebateRunInput,
} from "./debates.js";
import type { GpuProbe } from "./gpu-usage.js";
import {
  DEBATE_BRIEF_ORIGINAL,
  debateAddressees,
  debateBrief,
  debateDecision,
  debateDivergentRounds,
  debateIdeaStage,
  debatePosition,
  type Debate,
} from "../shared/debate.js";

type Call = DebateRunInput & {
  signal: AbortSignal;
  progress: (event: { activity?: string; warning?: string; command?: string }) => void;
};
function rig(
  answer: (call: Call, calls: Call[]) => string | Promise<string>,
  directory?: string,
  gpu?: ConstructorParameters<typeof Debates>[1]["gpu"],
) {
  const calls: Call[] = [];
  const concluded: string[] = [];
  const debates = new Debates(directory, {
    gpu,
    concluded: (_debate, text) => void concluded.push(text),
    resolve: async (_host, cwd) => (cwd === "~" ? "/home/fixture" : cwd),
    run: async (input, signal, progress) => {
      const call = { ...input, signal, progress };
      calls.push(call);
      return { text: await answer(call, calls), model: "fixture-model" };
    },
  });
  return { debates, calls, concluded };
}
async function settle(debates: Debates, id: string, statuses = ["done", "paused", "stopped"]) {
  for (let i = 0; i < 400; i++) {
    const d = debates.get(id);
    if (statuses.includes(d.status)) return d;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error("debate did not settle: " + debates.get(id).status);
}
const round = (prompt: string) =>
  /round (\d+)/i.exec(prompt.split("Your task:")[1] || "")?.[1];

test("answers and positions parse addressed questions and the closing line", () => {
  const people = [
    { id: "a", name: "Claude" },
    { id: "b", name: "Codex" },
    { id: "c", name: "제미니" },
  ];
  assert.deepEqual(
    debateAddressees("동의해요.\n@Codex: 근거가 뭐죠?\n**@제미니**: 비용은요?\n@Claude: 나에게", people, "a"),
    ["b", "c"],
  );
  assert.deepEqual(debatePosition("결론은 A입니다.\n[입장: 합의]"), {
    text: "결론은 A입니다.",
    position: "settled",
  });
  assert.equal(debatePosition("...\n[입장: 질문]  ").position, "question");
  assert.equal(debatePosition("...\n[position: disagree]").position, "open");
  assert.equal(debatePosition("[입장: 합의] 이후 문장").position, undefined);
});

test("a three-way debate answers independently, takes turns, follows questions and summarizes", async () => {
  const { debates, calls, concluded } = rig((call) => {
    const r = round(call.prompt);
    const who = call.agent.name;
    if (call.prompt.includes("you are the summarizer")) return "## 결론\nA안";
    if (r === "1") return `${who}의 첫 답변\n[입장: 이견]`;
    if (who === "Claude" && r === "2") return "Codex 의견에 반대합니다.\n@Gemini: 비용 근거가 있나요?\n[입장: 질문]";
    return `${who} ${r}라운드 답변\n[입장: 이견]`;
  });
  const created = await debates.create({
    hostId: "local",
    question: "탭 상태 표시를 점으로 할까요, 배지로 할까요?",
    settings: { maxRounds: 2 },
  });
  assert.equal(created.title, "탭 상태 표시를 점으로 할까요, 배지로 할까요?");
  assert.deepEqual(
    created.participants.map((p) => [p.provider, p.name]),
    [["claude", "Claude"], ["codex", "Codex"], ["antigravity", "Gemini"]],
  );
  const d = await settle(debates, created.id);
  assert.equal(d.status, "done");
  const opening = calls.filter((c) => round(c.prompt) === "1");
  assert.equal(opening.length, 3);
  for (const c of opening) {
    assert.match(c.prompt, /탭 상태 표시를/);
    assert.doesNotMatch(c.prompt, /의 첫 답변/, "opening answers stay independent");
    assert.equal(c.cwd, "/home/fixture");
    assert.equal(c.access, "full", "new debates give every permission");
  }
  const second = calls.filter((c) => round(c.prompt) === "2");
  // Claude asks Gemini in round 2, so Gemini speaks right after Claude.
  assert.deepEqual(second.map((c) => c.agent.name), ["Claude", "Gemini", "Codex"]);
  assert.match(second[0].prompt, /Codex의 첫 답변/);
  assert.match(second[1].prompt, /@Gemini: 비용 근거가 있나요/);
  const summary = d.messages.at(-1)!;
  assert.equal(summary.kind, "summary");
  assert.equal(summary.speaker, "Claude");
  // The project's shared notes get the conclusion once, not each answer.
  assert.deepEqual(concluded, ["## 결론\nA안"]);
  const asked = d.messages.find((m) => m.speaker === "Claude" && m.round === 2)!;
  assert.deepEqual(asked.to, [d.participants[2].id]);
  assert.equal(asked.position, "question");
  assert.doesNotMatch(asked.text, /입장/);
  const status = d.participantStatus[d.participants[0].id];
  assert.equal(status.turns, 3);
  assert.equal(status.state, "done");
  assert.equal(status.lastModel, "fixture-model");
  // Each debater's role card is its system prompt, and with every
  // permission it may change files and run commands.
  for (const c of opening) {
    assert.match(c.system!, /^# Role card: debater/);
    assert.ok(c.system!.includes(`You are "${c.agent.name}", a debater`));
    assert.match(c.system!, /You may read and change files under \/home\/fixture and run commands/);
    assert.match(c.system!, /The user runs the discussion/);
    assert.doesNotMatch(c.prompt, /Role card/);
  }
  // Read only: Gemini cannot open files, and its card says so.
  const reading = { ...d, settings: { ...d.settings, files: "read" as const } };
  assert.match(debaterRole(reading, d.participants[2]), /cannot open the project files/);
  assert.match(debaterRole(reading, d.participants[1]), /You may read files under \/home\/fixture to check/);
  assert.match(
    debaterRole({ ...d, settings: { ...d.settings, files: "none" } }, d.participants[0]),
    /Do not use tools, run commands or change files/,
  );
});

test("agreement ends a topic early, and step mode waits for the user between rounds", async () => {
  const { debates, calls } = rig((call) => {
    if (call.prompt.includes("you are the summarizer")) return "정리";
    return round(call.prompt) === "1" ? "첫 의견\n[입장: 이견]" : "동의합니다\n[입장: 합의]";
  });
  const early = await debates.create({
    hostId: "local",
    question: "질문",
    participants: [{ provider: "claude" }, { provider: "codex" }],
    settings: { maxRounds: 5, goal: "explore" },
  });
  const done = await settle(debates, early.id);
  assert.equal(done.status, "done");
  assert.equal(done.round, 2);
  assert.ok(done.messages.some((m) => m.kind === "notice" && /합의/.test(m.text)));
  calls.length = 0;
  const step = await debates.create({
    hostId: "local",
    question: "단계 질문",
    participants: [{ provider: "claude" }, { provider: "codex", name: "리뷰어" }],
    settings: { maxRounds: 3, progress: "step", goal: "explore" },
  });
  let d = await settle(debates, step.id);
  assert.equal(d.status, "paused");
  assert.equal(calls.length, 2);
  d = debates.post(step.id, "@리뷰어: 보안은 어떻게 보나요?");
  assert.equal(d.status, "running");
  d = await settle(debates, step.id);
  assert.equal(d.status, "paused");
  const reviewer = calls.filter((c) => c.agent.name === "리뷰어").at(-1)!;
  assert.match(reviewer.prompt, /보안은 어떻게 보나요/);
  assert.match(reviewer.prompt, /The user added a message in this round/);
  // Everyone agreed in round 2, so the next step is the summary.
  assert.equal(d.phase, "summary");
  d = debates.next(step.id);
  d = await settle(debates, step.id);
  assert.equal(d.status, "done");
  assert.equal(d.messages.at(-1)!.kind, "summary");
  // A finished topic can take one more round, and a new question opens topic 2.
  d = debates.next(step.id);
  d = await settle(debates, step.id);
  assert.equal(d.round, 3);
  assert.equal(d.status, "paused");
  assert.equal(d.phase, "summary");
  debates.next(step.id);
  d = await settle(debates, step.id, ["done"]);
  d = debates.post(step.id, "새 주제");
  assert.equal(d.topic, 2);
  assert.equal(d.round, 1);
});

test("stopping aborts the running answers and resuming asks only who has not answered", async () => {
  let release!: () => void;
  const hold = new Promise<void>((r) => (release = r));
  const { debates, calls } = rig(async (call) => {
    if (call.agent.name === "Codex" && calls.filter((c) => c.agent.name === "Codex").length === 1) {
      await new Promise((_r, reject) =>
        call.signal.addEventListener("abort", () => reject(new Error("aborted"))),
      );
    }
    if (call.agent.name === "Claude") await hold;
    return "답\n[입장: 이견]";
  });
  const created = await debates.create({
    hostId: "local",
    question: "멈춤 시험",
    participants: [{ provider: "claude" }, { provider: "codex" }],
  });
  release();
  for (let i = 0; i < 200 && !debates.get(created.id).messages.some((m) => m.speaker === "Claude"); i++)
    await new Promise((r) => setTimeout(r, 5));
  let d = debates.stop(created.id);
  assert.equal(d.status, "stopped");
  assert.ok(calls[1].signal.aborted || calls.find((c) => c.agent.name === "Codex")!.signal.aborted);
  assert.equal(d.participantStatus[d.participants[1].id].state, "idle");
  const before = calls.length;
  d = debates.next(created.id);
  for (let i = 0; i < 200 && calls.length === before; i++)
    await new Promise((r) => setTimeout(r, 5));
  assert.equal(calls[before].agent.name, "Codex", "Claude already answered round 1");
  await settle(debates, created.id, ["done"]);
});

test("one participant failing does not stop the others, and edits are validated", async () => {
  const { debates } = rig((call) => {
    if (call.agent.provider === "antigravity") throw new Error("Gemini 로그인이 필요합니다.");
    return call.prompt.includes("you are the summarizer") ? "정리" : "답\n[입장: 이견]";
  });
  const created = await debates.create({ hostId: "local", question: "실패 시험", settings: { maxRounds: 1 } });
  const d = await settle(debates, created.id);
  const failed = d.messages.find((m) => m.failed)!;
  assert.equal(failed.speaker, "Gemini");
  assert.match(failed.text, /로그인/);
  assert.equal(d.participantStatus[d.participants[2].id].state, "failed");
  assert.equal(d.messages.filter((m) => m.kind === "answer" && !m.failed).length, 2);
  await assert.rejects(
    debates.update(d.id, { participants: [{ provider: "claude", name: "A" }, { provider: "codex", name: "a" }] }),
    /겹칩니다/,
  );
  await assert.rejects(
    debates.update(d.id, { participants: [{ provider: "antigravity", effort: "max" }] }),
    /쓸 수 없는 effort/,
  );
  // Codex models publish their own levels (max, ultra); anything else must look like one.
  const codexMax = await debates.update(d.id, { participants: [{ provider: "codex", effort: "ultra" }] });
  assert.equal(codexMax.participants[0].effort, "ultra");
  await assert.rejects(
    debates.update(d.id, { participants: [{ provider: "codex", effort: "high; rm" }] }),
    /쓸 수 없는 effort/,
  );
  const updated = await debates.update(d.id, {
    participants: [
      ...d.participants.map(({ id, provider, name }) => ({ id, provider, name })),
      { provider: "codex", model: "gpt-fixture", effort: "high", stance: "반대 입장에서 허점을 찾기" },
    ],
    settings: { order: "parallel", files: "none" },
  });
  const added = updated.participants.at(-1)!;
  assert.equal(added.name, "Codex2");
  assert.equal(added.effort, "high");
  assert.equal(updated.participantStatus[added.id].turns, 0);
  const prompt = debatePrompt(updated as Debate, added, { topic: 1, round: 2, phase: "answer" });
  const card = debaterRole(updated as Debate, added);
  assert.match(card, /Your assigned role: 반대 입장에서 허점을 찾기/);
  assert.match(card, /Do not use tools/);
  assert.match(prompt, /Codex2: Codex CLI \(gpt-fixture · high\)/);
});

test("a turn has no time limit, shows what the CLI reports, and can be skipped alone", async () => {
  let reading!: () => void;
  const started = new Promise<void>((r) => (reading = r));
  const { debates, calls } = rig(async (call) => {
    if (call.prompt.includes("you are the summarizer")) return "정리";
    if (call.agent.name === "Claude") {
      call.progress({ activity: "파일 읽는 중 · notes.md" });
      call.progress({ warning: "API 재시도 중 (1/10) · 529" });
      reading();
      // A long high effort answer: only the CLI or the user ends it.
      await new Promise((_r, reject) =>
        call.signal.addEventListener("abort", () => reject(new Error("요청이 취소되었습니다."))),
      );
    }
    return "답\n[입장: 이견]";
  });
  const created = await debates.create({
    hostId: "local",
    question: "긴 차례 시험",
    participants: [{ provider: "claude" }, { provider: "codex" }],
    settings: { maxRounds: 1 },
  });
  await started;
  let d = debates.get(created.id);
  const [claude, codex] = d.participants;
  const live = d.participantStatus[claude.id];
  assert.equal(live.state, "working");
  assert.equal(live.activity, "파일 읽는 중 · notes.md");
  assert.equal(live.warning, "API 재시도 중 (1/10) · 529");
  assert.ok(live.activityAt! >= live.startedAt!);
  for (let i = 0; i < 200 && d.participantStatus[codex.id].state !== "done"; i++)
    await new Promise((r) => setTimeout(r, 5));
  assert.equal(d.status, "running", "the other answer does not end the round");
  assert.throws(() => debates.skip(created.id, codex.id), /답하고 있는 참여자가 아닙니다/);
  debates.skip(created.id, claude.id);
  d = await settle(debates, created.id, ["done"]);
  const skipped = d.messages.find((m) => m.kind === "notice" && m.participantId === claude.id)!;
  assert.equal(skipped.text, "Claude의 이번 차례를 건너뛰었습니다.");
  assert.ok(!d.messages.some((m) => m.failed));
  const after = d.participantStatus[claude.id];
  assert.equal(after.activity, undefined);
  assert.equal(after.warning, undefined);
  assert.ok(d.messages.some((m) => m.kind === "summary"));
  assert.equal(calls.filter((c) => c.agent.name === "Claude").length, 2, "Claude still summarizes");
});

test("debates survive a restart, and one that was running comes back stopped", async () => {
  const directory = await mkdtemp(join(tmpdir(), "harbor-debates-"));
  const first = rig(() => "답\n[입장: 합의]", directory);
  const created = await first.debates.create({ hostId: "local", title: "보관 시험", participants: [{ provider: "claude" }] });
  const file = join(directory, "debates.json");
  const saved = JSON.parse(await readFile(file, "utf8"));
  assert.equal(saved.debates[0].title, "보관 시험");
  saved.debates[0].status = "running";
  saved.debates[0].topic = 1;
  saved.debates[0].round = 1;
  saved.debates[0].phase = "answer";
  saved.debates[0].participantStatus[created.participants[0].id].state = "working";
  await writeFile(file, JSON.stringify(saved));
  const second = rig(() => "답\n[입장: 합의]", directory);
  const d = second.debates.get(created.id);
  assert.equal(d.status, "stopped");
  assert.equal(d.participantStatus[created.participants[0].id].state, "idle");
  assert.match(d.messages.at(-1)!.text, /다시 시작되어/);
  assert.equal(second.debates.list()[0].title, "보관 시험");
  await writeFile(file, "{broken");
  const third = rig(() => "", directory);
  assert.equal(third.debates.list().length, 0);
});

test("a scribe records each round in the background while the next round runs", async () => {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let failNext = false;
  const { debates, calls } = rig(async (call) => {
    if (call.agent.name === "서기") {
      const index = calls.filter((c) => c.agent.name === "서기").length;
      if (index === 1) await held;
      if (failNext) {
        failNext = false;
        throw new Error("CLI가 오류로 끝났습니다(종료 코드 1): quota");
      }
      return "작업 내용\n1~2라운드를 기록했습니다.";
    }
    if (call.prompt.includes("you are the summarizer")) return "## 결론\n정리";
    return `${call.agent.name} ${round(call.prompt)}라운드\n[입장: 이견]`;
  });
  const created = await debates.create({
    hostId: "local",
    title: "기록 시험",
    participants: [{ provider: "claude" }, { provider: "codex" }],
    settings: { maxRounds: 2 },
  });
  // Bad record paths are refused before they reach the store.
  const { debateUpdate } = await import("./debates.js");
  for (const file of ["../out.md", "/etc/x.md", "C:/x.md", "notes.txt", "a//b.md"])
    assert.equal(debateUpdate.safeParse({ scribe: { provider: "codex", file } }).success, false, file);
  await debates.update(created.id, { scribe: { provider: "codex", model: "gpt-scribe", effort: "low" } });
  assert.deepEqual(debates.get(created.id).scribeStatus, { state: "idle", recorded: 0, runs: 0, workedMs: 0 });
  debates.post(created.id, "기록할 질문");
  // Round 2 runs while the first record update is still held.
  for (let i = 0; i < 400 && !calls.some((c) => round(c.prompt) === "2"); i++)
    await new Promise((r) => setTimeout(r, 5));
  const scribeCalls = () => calls.filter((c) => c.agent.name === "서기");
  assert.equal(scribeCalls().length, 1);
  assert.equal(debates.get(created.id).scribeStatus!.state, "working");
  const first = scribeCalls()[0];
  assert.equal(first.access, "edit");
  assert.deepEqual([first.agent.provider, first.agent.model, first.agent.effort], ["codex", "gpt-scribe", "low"]);
  const file = debates.get(created.id).scribe!.file!;
  assert.match(file, /^debates\/\d{4}-\d{2}-\d{2}-기록-시험\.md$/);
  assert.match(first.prompt, new RegExp("Record file: /home/fixture/" + file.replace(/[.]/g, "\.")));
  assert.match(first.prompt, /This is the first update/);
  assert.match(first.prompt, /Claude 1라운드/);
  release();
  const d = await settle(debates, created.id);
  for (let i = 0; i < 400 && (d.scribeStatus!.state === "working" || scribeCalls().length < 2); i++)
    await new Promise((r) => setTimeout(r, 5));
  // The rounds that ended while it worked were recorded in one more update.
  assert.equal(scribeCalls().length, 2);
  const second = scribeCalls()[1];
  assert.match(second.prompt, /Earlier messages are already in the record file/);
  assert.doesNotMatch(second.prompt, /Claude 1라운드/);
  assert.match(second.prompt, /Claude 2라운드/);
  assert.match(second.prompt, /정리/);
  assert.equal(d.scribeStatus!.state, "done");
  assert.equal(d.scribeStatus!.recorded, d.messages.length);
  assert.equal(d.scribeStatus!.runs, 2);
  assert.equal(d.scribeStatus!.note, "1~2라운드를 기록했습니다.");
  assert.ok(!d.messages.some((m) => m.speaker === "서기"), "a good update adds nothing to the discussion");
  assert.throws(() => debates.record(created.id), /새 내용이 없습니다/);

  // A failed update is a notice; the debate is unaffected and the next one catches up.
  failNext = true;
  debates.post(created.id, "두 번째 질문");
  await settle(debates, created.id);
  for (let i = 0; i < 400 && debates.get(created.id).scribeStatus!.state === "working"; i++)
    await new Promise((r) => setTimeout(r, 5));
  const after = debates.get(created.id);
  assert.equal(after.status, "done");
  const notice = after.messages.find((m) => m.speaker === "서기");
  assert.match(notice?.text || "", /서기가 기록하지 못했습니다: .*quota/);
  // The rounds after the failure were recorded again.
  for (let i = 0; i < 400 && after.scribeStatus!.state !== "done"; i++)
    await new Promise((r) => setTimeout(r, 5));
  assert.equal(after.scribeStatus!.recorded, after.messages.length);
  // The update after the failed one still starts from the new question.
  assert.match(scribeCalls()[2].prompt, /두 번째 질문/);
  assert.match(scribeCalls()[3].prompt, /두 번째 질문/);

  // The scribe's running update can be stopped, and the scribe removed.
  const { debates: other, calls: otherCalls } = rig((call) =>
    call.agent.name === "서기"
      ? new Promise<string>((_, reject) =>
          call.signal.addEventListener("abort", () => reject(new Error("aborted"))),
        )
      : "답\n[입장: 합의]",
  );
  const quiet = await other.create({ hostId: "local", participants: [{ provider: "claude" }], question: "q" });
  await settle(other, quiet.id);
  await other.update(quiet.id, { scribe: { provider: "claude", file: "notes/record.md" } });
  other.record(quiet.id);
  assert.equal(other.get(quiet.id).scribeStatus!.state, "working");
  assert.match(otherCalls.at(-1)!.prompt, /Record file: \/home\/fixture\/notes\/record\.md/);
  other.skipScribe(quiet.id);
  for (let i = 0; i < 100 && other.get(quiet.id).scribeStatus!.state === "working"; i++)
    await new Promise((r) => setTimeout(r, 5));
  assert.equal(other.get(quiet.id).scribeStatus!.state, "idle");
  assert.ok(!other.get(quiet.id).messages.some((m) => m.speaker === "서기"), "a stopped update is not a failure");
  assert.throws(() => other.skipScribe(quiet.id), /기록하고 있지 않습니다/);
  await other.update(quiet.id, { scribe: null });
  assert.equal(other.get(quiet.id).scribe, undefined);
  assert.equal(other.get(quiet.id).scribeStatus, undefined);
});

test("after a restart a running debate picks up the same CLI jobs instead of stopping", async () => {
  const directory = await mkdtemp(join(tmpdir(), "harbor-debates-"));
  // The first Harbor starts both answers and the scribe, then goes away.
  const first = rig(() => new Promise<string>(() => {}), directory);
  const created = await first.debates.create({
    hostId: "local",
    participants: [{ provider: "claude" }, { provider: "codex" }],
    settings: { maxRounds: 1 },
  });
  await first.debates.update(created.id, { scribe: { provider: "claude" } });
  first.debates.post(created.id, "재시작 시험");
  for (let i = 0; i < 200 && first.calls.length < 2; i++) await new Promise((r) => setTimeout(r, 5));
  const jobs = new Map(first.calls.map((c) => [c.agent.name, c.job]));
  assert.equal(jobs.size, 2);
  for (const job of jobs.values()) assert.match(job, /^[0-9a-f-]{36}$/);
  const saved = JSON.parse(await readFile(join(directory, "debates.json"), "utf8")).debates[0];
  const claude = created.participants[0].id;
  assert.equal(saved.participantStatus[claude].job, jobs.get("Claude"));
  const startedAt = saved.participantStatus[claude].startedAt;
  // The scribe was mid-update too.
  saved.scribeStatus = { ...saved.scribeStatus, state: "working", job: "11111111-2222-3333-4444-555555555555", startedAt };
  await writeFile(join(directory, "debates.json"), JSON.stringify({ version: 1, debates: [saved] }));

  const second = rig((call) =>
    call.agent.name === "서기"
      ? "기록함"
      : call.prompt.includes("you are the summarizer")
        ? "## 결론\n정리"
        : `${call.agent.name}의 답\n[입장: 합의]`,
    directory,
  );
  const resumed = second.debates.get(created.id);
  assert.equal(resumed.status, "running");
  assert.match(resumed.messages.at(-1)!.text, /실행 중이던 CLI의 답을 이어서 받습니다/);
  const d = await settle(second.debates, created.id);
  assert.equal(d.status, "done");
  const answers = second.calls.filter((c) => round(c.prompt) === "1");
  assert.deepEqual(
    answers.map((c) => [c.agent.name, c.job]).sort(),
    [...jobs.entries()].sort(),
    "the same jobs are followed again",
  );
  assert.ok(second.calls.some((c) => c.agent.name === "서기" && c.job === "11111111-2222-3333-4444-555555555555"));
  assert.ok(d.messages.some((m) => m.kind === "answer" && m.text === "Claude의 답"));
  const status = d.participantStatus[claude];
  assert.equal(status.job, undefined);
  assert.ok(status.workedMs >= Date.now() - startedAt - 5000, "the time counts from the original start");
  // A new turn gets a new job.
  assert.ok(second.calls.filter((c) => c.prompt.includes("you are the summarizer")).every((c) => ![...jobs.values()].includes(c.job)));
});

test("a hole-finding critic sits out the opening and speaks first in round 2 on the opening answers", async () => {
  const { debates, calls } = rig((call) => {
    if (call.prompt.includes("you are the summarizer")) return "정리";
    return `${call.agent.name} ${round(call.prompt)}라운드\n[입장: 이견]`;
  });
  const created = await debates.create({
    hostId: "local",
    participants: [
      { provider: "claude", name: "Claude" },
      { provider: "codex", name: "Codex" },
      { provider: "claude", name: "Critic", stance: "반대 입장에서 허점을 찾기" },
    ],
    question: "캐시를 어떻게 나눌까?",
    settings: { maxRounds: 2, order: "turns" },
  });
  const d = await settle(debates, created.id);
  const answers = d.messages.filter((m) => m.kind === "answer");
  assert.deepEqual(
    answers.filter((m) => m.round === 1).map((m) => m.speaker).sort(),
    ["Claude", "Codex"],
    "the critic does not answer the opening",
  );
  assert.deepEqual(
    answers.filter((m) => m.round === 2).map((m) => m.speaker).sort(),
    ["Claude", "Codex", "Critic"],
  );
  const critic = calls.find((c) => c.agent.name === "Critic")!;
  assert.equal(round(critic.prompt), "2");
  assert.match(critic.prompt, /You sat out the opening round on purpose/);
  assert.match(critic.prompt, /in your role \(반대 입장에서 허점을 찾기\)/);
  // It reads both opening answers.
  assert.match(critic.prompt, /Claude 1라운드/);
  assert.match(critic.prompt, /Codex 1라운드/);
  assert.match(critic.prompt, /Critic: Claude Code · role: 반대 입장에서 허점을 찾기 · joins from round 2/);
  // Others see why it was quiet; its second turn is an ordinary one.
  const opener = calls.find((c) => c.agent.name === "Claude")!;
  assert.match(opener.prompt, /joins from round 2/);
  assert.doesNotMatch(opener.prompt, /You sat out the opening/);

  // Turned off by hand, the same role opens with everyone.
  const both = await debates.create({
    hostId: "local",
    participants: [
      { provider: "claude", name: "Claude" },
      { provider: "claude", name: "Critic", stance: "반대 입장에서 허점을 찾기", afterOpening: false },
    ],
    question: "둘 다 처음부터",
    settings: { maxRounds: 1 },
  });
  const plain = await settle(debates, both.id);
  assert.equal(plain.participants[1].afterOpening, false);
  assert.deepEqual(
    plain.messages.filter((m) => m.kind === "answer").map((m) => m.speaker).sort(),
    ["Claude", "Critic"],
  );
  // With a single round, or when everyone waits, nobody is left out.
  const single = await debates.create({
    hostId: "local",
    participants: [
      { provider: "claude", name: "Claude" },
      { provider: "codex", name: "Critic", stance: "반대 입장에서 허점을 찾기" },
    ],
    question: "한 라운드",
    settings: { maxRounds: 1 },
  });
  const one = await settle(debates, single.id);
  assert.equal(one.messages.filter((m) => m.kind === "answer").length, 2);
});

test("questions go only to who can answer: none in the opening, and in the last round only who speaks later", async () => {
  const { debates, calls } = rig((call) => {
    const r = round(call.prompt);
    const who = call.agent.name;
    if (call.prompt.includes("you are the summarizer")) return "정리";
    // Everyone tries to ask in every round, as a CLI sometimes does.
    const target = who === "Claude" ? "Codex" : "Claude";
    return `${who} ${r}라운드\n@${target}: 근거가 있나요?\n[입장: 질문]`;
  });
  const created = await debates.create({
    hostId: "local",
    participants: [
      { provider: "claude", name: "Claude" },
      { provider: "codex", name: "Codex" },
      { provider: "claude", name: "Third" },
    ],
    question: "질문 규칙",
    settings: { maxRounds: 3, order: "turns", goal: "decide" },
  });
  const d = await settle(debates, created.id);
  const answers = (r: number) => d.messages.filter((m) => m.kind === "answer" && m.round === r);
  const name = (id: string) => d.participants.find((p) => p.id === id)!.name;

  // Opening: no routing and no position, and the prompt says not to ask.
  for (const m of answers(1)) {
    assert.equal(m.to, undefined);
    assert.equal(m.position, undefined);
    assert.match(m.text, /@/, "the text itself stays as written");
  }
  const opening = calls.filter((c) => round(c.prompt) === "1");
  for (const c of opening) {
    assert.match(c.prompt, /This is the opening round/);
    assert.doesNotMatch(c.prompt, /To ask one participant something/);
    assert.doesNotMatch(c.prompt, /\[입장: 합의\]/);
  }
  // A middle round routes questions as before.
  assert.ok(answers(2).every((m) => m.to?.length === 1 && m.position === "question"));
  // Round 3 is the last. Codex was asked first in round 2, so it opens it
  // and may ask Claude and Third, who still speak after it.
  const last = calls.filter((c) => round(c.prompt) === "3");
  assert.deepEqual(last.map((c) => c.agent.name), ["Codex", "Claude", "Third"]);
  assert.match(last[0].prompt, /Only Claude, Third still speak after you in this round/);
  assert.match(last[0].prompt, /\[입장: 질문\]/);
  const final = answers(3);
  const codex = final.find((m) => m.speaker === "Codex")!;
  assert.deepEqual(codex.to?.map(name), ["Claude"]);
  assert.equal(codex.position, "question");
  // Claude then asks Codex, who already spoke: not routed, and not "waiting".
  const claude = final.find((m) => m.speaker === "Claude")!;
  assert.equal(claude.to, undefined);
  assert.equal(claude.position, "open");
  // Later rounds take criticism in or answer it once, and move forward.
  const middleCall = calls.find((c) => round(c.prompt) === "2")!;
  const middle = middleCall.prompt;
  const card = middleCall.system!;
  assert.match(card, /When someone criticizes your proposal, first say whether the point holds/);
  assert.match(card, /accept it plainly and revise your proposal/);
  assert.match(card, /rebut it once with concrete evidence/);
  assert.match(card, /Each criticism you make comes with what you would do instead/);
  assert.match(card, /name it as an open disagreement in one sentence and move on/);
  // Peer pressure alone does not change a debater's mind.
  assert.match(card, /never because the others agree or because you are outnumbered/);
  // The card stays the same across rounds; the turn message carries the round.
  assert.equal(calls.find((c) => round(c.prompt) === "1" && c.agent.name === middleCall.agent.name)!.system, card);
  assert.match(middle, /Just before the position line, give your current proposal in one line that starts with "현재 제안:"/);
  assert.match(opening[0].prompt, /End your answer with your current proposal in one line that starts with "현재 제안:"/);
  assert.doesNotMatch(opening[0].prompt, /criticizes your proposal/);
  const summary = calls.find((c) => c.prompt.includes("you are the summarizer"))!.prompt;
  assert.match(summary, /latest proposal \(their last "현재 제안" line\)/);
  // A critic says how to fix what it finds and lets go of what was fixed.
  const critic = debaterRole(
    { ...d, participants: d.participants.map((p, i) => (i ? p : { ...p, stance: "반대 입장에서 허점을 찾기" })) } as Debate,
    { ...d.participants[0], stance: "반대 입장에서 허점을 찾기" },
  );
  assert.match(critic, /the strongest objection to each, with how it could be fixed or the cheapest check/);
  assert.match(critic, /From round 2 you speak first in every round/);
  assert.match(critic, /Say so when a weakness you raised has been addressed/);
  // The last speaker is told nobody can answer a new question.
  const lastCall = last.at(-1)!;
  assert.match(lastCall.prompt, /nobody can answer a new question now, so do not ask any/);
  assert.doesNotMatch(lastCall.prompt, /\[입장: 질문\]/);
});

test("a moderator opens the topic, sums up each round, gives tasks, calls the end and writes the summary", async () => {
  const { debates, calls } = rig((call) => {
    if (call.agent.name === "사회자") {
      if (call.prompt.includes("Your task: open the discussion")) return "질문: 캐시를 어떻게 나눌까\n쟁점: 1) 무효화 2) 비용";
      if (call.prompt.includes("round 1 of 3 has ended"))
        return "현재 입장: Claude는 A, Codex는 B\n쟁점: 비용 근거가 없음\n다음 라운드:\n- @Codex: 비용 근거를 대 주세요\n[진행: 계속]";
      if (call.prompt.includes("round 2 of 3 has ended"))
        return "현재 입장: 둘 다 A\n@Claude: 더 볼 것\n[진행: 정리]";
      if (call.prompt.includes("the discussion is over")) return "## 결론\nA안";
      return "?";
    }
    if (call.prompt.includes("you are the summarizer")) return "참여자 정리";
    const r = round(call.prompt);
    return r === "1"
      ? `${call.agent.name} 1라운드\n현재 제안: ${call.agent.name}안`
      : `${call.agent.name} ${r}라운드\n현재 제안: A안\n[입장: 이견]`;
  });
  const created = await debates.create({
    hostId: "local",
    participants: [
      { provider: "claude", name: "Claude" },
      { provider: "codex", name: "Codex" },
    ],
    moderator: { provider: "codex", effort: "low" },
    question: "캐시를 어떻게 나눌까?",
    settings: { maxRounds: 3, order: "turns", goal: "decide" },
  });
  const d = await settle(debates, created.id);
  assert.equal(d.status, "done");
  const moderatorCalls = calls.filter((c) => c.agent.name === "사회자");
  // Opening, a note after rounds 1 and 2, then the summary. The note after
  // round 2 wraps up, so round 3 never runs, although nobody said 합의.
  assert.equal(moderatorCalls.length, 4);
  assert.equal(calls[0].agent.name, "사회자", "the moderator speaks before round 1");
  assert.ok(!calls.some((c) => round(c.prompt) === "3"));
  for (const c of moderatorCalls) {
    assert.match(c.system!, /^# Role card: moderator/);
    assert.match(c.system!, /never by who made them, which model they come from or how many hold them/);
    assert.equal(c.access, "read", "the moderator reads to check, never changes files");
    assert.equal(c.agent.provider, "codex");
    assert.equal(c.agent.effort, "low");
  }
  const notes = d.messages.filter((m) => m.kind === "moderator");
  assert.deepEqual(notes.map((m) => [m.round, m.decision, m.to?.length || 0]), [
    [0, undefined, 0],
    [1, "continue", 1],
    [2, "conclude", 0],
  ]);
  assert.deepEqual(notes[1].to, [d.participants[1].id], "the task goes to Codex");
  assert.doesNotMatch(notes[1].text, /진행/, "the call line is kept apart from the note");
  assert.equal(notes[0].speaker, "사회자");
  // The opening frames round 1 for every debater, who knows who chairs.
  const opening = calls.filter((c) => c.agent.name !== "사회자" && round(c.prompt) === "1");
  assert.equal(opening.length, 2);
  for (const c of opening) {
    assert.match(c.prompt, /쟁점: 1\) 무효화 2\) 비용/);
    assert.match(c.prompt, /keeping in mind the issues the moderator listed/);
    assert.match(c.prompt, /Moderator: 사회자 · Codex CLI \(low\)/);
    assert.match(c.system!, /A moderator \(사회자\) runs the discussion/);
  }
  // Codex got the task, so it speaks first in round 2 and is told to do it.
  const second = calls.filter((c) => c.agent.name !== "사회자" && round(c.prompt) === "2");
  assert.deepEqual(second.map((c) => c.agent.name), ["Codex", "Claude"]);
  assert.match(second[0].prompt, /First do the task the moderator gave you \(@Codex\)/);
  assert.doesNotMatch(second[1].prompt, /First do the task the moderator gave you/);
  assert.match(second[0].prompt, /and the moderator's note above/);
  // The moderator reads everyone's position and writes the summary.
  assert.match(moderatorCalls[2].prompt, /"position":"이견"/);
  assert.match(moderatorCalls[2].prompt, /Round 3 is the last round before the summary/);
  assert.match(moderatorCalls[3].prompt, /not on how many hold a view or which model said it/);
  const summary = d.messages.find((m) => m.kind === "summary")!;
  assert.equal(summary.speaker, "사회자");
  assert.equal(summary.text, "## 결론\nA안");
  assert.ok(!calls.some((c) => c.prompt.includes("you are the summarizer")));
  assert.equal(d.participantStatus[d.moderator!.id].turns, 4);
  assert.equal(d.participantStatus[d.moderator!.id].state, "done");
});

test("without the moderator's call the positions decide, and a summarizer steps in when it fails", async () => {
  const { debates, calls } = rig((call) => {
    if (call.agent.name === "사회자") throw new Error("moderator offline");
    if (call.prompt.includes("you are the summarizer")) return "참여자 정리";
    return round(call.prompt) === "1" ? "첫 의견" : "동의\n[입장: 합의]";
  });
  const created = await debates.create({
    hostId: "local",
    participants: [
      { provider: "claude", name: "Claude" },
      { provider: "codex", name: "Codex" },
    ],
    moderator: { provider: "claude" },
    question: "어느 쪽?",
    settings: { maxRounds: 3, goal: "explore" },
  });
  const d = await settle(debates, created.id);
  assert.equal(d.status, "done");
  // Round 2 ends in agreement, so the debate wraps up without round 3.
  assert.ok(!calls.some((c) => round(c.prompt) === "3"));
  const notices = d.messages.filter((m) => m.kind === "notice").map((m) => m.text);
  assert.ok(notices.some((t) => /사회자의 시작 발언을 받지 못했습니다: moderator offline/.test(t)));
  assert.ok(notices.includes("사회자 대신 Claude가 정리합니다."));
  const summary = d.messages.find((m) => m.kind === "summary")!;
  assert.equal(summary.speaker, "Claude");

  // The moderator can be added, changed and removed; its name is reserved.
  const plain = await debates.create({ hostId: "local", participants: [{ provider: "claude" }] });
  assert.equal(plain.moderator, undefined);
  const added = await debates.update(plain.id, { moderator: { provider: "codex", model: "gpt-fixture" } });
  const id = added.moderator!.id;
  assert.equal(added.participantStatus[id].turns, 0);
  const changed = await debates.update(plain.id, { moderator: { provider: "claude" } });
  assert.equal(changed.moderator!.id, id, "an edit keeps the moderator's id");
  assert.equal(changed.moderator!.model, undefined);
  const removed = await debates.update(plain.id, { moderator: null });
  assert.equal(removed.moderator, undefined);
  assert.equal(removed.participantStatus[id], undefined);
  assert.throws(
    () => debateUpdate.parse({ participants: [{ provider: "claude", name: "사회자" }] }),
    /역할 이름이라 참여자 이름으로 쓸 수 없습니다/,
  );
});

test("the moderator's closing line is split from its note", () => {
  assert.deepEqual(debateDecision("정리\n@Codex: 근거\n[진행: 계속]"), {
    text: "정리\n@Codex: 근거",
    decision: "continue",
  });
  assert.deepEqual(debateDecision("끝\n[ 진행 ： 정리 ]  \n"), { text: "끝", decision: "conclude" });
  assert.equal(debateDecision("[next: conclude]").decision, "conclude");
  // Only the last line counts.
  assert.deepEqual(debateDecision("[진행: 계속] 이라고 쓰면 안 됩니다"), {
    text: "[진행: 계속] 이라고 쓰면 안 됩니다",
  });
});

test("the user's whole question reaches every turn, however long", async () => {
  // An 8,900-character research request once lost its answer format and
  // its list of rejected ideas past 6,000 characters.
  const question = "# 요청\n" + "고정 조건과 숫자. ".repeat(900) + "\n## 7. 아이디어마다 적어 줄 것\n끝 표시 END-OF-QUESTION";
  assert.ok(question.length > 9000);
  const { debates, calls } = rig((call) =>
    call.agent.name === "사회자"
      ? call.prompt.includes("has ended")
        ? "정리\n[진행: 계속]"
        : "쟁점"
      : `${call.agent.name}\n현재 제안: 안\n[입장: 이견]`,
  );
  const created = await debates.create({
    hostId: "local",
    participants: [
      { provider: "claude", name: "Claude" },
      { provider: "codex", name: "Codex" },
    ],
    moderator: { provider: "claude" },
    question,
    settings: { maxRounds: 2 },
  });
  await settle(debates, created.id);
  assert.ok(calls.length >= 6);
  for (const c of calls) {
    assert.match(c.prompt, /END-OF-QUESTION/, `${c.agent.name} saw the end of the question`);
    // Once, on its own, not again inside the discussion JSON.
    assert.equal(c.prompt.split("END-OF-QUESTION").length, 2);
    assert.match(c.prompt, /The user's question for this discussion, in full/);
  }
});

test("a critic speaks first in every round from round 2, before those the moderator gives tasks", async () => {
  const { debates, calls } = rig((call) => {
    if (call.agent.name === "사회자") {
      if (call.prompt.includes("has ended"))
        return "보드\n@Codex: 근거를 대세요\n@Claude: 다시 계산하세요\n[진행: 계속]";
      if (call.prompt.includes("the discussion is over")) return "정리";
      return "쟁점\n@Claude: 알고리즘 쪽\n@Codex: 런타임 쪽";
    }
    const r = round(call.prompt);
    // The critic asks Claude something each round.
    if (call.agent.name === "Critic") return `Critic ${r}라운드 검토\n@Claude: 근거는?\n[입장: 질문]`;
    return `${call.agent.name} ${r}라운드\n현재 제안: ${call.agent.name}-1\n[입장: 이견]`;
  });
  const created = await debates.create({
    hostId: "local",
    participants: [
      { provider: "claude", name: "Claude" },
      { provider: "codex", name: "Codex" },
      { provider: "claude", name: "Critic", stance: "반대 입장에서 허점을 찾기" },
    ],
    moderator: { provider: "claude" },
    question: "아이디어를 내 줘",
    settings: { maxRounds: 3, order: "turns", goal: "explore" },
  });
  const d = await settle(debates, created.id);
  const order = (r: number) =>
    d.messages.filter((m) => m.kind === "answer" && m.round === r).map((m) => m.speaker);
  assert.deepEqual(order(1).sort(), ["Claude", "Codex"]);
  // The critic first; then whom it asked; then the moderator's order.
  assert.deepEqual(order(2), ["Critic", "Claude", "Codex"]);
  assert.deepEqual(order(3), ["Critic", "Claude", "Codex"]);
  const codex2 = calls.find((c) => c.agent.name === "Codex" && round(c.prompt) === "2")!;
  assert.match(codex2.prompt, /Critic reviewed the ideas first in this round; deal with its points on yours/);
  assert.match(codex2.prompt, /First do the task the moderator gave you \(@Codex\)/);
  const critic3 = calls.find((c) => c.agent.name === "Critic" && round(c.prompt) === "3")!;
  assert.match(critic3.prompt, /You speak first in this round/);
  assert.doesNotMatch(critic3.prompt, /reviewed the ideas first/);
  const note = calls.find((c) => c.agent.name === "사회자" && c.prompt.includes("round 1 of 3 has ended"))!;
  assert.match(note.prompt, /Critic \(critic role\) speaks first in every round anyway/);
  assert.match(note.prompt, /Critic \(critic role\) speaks first in every round from round 2/);
});

test("exploring ideas: directions in the opening, an idea board after each round, a ranked summary", async () => {
  const { debates, calls } = rig((call) => {
    if (call.agent.name === "사회자") {
      if (call.prompt.includes("Your task: open the discussion"))
        return "쟁점: 이득의 크기\n@Claude: 판단을 바꾸는 쪽\n@Codex: 구조를 바꾸는 쪽";
      if (call.prompt.includes("has ended"))
        return "| 아이디어 | 낸 쪽 | 상태 | 근거와 남은 질문 |\n|---|---|---|---|\n| Claude-1 | Claude | 유망 | 재생 |\n[진행: 정리]";
      return "## 유망한 아이디어\n1. Claude-1";
    }
    const r = round(call.prompt);
    return r === "1"
      ? `${call.agent.name}-1, ${call.agent.name}-2\n현재 제안: ${call.agent.name}-1`
      : `${call.agent.name} ${r}\n현재 제안: Claude-1\n[입장: 합의]`;
  });
  const created = await debates.create({
    hostId: "local",
    participants: [
      { provider: "claude", name: "Claude" },
      { provider: "codex", name: "Codex" },
    ],
    moderator: { provider: "claude" },
    question: "논문이 될 아이디어를 내 줘",
    settings: { maxRounds: 3, goal: "explore" },
  });
  const d = await settle(debates, created.id);
  const opening = d.messages.find((m) => m.kind === "moderator" && m.round === 0)!;
  const name = (id: string) => d.participants.find((p) => p.id === id)!.name;
  assert.deepEqual(opening.to?.map(name), ["Claude", "Codex"], "each opener got a direction");
  const openCall = calls.find((c) => c.prompt.includes("Your task: open the discussion"))!;
  assert.match(openCall.prompt, /give each first-round debater \(Claude, Codex\) a different direction/);
  assert.match(openCall.prompt, /Do not restate the user's question/);
  assert.match(openCall.system!, /This roundtable explores ideas/);
  const claude1 = calls.find((c) => c.agent.name === "Claude" && round(c.prompt) === "1")!;
  assert.match(claude1.prompt, /Propose 2 or 3 distinct candidate ideas/);
  assert.match(claude1.prompt, /starting from the direction the moderator gave you \(@Claude\)/);
  assert.match(claude1.prompt, /the idea you now find most promising, by its label/);
  assert.match(claude1.system!, /## How to explore/);
  assert.match(claude1.system!, /Give each idea a short label with your name and a number/);
  assert.match(claude1.system!, /the cheapest experiment that could prove it wrong/);
  assert.match(claude1.system!, /If you use a GPU on a server, say which server and which GPU/);
  const noteCall = calls.find((c) => c.prompt.includes("round 2 of 3 has ended") || c.prompt.includes("round 1 of 3 has ended"))!;
  assert.match(noteCall.prompt, /아이디어 보드: a Markdown table/);
  assert.match(noteCall.prompt, /If fewer than two ideas are 유망 or 보완 중, make round \d widen the field/);
  const summaryCall = calls.find((c) => c.prompt.includes("the discussion is over"))!;
  assert.match(summaryCall.prompt, /유망한 아이디어, 보완하면 살아날 아이디어, 기각된 아이디어, 남은 이견, 다음에 해 볼 것/);
  assert.match(summaryCall.prompt, /not by who proposed an idea, how many back it or which model said it/);
  // Deciding rooms keep the old wording.
  const decide = debatePrompt({ ...d, settings: { ...d.settings, goal: "decide" } }, d.participants[0], {
    topic: 1,
    round: 2,
    phase: "answer",
  });
  assert.match(decide, /your current proposal in one line/);
});

test("the user shapes the topic with the moderator, then the debaters get the brief and the user's own words", async () => {
  let release: () => void = () => {};
  const { debates, calls } = rig(async (call) => {
    if (call.agent.name === "사회자") {
      if (call.prompt.includes("has not started this topic yet")) {
        const turn = calls.filter((c) => c.prompt.includes("has not started this topic yet")).length;
        if (turn === 3) await new Promise<void>((r) => (release = r));
        return turn === 1
          ? "NPU+PIM 아이디어를 원하시는군요.\n1. 비교 기준은 무엇인가요?\n[주제안]\n**목표:** 아이디어\n[/주제안]"
          : "좋습니다.\n[주제안]\n**목표:** 논문 기여가 될 아이디어\n**정한 것:** NPU AR 대비\n[/주제안]";
      }
      if (call.prompt.includes("has ended")) return "보드\n[진행: 정리]";
      if (call.prompt.includes("the discussion is over")) return "정리";
      return "쟁점";
    }
    return `${call.agent.name}\n현재 제안: 안\n[입장: 합의]`;
  });
  const created = await debates.create({
    hostId: "local",
    participants: [
      { provider: "claude", name: "Claude" },
      { provider: "codex", name: "Codex" },
    ],
    moderator: { provider: "claude" },
    settings: { maxRounds: 2, goal: "explore" },
  });
  const id = created.id;
  assert.throws(() => debates.begin(id, "주제"), /다듬고 있는 주제가 없습니다/);
  debates.frame(id, "NPU+PIM 연구 아이디어 좀 같이 생각해 줘. 고정 조건: 가중치 한 벌.");
  let d = await settle(debates, id, ["framing"]);
  for (let i = 0; i < 200 && !d.messages.some((m) => m.kind === "moderator"); i++)
    await new Promise((r) => setTimeout(r, 5));
  assert.equal(d.status, "framing");
  assert.equal(d.topic, 0, "the topic starts only when the user says so");
  assert.equal(d.title, "NPU+PIM 연구 아이디어 좀 같이 생각해 줘. 고정 조건: 가중치 한 벌.");
  const reply = d.messages.find((m) => m.kind === "moderator")!;
  assert.equal(reply.stage, "framing");
  assert.equal(reply.topic, 1);
  assert.equal(reply.brief, "**목표:** 아이디어");
  assert.doesNotMatch(reply.text, /주제안/);
  const first = calls[0];
  assert.match(first.prompt, /Ask at most 3 short questions/);
  assert.match(first.prompt, /between a line "\[주제안\]" and a line "\[\/주제안\]"/);
  assert.match(first.prompt, /Claude: Claude Code/);
  assert.equal(first.access, "read", "the moderator may read the project to understand it");
  assert.throws(() => debates.next(id), /다듬고 있는 주제가 있습니다/);

  // The second message carries the first exchange, brief included.
  debates.frame(id, "NPU AR 대비로 비교해 줘.");
  for (let i = 0; i < 200 && d.messages.filter((m) => m.kind === "moderator").length < 2; i++)
    await new Promise((r) => setTimeout(r, 5));
  const second = calls[1];
  assert.match(second.prompt, /비교 기준은 무엇인가요/);
  assert.match(second.prompt, /"brief":"\*\*목표:\*\* 아이디어"/);
  assert.match(second.prompt, /NPU AR 대비로 비교해 줘/);

  // Sending while the moderator writes is refused; stopping it keeps the topic.
  debates.frame(id, "하나 더");
  for (let i = 0; i < 200 && debates.get(id).participantStatus[d.moderator!.id].state !== "working"; i++)
    await new Promise((r) => setTimeout(r, 5));
  assert.throws(() => debates.frame(id, "또"), /사회자가 답하는 중입니다/);
  debates.stop(id);
  release();
  d = debates.get(id);
  assert.equal(d.status, "framing");
  assert.match(d.messages.at(-1)!.text, /사회자의 답을 멈췄습니다/);
  assert.equal(d.messages.at(-1)!.stage, "framing");

  // Starting: the brief the user may have edited, then their own words.
  debates.begin(id, "**목표:** 논문 기여가 될 아이디어 (고침)");
  d = await settle(debates, id);
  const question = d.messages.find((m) => m.kind === "user" && !m.stage)!;
  assert.equal(question.framed, true);
  // The framing replies share round 0 with the opening but do not replace it.
  assert.equal(
    d.messages.filter((m) => m.kind === "moderator" && !m.stage && m.topic === 1 && m.round === 0).length,
    1,
    "the moderator still opens the debate",
  );
  assert.equal(question.topic, 1);
  assert.equal(
    question.text,
    "**목표:** 논문 기여가 될 아이디어 (고침)" +
      DEBATE_BRIEF_ORIGINAL +
      "NPU+PIM 연구 아이디어 좀 같이 생각해 줘. 고정 조건: 가중치 한 벌.\n\n---\n\nNPU AR 대비로 비교해 줘.\n\n---\n\n하나 더",
  );
  const debater = calls.find((c) => c.agent.name === "Claude")!;
  assert.match(debater.prompt, /논문 기여가 될 아이디어 \(고침\)/);
  assert.match(debater.prompt, /원래 요청 \(원문\)/);
  assert.doesNotMatch(debater.prompt, /비교 기준은 무엇인가요/, "the framing talk stays out");
  const later = calls.filter((c) => c.agent.name === "사회자" && !c.prompt.includes("has not started"));
  assert.ok(later.every((c) => !c.prompt.includes("비교 기준은 무엇인가요")));

  // A question sent while framing starts the debate with the user's words.
  debates.frame(id, "다음 주제");
  for (let i = 0; i < 200 && debates.get(id).participantStatus[d.moderator!.id].state === "working"; i++)
    await new Promise((r) => setTimeout(r, 5));
  await new Promise((r) => setTimeout(r, 20));
  debates.post(id, "바로 시작할게");
  d = await settle(debates, id);
  assert.equal(d.topic, 2);
  assert.equal(d.messages.find((m) => m.kind === "user" && m.topic === 2 && !m.stage)?.text, "바로 시작할게");
  // Without a moderator there is nobody to shape the topic with.
  const solo = await debates.create({ hostId: "local", participants: [{ provider: "claude" }] });
  assert.throws(() => debates.frame(solo.id, "주제"), /사회자를 먼저 두세요/);
});

test("after the summary the user talks the results over with the moderator, then continues or starts the next topic", async () => {
  const { debates, calls } = rig((call) => {
    if (call.agent.name === "사회자") {
      if (call.prompt.includes("The user now talks the results over with you")) {
        const talk = calls.filter((c) => c.prompt.includes("The user now talks the results over")).length;
        return talk === 1
          ? "A안이 1위인 근거는 Codex가 잰 지연 12% 감소입니다. 먼저 캐시 크기를 바꿔 재 보세요."
          : "좋습니다. 비용을 더 따져 볼 만합니다.\n[주제안]\n**목표:** A안의 비용 검증\n[/주제안]";
      }
      if (call.prompt.includes("has ended")) return "보드\n[진행: 정리]";
      if (call.prompt.includes("the discussion is over")) return "## 유망한 아이디어\n1. A안 — 지연 12% 감소";
      return "방향";
    }
    return `${call.agent.name} 의견: 지연 12% 감소를 쟀다\n현재 제안: A안\n[입장: 합의]`;
  });
  const created = await debates.create({
    hostId: "local",
    participants: [
      { provider: "claude", name: "Claude" },
      { provider: "codex", name: "Codex" },
    ],
    moderator: { provider: "claude" },
    question: "캐시 아이디어를 찾아 줘",
    settings: { maxRounds: 2, goal: "explore" },
  });
  const id = created.id;
  let d = await settle(debates, id);
  assert.equal(d.status, "done");
  assert.equal(d.topic, 1);
  const rounds = d.round;

  // The moderator answers from the whole discussion and its summary.
  debates.frame(id, "A안을 실제로 해 보려면 뭐부터 해?");
  const replied = async (n: number) => {
    for (let i = 0; i < 400; i++) {
      d = debates.get(id);
      if (
        d.messages.filter((m) => m.stage === "framing" && m.kind === "moderator").length >= n &&
        d.participantStatus[d.moderator!.id].state !== "working"
      )
        return;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error("the moderator did not answer");
  };
  await replied(1);
  assert.equal(d.status, "framing");
  assert.equal(d.topic, 1, "talking it over starts no topic");
  const talk = calls.filter((c) => c.prompt.includes("The user now talks the results over"));
  assert.equal(talk.length, 1);
  assert.doesNotMatch(talk[0].prompt, /has not started this topic yet/);
  assert.match(talk[0].prompt, /the ideas, their ranking and what to try first/);
  assert.match(talk[0].prompt, /The user's question for this discussion, in full/);
  assert.match(talk[0].prompt, /캐시 아이디어를 찾아 줘/);
  assert.match(talk[0].prompt, /지연 12% 감소를 쟀다/, "the debaters' answers");
  assert.match(talk[0].prompt, /유망한 아이디어/, "the summary");
  assert.match(talk[0].prompt, /A안을 실제로 해 보려면 뭐부터 해\?/);
  assert.match(talk[0].prompt, /Otherwise write no brief/);
  assert.equal(talk[0].access, "read");
  assert.match(talk[0].system!, /^# Role card: moderator/);
  const answer = d.messages.filter((m) => m.stage === "framing" && m.kind === "moderator").at(-1)!;
  assert.equal(answer.topic, 2);
  assert.equal(answer.brief, undefined, "no brief unless there is something to debate");
  assert.match(answer.text, /캐시 크기를 바꿔 재 보세요/);

  // One more round continues the same topic; the talk stays out of it.
  debates.next(id);
  d = await settle(debates, id);
  assert.equal(d.topic, 1);
  assert.equal(d.round, rounds + 1);
  const more = calls.filter((c) => c.agent.name !== "사회자" && round(c.prompt) === String(rounds + 1));
  assert.equal(more.length, 2);
  assert.ok(more.every((c) => !c.prompt.includes("A안을 실제로 해 보려면")));

  // Talking again: the earlier talk is kept, and a brief starts the next topic.
  debates.frame(id, "비용은 더 따져 봐야 하지 않아?");
  await replied(2);
  const second = calls.filter((c) => c.prompt.includes("The user now talks the results over")).at(-1)!;
  assert.match(second.prompt, /A안을 실제로 해 보려면 뭐부터 해\?/);
  assert.match(second.prompt, /비용은 더 따져 봐야 하지 않아\?/);
  d = debates.get(id);
  assert.equal(
    d.messages.filter((m) => m.stage === "framing" && m.kind === "moderator").at(-1)!.brief,
    "**목표:** A안의 비용 검증",
  );
  debates.begin(id, "**목표:** A안의 비용 검증");
  d = await settle(debates, id);
  assert.equal(d.topic, 2);
  const question = d.messages.find((m) => m.kind === "user" && m.topic === 2 && !m.stage)!;
  assert.equal(question.framed, true);
  assert.match(question.text, /A안의 비용 검증/);
  assert.match(question.text, /비용은 더 따져 봐야 하지 않아\?/);
});

test("a GPU job a debater starts shows its server and GPU while it runs and stays on the answer", async () => {
  const startedAt = Date.now();
  const looked: string[] = [];
  const { debates } = rig(
    async (call) => {
      if (call.agent.name !== "Claude") return `${call.agent.name}\n현재 제안: 안`;
      call.progress({ activity: "명령 실행 중", command: "sshpass -e ssh -p 2222 me@192.0.2.9 'CUDA_VISIBLE_DEVICES=2 python probe.py'" });
      // Wait until the room shows the job.
      for (let i = 0; i < 300; i++) {
        const d = debates.get(debates.list()[0].id);
        if (d.participantStatus[d.participants[0].id].gpu?.length) break;
        await new Promise((r) => setTimeout(r, 5));
      }
      return "Claude\n현재 제안: 안";
    },
    undefined,
    {
      interval: 10,
      hosts: (command) => (command.includes("192.0.2.9") ? ["gpu1"] : []),
      probe: async (hostId): Promise<{ host: string; probe: GpuProbe } | undefined> => {
        looked.push(hostId);
        // The server's clock runs an hour ahead of Harbor's.
        const now = Date.now() / 1000 + 3600;
        if (hostId === "gpu1")
          return {
            host: "Gpu1",
            probe: {
              now,
              jobs: [
                { pid: 7, gpu: 2, memoryMiB: 9000, task: "python probe.py", startedAt: now - 0.5 },
                // Someone's older job of the user, from before the turn.
                { pid: 8, gpu: 0, memoryMiB: 500, task: "python train.py", startedAt: startedAt / 1000 + 3600 - 600 },
              ],
            },
          };
        return { host: "Local", probe: { now, jobs: [] } };
      },
    },
  );
  const created = await debates.create({
    hostId: "local",
    participants: [
      { provider: "claude", name: "Claude" },
      { provider: "codex", name: "Codex" },
    ],
    question: "GPU",
    settings: { maxRounds: 1 },
  });
  const d = await settle(debates, created.id);
  const claude = d.messages.find((m) => m.speaker === "Claude" && m.kind === "answer")!;
  assert.deepEqual(claude.gpu, [
    { hostId: "gpu1", host: "Gpu1", gpu: 2, memoryMiB: 9000, task: "python probe.py" },
  ]);
  const codex = d.messages.find((m) => m.speaker === "Codex" && m.kind === "answer")!;
  assert.equal(codex.gpu, undefined, "Codex never connected to Gpu1");
  assert.ok(looked.includes("local"), "the debate's own server is watched from the start");
  assert.equal(d.participantStatus[d.participants[0].id].gpu, undefined, "live usage ends with the turn");
});

test("a framing reply's brief is split from what the moderator says", () => {
  assert.deepEqual(debateBrief("이해한 것\n1. 질문?\n[주제안]\n**목표:** X\n- 정한 것\n[/주제안]"), {
    text: "이해한 것\n1. 질문?",
    brief: "**목표:** X\n- 정한 것",
  });
  // A missing closing line still keeps the brief; no brief keeps the text.
  assert.deepEqual(debateBrief("말\n[ 주제안 ]\n목표"), { text: "말", brief: "목표" });
  assert.deepEqual(debateBrief("주제안이라는 말만"), { text: "주제안이라는 말만" });
});

test("an ideate room generates ideas for its first rounds and tests a few after", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 8].map(debateDivergentRounds), [1, 1, 2, 3, 3, 3]);
  const stages = (max: number) =>
    Array.from({ length: max }, (_, i) => debateIdeaStage(max, i + 1));
  assert.deepEqual(stages(1), ["invent"]);
  assert.deepEqual(stages(2), ["invent", "verify"]);
  assert.deepEqual(stages(3), ["invent", "widen", "verify"]);
  assert.deepEqual(stages(5), ["invent", "build", "twist", "verify", "verify"]);
  // An extra round after the topic tests further.
  assert.equal(debateIdeaStage(5, 6), "verify");
});

test("generating ideas: no opening, an angle each, building without judging, a screen, then testing", async () => {
  const { debates, calls } = rig((call) => {
    if (call.agent.name === "사회자") {
      if (call.prompt.includes("It was a generating round"))
        // A pool note that tries to end early and gives building tasks.
        return "아이디어 풀\n- Claude-1\n@Codex: Claude-1, Claude-2\n@Claude: Codex-1\n@Critic: Codex-2\n[진행: 정리]";
      if (call.prompt.includes("it was the last generating round"))
        return "검증 후보: Claude-5, Codex-4\n예비 후보: Claude-2\n@Codex: Claude-5를 재생으로 확인\n[진행: 계속]";
      if (call.prompt.includes("it was a testing round")) return "| Claude-5 | Claude | 유망 | 재생 |\n[진행: 정리]";
      if (call.prompt.includes("the discussion is over")) return "## 유망한 아이디어\n1. Claude-5";
      return "?";
    }
    // Every answer claims agreement, which must not end a generating round.
    return `${call.agent.name} ${round(call.prompt)}라운드\n[입장: 합의]`;
  });
  const created = await debates.create({
    hostId: "local",
    participants: [
      { provider: "claude", name: "Claude" },
      { provider: "codex", name: "Codex" },
      { provider: "claude", name: "Critic", stance: "반대 입장에서 허점을 찾기" },
    ],
    moderator: { provider: "claude" },
    question: "논문이 될 아이디어를 내 줘",
  });
  assert.equal(created.settings.goal, "ideate", "a new room generates ideas first");
  assert.equal(created.settings.maxRounds, 5);
  const d = await settle(debates, created.id);
  assert.equal(d.status, "done");
  const name = (id: string) => d.participants.find((p) => p.id === id)!.name;
  const debaters = (r: number) =>
    calls.filter((c) => c.agent.name !== "사회자" && round(c.prompt) === String(r));

  // No opening: round 1 starts at once, each opener from its own angle,
  // without seeing the others, and nobody judges.
  assert.ok(!d.messages.some((m) => m.kind === "moderator" && m.round === 0));
  assert.notEqual(calls[0].agent.name, "사회자");
  const first = debaters(1);
  assert.deepEqual(first.map((c) => c.agent.name).sort(), ["Claude", "Codex"], "the critic sits out round 1");
  const claude1 = first.find((c) => c.agent.name === "Claude")!;
  const codex1 = first.find((c) => c.agent.name === "Codex")!;
  assert.match(claude1.prompt, /Start from this angle: Follow the cost/);
  assert.match(codex1.prompt, /Start from this angle: Reframe the problem/);
  assert.match(claude1.prompt, /eight or more/);
  assert.match(claude1.prompt, /rewrite each to be bolder and more specific/);
  assert.match(claude1.prompt, /\(조건 변경: which condition\)/);
  assert.match(claude1.prompt, /This is a generating round: add ideas, do not judge them/);
  assert.doesNotMatch(claude1.prompt, /End your answer with one line that starts with "현재 제안:"/);
  assert.match(claude1.system!, /## How to generate and test ideas/);
  assert.doesNotMatch(claude1.system!, /## How to explore/);
  const criticCard = calls.find((c) => c.agent.name === "Critic")!.system!;
  assert.match(criticCard, /In the generating rounds set it aside and build ideas like everyone else/);
  assert.match(criticCard, /From the first testing round \(round 4\) you speak first/);

  // Pool notes after generating rounds never end the topic, and their
  // building tasks reach the next round.
  const notes = d.messages.filter((m) => m.kind === "moderator");
  assert.deepEqual(notes.map((m) => [m.round, m.decision]), [
    [1, "continue"],
    [2, "continue"],
    [3, "continue"],
    [4, "conclude"],
  ]);
  assert.deepEqual(notes[0].to?.map(name), ["Codex", "Claude", "Critic"]);
  const noteCalls = calls.filter((c) => c.agent.name === "사회자");
  assert.match(noteCalls[0].prompt, /round 2 generates too \(build on the others' ideas\)/);
  assert.match(noteCalls[0].prompt, /Do not judge, rank or reject ideas yet/);
  assert.match(noteCalls[0].prompt, /picked up by someone other than its author/);
  assert.match(noteCalls[0].prompt, /Rounds 1 to 3 generate ideas without judging/);
  assert.match(noteCalls[0].system!, /This roundtable generates ideas, then tests them/);
  assert.match(noteCalls[1].prompt, /round 3 generates too \(twist and invert the ideas\)/);
  assert.match(noteCalls[2].prompt, /it was the last generating round/);
  assert.match(noteCalls[2].prompt, /compare the ideas two at a time/);
  assert.match(noteCalls[2].prompt, /Include at least one bold idea/);
  assert.match(noteCalls[2].prompt, /예비 후보: the next ideas in order/);
  assert.match(noteCalls[2].prompt, /Critic \(critic role\) speaks first in every round anyway/);
  assert.match(noteCalls[3].prompt, /it was a testing round/);
  assert.match(noteCalls[3].prompt, /promote the next ideas from the reserve \(예비 후보\) instead of asking for new ones/);

  // Building rounds follow the moderator's order; the critic builds too
  // and does not review first. Nobody asks questions or takes positions.
  const second = debaters(2);
  assert.deepEqual(second.map((c) => c.agent.name), ["Codex", "Claude", "Critic"]);
  assert.match(second[0].prompt, /a generating round: build on the others' ideas/);
  assert.match(second[0].prompt, /Start with the ideas the moderator gave you \(@Codex\)/);
  assert.match(second[0].prompt, /Take 2 or 3 ideas from other participants/);
  assert.match(second[0].prompt, /Ask the other participants no questions/);
  assert.doesNotMatch(second[0].prompt, /To ask one participant something/);
  assert.match(second[2].prompt, /You sat out round 1, so this is your first turn/);
  assert.doesNotMatch(second[2].prompt, /You speak first in this round/);
  assert.match(debaters(3)[0].prompt, /a generating round: twist and invert the ideas/);
  for (const m of d.messages.filter((x) => x.kind === "answer" && x.round <= 3))
    assert.equal(m.position, undefined, `round ${m.round} takes no position`);

  // Testing: the critic reviews the candidates first, then the debater
  // given a task; positions count again, and the note ends the topic.
  const fourth = debaters(4);
  assert.deepEqual(fourth.map((c) => c.agent.name), ["Critic", "Codex", "Claude"]);
  assert.match(fourth[0].prompt, /You speak first in this round/);
  assert.match(fourth[0].prompt, /review the candidates under test one by one/);
  assert.match(fourth[1].prompt, /First do the task the moderator gave you \(@Codex\)/);
  assert.match(fourth[1].prompt, /its shortlist of candidates to test and the reserve/);
  assert.match(fourth[1].prompt, /Then take the testing further/);
  assert.match(fourth[1].prompt, /현재 제안:/);
  assert.ok(d.messages.filter((m) => m.kind === "answer" && m.round === 4).every((m) => m.position === "settled"));
  assert.equal(debaters(5).length, 0, "the moderator wrapped up after round 4");
  const summaryCall = noteCalls.at(-1)!;
  assert.match(summaryCall.prompt, /유망한 아이디어, 검증하지 못한 후보, 조건을 바꾸면 열리는 아이디어, 기각된 아이디어, 다음에 해 볼 것/);
  assert.match(summaryCall.prompt, /do not drop an idea only because nobody tested it/);
  assert.equal(d.messages.find((m) => m.kind === "summary")!.speaker, "사회자");

  // Shaping a topic asks for what already exists instead of issues.
  const framing = framingPrompt({ ...d, topic: 0, messages: [] });
  assert.match(framing, /This roundtable generates ideas/);
  assert.match(framing, /이미 나온 것 \(what the user already has, tried or ruled out/);
  assert.doesNotMatch(framing, /살펴볼 쟁점/);
});

test("without a moderator an ideate room keeps generating despite agreement and shortlists in the first testing round", async () => {
  const { debates, calls } = rig((call) =>
    call.prompt.includes("you are the summarizer")
      ? "참여자 정리"
      : `${call.agent.name} ${round(call.prompt)}\n[입장: 합의]`,
  );
  const created = await debates.create({
    hostId: "local",
    participants: [
      { provider: "claude", name: "Claude" },
      { provider: "codex", name: "Codex" },
    ],
    question: "아이디어",
    settings: { maxRounds: 3 },
  });
  const d = await settle(debates, created.id);
  assert.equal(d.status, "done");
  // Round 2 generates (build and twist) and its 합의 lines do not count;
  // round 3 tests, where agreement can end the topic as before.
  assert.ok(!d.messages.some((m) => m.kind === "notice" && /합의/.test(m.text)));
  const at = (r: number) => calls.filter((c) => round(c.prompt) === String(r));
  assert.equal(at(3).length, 2, "the testing round ran");
  assert.match(at(2)[0].prompt, /a generating round: build on and twist the others' ideas/);
  assert.match(at(3)[0].prompt, /Nobody has shortlisted the ideas yet/);
  const summary = calls.find((c) => c.prompt.includes("you are the summarizer"))!;
  assert.match(summary.prompt, /검증하지 못한 후보/);
});

const wait = async (done: () => boolean, what: string) => {
  for (let i = 0; i < 400; i++) {
    if (done()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error("timed out waiting for " + what);
};

test("the user talks to the moderator alone while a topic runs, and the debaters see only what it relays", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const secret = "사적인 메모: 쓰기 경로는 다른 팀이 이미 맡았어. 읽기 경로만 보게 해 줘";
  const reply = "알겠습니다. 지금은 Claude가 2라운드를 쓰는 중이라, Codex 차례부터 읽기 경로로 좁히겠습니다.";
  const { debates, calls } = rig(async (call) => {
    if (call.agent.name === "사회자") {
      if (call.prompt.includes("writes to you privately"))
        return `${reply}\n[참여자에게]\n사용자 결정: 캐시는 읽기 경로만 다룹니다.\n@Codex: 쓰기 경로 안은 접어 주세요.\n[/참여자에게]`;
      if (call.prompt.includes("Your task: open the discussion")) return "쟁점: 1) 무효화";
      if (call.prompt.includes("round 1 of 3 has ended")) return "현재 입장: 둘 다 A\n[진행: 계속]";
      if (call.prompt.includes("round 2 of 3 has ended")) return "현재 입장: A\n[진행: 정리]";
      if (call.prompt.includes("the discussion is over")) return "## 결론\nA안";
      return "?";
    }
    const r = round(call.prompt);
    if (call.agent.name === "Claude" && r === "2") await gate;
    return `${call.agent.name} ${r}라운드\n현재 제안: A안${r === "1" ? "" : "\n[입장: 이견]"}`;
  });
  const people = [
    { provider: "claude" as const, name: "Claude" },
    { provider: "codex" as const, name: "Codex" },
  ];
  // Only a running topic with a moderator takes a private message.
  const draft = await debates.create({ hostId: "local", participants: people, moderator: { provider: "codex" } });
  assert.throws(() => debates.aside(draft.id, "아직"), /진행 중인 토론에서만/);
  const plain = await debates.create({ hostId: "local", participants: people, question: "사회자 없음", settings: { maxRounds: 1 } });
  assert.throws(() => debates.aside(plain.id, "누구?"), /사회자를 먼저/);

  const created = await debates.create({
    hostId: "local",
    participants: people,
    moderator: { provider: "codex" },
    question: "캐시를 어떻게 나눌까?",
    settings: { maxRounds: 3, order: "turns", goal: "decide" },
  });
  await wait(() => calls.some((c) => c.agent.name === "Claude" && round(c.prompt) === "2"), "Claude in round 2");
  debates.aside(created.id, secret);
  assert.throws(() => debates.aside(created.id, "하나 더"), /답하는 중/);
  await wait(
    () => debates.get(created.id).messages.some((m) => m.stage === "aside" && m.kind === "moderator"),
    "the moderator's reply",
  );
  release();
  const d = await settle(debates, created.id);
  assert.equal(d.status, "done");

  const asked = calls.find((c) => c.prompt.includes("writes to you privately"))!;
  assert.ok(asked.prompt.includes(secret));
  assert.match(asked.prompt, /Round 2 of 3 is running; Claude is answering now/);
  assert.match(asked.prompt, /between a line "\[참여자에게\]" and a line "\[\/참여자에게\]"/);
  assert.match(asked.system!, /7\. Keep the ideas on track/);
  assert.match(asked.system!, /During the debate, when the user writes to you privately/);
  assert.equal(asked.access, "read");
  // No debater ever sees the private message, or takes it for an interjection.
  for (const c of calls.filter((c) => c.agent.name !== "사회자")) {
    assert.ok(!c.prompt.includes("사적인 메모"));
    assert.doesNotMatch(c.prompt, /The user added a message in this round/);
  }
  assert.deepEqual(
    d.messages.filter((m) => m.stage === "aside").map((m) => [m.kind, m.text]),
    [
      ["user", secret],
      ["moderator", reply],
    ],
  );
  const relay = d.messages.find((m) => m.relay)!;
  assert.equal(relay.kind, "moderator");
  assert.equal(relay.stage, undefined, "the debaters see the relay");
  assert.equal(relay.round, 2);
  assert.equal(relay.text, "사용자 결정: 캐시는 읽기 경로만 다룹니다.\n@Codex: 쓰기 경로 안은 접어 주세요.");
  // Codex speaks after the relay in round 2 and is told to follow it first;
  // Claude had started before it.
  const codex = calls.find((c) => c.agent.name === "Codex" && round(c.prompt) === "2")!;
  assert.match(codex.prompt, /사용자 결정: 캐시는 읽기 경로만 다룹니다/);
  assert.match(codex.prompt, /moderator, relaying the user/);
  assert.match(codex.prompt, /passed on a direction from the user/);
  const claude = calls.find((c) => c.agent.name === "Claude" && round(c.prompt) === "2")!;
  assert.doesNotMatch(claude.prompt, /사용자 결정/);
  // A relay is no round note: the notes and the moderator's calls stand.
  assert.deepEqual(
    d.messages.filter((m) => m.kind === "moderator" && !m.stage && !m.relay).map((m) => [m.round, m.decision]),
    [
      [0, undefined],
      [1, "continue"],
      [2, "conclude"],
    ],
  );
  // The next note and the summary follow the private talk.
  const note = calls.find((c) => c.prompt.includes("round 2 of 3 has ended"))!;
  assert.match(note.prompt, /Your private conversation with the user during this topic/);
  assert.ok(note.prompt.includes("사적인 메모"));
  assert.match(note.prompt, /- 바로잡기: only when something this round went off track/);
  assert.doesNotMatch(note.prompt, /The user added a message during this round/);
  const summary = calls.find((c) => c.prompt.includes("the discussion is over"))!;
  assert.ok(summary.prompt.includes("사적인 메모"));
  const status = d.participantStatus[d.moderator!.id];
  assert.equal(status.aside, undefined);
  assert.equal(status.job, undefined);
});

test("a private reply takes turns with the moderator's own work and goes on when the debate stops", async () => {
  const log: string[] = [];
  let endNote!: () => void;
  const note = new Promise<void>((r) => (endNote = r));
  let endReply!: () => void;
  const answer = new Promise<void>((r) => (endReply = r));
  const { debates, calls } = rig(async (call) => {
    if (call.agent.name === "사회자") {
      if (call.prompt.includes("writes to you privately")) {
        log.push("reply");
        await answer;
        return "다음 과제에 반영하겠습니다.";
      }
      if (call.prompt.includes("Your task: open the discussion")) return "쟁점: 1) 비용";
      if (call.prompt.includes("round 1 of 3 has ended")) {
        log.push("note 1");
        await note;
        return "현재 입장: A\n[진행: 계속]";
      }
      if (call.prompt.includes("round 2 of 3 has ended")) log.push("note 2");
      return "현재 입장: A\n[진행: 계속]";
    }
    return `${call.agent.name} 답\n현재 제안: A안\n[입장: 이견]`;
  });
  const created = await debates.create({
    hostId: "local",
    participants: [
      { provider: "claude", name: "Claude" },
      { provider: "codex", name: "Codex" },
    ],
    moderator: { provider: "claude" },
    question: "비용을 어떻게 줄일까?",
    settings: { maxRounds: 3, goal: "decide" },
  });
  await wait(() => log.includes("note 1"), "the note on round 1");
  debates.aside(created.id, "비용 말고 지연도 봐 줘");
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(log, ["note 1"], "the reply waits for the note");
  endNote();
  await wait(() => log.includes("reply"), "the reply");
  // Round 2 runs meanwhile; its note waits for the reply.
  await wait(() => debates.get(created.id).phase === "moderate", "the end of round 2");
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(!log.includes("note 2"), "the note waits for the reply");
  const stopped = debates.stop(created.id);
  assert.equal(stopped.status, "stopped");
  const chair = stopped.participantStatus[stopped.moderator!.id];
  assert.equal(chair.state, "working", "stopping leaves the reply going");
  assert.equal(chair.aside, true);
  endReply();
  await wait(
    () => debates.get(created.id).messages.some((m) => m.stage === "aside" && m.kind === "moderator"),
    "the reply after stopping",
  );
  await new Promise((r) => setTimeout(r, 30));
  const d = debates.get(created.id);
  assert.equal(d.status, "stopped");
  assert.equal(d.participantStatus[d.moderator!.id].state, "done");
  assert.equal(d.participantStatus[d.moderator!.id].aside, undefined);
  assert.ok(!log.includes("note 2"), "the stopped debate's note never runs");
  assert.equal(calls.filter((c) => c.prompt.includes("writes to you privately")).length, 1);
  assert.ok(!d.messages.some((m) => m.relay), "nothing to relay, nothing relayed");
});

test("a private reply that fails or outlives Harbor ends the wait with a notice", async () => {
  const directory = await mkdtemp(join(tmpdir(), "harbor-debates-"));
  let fail = true;
  const first = rig(async (call) => {
    if (call.agent.name === "사회자") {
      if (call.prompt.includes("writes to you privately")) {
        if (fail) throw new Error("synthetic CLI failure");
        return new Promise<string>(() => {});
      }
      return "쟁점: 1) 비용";
    }
    return new Promise<string>(() => {});
  }, directory);
  const created = await first.debates.create({
    hostId: "local",
    participants: [{ provider: "claude", name: "Claude" }],
    moderator: { provider: "codex" },
    question: "실패 시험",
    settings: { maxRounds: 2, goal: "decide" },
  });
  await wait(() => first.calls.some((c) => c.agent.name === "Claude"), "round 1");
  first.debates.aside(created.id, "첫 번째");
  await wait(
    () => first.debates.get(created.id).messages.some((m) => m.stage === "aside" && m.kind === "notice"),
    "the failure notice",
  );
  const failed = first.debates.get(created.id).messages.filter((m) => m.stage === "aside").at(-1)!;
  assert.equal(failed.failed, true);
  assert.match(failed.text, /사회자의 답을 받지 못했습니다/);
  // The failure ended the wait, so the user can write again.
  fail = false;
  first.debates.aside(created.id, "두 번째");
  await wait(() => first.calls.filter((c) => c.prompt.includes("writes to you privately")).length === 2, "the second reply");
  // Harbor goes away while the moderator answers.
  const saved = JSON.parse(await readFile(join(directory, "debates.json"), "utf8")).debates.find(
    (x: Debate) => x.id === created.id,
  );
  assert.equal(saved.participantStatus[created.moderator!.id].aside, true);
  const second = rig(() => new Promise<string>(() => {}), directory);
  const d = second.debates.get(created.id);
  const last = d.messages.filter((m) => m.stage === "aside").at(-1)!;
  assert.equal(last.kind, "notice");
  assert.match(last.text, /다시 시작되어 사회자의 답을 받지 못했습니다/);
  assert.equal(d.participantStatus[created.moderator!.id].aside, undefined);
  assert.ok(
    !second.calls.some((c) => c.prompt.includes("writes to you privately")),
    "a private reply is not picked up again",
  );
  second.debates.stop(created.id);
  first.debates.stop(created.id);
});
