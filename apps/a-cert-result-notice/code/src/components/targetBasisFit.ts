// 01-① Target 카드 아래 줄 「{직급} 기준 · Target 등급: {등급}」의 줄 모양 (J100-B, Contoso 고객 담당자 11-19).
// 두 구는 각각 줄을 바꾸지 않는다. 카드에 한 줄로 들어가면 「A · B」 한 줄(.one), 넘치면 「·」 없이 두 구 사이에서만 두 줄로 둔다.
// CSS만으로는 「넘칠 때만 · 숨기기」를 할 수 없어 실제 글 폭을 잰다. 화면은 TargetBasis(layout effect),
// PDF는 renderReportPdf가 글꼴을 읽고 PDF 폭을 정한 뒤 fitTargetBasis를 부른다. 재기 전(정적 마크업)은 두 줄이다
export const BASIS_BOX = ".rr-card-basis";
export const BASIS_LINE = ".rr-card-basis-line";
export const BASIS_ONE_LINE = "one";

interface Measured { getBoundingClientRect(): { width: number } }
/** 재는 데 필요한 것만 (시험은 가짜 상자로 부른다) */
export interface BasisBox extends Measured {
  classList: Pick<DOMTokenList, "add" | "remove">;
  querySelector(selector: string): Measured | null;
}

/** 한 줄이면 true, 두 줄이면 false. 상자가 화면에 없으면(폭 0) 아무것도 바꾸지 않고 null.
 *  카드 폭은 줄 모양과 상관없이 같으므로(.rr-card min-width:0) 두 줄 모양에서 잰 폭과 한 줄 모양의 글 폭을 견준다 */
export function fitBasisBox(box: BasisBox): boolean | null {
  const room = box.getBoundingClientRect().width;
  const line = box.querySelector(BASIS_LINE);
  if (!line || room <= 0) return null;
  box.classList.add(BASIS_ONE_LINE);
  const fits = line.getBoundingClientRect().width <= room + 0.01;
  if (!fits) box.classList.remove(BASIS_ONE_LINE);
  return fits;
}

export function fitTargetBasis(root: ParentNode) {
  root.querySelectorAll<HTMLElement>(BASIS_BOX).forEach(fitBasisBox);
}
