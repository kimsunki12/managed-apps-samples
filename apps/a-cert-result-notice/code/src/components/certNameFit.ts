// 01-② 자격증 가점 표의 자격증 이름 칸 (J101). 낱말은 두 줄로 자르지 않는다(Contoso 고객 담당자 11-20 17:52).
// 빈칸 없는 긴 이름이 칸보다 넓으면 글자를 조금씩 줄여(최소 72%) 칸에 맞추고, 그래도 넘치면 마지막 수단으로만 낱말 안에서 나눠 「+5」 칸을 덮지 않게 한다.
// 화면은 CertTable이 글꼴을 읽은 뒤 · 폭이 바뀔 때, PDF는 renderReportPdf가 글꼴을 읽은 뒤 부른다

export const CERT_NAME_CELL = ".rr-cert tbody td:first-child";
export const CERT_NAME_BREAK = "rr-cert-name-break";
const MIN_SCALE = 0.72;
const STEP = 0.04;

/** 칸 안에서 줄이 바뀌지 않는 가장 넓은 조각(빈칸 사이 글자 · 통째로 두는 span)의 폭 */
function widestPiece(cell: HTMLElement): number {
  const doc = cell.ownerDocument;
  let widest = 0;
  cell.querySelectorAll<HTMLElement>(".rr-nowrap, .rr-fb > span").forEach((el) => { widest = Math.max(widest, el.getBoundingClientRect().width); });
  const walker = doc.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
  const range = doc.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest(".rr-nowrap, .rr-fb")) continue;
    for (const m of (node.textContent ?? "").matchAll(/\S+/g)) {
      range.setStart(node, m.index!);
      range.setEnd(node, m.index! + m[0].length);
      widest = Math.max(widest, range.getBoundingClientRect().width);
    }
  }
  return widest;
}

function room(cell: HTMLElement): number {
  const style = cell.ownerDocument.defaultView!.getComputedStyle(cell);
  return cell.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
}

/** 한 칸을 맞춘다. 돌려주는 값: 글자 배율(1 = 그대로)과 낱말 안에서 나눴는지 */
export function fitCertName(cell: HTMLElement): { scale: number; broken: boolean } {
  cell.style.fontSize = "";
  cell.classList.remove(CERT_NAME_BREAK);
  const space = room(cell);
  if (space <= 0 || widestPiece(cell) <= space + 0.5) return { scale: 1, broken: false };
  const base = parseFloat(cell.ownerDocument.defaultView!.getComputedStyle(cell).fontSize);
  for (let scale = 1 - STEP; scale >= MIN_SCALE - 1e-9; scale -= STEP) {
    cell.style.fontSize = `${base * scale}px`;
    if (widestPiece(cell) <= space + 0.5) return { scale, broken: false };
  }
  cell.classList.add(CERT_NAME_BREAK);
  return { scale: MIN_SCALE, broken: true };
}

export function fitCertNames(root: ParentNode): void {
  root.querySelectorAll<HTMLElement>(CERT_NAME_CELL).forEach(fitCertName);
}
