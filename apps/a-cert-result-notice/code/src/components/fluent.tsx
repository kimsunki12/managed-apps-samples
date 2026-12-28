// Microsoft Fluent 2 모양을 따른 공통 조각(Badge · Card · MessageBar · Toast). 새 라이브러리 없이 모양과 문구 원칙만 맞춘다.
// 알림이 여럿이면 오류 → 경고 → 성공 → 안내 순으로 두고, 오류 · 경고에는 할 수 있으면 해결 단추(action)를 붙인다.
import type { ReactNode } from "react";
import "./fluent.css";

export type Tone = "neutral" | "brand" | "info" | "success" | "warning" | "danger";
export type Intent = "info" | "success" | "warning" | "error";

export function Badge({ tone = "neutral", label, children }: { tone?: Tone; label?: string; children: ReactNode }) {
  return <span className={`f-badge f-${tone}`} aria-label={label} title={label}>{children}</span>;
}

export function Card({ title, actions, className = "", children }: { title?: ReactNode; actions?: ReactNode; className?: string; children?: ReactNode }) {
  return <section className={`f-card ${className}`.trim()}>
    {(title || actions) && <div className="f-card-head">{title && <h2>{title}</h2>}{actions && <div className="f-card-actions">{actions}</div>}</div>}
    {children}
  </section>;
}

export function MessageBar({ intent = "info", title, action, children }: { intent?: Intent; title?: ReactNode; action?: ReactNode; children?: ReactNode }) {
  return <div className={`f-msgbar f-${intent}`} role={intent === "error" || intent === "warning" ? "alert" : "status"}>
    <span className="f-msgbar-icon" aria-hidden="true">{intent === "error" ? "⛔" : intent === "warning" ? "⚠" : intent === "success" ? "✔" : "ℹ"}</span>
    <span className="f-msgbar-body">{title && <b>{title}</b>}{children}</span>
    {action && <span className="f-msgbar-action">{action}</span>}
  </div>;
}

export function Toast({ intent = "success", onDismiss, children }: { intent?: Intent; onDismiss?: () => void; children: ReactNode }) {
  return <div className={`f-toast f-${intent}`} role="status">
    <span className="f-toast-body">{children}</span>
    {onDismiss && <button type="button" className="f-toast-close" aria-label="닫기" onClick={onDismiss}>×</button>}
  </div>;
}
