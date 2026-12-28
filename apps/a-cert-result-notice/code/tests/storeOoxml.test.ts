// Office 파일(xlsx · docx)은 CDX의 SharePoint 라이브러리가 올리는 순간 다시 쓰고 약 8KB를 덧붙인다(크기도 올릴 때마다 조금씩 다르다).
// 저장 모듈은 이 형식만 「보낸 zip의 내용 항목이 저장본에 그대로 있고 저장본이 온전한 zip」으로 확인하고, 그 밖의 파일은 바이트 · sha256 동일로 엄격하게 확인한다.
// 메모리 모의의 rewriteOnCreate로 라이브러리의 다시 쓰기를 흉내 낸다(덧붙임 · 보존 · 내용 훼손 · 항목 누락 · 깨진 zip).
import { test } from "node:test";
import assert from "node:assert/strict";
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from "fflate";
import { createMemoryStore } from "../src/engine/store/memory.ts";
import { StoreError } from "../src/engine/store/types.ts";
import { checkStoredOoxml, compareOoxml, crc32, isOoxmlName, isPlumbingEntry, readZip } from "../src/engine/store/ooxml.ts";
import { sha256Hex } from "../src/engine/store/util.ts";
import { createUploadScreen, type UploadSource } from "../src/domain/uploadScreen.ts";
import { ENCRYPTED_OFFICE_MESSAGE, OLE_OFFICE_MESSAGE, OLE_SIGNATURE } from "../src/domain/encryptedOffice.ts";
import { lockedOfficeProblem, uploadFiles } from "../src/pipeline/intakeUpload.ts";

const FIXED = new Date(2026, 10, 4, 9, 0, 0);
const LATER = new Date(2026, 10, 4, 9, 30, 12);

/** 압축되지 않는 의사 난수(8KB 덧붙음이 크기에 그대로 나타나게 하고, 가운데 바이트가 내용 항목에 놓이게 한다) */
function noise(length: number, seed: number): Uint8Array {
  const out = new Uint8Array(length);
  let state = seed >>> 0;
  for (let i = 0; i < length; i++) { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; out[i] = state >>> 24; }
  return out;
}

const CONTENT_TYPES = '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>';
const WORKBOOK_RELS = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';

function makeXlsx(label: string, seed = 1): Uint8Array {
  const files: Zippable = {
    "[Content_Types].xml": [strToU8(CONTENT_TYPES), { level: 6, mtime: FIXED }],
    "_rels/.rels": [strToU8(WORKBOOK_RELS), { level: 6, mtime: FIXED }],
    "docProps/core.xml": [strToU8(`<core>${label}</core>`), { level: 6, mtime: FIXED }],
    "xl/workbook.xml": [strToU8(`<workbook name="${label}"/>`), { level: 6, mtime: FIXED }],
    "xl/_rels/workbook.xml.rels": [strToU8(WORKBOOK_RELS), { level: 6, mtime: FIXED }],
    "xl/sharedStrings.xml": [strToU8(`<sst>${label.repeat(40)}</sst>`), { level: 6, mtime: FIXED }],
    "xl/worksheets/sheet1.xml": [noise(5200, seed), { level: 0, mtime: FIXED }],
  };
  return zipSync(files);
}

function makeDocx(label: string): Uint8Array {
  return zipSync({
    "[Content_Types].xml": [strToU8(CONTENT_TYPES), { level: 6, mtime: FIXED }],
    "_rels/.rels": [strToU8(WORKBOOK_RELS), { level: 6, mtime: FIXED }],
    "word/document.xml": [strToU8(`<w:document>${label.repeat(80)}</w:document>`), { level: 6, mtime: FIXED }],
    "word/_rels/document.xml.rels": [strToU8(WORKBOOK_RELS), { level: 6, mtime: FIXED }],
  });
}

/** 라이브러리가 하는 것으로 보이는 일: 형식 목록 · 관계 · 문서 속성을 고치고 customXml 항목 약 8KB를 덧붙이며 zip을 다시 쓴다(시각도 바뀐다) */
function libraryRewrite(name: string, bytes: Uint8Array): Uint8Array {
  if (!isOoxmlName(name.replace(/\.tmp-[0-9a-z]+$/i, "")) || !readZip(bytes).ok) return bytes;
  const files = unzipSync(bytes);
  const out: Zippable = {};
  for (const [entry, data] of Object.entries(files)) out[entry] = [data, { level: 6, mtime: LATER }];
  out["[Content_Types].xml"] = [strToU8(strFromU8(files["[Content_Types].xml"]).replace("</Types>", '<Override PartName="/customXml/itemProps1.xml" ContentType="application/vnd.openxmlformats-officedocument.customXmlProperties+xml"/></Types>')), { level: 6, mtime: LATER }];
  const relsName = Object.keys(files).find(entry => /_rels\/(workbook|document)\.xml\.rels$/.test(entry))!;
  out[relsName] = [strToU8(strFromU8(files[relsName]).replace("</Relationships>", '<Relationship Id="rId99" Type="customXml" Target="../customXml/item1.xml"/></Relationships>')), { level: 6, mtime: LATER }];
  out["docProps/custom.xml"] = [strToU8('<Properties><property name="ContentTypeId">0x0101</property></Properties>'), { level: 6, mtime: LATER }];
  out["customXml/item1.xml"] = [noise(8100, 99), { level: 0, mtime: LATER }];
  out["customXml/itemProps1.xml"] = [strToU8('<ds:datastoreItem xmlns:ds="x" ds:itemID="{00000000-0000-0000-0000-000000000000}"/>'), { level: 6, mtime: LATER }];
  out["customXml/_rels/item1.xml.rels"] = [strToU8(WORKBOOK_RELS), { level: 6, mtime: LATER }];
  return zipSync(out);
}

/** 앞의 규칙에 더해 바이트를 건드리는 변형 */
function rewriteWith(mutate: (files: Record<string, Uint8Array>) => Record<string, Uint8Array>) {
  return (name: string, bytes: Uint8Array): Uint8Array => {
    if (!isOoxmlName(name.replace(/\.tmp-[0-9a-z]+$/i, "")) || !readZip(bytes).ok) return bytes;
    const files = mutate(unzipSync(bytes));
    const out: Zippable = {};
    for (const [entry, data] of Object.entries(files)) out[entry] = [data, { level: 6, mtime: LATER }];
    return zipSync(out);
  };
}

const sha = (bytes: Uint8Array) => sha256Hex(bytes);
const FOLDER = "원천/2026-1/PM";
const concat = (bytes: Uint8Array, extra = 8) => { const out = new Uint8Array(bytes.byteLength + extra); out.set(bytes); out.fill(7, bytes.byteLength); return out; };

// ───────── 단위: zip 읽기 · 비교 ─────────

test("crc32: 표준 시험 값(123456789 → cbf43926)과 같다", () => {
  assert.equal(crc32(strToU8("123456789")), 0xcbf43926);
});

test("isOoxmlName: Office 형식만 느슨하게 보고 json · bin · pdf · 임시 이름은 엄격하게 둔다", () => {
  for (const name of ["a.xlsx", "A.XLSX", "b.docx", "c.pptx", "d.xlsm"]) assert.equal(isOoxmlName(name), true, name);
  for (const name of ["a.json", "a.bin", "a.pdf", "a.xlsx.bin", "a.xlsx.tmp-abc123", "a.csv", "xlsx"]) assert.equal(isOoxmlName(name), false, name);
});

test("readZip: 온전한 zip은 모든 항목을 풀고, 잘리거나 CRC가 깨지거나 zip이 아니면 이유를 돌려준다", () => {
  const good = makeXlsx("가");
  const read = readZip(good);
  assert.ok(read.ok);
  assert.equal(read.entries.size, 7);
  assert.equal(strFromU8(read.entries.get("docProps/core.xml")!.data), "<core>가</core>");

  assert.equal(readZip(good.slice(0, good.byteLength - 30)).ok, false, "끝이 잘림");
  assert.equal(readZip(strToU8("zip이 아닌 글자들입니다")).ok, false);
  assert.equal(readZip(new Uint8Array(0)).ok, false);
  const flipped = good.slice();
  flipped[Math.floor(flipped.byteLength / 2)] ^= 1;
  const broken = readZip(flipped);
  assert.equal(broken.ok, false);
  assert.match(broken.ok ? "" : broken.reason, /CRC32|압축을 풀 수 없음|크기/);
});

test("compareOoxml: 덧붙은 항목 · 바뀐 관계/속성 항목은 허용하고, 내용 항목이 바뀌거나 빠지면 그 이름을 알린다", () => {
  const sent = makeXlsx("가");
  const sentEntries = (readZip(sent) as { ok: true; entries: Map<string, never> }).entries;
  const grown = checkStoredOoxml(sentEntries, libraryRewrite("a.xlsx", sent));
  assert.ok(grown.ok, grown.reason);
  assert.ok(grown.added.includes("customXml/item1.xml"));
  assert.ok(grown.changed.includes("[Content_Types].xml"));
  assert.ok(grown.changed.includes("xl/_rels/workbook.xml.rels"));
  assert.ok(!grown.changed.includes("xl/worksheets/sheet1.xml"));

  const changedSheet = checkStoredOoxml(sentEntries, rewriteWith(files => ({ ...files, "xl/worksheets/sheet1.xml": noise(5200, 2) }))("a.xlsx", sent));
  assert.equal(changedSheet.ok, false);
  assert.match(changedSheet.reason, /내용이 달라진 항목 1개\(xl\/worksheets\/sheet1\.xml\)/);

  const dropped = checkStoredOoxml(sentEntries, rewriteWith(files => { const { "xl/sharedStrings.xml": _drop, ...rest } = files; return rest; })("a.xlsx", sent));
  assert.equal(dropped.ok, false);
  assert.match(dropped.reason, /저장본에 없는 항목 1개\(xl\/sharedStrings\.xml\)/);

  const notZip = checkStoredOoxml(sentEntries, strToU8("깨진 저장본"));
  assert.equal(notZip.ok, false);
  assert.match(notZip.reason, /온전한 zip이 아님/);

  assert.equal(isPlumbingEntry("[Content_Types].xml"), true);
  assert.equal(isPlumbingEntry("xl/_rels/workbook.xml.rels"), true);
  assert.equal(isPlumbingEntry("docProps/app.xml"), true);
  assert.equal(isPlumbingEntry("xl/worksheets/sheet1.xml"), false);
  assert.equal(isPlumbingEntry("xl/workbook.xml"), false);
  assert.ok(compareOoxml(sentEntries, sentEntries).ok);
});

// ───────── J88: 실제 Contoso 문항지 Word(customXml · 민감도 레이블이 든 것) ─────────

const LABEL_EMPTY = '<?xml version="1.0" encoding="utf-8" standalone="yes"?><clbl:labelList xmlns:clbl="http://schemas.microsoft.com/office/2020/mipLabelMetadata" />';
const LABEL_APPLIED = '<?xml version="1.0" encoding="utf-8" standalone="yes"?><clbl:labelList xmlns:clbl="http://schemas.microsoft.com/office/2020/mipLabelMetadata"><clbl:label id="{00000000-0000-0000-0000-0000000000aa}" enabled="1" method="Standard" siteId="{00000000-0000-0000-0000-0000000000bb}" contentBits="0" removed="0" /></clbl:labelList>';
const GDOCS_PROPS = '<?xml version="1.0" encoding="UTF-8" standalone="no"?><ds:datastoreItem ds:itemID="{11111111-1234-1234-1234-123412341234}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"><ds:schemaRefs><ds:schemaRef ds:uri="http://customooxmlschemas.google.com/"/></ds:schemaRefs></ds:datastoreItem>';
const MSIP_CUSTOM = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties"><property pid="2" name="MSIP_Label_00000000-0000-0000-0000-0000000000aa_Enabled"><vt:lpwstr>true</vt:lpwstr></property></Properties>';

/** 실제 Contoso 문항지 Word(`CONTOSO_BA_Set01_V3.0`)와 같은 모양: 본문 · 스타일 · 그림에 더해 Google Docs customXml · 다른 테넌트 레이블 속성 · 빈 LabelInfo가 들어 있다 */
function makeCjWord(label: string): Uint8Array {
  const at = { level: 6 as const, mtime: FIXED };
  return zipSync({
    "[Content_Types].xml": [strToU8(CONTENT_TYPES), at],
    "_rels/.rels": [strToU8(WORKBOOK_RELS), at],
    "word/_rels/document.xml.rels": [strToU8(WORKBOOK_RELS), at],
    "word/document.xml": [strToU8(`<w:document>${label.repeat(200)}</w:document>`), at],
    "word/styles.xml": [strToU8("<w:styles/>"), at],
    "word/media/image1.png": [noise(3000, 41), { level: 0, mtime: FIXED }],
    "customXml/itemProps1.xml": [strToU8(GDOCS_PROPS), at],
    "customXml/_rels/item1.xml.rels": [strToU8(WORKBOOK_RELS), at],
    "customXml/item1.xml": [strToU8('<go:gDocsCustomXmlDataStorage xmlns:go="http://customooxmlschemas.google.com/"/>'), at],
    "docProps/app.xml": [strToU8("<Properties/>"), at],
    "docProps/custom.xml": [strToU8(MSIP_CUSTOM), at],
    "docProps/core.xml": [strToU8(`<core>${label}</core>`), at],
    "docMetadata/LabelInfo.xml": [strToU8(LABEL_EMPTY), at],
  });
}

/**
 * Contoso SharePoint가 Office 파일을 저장하며 하는 일. [확인] Contoso 원천에 저장된 Word · xlsx를 정확한 바이트로 받아 원본과 견준 결과(2026-11-10):
 * 바꾼 항목의 옛 자리를 `[trash]/000N.dat`로 남기고, 형식 목록 · 관계 · docProps를 고쳐 쓰며, 라이브러리 속성용 customXml 3쌍(약 8KB)과 docProps/custom.xml을 넣는다.
 * [추정] 원본에 customXml · 레이블이 이미 있으면 그것도 고쳐 쓴다(여기서는 customXml/item1 · itemProps1 · LabelInfo를 바꾼다). mutate로 본문 훼손 등을 더한다.
 */
function contosoLibraryRewrite(mutate: (files: Record<string, Uint8Array>) => Record<string, Uint8Array> = files => files) {
  return (name: string, bytes: Uint8Array): Uint8Array => {
    if (!isOoxmlName(name.replace(/\.tmp-[0-9a-z]+$/i, "")) || !readZip(bytes).ok) return bytes;
    const files = mutate(unzipSync(bytes));
    const trash = new Uint8Array(227); trash.fill(0xff, 0, 4);
    const out: Zippable = { "[trash]/0000.dat": [trash, { level: 0, mtime: LATER }], "[trash]/0001.dat": [trash.slice(0, 157), { level: 0, mtime: LATER }] };
    for (const [entry, data] of Object.entries(files)) out[entry] = [data, { level: 6, mtime: LATER }];
    out["[Content_Types].xml"] = [strToU8(strFromU8(files["[Content_Types].xml"]).replace("</Types>", '<Override PartName="/customXml/itemProps2.xml" ContentType="application/vnd.openxmlformats-officedocument.customXmlProperties+xml"/></Types>')), { level: 6, mtime: LATER }];
    out["_rels/.rels"] = [strToU8(strFromU8(files["_rels/.rels"]).replace("</Relationships>", '<Relationship Id="rId9" Type="custom-properties" Target="docProps/custom.xml"/></Relationships>')), { level: 6, mtime: LATER }];
    out["docProps/custom.xml"] = [strToU8('<Properties><property name="ContentTypeId">0x0101</property></Properties>'), { level: 6, mtime: LATER }];
    if (files["customXml/item1.xml"]) {
      out["customXml/item1.xml"] = [strToU8(`${strFromU8(files["customXml/item1.xml"])}<!-- 고쳐 씀 -->`), { level: 6, mtime: LATER }];
      out["customXml/itemProps1.xml"] = [strToU8(GDOCS_PROPS.replace("11111111", "22222222")), { level: 6, mtime: LATER }];
    }
    if (files["docMetadata/LabelInfo.xml"]) out["docMetadata/LabelInfo.xml"] = [strToU8(LABEL_APPLIED), { level: 6, mtime: LATER }];
    for (const index of [2, 3, 4]) {
      out[`customXml/item${index}.xml`] = [noise(index === 2 ? 7800 : 300, 90 + index), { level: 0, mtime: LATER }];
      out[`customXml/itemProps${index}.xml`] = [strToU8(`<ds:datastoreItem ds:itemID="{${index}}"/>`), { level: 6, mtime: LATER }];
      out[`customXml/_rels/item${index}.xml.rels`] = [strToU8(WORKBOOK_RELS), { level: 6, mtime: LATER }];
    }
    return zipSync(out);
  };
}

test("J88 isPlumbingEntry: customXml · docMetadata(민감도 레이블)도 바뀌어도 되는 항목이고, 문장 · 스타일 · 그림 · 머리글은 아니다", () => {
  for (const name of ["customXml/item1.xml", "customXml/itemProps1.xml", "customXml/_rels/item1.xml.rels", "docMetadata/LabelInfo.xml", "docProps/custom.xml"]) {
    assert.equal(isPlumbingEntry(name), true, name);
  }
  for (const name of ["word/document.xml", "word/styles.xml", "word/media/image1.png", "word/header1.xml", "word/numbering.xml", "word/fonts/font1.odttf", "xl/worksheets/sheet1.xml", "word/customXml/item1.xml", "word/docMetadata/LabelInfo.xml"]) {
    assert.equal(isPlumbingEntry(name), false, name);
  }
});

test("J88 compareOoxml: Contoso 라이브러리가 customXml · LabelInfo를 고쳐 쓰고 [trash] 항목을 남겨도 본문이 그대로면 통과한다", () => {
  const sent = makeCjWord("문항");
  const sentEntries = (readZip(sent) as { ok: true; entries: Map<string, never> }).entries;
  const check = checkStoredOoxml(sentEntries, contosoLibraryRewrite()("a.docx", sent));
  assert.ok(check.ok, check.reason);
  for (const name of ["customXml/item1.xml", "customXml/itemProps1.xml", "docMetadata/LabelInfo.xml", "docProps/custom.xml", "[Content_Types].xml", "_rels/.rels"]) {
    assert.ok(check.changed.includes(name), name);
  }
  for (const name of ["[trash]/0000.dat", "customXml/item2.xml", "customXml/itemProps4.xml"]) assert.ok(check.added.includes(name), name);
});

test("J88 compareOoxml: customXml · LabelInfo가 바뀌어도 본문 · 스타일 · 그림이 바뀌거나 빠지면 그대로 막는다", () => {
  const sent = makeCjWord("문항");
  const sentEntries = (readZip(sent) as { ok: true; entries: Map<string, never> }).entries;
  for (const part of ["word/document.xml", "word/styles.xml", "word/media/image1.png"]) {
    const changed = checkStoredOoxml(sentEntries, contosoLibraryRewrite(files => ({ ...files, [part]: strToU8("<바뀜/>") }))("a.docx", sent));
    assert.equal(changed.ok, false, part);
    assert.match(changed.reason, new RegExp(`내용이 달라진 항목 1개\\(${part.replace(/[.\/]/g, "\\$&")}\\)`), part);
  }
  const dropped = checkStoredOoxml(sentEntries, contosoLibraryRewrite(files => { const { "word/styles.xml": _drop, ...rest } = files; return rest; })("a.docx", sent));
  assert.match(dropped.reason, /저장본에 없는 항목 1개\(word\/styles\.xml\)/);
});

test("J88 compareOoxml: customXml · LabelInfo도 저장본에서 빠지면 막는다(있기만 하면 내용은 달라도 된다)", () => {
  const sent = makeCjWord("문항");
  const sentEntries = (readZip(sent) as { ok: true; entries: Map<string, never> }).entries;
  const noLabel = checkStoredOoxml(sentEntries, rewriteWith(files => { const { "docMetadata/LabelInfo.xml": _drop, ...rest } = files; return rest; })("a.docx", sent));
  assert.equal(noLabel.ok, false);
  assert.match(noLabel.reason, /저장본에 없는 항목 1개\(docMetadata\/LabelInfo\.xml\)/);
  const noCustom = checkStoredOoxml(sentEntries, rewriteWith(files => { const { "customXml/item1.xml": _drop, ...rest } = files; return rest; })("a.docx", sent));
  assert.match(noCustom.reason, /저장본에 없는 항목 1개\(customXml\/item1\.xml\)/);
});

test("J88 저장: 실제 형식 Contoso Word를 Contoso 라이브러리가 고쳐 써도 한 번에 저장되고 지우지 않는다(전에는 3번 시도 뒤 VERIFY_MISMATCH로 지웠다)", async () => {
  const { store, memory } = createMemoryStore({ rewriteOnCreate: contosoLibraryRewrite() });
  const sent = makeCjWord("오라클");
  const path = "원천/2026-2/DBA(Oracle)/CONTOSO_DBA(Oracle)_Set02_V3.1.docx";
  const result = await store.putFile(path, sent);
  assert.equal(result.attempts, 1);
  assert.equal(memory.calls.createFile, 1);
  assert.deepEqual(memory.paths(), [path], "저장본이 남는다");
  assert.ok(result.rewritten?.changed.includes("docMetadata/LabelInfo.xml"));
  assert.ok(result.rewritten?.changed.includes("customXml/item1.xml"));
  assert.equal(result.sha256, await sha(memory.bytesOf(path)!));
  const again = await store.putFile(path, sent);
  assert.equal(again.reused, true, "같은 Word를 다시 올리면 이미 있는 것으로 본다");
});

test("J88 저장: 실제 형식 Contoso Word의 본문이 바뀌면 지금처럼 VERIFY_MISMATCH로 멈추고 항목 이름 · 이유를 알린다", async () => {
  const { store, memory } = createMemoryStore({ rewriteOnCreate: contosoLibraryRewrite(files => ({ ...files, "word/document.xml": strToU8("<w:document>바뀜</w:document>") })) });
  const error = await store.putFile(`${FOLDER}/a.docx`, makeCjWord("본문")).then(() => null, (problem: unknown) => problem);
  assert.ok(error instanceof StoreError);
  assert.equal(error.code, "VERIFY_MISMATCH");
  assert.match(error.message, /내용이 달라진 항목 1개\(word\/document\.xml\)/);
  assert.deepEqual(memory.paths(), []);
});

// ───────── 저장: 덧붙은 경우 · 보존된 경우 ─────────

test("저장: 라이브러리가 8KB를 덧붙여도 내용 항목이 그대로면 성공하고, 저장된 바이트의 크기 · sha256을 돌려준다", async () => {
  const { store, memory } = createMemoryStore({ rewriteOnCreate: libraryRewrite });
  const sent = makeXlsx("가나다");
  const result = await store.putFile(`${FOLDER}/a.xlsx`, sent);
  const stored = memory.bytesOf(`${FOLDER}/a.xlsx`)!;

  assert.ok(stored.byteLength > sent.byteLength + 8000, `저장본이 약 8KB 커졌다(${sent.byteLength} → ${stored.byteLength})`);
  assert.equal(result.size, stored.byteLength, "지문은 저장된 바이트의 크기");
  assert.equal(result.sha256, await sha(stored), "지문은 저장된 바이트의 sha256");
  assert.equal(result.attempts, 1);
  assert.equal(result.reused, false);
  assert.equal(result.rewritten?.sentSize, sent.byteLength);
  assert.equal(result.rewritten?.sentSha256, await sha(sent));
  assert.ok(result.rewritten?.added.includes("customXml/item1.xml"));
  assert.ok(result.rewritten?.changed.includes("[Content_Types].xml"));
  assert.deepEqual(memory.paths(), [`${FOLDER}/a.xlsx`], "임시 파일이 남지 않는다");
  // 앱이 이후에 읽는 기준(저장된 바이트)과 일치한다
  assert.equal((await store.getFile(`${FOLDER}/a.xlsx`, { size: result.size, sha256: result.sha256 })).byteLength, stored.byteLength);
  assert.equal((await store.stat(`${FOLDER}/a.xlsx`))!.size, result.size);
});

test("저장: 라이브러리가 바이트를 그대로 보존하면 보낸 값이 지문이고 rewritten은 없다", async () => {
  const { store, memory } = createMemoryStore();
  const sent = makeXlsx("보존");
  const result = await store.putFile(`${FOLDER}/a.xlsx`, sent);
  assert.equal(result.size, sent.byteLength);
  assert.equal(result.sha256, await sha(sent));
  assert.equal(result.rewritten, undefined);
  assert.deepEqual([...memory.bytesOf(`${FOLDER}/a.xlsx`)!], [...sent]);
});

test("저장: 같은 파일을 두 번 올려도 크기가 조금씩 달라지는 라이브러리라면 두 번째는 내용 비교로 다시 올리지 않는다", async () => {
  let calls = 0;
  const wobble = (name: string, bytes: Uint8Array) => { const out = libraryRewrite(name, bytes); return calls++ === 0 ? out : concat(out, 0); };
  const { store, memory } = createMemoryStore({ rewriteOnCreate: wobble });
  const sent = makeXlsx("재업로드");
  const first = await store.putFile(`${FOLDER}/a.xlsx`, sent);
  const creates = memory.calls.createFile;

  const second = await store.putFile(`${FOLDER}/a.xlsx`, sent);
  assert.equal(second.reused, true);
  assert.equal(second.attempts, 0);
  assert.equal(memory.calls.createFile, creates, "다시 쓰지 않았다");
  assert.equal(second.size, first.size, "지문은 SharePoint에 저장된 바이트 기준");
  assert.equal(second.sha256, first.sha256);
  assert.ok(second.rewritten, "저장본이 보낸 것과 다르다는 기록은 재사용에도 남는다");
});

test("저장: 보존된 같은 파일도 다시 올리면 다시 쓰지 않는다", async () => {
  const { store, memory } = createMemoryStore();
  const sent = makeXlsx("보존 재사용");
  await store.putFile(`${FOLDER}/a.xlsx`, sent);
  const creates = memory.calls.createFile;
  const again = await store.putFile(`${FOLDER}/a.xlsx`, sent);
  assert.equal(again.reused, true);
  assert.equal(again.rewritten, undefined);
  assert.equal(memory.calls.createFile, creates);
});

test("저장: 같은 이름에 내용이 다른 Office 파일이 있으면 덮어쓰지 않고(EXISTS), 허락하면 임시 이름으로 쓰고 확정한다", async () => {
  const { store, memory } = createMemoryStore({ rewriteOnCreate: libraryRewrite });
  const first = makeXlsx("첫째", 1);
  const other = makeXlsx("둘째", 2);
  const firstResult = await store.putFile(`${FOLDER}/a.xlsx`, first);
  const before = memory.bytesOf(`${FOLDER}/a.xlsx`)!;

  await assert.rejects(() => store.putFile(`${FOLDER}/a.xlsx`, other), (error: unknown) => error instanceof StoreError && error.code === "EXISTS");
  assert.deepEqual([...memory.bytesOf(`${FOLDER}/a.xlsx`)!], [...before], "거부한 뒤에도 기존 파일은 그대로");

  const replaced = await store.putFile(`${FOLDER}/a.xlsx`, other, { overwrite: true });
  assert.equal(replaced.replaced, true);
  assert.equal(replaced.size, memory.bytesOf(`${FOLDER}/a.xlsx`)!.byteLength);
  assert.notEqual(replaced.sha256, firstResult.sha256);
  assert.ok(replaced.rewritten);
  assert.deepEqual(memory.paths(), [`${FOLDER}/a.xlsx`], "임시 파일이 남지 않는다");
  assert.ok(readZip(memory.bytesOf(`${FOLDER}/a.xlsx`)!).ok);
});

test("저장: atomic 쓰기도 이름을 확정한 뒤 제 이름의 파일을 다시 읽어 확인하고 그 바이트를 지문으로 삼는다", async () => {
  const { store, memory } = createMemoryStore({ rewriteOnCreate: libraryRewrite });
  const sent = makeDocx("원자적");
  const result = await store.putFile(`${FOLDER}/a.docx`, sent, { atomic: true });
  const stored = memory.bytesOf(`${FOLDER}/a.docx`)!;
  assert.equal(result.size, stored.byteLength);
  assert.equal(result.sha256, await sha(stored));
  assert.ok(stored.byteLength > sent.byteLength + 8000);
  assert.deepEqual(memory.paths(), [`${FOLDER}/a.docx`]);
});

test("저장: 이름을 바꾼 뒤 라이브러리가 내용을 훼손하면 알아낸다(제 이름의 파일을 다시 읽는다)", async () => {
  const { store, memory } = createMemoryStore({ rewriteOnCreate: libraryRewrite });
  const sent = makeXlsx("확정 뒤 훼손");
  const originalMove = memory.move.bind(memory);
  let moves = 0;
  memory.move = async (from, to, overwrite) => {
    await originalMove(from, to, overwrite);
    if (moves++ === 0) memory.seed(to, strToU8("이름을 바꾼 뒤 깨졌다"));
  };
  const result = await store.putFile(`${FOLDER}/a.xlsx`, sent, { atomic: true });
  assert.equal(result.attempts, 2, "첫 시도는 확정 뒤 확인에서 실패하고 다시 썼다");
  assert.ok(readZip(memory.bytesOf(`${FOLDER}/a.xlsx`)!).ok);
});

// ───────── 저장: 정직한 검증이 약해지지 않는다 ─────────

test("저장: 라이브러리가 내용 항목(시트)을 바꾸면 다시 시도한 뒤 VERIFY_MISMATCH로 멈추고 항목 이름을 알리며 저장본을 치운다", async () => {
  const { store, memory } = createMemoryStore({ rewriteOnCreate: rewriteWith(files => ({ ...files, "xl/worksheets/sheet1.xml": noise(5200, 5) })) });
  const sent = makeXlsx("훼손", 1);
  const error = await store.putFile(`${FOLDER}/a.xlsx`, sent).then(() => null, (problem: unknown) => problem);
  assert.ok(error instanceof StoreError);
  assert.equal(error.code, "VERIFY_MISMATCH");
  assert.match(error.message, /xl\/worksheets\/sheet1\.xml/);
  assert.match(error.message, /3번 시도/);
  assert.equal(memory.calls.createFile, 3);
  assert.deepEqual(memory.paths(), [], "틀린 저장본이 남지 않는다");
});

test("저장: 보낸 항목이 저장본에서 빠지면 VERIFY_MISMATCH로 멈춘다", async () => {
  const { store } = createMemoryStore({ rewriteOnCreate: rewriteWith(files => { const { "xl/sharedStrings.xml": _drop, ...rest } = files; return rest; }) });
  const error = await store.putFile(`${FOLDER}/a.xlsx`, makeXlsx("누락")).then(() => null, (problem: unknown) => problem);
  assert.ok(error instanceof StoreError);
  assert.equal(error.code, "VERIFY_MISMATCH");
  assert.match(error.message, /저장본에 없는 항목 1개\(xl\/sharedStrings\.xml\)/);
});

test("저장: 저장본이 zip이 아니거나 잘렸으면 VERIFY_MISMATCH", async () => {
  const garbage = createMemoryStore({ rewriteOnCreate: () => strToU8("zip이 아닌 저장본") });
  const first = await garbage.store.putFile(`${FOLDER}/a.xlsx`, makeXlsx("깨짐")).then(() => null, (problem: unknown) => problem);
  assert.ok(first instanceof StoreError && first.code === "VERIFY_MISMATCH");
  assert.match(first.message, /온전한 zip이 아님/);

  const cut = createMemoryStore({ rewriteOnCreate: (_name, bytes) => bytes.slice(0, bytes.byteLength - 40) });
  const second = await cut.store.putFile(`${FOLDER}/a.docx`, makeDocx("잘림")).then(() => null, (problem: unknown) => problem);
  assert.ok(second instanceof StoreError && second.code === "VERIFY_MISMATCH");
});

test("저장: 저장 중 한 바이트가 바뀌어도(CRC가 어긋남) 다시 써서 맞춘다", async () => {
  const { store, memory } = createMemoryStore({ rewriteOnCreate: libraryRewrite });
  memory.corruptNextWrites(1);
  const result = await store.putFile(`${FOLDER}/a.xlsx`, makeXlsx("한 바이트"));
  assert.equal(result.attempts, 2);
  assert.ok(readZip(memory.bytesOf(`${FOLDER}/a.xlsx`)!).ok);
});

test("저장: json · bin · pdf 같은 비 Office 파일은 라이브러리가 1바이트라도 덧붙이면 그대로 실패한다(엄격)", async () => {
  for (const name of ["a.json", "result-index.json", "a.bin", "a.pdf", "a.xlsx.bin", "a.csv"]) {
    const { store, memory } = createMemoryStore({ rewriteOnCreate: (_name, bytes) => concat(bytes, 1) });
    const error = await store.putFile(`${FOLDER}/${name}`, strToU8('{"ok":true}')).then(() => null, (problem: unknown) => problem);
    assert.ok(error instanceof StoreError, name);
    assert.equal(error.code, "VERIFY_MISMATCH", name);
    assert.match(error.message, /서버가 알려 준 저장 크기/, name);
    assert.deepEqual(memory.paths(), [], name);
  }
});

test("저장: 이름이 xlsx여도 보낸 내용이 zip이 아니면 엄격하게(바이트 동일) 확인한다", async () => {
  const grown = createMemoryStore({ rewriteOnCreate: (_name, bytes) => concat(bytes) });
  const error = await grown.store.putFile(`${FOLDER}/a.xlsx`, strToU8("zip이 아닌 내용")).then(() => null, (problem: unknown) => problem);
  assert.ok(error instanceof StoreError && error.code === "VERIFY_MISMATCH");

  const kept = createMemoryStore();
  const result = await kept.store.putFile(`${FOLDER}/a.xlsx`, strToU8("zip이 아닌 내용"));
  assert.equal(result.rewritten, undefined);
});

test("저장: 비 Office 파일의 같은 이름 재사용 · 덮어쓰기 규칙은 그대로다(같은 크기 · 내용이면 재사용, 다르면 EXISTS)", async () => {
  const { store } = createMemoryStore();
  await store.putFile(`${FOLDER}/a.json`, strToU8('{"a":1}'));
  assert.equal((await store.putFile(`${FOLDER}/a.json`, strToU8('{"a":1}'))).reused, true);
  await assert.rejects(() => store.putFile(`${FOLDER}/a.json`, strToU8('{"a":2}')), (error: unknown) => error instanceof StoreError && error.code === "EXISTS");
});

test("저장: 여러 파일(xlsx 6 · docx 2)을 한꺼번에 올려도 모두 확인되고 각 지문이 저장된 바이트와 같다", async () => {
  const { store, memory } = createMemoryStore({ rewriteOnCreate: libraryRewrite });
  const items = [
    ...Array.from({ length: 6 }, (_, i) => ({ path: `${FOLDER}/s${i}.xlsx`, bytes: makeXlsx(`시트${i}`, i + 1) })),
    ...Array.from({ length: 2 }, (_, i) => ({ path: `${FOLDER}/d${i}.docx`, bytes: makeDocx(`문서${i}`) })),
  ];
  const outcome = await store.putMany(items, { concurrency: 4 });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.written.length, 8);
  for (const result of outcome.written) {
    const stored = memory.bytesOf(result.path)!;
    assert.equal(result.size, stored.byteLength, result.path);
    assert.equal(result.sha256, await sha(stored), result.path);
    assert.ok(result.rewritten, result.path);
  }
});

// ───────── 업로드 화면: 다시 올리기 · 안내 문구 ─────────

const P = "2026 기술인증제 ";
const PM_RESULTS = `${P}PM_1차수_results.xlsx`;
const PM_LINKS = `${P}PM_1차수_result_links.xlsx`;
const CRITERIA = "2026 기술인증제 및 기준 정보 통합파일.xlsx";
const CORE = "(Contoso)(공유)기술분야별 핵심스킬 정의_261026.xlsx";
const source = (name: string, bytes: Uint8Array): UploadSource => ({ name, size: bytes.byteLength, read: async () => bytes.slice(), head: async n => bytes.slice(0, n) });

test("업로드 화면: 라이브러리가 다시 쓴 Office 파일도 올리고 확인하며, 같은 파일을 다시 올리면 막지 않고 다시 쓰지도 않는다", async () => {
  const { store, memory } = createMemoryStore({ rewriteOnCreate: libraryRewrite });
  memory.seed(`원천/2026-1/${CRITERIA}`, strToU8("기준"));
  memory.seed(`원천/2026-1/${CORE}`, strToU8("핵심"));
  const results = makeXlsx("결과", 1);
  const links = makeXlsx("링크", 2);

  const first = createUploadScreen({ store });
  await first.add([source(PM_RESULTS, results), source(PM_LINKS, links)]);
  assert.equal(first.getState().uploadable, 2);
  await first.start();
  let state = first.getState();
  assert.equal(state.report!.written, 2);
  assert.equal(state.report!.failed, 0);
  assert.match(state.results![0].detail, /SharePoint가 Office 파일을 저장하며 다시 써서 크기가 달라졌습니다/);
  assert.ok(memory.bytesOf(`원천/2026-1/PM/${PM_RESULTS}`)!.byteLength > results.byteLength + 8000);
  const creates = memory.calls.createFile;

  const again = createUploadScreen({ store });
  await again.add([source(PM_RESULTS, results), source(PM_LINKS, links)]);
  state = again.getState();
  assert.deepEqual(state.rows.map(row => row.state), ["save", "save"], "SharePoint 쪽 크기가 달라도 같은 파일을 막지 않는다");
  assert.match(state.rows[0].notes.join(" "), /크기로는 같은 파일인지 알 수 없습니다/);
  await again.start();
  state = again.getState();
  assert.deepEqual(state.results!.map(row => row.outcome), ["reused", "reused"]);
  assert.match(state.summary!, /2개는 이미 같은 파일이 있었습니다/);
  assert.equal(memory.calls.createFile, creates, "다시 쓰지 않았다");

  const edited = createUploadScreen({ store });
  await edited.add([source(PM_RESULTS, makeXlsx("고친 결과", 3))]);
  await edited.start();
  assert.deepEqual(edited.getState().results!.map(row => row.outcome), ["refused"], "내용이 다른 같은 이름은 덮어쓰지 않는다");
});

test("업로드 화면: 저장본의 내용 항목이 달라져 실패하면 항목 이름과 다음 행동을 풀어서 알린다", async () => {
  const { store, memory } = createMemoryStore({ rewriteOnCreate: rewriteWith(files => ({ ...files, "xl/worksheets/sheet1.xml": noise(5200, 77) })) });
  memory.seed(`원천/2026-1/${CRITERIA}`, strToU8("기준"));
  memory.seed(`원천/2026-1/${CORE}`, strToU8("핵심"));
  const screen = createUploadScreen({ store });
  await screen.add([source(PM_RESULTS, makeXlsx("훼손", 1))]);
  await screen.start();
  const row = screen.getState().results![0];
  assert.equal(row.outcome, "failed");
  assert.match(row.detail, /xl\/worksheets\/sheet1\.xml/);
  assert.match(row.guidance, /SharePoint에 저장된 파일이 올린 내용과 달라졌습니다/);
  assert.equal(memory.paths().some(path => path.includes("PM/")), false, "틀린 저장본은 남지 않는다");
});

/** 중앙 디렉터리의 첫 항목에 암호화 표시(일반 목적 플래그 1번 비트)를 켠다 */
function markEncrypted(bytes: Uint8Array): Uint8Array {
  const out = bytes.slice();
  const view = new DataView(out.buffer);
  for (let at = 0; at + 4 <= out.byteLength; at++) {
    if (view.getUint32(at, true) === 0x02014b50) { view.setUint16(at + 8, view.getUint16(at + 8, true) | 1, true); return out; }
  }
  throw new Error("중앙 디렉터리를 찾지 못함");
}

const Contoso_WORD = "CONTOSO_PM_Set01_V3.0 (1).docx";

test("J88 업로드 화면: 실제 형식 Contoso Word는 라이브러리가 customXml · 레이블을 고쳐 써도 올라가고 남는다", async () => {
  const { store, memory } = createMemoryStore({ rewriteOnCreate: contosoLibraryRewrite() });
  memory.seed(`원천/2026-1/${CRITERIA}`, strToU8("기준"));
  memory.seed(`원천/2026-1/${CORE}`, strToU8("핵심"));
  const screen = createUploadScreen({ store });
  await screen.add([source(PM_RESULTS, makeXlsx("결과", 1)), source(Contoso_WORD, makeCjWord("문항"))]);
  await screen.start();
  const state = screen.getState();
  assert.equal(state.report!.failed, 0, JSON.stringify(state.results));
  assert.equal(state.report!.written, 2);
  assert.ok(memory.paths().some(path => path.endsWith(`/PM/${Contoso_WORD}`)), "Word가 원천에 남는다");
});

test("J88 업로드 화면: Word 본문이 바뀌거나 저장본이 zip이 아니거나 암호화되면 막고, 그 이유를 화면 문구에 그대로 보인다", async () => {
  const cases: Array<[string, (name: string, bytes: Uint8Array) => Uint8Array, RegExp]> = [
    ["본문 바뀜", contosoLibraryRewrite(files => ({ ...files, "word/document.xml": strToU8("<w:document>바뀜</w:document>") })), /내용이 달라진 항목 1개\(word\/document\.xml\)/],
    ["zip 아님", (name, bytes) => name.includes(".docx") ? new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, ...noise(4000, 5)]) : bytes, /저장본이 온전한 zip이 아님\(zip 끝 표식\(EOCD\)을 찾을 수 없음\)/],
    ["암호화", (name, bytes) => name.includes(".docx") ? markEncrypted(contosoLibraryRewrite()(name, bytes)) : bytes, /저장본이 온전한 zip이 아님\([^)]*암호화된 항목\)/],
  ];
  for (const [label, rewrite, reason] of cases) {
    const { store, memory } = createMemoryStore({ rewriteOnCreate: rewrite });
    memory.seed(`원천/2026-1/${CRITERIA}`, strToU8("기준"));
    memory.seed(`원천/2026-1/${CORE}`, strToU8("핵심"));
    const screen = createUploadScreen({ store });
    await screen.add([source(PM_RESULTS, makeXlsx("결과", 1)), source(Contoso_WORD, makeCjWord("문항"))]);
    await screen.start();
    const row = screen.getState().results!.find(result => result.detail.includes(Contoso_WORD) || result.outcome === "failed")!;
    assert.equal(row.outcome, "failed", label);
    assert.match(row.detail, /^올리지 못했습니다: /, label);
    assert.match(row.detail, reason, label);
    assert.match(row.detail, /\(3번 시도\)/, label);
    assert.match(row.guidance, /SharePoint에 저장된 파일이 올린 내용과 달라졌습니다/, label);
    assert.equal(memory.paths().some(path => path.endsWith(Contoso_WORD)), false, `${label}: 틀린 저장본은 남지 않는다`);
  }
});

// ───────── J88 추가: 암호화(보안 레이블) Office 파일은 SharePoint에 쓰기 전에 막는다 ─────────

/** 실제 Contoso ERP(SD) 최종 Word처럼 OLE 서명으로 시작하고 UTF-16 「EncryptedPackage」 · 「DRMEncryptedDataSpace」 스트림 이름이 든 가짜 .docx */
function makeEncryptedWord(): Uint8Array {
  const wide = (text: string) => { const out = new Uint8Array(text.length * 2); for (let i = 0; i < text.length; i++) out[i * 2] = text.charCodeAt(i); return out; };
  const parts = [new Uint8Array(OLE_SIGNATURE), noise(600, 11), wide("EncryptedPackage"), noise(300, 12), wide("DRMEncryptedDataSpace"), noise(900, 13)];
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.byteLength; }
  return out;
}

const WRITES = ["createFolder", "createFile", "move", "remove"] as const;
const writesOf = (calls: Record<string, number>) => WRITES.reduce((sum, op) => sum + calls[op], 0);

test("J88 uploadFiles: 암호화된 .docx · .xlsx와 예전 형식(OLE) 파일은 저장 모듈을 한 번도 부르지 않고 실패 줄에 이유를 남긴다", async () => {
  let putManyCalls = 0;
  const port = { putMany: async () => { putManyCalls++; throw new Error("불리면 안 됨"); } };
  const encrypted = makeEncryptedWord();
  const oldFormat = new Uint8Array([...OLE_SIGNATURE, ...noise(2000, 21)]);
  const files = new Map([[Contoso_WORD, encrypted], [PM_RESULTS, encrypted], ["CONTOSO_DS_Set01.docx", oldFormat]]);
  const verdicts = [...files].map(([name, bytes]) => ({ name, size: bytes.byteLength, status: "save" as const, folder: "원천/2026-1/PM", reason: "" }));
  const report = await uploadFiles(port, verdicts, async name => files.get(name)!);
  assert.equal(putManyCalls, 0);
  assert.equal(report.failed, 3);
  assert.deepEqual(report.items.map(item => item.detail), [`올리지 못했습니다: ${ENCRYPTED_OFFICE_MESSAGE}`, `올리지 못했습니다: ${ENCRYPTED_OFFICE_MESSAGE}`, `올리지 못했습니다: ${OLE_OFFICE_MESSAGE}`]);
  assert.equal(lockedOfficeProblem("메모.json", encrypted), null, "Office 파일이 아니면 이 규칙으로 보지 않는다");
  assert.equal(lockedOfficeProblem(Contoso_WORD, makeCjWord("문항")), null, "보통 zip docx는 막지 않는다");
});

test("J88 업로드 화면: 암호화된 Word는 올리기 전에 이유를 보이고, 올리기를 눌러도 SharePoint에 쓰지 않고 실패 줄로 남으며, 보통 zip 파일은 그대로 올라간다", async () => {
  const { store, memory } = createMemoryStore({ rewriteOnCreate: contosoLibraryRewrite() });
  memory.seed(`원천/2026-1/${CRITERIA}`, strToU8("기준"));
  memory.seed(`원천/2026-1/${CORE}`, strToU8("핵심"));
  const locked = "CONTOSO_ERP(SD)_Set01_최종.docx";
  const screen = createUploadScreen({ store });
  await screen.add([source(PM_RESULTS, makeXlsx("결과", 1)), source(Contoso_WORD, makeCjWord("문항")), source(locked, makeEncryptedWord())]);
  let state = screen.getState();
  const before = state.rows.find(row => row.name === locked)!;
  assert.equal(before.state, "rejected");
  assert.equal(before.reason, ENCRYPTED_OFFICE_MESSAGE, "올리기 전 안내");
  assert.equal(state.uploadable, 2);

  await screen.start();
  state = screen.getState();
  const row = state.results!.find(result => result.name === locked)!;
  assert.equal(row.outcome, "failed");
  assert.equal(row.detail, `올리지 못했습니다: ${ENCRYPTED_OFFICE_MESSAGE}`);
  assert.match(row.guidance, /SharePoint에는 아무것도 올리지 않았습니다/);
  assert.equal(state.left.some(left => left.name === locked), false, "실패 줄과 겹쳐 보이지 않는다");
  assert.equal(state.report!.written, 2, "보통 zip 파일은 그대로 올라간다");
  assert.equal(state.report!.failed, 1);
  assert.equal(memory.paths().some(path => path.endsWith(locked)), false);
  assert.equal(memory.calls.createFile, 2, "암호화된 Word는 올리지 않았다");
  assert.equal(memory.calls.remove, 0);
});

test("J88 업로드 화면: 암호화된 Word만 고르면 SharePoint 쓰기(폴더 만들기 · 올리기 · 지우기 · 옮기기)는 0번이다", async () => {
  const { store, memory } = createMemoryStore();
  const screen = createUploadScreen({ store });
  await screen.add([source("CONTOSO_ERP(SD)_Set01_최종.docx", makeEncryptedWord())]);
  const state = screen.getState();
  assert.equal(state.rows[0].state, "rejected");
  assert.equal(state.rows[0].reason, ENCRYPTED_OFFICE_MESSAGE);
  assert.equal(state.uploadable, 0);
  await screen.start();
  assert.equal(writesOf(memory.calls), 0);
  assert.deepEqual(memory.paths(), []);
});

test("J88 업로드 화면: 올리기 전에는 앞 8바이트만 읽어 보통 zip 파일은 전체를 읽지 않고, head가 없는 파일은 올릴 때 uploadFiles가 막는다", async () => {
  const { store, memory } = createMemoryStore();
  const reads = new Map<string, number>();
  const counted = (name: string, bytes: Uint8Array, withHead: boolean): UploadSource => ({
    name, size: bytes.byteLength,
    read: async () => { reads.set(name, (reads.get(name) ?? 0) + 1); return bytes.slice(); },
    ...(withHead ? { head: async (n: number) => bytes.slice(0, n) } : {}),
  });
  const locked = "CONTOSO_ERP(SD)_Set01_최종.docx";
  const screen = createUploadScreen({ store });
  await screen.add([counted(Contoso_WORD, makeCjWord("문항"), true), counted(locked, makeEncryptedWord(), false)]);
  assert.equal(reads.get(Contoso_WORD) ?? 0, 0, "zip 파일은 올리기 전에 전체를 읽지 않는다");
  assert.notEqual(screen.getState().rows.find(row => row.name === locked)!.state, "rejected", "head가 없으면 올리기 전에는 알 수 없다");
  await screen.start();
  const state = screen.getState();
  const row = state.results!.find(result => result.name === locked)!;
  assert.equal(row.outcome, "failed");
  assert.equal(row.detail, `올리지 못했습니다: ${ENCRYPTED_OFFICE_MESSAGE}`);
  assert.equal(memory.paths().some(path => path.endsWith(locked)), false);
  assert.equal(memory.calls.remove, 0);
  assert.equal(state.report!.written, 1);
});