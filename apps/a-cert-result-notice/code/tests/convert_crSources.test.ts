// 변환기 C1 시험: 원본 읽기·파일 찾기(convert_real_inputs.py 136–577)의 엑셀·Word를 읽지 않는 부분.
// 기대값은 Python 원본을 같은 입력으로 돌려 얻은 값이다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ConversionError, MissingFileError } from "../src/engine/convert/errors.ts";
import {
  classifyInput,
  columnLabel,
  emailOf,
  fileDate,
  findFile,
  findHeader,
  few,
  fnmatchCase,
  matchesPattern,
  pickLatest,
  scanInputs,
  sittingFor,
  text,
} from "../src/engine/convert/crSources.ts";
import { state } from "../src/engine/convert/types.ts";
import type { SourceFile } from "../src/engine/convert/types.ts";
import { CORE_SKILLS_EXCLUDE, CORE_SKILLS_PATTERN, MAPPING_PATTERN } from "../src/engine/convert/crConstants.ts";
import { roleOfName } from "../src/engine/convert/crRun.ts";

function file(rel: string): SourceFile {
  return { name: rel.split("/").pop() as string, serverRelativePath: "/" + rel, bytes: new Uint8Array(0) };
}

test("fileDate: 이름 속 마지막 YYMMDD의 ordinal, 없거나 틀리면 0", () => {
  const cases: Array<[string, number]> = [
    ["a_260101.xlsx", 739617],
    ["x_991399_260228", 739675],
    ["x_260230_260101", 739617],
    ["261301", 0],
    ["2601011", 0],
    ["a_210229", 0],
    ["a_200229", 737484],
    ["x_690101", 718798],
    ["x_680101", 754957],
    ["２６０１０１", 0],
    ["٢٦٠١٠١", 0],
    ["abc", 0],
  ];
  for (const [name, expected] of cases) assert.equal(fileDate({ name }), expected, name);
});

test("fnmatchCase / matchesPattern: 대소문자·조합 방식 무시, ~$ 임시 파일 제외", () => {
  assert.equal(fnmatchCase("a[b].xlsx", "a[[]b].xlsx"), true);
  assert.equal(fnmatchCase("d.xlsx", "[!abc]*.xlsx"), true);
  assert.equal(fnmatchCase("a.xlsx", "[!abc]*.xlsx"), false);
  assert.equal(matchesPattern("(회사) 인사기본사항_260101.XLSX", "*인사기본사항*.xlsx"), true);
  assert.equal(matchesPattern("~$x인사기본사항.xlsx", "*인사기본사항*.xlsx"), false);
  assert.equal(matchesPattern("핵심스킬 정의 매핑.xlsx", "*핵심스킬 정의*.xlsx", ["매핑"]), false);
  assert.equal(matchesPattern("핵심스킬 정의.xlsx", "*핵심스킬 정의*.xlsx", ["매핑"]), true);
  assert.equal(matchesPattern("ß.xlsx", "ss*"), true);
  assert.equal(matchesPattern("abc", "*", ["B"]), false);
});

test("matchesPattern · findFile · roleOfName: 핵심스킬 정의는 띄어쓰기와 상관없이 찾고 매핑과 섞이지 않는다 (J113 Contoso 12/2 실제 이름)", () => {
  const realCore = "핵심스킬정의_261026_최종_1202.xlsx";
  const realMapping = "문항_핵심스킬매핑_261110_최종_1202.xlsx";
  const cases: Array<[string, "core" | "mapping" | null]> = [
    [realCore, "core"],
    ["(Contoso)(공유)기술분야별 핵심스킬 정의_261026.xlsx", "core"],
    [realCore.normalize("NFD"), "core"],
    [realMapping, "mapping"],
    ["문항_핵심스킬 매핑_261110.xlsx", "mapping"],
    ["핵심스킬 정의 매핑.xlsx", null],
    ["'26년 기술인증제_핵심스킬정의.xlsx", null],
    [`~$${realCore}`, null],
  ];
  for (const [name, role] of cases) {
    assert.equal(matchesPattern(name, CORE_SKILLS_PATTERN, CORE_SKILLS_EXCLUDE), role === "core", name);
    assert.equal(matchesPattern(name, MAPPING_PATTERN), role === "mapping", name);
    assert.equal(roleOfName(name), role, name);
  }
  const files = [file(`받은자료/${realCore}`), file(`받은자료/${realMapping}`), file("받은자료/'26년 기술인증제_핵심스킬정의.xlsx")];
  assert.equal(findFile(files, CORE_SKILLS_PATTERN, "핵심스킬 정의", CORE_SKILLS_EXCLUDE).name, realCore);
  assert.equal(findFile(files, MAPPING_PATTERN, "핵심스킬 매핑").name, realMapping);
});

test("few·findHeader·columnLabel·emailOf·text", () => {
  assert.equal(few(["b", "a", "c"]), "「a」, 「b」, 「c」");
  assert.equal(few(["가", "나", "다", "라"], 3), "「가」, 「나」, 「다」 등");
  assert.equal(few([]), "");
  assert.equal(few(["10", "9", "2"], 2), "「10」, 「2」 등");
  assert.equal(findHeader(["이메일 주소", "이메일", "x"], ["이메일"]), "이메일");
  assert.equal(findHeader(["전자 메일 주소(필수)", "성명"], ["전자메일주소", "전자 메일 주소"]), "전자 메일 주소(필수)");
  assert.equal(findHeader(["a", "b"], ["c"]), null);
  assert.equal(findHeader(["", "x"], [""]), null);
  assert.equal(columnLabel("이메일", ["이메일"]), "이메일");
  assert.equal(columnLabel("email", ["이메일"]), "email(열 이름 「이메일」)");
  assert.equal(emailOf(null), "");
  assert.equal(emailOf("  Foo@Bar.COM "), "foo@bar.com");
  assert.equal(text("  가 \u00a0 나 "), "가 나");
  assert.equal(text(null), "");
});

test("pickLatest / findFile: 날짜가 가장 최신인 파일, 같은 날짜면 뒤쪽, 못 찾으면 안내", () => {
  const files = [file("(회사) 인사기본사항_260101.xlsx"), file("(회사) 인사기본사항_260401.xlsx"), file("(회사) 인사기본사항_260301.xlsx")];
  const passed: Array<[string, string]> = [];
  const chosen = pickLatest(files, "인사기본사항", passed);
  assert.equal(chosen.name, "(회사) 인사기본사항_260401.xlsx");
  assert.deepEqual(passed.map(([name]) => name), ["(회사) 인사기본사항_260101.xlsx", "(회사) 인사기본사항_260301.xlsx"]);
  assert.match(passed[0][1], /^인사기본사항: 같은 종류가 여럿이라 이름 속 날짜\(YYMMDD\)가 가장 최신인 「\(회사\) 인사기본사항_260401\.xlsx」을 썼다$/);
  assert.equal(pickLatest([files[0]], "x").name, files[0].name);
  assert.throws(() => pickLatest([], "x"));

  assert.equal(findFile(files, "*인사기본사항*.xlsx", "인사 파일").name, "(회사) 인사기본사항_260401.xlsx");
  assert.throws(
    () => findFile([], "*a*.xlsx", "라벨", [], "--opt"),
    (error: unknown) =>
      error instanceof MissingFileError &&
      error.message ===
        "라벨: 입력 폴더에서 이름이 「*a*.xlsx」인 파일을 찾지 못했습니다 (입력 폴더 1곳에서 파일 0개를 확인했습니다; 폴더가 비어 있습니다). 하위 폴더까지 찾으니 --input-dir 경로가 맞는지 확인해 주세요. 다른 곳에 있으면 --opt으로 직접 지정할 수 있습니다.",
  );
  assert.throws(() => findFile(files, "*없는패턴*.xlsx", "라벨"), MissingFileError);
});

test("sittingFor: 표준 차수 이름이 아니면 변환 오류", () => {
  assert.equal(sittingFor("PM").label, "PM");
  assert.throws(
    () => sittingFor("없는 차수"),
    (error: unknown) => error instanceof ConversionError && error.message.startsWith("「없는 차수」은(는) 표준 차수 이름이 아닙니다 (표준 이름: SW(WEB), "),
  );
});

test("scanInputs / classifyInput: 이름만으로 결과 파일·Word·기타를 가른다", () => {
  const saved = state.year;
  state.year = 2087;
  try {
    const names = [
      "(회사) 인사기본사항_260101.xlsx",
      "2026 기술인증제 PM_1차수_quiz_and_essay_results.xlsx",
      "2087 기술인증제 PM_1차수_quiz_and_essay_results_비식별 (1).xlsx",
      "2087 기술인증제 PM_1차수_results_비식별 (1).xlsx",
      "sub/2087 기술인증제 PM_1차수_results_비식별 (1).xlsx",
      "2087 기술인증제 PM_1차수_results_비식별.csv",
      "CONTOSO_PM_Set01_V3.0.docx",
      "CONTOSO_ZZ_Set01.docx",
      "CONTOSO_PM_Set1.pdf",
      "notes.txt",
      "out/출력.xlsx",
      "~$임시.xlsx",
      "정리본.xlsx",
    ];
    const roots = names.map(file);
    const inventory = scanInputs(roots, [], ["/out"]);
    assert.equal(inventory.scanned, 12);
    assert.equal(inventory.temp, 1);
    assert.deepEqual(inventory.unrelated, ["CONTOSO_PM_Set1.pdf", "notes.txt"]);
    assert.deepEqual([...inventory.monito.keys()], ["PM_1차수\u0000quiz", "PM_1차수\u0000results"]);
    assert.deepEqual(inventory.monito.get("PM_1차수\u0000results")?.map((item) => item.serverRelativePath), ["/2087 기술인증제 PM_1차수_results_비식별 (1).xlsx", "/sub/2087 기술인증제 PM_1차수_results_비식별 (1).xlsx"]);
    assert.deepEqual([...(inventory.word.get("PM") ?? new Map()).keys()], ["01"]);
    assert.match(inventory.outOfRule.find(([name]) => name.startsWith("2026 "))?.[1] ?? "", /^파일명 앞의 연도\(2026\)가 이 회차의 연도\(2087\)와 다릅니다\./);
    assert.match(inventory.outOfRule.find(([name]) => name.endsWith(".csv"))?.[1] ?? "", /^이름은 표준 이름\(2087 기술인증제 PM_1차수_results\.xlsx\)과 맞지만 확장자가 \.xlsx가 아니다\./);
    assert.match(inventory.outOfRule.find(([name]) => name === "CONTOSO_ZZ_Set01.docx")?.[1] ?? "", /^문항 Word 코드 「ZZ」는 표준 코드가 아닙니다\./);

    const single = { monito: new Map(), word: new Map(), outOfRule: [], unused: [], unrelated: [], temp: 0, scanned: 0, superseded: [] };
    classifyInput(single, file("~$임시.xlsx"));
    assert.deepEqual(single.outOfRule, [["~$임시.xlsx", "Office가 파일을 열어 둘 때 만드는 임시 파일(~$)입니다. 열어 둔 파일을 닫으면 사라지고 변환에는 쓰이지 않습니다."]]);
    assert.equal(single.temp, 0);
  } finally {
    state.year = saved;
  }
});

test("scanInputs: J110 같은 차수에 invitation_links와 result_links가 함께 있으면 invitation_links만 쓰고 result_links는 쓰지 않은 파일로 알린다", () => {
  const saved = state.year;
  state.year = 2026;
  try {
    const inventory = scanInputs([
      file("2026 기술인증제 PM_1차수_result_links.xlsx"),
      file("2026 기술인증제 PM_1차수_invitation_links.xlsx"),
      file("2026 기술인증제 PM_1차수_온라인_result_links.xlsx"),
    ], [], []);
    assert.deepEqual(inventory.monito.get("PM_1차수\u0000links")?.map((item) => item.name), ["2026 기술인증제 PM_1차수_invitation_links.xlsx"]);
    assert.deepEqual(inventory.monito.get("PM_1차수_온라인\u0000links")?.map((item) => item.name), ["2026 기술인증제 PM_1차수_온라인_result_links.xlsx"]);
    assert.deepEqual(inventory.superseded, [["2026 기술인증제 PM_1차수_result_links.xlsx",
      "Monito 정오답 링크(invitation_links · result_links): 같은 차수에 invitation_links 파일(2026 기술인증제 PM_1차수_invitation_links.xlsx)이 있어 그 파일을 썼다"]]);
  } finally {
    state.year = saved;
  }
});
