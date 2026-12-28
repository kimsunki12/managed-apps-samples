// 변환기 B2 시험: 핵심스킬 정의(core_skill_definitions.py)의 순수 함수와 원본 명세 검증(process_inputs.verify_source_manifest).
// 기대값은 Python 원본을 같은 입력으로 돌려 얻은 값이다. (xlsx를 읽는 경로는 xlsxRead 쪽 시험에서 다룬다.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  CoreSkillDefinitionError,
  DEFINITION_FIELDS,
  FIELD_COUNT,
  FLAT_COLUMNS,
  STANDARD_FIELDS,
  chartLabel,
  cleanName,
  compareSkillNames,
  compareMappingSkillNames,
  componentLabel,
  definitionField,
  findSkill,
  labelLength,
  mappingSkillsForStandardField,
  nameKey,
  parseCoreSkillWorkbook,
  pyCasefold,
  pyReprStr,
  skillNamesForStandardField,
  skillsForStandardField,
  standardEntry,
  toFlatRows,
  usesMappingSkills,
} from "../src/engine/convert/coreSkillDefinitions.ts";
import type { Catalog, Component } from "../src/engine/convert/coreSkillDefinitions.ts";
import {
  DEFAULT_VIBE_TRACKS,
  InputError,
  LEGACY_VIBE_TRACKS,
  RULES_FILE,
  VIBE_MAX,
  verifySourceManifest,
} from "../src/engine/convert/processInputs.ts";
import type { Workbook } from "../src/engine/convert/types.ts";

function comp(name: string, row: number | null, note = "", description = "", source = "bullet", label = ""): Component {
  return { name, note, description, source, row, label };
}

function sampleCatalog(): Catalog {
  return {
    schemaVersion: "contoso-core-skills-v1",
    source: "t.xlsx",
    fields: [
      {
        field: "SW(SE)",
        skills: [
          { name: "공통 스킬", optional: false, group: null, components: [comp("구성 가", 2, "부연", "설명 가"), comp("구성 나", 3)] },
          { name: "웹 기반 개발자(SQL)", optional: true, group: null, components: [comp("웹 구성", 4, "", "", "skill")] },
          { name: "앱기반 개발자", optional: true, group: null, components: [comp("앱 구성", 5)] },
        ],
        choice: { kind: "skill", group: null, options: ["웹 기반 개발자(SQL)", "앱기반 개발자"] },
      },
      {
        field: "PM",
        skills: [{ name: "프로젝트 관리", optional: false, group: null, components: [comp("계획", null)] }],
        choice: null,
      },
    ],
    standardFields: STANDARD_FIELDS.map(([standard, field, option]) => ({ standard, field, option })),
    overview: [],
    warnings: [],
  };
}

function codeOf(fn: () => unknown): { code: string; message: string } {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof CoreSkillDefinitionError, String(error));
    return { code: error.code, message: error.message };
  }
  return assert.fail("예외가 나야 합니다");
}

test("상수: 정의 분야 16개, 표준 분야명 27개", () => {
  assert.equal(FIELD_COUNT, 16);
  assert.equal(DEFINITION_FIELDS.length, 16);
  assert.equal(STANDARD_FIELDS.length, 27);
  assert.deepEqual(DEFINITION_FIELDS.slice(0, 3), ["DS", "DE", "SW(SE)"]);
  assert.deepEqual([...FLAT_COLUMNS], ["기술분야", "핵심스킬", "선택구분", "선택묶음", "구성요소", "구성요소부연", "세부설명", "구성요소출처", "원본행", "구성요소표시명"]);
});

test("name_key: 공백 제거 · 순번 접두 제거 · NFKC · 소문자(전체 케이스폴딩)", () => {
  assert.deepEqual(
    ["  1. 데이터 　분석 ", "ＡＢＣ　def", "Ⅳ. ΑΣ", "ǅ", "①스킬", "SW(WEB)"].map(nameKey),
    ["데이터분석", "abcdef", "iv.ασ", "dž", "스킬", "sw(web)"],
  );
});

test("casefold: 끝 시그마·합자·체로키가 Python과 같다", () => {
  assert.equal(pyCasefold("\u0391\u03a3 \u039f\u0394\u039f\u03a3 \u00df \u01f0 \u1f88"), "\u03b1\u03c3 \u03bf\u03b4\u03bf\u03c3 ss j\u030c \u1f00\u03b9");
  assert.equal(pyCasefold("\ufb03 \u03c2 \u1e9e"), "ffi \u03c3 ss");
  assert.equal(pyCasefold("\u13a0"), "\u13a0");
  assert.equal(pyCasefold("\uab70"), "\u13a0");
});

test("clean_name: 전각→반각 · 공백 정리 · 제로폭 제거 · 순번 접두 제거 · None→빈 문자열", () => {
  assert.deepEqual(
    ["  1. 데이터 　분석 ", "ＡＢＣ　def", "3) 가나", "10) 가", "a\u200bb  c", null].map(cleanName),
    ["데이터 분석", "ABC def", "가나", "가", "ab c", ""],
  );
});

test("label_length · chart_label", () => {
  assert.deepEqual(["가 나 다", "SW(WEB) 개발 테스트", "1. 가나다라마바사아자차카", "😀 가"].map(labelLength), [3, 12, 11, 2]);
  assert.deepEqual(
    ["가나다", "가나다라마바사아자차카타파하", "1. 가 나", "😀😀😀😀😀😀😀😀😀😀😀😀"].map(chartLabel),
    ["가나다", "가나다라마바사아자차카타파하", "가 나", "😀😀😀😀😀😀😀😀😀😀😀😀"],
  );
});

test("repr: Python repr(str)와 같은 따옴표 선택 · 이스케이프", () => {
  assert.deepEqual(
    ["abc", "it's", 'say "hi"', "both ' and \"", "탭\t줄\n", "\x00\u200b\u00a0", "😀", "\u{10ffff}"].map(pyReprStr),
    ["'abc'", "\"it's\"", "'say \"hi\"'", "'both \\' and \"'", "'탭\\t줄\\n'", "'\\x00\\u200b\\xa0'", "'😀'", "'\\U0010ffff'"],
  );
});

test("standard_entry: 정확히 같은 이름 · 공백 차이 무시 · 모르는 이름은 STANDARD_FIELD_UNKNOWN", () => {
  const catalog = sampleCatalog();
  assert.deepEqual(standardEntry(catalog, "SW(WEB)"), { standard: "SW(WEB)", field: "SW(SE)", option: "웹 기반 개발자(SQL)" });
  assert.deepEqual(standardEntry(catalog, " SW (APP) "), { standard: "SW(APP)", field: "SW(SE)", option: "앱기반 개발자" });
  const error = codeOf(() => standardEntry(catalog, "없는분야"));
  assert.equal(error.code, "STANDARD_FIELD_UNKNOWN");
  assert.ok(error.message.startsWith("표준 분야명 「없는분야」을(를) 알 수 없습니다. 표준 분야명: SW(WEB), SW(APP), SW(BA), PM, ERP(FI)"));
  assert.ok(error.message.endsWith("DS, DE, Infra, Cloud, N/W"));
});

test("definition_field · skills_for_standard_field: 공통 스킬 + 선택한 옵션 1개, 복사본, 없는 분야는 FIELD_UNKNOWN", () => {
  const catalog = sampleCatalog();
  assert.deepEqual(skillNamesForStandardField(catalog, "SW(WEB)"), ["공통 스킬", "웹 기반 개발자(SQL)"]);
  assert.deepEqual(skillNamesForStandardField(catalog, "SW(APP)"), ["공통 스킬", "앱기반 개발자"]);
  assert.deepEqual(skillNamesForStandardField(catalog, "PM"), ["프로젝트 관리"]);
  assert.deepEqual(codeOf(() => skillsForStandardField(catalog, "SW(BA)")), { code: "FIELD_UNKNOWN", message: "정의 분야 「SW(BA)」을(를) 알 수 없습니다." });
  assert.equal(definitionField(catalog, "PM").field, "PM");
  const copy = skillsForStandardField(catalog, "PM");
  copy[0].components[0].name = "바뀜";
  assert.equal(catalog.fields[1].skills[0].components[0].name, "계획");
  assert.equal(findSkill(catalog, "SW(WEB)", "1. 공통스킬")?.name, "공통 스킬");
  assert.equal(findSkill(catalog, "SW(WEB)", "앱기반 개발자"), null);
});

test("compare_skill_names: 일치 · 정의에 없음(입력 순서·중복 제외) · 문항 없음", () => {
  const catalog = sampleCatalog();
  assert.deepEqual(
    compareSkillNames(catalog, "SW(WEB)", ["1. 공통스킬", "웹 기반 개발자(SQL)", "없는 스킬", "없는 스킬", "앱기반 개발자"]),
    { matched: ["공통 스킬", "웹 기반 개발자(SQL)"], notInDefinition: ["없는 스킬", "앱기반 개발자"], withoutQuestions: [] },
  );
  assert.deepEqual(compareSkillNames(catalog, "PM", []), { matched: [], notInDefinition: [], withoutQuestions: ["프로젝트 관리"] });
});

test("to_flat_rows: 구성요소 1개당 1행, 선택 스킬만 선택구분 표시", () => {
  const rows = toFlatRows(sampleCatalog());
  assert.equal(rows.length, 5);
  assert.deepEqual(Object.keys(rows[0]), [...FLAT_COLUMNS]);
  assert.deepEqual(rows[0], {
    기술분야: "SW(SE)", 핵심스킬: "공통 스킬", 선택구분: "", 선택묶음: "", 구성요소: "구성 가", 구성요소부연: "부연", 세부설명: "설명 가", 구성요소출처: "bullet", 원본행: 2,
    구성요소표시명: "",
  });
  assert.deepEqual(rows.map((row) => row.선택구분), ["", "", "스킬", "스킬", ""]);
  assert.deepEqual(rows.map((row) => row.원본행), [2, 3, 4, 5, null]);
  assert.equal(rows[2].구성요소출처, "skill");
});

// ── J113 (Contoso 12/2 메일 1번): 매핑 C열의 구성요소 표시명 ──

test("component_label: 마지막 줄이 괄호 줄이면 괄호 안, 아니면 글머리 뒤 첫 줄의 콜론 앞 (Python과 같은 값)", () => {
  assert.deepEqual(
    ["ㆍ프로세스 모델링: AS-IS/TO-BE 프로세스 설계", "ㆍ요구사항 정의 및 분석\n- 이해관계자 요구 수집\n(요구사항 분석)", "DBMS 이해 및 활용\n（DBMS）",
      "ㆍ생성형 AI 기본 이해：프롬프트 작성", "", null, "1. 일정관리:WBS 작성"].map(componentLabel),
    ["프로세스 모델링", "요구사항 분석", "DBMS", "생성형 AI 기본 이해", "", "", "일정관리"],
  );
});

test("uses_mapping_skills: PM · SW(BA) · DA · ERP 5개 모듈의 2026년만 (공백 · 대소문자 무시, 연도는 정수 글자도 받는다)", () => {
  const cases: [string, unknown][] = [["PM", 2026], ["sw (ba)", "2026"], ["ERP(MM)", 2026.0], ["ERP(MM)", 2025], ["SW(WEB)", 2026], ["PM", "x"], ["DA", null]];
  assert.deepEqual(cases.map(([field, year]) => usesMappingSkills(field, year)), [true, true, true, false, false, false, false]);
});

function baCatalog(): Catalog {
  const catalog = sampleCatalog();
  catalog.fields.push({
    field: "SW(BA)",
    skills: [
      { name: "업무 컨설팅", optional: false, group: null, components: [comp("사업화 전략 수립", 10, "", "전략 설명", "bullet", "사업화 전략")] },
      {
        name: "방법론 및 프로세스 모델링 분석", optional: false, group: null,
        components: [
          comp("개발방법론", 11, "", "방법론 설명", "bullet", "방법론 분석"),
          comp("AS-IS 분석", 12, "", "모델링 설명", "bullet", "프로세스 모델링"),
          comp("TO-BE 설계", 12, "", "모델링 설명", "bullet", "프로세스 모델링"),
          comp("업무 흐름도", 13, "", "흐름 설명", "plain", "업무 컨설팅"),
          comp("스킬 칸 구성요소", 14, "", "", "skill", "스킬 칸"),
          comp("다른 행 모델링", 15, "", "다른 모델링 설명", "bullet", "프로세스 모델링"),
        ],
      },
    ],
    choice: null,
  });
  return catalog;
}

test("mapping_skills_for_standard_field: 정의 행 순서, 표시명은 그 행 구성요소만, 핵심스킬명이 이기고 같은 표시명은 합친다, 복사본", () => {
  const catalog = baCatalog();
  const entries = mappingSkillsForStandardField(catalog, "SW(BA)");
  assert.deepEqual(
    entries.map((entry) => [entry.name, entry.kind, entry.skill, entry.row, entry.components.map((component) => component.name)]),
    [
      ["업무 컨설팅", "skill", "업무 컨설팅", 10, ["사업화 전략 수립"]],
      ["사업화 전략", "component", "업무 컨설팅", 10, ["사업화 전략 수립"]],
      ["방법론 및 프로세스 모델링 분석", "skill", "방법론 및 프로세스 모델링 분석", 11,
        ["개발방법론", "AS-IS 분석", "TO-BE 설계", "업무 흐름도", "스킬 칸 구성요소", "다른 행 모델링"]],
      ["방법론 분석", "component", "방법론 및 프로세스 모델링 분석", 11, ["개발방법론"]],
      ["프로세스 모델링", "component", "방법론 및 프로세스 모델링 분석", 12, ["AS-IS 분석", "TO-BE 설계", "다른 행 모델링"]],
    ],
  );
  entries[1].components[0].name = "바뀜";
  assert.equal(catalog.fields[2].skills[0].components[0].name, "사업화 전략 수립");
});

test("compare_mapping_skill_names: 핵심스킬명 · 표시명 모두 받고, 이름도 표시명도 안 쓰인 핵심스킬만 문항 없음", () => {
  const catalog = baCatalog();
  assert.deepEqual(compareMappingSkillNames(catalog, "SW(BA)", ["프로세스모델링", "방법론 분석", "스킬 칸", "프로세스 모델링"]), {
    matched: ["방법론 분석", "프로세스 모델링"], notInDefinition: ["스킬 칸"], withoutQuestions: ["업무 컨설팅"],
  });
  assert.deepEqual(compareMappingSkillNames(catalog, "SW(BA)", ["업무 컨설팅"]).withoutQuestions, ["방법론 및 프로세스 모델링 분석"]);
});

test("parse: 상세 시트가 없으면 SHEET_MISSING, 메시지는 원본과 같다", () => {
  const emptySheet = { title: "개요", maxRow: 0, maxColumn: 0, mergedRanges: [], cellValue: () => null, iterRows: () => [] };
  const workbook = {
    sheetnames: ["개요", "다른시트"],
    worksheets: [emptySheet],
    sheet: () => emptySheet,
    close() {},
  } as unknown as Workbook;
  assert.deepEqual(codeOf(() => parseCoreSkillWorkbook(workbook, "t.xlsx")), {
    code: "SHEET_MISSING",
    message: "시트 「기술분야별 핵심스킬 정의」이(가) 없습니다. 파일에 있는 시트: 개요, 다른시트",
  });
});

// ── processInputs ──
function sha(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
function sourceFile(name: string, text: string) {
  return { name, serverRelativePath: `/x/${name}`, bytes: new TextEncoder().encode(text) };
}
function entry(file: { name: string; bytes: Uint8Array }) {
  return { fileName: file.name, sha256: sha(file.bytes), size: file.bytes.length };
}
function inputCode(fn: () => unknown): { code: string; detail: string } {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof InputError, String(error));
    return { code: error.code, detail: error.message };
  }
  return assert.fail("예외가 나야 합니다");
}

test("process_inputs 상수", () => {
  assert.deepEqual([...DEFAULT_VIBE_TRACKS], ["SW(WEB)", "SW(APP)", "AA"]);
  assert.deepEqual([...LEGACY_VIBE_TRACKS], ["SW개발"]);
  assert.equal(VIBE_MAX, 20);
  assert.equal(RULES_FILE, "contoso-rules.json");
});

test("verify_source_manifest: 일치하면 통과, 바이트·누락·초과·크기·해시 불일치는 같은 코드와 문구", () => {
  const a = sourceFile("가.xlsx", "abc");
  const b = sourceFile("B.docx", "defg");
  const manifest = [entry(a), entry(b)];
  verifySourceManifest([a, b], manifest);
  verifySourceManifest([b, a], manifest);

  const flipped = { ...a, bytes: Uint8Array.from(a.bytes, (v, i) => (i === 0 ? v ^ 1 : v)) };
  assert.deepEqual(inputCode(() => verifySourceManifest([flipped, b], manifest)), { code: "SOURCE_HASH_MISMATCH", detail: "가.xlsx: 원본 SHA256이 업로드 명세와 다릅니다." });
  assert.deepEqual(inputCode(() => verifySourceManifest([a, { ...b, name: "b.docx" }], manifest)), { code: "SOURCE_FILE_SET_MISMATCH", detail: "B.docx: 원본 파일명이 업로드 명세와 다릅니다." });
  assert.deepEqual(inputCode(() => verifySourceManifest([a], manifest)), { code: "SOURCE_FILE_SET_MISMATCH", detail: "다운로드한 원본 파일 목록이 업로드 명세와 다릅니다." });
  assert.deepEqual(inputCode(() => verifySourceManifest([a, b, sourceFile("c.txt", "x")], manifest)), { code: "SOURCE_FILE_SET_MISMATCH", detail: "다운로드한 원본 파일 목록이 업로드 명세와 다릅니다." });
  assert.deepEqual(inputCode(() => verifySourceManifest([a, b], [entry(a), { ...entry(b), size: 5 }])), { code: "SOURCE_SIZE_MISMATCH", detail: "B.docx: 원본 파일 크기가 업로드 명세와 다릅니다." });
  assert.deepEqual(inputCode(() => verifySourceManifest([a, b], [entry(a), { ...entry(b), sha256: "0".repeat(64) }])), { code: "SOURCE_HASH_MISMATCH", detail: "B.docx: 원본 SHA256이 업로드 명세와 다릅니다." });
  assert.deepEqual(inputCode(() => verifySourceManifest([a, sourceFile("가.XLSX", "abc")], manifest)), {
    code: "DUPLICATE_SOURCE_FILE",
    detail: "다운로드한 원본 파일명이 대소문자만 다르게 중복됩니다.",
  });
});

test("verify_source_manifest: 명세 형식 오류", () => {
  const a = sourceFile("a.xlsx", "abc");
  assert.deepEqual(inputCode(() => verifySourceManifest([a], [])), { code: "INVALID_SOURCE_MANIFEST", detail: "원본 파일 명세 배열이 필요합니다." });
  assert.deepEqual(inputCode(() => verifySourceManifest([a], ["x"])), { code: "INVALID_SOURCE_MANIFEST", detail: "원본 파일 명세의 항목 형식이 잘못되었습니다." });
  assert.deepEqual(inputCode(() => verifySourceManifest([a], [{ ...entry(a), fileName: "..\\a.xlsx" }])), {
    code: "INVALID_SOURCE_MANIFEST",
    detail: "원본 파일명은 임시 파일이나 경로가 아닌 실제 파일명이어야 합니다.",
  });
  assert.deepEqual(inputCode(() => verifySourceManifest([a], [{ ...entry(a), size: 0 }])), { code: "INVALID_SOURCE_MANIFEST", detail: "a.xlsx: 실제 SHA256과 파일 크기가 필요합니다." });
  assert.deepEqual(inputCode(() => verifySourceManifest([a], [{ ...entry(a), size: 10_000_000 }])), { code: "SOURCE_FILE_TOO_LARGE", detail: "a.xlsx: 현재 원본 업로드 범위는 파일당 10 MB 미만입니다." });
  // 10 MB 바로 아래는 크기 한도를 지나 실제 크기 대조에서 걸린다(J97: 5 MB → 10 MB)
  assert.equal(inputCode(() => verifySourceManifest([a], [{ ...entry(a), size: 9_999_999 }])).code, "SOURCE_SIZE_MISMATCH");
  assert.deepEqual(inputCode(() => verifySourceManifest([a], [entry(a), { ...entry(a), fileName: "A.XLSX" }])), { code: "DUPLICATE_SOURCE_FILE", detail: "A.XLSX: 원본 파일명이 중복됩니다." });
});
