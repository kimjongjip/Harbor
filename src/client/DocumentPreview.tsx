import { Fragment, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { LoaderCircle } from "lucide-react";
import { readOfficeFile } from "./office/ooxml";
import {
  openDocument,
  type Block,
  type Inline,
  type ParagraphStyle,
  type RunStyle,
  type WordDocument,
} from "./office/docx";
import "./office/office-preview.css";

/** Larger documents are offered for download instead of being read into memory. */
const DOCUMENT_LIMIT = 100 * 1024 * 1024;

function runCss(style: RunStyle, base: RunStyle): CSSProperties {
  const css: CSSProperties = {};
  if (style.bold !== base.bold) css.fontWeight = style.bold ? 700 : 400;
  if (style.italic !== base.italic) css.fontStyle = style.italic ? "italic" : "normal";
  const decoration = [style.underline && "underline", style.strike && "line-through"].filter(Boolean).join(" ");
  if (decoration) css.textDecoration = decoration;
  if (style.color && style.color !== base.color) css.color = style.color;
  if (style.highlight) css.backgroundColor = style.highlight;
  if (style.size && style.size !== base.size) css.fontSize = `${style.size}pt`;
  if (style.font && style.font !== base.font) css.fontFamily = `${style.font}, var(--docx-font)`;
  if (style.caps) css.textTransform = "uppercase";
  if (style.smallCaps) css.fontVariant = "small-caps";
  if (style.vertical) {
    css.verticalAlign = style.vertical;
    css.fontSize = "0.7em";
  }
  return css;
}

function inlines(list: Inline[], base: RunStyle) {
  return list.map((item, i): ReactNode => {
    if (item.kind === "break") return <br key={i} />;
    if (item.kind === "chart")
      return (
        <span key={i} className="docx-missing">
          차트 · 미리보기에서 그리지 않습니다
        </span>
      );
    if (item.kind === "note")
      return (
        <sup key={i} className="docx-note-ref">
          {item.label}
        </sup>
      );
    if (item.kind === "image")
      return item.url ? (
        <img
          key={i}
          src={item.url}
          alt={item.alt}
          referrerPolicy="no-referrer"
          style={item.width ? { width: item.width, aspectRatio: item.height ? `${item.width} / ${item.height}` : undefined } : undefined}
        />
      ) : (
        <span
          key={i}
          className="docx-missing"
          style={item.width ? { width: Math.min(item.width, 480), height: Math.min(item.height || 80, 320) } : undefined}
        >
          그림 · 이 형식은 미리보기에서 그리지 않습니다
        </span>
      );
    const css = runCss(item.style, base);
    const content = Object.keys(css).length ? <span style={css}>{item.text}</span> : item.text;
    return item.href ? (
      <a key={i} href={item.href} target="_blank" rel="noreferrer noopener">
        {content}
      </a>
    ) : (
      <Fragment key={i}>{content}</Fragment>
    );
  });
}

function paragraphCss(style: ParagraphStyle, base: RunStyle): CSSProperties {
  const css: CSSProperties = runCss(style.run, base);
  delete css.backgroundColor;
  if (style.align) css.textAlign = style.align;
  if (style.left) css.paddingLeft = style.left;
  if (style.right) css.paddingRight = style.right;
  if (style.firstLine) css.textIndent = style.firstLine;
  if (style.before !== undefined) css.marginTop = style.before;
  if (style.after !== undefined) css.marginBottom = style.after;
  if (style.line) css.lineHeight = Math.max(0.8, style.line * 1.15);
  if (style.shading) css.backgroundColor = style.shading;
  return css;
}

function Blocks({ blocks, base }: { blocks: Block[]; base: RunStyle }) {
  return (
    <>
      {blocks.map((block, i) => {
        if (block.kind === "page-break") return <hr key={i} className="docx-page-break" aria-label="페이지 나눔" />;
        if (block.kind === "box")
          return (
            <div key={i} className="docx-box">
              <Blocks blocks={block.blocks} base={base} />
            </div>
          );
        if (block.kind === "table") {
          const total = block.widths.reduce((a, b) => a + b, 0);
          return (
            <div key={i} className="docx-table-wrap">
              <table className={block.borders ? "docx-table bordered" : "docx-table"} style={total ? { width: total } : undefined}>
                {total > 0 && (
                  <colgroup>
                    {block.widths.map((w, c) => (
                      <col key={c} style={{ width: w }} />
                    ))}
                  </colgroup>
                )}
                <tbody>
                  {block.rows.map((row, r) => (
                    <tr key={r} className={row.header ? "docx-header-row" : undefined}>
                      {row.cells.map((cell, c) => (
                        <td
                          key={c}
                          colSpan={cell.colSpan > 1 ? cell.colSpan : undefined}
                          rowSpan={cell.rowSpan > 1 ? cell.rowSpan : undefined}
                          style={{ backgroundColor: cell.fill, verticalAlign: cell.valign }}
                        >
                          <Blocks blocks={cell.blocks} base={base} />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        const style = block.style;
        const Tag = style.title ? "h1" : style.heading ? (`h${style.heading}` as "h1") : "p";
        const css = paragraphCss(style, base);
        const content = inlines(block.inlines, style.run);
        return (
          <Tag
            key={i}
            className={[style.title ? "docx-title" : "", style.pageBreakBefore && i > 0 ? "docx-break-before" : ""].filter(Boolean).join(" ") || undefined}
            style={css}
          >
            {style.marker !== undefined && (
              <span
                className="docx-marker"
                style={{
                  ...runCss(style.markerStyle || style.run, style.run),
                  minWidth: style.firstLine && style.firstLine < 0 ? -style.firstLine : undefined,
                }}
              >
                {style.marker}
              </span>
            )}
            {block.inlines.length ? content : <br />}
          </Tag>
        );
      })}
    </>
  );
}

export default function DocumentPreview({
  url,
  name,
  size,
}: {
  url: string;
  name: string;
  size: number;
}) {
  const [doc, setDoc] = useState<WordDocument | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    setDoc(null);
    setError("");
    if (size > DOCUMENT_LIMIT) {
      setError("100MB가 넘는 문서는 미리보지 않습니다. 다운로드해서 열어 주세요.");
      return;
    }
    const controller = new AbortController();
    let opened: WordDocument | undefined;
    void readOfficeFile(url, controller.signal)
      .then((bytes) => openDocument(bytes))
      .then((value) => {
        opened = value;
        if (controller.signal.aborted) value.dispose();
        else setDoc(value);
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          setError(`문서를 열지 못했습니다. ${e instanceof Error ? e.message : ""}`.trim());
      });
    return () => {
      controller.abort();
      opened?.dispose();
    };
  }, [url, size]);
  if (error)
    return (
      <div className="inline-error" role="alert">
        {error}
      </div>
    );
  if (!doc)
    return (
      <div className="preview-placeholder" role="status">
        <LoaderCircle size={25} className="spin" />
        <p>문서를 읽고 있습니다…</p>
      </div>
    );
  const base = doc.base;
  const skipped = [
    doc.skipped.pictures ? `그림 ${doc.skipped.pictures}개` : "",
    doc.skipped.charts ? `차트 ${doc.skipped.charts}개` : "",
  ].filter(Boolean);
  return (
    <div className="docx-file-preview" aria-label={`Word 미리보기 · ${name}`}>
      {skipped.length > 0 && (
        <p className="docx-skipped">{skipped.join(", ")}는 미리보기에서 그리지 않습니다. 쪽 나눔·머리글·바닥글도 원본과 다를 수 있습니다.</p>
      )}
      <div className="docx-scroll">
        <article
          className="docx-page"
          style={
            {
              "--docx-font": `${base.font ? base.font + ", " : ""}"Malgun Gothic", "Apple SD Gothic Neo", "Segoe UI", sans-serif`,
              width: doc.page.width,
              padding: `${Math.min(doc.page.top, 96)}px ${Math.min(doc.page.right, 96)}px ${Math.min(doc.page.bottom, 96)}px ${Math.min(doc.page.left, 96)}px`,
              fontSize: `${base.size || 11}pt`,
              color: base.color || "#000000",
            } as CSSProperties
          }
        >
          <Blocks blocks={doc.blocks} base={base} />
          {doc.notes.length > 0 && (
            <section className="docx-notes" aria-label="각주">
              {doc.notes.map((note, i) => (
                <div key={i} className="docx-note">
                  <sup>{note.label}</sup>
                  <div>
                    <Blocks blocks={note.blocks} base={base} />
                  </div>
                </div>
              ))}
            </section>
          )}
        </article>
      </div>
    </div>
  );
}
