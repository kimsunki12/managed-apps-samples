// 대시보드 연도 단위 자료 고르기 (ⓐ 소유). 기준 회차 = 연도(A50): 그해의 모든 분야 · 차수 회차를 한 번에 읽어 1인 1행으로 합친다.
// 예전 화면은 「연도-차수」 묶음(roundGroups.ts) 하나만 읽어 같은 해 다른 차수를 합칠 수 없었다(mergeRoundPeople이 막는다).
// 대시보드는 묶음을 거치지 않고 회차 목록에서 연도로 바로 고른다. 직전 연도 비교(①)와 연도별 추이(⑥)를 위해 기준 연도 이하의 모든 연도를 읽는다.
// 과거 연도(2024 · 2025)도 같은 길이다: 회차 목록에 그 연도 회차가 올라오면 DashData.years에 그대로 들어간다.
import type { BatchRound } from "../../data/store.ts";
import { CONFIRMED_BATCH_STATUS } from "../previousResult.ts";

/** 결과가 있는(공개 실행이 있는) 회차만 */
export const hasResult = (b: BatchRound): boolean => !!b.activeRunId;

/** 결과가 있는 연도(최신이 앞) */
export function dashYearOptions(batches: readonly BatchRound[]): number[] {
  return [...new Set(batches.filter(hasResult).map((b) => b.year))].sort((a, b) => b - a);
}

/** 처음 보일 연도: 위쪽 띠에서 고른 회차의 연도에 결과가 있으면 그 연도, 아니면 결과가 있는 가장 최근 연도, 그것도 없으면 올해 */
export function defaultDashYear(batches: readonly BatchRound[], activeYear: number | null | undefined, today = new Date()): number {
  const options = dashYearOptions(batches);
  if (activeYear !== null && activeYear !== undefined && options.includes(activeYear)) return activeYear;
  return options[0] ?? activeYear ?? today.getFullYear();
}

/** 읽을 회차: 기준 연도 이하의 결과가 있는 모든 회차. 기준 연도가 먼저, 그다음 직전 연도 … 순(같은 연도는 차수 → 키 순) */
export function dashBatchesUpTo(batches: readonly BatchRound[], year: number): BatchRound[] {
  return batches
    .filter((b) => hasResult(b) && b.year <= year)
    .sort((a, b) => b.year - a.year || a.round - b.round || a.id.localeCompare(b.id));
}

/** 회차 읽기 기억 열쇠. 공개 실행이 바뀌면(다시 처리 · 공개) 다시 읽는다 */
export const batchSig = (b: Pick<BatchRound, "id" | "activeRunId">): string => `${b.id}|${b.activeRunId ?? ""}`;

/** 자료 설명(왼쪽 메뉴 아래): 「2026년 분야 회차 3개(검수 중 1) · 2025년 2개」 */
export function sourceLabelOf(batches: readonly BatchRound[], year: number): string {
  const used = dashBatchesUpTo(batches, year);
  if (!used.length) return `${year}년 결과 없음`;
  const years = [...new Set(used.map((b) => b.year))];
  return years.map((y, i) => {
    const of = used.filter((b) => b.year === y);
    const open = of.filter((b) => b.status !== CONFIRMED_BATCH_STATUS).length;
    return `${y}년 ${i === 0 ? "분야 회차 " : ""}${of.length}개${open ? `(검수 중 ${open})` : ""}`;
  }).join(" · ");
}

/** 연도별 안내: 검수가 끝나지 않은 회차가 섞이면 그 사실을 적는다 */
export function openBatchNotes(batches: readonly BatchRound[], year: number): string[] {
  const notes: string[] = [];
  for (const y of [...new Set(dashBatchesUpTo(batches, year).map((b) => b.year))]) {
    const open = batches.filter((b) => hasResult(b) && b.year === y && b.status !== CONFIRMED_BATCH_STATUS).length;
    if (open) notes.push(`${y}년: 검수가 끝나지 않은 분야 회차 ${open}개는 지금 저장된 값(검수 전 점수 포함)으로 셌습니다.`);
  }
  return notes;
}

/** items를 limit개씩 동시에 처리한다(앞에서부터). 하나가 실패해도 나머지는 계속하고, 실패는 work 안에서 다룬다 */
export async function runLimited<T>(items: readonly T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++];
      try { await work(item); } catch { /* work가 실패를 기록한다 */ }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(Math.floor(limit) || 1, items.length)) }, worker));
}
