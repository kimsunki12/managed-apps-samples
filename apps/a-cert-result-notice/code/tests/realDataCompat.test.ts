// Contoso 실제 자료(2026-11-03) 구조를 흉내 낸 합성 자료로 보는 호환 규칙. 실제 Contoso 파일·개인정보는 쓰지 않는다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { strToU8, zipSync } from "fflate";
import { HR_ANCHORS, headerKey, headerMatches, headerRowIndex } from "../src/domain/headerMatch.ts";
import { readXlsxHeaders } from "../src/data/xlsxHeaders.ts";
import { loadHr } from "../src/engine/convert/crPeople.ts";
import { classify, fieldFolderMatches, headerErrors } from "../src/domain/sourceBoard.ts";
import { computeScore } from "../src/domain/certRules.ts";
import { competencyHatchedOf, competencyNotTargetOf, leaderOf } from "../src/domain/fromCandidate.ts";
import type { CandidateRecord } from "../src/data/store.ts";
import { buildReportModel, type ReportInput } from "../src/domain/reportModel.ts";
import { readFileSync } from "node:fs";

const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const RNS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG = "http://schemas.openxmlformats.org/package/2006/relationships";
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
type Value = string | number | null | { error: string };
const esc = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const colName = (index: number) => { let name = ""; for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name; return name; };

/** 첫 시트에 rows를 담은 xlsx. brokenCore면 Contoso Monito 결과처럼 dc 접두어 선언이 빠진 docProps/core.xml을 넣는다 */
function xlsx(rows: Value[][], brokenCore = false): Uint8Array {
  const body = rows.map((row, r) => `<row r="${r + 1}">${row.map((value, c) => {
    const ref = `${colName(c)}${r + 1}`;
    if (value === null) return "";
    if (typeof value === "number") return `<c r="${ref}"><v>${value}</v></c>`;
    if (typeof value === "object") return `<c r="${ref}" t="e"><v>${esc(value.error)}</v></c>`;
    return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(value)}</t></is></c>`;
  }).join("")}</row>`).join("");
  const files: Record<string, Uint8Array> = {
    "xl/worksheets/sheet1.xml": strToU8(`${HEAD}<worksheet xmlns="${MAIN}" xmlns:r="${RNS}"><sheetData>${body}</sheetData></worksheet>`),
    "xl/workbook.xml": strToU8(`${HEAD}<workbook xmlns="${MAIN}" xmlns:r="${RNS}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    "xl/_rels/workbook.xml.rels": strToU8(`${HEAD}<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${RNS}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`),
    "_rels/.rels": strToU8(`${HEAD}<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${RNS}/officeDocument" Target="xl/workbook.xml"/>` +
      (brokenCore ? `<Relationship Id="rId2" Type="${PKG}/metadata/core-properties" Target="docProps/core.xml"/>` : "") + "</Relationships>"),
    "[Content_Types].xml": strToU8(`${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      (brokenCore ? '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' : "") + "</Types>"),
  };
  if (brokenCore) files["docProps/core.xml"] = strToU8(`${HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"><dc:creator>x</dc:creator></cp:coreProperties>`);
  return zipSync(files);
}

// Contoso 인사기본사항(2026-11-03)과 같은 모양: 1–6행 제목·안내, 7행 열 이름(번호·줄바꿈·뒤 설명이 붙은 이름), 표 아래 비율 행
const HR_HEADER = ["성명", "전자 메일 주소", "부서", "직급(변환)", "26년 신청 분야", "신청차수", "4. 26년 신청여부", "1.기술인증제 대상여부\n(직군,직무분류)",
  "경력경로", "자격증 가점 여부 ", "6.26년 평가 대상자", "7.26년 기술인증제 평가 대상자", "가점 반영 자격증"];
const NA = { error: "#N/A" };
function hrRows(): Value[][] {
  return [
    ["(합성) 인사기본사항"], ["※ 안내 문구"], [], ["기준일 2026-11-03"], [], ["열 설명"],
    HR_HEADER,
    ["가", "a@example.com", "개발1팀", "Professional", "SW(SE)(Web 개발)", 3, "O", "O", "Manager", " o ", "Y", "Y", " PCCP Lv.4 ;; AWS Certified Solutions Architect - Professional ; "],
    ["나", "b@example.com", "AI팀", "Specialist", " AI Eng (비전 AI) ", 1, "O", "O", "Professional", "", "N", "Y", ""],
    ["다", "c@example.com", "보안팀", "Jr.Specialist", "Security(네트워크)", 2, "O", "O", "Specialist", "X", "Y", "N", ""],
    ["라", "d@example.com", "개발2팀", "Professional", NA, NA, "X", "X", "Professional", "", "Y", "Y", ""],
    ["마", "e@example.com", "개발2팀", "Professional", 0, "1900-01-00", "X", "X", "Professional", "", "Y", "Y", ""],
    ["바", "f@example.com", "PM팀", "Specialist", "PM", 7, "O", "O", "Professional", "", "Y", "Y", ""],
    ["사", "g@example.com", "기타팀", "Specialist", "이상한분야", 1, "O", "O", "Professional", "", "Y", "Y", ""],
    [null, null, null, null, null, null, "89.4%"],
  ];
}
const hrFile = (rows = hrRows()) => ({ name: "(합성) 인사기본사항_20261103.xlsx", serverRelativePath: "/합성/인사.xlsx", bytes: xlsx(rows) });

test("열 이름 행: 위 20행 안에서 핵심 열이 둘 이상 있는 행을 찾고, 예전처럼 1행이 열 이름인 파일도 그대로 읽는다", () => {
  assert.equal(headerRowIndex(hrRows()), 6);
  assert.equal(headerRowIndex([HR_HEADER, ["가"]]), 0);
  assert.equal(headerRowIndex([["제목"], ["안내"]]), 0, "못 찾으면 첫 행");
  const deep = [...Array.from({ length: 20 }, () => ["안내"]), HR_HEADER];
  assert.equal(headerRowIndex(deep), 0, "20행보다 아래는 보지 않는다");
  assert.ok(HR_ANCHORS.includes("성명"));
});

test("열 이름 맞추기: 앞 번호 · 줄바꿈 · 공백을 무시하고, 「직급(변환)」은 직급으로 본다", () => {
  assert.equal(headerKey("4. 26년 신청여부"), headerKey("26년 신청여부"));
  assert.equal(headerKey("1.기술인증제 대상여부\n(직군,직무분류)"), headerKey("기술인증제대상여부(직군,직무분류)"));
  assert.ok(headerMatches("1.기술인증제 대상여부\n(직군,직무분류)", "기술인증제 대상여부"));
  assert.ok(headerMatches("직급(변환)", "직급"));
  assert.ok(!headerMatches("직급", "직급(변환)"));
  assert.ok(!headerMatches("성명", ""));
});

test("원천 현황판 열 이름 읽기도 7행 열 이름을 찾아 인사 필수 열 오류를 내지 않는다", () => {
  const { headers } = readXlsxHeaders(xlsx(hrRows()));
  assert.ok(headers.includes("직급(변환)"));
  assert.deepEqual(headerErrors("hr", { name: "인사기본사항.xlsx", headers }), []);
});

test("인사 파일: 미신청 #N/A · 0 · 1900-01-00은 오류 없이 미신청, 신청차수 1~5 밖은 경고, 표기 변환 · 분야 미확인 · 요약 행을 알린다", () => {
  const hr = loadHr(hrFile());
  assert.equal(hr.groups.size, 7, "요약 행(89.4%)은 사람으로 읽지 않는다");
  const person = (email: string) => hr.groups.get(email)![0];
  assert.equal(person("a@example.com")["신청분야"], "SW(WEB)");
  assert.equal(person("b@example.com")["신청분야"], "AI(비전)", "앞뒤 공백은 TRIM한 뒤 맞춘다");
  assert.equal(person("c@example.com")["신청분야"], "Security(네트워크/클라우드)");
  assert.equal(person("d@example.com")["신청분야"], null);
  assert.equal(person("e@example.com")["신청차수"], null);
  assert.equal(hr.status.get("d@example.com"), hr.status.get("e@example.com"));
  assert.equal(hr.application.notApplied, 2);
  assert.equal(hr.application.applied, 5);
  const warnings = hr.warnings.join("\n");
  assert.match(warnings, /신청차수 오류 1명\(7 1명\)/);
  assert.match(warnings, /분야 미확인 1명\(인사 파일 7명 중, 이상한분야 1명\)/);
  assert.match(warnings, /합계 · 비율 행 등/);
  assert.doesNotMatch(warnings, /#N\/A/);
});

test("리더는 경력경로 Manager, 자격증 가점은 「자격증 가점 여부」 O만(J98), 음영 열(6·7번)은 값을 그대로 싣는다", () => {
  const hr = loadHr(hrFile());
  const person = (email: string) => hr.groups.get(email)![0];
  assert.equal(person("a@example.com")["리더여부"], "Y");
  assert.equal(person("b@example.com")["리더여부"], "N");
  assert.deepEqual(hr.bonus.get("a@example.com"), { bonus: true, names: ["PCCP Lv.4", "AWS Certified Solutions Architect - Professional"] },
    "앞뒤 공백 · 소문자 o도 O, 이름은 ;로 나눠 trim · 빈 항목 버림 · 적힌 순서. 열 이름 끝 공백 · 열 위치는 상관없다");
  assert.deepEqual(hr.bonus.get("b@example.com"), { bonus: false, names: [] }, "빈칸은 가점 없음");
  assert.deepEqual(hr.bonus.get("c@example.com"), { bonus: false, names: [] }, "X는 가점 없음");
  assert.deepEqual([...hr.optional!].sort(), ["26년기술인증제평가대상자", "26년평가대상자", "경력경로"].sort());
  assert.equal(person("b@example.com").extra!["26년평가대상자"], "N");
  assert.equal(person("c@example.com").extra!["26년기술인증제평가대상자"], "N");
  assert.doesNotMatch(hr.warnings.join("\n"), /자격명|취득일|리더 해당여부|자격증 가점 두 열/, "새 열로 정하는 값은 「열을 찾지 못했다」 경고에 넣지 않고, X는 경고하지 않는다");
});

test("「리더 해당여부」 열이 있는 예전 인사 파일은 그 열을 그대로 쓴다", () => {
  const header = ["성명", "전자 메일 주소", "부서", "직급", "26년 신청 분야", "신청차수", "26년 신청여부", "리더 해당여부", "경력경로", "자격증 가점 여부", "가점 반영 자격증"];
  const hr = loadHr(hrFile([header, ["가", "a@example.com", "팀", "Professional", "PM", 1, "O", "N", "Manager", "", ""]]));
  assert.equal(hr.groups.get("a@example.com")![0]["리더여부"], "N");
});

test("가점 O는 최종 점수에 +5점, 상한 100점은 그대로다", () => {
  const base = { stdField: "PM", mainRaw: 80, vibeConverted: null };
  assert.equal(computeScore({ ...base, hasBonusCert: true }).finalScore - computeScore({ ...base, hasBonusCert: false }).finalScore, 5);
  assert.equal(computeScore({ ...base, mainRaw: 98, hasBonusCert: true }).finalScore, 100);
});

test("결과지 01-④ 음영: 6·7번 평가 대상자 중 하나라도 N이면 가리고, 리더는 프로필의 리더여부를 따른다", () => {
  const record = (profile: Record<string, string>) => ({ profile }) as unknown as CandidateRecord;
  assert.equal(competencyHatchedOf(record({ "26년평가대상자": "N", "26년기술인증제평가대상자": "Y" })), true);
  assert.equal(competencyHatchedOf(record({ "26년평가대상자": "Y", "26년기술인증제평가대상자": " n " })), true);
  assert.equal(competencyHatchedOf(record({ "26년평가대상자": "Y", "26년기술인증제평가대상자": "Y" })), false);
  assert.equal(competencyHatchedOf(record({})), false, "열이 없는 예전 자료는 가리지 않는다");
  // 판정이 없는 예전 자료의 각주 사유(E-1)도 음영과 같이 N인 칸만 본다
  const notTarget = (a: string, b: string) => competencyNotTargetOf(record({ "26년평가대상자": a, "26년기술인증제평가대상자": b }));
  assert.deepEqual([notTarget("N", "Y"), notTarget("Y", " n "), notTarget("N", "N"), notTarget("Y", "Y"), notTarget("", "")], ["eval", "cert", "both", null, null]);
  assert.equal(leaderOf(record({ 리더여부: "Y" })), true);
});

test("Monito 결과 파일 이름: 별도응시 · 마침표 · 공백 · 차수 없는 이름을 모두 알아보고, 긴 이름이 먼저 맞는다", () => {
  const name = (base: string, tail = "_results") => `2026 기술인증제 ${base}${tail}.xlsx`;
  assert.deepEqual(classify(name("Cloud_2차수_온라인_별도응시"), 2026), { kind: "results", field: "Cloud", label: "Cloud_2차수_온라인_별도응시" });
  assert.deepEqual(classify(name("Cloud_2차수_온라인", "_quiz_and_essay_results"), 2026), { kind: "quiz", field: "Cloud", label: "Cloud_2차수_온라인" });
  assert.equal(classify(name("AI(비전)_1차수.", "_result_links"), 2026)?.field, "AI(비전)");
  assert.equal(classify(name("SW(BA)_1차수 온라인"), 2026)?.label, "SW(BA)_1차수 온라인");
  assert.equal(classify(name("AA"), 2026)?.field, "AA");
  assert.equal(classify(name("DS_온라인"), 2026)?.field, "DS");
  assert.equal(classify(name("SW(WEB)_5차수"), 2026)?.field, "SW(WEB)");
  assert.equal(classify(name("SECU(네트워크클라우드)_2차수"), 2026)?.field, "Security(네트워크/클라우드)");
  assert.equal(classify(name("NW_2차수"), 2026)?.field, "N/W");
  assert.equal(classify(name("SW(WEB)_6차수"), 2026), null);
});

test("원천 분야 폴더는 '/' 대신 '-'를 쓴 이름(Contoso 정리 흐름)도 같은 분야로 본다", () => {
  assert.ok(fieldFolderMatches("Security(네트워크/클라우드)", "Security(네트워크-클라우드)"));
  assert.ok(fieldFolderMatches("N/W", "N-W"));
  assert.ok(!fieldFolderMatches("Security(개인정보/컴플라이언스)", "Security(네트워크-클라우드)"));
});

test("docProps/core.xml이 깨진 xlsx(Contoso Monito 결과 2026-11)도 열 이름 읽기 · 변환 엔진 모두 연다", () => {
  const bytes = xlsx([["이메일", "점수"], ["a@example.com", 1]], true);
  assert.deepEqual(readXlsxHeaders(bytes).headers, ["이메일", "점수"]);
  const hr = loadHr({ name: "인사기본사항.xlsx", serverRelativePath: "/x.xlsx", bytes: xlsx([HR_HEADER, hrRows()[7]], true) });
  assert.equal(hr.groups.size, 1);
});

test("음영 표시는 결과지 모델을 거쳐 화면 · PDF가 함께 쓰는 ResultReport의 01-④ 상자 전체에 빗금을 씌운다", () => {
  const input: ReportInput = {
    name: "합성", rank: "Professional", isLeader: false, stdField: "PM", roundLabel: "1차", mainRaw: 80, vibeConverted: null, bonusCerts: [],
    lastYear: null, year: 2026, skills: [], overallComment: "", strengths: [], improvements: [],
  };
  assert.equal(buildReportModel(input).competencyHatched, false);
  assert.equal(buildReportModel({ ...input, competencyHatched: true }).competencyHatched, true);
  const read = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");
  const report = read("components/ResultReport.tsx");
  assert.match(report, /m\.competencyHatched \? " rr-comp-hatched"/);
  assert.match(report, /m\.competencyHatched && <div className="rr-comp-veil"/);
  assert.match(read("components/resultReport.css"), /\.rr-comp-veil \{[^}]*inset:0[^}]*repeating-linear-gradient/);
  assert.match(read("data/renderReportPdf.tsx"), /<ResultReport m=\{buildReportModel\(reportInputFromCandidate\(/);
});
