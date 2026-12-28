// 변환기 B1 시험: 표준 이름·별칭·링크 규칙. 기대값은 Python 원본(standard_names.py·name_aliases.py·link_rule.py)을 같은 입력으로 돌려 얻은 값이다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { linkProblem } from "../src/engine/convert/linkRule.ts";
import { fieldKey, load as loadAliases } from "../src/engine/convert/nameAliases.ts";
import {
  SITTINGS,
  TARGET_FIELDS,
  batchKey,
  classify,
  classifyMonito,
  classifyWord,
  resolveTrack,
  splitBatchKey,
} from "../src/engine/convert/standardNames.ts";

test("classifyMonito: 모니토 결과 파일 이름을 종류·분야·차수로 가른다", () => {
  assert.deepEqual(classifyMonito("2089 기술인증제 PM_1차수_results_비식별 (1).xlsx", 2089), ["results", "PM", "PM_1차수"]);
  assert.deepEqual(classifyMonito("2089 기술인증제 PM_1차수_quiz_and_essay_results_비식별.xlsx", 2089), ["quiz", "PM", "PM_1차수"]);
});

test("classifyMonito: 연도가 다르거나 이름을 모르면 null", () => {
  assert.equal(classifyMonito("2088 기술인증제 SW(BA)_1차수_results_비식별.xlsx", 2089), null);
  assert.equal(classifyMonito("2087 기술인증제 PM_1차수_results.xlsx", 2089), null);
  assert.equal(classifyMonito("임의의 파일.xlsx", 2089), null);
  assert.equal(classifyMonito("2089 기술인증제 없는분야_1차수_results.xlsx", 2089), null);
});

test("classifyWord·classify: 문항 Word 파일은 분야 코드로 가른다", () => {
  assert.deepEqual(classifyWord("CONTOSO_PM_Set01_V3.0 (1).docx"), ["PM", "PM", "01"]);
  assert.deepEqual(classifyWord("CONTOSO_BA_Set02.docx"), ["SW(BA)", "BA", "02"]);
  assert.equal(classifyWord("CONTOSO_ZZ_Set01.docx"), null);
  assert.equal(classifyWord("문서.docx"), null);
  assert.deepEqual(classify("CONTOSO_PM_Set01_V3.0 (1).docx", 2089), ["word", "PM", null]);
  assert.deepEqual(classify("2089 기술인증제 PM_1차수_quiz_and_essay_results_비식별.xlsx", 2089), ["quiz", "PM", "PM_1차수"]);
});

test("batchKey·splitBatchKey: 묶음 키를 만들고 다시 나눈다", () => {
  assert.equal(batchKey(2089, 1, "PM"), "2089-1-PM");
  assert.equal(batchKey(2088, 2, "SW(BA)"), "2088-2-SW_BA");
  assert.equal(batchKey(2089, 1), "2089-1");
  assert.equal(batchKey(2089, 1, "PM", true), "2089-1-PM_ON");
  assert.deepEqual(splitBatchKey("2089-1-PM"), [2089, 1, "PM"]);
  assert.deepEqual(splitBatchKey("2088-2-SW_BA"), [2088, 2, "SW_BA"]);
  assert.deepEqual(splitBatchKey("2089-1"), [2089, 1, null]);
  assert.deepEqual(splitBatchKey("2089-5-SW_WEB"), [2089, 5, "SW_WEB"]);
  for (const bad of ["2089-6-PM", "2089-0-PM", "x", null]) assert.equal(splitBatchKey(bad), null);
});

test("resolveTrack: 분야 이름은 대소문자·표기 차이를 넘어 같은 회차 묶음으로 풀린다", () => {
  // 분야 이름이면 그 분야의 1~5차수(오프라인·온라인) 전부. 목록 밖 차수는 결과 파일이 있을 때만 변환한다
  const all = (field: string) => [1, 2, 3, 4, 5].flatMap((n) => [field + (n === 1 ? "" : ` ${n}차수`), field + (n === 1 ? "" : ` ${n}차수`) + " 온라인"]);
  assert.deepEqual(resolveTrack("PM").map((sitting) => sitting.label), all("PM"));
  assert.deepEqual(resolveTrack("pm").map((sitting) => sitting.label), all("PM"));
  assert.deepEqual(resolveTrack("SW(BA)").map((sitting) => sitting.label), all("SW(BA)"));
  assert.deepEqual(resolveTrack("PM").filter((sitting) => sitting.listed).map((sitting) => sitting.label), ["PM", "PM 온라인", "PM 2차수", "PM 2차수 온라인"]);
  for (const unknown of ["BA", "없는분야", "Project Manager"]) assert.deepEqual(resolveTrack(unknown), []);
});

test("SITTINGS·TARGET_FIELDS: Python과 같은 개수와 삽입 순서", () => {
  assert.equal(SITTINGS.size, 54);
  assert.deepEqual([...SITTINGS.keys()].slice(0, 5), ["SW(WEB)", "SW(WEB) 2차수", "SW(WEB) 3차수", "SW(WEB) 4차수", "SW(WEB) 5차수"]);
  assert.deepEqual(TARGET_FIELDS.slice(0, 5), ["SW(WEB)", "SW(APP)", "SW(BA)", "PM", "ERP(FI)"]);
});

test("linkProblem: 링크 형식 규칙(IDNA 포함)", () => {
  const rule = "https://로 시작하고 바로 뒤에 호스트가 오며 공백·역슬래시가 없어야 한다";
  assert.equal(linkProblem("https://example.com/a"), null);
  assert.equal(linkProblem("https://예시.한국/경로"), null);
  assert.equal(linkProblem("https://xn--zzz.com/"), null);
  assert.equal(linkProblem(""), "비어 있다");
  for (const bad of ["http://exa mple.com", "ftp://example.com", "example.com"]) assert.equal(linkProblem(bad), rule);
  assert.equal(linkProblem("https://a..b/"), "호스트는 점으로 나뉜 영문·숫자·하이픈 이름 둘 이상이어야 한다 (예: monito.example.com)");
});

test("별칭: 내장 기본 표를 읽고 분야 키를 접는다", () => {
  const aliases = loadAliases(null);
  assert.deepEqual(aliases.fields.get("SW(APP)"), ["SW(SE)(App 개발)"]);
  assert.deepEqual(aliases.fields.get("SW(WEB)"), ["SW(SE)(Web 개발)"]);
  assert.equal(aliases.fieldName("SW(SE)(Web 개발)"), "SW(WEB)");
  assert.equal(aliases.fieldName("sw(web)"), "SW(WEB)");
  assert.equal(aliases.fieldName("없는 분야"), null);
  assert.equal(fieldKey("  SW (BA) "), "sw(ba)");
  assert.equal(fieldKey("Ｐｍ"), "pm");
  assert.equal(fieldKey(null), "none");
  assert.equal(fieldKey(3), "3");
});
