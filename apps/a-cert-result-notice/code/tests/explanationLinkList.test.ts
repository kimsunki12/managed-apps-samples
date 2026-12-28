// 해설지 링크 목록 일괄 등록 (결정기록 J71): Contoso 11/9 v2 시트3 모양의 목록 47줄 → 차수 · 표준 기술분야별 링크, 거부 사유, Excel 읽기, 저장 계획 · 저장
// 주소는 모두 가상(files.example.com)이다
import { test } from "node:test";
import assert from "node:assert/strict";
import { strToU8, zipSync } from "fflate";
import { fieldOfListName, fileNameParts, parseExplanationList, planExplanationImport, roundOfSetText, rowsOfPastedText, PDF_CODE_ALIASES, type ListSheet } from "../src/domain/explanationLinkList.ts";
import { normalizeExplanationUrl, roundKeyOf } from "../src/domain/explanationLinks.ts";
import { STD_FIELD_ORDER } from "../src/domain/fields.ts";
import { LEGACY_WORD_CODES, WORD_CODES } from "../src/domain/sourceBoard.ts";
import { FILE_CODE } from "../src/engine/convert/standardNames.ts";
import { readXlsxSheets } from "../src/data/xlsxRows.ts";
import { applyExplanationImport, loadLinksForRounds } from "../src/data/explanationLinkImport.ts";
import { stdFieldOf } from "../src/domain/fromCandidate.ts";
import { personalBodyHtml } from "../src/domain/noticeBody.ts";
import { explanationValue } from "../src/domain/noticeMail.ts";
import { buildReportModel, type ReportInput } from "../src/domain/reportModel.ts";
import type { Row } from "../src/domain/noticePlan.ts";
import type { NoticeHttp } from "../src/data/noticeWriter.ts";
import { EXPECTED_FIELD, PDF_ROWS } from "./fixtures/explanationPdfNames.ts";

const urlOf = (i: number) => `https://files.example.com/personal/demo/Documents/pdf${i + 1}?e=x${i + 1}`;

/** 시트3 모양: 1행 제목, 4행 총 건수, 6행 머리글, 7~53행 데이터, 55행 각주 */
function requestSheet(): ListSheet {
  const rows: string[][] = [["3. 문항 해설지 링크"], [], [], ["총", `${PDF_ROWS.length}`], [], ["번호", "분야", "세트/차수", "PDF 파일명", "개별 공유 URL"]];
  PDF_ROWS.forEach(([code, set, file], i) => rows.push([`${i + 1}`, code, set, file, urlOf(i)]));
  rows.push([], ["※ 링크는 공유 권한이 있는 구성원만 열 수 있습니다"]);
  return { name: "3.문항 해설지 링크", rows };
}

test("요청서 시트3 모양 47줄: 모두 받고, 차수별 25 · 19 · 1 · 1 · 1, 행 번호 = Excel 행", () => {
  const parsed = parseExplanationList([requestSheet()], 2026);
  assert.equal(parsed.headerFound, true);
  assert.deepEqual(parsed.rejected, []);
  assert.equal(parsed.repeated, 0);
  assert.equal(parsed.links.length, 47);
  const perRound = [1, 2, 3, 4, 5].map((r) => parsed.links.filter((l) => l.round === r).length);
  assert.deepEqual(perRound, [25, 19, 1, 1, 1]);
  for (const link of parsed.links) {
    const i = link.line - 7;
    const [code, set] = PDF_ROWS[i];
    assert.equal(link.fieldText, code);
    assert.equal(link.setText, set);
    assert.equal(link.field, EXPECTED_FIELD[code], code);
    assert.ok(STD_FIELD_ORDER.includes(link.field), link.field);
    assert.equal(link.roundKey, roundKeyOf({ year: 2026, round: link.round }));
    assert.equal(link.url, normalizeExplanationUrl(urlOf(i)));
  }
  // SWE(WEB) 「2차수」 표기 → 2차수, 「최종CONTOSO_」 앞 글자 · 「_최종」 꼬리
  assert.equal(parsed.links.find((l) => l.fileName === "CONTOSO_SWE(WEB)_2차수_V3.1.pdf")?.round, 2);
  assert.equal(parsed.links.find((l) => l.fileName === "최종CONTOSO_ERP(PP)_Set01_V3.0.pdf")?.field, "ERP(PP)");
  assert.deepEqual(parsed.links.filter((l) => l.field === "SW(WEB)").map((l) => l.round), [1, 2, 3, 4, 5]);
  // 정렬: 차수 → 표준 분야 순서
  const order = parsed.links.map((l) => [l.round, STD_FIELD_ORDER.indexOf(l.field)]);
  assert.deepEqual(order, [...order].sort((a, b) => a[0] - b[0] || a[1] - b[1]));
});

test("분야 표기: 표준명 · Word 코드 · 예전 코드 · 결과 파일 코드 · PDF 별칭이 모두 자기 분야로, 대소문자 · 공백 무관", () => {
  for (const f of STD_FIELD_ORDER) assert.deepEqual(fieldOfListName(f), { field: f }, f);
  for (const [f, code] of Object.entries(WORD_CODES)) assert.deepEqual(fieldOfListName(code), { field: f }, code);
  for (const [code, f] of Object.entries(LEGACY_WORD_CODES)) assert.deepEqual(fieldOfListName(code), { field: f }, code);
  for (const [f, code] of FILE_CODE) assert.deepEqual(fieldOfListName(code), { field: f }, code);
  for (const [code, f] of Object.entries(PDF_CODE_ALIASES)) assert.deepEqual(fieldOfListName(code), { field: f }, code);
  assert.deepEqual(fieldOfListName(" dba (sql server) "), { field: "DBA(MSSQL)" });
  assert.deepEqual(fieldOfListName("swe(web)"), { field: "SW(WEB)" });
});

test("분야 표기: SW(SE) · SWE는 WEB/APP를 알 수 없어 거부, 모르는 이름 · 빈 이름도 거부", () => {
  for (const name of ["SW(SE)", "SWE", "sw(se)"]) assert.match((fieldOfListName(name) as { reason: string }).reason, /SW\(WEB\) · SW\(APP\)/, name);
  assert.match((fieldOfListName("XYZ").valueOf() as { reason: string }).reason, /XYZ/);
  assert.ok("reason" in fieldOfListName("  "));
});

test("세트/차수 · 파일명 읽기: Set01 · SET 2 · 2차수 · 2차 → 차수, 1~5 밖은 거부", () => {
  assert.deepEqual(roundOfSetText("Set01"), { round: 1 });
  assert.deepEqual(roundOfSetText("SET 2"), { round: 2 });
  assert.deepEqual(roundOfSetText("2차수"), { round: 2 });
  assert.deepEqual(roundOfSetText("3차"), { round: 3 });
  assert.ok("reason" in roundOfSetText("Set06"));
  assert.ok("reason" in roundOfSetText("0차수"));
  assert.ok("reason" in roundOfSetText("두 번째"));
  assert.deepEqual(fileNameParts("최종CONTOSO_ERP(SD)_Set01_V3.0.pdf"), { code: "ERP(SD)", round: 1 });
  assert.deepEqual(fileNameParts("CONTOSO_SWE(WEB)_2차수_V3.1.pdf"), { code: "SWE(WEB)", round: 2 });
  assert.deepEqual(fileNameParts("CONTOSO_DBA(SQL Server)_Set02.pdf"), { code: "DBA(SQL Server)", round: 2 });
  assert.equal(fileNameParts("해설지_DS.pdf"), null);
});

const HEADER = ["번호", "분야", "세트/차수", "PDF 파일명", "개별 공유 URL"];
const sheetOf = (rows: string[][], name = "목록"): ListSheet => ({ name, rows: [HEADER, ...rows] });
const reasons = (rows: string[][]) => parseExplanationList([sheetOf(rows)], 2026).rejected.map((r) => [r.line, r.reason]);

test("거부: 빈 URL · https 아님 · 파일명 분야/차수가 칸과 다름 · 6차수 · 모르는 분야. 거부한 줄도 행 번호로", () => {
  const got = reasons([
    ["1", "DS", "Set01", "CONTOSO_DS_Set01.pdf", ""],
    ["2", "DS", "Set02", "CONTOSO_DS_Set02.pdf", "http://files.example.com/a"],
    ["3", "DE", "Set01", "CONTOSO_DS_Set01.pdf", "https://files.example.com/b"],
    ["4", "DE", "Set02", "CONTOSO_DE_Set01.pdf", "https://files.example.com/c"],
    ["5", "DE", "Set06", "", "https://files.example.com/d"],
    ["6", "XYZ", "Set01", "", "https://files.example.com/e"],
    ["7", "", "", "CONTOSO_SW(SE)_Set01.pdf", "https://files.example.com/f"],
  ]);
  assert.deepEqual(got.map(([line]) => line), [2, 3, 4, 5, 6, 7, 8]);
  assert.match(String(got[0][1]), /URL이 비어/);
  assert.match(String(got[2][1]), /파일명의 분야/);
  assert.match(String(got[3][1]), /파일명의 차수/);
  assert.match(String(got[4][1]), /1~5/);
  assert.match(String(got[5][1]), /XYZ/);
  assert.match(String(got[6][1]), /^파일명: .*SW\(WEB\) · SW\(APP\)/);
});

test("분야 · 세트 칸이 비면 파일명에서 읽는다", () => {
  const parsed = parseExplanationList([sheetOf([["1", "", "", "CONTOSO_SEC(네트워크클라우드)_Set02_V3.0.pdf", "https://files.example.com/a"]])], 2027);
  assert.deepEqual(parsed.links.map((l) => [l.roundKey, l.field]), [[roundKeyOf({ year: 2027, round: 2 }), "Security(네트워크/클라우드)"]]);
});

test("같은 차수 · 분야: 같은 주소면 한 번만(repeated), 다른 주소면 둘 다 거부하고 행을 적는다", () => {
  const same = parseExplanationList([sheetOf([["1", "DS", "Set01", "", "https://files.example.com/a"], ["2", "ds", "1차수", "", "https://files.example.com/a"]])], 2026);
  assert.equal(same.links.length, 1);
  assert.equal(same.repeated, 1);
  const diff = parseExplanationList([sheetOf([["1", "DS", "Set01", "", "https://files.example.com/a"], ["2", "DS", "Set01", "", "https://files.example.com/b"], ["3", "DE", "Set01", "", "https://files.example.com/c"]])], 2026);
  assert.deepEqual(diff.links.map((l) => l.field), ["DE"]);
  assert.deepEqual(diff.rejected.map((r) => r.line), [2, 3]);
  assert.ok(diff.rejected.every((r) => r.reason.includes("2행, 3행")));
});

test("머리글이 없으면 열을 추측하지 않고 아무것도 읽지 않는다. 주소 칸이 있는 행은 머리글이 아니다", () => {
  const none = parseExplanationList([{ name: "s", rows: [["DS", "Set01", "https://files.example.com/a"]] }], 2026);
  assert.equal(none.headerFound, false);
  assert.equal(none.links.length + none.rejected.length, 0);
  const urlRow = parseExplanationList([{ name: "s", rows: [["분야 URL 세트", "https://files.example.com/분야", "파일"]] }], 2026);
  assert.equal(urlRow.headerFound, false);
});

test("링크를 읽은 시트가 있으면 다른 표 시트의 거부 줄은 숨기고 시트 이름만 알린다. 하이퍼링크 칸은 그 주소를 쓴다", () => {
  const other: ListSheet = { name: "1-1 요청", rows: [["분야", "차수", "URL"], ["SW(WEB)", "메모", "나중에"]] };
  const list: ListSheet = { name: "3.해설지", rows: [HEADER, ["1", "DS", "Set01", "", "링크"]], links: [undefined, [undefined, undefined, undefined, undefined, "https://files.example.com/h"]] };
  const parsed = parseExplanationList([other, list], 2026);
  assert.deepEqual(parsed.links.map((l) => l.url), [normalizeExplanationUrl("https://files.example.com/h")]);
  assert.deepEqual(parsed.rejected, []);
  assert.deepEqual(parsed.skippedSheets, ["1-1 요청"]);
  const alone = parseExplanationList([other], 2026);
  assert.equal(alone.rejected.length, 1);
  assert.deepEqual(alone.skippedSheets, []);
});

test("붙여 넣은 표: 탭 · CRLF · 큰따옴표 칸(칸 안 줄바꿈 · \"\") · BOM", () => {
  assert.deepEqual(rowsOfPastedText("\ufeffa\tb\r\nc\t\"d\r\ne\"\n\"x \"\"y\"\"\"\tz"), [["a", "b"], ["c", "d\r\ne"], ["x \"y\"", "z"]]);
  assert.deepEqual(rowsOfPastedText("a\tb\n"), [["a", "b"]]);
  const pasted = [HEADER.join("\t"), ...PDF_ROWS.map(([c, s, f], i) => [`${i + 1}`, c, s, f, urlOf(i)].join("\t"))].join("\r\n");
  assert.equal(parseExplanationList([{ name: "붙여 넣기", rows: rowsOfPastedText(pasted) }], 2026).links.length, 47);
});

/** 가상 통합 문서: 시트1(안내, 다른 표), 시트2(목록: 공유 문자열 · 행 건너뜀 · 「링크」 글자에 건 하이퍼링크) */
function workbook(): Uint8Array {
  const shared = ["안내", "분야", "세트/차수", "PDF 파일명", "개별 공유 URL", "DS", "Set01", "CONTOSO_DS_Set01.pdf", "링크", "DE", "Set02"];
  const s = (text: string) => shared.indexOf(text);
  const c = (ref: string, text: string) => `<c r="${ref}" t="s"><v>${s(text)}</v></c>`;
  const sheet2 = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetData>
<row r="3">${c("B3", "분야")}${c("C3", "세트/차수")}${c("D3", "PDF 파일명")}${c("E3", "개별 공유 URL")}</row>
<row r="5">${c("B5", "DS")}${c("C5", "Set01")}${c("D5", "CONTOSO_DS_Set01.pdf")}${c("E5", "링크")}</row>
<row r="6">${c("B6", "DE")}${c("C6", "Set02")}<c r="E6" t="inlineStr"><is><t>https://files.example.com/inline&amp;x</t></is></c></row>
</sheetData><hyperlinks><hyperlink ref="E5" r:id="rId7"/></hyperlinks></worksheet>`;
  return zipSync({
    "xl/workbook.xml": strToU8(`<workbook xmlns:r="r"><sheets><sheet name="안내" sheetId="1" r:id="rId1"/><sheet name="해설지 &amp; 링크" sheetId="2" r:id="rId2"/></sheets></workbook>`),
    "xl/_rels/workbook.xml.rels": strToU8(`<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/list.xml"/></Relationships>`),
    "xl/sharedStrings.xml": strToU8(`<sst>${shared.map((t) => `<si><t>${t}</t></si>`).join("")}</sst>`),
    "xl/worksheets/sheet1.xml": strToU8(`<worksheet><sheetData><row r="1">${c("A1", "안내")}</row></sheetData></worksheet>`),
    "xl/worksheets/list.xml": strToU8(sheet2),
    "xl/worksheets/_rels/list.xml.rels": strToU8(`<Relationships><Relationship Id="rId7" Target="https://files.example.com/linked?a=1&amp;b=2" TargetMode="External"/></Relationships>`),
  });
}

test("Excel 읽기: 모든 시트, 시트 이름, 행 번호 = Excel 행, 하이퍼링크 주소 → 목록 2줄", () => {
  const sheets = readXlsxSheets(workbook());
  assert.deepEqual(sheets.map((x) => x.name), ["안내", "해설지 & 링크"]);
  const list = sheets[1];
  assert.deepEqual(list.rows[2], ["", "분야", "세트/차수", "PDF 파일명", "개별 공유 URL"]);
  assert.deepEqual(list.rows[3], []);
  assert.equal(list.links?.[4]?.[4], "https://files.example.com/linked?a=1&b=2");
  const parsed = parseExplanationList(sheets, 2026);
  assert.deepEqual(parsed.links.map((l) => [l.line, l.field, l.round, l.url]), [
    [5, "DS", 1, normalizeExplanationUrl("https://files.example.com/linked?a=1&b=2")],
    [6, "DE", 2, normalizeExplanationUrl("https://files.example.com/inline&x")],
  ]);
  assert.throws(() => readXlsxSheets(strToU8("not a zip")), /Excel/);
});

/** 해설지 링크 목록을 흉내 내는 http: Title 고유, IF-MATCH가 지금 버전과 다르면 412 */
function fakeLinks(seed: { roundKey: string; field: string; url: string }[] = []) {
  const rows: Row[] = seed.map((s, i) => ({ Id: i + 1, Title: `${s.roundKey}|${s.field}`, RoundKey: s.roundKey, StdField: s.field, ExplanationUrl: s.url, v: 1 }));
  let next = rows.length + 1;
  const calls: string[] = [];
  const http: NoticeHttp = async (req) => {
    const m = /items(?:\((\d+)\))?(?:\?(.*))?$/.exec(req.uri)!;
    const op = req.headers?.["X-HTTP-Method"] ?? req.method;
    calls.push(`${op}${m[1] ? `(${m[1]})` : ""}`);
    if (req.method === "GET") {
      const rk = /RoundKey eq '(.*)'/.exec(decodeURIComponent(m[2] ?? ""))?.[1];
      return { value: rows.filter((r) => r.RoundKey === rk).map((r) => ({ ...r, "odata.etag": `"${r.v}"` })) };
    }
    const body = JSON.parse(req.body ?? "{}") as Row;
    if (!m[1]) {
      if (rows.some((r) => r.Title === body.Title)) throw new Error("SharePoint HTTP 500: duplicate value in Title");
      rows.push({ ...body, Id: next++, v: 1 });
      return {};
    }
    const row = rows.find((r) => r.Id === Number(m[1]))!;
    if (req.headers?.["IF-MATCH"] !== `"${row.v}"`) throw new Error("SharePoint HTTP 412: etag mismatch");
    Object.assign(row, body, { v: Number(row.v) + 1 });
    return {};
  };
  return { http, rows, calls };
}

test("저장: 없던 분야는 넣고, 다른 주소는 바꾸고, 같으면 호출 없이 그대로. 목록에 없는 분야는 지우지 않는다", async () => {
  const k1 = roundKeyOf({ year: 2026, round: 1 });
  const k2 = roundKeyOf({ year: 2026, round: 2 });
  const site = fakeLinks([
    { roundKey: k1, field: "DS", url: normalizeExplanationUrl("https://files.example.com/a") },
    { roundKey: k1, field: "DE", url: normalizeExplanationUrl("https://files.example.com/old") },
    { roundKey: k1, field: "QA", url: normalizeExplanationUrl("https://files.example.com/keep") },
  ]);
  const parsed = parseExplanationList([sheetOf([
    ["1", "DS", "Set01", "", "https://files.example.com/a"],
    ["2", "DE", "Set01", "", "https://files.example.com/new"],
    ["3", "TA", "Set02", "", "https://files.example.com/t"],
  ])], 2026);
  const current = await loadLinksForRounds(site.http, parsed.links.map((l) => l.roundKey));
  const plan = planExplanationImport(parsed.links, current);
  assert.deepEqual(plan.map((r) => [r.roundKey, r.field, r.change]), [[k1, "DE", "updated"], [k1, "DS", "unchanged"], [k2, "TA", "created"]]
    .sort((a, b) => (a[0] === b[0] ? STD_FIELD_ORDER.indexOf(a[1]) - STD_FIELD_ORDER.indexOf(b[1]) : a[0].localeCompare(b[0]))));
  assert.equal(plan.find((r) => r.field === "DE")?.previous, normalizeExplanationUrl("https://files.example.com/old"));
  site.calls.length = 0;
  const result = await applyExplanationImport(site.http, plan, current);
  assert.deepEqual(result, { created: 1, updated: 1, unchanged: 1, failed: [] });
  assert.deepEqual(site.calls.sort(), ["MERGE(2)", "POST"]);
  assert.equal(site.rows.find((r) => r.StdField === "QA")?.ExplanationUrl, normalizeExplanationUrl("https://files.example.com/keep"));
  assert.equal(site.rows.find((r) => r.StdField === "TA")?.RoundKey, k2);
});

test("저장: 읽은 뒤 다른 곳에서 바뀐 줄 · 먼저 들어간 줄은 그 줄만 실패하고 나머지는 저장한다", async () => {
  const k1 = roundKeyOf({ year: 2026, round: 1 });
  const site = fakeLinks([{ roundKey: k1, field: "DE", url: normalizeExplanationUrl("https://files.example.com/old") }]);
  const parsed = parseExplanationList([sheetOf([
    ["1", "DE", "Set01", "", "https://files.example.com/new"],
    ["2", "DS", "Set01", "", "https://files.example.com/ds"],
    ["3", "DA", "Set01", "", "https://files.example.com/da"],
  ])], 2026);
  const current = await loadLinksForRounds(site.http, [k1]);
  const plan = planExplanationImport(parsed.links, current);
  // 계획 뒤에 다른 곳에서: DE를 고치고, DA를 먼저 넣는다
  site.rows[0].v = 2;
  site.rows.push({ Id: 99, Title: `${k1}|DA`, RoundKey: k1, StdField: "DA", ExplanationUrl: "https://files.example.com/other", v: 1 });
  const result = await applyExplanationImport(site.http, plan, current);
  assert.deepEqual([result.created, result.updated, result.unchanged], [1, 0, 0]);
  assert.deepEqual(result.failed.map((f) => f.field).sort(), ["DA", "DE"]);
  assert.ok(result.failed.every((f) => f.reason.includes("다른 곳에서 먼저 바꿨습니다")));
  assert.ok(site.rows.some((r) => r.StdField === "DS"));
});

test("한 사람이 두 회차 · 두 분야에 응시: 각 결과의 메일 본문에 그 차수 · 분야의 해설지 주소가 걸린다", () => {
  const parsed = parseExplanationList([requestSheet()], 2026);
  const byRound = new Map<string, Map<string, { url: string }>>();
  for (const l of parsed.links) byRound.set(l.roundKey, (byRound.get(l.roundKey) ?? new Map()).set(l.field, { url: l.url }));
  const person = { name: "가상 응시자", rank: "Professional", isLeader: false, mainRaw: 70, vibeConverted: null, bonusCerts: [],
    lastYear: null, year: 2026, skills: [], overallComment: "", strengths: [], improvements: [] };
  const takes = [{ round: 1, track: "DS", code: "DS" }, { round: 2, track: "SW(WEB)", code: "SWE(WEB)" }];
  const urls = takes.map(({ round, track }) => {
    const stdField = stdFieldOf(track);
    const link = byRound.get(roundKeyOf({ year: 2026, round }))?.get(stdField)?.url;
    assert.ok(link, `${round}차수 ${stdField}`);
    const input: ReportInput = { ...person, stdField, roundLabel: `${round}차`, vibeConverted: stdField === "SW(WEB)" ? 10 : null };
    const html = personalBodyHtml(buildReportModel(input), { ResultPdfUrl: "", MonitoUrl: "", ExplanationUrl: explanationValue(link) });
    assert.ok(html.includes(`href="${explanationValue(link)}"`), `${round}차수 ${stdField} 메일`);
    return link;
  });
  const expected = takes.map(({ round, code }) => {
    const i = PDF_ROWS.findIndex(([c, set]) => c === code && (set === `Set0${round}` || (code === "SWE(WEB)" && round === 2 && set === "2차수")));
    return normalizeExplanationUrl(urlOf(i));
  });
  assert.deepEqual(urls, expected);
  assert.notEqual(urls[0], urls[1]);
});
