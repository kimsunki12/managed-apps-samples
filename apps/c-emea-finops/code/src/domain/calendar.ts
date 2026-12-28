import { fromIso, monthStart, daysInMonth } from './dates.ts'

// 달력 팝오버(DateField)가 쓰는 순수 함수 — 영어 월 · 요일 이름과 달 · 날짜 계산

export const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'] as const
export const WEEKDAY_LABELS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'] as const

/** "November 2026" */
export function calendarTitle(month: string): string {
  const [y, m] = month.split('-').map(Number)
  return `${MONTH_NAMES[m - 1]} ${y}`
}

/** 한 달의 달력 칸: 일요일부터 시작하는 7칸 × n주, 그 달 밖의 칸은 null */
export function calendarWeeks(month: string): (string | null)[][] {
  const lead = fromIso(monthStart(month)).getUTCDay()
  const cells: (string | null)[] = Array.from({ length: lead }, () => null)
  for (let d = 1; d <= daysInMonth(month); d++) cells.push(`${month}-${String(d).padStart(2, '0')}`)
  while (cells.length % 7 !== 0) cells.push(null)
  const weeks: (string | null)[][] = []
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7))
  return weeks
}

/** 실제로 있는 날짜인가 (YYYY-MM-DD, 2026-02-30 같은 날은 아니다) */
export function isIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const d = fromIso(s)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}

/**
 * 달력의 "Today" 를 눌렀을 때 고르는 날 = 오늘을 고를 수 있는 범위(min ~ max)로 맞춘 날.
 * 사용량은 어제까지만 모이므로(max = 어제) 오늘은 고를 수 없고, 그때는 고를 수 있는 가장 최근 날(어제)이 된다.
 */
export function todayPick(today: string, min: string, max: string): string {
  return today < min ? min : today > max ? max : today
}
