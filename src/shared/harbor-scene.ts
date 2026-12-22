import type { AgentProvider } from "./agent-provider.js";
import { fit, textWidth, type Drawing, type Shape } from "./journal-figure.js";

/**
 * The day as a harbour. Time runs from left to right, the sky has the light of
 * each hour, and every conversation is a boat: its wake shows when it worked,
 * lamps on the water when it waited for the user, raised sails that it is at
 * work now. The sun, or the moon, stands at the present time. Nothing in the
 * picture is only ornament for the eye except the land.
 */
export interface SceneLane {
  name: string;
  /** Beside the name, quieter: which AI. */
  note?: string;
  sail?: AgentProvider;
  spans: [from: number, to: number, kind?: "work" | "wait"][];
  state?: "working" | "waiting";
  /** At the right end: how long, or what it does now. */
  end?: string;
}
export interface Scene {
  /** For the ids of its gradients: several pictures share a page. */
  id: string;
  /** The same seed gives the same stars and ripples. */
  seed?: string;
  /** From the edge to the names, where the page's own text begins. */
  pad?: number;
  width: number;
  from: number;
  to: number;
  now?: number;
  /** What stands below the present; "지금" when left out. */
  present?: string;
  marks: { at: number; label: string }[];
  lanes: SceneLane[];
  /** Height of the sky, where the page writes its title. */
  sky: number;
  row?: number;
  /** Names above their lanes, for a narrow screen. */
  narrow?: boolean;
  /** Only the light and the wakes. */
  plain?: boolean;
}

type Rgb = [number, number, number];
/** [hour, top of the sky, horizon, water at the horizon, water at the bottom] */
const LIGHT: [number, string, string, string, string][] = [
  [0, "#0e1a3a", "#2d4470", "#1f3a62", "#0a1630"],
  [4.5, "#14234c", "#4a5a8c", "#29426d", "#0d1b39"],
  [6, "#28437f", "#dd9d9c", "#4b6390", "#13294f"],
  [7, "#2f5f9e", "#ffcfa0", "#4f8199", "#163e63"],
  [9, "#1f659f", "#f0ead0", "#2c8492", "#0f4c69"],
  [12, "#185e9c", "#e6eedd", "#23828f", "#0d4a69"],
  [15, "#1f5f9b", "#f4ebc9", "#2b7e8c", "#104665"],
  [17, "#345c97", "#ffd791", "#4c7a8a", "#173f5f"],
  [18.2, "#46508f", "#ff9d6e", "#6a6a88", "#1b3159"],
  [19.3, "#2f3a77", "#dc6f80", "#464f80", "#15274e"],
  [20.7, "#1a2a58", "#6a5a8c", "#2a4070", "#0e1d41"],
  [22, "#111e43", "#3a4f7e", "#213c64", "#0b1835"],
  [24, "#0e1a3a", "#2d4470", "#1f3a62", "#0a1630"],
];
const SAIL: Record<AgentProvider, [string, string]> = {
  claude: ["#ff8f6b", "#ffb89e"],
  codex: ["#f4f7fb", "#cfdcec"],
  antigravity: ["#7fd6c2", "#b4ebdd"],
};
const LAMP = "#ffc857";

const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const gamma = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
function lab(hex: string): Rgb {
  const [r, g, b] = [1, 3, 5].map((n) => linear(parseInt(hex.slice(n, n + 2), 16) / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b),
    m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b),
    s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
function hex([L, a, b]: Rgb) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3,
    m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3,
    s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return `#${[
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
    .map((c) => Math.round(255 * gamma(Math.min(1, Math.max(0, c)))).toString(16).padStart(2, "0"))
    .join("")}`;
}
const lights = LIGHT.map(([hour, ...colors]) => ({ hour, colors: colors.map(lab) }));
export const hourOf = (at: number) => {
  const d = new Date(at);
  return d.getHours() + d.getMinutes() / 60;
};
/** The colours of an hour, mixed so that dusk does not turn grey. */
export function lightAt(hour: number) {
  const next = Math.max(1, lights.findIndex((one) => one.hour >= hour));
  const a = lights[next - 1],
    b = lights[next];
  const part = (hour - a.hour) / (b.hour - a.hour);
  const [zenith, horizon, near, deep] = a.colors.map((color, n) =>
    hex(color.map((v, c) => v + (b.colors[n][c] - v) * part) as Rgb),
  );
  return { zenith, horizon, near, deep };
}
/** 0 by day, 1 at night. */
export const nightAt = (hour: number) =>
  Math.min(1, Math.max(0, hour < 12 ? (6.6 - hour) / 1.6 : (hour - 18) / 1.8));

const round = (n: number) => Math.round(n * 10) / 10;
/** The same numbers for the same picture, whenever it is drawn. */
function chance(seed: string) {
  let state = [...seed].reduce((sum, c) => (sum * 31 + c.codePointAt(0)!) >>> 0, 7);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const path = (d: string, fill: string, more: Shape["at"] = {}): Shape => ({ tag: "path", at: { d, fill, ...more } });
const group = (at: Shape["at"], shapes: Shape[]): Shape => ({ tag: "g", at, in: shapes });
const label = (x: number, y: number, value: string, more: Shape["at"] = {}): Shape => ({
  tag: "text",
  at: { x: round(x), y: round(y), fill: "#fff", "font-size": 13, ...more },
  in: [value],
});

/** A sailing boat seen from the side, its waterline at 0. Under way its sails
 * are up; at rest they lie along the boom. */
function boat(provider: AgentProvider | undefined, state: SceneLane["state"], x: number, y: number, size: number): Shape {
  const [sail, light] = SAIL[provider || "codex"];
  const up = state === "working";
  return group({ transform: `translate(${round(x)} ${round(y)}) scale(${round(size * 100) / 100})` }, [
    // Its shadow on the water, and the sails' light in it.
    path("M-18 6.5H16l-4 2.6H-14zM-12 10.4H11l-3 1.8H-9z", "#04101f", { opacity: 0.34 }),
    ...(up ? [path("M-11 13.4h9v1.6h-8zM2 13.4h8l-1 1.6H2zM-9 16.4h6v1.4h-5z", sail, { opacity: 0.45 })] : []),
    group({ class: up ? "scene-boat" : "scene-boat still" }, [
      path(up ? "M-0.7 -31.5h1.5V0h-1.5z" : "M-0.7 -27h1.5V0h-1.5z", "#f1e7d2"),
      ...(up
        ? [
            path("M-1.8 -30.5C-9.5 -22.5 -14.6 -13.5 -15.6 -5H-1.8z", sail),
            path("M-1.8 -30.5C-4.8 -21.5 -6.6 -13 -7 -5H-1.8z", light),
            path("M1.9 -28C8 -20.5 13.6 -12.5 16 -5H1.9z", light),
          ]
        : [
            path("M-15.4 -4.6C-14.8 -7 -8 -9.4 -1.4 -9V-4.6z", sail),
            path("M-15.4 -4.6C-12 -6.2 -7 -6.9 -1.4 -6.6V-4.6z", light),
          ]),
      // The hull, its lower half in the shade.
      path("M-18.4 -3.4H18.6C16.6 2.6 12.6 6.6 7.2 6.6H-10C-14.6 6.6 -17.4 3 -18.4 -3.4z", "#fffaf0"),
      path("M-17.5 1.1H16.7C14.4 4.6 11.3 6.6 7.2 6.6H-10C-13.8 6.6 -16.3 4.7 -17.5 1.1z", "#c3cad8"),
      path("M-18.4 -3.4H18.6L18 -1.7H-18z", "#23385f"),
      ...(state === "waiting"
        ? [
            { tag: "circle", at: { cx: 0, cy: -27.5, r: 10, fill: LAMP, opacity: 0.3, class: "scene-lamp" } } as Shape,
            { tag: "circle", at: { cx: 0, cy: -27.5, r: 4.2, fill: LAMP } } as Shape,
          ]
        : []),
    ]),
  ]);
}

/** The harbour mouth at the right: a headland, the mole and its lighthouse. */
function land(id: string, width: number, horizon: number, night: number, light: ReturnType<typeof lightAt>, plain?: boolean): Shape[] {
  const [middle, front] = [0.42, 0.72].map((part) => {
    const water = lab(light.deep),
      dark = lab("#0a1230");
    return hex(water.map((v, c) => v + (dark[c] - v) * part) as Rgb);
  });
  const at = (part: number) => round(part * width);
  const far = (x: number, wide: number, high: number) =>
    `M${round(x)} ${horizon}c${round(wide * 0.12)} 0 ${round(wide * 0.2)} ${-high * 0.55} ${round(wide * 0.32)} ${-high * 0.7}s${round(wide * 0.14)} ${round(-high * 0.3)} ${round(wide * 0.22)} ${round(-high * 0.28)} ${round(wide * 0.16)} ${round(high * 0.52)} ${round(wide * 0.26)} ${round(high * 0.62)} ${round(wide * 0.14)} ${round(high * 0.36)} ${round(wide * 0.2)} ${round(high * 0.36)}z`;
  const shapes = [
    path(far(at(0.04), Math.min(260, at(0.3)), 20), "#1c2c5e", { opacity: 0.22 }),
    path(far(at(0.24), Math.min(200, at(0.24)), 13), "#1c2c5e", { opacity: 0.18 }),
    path(far(at(0.5), Math.min(330, at(0.34)), 27), "#1c2c5e", { opacity: 0.25 }),
  ];
  if (plain) return shapes;
  const x = width,
    y = horizon;
  shapes.push(
    path(`M${x - 250} ${y}c30-2 44-16 74-20s36-20 66-24 44-14 110-16V${y}z`, middle, { opacity: 0.62 }),
    path(`M${x - 168} ${y}c22-1 34-11 58-13s34-16 58-18 30-9 52-9V${y + 5}H${x - 168}z`, front),
    // The mole.
    path(`M${x - 214} ${y + 6}l8-9H${x}v9z`, "#8c97ad"),
    path(`M${x - 214} ${y + 6}l2.6-3H${x}v3z`, "#4b5874"),
  );
  if (night > 0.25)
    for (const [dx, dy] of [[-96, -8], [-86, -14], [-62, -20], [-48, -12], [-36, -25], [-22, -16], [-12, -28]])
      shapes.push({ tag: "rect", at: { x: x + dx, y: y + dy, width: 2.4, height: 3, fill: LAMP, opacity: round(night * 0.9) } });
  const lx = x - 190,
    ly = y - 2;
  if (night > 0.25)
    shapes.push(
      path(`M${lx} ${ly - 45}L${lx - 300} ${ly - 74}V${ly - 40}z`, `url(#${id}-beam)`, { opacity: round(night * 0.6) }),
      { tag: "circle", at: { cx: lx, cy: ly - 45, r: 12, fill: LAMP, opacity: round(night * 0.35) } },
    );
  shapes.push(
    path(`M${lx - 7} ${ly}l3-38h8l3 38z`, "#fbf7ee"),
    path(`M${lx + 1} ${ly}l0-38h3l3 38z`, "#c5cbdc"),
    path(`M${lx - 5.9} ${ly - 14}l.9-11h10l.9 11z`, "#e4503f"),
    path(`M${lx + 1} ${ly - 14}v-11h4l.9 11z`, "#b93a30"),
    path(`M${lx - 6} ${ly - 38}h12v-2.4h-12z`, "#26345f"),
    { tag: "rect", at: { x: lx - 3.4, y: ly - 49, width: 6.8, height: 8.6, fill: night > 0.25 ? LAMP : "#e9f1f6" } },
    path(`M${lx - 5} ${ly - 49}l5-6 5 6z`, "#e4503f"),
  );
  return shapes;
}

export interface HarborDrawing extends Drawing {
  /** The lanes from top to bottom, for something to press over them. */
  tracks: { top: number; height: number }[];
  place(at: number): number;
}
export function drawHarbor(scene: Scene): HarborDrawing {
  const { id, width, from, to, now, lanes, narrow, plain } = scene;
  const horizon = scene.sky,
    row = narrow ? (lanes.length > 5 ? 44 : 52) : (scene.row ?? 40),
    pad = scene.pad ?? (narrow ? 16 : 28);
  const first = horizon + (plain ? 10 : 22);
  const bottom = first + lanes.length * row;
  const height = plain ? bottom + 6 : bottom + 34;
  const names = plain || narrow ? 0 : Math.min(230, Math.max(90, ...lanes.map((l) => textWidth(l.name, 14.5))) + 12);
  const ends = plain || narrow ? 0 : Math.max(64, ...lanes.map((l) => textWidth(l.end || "", 13))) + 26;
  const left = plain ? 0 : pad + names,
    right = plain ? width : width - pad - (narrow ? 8 : ends);
  const place = (at: number) => left + ((right - left) * (Math.min(to, Math.max(from, at)) - from)) / (to - from);
  /** The time at a point across, also beside the marked hours. */
  const time = (x: number) => from + ((x - left) * (to - from)) / (right - left);
  const steps = Math.max(8, Math.min(84, Math.round((to - from) / 1_800_000)));
  const days = to - from > 48 * 3_600_000;
  // Side by side, several days share one calm sky; each has its own sunrise
  // along the horizon. Otherwise their nights would stand there like bars.
  const stops = (pick: (light: ReturnType<typeof lightAt>) => string, hours: number): Shape[] =>
    Array.from({ length: steps + 1 }, (_, n): Shape => {
      // The light stands still beside the hours that are shown.
      const at = Math.min(to - 1, Math.max(from, time((width * n) / steps)));
      const near = Array.from({ length: 2 * hours + 1 }, (_one, k) => lab(pick(lightAt((hourOf(at) + k - hours + 24) % 24))));
      return {
        tag: "stop",
        at: {
          offset: round((1000 * n) / steps) / 1000,
          "stop-color": hex([0, 1, 2].map((c) => near.reduce((sum, one) => sum + one[c], 0) / near.length) as Rgb),
        },
      };
    });
  const across = (name: string, pick: (light: ReturnType<typeof lightAt>) => string, hours: number): Shape => ({
    tag: "linearGradient",
    at: { id: `${id}-${name}` },
    in: stops(pick, days ? hours : 0),
  });
  const fade = (name: string, parts: [number, number][]): Shape[] => [
    {
      tag: "linearGradient",
      at: { id: `${id}-${name}g`, x1: 0, x2: 0, y1: 0, y2: 1 },
      in: parts.map(([offset, white]) => ({ tag: "stop", at: { offset, "stop-color": "#fff", "stop-opacity": white } })),
    },
    {
      tag: "mask",
      at: { id: `${id}-${name}`, maskContentUnits: "objectBoundingBox" },
      in: [{ tag: "rect", at: { width: 1, height: 1, fill: `url(#${id}-${name}g)` } }],
    },
  ];
  const shore = hourOf(Math.min(to - 1, now ?? to - 1)),
    night = nightAt(shore);
  const random = chance(scene.seed ?? id);
  const shapes: Shape[] = [
    {
      tag: "defs",
      at: {},
      in: [
        across("horizon", (l) => l.horizon, 3),
        across("zenith", (l) => l.zenith, 11),
        across("near", (l) => l.near, 6),
        across("deep", (l) => l.deep, 11),
        ...fade("down", [[0, 1], [0.5, 0.97], [0.7, 0.8], [0.86, 0.36], [0.97, 0.04], [1, 0]]),
        ...fade("up", [[0, 0], [0.22, 0.55], [0.6, 0.92], [1, 1]]),
        {
          tag: "linearGradient",
          at: { id: `${id}-beam`, x1: 1, x2: 0, y1: 0, y2: 0 },
          in: [
            { tag: "stop", at: { offset: 0, "stop-color": "#ffe9b0", "stop-opacity": 0.75 } },
            { tag: "stop", at: { offset: 1, "stop-color": "#ffe9b0", "stop-opacity": 0 } },
          ],
        },
      ],
    },
    { tag: "rect", at: { width, height: horizon + 1, fill: `url(#${id}-horizon)` } },
    { tag: "rect", at: { width, height: horizon + 1, fill: `url(#${id}-zenith)`, mask: `url(#${id}-down)` } },
  ];
  // Stars where it is night, but none among the words of the title.
  for (let n = 0; n < width / 22; n++) {
    const x = (plain ? 0 : 0.5 * width) + random() * width * (plain ? 1 : 0.5),
      y = random() * horizon * 0.72,
      dark = nightAt(hourOf(Math.min(to - 1, Math.max(from, time(x)))));
    const bright = random();
    if (dark > 0.3)
      shapes.push({
        tag: "circle",
        at: { cx: round(x), cy: round(y), r: round(0.5 + bright * 0.8), fill: "#fff", opacity: round((0.25 + bright * 0.55) * dark * 10) / 10 },
      });
  }
  // The sun, or the moon, at the present time; on a past day where its hour was.
  const bodies: { at: number; hour: number }[] = [];
  if (now !== undefined) bodies.push({ at: now, hour: hourOf(now) });
  else if (!plain && !days) {
    // Low, and clear of the title and the lighthouse: the afternoon's sun, the
    // evening's moon.
    const lighthouse = width - (narrow ? 110 : 190);
    let clear = width * (narrow ? 0.4 : 0.53);
    for (const [first, last] of [[14, 17.8], [20.4, 23.4]])
      for (let hour = first; hour <= last; hour += 0.2) {
        const at = from + ((hour - hourOf(from) + 24) % 24) * 3_600_000,
          x = place(at);
        if (at >= to || x < clear || Math.abs(x - lighthouse) < 36) continue;
        bodies.push({ at, hour });
        clear = x + width * 0.2;
        break;
      }
  }
  const lightOn: { x: number; color: string }[] = [];
  for (const { at, hour } of bodies) {
    const sun = hour > 6.2 && hour < 18.4;
    const high = sun ? Math.sin((Math.PI * (hour - 6.2)) / 12.2) : Math.sin((Math.PI * ((hour - 17.6 + 24) % 24)) / 13.2);
    const x = place(at),
      size = sun ? 21 : 15,
      up = Math.max(0.06, high * (now !== undefined ? 1 : narrow ? 0.3 : 0.55)) * (horizon * 0.62 - size),
      // On a phone the title takes the width: the present stands above it.
      y = narrow && now !== undefined ? 38 : horizon - 6 - up;
    const color = sun ? (high < 0.55 ? "#ffe3ad" : "#fff6d8") : "#f3f1e4";
    shapes.push(
      { tag: "circle", at: { cx: round(x), cy: round(y), r: size * 2.4, fill: color, opacity: 0.1 } },
      { tag: "circle", at: { cx: round(x), cy: round(y), r: size * 1.6, fill: color, opacity: 0.14 } },
      { tag: "circle", at: { cx: round(x), cy: round(y), r: size, fill: color } },
    );
    if (!sun)
      shapes.push(
        { tag: "circle", at: { cx: round(x - 4), cy: round(y - 3), r: 3.4, fill: "#d9d6c6" } },
        { tag: "circle", at: { cx: round(x + 5), cy: round(y + 4), r: 2.3, fill: "#d9d6c6" } },
      );
    lightOn.push({ x, color });
  }
  // Clouds lie flat over the horizon.
  if (!plain)
    for (const [part, up, wide, high] of [
      [0.03, 0.1, 210, 4],
      [0.33, 0.14, 170, 4],
      [0.49, 0.24, 240, 5],
      [0.56, 0.35, 130, 4],
      [0.74, 0.46, 150, 4],
    ]) {
      const x = part * width,
        y = horizon * (1 - up),
        w = Math.min(wide, width * 0.3);
      shapes.push(
        path(
          `M${round(x)} ${round(y)}q${round(w * 0.3)} ${-2 * high} ${round(w * 0.62)} ${round(-high * 0.4)}t${round(w * 0.38)} ${round(high * 0.4)}q${round(-w * 0.45)} ${round(high * 0.9)} ${round(-w)} 0z`,
          "#fff",
          { opacity: 0.17 },
        ),
      );
    }
  const shape = land(id, width, horizon, night, lightAt(shore), plain);
  shapes.push(
    // Smaller on a phone, under the words of the title.
    ...(narrow
      ? [group({ transform: `translate(${round(width * 0.42)} ${round(horizon * 0.42)}) scale(0.58)` }, shape)]
      : shape),
  );
  shapes.push(
    { tag: "rect", at: { y: horizon, width, height: height - horizon, fill: `url(#${id}-near)` } },
    { tag: "rect", at: { y: horizon, width, height: height - horizon, fill: `url(#${id}-deep)`, mask: `url(#${id}-up)` } },
  );
  // Ripples, cut like a print's: short and close far away, long and wide
  // apart nearby.
  for (let n = 0; n < (width * (height - horizon)) / 3400; n++) {
    const deep = random() ** 1.7,
      x = random() * width,
      y = horizon + 3 + deep * (height - horizon - 8),
      long = 10 + deep * 58,
      high = 0.7 + deep * 1.1;
    shapes.push(
      path(
        `M${round(x)} ${round(y)}q${round(long * 0.5)} ${round(-high * 2)} ${round(long)} 0q${round(-long * 0.5)} ${round(-high * 0.4)} ${round(-long)} 0z`,
        "#fff",
        { opacity: round((0.1 + random() * 0.12) * 100) / 100 },
      ),
    );
  }
  // The light on the water, straight below: the present time.
  for (const { x, color } of lightOn)
    for (let y = horizon + 3, n = 0; y < bottom + 4; n++) {
      const down = (y - horizon) / (height - horizon),
        long = (10 + random() * 26) * (1 - down * 0.35);
      shapes.push({
        tag: "rect",
        at: { x: round(x - long / 2 + (random() - 0.5) * 7), y: round(y), width: round(long), height: round(1.6 + down * 1.2), rx: 1, fill: color, opacity: round((0.62 - down * 0.4) * 100) / 100 },
      });
      y += 4.5 + down * 6;
    }
  if (!plain) {
    // The present first; an hour gives way to it, and to the hour before.
    const said: [left: number, right: number][] = [];
    const say = (at: number, text: string, more: Shape["at"]) => {
      const half = textWidth(text, 12) / 2,
        x = Math.min(width - half - 4, Math.max(half + 4, place(at)));
      if (said.some(([left, right]) => x + half + 6 > left && x - half - 6 < right)) return;
      said.push([x - half, x + half]);
      shapes.push(label(x, bottom + 22, text, { "font-size": 12, "text-anchor": "middle", ...more }));
    };
    if (now !== undefined && now >= from && now < to)
      say(now, scene.present ?? "지금", { "font-weight": 700 });
    for (const mark of scene.marks) {
      const x = round(place(mark.at));
      shapes.push({ tag: "line", at: { x1: x, x2: x, y1: first - 6, y2: bottom + 6, stroke: "#fff", "stroke-width": 1, opacity: 0.13 } });
      say(mark.at, mark.label, { opacity: 0.82 });
    }
  }
  const tracks: { top: number; height: number }[] = [];
  for (const [n, lane] of lanes.entries()) {
    const top = first + n * row,
      y = top + (plain ? row / 2 : narrow ? row - 14 : row / 2 + 5),
      size = plain ? 0.5 : 0.84 + (0.2 * n) / Math.max(1, lanes.length - 1);
    tracks.push({ top, height: row });
    if (!plain) {
      const room = narrow ? width - 2 * pad - 60 - textWidth(lane.end || "", 13) : names - 12,
        name = fit(lane.name, room, 14.5),
        at = narrow ? top + 15 : lane.note ? top + row / 2 : top + row / 2 + 5;
      shapes.push(
        label(pad, at, name, { "font-size": 14.5, "font-weight": 600 }),
        ...(lane.note && !narrow ? [label(pad, top + row / 2 + 15, lane.note, { "font-size": 12, opacity: 0.78 })] : []),
        ...(lane.end
          ? [
              // Beside the name on a phone: at the edge stand the boats.
              label(narrow ? pad + textWidth(name, 14.5) + 10 : width - pad, narrow ? at : y + 1, lane.end, {
                ...(narrow ? {} : { "text-anchor": "end" }),
                ...(lane.state === "waiting" ? { fill: LAMP, "font-weight": 600 } : { opacity: 0.88 }),
              }),
            ]
          : []),
      );
    }
    if (!lane.spans.length) continue;
    const start = place(lane.spans[0][0]),
      end = place(lane.spans.at(-1)![1]);
    const thick = plain ? 2.6 : 6;
    shapes.push({
      tag: "line",
      at: { x1: round(start), x2: round(end), y1: round(y), y2: round(y), stroke: "#fff", "stroke-width": 1, opacity: 0.3 },
    });
    for (const [a, b, kind] of lane.spans) {
      const x1 = place(a),
        x2 = Math.max(place(b), x1 + (plain ? 2 : 4));
      if (kind === "wait") {
        const dots = Math.max(1, Math.floor((x2 - x1) / 9));
        for (let dot = 0; dot < dots; dot++)
          shapes.push({ tag: "circle", at: { cx: round(x1 + ((dot + 0.5) * (x2 - x1)) / dots), cy: round(y), r: plain ? 1.2 : 2.5, fill: LAMP } });
      } else
        shapes.push({
          tag: "rect",
          at: { x: round(x1), y: round(y - thick / 2), width: round(x2 - x1), height: thick, rx: thick / 2, fill: "#fff", opacity: 0.94 },
        });
    }
    shapes.push(boat(lane.sail, lane.state, end + (plain ? 0 : 6), y, size));
  }
  const clock = (at: number) => {
    const d = new Date(at);
    return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
  };
  return {
    width,
    height,
    label: lanes
      .map(
        (lane) =>
          `${lane.name}${lane.note ? ` (${lane.note})` : ""} ${lane.spans.map(([a, b, kind]) => `${clock(a)}~${clock(b)}${kind === "wait" ? " 답 기다림" : ""}`).join(", ")}`,
      )
      .join(". "),
    shapes,
    tracks,
    place,
  };
}
