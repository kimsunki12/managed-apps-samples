// 결과 안내 메일. 발송은 메일 흐름 담당자의 PA 솔루션(HRResultNotice, app/mail_flow/)이 맡는다
// 그 흐름의 입력은 SharePoint 목록 둘이다
//   결과안내 목록(발표 1건 1행): MailSubject, BodyHtml, Label1~5, Format1~5
//   대상자 목록(1명 1행): Title(성명), RecipientEmail, Value1~5
// 흐름은 BodyHtml의 {{Name}}을 성명으로, {{ResultTable}}을 항목 행들로 바꾼다 (02_개발설계서.md 5-2 SelectRows·MailBody)
// renderNoticeMail은 그 치환을 그대로 옮긴 것이다. 미리보기 화면이 실제 발송 본문과 같아야 해서 흐름과 다르게 고치지 않는다
import type { ReportModel } from "./reportModel.ts";
import { EXPLANATION_PLACEHOLDER, normalizeExplanationUrl } from "./explanationLinks.ts";
import { COMMON_EXPLANATION_URL } from "../data/environment.ts";

export interface NoticeLabel {
  label: string;
  /** {v} 자리에 값이 들어간다. 비우면 값만 */
  format: string;
}

/** 결과안내 목록 Label1~5 / Format1~5 */
export const NOTICE_LABELS: NoticeLabel[] = [
  { label: "최종 등급", format: "" },
  { label: "최종 점수", format: "{v}점" },
  { label: "Target 등급", format: "" },
  { label: "다음 등급까지", format: "" },
  { label: "역량평가 반영 (기술전문성)", format: "" },
];

/** 대상자 목록 Value1~5. 값에 HTML 특수문자가 오면 흐름이 그대로 넣으므로 여기서 미리 바꿔 둔다 */
export function noticeValues(m: ReportModel): string[] {
  const values = [
    m.grade,
    m.finalScoreText,
    `${m.target} ${m.targetOk ? "달성" : "미달성"} (${m.groupLabel} 기준)`,
    m.nextGrade && m.pointsToNextText ? `${m.nextGrade}까지 ${m.pointsToNextText}점` : "최고 등급 (Expert)",
    // 직전년도 등급이 반영되면 그 연도를 밝힌다 (01_요구사항 6.2.1)
    `${m.competency.points}점 (${m.competency.level})${m.reflected.year !== m.year ? ` · ${m.reflected.year}년 ${m.reflected.grade} 반영` : ""}`,
  ];
  return values.map(escapeHtml);
}

/** 메일 제목 (To-be 이미지). 흐름이 제목의 {{Name}}을 바꾸기 전(15 R1)에는 이름을 넣지 않는다 */
export function noticeSubject(year: number, _round: number, withName = false): string {
  return `[기술인증제] ${year}년 기술인증제 결과 안내${withName ? " ({{Name}} 님)" : ""}`;
}

/** 공통(임시) 해설지 링크. 흐름이 대상자별 링크를 넣기 전(02 H6)에는 이 링크를 본문에 직접 넣는다.
 *  해설지는 응시가 끝난 뒤 Contoso가 차수·기술분야별 SharePoint 링크를 보낸다(02 C7·C8). 그 링크는 관리 화면에서 넣는다. 값은 environment.ts */
export const EXPLANATION_URL = COMMON_EXPLANATION_URL;

/** 메일 본문 버튼 3개 (2026-10-28 화면 리뷰. 기준은 PwC 29쪽 ④ 「메일 내 PDF, 정오답 확인 URL, 해설지 확인 URL」).
 *  링크는 대상자마다 다르다. 앱이 대상자 행의 같은 이름 열에 쓰고, 흐름이 본문의 {{열 이름}} 자리를 그 값으로 바꾼다 (15 R1) */
export const NOTICE_LINKS = [
  { column: "ResultPdfUrl", label: "결과 보고서(PDF) 보기" },
  { column: "MonitoUrl", label: "정오답 확인 (Monito)" },
  { column: "ExplanationUrl", label: "해설지 보기" },
] as const;
export type NoticeLinkColumn = (typeof NOTICE_LINKS)[number]["column"];
export type NoticeHrefs = Record<NoticeLinkColumn, string>;
export const linkPlaceholder = (column: NoticeLinkColumn) => `{{${column}}}`;
/** 흐름이 바꿀 자리만 둔 본문 */
export const PLACEHOLDER_HREFS: NoticeHrefs = { ResultPdfUrl: linkPlaceholder("ResultPdfUrl"), MonitoUrl: linkPlaceholder("MonitoUrl"), ExplanationUrl: EXPLANATION_PLACEHOLDER };

/** 메일 본문 버튼 한 칸. Outlook에서도 버튼 모양이 유지되게 표 한 칸에 배경색을 두고 링크를 넣는다.
 *  링크 자리({{…}})면 그대로 두고, 주소면 검사·정규화해 넣는다 */
function buttonCell(label: string, url: string): string {
  const href = /^\{\{[A-Za-z]+\}\}$/.test(url) ? url : escapeHtml(normalizeExplanationUrl(url));
  return `  <td bgcolor="#1f3f8f" style="background:#1f3f8f;border-radius:6px;padding:10px 18px"><a href="${href}" target="_blank" style="color:#ffffff;text-decoration:none;font-weight:bold">${label}</a></td>`;
}

/** 버튼 한 줄. 링크가 빈 버튼은 넣지 않는다 (흐름이 대상자별 링크를 바꿔 넣기 전에는 결과지·정오답 버튼이 빠진다).
 *  이 앱은 항상 대상자별 본문(noticeBody.ts)을 써서 보내고, 그 본문은 빈 링크를 빼지 않고 회색 「링크 준비 중」 상자로 둔다 */
export function linkButtonsHtml(hrefs: Partial<NoticeHrefs>): string {
  const cells = NOTICE_LINKS.filter((l) => hrefs[l.column]).map((l) => buttonCell(l.label, hrefs[l.column]!));
  if (!cells.length) return "";
  const gap = '  <td style="width:8px"></td>';
  return ['<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse"><tr>', cells.join(`\n${gap}\n`), "</tr></table>"].join("\n");
}

export function explanationButtonHtml(url: string): string {
  return linkButtonsHtml({ ExplanationUrl: url });
}

/** 대상자 목록 링크 열(ResultPdfUrl·MonitoUrl·ExplanationUrl)에 넣을 값. 흐름이 그대로 href 안에 넣으므로 Value1~5처럼 미리 이스케이프한다 */
export function explanationValue(url: string): string {
  return escapeHtml(normalizeExplanationUrl(url));
}

/** 받은 데이터의 링크(Monito 개인 링크, 저장한 PDF 주소). 비었거나 받지 않는 주소면 빈 값이다. 빈 값이면 그 사람의 대상자별 메일에서는 그 칸이 회색 「링크 준비 중」 상자로 나간다 */
export function linkValueOrEmpty(url: string | undefined): string {
  if (!url) return "";
  try { return explanationValue(url); } catch { return ""; }
}

/** 메일 하단 문구. 최종 메일 시안(2026-10-29)의 문구와 순서(문의 문구 → 서명 → 구분선 아래 안내)를 따른다.
 *  공통 본문(noticeBodyHtml)과 대상자별 본문(noticeBody.ts)이 같이 쓴다. 이의신청 안내는 시안에 없다 */
export const NOTICE_CONTACT_LINE = "결과와 관련해 궁금하신 점은 인재육성팀으로 문의해 주시기 바랍니다.";
export const NOTICE_SIGNATURE = "인재육성팀 드림";
export const NOTICE_CONFIDENTIAL_NOTE = "본 메일과 결과지는 응시자 본인에게만 발송되며, 외부 공유 및 전달을 금합니다.";

/** 결과안내 목록 BodyHtml 공통 본문. 흐름이 대상자별 본문(PersonalBodyHtml)을 받지 못할 때의 대체 본문이다 */
export function noticeBodyHtml(year: number, hrefs: Partial<NoticeHrefs> = { ExplanationUrl: EXPLANATION_URL }): string {
  return [
    "<p>안녕하세요, {{Name}}님.</p>",
    `<p>${year}년 기술인증제에 응시해 주셔서 감사합니다. 개인별 결과를 안내드립니다.</p>`,
    "<p><b>1) 기술인증제 결과</b></p>",
    '<table border="1" cellpadding="6" style="border-collapse:collapse">',
    '  <tr style="background:#f2f2f2"><th>구분</th><th>결과</th></tr>',
    "  {{ResultTable}}",
    "</table>",
    "<p><b>2) 상세 결과와 문항 해설</b></p>",
    "<p>점수 산출식, 역량평가 반영, 핵심스킬별 진단, 성장경로 가이드는 결과 보고서(PDF)에서 확인하실 수 있습니다. 결과 보고서는 본인만 열람할 수 있습니다.</p>",
    "<p>문항별 정오답은 시험 결과 화면(Monito)에서, 문항 해설은 해설지에서 확인하실 수 있습니다.</p>",
    linkButtonsHtml(hrefs),
    "<p>※ 시험 결과 화면의 문제 순서는 개인별로 다르게 출제되어 해설지와 다를 수 있습니다. 문항 번호가 아니라 문제 제목으로 대조해 주십시오.</p>",
    `<p>${NOTICE_CONTACT_LINE}</p>`,
    `<p><b>${NOTICE_SIGNATURE}</b></p>`,
    `<p style="margin:14px 0 0;padding-top:8px;border-top:1px solid #e6e8ee;font-size:11px;color:#8a8f99">${NOTICE_CONFIDENTIAL_NOTE}</p>`,
  ].join("\n");
}

/** 흐름의 BuildRows → FilterRows → SelectRows → MailBody
 *  links: 대상자 행 링크 열 값(explanationValue로 만든 이스케이프된 주소). 흐름 R1의 {{열 이름}} 치환을 옮긴 것 */
export function renderNoticeMail(bodyHtml: string, name: string, labels: NoticeLabel[], values: string[], links: Partial<NoticeHrefs> = {}): string {
  const rows = labels
    .map((l, i) => ({ label: l.label, value: values[i] ?? "", fmt: l.format }))
    .filter((r) => r.label !== "")
    .map((r) => `<tr><td>${r.label}</td><td>${r.fmt === "" ? r.value : r.fmt.replaceAll("{v}", r.value)}</td></tr>`);
  // 흐름의 replace()는 모든 자리를 바꾼다. 성명은 흐름이 그대로 넣으므로 목록에는 이스케이프한 값을 쓴다
  let html = bodyHtml.replaceAll("{{Name}}", name).replaceAll("{{ResultTable}}", rows.join(""));
  for (const l of NOTICE_LINKS) html = html.replaceAll(linkPlaceholder(l.column), links[l.column] ?? "");
  return html;
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** 첨부 PDF 파일명 (머지작업 AttachmentPath 열에 들어갈 이름) */
export function noticePdfName(year: number, round: number, name: string): string {
  return `${year}_기술인증제_${round}차_결과보고서_${name}.pdf`;
}
