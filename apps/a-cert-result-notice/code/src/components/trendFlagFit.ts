// 01-③ 카드 위 알약(「2026년 역량평가 반영」 · 「멀티스킬 +1」 · 「멀티스킬 미취득」 …)을 자기 카드 바깥 테두리 폭 안에 맞춘다 (J102, Contoso 고객 담당자 11-20 18:00).
// 카드에 들어가면 그대로(9px · 좌우 여백 8px) 둔다. 넘치면 좌우 여백을 4px(빗금 알약은 2px)로 줄이고(tight), 그래도 넘치면 글자를 줄인다(최소 7px).
// 7px로도 안 들어가면 카드가 1 · 2장일 때는 그 카드의 최소 폭을 알약만큼 넓힌다(J103: 분야명이 카드 폭을 늘리지 않는다).
// 카드가 3장 이상이면 카드 폭은 똑같이 나누고(resultReport.css) 넓히지 않는다. 대신 알약을 띄어쓰기 자리에서 줄을 바꾸고(wrap),
// 줄 수가 가장 적은 모양 중 가장 큰 글자를 고른 뒤 그 줄의 모든 카드 윗 여백을 알약 높이만큼 함께 늘려 글이 가려지지 않게 한다(J103 보완).
// 줄을 바꾼 알약은 둥근 네모(6px) · 줄 고르게 나눔이고, 빗금 알약은 회색 테두리를 1.5px로 얇게 해 최대 2줄에 넣는다(J104 보완).
// 문구는 그대로다. 화면은 TrendTag가 글꼴을 읽은 뒤 · 카드 폭이 바뀔 때, PDF는 renderReportPdf가 인라인 스타일을 복사하기 전에 부른다

export const TREND_FLAG = ".rr-trend-flag";
export const FLAG_TIGHT = "tight";
export const FLAG_WRAP = "wrap";
export const FLAG_MIN_FONT = 7;
/** 알약 양끝과 카드 바깥 테두리 사이에 남길 틈(px). 이웃 카드와는 .rr-trend gap(4px)이 더해진다 */
const INSET = 1;
const TENTHS = 10;
/** 카드 폭을 똑같이 나누고 알약을 줄바꿈하는 카드 수 */
export const EQUAL_CARDS = 3;
/** 한 줄 알약 아래와 카드 글 사이의 원래 틈(카드 윗 여백 9px - 알약 아래 6.6px) */
const FLAG_GAP = 2.4;

function trendCols(col: HTMLElement): HTMLElement[] {
  return col.parentElement ? [...col.parentElement.children].filter((el): el is HTMLElement => el.classList.contains("rr-trend-col")) : [col];
}

/** 알약 글의 줄 수와, 모든 줄이 알약 안쪽(여백 포함)에 들어가는지 */
function flagLines(flag: HTMLElement): { lines: number; inside: boolean } {
  const box = flag.getBoundingClientRect();
  const range = flag.ownerDocument.createRange();
  const tops: number[] = [];
  let inside = true;
  for (const node of flag.childNodes) {
    if (node.nodeType !== 3 || !node.textContent?.trim()) continue;
    range.selectNodeContents(node);
    for (const r of range.getClientRects()) {
      if (r.width <= 0) continue;
      if (r.left < box.left - 0.25 || r.right > box.right + 0.25) inside = false;
      if (!tops.some((top) => Math.abs(top - r.top) < 1)) tops.push(r.top);
    }
  }
  return { lines: tops.length, inside };
}

/** 카드 3장 이상: 7px 한 줄로도 안 들어가는 알약을 카드 폭에 맞춰 띄어쓰기 자리에서 줄을 바꾼다.
 *  7px에서 가장 적은 줄 수를 구한 뒤, 그 줄 수로 들어가는 가장 큰 글자를 고른다 */
function wrapFlag(flag: HTMLElement, col: HTMLElement, base: number): { font: number; fits: boolean } {
  flag.classList.add(FLAG_WRAP);
  // 줄을 바꾼 빗금 알약은 회색 테두리가 얇아지므로(resultReport.css) 폭을 다시 잰다
  const room = col.getBoundingClientRect().width - 2 * INSET - 2 * shadowSpread(flag);
  flag.style.width = `${room}px`;
  const at = (tenths: number) => { flag.style.fontSize = `${tenths / TENTHS}px`; return flagLines(flag); };
  const min = FLAG_MIN_FONT * TENTHS;
  const least = at(min);
  for (let tenths = Math.round(base * TENTHS); tenths > min; tenths -= 1) {
    const shape = at(tenths);
    if (shape.inside && shape.lines <= least.lines) return { font: tenths / TENTHS, fits: true };
  }
  return { font: FLAG_MIN_FONT, fits: at(min).inside };
}

/** box-shadow 퍼짐(빗금 알약의 회색 테두리 3px)도 알약 폭으로 친다 */
function shadowSpread(el: HTMLElement): number {
  const shadow = el.ownerDocument.defaultView!.getComputedStyle(el).boxShadow;
  if (!shadow || shadow === "none") return 0;
  const lengths = shadow.match(/-?[\d.]+px/g) ?? [];
  return lengths.length >= 4 ? Math.max(0, parseFloat(lengths[3])) : 0;
}

/** 7px 알약이 들어가도록 카드의 최소 폭을 정한다(box-sizing에 맞춰 테두리 · 여백을 뺀다) */
function widen(col: HTMLElement, flag: HTMLElement, spread: number): void {
  const style = col.ownerDocument.defaultView!.getComputedStyle(col);
  const deco = style.boxSizing === "border-box" ? 0
    : parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) + parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth);
  col.style.minWidth = `${Math.ceil(flag.getBoundingClientRect().width + 2 * INSET + 2 * spread - deco)}px`;
}

/** 한 알약을 맞춘다. 돌려주는 값: 글자 크기(px), 여백을 줄였는지, 카드 안에 들어갔는지(widened: 카드 최소 폭을 넓혀 넣었는지, wrapped: 줄을 바꿨는지) */
export function fitTrendFlag(flag: HTMLElement): { font: number; tight: boolean; fits: boolean; widened?: true; wrapped?: true } {
  flag.style.fontSize = "";
  flag.style.width = "";
  flag.classList.remove(FLAG_TIGHT, FLAG_WRAP);
  const col = flag.closest<HTMLElement>(".rr-trend-col");
  const view = flag.ownerDocument.defaultView!;
  const base = parseFloat(view.getComputedStyle(flag).fontSize);
  if (!col) return { font: base, tight: false, fits: true };
  col.style.minWidth = "";
  const spread = shadowSpread(flag);
  const room = col.getBoundingClientRect().width - 2 * INSET - 2 * spread;
  const width = () => flag.getBoundingClientRect().width;
  if (room <= 0 || width() <= room) return { font: base, tight: false, fits: true };
  flag.classList.add(FLAG_TIGHT);
  if (width() <= room) return { font: base, tight: true, fits: true };
  const style = view.getComputedStyle(flag);
  const pads = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) + parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth);
  const text = width() - pads;
  // 글자 크기는 0.1px 단위 정수(tenths)로 세어 소수 오차 없이 한 칸씩 줄인다
  const min = FLAG_MIN_FONT * TENTHS;
  let tenths = Math.max(min, Math.floor((base * (room - pads) * TENTHS) / text));
  for (;;) {
    const font = tenths / TENTHS;
    flag.style.fontSize = `${font}px`;
    if (width() <= room) return { font, tight: true, fits: true };
    if (tenths <= min) {
      if (trendCols(col).length >= EQUAL_CARDS) return { ...wrapFlag(flag, col, base), tight: true, wrapped: true };
      widen(col, flag, spread);
      return { font: FLAG_MIN_FONT, tight: true, fits: col.getBoundingClientRect().width - 2 * INSET - 2 * spread >= width(), widened: true };
    }
    tenths -= 1;
  }
}

/** 줄을 바꾼 알약이 카드 글을 가리지 않게, 그 줄의 모든 카드 윗 여백을 가장 높은 알약에 맞춰 함께 늘린다(등급 · 점수 · 막대 높이가 어긋나지 않게) */
function clearWrappedFlags(flags: HTMLElement[]): void {
  const rows = new Map<HTMLElement, number>();
  for (const flag of flags) {
    const col = flag.closest<HTMLElement>(".rr-trend-col");
    if (!col?.parentElement || !flag.classList.contains(FLAG_WRAP)) continue;
    const style = col.ownerDocument.defaultView!.getComputedStyle(col);
    const need = flag.getBoundingClientRect().bottom - col.getBoundingClientRect().top - parseFloat(style.borderTopWidth) + FLAG_GAP;
    if (need > parseFloat(style.paddingTop)) rows.set(col.parentElement, Math.max(rows.get(col.parentElement) ?? 0, need));
  }
  for (const [row, pad] of rows) for (const col of trendCols(row.firstElementChild as HTMLElement)) col.style.paddingTop = `${Math.ceil(pad * TENTHS) / TENTHS}px`;
}

/** 알약을 모두 맞춘다. 한 카드를 넓히면 옆 카드가 좁아질 수 있어, 카드 폭이 더 바뀌지 않을 때까지 다시 맞춘다 */
export function fitTrendFlags(root: ParentNode): void {
  const flags = [...root.querySelectorAll<HTMLElement>(TREND_FLAG)];
  for (const flag of flags) for (const col of trendCols(flag.closest<HTMLElement>(".rr-trend-col") ?? flag)) col.style.paddingTop = "";
  const widths = () => flags.map((flag) => flag.closest<HTMLElement>(".rr-trend-col")?.getBoundingClientRect().width ?? 0);
  for (let pass = 0; pass <= flags.length; pass++) {
    const before = widths();
    flags.forEach((flag) => { fitTrendFlag(flag); });
    if (widths().every((width, i) => Math.abs(width - before[i]) < 0.01)) break;
  }
  clearWrappedFlags(flags);
}
