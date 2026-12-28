import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { personalBodyHtml } from "../src/domain/noticeBody.ts";
import { explanationValue, noticeBodyHtml } from "../src/domain/noticeMail.ts";
import { buildReportModel, MAIN_SCORE_LABEL, type ReportInput } from "../src/domain/reportModel.ts";
import { checklist, linkReadiness, reviewProgress } from "../src/domain/operationsStatus.ts";

const base: ReportInput = {
  name: "김민수", rank: "Professional", isLeader: false, stdField: "SW(WEB)", roundLabel: "1차 (26.10.21)",
  mainRaw: 82, vibeConverted: 15, bonusCerts: [{ name: "PCCP Lv.3", points: 5 }],
  lastYear: null, year: 2026, skills: [], overallComment: "", strengths: [], improvements: [],
};
const links = {
  ResultPdfUrl: explanationValue("https://contoso.sharepoint.com/sites/Contoso_Demo/CONTOSO/결과지/a@x.com/r/report.pdf"),
  MonitoUrl: explanationValue("https://monito.io/r/1?a=1&b=2"),
  ExplanationUrl: explanationValue("https://contoso.sharepoint.com/h"),
};

test("To-be 바이브코딩 대상(바이브를 반영하는 연도): 본진단 × 80% + 바이브코딩 + 가점 = 최종점수, 등급·다음 등급·직급 대비", () => {
  const html = personalBodyHtml(buildReportModel({ ...base, year: 2027 }), links);
  assert.ok(html.includes("2027년 기술인증제(본진단 · 바이브코딩 진단)에 응시해"));
  assert.ok(html.includes(">65.6<") && html.includes("본진단 82점 × 80%"));
  assert.ok(html.includes(">15<") && html.includes("20점 만점"));
  assert.ok(html.includes(">86<"));
  assert.ok(html.includes("Expert(90점)까지 4점"));
  assert.ok(html.includes("✓ 달성") && html.includes("Professional 기준"));
  assert.ok(html.includes("기술인증제 결과 · SW(WEB)") && html.includes("러닝라운지 · SW(WEB) 해설지"));
});

// 결정기록 J73: 2026년은 바이브 대상 분야도 일반 대상과 같은 메일이다 (바이브 글자 없음, 본진단 100%)
test("2026년 SW(WEB) 응시자는 일반 대상과 같은 메일: 바이브코딩 글자가 없고 본진단 점수 그대로", () => {
  const html = personalBodyHtml(buildReportModel(base), links);
  assert.equal(html.includes("바이브"), false);
  assert.ok(html.includes("2026년 기술인증제에 응시해") || !html.includes("(본진단 · 바이브코딩 진단)"));
  assert.ok(html.includes(">82<") && html.includes("100점 만점"));
  assert.ok(html.includes(">87<"));
  assert.ok(html.includes("Expert(90점)까지 3점"));
});

test("To-be 일반 대상: 바이브코딩 칸이 없고 기술인증제 본 진단점수는 본진단 점수, 미달성", () => {
  const html = personalBodyHtml(buildReportModel({ ...base, stdField: "Cloud", mainRaw: 50, vibeConverted: null, rank: "Specialist" }), links);
  assert.ok(!html.includes("바이브코딩 점수") && !html.includes("(본진단 · 바이브코딩 진단)"));
  assert.ok(html.includes(">50<") && html.includes("100점 만점"));
  assert.ok(html.includes(">55<"));
  assert.ok(html.includes("Basic(60점)까지 5점"));
  assert.ok(html.includes("미달성"));
});

// Contoso 11/10 회신(결정기록 J82): 첫 점수 카드 이름은 결과지 점수 산식 첫 칸과 같은 「기술인증제 본 진단점수」. 다른 카드와 점수 높이가 맞게 한 줄(nowrap) 칸에 둔다
test("첫 점수 카드 이름은 일반·바이브 양식 모두 「기술인증제 본 진단점수」 한 줄이다", () => {
  for (const year of [2026, 2027]) {
    const html = personalBodyHtml(buildReportModel({ ...base, year }), links);
    assert.ok(html.includes(`white-space:nowrap"><div style="font-size:11px;color:#52514e">${MAIN_SCORE_LABEL}</div>`), String(year));
    assert.ok(!html.includes("기술인증제 점수"), String(year));
  }
  assert.equal(MAIN_SCORE_LABEL, "기술인증제 본 진단점수");
});

test("버튼 3개가 각자 링크를 갖고, 링크가 없는 버튼은 「링크 준비 중」으로 둔다", () => {
  const m = buildReportModel(base);
  const html = personalBodyHtml(m, links);
  assert.equal([...html.matchAll(/<a href=/g)].length, 3);
  for (const href of Object.values(links)) assert.ok(html.includes(`href="${href}"`), href);
  assert.ok(html.indexOf("내 결과지 다운로드") < html.indexOf("문항별 정오답 확인") && html.indexOf("문항별 정오답 확인") < html.indexOf("해설지 보기"));
  const partial = personalBodyHtml(m, { ExplanationUrl: links.ExplanationUrl });
  assert.equal([...partial.matchAll(/<a href=/g)].length, 1);
  assert.equal([...partial.matchAll(/링크 준비 중/g)].length, 2);
});

test("도입 문장: 결과지 링크가 있을 때만 「다운로드 버튼으로 받으실 수 있습니다」라고 쓰고, 없으면 준비 중이라고만 쓴다 (#35)", () => {
  const m = buildReportModel(base);
  const withPdf = personalBodyHtml(m, links);
  assert.ok(withPdf.includes("응시 결과를 아래와 같이 안내드리며, 결과지(PDF)는 아래 <b>다운로드 버튼</b>으로 받으실 수 있습니다."));
  assert.ok(!withPdf.includes("현재 준비 중"));
  for (const without of [{ ...links, ResultPdfUrl: "" }, { MonitoUrl: links.MonitoUrl, ExplanationUrl: links.ExplanationUrl }, {}]) {
    const html = personalBodyHtml(m, without);
    assert.ok(!html.includes("다운로드 버튼</b>으로 받으실 수 있습니다"), "눌러 받을 버튼이 없는데 다운로드 버튼이 있다고 쓰면 안 된다");
    assert.ok(html.includes("응시 결과를 아래와 같이 안내드립니다. 결과지(PDF) 링크는 현재 준비 중입니다."));
  }
  // 다른 링크가 없어도 결과지 링크가 있으면 문장은 그대로다
  assert.ok(personalBodyHtml(m, { ResultPdfUrl: links.ResultPdfUrl }).includes("다운로드 버튼</b>으로 받으실 수 있습니다"));
});

test("링크가 없는 칸은 버튼(<a>)이 아니라 회색 「링크 준비 중」 상자이고, 운영 현황 화면의 안내도 같은 말을 한다 (#35)", () => {
  const html = personalBodyHtml(buildReportModel(base), {});
  assert.equal([...html.matchAll(/<a href=/g)].length, 0, "눌리는 버튼이 없다");
  assert.equal([...html.matchAll(/링크 준비 중/g)].length, 3, "세 칸 모두 같은 문구");
  assert.equal([...html.matchAll(/bgcolor="#b8bcc4"/g)].length, 3, "세 칸 모두 회색 상자");
  // 화면 안내(운영 현황 점검표)는 「빠집니다」가 아니라 이 상자를 말한다
  const people = [{ id: "P1", field: "SW(WEB)", dept: "A실", reviewState: "자동통과" as const, hasMonitoLink: false }];
  const items = checklist({
    review: reviewProgress(people, 100, false),
    links: linkReadiness(people, { pdfKeys: new Set<string>(), explanationFields: new Set<string>() }),
    send: null, notices: undefined,
  });
  for (const id of ["pdf", "monito", "explanation"] as const) {
    const detail = items.find((i) => i.id === id)?.detail ?? "";
    assert.match(detail, /칸이 회색 「링크 준비 중」 상자로 나갑니다/, id);
    assert.doesNotMatch(detail, /빠집니다/, id);
  }
});

test("성명·기술분야는 이스케이프한다", () => {
  const html = personalBodyHtml(buildReportModel({ ...base, name: "<b>가</b>" }), links);
  assert.ok(html.includes("&lt;b&gt;가&lt;/b&gt; 님") && !html.includes("<b>가</b>"));
});

test("T3: 메일 미리보기의 해설지 버튼은 한 개다 — 본문의 「해설지 보기」뿐이고 옛 미리보기의 러닝라운지 버튼과 learningLoungeUrl은 앱에 없다", () => {
  const html = personalBodyHtml(buildReportModel(base), links);
  assert.equal([...html.matchAll(/해설지 보기/g)].length, 1);
  assert.ok(html.includes("러닝라운지 · SW(WEB) 해설지"));
  const srcDir = fileURLToPath(new URL("../src", import.meta.url));
  // 옛 미리보기(EmailPreviewCard)는 지웠다. 파일이 다시 생기면 러닝라운지 버튼이 되살아날 수 있어 막는다
  assert.equal(existsSync(join(srcDir, "components", "EmailPreviewCard.tsx")), false);
  // data/sharepoint.ts는 옛 변환기 출력에 이 필드가 남아 있어도 읽힌다는 주석에만 이름을 적는다.
  // engine/score/process.ts는 파이썬 채점 결과(normalized)와 바이트까지 같아야 해서 빈 값("")으로 내보낸다
  const allowed = ["data/sharepoint.ts", "engine/score/process.ts"];
  const offenders = (readdirSync(srcDir, { recursive: true }) as string[])
    .filter((f) => /\.tsx?$/.test(f) && !allowed.includes(f.replaceAll("\\", "/")))
    .filter((f) => readFileSync(join(srcDir, f), "utf8").includes("learningLoungeUrl"));
  assert.deepEqual(offenders, []);
});

const CONTACT = "결과와 관련해 궁금하신 점은 인재육성팀으로 문의해 주시기 바랍니다.";
const SIGNATURE = "<b>인재육성팀 드림</b>";
const CONFIDENTIAL = "본 메일과 결과지는 응시자 본인에게만 발송되며, 외부 공유 및 전달을 금합니다.";

test("하단은 최종 메일 시안(10/29)과 같다: TIP 박스 → 문의 문구 → 서명 → 구분선 아래 안내", () => {
  for (const model of [buildReportModel(base), buildReportModel({ ...base, stdField: "Cloud", vibeConverted: null })]) {
    const html = personalBodyHtml(model, links);
    const order = ["TIP.", CONTACT, SIGNATURE, "border-top:1px solid #e6e8ee", CONFIDENTIAL].map((text) => html.indexOf(text));
    assert.ok(order[0] > 0 && order.every((at, i) => i === 0 || at > order[i - 1]), `하단 순서: ${order}`);
    // 서명 줄에는 서명만 있고, 안내 줄에는 시안의 한 문장만 있다
    assert.ok(html.includes(`${SIGNATURE}</p>`));
    assert.ok(html.includes(`color:#8a8f99">${CONFIDENTIAL}</p>`));
  }
});

test("본문에 이의신청과 확정 전 문구, 시안에 없는 문장이 없고 치환 안 된 자리도 남지 않는다", () => {
  for (const model of [buildReportModel(base), buildReportModel({ ...base, stdField: "Cloud", vibeConverted: null })]) {
    const html = personalBodyHtml(model, links);
    for (const gone of ["이의신청", "확정 후 입력", "앞으로의 성장을 응원합니다", "기술인증제 담당", "발신 전용 공유 사서함", "{{"]) assert.ok(!html.includes(gone), gone);
  }
});

test("공통 본문(BodyHtml)과 대상자별 본문의 하단 문구가 같다", () => {
  const common = noticeBodyHtml(2026);
  const personal = personalBodyHtml(buildReportModel(base), links);
  for (const text of [CONTACT, SIGNATURE, CONFIDENTIAL]) {
    assert.ok(common.includes(text), `공통 본문: ${text}`);
    assert.ok(personal.includes(text), `대상자별 본문: ${text}`);
  }
});
