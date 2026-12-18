import {
  OfficePackage,
  parseXml,
  attr,
  fontName,
  hex,
  kid,
  kids,
  num,
  path,
  relId,
  type El,
} from "./ooxml";
import {
  BUILTIN_FORMATS,
  formatNumber,
  formatText,
  general,
  isDateFormat,
} from "./number-format";

/** Columns beyond this are left out of the preview (Excel allows 16,384). */
export const SHEET_COLUMN_LIMIT = 256;

export interface CellStyle {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  color?: string;
  fill?: string;
  size?: number;
  font?: string;
  align?: string;
  valign?: string;
  wrap?: boolean;
  indent?: number;
  rotate?: boolean;
  border?: Partial<Record<"left" | "right" | "top" | "bottom", BorderLine>>;
}
export interface BorderLine {
  width: number;
  style: "solid" | "dashed" | "dotted" | "double";
  color: string;
}
export interface Cell {
  /** What the cell shows. */
  text: string;
  /** What Excel's formula bar shows: the formula, or the stored value. */
  input: string;
  type: "number" | "text" | "boolean" | "error" | "empty";
  style?: CellStyle;
}
export interface Sheet {
  /** Used range, 0-based and exclusive. */
  rows: number;
  cols: number;
  cells: Map<number, Map<number, Cell>>;
  merges: { row: number; col: number; rows: number; cols: number }[];
  /** Column widths in CSS px; hidden columns are 0. */
  widths: number[];
  heights: Map<number, number>;
  hiddenRows: Set<number>;
  defaultHeight: number;
  frozen: { rows: number; cols: number };
  /** Pictures, charts and shapes drawn on the sheet, not shown here. */
  drawings: number;
  truncatedColumns: boolean;
  showGrid: boolean;
}
export interface SheetInfo {
  name: string;
  hidden: boolean;
  kind: "worksheet" | "chartsheet" | "other";
  part?: string;
}
export interface Workbook {
  sheets: SheetInfo[];
  baseFont: { family: string; size: number };
  read(index: number): Promise<Sheet>;
  dispose(): void;
}

export const columnName = (index: number) => {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
};
/** "AB12" → 0-based row and column, without a regular expression. */
function cellRef(ref: string | null) {
  if (!ref) return undefined;
  let col = 0,
    i = 0;
  for (; i < ref.length; i++) {
    const code = ref.charCodeAt(i);
    if (code >= 65 && code <= 90) col = col * 26 + code - 64;
    else if (code >= 97 && code <= 122) col = col * 26 + code - 96;
    else if (code !== 36) break;
  }
  let row = 0;
  for (; i < ref.length; i++) {
    const code = ref.charCodeAt(i);
    if (code >= 48 && code <= 57) row = row * 10 + code - 48;
    else if (code !== 36) return undefined;
  }
  return col && row ? { row: row - 1, col: col - 1 } : undefined;
}
export function parseRef(ref: string) {
  const m = /^\$?([A-Z]{1,3})\$?(\d+)$/i.exec(ref.trim());
  if (!m) return undefined;
  let col = 0;
  for (const c of m[1].toUpperCase()) col = col * 26 + c.charCodeAt(0) - 64;
  return { row: Number(m[2]) - 1, col: col - 1 };
}

// The legacy 64-colour palette that `indexed` colours refer to.
const PALETTE = (
  "000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF " +
  "000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF " +
  "800000 008000 000080 808000 800080 008080 C0C0C0 808080 " +
  "9999FF 993366 FFFFCC CCFFFF 660066 FF8080 0066CC CCCCFF " +
  "000080 FF00FF FFFF00 00FFFF 800080 800000 008080 0000FF " +
  "00CCFF CCFFFF CCFFCC FFFF99 99CCFF FF99CC CC99FF FFCC99 " +
  "3366FF 33CCCC 99CC00 FFCC00 FF9900 FF6600 666699 969696 " +
  "003366 339966 003300 333300 993300 993366 333399 333333"
).split(" ");

function tint(color: string, amount: number) {
  if (!amount) return color;
  const r = parseInt(color.slice(1, 3), 16) / 255,
    g = parseInt(color.slice(3, 5), 16) / 255,
    b = parseInt(color.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b),
    min = Math.min(r, g, b);
  let h = 0,
    s = 0,
    l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h =
      max === r
        ? (g - b) / d + (g < b ? 6 : 0)
        : max === g
          ? (b - r) / d + 2
          : (r - g) / d + 4;
    h /= 6;
  }
  l = amount < 0 ? l * (1 + amount) : l * (1 - amount) + amount;
  const hue = (p: number, q: number, t: number) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  let rgb: number[];
  if (!s) rgb = [l, l, l];
  else {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s,
      p = 2 * l - q;
    rgb = [hue(p, q, h + 1 / 3), hue(p, q, h), hue(p, q, h - 1 / 3)];
  }
  return (
    "#" +
    rgb
      .map((v) =>
        Math.round(Math.max(0, Math.min(1, v)) * 255)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
  );
}

interface Xf {
  format: string;
  style: CellStyle;
  /** Whether the style draws anything, and whether the format is a date. */
  styled?: boolean;
  date?: boolean;
}

async function readTheme(pkg: OfficePackage, part: string | undefined) {
  // Excel's theme indices: lt1, dk1, lt2, dk2, accent1-6, hlink, folHlink.
  const fallback = [
    "#ffffff",
    "#000000",
    "#e7e6e6",
    "#44546a",
    "#4472c4",
    "#ed7d31",
    "#a5a5a5",
    "#ffc000",
    "#5b9bd5",
    "#70ad47",
    "#0563c1",
    "#954f72",
  ];
  if (!part) return fallback;
  try {
    const scheme = path(await pkg.xml(part), "themeElements", "clrScheme");
    const color = (name: string) => {
      const el = kid(scheme, name);
      const value = kid(el, "srgbClr") || kid(el, "sysClr");
      return hex(attr(value, "val") === "windowText" ? "000000" : attr(value, "lastClr") || attr(value, "val"));
    };
    const order = ["lt1", "dk1", "lt2", "dk2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"];
    return order.map((name, i) => color(name) || fallback[i]);
  } catch {
    return fallback;
  }
}

function colorOf(el: El | null, theme: string[]) {
  if (!el || attr(el, "auto") === "1") return undefined;
  let color: string | undefined;
  const rgb = attr(el, "rgb");
  const themeIndex = attr(el, "theme");
  const indexed = attr(el, "indexed");
  if (rgb) color = hex(rgb);
  else if (themeIndex !== null) color = theme[num(themeIndex, -1)];
  else if (indexed !== null) {
    const i = num(indexed, -1);
    color = PALETTE[i] ? `#${PALETTE[i].toLowerCase()}` : undefined;
  }
  return color && tint(color, num(attr(el, "tint"), 0));
}

async function readStyles(pkg: OfficePackage, part: string | undefined, theme: string[]) {
  const formats = new Map<number, string>(Object.entries(BUILTIN_FORMATS).map(([k, v]) => [Number(k), v]));
  if (!part) return { xfs: [] as Xf[], base: { family: "", size: 11 } };
  const root = await pkg.xml(part);
  for (const f of kids(kid(root, "numFmts"), "numFmt"))
    formats.set(num(attr(f, "numFmtId"), -1), attr(f, "formatCode") || "General");
  const fonts = kids(kid(root, "fonts"), "font").map((font) => {
    const flag = (name: string) => {
      const el = kid(font, name);
      return !!el && !["0", "false"].includes(attr(el, "val") || "");
    };
    const underline = kid(font, "u");
    return {
      bold: flag("b"),
      italic: flag("i"),
      strike: flag("strike"),
      underline: !!underline && attr(underline, "val") !== "none",
      color: colorOf(kid(font, "color"), theme),
      size: num(attr(kid(font, "sz"), "val"), 0) || undefined,
      font: fontName(attr(kid(font, "name"), "val")),
    };
  });
  const fills = kids(kid(root, "fills"), "fill").map((fill) => {
    const pattern = kid(fill, "patternFill");
    if (pattern) {
      const type = attr(pattern, "patternType") || "none";
      if (type === "none") return undefined;
      return colorOf(kid(pattern, "fgColor"), theme) || (type === "solid" ? undefined : colorOf(kid(pattern, "bgColor"), theme));
    }
    const stop = kid(kid(fill, "gradientFill"), "stop");
    return colorOf(kid(stop, "color"), theme);
  });
  const borders = kids(kid(root, "borders"), "border").map((border) => {
    const out: CellStyle["border"] = {};
    for (const side of ["left", "right", "top", "bottom"] as const) {
      const el = kid(border, side) || kid(border, side === "left" ? "start" : side === "right" ? "end" : "");
      const style = attr(el, "style");
      if (!el || !style || style === "none") continue;
      out[side] = {
        width: /thick/.test(style) ? 3 : /medium/.test(style) || style === "double" ? 2 : 1,
        style: style === "double" ? "double" : /dash/i.test(style) ? "dashed" : /dot|hair/i.test(style) ? "dotted" : "solid",
        color: colorOf(kid(el, "color"), theme) || "#000000",
      };
    }
    return out;
  });
  const xfs = kids(kid(root, "cellXfs"), "xf").map((xf): Xf => {
    const font = fonts[num(attr(xf, "fontId"), 0)] || {};
    const alignment = kid(xf, "alignment");
    const border = borders[num(attr(xf, "borderId"), 0)];
    const horizontal = attr(alignment, "horizontal");
    return {
      format: formats.get(num(attr(xf, "numFmtId"), 0)) || "General",
      style: {
        ...font,
        fill: fills[num(attr(xf, "fillId"), 0)],
        align: horizontal && horizontal !== "general" ? horizontal : undefined,
        valign: attr(alignment, "vertical") || undefined,
        wrap: ["1", "true"].includes(attr(alignment, "wrapText") || ""),
        indent: num(attr(alignment, "indent"), 0) || undefined,
        rotate: num(attr(alignment, "textRotation"), 0) === 255 || undefined,
        border: border && Object.keys(border).length ? border : undefined,
      },
    };
  });
  for (const xf of xfs) {
    xf.styled = Object.values(xf.style).some((v) => v !== undefined && v !== false);
    xf.date = isDateFormat(xf.format);
  }
  const base = fonts[0] || {};
  return { xfs, base: { family: base.font || "", size: base.size || 11 } };
}

async function sharedStrings(pkg: OfficePackage, part: string | undefined) {
  if (!part) return [];
  const root = await pkg.xml(part);
  return kids(root, "si").map((si) => {
    const direct = kid(si, "t");
    if (direct) return direct.textContent || "";
    // Rich text runs; phonetic guides (rPh) are not part of the value.
    return kids(si, "r")
      .map((r) => kid(r, "t")?.textContent || "")
      .join("");
  });
}

const PX_PER_CHAR = 7; // Calibri 11's maximum digit width at 96 DPI
/** Sheet XML beyond this is offered for download instead. */
const SHEET_LIMIT = 64 * 1024 * 1024;
/** Rows are parsed this many characters at a time, letting the window breathe. */
const ROW_CHUNK = 512 * 1024;

/**
 * A worksheet without its rows, plus the rows in batches. Previews open in a
 * window that can share the Harbor window's renderer, so a large sheet is
 * parsed in slices with a pause between them instead of in one long block.
 */
async function openSheet(pkg: OfficePackage, part: string) {
  let text: string;
  try {
    text = await pkg.text(part, SHEET_LIMIT);
  } catch (error) {
    if (error instanceof Error && /너무 커서/.test(error.message))
      throw new Error("시트가 너무 커서 미리볼 수 없습니다. 다운로드해서 열어 주세요.");
    throw error;
  }
  const open = /<((?:[\w.-]+:)?)sheetData\b[^>]*?(\/?)>/.exec(text);
  if (!open || open[2]) return { root: parseXml(text, part), batches: [] as El[] };
  const prefix = open[1];
  const closeTag = `</${prefix}sheetData>`;
  const close = text.indexOf(closeTag, open.index);
  if (close < 0) throw new Error(`${part}을 읽지 못했습니다.`);
  const root = parseXml(text.slice(0, open.index) + text.slice(close + closeTag.length), part);
  const attributes = /<(?:[\w.-]+:)?worksheet\b([^>]*?)\/?>/.exec(text)?.[1] || "";
  const rowEnd = `</${prefix}row>`;
  async function* batches() {
    let at = open!.index + open![0].length;
    while (at < close) {
      let stop = close;
      if (at + ROW_CHUNK < close) {
        const found = text.indexOf(rowEnd, at + ROW_CHUNK);
        if (found >= 0 && found < close) stop = found + rowEnd.length;
      }
      yield parseXml(`<${prefix}sheetData${attributes}>${text.slice(at, stop)}${closeTag}`, part);
      at = stop;
      await new Promise((done) => setTimeout(done, 0));
      if (pkg.closed) throw new Error("미리보기가 닫혔습니다.");
    }
  }
  return { root, batches: batches() };
}

export async function openWorkbook(buffer: ArrayBuffer | Uint8Array): Promise<Workbook> {
  const pkg = OfficePackage.open(buffer);
  const workbookPart =
    pkg.related(await pkg.rels(""), "officeDocument") ||
    (pkg.has("xl/workbook.xml") ? "xl/workbook.xml" : undefined);
  if (!workbookPart) throw new Error("Excel 통합 문서가 아닙니다.");
  const workbook = await pkg.xml(workbookPart);
  const rels = await pkg.rels(workbookPart);
  const theme = await readTheme(pkg, pkg.related(rels, "theme"));
  const { xfs, base } = await readStyles(pkg, pkg.related(rels, "styles"), theme);
  const strings = await sharedStrings(pkg, pkg.related(rels, "sharedStrings"));
  const date1904 = ["1", "true"].includes(attr(kid(workbook, "workbookPr"), "date1904") || "");
  const sheets: SheetInfo[] = kids(kid(workbook, "sheets"), "sheet").map((sheet) => {
    const rel = rels.get(relId(sheet, "id"));
    const state = attr(sheet, "state");
    return {
      name: attr(sheet, "name") || "시트",
      hidden: state === "hidden" || state === "veryHidden",
      kind: rel?.type.endsWith("/worksheet")
        ? "worksheet"
        : rel?.type.endsWith("/chartsheet")
          ? "chartsheet"
          : "other",
      part: rel && !rel.external && pkg.has(rel.target) ? rel.target : undefined,
    };
  });
  const cache = new Map<number, Promise<Sheet>>();
  const read = async (index: number): Promise<Sheet> => {
    const info = sheets[index];
    if (!info?.part || info.kind !== "worksheet")
      throw new Error("이 시트는 표가 아니라서 미리볼 수 없습니다.");
    const { root, batches } = await openSheet(pkg, info.part);
    const format = kid(root, "sheetFormatPr");
    const defaultHeight = (num(attr(format, "defaultRowHeight"), 15) * 4) / 3;
    const baseWidth = num(attr(format, "baseColWidth"), 8);
    const defaultWidth = Math.round(
      num(attr(format, "defaultColWidth"), baseWidth + 0.71) * PX_PER_CHAR + 5,
    );
    const cells = new Map<number, Map<number, Cell>>();
    const heights = new Map<number, number>();
    const hiddenRows = new Set<number>();
    let rows = 0,
      cols = 0,
      truncatedColumns = false;
    let nextRow = 0;
    for await (const batch of batches) for (const row of kids(batch, "row")) {
      const r = num(row.getAttribute("r"), nextRow + 1) - 1;
      nextRow = r + 1;
      const hidden = row.getAttribute("hidden");
      if (hidden === "1" || hidden === "true") hiddenRows.add(r);
      const ht = row.getAttribute("ht");
      const custom = row.getAttribute("customHeight");
      if (ht !== null && (custom === "1" || custom === "true"))
        heights.set(r, (num(ht, 15) * 4) / 3);
      let nextCol = 0;
      for (let c = row.firstElementChild; c; c = c.nextElementSibling) {
        if (c.localName !== "c") continue;
        const ref = cellRef(c.getAttribute("r"));
        const col = ref ? ref.col : nextCol;
        nextCol = col + 1;
        if (col >= SHEET_COLUMN_LIMIT) {
          truncatedColumns = true;
          continue;
        }
        const xf = xfs[Number(c.getAttribute("s")) || 0];
        const type = c.getAttribute("t") || "n";
        let value: string | null = null,
          formula = "",
          is: El | null = null;
        for (let part = c.firstElementChild; part; part = part.nextElementSibling) {
          const name = part.localName;
          if (name === "v") value = part.textContent;
          else if (name === "f") formula = part.textContent || "";
          else if (name === "is") is = part;
        }
        let cell: Cell;
        if (type === "s") {
          const text = strings[num(value, -1)] ?? "";
          cell = { text: xf ? formatText(text, xf.format) : text, input: text, type: "text" };
        } else if (type === "inlineStr") {
          const text = kid(is, "t")?.textContent ?? kids(is, "r").map((r) => kid(r, "t")?.textContent || "").join("");
          cell = { text, input: text, type: "text" };
        } else if (type === "str") {
          cell = { text: value ?? "", input: value ?? "", type: "text" };
        } else if (type === "b") {
          const text = value === "1" ? "TRUE" : "FALSE";
          cell = { text, input: text, type: "boolean" };
        } else if (type === "e") {
          cell = { text: value ?? "#N/A", input: value ?? "#N/A", type: "error" };
        } else if (type === "d" && value) {
          const ms = Date.parse(value.endsWith("Z") || /[+-]\d\d:?\d\d$/.test(value) ? value : value + "Z");
          const serial = Number.isFinite(ms) ? ms / 86400000 + 25569 : NaN;
          const code = xf?.date ? xf.format : "yyyy-mm-dd hh:mm:ss";
          cell = Number.isFinite(serial)
            ? { text: formatNumber(serial, code, false), input: value, type: "number" }
            : { text: value, input: value, type: "text" };
        } else if (value !== null && value !== "") {
          const n = Number(value);
          const text = Number.isFinite(n)
            ? !xf || xf.format === "General"
              ? general(n)
              : formatNumber(n, xf.format, date1904)
            : value;
          cell = {
            text,
            input: Number.isFinite(n) ? (xf?.date ? text : general(n)) : value,
            type: "number",
          };
        } else cell = { text: "", input: "", type: "empty" };
        if (formula) cell.input = "=" + formula;
        if (xf?.styled) cell.style = xf.style;
        // Keep empty cells only when they draw something (fill or border).
        if (cell.type === "empty" && !cell.style?.fill && !cell.style?.border) continue;
        let line = cells.get(r);
        if (!line) cells.set(r, (line = new Map()));
        line.set(col, cell);
        if (cell.type !== "empty") {
          rows = Math.max(rows, r + 1);
          cols = Math.max(cols, col + 1);
        }
      }
    }
    const merges: Sheet["merges"] = [];
    for (const merge of kids(kid(root, "mergeCells"), "mergeCell")) {
      const [a, b] = (attr(merge, "ref") || "").split(":");
      const start = parseRef(a || ""),
        end = parseRef(b || a || "");
      if (!start || !end || start.col >= SHEET_COLUMN_LIMIT) continue;
      const range = {
        row: start.row,
        col: start.col,
        rows: end.row - start.row + 1,
        cols: Math.min(end.col, SHEET_COLUMN_LIMIT - 1) - start.col + 1,
      };
      if (range.rows < 1 || range.cols < 1) continue;
      merges.push(range);
      // A merged title extends the used range to its whole width.
      if (cells.get(range.row)?.get(range.col)?.type !== undefined) {
        rows = Math.max(rows, range.row + range.rows);
        cols = Math.max(cols, range.col + range.cols);
      }
    }
    // Styled-but-empty cells only count inside the range that holds values.
    const widths: number[] = Array.from({ length: cols }, () => defaultWidth);
    for (const col of kids(kid(root, "cols"), "col")) {
      const min = num(attr(col, "min"), 1) - 1,
        max = Math.min(num(attr(col, "max"), min + 1) - 1, cols - 1);
      const hidden = ["1", "true"].includes(attr(col, "hidden") || "");
      const width = attr(col, "width");
      for (let i = min; i <= max; i++)
        widths[i] = hidden
          ? 0
          : width !== null
            ? Math.round(num(width, 8.43) * PX_PER_CHAR + 5)
            : defaultWidth;
    }
    const view = kid(kid(root, "sheetViews"), "sheetView");
    const pane = kid(view, "pane");
    const frozen =
      pane && /frozen/i.test(attr(pane, "state") || "")
        ? {
            rows: Math.min(num(attr(pane, "ySplit"), 0), rows),
            cols: Math.min(num(attr(pane, "xSplit"), 0), cols),
          }
        : { rows: 0, cols: 0 };
    const drawingRel = relId(kid(root, "drawing"), "id");
    let drawings = 0;
    if (drawingRel) {
      const sheetRels = await pkg.rels(info.part);
      const target = sheetRels.get(drawingRel);
      if (target && !target.external && pkg.has(target.target)) {
        try {
          const drawing = await pkg.xml(target.target);
          drawings = Array.from(drawing.children).filter((c) => /Anchor$/.test(c.localName)).length;
        } catch {
          drawings = 1;
        }
      }
    }
    return {
      rows,
      cols,
      cells,
      merges,
      widths,
      heights,
      hiddenRows,
      defaultHeight,
      frozen,
      drawings,
      truncatedColumns,
      showGrid: attr(view, "showGridLines") !== "0",
    };
  };
  return {
    sheets,
    baseFont: base,
    read(index) {
      let pending = cache.get(index);
      if (!pending) {
        pending = read(index);
        cache.set(index, pending);
      }
      return pending;
    },
    dispose: () => pkg.dispose(),
  };
}
