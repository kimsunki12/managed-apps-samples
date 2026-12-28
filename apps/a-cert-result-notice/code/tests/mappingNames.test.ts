// 문항별 핵심스킬 매핑 통합문서: 옛(261022 「기술인증제 문항별_핵심스킬매핑」) · 새(261103 「전체문항_핵심스킬매핑」) 시트 이름 맞추기와
// 스킬명 괄호 설명 맞추기. 시트 · 문항 · 스킬은 모두 가상 값이다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { alignSkillNames, MAPPING_CODE_ALIASES, pickMappingSheet } from "../src/engine/convert/mappingNames.ts";
import { mappingSheet, parseMapping } from "../src/engine/convert/crSources.ts";
import * as std from "../src/engine/convert/standardNames.ts";
import type { Cell } from "../src/engine/convert/pyvalue.ts";
import { spreadsheetBytes } from "../src/engine/convert/xlsxWrite.ts";
import type { SourceFile } from "../src/engine/convert/types.ts";

const PC = "Security(PC/서버/내부정보)";

// 문항 Word 코드표가 옛 코드(SEC(PC서버))든 새 코드(SEC(PC서버내부정보))든 같은 결과가 나와야 한다
function sitting(field: string): { field: string; wordCode: string } {
  return { field, wordCode: std.WORD_CODES.get(field) ?? "" };
}

test("pickMappingSheet: 「{코드}_Set{번호}」를 대소문자 없이 그대로 찾는다", () => {
  const names = ["SWE(WEB)_Set01", "swe(web)_set02", "BA_Set02"];
  assert.equal(pickMappingSheet(names, "CONTOSO_SWE(WEB)_Set02.docx", sitting("SW(WEB)")), "swe(web)_set02");
  assert.equal(pickMappingSheet(names, "CONTOSO_BA_Set02.docx", sitting("SW(BA)")), "BA_Set02");
});

test("pickMappingSheet: Security(PC/서버/내부정보)는 옛 · 새 매핑 파일 어느 쪽 시트든 찾는다", () => {
  const fresh = ["SEC(PC서버내부정보)_Set01", "SEC(PC서버내부정보)_Set02", "SEC(개인정보)_Set02", "BA_Set02"];
  assert.equal(pickMappingSheet(fresh, "CONTOSO_SEC(PC서버)_Set02.docx", sitting(PC)), "SEC(PC서버내부정보)_Set02");
  assert.equal(pickMappingSheet(fresh, "CONTOSO_SEC(PC서버내부정보)_Set01.docx", sitting(PC)), "SEC(PC서버내부정보)_Set01");
  const old = ["SEC(PC서버)_Set01", "SEC(개인정보)_Set01"];
  assert.equal(pickMappingSheet(old, "CONTOSO_SEC(PC서버내부정보)_Set01.docx", sitting(PC)), "SEC(PC서버)_Set01");
  assert.equal(pickMappingSheet(old, "CONTOSO_SEC(PC서버)_Set1.docx", sitting(PC)), "SEC(PC서버)_Set01");
});

test("pickMappingSheet: 새 매핑 파일의 Security 코드 · AA 시트를 분야로 찾는다", () => {
  const names = ["SEC(보안진단침투테스트)_Set02", "SEC(네트워크클라우드)_Set02", "AA_Set01", "TA_Set01"];
  const cases: Array<[string, string, string]> = [
    ["CONTOSO_SEC(보안진단침투테스트)_Set02.docx", "Security(보안진단/침투테스트)", "SEC(보안진단침투테스트)_Set02"],
    ["CONTOSO_SEC(네트워크클라우드)_Set02.docx", "Security(네트워크/클라우드)", "SEC(네트워크클라우드)_Set02"],
    ["CONTOSO_AA_Set01.docx", "AA", "AA_Set01"],
  ];
  for (const [word, field, expected] of cases) assert.equal(pickMappingSheet(names, word, sitting(field)), expected, word);
  for (const codes of MAPPING_CODE_ALIASES.values()) assert.ok(codes.length > 0);
});

test("pickMappingSheet: 괄호 없는 ERP Word 이름(CONTOSO_ERPFI_Set01…)도 ERP(FI)_Set01 시트를 찾는다 (J113 · Contoso 12/2 파일)", () => {
  const names = ["ERP(FI)_Set01", "ERP(FI)_Set02", "ERP(SD)_Set02", "BA_Set02"];
  assert.deepEqual(std.classifyWord("CONTOSO_ERPFI_Set01_V3.0.docx"), ["ERP(FI)", "ERPFI", "01"]);
  assert.equal(pickMappingSheet(names, "CONTOSO_ERPFI_Set02_V3.2.docx", sitting("ERP(FI)")), "ERP(FI)_Set02");
  assert.equal(pickMappingSheet(names, "CONTOSO_ERPSD_Set02_V3.1.docx", sitting("ERP(SD)")), "ERP(SD)_Set02");
  assert.equal(pickMappingSheet(names, "CONTOSO_ERP(FI)_Set01_V3.0.docx", sitting("ERP(FI)")), "ERP(FI)_Set01");
});

test("pickMappingSheet: 다른 분야 · 다른 Set 번호의 시트는 고르지 않고 찾던 이름을 돌려준다", () => {
  const names = ["SEC(PC서버내부정보)_Set01", "SEC(개인정보)_Set02", "SWE(APP)_Set02"];
  assert.equal(pickMappingSheet(names, "CONTOSO_SEC(PC서버)_Set02.docx", sitting(PC)).endsWith("_Set02"), true);
  assert.notEqual(pickMappingSheet(names, "CONTOSO_SEC(PC서버)_Set02.docx", sitting(PC)), "SEC(개인정보)_Set02");
  assert.equal(pickMappingSheet(names, "CONTOSO_SWE(WEB)_Set02.docx", sitting("SW(WEB)")), "SWE(WEB)_Set02");
  assert.equal(pickMappingSheet(names, "CONTOSO_DE_Set01.docx", sitting("DE")), "DE_Set01");
});

function mappingRows(skills: string[]): Cell[][] {
  return [
    ["문항번호", "문제제목", "표준핵심스킬", null, "분류", "항목", "설명"],
    ...skills.map((skill, index): Cell[] => [index + 1, `가상 문항 ${index + 1}`, skill, null, null, null, null]),
  ];
}

function workbook(name: string, sheets: Array<[string, Cell[][]]>): SourceFile {
  return { name, serverRelativePath: "/unit/" + name, bytes: spreadsheetBytes(sheets, "unit", 2026, "fictional-demo-only", 1, null) };
}

function word(name: string): SourceFile {
  return { name, serverRelativePath: "/unit/" + name, bytes: new Uint8Array(0) };
}

test("mappingSheet: 옛 · 새 이름의 매핑 파일을 같은 방식으로 읽는다", () => {
  const pc = [...std.SITTINGS.values()].find((item) => item.field === PC);
  const erp = [...std.SITTINGS.values()].find((item) => item.field === "ERP(FI)");
  assert.ok(pc && erp);
  const freshName = "(가상회사)(공유) 전체문항_핵심스킬매핑_261103_최종.xlsx";
  const oldName = "(가상회사)(공유) 기술인증제 문항별_핵심스킬매핑_261022_최종.xlsx";
  assert.deepEqual(std.classify(freshName, 2026), ["mapping", null, null]);
  assert.deepEqual(std.classify(oldName, 2026), ["mapping", null, null]);
  const fresh = workbook(freshName, [
    ["ERP(FI)_Set01", mappingRows(["SAP ERP 공통사항", "가상 스킬"])],
    ["SEC(PC서버내부정보)_Set01", mappingRows(["가상 보안 스킬"])],
    ["SEC(PC서버내부정보)_Set02", mappingRows(["가상 보안 스킬 2"])],
  ]);
  const old = workbook(oldName, [
    ["ERP(FI)_Set01", mappingRows(["SAP ERP 공통사항"])],
    ["SEC(PC서버)_Set01", mappingRows(["가상 보안 스킬"])],
  ]);
  for (const code of ["SEC(PC서버)", "SEC(PC서버내부정보)"]) {
    assert.equal(mappingSheet(fresh, word(`CONTOSO_${code}_Set02.docx`), pc), "SEC(PC서버내부정보)_Set02");
    assert.equal(mappingSheet(old, word(`CONTOSO_${code}_Set01.docx`), pc), "SEC(PC서버)_Set01");
  }
  assert.equal(mappingSheet(fresh, word("CONTOSO_ERP(FI)_Set01.docx"), erp), "ERP(FI)_Set01");
  assert.deepEqual(parseMapping(fresh, "SEC(PC서버내부정보)_Set02").map(([, skill]) => skill), ["가상 보안 스킬 2"]);
  assert.deepEqual(parseMapping(old, "SEC(PC서버)_Set01").map(([, skill]) => skill), ["가상 보안 스킬"]);
});

test("alignSkillNames: 괄호 설명만 다른 스킬명을 정의 표기로 바꾼다", () => {
  const defined = ["SAP ERP 공통사항 (전략, 아키텍처, 클라우드, 컨설팅 역량 등)", "AX 역량", "재무회계"];
  const questions = [
    { skill: "SAP ERP 공통사항" },
    { skill: "AX 역량 (SE 및 BA 공통)" },
    { skill: "재무회계" },
    { skill: "재 무 회 계" },
    { skill: "없는 스킬" },
  ];
  assert.equal(alignSkillNames(questions, defined), 2);
  assert.deepEqual(
    questions.map((item) => item.skill),
    ["SAP ERP 공통사항 (전략, 아키텍처, 클라우드, 컨설팅 역량 등)", "AX 역량", "재무회계", "재 무 회 계", "없는 스킬"],
  );
});

test("alignSkillNames: 후보가 둘 이상이면 바꾸지 않는다", () => {
  const questions = [{ skill: "AX 역량" }];
  assert.equal(alignSkillNames(questions, ["AX 역량 (SE 공통)", "AX 역량 (BA 공통)"]), 0);
  assert.equal(questions[0].skill, "AX 역량");
});
