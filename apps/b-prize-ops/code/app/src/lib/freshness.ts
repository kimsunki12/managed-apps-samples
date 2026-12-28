// 기준정보 신선도 판단 (순수 함수). 날짜는 'YYYY-MM-DD', 시각은 'HH:MM' 문자열
import { addDays, diffDays, isoWeek, nextWeekOf, weekRange } from "./upload/normalize";

/** Fabrikam 회신 11/17 'COS D-1 기준': 실적 마지막 날짜가 어제(D-1)보다 오래되면 경고. lag = D-1 보다 늦은 일수 */
export function salesFreshness(lastEnd: string, today: string) {
  const expected = addDays(today, -1);
  if (!lastEnd) return { stale: true, lag: null as number | null, expected };
  const lag = diffDays(lastEnd, expected);
  return { stale: lag > 0, lag: Math.max(lag, 0), expected };
}

/** 실적 D-1 문구 (카드·업로드 검사·현황판 공통). D-1 이면 빈 문자열 */
export function salesLagText(lastEnd: string, today: string) {
  const f = salesFreshness(lastEnd, today);
  if (!lastEnd) return "실적 기간을 알 수 없어 D-1 기준을 확인하지 못했습니다";
  return f.stale ? `실적 마지막 날 ${lastEnd} · 어제(${f.expected})보다 ${f.lag}일 오래됨 (COS D-1 기준)` : "";
}

/** ISO 요일 1=월 … 7=일 */
export const isoDay = (date: string) => ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;

type PlanUpload = { kind: string; status: string; yearWeek: string };

/** 취소 안 된 운영계획 업로드 중 그 주차가 있는지 */
export function planCovers(uploads: PlanUpload[], week: string) {
  return uploads.some((u) => u.kind === "운영계획" && u.status !== "취소" && u.yearWeek === week);
}

/**
 * 다음에 필요한 운영계획 (기준정보 상단 안내·운영계획 카드·현황판 알림 공통 규칙).
 * 업로드 알림(기본 금 15:00)은 알림일 + 7일의 ISO 주차 계획을 확인한다 (11/20 → 2026-W48).
 * 가장 최근에 지난 알림의 대상 주차나 그 뒤 주차 계획이 없으면 그 주차가 밀린 것(overdue).
 * 있으면 다가오는 알림의 대상 주차가 다음에 필요한 계획이고, 이미 올렸으면 has = true.
 */
export function planNeed(uploads: PlanUpload[], today: string, nowHHMM: string, day: number, time: string) {
  const thisDue = addDays(today, day - isoDay(today));
  const passed = today > thisDue || (today === thisDue && nowHHMM >= time);
  const lastDue = passed ? thisDue : addDays(thisDue, -7);
  const latest = uploads.filter((u) => u.kind === "운영계획" && u.status !== "취소" && weekRange(u.yearWeek)).map((u) => u.yearWeek).sort().pop() ?? "";
  const overdue = latest < nextWeekOf(lastDue);
  const due = overdue ? lastDue : addDays(lastDue, 7);
  const week = nextWeekOf(due);
  return { week, range: weekRange(week), due, overdue, has: planCovers(uploads, week), latest, thisWeek: isoWeek(today) };
}

/** '이번 주(2026-W48 · 11/23~11/29)' */
export function planWeekLabel(n: { week: string; range: [string, string] | null; thisWeek: string }) {
  const md = (d: string) => `${+d.slice(5, 7)}/${+d.slice(8, 10)}`;
  return `${n.week === n.thisWeek ? "이번 주" : "다음 주"}(${n.week}${n.range ? ` · ${md(n.range[0])}~${md(n.range[1])}` : ""})`;
}
