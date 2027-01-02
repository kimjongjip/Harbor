import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { LoaderCircle } from "lucide-react";
import { readOfficeFile } from "./office/ooxml";
import {
  columnName,
  openWorkbook,
  SHEET_COLUMN_LIMIT,
  type BorderLine,
  type Cell,
  type Sheet,
  type Workbook,
} from "./office/xlsx";
import "./office/office-preview.css";
import { tabKeys, tabStop } from "./tab-keys";

/** Larger workbooks are offered for download instead of being read into memory. */
const WORKBOOK_LIMIT = 100 * 1024 * 1024;
const FIRST_ROWS = 500;
const MORE_ROWS = 2000;
const HEADER_WIDTH = 46;

const line = (l?: BorderLine) =>
  l ? `${l.width}px ${l.style === "double" ? "double" : l.style} ${l.color}` : undefined;

function cellStyle(cell: Cell | undefined, base: { family: string; size: number }) {
  const s = cell?.style;
  const style: CSSProperties = {};
  if (!s) return style;
  if (s.bold) style.fontWeight = 700;
  if (s.italic) style.fontStyle = "italic";
  const decoration = [s.underline && "underline", s.strike && "line-through"].filter(Boolean).join(" ");
  if (decoration) style.textDecoration = decoration;
  if (s.color) style.color = s.color;
  if (s.fill) style.backgroundColor = s.fill;
  if (s.size && s.size !== base.size) style.fontSize = `${(s.size * 4) / 3}px`;
  if (s.font && s.font !== base.family) style.fontFamily = `${s.font}, var(--sheet-font)`;
  if (s.indent) style.paddingLeft = 3 + s.indent * 9;
  if (s.valign) style.verticalAlign = s.valign === "center" ? "middle" : s.valign === "top" ? "top" : "bottom";
  return style;
}

function alignOf(cell: Cell | undefined) {
  const align = cell?.style?.align;
  if (align === "center" || align === "centerContinuous") return "center";
  if (align === "right") return "right";
  if (align === "justify" || align === "distributed") return "justify";
  if (align === "left" || align === "fill") return "left";
  if (cell?.type === "number") return "right";
  if (cell?.type === "boolean" || cell?.type === "error") return "center";
  return "left";
}

/** Everything a row needs to draw itself; built once per sheet. */
interface GridContext {
  sheet: Sheet;
  base: Workbook["baseFont"];
  columns: number[];
  allRows: number[];
  colPos: Map<number, number>;
  rowPos: Map<number, number>;
  starts: Map<string, { rows: number; cols: number }>;
  covered: Set<string>;
  lefts: Map<number, number>;
  select(row: number, col: number): void;
}

/** One sheet row. Memoised, so selecting a cell or showing more rows redraws
 * only the rows that changed rather than the whole grid. */
const SheetRow = memo(function SheetRow({
  ctx,
  r,
  first,
  selectedCol,
  frozenTop,
}: {
  ctx: GridContext;
  r: number;
  first: boolean;
  selectedCol: number;
  frozenTop?: number;
}) {
  const { sheet, columns, allRows, colPos, rowPos, starts, covered, lefts } = ctx;
  const at = (row: number, col: number) => sheet.cells.get(row)?.get(col);
  return (
    <tr
      style={{ height: sheet.heights.get(r) ?? sheet.defaultHeight }}
      className={frozenTop !== undefined ? "frozen-row" : undefined}
    >
      <th
        scope="row"
        className={selectedCol >= 0 ? "active" : undefined}
        style={frozenTop !== undefined ? { top: frozenTop, zIndex: 4 } : undefined}
      >
        {r + 1}
      </th>
      {columns.map((c, ci) => {
        const key = `${r},${c}`;
        if (covered.has(key)) return null;
        const span = starts.get(key);
        const cell = at(r, c);
        const endCol = span ? c + span.cols - 1 : c;
        const endRow = span ? r + span.rows - 1 : r;
        const style = cellStyle(cell, ctx.base);
        // A right or bottom line may be stored on the neighbour as its left or top.
        const nextCol = columns[(colPos.get(endCol) ?? columns.length) + 1];
        const right =
          at(r, endCol)?.style?.border?.right ||
          (nextCol !== undefined ? at(r, nextCol)?.style?.border?.left : undefined);
        const below = allRows[(rowPos.get(endRow) ?? allRows.length) + 1];
        const bottom =
          at(endRow, c)?.style?.border?.bottom ||
          (below !== undefined ? at(below, c)?.style?.border?.top : undefined);
        if (right) style.borderRight = line(right);
        if (bottom) style.borderBottom = line(bottom);
        const border = cell?.style?.border;
        const insets = [
          ci === 0 && border?.left ? `inset ${border.left.width}px 0 0 ${border.left.color}` : "",
          first && border?.top ? `inset 0 ${border.top.width}px 0 ${border.top.color}` : "",
        ].filter(Boolean);
        if (insets.length) style.boxShadow = insets.join(", ");
        const stickyLeft = lefts.get(c);
        if (stickyLeft !== undefined) {
          style.position = "sticky";
          style.left = stickyLeft;
          style.zIndex = frozenTop !== undefined ? 3 : 2;
        }
        if (frozenTop !== undefined) {
          style.position = "sticky";
          style.top = frozenTop;
          style.zIndex = stickyLeft !== undefined ? 3 : 2;
        }
        const align = alignOf(cell);
        const wrap = !!cell?.style?.wrap;
        // Unwrapped left-aligned text runs on over empty cells, as in Excel.
        const next = nextCol !== undefined ? at(r, nextCol) : undefined;
        const spill =
          !wrap && !span && align === "left" && cell?.type === "text" && (!next || next.type === "empty");
        let rowSpan = 1,
          colSpan = 1;
        if (span) {
          rowSpan = 0;
          for (let i = rowPos.get(r) ?? 0; i < allRows.length && allRows[i] <= endRow; i++) rowSpan++;
          colSpan = 0;
          for (let i = colPos.get(c) ?? 0; i < columns.length && columns[i] <= endCol; i++) colSpan++;
        }
        const className = [
          wrap ? "wrap" : "",
          spill ? "spill" : "",
          selectedCol === c ? "selected" : "",
          stickyLeft !== undefined || frozenTop !== undefined ? "frozen" : "",
        ]
          .filter(Boolean)
          .join(" ");
        return (
          <td
            key={c}
            rowSpan={rowSpan > 1 ? rowSpan : undefined}
            colSpan={colSpan > 1 ? colSpan : undefined}
            className={className || undefined}
            style={{ ...style, textAlign: align }}
            data-cell={`${columnName(c)}${r + 1}`}
            onClick={() => ctx.select(r, c)}
          >
            {cell?.style?.rotate ? (
              <span className="sheet-vertical">{cell.text}</span>
            ) : wrap ? (
              cell?.text
            ) : (
              cell?.text.replace(/\r?\n/g, " ")
            )}
          </td>
        );
      })}
    </tr>
  );
});

function SheetGrid({ sheet, base }: { sheet: Sheet; base: Workbook["baseFont"] }) {
  const [limit, setLimit] = useState(FIRST_ROWS);
  const [selected, setSelected] = useState<{ row: number; col: number }>();
  const [frozenTops, setFrozenTops] = useState<number[]>([]);
  const table = useRef<HTMLTableElement>(null);
  const select = useCallback((row: number, col: number) => setSelected({ row, col }), []);
  const ctx = useMemo((): GridContext => {
    const columns = Array.from({ length: sheet.cols }, (_, c) => c).filter((c) => sheet.widths[c] > 0);
    const allRows = Array.from({ length: sheet.rows }, (_, r) => r).filter((r) => !sheet.hiddenRows.has(r));
    const starts = new Map<string, { rows: number; cols: number }>();
    const covered = new Set<string>();
    for (const m of sheet.merges) {
      for (let r = m.row; r < m.row + m.rows; r++)
        for (let c = m.col; c < m.col + m.cols; c++)
          if (r !== m.row || c !== m.col) covered.add(`${r},${c}`);
      starts.set(`${m.row},${m.col}`, m);
    }
    const lefts = new Map<number, number>();
    let left = HEADER_WIDTH;
    for (const c of columns.filter((c) => c < sheet.frozen.cols)) {
      lefts.set(c, left);
      left += sheet.widths[c];
    }
    return {
      sheet,
      base,
      columns,
      allRows,
      colPos: new Map(columns.map((c, i) => [c, i])),
      rowPos: new Map(allRows.map((r, i) => [r, i])),
      starts,
      covered,
      lefts,
      select,
    };
  }, [sheet, base, select]);
  const { columns, allRows, lefts } = ctx;
  const rows = allRows.slice(0, limit);
  const frozenCount = rows.filter((r) => r < sheet.frozen.rows).length;
  // Frozen rows stick under the column header; their tops depend on wrapped heights.
  useLayoutEffect(() => {
    const el = table.current;
    if (!el || !frozenCount) {
      setFrozenTops([]);
      return;
    }
    const header = el.tHead?.rows[0]?.offsetHeight || 0;
    const body = el.tBodies[0];
    const tops: number[] = [];
    let top = header;
    for (let i = 0; i < frozenCount; i++) {
      tops.push(top);
      top += (body?.rows[i] as HTMLTableRowElement | undefined)?.offsetHeight || 0;
    }
    setFrozenTops((old) => (old.join() === tops.join() ? old : tops));
  }, [sheet, frozenCount]);
  const width = HEADER_WIDTH + columns.reduce((sum, c) => sum + sheet.widths[c], 0);
  const chosen = selected && sheet.cells.get(selected.row)?.get(selected.col);
  return (
    <>
      <div className="sheet-formula-bar" role="status" aria-label="선택한 셀">
        <span className="sheet-address">
          {selected ? `${columnName(selected.col)}${selected.row + 1}` : ""}
        </span>
        <span className="sheet-input" title={chosen?.input}>
          {chosen?.input ?? ""}
        </span>
      </div>
      <div className="sheet-scroll" tabIndex={0} aria-label="시트 내용">
        {sheet.rows === 0 ? (
          <p className="sheet-empty">이 시트에는 값이 없습니다.</p>
        ) : (
          <table
            ref={table}
            className={`sheet-grid${sheet.showGrid ? "" : " no-grid"}`}
            style={{ width }}
          >
            <colgroup>
              <col style={{ width: HEADER_WIDTH }} />
              {columns.map((c) => (
                <col key={c} style={{ width: sheet.widths[c] }} />
              ))}
            </colgroup>
            <thead>
              <tr>
                <th className="sheet-corner" />
                {columns.map((c) => (
                  <th
                    key={c}
                    scope="col"
                    className={selected?.col === c ? "active" : undefined}
                    style={lefts.has(c) ? { left: lefts.get(c), zIndex: 4 } : undefined}
                  >
                    {columnName(c)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, index) => (
                <SheetRow
                  key={r}
                  ctx={ctx}
                  r={r}
                  first={index === 0}
                  selectedCol={selected?.row === r ? selected.col : -1}
                  frozenTop={index < frozenTops.length ? frozenTops[index] : undefined}
                />
              ))}
            </tbody>
          </table>
        )}
        {allRows.length > rows.length && (
          <div className="sheet-more">
            <span>
              {rows.length.toLocaleString()}행까지 표시 · 전체 {allRows.length.toLocaleString()}행
            </span>
            <button
              className="button secondary small"
              onClick={() => setLimit((n) => n + MORE_ROWS)}
            >
              다음 {Math.min(MORE_ROWS, allRows.length - rows.length).toLocaleString()}행 보기
            </button>
          </div>
        )}
      </div>
    </>
  );
}

export default function SpreadsheetPreview({
  url,
  name,
  size,
}: {
  url: string;
  name: string;
  size: number;
}) {
  const [book, setBook] = useState<Workbook | null>(null);
  const [error, setError] = useState("");
  const [index, setIndex] = useState(0);
  const [sheet, setSheet] = useState<{ index: number; value?: Sheet; error?: string }>();
  useEffect(() => {
    setBook(null);
    setError("");
    if (size > WORKBOOK_LIMIT) {
      setError("100MB가 넘는 통합 문서는 미리보지 않습니다. 다운로드해서 열어 주세요.");
      return;
    }
    const controller = new AbortController();
    let opened: Workbook | undefined;
    void readOfficeFile(url, controller.signal)
      .then((bytes) => openWorkbook(bytes))
      .then((value) => {
        opened = value;
        if (controller.signal.aborted) return value.dispose();
        setBook(value);
        const first = value.sheets.findIndex((s) => !s.hidden && s.kind === "worksheet");
        setIndex(first < 0 ? 0 : first);
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          setError(`통합 문서를 열지 못했습니다. ${e instanceof Error ? e.message : ""}`.trim());
      });
    return () => {
      controller.abort();
      opened?.dispose();
    };
  }, [url, size]);
  useEffect(() => {
    if (!book) return;
    let current = true;
    setSheet({ index });
    const info = book.sheets[index];
    if (!info || info.kind !== "worksheet") {
      setSheet({
        index,
        error: info?.kind === "chartsheet" ? "차트 시트는 미리볼 수 없습니다." : "이 시트는 미리볼 수 없습니다.",
      });
      return;
    }
    // Let the tab change paint before a large sheet is parsed.
    const timer = setTimeout(() => {
      void book
        .read(index)
        .then((value) => current && setSheet({ index, value }))
        .catch((e) => current && setSheet({ index, error: e instanceof Error ? e.message : "시트를 읽지 못했습니다." }));
    }, 0);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [book, index]);
  const base = book?.baseFont;
  const value = sheet?.index === index ? sheet.value : undefined;
  const notes = value
    ? [
        value.drawings ? `그림·차트 ${value.drawings}개는 표시하지 않습니다.` : "",
        value.truncatedColumns ? `${columnName(SHEET_COLUMN_LIMIT - 1)}열 뒤는 표시하지 않습니다.` : "",
      ].filter(Boolean)
    : [];
  return (
    <div
      className="sheet-file-preview"
      aria-label={`엑셀 미리보기 · ${name}`}
      style={{
        "--sheet-font": `${base?.family ? base.family + ", " : ""}"Malgun Gothic", "Apple SD Gothic Neo", "Segoe UI", sans-serif`,
        "--sheet-size": `${((base?.size || 11) * 4) / 3}px`,
      } as CSSProperties}
    >
      {error ? (
        <div className="inline-error" role="alert">
          {error}
        </div>
      ) : !book || !sheet || sheet.index !== index || (!sheet.value && !sheet.error) ? (
        <div className="preview-placeholder" role="status">
          <LoaderCircle size={25} className="spin" />
          <p>불러오는 중…</p>
        </div>
      ) : sheet.error ? (
        <div className="preview-placeholder" role="status">
          <p>{sheet.error}</p>
        </div>
      ) : (
        <SheetGrid key={index} sheet={sheet.value!} base={base!} />
      )}
      {notes.length > 0 && <p className="sheet-note">{notes.join(" ")}</p>}
      {book && book.sheets.length > 0 && (
        <div className="sheet-tabs" role="tablist" aria-label="시트" onKeyDown={tabKeys}>
          {book.sheets.map((s, i) => (
            <button
              key={i}
              role="tab"
              aria-selected={i === index}
              tabIndex={tabStop(i === index)}
              className={s.hidden ? "hidden-sheet" : undefined}
              title={s.hidden ? `${s.name} · 숨김 시트` : s.kind === "chartsheet" ? `${s.name} · 차트 시트` : s.name}
              onClick={() => setIndex(i)}
            >
              {s.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
