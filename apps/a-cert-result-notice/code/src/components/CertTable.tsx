// 01-② 자격증 가점 표. 이름은 낱말 · 구 단위로 줄을 바꾸고, 칸보다 넓은 낱말은 certNameFit.ts가 맞춘다 (J101)
import { useLayoutEffect, useRef } from "react";
import { fitCertNames } from "./certNameFit";
import { SentenceText } from "./ReportCaseParts";

export function CertTable({ rows, bonusText }: { rows: readonly string[]; bonusText: string }) {
  const ref = useRef<HTMLTableElement>(null);
  const names = rows.join("\n");
  useLayoutEffect(() => {
    const table = ref.current;
    if (!table || rows.length === 0) return;
    const fit = () => fitCertNames(table);
    fit();
    // 글꼴이 늦게 읽히거나 표 폭이 바뀌면 다시 잰다 (TargetBasis와 같은 방식)
    let live = true;
    const fonts = table.ownerDocument.fonts;
    void fonts?.ready.then(() => { if (live) fit(); });
    fonts?.addEventListener("loadingdone", fit);
    let width = table.getBoundingClientRect().width;
    let frame = 0;
    const resize = typeof ResizeObserver === "function" ? new ResizeObserver(() => {
      const next = table.getBoundingClientRect().width;
      if (next === width) return;
      width = next;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    }) : undefined;
    resize?.observe(table);
    return () => {
      live = false;
      fonts?.removeEventListener("loadingdone", fit);
      resize?.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [names, rows.length]);
  return (
    <table ref={ref}>
      <thead><tr><th>자격증</th><th>가점</th></tr></thead>
      <tbody>
        {rows.length === 0 ? (
          <tr><td>해당 없음</td><td className="rr-cert-pts">0</td></tr>
        ) : (
          rows.map((name, i) => (
            <tr key={name}>
              <td><SentenceText text={name} /></td>
              {i === 0 && <td className="rr-cert-pts rr-cert-plus" rowSpan={rows.length}>+{bonusText}</td>}
            </tr>
          ))
        )}
      </tbody>
    </table>
  );
}
