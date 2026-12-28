// ⑤ 결과 대시보드. 요청서 「3_대시보드 수정 요청사항」 TO-BE: 기준 회차 = 연도(그해 모든 기술분야 · 차수를 합쳐 1인 1행),
// 대상 = 인사기본사항 전 구성원(응시 / 미응시), 왼쪽 메뉴 6화면. 화면 틀은 components/dashboard/DashboardShell.tsx.
// 자료: 기준 연도 이하의 결과가 있는 모든 분야 회차(data/useYearSnapshots.ts). 위쪽 띠의 「회차」(연도-차수 묶음)와 상관없이 연도로 고른다.
import { useMemo, useState } from "react";
import { DashboardShell } from "../components/dashboard/DashboardShell";
import type { DashData } from "../domain/dashboard/contract";
import { buildDashData, type YearInput } from "../domain/dashboard/memberRows";
import { withHrPrevYear } from "../domain/dashboard/hrPrevYear";
import { batchKeyLabel } from "../domain/roundGroups";
import { explainReadFailure } from "../domain/readFailure";
import { dashYearOptions, defaultDashYear, openBatchNotes, sourceLabelOf } from "../domain/dashboard/yearSources";
import { useYearSnapshots } from "../data/useYearSnapshots";
import { useDashboardExclusions } from "../data/useDashboardExclusions";
import { dashboardExclusionsNotes } from "../domain/dashboard/excludedEmployees";
import { useDashboardThresholds } from "../data/useDashboardThresholds";
import { dashboardThresholdsNotes } from "../domain/dashboard/dashboardThresholds";
import type { Snapshot } from "../data/sharepoint";
import type { ScreenProps } from "./contract";

/** 회차 값들을 연도별 입력으로. 같은 해 여러 분야 · 차수는 한 연도로 합친다(중복 응시는 buildYearRows가 최근 1건만 남긴다) */
function yearInputsOf(snaps: readonly Snapshot[], excludedEmployeeNos: readonly string[]): YearInput[] {
  const byYear = new Map<number, YearInput & { takers: YearInput["takers"][number][]; notTaken: YearInput["notTaken"][number][] }>();
  for (const s of snaps) {
    const entry = byYear.get(s.batch.year) ?? { year: s.batch.year, takers: [], notTaken: [], excludedEmployeeNos };
    entry.takers.push(...s.candidates.map((candidate) => ({ candidate, batch: s.batch })));
    entry.notTaken.push(...(s.notTaken ?? []));
    byYear.set(s.batch.year, entry);
  }
  return [...byYear.values()];
}

export function DashboardScreen({ m }: ScreenProps) {
  const { preview, activeBatch, candidates, batches, batchId, snaps, refreshTick } = m;
  const options = useMemo(() => dashYearOptions(batches), [batches]);
  const [picked, setPicked] = useState<number | null>(null);
  const year = preview && activeBatch ? activeBatch.year : picked ?? defaultDashYear(batches, activeBatch?.year);
  const loaded = useYearSnapshots({ batches, year, activeKey: batchId, loaded: snaps, refreshTick, enabled: !preview });
  const exclusions = useDashboardExclusions(!preview);
  // 직급 Target · 점수 분포 구간(관리 탭) · 등급 하한(점수 규칙). 행의 Target과 화면 · 다운로드가 모두 이 값을 읽는다
  const thresholds = useDashboardThresholds(!preview);

  const data: DashData = useMemo(() => {
    if (preview) return activeBatch ? buildDashData([{ year: activeBatch.year, takers: candidates.map((candidate) => ({ candidate, batch: activeBatch })), notTaken: [] }]) : { years: [], notes: [] };
    return withHrPrevYear(buildDashData(yearInputsOf(loaded.snaps, exclusions.employeeNos), [...dashboardExclusionsNotes(exclusions), ...dashboardThresholdsNotes(thresholds), ...openBatchNotes(batches, year)]));
  }, [preview, activeBatch, candidates, loaded.snaps, batches, year, exclusions, thresholds]);

  const issues = useMemo(() => {
    if (preview) return [];
    const failed = Object.entries(loaded.failures).map(([key, raw]) =>
      `${batchKeyLabel(key)} 결과를 읽지 못했습니다: ${explainReadFailure(raw).text} 이 회차 사람은 집계에서 빠져 있습니다. 「새로고침」으로 다시 읽습니다.`);
    return [...failed, ...new Set(loaded.snaps.flatMap((s) => s.notTakenIssues ?? []))];
  }, [preview, loaded.failures, loaded.snaps]);
  const loading = loaded.progress ? `${year}년까지의 분야 회차 결과를 읽는 중입니다 · ${loaded.progress.done}/${loaded.progress.total}` : null;

  return (
    <main className="no-print dsh-page">
      <DashboardShell data={data} year={year} yearOptions={preview ? [year] : options} onYearChange={setPicked}
        loading={loading} issues={issues} sourceLabel={preview ? "시연용 샘플" : sourceLabelOf(batches, year)} />
    </main>
  );
}
