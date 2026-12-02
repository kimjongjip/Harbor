import { ZipArchive } from "./zip";

/**
 * A read-only PowerPoint renderer. Slides become absolutely positioned DOM and
 * SVG built only with textContent, attributes this code computes, and blob:
 * image URLs. Deck text is never parsed as HTML, and nothing is fetched.
 */
const EMU_PX = 9525; // 914400 EMU per inch at 96 px per inch
const R_NS =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const SVG_NS = "http://www.w3.org/2000/svg";

type El = Element;
const kids = (el: El | null | undefined, name: string): El[] =>
  el ? Array.from(el.children).filter((c) => c.localName === name) : [];
const kid = (el: El | null | undefined, name: string): El | null =>
  el ? Array.from(el.children).find((c) => c.localName === name) || null : null;
const path = (el: El | null | undefined, ...names: string[]) =>
  names.reduce<El | null>((e, n) => kid(e, n), el || null);
const num = (value: string | null | undefined, fallback: number) => {
  const n = value === null || value === undefined ? NaN : Number(value);
  return Number.isFinite(n) ? n : fallback;
};
const px = (emu: number) => emu / EMU_PX;
function relId(el: El | null | undefined, name: string) {
  if (!el) return "";
  return (
    el.getAttributeNS(R_NS, name) ||
    Array.from(el.attributes).find((a) => a.localName === name && a.prefix)
      ?.value ||
    ""
  );
}
function resolvePart(base: string, target: string) {
  if (target.startsWith("/")) return target.slice(1);
  const parts = base.split("/").filter(Boolean);
  for (const segment of target.split("/")) {
    if (segment === "..") parts.pop();
    else if (segment && segment !== ".") parts.push(segment);
  }
  return parts.join("/");
}
const directory = (part: string) => part.split("/").slice(0, -1).join("/");

interface Rel {
  type: string;
  target: string;
  external: boolean;
}
interface Part {
  path: string;
  root: El;
  rels: Map<string, Rel>;
}

const imageTypes: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  jpe: "image/jpeg",
  gif: "image/gif",
  bmp: "image/bmp",
  webp: "image/webp",
  svg: "image/svg+xml",
  avif: "image/avif",
};

class Package {
  private parts = new Map<string, Promise<Part>>();
  private images = new Map<string, Promise<string | undefined>>();
  private urls: string[] = [];
  constructor(private zip: ZipArchive) {}
  has(name: string) {
    return this.zip.has(name);
  }
  part(name: string): Promise<Part> {
    let pending = this.parts.get(name);
    if (!pending) {
      pending = this.load(name);
      this.parts.set(name, pending);
    }
    return pending;
  }
  private async load(name: string): Promise<Part> {
    const root = await this.xml(name);
    const rels = new Map<string, Rel>();
    const file = name.split("/").pop()!;
    const relsName = `${directory(name)}/_rels/${file}.rels`.replace(/^\//, "");
    if (this.zip.has(relsName))
      for (const rel of kids(await this.xml(relsName), "Relationship")) {
        const external = rel.getAttribute("TargetMode") === "External";
        const target = rel.getAttribute("Target") || "";
        rels.set(rel.getAttribute("Id") || "", {
          type: rel.getAttribute("Type") || "",
          target: external ? target : resolvePart(directory(name), target),
          external,
        });
      }
    return { path: name, root, rels };
  }
  async xml(name: string) {
    const doc = new DOMParser().parseFromString(
      await this.zip.textOf(name),
      "application/xml",
    );
    if (doc.getElementsByTagName("parsererror").length)
      throw new Error(`${name}을 읽지 못했습니다.`);
    return doc.documentElement;
  }
  async related(part: Part, type: string) {
    for (const rel of part.rels.values())
      if (!rel.external && rel.type.endsWith("/" + type) && this.has(rel.target))
        return this.part(rel.target);
    return undefined;
  }
  /** A blob: URL for an embedded picture; linked or unsupported images stay empty. */
  image(part: Part, id: string): Promise<string | undefined> {
    const rel = part.rels.get(id);
    if (!rel || rel.external) return Promise.resolve(undefined);
    const mime = imageTypes[rel.target.split(".").pop()?.toLowerCase() || ""];
    if (!mime || !this.has(rel.target)) return Promise.resolve(undefined);
    let pending = this.images.get(rel.target);
    if (!pending) {
      pending = this.zip.bytesOf(rel.target).then(
        (bytes) => {
          const url = URL.createObjectURL(
            new Blob([bytes as BlobPart], { type: mime }),
          );
          this.urls.push(url);
          return url;
        },
        () => undefined,
      );
      this.images.set(rel.target, pending);
    }
    return pending;
  }
  dispose() {
    for (const url of this.urls) URL.revokeObjectURL(url);
    this.urls = [];
  }
}

interface Theme {
  colors: Record<string, string>;
  major: { latin?: string; ea?: string };
  minor: { latin?: string; ea?: string };
  fills: El[];
  backgrounds: El[];
  lines: El[];
}
function readTheme(root: El | undefined): Theme {
  const elements = path(root, "themeElements");
  const colors: Record<string, string> = {};
  for (const c of Array.from(path(elements, "clrScheme")?.children || [])) {
    const value = kid(c, "srgbClr")?.getAttribute("val") ||
      kid(c, "sysClr")?.getAttribute("lastClr");
    if (value && /^[0-9a-f]{6}$/i.test(value)) colors[c.localName] = value;
  }
  const fonts = (name: string) => {
    const font = path(elements, "fontScheme", name);
    return {
      latin: kid(font, "latin")?.getAttribute("typeface") || undefined,
      ea: kid(font, "ea")?.getAttribute("typeface") || undefined,
    };
  };
  const format = path(elements, "fmtScheme");
  return {
    colors,
    major: fonts("majorFont"),
    minor: fonts("minorFont"),
    fills: Array.from(path(format, "fillStyleLst")?.children || []),
    backgrounds: Array.from(path(format, "bgFillStyleLst")?.children || []),
    lines: kids(path(format, "lnStyleLst"), "ln"),
  };
}

interface Rgb {
  r: number;
  g: number;
  b: number;
  a: number;
}
const presetColors: Record<string, string> = {
  black: "000000",
  white: "FFFFFF",
  red: "FF0000",
  green: "008000",
  blue: "0000FF",
  yellow: "FFFF00",
  gray: "808080",
  grey: "808080",
  orange: "FFA500",
  purple: "800080",
};
function hexRgb(hex: string): Rgb {
  return {
    r: parseInt(hex.slice(0, 2), 16),
    g: parseInt(hex.slice(2, 4), 16),
    b: parseInt(hex.slice(4, 6), 16),
    a: 1,
  };
}
function toHsl({ r, g, b }: Rgb) {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B),
    min = Math.min(R, G, B);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h =
    max === R
      ? (G - B) / d + (G < B ? 6 : 0)
      : max === G
        ? (B - R) / d + 2
        : (R - G) / d + 4;
  return { h: h / 6, s, l };
}
function fromHsl(h: number, s: number, l: number, a: number): Rgb {
  if (!s) return { r: l * 255, g: l * 255, b: l * 255, a };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue = (t: number) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return {
    r: hue(h + 1 / 3) * 255,
    g: hue(h) * 255,
    b: hue(h - 1 / 3) * 255,
    a,
  };
}
const clamp = (v: number, low = 0, high = 1) => Math.min(high, Math.max(low, v));
function css({ r, g, b, a }: Rgb) {
  const c = (v: number) => Math.round(clamp(v, 0, 255));
  return a >= 1
    ? `rgb(${c(r)}, ${c(g)}, ${c(b)})`
    : `rgba(${c(r)}, ${c(g)}, ${c(b)}, ${clamp(a).toFixed(3)})`;
}

interface Scope {
  pkg: Package;
  theme: Theme;
  map: Record<string, string>;
  ids: { next: number };
}
const colorTags = ["srgbClr", "schemeClr", "sysClr", "prstClr", "scrgbClr", "hslClr"];
/** Resolve a DrawingML color (or a fill holding one) to CSS. */
function color(
  holder: El | null | undefined,
  scope: Scope,
  placeholder?: Rgb,
): Rgb | undefined {
  if (!holder) return undefined;
  const el = colorTags.includes(holder.localName)
    ? holder
    : Array.from(holder.children).find((c) => colorTags.includes(c.localName));
  if (!el) return undefined;
  let rgb: Rgb | undefined;
  const value = el.getAttribute("val") || "";
  switch (el.localName) {
    case "srgbClr":
      if (/^[0-9a-f]{6}$/i.test(value)) rgb = hexRgb(value);
      break;
    case "schemeClr": {
      if (value === "phClr") rgb = placeholder && { ...placeholder };
      else {
        const hex = scope.theme.colors[scope.map[value] || value];
        if (hex) rgb = hexRgb(hex);
      }
      break;
    }
    case "sysClr": {
      const hex =
        el.getAttribute("lastClr") ||
        (value === "windowText" ? "000000" : "FFFFFF");
      if (/^[0-9a-f]{6}$/i.test(hex)) rgb = hexRgb(hex);
      break;
    }
    case "prstClr":
      if (presetColors[value]) rgb = hexRgb(presetColors[value]);
      break;
    case "scrgbClr": {
      const p = (n: string) => clamp(num(el.getAttribute(n), 0) / 100000) * 255;
      rgb = { r: p("r"), g: p("g"), b: p("b"), a: 1 };
      break;
    }
    case "hslClr":
      rgb = fromHsl(
        num(el.getAttribute("hue"), 0) / 21600000,
        num(el.getAttribute("sat"), 0) / 100000,
        num(el.getAttribute("lum"), 0) / 100000,
        1,
      );
      break;
  }
  if (!rgb) return undefined;
  for (const mod of Array.from(el.children)) {
    const v = num(mod.getAttribute("val"), 100000) / 100000;
    if (mod.localName === "alpha") rgb.a = clamp(v);
    else if (mod.localName === "tint")
      rgb = {
        ...rgb,
        r: 255 - (255 - rgb.r) * v,
        g: 255 - (255 - rgb.g) * v,
        b: 255 - (255 - rgb.b) * v,
      };
    else if (mod.localName === "shade")
      rgb = { ...rgb, r: rgb.r * v, g: rgb.g * v, b: rgb.b * v };
    else if (["lumMod", "lumOff", "satMod"].includes(mod.localName)) {
      const hsl = toHsl(rgb);
      if (mod.localName === "lumMod") hsl.l = clamp(hsl.l * v);
      else if (mod.localName === "lumOff") hsl.l = clamp(hsl.l + v);
      else hsl.s = clamp(hsl.s * v);
      rgb = fromHsl(hsl.h, hsl.s, hsl.l, rgb.a);
    }
  }
  return rgb;
}

type Paint =
  | { kind: "none" }
  | { kind: "color"; value: string }
  | { kind: "gradient"; angle: number; stops: { offset: number; color: string }[] }
  | { kind: "image"; url?: string };

async function paint(
  fill: El | null | undefined,
  scope: Scope,
  part: Part,
  placeholder?: Rgb,
): Promise<Paint | undefined> {
  if (!fill) return undefined;
  switch (fill.localName) {
    case "noFill":
      return { kind: "none" };
    case "solidFill": {
      const c = color(fill, scope, placeholder);
      return c ? { kind: "color", value: css(c) } : undefined;
    }
    case "gradFill": {
      const stops = kids(path(fill, "gsLst"), "gs")
        .map((gs) => ({
          offset: clamp(num(gs.getAttribute("pos"), 0) / 100000),
          rgb: color(gs, scope, placeholder),
        }))
        .filter((s) => s.rgb)
        .map((s) => ({ offset: s.offset, color: css(s.rgb!) }))
        .sort((a, b) => a.offset - b.offset);
      if (!stops.length) return undefined;
      return {
        kind: "gradient",
        angle: num(kid(fill, "lin")?.getAttribute("ang"), 5400000) / 60000,
        stops,
      };
    }
    case "pattFill": {
      const c = color(kid(fill, "fgClr"), scope, placeholder);
      return c ? { kind: "color", value: css(c) } : undefined;
    }
    case "blipFill":
      return {
        kind: "image",
        url: await scope.pkg.image(part, relId(kid(fill, "blip"), "embed")),
      };
  }
  return undefined;
}
const fillTags = ["noFill", "solidFill", "gradFill", "pattFill", "blipFill", "grpFill"];
const fillOf = (el: El | null | undefined) =>
  el ? Array.from(el.children).find((c) => fillTags.includes(c.localName)) : undefined;

/** A theme style reference (p:style fillRef/lnRef): idx picks a theme style, its color is phClr. */
function themeStyle(list: El[], ref: El | null) {
  const index = num(ref?.getAttribute("idx"), 0);
  if (!ref || index < 1) return undefined;
  return list[(index >= 1001 ? index - 1001 : index - 1)] as El | undefined;
}

interface Stroke {
  width: number;
  color: string;
  dash?: string;
  head?: string;
  tail?: string;
}
async function stroke(
  ln: El | null,
  style: El | null,
  scope: Scope,
  part: Part,
): Promise<Stroke | undefined> {
  const ref = kid(style, "lnRef");
  const themed = themeStyle(scope.theme.lines, ref);
  if (ln && kid(ln, "noFill")) return undefined;
  const own = ln && fillOf(ln);
  const p = own
    ? await paint(own, scope, part)
    : themed
      ? await paint(fillOf(themed), scope, part, color(ref, scope))
      : undefined;
  if (!p || p.kind !== "color") return undefined;
  const width = px(num(ln?.getAttribute("w"), num(themed?.getAttribute("w"), 9525)));
  const dash = kid(ln, "prstDash")?.getAttribute("val") || "solid";
  const unit = Math.max(1, width);
  const dashes: Record<string, number[]> = {
    dash: [4, 3],
    sysDash: [3, 1],
    dot: [1, 1],
    sysDot: [1, 1],
    lgDash: [8, 3],
    dashDot: [4, 3, 1, 3],
    lgDashDot: [8, 3, 1, 3],
    sysDashDot: [3, 1, 1, 1],
  };
  const end = (name: string) => {
    const type = kid(ln, name)?.getAttribute("type");
    return type && type !== "none" ? type : undefined;
  };
  return {
    width,
    color: p.value,
    ...(dashes[dash] ? { dash: dashes[dash].map((d) => d * unit).join(" ") } : {}),
    ...(end("headEnd") ? { head: end("headEnd") } : {}),
    ...(end("tailEnd") ? { tail: end("tailEnd") } : {}),
  };
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
  flipH: boolean;
  flipV: boolean;
}
function readBox(xfrm: El | null): Box | undefined {
  const off = kid(xfrm, "off"),
    ext = kid(xfrm, "ext");
  if (!xfrm || !off || !ext) return undefined;
  return {
    x: px(num(off.getAttribute("x"), 0)),
    y: px(num(off.getAttribute("y"), 0)),
    w: px(num(ext.getAttribute("cx"), 0)),
    h: px(num(ext.getAttribute("cy"), 0)),
    rot: num(xfrm.getAttribute("rot"), 0) / 60000,
    flipH: xfrm.getAttribute("flipH") === "1",
    flipV: xfrm.getAttribute("flipV") === "1",
  };
}
type Mapper = (box: Box) => Box;
const identity: Mapper = (box) => box;

interface Ph {
  type: string;
  idx?: string;
}
function placeholderOf(shape: El): Ph | undefined {
  const nv = Array.from(shape.children).find((c) => c.localName.startsWith("nv"));
  const ph = path(nv, "nvPr", "ph");
  if (!ph) return undefined;
  return {
    type: ph.getAttribute("type") || "body",
    ...(ph.getAttribute("idx") ? { idx: ph.getAttribute("idx")! } : {}),
  };
}
const phKind = (type: string) =>
  type === "ctrTitle" ? "title" : type === "subTitle" || type === "obj" ? "body" : type;
function findPlaceholder(tree: El | null, ph: Ph): El | undefined {
  if (!tree) return undefined;
  const shapes = Array.from(tree.children).filter((c) => c.localName === "sp");
  const withPh = shapes
    .map((s) => ({ s, p: placeholderOf(s) }))
    .filter((x): x is { s: El; p: Ph } => !!x.p);
  return (
    (ph.idx !== undefined && withPh.find((x) => x.p.idx === ph.idx)?.s) ||
    withPh.find((x) => x.p.type === ph.type)?.s ||
    withPh.find((x) => phKind(x.p.type) === phKind(ph.type))?.s
  );
}

interface Layers {
  slide: Part;
  layout?: Part;
  master?: Part;
  presentation: Part;
  number: number;
}

/** Paragraph style sources for one shape, nearest first. */
class TextStyle {
  constructor(
    private sources: (El | null | undefined)[],
    readonly fontScale = 1,
    readonly spacingReduction = 0,
    readonly color?: Rgb,
    readonly fontRef?: string,
  ) {}
  levels(level: number) {
    return this.sources
      .map((s) => kid(s, `lvl${level + 1}pPr`))
      .filter((e): e is El => !!e);
  }
}

function fontFamily(face: string | null | undefined, ea: string | null | undefined, theme: Theme) {
  const resolve = (value: string | null | undefined) => {
    if (!value) return undefined;
    if (value === "+mj-lt") return theme.major.latin;
    if (value === "+mn-lt") return theme.minor.latin;
    if (value === "+mj-ea") return theme.major.ea;
    if (value === "+mn-ea") return theme.minor.ea;
    return value;
  };
  const names = [resolve(face), resolve(ea)]
    .filter((v): v is string => !!v)
    .map((v) => `"${v.replace(/["\\\n\r]/g, "")}"`);
  return [
    ...names,
    '"Malgun Gothic"',
    '"Apple SD Gothic Neo"',
    '"Noto Sans CJK KR"',
    "sans-serif",
  ].join(", ");
}

const alignments: Record<string, string> = {
  l: "left",
  ctr: "center",
  r: "right",
  just: "justify",
  dist: "justify",
  justLow: "justify",
};

function autoNumber(scheme: string, n: number) {
  const roman = (value: number) => {
    const table: [number, string][] = [
      [1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"],
      [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"],
    ];
    let out = "";
    for (const [v, s] of table) while (value >= v) (out += s), (value -= v);
    return out;
  };
  const alpha = (value: number) => {
    let out = "";
    while (value > 0) {
      value--;
      out = String.fromCharCode(97 + (value % 26)) + out;
      value = Math.floor(value / 26);
    }
    return out;
  };
  const base = /^roman/.test(scheme)
    ? roman(n)
    : /^alpha/.test(scheme)
      ? alpha(n)
      : String(n);
  const text = /Uc/.test(scheme) ? base.toUpperCase() : base;
  if (/ParenBoth$/.test(scheme)) return `(${text})`;
  if (/ParenR$/.test(scheme)) return `${text})`;
  if (/Period$/.test(scheme)) return `${text}.`;
  return text;
}

function renderParagraphs(
  body: El,
  style: TextStyle,
  scope: Scope,
  number: number,
  target: HTMLElement,
) {
  const doc = target.ownerDocument;
  const counters: number[] = [];
  for (const p of kids(body, "p")) {
    const pPr = kid(p, "pPr");
    const level = clamp(num(pPr?.getAttribute("lvl"), 0), 0, 8);
    const levels = style.levels(level);
    const chain = [pPr, ...levels].filter((e): e is El => !!e);
    const pAttr = (name: string) => {
      for (const e of chain) if (e.hasAttribute(name)) return e.getAttribute(name);
      return null;
    };
    const pChild = (name: string) => {
      for (const e of chain) {
        const found = kid(e, name);
        if (found) return found;
      }
      return null;
    };
    const runDefaults = chain.map((e) => kid(e, "defRPr")).filter((e): e is El => !!e);
    const runAttr = (rPr: El | null, name: string) => {
      if (rPr?.hasAttribute(name)) return rPr.getAttribute(name);
      for (const e of runDefaults) if (e.hasAttribute(name)) return e.getAttribute(name);
      return null;
    };
    const runChild = (rPr: El | null, name: string) =>
      kid(rPr, name) || runDefaults.map((e) => kid(e, name)).find(Boolean) || null;
    const runColor = (rPr: El | null) => {
      const own = kid(rPr, "solidFill");
      const c =
        (own && color(own, scope)) ||
        (style.color && !own ? style.color : undefined) ||
        color(runChild(rPr, "solidFill"), scope);
      return css(c || hexRgb(scope.theme.colors[scope.map.tx1 || "dk1"] || "000000"));
    };
    const size = (rPr: El | null) =>
      (num(runAttr(rPr, "sz"), 1800) / 100) * (4 / 3) * style.fontScale;

    const para = doc.createElement("div");
    para.className = "pptx-p";
    para.style.textAlign = alignments[pAttr("algn") || "l"] || "left";
    const marL = px(num(pAttr("marL"), 0));
    const indent = px(num(pAttr("indent"), 0));
    para.style.paddingLeft = `${Math.max(0, marL)}px`;
    para.style.textIndent = `${indent}px`;
    const runs = Array.from(p.children).filter((c) =>
      ["r", "br", "fld"].includes(c.localName),
    );
    const firstRun = kid(runs.find((r) => r.localName !== "br") || null, "rPr");
    const lead = size(firstRun || kid(p, "endParaRPr"));
    const spacing = (name: string) => {
      const holder = pChild(name);
      const pts = path(holder, "spcPts")?.getAttribute("val");
      if (pts) return (num(pts, 0) / 100) * (4 / 3);
      const pct = path(holder, "spcPct")?.getAttribute("val");
      return pct ? (num(pct, 0) / 100000) * lead : 0;
    };
    const lineHolder = pChild("lnSpc");
    const linePct = path(lineHolder, "spcPct")?.getAttribute("val");
    const linePts = path(lineHolder, "spcPts")?.getAttribute("val");
    para.style.lineHeight = linePts
      ? `${(num(linePts, 0) / 100) * (4 / 3)}px`
      : String(
          Math.max(0.6, (num(linePct, 100000) / 100000) * 1.2 * (1 - style.spacingReduction)),
        );
    para.style.marginTop = `${spacing("spcBef")}px`;
    para.style.marginBottom = `${spacing("spcAft")}px`;

    // Bullets: the nearest definition wins, buNone included.
    let bullet: El | null = null;
    for (const e of chain) {
      const found = Array.from(e.children).find((c) =>
        ["buNone", "buChar", "buAutoNum", "buBlip"].includes(c.localName),
      );
      if (found) {
        bullet = found;
        break;
      }
    }
    const hasText = runs.some((r) => (r.textContent || "").length);
    counters.length = Math.min(counters.length, level + 1);
    if (bullet && hasText && bullet.localName !== "buNone") {
      const mark = doc.createElement("span");
      mark.className = "pptx-bullet";
      if (bullet.localName === "buAutoNum") {
        counters[level] =
          (counters[level] ?? num(bullet.getAttribute("startAt"), 1) - 1) + 1;
        mark.textContent = autoNumber(
          bullet.getAttribute("type") || "arabicPeriod",
          counters[level],
        );
      } else {
        counters[level] = 0;
        mark.textContent = bullet.getAttribute("char") || "•";
      }
      const font = pChild("buFont")?.getAttribute("typeface");
      if (font && !/^(Wingdings|Symbol)/i.test(font))
        mark.style.fontFamily = fontFamily(font, null, scope.theme);
      const bulletColor = color(pChild("buClr"), scope);
      mark.style.color = bulletColor ? css(bulletColor) : runColor(firstRun);
      const points = pChild("buSzPts")?.getAttribute("val");
      mark.style.fontSize = points
        ? `${(num(points, 1800) / 100) * (4 / 3) * style.fontScale}px`
        : `${lead * (num(pChild("buSzPct")?.getAttribute("val"), 100000) / 100000)}px`;
      // A hanging indent puts the bullet in the negative indent gap.
      const gap = indent < 0 ? -indent : lead * 0.6;
      mark.style.display = "inline-block";
      mark.style.minWidth = `${gap}px`;
      mark.style.textIndent = "0";
      para.append(mark);
    } else counters[level] = 0;

    for (const r of runs) {
      if (r.localName === "br") {
        para.append(doc.createElement("br"));
        continue;
      }
      const rPr = kid(r, "rPr");
      const span = doc.createElement("span");
      let text = kid(r, "t")?.textContent || "";
      if (r.localName === "fld" && /slidenum/i.test(r.getAttribute("type") || ""))
        text = String(number);
      span.textContent = text;
      span.style.fontSize = `${size(rPr)}px`;
      span.style.color = runColor(rPr);
      span.style.fontFamily = fontFamily(
        runChild(rPr, "latin")?.getAttribute("typeface") ||
          (style.fontRef === "major" ? "+mj-lt" : "+mn-lt"),
        runChild(rPr, "ea")?.getAttribute("typeface") || "+mn-ea",
        scope.theme,
      );
      if (runAttr(rPr, "b") === "1") span.style.fontWeight = "700";
      if (runAttr(rPr, "i") === "1") span.style.fontStyle = "italic";
      const decorations = [
        runAttr(rPr, "u") && runAttr(rPr, "u") !== "none" ? "underline" : "",
        runAttr(rPr, "strike") && runAttr(rPr, "strike") !== "noStrike"
          ? "line-through"
          : "",
      ].filter(Boolean);
      if (decorations.length) span.style.textDecoration = decorations.join(" ");
      const baseline = num(runAttr(rPr, "baseline"), 0);
      if (baseline) {
        span.style.verticalAlign = baseline > 0 ? "super" : "sub";
        span.style.fontSize = `${size(rPr) * 0.7}px`;
      }
      if (runAttr(rPr, "cap") === "all") span.style.textTransform = "uppercase";
      const letter = num(runAttr(rPr, "spc"), 0);
      if (letter) span.style.letterSpacing = `${(letter / 100) * (4 / 3)}px`;
      const highlight = color(kid(rPr, "highlight"), scope);
      if (highlight) span.style.backgroundColor = css(highlight);
      para.append(span);
    }
    if (!hasText) {
      // Keep the height of an empty line.
      const blank = doc.createElement("span");
      blank.textContent = "​";
      blank.style.fontSize = `${lead}px`;
      para.append(blank);
    }
    target.append(para);
  }
}

function bodyProperties(sources: (El | null | undefined)[]) {
  const bodies = sources.map((s) => kid(s, "bodyPr")).filter((e): e is El => !!e);
  const attr = (name: string) => {
    for (const b of bodies) if (b.hasAttribute(name)) return b.getAttribute(name);
    return null;
  };
  const autofit = kid(bodies[0], "normAutofit");
  return {
    anchor: attr("anchor") || "t",
    insets: [
      px(num(attr("tIns"), 45720)),
      px(num(attr("rIns"), 91440)),
      px(num(attr("bIns"), 45720)),
      px(num(attr("lIns"), 91440)),
    ],
    wrap: attr("wrap") !== "none",
    vertical: attr("vert") || "horz",
    rotation: num(attr("rot"), 0) / 60000,
    fontScale: num(autofit?.getAttribute("fontScale"), 100000) / 100000,
    spacingReduction: num(autofit?.getAttribute("lnSpcReduction"), 0) / 100000,
  };
}

/** Preset geometry as an SVG path in the shape's own box. */
function geometry(prst: string, w: number, h: number, adjust: Record<string, number>, spPr: El | null) {
  const ss = Math.min(w, h);
  const adj = (name: string, fallback: number) => (adjust[name] ?? fallback) / 100000;
  const poly = (points: [number, number][]) =>
    "M" + points.map(([x, y]) => `${x} ${y}`).join(" L") + " Z";
  switch (prst) {
    case "ellipse":
    case "flowChartConnector":
    case "donut":
      return `M0 ${h / 2} A${w / 2} ${h / 2} 0 1 0 ${w} ${h / 2} A${w / 2} ${h / 2} 0 1 0 0 ${h / 2} Z`;
    case "roundRect":
    case "flowChartAlternateProcess":
    case "round2SameRect":
    case "flowChartTerminator": {
      const r = prst === "flowChartTerminator" ? h / 2 : Math.min(ss * adj("adj", 16667), w / 2, h / 2);
      return `M${r} 0 H${w - r} A${r} ${r} 0 0 1 ${w} ${r} V${h - r} A${r} ${r} 0 0 1 ${w - r} ${h} H${r} A${r} ${r} 0 0 1 0 ${h - r} V${r} A${r} ${r} 0 0 1 ${r} 0 Z`;
    }
    case "triangle":
    case "flowChartExtract":
      return poly([[w * adj("adj", 50000), 0], [w, h], [0, h]]);
    case "rtTriangle":
      return poly([[0, 0], [w, h], [0, h]]);
    case "diamond":
    case "flowChartDecision":
      return poly([[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]]);
    case "parallelogram":
    case "flowChartInputOutput": {
      const o = ss * adj("adj", 25000);
      return poly([[o, 0], [w, 0], [w - o, h], [0, h]]);
    }
    case "trapezoid": {
      const o = ss * adj("adj", 25000);
      return poly([[0, h], [o, 0], [w - o, 0], [w, h]]);
    }
    case "hexagon": {
      const o = ss * adj("adj", 25000);
      return poly([[o, 0], [w - o, 0], [w, h / 2], [w - o, h], [o, h], [0, h / 2]]);
    }
    case "octagon": {
      const o = ss * adj("adj", 29289);
      return poly([[o, 0], [w - o, 0], [w, o], [w, h - o], [w - o, h], [o, h], [0, h - o], [0, o]]);
    }
    case "pentagon":
      return poly([[w / 2, 0], [w, h * 0.38], [w * 0.81, h], [w * 0.19, h], [0, h * 0.38]]);
    case "homePlate": {
      const t = ss * adj("adj", 50000);
      return poly([[0, 0], [w - t, 0], [w, h / 2], [w - t, h], [0, h]]);
    }
    case "chevron": {
      const t = ss * adj("adj", 50000);
      return poly([[0, 0], [w - t, 0], [w, h / 2], [w - t, h], [0, h], [t, h / 2]]);
    }
    case "rightArrow":
    case "leftArrow": {
      const shaft = h * adj("adj1", 50000);
      const head = Math.min(w, ss * adj("adj2", 50000));
      const top = (h - shaft) / 2;
      const right: [number, number][] = [
        [0, top], [w - head, top], [w - head, 0], [w, h / 2],
        [w - head, h], [w - head, h - top], [0, h - top],
      ];
      return poly(prst === "rightArrow" ? right : right.map(([x, y]) => [w - x, y]));
    }
    case "upArrow":
    case "downArrow": {
      const shaft = w * adj("adj1", 50000);
      const head = Math.min(h, ss * adj("adj2", 50000));
      const left = (w - shaft) / 2;
      const down: [number, number][] = [
        [left, 0], [w - left, 0], [w - left, h - head], [w, h - head],
        [w / 2, h], [0, h - head], [left, h - head],
      ];
      return poly(prst === "downArrow" ? down : down.map(([x, y]) => [x, h - y]));
    }
    case "plus":
    case "mathPlus": {
      const o = ss * adj("adj", 25000);
      return poly([
        [o, 0], [w - o, 0], [w - o, o], [w, o], [w, h - o], [w - o, h - o],
        [w - o, h], [o, h], [o, h - o], [0, h - o], [0, o], [o, o],
      ]);
    }
    case "star5": {
      const points: [number, number][] = [];
      for (let i = 0; i < 10; i++) {
        const r = i % 2 ? 0.38 : 1;
        const a = -Math.PI / 2 + (i * Math.PI) / 5;
        points.push([w / 2 + (w / 2) * r * Math.cos(a), h / 2 + (h / 2) * r * Math.sin(a)]);
      }
      return poly(points);
    }
    case "line":
    case "straightConnector1":
      return `M0 0 L${w} ${h}`;
    case "bentConnector2":
      return `M0 0 L${w} 0 L${w} ${h}`;
    case "bentConnector3":
    case "bentConnector4":
    case "bentConnector5":
      return `M0 0 L${w / 2} 0 L${w / 2} ${h} L${w} ${h}`;
    case "curvedConnector2":
    case "curvedConnector3":
    case "curvedConnector4":
    case "curvedConnector5":
      return `M0 0 C${w / 2} 0 ${w / 2} ${h} ${w} ${h}`;
    case "custom":
      return customGeometry(spPr, w, h) || `M0 0 H${w} V${h} H0 Z`;
  }
  return `M0 0 H${w} V${h} H0 Z`;
}

function customGeometry(spPr: El | null, w: number, h: number) {
  const list = path(spPr, "custGeom", "pathLst");
  if (!list) return undefined;
  let d = "";
  for (const p of kids(list, "path")) {
    const pw = num(p.getAttribute("w"), 0) || 1,
      ph = num(p.getAttribute("h"), 0) || 1;
    const sx = p.hasAttribute("w") ? w / pw : 1 / EMU_PX,
      sy = p.hasAttribute("h") ? h / ph : 1 / EMU_PX;
    const pt = (el: El) =>
      `${num(el.getAttribute("x"), 0) * sx} ${num(el.getAttribute("y"), 0) * sy}`;
    for (const cmd of Array.from(p.children)) {
      const pts = kids(cmd, "pt");
      if (cmd.localName === "moveTo" && pts[0]) d += `M${pt(pts[0])} `;
      else if (cmd.localName === "lnTo" && pts[0]) d += `L${pt(pts[0])} `;
      else if (cmd.localName === "cubicBezTo" && pts.length === 3)
        d += `C${pts.map(pt).join(" ")} `;
      else if (cmd.localName === "quadBezTo" && pts.length === 2)
        d += `Q${pts.map(pt).join(" ")} `;
      else if (cmd.localName === "close") d += "Z ";
    }
  }
  return d.trim() || undefined;
}

function svg<K extends keyof SVGElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Record<string, string | number>,
) {
  const el = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

function place(el: HTMLElement, box: Box, rotate = true) {
  el.style.position = "absolute";
  el.style.left = `${box.x}px`;
  el.style.top = `${box.y}px`;
  el.style.width = `${box.w}px`;
  el.style.height = `${box.h}px`;
  if (rotate && box.rot) el.style.transform = `rotate(${box.rot}deg)`;
}

function drawGeometry(
  doc: Document,
  box: Box,
  d: string,
  fill: Paint | undefined,
  line: Stroke | undefined,
  scope: Scope,
  closed: boolean,
) {
  const w = Math.max(box.w, 1),
    h = Math.max(box.h, 1);
  const root = svg(doc, "svg", {
    width: w,
    height: h,
    viewBox: `0 0 ${w} ${h}`,
    overflow: "visible",
  });
  root.setAttribute("class", "pptx-geometry");
  if (box.flipH || box.flipV)
    root.style.transform = `scale(${box.flipH ? -1 : 1}, ${box.flipV ? -1 : 1})`;
  const defs = svg(doc, "defs", {});
  root.append(defs);
  const shape = svg(doc, "path", { d });
  let fillValue = "none";
  if (closed && fill?.kind === "color") fillValue = fill.value;
  else if (closed && fill?.kind === "gradient") {
    const id = `pptx-g${scope.ids.next++}`;
    const angle = (fill.angle * Math.PI) / 180;
    const gradient = svg(doc, "linearGradient", {
      id,
      x1: 0.5 - Math.cos(angle) / 2,
      y1: 0.5 - Math.sin(angle) / 2,
      x2: 0.5 + Math.cos(angle) / 2,
      y2: 0.5 + Math.sin(angle) / 2,
    });
    for (const s of fill.stops)
      gradient.append(svg(doc, "stop", { offset: s.offset, "stop-color": s.color }));
    defs.append(gradient);
    fillValue = `url(#${id})`;
  } else if (closed && fill?.kind === "image" && fill.url) {
    const id = `pptx-c${scope.ids.next++}`;
    const clip = svg(doc, "clipPath", { id });
    clip.append(svg(doc, "path", { d }));
    defs.append(clip);
    const image = svg(doc, "image", {
      href: fill.url,
      width: w,
      height: h,
      preserveAspectRatio: "none",
      "clip-path": `url(#${id})`,
    });
    root.append(image);
  }
  shape.setAttribute("fill", fillValue);
  if (line) {
    shape.setAttribute("stroke", line.color);
    shape.setAttribute("stroke-width", String(line.width));
    if (line.dash) shape.setAttribute("stroke-dasharray", line.dash);
    shape.setAttribute("stroke-linejoin", "round");
    for (const [end, name] of [
      [line.head, "marker-start"],
      [line.tail, "marker-end"],
    ] as const) {
      if (!end) continue;
      const id = `pptx-m${scope.ids.next++}`;
      const marker = svg(doc, "marker", {
        id,
        viewBox: "0 0 10 10",
        refX: 9,
        refY: 5,
        markerWidth: 4,
        markerHeight: 4,
        orient: "auto-start-reverse",
      });
      marker.append(svg(doc, "path", { d: "M0 0 L10 5 L0 10 Z", fill: line.color }));
      defs.append(marker);
      shape.setAttribute(name, `url(#${id})`);
    }
  } else shape.setAttribute("stroke", "none");
  root.append(shape);
  return root;
}

function unsupported(doc: Document, box: Box, label: string) {
  const el = doc.createElement("div");
  el.className = "pptx-unsupported";
  place(el, box);
  const text = doc.createElement("span");
  text.textContent = label;
  el.append(text);
  return el;
}

async function renderShape(
  shape: El,
  layers: Layers,
  scope: Scope,
  part: Part,
  target: HTMLElement,
  map: Mapper,
  inherited: boolean,
) {
  const doc = target.ownerDocument;
  const spPr = kid(shape, "spPr");
  const style = kid(shape, "style");
  const ph = placeholderOf(shape);
  if (inherited && ph) return; // Layout and master placeholders are only templates.
  const layoutTree = path(layers.layout?.root, "cSld", "spTree");
  const masterTree = path(layers.master?.root, "cSld", "spTree");
  const layoutPh = ph && !inherited ? findPlaceholder(layoutTree, ph) : undefined;
  const masterPh = ph && !inherited
    ? findPlaceholder(masterTree, layoutPh ? placeholderOf(layoutPh) || ph : ph)
    : undefined;
  const templates = [layoutPh, masterPh].filter((e): e is El => !!e);
  const own = readBox(kid(spPr, "xfrm"));
  const found = own || templates.map((t) => readBox(path(t, "spPr", "xfrm"))).find(Boolean);
  if (!found) return;
  const box = map(found);
  const body = kid(shape, "txBody");
  const geometryEl = [spPr, ...templates.map((t) => kid(t, "spPr"))].find(
    (s) => kid(s, "prstGeom") || kid(s, "custGeom"),
  );
  const prst = kid(geometryEl, "custGeom")
    ? "custom"
    : kid(geometryEl, "prstGeom")?.getAttribute("prst") || "rect";
  const adjust: Record<string, number> = {};
  for (const gd of kids(path(geometryEl, "prstGeom", "avLst"), "gd")) {
    const m = /^val\s+(-?\d+)/.exec(gd.getAttribute("fmla") || "");
    if (m) adjust[gd.getAttribute("name") || ""] = Number(m[1]);
  }
  const ownFill = fillOf(spPr) || templates.map((t) => fillOf(kid(t, "spPr"))).find(Boolean);
  const fillRef = kid(style, "fillRef");
  // A theme fill style is itself a fill element (solidFill, gradFill...) whose
  // phClr takes the style reference's color.
  const fill = ownFill
    ? await paint(ownFill, scope, part)
    : await paint(themeStyle(scope.theme.fills, fillRef), scope, part, color(fillRef, scope));
  const ln = kid(spPr, "ln") || templates.map((t) => path(t, "spPr", "ln")).find(Boolean) || null;
  const line = await stroke(ln, style, scope, part);
  const connector = shape.localName === "cxnSp" || /^(line|straightConnector1|bent|curved)/.test(prst);

  const holder = doc.createElement("div");
  holder.className = "pptx-shape";
  place(holder, box);
  const visibleFill = fill && fill.kind !== "none";
  if (visibleFill || line)
    holder.append(
      drawGeometry(doc, box, geometry(prst, box.w, box.h, adjust, spPr), fill, line, scope, !connector),
    );
  if (body && (body.textContent || "").trim()) {
    const masterStyles = path(layers.master?.root, "txStyles");
    const kind = ph ? phKind(ph.type) : "";
    const level =
      kind === "title"
        ? kid(masterStyles, "titleStyle")
        : kind === "body"
          ? kid(masterStyles, "bodyStyle")
          : kid(masterStyles, "otherStyle");
    const props = bodyProperties([body, ...templates.map((t) => kid(t, "txBody"))]);
    const fontRef = kid(style, "fontRef");
    const text = new TextStyle(
      [
        kid(body, "lstStyle"),
        ...templates.map((t) => path(t, "txBody", "lstStyle")),
        ph ? level : null,
        ph ? null : kid(masterStyles, "otherStyle"),
        kid(layers.presentation.root, "defaultTextStyle"),
      ],
      props.fontScale,
      props.spacingReduction,
      color(fontRef, scope),
      fontRef?.getAttribute("idx") || undefined,
    );
    const frame = doc.createElement("div");
    frame.className = "pptx-text";
    frame.style.padding = props.insets.map((v) => `${v}px`).join(" ");
    frame.style.justifyContent =
      props.anchor === "ctr" ? "center" : props.anchor === "b" ? "flex-end" : "flex-start";
    if (!props.wrap) frame.style.whiteSpace = "pre";
    if (props.vertical === "vert" || props.vertical === "eaVert" || props.vertical === "vert270") {
      frame.style.writingMode = "vertical-rl";
      if (props.vertical === "vert270") frame.style.transform = "rotate(180deg)";
    }
    if (props.rotation) frame.style.transform = `rotate(${props.rotation}deg)`;
    renderParagraphs(body, text, scope, layers.number, frame);
    holder.append(frame);
  }
  if (holder.childNodes.length) target.append(holder);
}

async function renderPicture(pic: El, layers: Layers, scope: Scope, part: Part, target: HTMLElement, map: Mapper, inherited: boolean) {
  const doc = target.ownerDocument;
  const ph = placeholderOf(pic);
  const spPr = kid(pic, "spPr");
  let found = readBox(kid(spPr, "xfrm"));
  if (!found && ph && !inherited) {
    const template =
      findPlaceholder(path(layers.layout?.root, "cSld", "spTree"), ph) ||
      findPlaceholder(path(layers.master?.root, "cSld", "spTree"), ph);
    found = readBox(path(template, "spPr", "xfrm"));
  }
  if (!found) return;
  const box = map(found);
  const blipFill = kid(pic, "blipFill");
  const url = await scope.pkg.image(part, relId(kid(blipFill, "blip"), "embed"));
  if (!url) {
    const rel = part.rels.get(relId(kid(blipFill, "blip"), "embed") || relId(kid(blipFill, "blip"), "link"));
    const ext = rel?.target.split(".").pop()?.toUpperCase();
    target.append(
      unsupported(doc, box, rel?.external ? "연결된 그림 · 미리보기에서 불러오지 않습니다" : `그림 · ${ext || "알 수 없는"} 형식은 미리볼 수 없습니다`),
    );
    return;
  }
  const holder = doc.createElement("div");
  holder.className = "pptx-picture";
  place(holder, box);
  const crop = kid(blipFill, "srcRect");
  const c = (n: string) => num(crop?.getAttribute(n), 0) / 100000;
  const [l, t, r, b] = [c("l"), c("t"), c("r"), c("b")];
  const image = doc.createElement("img");
  image.src = url;
  image.alt = "";
  image.draggable = false;
  const fullW = box.w / Math.max(0.01, 1 - l - r),
    fullH = box.h / Math.max(0.01, 1 - t - b);
  image.style.width = `${fullW}px`;
  image.style.height = `${fullH}px`;
  image.style.left = `${-l * fullW}px`;
  image.style.top = `${-t * fullH}px`;
  if (box.flipH || box.flipV)
    image.style.transform = `scale(${box.flipH ? -1 : 1}, ${box.flipV ? -1 : 1})`;
  const prst = path(spPr, "prstGeom")?.getAttribute("prst");
  if (prst === "ellipse") holder.style.borderRadius = "50%";
  holder.append(image);
  const line = await stroke(kid(spPr, "ln"), kid(pic, "style"), scope, part);
  if (line) holder.style.outline = `${line.width}px solid ${line.color}`;
  target.append(holder);
}

function tint(rgb: Rgb, amount: number): string {
  return css({
    r: 255 - (255 - rgb.r) * amount,
    g: 255 - (255 - rgb.g) * amount,
    b: 255 - (255 - rgb.b) * amount,
    a: rgb.a,
  });
}

function renderTable(tbl: El, box: Box, layers: Layers, scope: Scope, target: HTMLElement) {
  const doc = target.ownerDocument;
  const holder = doc.createElement("div");
  holder.className = "pptx-table";
  place(holder, box);
  const table = doc.createElement("table");
  const tblPr = kid(tbl, "tblPr");
  const widths = kids(path(tbl, "tblGrid"), "gridCol").map((g) => px(num(g.getAttribute("w"), 0)));
  const group = doc.createElement("colgroup");
  for (const w of widths) {
    const col = doc.createElement("col");
    col.style.width = `${w}px`;
    group.append(col);
  }
  table.append(group);
  table.style.width = `${widths.reduce((a, b) => a + b, 0)}px`;
  // Built-in table styles live inside PowerPoint, not the file. A styled table
  // gets the common accent look: a solid header row and light banded rows.
  const styled = !!kid(tblPr, "tableStyleId")?.textContent?.trim();
  const firstRow = tblPr?.getAttribute("firstRow") === "1";
  const bandRow = tblPr?.getAttribute("bandRow") === "1";
  const accent = hexRgb(scope.theme.colors.accent1 || "4472C4");
  const otherStyle = path(layers.master?.root, "txStyles", "otherStyle");
  kids(tbl, "tr").forEach((tr, rowIndex) => {
    const row = doc.createElement("tr");
    row.style.height = `${px(num(tr.getAttribute("h"), 0))}px`;
    for (const tc of kids(tr, "tc")) {
      if (tc.getAttribute("hMerge") === "1" || tc.getAttribute("vMerge") === "1") continue;
      const cell = doc.createElement("td");
      const span = num(tc.getAttribute("gridSpan"), 1),
        rowSpan = num(tc.getAttribute("rowSpan"), 1);
      if (span > 1) cell.colSpan = span;
      if (rowSpan > 1) cell.rowSpan = rowSpan;
      const tcPr = kid(tc, "tcPr");
      const header = styled && firstRow && rowIndex === 0;
      const banded = bandRow && !header && (rowIndex - (firstRow ? 1 : 0)) % 2 === 0;
      const ownFill = fillOf(tcPr);
      const own =
        ownFill?.localName === "noFill"
          ? "transparent"
          : ownFill && color(ownFill.localName === "pattFill" ? kid(ownFill, "fgClr") : ownFill, scope);
      const background =
        typeof own === "string"
          ? own
          : own
            ? css(own)
            : styled
              ? header
                ? css(accent)
                : tint(accent, banded ? 0.25 : 0.12)
              : undefined;
      if (background) cell.style.backgroundColor = background;
      for (const [side, name] of [["left", "lnL"], ["right", "lnR"], ["top", "lnT"], ["bottom", "lnB"]] as const) {
        const ln = kid(tcPr, name);
        if (!ln) {
          if (styled) cell.style.setProperty(`border-${side}`, "1px solid rgb(255, 255, 255)");
          continue;
        }
        const c = kid(ln, "noFill") ? undefined : color(kid(ln, "solidFill"), scope);
        cell.style.setProperty(
          `border-${side}`,
          c ? `${px(num(ln.getAttribute("w"), 12700))}px solid ${css(c)}` : "none",
        );
      }
      const margin = (name: string, fallback: number) => `${px(num(tcPr?.getAttribute(name), fallback))}px`;
      cell.style.padding = [margin("marT", 45720), margin("marR", 91440), margin("marB", 45720), margin("marL", 91440)].join(" ");
      const anchor = tcPr?.getAttribute("anchor");
      cell.style.verticalAlign = anchor === "ctr" ? "middle" : anchor === "b" ? "bottom" : "top";
      const body = kid(tc, "txBody");
      if (body)
        renderParagraphs(
          body,
          new TextStyle(
            [kid(body, "lstStyle"), otherStyle, kid(layers.presentation.root, "defaultTextStyle")],
            1,
            0,
            header && !ownFill ? hexRgb("FFFFFF") : undefined,
          ),
          scope,
          layers.number,
          cell,
        );
      if (header && !ownFill) cell.style.fontWeight = "700";
      row.append(cell);
    }
    table.append(row);
  });
  holder.append(table);
  target.append(holder);
}

async function renderTree(
  tree: El | null,
  layers: Layers,
  scope: Scope,
  part: Part,
  target: HTMLElement,
  map: Mapper,
  inherited: boolean,
) {
  for (const node of Array.from(tree?.children || [])) {
    switch (node.localName) {
      case "sp":
      case "cxnSp":
        await renderShape(node, layers, scope, part, target, map, inherited);
        break;
      case "pic":
        await renderPicture(node, layers, scope, part, target, map, inherited);
        break;
      case "grpSp": {
        const x = path(node, "grpSpPr", "xfrm");
        const outer = readBox(x);
        const chOff = kid(x, "chOff"),
          chExt = kid(x, "chExt");
        if (!outer || !chOff || !chExt) {
          await renderTree(node, layers, scope, part, target, map, inherited);
          break;
        }
        const ox = px(num(chOff.getAttribute("x"), 0)),
          oy = px(num(chOff.getAttribute("y"), 0));
        const sx = outer.w / Math.max(1e-6, px(num(chExt.getAttribute("cx"), 1))),
          sy = outer.h / Math.max(1e-6, px(num(chExt.getAttribute("cy"), 1)));
        const inner: Mapper = (b) =>
          map({ ...b, x: outer.x + (b.x - ox) * sx, y: outer.y + (b.y - oy) * sy, w: b.w * sx, h: b.h * sy });
        await renderTree(node, layers, scope, part, target, inner, inherited);
        break;
      }
      case "graphicFrame": {
        const found = readBox(kid(node, "xfrm"));
        if (!found) break;
        const box = map(found);
        const data = path(node, "graphic", "graphicData");
        const uri = data?.getAttribute("uri") || "";
        const tbl = kid(data, "tbl");
        if (tbl) renderTable(tbl, box, layers, scope, target);
        else
          target.append(
            unsupported(
              target.ownerDocument,
              box,
              /chart/.test(uri)
                ? "차트 · 미리보기에서 그리지 않습니다"
                : /diagram/.test(uri)
                  ? "SmartArt · 미리보기에서 그리지 않습니다"
                  : "개체 · 미리보기에서 그리지 않습니다",
            ),
          );
        break;
      }
      case "AlternateContent": {
        // Prefer the plain fallback that every reader understands.
        const fallback = kid(node, "Fallback") || kid(node, "Choice");
        await renderTree(fallback, layers, scope, part, target, map, inherited);
        break;
      }
    }
  }
}

async function background(layers: Layers, scope: Scope, target: HTMLElement) {
  for (const part of [layers.slide, layers.layout, layers.master]) {
    const bg = path(part?.root, "cSld", "bg");
    if (!part || !bg) continue;
    const bgPr = kid(bg, "bgPr");
    const ref = kid(bg, "bgRef");
    const p = bgPr
      ? await paint(fillOf(bgPr), scope, part)
      : ref
        ? await paint(
            themeStyle(num(ref.getAttribute("idx"), 0) >= 1001 ? scope.theme.backgrounds : scope.theme.fills, ref),
            scope,
            part,
            color(ref, scope),
          )
        : undefined;
    if (!p) continue;
    if (p.kind === "color") target.style.background = p.value;
    else if (p.kind === "gradient")
      target.style.background = `linear-gradient(${p.angle + 90}deg, ${p.stops
        .map((s) => `${s.color} ${Math.round(s.offset * 100)}%`)
        .join(", ")})`;
    else if (p.kind === "image" && p.url) {
      target.style.backgroundImage = `url("${p.url}")`;
      target.style.backgroundSize = "100% 100%";
    }
    return;
  }
  target.style.background = "#fff";
}

export interface Deck {
  /** Slide size in CSS pixels at 96 dpi. */
  width: number;
  height: number;
  slides: { hidden: boolean }[];
  render(index: number, doc?: Document): Promise<HTMLElement>;
  dispose(): void;
}

export async function openDeck(buffer: ArrayBuffer | Uint8Array): Promise<Deck> {
  const zip = ZipArchive.open(buffer);
  const pkg = new Package(zip);
  let main = "ppt/presentation.xml";
  if (zip.has("_rels/.rels"))
    for (const rel of kids(await pkg.xml("_rels/.rels"), "Relationship"))
      if (/officeDocument$/.test(rel.getAttribute("Type") || ""))
        main = resolvePart("", rel.getAttribute("Target") || main);
  if (!zip.has(main)) throw new Error("PowerPoint 문서가 아닙니다.");
  const presentation = await pkg.part(main);
  const size = kid(presentation.root, "sldSz");
  const width = px(num(size?.getAttribute("cx"), 12192000));
  const height = px(num(size?.getAttribute("cy"), 6858000));
  const slideParts = kids(path(presentation.root, "sldIdLst"), "sldId")
    .map((s) => presentation.rels.get(relId(s, "id")))
    .filter((r): r is Rel => !!r && !r.external && zip.has(r.target))
    .map((r) => r.target);
  const slides = await Promise.all(slideParts.map((name) => pkg.part(name)));
  const ids = { next: 0 };
  return {
    width,
    height,
    slides: slides.map((s) => ({ hidden: s.root.getAttribute("show") === "0" })),
    async render(index, doc = document) {
      const slide = slides[index];
      const layout = await pkg.related(slide, "slideLayout");
      const master = layout && (await pkg.related(layout, "slideMaster"));
      const themePart = master && (await pkg.related(master, "theme"));
      const map: Record<string, string> = {};
      const clrMap = kid(master?.root, "clrMap");
      for (const a of Array.from(clrMap?.attributes || [])) map[a.localName] = a.value;
      const override = path(slide.root, "clrMapOvr", "overrideClrMapping");
      for (const a of Array.from(override?.attributes || [])) map[a.localName] = a.value;
      const scope: Scope = {
        pkg,
        theme: readTheme(themePart?.root),
        map,
        ids,
      };
      const layers: Layers = { slide, layout, master, presentation, number: index + 1 };
      const page = doc.createElement("div");
      page.className = "pptx-slide";
      page.style.width = `${width}px`;
      page.style.height = `${height}px`;
      await background(layers, scope, page);
      const showMaster = (p?: Part) => p?.root.getAttribute("showMasterSp") !== "0";
      if (master && showMaster(slide) && showMaster(layout))
        await renderTree(path(master.root, "cSld", "spTree"), layers, scope, master, page, identity, true);
      if (layout && showMaster(slide))
        await renderTree(path(layout.root, "cSld", "spTree"), layers, scope, layout, page, identity, true);
      await renderTree(path(slide.root, "cSld", "spTree"), layers, scope, slide, page, identity, false);
      return page;
    },
    dispose: () => pkg.dispose(),
  };
}
