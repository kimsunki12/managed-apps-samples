// 「관리」 화면 틀: 왼쪽 설정 목록(AdminNav)과 오른쪽 설정 하나(AdminPane). 고르지 않은 설정도 그려 두고 숨기기만 하므로 입력하던 값이 남는다.
import type { ReactNode } from "react";
import { MessageBar } from "../../components/fluent";
import { ADMIN_GROUPS, adminSection, sectionsOf, type AdminSectionKey } from "./adminSections";
import "./adminScreen.css";

export function AdminNav({ current, onPick }: { current: AdminSectionKey; onPick: (key: AdminSectionKey) => void }) {
  return <nav className="admin-nav" aria-label="관리 설정 목록">
    {ADMIN_GROUPS.map(g => <div key={g.key} className={`admin-nav-group${g.key === "danger" ? " danger" : ""}`}>
      <div className="admin-nav-title">{g.label}</div>
      {sectionsOf(g.key).map(s => <button key={s.key} type="button" id={`admin-tab-${s.key}`} aria-controls={`admin-pane-${s.key}`}
        aria-current={s.key === current ? "true" : undefined} className={`admin-nav-item${s.key === current ? " on" : ""}`} onClick={() => onPick(s.key)}>{s.label}</button>)}
    </div>)}
  </nav>;
}

export function AdminPane({ id, current, children }: { id: AdminSectionKey; current: AdminSectionKey; children: ReactNode }) {
  const section = adminSection(id);
  const danger = section.group === "danger";
  return <section id={`admin-pane-${id}`} className={`admin-pane${danger ? " admin-danger" : ""}`} hidden={id !== current} aria-labelledby={`admin-tab-${id}`}>
    {danger
      ? <MessageBar intent="error" title="위험 작업">{section.hint} 「삭제 전 확인」으로 지울 항목을 먼저 보고, 회차 키를 그대로 입력해야만 지워집니다.</MessageBar>
      : <p className="admin-pane-hint">{section.hint}</p>}
    {children}
  </section>;
}
