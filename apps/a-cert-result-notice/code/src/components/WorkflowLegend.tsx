// 상단 메뉴 아래 범례: 직접 · 자동의 뜻과 전체 흐름을 한 줄로 보여 준다(J49). 내용은 domain/workflowLegend.ts
// 「자동 처리 꺼짐/켜짐」 글자는 「관리」 탭의 스위치(J52) 상태다.
import { autoSwitchLabel } from "../domain/autoProcessSwitch";
import { WORKFLOW_ACTOR_LABEL, workflowLegendSteps } from "../domain/workflowLegend";
import { useAutoProcess } from "./useAutoProcess";

export function WorkflowLegend() {
  const autoSwitch = useAutoProcess();
  return <section className="workflow-legend no-print" aria-label="자동 처리와 직접 하는 일 구분">
    <div className="wl-key"><span className="wl-badge wl-manual">직접</span><span className="wl-key-text">담당자</span>
      <span className="wl-badge wl-auto">자동</span><span className="wl-key-text">시스템</span></div>
    <span className={`wl-switch ${autoSwitch.enabled ? "on" : "off"}`} role="status">{autoSwitchLabel(autoSwitch)}</span>
    <ol className="wl-steps">
      {workflowLegendSteps(autoSwitch.enabled).map((step, i) => <li key={i} className="wl-step">
        <span className={`wl-badge wl-${step.actor}`}>{WORKFLOW_ACTOR_LABEL[step.actor]}</span><span>{step.text}</span></li>)}
    </ol>
  </section>;
}
