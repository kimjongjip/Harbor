import type { CrewGroup } from "./crew-poses";

/* Where everybody stands in the office of a team: sizes in, places out. The
   desks fill the room from the left, the corner for breaks from the right.
   How large a place is follows only from the number of people and the room, so
   that nothing shrinks or grows when somebody goes from one to the other. */

/** Room between the desks and the corner, in places. */
const AISLE = 0.35;
const MARGIN = 8;
/** How narrow and how wide a place may be. */
const NARROWEST = 88;
const WIDEST = 340;
/** Narrower than this, name and job stand below each other. */
const TIGHT = 116;
/** How wide a figure may be. Below a good size it gets another row if that
 * makes it much larger. */
const SMALLEST = 82;
const GOOD = 102;
const LARGEST = 208;
const MUCH = 1.3;
const ROWS = 3;
/** Height of a figure's picture for a width of 1. */
export const FIGURE_HEIGHT = 110 / 130;
/** Where a head begins in it, with a crown. */
const HEAD = 0.05;

/** Ids in the order they came: who stays keeps the place among the others. */
export function keepOrder(had: readonly string[], now: readonly string[]): readonly string[] {
  if (had.length === now.length && now.every((id) => had.includes(id))) return had;
  return [...had.filter((id) => now.includes(id)), ...now.filter((id) => !had.includes(id))];
}

export type Place = { x: number; y: number; row: number };
export type SceneLayout = {
  height: number;
  rows: number;
  /** Width of a place and of the figure in the middle of it. */
  cell: number;
  figure: number;
  /** Height of a place, with the name and the words below the figure. */
  place: number;
  /** The job stands below the name instead of beside it. */
  tight: boolean;
  /** Where the wall meets the floor. */
  wall: number;
  /** What a small team leaves free on both sides. */
  margin: number;
  at: Record<string, Place>;
  groups: (CrewGroup & Place)[];
  corner?: { x: number; y: number; width: number; height: number };
};

/** The sizes for so many people in so many rows, unless they get too small. */
function sizesOf(count: number, rows: number, width: number, height: number, em: number) {
  // The most columns that any split of so many people into two blocks needs.
  const columns = count < 2 ? 1 : Math.floor((count - 2) / rows) + 2,
    across = columns + (count < 2 ? 0 : AISLE);
  const cell = Math.floor(Math.min(WIDEST, (width - 2 * MARGIN) / across)),
    tight = cell < TIGHT,
    below = Math.round(em * (tight ? 4.9 : 3.7)) + 12;
  // Words stand above the heads: three lines at the wall, two between rows.
  const above = (lines: number) => lines * em * 1.22 + 22;
  const free = height - MARGIN - rows * below - above(3) - (rows - 1) * above(2);
  const figure = Math.floor(Math.min(cell - 6, LARGEST, free / rows / (FIGURE_HEIGHT - HEAD)));
  if (cell < NARROWEST || figure < SMALLEST) return undefined;
  const picture = Math.floor(figure * FIGURE_HEIGHT),
    place = picture + below,
    top = Math.floor(above(3) - figure * HEAD),
    step = place + Math.floor(above(2) - figure * HEAD);
  return { rows, columns, across, cell, tight, figure, picture, place, top, step };
}

/** `height` is what the office may take at most, `em` the size of the letters
 * in px. Undefined: the room is too small for so many. */
export function sceneLayout({
  desks,
  resting,
  groups,
  width,
  height,
  em,
}: {
  desks: readonly string[];
  resting: readonly string[];
  groups: readonly CrewGroup[];
  width: number;
  height: number;
  em: number;
}): SceneLayout | undefined {
  let sizes: ReturnType<typeof sizesOf>;
  for (let rows = 1; rows <= ROWS; rows++) {
    if (sizes && sizes.figure >= GOOD) break;
    const next = sizesOf(desks.length + resting.length, rows, width, height, em);
    if (next && next.figure > (sizes?.figure || 0) * MUCH) sizes = next;
  }
  // Then a list tells more.
  if (!sizes) return undefined;
  const { rows, columns, across, cell, tight, figure, picture, place, top, step } = sizes;
  const y = (row: number) => top + row * step;
  const whole = cell * across,
    left = Math.round((width - whole) / 2),
    right = Math.round(left + whole);

  const at: SceneLayout["at"] = {};
  const work = Math.ceil(desks.length / rows);
  // Without a corner the desks stand in the middle, and the other way round.
  const first = resting.length ? left : Math.round((width - work * cell) / 2);
  desks.forEach((id, i) => {
    const row = i % rows;
    at[id] = { x: first + Math.floor(i / rows) * cell, y: y(row), row };
  });

  const placed: SceneLayout["groups"] = [];
  let corner: SceneLayout["corner"];
  if (resting.length) {
    const wide = Math.min(
      columns - work,
      Math.max(Math.ceil(resting.length / rows), ...groups.map((group) => group.ids.length)),
    );
    const from = work ? right - wide * cell : Math.round((width - wide * cell) / 2);
    const used = Array.from({ length: rows }, () => 0);
    const put = (length: number): Place | undefined => {
      const row = used.findIndex((taken) => taken + length <= wide);
      if (row < 0) return undefined;
      const x = from + used[row] * cell;
      used[row] += length;
      return { x, y: y(row), row };
    };
    for (const group of groups) {
      const ids = group.ids.filter((id) => resting.includes(id)).slice(0, wide);
      const spot = ids.length > 1 && put(ids.length);
      if (!spot) continue;
      placed.push({ play: group.play, ids, ...spot });
      ids.forEach((id, i) => (at[id] = { ...spot, x: spot.x + i * cell }));
    }
    for (const id of resting) at[id] ??= put(1)!;
    corner = {
      x: from,
      y: y(0),
      width: wide * cell,
      height: (used.filter(Boolean).length - 1) * step + place,
    };
  }
  return {
    height: y(rows - 1) + place + MARGIN,
    rows,
    cell,
    figure,
    place,
    tight,
    wall: Math.round(top + picture * 0.66),
    margin: left,
    at,
    groups: placed,
    corner,
  };
}

/** Roughly how wide a text is: Korean letters are twice as wide as others. */
const textWidth = (text: string, em: number) => {
  let units = 0;
  for (const letter of text) units += letter > "\u1100" ? 0.9 : 0.54;
  return units * em;
};

type Words = { id: string; member: string; text: string; to?: string };
export type Bubble = {
  left: number;
  width: number;
  /** Its lower edge: just above the head. */
  bottom: number;
  /** Where its point is, from its left edge. */
  tail: number;
  lines: number;
  /** Where the one stands it is meant for: degrees, 0 is to the right. */
  towards?: number;
};
/** Room around a bubble, and how far its point stays from its ends. */
const GAP = 6;
const POINT = 13;

/** Places for what was just said. A bubble always stands over the head of the
 * one who speaks; when neighbours speak, the long ones become narrower. `em`
 * is the size of the letters in the bubbles. */
export function bubblePlaces(
  words: readonly Words[],
  { at, cell, figure }: Pick<SceneLayout, "at" | "cell" | "figure">,
  width: number,
  em: number,
): Record<string, Bubble> {
  const result: Record<string, Bubble> = {};
  const headOf = (id: string) => ({
    x: at[id].x + cell / 2,
    y: at[id].y + figure * HEAD,
  });
  for (const row of new Set(words.map((one) => at[one.member].row))) {
    const said = words
      .filter((one) => at[one.member].row === row)
      .map((one) => ({
        one,
        head: headOf(one.member),
        wanted: Math.max(3.6 * em, textWidth(one.text, em) + 24),
        size: 0,
        left: 0,
      }))
      .sort((a, b) => a.head.x - b.head.x);
    // First each as far to the left as it can stand, …
    for (let most = 17 * em, fits = false; !fits; most -= em) {
      let free = GAP;
      fits = true;
      for (const box of said) {
        box.size = Math.min(box.wanted, most);
        box.left = Math.max(free, box.head.x + POINT - box.size);
        free = box.left + box.size + GAP;
        if (box.left > box.head.x - POINT || free > width) fits = most < 5 * em;
      }
    }
    // … then, from the right, over the middle of the head where there is room.
    let end = width;
    for (const box of [...said].reverse()) {
      const { one, head, size } = box;
      const last = Math.min(end - GAP - size, head.x - POINT);
      box.left = Math.max(box.left, Math.min(last, head.x - size / 2));
      end = box.left;
      const bubble: Bubble = {
        left: Math.round(box.left),
        width: Math.round(size),
        bottom: Math.round(head.y - 5),
        tail: Math.round(head.x - box.left),
        lines: row ? 2 : 3,
      };
      if (one.to && at[one.to]) {
        const goal = headOf(one.to);
        bubble.towards = Math.round((Math.atan2(goal.y - head.y, goal.x - head.x) * 180) / Math.PI);
      }
      result[one.id] = bubble;
    }
  }
  return result;
}
