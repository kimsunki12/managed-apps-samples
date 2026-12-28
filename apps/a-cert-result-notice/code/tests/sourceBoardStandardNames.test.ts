import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildSourceBoard, bundleStatus, supersededFiles, usedFiles, bundleSummary, classify, classifyBundle, explainUnclassified, RESULT_FILES, slotStatus, type SourceFileInfo,
} from "../src/domain/sourceBoard.ts";
import { STD_FIELD_ORDER } from "../src/domain/fields.ts";

// 「기술분야명 표준화 및 결과 파일명 리스트_261026.xlsx」 시트 「표준명별 결과 파일명」 32행을 글자 그대로 옮긴 것.
// 이름만 있는 목록이고 응시자 데이터는 없다. 표준 이름은 quiz_and_essay_results 한 종류만 적혀 있어 results·result_links는 앱이 파생한다
const YEAR = 2026;
const PREFIX = "2026 기술인증제 ";
const STANDARD_ROWS: readonly (readonly [field: string, fileName: string])[] = [
  ["SW(WEB)", "2026 기술인증제 SW(WEB)_1차수_quiz_and_essay_results"],
  ["SW(WEB)", "2026 기술인증제 SW(WEB)_2차수_quiz_and_essay_results"],
  ["SW(APP)", "2026 기술인증제 SW(APP)_1차수_quiz_and_essay_results"],
  ["SW(BA)", "2026 기술인증제 SW(BA)_1차수_quiz_and_essay_results"],
  ["SW(BA)", "2026 기술인증제 SW(BA)_1차수 온라인_quiz_and_essay_results"],
  ["PM", "2026 기술인증제 PM_1차수_quiz_and_essay_results"],
  ["PM", "2026 기술인증제 PM_1차수_온라인_quiz_and_essay_results"],
  ["ERP(FI)", "2026 기술인증제 ERP(FI)_1차수_quiz_and_essay_results"],
  ["ERP(CO)", "2026 기술인증제 ERP(CO)_1차수_quiz_and_essay_results"],
  ["ERP(MM)", "2026 기술인증제 ERP(MM)_1차수_quiz_and_essay_results"],
  ["ERP(SD)", "2026 기술인증제 ERP(SD)_1차수_quiz_and_essay_results"],
  ["ERP(PP)", "2026 기술인증제 ERP(PP)_2차수_quiz_and_essay_results"],
  ["Security(네트워크/클라우드)", "결과 파일 미확보 (추후 공유)"],
  ["Security(보안진단/침투테스트)", "1차수 미실시"],
  ["Security(PC/서버/내부정보)", "2026 기술인증제 SECU(PC서버내부정보)_1차수_quiz_and_essay_results"],
  ["Security(개인정보/컴플라이언스)", "2026 기술인증제 SECU(개인정보컴플라이언스)_1차수_quiz_and_essay_results"],
  ["QA", ""],
  ["TA", ""],
  ["AA", ""],
  ["DBA(Oracle)", "2026 기술인증제 DBA(Oracle)_1차수_quiz_and_essay_results"],
  ["DBA(MSSQL)", "2026 기술인증제 DBA(MSSQL)_1차수_quiz_and_essay_results"],
  ["DA", "2026 기술인증제 DA_1차수_quiz_and_essay_results"],
  ["AI(언어)", "2026 기술인증제 AI(언어)_1차수._quiz_and_essay_results"],
  ["AI(언어)", "2026 기술인증제 AI(언어)_1차수_온라인_quiz_and_essay_results"],
  ["AI(비전)", "2026 기술인증제 AI(비전)_1차수._quiz_and_essay_results"],
  ["AI(MLOps)", "2026 기술인증제 AI(MLOps)_1차수._quiz_and_essay_results"],
  ["DS", "2026 기술인증제 DS_1차수_quiz_and_essay_results"],
  ["DS", "2026 기술인증제 DS_온라인_quiz_and_essay_results"],
  ["DE", "2026 기술인증제 DE_1차수_quiz_and_essay_results"],
  ["Infra", ""],
  ["Cloud", ""],
  ["N/W", ""],
];
const NAMED = STANDARD_ROWS.filter(([, name]) => name.startsWith(PREFIX));
const UNNAMED_FIELDS = STANDARD_ROWS.filter(([, name]) => !name.startsWith(PREFIX)).map(([field]) => field);
const KINDS = [["quiz", "_quiz_and_essay_results"], ["results", "_results"], ["links", "_result_links"]] as const;
const baseOf = (name: string) => name.slice(PREFIX.length, -KINDS[0][1].length);
const info = (names: string[]): SourceFileInfo[] => names.map(name => ({ name }));
const fileNames = NAMED.flatMap(([, name]) => KINDS.map(([, suffix]) => `${PREFIX}${baseOf(name)}${suffix}.xlsx`));

test("the standard list has 27 fields: 24 with a file name, 8 without one", () => {
  assert.equal(NAMED.length, 24);
  assert.deepEqual(UNNAMED_FIELDS, [
    "Security(네트워크/클라우드)", "Security(보안진단/침투테스트)", "QA", "TA", "AA", "Infra", "Cloud", "N/W",
  ]);
  assert.deepEqual([...new Set(STANDARD_ROWS.map(([field]) => field))].sort(), [...STD_FIELD_ORDER].sort());
});

test("all 24 standard names are recognised in all three kinds, with the Contoso tail or without", () => {
  for (const [field, name] of NAMED) {
    const base = baseOf(name);
    for (const [kind, suffix] of KINDS) {
      for (const tail of ["", "_비식별 (1)", " (1)"]) {
        const fileName = `${PREFIX}${base}${suffix}${tail}.xlsx`;
        assert.deepEqual(classify(fileName, YEAR), { kind, field, label: base }, fileName);
      }
    }
  }
});

test("Korean file names typed in decomposed (NFD) form are still recognised", () => {
  for (const [field, name] of NAMED) {
    const hit = classify(`${name.normalize("NFD")}.xlsx`, YEAR);
    assert.equal(hit?.field, field, name);
    assert.equal(hit?.kind, "quiz", name);
  }
});

// Contoso가 2026-11-03에 보낸 실제 결과 55세트(RESULT_FILES)의 세 종류 파일 이름
const REAL_SETS = Object.entries(RESULT_FILES).flatMap(([field, names]) => (Array.isArray(names) ? names.map(name => [field, name] as const) : []));
const realFileNames = REAL_SETS.flatMap(([, base]) => KINDS.map(([, suffix]) => `${PREFIX}${base}${suffix}.xlsx`));

test("the board takes all 55 real sets (165 names) with no unclassified file, and no field is left '파일명 미정'", () => {
  assert.equal(REAL_SETS.length, 55);
  assert.ok(Object.values(RESULT_FILES).every(Array.isArray), "Contoso 목록에 파일명이 없는 분야가 없다");
  const board = buildSourceBoard(info([
    ...realFileNames, "(Contoso) 인사기본사항_20261103.xlsx", "(Contoso)(공유) 전체문항_핵심스킬매핑_261103_최종.xlsx",
  ]), YEAR);
  assert.equal(board.fields.length, 27);
  assert.deepEqual(board.unknown, []);
  assert.deepEqual(board.unclassified, []);
  for (const [field, base] of REAL_SETS) {
    for (const [kind, suffix] of KINDS) assert.deepEqual(classify(`${PREFIX}${base}${suffix}.xlsx`, YEAR), { kind, field, label: base }, base);
  }
  for (const row of board.fields) {
    const monito = row.slots.filter(slot => slot.kind !== "word");
    assert.ok(monito.length >= 3, row.field);
    assert.ok(monito.every(slot => slotStatus(slot) === "완료"), `${row.field}: 결과 파일 3종이 모두 올라온 것으로 보여야 한다`);
    assert.equal(row.status, "일부", `${row.field}: 문항 Word가 아직 없으니 일부`);
  }
  assert.deepEqual(board.counts, { 완료: 0, 일부: 27, 미업로드: 0, 오류: 0, "파일명 미정": 0 });
});

test("a round outside the real list in the 「코드_N차수」 form (N=1~5) gets its own slots; other rounds and spellings are never placed by guessing", () => {
  const generic: [string, string][] = [
    ["2026 기술인증제 QA_1차수_quiz_and_essay_results.xlsx", "QA_1차수"],
    ["2026 기술인증제 TA_3차수_results.xlsx", "TA_3차수"],
    ["2026 기술인증제 Cloud_1차수_quiz_and_essay_results.xlsx", "Cloud_1차수"],
    ["2026 기술인증제 SECU(네트워크클라우드)_1차수_quiz_and_essay_results.xlsx", "SECU(네트워크클라우드)_1차수"],
    ["2026 기술인증제 DA_2차수 온라인_result_links.xlsx", "DA_2차수_온라인"],
  ];
  const guesses: [string, RegExp][] = [
    ["2026 기술인증제 AA_1차수_result_links.xlsx", /「AA」/],
    ["2026 기술인증제 QA_6차수_quiz_and_essay_results.xlsx", /「QA_2차수」/],
    ["2026 기술인증제 SECU(보안진단침투테스트)_0차수_quiz_and_essay_results.xlsx", /「SECU\(보안진단침투테스트\)_2차수」/],
  ];
  const board = buildSourceBoard(info([...generic.map(([name]) => name), ...guesses.map(([name]) => name)]), YEAR);
  for (const [name, label] of generic) {
    assert.equal(classify(name, YEAR)?.label, label, name);
    const field = classify(name, YEAR)!.field!;
    const row = board.fields.find(f => f.field === field)!;
    assert.equal(row.slots.filter(slot => slot.label.startsWith(`${label} · `)).length, 3, name);
    assert.ok(row.slots.some(slot => slot.files.some(f => f.file.name === name)), name);
  }
  assert.equal(board.unknown.length, guesses.length);
  for (const [name, pattern] of guesses) {
    assert.equal(classify(name, YEAR), null, name);
    assert.match(board.unclassified.find(u => u.file.name === name)!.reason, pattern, name);
  }
  assert.equal(board.counts["파일명 미정"], 0);
});

test("spelling that differs from the standard list stays unclassified and the reason lists that field's standard names", () => {
  const cases: [string, string][] = [
    ["2026 기술인증제 AI(언어)_1차수_quiz_and_essay_results.xlsx", "AI(언어)_1차수."],
    ["2026 기술인증제 AI(비전)_1차수_results.xlsx", "AI(비전)_1차수."],
    ["2026 기술인증제 SW(BA)_1차수_온라인_quiz_and_essay_results.xlsx", "SW(BA)_1차수 온라인"],
    ["2026 기술인증제 PM_1차수 온라인_result_links.xlsx", "PM_1차수_온라인"],
    ["2026 기술인증제 DS_1차수_온라인_results.xlsx", "DS_온라인"],
    ["2026 기술인증제 Security(PC서버내부정보)_1차수_quiz_and_essay_results.xlsx", "SECU(PC서버내부정보)_1차수"],
    ["2026 기술인증제 ERP(PP)_6차수_quiz_and_essay_results.xlsx", "ERP(PP)_2차수"],
  ];
  for (const [name, expected] of cases) {
    assert.equal(classify(name, YEAR), null, name);
    const reason = explainUnclassified(name, YEAR);
    assert.ok(reason.includes(`「${expected}」`), `${name} → ${reason}`);
    assert.match(reason, /짐작해 넣지 않습니다/);
  }
});

test("other reasons: temp file, year, missing prefix, missing suffix, case of the tail, unknown field, Word problems, plain junk", () => {
  const reasons: [string, RegExp][] = [
    ["~$2026 기술인증제 PM_1차수_quiz_and_essay_results.xlsx", /임시 파일/],
    ["2025 기술인증제 PM_1차수_quiz_and_essay_results.xlsx", /연도\(2025\).*\(2026\)/],
    ["PM_1차수_quiz_and_essay_results.xlsx", /「2026 기술인증제 」로 시작하지 않습니다/],
    ["2026 기술인증제 PM_1차수_요약.xlsx", /끝이 Monito 결과 파일 형식/],
    ["2026 기술인증제 PM_1차수_Quiz_And_Essay_Results.xlsx", /끝의 대소문자/],
    ["2026 기술인증제 ZZ_9차수_quiz_and_essay_results.xlsx", /「ZZ_9차수」.*에 없는 이름/],
    ["CONTOSO_PM_Set01.pdf", /\.docx만/],
    ["CONTOSO_ZZ_Set01.docx", /코드 「ZZ」/],
    ["CONTOSO_PM_초안.docx", /CONTOSO_<코드>_Set01/],
    ["기타 메모.xlsx", /어느 파일명 형식에도 맞지 않습니다/],
    ["Thumbs.db", /확장자\(\.db\)도 \.xlsx/],
  ];
  for (const [name, pattern] of reasons) {
    assert.equal(classify(name, YEAR), null, name);
    assert.match(explainUnclassified(name, YEAR), pattern, name);
  }
});

test("a mistyped Word code points to the closest known code", () => {
  assert.match(explainUnclassified("CONTOSO_PMM_Set01.docx", YEAR), /가장 비슷한 코드: PM/);
});

test("unknown keeps its old shape and unclassified pairs every file with a reason", () => {
  const board = buildSourceBoard(info(["기타 메모.xlsx", "2026 기술인증제 PM_1차수_quiz_and_essay_results.xlsx", "CONTOSO_ZZ_Set01.docx"]), YEAR);
  assert.deepEqual(board.unknown.map(f => f.name), ["기타 메모.xlsx", "CONTOSO_ZZ_Set01.docx"]);
  assert.deepEqual(board.unclassified.map(u => u.file.name), board.unknown.map(f => f.name));
  assert.ok(board.unclassified.every(u => u.reason.length > 10));
});

// 변환기(backend/convert_real_inputs.py)가 만든 묶음의 파일 이름 9개. live_kit/mock_converted/SW_WEB_2차수 폴더의 목록을 이름만 옮겼다
const CONVERTER_BUNDLE = [
  "01_응시자.xlsx", "02_문항별성적.xlsx", "03_해설지_SW_WEB_2차수.docx", "04_GHR인사.xlsx", "05_신청정보_과거성적.xlsx",
  "06_GHR자격증.xlsx", "07_바이브코딩.xlsx", "08_운영기준표.xlsx", "09_results_대조전용.xlsx",
];
// 목업 생성기(backend/generate_mock_inputs.py)가 만드는 11개: 해설지 3개, 운영 기준표는 _목업전용
const MOCK_BUNDLE = [
  "01_응시자.xlsx", "02_문항별성적.xlsx", "03_해설지_Cloud.docx", "03_해설지_SW개발.docx", "03_해설지_AA.docx", "04_GHR인사.xlsx",
  "05_신청정보_과거성적.xlsx", "06_GHR자격증.xlsx", "07_바이브코딩.xlsx", "08_운영기준표_목업전용.xlsx", "09_results_대조전용.xlsx",
];
const bundleStates = (names: string[]) => buildSourceBoard(info(names), YEAR).bundle.map(slot => `${slot.kind}:${bundleStatus(slot)}:${slot.files.length}`);

test("converter bundle names, stored by the app as <name>.bin, satisfy every role (09 대조 전용 is optional)", () => {
  assert.equal(CONVERTER_BUNDLE.length, 9);
  for (const names of [CONVERTER_BUNDLE, CONVERTER_BUNDLE.map(name => `${name}.bin`)]) {
    const board = buildSourceBoard(info(names), YEAR);
    assert.deepEqual(board.unclassified, []);
    assert.deepEqual(bundleStates(names), [
      "participants:완료:1", "responses:완료:1", "word:완료:1", "hr:완료:1", "applications:완료:1",
      "certificates:완료:1", "vibe:완료:1", "criteria:완료:1", "comparison:완료:1",
    ]);
    assert.deepEqual(bundleSummary(board.bundle), { requiredTotal: 8, requiredDone: 8, missing: [], found: 9, ready: true });
    assert.deepEqual(board.bundle.filter(slot => !slot.required).map(slot => slot.kind), ["comparison"]);
  }
  // 대조 전용(09)이 없어도 필수는 모두 채워진 것
  const withoutComparison = buildSourceBoard(info(CONVERTER_BUNDLE.slice(0, 8).map(name => `${name}.bin`)), YEAR);
  assert.deepEqual(bundleSummary(withoutComparison.bundle).ready, true);
  assert.deepEqual(bundleStates(CONVERTER_BUNDLE.slice(0, 8)).at(-1), "comparison:없음:0");
});

test("mock generator names (해설지 3개·_목업전용) are recognised the same way", () => {
  assert.equal(MOCK_BUNDLE.length, 11);
  const names = MOCK_BUNDLE.map(name => `${name}.bin`);
  const board = buildSourceBoard(info(names), YEAR);
  assert.deepEqual(board.unclassified, []);
  assert.deepEqual(bundleStates(names), [
    "participants:완료:1", "responses:완료:1", "word:완료:3", "hr:완료:1", "applications:완료:1",
    "certificates:완료:1", "vibe:완료:1", "criteria:완료:1", "comparison:완료:1",
  ]);
  assert.equal(bundleSummary(board.bundle).ready, true);
  for (const name of MOCK_BUNDLE) assert.ok(classifyBundle({ name }), name);
});

test("a bundle with 해설지 missing or only part of the Excel files is reported role by role, nothing guessed", () => {
  const board = buildSourceBoard(info(CONVERTER_BUNDLE.filter(name => !name.startsWith("03_") && !name.startsWith("06_")).map(name => `${name}.bin`)), YEAR);
  assert.deepEqual(board.bundle.filter(slot => bundleStatus(slot) === "미업로드").map(slot => slot.kind), ["word", "certificates"]);
  const summary = bundleSummary(board.bundle);
  assert.deepEqual([summary.ready, summary.requiredDone, summary.missing.length], [false, 6, 2]);
});

test("the Contoso standard names keep their own rule with or without .bin and are never taken for a bundle file", () => {
  const bin = realFileNames.map(name => `${name}.bin`);
  const board = buildSourceBoard(info([...bin, "(Contoso) BA_PM_응시자_인사기본사항_비식별_리더여부추가 1.xlsx.bin", "CONTOSO_BA_Set01.docx.bin"]), YEAR);
  assert.deepEqual(board.unclassified, []);
  assert.deepEqual(board.bundle.flatMap(slot => slot.files), []);
  assert.equal(board.fields.find(f => f.field === "SW(BA)")!.status, "완료");
  assert.deepEqual(board.counts, { 완료: 1, 일부: 26, 미업로드: 0, 오류: 0, "파일명 미정": 0 });
  assert.equal(board.common.find(slot => slot.kind === "hr")!.files.length, 1);
});

test("J110: invitation_links도 정오답 링크 칸에 들어가고, 같은 칸에 result_links가 함께 있으면 invitation_links만 쓴다", () => {
  const invitation = "2026 기술인증제 SW(WEB)_5차수_invitation_links.xlsx";
  const old = "2026 기술인증제 SW(WEB)_5차수_result_links.xlsx";
  assert.deepEqual(classify(invitation, YEAR), classify(old, YEAR));
  assert.equal(classify(invitation, YEAR)?.kind, "links");
  const board = buildSourceBoard(info([invitation, old]), YEAR);
  assert.deepEqual(board.unclassified, []);
  const slot = board.fields.flatMap(f => f.slots).find(s => s.files.some(f => f.file.name === invitation))!;
  assert.deepEqual(usedFiles(slot).map(f => f.file.name), [invitation]);
  assert.deepEqual(supersededFiles(slot).map(f => f.file.name), [old]);
  assert.equal(slotStatus(slot), "완료");
  const only = buildSourceBoard(info([old]), YEAR).fields.flatMap(f => f.slots).find(s => s.files.length)!;
  assert.deepEqual(usedFiles(only).map(f => f.file.name), [old]);
  assert.deepEqual(supersededFiles(only), []);
});
