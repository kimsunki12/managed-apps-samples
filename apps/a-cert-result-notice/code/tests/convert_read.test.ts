// 변환기 읽기 (xlsx·docx) 단위 시험: openpyxl 3.1.5 / python-docx 1.2.0 의 읽기 동작을 작은 합성 입력으로 확인한다
import { test } from "node:test";
import assert from "node:assert/strict";
import { strToU8, zipSync } from "fflate";
import { loadWorkbook } from "../src/engine/convert/xlsxRead.ts";
import { readDocxParagraphs, readDocxTables } from "../src/engine/convert/docxRead.ts";
import { IMAGE_ANSWER, parseQuestionDoc } from "../src/engine/convert/crSources.ts";
import { parseXml } from "../src/engine/convert/xml.ts";
import { DocxOpenError, XlsxOpenError } from "../src/engine/convert/types.ts";
import { PyDateTime, PyFloat, PyTime } from "../src/engine/convert/pyvalue.ts";

const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const RNS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG = "http://schemas.openxmlformats.org/package/2006/relationships";
const WNS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const CT_WB = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml";
const CT_WS = "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml";
const CT_SST = "application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml";
const CT_STY = "application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml";
const CT_DOC = "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";

interface SheetSpec {
  name: string;
  xml: string;
  state?: string;
}

function sheetXml(rows: string, dimension = "", after = ""): string {
  return `${HEAD}<worksheet xmlns="${MAIN}" xmlns:r="${RNS}">${dimension}<sheetData>${rows}</sheetData>${after}</worksheet>`;
}

function makeXlsx(sheets: SheetSpec[], options: { sst?: string; styles?: string; wbpr?: string } = {}): Uint8Array {
  let sheetTags = "";
  let rels = "";
  let overrides = "";
  const files: Record<string, Uint8Array> = {};
  sheets.forEach((sheet, index) => {
    const n = index + 1;
    const state = sheet.state ? ` state="${sheet.state}"` : "";
    sheetTags += `<sheet name="${sheet.name}" sheetId="${n}"${state} r:id="rId${n}"/>`;
    rels += `<Relationship Id="rId${n}" Type="${RNS}/worksheet" Target="worksheets/sheet${n}.xml"/>`;
    overrides += `<Override PartName="/xl/worksheets/sheet${n}.xml" ContentType="${CT_WS}"/>`;
    files[`xl/worksheets/sheet${n}.xml`] = strToU8(sheet.xml);
  });
  let next = sheets.length + 1;
  if (options.sst !== undefined) {
    rels += `<Relationship Id="rId${next}" Type="${RNS}/sharedStrings" Target="sharedStrings.xml"/>`;
    overrides += `<Override PartName="/xl/sharedStrings.xml" ContentType="${CT_SST}"/>`;
    files["xl/sharedStrings.xml"] = strToU8(`${HEAD}<sst xmlns="${MAIN}">${options.sst}</sst>`);
    next += 1;
  }
  if (options.styles !== undefined) {
    rels += `<Relationship Id="rId${next}" Type="${RNS}/styles" Target="styles.xml"/>`;
    overrides += `<Override PartName="/xl/styles.xml" ContentType="${CT_STY}"/>`;
    files["xl/styles.xml"] = strToU8(`${HEAD}<styleSheet xmlns="${MAIN}">${options.styles}</styleSheet>`);
  }
  files["xl/workbook.xml"] = strToU8(`${HEAD}<workbook xmlns="${MAIN}" xmlns:r="${RNS}">${options.wbpr ?? ""}<sheets>${sheetTags}</sheets></workbook>`);
  files["xl/_rels/workbook.xml.rels"] = strToU8(`${HEAD}<Relationships xmlns="${PKG}">${rels}</Relationships>`);
  files["_rels/.rels"] = strToU8(
    `${HEAD}<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${RNS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  );
  files["[Content_Types].xml"] = strToU8(
    `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      `<Override PartName="/xl/workbook.xml" ContentType="${CT_WB}"/>${overrides}</Types>`,
  );
  return zipSync(files);
}

function makeDocx(body: string): Uint8Array {
  return zipSync({
    "[Content_Types].xml": strToU8(
      `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        `<Override PartName="/word/document.xml" ContentType="${CT_DOC}"/></Types>`,
    ),
    "_rels/.rels": strToU8(
      `${HEAD}<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${RNS}/officeDocument" Target="word/document.xml"/></Relationships>`,
    ),
    "word/document.xml": strToU8(`${HEAD}<w:document xmlns:w="${WNS}"><w:body>${body}</w:body></w:document>`),
  });
}

const cell = (ref: string, value: string | null, type?: string, style?: number, inner = ""): string =>
  `<c r="${ref}"${type ? ` t="${type}"` : ""}${style !== undefined ? ` s="${style}"` : ""}>${value === null ? "" : `<v>${value}</v>`}${inner}</c>`;
const row = (r: number, cells: string[]): string => `<row r="${r}">${cells.join("")}</row>`;

const modes = [
  { readOnly: true, dataOnly: true },
  { readOnly: true, dataOnly: false },
  { readOnly: false, dataOnly: true },
  { readOnly: false, dataOnly: false },
];

const STYLES =
  '<numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/></numFmts>' +
  '<cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="18"/><xf numFmtId="164"/></cellXfs>';

test("xml: 엔티티 · CDATA · 네임스페이스 접두사 · tail 처리", () => {
  const root = parseXml(`<a:r xmlns:a="urn:x" xmlns:b="urn:y" b:k="v"><a:t>x &amp; &#65;&#x42;<![CDATA[<c>]]></a:t>tail<a:e/></a:r>`);
  assert.equal(root.tag, "{urn:x}r");
  assert.equal(root.attrib["{urn:y}k"], "v");
  assert.equal(root.children[0].tag, "{urn:x}t");
  assert.equal(root.children[0].text, "x & AB<c>");
  assert.equal(root.children[0].tail, "tail");
  assert.equal(root.children[1].tag, "{urn:x}e");
});

test("xlsx: 공유 문자열(리치텍스트 · _x005F_ · CDATA) 과 inlineStr 은 네 가지 모드에서 같다", () => {
  const sst =
    "<si><t>plain</t></si>" +
    '<si><r><t>A</t></r><r><t xml:space="preserve"> B </t></r></si>' +
    "<si><t>x_x005F_y_x000D_z</t></si>" +
    "<si><t><![CDATA[a<b>]]></t></si>" +
    '<si><t>kanji</t><rPh sb="0" eb="1"><t>ruby</t></rPh></si>';
  const rows =
    row(1, [cell("A1", "0", "s"), cell("B1", "1", "s")]) +
    row(2, [cell("A2", "2", "s"), cell("B2", "3", "s")]) +
    row(3, [cell("A3", "4", "s"), cell("B3", null, "inlineStr", undefined, "<is><r><t>a</t></r><r><t>b</t></r></is>")]);
  const bytes = makeXlsx([{ name: "S", xml: sheetXml(rows, '<dimension ref="A1:B3"/>') }], { sst });
  for (const mode of modes) {
    const wb = loadWorkbook({ name: "a.xlsx", bytes }, mode);
    assert.deepEqual(wb.sheetnames, ["S"]);
    assert.deepEqual(wb.sheet("S").iterRows(), [
      ["plain", "A B "],
      ["x_y_x000D_z", "a<b>"],
      ["kanji", "ab"],
    ]);
  }
});

test("xlsx: 숫자는 정수꼴이면 정수, 소수점·지수면 PyFloat, 불리언 · 오류 · 문자열 수식", () => {
  const rows = row(1, [
    cell("A1", "3"),
    cell("B1", "1.5"),
    cell("C1", "100.0"),
    cell("D1", "1E3"),
    cell("E1", "1", "b"),
    cell("F1", "0", "b"),
    cell("G1", "#N/A", "e"),
    cell("H1", "hello", "str"),
    cell("I1", null),
    cell("J1", "x", "str", undefined, "<f>A1</f>"),
  ]);
  const bytes = makeXlsx([{ name: "S", xml: sheetXml(rows, '<dimension ref="A1:J1"/>') }]);
  for (const mode of modes) {
    const wb = loadWorkbook({ name: "a.xlsx", bytes }, mode);
    const values = wb.sheet("S").iterRows()[0];
    assert.deepEqual(values.slice(0, 9), [3, new PyFloat(1.5), new PyFloat(100), new PyFloat(1000), true, false, "#N/A", "hello", null]);
    assert.equal(values[9], mode.dataOnly ? "x" : "=A1");
  }
});

test("xlsx: 날짜 서식 셀은 날짜·시각으로, 1904 기준과 1900-03-01 이후 일련번호를 반영", () => {
  const rows = row(1, [cell("A1", "43831", undefined, 1), cell("B1", "43831.5", undefined, 3), cell("C1", "0.5", undefined, 2), cell("D1", "43831", undefined, 0)]);
  const sheet = { name: "S", xml: sheetXml(rows, '<dimension ref="A1:D1"/>') };
  const bytes1900 = makeXlsx([sheet], { styles: STYLES });
  const bytes1904 = makeXlsx([sheet], { styles: STYLES, wbpr: '<workbookPr date1904="1"/>' });
  for (const mode of modes) {
    const a = loadWorkbook({ name: "a.xlsx", bytes: bytes1900 }, mode).sheet("S").iterRows()[0];
    assert.deepEqual(a, [new PyDateTime(2020, 1, 1), new PyDateTime(2020, 1, 1, 12), new PyTime(12, 0, 0, 0), 43831]);
    const b = loadWorkbook({ name: "a.xlsx", bytes: bytes1904 }, mode).sheet("S").iterRows()[0];
    assert.deepEqual(b, [new PyDateTime(2024, 1, 2), new PyDateTime(2024, 1, 2, 12), new PyTime(12, 0, 0, 0), 43831]);
  }
});

test("xlsx: 읽기 전용은 <dimension> 이 있으면 그 크기로 채우고, 없으면 최대 행·열이 null", () => {
  const rows = row(2, [cell("B2", "0", "s")]);
  const sst = "<si><t>v</t></si>";
  const withDim = makeXlsx([{ name: "S", xml: sheetXml(rows, '<dimension ref="A1:C3"/>') }], { sst });
  const noDim = makeXlsx([{ name: "S", xml: sheetXml(rows) }], { sst });
  type Raw = { maxRow: number; maxColumn: number; maxRowRaw: number | null; maxColumnRaw: number | null };
  const ro = loadWorkbook({ name: "a.xlsx", bytes: withDim }, { readOnly: true, dataOnly: true }).sheet("S");
  assert.equal(ro.maxRow, 3);
  assert.equal(ro.maxColumn, 3);
  // openpyxl 은 마지막 데이터 행 뒤의 빈 행은 채우지 않는다 (max_row < idx 비교)
  assert.deepEqual(ro.iterRows(), [[null, null, null], [null, "v", null]]);
  const none = loadWorkbook({ name: "a.xlsx", bytes: noDim }, { readOnly: true, dataOnly: true }).sheet("S") as unknown as Raw;
  assert.equal(none.maxRowRaw, null);
  assert.equal(none.maxColumnRaw, null);
  assert.equal(none.maxRow, 0);
  const full = loadWorkbook({ name: "a.xlsx", bytes: noDim }, { readOnly: false, dataOnly: true }).sheet("S");
  assert.equal(full.maxRow, 2);
  assert.equal(full.maxColumn, 2);
});

test("xlsx: 전체 모드는 병합 범위를 읽고 비-앵커 셀은 비운다 (병합 범위는 정렬해 돌려준다)", () => {
  const rows =
    row(1, [cell("A1", "0", "s"), cell("B1", "1", "s"), cell("C1", "2", "s")]) + row(2, [cell("A2", "3", "s"), cell("B2", "4", "s")]);
  const merges = '<mergeCells count="2"><mergeCell ref="C1:C2"/><mergeCell ref="A1:B2"/></mergeCells>';
  const sst = "<si><t>a</t></si><si><t>b</t></si><si><t>c</t></si><si><t>d</t></si><si><t>e</t></si>";
  const bytes = makeXlsx([{ name: "S", xml: sheetXml(rows, '<dimension ref="A1:C2"/>', merges) }], { sst });
  const full = loadWorkbook({ name: "a.xlsx", bytes }, { readOnly: false, dataOnly: true }).sheet("S");
  assert.deepEqual(full.mergedRanges.map((m) => [m.minRow, m.minCol, m.maxRow, m.maxCol]), [
    [1, 1, 2, 2],
    [1, 3, 2, 3],
  ]);
  assert.equal(full.cellValue(1, 1), "a");
  assert.equal(full.cellValue(1, 2), null);
  assert.equal(full.cellValue(2, 1), null);
  assert.equal(full.cellValue(1, 3), "c");
  assert.equal(full.cellValue(2, 3), null);
  assert.equal(full.cellValue(9, 9), null);
  const ro = loadWorkbook({ name: "a.xlsx", bytes }, { readOnly: true, dataOnly: true }).sheet("S");
  assert.deepEqual(ro.mergedRanges, []);
  assert.equal(ro.cellValue(1, 2), "b");
});

test("xlsx: 시트 이름 · 숨김 상태 · 중복 이름 처리", () => {
  const sheet = (name: string, state?: string): SheetSpec => ({ name, xml: sheetXml(row(1, [cell("A1", "x", "str")]), '<dimension ref="A1"/>'), state });
  const bytes = makeXlsx([sheet("Data"), sheet("data", "hidden"), sheet("Data", "veryHidden")]);
  const full = loadWorkbook({ name: "a.xlsx", bytes }, { readOnly: false, dataOnly: true });
  assert.deepEqual(full.sheetnames, ["Data", "data1", "Data2"]);
  assert.deepEqual(full.worksheets.map((ws) => ws.title), ["Data", "data1", "Data2"]);
  const ro = loadWorkbook({ name: "a.xlsx", bytes }, { readOnly: true, dataOnly: true });
  assert.deepEqual(ro.sheetnames, ["Data", "data", "Data"]);
  assert.deepEqual(
    ro.worksheets.map((ws) => (ws as unknown as { sheetState: string | null }).sheetState),
    [null, "hidden", "veryHidden"],
  );
});

test("xlsx: 열기 실패는 kind 로 구분된다 (확장자 · zip 손상 · 구조 오류)", () => {
  const good = makeXlsx([{ name: "S", xml: sheetXml("", '<dimension ref="A1"/>') }]);
  assert.throws(() => loadWorkbook({ name: "a.xls", bytes: good }, modes[0]), (e: unknown) => e instanceof XlsxOpenError && e.kind === "InvalidFileException");
  assert.throws(() => loadWorkbook({ name: "a.xlsx", bytes: strToU8("not a zip") }, modes[0]), (e: unknown) => e instanceof XlsxOpenError && e.kind === "BadZipFile");
  assert.throws(() => loadWorkbook({ name: "a.xlsx", bytes: good.slice(0, 40) }, modes[0]), (e: unknown) => e instanceof XlsxOpenError && e.kind === "BadZipFile");
  assert.throws(() => loadWorkbook({ name: "a.xlsx", bytes: new Uint8Array(0) }, modes[0]), (e: unknown) => e instanceof XlsxOpenError && e.kind === "BadZipFile");
  const noWorkbook = zipSync({ "hello.txt": strToU8("x") });
  assert.throws(() => loadWorkbook({ name: "a.xlsx", bytes: noWorkbook }, modes[0]), (e: unknown) => e instanceof XlsxOpenError && e.kind === "Other");
});

const para = (text: string): string => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const tc = (inner: string, props = ""): string => `<w:tc>${props ? `<w:tcPr>${props}</w:tcPr>` : ""}${inner}</w:tc>`;

test("docx: 표 → 행 → 셀 텍스트 (단락은 \\n, w:br → \\n, w:tab → \\t)", () => {
  const body =
    para("앞 문단") +
    `<w:tbl><w:tr>${tc(para("A") + para("B"))}${tc('<w:p><w:r><w:t>x</w:t><w:br/><w:t>y</w:t><w:tab/><w:t>z</w:t></w:r></w:p>')}</w:tr>` +
    `<w:tr>${tc("<w:p/>")}${tc(`<w:p><w:hyperlink><w:r><w:t>link</w:t></w:r></w:hyperlink></w:p>`)}</w:tr></w:tbl>`;
  const tables = readDocxTables(makeDocx(body));
  assert.equal(tables.length, 1);
  assert.deepEqual(tables[0].rows.map((r) => r.cellTexts), [["A\nB", "x\ny\tz"], ["", "link"]]);
  assert.deepEqual(readDocxParagraphs(makeDocx(body)), ["앞 문단"]);
});

test("docx: gridSpan 은 같은 텍스트가 열 수만큼 반복되고 vMerge continue 는 위 셀의 텍스트를 잇는다", () => {
  const body =
    "<w:tbl>" +
    `<w:tr>${tc(para("가"), '<w:gridSpan w:val="2"/>')}${tc(para("나"), '<w:vMerge w:val="restart"/>')}</w:tr>` +
    `<w:tr>${tc(para("다"))}${tc(para("라"))}${tc("<w:p/>", "<w:vMerge/>")}</w:tr>` +
    "</w:tbl>";
  const tables = readDocxTables(makeDocx(body));
  assert.deepEqual(tables[0].rows.map((r) => r.cellTexts), [["가", "가", "나"], ["다", "라", "나"]]);
});

test("docx: 최상위가 아닌 표는 제외하고 열기 실패는 DocxOpenError", () => {
  const nested = `<w:tbl><w:tr>${tc(`<w:tbl><w:tr>${tc(para("안"))}</w:tr></w:tbl><w:p/>`)}</w:tr></w:tbl>`;
  const tables = readDocxTables(makeDocx(nested));
  assert.equal(tables.length, 1);
  assert.deepEqual(tables[0].rows.map((r) => r.cellTexts), [[""]]);
  assert.throws(() => readDocxTables(strToU8("not a zip")), (e: unknown) => e instanceof DocxOpenError);
  assert.throws(() => readDocxTables(zipSync({ "a.txt": strToU8("x") })), (e: unknown) => e instanceof DocxOpenError);
});

test("Word 문항: 「정답」이 든 칸 이름 · 그림만 있는 정답 · 뒤의 빈 정답 줄 · 제목 없는 문항 표", () => {
  const row = (label: string, value: string) => `<w:tr>${tc(para(label))}${tc(value)}</w:tr>`;
  const titled = (title: string, rows: string) => `<w:tbl>${row("문제제목", para(title))}${rows}</w:tbl>`;
  const body =
    `<w:tbl>${row("표지", para("모의"))}</w:tbl>` +
    titled("단답 문항", row("문제 1", para("본문")) + row("단답식 정답", para("42")) + row("해설", para("해설 1"))) +
    titled("그림 문항", row("문제 2", para("본문")) + row("정답", "<w:p><w:r><w:drawing/></w:r></w:p>") + row("해설", para("해설 2"))) +
    titled("두 줄 문항", row("문제 3", para("본문")) + row("정답", para("7")) + row("주관식 정답", "<w:p/>") + row("주관식 답안", para("응시자 답")) + row("해설", para("해설 3"))) +
    `<w:tbl>${row("문제 4", para("본문"))}${row("정답", para("1"))}${row("해설", para("해설 4"))}</w:tbl>`;
  const skipped: string[] = [];
  const [questions] = parseQuestionDoc({ name: "set.docx", serverRelativePath: "/set.docx", bytes: makeDocx(body) }, skipped);
  assert.deepEqual(questions.map((q) => [q.title, q.answer, q.explanation]), [
    ["단답 문항", "42", "해설 1"],
    ["그림 문항", IMAGE_ANSWER, "해설 2"],
    ["두 줄 문항", "7", "해설 3"],
  ]);
  assert.deepEqual(skipped, ["표 5(문제4)"]);
});
