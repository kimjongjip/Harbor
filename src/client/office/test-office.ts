import { png, zip } from "../pptx/test-deck";

/** Test-only: small but complete Excel and Word packages built from scratch. */
const X = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG_REL = 'xmlns="http://schemas.openxmlformats.org/package/2006/relationships"';
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export const MARKUP = '<img src=x onerror="window.pwned=1">';

export function sampleWorkbook() {
  const strings = ["분기 실적 보고", "항목", "매출", "비용", "이익", "비율", MARKUP, "줄바꿈이 있는 긴 설명입니다. 셀 너비 안에서 여러 줄로 보여야 합니다.", "숨은 값", "숨은 행", "비밀", "왼쪽 제목이 옆 칸으로 이어집니다"];
  const sst = `<?xml version="1.0" encoding="UTF-8"?><sst ${X} count="${strings.length}" uniqueCount="${strings.length}">${strings
    .map((s, i) => (i === 4 ? `<si><r><rPr><b/></rPr><t>이</t></r><r><t>익</t></r><rPh><t>イエキ</t></rPh></si>` : `<si><t xml:space="preserve">${esc(s)}</t></si>`))
    .join("")}</sst>`;
  const styles = `<?xml version="1.0" encoding="UTF-8"?><styleSheet ${X}>
<numFmts count="2"><numFmt numFmtId="164" formatCode="#,##0&quot;원&quot;"/><numFmt numFmtId="165" formatCode="yyyy&quot;년&quot; m&quot;월&quot; d&quot;일&quot;"/></numFmts>
<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="14"/><color rgb="FF1F2937"/><name val="Calibri"/></font><font><b/><sz val="11"/><color theme="0"/><name val="Calibri"/></font></fonts>
<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor theme="4"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFF2CC"/></patternFill></fill></fills>
<borders count="2"><border><left/><right/><top/><bottom/></border><border><left style="thin"><color rgb="FF000000"/></left><right style="thin"><color rgb="FF000000"/></right><top style="thin"><color rgb="FF000000"/></top><bottom style="medium"><color rgb="FFDC2626"/></bottom></border></borders>
<cellXfs count="8"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0"/><xf numFmtId="0" fontId="2" fillId="2" borderId="1" applyAlignment="1"><alignment horizontal="center"/></xf><xf numFmtId="164" fontId="0" fillId="0" borderId="1"/><xf numFmtId="10" fontId="0" fillId="0" borderId="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf><xf numFmtId="4" fontId="0" fillId="3" borderId="0"/></cellXfs>
</styleSheet>`;
  const s = (ref: string, index: number, style = 0) => `<c r="${ref}" t="s"${style ? ` s="${style}"` : ""}><v>${index}</v></c>`;
  const n = (ref: string, value: number, style = 0, formula = "") => `<c r="${ref}"${style ? ` s="${style}"` : ""}>${formula ? `<f>${formula}</f>` : ""}<v>${value}</v></c>`;
  const sheet1 = `<?xml version="1.0" encoding="UTF-8"?><worksheet ${X}>
<sheetViews><sheetView workbookViewId="0"><pane ySplit="2" topLeftCell="A3" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="15"/>
<cols><col min="1" max="1" width="18" customWidth="1"/><col min="2" max="2" width="16" customWidth="1"/><col min="3" max="3" width="12" customWidth="1"/><col min="4" max="4" width="9" hidden="1" customWidth="1"/></cols>
<sheetData>
<row r="1" ht="24" customHeight="1">${s("A1", 0, 1)}</row>
<row r="2">${s("A2", 1, 2)}${s("B2", 2, 2)}${s("C2", 5, 2)}</row>
<row r="3">${s("A3", 2)}${n("B3", 1234567, 3)}${n("C3", 0.256, 4)}${s("D3", 8)}${n("E3", 42)}</row>
<row r="4">${s("A4", 3)}${n("B4", 734567, 3)}${n("C4", 0.1, 4)}</row>
<row r="5">${s("A5", 4)}${n("B5", 500000, 3, "B3-B4")}${n("C5", 1234.5, 7)}</row>
<row r="7">${n("B7", 45000, 5)}</row>
<row r="8" ht="48" customHeight="1">${s("A8", 7, 6)}</row>
<row r="9">${s("A9", 6)}<c r="B9" t="b"><v>1</v></c><c r="C9" t="e"><v>#DIV/0!</v></c></row>
<row r="10" hidden="1">${s("A10", 9)}</row>
<row r="11">${s("A11", 11)}</row>
</sheetData>
<mergeCells count="1"><mergeCell ref="A1:C1"/></mergeCells>
<drawing r:id="rId1"/>
</worksheet>`;
  // Long formulas push this sheet past one parsing slice, so rows are read in several batches.
  const padding = "0+".repeat(250);
  const rows = Array.from({ length: 1200 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}"><f>SUM(${padding}${i + 1})</f><v>${i + 1}</v></c><c r="B${i + 1}"><v>${(i + 1) * 2}</v></c></row>`).join("");
  const sheet2 = `<?xml version="1.0" encoding="UTF-8"?><worksheet ${X}><sheetData>${rows}</sheetData></worksheet>`;
  const sheet3 = `<?xml version="1.0" encoding="UTF-8"?><worksheet ${X}><sheetData><row r="1">${s("A1", 10)}</row></sheetData></worksheet>`;
  return zip({
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`,
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8"?><Relationships ${PKG_REL}><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8"?><workbook ${X}><sheets><sheet name="요약" sheetId="1" r:id="rId1"/><sheet name="데이터" sheetId="2" r:id="rId2"/><sheet name="숨김" sheetId="3" state="hidden" r:id="rId3"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8"?><Relationships ${PKG_REL}><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="${REL}/worksheet" Target="/xl/worksheets/sheet3.xml"/><Relationship Id="rId4" Type="${REL}/styles" Target="styles.xml"/><Relationship Id="rId5" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
    "xl/styles.xml": styles,
    "xl/sharedStrings.xml": sst,
    "xl/worksheets/sheet1.xml": sheet1,
    "xl/worksheets/_rels/sheet1.xml.rels": `<?xml version="1.0" encoding="UTF-8"?><Relationships ${PKG_REL}><Relationship Id="rId1" Type="${REL}/drawing" Target="../drawings/drawing1.xml"/></Relationships>`,
    "xl/drawings/drawing1.xml": `<?xml version="1.0" encoding="UTF-8"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"><xdr:twoCellAnchor><xdr:from/><xdr:to/></xdr:twoCellAnchor></xdr:wsDr>`,
    "xl/worksheets/sheet2.xml": sheet2,
    "xl/worksheets/sheet3.xml": sheet3,
  });
}

export function sampleDocument() {
  const p = (body: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${body}</w:p>`;
  const r = (text: string, rPr = "") => `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ""}<w:t xml:space="preserve">${esc(text)}</w:t></w:r>`;
  const list = (text: string, numId: number, level = 0) => p(r(text), `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${numId}"/></w:numPr>`);
  const cell = (text: string, tcPr = "") => `<w:tc>${tcPr ? `<w:tcPr>${tcPr}</w:tcPr>` : ""}${p(r(text))}</w:tc>`;
  const body = [
    p(r("연구 보고서"), '<w:pStyle w:val="Title"/>'),
    p(r("개요"), '<w:pStyle w:val="Heading1"/>'),
    p(
      r("이 문서는 ") +
        r("굵은 글씨", "<w:b/>") +
        r(", ") +
        r("기울임", "<w:i/>") +
        r(", ") +
        r("빨간 글씨", '<w:color w:val="DC2626"/>') +
        r(", ") +
        r("형광", '<w:highlight w:val="yellow"/>') +
        r("와 위첨자") +
        r("2", '<w:vertAlign w:val="superscript"/>') +
        `<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="1"/></w:r>` +
        r("를 담습니다."),
    ),
    list("첫 글머리", 1),
    list("둘째 글머리", 1),
    list("첫째 단계", 2),
    list("세부 단계", 2, 1),
    list("둘째 단계", 2),
    p(r("참고: ") + `<w:hyperlink r:id="rId6">${r("공식 문서", '<w:rStyle w:val="Hyperlink"/>')}</w:hyperlink>`),
    p(r(MARKUP)),
    p(
      r("현재 쪽: ") +
        `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>` +
        r("7") +
        `<w:r><w:fldChar w:fldCharType="end"/></w:r>` +
        `<w:del w:id="1" w:author="x"><w:r><w:delText>삭제된 글</w:delText></w:r></w:del>` +
        `<w:ins w:id="2" w:author="x">${r(" · 추가된 글")}</w:ins>`,
    ),
    `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/></w:tblPr><w:tblGrid><w:gridCol w:w="1500"/><w:gridCol w:w="1500"/><w:gridCol w:w="1500"/></w:tblGrid>
<w:tr><w:trPr><w:tblHeader/></w:trPr>${cell("구분", '<w:shd w:val="clear" w:fill="D9E2F3"/>')}${cell("항목")}${cell("값")}</w:tr>
<w:tr>${cell("그룹", '<w:vMerge w:val="restart"/>')}${cell("A")}${cell("1")}</w:tr>
<w:tr>${`<w:tc><w:tcPr><w:vMerge/></w:tcPr>${p("")}</w:tc>`}${cell("B")}${cell("2")}</w:tr>
<w:tr>${cell("합계", '<w:gridSpan w:val="2"/>')}${cell("3")}</w:tr></w:tbl>`,
    p(
      `<w:r><w:drawing><wp:inline><wp:extent cx="381000" cy="190500"/><wp:docPr id="1" name="그림 1" descr="파란 막대"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip r:embed="rId5"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`,
    ),
    p(r("다음 쪽 앞") + `<w:r><w:br w:type="page"/></w:r>`),
    p(r("마지막 문단")),
    `<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>`,
  ].join("");
  const styles = `<?xml version="1.0" encoding="UTF-8"?><w:styles ${W}>
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:eastAsia="맑은 고딕" w:hAnsi="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="240" w:after="0"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:color w:val="2F5496"/><w:sz w:val="32"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:rPr><w:sz w:val="56"/></w:rPr></w:style>
<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>
<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4"/><w:left w:val="single" w:sz="4"/><w:bottom w:val="single" w:sz="4"/><w:right w:val="single" w:sz="4"/><w:insideH w:val="single" w:sz="4"/><w:insideV w:val="single" w:sz="4"/></w:tblBorders></w:tblPr></w:style>
</w:styles>`;
  const numbering = `<?xml version="1.0" encoding="UTF-8"?><w:numbering ${W}>
<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="\uf0b7"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr><w:rPr><w:rFonts w:ascii="Symbol" w:hAnsi="Symbol"/></w:rPr></w:lvl></w:abstractNum>
<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl><w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%2)"/><w:pPr><w:ind w:left="1440" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`;
  const footnotes = `<?xml version="1.0" encoding="UTF-8"?><w:footnotes ${W}><w:footnote w:type="separator" w:id="-1">${p("<w:r><w:separator/></w:r>")}</w:footnote><w:footnote w:type="continuationSeparator" w:id="0">${p("")}</w:footnote><w:footnote w:id="1">${p(r("각주 내용입니다."))}</w:footnote></w:footnotes>`;
  return zip({
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`,
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8"?><Relationships ${PKG_REL}><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/document.xml": `<?xml version="1.0" encoding="UTF-8"?><w:document ${W}><w:body>${body}</w:body></w:document>`,
    "word/_rels/document.xml.rels": `<?xml version="1.0" encoding="UTF-8"?><Relationships ${PKG_REL}><Relationship Id="rId1" Type="${REL}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${REL}/numbering" Target="numbering.xml"/><Relationship Id="rId3" Type="${REL}/footnotes" Target="footnotes.xml"/><Relationship Id="rId5" Type="${REL}/image" Target="media/image1.png"/><Relationship Id="rId6" Type="${REL}/hyperlink" Target="https://example.com/docs" TargetMode="External"/></Relationships>`,
    "word/styles.xml": styles,
    "word/numbering.xml": numbering,
    "word/footnotes.xml": footnotes,
    "word/media/image1.png": png(40, 20, [37, 99, 235]),
  });
}
