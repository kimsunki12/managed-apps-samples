// html-to-image는 SVG 안에 노드를 복제해 그린다. 그 SVG에는 앱 스타일시트가 없으므로 계산된 스타일을 인라인으로 옮겨 둔다.
// (캡처 라이브러리가 글자 크기를 줄이는 것을 피하려고 직접 옮긴다)
export function copyComputedStyles(report: HTMLElement) {
  const view = report.ownerDocument.defaultView;
  if (!view) throw new Error("PDF 렌더링 문서의 창을 찾을 수 없습니다.");
  // 요소마다 그 안 글자 조각의 사각형을 모아 둔다(화면에서 몇 줄인지 세려고).
  const textRects = new Map<Element, DOMRect[]>();
  const walker = report.ownerDocument.createTreeWalker(report, view.NodeFilter.SHOW_TEXT);
  const range = report.ownerDocument.createRange();
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    if (!text.nodeValue?.trim() || text.parentElement?.closest("svg")) continue;
    range.selectNodeContents(text);
    const rects = [...range.getClientRects()];
    for (let el = text.parentElement; el; el = el === report ? null : el.parentElement) {
      const list = textRects.get(el);
      if (list) list.push(...rects); else textRects.set(el, [...rects]);
    }
  }
  const styles = [report, ...report.querySelectorAll<HTMLElement | SVGElement>("*")].map(node => {
    const computed = view.getComputedStyle(node);
    const flexWidth = computed.display.includes("flex") && computed.boxSizing === "border-box"
      ? Math.ceil(node.getBoundingClientRect().width * 100) / 100 : undefined;
    const isHtml = node instanceof view.HTMLElement;
    const wbr = node.localName === "wbr";
    const rects = isHtml ? textRects.get(wbr && node.parentElement ? node.parentElement : node) : undefined;
    const text = textLayoutOverrides({ chunk: isHtml && node.matches(".rr-phrase, .rr-fb"), wbr, oneLine: rects ? countLines(rects) === 1 : false, computed });
    return { node, flexWidth, text, cssText: inlineCssText(computed) };
  });
  for (const { node, cssText, flexWidth, text } of styles) {
    // 속성을 하나씩 넣으면 노드마다 수백 번 스타일을 다시 계산하므로 한 번에 넣는다.
    node.style.cssText = cssText;
    // CSSOM serialization can lose 1/64px and wrap an otherwise exact-fit flex row.
    if (flexWidth !== undefined) {
      node.style.width = `${flexWidth}px`;
      node.style.inlineSize = `${flexWidth}px`;
    }
    for (const [name, value] of Object.entries(text)) node.style.setProperty(name, value);
  }
}

/** 글이 PDF 그림에서 화면과 다르게 줄이 바뀌어 잘리거나 가려지지 않게 하는 인라인 덮어쓰기 값(J101 CDX 2290-1 회귀).
 *  - 구 덩어리(.rr-phrase · .rr-fb)와 넘친 글을 자르는 한 줄 상자(01-④ 각주 상자 등)는 px로 적힌 폭 · 높이 대신 글자에 맞춰 다시 잰다.
 *    적힌 폭이 그림 속 글자보다 조금이라도 좁으면 덩어리 안에서 줄이 바뀌고, 줄 높이가 커져 같은 줄의 글이 높이가 고정된 상자 밖으로 밀려 잘린다.
 *  - 화면(PDF 원본 1040)에서 한 줄인 글은 그림에서도 한 줄로 묶는다. 여러 줄인 글(칸보다 넓은 구, J93 L-1 · L-2)은 그대로 둔다.
 *    nowrap이어도 <wbr> 자리에서는 줄이 바뀌므로, 한 줄인 칸(wbr이면 oneLine은 부모 기준) 안의 <wbr>은 끈다. */
export function textLayoutOverrides({ chunk, wbr = false, oneLine, computed }: { chunk: boolean; wbr?: boolean; oneLine: boolean; computed: Pick<CSSStyleDeclaration, "overflow" | "visibility" | "whiteSpace"> }): Record<string, string> {
  if (wbr) return oneLine ? { display: "none" } : {};
  const out: Record<string, string> = {};
  if (chunk || (oneLine && computed.overflow !== "visible" && computed.visibility === "visible"))
    Object.assign(out, { width: "auto", "inline-size": "auto", height: "auto", "block-size": "auto" });
  const noWrap = oneLine ? noWrapOf(computed.whiteSpace) : undefined;
  if (noWrap) out["white-space"] = noWrap;
  return out;
}

/** 글자 조각 사각형을 위에서부터 묶어 줄 수를 센다. 세로 가운데가 앞 줄 아래로 내려가면 새 줄이다(줄 간격이 글자 높이보다 좁아도 센다). */
export function countLines(rects: readonly Pick<DOMRect, "top" | "bottom" | "width">[]): number {
  let lines = 0, bottom = -Infinity;
  for (const rect of [...rects].filter(r => r.width > 0.5).sort((a, b) => a.top - b.top)) {
    if ((rect.top + rect.bottom) / 2 > bottom) { lines++; bottom = rect.bottom; } else bottom = Math.max(bottom, rect.bottom);
  }
  return lines;
}

/** 한 줄인 글을 그대로 한 줄로 묶는 white-space 값. 줄바꿈 문자를 살리는 값(pre-line)은 건드리지 않는다. */
function noWrapOf(whiteSpace: string): string | undefined {
  if (whiteSpace === "normal") return "nowrap";
  if (whiteSpace === "pre-wrap" || whiteSpace === "break-spaces") return "pre";
  return undefined;
}

export function inlineCssText(computed: Pick<CSSStyleDeclaration, "length" | "item" | "getPropertyValue">): string {
  const parts: string[] = [];
  for (let index = 0; index < computed.length; index++) {
    const name = computed.item(index);
    const value = computed.getPropertyValue(name);
    if (value !== "") parts.push(`${name}: ${value};`);
  }
  return parts.join(" ");
}
