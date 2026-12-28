import { COUNTRY_CODES, type CountryCode } from '../config/countries.ts'
import { addMonths, daysInMonth, getClock, monthEnd, monthOf, monthStart } from './dates.ts'
import { buildPeriods } from './periods.ts'
import { getCountryUsage } from './services.ts'

export interface Volume {
  /** 월 평균 사용 크레딧 */
  avg: number
  /** 평균에 쓴 완료된 달의 수 (0이면 이번 달 진행 속도로 추정) */
  months: number
}

/** 나라별 월 사용량: 최근 완료된 3개월 평균 (사용량 0인 달 제외), 없으면 이번 달 진행 속도로 환산 — D37 */
export async function getUsageVolumes(): Promise<Record<CountryCode, Volume>> {
  const clock = getClock()
  const through = monthOf(clock.dataThrough)
  const months = [-3, -2, -1].map((n) => addMonths(through, n))
  const [history, current] = await Promise.all([
    Promise.all(months.map((m) => getCountryUsage({ start: monthStart(m), end: monthEnd(m) }))),
    getCountryUsage(buildPeriods(through, 'monthly').mtd),
  ])
  const elapsed = buildPeriods(through, 'monthly').elapsedDays
  const out = {} as Record<CountryCode, Volume>
  for (const c of COUNTRY_CODES) {
    const values = history.map((h) => h.byCountry[c].credits).filter((v) => v > 0)
    if (values.length > 0) {
      out[c] = { avg: values.reduce((s, v) => s + v, 0) / values.length, months: values.length }
    } else {
      out[c] = { avg: elapsed > 0 ? (current.byCountry[c].credits / elapsed) * daysInMonth(through) : 0, months: 0 }
    }
  }
  return out
}
