// 01-③ 카드의 분야명이 카드 안에 들어가게 맞춘다 (J103, Contoso 고객 담당자 11-23 09:39).
// 분야명은 카드 폭을 늘리지 않는다(resultReport.css contain:inline-size). 줄바꿈은 CSS가 먼저 한다: 괄호 앞, 그래도 넓으면 괄호 안 「/」 뒤(L-2, FieldBreak).
// 낱말 · 「/」 조각은 자르지 않는다. 그래도 어느 조각이 분야 줄 폭보다 넓으면 글자를 0.1px씩 줄인다(최소 7px). 한 줄의 카드(ghost 포함)는 같은 크기로 맞춰
// 분야 줄 높이와 등급 · 점수 · 막대 높이가 어긋나지 않게 한다. 7px로도 넘치면(카드 3장 이상) 그 조각 안 띄어쓰기 자리에서도 줄을 바꾸고 다시 맞춘다(loose).
// 등급도 카드보다 넓으면 줄의 등급 글자를 함께 줄인다(fitTrendGrades). 화면은 TrendField가, PDF는 renderReportPdf가 인라인 스타일을 복사하기 전에 부른다

export const TREND_FIELD = ".rr-trend-field";
export const FIELD_MIN_FONT = 7;
const TENTHS = 10;
/** 반올림 오차로 보는 넘침(px) */
const SLACK = 0.25;

/** 분야명 글자가 자기 줄 상자(= 카드 안쪽 폭) 밖으로 나갔는지 */
function overflows(field: HTMLElement): boolean {
  const box = field.getBoundingClientRect();
  const range = field.ownerDocument.createRange();
  range.selectNodeContents(field);
  return [...range.getClientRects()].some((r) => r.width > 0 && (r.left < box.left - SLACK || r.right > box.right + SLACK));
}

/** 7px로도 넘치는 줄(카드 3장 이상에서 「(Data Analyst)」처럼 「/」가 없는 괄호 조각)은 그 조각 안 띄어쓰기 자리에서도 줄을 바꾼다(J103 보완). 낱말은 자르지 않는다 */
export const FIELD_LOOSE = "loose";

/** 한 추이 줄(.rr-trend)의 분야명을 맞춘다. 돌려주는 값: 글자 크기(px), 카드 안에 들어갔는지, 띄어쓰기 자리에서도 줄을 바꿨는지 */
export function fitTrendField(trend: HTMLElement): { font: number; fits: boolean; loose?: true } {
  const fields = [...trend.querySelectorAll<HTMLElement>(TREND_FIELD)];
  trend.classList.remove(FIELD_LOOSE);
  for (const field of fields) field.style.fontSize = "";
  if (!fields.length) return { font: 0, fits: true };
  const base = parseFloat(trend.ownerDocument.defaultView!.getComputedStyle(fields[0]).fontSize);
  const shrink = () => shrinkUntil(fields, base, FIELD_MIN_FONT, () => fields.some(overflows));
  const fit = shrink();
  if (fit.fits) return fit;
  for (const field of fields) field.style.fontSize = "";
  trend.classList.add(FIELD_LOOSE);
  return { ...shrink(), loose: true };
}

/** 글자를 0.1px씩 줄여 over()가 거짓이 되는 가장 큰 크기를 찾는다(최소 min). 처음부터 맞으면 그대로 둔다 */
function shrinkUntil(els: HTMLElement[], base: number, minFont: number, over: () => boolean): { font: number; fits: boolean } {
  if (!over()) return { font: base, fits: true };
  // 글자 크기는 0.1px 단위 정수(tenths)로 세어 소수 오차 없이 한 칸씩 줄인다
  const min = minFont * TENTHS;
  for (let tenths = Math.round(base * TENTHS) - 1; ; tenths -= 1) {
    const font = Math.max(tenths, min) / TENTHS;
    for (const el of els) el.style.fontSize = `${font}px`;
    if (!over()) return { font, fits: true };
    if (tenths <= min) return { font, fits: false };
  }
}

export function fitTrendFields(root: ParentNode): void {
  root.querySelectorAll<HTMLElement>(".rr-trend").forEach((trend) => { fitTrendField(trend); });
}

/** 카드 안쪽(테두리 · 여백 뺀) 폭 밖으로 나간 글이 있는지 */
function outsideCol(el: HTMLElement): boolean {
  const col = el.parentElement!;
  const style = col.ownerDocument.defaultView!.getComputedStyle(col);
  const box = col.getBoundingClientRect();
  const left = box.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft);
  const right = box.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight);
  const range = el.ownerDocument.createRange();
  range.selectNodeContents(el);
  return [...range.getClientRects()].some((r) => r.width > 0 && (r.left < left - SLACK || r.right > right + SLACK));
}

/** 카드가 좁아(3장 이상) 등급(「Advanced」 등)이 카드 안쪽보다 넓으면 그 줄의 등급 글자를 함께 줄인다(최소 7px). 등급은 한 줄(낱말을 자르지 않는다) */
export function fitTrendGrades(root: ParentNode): void {
  const rows = "matches" in root && (root as Element).matches(".rr-trend") ? [root as HTMLElement] : [...root.querySelectorAll<HTMLElement>(".rr-trend")];
  for (const trend of rows) {
    const grades = [...trend.querySelectorAll<HTMLElement>(":scope > .rr-trend-col > small")];
    for (const grade of grades) grade.style.fontSize = "";
    if (!grades.length) continue;
    const base = parseFloat(trend.ownerDocument.defaultView!.getComputedStyle(grades[0]).fontSize);
    shrinkUntil(grades, base, FIELD_MIN_FONT, () => grades.some(outsideCol));
  }
}
