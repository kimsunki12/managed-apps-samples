import { ACTIVE_COUNTRY_CODES, type CountryCode } from './countries.ts'
import { ORG_INPUTS_LIST_TITLE, ORG_LIST_TITLE, dataListTitle, inputsListTitle } from '../data/schema.ts'
import type { ListStatus } from '../data/source.ts'

// 보기 · 수정 범위 = SharePoint 리스트 권한. 메일 주소 · 도메인으로 본사를 정하지 않는다 (코드에 고객사 정보를 두지 않는다).
//  · 중앙 팀 = 전사 총괄 리스트 FinOps_AllOrg 를 읽을 수 있는 사용자 → 전사 화면 (FinOps_AllOrg · FinOps_Inputs_AllOrg)
//  · 볼 수 있는 법인 = 설정된 법인 중 로그인 사용자가 읽을 수 있는 FinOps_<법인> 리스트 (본사도 같다 — 데이터 접근은 언제나 리스트 권한)
//  · 고칠 수 있는 법인 = 그중 FinOps_Inputs_<법인> 에 행 추가 · 수정 권한이 있는 법인 (법인 담당자는 자기 입력 리스트만)

export interface ViewerScope {
  mail: string
  name: string
  role: string
  countries: CountryCode[]
  editable: CountryCode[]
  /** 본사 (FinOps_AllOrg 를 읽을 수 있음) — 전사 합계 · 입력을 본다 */
  isAll: boolean
  /** FinOps_AllOrg 를 읽을 수 있음 (= isAll) */
  regionReadable: boolean
  /** 본사이고 FinOps_Inputs_AllOrg 에 행 추가 · 수정 권한이 있음 */
  regionEditable: boolean
}

export interface Identity {
  mail: string
  name: string
  objectId?: string
}

export function resolveViewer(identity: Identity, status: readonly ListStatus[], active: readonly CountryCode[] = ACTIVE_COUNTRY_CODES): ViewerScope {
  const byTitle = new Map(status.map((s) => [s.title, s]))
  const countries = active.filter((c) => byTitle.get(dataListTitle(c))?.state === 'ok')
  const editable = active.filter((c) => {
    const s = byTitle.get(inputsListTitle(c))
    return s?.state === 'ok' && s.canEdit === true
  })
  const isAll = byTitle.get(ORG_LIST_TITLE)?.state === 'ok'
  const regionInputs = byTitle.get(ORG_INPUTS_LIST_TITLE)
  const regionReadable = isAll
  const regionEditable = isAll && regionInputs?.state === 'ok' && regionInputs.canEdit === true
  const role = isAll
    ? 'All entities'
    : countries.length === 0
      ? 'No access'
      : editable.length > 0
        ? 'Entity manager'
        : 'Entity viewer'
  return { mail: identity.mail, name: identity.name || identity.mail, role, countries, editable, isAll, regionReadable, regionEditable }
}
