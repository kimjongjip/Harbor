import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { debaterRole } from "./debate-roles.js";
import { Debates, debatePrompt, debateUpdate, type DebateRunInput } from "./debates.js";
import {
  debateAddressees,
  debateDecision,
  debatePosition,
  type Debate,
} from "../shared/debate.js";

type Call = DebateRunInput & {
  signal: AbortSignal;
  progress: (event: { activity?: string; warning?: string }) => void;
};
function rig(
  answer: (call: Call, calls: Call[]) => string | Promise<string>,
  directory?: string,
) {
  const calls: Call[] = [];
  const debates = new Debates(directory, {
    resolve: async (_host, cwd) => (cwd === "~" ? "/home/fixture" : cwd),
    run: async (input, signal, progress) => {
      const call = { ...input, signal, progress };
      calls.push(call);
      return { text: await answer(call, calls), model: "fixture-model" };
    },
  });
  return { debates, calls };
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
  const { debates, calls } = rig((call) => {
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
    settings: { maxRounds: 5 },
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
    settings: { maxRounds: 3, progress: "step" },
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
    settings: { maxRounds: 3, order: "turns" },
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
  assert.match(critic, /For each weakness you raise, say how it could be fixed/);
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
    settings: { maxRounds: 3, order: "turns" },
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
    settings: { maxRounds: 3 },
  });
  const d = await settle(debates, created.id);
  assert.equal(d.status, "done");
  // Round 2 ends in agreement, so the debate wraps up without round 3.
  assert.ok(!calls.some((c) => round(c.prompt) === "3"));
  const notices = d.messages.filter((m) => m.kind === "notice").map((m) => m.text);
  assert.ok(notices.some((t) => /사회자의 시작 발언를 받지 못했습니다: moderator offline/.test(t)));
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
