// 대상자별 결과 안내 메일 본문. 기준은 「이메일 본문 최종 To-be 이미지」(2026-10-28 13:58 고객 담당자, Contoso Mini PoC 앱 리뷰 채팅, 일반·바이브코딩 대상 2장)
// 점수 카드·버튼 링크·기술분야가 사람마다 달라 본문 전체를 앱이 만들고 대상자 행 PersonalBodyHtml 열에 쓴다.
// 흐름(FL-M02·FL-M03 본문_만들기)은 PersonalBodyHtml이 있으면 공통 BodyHtml 대신 그대로 보낸다 (15 R1)
// Outlook에서 모양이 유지되게 표와 인라인 스타일만 쓴다
import { MAIN_SCORE_LABEL, type ReportModel } from "./reportModel.ts";
import { GRADE_FLOOR } from "./certRules.ts";
import { NOTICE_CONFIDENTIAL_NOTE, NOTICE_CONTACT_LINE, NOTICE_SIGNATURE, escapeHtml, type NoticeHrefs } from "./noticeMail.ts";

const FONT = "font-family:'Malgun Gothic','Apple SD Gothic Neo',sans-serif";
const BLUE = "#1f4fa8";

function card(title: string, value: string, sub: string, valueColor = "#1d2433", bg = "#ffffff"): string {
  // 파란 칸(최종점수)은 글자를 모두 흰색 계열로 둔다
  const dark = bg !== "#ffffff";
  return `<td align="center" valign="top" style="background:${bg};border-radius:6px;padding:8px 6px;width:25%;white-space:nowrap">`
    + `<div style="font-size:11px;color:${dark ? "#ffffff" : "#52514e"}">${title}</div>`
    + `<div style="font-size:22px;font-weight:bold;color:${valueColor};line-height:1.3">${value}</div>`
    + `<div style="font-size:10px;color:${dark ? "#c9d6f5" : "#8a8f99"}">${sub}</div></td>`;
}
const op = (s: string) => `<td align="center" style="color:#8a8f99;font-size:14px;padding:0 4px">${s}</td>`;

/** 버튼 한 칸. 링크가 없으면 버튼 대신 회색 칸에 「링크 준비 중」을 둔다 (화면 안내 · 변환기 보고 · 절차서가 같은 표현을 쓴다. 이 문구를 바꾸면 operationsStatus.ts의 GRAY_BOX_TEXT도 같이) */
function linkButton(no: number, title: string, sub: string, href: string, color: string, arrow: string, badge = ""): string {
  const inner = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>`
    + `<td width="28" style="color:#ffffff;font-size:13px;font-weight:bold"><span style="display:inline-block;width:20px;height:20px;line-height:20px;text-align:center;border-radius:10px;background:#ffffff;color:${href ? color : "#8a8f99"}">${no}</span></td>`
    + (badge ? `<td width="40"><span style="background:#ffffff;color:${color};font-size:10px;font-weight:bold;padding:2px 5px;border-radius:3px">${badge}</span></td>` : "")
    + `<td style="color:#ffffff"><div style="font-size:14px;font-weight:bold">${title}</div><div style="font-size:11px;opacity:.9">${href ? sub : "링크 준비 중"}</div></td>`
    + `<td width="20" align="right" style="color:#ffffff;font-size:16px;font-weight:bold">${href ? arrow : ""}</td></tr></table>`;
  const bg = href ? color : "#b8bcc4";
  return `<td bgcolor="${bg}" style="background:${bg};border-radius:6px;padding:10px 14px">`
    + (href ? `<a href="${href}" target="_blank" style="text-decoration:none;display:block">${inner}</a>` : inner) + "</td>";
}

/** links는 대상자 행 링크 열 값(이스케이프된 주소, 없으면 빈 값) */
export function personalBodyHtml(m: ReportModel, links: Partial<NoticeHrefs>): string {
  const name = escapeHtml(m.name), field = escapeHtml(m.stdField);
  const next = m.nextGrade && m.pointsToNextText ? `${m.nextGrade}(${GRADE_FLOOR[m.nextGrade]}점)까지 ${m.pointsToNextText}점` : "최고 등급";
  const scoreCards = [
    // 카드 이름은 한 줄(white-space:nowrap)로 둔다. 두 줄로 바꾸면 이 칸 점수만 아래로 내려가 다른 칸과 높이가 어긋난다 (J82 캡처)
    card(MAIN_SCORE_LABEL, m.isVibe ? m.mainWeightedText : m.mainRawText, m.isVibe ? `본진단 ${m.mainRawText}점 × 80%` : "100점 만점", BLUE),
    ...(m.isVibe ? [op("+"), card("바이브코딩 점수", m.vibeText, "20점 만점", "#6b3fb5")] : []),
    op("+"), card("자격증 가점", m.certBonusText, m.certBonus > 0 ? "가점 자격증 보유" : "해당 없음", "#1e8e4f"),
    op("="), card("최종점수", m.finalScoreText, "/ 100", "#ffffff", BLUE),
  ].join("");
  const okColor = m.targetOk ? "#1e8e4f" : "#e8710a";
  // 결과지 링크가 없으면 아래 버튼이 회색 「링크 준비 중」 상자로 나간다. 그때는 「다운로드 버튼으로 받으실 수 있습니다」라고 쓰지 않는다
  const intro = links.ResultPdfUrl
    ? "응시 결과를 아래와 같이 안내드리며, 결과지(PDF)는 아래 <b>다운로드 버튼</b>으로 받으실 수 있습니다."
    : "응시 결과를 아래와 같이 안내드립니다. 결과지(PDF) 링크는 현재 준비 중입니다.";
  return [
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="${FONT};max-width:680px;color:#1d2433;font-size:13px;line-height:1.6">`,
    `<tr><td bgcolor="${BLUE}" style="background:${BLUE};border-bottom:4px solid #f2b400;padding:18px 22px;color:#ffffff">`,
    `<div style="font-size:11px;opacity:.85">Contoso · 인재육성팀</div>`,
    `<div style="font-size:22px;font-weight:bold">${m.year} 기술인증제 결과 안내</div>`,
    `<div style="font-size:12px;opacity:.85">기술인증제 결과 · ${field}</div></td></tr>`,
    `<tr><td style="padding:18px 22px">`,
    `<p style="margin:0 0 14px">안녕하세요, ${name} 님.<br>${m.year}년 기술인증제${m.isVibe ? "(본진단 · 바이브코딩 진단)" : ""}에 응시해 주셔서 감사합니다.<br>${intro}</p>`,
    `<div style="border-left:3px solid ${BLUE};padding-left:6px;font-weight:bold;margin:0 0 8px">결과 요약</div>`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="6"><tr>`,
    `<td valign="top" style="background:#eef3fd;border-radius:8px;padding:8px;width:60%"><div style="font-size:11px;font-weight:bold;margin:0 0 4px">최종점수 산출</div>`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>${scoreCards}</tr></table></td>`,
    `<td align="center" valign="middle" style="background:#f2f4f7;border-radius:8px;padding:8px"><div style="font-size:11px;font-weight:bold">최종 등급</div>`,
    `<div style="display:inline-block;border:2px solid ${BLUE};color:${BLUE};border-radius:4px;padding:1px 10px;font-size:15px;font-weight:bold;margin:4px 0">${m.grade}</div>`,
    `<div style="font-size:10px;color:#52514e">${next}</div></td>`,
    `<td align="center" valign="middle" style="background:${m.targetOk ? "#e9f6ee" : "#fff1e6"};border-radius:8px;padding:8px"><div style="font-size:11px;font-weight:bold">직급 대비</div>`,
    `<div style="display:inline-block;background:${okColor};color:#ffffff;border-radius:4px;padding:2px 10px;margin:4px 0"><div style="font-size:9px">Target 등급</div><div style="font-size:14px;font-weight:bold">${m.targetOk ? "✓ 달성" : "미달성"}</div></div>`,
    `<div style="font-size:10px;color:${okColor}">${escapeHtml(m.rank || m.groupLabel)} 기준</div></td>`,
    `</tr></table>`,
    `<div style="border-left:3px solid ${BLUE};padding-left:6px;font-weight:bold;margin:16px 0 8px">결과 확인하기</div>`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="6"><tr>`,
    linkButton(1, "내 결과지 다운로드", "결과지 PDF · 점수 · 등급 · 핵심스킬 진단 · 성장경로 가이드", links.ResultPdfUrl ?? "", "#e0281e", "↓", "PDF").replace("<td ", '<td colspan="2" '),
    `</tr><tr>`,
    linkButton(2, "문항별 정오답 확인", "Monito · 본인 응시 결과", links.MonitoUrl ?? "", "#f08c00", "→"),
    linkButton(3, "해설지 보기", `러닝라운지 · ${field} 해설지`, links.ExplanationUrl ?? "", "#0f5cad", "→"),
    `</tr></table>`,
    `<div style="background:#f5f7fb;border-radius:6px;padding:10px 12px;margin:8px 6px;font-size:12px"><b style="color:${BLUE}">TIP.</b> 해설지에서 <b style="color:${BLUE}">문제 제목</b>으로 검색하시면 해당 문항의 해설을 바로 찾으실 수 있습니다. 응시자별로 문제 순서가 달라, 문항 번호 대신 문제 제목으로 확인해 주세요.</div>`,
    `<p style="margin:14px 0 4px">${NOTICE_CONTACT_LINE}</p>`,
    `<p style="margin:10px 0 0"><b>${NOTICE_SIGNATURE}</b></p>`,
    `<p style="margin:14px 0 0;padding-top:8px;border-top:1px solid #e6e8ee;font-size:11px;color:#8a8f99">${NOTICE_CONFIDENTIAL_NOTE}</p>`,
    `</td></tr></table>`,
  ].join("\n");
}
