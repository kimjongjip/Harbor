import test from "node:test";
import assert from "node:assert/strict";
import headless from "@xterm/headless";
import type { Terminal } from "@xterm/xterm";
import {
  codexHistoryTitle,
  codexStatusTitle,
  codexWorking,
  recoverTerminalHistorySession,
} from "./terminal-history-session";

const id = "11111111-2222-4333-8444-555555555555";
const title = "공유 대화 표시 확인";
const answer =
  "The completed answer belongs to this synthetic conversation, with enough distinct text to verify the native screen before reading saved history.";
function screen(text = answer, name = title) {
  const native = new headless.Terminal({
    cols: 253,
    rows: 44,
    allowProposedApi: true,
  });
  const seed = async (value = text, label = name) =>
    new Promise<void>((done) =>
      native.write(
        `\x1b[?1049h\x1b[?2004h\x1b[2J\x1b[H${value}\x1b[38;1H  Worked for 1m 2s\x1b[41;1H› UNSENT DRAFT\x1b[43;1H  GPT-6-Astra xhigh · ~ · ${label}\x1b[44;1H  ← for agents · ? for shortcuts                     ⚠ 1 warning · f2 to view\x1b[41;15H`,
        done,
      ),
    );
  return { native, term: native as unknown as Terminal, seed };
}
function history(text = answer) {
  const thread = {
    id,
    hostId: "fixture",
    title,
    provider: "codex",
    cwd: "/fixture",
    preview: "",
    source: "cli",
    active: false,
    updatedAt: 1,
  };
  return {
    page: { data: [thread], nextCursor: null },
    detail: {
      thread,
      items: [
        {
          id: "a",
          kind: "assistant",
          text,
          turnId: "turn",
          phase: "final_answer",
          turnStatus: "completed",
        },
      ],
      nextCursor: null,
    },
  };
}
test("shared Codex history recovers from a unique title and a completed native answer", async () => {
  const f = screen(),
    h = history(),
    requests: string[] = [];
  try {
    await f.seed();
    assert.equal(codexHistoryTitle(f.term), title);
    const before = f.native.buffer.active.getLine(40)?.translateToString(true);
    const result = await recoverTerminalHistorySession(
      f.term,
      "fixture",
      title,
      async <T>(path: string) => {
        requests.push(path);
        return (path.includes(`/${id}?`) ? h.detail : h.page) as T;
      },
    );
    assert.equal(result, id);
    assert.equal(requests.length, 2);
    assert.equal(
      new URL(requests[0], "https://fixture.test").searchParams.get("search"),
      title,
    );
    assert.equal(
      f.native.buffer.active.getLine(40)?.translateToString(true),
      before,
    );
    assert.equal(f.native.cols, 253);
  } finally {
    f.native.dispose();
  }
});
test("a quoted footer, shell, disabled parser or short clipped title never starts recovery", async () => {
  const f = screen();
  try {
    await f.seed(answer, title + "…");
    assert.equal(codexHistoryTitle(f.term), undefined);
    await f.seed();
    await new Promise<void>((done) => f.native.write("\x1b[?2004l", done));
    assert.equal(codexHistoryTitle(f.term), undefined);
    await f.seed();
    await new Promise<void>((done) => f.native.write("\x1b[?1049l", done));
    assert.equal(codexHistoryTitle(f.term), undefined);
    await f.seed();
    await new Promise<void>((done) =>
      f.native.write(
        "\x1b[43;1H\x1b[2K  Quoted model and conversation title",
        done,
      ),
    );
    assert.equal(codexHistoryTitle(f.term), undefined);
  } finally {
    f.native.dispose();
  }
});
test("goal and warning footer recovers a unique clipped title only with the matching answer", async () => {
  const f = screen(),
    h = history();
  const prefix = "A shared conversation with a long title";
  const full = prefix + " about rendering";
  const paint = async (ending: string) => {
    await f.seed(answer, prefix + ending);
    await new Promise<void>((done) =>
      f.native.write(
        "\x1b[44;1H\x1b[2K  ← for agents · ? for shortcuts     Goal achieved (6h 40m) · ⚠ 1 warning · f2 to view\x1b[41;15H",
        done,
      ),
    );
  };
  try {
    h.detail.thread.title = full;
    for (const ending of ["…", "..."]) {
      await paint(ending);
      assert.equal(codexHistoryTitle(f.term), prefix + ending);
      const resolve = () =>
        recoverTerminalHistorySession(
          f.term,
          "fixture",
          prefix + ending,
          async <T>(path: string) => {
            if (path.includes(id)) return h.detail as T;
            assert.equal(
              new URL(path, "https://fixture.test").searchParams.get("search"),
              prefix,
            );
            return h.page as T;
          },
        );
      assert.equal(await resolve(), id);
      h.page.data.push({ ...h.detail.thread, title: prefix + " elsewhere" });
      assert.equal(await resolve(), undefined);
      h.page.data.pop();
      h.detail.items[0].text = "Foreign answer ".repeat(20);
      assert.equal(await resolve(), undefined);
      h.detail.items[0].text = answer;
    }
  } finally {
    f.native.dispose();
  }
});
test("duplicates, unread pages, wrong host/provider/ID, and foreign details fail closed", async () => {
  const f = screen();
  try {
    await f.seed();
    for (const edit of [
      (h: any) =>
        h.page.data.push({
          ...h.page.data[0],
          id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
        }),
      (h: any) => (h.page.nextCursor = "more"),
      (h: any) => (h.page.data[0].hostId = "foreign"),
      (h: any) => (h.page.data[0].provider = "claude"),
      (h: any) => (h.page.data[0].id = "not-a-session-id"),
      (h: any) =>
        (h.detail.thread = {
          ...h.detail.thread,
          id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
        }),
      (h: any) => (h.detail.thread = { ...h.detail.thread, hostId: "foreign" }),
      (h: any) =>
        (h.detail.thread = { ...h.detail.thread, title: "Other title" }),
    ]) {
      const h = history();
      edit(h);
      assert.equal(
        await recoverTerminalHistorySession(
          f.term,
          "fixture",
          title,
          async <T>(path: string) =>
            (path.includes(`/${id}?`) ? h.detail : h.page) as T,
        ),
        undefined,
      );
    }
  } finally {
    f.native.dispose();
  }
});
test("same-named conversations recover only the one whose answer is on the screen", async () => {
  // Codex names a thread after the start of its first message, so every
  // conversation opened with the same text shows the same footer title.
  const f = screen();
  const other = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const make = (otherAnswer: string) => {
    const mine = history(),
      theirs = history(otherAnswer);
    theirs.detail.thread = { ...theirs.detail.thread, id: other };
    return {
      page: { data: [{ ...theirs.detail.thread }, mine.page.data[0]], nextCursor: null as string | null },
      details: { [id]: mine.detail, [other]: theirs.detail } as Record<string, unknown>,
    };
  };
  const run = (h: ReturnType<typeof make>, reads: string[] = []) =>
    recoverTerminalHistorySession(f.term, "fixture", title, async <T>(path: string) => {
      reads.push(path);
      const thread = /\/history\/([^?]+)\?/.exec(path)?.[1];
      return (thread ? h.details[decodeURIComponent(thread)] : h.page) as T;
    });
  try {
    await f.seed();
    const reads: string[] = [];
    assert.equal(
      await run(
        make("A different completed answer that the other same-named conversation ended with, long enough to compare."),
        reads,
      ),
      id,
    );
    assert.equal(reads.length, 3);
    // A fresh fork ending in the same answer cannot be told apart.
    assert.equal(await run(make(answer)), undefined);
    // A crowd of same-named conversations is not read at all.
    const crowd = make("Another long completed answer that is nowhere on this screen at all, for the crowd case.");
    crowd.page.data = Array.from({ length: 7 }, (_, n) => ({
      ...crowd.page.data[1],
      id: `${n}aaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee`,
    }));
    const crowdReads: string[] = [];
    assert.equal(await run(crowd, crowdReads), undefined);
    assert.equal(crowdReads.length, 1);
  } finally {
    f.native.dispose();
  }
});
test("same title without a long completed answer cannot select history or match the draft", async () => {
  const f = screen();
  try {
    await f.seed();
    for (const text of [
      "Done",
      "This is a different completed answer with enough characters to pass the length check, but it is absent from the current native terminal.",
    ]) {
      const h = history(text);
      assert.equal(
        await recoverTerminalHistorySession(
          f.term,
          "fixture",
          title,
          async <T>(path: string) =>
            (path.includes(`/${id}?`) ? h.detail : h.page) as T,
        ),
        undefined,
      );
    }
    const h = history();
    h.detail.items[0].turnStatus = "inProgress";
    assert.equal(
      await recoverTerminalHistorySession(
        f.term,
        "fixture",
        title,
        async <T>(path: string) =>
          (path.includes(`/${id}?`) ? h.detail : h.page) as T,
      ),
      undefined,
    );
    await f.seed("No saved answer here");
    await new Promise<void>((done) =>
      f.native.write(`\x1b[41;1H› ${answer}\x1b[41;3H`, done),
    );
    const complete = history();
    assert.equal(
      await recoverTerminalHistorySession(
        f.term,
        "fixture",
        title,
        async <T>(path: string) =>
          (path.includes(`/${id}?`) ? complete.detail : complete.page) as T,
      ),
      undefined,
    );
  } finally {
    f.native.dispose();
  }
});
test("a native session change while history is loading rejects the late result", async () => {
  const f = screen(),
    h = history();
  try {
    await f.seed();
    const result = await recoverTerminalHistorySession(
      f.term,
      "fixture",
      title,
      async <T>(path: string) => {
        if (path.includes(`/${id}?`)) {
          await f.seed(answer, "Changed conversation");
          return h.detail as T;
        }
        return h.page as T;
      },
    );
    assert.equal(result, undefined);
  } finally {
    f.native.dispose();
  }
});
test("the active agent after the title and a paused goal still recover the conversation", async () => {
  // Codex 0.17x: "GPT-6.2-Astra high · ~/project · <title>… · Main [default]",
  // with "Goal paused (/goal resume)" beside the shortcuts.
  const f = screen(),
    h = history();
  const prefix = "/home/fixture/project/docs/research/state.md 읽고";
  h.detail.thread.title = prefix + " 다음 실험을 정리해 줘";
  h.page.data[0].title = h.detail.thread.title;
  const paint = async (label: string, goal: string) => {
    await f.seed(answer, label);
    await new Promise<void>((done) =>
      f.native.write(
        `\x1b[44;1H\x1b[2K  ← for agents · ? for shortcuts     ${goal}⚠ 1 warning · f2 to view\x1b[41;15H`,
        done,
      ),
    );
  };
  try {
    for (const goal of [
      "",
      "Goal paused (/goal resume) · ",
      "Goal stalled (/goal resume) · ",
      "Goal hit usage limits (/goal resume) · ",
      "Pursuing goal (12m) · ",
    ]) {
      await paint(`${prefix}… · Main [default]`, goal);
      assert.equal(codexHistoryTitle(f.term), prefix + "…", goal || "no goal");
    }
    const searched: string[] = [];
    const result = await recoverTerminalHistorySession(
      f.term,
      "fixture",
      prefix + "…",
      async <T>(path: string) => {
        if (path.includes(`/${id}?`)) return h.detail as T;
        searched.push(new URL(path, "https://fixture.test").searchParams.get("search") || "");
        return h.page as T;
      },
    );
    assert.equal(result, id);
    assert.deepEqual(searched, [prefix]);
    // An agent label with no title is not a title.
    await paint("Main [default]", "");
    assert.equal(codexHistoryTitle(f.term), undefined);
    // A full title keeps its own text.
    await paint(`${title} · Main [default]`, "");
    assert.equal(codexHistoryTitle(f.term), title);
    // Unknown text beside the shortcuts is still not a footer.
    await paint(title, "Goal: rewrite everything now ");
    assert.equal(codexHistoryTitle(f.term), undefined);
  } finally {
    f.native.dispose();
  }
});
test("a typed draft hides Codex's footer hints but the verified title stays readable", async () => {
  // Codex 0.17x: a draft drops "← for agents · ? for shortcuts"; a draft while a
  // task runs shows the queue hint instead of the status line.
  const f = screen();
  const label = `${title} · Main [default]`;
  const bottom = (status: string, last: string) =>
    new Promise<void>((done) =>
      f.native.write(
        `\x1b[43;1H\x1b[2K${status}\x1b[44;1H\x1b[2K${last}\x1b[41;15H`,
        done,
      ),
    );
  try {
    await f.seed(answer, label);
    assert.equal(codexHistoryTitle(f.term), title);
    assert.equal(codexStatusTitle(f.term), title);
    await bottom(`  GPT-6-Astra xhigh · ~ · ${label}`, `${" ".repeat(200)}⚠ 1 warning · f2 to view`);
    assert.equal(codexHistoryTitle(f.term), undefined, "draft: no shortcuts hint");
    assert.equal(codexStatusTitle(f.term), title);
    await bottom("", "  tab to queue message    ⚠ 1 warning · f2 to view");
    assert.equal(codexHistoryTitle(f.term), undefined, "working draft: no status line");
    assert.equal(codexStatusTitle(f.term), null);
    // A conversation without a name yet, with or without the agent label.
    await bottom("  GPT-6-Astra xhigh · ~ · Main [default]", "  ← for agents · ? for shortcuts");
    assert.equal(codexStatusTitle(f.term), "");
    await bottom("  GPT-6-Astra xhigh · ~", "  ? for shortcuts");
    assert.equal(codexStatusTitle(f.term), "");
    // Back at the shell, nothing is a live Codex screen.
    await new Promise<void>((done) => f.native.write("\x1b[?1049l", done));
    assert.equal(codexStatusTitle(f.term), undefined);
  } finally {
    f.native.dispose();
  }
});

test("a long running turn hides the last answer until Codex finishes it", async () => {
  // The real screen: the previous answer scrolled away under command output,
  // and the saved history reports the running turn as interrupted.
  const f = screen();
  const running =
    "• Ran check --long\r\n  └ step 1\r\n  └ step 2\x1b[39;1H• Working (1m 51s • esc to interrupt)";
  const { page, detail } = history();
  const saved = {
    ...detail,
    items: [
      ...detail.items,
      { id: "q2", kind: "user", text: "Run the long check", turnId: "two", turnStatus: "interrupted" },
      { id: "c2", kind: "assistant", text: "Checking the long run.", turnId: "two", phase: "commentary", turnStatus: "interrupted" },
    ],
  };
  const read = async <T,>(path: string) =>
    (path.includes("&search=") ? page : saved) as T;
  try {
    await f.seed(running);
    assert.equal(codexWorking(f.term), true);
    assert.equal(codexHistoryTitle(f.term), title);
    assert.equal(await recoverTerminalHistorySession(f.term, "fixture", title, read), undefined);
    await f.seed(answer);
    assert.equal(codexWorking(f.term), false);
    assert.equal(await recoverTerminalHistorySession(f.term, "fixture", title, read), id);
    await new Promise<void>((done) => f.native.write("\x1b[?1049l", done));
    assert.equal(codexWorking(f.term), false, "the shell is not a running turn");
  } finally {
    f.native.dispose();
  }
});
