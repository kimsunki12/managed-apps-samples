// 변환기 A2 시험: xlsx·docx 쓰기(zipWrite·xlsxWrite·docxWrite)가 Python(openpyxl 3.1.5, python-docx 1.2.0) 결과와 바이트까지 같은지 본다.
// 기대 SHA-256은 같은 입력으로 generate_mock_inputs.spreadsheet / convert_real_inputs.write_question_doc + make_reproducible을 돌려 얻은 값이다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { strFromU8, unzipSync } from "fflate";
import { PyDate, PyDateTime, PyFloat } from "../src/engine/convert/pyvalue.ts";
import type { Cell } from "../src/engine/convert/pyvalue.ts";
import { formatG16, IllegalCharacterError, makeReproducible, spreadsheetBytes } from "../src/engine/convert/xlsxWrite.ts";
import { questionDocBytes } from "../src/engine/convert/docxWrite.ts";
import { readZip, writeZip } from "../src/engine/convert/zipWrite.ts";

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

const XLSX_ENTRIES = [
  "docProps/app.xml",
  "docProps/core.xml",
  "xl/theme/theme1.xml",
  "xl/worksheets/sheet1.xml",
  "xl/worksheets/sheet2.xml",
  "xl/worksheets/sheet3.xml",
  "xl/styles.xml",
  "_rels/.rels",
  "xl/workbook.xml",
  "xl/_rels/workbook.xml.rels",
  "[Content_Types].xml",
];

const DOCX_ENTRIES = [
  "[Content_Types].xml",
  "_rels/.rels",
  "docProps/core.xml",
  "docProps/app.xml",
  "word/document.xml",
  "word/_rels/document.xml.rels",
  "word/styles.xml",
  "word/stylesWithEffects.xml",
  "word/settings.xml",
  "word/webSettings.xml",
  "word/fontTable.xml",
  "word/theme/theme1.xml",
  "customXml/item1.xml",
  "customXml/_rels/item1.xml.rels",
  "customXml/itemProps1.xml",
  "word/numbering.xml",
  "docProps/thumbnail.jpeg",
];

function sampleSheets(): Array<[string, Cell[][]]> {
  return [
    [
      "시험 'A'",
      [
        ["이름", "점수", "비율", "날짜", "메모"],
        ["홍길동", 90, new PyFloat(0.1), new PyDate(2026, 3, 4), "a\nb & <c>"],
        ["  공백 ", null, true, new PyDateTime(2026, 3, 4, 5, 6, 7), ""],
      ],
    ],
    ["빈", []],
  ];
}

// 중앙 디렉터리 항목의 필드 값
function centralEntries(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - 22;
  assert.equal(view.getUint32(end, true), 0x06054b50);
  const count = view.getUint16(end + 10, true);
  let position = view.getUint32(end + 16, true);
  const found = [];
  for (let n = 0; n < count; n++) {
    const nameLength = view.getUint16(position + 28, true);
    found.push({
      name: strFromU8(bytes.subarray(position + 46, position + 46 + nameLength)),
      madeBy: view.getUint16(position + 4, true),
      needed: view.getUint16(position + 6, true),
      flags: view.getUint16(position + 8, true),
      method: view.getUint16(position + 10, true),
      time: view.getUint16(position + 12, true),
      date: view.getUint16(position + 14, true),
      extra: view.getUint16(position + 30, true),
      comment: view.getUint16(position + 32, true),
      internalAttr: view.getUint16(position + 36, true),
      externalAttr: view.getUint32(position + 38, true),
    });
    position += 46 + nameLength + view.getUint16(position + 30, true) + view.getUint16(position + 32, true);
  }
  return found;
}

test("xlsx: 항목 이름·순서와 ZIP 필드가 make_reproducible 결과와 같다", () => {
  const bytes = spreadsheetBytes(sampleSheets(), "unit", 2026, "fictional-demo-only", 2, null);
  assert.deepEqual(Object.keys(unzipSync(bytes)), XLSX_ENTRIES);
  const entries = centralEntries(bytes);
  assert.deepEqual(entries.map((entry) => entry.name), XLSX_ENTRIES);
  for (const entry of entries) {
    assert.equal(entry.madeBy, 20); // 상위 바이트 0 = create_system 0, 하위 바이트 = 버전 20
    assert.equal(entry.needed, 20);
    assert.equal(entry.flags, 0);
    assert.equal(entry.method, 8);
    assert.equal(entry.time, 0);
    assert.equal(entry.date, ((2000 - 1980) << 9) | (1 << 5) | 1);
    assert.equal(entry.extra, 0);
    assert.equal(entry.comment, 0);
    assert.equal(entry.internalAttr, 0);
    assert.equal(entry.externalAttr, 0o600 * 0x10000);
  }
});

test("xlsx: Python openpyxl 결과와 SHA-256이 같다", () => {
  const bytes = spreadsheetBytes(sampleSheets(), "unit", 2026, "fictional-demo-only", 2, null);
  assert.equal(sha256(bytes), "ca8de8985781e120de0bbf210a1eca24ff02ea1a010bdf97268313c533c40dc7");
});

test("xlsx: Meta 시트가 마지막에 붙고 batch_key는 연도-차수로 채운다", () => {
  const files = unzipSync(spreadsheetBytes(sampleSheets(), "unit", 2026, "fictional-demo-only", 2, null));
  const workbook = strFromU8(files["xl/workbook.xml"]);
  assert.match(workbook, /<sheet [^>]*name="Meta" sheetId="3" state="visible" r:id="rId3"\/>/);
  const meta = strFromU8(files["xl/worksheets/sheet3.xml"]);
  assert.match(meta, /<t>2026-2<\/t>/);
  assert.match(meta, /<t>contoso-source-v2<\/t>/);
  const core = strFromU8(files["docProps/core.xml"]);
  assert.match(core, /<dcterms:created [^>]*>2000-01-01T00:00:00Z<\/dcterms:created>/);
});

test("xlsx: Map 입력과 배열 입력이 같은 바이트를 만든다", () => {
  const map = new Map(sampleSheets());
  assert.equal(sha256(spreadsheetBytes(map, "unit", 2026, "fictional-demo-only", 2, null)), sha256(spreadsheetBytes(sampleSheets(), "unit", 2026, "fictional-demo-only", 2, null)));
});

test("xlsx: 쓸 수 없는 글자와 시트 이름은 openpyxl처럼 오류", () => {
  assert.throws(() => spreadsheetBytes([["S", [["a"], ["\x0b"]]]], "u", 2026, "c", 1, "k"), IllegalCharacterError);
  assert.throws(() => spreadsheetBytes([["a/b", [["a"]]]], "u", 2026, "c", 1, "k"), /Invalid character \/ found in sheet title/);
});

test("formatG16: Python %.16g", () => {
  assert.equal(formatG16(0.1), "0.1");
  assert.equal(formatG16(0.30000000000000004), "0.3");
  assert.equal(formatG16(1e22), "1e+22");
  assert.equal(formatG16(123456789012345678), "1.234567890123457e+17");
  assert.equal(formatG16(1234567890123456.5), "1234567890123456");
  assert.equal(formatG16(-0), "-0");
  assert.equal(formatG16(1.5e-7), "1.5e-07");
});

test("makeReproducible: core.xml 시각만 고정하고 나머지는 그대로 다시 쓴다", () => {
  const core = (stamp: string) =>
    new TextEncoder().encode(
      `<cp:coreProperties><dcterms:created xsi:type="dcterms:W3CDTF">${stamp}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${stamp}</dcterms:modified></cp:coreProperties>`,
    );
  const body = new TextEncoder().encode("same");
  const source = writeZip([
    ["a.txt", body],
    ["docProps/core.xml", core("2013-12-23T23:15:00Z")],
  ]);
  const fixed = makeReproducible(source);
  const entries = readZip(fixed);
  assert.deepEqual(entries.map((entry) => entry.name), ["a.txt", "docProps/core.xml"]);
  assert.equal(strFromU8(entries[0].data), "same");
  assert.equal(strFromU8(entries[1].data).match(/2000-01-01T00:00:00Z/g)?.length, 2);
  assert.equal(sha256(makeReproducible(fixed)), sha256(fixed));
});

test("docx: 항목 이름·순서와 ZIP 필드가 python-docx + make_reproducible 결과와 같다", () => {
  const bytes = questionDocBytes("PM", [{ title: "t", skill: "s", type: "x", max: 1, answer: "a", explanation: "e" }], null, "k");
  const entries = centralEntries(bytes);
  assert.deepEqual(entries.map((entry) => entry.name), DOCX_ENTRIES);
  for (const entry of entries) {
    assert.equal(entry.madeBy, 20);
    assert.equal(entry.method, 8);
    assert.equal(entry.time, 0);
    assert.equal(entry.date, ((2000 - 1980) << 9) | (1 << 5) | 1);
    assert.equal(entry.externalAttr, 0o600 * 0x10000);
  }
  const core = strFromU8(unzipSync(bytes)["docProps/core.xml"]);
  assert.equal(core.match(/2000-01-01T00:00:00Z/g)?.length, 2);
});

test("docx: Python python-docx 결과와 SHA-256이 같다", () => {
  const bytes = questionDocBytes(
    "PM",
    [
      { title: "첫 문항", skill: "스킬", type: "선다형", max: 5, answer: "2", explanation: "(정답 근거) a\nb\t& <c>" },
      { title: "둘째", skill: "s", max: 10, answer: " 1 ", explanation: "" },
    ],
    "프로젝트 관리",
    null,
  );
  assert.equal(sha256(bytes), "35e842b67da8cd6f5b05a7b028ebe0c917f144402b067c9167eb984792e0d2c6");
});

test("docx: 문자열이 아니거나 빠진 값은 Python처럼 오류, 쓸 수 없는 글자도 오류", () => {
  const base = { title: "t", skill: "s", type: "x", max: 1, answer: "a", explanation: "e" };
  assert.throws(() => questionDocBytes("PM", [{ ...base, skill: null }], null, "k"), TypeError);
  assert.throws(() => questionDocBytes("PM", [{ ...base, answer: undefined }], null, "k"), /KeyError: 'answer'/);
  assert.throws(() => questionDocBytes("PM", [{ ...base, explanation: "a\x0bb" }], null, "k"), /XML compatible/);
});
