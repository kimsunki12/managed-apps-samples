// 대시보드가 쓰는 제외(특수 직급) 사번 (실행 중 값). 처음 쓰일 때 「관리」 탭 설정을 읽고, 저장할 때마다 다시 읽는다 (data/sharepoint.ts loadDashboardExclusions)
// 읽기 전이면 코드 기본값, 읽기 실패면 코드 기본값 + 까닭(error)
import { useEffect, useSyncExternalStore } from "react";
import { currentDashboardExclusions, dashboardExclusionsState, subscribeDashboardExclusions, type DashboardExclusions } from "../domain/dashboard/excludedEmployees";
import { loadDashboardExclusions } from "./sharepoint";

let started: Promise<unknown> | null = null;
export function refreshDashboardExclusions(): Promise<unknown> {
  started = loadDashboardExclusions().catch(() => undefined);
  return started;
}

export function useDashboardExclusions(enabled = true): DashboardExclusions {
  useSyncExternalStore(subscribeDashboardExclusions, dashboardExclusionsState, dashboardExclusionsState);
  useEffect(() => { if (enabled && !started) void refreshDashboardExclusions(); }, [enabled]);
  return currentDashboardExclusions();
}
