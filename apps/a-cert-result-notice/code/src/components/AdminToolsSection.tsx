// 「관리」 탭의 접을 수 있는 「관리 기능」 영역 (J44, J49에서 규칙 편집 · 변경 이력도 이 안으로). 코드를 넣어 활성화하면 children(규칙 편집 · 변경 이력 · 회차 삭제 화면)이 나온다.
// 활성 상태는 이 브라우저 탭 동안만 유지한다. 판단은 domain/adminUnlock.ts
import { useState, type ReactNode } from "react";
import { lock, readUnlocked, tabStorage, tryUnlock } from "../domain/adminUnlock";
import "./roundDelete.css";

export function AdminToolsSection({ children }: { children: ReactNode }) {
  const [unlocked, setUnlocked] = useState(() => readUnlocked(tabStorage()));
  const [code, setCode] = useState("");
  const [message, setMessage] = useState("");

  function activate() {
    const outcome = tryUnlock(code, tabStorage());
    setMessage(outcome.message); setCode("");
    setUnlocked(outcome.unlocked);
  }
  function deactivate() { lock(tabStorage()); setUnlocked(false); setCode(""); setMessage(""); }

  return <details className="panel-card admin-tools" open>
    <summary><b>관리 기능</b> · {unlocked ? "활성화됨" : "잠겨 있음 (자동 처리 · 규칙 편집 · 변경 이력 · 회차 삭제)"}</summary>
    {unlocked ? <>
      <div className="header-actions"><span className="status-pill neutral">활성화됨 · 이 탭을 닫으면 다시 잠깁니다</span>
        <button className="btn-secondary" onClick={deactivate}>비활성화</button></div>
      {children}
    </> : <form className="admin-unlock" onSubmit={e => { e.preventDefault(); activate(); }}>
      <p>자동 처리 · 규칙 편집 · 변경 이력 · 회차 삭제를 쓰려면 코드를 입력하세요.</p>
      <label htmlFor="admin-code" className="admin-code-label">코드</label>
      <input id="admin-code" type="password" autoComplete="off" value={code} onChange={e => { setCode(e.target.value); setMessage(""); }} />
      <button type="submit" className="btn-primary" disabled={!code}>활성화</button>
      {message && <p role="alert" className="rd-error">{message}</p>}
    </form>}
  </details>;
}
