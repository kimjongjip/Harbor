import { dayAmount } from "./day.js";
import type { JournalBars, JournalFlow } from "./journal.js";

/** The journal's own drawings, as plain shapes: the page draws them with
 * React, the files and the Word document as SVG text. Colours come from
 * outside, so a page can be dark and a document is always on white. */
export interface FigureColors {
  text: string;
  muted: string;
  line: string;
  fill: string;
  soft: string;
  bg: string;
}
export const paperColors: FigureColors = {
  text: "#191919",
  muted: "#5c6370",
  line: "#d5dae3",
  fill: "#12607c",
  soft: "#eef4f6",
  bg: "#ffffff",
};
export interface Shape {
  tag:
    | "rect"
    | "path"
    | "text"
    | "g"
    | "title"
    | "line"
    | "circle"
    | "defs"
    | "linearGradient"
    | "stop"
    | "mask";
  at: Record<string, string | number>;
  in?: (Shape | string)[];
}
export interface Drawing {
  width: number;
  height: number;
  /** What it shows, for someone who cannot see it. */
  label: string;
  shapes: Shape[];
}

const WIDTH = 720;
const FONT = 13;
const round = (n: number) => Math.round(n * 10) / 10;
/** Close enough to lay out a line: Hangul is as wide as it is high. */
export const textWidth = (text: string, size = FONT) =>
  [...text].reduce(
    (sum, c) =>
      sum +
      size * (c.codePointAt(0)! > 0x2e80 ? 0.95 : /[A-Z0-9%@mwMW]/.test(c) ? 0.64 : c === " " ? 0.3 : 0.54),
    0,
  );
export function fit(text: string, width: number, size = FONT) {
  if (textWidth(text, size) <= width) return text;
  let cut = [...text];
  while (cut.length > 1 && textWidth(`${cut.join("")}…`, size) > width) cut = cut.slice(0, -1);
  return `${cut.join("").trimEnd()}…`;
}
function wrap(text: string, width: number, lines: number, size = FONT) {
  const rows: string[] = [];
  let row = "";
  // Words stay whole where they can.
  for (const word of text.split(/(?<=\s)/)) {
    if (textWidth((row + word).trimEnd(), size) <= width) {
      row += word;
      continue;
    }
    if (row.trim()) rows.push(row.trim());
    row = "";
    for (const c of word) {
      if (row && textWidth(row + c, size) > width) {
        rows.push(row);
        row = "";
      }
      row += c;
    }
  }
  if (row.trim()) rows.push(row.trim());
  return rows.length > lines
    ? [...rows.slice(0, lines - 1), fit(rows.slice(lines - 1).join(" "), width, size)]
    : rows;
}
const text = (
  x: number,
  y: number,
  value: string,
  fill: string,
  more: Record<string, string | number> = {},
): Shape => ({
  tag: "text",
  at: { x: round(x), y: round(y), fill, "font-size": FONT, ...more },
  in: [value],
});


/** One bar per value, from zero, with the value at its end. */
export function drawBars(bars: Pick<JournalBars, "title" | "unit" | "items">, c: FigureColors): Drawing {
  const row = 32,
    thick = 18;
  const names = Math.min(220, Math.max(...bars.items.map((i) => textWidth(i.label)))) + 14;
  const labels = bars.items.map((i) => dayAmount(i.value, bars.unit));
  const room = WIDTH - names - Math.max(...labels.map((l) => textWidth(l))) - 12;
  const low = Math.min(0, ...bars.items.map((i) => i.value)),
    high = Math.max(0, ...bars.items.map((i) => i.value));
  const place = (value: number) => names + (room * (value - low)) / (high - low || 1);
  const zero = place(0);
  const height = bars.items.length * row + 4;
  const shapes: Shape[] = bars.items.flatMap((item, index): Shape[] => {
    const y = index * row + (row - thick) / 2 + 2,
      end = place(item.value),
      long = Math.abs(end - zero),
      r = Math.min(4, long),
      way = end < zero ? -1 : 1;
    return [
      text(names - 10, y + 13.5, fit(item.label, names - 14), c.text, { "text-anchor": "end" }),
      {
        tag: "path",
        at: {
          d: `M${round(zero)} ${y}H${round(end - way * r)}Q${round(end)} ${y} ${round(end)} ${y + r}V${y + thick - r}Q${round(end)} ${y + thick} ${round(end - way * r)} ${y + thick}H${round(zero)}Z`,
          fill: c.fill,
        },
        in: [{ tag: "title", at: {}, in: [`${item.label}: ${labels[index]}`] }],
      },
      text(Math.max(end, zero) + 7, y + 13.5, labels[index], c.text, { "font-weight": 600 }),
    ];
  });
  shapes.push({
    tag: "line",
    at: { x1: round(zero), y1: 2, x2: round(zero), y2: height - 2, stroke: c.line, "stroke-width": 1 },
  });
  return {
    width: WIDTH,
    height,
    label: `${bars.title}. ${bars.items.map((i, n) => `${i.label} ${labels[n]}`).join(", ")}`,
    shapes,
  };
}

/** When each project was worked on, over the hours of the day. */
export function drawTime(
  lanes: { name: string; spans: [number, number][] }[],
  c: FigureColors,
): Drawing {
  const HOUR = 3_600_000,
    row = 30,
    thick = 16;
  const all = lanes.flatMap((lane) => lane.spans);
  const start = new Date(Math.min(...all.map(([from]) => from)));
  start.setMinutes(0, 0, 0);
  const from = start.getTime();
  const to = Math.max(from + HOUR, from + Math.ceil((Math.max(...all.map(([, end]) => end)) - from) / HOUR) * HOUR);
  const names = Math.min(180, Math.max(...lanes.map((l) => textWidth(l.name)))) + 14;
  const room = WIDTH - names - 14;
  const place = (at: number) => names + (room * (at - from)) / (to - from);
  const clock = (at: number) => {
    const d = new Date(at);
    return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
  };
  const step = [1, 2, 3, 4, 6].find((n) => (to - from) / HOUR / n <= 8) || 8;
  const bottom = lanes.length * row;
  const shapes: Shape[] = [];
  for (let at = from; at <= to; at += step * HOUR)
    shapes.push(
      {
        tag: "line",
        at: { x1: round(place(at)), y1: 0, x2: round(place(at)), y2: bottom, stroke: c.line, "stroke-width": 1 },
      },
      text(place(at), bottom + 16, `${new Date(at).getHours()}시`, c.muted, {
        "font-size": 12,
        "text-anchor": "middle",
      }),
    );
  for (const [index, lane] of lanes.entries()) {
    const y = index * row + (row - thick) / 2;
    shapes.push(text(0, y + 12.5, fit(lane.name, names - 14), c.text));
    for (const [a, b] of lane.spans)
      shapes.push({
        tag: "rect",
        at: {
          x: round(place(a)),
          y,
          width: round(Math.max(3, place(b) - place(a))),
          height: thick,
          rx: 3,
          fill: c.fill,
        },
        in: [{ tag: "title", at: {}, in: [`${lane.name}: ${clock(a)}~${clock(b)}`] }],
      });
  }
  return {
    width: WIDTH,
    height: bottom + 22,
    label: lanes
      .map((lane) => `${lane.name} ${lane.spans.map(([a, b]) => `${clock(a)}~${clock(b)}`).join(", ")}`)
      .join(". "),
    shapes,
  };
}

/** Boxes in the order the arrows give them. An arrow back goes around. */
export function drawFlow(flow: Pick<JournalFlow, "title" | "nodes" | "edges">, c: FigureColors): Drawing {
  const index = new Map(flow.nodes.map((node, n) => [node.id, n]));
  const edges = flow.edges.flatMap((edge) => {
    const a = index.get(edge.from),
      b = index.get(edge.to);
    return a === undefined || b === undefined || a === b ? [] : [{ a, b, label: edge.label }];
  });
  // An arrow that would close a circle is drawn as one that goes back.
  const forward: { a: number; b: number }[] = [];
  const reaches = (from: number, to: number): boolean =>
    from === to || forward.some((edge) => edge.a === from && reaches(edge.b, to));
  const back = new Set<number>();
  for (const [n, edge] of edges.entries())
    if (reaches(edge.b, edge.a)) back.add(n);
    else forward.push(edge);
  const layer = flow.nodes.map(() => 0);
  for (let turn = 0; turn < flow.nodes.length; turn++)
    for (const { a, b } of forward) layer[b] = Math.max(layer[b], layer[a] + 1);
  const layers = Array.from({ length: Math.max(...layer) + 1 }, (_, l) =>
    flow.nodes.flatMap((_node, n) => (layer[n] === l ? [n] : [])),
  );
  const long = Math.max(0, ...edges.map((edge) => textWidth(edge.label || "", 12)));
  const beside = layers.length <= 4;
  const boxWidth = beside
    ? Math.min(170, (WIDTH - (layers.length - 1) * Math.max(44, long + 24)) / layers.length)
    : Math.min(200, (WIDTH - 40) / Math.max(...layers.map((l) => l.length)) - 16);
  const lines = flow.nodes.map((node) => wrap(node.label, boxWidth - 20, 3));
  const boxHeight = Math.max(...lines.map((l) => l.length)) * 18 + 18;
  const most = Math.max(...layers.map((l) => l.length));
  const goesBack = back.size ? 26 : 0;
  let width = WIDTH,
    height: number;
  const boxes: { x: number; y: number }[] = [];
  if (beside) {
    const gap = layers.length > 1 ? (WIDTH - layers.length * boxWidth) / (layers.length - 1) : 0;
    const tight = Math.min(gap, Math.max(60, long + 30));
    const used = layers.length * boxWidth + (layers.length - 1) * tight;
    width = Math.max(used, 200);
    height = most * boxHeight + (most - 1) * 18 + goesBack + 4;
    for (const [l, members] of layers.entries()) {
      const top = (most * boxHeight + (most - 1) * 18 - members.length * boxHeight - (members.length - 1) * 18) / 2 + 2;
      for (const [m, n] of members.entries())
        boxes[n] = { x: l * (boxWidth + tight), y: top + m * (boxHeight + 18) };
    }
  } else {
    const gap = long ? 40 : 30;
    width = Math.max(200, most * (boxWidth + 16) - 16) + (goesBack ? 40 : 0);
    height = layers.length * boxHeight + (layers.length - 1) * gap + 4;
    for (const [l, members] of layers.entries()) {
      const across = width - (goesBack ? 40 : 0);
      const left = (across - members.length * (boxWidth + 16) + 16) / 2;
      for (const [m, n] of members.entries())
        boxes[n] = { x: left + m * (boxWidth + 16), y: l * (boxHeight + gap) + 2 };
    }
  }
  const lineShapes: Shape[] = [],
    labels: Shape[] = [];
  for (const [n, { a, b, label }] of edges.entries()) {
    const from = boxes[a],
      to = boxes[b];
    let d: string,
      tip: [number, number, "right" | "down" | "up" | "left"],
      mid: [number, number];
    if (back.has(n) && beside) {
      const y = height - 12,
        x1 = from.x + boxWidth / 2,
        x2 = to.x + boxWidth / 2;
      d = `M${round(x1)} ${round(from.y + boxHeight)}V${round(y)}H${round(x2)}V${round(to.y + boxHeight + 7)}`;
      tip = [x2, to.y + boxHeight, "up"];
      mid = [(x1 + x2) / 2, y];
    } else if (back.has(n)) {
      const x = width - 12;
      d = `M${round(from.x + boxWidth)} ${round(from.y + boxHeight / 2)}H${round(x)}V${round(to.y + boxHeight / 2)}H${round(to.x + boxWidth + 7)}`;
      tip = [to.x + boxWidth, to.y + boxHeight / 2, "left"];
      mid = [x - 20, (from.y + to.y + boxHeight) / 2];
    } else if (beside) {
      const x1 = from.x + boxWidth,
        y1 = from.y + boxHeight / 2,
        x2 = to.x - 7,
        y2 = to.y + boxHeight / 2,
        bend = Math.min(40, (x2 - x1) / 2);
      d = `M${round(x1)} ${round(y1)}C${round(x1 + bend)} ${round(y1)} ${round(x2 - bend)} ${round(y2)} ${round(x2)} ${round(y2)}`;
      tip = [to.x, y2, "right"];
      mid = [(x1 + x2) / 2, (y1 + y2) / 2];
    } else {
      const x1 = from.x + boxWidth / 2,
        y1 = from.y + boxHeight,
        x2 = to.x + boxWidth / 2,
        y2 = to.y - 7,
        bend = (y2 - y1) / 2;
      d = `M${round(x1)} ${round(y1)}C${round(x1)} ${round(y1 + bend)} ${round(x2)} ${round(y2 - bend)} ${round(x2)} ${round(y2)}`;
      tip = [x2, to.y, "down"];
      mid = [(x1 + x2) / 2, (y1 + y2) / 2];
    }
    const [x, y, way] = tip;
    const head = {
      right: `M${round(x)} ${round(y)}l-8 -4.5v9z`,
      left: `M${round(x)} ${round(y)}l8 -4.5v9z`,
      down: `M${round(x)} ${round(y)}l-4.5 -8h9z`,
      up: `M${round(x)} ${round(y)}l-4.5 8h9z`,
    }[way];
    lineShapes.push(
      { tag: "path", at: { d, fill: "none", stroke: c.muted, "stroke-width": 1.5 } },
      { tag: "path", at: { d: head, fill: c.muted } },
    );
    if (label) {
      const wide = textWidth(label, 12) + 8;
      labels.push(
        { tag: "rect", at: { x: round(mid[0] - wide / 2), y: round(mid[1] - 9), width: round(wide), height: 18, fill: c.bg } },
        text(mid[0], mid[1] + 4, label, c.muted, { "font-size": 12, "text-anchor": "middle" }),
      );
    }
  }
  const boxShapes = flow.nodes.flatMap((_node, n): Shape[] => {
    const { x, y } = boxes[n];
    const first = y + boxHeight / 2 - ((lines[n].length - 1) * 18) / 2 + 4.5;
    return [
      {
        tag: "rect",
        at: { x: round(x + 0.75), y: round(y), width: round(boxWidth - 1.5), height: boxHeight, rx: 8, fill: c.soft, stroke: c.line, "stroke-width": 1.5 },
      },
      ...lines[n].map((line, row) =>
        text(x + boxWidth / 2, first + row * 18, line, c.text, { "text-anchor": "middle" }),
      ),
    ];
  });
  const name = (n: number) => flow.nodes[n].label;
  return {
    width: Math.ceil(width),
    height: Math.ceil(height),
    label: `${flow.title}. ${edges.map((e) => `${name(e.a)} → ${name(e.b)}${e.label ? ` (${e.label})` : ""}`).join(", ") || flow.nodes.map((node) => node.label).join(", ")}`,
    shapes: [...lineShapes, ...labels, ...boxShapes],
  };
}

export const escapeXml = (value: string) =>
  value
    // Not allowed in XML in any form.
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, "")
    .replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const shapeXml = (shape: Shape | string): string =>
  typeof shape === "string"
    ? escapeXml(shape)
    : `<${shape.tag}${Object.entries(shape.at)
        .map(([key, value]) => ` ${key}="${escapeXml(String(value))}"`)
        .join("")}>${(shape.in || []).map(shapeXml).join("")}</${shape.tag}>`;
export const FIGURE_FONT =
  "Pretendard, 'Malgun Gothic', 'Apple SD Gothic Neo', 'Noto Sans KR', sans-serif";
/** `background` fills it, for a picture that stands alone. */
export const drawingSvg = (drawing: Drawing, background?: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${drawing.width}" height="${drawing.height}" viewBox="0 0 ${drawing.width} ${drawing.height}" role="img" aria-label="${escapeXml(drawing.label)}" font-family="${FIGURE_FONT}">${background ? `<rect width="100%" height="100%" fill="${background}"></rect>` : ""}${drawing.shapes.map(shapeXml).join("")}</svg>`;
