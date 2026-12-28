import { test } from "node:test";
import assert from "node:assert/strict";
import { NOTICE_LABELS, EXPLANATION_URL, PLACEHOLDER_HREFS, explanationButtonHtml, explanationValue, linkValueOrEmpty, noticeBodyHtml, noticeValues, renderNoticeMail, noticeSubject } from "../src/domain/noticeMail.ts";
import { buildReportModel, type ReportInput } from "../src/domain/reportModel.ts";

const input: ReportInput = {
  name: "김민수", rank: "Professional", isLeader: false, stdField: "SW(WEB)", roundLabel: "1차 (26.10.21)",
  mainRaw: 82, vibeConverted: 15, bonusCerts: [{ name: "PCCP Lv.3", points: 5 }],
  lastYear: null, year: 2026, skills: [], overallComment: "", strengths: [], improvements: [],
};

test("흐름과 같은 치환: {{Name}}, {{ResultTable}}, {v} 형식, 빈 항목명은 뺀다", () => {
  const html = renderNoticeMail("<p>{{Name}}</p><table>{{ResultTable}}</table>", "가",
    [{ label: "점수", format: "{v}점" }, { label: "", format: "" }, { label: "등급", format: "" }], ["85.6", "x", "Advanced"]);
  assert.equal(html, "<p>가</p><table><tr><td>점수</td><td>85.6점</td></tr><tr><td>등급</td><td>Advanced</td></tr></table>");
});

test("직전년도 등급이 반영되면 메일 값에 그 연도를 밝힌다 (01 6.2.1)", () => {
  const m = buildReportModel({ ...input, stdField: "PM", mainRaw: 70, vibeConverted: null, bonusCerts: [], lastYear: { year: 2025, score: 80, grade: "Advanced" } });
  assert.equal(noticeValues(m)[4], "3점 (양호) · 2025년 Advanced 반영");
});

test("결과지 샘플 값으로 5개 항목을 채운다", () => {
  const m = buildReportModel(input);
  // 결정기록 J73: 2026년은 SW(WEB)도 본진단 100%라 82 + 가점 5 = 87 (바이브 15점은 반영하지 않음)
  assert.deepEqual(noticeValues(m), ["Advanced", "87", "Advanced 달성 (Professional 기준)", "Expert까지 3점", "3점 (양호)"]);
  assert.deepEqual(noticeValues(buildReportModel({ ...input, year: 2027 })).slice(1, 4), ["86", "Advanced 달성 (Professional 기준)", "Expert까지 4점"]);
  const html = renderNoticeMail(noticeBodyHtml(2026), m.name, NOTICE_LABELS, noticeValues(m));
  assert.ok(html.includes("<p>안녕하세요, 김민수님.</p>"));
  assert.ok(html.includes("<tr><td>최종 점수</td><td>87점</td></tr>"));
  assert.ok(!html.includes("{{"));
  assert.equal(noticeSubject(2026, 1), "[기술인증제] 2026년 기술인증제 결과 안내");
  assert.equal(noticeSubject(2026, 1, true), "[기술인증제] 2026년 기술인증제 결과 안내 ({{Name}} 님)");
});

test("본문에 「해설지 보기」 버튼이 링크와 함께 들어가고, 문의 문구는 그 뒤·서명 앞에 온다 (02 C7, 최종 메일 시안 10/29)", () => {
  const html = noticeBodyHtml(2026);
  assert.ok(html.includes(`<a href="${EXPLANATION_URL}" target="_blank"`));
  assert.ok(html.includes(">해설지 보기</a>"));
  const at = (text: string) => html.indexOf(text);
  const order = [">해설지 보기</a>", "문항 번호가 아니라 문제 제목으로 대조해 주십시오.", "결과와 관련해 궁금하신 점은 인재육성팀으로 문의해 주시기 바랍니다.", "<b>인재육성팀 드림</b>", "본 메일과 결과지는 응시자 본인에게만 발송되며, 외부 공유 및 전달을 금합니다."].map(at);
  assert.ok(order[0] > 0 && order.every((p, i) => i === 0 || p > order[i - 1]), `하단 순서: ${order}`);
  // 최종 시안에 없는 이의신청과, 확정 전 자리표시 문구는 본문에 남지 않는다
  assert.ok(!html.includes("이의신청") && !html.includes("확정 후 입력") && !html.includes("외부 공유를 금합니다"));
  // 링크를 바꿔 넣을 수 있고, 따옴표는 정규화로 %22가 되어 속성을 깨지 않는다
  assert.ok(noticeBodyHtml(2026, { ExplanationUrl: 'https://contoso.sharepoint.com/a"b' }).includes('href="https://contoso.sharepoint.com/a%22b"'));
  // https가 아니면 넣지 않는다
  assert.throws(() => explanationButtonHtml("javascript:alert(1)"));
  assert.throws(() => explanationButtonHtml("http://example.com"));
});

test("해설지 링크는 URL로 해석되고 호스트가 있는 https 주소만 받는다 (Codex 리뷰 f432861 P3)", () => {
  for (const bad of ["https://", "https://[", "https:// ", " https://contoso.sharepoint.com", "https://contoso.sharepoint.com/a b", "https:\\\\contoso", "https:///path", "https://contoso", "https://@contoso.sharepoint.com", "HTTPS://", "https://.", "https://..", "https://contoso..sharepoint.com/sites/HR", "https://contoso.sharepoint.com./x", "https://.contoso.sharepoint.com"]) {
    assert.throws(() => explanationButtonHtml(bad), undefined, bad);
  }
  for (const ok of ["https://contoso.sharepoint.com/sites/HR/해설지", "https://contoso.sharepoint.com/:f:/s/x?e=abc&d=1"]) {
    assert.ok(explanationButtonHtml(ok).includes(">해설지 보기</a>"), ok);
  }
  // 빈 링크는 버튼을 넣지 않는다 (흐름 R1 전 결과지·정오답)
  assert.equal(explanationButtonHtml(""), "");
  // 쿼리의 &는 속성 안에서 이스케이프된다
  assert.ok(explanationButtonHtml("https://contoso.sharepoint.com/:f:/s/x?e=abc&d=1").includes("?e=abc&amp;d=1"));
});

test("Expert는 다음 등급 대신 최고 등급으로 적는다", () => {
  const m = buildReportModel({ ...input, mainRaw: 100, vibeConverted: 20 });
  assert.equal(noticeValues(m)[3], "최고 등급 (Expert)");
});

test("자리표시자가 여러 번 나와도 모두 바꾼다 (Codex ⑩)", () => {
  const html = renderNoticeMail("{{Name}}/{{Name}}<table>{{ResultTable}}</table>", "가", [{ label: "점수", format: "{v}점 ({v})" }], ["9"]);
  assert.equal(html, "가/가<table><tr><td>점수</td><td>9점 (9)</td></tr></table>");
});

test("버튼 3개: 흐름이 바꿀 자리를 두면 대상자 행 값으로 결과지·정오답·해설지 버튼이 각자 링크를 갖는다 (15 R1)", () => {
  const body = noticeBodyHtml(2026, PLACEHOLDER_HREFS);
  for (const p of ["{{ResultPdfUrl}}", "{{MonitoUrl}}", "{{ExplanationUrl}}"]) assert.ok(body.includes(`href="${p}"`), p);
  const pdf = explanationValue("https://contoso.sharepoint.com/sites/Contoso_Demo/CONTOSO/결과지/a@x.com/2026-1/r/pdf-1-u/report.pdf");
  const html = renderNoticeMail(body, "가", NOTICE_LABELS, ["", "", "", "", ""],
    { ResultPdfUrl: pdf, MonitoUrl: explanationValue("https://monito.io/report/1?a=1&b=2"), ExplanationUrl: explanationValue("https://contoso.sharepoint.com/h") });
  assert.ok(html.includes(`href="${pdf}"`) && pdf.includes("%EA%B2%B0%EA%B3%BC%EC%A7%80/a@x.com/"));
  assert.ok(html.includes('href="https://monito.io/report/1?a=1&amp;b=2"'));
  assert.ok(html.includes('href="https://contoso.sharepoint.com/h"'));
  assert.deepEqual([...html.matchAll(/<a href=/g)].length, 3);
  assert.ok(html.indexOf(">결과 보고서(PDF) 보기<") < html.indexOf(">정오답 확인 (Monito)<") && html.indexOf(">정오답 확인 (Monito)<") < html.indexOf(">해설지 보기<"));
  assert.ok(!html.includes("{{"));
});

test("흐름 R1 전 공통 본문(대체 본문): 사람마다 다른 결과지·정오답 버튼은 빠지고 해설지만 공통 링크로 나간다 (대상자별 본문은 회색 「링크 준비 중」 상자)", () => {
  const html = noticeBodyHtml(2026, { ResultPdfUrl: "", MonitoUrl: "", ExplanationUrl: EXPLANATION_URL });
  assert.equal([...html.matchAll(/<a href=/g)].length, 1);
  assert.ok(!html.includes("결과 보고서(PDF) 보기") && !html.includes("정오답 확인 (Monito)"));
  // 버튼이 하나도 없으면 빈 표를 넣지 않는다
  assert.ok(!noticeBodyHtml(2026, {}).includes('role="presentation"'));
});

test("받은 링크가 비었거나 https가 아니면 빈 값이 된다 (대상자별 본문에서는 그 칸이 회색 「링크 준비 중」 상자로 나간다)", () => {
  assert.equal(linkValueOrEmpty(""), "");
  assert.equal(linkValueOrEmpty(undefined), "");
  assert.equal(linkValueOrEmpty("http://monito.io/x"), "");
  assert.equal(linkValueOrEmpty("javascript:alert(1)"), "");
  assert.equal(linkValueOrEmpty("https://monito.io/x?a=1&b=2"), "https://monito.io/x?a=1&amp;b=2");
});
