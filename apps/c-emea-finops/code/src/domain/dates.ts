// 날짜는 모두 UTC 'YYYY-MM-DD', 월은 'YYYY-MM' 문자열로 다룬다 (API가 UTC 하루 단위).
export interface Range {
  start: string
  end: string
}

const pad = (n: number) => String(n).padStart(2, '0')

export function toIso(d: Date): string {
  return d.toISOString().slice(0, 10)
}

export function fromIso(s: string): Date {
  return new Date(`${s}T00:00:00Z`)
}

export function addDays(s: string, n: number): string {
  const d = fromIso(s)
  d.setUTCDate(d.getUTCDate() + n)
  return toIso(d)
}

export function daysBetween(a: string, b: string): number {
  return Math.round((fromIso(b).getTime() - fromIso(a).getTime()) / 86_400_000)
}

export function monthOf(date: string): string {
  return date.slice(0, 7)
}

export function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number)
  const d = new Date(Date.UTC(y, m - 1 + n, 1))
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`
}

export function daysInMonth(month: string): number {
  const [y, m] = month.split('-').map(Number)
  return new Date(Date.UTC(y, m, 0)).getUTCDate()
}

export const monthStart = (month: string) => `${month}-01`
export const monthEnd = (month: string) => `${month}-${pad(daysInMonth(month))}`

export function minDate(a: string, b: string): string {
  return a < b ? a : b
}

export function eachDay(start: string, end: string): string[] {
  const out: string[] = []
  for (let d = start; d <= end; d = addDays(d, 1)) out.push(d)
  return out
}

export function monthsBack(current: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => addMonths(current, i - (count - 1)))
}

export function isWeekend(date: string): boolean {
  const day = fromIso(date).getUTCDay()
  return day === 0 || day === 6
}

/**
 * Azure 청구 지연(일): Cost Management 의 UsageDate = 실제 사용일 + 이 값.
 * 2026-11 실측 — 사용 11-14 (17.9 크레딧) → UsageDate 11-15 $0.179. 그래서 그 달 사용분은 UsageDate "그 달 2일 ~ 다음 달 1일"로 모인다.
 * 첫 월말(11-30 사용 → UsageDate 12-01)에 실제로 확인해야 한다 (docs/collector.md "Azure 청구 지연").
 */
export const BILLING_LAG_DAYS = 1

export interface Clock {
  /** 오늘 (UTC) */
  today: string
  /** 사용량 데이터가 있는 마지막 날 (어제) */
  dataThrough: string
  currentMonth: string
}

export function getClock(): Clock {
  // VITE_FINOPS_TODAY 로 "오늘"을 고정할 수 있다 (화면 재현 · 테스트용)
  const viteEnv = (import.meta as { env?: Record<string, string | undefined> }).env
  const nodeEnv = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
  const override = viteEnv?.VITE_FINOPS_TODAY ?? nodeEnv?.VITE_FINOPS_TODAY
  const today = override && /^\d{4}-\d{2}-\d{2}$/.test(override) ? override : toIso(new Date())
  return { today, dataThrough: addDays(today, -1), currentMonth: monthOf(today) }
}

export function monthLabel(month: string, withYear = true): string {
  const [y, m] = month.split('-').map(Number)
  const name = new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-US', { month: 'short', timeZone: 'UTC' })
  return withYear ? `${name} ${y}` : name
}

export function dayLabel(date: string): string {
  const d = fromIso(date)
  return `${d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' })} ${d.getUTCDate()}`
}

export function rangeLabel(r: Range): string {
  return r.start === r.end ? dayLabel(r.start) : `${dayLabel(r.start)} – ${dayLabel(r.end)}`
}
