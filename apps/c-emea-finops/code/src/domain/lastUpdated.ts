import type { CountryCode } from '../config/countries.ts'
import { ORG_LIST_TITLE, dataListTitle } from '../data/schema.ts'
import type { ListStatus } from '../data/source.ts'

export interface DataUpdate {
  /** 가장 최근에 바뀐 시각 (UTC ISO) */
  at: string
  /** 그 시각을 가진 리스트 */
  title: string
}

/**
 * "데이터가 가장 최근에 갱신된 시각" = 수집기가 쓰는 데이터 리스트(FinOps_<법인> + 본사는 FinOps_AllOrg) 중
 * 로그인 사용자가 읽을 수 있고 행이 있는 리스트의 마지막 변경 시각의 최댓값.
 * 사용자가 고치는 입력 리스트(FinOps_Inputs_*)는 수집 시각이 아니므로 뺀다 — 예산을 고쳤다고 데이터가 새로워진 것처럼 보이면 안 된다.
 */
export function latestDataUpdate(status: readonly ListStatus[], countries: readonly CountryCode[], includeRegion: boolean): DataUpdate | undefined {
  const titles = new Set([...countries.map(dataListTitle), ...(includeRegion ? [ORG_LIST_TITLE] : [])])
  let latest: DataUpdate | undefined
  for (const s of status) {
    if (!titles.has(s.title) || s.state !== 'ok' || !s.items || !s.lastModified) continue
    if (!latest || s.lastModified > latest.at) latest = { at: s.lastModified, title: s.title }
  }
  return latest
}

/** 사용자의 로컬 시간대로: "Nov 18, 18:02 GMT+9" (올해가 아니면 연도 포함). timeZone · now 는 테스트용 */
export function formatUpdatedAt(iso: string, options: { timeZone?: string; now?: Date } = {}): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return ''
  const year = (d: Date) => new Intl.DateTimeFormat('en-US', { year: 'numeric', timeZone: options.timeZone }).format(d)
  const sameYear = year(at) === year(options.now ?? new Date())
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'short',
    timeZone: options.timeZone,
  }).format(at)
}
