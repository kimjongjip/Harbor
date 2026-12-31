import type { TerminalAgentState } from "../shared/terminal-agents";

/* What a figure can do, and when it does what. Each pose is a strip of four
   pictures, public/crew/<character>-<pose>.webp. */

/** How long each picture of a strip stays, in the order they are shown:
 * picture, milliseconds, picture, milliseconds … All times are multiples of
 * 60, so that several figures change in the same moment. */
export const crewScores = {
  // at work
  type: [
    0, 120, 1, 120, 0, 120, 1, 240, 2, 120, 1, 120, 2, 120, 1, 600, 0, 120, 1, 120, 2, 240, 1, 120,
    0, 120, 1, 120, 0, 240, 3, 240, 1, 120, 2, 120, 1, 120, 0, 960,
  ],
  read: [0, 2040, 1, 1560, 0, 1200, 3, 960, 0, 960, 1, 1320, 2, 480, 0, 720],
  search: [0, 960, 1, 480, 2, 960, 1, 360, 0, 600, 1, 480, 2, 720, 3, 1440],
  write: [
    0, 240, 1, 240, 0, 240, 1, 240, 0, 360, 1, 240, 0, 240, 1, 480, 2, 1200, 3, 720, 1, 240, 0, 240,
    1, 240, 0, 240, 3, 960,
  ],
  run: [3, 480, 0, 1440, 1, 720, 0, 960, 2, 2160, 0, 1080, 1, 480, 2, 1200],
  think: [0, 1680, 1, 1320, 2, 1920, 0, 1080, 1, 960, 2, 1440, 3, 1080],
  talk: [0, 480, 2, 600, 0, 360, 2, 480, 1, 1680, 3, 480, 1, 960, 0, 600, 2, 480, 1, 1200],
  // it wants something, or is through
  call: [0, 240, 1, 240, 2, 240, 1, 240, 0, 240, 3, 960, 1, 240, 2, 240, 1, 240, 0, 1440],
  cheer: [0, 240, 1, 240, 2, 240, 1, 240, 0, 240, 1, 240, 2, 480, 3, 2160],
  oops: [3, 1920, 0, 960, 1, 1440, 3, 1200, 2, 2640],
  // at rest
  stretch: [3, 1200, 0, 1560, 3, 600, 1, 2040, 3, 960, 2, 1680],
  coffee: [0, 2640, 1, 1320, 2, 1680, 3, 2400, 1, 1080, 2, 1200],
  phone: [0, 2400, 1, 1560, 0, 1200, 2, 1440, 3, 2160, 1, 1200],
  snack: [0, 840, 1, 960, 2, 1200, 0, 960, 1, 720, 2, 1320, 3, 1680],
  game: [
    0, 360, 1, 360, 0, 480, 1, 240, 0, 360, 1, 600, 0, 240, 1, 360, 2, 1320, 0, 360, 1, 360, 0, 480,
    3, 1560,
  ],
  book: [0, 3000, 1, 2640, 2, 480, 0, 2880, 1, 1800, 2, 480, 0, 1560, 3, 1920],
  plant: [0, 720, 1, 720, 0, 720, 1, 720, 2, 1920, 0, 720, 1, 720, 3, 2160],
  doze: [0, 1560, 1, 1800, 2, 2760, 3, 720, 0, 960, 1, 1560, 2, 3000],
  nap: [0, 1440, 1, 1440, 0, 1440, 2, 960, 3, 1320, 2, 720],
  bed: [0, 1680, 1, 1680, 0, 1680, 1, 1680, 2, 1920, 3, 1680, 2, 1680],
  holiday: [0, 2640, 1, 1920, 0, 1440, 3, 360, 0, 360, 3, 360, 0, 1920, 2, 1560],
  // on its feet
  walk: [0, 180, 1, 180, 2, 180, 3, 180],
  pingpong: [1, 360, 2, 360, 0, 720],
  chat: [1, 1800, 2, 1200, 1, 1440, 3, 960],
} as const satisfies Record<string, readonly number[]>;
export type CrewPose = keyof typeof crewScores;

/** The picture of a strip at a moment, and how long it stays. */
export function crewFrame(score: readonly number[], time: number): [frame: number, left: number] {
  let all = 0;
  for (let i = 1; i < score.length; i += 2) all += score[i];
  let at = time % all;
  for (let i = 0; ; i += 2) {
    if (at < score[i + 1]) return [score[i], score[i + 1] - at];
    at -= score[i + 1];
  }
}

/** A number that belongs to a text, the same every time. */
export function crewHash(text: string): number {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return (hash ^ (hash >>> 15)) >>> 0;
}

const MINUTE = 60_000;
/** How long a break is shows in what is done: up to so many minutes. */
export const crewRests: readonly (readonly [until: number, ...poses: CrewPose[]])[] = [
  [1, "stretch"],
  [5, "coffee"],
  [15, "phone", "snack"],
  [40, "game", "book", "plant"],
  [60, "doze"],
  [4 * 60, "nap"],
  [24 * 60, "bed"],
  [Infinity, "holiday"],
];
/** What a figure does after `ms` without work. Where there is a choice, each
 * one begins with something else. */
export function restPose(seed: string, ms: number): CrewPose {
  let from = 0;
  for (const [until, ...poses] of crewRests) {
    if (ms < until * MINUTE) {
      const each = ((until - from) * MINUTE) / poses.length,
        nth = Math.floor((ms - from * MINUTE) / each);
      return poses[(Math.max(0, nth) + crewHash(seed)) % poses.length];
    }
    from = until;
  }
  return "holiday";
}

const works: readonly (readonly [CrewPose, RegExp])[] = [
  ["search", /\b(?:search\w*|grep|glob|find\w*|explor\w*)\b|검색|찾/i],
  ["read", /\b(?:read\w*|fetch\w*|review\w*|inspect\w*|list\w*|view\w*|download\w*)\b|자료|읽|검토/i],
  [
    "write",
    /\b(?:edit\w*|writ\w*|wrote|draft\w*|patch\w*|updat\w*|creat\w*|added|deleted|moved)\b|문서|작성|수정|고치/i,
  ],
  [
    "run",
    /\b(?:bash|(?:power)?shell|tests?|testing|run\w*|ran|build\w*|comput\w*|measur\w*|verif\w*|wait\w*|monitor)\b|명령|실행|검증|측정/i,
  ],
  ["talk", /\b(?:agents?|tasks?|spawn\w*|asks?|asked|send|reply|inbox)\b|부르|묻/i],
  ["think", /\b(?:think\w*|thought|plan\w*|todo\w*)\b|생각|계획/i],
];
/** What somebody at work does, from the words of a CLI: a tool's name such as
 * "WebFetch", or a task. Whole words only: a "thread" is not read. */
export function workPose(words: string | undefined): CrewPose {
  const text = (words || "").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ");
  return works.find(([, word]) => word.test(text))?.[0] || "type";
}
/** What the state of an agent looks like. A break is not in it: how long it
 * has been shows in `restPose`. */
export const statePose = (state: TerminalAgentState, words?: string): CrewPose =>
  state === "working"
    ? workPose(words)
    : state === "waiting"
      ? "call"
      : state === "completed"
        ? "cheer"
        : state === "failed"
          ? "oops"
          : "coffee";

/** What two or more do together in their break. */
export type CrewPlay = "pingpong" | "chat";
const COFFEE_MS = 40_000;
const ROUND_MS = 90_000;
const sizes: Record<CrewPlay, number> = { pingpong: 2, chat: 3 };
export type CrewGroup = { play: CrewPlay; ids: string[] };
/**
 * Who of the resting ones does something together at this moment: at most two
 * groups, dealt anew every minute and a half, with a break now and then. The
 * same people at the same time give the same groups. Who has slept for long
 * is not woken for it.
 */
export function idleGroups(
  resting: readonly { id: string; since: number }[],
  now: number,
): CrewGroup[] {
  const round = Math.floor(now / ROUND_MS),
    began = round * ROUND_MS;
  const free = resting
    .filter((one) => one.since + COFFEE_MS <= began && began - one.since < 40 * MINUTE)
    .map((one) => ({ id: one.id, rank: crewHash(`${one.id} ${round}`) }))
    .sort((a, b) => a.rank - b.rank || (a.id < b.id ? -1 : 1))
    .map((one) => one.id);
  const groups: CrewGroup[] = [],
    two = free.length > 3;
  for (let nth = 0; nth < (two ? 2 : 1); nth++) {
    // One in four times this group has a rest.
    if (free.length < 2 || crewHash(`${round} ${nth}`) % 4 === 0) continue;
    const play: CrewPlay = (round + nth) % 2 ? "chat" : "pingpong";
    // The first group leaves somebody to play with for the second.
    const most = Math.min(sizes[play], two && !nth ? free.length - 2 : free.length);
    groups.push({ play, ids: free.splice(0, most) });
  }
  return groups;
}
