// 되돌리기 어려운 작업 전에 한 번 묻는 공통 확인 창 (검토 C#5·#10·#11·#13).
// 열리면 안전한 단추(취소 쪽)에 초점을 두고, Esc로 닫히며, Tab은 창 안에서만 돈다. 닫히면 열기 전 초점으로 돌아간다. 키 규칙은 domain/dialogKeys.ts
import { useEffect, useId, useRef, type ReactNode } from "react";
import { dialogKeyAction } from "../domain/dialogKeys";

const FOCUSABLE = "button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])";

export interface ConfirmDialogProps {
  title: string;
  children?: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
  /** 진행 중이면 두 단추를 끄고 Esc도 받지 않는다 */
  busy?: boolean;
  /** 확인 단추만 끈다(이유는 children에 적는다) */
  confirmDisabled?: boolean;
  /** 지우기 · 폐기처럼 위험한 확인이면 빨간 단추 */
  danger?: boolean;
}

export function ConfirmDialog({ title, children, confirmLabel, cancelLabel = "취소", onConfirm, onCancel, busy = false, confirmDisabled = false, danger = false }: ConfirmDialogProps) {
  const id = useId();
  const card = useRef<HTMLDivElement>(null);
  const safe = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const before = typeof document !== "undefined" ? document.activeElement as HTMLElement | null : null;
    safe.current?.focus();
    // 창 밖(뒤 화면)으로 초점이 나가면 안전한 단추로 되돌린다
    const keepInside = (e: FocusEvent) => { if (card.current && e.target instanceof Node && !card.current.contains(e.target)) safe.current?.focus(); };
    document.addEventListener("focusin", keepInside);
    return () => { document.removeEventListener("focusin", keepInside); before?.focus?.(); };
  }, []);
  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    const items = Array.from(card.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []).filter(el => !(el as HTMLButtonElement).disabled);
    const action = dialogKeyAction(e.key, e.shiftKey, items.indexOf(document.activeElement as HTMLElement), items.length);
    if (!action) return;
    e.preventDefault(); e.stopPropagation();
    if (action === "close") { if (!busy) onCancel(); return; }
    items[action.focus]?.focus();
  }
  return <div className="modal-backdrop no-print">
    <div ref={card} className="modal-card" role="alertdialog" aria-modal="true" aria-labelledby={`${id}-title`} aria-describedby={`${id}-body`} onKeyDown={onKeyDown}>
      <div className="modal-head"><h3 id={`${id}-title`}>{title}</h3></div>
      <div id={`${id}-body`}>{children}</div>
      <div className="header-actions">
        <button ref={safe} type="button" className="btn-secondary" disabled={busy} onClick={onCancel}>{cancelLabel}</button>
        <button type="button" className={danger ? "btn-cancel-processing" : "btn-primary"} disabled={busy || confirmDisabled} onClick={onConfirm}>{confirmLabel}</button>
      </div>
    </div>
  </div>;
}
