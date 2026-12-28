import {
  addDays,
  addMonths,
  daysBetween,
  daysInMonth,
  getClock,
  monthEnd,
  monthOf,
  monthStart,
  rangeLabel,
  type Clock,
  type Range,
} from './dates.ts'

export type Grain = 'monthly' | 'weekly'

export interface Periods {
  month: string
  grain: Grain
  /** 선택한 달의 1일 ~ 데이터가 있는 마지막 날 (예산 · 월 경과율 기준) */
  mtd: Range
  /** KPI 기간: 월간 = mtd, 주간 = 최근 7일 */
  window: Range
  /** 비교 기간 (전월 같은 기간 / 직전 7일) */
  prior: Range
  days: number
  elapsedDays: number
  /** 월 경과율 D09 */
  elapsedPct: number
  closed: boolean
  windowLabel: string
  priorLabel: string
  /** true = 달력 From / To 로 고른 기간 (rangePeriods). 예산 · P3 총량은 날짜 비례, 비용은 추정 */
  custom?: boolean
}

export function buildPeriods(month: string, grain: Grain, clock: Clock = getClock()): Periods {
  const days = daysInMonth(month)
  const throughMonth = monthOf(clock.dataThrough)
  const closed = month < throughMonth
  const elapsedDays = closed ? days : month === throughMonth ? Number(clock.dataThrough.slice(8, 10)) : 0
  const mtdEnd = closed ? monthEnd(month) : elapsedDays > 0 ? clock.dataThrough : monthStart(month)
  const mtd: Range = { start: monthStart(month), end: mtdEnd }

  let window: Range
  let prior: Range
  if (grain === 'monthly') {
    window = mtd
    const prev = addMonths(month, -1)
    const n = closed ? daysInMonth(prev) : Math.max(1, Math.min(elapsedDays, daysInMonth(prev)))
    prior = { start: monthStart(prev), end: addDays(monthStart(prev), n - 1) }
  } else {
    window = { start: addDays(mtdEnd, -6), end: mtdEnd }
    prior = { start: addDays(mtdEnd, -13), end: addDays(mtdEnd, -7) }
  }

  return {
    month,
    grain,
    mtd,
    window,
    prior,
    days,
    elapsedDays,
    elapsedPct: elapsedDays / days,
    closed,
    windowLabel: rangeLabel(window),
    priorLabel: rangeLabel(prior),
  }
}

/**
 * 달력 From / To 기간. month = To 가 속한 달 (입력값 · 정책 대상 인원 · 월별 그래프 기준).
 * mtd = window = 고른 기간, prior = 그 바로 앞의 같은 길이 기간. 고른 날은 모두 지난 날이라 경과율은 1.
 */
export function rangePeriods(range: Range, clock: Clock = getClock()): Periods {
  const base = buildPeriods(monthOf(range.end), 'monthly', clock)
  const n = daysBetween(range.start, range.end) + 1
  const prior: Range = { start: addDays(range.start, -n), end: addDays(range.start, -1) }
  return {
    ...base,
    mtd: range,
    window: range,
    prior,
    days: n,
    elapsedDays: n,
    elapsedPct: 1,
    windowLabel: rangeLabel(range),
    priorLabel: rangeLabel(prior),
    custom: true,
  }
}

/** 달 m 중 기간 r 에 든 날 수 ÷ 그 달 날 수 (월 예산 · 월 P3 크레딧을 기간에 안분) */
export function monthShareOf(r: Range, month: string): number {
  const start = r.start > monthStart(month) ? r.start : monthStart(month)
  const end = r.end < monthEnd(month) ? r.end : monthEnd(month)
  return end < start ? 0 : (daysBetween(start, end) + 1) / daysInMonth(month)
}

/** 월 비례 계수 (진행 중인 달의 P3 금액은 경과일 비례) */
export function monthFraction(month: string, clock: Clock = getClock()): number {
  return buildPeriods(month, 'monthly', clock).elapsedPct
}
