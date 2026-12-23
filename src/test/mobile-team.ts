import { randomUUID } from "node:crypto";
import {
  defaultTeamLimits,
  teamPermissionAnswers,
  type Team,
  type TeamChanges,
  type TeamEvent,
  type TeamMember,
  type TeamsState,
  type TeamStatus,
  type TeamTask,
} from "../shared/team";
import type { MobileOperations } from "../server/mobile-gateway";
import { summarize } from "../server/team-rules";

type Told = Omit<TeamEvent, "seq" | "at">;
const minute = 60_000;
const fail = (message: string, status: number) => Object.assign(new Error(message), { status });

const member = (id: string, name: string, role: TeamMember["role"], job: string, more: Partial<TeamMember>): TeamMember => ({
  id,
  name,
  role,
  job,
  duty: `${job} 일을 맡습니다.`,
  provider: "claude",
  animal: "cat",
  outfit: 0,
  state: "asleep",
  place: "own",
  cwd: "/work/shop",
  turns: 3,
  workedMs: 20 * minute,
  tokens: { input: 1000, cached: 500, output: 300 },
  joinedAt: 0,
  addedBy: "m1",
  ...more,
});
const task = (id: string, title: string, state: TeamTask["state"], more: Partial<TeamTask> = {}): TeamTask => ({
  id,
  title,
  detail: `${title}: 어디를 어떻게 하는지 적은 긴 설명입니다. `.repeat(20),
  state,
  after: [],
  by: "m1",
  createdAt: 0,
  ...more,
});

/** What was held back stands near the end of a long command. */
const part = "rm -rf /srv/shop-test/data/products-2024 /srv/shop-test/data/products-2025";
const held = {
  text: "이 명령을 실행해도 될까요? (폴더째 지우기)",
  detail: `cat > bench/README.md <<'EOF'
# 상품 100만 개로 재기

1. 시험 자료를 새로 만든다.
   \`node bench/fill.mjs --count 1000000 --out /srv/shop-test/data/products-large\`
2. 찾는 말 240개를 100번씩 돌린다.
   \`node bench/run.mjs --words bench/words.json --rounds 100 --out bench/large.json\`
3. 중간값과 가장 느린 1%를 적는다.

지난 시험의 상품이 남아 있으면 값이 달라진다. 그래서 먼저 지운다.
EOF
${part} && df -h /srv
node bench/fill.mjs --count 1000000 --out /srv/shop-test/data/products-large`,
  part,
};
const choice = "비슷한 말로도 찾게 하는 일은 이번에 함께 할까요, 아니면 따로 남겨 둘까요?";

/** A team in the middle of its work, with something of everything. */
function busyTeam(now: number): { team: Team; log: TeamEvent[] } {
  const events: [minutesAgo: number, event: Told][] = [
    [96, { kind: "state", who: "harbor", what: "started" }],
    [93, { kind: "note", who: "m1", what: "plan", text: "상품 검색이 느린 까닭부터 재고, 색인을 새로 만든 다음 결과 순서가 그대로인지 확인합니다.\n\n1. 지금 속도 재기\n2. 색인 만들기\n3. 순서가 바뀌지 않는지 확인\n\n**끝난 것으로 보는 기준**: 검사가 통과하고, 검색 100번의 중간값이 80 ms 아래." }],
    [93, { kind: "member", who: "m2", what: "joined" }],
    [93, { kind: "member", who: "m3", what: "joined" }],
    [93, { kind: "member", who: "m4", what: "joined" }],
    [93, { kind: "member", who: "m5", what: "joined" }],
    [92, { kind: "task", who: "m1", what: "added", ref: "T1" }],
    [92, { kind: "task", who: "m1", what: "added", ref: "T2" }],
    [92, { kind: "task", who: "m1", what: "added", ref: "T3" }],
    [91, { kind: "task", who: "m5", what: "started", ref: "T1" }],
    [78, { kind: "task", who: "m5", what: "done", ref: "T1", text: "검색 100번의 중간값은 412 ms입니다. 시간의 91%는 정렬 전에 표 전체를 읽는 데 듭니다. 측정값은 `bench/before.json`에 있습니다." }],
    [77, { kind: "turn", who: "m5", what: "over", ms: 13 * minute, did: { files: 1, commands: 9, reads: 14, searches: 2 } }],
    [70, { kind: "say", who: "m5", to: "all", text: "느린 곳은 `searchProducts()`의 첫 조회입니다. 색인이 없어서 상품 21만 개를 매번 다 읽습니다. 순서를 매기는 부분은 9 ms뿐이니 건드리지 않아도 됩니다." }],
    [66, { kind: "ask", who: "m2", to: "m3", text: "한글 이름은 앞부분만으로 찾아야 하는데, 지금 쓰는 DB의 전문 색인이 두 글자 조각을 지원하나요?" }],
    [61, { kind: "reply", who: "m3", to: "m2", ref: "#14", text: "네. 3.34부터 `trigram` 토큰화가 있고 두 글자는 안 됩니다. 두 글자까지 찾으려면 이름을 두 글자씩 나눈 열을 따로 두어야 합니다. 공식 문서와 직접 돌려 본 결과가 같습니다." }],
    [58, { kind: "opinion", who: "m2", what: "offered", ref: "O1" }],
    [55, { kind: "opinion", who: "m4", what: "against", ref: "O1", text: "상품을 고칠 때마다 두 곳을 써야 해서 어긋날 수 있습니다. 트리거로 묶지 않으면 틀린 결과가 나옵니다." }],
    [52, { kind: "opinion", who: "m2", what: "changed", ref: "O1", text: "맞습니다. 트리거를 같이 넣겠습니다." }],
    [50, { kind: "opinion", who: "m1", what: "kept", ref: "O1", why: "트리거를 넣으면 어긋나지 않고, 다른 방법보다 바꿀 파일이 적습니다." }],
    [49, { kind: "gather", who: "m1", what: "called", ref: "G1", text: "결과 순서가 지금과 같은지 무엇으로 확인할까?" }],
    [45, { kind: "gather", who: "m4", what: "answers", ref: "G1", text: "실제로 많이 찾는 말 200개를 뽑아 앞 20개 결과를 전후로 비교하면 됩니다. 평균만 보면 드문 말에서 틀린 것을 놓칩니다." }],
    [44, { kind: "gather", who: "m3", what: "answers", ref: "G1", text: "한 글자, 오타, 띄어쓰기가 다른 말도 넣어야 합니다." }],
    [41, { kind: "gather", who: "m1", what: "over", ref: "G1", text: "많이 찾는 말 200개와 까다로운 말 40개로 전후를 비교한다." }],
    [40, { kind: "user", who: "user", to: "all", text: "관리자 화면의 검색은 건드리지 말아 주세요." }],
    [39, { kind: "reply", who: "m1", to: "user", ref: "#24", text: "알겠습니다. 상품 목록의 검색만 바꿉니다. 관리자 화면은 확인에서도 뺐습니다." }],
    [38, { kind: "task", who: "m2", what: "started", ref: "T2" }],
    [21, { kind: "check", who: "m2", what: "failed", ref: "C1", code: 1 }],
    [16, { kind: "check", who: "m2", what: "passed", ref: "C2", code: 0 }],
    [14, { kind: "task", who: "m2", what: "done", ref: "T2", text: "색인과 트리거를 넣었습니다. 중간값이 412 ms에서 37 ms로 줄었습니다.", files: ["src/search.ts", "db/017-search.sql"] }],
    [14, { kind: "merge", who: "m2", what: "merged", ref: "T2" }],
    [13, { kind: "task", who: "m4", what: "started", ref: "T3" }],
    [12, { kind: "opinion", who: "m3", what: "offered", ref: "O2" }],
    [9, { kind: "opinion", who: "m4", what: "against", ref: "O2", text: "사전은 계속 손봐야 하고, 지금 느린 것과는 상관이 없습니다." }],
    [7, { kind: "task", who: "m5", what: "blocked", ref: "T4", why: "시험 서버의 저장 공간이 모자라 상품 100만 개를 넣지 못했습니다." }],
    [4, { kind: "say", who: "m4", to: "m1", text: "240개 가운데 238개는 순서까지 같습니다. 나머지 두 개는 점수가 같은 상품끼리 자리가 바뀐 것이라 이름순으로 한 번 더 정하면 됩니다." }],
    [3, { kind: "question", who: "m5", what: "held", ref: "Q1", text: held.text, why: part }],
    [2, { kind: "question", who: "m1", what: "asked", ref: "Q2", text: choice }],
  ];
  const log = events.map(([ago, event], n) => ({ seq: n + 1, at: now - ago * minute, ...event }));
  return {
    log,
    team: {
      id: randomUUID(),
      title: "상품 검색 빠르게",
      goal: "상품 검색이 느립니다. 결과 순서는 그대로 두고 빠르게 만들어 주세요.",
      hostId: "fixture",
      cwd: "/work/shop",
      access: "full",
      copies: true,
      code: { repository: "/work/shop", base: "3f2c1ab", branch: "harbor/shop", shared: "/work/shop-copies/shared", mergedAt: now - 14 * minute },
      status: "working",
      phase: "work",
      limits: defaultTeamLimits(),
      createdAt: now - 97 * minute,
      startedAt: now - 96 * minute,
      updatedAt: now,
      line: "검색은 37 ms로 빨라졌고, 결과 순서가 그대로인지 확인하고 있습니다.",
      members: [
        member("m1", "마루", "leader", "전체 이끌기", { state: "working", turnStartedAt: now - 2 * minute, addedBy: "user" }),
        member("m2", "나래", "maker", "색인 만들기", { waitsFor: "m4", last: "T2를 끝냈습니다. 확인 결과를 기다립니다." }),
        member("m3", "다솔", "researcher", "검색 방법 찾기", { state: "working", turnStartedAt: now - 12 * minute, provider: "codex" }),
        member("m4", "라온", "critic", "결과 순서 확인", { state: "working", task: "T3", turnStartedAt: now - 13 * minute, provider: "codex" }),
        member("m5", "바다", "experimenter", "속도 재기", { waitsFor: "user", last: "시험 서버를 비워도 되는지 물었습니다." }),
      ],
      tasks: [
        task("T1", "지금 속도 재기", "done", { owner: "m5", result: "검색 100번의 중간값은 412 ms입니다. 시간의 91%는 정렬 전에 표 전체를 읽는 데 듭니다." }),
        task("T2", "상품 이름 색인 만들기", "done", { owner: "m2", result: "색인과 트리거를 넣었습니다. 중간값이 412 ms에서 37 ms로 줄었습니다.", files: ["src/search.ts"] }),
        task("T3", "결과 순서가 그대로인지 확인", "doing", { owner: "m4" }),
        task("T4", "상품 100만 개로 재 보기", "blocked", { owner: "m5", why: "시험 서버의 저장 공간이 모자라 상품 100만 개를 넣지 못했습니다." }),
        task("T5", "바뀐 점을 문서에 적기", "open", { after: ["T3"] }),
      ],
      opinions: [
        {
          id: "O1", by: "m2", at: now - 58 * minute, state: "kept", decidedBy: "m1", decidedAt: now - 50 * minute,
          text: "이름을 두 글자씩 나눈 열을 따로 두고 거기에 색인을 만든다.",
          reason: "지금 DB의 색인은 세 글자부터라서 두 글자 상품명을 찾지 못합니다.",
          decision: "트리거를 넣으면 어긋나지 않고, 다른 방법보다 바꿀 파일이 적습니다.",
          stances: [
            { member: "m4", stance: "against", at: now - 55 * minute, text: "상품을 고칠 때마다 두 곳을 써야 해서 어긋날 수 있습니다. 트리거로 묶지 않으면 틀린 결과가 나옵니다." },
            { member: "m2", stance: "changed", at: now - 52 * minute, text: "맞습니다. 트리거를 같이 넣겠습니다." },
          ],
        },
        {
          id: "O2", by: "m3", at: now - 12 * minute, state: "disputed",
          text: "비슷한 말 사전을 만들어 '노트북'으로 '랩톱'도 찾게 한다.",
          reason: "찾는 말 200개 가운데 31개는 결과가 없는데, 그중 19개는 같은 뜻의 다른 말입니다.",
          stances: [{ member: "m4", stance: "against", at: now - 9 * minute, text: "사전은 계속 손봐야 하고, 지금 느린 것과는 상관이 없습니다." }],
        },
        { id: "O3", by: "m4", at: now - 5 * minute, state: "open", text: "점수가 같으면 이름순으로 한 번 더 정한다.", stances: [] },
      ],
      gatherings: [
        { id: "G1", topic: "결과 순서가 지금과 같은지 무엇으로 확인할까?", by: "m1", members: ["m3", "m4"], stage: "over", ready: [], at: now - 49 * minute, endedAt: now - 41 * minute, conclusion: "많이 찾는 말 200개와 까다로운 말 40개로 전후를 비교한다." },
      ],
      questions: [
        { id: "Q1", member: "m5", kind: "permission", state: "open", at: now - 3 * minute, ...held, options: [...teamPermissionAnswers] },
        { id: "Q2", member: "m1", kind: "question", state: "open", at: now - 2 * minute, text: choice, options: ["이번에 함께", "따로 남기기"] },
      ],
      checks: [
        { id: "C1", command: "npm test -- src/search_*_test.ts", by: "m2", startedAt: now - 22 * minute, endedAt: now - 21 * minute, code: 1, tail: "실패한 줄".repeat(300) },
        { id: "C2", command: "npm test", by: "m2", startedAt: now - 17 * minute, endedAt: now - 16 * minute, code: 0, tail: "ok" },
      ],
      check: "npm test",
      usage: [],
      seq: log.length,
      rev: 100,
      seen: 30,
    },
  };
}

function finishedTeam(now: number, endedAgo: number, title: string, status: "done" | "stopped" = "done") {
  const { team, log } = busyTeam(now - endedAgo);
  const at = now - endedAgo;
  const told: Told[] = [
    { kind: "finish", who: "m1", what: "proposed", text: "결과를 냅니다." },
    { kind: "verdict", who: "m4", what: "pass", text: "측정 파일의 숫자를 다시 계산해 보았고 결과에 적힌 값과 같습니다." },
    { kind: "question", who: "m5", what: "unanswered", ref: "Q1", text: held.text, why: part },
    { kind: "question", who: "m1", what: "unanswered", ref: "Q2", text: choice },
    { kind: "state", who: "harbor", what: status },
  ];
  log.push(...told.map((event, n) => ({ seq: log.length + n + 1, at, ...event })));
  Object.assign(team, {
    title,
    status,
    endedAt: at,
    updatedAt: at,
    line: undefined,
    seq: log.length,
    seen: log.length,
    tasks: team.tasks.map((t) => ({ ...t, state: "done", result: t.result || "마쳤습니다." })),
    questions: team.questions.map((q) => ({ ...q, state: "gone", unanswered: true })),
    members: team.members.map((m) => ({ ...m, state: "asleep", task: undefined, waitsFor: undefined, turnStartedAt: undefined })),
    result: {
      at,
      checked: true,
      reviewed: true,
      files: ["report/검색-속도.md", "src/search.ts"],
      objections: ["상품 100만 개에서는 재 보지 못했습니다."],
      text: "상품 검색의 중간값이 **412 ms에서 37 ms로** 줄었습니다. 결과 순서는 찾는 말 240개에서 모두 전과 같습니다.\n\n- 바뀐 곳: `src/search.ts`, `db/017-search.sql`\n- 관리자 화면의 검색은 그대로입니다.\n- 상품이 100만 개일 때의 속도는 재지 못했습니다.",
    },
  } satisfies Partial<Team>);
  return { team, log };
}

/** Plays the conductor for the phone: made-up teams that do as they are told. */
export function fakeTeams(changed: () => void, now = Date.now()) {
  const busy = busyTeam(now),
    done = finishedTeam(now, 3 * 3_600_000, "결제 오류 원인 찾기"),
    old = finishedTeam(now, 30 * 3_600_000, "지난주 일");
  const all = new Map([busy, done, old].map((one) => [one.team.id, one]));
  const live: TeamChanges["live"] = {
    m1: { state: "working", doing: "생각하는 중", doingAt: now },
    m3: { state: "working", doing: "웹에서 찾는 중: 전문 색인 두 글자", doingAt: now },
    m4: { state: "working", doing: "npm run compare -- --words 240 실행 중", doingAt: now },
  };
  const keys = new Set<string>();
  const asked: [name: string, ...args: unknown[]][] = [];
  const known = (id: string) => {
    const found = all.get(id);
    if (!found) throw fail("팀을 찾을 수 없습니다.", 404);
    return found;
  };
  const touch = ({ team, log }: typeof busy) => {
    team.seq = log.length;
    team.rev++;
    team.updatedAt = Date.now();
    changed();
    return team;
  };
  const tell = (id: string, event: Told) => {
    const one = known(id);
    one.log.push({ seq: one.log.length + 1, at: Date.now(), ...event });
    return touch(one);
  };
  const status = (id: string, next: TeamStatus, what: string) => {
    if (known(id).team.status === next) return known(id).team;
    known(id).team.status = next;
    return tell(id, { kind: "state", who: "user", what });
  };
  const teams = {
    changes(id, after, rev) {
      const { team, log } = known(id);
      const found = after < 0 ? log.slice(-200) : log.filter((e) => e.seq > after);
      const asleep = Object.fromEntries(team.members.map((m) => [m.id, { state: m.state }]));
      return structuredClone({
        ...(after < 0 || rev !== team.rev ? { team } : {}),
        log: found,
        ...(after < 0 && log.length > found.length ? { more: true } : {}),
        seq: team.seq,
        rev: team.rev,
        live: team === busy.team ? { ...asleep, ...live } : asleep,
      });
    },
    log(id, { before = Infinity, limit = 200, kinds }) {
      const found = known(id).log.filter((e) => e.seq < before && (!kinds || kinds.includes(e.kind)));
      return structuredClone({ log: found.slice(-limit), more: found.length > limit });
    },
    say(id, input) {
      asked.push(["say", id, input]);
      const { team } = known(id);
      if (input.to !== "all" && !team.members.some((m) => m.id === input.to))
        throw fail("그 팀원을 찾을 수 없습니다.", 404);
      if (input.key && keys.has(input.key)) return team;
      if (input.key) keys.add(input.key);
      return tell(id, { kind: "user", who: "user", to: input.to, text: input.text });
    },
    answer(id, questionId, answer) {
      asked.push(["answer", id, questionId, answer]);
      const question = known(id).team.questions.find((q) => q.id === questionId);
      if (!question) throw fail("질문을 찾을 수 없습니다.", 404);
      if (question.state !== "open") throw fail("이미 답했습니다.", 409);
      Object.assign(question, { state: "answered", answer, answeredAt: Date.now() });
      return tell(id, { kind: "question", who: "user", what: "answered", ref: questionId, text: answer });
    },
    control(id, action) {
      asked.push(["control", id, action]);
      if (action === "pause") return status(id, "paused", "paused");
      if (action === "resume") return status(id, "working", "resumed");
      known(id).team.phase = "wrap";
      return touch(known(id));
    },
    seen(id, seq) {
      asked.push(["seen", id, seq]);
      const one = known(id);
      if (seq <= one.team.seen) return;
      one.team.seen = Math.min(seq, one.team.seq);
      touch(one);
    },
  } satisfies NonNullable<MobileOperations["teams"]>;
  return {
    busy: busy.team,
    done: done.team,
    old: old.team,
    live,
    /** What the phone asked for that changes something. */
    asked,
    teams,
    tell,
    touch: (id: string) => touch(known(id)),
    log: (id: string) => known(id).log,
    list: (): TeamsState => ({
      revision: [...all.values()].reduce((sum, one) => sum + one.team.rev, 0),
      teams: [...all.values()].map(({ team }) => summarize(team)),
    }),
  };
}
