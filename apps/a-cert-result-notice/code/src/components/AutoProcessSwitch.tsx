// 「관리」 탭의 「자동 처리」 켬 · 끔 스위치(J52). 관리 기능 코드로 활성화한 뒤에만 보이므로 코드 입력 전에는 바꿀 수 없다.
// 켜기 전에 확인 문구를 한 번 더 보여 준다. 값은 이 브라우저에만 저장되고 서버의 목록 · 흐름 · Agent에는 쓰지 않는다. 판단과 저장 모양은 domain/autoProcessSwitch.ts
import { useState } from "react";
import { AUTO_LIMIT_NOTE, AUTO_ON_CONFIRM, autoSwitchLabel } from "../domain/autoProcessSwitch";
import { setAutoProcess, useAutoProcess } from "./useAutoProcess";
import { ConfirmDialog } from "./ConfirmDialog";

export function AutoProcessSwitch() {
  const state = useAutoProcess();
  const [confirming, setConfirming] = useState(false);

  return <section className="panel-card auto-switch" aria-label="자동 처리 켬 · 끔">
    <div className="panel-head"><h2>자동 처리</h2>
      <span className={`status-pill ${state.enabled ? "ok" : "neutral"}`} role="status">{autoSwitchLabel(state)}</span></div>
    <p>켜면 「자료 올리기」에서 새 원본이 도착을 마친 분야를 사람의 확인 없이 변환하고 회차를 만들어 처리를 요청합니다. 켠 뒤에 새로 오거나 바뀐 원본만 대상이며, 켜기 전에 와 있던 원본과 이미 회차가 있는 분야는 시작하지 않습니다. 같은 파일로는 다시 시작하지 않습니다.</p>
    <p>메일 발송은 켜도 자동으로 하지 않습니다. 검수 · PDF 만들기 · 메일 발송 승인은 기존처럼 담당자가 직접 합니다.</p>
    <p className="auto-switch-note">{AUTO_LIMIT_NOTE}</p>
    <p className="auto-switch-note">이 설정은 지금 쓰는 브라우저에만 저장됩니다. 새로고침해도 유지되지만 다른 브라우저나 다른 PC에는 적용되지 않습니다.</p>
    {state.enabled
      ? <div className="header-actions"><button className="btn-secondary" onClick={() => { setAutoProcess(false); setConfirming(false); }}>자동 처리 끄기</button></div>
      : <>
        <div className="header-actions"><button className="btn-primary" disabled={confirming} onClick={() => setConfirming(true)}>자동 처리 켜기</button></div>
        {confirming ? <ConfirmDialog title="자동 처리를 켤까요?" confirmLabel="켜기" onCancel={() => setConfirming(false)}
          onConfirm={() => { setAutoProcess(true); setConfirming(false); }}>
          <p><b>{AUTO_ON_CONFIRM}</b></p>
        </ConfirmDialog> : null}
      </>}
  </section>;
}
