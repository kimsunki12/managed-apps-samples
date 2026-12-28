// 01-① Target 카드 아래 줄. 문구는 그대로 「{직급} 기준 · Target 등급: {등급}」이고, 줄 모양은 targetBasisFit.ts가 정한다 (J100-B)
import { useLayoutEffect, useRef } from "react";
import { fitBasisBox } from "./targetBasisFit";

export function TargetBasis({ group, target }: { group: string; target: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const fit = () => fitBasisBox(box);
    fit();
    // 글꼴이 늦게 읽히면 글 폭이 바뀐다. 숨어 있다가(폭 0) 보이거나 폭이 바뀌면 다시 잰다(줄 모양만 바뀌는 높이 변화는 건너뛴다)
    let live = true;
    const fonts = box.ownerDocument.fonts;
    void fonts?.ready.then(() => { if (live) fit(); });
    fonts?.addEventListener("loadingdone", fit);
    let width = box.getBoundingClientRect().width;
    let frame = 0;
    const resize = typeof ResizeObserver === "function" ? new ResizeObserver(() => {
      const next = box.getBoundingClientRect().width;
      if (next === width) return;
      width = next;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    }) : undefined;
    resize?.observe(box);
    return () => {
      live = false;
      fonts?.removeEventListener("loadingdone", fit);
      resize?.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [group, target]);
  return (
    <div ref={ref} className="rr-card-sub rr-card-basis">
      <span className="rr-card-basis-line">
        <span className="rr-card-basis-part">{group} 기준</span>
        <span className="rr-card-basis-sep">{" · "}</span>
        <span className="rr-card-basis-part">Target 등급: {target}</span>
      </span>
    </div>
  );
}
