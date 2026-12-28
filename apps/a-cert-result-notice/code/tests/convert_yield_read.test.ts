// 읽기 쪽 양보(yield) 시험: Job 판과 동기 판의 결과가 같은지, 미리 읽기(warm)와 캐시가 결과를 바꾸지 않는지, 양보 사이 구간이 짧은지 확인한다
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync, strToU8, unzipSync, zipSync } from "fflate";
import { BadZipError, MAX_TOTAL_UNCOMPRESSED_BYTES, ZipKeyError, ZipTooLargeError, openZip } from "../src/engine/convert/zipRead.ts";
import { decodeXmlBytes, decodeXmlBytesJob, parseXml, parseXmlBytes, parseXmlBytesJob, parseXmlJob } from "../src/engine/convert/xml.ts";
import { loadWorkbook, loadWorkbookJob, warmXlsx } from "../src/engine/convert/xlsxRead.ts";
import type { SheetSelect, XlsxWorksheet } from "../src/engine/convert/xlsxRead.ts";
import { readDocxParagraphs, readDocxTables, warmDocx } from "../src/engine/convert/docxRead.ts";
import { emptyStats, runAsync, runSync } from "../src/engine/convert/yielding.ts";
import type { Job } from "../src/engine/convert/yielding.ts";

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

// ───────────────────────── 공통 도구 ─────────────────────────

// 생성기를 끝까지 돌리며 양보 횟수를 센다
function drain<T>(job: Job<T>): { value: T; ticks: number } {
  let ticks = 0;
  for (;;) {
    const step = job.next();
    if (step.done) return { value: step.value, ticks };
    ticks += 1;
  }
}

// 오류까지 비교할 수 있게 결과를 {ok} 또는 {error}로 감싼다
function outcome<T>(fn: () => T): { ok: T } | { error: string } {
  try {
    return { ok: fn() };
  } catch (error) {
    return { error: `${(error as Error).constructor.name}|${(error as { kind?: string }).kind ?? ""}|${(error as Error).message}` };
  }
}

// 조각으로 나눈 일의 가장 긴 한 걸음(next 한 번)과 그 이름
async function longestStep(job: Job<unknown>): Promise<{ maxStepMs: number; maxStepAt: string; steps: number; totalMs: number }> {
  const stats = emptyStats();
  let steps = 0;
  const counting = (function* (): Job<void> {
    for (;;) {
      const step = job.next();
      steps += 1;
      if (step.done) return;
      yield step.value;
    }
  })();
  await runAsync(counting, { stats, sliceMs: 5, yield: async () => {} });
  return { maxStepMs: stats.maxStepMs, maxStepAt: stats.maxStepAt, steps, totalMs: stats.totalMs };
}

const fresh = (file: { name: string; bytes: Uint8Array }): { name: string; bytes: Uint8Array } => ({ name: file.name, bytes: file.bytes.slice() });

// ───────────────────────── 합성 입력 ─────────────────────────

interface SheetSpec {
  name: string;
  xml: string;
  state?: string;
}

function sheetXml(rows: string, dimension = "", after = ""): string {
  return `${HEAD}<worksheet xmlns="${MAIN}" xmlns:r="${RNS}">${dimension}<sheetData>${rows}</sheetData>${after}</worksheet>`;
}

function makeXlsx(sheets: SheetSpec[], options: { sst?: string; styles?: string } = {}): Uint8Array {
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
  files["xl/workbook.xml"] = strToU8(`${HEAD}<workbook xmlns="${MAIN}" xmlns:r="${RNS}"><sheets>${sheetTags}</sheets></workbook>`);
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

const cell = (ref: string, value: string | null, type?: string, style?: number): string =>
  `<c r="${ref}"${type ? ` t="${type}"` : ""}${style !== undefined ? ` s="${style}"` : ""}>${value === null ? "" : `<v>${value}</v>`}</c>`;
const row = (r: number, cells: string[]): string => `<row r="${r}">${cells.join("")}</row>`;
const para = (text: string): string => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const tc = (inner: string, props = ""): string => `<w:tc>${props ? `<w:tcPr>${props}</w:tcPr>` : ""}${inner}</w:tc>`;

const modes = [
  { readOnly: true, dataOnly: true },
  { readOnly: true, dataOnly: false },
  { readOnly: false, dataOnly: true },
  { readOnly: false, dataOnly: false },
];

const STYLES =
  '<numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/></numFmts>' +
  '<cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="18"/><xf numFmtId="164"/></cellXfs>';

// 병합 · 날짜 · 공유 문자열 · 숨김 시트가 섞인 작은 통합 문서
function smallWorkbook(): Uint8Array {
  const sst = Array.from({ length: 40 }, (_, i) => `<si><t>문자열 ${i}</t></si>`).join("");
  const rows1: string[] = [];
  for (let r = 1; r <= 60; r++) {
    rows1.push(row(r, [cell(`A${r}`, String(r % 40), "s"), cell(`B${r}`, String(r * 1.5)), cell(`C${r}`, String(44000 + r), undefined, 1), cell(`E${r}`, "1", "b")]));
  }
  const merges = '<mergeCells count="3"><mergeCell ref="A1:B2"/><mergeCell ref="C5:C9"/><mergeCell ref="A1:B2"/></mergeCells>';
  const links = '<hyperlinks><hyperlink ref="H70" display="x"/></hyperlinks>';
  const rows2 = row(1, [cell("A1", "3", "s"), cell("D1", "0.5", undefined, 2)]) + row(4, [cell("C4", "7")]);
  const rows3 = row(2, [cell("B2", "9", "s")]);
  return makeXlsx(
    [
      { name: "첫째", xml: sheetXml(rows1.join(""), '<dimension ref="A1:E60"/>', merges + links) },
      { name: "Second", xml: sheetXml(rows2) },
      { name: "Hidden", xml: sheetXml(rows3, "", ""), state: "hidden" },
    ],
    { sst, styles: STYLES },
  );
}

// 큰 통합 문서(시트 하나, 행 많음): 양보 간격과 조각 풀기 경로 확인용
function bigWorkbook(rows: number): Uint8Array {
  const uniq = 5000;
  const sst = Array.from({ length: uniq }, (_, i) => `<si><t>고유 문자열 ${i} lorem ipsum dolor sit amet</t></si>`).join("");
  const parts: string[] = [];
  for (let r = 1; r <= rows; r++) {
    const cells: string[] = [];
    for (let c = 0; c < 8; c++) {
      const col = String.fromCharCode(65 + c);
      cells.push(c % 2 === 0 ? cell(`${col}${r}`, String((r * 7 + c) % uniq), "s") : cell(`${col}${r}`, String(r * 3.25 + c), undefined, c % 4 === 1 ? 1 : 0));
    }
    parts.push(row(r, cells));
  }
  const merges = `<mergeCells count="3"><mergeCell ref="A1:C1"/><mergeCell ref="A2:B5"/><mergeCell ref="D1:H${Math.floor(rows / 2)}"/></mergeCells>`;
  return makeXlsx([{ name: "Big", xml: sheetXml(parts.join(""), `<dimension ref="A1:H${rows}"/>`, merges) }], { sst, styles: STYLES });
}

function bigDocx(tables: number, rowsPerTable: number): Uint8Array {
  let body = "";
  for (let t = 0; t < tables; t++) {
    let rows = "";
    for (let r = 0; r < rowsPerTable; r++) {
      let cells = "";
      for (let c = 0; c < 6; c++) {
        const merged = c === 2 ? '<w:gridSpan w:val="2"/>' : c === 0 && r % 5 === 1 ? '<w:vMerge w:val="continue"/>' : c === 0 && r % 5 === 0 ? '<w:vMerge w:val="restart"/>' : "";
        cells += tc(para(`표 ${t} 행 ${r} 칸 ${c}`) + para("둘째 문단"), merged);
      }
      rows += `<w:tr>${cells}</w:tr>`;
    }
    body += para(`제목 ${t}`) + `<w:tbl>${rows}</w:tbl>`;
  }
  return makeDocx(body);
}

// ───────────────────────── 스냅샷 ─────────────────────────

function snapshotSheet(sheet: XlsxWorksheet): unknown {
  return {
    title: sheet.title,
    state: sheet.sheetState,
    maxRow: sheet.maxRow,
    maxColumn: sheet.maxColumn,
    maxRowRaw: sheet.maxRowRaw,
    maxColumnRaw: sheet.maxColumnRaw,
    merged: sheet.mergedRanges.map((range) => ({ ...range })),
    rows: sheet.iterRows(),
  };
}

// 통합 문서 전체(시트 목록 · 모든 시트)의 관찰 가능한 값
function snapshotBook(file: { name: string; bytes: Uint8Array }, mode: { readOnly: boolean; dataOnly: boolean }): unknown {
  return outcome(() => {
    const book = loadWorkbook(file, mode);
    return { names: book.sheetnames, sheets: book.worksheets.map(snapshotSheet) };
  });
}

// 첫 시트만 (변환기의 rowsOf)
function snapshotFirst(file: { name: string; bytes: Uint8Array }, mode: { readOnly: boolean; dataOnly: boolean }): unknown {
  return outcome(() => {
    const book = loadWorkbook(file, mode);
    return book.worksheets.length === 0 ? null : book.worksheets[0].iterRows();
  });
}

const selects: SheetSelect[] = ["first", "all", "none", ["Second"], ["첫째", "Second"], ["없는 시트"]];

// ───────────────────────── zipRead ─────────────────────────

function semiRandomText(bytes: number): Uint8Array {
  const out = new Uint8Array(bytes);
  let state = 123456789;
  const alphabet = strToU8("abcdefghijklmnopqrstuvwxyz0123456789 <>/=\"\n가나다");
  for (let i = 0; i < bytes; i++) {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    // 압축이 되도록 가끔 반복을 섞는다
    out[i] = i > 64 && (state & 0xf0000) < 0x90000 ? out[i - 1 - ((state >>> 8) & 31)] : alphabet[(state >>> 16) % alphabet.length];
  }
  return out;
}

test("zip: 큰 항목 readJob 은 read 와 바이트가 같고 중간에 양보한다", () => {
  const big = semiRandomText(8 * 1024 * 1024);
  const bytes = zipSync({ "big.txt": big, "small.txt": strToU8("hello"), "dir/stored.bin": [new Uint8Array([1, 2, 3, 4]), { level: 0 }] });
  const zip = openZip(bytes);
  const expected = zip.read("big.txt");
  assert.equal(expected.length, big.length);
  assert.ok(Buffer.from(expected).equals(Buffer.from(big)));
  const { value, ticks } = drain(zip.readJob("big.txt"));
  assert.ok(Buffer.from(value).equals(Buffer.from(expected)));
  assert.ok(ticks >= 20, `양보 횟수 ${ticks}`);
  // 작은 항목은 양보 없이 같은 결과
  const small = drain(zip.readJob("small.txt"));
  assert.equal(small.ticks, 0);
  assert.deepEqual(small.value, strToU8("hello"));
  assert.deepEqual(drain(zip.readJob("dir/stored.bin")).value, new Uint8Array([1, 2, 3, 4]));
});

test("zip: 저장(stored)된 큰 항목 · 빈 항목 · 역슬래시 이름도 unzipSync 와 같다", () => {
  const big = semiRandomText(2 * 1024 * 1024);
  const bytes = zipSync({ "a/stored.bin": [big, { level: 0 }], "empty.txt": new Uint8Array(0), "x\\y.txt": strToU8("backslash") });
  const reference = unzipSync(bytes);
  const zip = openZip(bytes);
  assert.deepEqual(zip.namelist().sort(), ["a/stored.bin", "empty.txt", "x/y.txt"]);
  assert.ok(Buffer.from(zip.read("a/stored.bin")).equals(Buffer.from(reference["a/stored.bin"])));
  assert.ok(Buffer.from(drain(zip.readJob("a/stored.bin")).value).equals(Buffer.from(big)));
  assert.equal(zip.read("empty.txt").length, 0);
  assert.equal(drain(zip.readJob("empty.txt")).value.length, 0);
  assert.deepEqual(zip.read("x/y.txt"), reference["x\\y.txt"]);
  assert.ok(zip.has("x/y.txt"));
});

test("zip: 없는 이름은 read · readJob 모두 ZipKeyError, 깨진 파일은 BadZipError", () => {
  const zip = openZip(zipSync({ "a.txt": strToU8("a") }));
  assert.throws(() => zip.read("nope"), (error: unknown) => error instanceof ZipKeyError && error.message === "There is no item named 'nope' in the archive");
  assert.throws(() => drain(zip.readJob("nope")), (error: unknown) => error instanceof ZipKeyError && error.message === "There is no item named 'nope' in the archive");
  assert.throws(() => openZip(new Uint8Array([1, 2, 3, 4, 5])), BadZipError);
});

/** 같은 deflate 데이터를 이름만 바꿔 n번 담은 zip (CRC는 0: 여는 단계만 보므로 풀지 않는다). 압축 폭탄을 빨리 만든다 */
function repeatedDeflateZip(raw: Uint8Array, size: number, n: number): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (let i = 0; i < n; i++) {
    const name = enc.encode(`xl/worksheets/sheet${i + 1}.xml`);
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(8, 8, true);
    lv.setUint32(18, raw.length, true); lv.setUint32(22, size, true); lv.setUint16(26, name.length, true);
    local.set(name, 30);
    const head = new Uint8Array(46 + name.length);
    const cv = new DataView(head.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(10, 8, true);
    cv.setUint32(20, raw.length, true); cv.setUint32(24, size, true); cv.setUint16(28, name.length, true); cv.setUint32(42, offset, true);
    head.set(name, 46);
    parts.push(local, raw);
    central.push(head);
    offset += local.length + raw.length;
  }
  const centralSize = central.reduce((s, c) => s + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, n, true); ev.setUint16(10, n, true); ev.setUint32(12, centralSize, true); ev.setUint32(16, offset, true);
  const all = [...parts, ...central, end];
  const out = new Uint8Array(all.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of all) { out.set(p, at); at += p.length; }
  return out;
}

test("zip: 풀린 크기 합계가 200MB를 넘으면(압축 폭탄) 하나도 풀지 않고 읽을 수 있는 오류를 낸다 (검토 D S2)", () => {
  assert.equal(MAX_TOTAL_UNCOMPRESSED_BYTES, 200 * 1024 * 1024);
  // 0으로 채운 41MB는 수십 KB로 줄어든다. 5개면 풀린 합계 205MB, 4개면 164MB
  const size = 41 * 1024 * 1024;
  const raw = deflateSync(new Uint8Array(size), { level: 1 });
  const bomb = repeatedDeflateZip(raw, size, 5);
  assert.ok(bomb.length < 1024 * 1024, `압축된 크기 ${bomb.length}`);
  const started = Date.now();
  assert.throws(() => openZip(bomb), (error: unknown) => {
    assert.ok(error instanceof ZipTooLargeError && error instanceof BadZipError);
    assert.match(error.message, /압축을 풀면 205MB가 되어 상한 200MB를 넘습니다/);
    return true;
  });
  assert.ok(Date.now() - started < 1000, "풀지 않고 바로 멈춘다");
  // 상한 이하는 그대로 열리고, 적힌 크기대로 풀린다
  const fine = openZip(repeatedDeflateZip(raw, size, 4));
  assert.equal(fine.namelist().length, 4);
  assert.equal(fine.read("xl/worksheets/sheet1.xml").length, size);
  // 변환기의 Excel 열기에서도 같은 문장이 그대로 보인다
  assert.throws(() => loadWorkbook({ name: "bomb.xlsx", bytes: bomb }, { readOnly: true, dataOnly: true }), /상한 200MB를 넘습니다/);
});

test("zip: 중앙 디렉터리가 풀린 크기를 크게 적어 두어도 합계로 막는다", () => {
  const bytes = zipSync({ "a.txt": strToU8("a") });
  const patched = bytes.slice();
  const view = new DataView(patched.buffer);
  let central = -1;
  for (let i = patched.length - 22; i >= 0; i--) if (view.getUint32(i, true) === 0x02014b50) { central = i; break; }
  assert.ok(central >= 0);
  view.setUint32(central + 24, 300 * 1024 * 1024, true);
  assert.throws(() => openZip(patched), /압축을 풀면 300MB가 되어 상한 200MB를 넘습니다/);
});

test("zip: 압축 데이터가 잘린 큰 항목은 read 와 같은 오류를 낸다", () => {
  const bytes = zipSync({ "big.txt": semiRandomText(3 * 1024 * 1024) });
  // 항목 데이터 한가운데를 망가뜨린다
  const broken = bytes.slice();
  for (let i = 2000; i < 2400; i++) broken[i] ^= 0xa5;
  const viaRead = outcome(() => openZip(broken).read("big.txt").length);
  const viaJob = outcome(() => drain(openZip(broken).readJob("big.txt")).value.length);
  assert.deepEqual(viaJob, viaRead);
});

// ───────────────────────── xml ─────────────────────────

test("xml: parseXmlJob / parseXmlBytesJob 은 parseXml / parseXmlBytes 와 같은 트리를 만든다", () => {
  const items = Array.from({ length: 4000 }, (_, i) => `<i a="${i}" xmlns:q="urn:q" q:k="v&amp;${i}">텍스트 ${i} &lt;&gt;<j/>tail${i}</i>`).join("\r\n");
  const text = `<root xmlns="urn:x">${items}</root>`;
  const job = drain(parseXmlJob(text));
  assert.ok(job.ticks >= 4, `양보 횟수 ${job.ticks}`);
  assert.deepEqual(job.value, parseXml(text));
  assert.deepEqual(runSync(parseXmlJob("\ufeff<a>x</a>")), parseXml("\ufeff<a>x</a>"));
  const bytes = strToU8(text);
  assert.deepEqual(runSync(parseXmlBytesJob(bytes)), parseXmlBytes(bytes));
});

test("xml: 큰 입력의 줄바꿈 통일 · 금지 문자 검사 · 디코딩이 조각 경계에서도 한 번에 한 것과 같다", () => {
  // \r\n 이 256 KiB 조각 경계(262144)에 걸리게 맞춘다
  const lead = "<a>" + "x".repeat(262144 - 3 - 1);
  const crlf = `${lead}\r\n<b>y</b>\r<c/>\r\n</a>`;
  assert.equal(crlf.charCodeAt(262143), 0x0d);
  assert.equal(crlf.charCodeAt(262144), 0x0a);
  const big = `<a>${"가나다 abc\r\n".repeat(150000)}</a>`;
  for (const text of [crlf, big]) assert.deepEqual(runSync(parseXmlJob(text)), parseXml(text));

  // 금지 문자는 뒤쪽 조각에 있어도 같은 오류
  const bad = `<a>${"z".repeat(900000)}\u0001</a>`;
  assert.deepEqual(outcome(() => runSync(parseXmlJob(bad))), outcome(() => parseXml(bad)));

  // 멀티바이트 글자가 디코드 조각(512 KiB) 경계에 걸리는 UTF-8, BOM이 있는 UTF-16
  const utf8 = strToU8(`<a>${"가".repeat(600000)}</a>`);
  assert.equal(runSync(decodeXmlBytesJob(utf8)), decodeXmlBytes(utf8));
  const utf16 = new Uint8Array(2 + 2 * 700000);
  utf16.set([0xff, 0xfe]);
  const body = `<a>${"나".repeat(699993)}</a>`;
  assert.equal(body.length, 700000);
  for (let i = 0; i < body.length; i++) {
    utf16[2 + 2 * i] = body.charCodeAt(i) & 0xff;
    utf16[3 + 2 * i] = body.charCodeAt(i) >> 8;
  }
  assert.equal(runSync(decodeXmlBytesJob(utf16)), decodeXmlBytes(utf16));
  assert.deepEqual(runSync(parseXmlBytesJob(utf16)), parseXmlBytes(utf16));
  const withBom = new Uint8Array([0xef, 0xbb, 0xbf, ...strToU8(`<a>${"다".repeat(800000)}</a>`)]);
  assert.equal(runSync(decodeXmlBytesJob(withBom)), decodeXmlBytes(withBom));
});

// ───────────────────────── xlsx: 동기 결과와 미리 읽기 후 결과 ─────────────────────────

test("xlsx: 미리 읽기(warm) 후 동기 로드는 처음부터 동기로 읽은 것과 모든 모드에서 같다", () => {
  const bytes = smallWorkbook();
  const reference = modes.map((mode) => ({ all: snapshotBook({ name: "a.xlsx", bytes: bytes.slice() }, mode), first: snapshotFirst({ name: "a.xlsx", bytes: bytes.slice() }, mode) }));
  for (const sheets of selects) {
    modes.forEach((mode, index) => {
      const file = { name: "a.xlsx", bytes: bytes.slice() };
      const { ticks } = drain(warmXlsx(file, mode, sheets));
      void ticks;
      assert.deepEqual(snapshotBook(file, mode), reference[index].all, `${JSON.stringify(sheets)} ${JSON.stringify(mode)}`);
      assert.deepEqual(snapshotFirst(file, mode), reference[index].first);
      // 같은 바이트를 한 번 더 읽어도(캐시를 타도) 같다
      assert.deepEqual(snapshotBook(file, mode), reference[index].all);
    });
  }
});

test("xlsx: loadWorkbookJob 은 loadWorkbook 과 같고, 같은 바이트의 되풀이 로드가 서로 영향을 주지 않는다", () => {
  const bytes = smallWorkbook();
  for (const mode of modes) {
    const viaSync = snapshotBook({ name: "a.xlsx", bytes: bytes.slice() }, mode);
    const file = { name: "a.xlsx", bytes: bytes.slice() };
    const viaJob = outcome(() => {
      const book = runSync(loadWorkbookJob(file, mode));
      return { names: book.sheetnames, sheets: book.worksheets.map(snapshotSheet) };
    });
    assert.deepEqual(viaJob, viaSync);
  }
});

test("xlsx: warm 뒤의 동기 로드는 원본 바이트를 다시 읽지 않는다(캐시에서 만든다)", () => {
  const bytes = smallWorkbook();
  for (const mode of modes) {
    const reference = snapshotBook({ name: "a.xlsx", bytes: bytes.slice() }, mode);
    const file = { name: "a.xlsx", bytes: bytes.slice() };
    drain(warmXlsx(file, mode, "all"));
    // 캐시는 바이트가 바뀌지 않는다는 약속 위에 있다. 시험에서만 일부러 지워 캐시가 쓰였는지 본다
    file.bytes.fill(0);
    assert.deepEqual(snapshotBook(file, mode), reference);
  }
});

test("xlsx: 캐시된 로드 사이에 변경이 새지 않는다(전체 모드 · 읽기 전용)", () => {
  const bytes = smallWorkbook();
  const reference = modes.map((mode) => snapshotBook({ name: "a.xlsx", bytes: bytes.slice() }, mode));
  const file = { name: "a.xlsx", bytes: bytes.slice() };
  for (const mode of modes) drain(warmXlsx(file, mode, "all"));

  for (const [index, mode] of modes.entries()) {
    const first = loadWorkbook(file, mode);
    for (const sheet of first.worksheets) {
      sheet.cellValue(900, 50); // 전체 모드에서는 max_row/max_column을 늘린다
      sheet.mergedRanges.push({ minRow: 1, minCol: 1, maxRow: 9, maxCol: 9 });
      sheet.mergedRanges.length = 0;
      for (const rowValues of sheet.iterRows()) rowValues.fill("변조");
      sheet.title = "바뀐 이름";
    }
    assert.deepEqual(snapshotBook(file, mode), reference[index], JSON.stringify(mode));
  }
  // 전체 모드로 늘어난 크기가 읽기 전용으로 번지지 않는다
  const full = loadWorkbook(file, { readOnly: false, dataOnly: true }).worksheets[0];
  assert.equal(full.maxRow, 70);
  full.cellValue(500, 3);
  assert.equal(loadWorkbook(file, { readOnly: false, dataOnly: true }).worksheets[0].maxRow, 70);
});

test("xlsx: 실패는 캐시되지 않고 warm 은 던지지 않는다", () => {
  const good = smallWorkbook();
  const notZip = { name: "a.xlsx", bytes: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]) };
  const wrongSuffix = { name: "a.xls", bytes: good.slice() };
  const brokenSheet = makeXlsx([{ name: "S", xml: `${HEAD}<worksheet xmlns="${MAIN}"><sheetData><row r="1"><c r="A1"><v>1</v></row></sheetData></worksheet>` }]);
  const missingStyleRel = makeXlsx([{ name: "S", xml: sheetXml(row(1, [cell("A1", "1")])) }]);
  const cases: Array<[string, { name: string; bytes: Uint8Array }]> = [
    ["zip 아님", notZip],
    ["지원하지 않는 확장자", wrongSuffix],
    ["깨진 시트 XML", { name: "b.xlsx", bytes: brokenSheet }],
    ["작은 정상 파일(스타일 없음)", { name: "c.xlsx", bytes: missingStyleRel }],
  ];
  for (const [label, file] of cases) {
    for (const mode of modes) {
      const cold = outcome(() => loadWorkbook(fresh(file), mode).worksheets.map((sheet) => sheet.iterRows()));
      const target = fresh(file);
      for (const sheets of ["first", "all"] as SheetSelect[]) {
        assert.doesNotThrow(() => drain(warmXlsx(target, mode, sheets)), label);
        // 실패했다면 몇 번을 불러도 같은 오류가 되풀이된다
        for (let attempt = 0; attempt < 2; attempt++) {
          assert.deepEqual(outcome(() => loadWorkbook(target, mode).worksheets.map((sheet) => sheet.iterRows())), cold, `${label} ${JSON.stringify(mode)}`);
        }
      }
    }
  }
});

// ───────────────────────── docx ─────────────────────────

test("docx: warm 후 결과는 처음부터 읽은 것과 같고, 반환값을 바꿔도 다음 읽기에 새지 않는다", () => {
  const body =
    para("앞 문단") +
    `<w:tbl><w:tr>${tc(para("A") + para("B"))}${tc(para("x"), '<w:gridSpan w:val="2"/>')}</w:tr><w:tr>${tc(para("c"), '<w:vMerge w:val="restart"/>')}${tc(para("d"))}${tc(para("e"))}</w:tr>` +
    `<w:tr>${tc(para("f"), '<w:vMerge w:val="continue"/>')}${tc("<w:p/>")}${tc(para("g"))}</w:tr></w:tbl>` +
    para("뒤 문단");
  const bytes = makeDocx(body);
  const refTables = readDocxTables(bytes.slice());
  const refParagraphs = readDocxParagraphs(bytes.slice());

  const file = bytes.slice();
  drain(warmDocx(file));
  assert.deepEqual(readDocxTables(file), refTables);
  assert.deepEqual(readDocxParagraphs(file), refParagraphs);

  // 돌려받은 값을 마음대로 바꿔도 캐시가 오염되지 않는다
  const tables = readDocxTables(file);
  tables[0].rows[0].cellTexts.push("변조");
  tables[0].rows.pop();
  tables.pop();
  const paragraphs = readDocxParagraphs(file);
  paragraphs.push("변조");
  paragraphs[0] = "변조";
  assert.deepEqual(readDocxTables(file), refTables);
  assert.deepEqual(readDocxParagraphs(file), refParagraphs);

  // 캐시에서 만든 값은 원본 바이트를 다시 읽지 않는다
  file.fill(0);
  assert.deepEqual(readDocxTables(file), refTables);
  assert.deepEqual(readDocxParagraphs(file), refParagraphs);
});

test("docx: 실패는 캐시되지 않고 warm 은 던지지 않는다", () => {
  const cases: Array<[string, Uint8Array]> = [
    ["zip 아님", new Uint8Array([9, 9, 9, 9])],
    ["본문 없음", zipSync({ "[Content_Types].xml": strToU8("<x/>") })],
    ["깨진 XML", zipSync({ "word/document.xml": strToU8("<w:document><w:body>") })],
  ];
  for (const [label, bytes] of cases) {
    const coldTables = outcome(() => readDocxTables(bytes.slice()));
    const coldParagraphs = outcome(() => readDocxParagraphs(bytes.slice()));
    const target = bytes.slice();
    assert.doesNotThrow(() => drain(warmDocx(target)), label);
    for (let attempt = 0; attempt < 2; attempt++) {
      assert.deepEqual(outcome(() => readDocxTables(target)), coldTables, label);
      assert.deepEqual(outcome(() => readDocxParagraphs(target)), coldParagraphs, label);
    }
  }
});

// ───────────────────────── 합성 규모 시험 · 양보 간격 ─────────────────────────

test("큰 합성 xlsx: warm 결과가 같고 양보 사이 구간이 짧다", async () => {
  const bytes = bigWorkbook(30000);
  const mode = { readOnly: true, dataOnly: true };
  const fullMode = { readOnly: false, dataOnly: true };
  const referenceReadOnly = snapshotFirst({ name: "big.xlsx", bytes: bytes.slice() }, mode);

  const file = { name: "big.xlsx", bytes: bytes.slice() };
  const stat = await longestStep(warmXlsx(file, mode, "first"));
  console.log(`  [큰 xlsx ${(bytes.length / 1e6).toFixed(1)} MB zip, 30000행] warm(readOnly) 걸음 ${stat.steps}개 · 합계 ${stat.totalMs.toFixed(0)} ms · 가장 긴 한 걸음 ${stat.maxStepMs.toFixed(1)} ms @${stat.maxStepAt}`);
  assert.ok(stat.steps > 100, `걸음 수 ${stat.steps}`);
  assert.ok(stat.maxStepMs < 250, `가장 긴 걸음 ${stat.maxStepMs} ms`);
  assert.deepEqual(snapshotFirst(file, mode), referenceReadOnly);

  const fullFile = { name: "big.xlsx", bytes: bytes.slice() };
  const referenceFull = snapshotBook({ name: "big.xlsx", bytes: bytes.slice() }, fullMode);
  const fullStat = await longestStep(warmXlsx(fullFile, fullMode, "all"));
  console.log(`  [큰 xlsx] warm(전체 모드) 걸음 ${fullStat.steps}개 · 합계 ${fullStat.totalMs.toFixed(0)} ms · 가장 긴 한 걸음 ${fullStat.maxStepMs.toFixed(1)} ms @${fullStat.maxStepAt}`);
  assert.ok(fullStat.maxStepMs < 250, `가장 긴 걸음 ${fullStat.maxStepMs} ms`);
  assert.deepEqual(snapshotBook(fullFile, fullMode), referenceFull);

  // 양보할 수 있는 형태(loadWorkbookJob)로 전체 모드 시트를 만드는 구간도 짧다
  const buildFile = { name: "big.xlsx", bytes: bytes.slice() };
  const buildStat = await longestStep(
    (function* (): Job<void> {
      yield* loadWorkbookJob(buildFile, fullMode);
    })(),
  );
  console.log(`  [큰 xlsx] loadWorkbookJob(전체 모드, 캐시 없음) 걸음 ${buildStat.steps}개 · 가장 긴 한 걸음 ${buildStat.maxStepMs.toFixed(1)} ms @${buildStat.maxStepAt}`);
  assert.ok(buildStat.maxStepMs < 250, `가장 긴 걸음 ${buildStat.maxStepMs} ms`);
});

test("큰 합성 docx: warm 결과가 같고 양보 사이 구간이 짧다", async () => {
  const bytes = bigDocx(20, 150);
  const refTables = readDocxTables(bytes.slice());
  const refParagraphs = readDocxParagraphs(bytes.slice());
  const file = bytes.slice();
  const stat = await longestStep(warmDocx(file));
  console.log(`  [큰 docx ${(bytes.length / 1e3).toFixed(0)} KB zip] warm 걸음 ${stat.steps}개 · 합계 ${stat.totalMs.toFixed(0)} ms · 가장 긴 한 걸음 ${stat.maxStepMs.toFixed(1)} ms @${stat.maxStepAt}`);
  assert.ok(stat.steps > 5, `걸음 수 ${stat.steps}`);
  assert.ok(stat.maxStepMs < 250, `가장 긴 걸음 ${stat.maxStepMs} ms`);
  assert.deepEqual(readDocxTables(file), refTables);
  assert.deepEqual(readDocxParagraphs(file), refParagraphs);
});

// ───────────────────────── 합성 실데이터(n500) ─────────────────────────

const rawDir = join(tmpdir(), "e2e_scale", "synth", "raw-ok", "n500", "raw");
const haveRaw = existsSync(rawDir);

test("n500 합성 원본: warm 후 동기 결과가 같고 양보 사이 구간이 짧다", { skip: haveRaw ? false : "합성 원본 폴더가 없다" }, async () => {
  const files = readdirSync(rawDir)
    .filter((name) => name.endsWith(".xlsx") || name.endsWith(".docx"))
    .map((name) => ({ name, bytes: new Uint8Array(readFileSync(join(rawDir, name))) }));
  assert.ok(files.length > 0);
  const lines: string[] = [];
  for (const file of files) {
    const label = file.name.replace(/[^\x20-\x7e]/g, "?").slice(0, 36);
    if (file.name.endsWith(".docx")) {
      const refTables = readDocxTables(file.bytes.slice());
      const refParagraphs = readDocxParagraphs(file.bytes.slice());
      const target = file.bytes.slice();
      const stat = await longestStep(warmDocx(target));
      assert.deepEqual(readDocxTables(target), refTables);
      assert.deepEqual(readDocxParagraphs(target), refParagraphs);
      assert.ok(stat.maxStepMs < 250, `${label}: ${stat.maxStepMs} ms`);
      lines.push(`  ${label.padEnd(38)} warmDocx      걸음 ${String(stat.steps).padStart(4)} · 합계 ${stat.totalMs.toFixed(0).padStart(5)} ms · 최장 ${stat.maxStepMs.toFixed(1).padStart(5)} ms @${stat.maxStepAt}`);
      continue;
    }
    for (const mode of modes) {
      const reference = { all: snapshotBook(fresh(file), mode), first: snapshotFirst(fresh(file), mode) };
      for (const sheets of ["first", "all"] as SheetSelect[]) {
        const target = fresh(file);
        const stat = await longestStep(warmXlsx(target, mode, sheets));
        assert.deepEqual(snapshotFirst(target, mode), reference.first, `${label} ${JSON.stringify(mode)} ${String(sheets)}`);
        assert.deepEqual(snapshotBook(target, mode), reference.all, `${label} ${JSON.stringify(mode)} ${String(sheets)}`);
        assert.ok(stat.maxStepMs < 250, `${label}: ${stat.maxStepMs} ms`);
        if (mode.dataOnly) {
          const tag = `warmXlsx ${mode.readOnly ? "ro  " : "full"} ${String(sheets).padEnd(5)}`;
          lines.push(`  ${label.padEnd(38)} ${tag} 걸음 ${String(stat.steps).padStart(4)} · 합계 ${stat.totalMs.toFixed(0).padStart(5)} ms · 최장 ${stat.maxStepMs.toFixed(1).padStart(5)} ms @${stat.maxStepAt}`);
        }
      }
    }
  }
  console.log(lines.join("\n"));
});
