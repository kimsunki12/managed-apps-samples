import { test } from "node:test";
import assert from "node:assert/strict";
import { zipSync, strToU8 } from "fflate";
import {
  ENCRYPTED_OFFICE_MESSAGE, OLE_OFFICE_MESSAGE, OLE_SIGNATURE, encryptedOfficeProblem, officeContainerKind,
} from "../src/domain/encryptedOffice.ts";
import { readXlsxHeaders } from "../src/data/xlsxHeaders.ts";
import { headerErrors, type SourceFileInfo } from "../src/domain/sourceBoard.ts";
import { buildInboxTable } from "../src/domain/intakeInbox.ts";
import { processingCommonReasons } from "../src/domain/intakeConvert.ts";
import { openWorkbook, parseQuestionDoc } from "../src/engine/convert/crSources.ts";
import { loadCoreSkillDefinitions } from "../src/engine/convert/coreSkillDefinitions.ts";
import { ConversionError, CoreSkillDefinitionError } from "../src/engine/convert/errors.ts";

// 합성 바이트만 쓴다: OLE 서명 + 스트림 이름(UTF-16LE). 실제 Contoso 파일은 쓰지 않는다
const wide = (text: string) => { const out = new Uint8Array(text.length * 2); [...text].forEach((ch, i) => { out[i * 2] = ch.charCodeAt(0); }); return out; };
function ole(...parts: Uint8Array[]): Uint8Array {
  const body = [Uint8Array.from(OLE_SIGNATURE), new Uint8Array(504), ...parts, new Uint8Array(64)];
  const out = new Uint8Array(body.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of body) { out.set(part, at); at += part.length; }
  return out;
}
const labeled = () => ole(wide("EncryptedPackage"), new Uint8Array(30), wide("\u0006DataSpaces"), wide("DRMEncryptedDataSpace"));
const plainXlsx = () => zipSync({
  "xl/workbook.xml": strToU8('<workbook xmlns:r="r"><sheets><sheet name="Sheet1" r:id="rId1"/></sheets></workbook>'),
  "xl/_rels/workbook.xml.rels": strToU8('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'),
  "xl/worksheets/sheet1.xml": strToU8('<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>이메일</t></is></c></row></sheetData></worksheet>'),
});

test("OLE 서명과 EncryptedPackage·DRMEncrypted 스트림이 있으면 레이블 암호화 파일로 본다(UTF-16LE·ASCII 모두)", () => {
  assert.equal(officeContainerKind(labeled()), "encrypted");
  assert.equal(officeContainerKind(ole(wide("EncryptedPackage"))), "encrypted");
  assert.equal(officeContainerKind(ole(strToU8("DRMEncryptedDataSpace"))), "encrypted");
  assert.equal(encryptedOfficeProblem(labeled()), ENCRYPTED_OFFICE_MESSAGE);
  assert.match(ENCRYPTED_OFFICE_MESSAGE, /보안\(민감도\) 레이블로 암호화된 파일이라 읽을 수 없습니다/);
});

test("암호화 표시가 없는 OLE 문서는 다른 안내를, 보통의 zip·빈 바이트는 문제 없음으로 본다", () => {
  assert.equal(encryptedOfficeProblem(ole(wide("Workbook"))), OLE_OFFICE_MESSAGE);
  assert.equal(encryptedOfficeProblem(plainXlsx()), null);
  assert.equal(encryptedOfficeProblem(new Uint8Array()), null);
  assert.equal(encryptedOfficeProblem(Uint8Array.from(OLE_SIGNATURE.slice(0, 4))), null);
});

test("열 이름 읽기는 zip 오류 대신 암호화 안내를 낸다", () => {
  assert.throws(() => readXlsxHeaders(labeled()), (error: Error) => error.message === ENCRYPTED_OFFICE_MESSAGE);
  assert.deepEqual(readXlsxHeaders(plainXlsx()).headers, ["이메일"]);
});

test("원천 현황판과 처리 시작 확인표(공통 칸)에 암호화 안내가 그대로 보인다", () => {
  const hr: SourceFileInfo = { name: "(Contoso) 인사기본사항_20261103.xlsx", modified: "2026-11-03T01:00:00Z", readError: ENCRYPTED_OFFICE_MESSAGE };
  assert.deepEqual(headerErrors("hr", hr), [ENCRYPTED_OFFICE_MESSAGE]);
  const table = buildInboxTable([hr], 2026);
  assert.equal(table.common.hr.state, "오류");
  assert.ok(table.common.hr.problems.includes(ENCRYPTED_OFFICE_MESSAGE));
  assert.ok(processingCommonReasons(table).some(reason => reason.startsWith("인사 Excel에 오류가 있습니다") && reason.includes(ENCRYPTED_OFFICE_MESSAGE)));
});

test("변환 엔진도 엑셀·Word·핵심스킬 파일이 암호화돼 있으면 같은 안내로 멈춘다", () => {
  const xlsx = { name: "인사기본사항.xlsx", serverRelativePath: "/x/인사기본사항.xlsx", bytes: labeled() };
  assert.throws(() => openWorkbook(xlsx), (error: unknown) => error instanceof ConversionError && error.message === `인사기본사항.xlsx: ${ENCRYPTED_OFFICE_MESSAGE}`);
  const docx = { name: "PM_1차수.docx", serverRelativePath: "/x/PM_1차수.docx", bytes: labeled() };
  assert.throws(() => parseQuestionDoc(docx), (error: unknown) => error instanceof ConversionError && error.message.endsWith(ENCRYPTED_OFFICE_MESSAGE));
  const core = { name: "핵심스킬.xlsx", serverRelativePath: "/x/핵심스킬.xlsx", bytes: labeled() };
  assert.throws(() => loadCoreSkillDefinitions(core), (error: unknown) => error instanceof CoreSkillDefinitionError && error.message.includes(ENCRYPTED_OFFICE_MESSAGE));
});
