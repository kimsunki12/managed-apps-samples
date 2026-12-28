import type { CountryCode, EntityConfig } from '../config/countries.ts'
import type { InputRow, RegionInputRow, RegionRow, UsageRow } from './schema.ts'

export interface ViewerIdentity {
  mail: string
  name: string
  objectId?: string
}

export interface SourceInfo {
  kind: 'sharepoint'
  /** 화면 표시: "SharePoint" */
  label: string
  /** 사이트 URL */
  detail: string
}

/** ok = 읽음 · missing = 리스트 없음(404) · denied = 권한 없음(401/403) · error = 그 밖의 실패 */
export type ListState = 'ok' | 'missing' | 'denied' | 'error'

/** 리스트 하나의 읽기 상태 — "어떤 리스트를 몇 건 읽었는가" (빈 상태 화면 · 보기 범위에 쓴다) */
export interface ListStatus {
  /** 리스트 이름 (예: FinOps_ENT05) */
  title: string
  /** 항목 수. 리스트가 없거나 읽을 수 없으면 null */
  items: number | null
  state: ListState
  /** 로그인 사용자가 이 리스트에 행을 추가 · 수정할 수 있는지 (EffectiveBasePermissions). 읽지 못하면 없음 */
  canEdit?: boolean
  /** 리스트에서 항목이 가장 최근에 바뀐 시각 (UTC ISO, SharePoint `LastItemUserModifiedDate`). 알 수 없으면 없음 */
  lastModified?: string
  error?: string
}

/**
 * 앱이 읽는 데이터 = SharePoint 리스트 N × 2 + 3 개 (법인마다 데이터 · 입력 + 조직 요약 · 조직 입력 · 법인 표 FinOps_Entities).
 * 수집 데이터는 수집기(collector)가 적재하고, 앱은 SharePoint 커넥터(로그인 사용자 권한)로 읽는다.
 * 사용자가 읽을 수 없는 리스트는 빈 배열로 돌려준다 — 보기 범위 = 읽을 수 있는 법인 리스트.
 */
export interface DataSource {
  info: SourceInfo
  /**
   * 법인 표(FinOps_Entities)를 읽어 앱의 법인 목록(setEntities)을 바꾼다. 읽을 수 없으면 사이트의 리스트 이름으로 추정한다 (source: 'lists').
   * readStatus 보다 먼저 부른다 — 법인 목록에 따라 읽을 리스트가 정해진다.
   */
  readEntities?(): Promise<{ entities: EntityConfig[]; source: 'table' | 'lists' }>
  /** 리스트 N × 2 + 3 개의 항목 수 · 상태 */
  readStatus(): Promise<ListStatus[]>
  /** FinOps_<법인> 의 그 달 행 (Month eq) */
  readUsage(corp: CountryCode, month: string): Promise<UsageRow[]>
  /** FinOps_Inputs_<법인> 전체 */
  readInputs(corp: CountryCode): Promise<InputRow[]>
  /** Month 행이 있으면 고치고, 없으면 만든다 */
  saveInput(corp: CountryCode, row: InputRow): Promise<InputRow>
  /** FinOps_AllOrg 의 그 달 행 (법인 행 + ALL 합계 행, Month eq). 읽을 수 없으면 빈 배열 */
  readRegion(month: string): Promise<RegionRow[]>
  /** FinOps_Inputs_AllOrg 전체. 읽을 수 없으면 빈 배열 */
  readRegionInputs(): Promise<RegionInputRow[]>
  /** FinOps_Inputs_AllOrg: Month 행이 있으면 고치고, 없으면 만든다 */
  saveRegionInput(row: RegionInputRow): Promise<RegionInputRow>
  getIdentity(): Promise<ViewerIdentity>
  /** 조직(테넌트) 이름 — 화면 머리글 부제. 읽을 수 없으면 undefined (예외를 던지지 않는다) */
  readOrganization(): Promise<string | undefined>
  /** 잘림 · 건너뜀 같은 읽기 경고 */
  diagnostics(): string[]
}
