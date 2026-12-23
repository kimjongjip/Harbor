import { journalOutcomeLabel, type JournalImage } from "../shared/journal.js";
import { dayNumberLabel } from "../shared/day.js";
import { escapeXml } from "../shared/journal-figure.js";
import { talkPlace, type JournalBlock } from "../shared/journal-text.js";
import { zip } from "./zip.js";

export interface DocxPicture {
  type: "png" | "jpg" | "gif";
  bytes: Buffer;
  width: number;
  height: number;
}
/** 16 cm of an A4 page, in Word's own unit (914,400 to an inch). */
const EMU = 9525,
  PAGE = 5_760_000;

const run = (text: string, style = "") =>
  `<w:r>${style ? `<w:rPr>${style}</w:rPr>` : ""}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;
const bold = "<w:b/>",
  gray = '<w:color w:val="5C6370"/>',
  small = `${gray}<w:sz w:val="18"/>`;
/** Only what did not work stands out, as on the page. */
const colors = { done: "5C6370", partial: "191919", failed: "B3323A", ongoing: "191919" };
const paragraph = (content: string, style = "") =>
  `<w:p>${style ? `<w:pPr>${style}</w:pPr>` : ""}${content}</w:p>`;
const named = (id: string) => `<w:pStyle w:val="${id}"/>`;
const bullet = `${named("ListBullet")}<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>`;

const style = (id: string, name: string, size: number, more: string, around: string, level?: number) =>
  `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr>${level === undefined ? "" : "<w:keepNext/>"}${around}${level === undefined ? "" : `<w:outlineLvl w:val="${level}"/>`}</w:pPr><w:rPr>${more}<w:sz w:val="${size}"/></w:rPr></w:style>`;
const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Malgun Gothic" w:hAnsi="Malgun Gothic" w:eastAsia="맑은 고딕" w:cs="Malgun Gothic"/><w:sz w:val="21"/><w:lang w:val="en-US" w:eastAsia="ko-KR"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="80" w:line="288" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>${style("Title", "Title", 40, bold, '<w:spacing w:after="40"/>')}${style("Heading1", "heading 1", 30, bold, '<w:spacing w:before="480" w:after="100"/>', 0)}${style("Heading2", "heading 2", 25, bold, '<w:spacing w:before="300" w:after="80"/>', 1)}${style("Heading3", "heading 3", 21, `${bold}${gray}`, '<w:spacing w:before="180" w:after="40"/>', 2)}${style("ListBullet", "List Bullet", 21, "", '<w:spacing w:after="40"/>')}</w:styles>`;
const numbering = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="360" w:hanging="260"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;

/** The journal as a Word document. A drawing without its picture is left out:
 * only a browser can turn one into pixels. */
export function journalDocx(
  title: string,
  blocks: JournalBlock[],
  drawing: (key: string) => DocxPicture | undefined,
  image: (image: JournalImage) => DocxPicture | undefined,
): Buffer {
  const pictures: DocxPicture[] = [];
  const show = (picture: DocxPicture | undefined, name: string, note?: string) => {
    if (!picture) return "";
    pictures.push(picture);
    const id = pictures.length;
    const scale = Math.min(EMU, PAGE / picture.width, (PAGE * 1.3) / picture.height);
    const size = `cx="${Math.round(picture.width * scale)}" cy="${Math.round(picture.height * scale)}"`;
    const alt = escapeXml(name);
    return `${paragraph(run(name, bold), '<w:keepNext/><w:spacing w:before="160" w:after="60"/>')}${paragraph(
      `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent ${size}/><wp:docPr id="${id}" name="그림 ${id}" descr="${alt}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${id}" name="그림 ${id}" descr="${alt}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="picture${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${size}/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`,
      note ? "<w:keepNext/>" : "",
    )}${note ? paragraph(run(note, small)) : ""}`;
  };
  const cell = (text: string, width: number, more = "") =>
    `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr>${paragraph(run(text, more), '<w:spacing w:before="40" w:after="40"/>')}</w:tc>`;
  const widths = [2600, 2300, 4170];
  const body = blocks
    .map((block): string => {
      switch (block.kind) {
        case "title":
          return paragraph(run(block.text), named("Title"));
        case "day":
          return paragraph(run(block.text), named("Heading1"));
        case "project":
          return paragraph(run(block.text), named("Heading2"));
        case "label":
          return paragraph(run(block.text), named("Heading3"));
        case "text":
          return paragraph(run(block.text));
        case "small":
          return paragraph(run(block.text, small));
        case "list":
          return block.items.map((item) => paragraph(run(item), bullet)).join("");
        case "talks":
          return block.items
            .map((talk) =>
              paragraph(
                [
                  run(talk.title, bold) + run(`  ${talkPlace(talk)}`, small),
                  ...talk.said.map((line) => run(line)),
                  ...talk.decided.map((line) => run("정한 것  ", bold) + run(line)),
                  ...talk.open.map((line) => run("안 풀린 것  ", bold) + run(line)),
                ].join("<w:r><w:br/></w:r>"),
                '<w:spacing w:after="160"/>',
              ),
            )
            .join("");
        case "works":
          return block.items
            .map((work) => {
              const lines = [
                ...(work.result ? [run(work.result)] : []),
                ...(work.did ? [run(`한 방법: ${work.did}`, small)] : []),
                ...(work.why ? [run(`이유: ${work.why}`, small)] : []),
              ];
              return paragraph(
                [
                  run(`${journalOutcomeLabel[work.outcome]}  `, `${bold}<w:color w:val="${colors[work.outcome]}"/>`) +
                    run(work.title, bold),
                  ...lines,
                ].join("<w:r><w:br/></w:r>"),
                '<w:spacing w:after="120"/>',
              );
            })
            .join("");
        case "numbers": {
          const line = '<w:bottom w:val="single" w:sz="4" w:space="0" w:color="D5DAE3"/>';
          const row = (cells: string[], more = "") =>
            `<w:tr>${cells.map((text, n) => cell(text, widths[n], more)).join("")}</w:tr>`;
          return `<w:tbl><w:tblPr><w:tblW w:w="9070" w:type="dxa"/><w:tblBorders>${line}<w:insideH w:val="single" w:sz="4" w:space="0" w:color="D5DAE3"/></w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join("")}</w:tblGrid>${row(["이름", "값", "근거 파일"], small)}${block.items
            .map((number) =>
              row([
                number.name,
                dayNumberLabel(number),
                `${number.evidence}${number.missing ? " (지금은 이 파일이 없음)" : ""}`,
              ]),
            )
            .join("")}</w:tbl>${paragraph("")}`;
        }
        case "drawing":
          return show(drawing(block.key), block.title, block.note);
        case "image":
          return show(image(block.image), block.title, block.note);
      }
    })
    .join("");
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1418" w:right="1418" w:bottom="1418" w:left="1418" w:header="709" w:footer="709" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const type = { png: "image/png", jpg: "image/jpeg", gif: "image/gif" };
  const office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const relations = (items: string) =>
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items}</Relationships>`;
  return zip([
    {
      name: "[Content_Types].xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${Object.entries(type)
        .map(([extension, content]) => `<Default Extension="${extension}" ContentType="${content}"/>`)
        .join("")}<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`,
    },
    {
      name: "_rels/.rels",
      data: relations(
        `<Relationship Id="document" Type="${office}/officeDocument" Target="word/document.xml"/><Relationship Id="core" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>`,
      ),
    },
    {
      name: "docProps/core.xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${escapeXml(title)}</dc:title><dc:creator>Harbor</dc:creator></cp:coreProperties>`,
    },
    { name: "word/document.xml", data: document },
    { name: "word/styles.xml", data: styles },
    { name: "word/numbering.xml", data: numbering },
    {
      name: "word/_rels/document.xml.rels",
      data: relations(
        `<Relationship Id="styles" Type="${office}/styles" Target="styles.xml"/><Relationship Id="numbering" Type="${office}/numbering" Target="numbering.xml"/>${pictures
          .map(
            (picture, n) =>
              `<Relationship Id="picture${n + 1}" Type="${office}/image" Target="media/picture${n + 1}.${picture.type}"/>`,
          )
          .join("")}`,
      ),
    },
    ...pictures.map((picture, n) => ({
      name: `word/media/picture${n + 1}.${picture.type}`,
      data: picture.bytes,
    })),
  ]);
}
