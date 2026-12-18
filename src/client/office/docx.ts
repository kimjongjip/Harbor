import {
  OfficePackage,
  attr,
  fontName,
  hex,
  kid,
  kids,
  num,
  path,
  relId,
  type El,
  type Rel,
} from "./ooxml";

/**
 * A read-only Word reader. The document becomes a small block model that the
 * preview draws with React: text stays text, styles are computed values, and
 * pictures are blob: URLs. Page layout (pagination, floating positions,
 * headers and footers) is not reproduced.
 */
const TWIP_PX = 15; // 1440 twips per inch at 96 px per inch
const EMU_PX = 9525;

export interface RunStyle {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  color?: string;
  highlight?: string;
  size?: number;
  font?: string;
  vertical?: "super" | "sub";
  caps?: boolean;
  smallCaps?: boolean;
  hidden?: boolean;
}
export type Inline =
  | { kind: "text"; text: string; style: RunStyle; href?: string }
  | { kind: "break" }
  | { kind: "image"; url?: string; width: number; height: number; alt: string }
  | { kind: "chart" }
  | { kind: "note"; label: string; style: RunStyle };
export interface ParagraphStyle {
  heading?: number;
  title?: boolean;
  align?: "left" | "center" | "right" | "justify";
  left?: number;
  right?: number;
  firstLine?: number;
  before?: number;
  after?: number;
  line?: number;
  marker?: string;
  markerStyle?: RunStyle;
  shading?: string;
  pageBreakBefore?: boolean;
  run: RunStyle;
}
export type Block =
  | { kind: "paragraph"; style: ParagraphStyle; inlines: Inline[] }
  | { kind: "table"; rows: TableRow[]; borders: boolean; widths: number[] }
  | { kind: "page-break" }
  | { kind: "box"; blocks: Block[] };
export interface TableRow {
  header: boolean;
  cells: TableCell[];
}
export interface TableCell {
  blocks: Block[];
  colSpan: number;
  rowSpan: number;
  fill?: string;
  valign?: "top" | "middle" | "bottom";
}
export interface WordDocument {
  blocks: Block[];
  notes: { label: string; blocks: Block[] }[];
  page: { width: number; left: number; right: number; top: number; bottom: number };
  base: RunStyle;
  /** Things in the file the preview does not draw. */
  skipped: { charts: number; pictures: number };
  dispose(): void;
}

const on = (el: El | null) =>
  !!el && !["0", "false", "off", "none"].includes(attr(el, "val") || "");
const highlights: Record<string, string> = {
  yellow: "#ffff00",
  green: "#00ff00",
  cyan: "#00ffff",
  magenta: "#ff00ff",
  blue: "#0000ff",
  red: "#ff0000",
  darkBlue: "#000080",
  darkCyan: "#008080",
  darkGreen: "#008000",
  darkMagenta: "#800080",
  darkRed: "#800000",
  darkYellow: "#808000",
  darkGray: "#808080",
  lightGray: "#c0c0c0",
  black: "#000000",
  white: "#ffffff",
};

function runStyle(rPr: El | null): RunStyle {
  if (!rPr) return {};
  const out: RunStyle = {};
  const set = <K extends keyof RunStyle>(key: K, value: RunStyle[K] | undefined) => {
    if (value !== undefined) out[key] = value;
  };
  const toggle = (name: string) => {
    const el = kid(rPr, name);
    return el ? on(el) : undefined;
  };
  set("bold", toggle("b"));
  set("italic", toggle("i"));
  set("strike", toggle("strike") ?? toggle("dstrike"));
  set("caps", toggle("caps"));
  set("smallCaps", toggle("smallCaps"));
  set("hidden", toggle("vanish"));
  const u = kid(rPr, "u");
  if (u) out.underline = attr(u, "val") !== "none";
  const color = attr(kid(rPr, "color"), "val");
  if (color && color !== "auto") set("color", hex(color));
  const highlight = attr(kid(rPr, "highlight"), "val");
  if (highlight && highlight !== "none") set("highlight", highlights[highlight]);
  const shade = attr(kid(rPr, "shd"), "fill");
  if (!out.highlight && shade && shade !== "auto") set("highlight", hex(shade));
  const size = attr(kid(rPr, "sz"), "val");
  if (size) set("size", num(size, 22) / 2);
  const fonts = kid(rPr, "rFonts");
  if (fonts) {
    const names = [attr(fonts, "ascii"), attr(fonts, "eastAsia"), attr(fonts, "hAnsi")]
      .map(fontName)
      .filter((n, i, all): n is string => !!n && all.indexOf(n) === i);
    if (names.length) out.font = names.join(", ");
  }
  const vertical = attr(kid(rPr, "vertAlign"), "val");
  if (vertical === "superscript") out.vertical = "super";
  else if (vertical === "subscript") out.vertical = "sub";
  return out;
}

interface ParaProps {
  style?: string;
  align?: ParagraphStyle["align"];
  left?: number;
  right?: number;
  firstLine?: number;
  before?: number;
  after?: number;
  line?: number;
  numId?: string;
  level?: number;
  outline?: number;
  shading?: string;
  pageBreakBefore?: boolean;
}
function paraProps(pPr: El | null): ParaProps {
  if (!pPr) return {};
  const out: ParaProps = {};
  const style = attr(kid(pPr, "pStyle"), "val");
  if (style) out.style = style;
  const jc = attr(kid(pPr, "jc"), "val");
  if (jc)
    out.align =
      jc === "center"
        ? "center"
        : jc === "right" || jc === "end"
          ? "right"
          : jc === "both" || jc === "distribute" || jc === "lowKashida" || jc === "mediumKashida"
            ? "justify"
            : "left";
  const ind = kid(pPr, "ind");
  if (ind) {
    const left = attr(ind, "left") ?? attr(ind, "start");
    const right = attr(ind, "right") ?? attr(ind, "end");
    if (left !== null) out.left = num(left, 0) / TWIP_PX;
    if (right !== null) out.right = num(right, 0) / TWIP_PX;
    const hanging = attr(ind, "hanging");
    const first = attr(ind, "firstLine");
    if (hanging !== null) out.firstLine = -num(hanging, 0) / TWIP_PX;
    else if (first !== null) out.firstLine = num(first, 0) / TWIP_PX;
  }
  const spacing = kid(pPr, "spacing");
  if (spacing) {
    const before = attr(spacing, "before"),
      after = attr(spacing, "after"),
      line = attr(spacing, "line");
    if (before !== null) out.before = num(before, 0) / TWIP_PX;
    if (after !== null) out.after = num(after, 0) / TWIP_PX;
    if (line !== null && (attr(spacing, "lineRule") || "auto") === "auto")
      out.line = num(line, 240) / 240;
  }
  const numPr = kid(pPr, "numPr");
  if (numPr) {
    const id = attr(kid(numPr, "numId"), "val");
    if (id !== null) out.numId = id;
    out.level = num(attr(kid(numPr, "ilvl"), "val"), 0);
  }
  const outline = attr(kid(pPr, "outlineLvl"), "val");
  if (outline !== null) out.outline = num(outline, 9);
  const shade = attr(kid(pPr, "shd"), "fill");
  if (shade && shade !== "auto") out.shading = hex(shade);
  if (kid(pPr, "pageBreakBefore")) out.pageBreakBefore = on(kid(pPr, "pageBreakBefore"));
  return out;
}

interface StyleDef {
  type: string;
  name: string;
  basedOn?: string;
  pPr: El | null;
  rPr: El | null;
  tblPr: El | null;
}

/** Bullets drawn with Symbol or Wingdings use private-use characters. */
function bulletText(text: string) {
  if (!text) return "•";
  const code = text.codePointAt(0)!;
  if (code >= 0xf000 && code <= 0xf0ff) {
    const symbol = code - 0xf000;
    return symbol === 0xa7 || symbol === 0x6e ? "▪" : symbol === 0xa8 ? "□" : symbol === 0xfc ? "✓" : symbol === 0xd8 ? "➢" : symbol === 0x76 ? "❖" : "•";
  }
  if (text === "o") return "◦";
  return text;
}
const roman = (n: number) => {
  const table: [number, string][] = [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];
  let out = "";
  for (const [value, text] of table) while (n >= value) {
    out += text;
    n -= value;
  }
  return out;
};
const letters = (n: number, set: string) => {
  const count = set.length;
  const round = Math.floor((n - 1) / count);
  return set[(n - 1) % count].repeat(round + 1);
};
function counter(n: number, format: string) {
  switch (format) {
    case "decimalZero":
      return String(n).padStart(2, "0");
    case "upperRoman":
      return roman(n).toUpperCase();
    case "lowerRoman":
      return roman(n);
    case "upperLetter":
      return letters(n, "ABCDEFGHIJKLMNOPQRSTUVWXYZ");
    case "lowerLetter":
      return letters(n, "abcdefghijklmnopqrstuvwxyz");
    case "ganada":
      return letters(n, "가나다라마바사아자차카타파하");
    case "chosung":
      return letters(n, "ㄱㄴㄷㄹㅁㅂㅅㅇㅈㅊㅋㅌㅍㅎ");
    case "decimalEnclosedCircle":
    case "decimalEnclosedCircleChinese":
      return n >= 1 && n <= 20 ? String.fromCodePoint(0x245f + n) : `(${n})`;
    case "decimalEnclosedParen":
      return `(${n})`;
    case "koreanDigital":
    case "koreanDigital2":
    case "koreanCounting":
    case "koreanLegal": {
      const digits = "영일이삼사오육칠팔구";
      return n < 10 ? digits[n] : String(n);
    }
    case "none":
      return "";
    default:
      return String(n);
  }
}

interface Level {
  format: string;
  text: string;
  start: number;
  pPr: El | null;
  rPr: El | null;
}

export async function openDocument(buffer: ArrayBuffer | Uint8Array): Promise<WordDocument> {
  const pkg = OfficePackage.open(buffer);
  const main =
    pkg.related(await pkg.rels(""), "officeDocument") ||
    (pkg.has("word/document.xml") ? "word/document.xml" : undefined);
  if (!main) throw new Error("Word 문서가 아닙니다.");
  const root = await pkg.xml(main);
  const rels = await pkg.rels(main);

  // Styles, with docDefaults as the base of every chain.
  const styles = new Map<string, StyleDef>();
  let defaults: { rPr: El | null; pPr: El | null } = { rPr: null, pPr: null };
  let defaultParagraph: string | undefined;
  let defaultTable: string | undefined;
  const stylesPart = pkg.related(rels, "styles");
  if (stylesPart) {
    const styleRoot = await pkg.xml(stylesPart);
    const docDefaults = kid(styleRoot, "docDefaults");
    defaults = {
      rPr: path(docDefaults, "rPrDefault", "rPr"),
      pPr: path(docDefaults, "pPrDefault", "pPr"),
    };
    for (const style of kids(styleRoot, "style")) {
      const id = attr(style, "styleId") || "";
      const type = attr(style, "type") || "";
      styles.set(id, {
        type,
        name: (attr(kid(style, "name"), "val") || id).toLowerCase(),
        basedOn: attr(kid(style, "basedOn"), "val") || undefined,
        pPr: kid(style, "pPr"),
        rPr: kid(style, "rPr"),
        tblPr: kid(style, "tblPr"),
      });
      if (["1", "true"].includes(attr(style, "default") || "")) {
        if (type === "paragraph") defaultParagraph = id;
        if (type === "table") defaultTable = id;
      }
    }
  }
  const chain = (id: string | undefined) => {
    const out: StyleDef[] = [];
    for (let i = 0, current = id; current && i < 12; i++) {
      const style = styles.get(current);
      if (!style) break;
      out.unshift(style);
      current = style.basedOn;
    }
    return out;
  };
  const resolved = new Map<string, { run: RunStyle; para: ParaProps; name: string }>();
  const paragraphStyle = (id: string | undefined) => {
    const key = id || defaultParagraph || "";
    let value = resolved.get(key);
    if (!value) {
      const list = chain(key);
      value = {
        run: Object.assign({}, runStyle(defaults.rPr), ...list.map((s) => runStyle(s.rPr))),
        para: Object.assign({}, paraProps(defaults.pPr), ...list.map((s) => paraProps(s.pPr))),
        name: list.at(-1)?.name || "",
      };
      resolved.set(key, value);
    }
    return value;
  };
  const characterStyle = (id: string | null) =>
    id ? Object.assign({}, ...chain(id).map((s) => runStyle(s.rPr))) as RunStyle : {};

  // Numbering: num → abstractNum levels, with per-list counters.
  const abstracts = new Map<string, Map<number, Level>>();
  const lists = new Map<string, { levels: Map<number, Level>; starts: Map<number, number> }>();
  const numberingPart = pkg.related(rels, "numbering");
  if (numberingPart) {
    const numbering = await pkg.xml(numberingPart);
    for (const abstract of kids(numbering, "abstractNum")) {
      const levels = new Map<number, Level>();
      for (const lvl of kids(abstract, "lvl"))
        levels.set(num(attr(lvl, "ilvl"), 0), {
          format: attr(kid(lvl, "numFmt"), "val") || "decimal",
          text: attr(kid(lvl, "lvlText"), "val") ?? "",
          start: num(attr(kid(lvl, "start"), "val"), 1),
          pPr: kid(lvl, "pPr"),
          rPr: kid(lvl, "rPr"),
        });
      abstracts.set(attr(abstract, "abstractNumId") || "", levels);
    }
    for (const n of kids(numbering, "num")) {
      const starts = new Map<number, number>();
      for (const override of kids(n, "lvlOverride")) {
        const start = attr(kid(override, "startOverride"), "val");
        if (start !== null) starts.set(num(attr(override, "ilvl"), 0), num(start, 1));
      }
      lists.set(attr(n, "numId") || "", {
        levels: abstracts.get(attr(kid(n, "abstractNumId"), "val") || "") || new Map(),
        starts,
      });
    }
  }
  const counters = new Map<string, number[]>();
  const marker = (numId: string, level: number) => {
    const list = lists.get(numId);
    const def = list?.levels.get(level);
    if (!list || !def) return undefined;
    const values = counters.get(numId) || [];
    for (let i = 0; i <= level; i++)
      if (values[i] === undefined)
        values[i] = (list.starts.get(i) ?? list.levels.get(i)?.start ?? 1) - (i === level ? 1 : 0);
    values[level] += 1;
    values.length = level + 1;
    counters.set(numId, values);
    if (def.format === "bullet") return { text: bulletText(def.text), def };
    const text = def.text.replace(/%([1-9])/g, (_, d: string) => {
      const i = Number(d) - 1;
      const value = values[i] ?? list.starts.get(i) ?? list.levels.get(i)?.start ?? 1;
      return counter(value, list.levels.get(i)?.format || "decimal");
    });
    return { text, def };
  };

  const skipped = { charts: 0, pictures: 0 };
  // Footnotes and endnotes, read when the body refers to them.
  const noteParts = {
    footnote: pkg.related(rels, "footnotes"),
    endnote: pkg.related(rels, "endnotes"),
  };
  const noteRoots: Partial<Record<"footnote" | "endnote", Promise<El | undefined>>> = {};
  const noteRefs: { kind: "footnote" | "endnote"; id: string; label: string }[] = [];
  let footnoteCount = 0,
    endnoteCount = 0;

  // Complex fields (TOC, PAGE, hyperlinks) span runs and paragraphs: show the
  // cached result between "separate" and "end", never the instruction.
  const fields: ("code" | "result")[] = [];
  const visible = () => fields.every((f) => f === "result");

  async function picture(el: El, partRels: Map<string, Rel>): Promise<Inline | undefined> {
    const extent = kid(el, "extent");
    const width = num(attr(extent, "cx"), 0) / EMU_PX;
    const height = num(attr(extent, "cy"), 0) / EMU_PX;
    const docPr = kid(el, "docPr");
    const alt = attr(docPr, "descr") || attr(docPr, "title") || attr(docPr, "name") || "그림";
    const data = path(el, "graphic", "graphicData");
    const uri = attr(data, "uri") || "";
    if (/chart/i.test(uri)) {
      skipped.charts++;
      return { kind: "chart" };
    }
    const blip = path(kid(data, "pic"), "blipFill", "blip");
    if (!blip) return undefined;
    const target = partRels.get(relId(blip, "embed"));
    const url = target && !target.external ? await pkg.image(target.target) : undefined;
    if (!url) skipped.pictures++;
    return { kind: "image", url, width, height, alt };
  }

  async function boxes(el: El, partRels: Map<string, Rel>, out: Block[]) {
    // Text boxes (DrawingML wps:txbx or VML v:textbox) hold their own paragraphs.
    for (const content of Array.from(el.getElementsByTagNameNS("*", "txbxContent")))
      out.push({ kind: "box", blocks: await blocks(content, partRels) });
  }

  async function runs(
    container: El,
    partRels: Map<string, Rel>,
    base: RunStyle,
    inlines: Inline[],
    after: Block[],
    href?: string,
  ) {
    for (const child of Array.from(container.children)) {
      const name = child.localName;
      if (name === "r") {
        const style = { ...base, ...characterStyle(attr(kid(kid(child, "rPr"), "rStyle"), "val")), ...runStyle(kid(child, "rPr")) };
        for (const part of Array.from(child.children)) {
          const kind = part.localName;
          if (kind === "fldChar") {
            const type = attr(part, "fldCharType");
            if (type === "begin") fields.push("code");
            else if (type === "separate" && fields.length) fields[fields.length - 1] = "result";
            else if (type === "end") fields.pop();
            continue;
          }
          if (!visible() || style.hidden) continue;
          if (kind === "t") inlines.push({ kind: "text", text: part.textContent || "", style, href });
          else if (kind === "tab") inlines.push({ kind: "text", text: "\t", style, href });
          else if (kind === "br" || kind === "cr") {
            if (attr(part, "type") === "page") after.push({ kind: "page-break" });
            else inlines.push({ kind: "break" });
          } else if (kind === "noBreakHyphen") inlines.push({ kind: "text", text: "‑", style, href });
          else if (kind === "sym") {
            const code = parseInt(attr(part, "char") || "", 16);
            if (Number.isFinite(code)) inlines.push({ kind: "text", text: bulletText(String.fromCodePoint(code)), style, href });
          } else if (kind === "footnoteReference" || kind === "endnoteReference") {
            const note = kind === "footnoteReference" ? "footnote" : "endnote";
            const label = note === "footnote" ? String(++footnoteCount) : roman(++endnoteCount);
            noteRefs.push({ kind: note, id: attr(part, "id") || "", label });
            inlines.push({ kind: "note", label, style });
          } else if (kind === "drawing") {
            for (const holder of Array.from(part.children)) {
              const image = await picture(holder, partRels);
              if (image) inlines.push(image);
              await boxes(holder, partRels, after);
            }
          } else if (kind === "pict" || kind === "object") {
            const data = part.getElementsByTagNameNS("*", "imagedata")[0];
            const target = data && partRels.get(relId(data, "id"));
            if (target && !target.external) {
              const url = await pkg.image(target.target);
              if (!url) skipped.pictures++;
              const shape = data.parentElement;
              const size = /width:([\d.]+)pt;.*height:([\d.]+)pt/.exec(shape?.getAttribute("style") || "");
              inlines.push({ kind: "image", url, width: size ? (Number(size[1]) * 4) / 3 : 0, height: size ? (Number(size[2]) * 4) / 3 : 0, alt: "그림" });
            }
            await boxes(part, partRels, after);
          }
        }
      } else if (name === "hyperlink") {
        const target = partRels.get(relId(child, "id"));
        const link = target?.external && /^(https?:|mailto:)/i.test(target.target) ? target.target : undefined;
        await runs(child, partRels, base, inlines, after, link || href);
      } else if (name === "fldSimple") {
        if (visible()) await runs(child, partRels, base, inlines, after, href);
      } else if (["ins", "smartTag", "customXml", "moveTo", "bdo", "dir"].includes(name)) {
        await runs(child, partRels, base, inlines, after, href);
      } else if (name === "sdt") {
        await runs(kid(child, "sdtContent") || child, partRels, base, inlines, after, href);
      } else if (name === "oMath" || name === "oMathPara") {
        if (!visible()) continue;
        const text = Array.from(child.getElementsByTagNameNS("*", "t")).map((t) => t.textContent || "").join("");
        if (text) inlines.push({ kind: "text", text, style: { ...base, italic: true, font: '"Cambria Math", "Times New Roman", serif' }, href });
      }
    }
  }

  async function paragraph(p: El, partRels: Map<string, Rel>): Promise<Block[]> {
    const pPr = kid(p, "pPr");
    const direct = paraProps(pPr);
    const styled = paragraphStyle(direct.style);
    const props: ParaProps = { ...styled.para, ...direct };
    if (direct.style === undefined) delete props.style;
    const numId = direct.numId ?? styled.para.numId;
    const level = direct.level ?? styled.para.level ?? 0;
    let listMarker: { text: string; def: Level } | undefined;
    if (numId && numId !== "0") {
      listMarker = marker(numId, level);
      // The list level's indents apply unless the paragraph sets its own.
      const fromList = listMarker ? paraProps(listMarker.def.pPr) : {};
      for (const key of ["left", "firstLine"] as const)
        if (direct[key] === undefined && fromList[key] !== undefined) props[key] = fromList[key];
    }
    const name = styled.name;
    const headingMatch = /^heading\s*(\d)$/.exec(name);
    const outline = props.outline !== undefined && props.outline < 9 ? props.outline + 1 : undefined;
    const run = styled.run;
    const inlines: Inline[] = [];
    const after: Block[] = [];
    await runs(p, partRels, run, inlines, after);
    const style: ParagraphStyle = {
      run,
      heading: headingMatch ? Math.min(6, Number(headingMatch[1])) : outline ? Math.min(6, outline) : undefined,
      title: name === "title" || undefined,
      align: props.align,
      left: props.left,
      right: props.right,
      firstLine: props.firstLine,
      before: props.before,
      after: props.after,
      line: props.line,
      shading: props.shading,
      pageBreakBefore: props.pageBreakBefore,
    };
    if (listMarker?.text) {
      style.marker = listMarker.text;
      style.markerStyle = { ...run, ...runStyle(listMarker.def.rPr), font: undefined };
    }
    return [{ kind: "paragraph", style, inlines }, ...after];
  }

  function tableBorders(tblPr: El | null) {
    const sources = [tblPr, ...chain(attr(kid(tblPr, "tblStyle"), "val") || defaultTable).reverse().map((s) => s.tblPr)];
    for (const source of sources) {
      const borders = kid(source, "tblBorders");
      if (!borders) continue;
      return Array.from(borders.children).some((b) => !["none", "nil"].includes(attr(b, "val") || "none"));
    }
    return false;
  }

  async function table(tbl: El, partRels: Map<string, Rel>): Promise<Block> {
    const widths = kids(kid(tbl, "tblGrid"), "gridCol").map((c) => num(attr(c, "w"), 0) / TWIP_PX);
    const rows = kids(tbl, "tr");
    // First pass: grid positions and vertical merges.
    const layout = rows.map((tr) => {
      let column = num(attr(kid(kid(tr, "trPr"), "gridBefore"), "val"), 0);
      return kids(tr, "tc").map((tc) => {
        const tcPr = kid(tc, "tcPr");
        const span = Math.max(1, num(attr(kid(tcPr, "gridSpan"), "val"), 1));
        const vMerge = kid(tcPr, "vMerge");
        const cell = {
          tc,
          tcPr,
          column,
          span,
          merge: vMerge ? (attr(vMerge, "val") === "restart" ? "restart" : "continue") : undefined,
        };
        column += span;
        return cell;
      });
    });
    const out: TableRow[] = [];
    for (let r = 0; r < rows.length; r++) {
      const cells: TableCell[] = [];
      for (const cell of layout[r]) {
        if (cell.merge === "continue") continue;
        let rowSpan = 1;
        if (cell.merge === "restart")
          while (
            r + rowSpan < rows.length &&
            layout[r + rowSpan].some((c) => c.column === cell.column && c.merge === "continue")
          )
            rowSpan++;
        const fill = attr(kid(cell.tcPr, "shd"), "fill");
        const valign = attr(kid(cell.tcPr, "vAlign"), "val");
        cells.push({
          blocks: await blocks(cell.tc, partRels),
          colSpan: cell.span,
          rowSpan,
          fill: fill && fill !== "auto" ? hex(fill) : undefined,
          valign: valign === "center" ? "middle" : valign === "bottom" ? "bottom" : valign === "top" ? "top" : undefined,
        });
      }
      out.push({ header: on(kid(kid(rows[r], "trPr"), "tblHeader")), cells });
    }
    return { kind: "table", rows: out, borders: tableBorders(kid(tbl, "tblPr")), widths };
  }

  async function blocks(container: El, partRels: Map<string, Rel>): Promise<Block[]> {
    const out: Block[] = [];
    for (const child of Array.from(container.children)) {
      const name = child.localName;
      if (name === "p") out.push(...(await paragraph(child, partRels)));
      else if (name === "tbl") out.push(await table(child, partRels));
      else if (name === "sdt") out.push(...(await blocks(kid(child, "sdtContent") || child, partRels)));
      else if (["customXml", "ins", "moveTo"].includes(name)) out.push(...(await blocks(child, partRels)));
    }
    return out;
  }

  const body = kid(root, "body");
  const content = body ? await blocks(body, rels) : [];
  const notes: WordDocument["notes"] = [];
  for (const ref of noteRefs) {
    const part = noteParts[ref.kind];
    if (!part) continue;
    noteRoots[ref.kind] ??= pkg.xml(part).catch(() => undefined);
    const noteRoot = await noteRoots[ref.kind];
    const note = kids(noteRoot, ref.kind).find((n) => attr(n, "id") === ref.id);
    if (!note) continue;
    const noteRels = await pkg.rels(part);
    notes.push({ label: ref.label, blocks: await blocks(note, noteRels) });
  }
  const section = kid(body, "sectPr");
  const size = kid(section, "pgSz");
  const margin = kid(section, "pgMar");
  return {
    blocks: content,
    notes,
    page: {
      width: num(attr(size, "w"), 11906) / TWIP_PX,
      left: num(attr(margin, "left"), 1440) / TWIP_PX,
      right: num(attr(margin, "right"), 1440) / TWIP_PX,
      top: num(attr(margin, "top"), 1440) / TWIP_PX,
      bottom: num(attr(margin, "bottom"), 1440) / TWIP_PX,
    },
    base: paragraphStyle(undefined).run,
    skipped,
    dispose: () => pkg.dispose(),
  };
}
