// PDF 일괄 생성이 끝나면 한 번 뜨는 완료 창(J108). 분야별 일괄 생성과 「모든 분야」 일괄 생성이 함께 쓴다.
// 확인 단추에 초점을 두고 Esc · Enter로 닫힌다.
import { useEffect, useId, useRef } from "react";
import { bulkDoneHeadline, bulkFieldLine, type BulkAllEnd, type BulkFieldResult } from "../data/bulkPdfAll";
import { formatElapsed } from "../data/bulkPdf";
import "./bulkPdf.css";

export interface BulkPdfDone {
  all: boolean;
  end: BulkAllEnd;
  fields: BulkFieldResult[];
  elapsedMs: number;
}

export function BulkPdfDoneDialog({ done, onClose }: { done: BulkPdfDone; onClose: () => void }) {
  const id = useId();
  const ok = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    ok.current?.focus();
    // 창 밖(뒤 화면)으로 초점이 나가면 확인 단추로 되돌린다
    const keepInside = (e: FocusEvent) => { if (e.target instanceof Node && !ok.current?.closest(".modal-card")?.contains(e.target)) ok.current?.focus(); };
    document.addEventListener("focusin", keepInside);
    return () => { document.removeEventListener("focusin", keepInside); before?.focus?.(); };
  }, []);
  const head = bulkDoneHeadline(done.end, done.fields, done.all);
  return <div className="modal-backdrop no-print" onKeyDown={e => { if (e.key === "Escape") { e.preventDefault(); onClose(); } else if (e.key === "Tab") { e.preventDefault(); ok.current?.focus(); } }}>
    <div className={`modal-card bp-done ${head.tone}`} role="alertdialog" aria-modal="true" aria-labelledby={`${id}-title`} aria-describedby={`${id}-body`}>
      <div className="modal-head"><h3 id={`${id}-title`}><span className="bp-done-mark" aria-hidden="true">{head.tone === "ok" ? "✓" : "!"}</span>{head.title}</h3></div>
      <div id={`${id}-body`}>
        <p>{head.text} <span className="bp-time">걸린 시간 {formatElapsed(done.elapsedMs)}</span></p>
        <ul className="bp-done-fields">{done.fields.map(field => <li key={field.key} className={`bp-done-${field.outcome}`}>{bulkFieldLine(field)}
          {!!field.failures?.length && <ul className="bp-failures">{field.failures.map((line, i) => <li key={i}>{line}</li>)}</ul>}</li>)}</ul>
      </div>
      <div className="header-actions"><button ref={ok} type="button" className="btn-primary" onClick={onClose}>확인</button></div>
    </div>
  </div>;
}
