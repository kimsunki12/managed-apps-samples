import { test } from "node:test";
import assert from "node:assert/strict";
import { strToU8, zipSync } from "fflate";
import { readXlsxHeaders } from "../src/data/xlsxHeaders.ts";
import {
  buildSourceBoard, bundleStatus, bundleSummary, classify, classifyBundle, headerErrors, slotStatus, stripBin, type BundleKind, type SourceFileInfo,
} from "../src/domain/sourceBoard.ts";

/** 공유 문자열·인라인 문자열을 섞은 최소 xlsx. moreSheets는 첫 시트 뒤에 이름만 있는 시트(변환 묶음의 Meta 등) */
function xlsx(headers: string[], sheetName = "Sheet1", moreSheets: string[] = []): Uint8Array {
  const cells = headers.map((h, i) => i % 2
    ? `<c r="${String.fromCharCode(65 + i)}1" t="inlineStr"><is><t>${h}</t></is></c>`
    : `<c r="${String.fromCharCode(65 + i)}1" t="s"><v>${i / 2}</v></c>`).join("");
  const shared = headers.filter((_, i) => i % 2 === 0).map(h => `<si><r><t>${h.slice(0, 1)}</t></r><r><t>${h.slice(1)}</t></r></si>`).join("");
  return zipSync({
    "xl/workbook.xml": strToU8(`<workbook><sheets><sheet name="${sheetName}" sheetId="1" r:id="rId1"/>${moreSheets.map((name, i) => `<sheet name="${name}" sheetId="${i + 2}" r:id="rId${i + 2}"/>`).join("")}</sheets></workbook>`),
    "xl/_rels/workbook.xml.rels": strToU8(`<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`),
    "xl/sharedStrings.xml": strToU8(`<sst>${shared}</sst>`),
    "xl/worksheets/sheet1.xml": strToU8(`<worksheet><sheetData><row r="1">${cells}</row><row r="2"><c r="A2"><v>1</v></c></row></sheetData></worksheet>`),
  });
}
const file = (name: string, headers?: string[]): SourceFileInfo => ({ name, headers });
const PM = "2026 기술인증제 PM_1차수";
const quiz = ["내부 응시번호", "이름", "이메일", "상태", "[점수] - 변경통제"];
const results = ["순위", "이메일", "시작시간", "총점", "원점수"];
const links = ["이름", "이메일", "URL"];

test("xlsx header reader joins shared-string runs and inline strings", () => {
  const read = readXlsxHeaders(xlsx(["이메일", "상태", "[점수] - 변경통제 & 기준선"], "BA_PM_인사_자격사항"));
  assert.deepEqual(read.sheets, ["BA_PM_인사_자격사항"]);
  assert.deepEqual(read.headers, ["이메일", "상태", "[점수] - 변경통제 & 기준선"]);
  assert.throws(() => readXlsxHeaders(strToU8("not a zip")), /열리지 않습니다/);
});

/** 첫 행이 주어진 칸 XML 그대로인 xlsx (칸 주소를 마음대로 넣어 본다) */
function xlsxRow(cells: string): Uint8Array {
  return zipSync({
    "xl/workbook.xml": strToU8(`<workbook><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    "xl/_rels/workbook.xml.rels": strToU8(`<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`),
    "xl/worksheets/sheet1.xml": strToU8(`<worksheet><sheetData><row r="1">${cells}</row></sheetData></worksheet>`),
  });
}

test("xlsx header reader: 칸 주소는 Excel 최대 열(XFD = 16384)까지 받고, 넘으면 빈 칸을 채우지 않고 읽을 수 있는 오류를 낸다 (검토 D S1)", () => {
  const last = readXlsxHeaders(xlsxRow(`<c r="A1" t="inlineStr"><is><t>첫</t></is></c><c r="XFD1" t="inlineStr"><is><t>끝</t></is></c>`));
  assert.equal(last.headers.length, 16384);
  assert.equal(last.headers[0], "첫");
  assert.equal(last.headers[16383], "끝");
  for (const ref of ["XFE1", "ZZZZZZZZ1", `${"Z".repeat(400)}1`]) {
    const started = Date.now();
    assert.throws(() => readXlsxHeaders(xlsxRow(`<c r="${ref}" t="inlineStr"><is><t>x</t></is></c>`)), (error: Error) => {
      assert.match(error.message, /최대 열\(XFD, 16384번째\)을 넘습니다/);
      assert.ok(error.message.length < 200, "칸 주소가 길어도 오류 문장은 짧다");
      return true;
    }, ref);
    assert.ok(Date.now() - started < 1000, `${ref}: 빈 칸을 채우지 않고 바로 멈춘다`);
  }
});

test("file names map to field and kind, longest Contoso base name first", () => {
  assert.deepEqual(classify(`${PM}_quiz_and_essay_results_비식별 (1).xlsx`, 2026), { kind: "quiz", field: "PM", label: "PM_1차수" });
  assert.deepEqual(classify(`${PM}_온라인_results.xlsx`, 2026), { kind: "results", field: "PM", label: "PM_1차수_온라인" });
  assert.deepEqual(classify(`${PM}_result_links_비식별 (1).xlsx`, 2026), { kind: "links", field: "PM", label: "PM_1차수" });
  assert.deepEqual(classify("CONTOSO_BA_Set01_V3.0 (1).docx", 2026), { kind: "word", field: "SW(BA)" });
  assert.equal(classify("(Contoso) BA_PM_응시자_인사기본사항_비식별_리더여부추가 1.xlsx", 2026)?.kind, "hr");
  assert.equal(classify("메모.txt", 2026), null);
});

test("인사기본사항_261026 파일명·헤더(사번 열 없음, 이메일 열 = 전자 메일 주소)는 인사 파일로 통과한다", () => {
  const name = "(Contoso) BA_PM_응시자_인사기본사항_261026.xlsx";
  assert.deepEqual(classify(name, 2026), { kind: "hr" });
  const headers = ["회사", "인사영역명", "하위영역명", "부서", "직급", "포지션", "성명", "26년 신청 분야", "신청차수", " 26년 신청여부",
    "전자 메일 주소", "자격증 가점 여부 ", "가점 반영 자격증", "바이브코딩진단 응시 여부", "바이브코딩 점수(MOCKUP)", "리더 해당여부", "기술전문가 여부 "];
  assert.deepEqual(headerErrors("hr", file(name, headers)), []);
  assert.match(headerErrors("hr", file(name, headers.filter(h => h !== "전자 메일 주소")))[0], /전자 메일 주소/);
  // J98: 자격증 가점 두 열이 없으면(예전 자격명 · 취득일만 있는 파일) 필수 열 없음
  assert.deepEqual(headerErrors("hr", file(name, headers.filter(h => h !== "가점 반영 자격증").concat("자격명", "취득일"))), ["필수 열 없음: 가점 반영 자격증"]);
});

test("only PM uploaded: PM rows complete, SW(BA) not uploaded, wrong header is an error (09 M2 확인)", () => {
  const files = [
    file(`${PM}_quiz_and_essay_results_비식별 (1).xlsx`, quiz), file(`${PM}_results_비식별 (1).xlsx`, results),
    file(`${PM}_result_links_비식별 (1).xlsx`, links),
    file(`${PM}_온라인_quiz_and_essay_results.xlsx`, quiz), file(`${PM}_온라인_results.xlsx`, results),
    file(`${PM}_온라인_result_links.xlsx`, links), file("CONTOSO_PM_Set01_V3.0 (1).docx"),
    file("2026 기술인증제 DA_1차수_results.xlsx", ["이메일", "점수"]),
    file("기타 메모.xlsx", []),
  ];
  const board = buildSourceBoard(files, 2026);
  const row = (field: string) => board.fields.find(f => f.field === field)!;
  // 1차수 두 세트는 다 왔고, 2차수 두 세트(PM_2차수 · PM_2차수_온라인)는 아직이라 일부
  assert.ok(row("PM").slots.filter(s => s.label.startsWith("PM_1차수") || s.kind === "word").every(s => slotStatus(s) === "완료"));
  assert.equal(row("PM").status, "일부");
  assert.equal(row("SW(BA)").status, "미업로드");
  assert.equal(row("DA").status, "오류");
  assert.match(row("DA").slots.find(s => s.kind === "results")!.files[0].errors[0], /총점/);
  assert.equal(row("Cloud").status, "미업로드", "실제 55세트로 모든 분야에 파일명이 있다");
  assert.deepEqual(board.unknown.map(f => f.name), ["기타 메모.xlsx"]);
  assert.equal(board.common.find(s => s.kind === "hr")!.files.length, 0);
});

test("partial upload and duplicate files are told apart", () => {
  const board = buildSourceBoard([
    file(`${PM}_quiz_and_essay_results.xlsx`, quiz), file(`${PM}_quiz_and_essay_results (2).xlsx`, quiz),
    file("2026 기술인증제 SW(BA)_1차수_results.xlsx", results),
  ], 2026);
  assert.equal(board.fields.find(f => f.field === "PM")!.status, "오류");
  assert.equal(board.fields.find(f => f.field === "SW(BA)")!.status, "일부");
});

// 변환기(backend/convert_real_inputs.py)가 만든 묶음 9개. 파일 이름과 첫 시트 열 이름·시트 이름만 옮겼고 값은 없다
const DATA_META = ["Data", "Meta"];
const BUNDLE_CONTENT: Record<string, { sheets: string[]; headers: string[] }> = {
  "01_응시자.xlsx": { sheets: DATA_META, headers: ["이메일", "응시일", "본진단총점", "Monito개인링크"] },
  "02_문항별성적.xlsx": { sheets: DATA_META, headers: ["이메일", "문항제목", "획득점수", "정오답"] },
  "04_GHR인사.xlsx": { sheets: DATA_META, headers: ["이메일", "성명", "부서", "직급", "사번", "비식별이메일", "리더여부", "회사", "인사영역명", "하위영역명", "포지션", "직군", "기술인증제대상여부", "26년신청여부"] },
  "05_신청정보_과거성적.xlsx": { sheets: ["Data", "History", "NotApplied", "Meta"], headers: ["이메일", "직무분야", "신청연도", "회차"] },
  "06_GHR자격증.xlsx": { sheets: DATA_META, headers: ["이메일", "자격증명", "취득일"] },
  "07_바이브코딩.xlsx": { sheets: DATA_META, headers: ["이메일", "바이브점수", "진행상태"] },
  "08_운영기준표.xlsx": { sheets: ["Settings", "Tracks", "Grades", "RecognizedCertificates", "CoreSkills", "ExpectedRows", "Meta"], headers: ["key", "value"] },
  "09_results_대조전용.xlsx": { sheets: DATA_META, headers: ["이메일", "본진단총점"] },
};
const ROLE_OF: Record<string, BundleKind> = {
  "01_응시자.xlsx": "participants", "02_문항별성적.xlsx": "responses", "03_해설지_SW_WEB_2차수.docx": "word", "04_GHR인사.xlsx": "hr",
  "05_신청정보_과거성적.xlsx": "applications", "06_GHR자격증.xlsx": "certificates", "07_바이브코딩.xlsx": "vibe",
  "08_운영기준표.xlsx": "criteria", "09_results_대조전용.xlsx": "comparison",
};
/** 앱 업로드 폴더에서 읽은 파일처럼: 이름 끝에 .bin이 붙고, Excel은 열 이름·시트 이름까지 읽은 상태 */
function uploaded(name: string, content: { sheets: string[]; headers: string[] } | undefined = BUNDLE_CONTENT[name]): SourceFileInfo {
  return { name: `${name}.bin`, ...(content ? readXlsxHeaders(xlsx(content.headers, content.sheets[0], content.sheets.slice(1))) : {}) };
}
const bundleOf = (names: SourceFileInfo[]) => buildSourceBoard(names, 2026).bundle;
const statusOf = (slots: ReturnType<typeof bundleOf>) => Object.fromEntries(slots.map(slot => [slot.kind, bundleStatus(slot)]));

test("변환 묶음 9개(.bin)는 열·시트로 읽어도, 이름만으로도 역할이 하나씩 맞고 필수 8개가 모두 완료된다", () => {
  for (const [name, role] of Object.entries(ROLE_OF)) {
    assert.equal(classifyBundle(uploaded(name)), role, `내용+이름 ${name}`);
    assert.equal(classifyBundle({ name: `${name}.bin` }), role, `이름만 ${name}`);
  }
  for (const files of [Object.keys(ROLE_OF).map(name => uploaded(name)), Object.keys(ROLE_OF).map(name => ({ name: `${name}.bin` }))]) {
    const board = buildSourceBoard(files, 2026);
    assert.deepEqual(board.bundle.map(slot => [slot.kind, slot.required, bundleStatus(slot), slot.files.map(f => f.file.name)]), [
      ["participants", true, "완료", ["01_응시자.xlsx"]], ["responses", true, "완료", ["02_문항별성적.xlsx"]],
      ["word", true, "완료", ["03_해설지_SW_WEB_2차수.docx"]], ["hr", true, "완료", ["04_GHR인사.xlsx"]],
      ["applications", true, "완료", ["05_신청정보_과거성적.xlsx"]], ["certificates", true, "완료", ["06_GHR자격증.xlsx"]],
      ["vibe", true, "완료", ["07_바이브코딩.xlsx"]], ["criteria", true, "완료", ["08_운영기준표.xlsx"]],
      ["comparison", false, "완료", ["09_results_대조전용.xlsx"]],
    ]);
    assert.deepEqual(bundleSummary(board.bundle), { requiredTotal: 8, requiredDone: 8, missing: [], found: 9, ready: true });
    assert.deepEqual(board.unclassified, []);
    assert.deepEqual(board.counts, buildSourceBoard([], 2026).counts);
  }
});

test("역할은 열·시트 내용이 먼저이고 파일 이름은 그다음이다", () => {
  const vibe = BUNDLE_CONTENT["07_바이브코딩.xlsx"];
  assert.equal(classifyBundle(uploaded("메모_복사본.xlsx", vibe)), "vibe");
  assert.equal(classifyBundle(uploaded("01_응시자.xlsx", BUNDLE_CONTENT["04_GHR인사.xlsx"])), "hr");
  assert.equal(classifyBundle(uploaded("x.xlsx", BUNDLE_CONTENT["08_운영기준표.xlsx"])), "criteria");
  // Meta 시트가 없는 Excel은 내용으로 가리지 않는다: 이름이 맞으면 이름으로, 아니면 못 가린다
  assert.equal(classifyBundle({ name: "07_바이브코딩.xlsx", sheets: ["Sheet1"], headers: vibe.headers }), "vibe");
  assert.equal(classifyBundle({ name: "메모.xlsx", sheets: ["Sheet1"], headers: vibe.headers }), null);
  // 이름 뒤의 꼬리(_SW_WEB_2차수 · 목업 이름 · 브라우저 중복 번호)는 상관없다
  for (const name of ["01_응시자_SW_WEB_2차수.xlsx", "01_응시자 (1).xlsx", "01_응시자.xlsx.bin", "08_운영기준표_목업전용.xlsx", "08_운영기준표_규모시험전용.xlsx.bin"]) {
    assert.ok(classifyBundle({ name }), name);
  }
  assert.equal(classifyBundle({ name: "03_해설지_Cloud.docx.bin" }), "word");
  // Contoso 파일명은 변환 묶음으로 가져가지 않는다
  for (const name of [`${PM}_quiz_and_essay_results.xlsx`, "CONTOSO_BA_Set01.docx", "(Contoso) BA_PM_응시자_인사기본사항_261026.xlsx"]) {
    assert.equal(classifyBundle({ name, headers: quiz.concat(["성명", "부서"]), sheets: ["Sheet1"] }), null, name);
  }
});

test("역할마다 필수·선택·누락·중복·오류를 따로 평가한다", () => {
  const names = Object.keys(ROLE_OF);
  // 운영 기준표와 대조 전용이 없다 → 필수 7/8, 선택 파일은 없음
  const partial = bundleOf(names.filter(name => !/^0[89]_/.test(name)).map(name => uploaded(name)));
  assert.equal(statusOf(partial).criteria, "미업로드");
  assert.equal(statusOf(partial).comparison, "없음");
  assert.deepEqual(bundleSummary(partial), { requiredTotal: 8, requiredDone: 7, missing: [partial.find(slot => slot.kind === "criteria")!.label], found: 7, ready: false });
  // 대조 전용(09)만 없으면 처리할 수 있다
  const noComparison = bundleSummary(bundleOf(names.filter(name => !name.startsWith("09_")).map(name => uploaded(name))));
  assert.deepEqual([noComparison.ready, noComparison.requiredDone, noComparison.found], [true, 8, 8]);
  // Word는 여러 개여도 완료이고, 같은 역할 Excel이 둘이면 중복이다
  const doubled = bundleOf([...names.map(name => uploaded(name)), uploaded("03_해설지_Cloud.docx"), uploaded("07_바이브코딩 (1).xlsx", BUNDLE_CONTENT["07_바이브코딩.xlsx"])]);
  assert.equal(statusOf(doubled).word, "완료");
  assert.equal(doubled.find(slot => slot.kind === "word")!.files.length, 2);
  assert.equal(statusOf(doubled).vibe, "중복");
  assert.equal(bundleSummary(doubled).ready, false);
  // 열·시트가 빠졌거나 Meta 시트가 없으면 오류 (이름으로 역할을 알아본 파일)
  const broken = bundleOf([
    uploaded("07_바이브코딩.xlsx", { sheets: DATA_META, headers: ["이메일", "바이브점수"] }),
    uploaded("06_GHR자격증.xlsx", { sheets: ["Data"], headers: ["이메일", "자격증명", "취득일"] }),
    uploaded("08_운영기준표.xlsx", { sheets: ["Settings", "Tracks", "Meta"], headers: ["key", "value"] }),
  ]);
  assert.deepEqual(statusOf(broken), {
    participants: "미업로드", responses: "미업로드", word: "미업로드", hr: "미업로드", applications: "미업로드",
    certificates: "오류", vibe: "오류", criteria: "오류", comparison: "없음",
  });
  const errorsOf = (kind: BundleKind) => broken.find(slot => slot.kind === kind)!.files[0].errors;
  assert.deepEqual(errorsOf("vibe"), ["필수 열 없음: 진행상태"]);
  assert.deepEqual(errorsOf("certificates"), ["Meta 시트가 없습니다."]);
  assert.deepEqual(errorsOf("criteria"), ["필수 시트 없음: Grades, RecognizedCertificates, ExpectedRows"]);
  assert.equal(bundleSummary(broken).requiredDone, 0);
});

test("앱 업로드 파일은 .bin을 뗀 이름으로 확장자·분류를 보고, 앱이 실행 폴더에 만드는 규칙·결과 파일은 현황에서 뺀다", () => {
  assert.equal(stripBin("01_응시자.xlsx.bin"), "01_응시자.xlsx");
  assert.equal(stripBin("원본.XLSX.BIN"), "원본.XLSX");
  assert.equal(stripBin("data.bin"), "data.bin");
  assert.equal(stripBin("01_응시자.xlsx"), "01_응시자.xlsx");
  const board = buildSourceBoard([
    { name: "contoso-rules.json.bin" }, { name: "normalized.json" }, { name: "diagnostics.json" }, { name: "01_응시자.docx.bin" }, { name: "03_해설지_Cloud.xlsx.bin" },
    { name: `${PM}_quiz_and_essay_results.xlsx.bin`, headers: quiz }, { name: "CONTOSO_BA_Set01.docx.bin" }, { name: "메모.txt.bin" },
    { name: "04_GHR인사.xlsx.bin", serverRelativePath: "/example/04_GHR인사.xlsx.bin" },
  ], 2026);
  assert.deepEqual(board.unclassified.map(u => u.file.name), ["메모.txt"]);
  assert.match(board.unclassified[0].reason, /변환 묶음 파일\(01_응시자 … 09_results_대조전용\)/);
  assert.match(board.unclassified[0].reason, /어느 파일명 형식에도 맞지 않습니다/);
  assert.deepEqual(board.bundle.find(slot => slot.kind === "participants")!.files[0].errors, ["Excel(.xlsx) 파일이 아닙니다."]);
  assert.deepEqual(board.bundle.find(slot => slot.kind === "word")!.files[0].errors, ["Word(.docx) 파일이 아닙니다."]);
  const hr = board.bundle.find(slot => slot.kind === "hr")!.files[0].file;
  assert.deepEqual([hr.name, hr.serverRelativePath], ["04_GHR인사.xlsx", "/example/04_GHR인사.xlsx.bin"]);
  const row = (field: string) => board.fields.find(f => f.field === field)!;
  assert.deepEqual(row("PM").slots.find(s => s.kind === "quiz" && s.label.startsWith("PM_1차수 · "))!.files.map(f => [f.file.name, f.errors]), [[`${PM}_quiz_and_essay_results.xlsx`, []]]);
  assert.deepEqual(row("SW(BA)").slots.find(s => s.kind === "word")!.files.map(f => f.file.name), ["CONTOSO_BA_Set01.docx"]);
});
