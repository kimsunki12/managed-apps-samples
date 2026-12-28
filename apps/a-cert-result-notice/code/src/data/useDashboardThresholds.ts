// 대시보드 기준값 (실행 중 값). 처음 쓰일 때 「관리」 탭 설정과 점수 규칙을 읽고, 저장할 때마다 다시 읽는다 (data/sharepoint.ts loadDashboardThresholds)
// 읽기 전이면 코드 기본값, 읽기 실패면 코드 기본값 + 까닭(error)
import { useEffect, useSyncExternalStore } from "react";
import { currentDashboardThresholds, dashboardThresholdsState, subscribeDashboardThresholds, type DashboardThresholds } from "../domain/dashboard/dashboardThresholds";
import { loadDashboardThresholds } from "./sharepoint";

let started: Promise<unknown> | null = null;
export function refreshDashboardThresholds(): Promise<unknown> {
  started = loadDashboardThresholds().catch(() => undefined);
  return started;
}

export function useDashboardThresholds(enabled = true): DashboardThresholds {
  useSyncExternalStore(subscribeDashboardThresholds, dashboardThresholdsState, dashboardThresholdsState);
  useEffect(() => { if (enabled && !started) void refreshDashboardThresholds(); }, [enabled]);
  return currentDashboardThresholds();
}
