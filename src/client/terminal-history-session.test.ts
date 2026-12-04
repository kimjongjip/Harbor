import test from "node:test";
import assert from "node:assert/strict";
import headless from "@xterm/headless";
import type { Terminal } from "@xterm/xterm";
import {
  codexFooterTitle,
  codexScreenText,
  codexWorking,
  recoverTerminalHistorySession,
  verifyTerminalHistorySession,
} from "./terminal-history-session";

const id = "11111111-2222-4333-8444-555555555555";
const other = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const title = "공유 대화 표시 확인";
const question = "Summarize the cache experiment and tell me which layer to pick first.";
const answer =
  "The completed answer belongs to this synthetic conversation, with enough distinct text to verify the native screen before reading saved history.";
const status = (label: string) => `  GPT-6-Astra xhigh · ~/fixture · ${label}`;
const shortcuts = "  ← for agents · ? for shortcuts                     ⚠ 1 warning · f2 to view";

/** A Codex 0.17x screen: transcript at the top, "Worked for", the composer
 * with a draft on row 41, the status line on 43 and the hints on 44. */
function screen() {
  const native = new headless.Terminal({ cols: 253, rows: 44, allowProposedApi: true });
  const write = (data: string) => new Promise<void>((done) => native.write(data, done));
  const seed = (
    transcript = `› ${question}\r\n\r\n• ${answer}`,
    { label = title, last = shortcuts, line = status(label), draft = "UNSENT DRAFT", worked = "  Worked for 1m 2s" } = {},
  ) =>
    write(
      `\x1b[?1049h\x1b[?2004h\x1b[2J\x1b[H${transcript}\x1b[38;1H${worked}\x1b[41;1H› ${draft}\x1b[43;1H${line}\x1b[44;1H${last}\x1b[41;15H`,
    );
  return { native, term: native as unknown as Terminal, seed, write };
}
type Item = { id: string; kind: string; text: string; turnId?: string; phase?: string; turnStatus?: string };
function thread(threadId = id, extra: Record<string, unknown> = {}) {
  return {
    id: threadId,
    hostId: "fixture",
    title,
    provider: "codex",
    cwd: "/fixture",
    preview: "",
    source: "cli",
    active: false,
    updatedAt: 10,
    ...extra,
  };
}
const said = (text = answer, prompt = question): Item[] => [
  { id: "q", kind: "user", text: prompt, turnId: "one", turnStatus: "completed" },
  { id: "a", kind: "assistant", text, turnId: "one", phase: "final_answer", turnStatus: "completed" },
];
/** A fixture history: listed threads and each one's saved messages. */
function store(threads: ReturnType<typeof thread>[], items: Record<string, Item[]>, nextCursor: string | null = null) {
  const reads: string[] = [];
  const read = async <T,>(path: string): Promise<T> => {
    reads.push(path);
    const match = /\/history\/([^?]+)\?/.exec(path);
    if (!match) return { data: threads, nextCursor } as T;
    const threadId = decodeURIComponent(match[1]);
    const listed = threads.find((t) => t.id === threadId)!;
    return { thread: listed, items: items[threadId], nextCursor: null } as T;
  };
  return { read, reads };
}
const search = (path: string) => new URL(path, "https://fixture.test").searchParams.get("search");

test("the footer title is read with or without a draft, and nothing else is a footer", async () => {
  const f = screen();
  try {
    await f.seed();
    assert.equal(codexFooterTitle(f.term), title, "empty composer: shortcuts hint");
    await f.seed(undefined, { last: `${" ".repeat(200)}⚠ 1 warning · f2 to view` });
    assert.equal(codexFooterTitle(f.term), title, "draft: Codex hides the shortcuts hint");
    await f.seed(undefined, { last: "" });
    assert.equal(codexFooterTitle(f.term), title, "draft without a warning: nothing below");
    await f.seed(undefined, { line: "", last: "  tab to queue message    ⚠ 1 warning · f2 to view" });
    assert.equal(codexFooterTitle(f.term), null, "draft during a turn: the queue hint replaces it");
    await f.seed(undefined, { label: "Main [default]" });
    assert.equal(codexFooterTitle(f.term), "", "no title yet, the agent label only");
    await f.seed(undefined, { line: "  GPT-6-Astra xhigh · ~/fixture", last: "  ? for shortcuts" });
    assert.equal(codexFooterTitle(f.term), "");
    await f.seed(undefined, { label: "공유…" });
    assert.equal(codexFooterTitle(f.term), "", "a clipped title too short to search for");
    // Codex 0.17x: the active agent after the title, goal states beside the hints.
    const prefix = "/home/fixture/project/docs/research/state.md 읽고";
    for (const goal of ["", "Goal paused (/goal resume) · ", "Goal stalled (/goal resume) · ", "Goal hit usage limits (/goal resume) · ", "Pursuing goal (12m) · "]) {
      await f.seed(undefined, { label: `${prefix}… · Main [default]`, last: `  ← for agents · ? for shortcuts     ${goal}⚠ 1 warning · f2 to view` });
      assert.equal(codexFooterTitle(f.term), prefix + "…", goal || "no goal");
      await f.seed(undefined, { label: `${prefix}… · Main [default]`, last: `${" ".repeat(150)}${goal}⚠ 1 warning · f2 to view` });
      assert.equal(codexFooterTitle(f.term), prefix + "…", `${goal || "no goal"} with a draft`);
    }
    await f.seed(undefined, { label: `${title} · Main [default]` });
    assert.equal(codexFooterTitle(f.term), title);
    // Unknown text beside the hints, or quoted text instead of the status line.
    await f.seed(undefined, { last: "  ← for agents · ? for shortcuts     Goal: rewrite everything now ⚠ 1 warning · f2 to view" });
    assert.equal(codexFooterTitle(f.term), null);
    await f.seed(undefined, { line: "  Quoted model and conversation title" });
    assert.equal(codexFooterTitle(f.term), null);
    // A disabled parser or the shell is not a live Codex screen.
    await f.seed();
    await f.write("\x1b[?2004l");
    assert.equal(codexFooterTitle(f.term), undefined);
    await f.seed();
    await f.write("\x1b[?1049l");
    assert.equal(codexFooterTitle(f.term), undefined);
    assert.equal(codexScreenText(f.term), undefined);
  } finally {
    f.native.dispose();
  }
});

test("a finished answer ending in links, read while a draft hides the shortcuts, picks its own conversation", async () => {
  // The reported screen: the turn ended, the user is typing the next message,
  // the answer ends with Markdown links shown as their labels, and another
  // conversation opened with the same message shares the clipped title.
  const f = screen();
  const prefix = "/home/fixture/project/docs/research/state.md 읽고";
  const linked =
    "**캐시 실험을 서버 1–4에 모두 등록했습니다.** 마지막 확인 때 예비 실행은 120건 중 80건이 끝났고, 전체 실행은 각 서버의 예비 실행이 끝나기를 기다리고 있습니다. 아직 어느 설정이 가장 빠른지 말할 결과는 없습니다. [실행 목록](/data/fixture/run/manifest.json) · [진행 상태](/data/fixture/run/status.json)";
  const printed =
    "• 캐시 실험을 서버 1–4에 모두 등록했습니다. 마지막 확인 때 예비 실행은 120건 중 80건이 끝났고, 전체 실행은\r\n  각 서버의 예비 실행이 끝나기를 기다리고 있습니다. 아직 어느 설정이 가장 빠른지 말할 결과는 없습니다. 실행 목록 · 진행 상태";
  const mine = thread(id, { title: `${prefix} 다음 실험을 정리해 줘`, updatedAt: 20 });
  const theirs = thread(other, { title: `${prefix} 발표 자료를 정리해 줘`, updatedAt: 30 });
  const h = store([mine, theirs], {
    [id]: [...said(linked, "표본이 너무 적은 거 아니야? 검증용도 전부 돌려야 하는 거 아닌가?")],
    [other]: said("A slide outline from the other conversation that shares the clipped title but not this screen."),
  });
  try {
    await f.seed(`› 표본이 너무 적은 거 아니야? 검증용도 전부 돌려야 하는 거 아닌가?\r\n\r\n${printed}`, {
      label: `${prefix}… · Main [default]`,
      last: `${" ".repeat(200)}⚠ 1 warning · f2 to view`,
      draft: "다음에는 서버 사용률을 더 높일 방법을 찾아 줘",
      worked: "  Worked for 5m 39s • 2:31 PM",
    });
    const footer = codexFooterTitle(f.term);
    assert.equal(footer, prefix + "…");
    assert.equal(await recoverTerminalHistorySession(f.term, "fixture", footer!, h.read), id);
    assert.equal(search(h.reads[0]), prefix);
    assert.equal(h.reads.length, 3, "the search and both same-titled conversations");
    // Only the answer's last line is left on the screen: its link labels.
    await f.seed(`  각 서버의 예비 실행이 끝나기를 기다리고 있습니다. 아직 어느 설정이 가장 빠른지 말할 결과는 없습니다. 실행 목록 · 진행 상태`, {
      label: `${prefix}… · Main [default]`,
      last: `${" ".repeat(200)}⚠ 1 warning · f2 to view`,
    });
    assert.equal(await recoverTerminalHistorySession(f.term, "fixture", footer!, h.read), id);
  } finally {
    f.native.dispose();
  }
});

test("a running turn is recognized by its prompt and progress notes, not only by a finished answer", async () => {
  // The previous answer has scrolled away; the saved history reports the
  // running turn as interrupted and already holds its prompt and notes.
  const f = screen();
  const prompt = "Keep the workers busy, then report which setting is fastest once the numbers are in.";
  const note = "Checking how busy each worker is before adding more jobs to the queue.";
  const items: Item[] = [
    ...said(),
    { id: "q2", kind: "user", text: prompt, turnId: "two", turnStatus: "interrupted" },
    { id: "c2", kind: "assistant", text: note, turnId: "two", phase: "commentary", turnStatus: "interrupted" },
  ];
  const h = store([thread()], { [id]: items });
  try {
    await f.seed(`› ${prompt}\r\n\r\n• ${note}\r\n\r\n• Ran check --long\r\n  └ step 1\r\n  └ step 2`, {
      worked: "• Working (1m 51s • esc to interrupt)",
    });
    assert.equal(codexWorking(f.term), true);
    assert.equal(await recoverTerminalHistorySession(f.term, "fixture", title, h.read), id);
    // Only command output on the screen: nothing to tell it by.
    await f.seed("• Ran check --long\r\n  └ step 1\r\n  └ step 2\r\n  └ step 3 of a long run with output", {
      worked: "• Working (3m 2s • esc to interrupt)",
    });
    assert.equal(await recoverTerminalHistorySession(f.term, "fixture", title, h.read), undefined);
    await f.write("\x1b[?1049l");
    assert.equal(codexWorking(f.term), false, "the shell is not a running turn");
  } finally {
    f.native.dispose();
  }
});

test("same-titled conversations: only the one whose recent messages are on the screen", async () => {
  const f = screen();
  try {
    await f.seed();
    // Another conversation opened with the same message ended elsewhere.
    let h = store([thread(other, { updatedAt: 30 }), thread()], {
      [id]: said(),
      [other]: said("A different completed answer that the other same-named conversation ended with, long enough to compare."),
    });
    assert.equal(await recoverTerminalHistorySession(f.term, "fixture", title, h.read), id);
    assert.equal(h.reads.length, 3);
    // A fork that still ends where its source does cannot be told apart.
    h = store([thread(other), thread()], { [id]: said(), [other]: said() });
    assert.equal(await recoverTerminalHistorySession(f.term, "fixture", title, h.read), undefined);
    // A fork that went on elsewhere: what is on the screen is only this one's.
    h = store([thread(other), thread()], {
      [id]: said(),
      [other]: [...said().slice(0, 1), { id: "x", kind: "assistant", text: "The fork answered the same question in a completely different way, at length.", phase: "final_answer", turnStatus: "completed" }],
    });
    assert.equal(await recoverTerminalHistorySession(f.term, "fixture", title, h.read), id);
    // A crowd: only the six most recently updated are read.
    const crowd = Array.from({ length: 9 }, (_, n) => thread(`${n}aaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee`, { updatedAt: n }));
    h = store([...crowd, thread(id, { updatedAt: 99 })], {
      [id]: said(),
      ...Object.fromEntries(crowd.map((t) => [t.id, said(`Answer number ${t.id} that is nowhere on this screen, long enough to compare.`)])),
    });
    assert.equal(await recoverTerminalHistorySession(f.term, "fixture", title, h.read), id);
    assert.equal(h.reads.length, 7);
  } finally {
    f.native.dispose();
  }
});

test("a draft, short replies, old messages or a thin screen never pick a conversation", async () => {
  const f = screen();
  try {
    // The saved answer is only in the composer draft.
    await f.seed("• Something unrelated that the CLI printed here, long enough to be compared with saved text.", { draft: answer });
    let h = store([thread()], { [id]: said() });
    assert.equal(await recoverTerminalHistorySession(f.term, "fixture", title, h.read), undefined);
    // Short messages are not proof.
    await f.seed("› ok\r\n\r\n• Done.");
    h = store([thread()], { [id]: said("Done.", "ok") });
    assert.equal(await recoverTerminalHistorySession(f.term, "fixture", title, h.read), undefined);
    // Only a message from long ago matches: the screen shows something newer.
    await f.seed();
    const later = Array.from({ length: 8 }, (_, n): Item => ({
      id: `later${n}`,
      kind: n % 2 ? "assistant" : "user",
      text: `A newer message number ${n} in this conversation that the screen does not show at all.`,
    }));
    h = store([thread()], { [id]: [...said(), ...later] });
    assert.equal(await recoverTerminalHistorySession(f.term, "fixture", title, h.read), undefined);
    // Too little text on the screen: nothing is read.
    await f.seed("› hi");
    h = store([thread()], { [id]: said() });
    assert.equal(await recoverTerminalHistorySession(f.term, "fixture", title, h.read), undefined);
    assert.equal(h.reads.length, 0);
  } finally {
    f.native.dispose();
  }
});

test("listing and detail errors, and a footer that changes while reading, fail closed", async () => {
  const f = screen();
  try {
    await f.seed();
    for (const edit of [
      (t: any[]) => (t[0].hostId = "foreign"),
      (t: any[]) => (t[0].provider = "claude"),
      (t: any[]) => (t[0].id = "not-a-session-id"),
    ]) {
      const threads = [thread()];
      edit(threads);
      const h = store(threads, { [threads[0].id]: said() });
      assert.equal(await recoverTerminalHistorySession(f.term, "fixture", title, h.read), undefined);
    }
    // More same-titled conversations than one page.
    let h = store([thread()], { [id]: said() }, "more");
    assert.equal(await recoverTerminalHistorySession(f.term, "fixture", title, h.read), undefined);
    // A detail for another thread, host or title.
    for (const swap of [{ id: other }, { hostId: "foreign" }, { title: "Other title" }]) {
      const read = async <T,>(path: string): Promise<T> =>
        (path.includes(`/${id}?`) ? { thread: thread(id, swap), items: said(), nextCursor: null } : { data: [thread()], nextCursor: null }) as T;
      assert.equal(await recoverTerminalHistorySession(f.term, "fixture", title, read), undefined);
    }
    // The CLI moved to another conversation while its history was loading.
    h = store([thread()], { [id]: said() });
    const read = async <T,>(path: string): Promise<T> => {
      if (path.includes(`/${id}?`)) await f.seed(undefined, { label: "Changed conversation" });
      return h.read<T>(path);
    };
    assert.equal(await recoverTerminalHistorySession(f.term, "fixture", title, read), undefined);
  } finally {
    f.native.dispose();
  }
});

test("without a title on the footer, recent conversations in the terminal's folder are compared", async () => {
  const f = screen();
  try {
    await f.seed(undefined, { label: "Main [default]" });
    assert.equal(codexFooterTitle(f.term), "");
    const h = store(
      [
        thread(other, { title: "Unrelated", cwd: "/elsewhere", updatedAt: 50 }),
        thread(id, { title: "Named elsewhere", updatedAt: 40 }),
        thread("bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee", { title: "Older here", updatedAt: 30 }),
      ],
      {
        [id]: said(),
        "bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee": said("An older conversation in the same folder that ended with a different answer."),
      },
    );
    assert.equal(await recoverTerminalHistorySession(f.term, "fixture", "", h.read, "/fixture"), id);
    assert.equal(search(h.reads[0]), null, "no search term");
    assert.ok(!h.reads.some((path) => path.includes(other)), "a conversation in another folder is not read");
  } finally {
    f.native.dispose();
  }
});

test("a found conversation is checked against the screen when a turn ends", async () => {
  const f = screen();
  const h = store([thread()], { [id]: said() });
  try {
    await f.seed();
    assert.equal(await verifyTerminalHistorySession(f.term, "fixture", id, h.read), true);
    // Codex moved to another conversation and printed plenty of it.
    const elsewhere = Array.from({ length: 6 }, (_, n) => `• Another conversation's line ${n}, talking about something else entirely and at some length.`).join("\r\n");
    await f.seed(elsewhere, { label: "Main [default]" });
    assert.equal(await verifyTerminalHistorySession(f.term, "fixture", id, h.read), false);
    // A nearly empty screen cannot tell.
    await f.seed("› new", { label: "Main [default]" });
    assert.equal(await verifyTerminalHistorySession(f.term, "fixture", id, h.read), undefined);
  } finally {
    f.native.dispose();
  }
});
