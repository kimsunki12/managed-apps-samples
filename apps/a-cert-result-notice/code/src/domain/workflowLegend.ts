// 상단 메뉴 아래 범례의 내용(J49): 시스템이 자동으로 하는 일과 담당자가 직접 하는 일.
// 현재 앱 동작 기준이다. 자동 처리(화면 스위치, 기본 꺼짐 AUTO_PROCESS_ENABLED)가 꺼져 있으면 「처리 시작」은 직접 단계, 켜지면 자동 단계다(J52).
import { AUTO_PROCESS_ENABLED } from "./intakeStart.ts";

export type WorkflowActor = "manual" | "auto";
export const WORKFLOW_ACTOR_LABEL: Record<WorkflowActor, string> = { manual: "직접", auto: "자동" };

export interface WorkflowLegendStep { actor: WorkflowActor; text: string }

// 한 줄에 들어가도록 같은 주체의 이어지는 단계를 묶었다 (검수 · PDF 만들기 · 메일 발송 승인은 모두 직접).
// 자동 처리가 켜지면 새 파일 감지부터 공개까지가 모두 자동이라 한 단계로 이어진다. 메일 발송은 켜도 승인 뒤에 한다.
export function workflowLegendSteps(autoProcess: boolean = AUTO_PROCESS_ENABLED): WorkflowLegendStep[] {
  return autoProcess
    ? [
      { actor: "manual", text: "원본 올리기" },
      { actor: "auto", text: "새 파일 감지 · 처리 시작 · 검증·채점·AI 진단·공개" },
      { actor: "manual", text: "검수 · PDF · 메일 승인" },
      { actor: "auto", text: "승인 뒤 발송" },
    ]
    : [
      { actor: "manual", text: "원본 올리기" },
      { actor: "auto", text: "새 파일 감지" },
      { actor: "manual", text: "처리 시작" },
      { actor: "auto", text: "검증·채점·AI 진단·공개" },
      { actor: "manual", text: "검수 · PDF · 메일 승인" },
      { actor: "auto", text: "승인 뒤 발송" },
    ];
}

export const WORKFLOW_LEGEND: ReadonlyArray<WorkflowLegendStep> = workflowLegendSteps();

/** 처리 결과 패널의 6단계 카드(data/processingProgress.ts PROCESSING_STAGES와 같은 순서)의 주체. 처리 시작은 자동 처리가 켜지면 자동이 된다 */
export function processingStageActors(autoProcess: boolean = AUTO_PROCESS_ENABLED): WorkflowActor[] {
  return ["manual", autoProcess ? "auto" : "manual", "auto", "auto", "auto", "manual"];
}
