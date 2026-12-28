import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { gunzipSync } from "node:zlib";
import { setTimeout as delay } from "node:timers/promises";
import webpush from "web-push";
import { WebSocket } from "ws";
import { mobileTeamLists, type MobileTeamChanges } from "../shared/mobile-team";
import type { MobileState } from "../shared/mobile";
import { teamCodeWaits, type Team, type TeamEvent } from "../shared/team";
import { mobileFixture, origin } from "../test/mobile-fixture";
import { changesForPhone, listForPhone } from "./mobile-teams";

type Fixture = Awaited<ReturnType<typeof mobileFixture>>;
/** A paired phone that reads teams. */
async function phone(f: Fixture) {
  const cookie = await f.pair();
  const get = async <T>(path: string) => {
    const reply = await f.http(`/mobile-api${path}`, undefined, { cookie });
    assert.equal(reply.status, 200, `${path}: ${reply.status}`);
    return (await reply.json()) as T;
  };
  return {
    cookie,
    get,
    state: () => get<MobileState>("/state"),
    changes: (id: string, after = -1, rev = -1, have = "") =>
      get<MobileTeamChanges>(`/teams/${id}/changes?after=${after}&rev=${rev}${have && `&have=${have}`}`),
    post: async (path: string, body: unknown) => {
      const reply = await f.http(`/mobile-api/teams/${path}`, body, { cookie });
      return { status: reply.status, body: await reply.json() };
    },
  };
}

test("the made-up team answers messages that exist", async () => {
  const f = await mobileFixture();
  try {
    const { busy, log } = f.teams();
    const entries = log(busy.id);
    for (const reply of entries.filter((e) => e.kind === "reply")) {
      const first = entries[Number(reply.ref!.slice(1)) - 1];
      assert.match(first.kind, /^(ask|user)$/, reply.ref);
      assert.equal(first.who, reply.to);
    }
  } finally {
    await f.close();
  }
});

test("only a paired phone reaches a team, and a PC without teams says so", async () => {
  const f = await mobileFixture();
  try {
    const { cookie } = await phone(f);
    const none = await f.http(`/mobile-api/teams/${randomUUID()}/changes`, undefined, { cookie });
    assert.equal(none.status, 404);
    assert.match((await none.json()).error, /지금 팀을 볼 수 없습니다/);

    const { busy, asked } = f.teams();
    const say = { to: "all", text: "안녕하세요", key: randomUUID() };
    const path = `/mobile-api/teams/${busy.id}`;
    assert.equal((await f.http(`${path}/changes`)).status, 401);
    assert.equal((await f.http(`${path}/say`, say)).status, 401);
    // Another page in the phone's browser cannot speak for the user.
    assert.equal((await f.http(`${path}/say`, say, { cookie, "x-harbor-mobile": "" })).status, 403);
    assert.equal((await f.http(`${path}/say`, say, { cookie, origin: "https://other.example" })).status, 403);
    const device = f.access.config.devices[0].id;
    f.gateway.revoke(device);
    assert.equal((await f.http(`${path}/say`, say, { cookie })).status, 401);
    assert.deepEqual(asked, []);
  } finally {
    await f.close();
  }
});

test("the list has unfinished teams and those of the last day, without long texts", async () => {
  const f = await mobileFixture();
  try {
    const { state } = await phone(f);
    assert.equal("teams" in (await state()), false, "a PC without teams sends nothing about them");
    const { busy, done, teams, touch } = f.teams();
    busy.line = "긴 글 ".repeat(200);
    touch(busy.id);
    const listed = (await state()).teams!.teams;
    assert.deepEqual(listed.map((t) => t.title), [busy.title, done.title]);
    assert.deepEqual([listed[0].tasksDone, listed[0].tasks, listed[0].working], [2, 5, 3]);
    assert.ok(listed[0].line!.length <= 160);
    assert.deepEqual(listed[0].asking.map((q) => q.who), ["바다", "마루"]);
    assert.doesNotMatch(JSON.stringify(listed), /rm -rf/, "the held command is only on the team's page");
    assert.doesNotMatch(listed[1].result!, /\*\*|`/, "a line without the marks of Markdown");
    // A paused team stays however old it is; a stopped one goes after a day.
    const day = 24 * 3_600_000;
    teams.control(busy.id, "pause");
    const later = listForPhone(f.state.teams!, Date.now() + 3 * day);
    assert.deepEqual(later.teams.map((t) => t.title), [busy.title]);

    // A paired PC uses the same page as the host and gets the list as it is.
    const code = new URL(f.access.pairing("desktop").url).hash.split("pair=")[1];
    const pc = (await f.http("/mobile-api/pair", { code, name: "Fixture PC" })).headers.get("set-cookie")!.split(";")[0];
    const whole = (await (await f.http("/mobile-api/state", undefined, { cookie: pc })).json()) as MobileState;
    assert.equal(whole.teams!.teams.length, 3);
    assert.match(JSON.stringify(whole.teams), /rm -rf/);
  } finally {
    await f.close();
  }
});

test("an open page gets the team once and then only what is new", async () => {
  const f = await mobileFixture();
  try {
    const { changes, cookie } = await phone(f);
    const { busy, log, tell, touch } = f.teams();
    const first = await changes(busy.id);
    assert.equal(first.seq, busy.seq);
    assert.equal(first.log.at(-1)!.seq, busy.seq);
    assert.equal(first.more, undefined, "the whole short log is there");
    assert.equal(first.log.some((e) => e.kind === "turn"), false);
    assert.deepEqual(first.team!.questions, busy.questions, "the held command is there in full");
    assert.equal(first.live.m4.doing, "npm run compare -- --words 240 실행 중");
    assert.ok(teamCodeWaits(first.team!), "the code is still to be taken over");
    // What the page has no place for is not sent.
    const sent = JSON.stringify(first);
    assert.doesNotMatch(sent, /어디를 어떻게 하는지|실패한 줄|\/work\/shop|검색이 느립니다/);

    const calm = await changes(busy.id, first.seq, first.rev, first.have);
    assert.deepEqual([calm.log, calm.team, calm.more], [[], undefined, undefined]);
    assert.equal(calm.live.m4.state, "working");

    // News about one thing does not bring the lists along again.
    tell(busy.id, { kind: "say", who: "m2", to: "m4", text: "이름순으로 정했습니다." });
    const said = await changes(busy.id, first.seq, first.rev, first.have);
    assert.deepEqual(said.log.map((e) => e.text), ["이름순으로 정했습니다."]);
    assert.equal(said.team!.title, busy.title);
    assert.equal(mobileTeamLists.some((name) => name in said.team!), false);
    assert.equal(said.have, first.have);
    busy.tasks[2].state = "done";
    tell(busy.id, { kind: "task", who: "m4", what: "done", ref: "T3", text: "모두 같습니다." });
    const finished = await changes(busy.id, said.seq, said.rev, said.have);
    assert.equal(finished.team!.tasks!.find((t) => t.id === "T3")!.state, "done");
    assert.deepEqual(mobileTeamLists.filter((name) => name in finished.team!), ["tasks"]);
    assert.notEqual(finished.have, said.have);

    // After a long sleep the phone gets the newest part and hears of the gap.
    for (let n = 1; n <= 260; n++) log(busy.id).push({ seq: log(busy.id).length + 1, at: n, kind: "say", who: "m1", to: "all", text: `말 ${n}` });
    touch(busy.id);
    const woken = await changes(busy.id, finished.seq, finished.rev, finished.have);
    assert.deepEqual([woken.log.length, woken.log.at(-1)!.text, woken.more], [60, "말 260", true]);
    const seqs: number[] = woken.log.map((e) => e.seq);
    for (let more = true; more; ) {
      const reply = await f.http(`/mobile-api/teams/${busy.id}/log?before=${seqs[0]}`, undefined, { cookie });
      const page = (await reply.json()) as { log: TeamEvent[]; more: boolean };
      assert.ok(page.log.length <= 60);
      assert.equal(page.log.some((e) => e.kind === "turn"), false);
      seqs.unshift(...page.log.map((e) => e.seq));
      more = page.more;
    }
    assert.deepEqual(seqs, log(busy.id).filter((e) => e.kind !== "turn").map((e) => e.seq));

    assert.equal((await f.http(`/mobile-api/teams/${busy.id}/changes?after=x`, undefined, { cookie })).status, 400);
    const unknown = await f.http(`/mobile-api/teams/${randomUUID()}/changes`, undefined, { cookie });
    assert.deepEqual([unknown.status, (await unknown.json()).error], [404, "팀을 찾을 수 없습니다."]);
  } finally {
    await f.close();
  }
});

test("a large team stays small on the way to the phone", async () => {
  const f = await mobileFixture();
  try {
    const { cookie } = await phone(f);
    const { busy } = f.teams();
    const team: Team = {
      ...busy,
      members: Array.from({ length: 16 }, (_, n) => ({ ...busy.members[n % 5], id: `m${n}` })),
      tasks: Array.from({ length: 60 }, (_, n) => ({ ...busy.tasks[n % 5], id: `T${n}` })),
      opinions: Array.from({ length: 40 }, (_, n) => ({ ...busy.opinions[n % 3], id: `O${n}` })),
    };
    const found = { team, log: [], seq: 900, rev: 5, live: {} };
    const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
    const all = changesForPhone(found, 900);
    assert.ok(size(all) < size(found) / 2, `${size(all)} of ${size(found)}`);
    const news = changesForPhone(found, 900, all.have);
    assert.ok(size(news) < 1500, `${size(news)} without news in the lists`);

    const path = `/mobile-api/teams/${busy.id}/changes`;
    const raw = Buffer.from(await (await f.http(path, undefined, { cookie })).arrayBuffer());
    const packed = await f.http(path, undefined, { cookie, "accept-encoding": "gzip" });
    assert.equal(packed.headers.get("content-encoding"), "gzip");
    assert.equal(packed.headers.get("cache-control"), "no-store");
    const bytes = Buffer.from(await packed.arrayBuffer());
    assert.deepEqual(JSON.parse(gunzipSync(bytes).toString()), JSON.parse(raw.toString()));
    assert.ok(bytes.length < raw.length / 2, `${bytes.length} of ${raw.length}`);
  } finally {
    await f.close();
  }
});

test("the phone speaks, answers, pauses and says what it has seen", async () => {
  const f = await mobileFixture();
  try {
    const { post, changes } = await phone(f);
    const { busy, asked, log } = f.teams();
    const { id } = busy;
    const message = { to: "m2", text: " 급하지 않아요 ", key: randomUUID() };
    assert.deepEqual(await post(`${id}/say`, message), { status: 200, body: { ok: true } });
    // The same message sent again after a lost answer arrives once.
    assert.equal((await post(`${id}/say`, message)).status, 200);
    assert.deepEqual(log(id).filter((e) => e.text === "급하지 않아요").map((e) => [e.who, e.to]), [["user", "m2"]]);
    const long = await post(`${id}/say`, { ...message, key: randomUUID(), text: "가".repeat(8001) });
    assert.equal(long.status, 400);
    assert.equal((await post(`${id}/say`, { to: "m99", text: "누구?" })).status, 404);

    assert.equal((await post(`${id}/questions/Q1`, { answer: "이번만 허용" })).status, 200);
    const { questions } = (await changes(id)).team!;
    assert.deepEqual(questions!.map((q) => q.state), ["answered", "open"]);
    assert.deepEqual([questions![0].part, questions![0].detail], [busy.questions[0].part, undefined], "what was held back is enough afterwards");
    const late = await post(`${id}/questions/Q1`, { answer: "거절" });
    assert.deepEqual(late, { status: 409, body: { error: "이미 답했습니다." } });

    for (const [action, status] of [["pause", "paused"], ["pause", "paused"], ["resume", "working"]] as const) {
      assert.equal((await post(`${id}/control`, { action })).status, 200);
      assert.equal((await changes(id)).team!.status, status);
    }
    assert.equal((await post(`${id}/control`, { action: "finish" })).status, 200);
    assert.equal((await changes(id)).team!.phase, "wrap");
    assert.equal((await post(`${id}/control`, { action: "delete" })).status, 400);
    assert.equal((await post(`${id}/seen`, { seq: 34 })).status, 200);
    assert.equal((await changes(id)).team!.seen, 34);
    assert.deepEqual(asked.filter(([name]) => name !== "control"), [
      ["say", id, { ...message, text: "급하지 않아요" }],
      ["say", id, { ...message, text: "급하지 않아요" }],
      ["say", id, { to: "m99", text: "누구?" }],
      ["answer", id, "Q1", "이번만 허용"],
      ["answer", id, "Q1", "거절"],
      ["seen", id, 34],
    ]);
  } finally {
    await f.close();
  }
});

test("a change of a team reaches an open phone by itself", async () => {
  const f = await mobileFixture();
  try {
    const { cookie } = await phone(f);
    const { busy, teams } = f.teams();
    const socket = new WebSocket(f.url.replace("http", "ws") + "/mobile-ws", {
      headers: { cookie, origin, host: new URL(origin).host },
    });
    await once(socket, "message");
    const next = once(socket, "message");
    teams.answer(busy.id, "Q1", "거절");
    const { type, state } = JSON.parse(String((await next)[0])) as { type: string; state: MobileState };
    assert.equal(type, "state");
    assert.deepEqual(state.teams!.teams[0].asking.map((q) => q.id), ["Q2"]);
    socket.terminate();
  } finally {
    await f.close();
  }
});

test("a team's notice opens the team and tells the lock screen nothing about it", async (t) => {
  const f = await mobileFixture();
  try {
    const cookie = await f.pair();
    const sent: { title: string; body: string; url: string; tag: string }[] = [];
    t.mock.method(webpush, "sendNotification", async (_: unknown, payload: string) => {
      sent.push(JSON.parse(payload));
      return { statusCode: 201, body: "", headers: {} };
    });
    // Reading the settings makes the key that a push needs.
    await f.http("/mobile-api/push", undefined, { cookie });
    await f.http(
      "/mobile-api/push",
      { endpoint: "https://web.push.apple.com/fixture", keys: { p256dh: "a".repeat(87), auth: "a".repeat(22) } },
      { cookie },
    );
    const { busy } = f.teams();
    f.gateway.teamNotice(busy.id, "question", "Q1");
    f.gateway.teamNotice(busy.id, "question", "Q1");
    f.gateway.teamNotice(busy.id, "question", "Q2");
    f.gateway.teamNotice(busy.id, "done", "41");
    f.gateway.teamNotice(busy.id, "stopped", "42");
    await delay(10);
    assert.equal(sent.length, 5);
    for (const notice of sent) {
      assert.equal(notice.url, `/mobile/?team=${busy.id}`);
      assert.doesNotMatch(notice.title + notice.body, /검색|마루|바다|rm|Q\d/);
    }
    // The same news twice replaces itself on the phone; other news does not.
    assert.equal(sent[0].tag, sent[1].tag);
    assert.equal(new Set(sent.map((n) => n.tag)).size, 4);
    assert.deepEqual(
      [sent[0], sent[3], sent[4]].map(({ title, body }) => `${title}: ${body}`),
      ["팀: 답을 기다립니다.", "팀: 끝났습니다.", "팀: 멈췄습니다."],
    );

    await f.gateway.stop();
    f.gateway.teamNotice(busy.id, "done", "43");
    await delay(10);
    assert.equal(sent.length, 5, "a gateway that is off sends nothing");
  } finally {
    await f.close();
  }
});

test("a phone hears of a team only when its list changes", async () => {
  const f = await mobileFixture();
  const { cookie } = await phone(f);
  const { busy, tell, touch } = f.teams();
  const socket = new WebSocket(`${f.url.replace("http", "ws")}/mobile-ws`, { headers: { cookie, origin, host: new URL(origin).host } });
  try {
    const states: MobileState[] = [];
    socket.on("message", (data) => {
      const message = JSON.parse(String(data));
      if (message.type === "state") states.push(message.state);
    });
    await once(socket, "open");
    f.gateway.changed();
    await delay(250);
    const before = states.length;
    // Minutes of work, which are for the open page alone.
    for (let n = 0; n < 4; n++) {
      tell(busy.id, { kind: "say", who: "m2", to: "all", text: `${n}` });
      await delay(130);
    }
    assert.equal(states.length, before);
    busy.line = "이제 확인만 남았습니다.";
    touch(busy.id);
    await delay(250);
    assert.equal(states.length, before + 1);
    assert.equal(states.at(-1)!.teams!.teams[0].line, busy.line);
  } finally {
    socket.terminate();
    await f.close();
  }
});
