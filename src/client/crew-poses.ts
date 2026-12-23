import type { CrewCharacterKind } from "./crew-figure";

/** What a figure does while nobody needs it. */
export const crewBreaks = [
  "habit",
  "stretch",
  "rope",
  "read",
  "plant",
  "dumbbell",
  "coffee",
  "nap",
] as const;
export type CrewBreak = (typeof crewBreaks)[number];
/** `call`: it needs the user. `think` and `queue`: it waits for something
 * that comes by itself. `walk`: it is on its way to another place. */
export type CrewPose = CrewBreak | "call" | "think" | "queue" | "walk";
/** What two or more do together. */
export type CrewPlay = "pingpong" | "catch" | "gym" | "chat";

/** What each animal does more often than the others. */
const favourites: Record<CrewCharacterKind, CrewBreak> = {
  cat: "nap",
  robot: "habit",
  fox: "read",
  human: "habit",
  penguin: "plant",
  dog: "rope",
  frog: "stretch",
};

/** A number that belongs to a text, the same every time. */
export function crewHash(text: string): number {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return (hash ^ (hash >>> 15)) >>> 0;
}

const COFFEE_MS = 40_000;
const TIRED_MS = 6 * 60_000;
const NAP_MS = 4 * 60_000;

/**
 * What a figure does after `idleMs` without work. First a coffee, then
 * something else every 30 to 60 seconds. After six minutes it falls asleep,
 * but it gets up again now and then: whoever looks at an idle terminal looks
 * at one that has been idle for long.
 */
export function idlePose(seed: string, idleMs: number, kind: CrewCharacterKind): CrewBreak {
  if (idleMs < COFFEE_MS) return "coffee";
  const hash = crewHash(seed),
    every = 30_000 + (hash % 31) * 1000,
    from = hash % 6,
    step = 1 + (hash % 5);
  // Everything but the nap once, not beginning with the coffee, and the
  // favourite once more.
  const round: CrewBreak[] = crewBreaks
    .slice(0, 7)
    .map((_, i) => crewBreaks[(from + i * step) % 7]);
  const favourite = favourites[kind];
  round.splice((round.indexOf(favourite) + 4) % 8, 0, favourite);
  if (idleMs < TIRED_MS) return round[Math.floor((idleMs - COFFEE_MS) / every) % 8];
  const tired = idleMs - TIRED_MS,
    cycle = NAP_MS + every;
  return tired % cycle < NAP_MS ? "nap" : round[Math.floor(tired / cycle) % 8];
}

const captions: Record<Exclude<CrewBreak, "habit">, string> = {
  coffee: "커피 한 잔 하며 기다리고 있어요",
  stretch: "몸을 풀고 있어요",
  rope: "줄넘기하고 있어요",
  dumbbell: "아령을 들고 있어요",
  read: "책을 읽고 있어요",
  plant: "화분에 물을 주고 있어요",
  nap: "잠깐 눈을 붙이고 있어요",
};
const habits: Record<CrewCharacterKind, string> = {
  cat: "앞발을 핥고 있어요",
  robot: "충전하고 있어요",
  fox: "꼬리를 빗고 있어요",
  human: "휴대폰을 보고 있어요",
  penguin: "뒤뚱뒤뚱 걷고 있어요",
  dog: "꼬리를 흔들고 있어요",
  frog: "파리를 잡고 있어요",
};
export const breakCaption = (pose: CrewBreak, kind: CrewCharacterKind) =>
  pose === "habit" ? habits[kind] : captions[pose];

const ROUND_MS = 90_000;
const plays: readonly CrewPlay[] = ["pingpong", "gym", "chat", "catch"];
const sizes: Record<CrewPlay, number> = { pingpong: 2, catch: 2, chat: 3, gym: 4 };

export type CrewGroup = { play: CrewPlay; ids: string[] };
/**
 * Who of the resting ones does something together at this moment: at most two
 * groups, dealt anew every minute and a half, with a break now and then. The
 * same people at the same time give the same groups.
 */
export function idleGroups(
  resting: readonly { id: string; since: number }[],
  now: number,
): CrewGroup[] {
  const round = Math.floor(now / ROUND_MS),
    began = round * ROUND_MS;
  // Who came after the deal has a coffee first.
  const free = resting
    .filter((one) => one.since + COFFEE_MS <= began)
    .map((one) => ({ id: one.id, rank: crewHash(`${one.id} ${round}`) }))
    .sort((a, b) => a.rank - b.rank || (a.id < b.id ? -1 : 1))
    .map((one) => one.id);
  const groups: CrewGroup[] = [],
    two = free.length > 3;
  for (let nth = 0; nth < (two ? 2 : 1); nth++) {
    // One in four times this group has a rest.
    if (free.length < 2 || crewHash(`${round} ${nth}`) % 4 === 0) continue;
    const play = plays[(round + nth) % plays.length];
    // The first group leaves somebody to play with for the second.
    const most = Math.min(sizes[play], two && !nth ? free.length - 2 : free.length);
    groups.push({ play, ids: free.splice(0, most) });
  }
  return groups;
}
