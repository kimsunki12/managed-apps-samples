// Swagger(ENT08_Cowork_FinOps_API_Swagger.html) 응답 스키마 — 수집기가 받는 원본 모양.
import type { CorpDomainTable, CountryCode, TestUserTable } from '../src/config/countries.ts'

export interface ODataList<T> {
  '@odata.context'?: string
  '@odata.count'?: number
  '@odata.nextLink'?: string
  nextLink?: string | null
  value: T[]
}

// ── Copilot 비용 API (graph.microsoft.com/beta) ────────────────────────────
export interface UserUsageRecord {
  userId: string
  consumedQuantity: number
  unit?: string
  sessionCount?: number
}

export interface CostQuantity {
  '@odata.type'?: string
  value?: number
  unit?: string
}

export interface SpendingPolicy {
  '@odata.type'?: string
  id: string
  displayName: string
  status: string
  periodLimit?: CostQuantity
  perUserLimit?: CostQuantity
  billingMethods?: string
  createdDateTime?: string
  lastModifiedDateTime?: string
}

export interface GraphGroup {
  id: string
  displayName: string
}

// ── Microsoft Graph v1.0 ───────────────────────────────────────────────────
export interface GraphUser {
  id: string
  displayName?: string | null
  /** 메일 — 도메인으로 법인을 정한다 (countryFromMail). 비어 있으면 userPrincipalName 을 쓴다 */
  mail?: string | null
  userPrincipalName?: string | null
  /** 부서 (Entra ID department) — 사용자 행 Department 열 */
  department?: string | null
}

// ── Azure (management.azure.com / prices.azure.com) ────────────────────────
export interface AzureSubscription {
  id?: string
  subscriptionId: string
  displayName: string
  state: string
  tenantId?: string
}

export interface CostQueryRequest {
  type: 'ActualCost' | 'AmortizedCost'
  timeframe: 'Custom'
  timePeriod: { from: string; to: string }
  dataset: {
    granularity: 'Monthly' | 'Daily'
    aggregation: Record<string, { name: string; function: 'Sum' }>
    grouping: { type: 'Dimension'; name: string }[]
    filter?: { dimensions: { name: string; operator: 'In'; values: string[] } }
  }
}

export interface CostQueryResult {
  columns: { name: string; type: string }[]
  rows: (string | number | null)[][]
}

export interface RetailPriceItem {
  currencyCode: string
  retailPrice: number
  unitPrice?: number
  meterName: string
  effectiveStartDate?: string
  skuName?: string
  productName?: string
}

export interface Reservation {
  name: string
  id?: string
  sku?: { name?: string }
  properties: {
    displayName?: string
    appliedScopeType?: string
    appliedScopes?: string[]
    provisioningState?: string
    displayProvisioningState?: string
    purchaseDate?: string
    expiryDate?: string
    quantity?: number
    term?: string
    reservedResourceType?: string
  }
}

export interface ReservationSummary {
  name?: string
  properties: {
    usageDate: string
    reservationId: string
    reservationOrderId: string
    purchasedQuantity?: number
    usedQuantity?: number
    remainingQuantity?: number
    utilizedPercentage?: number
    avgUtilizationPercentage?: number
  }
}

/** 수집기가 필요로 하는 API 호출 (실제 HTTP / 계획 / 테스트용 가짜가 같은 모양을 구현한다). */
export interface CollectorApi {
  /** 디렉터리 사용자. userCount 가 있으면 테넌트 전체가 아니라 이번 수집에 필요한 사용자만 (사용량 · 기존 행의 사용자) */
  users(): Promise<GraphUser[]>
  /**
   * 테넌트 전체 사용자 수 — users() 가 일부만 돌려줄 때만 둔다 (Office Script 의 directory = "needed").
   * 전체 사용자 정책의 MemberCount 를 테넌트 전체로 셀 때 쓴다. undefined = 아직 모른다 (users() 로 센다)
   */
  userCount?(): Promise<number | undefined>
  /**
   * 법인별 테넌트 사용자 수 (메일 — 비어 있으면 UPN — 도메인 · 테스트 사용자 표로 정한 법인) — users() 가 일부만 돌려줄 때만 둔다 (directory = "needed").
   * 전체 사용자 정책의 ConfiguredUsers 를 센다. undefined = 아직 모른다
   */
  corpUserCounts?(table: CorpDomainTable, testUsers: TestUserTable): Promise<Partial<Record<CountryCode, number>> | undefined>
  userUsage(day: string): Promise<UserUsageRecord[]>
  policies(): Promise<SpendingPolicy[]>
  assignedGroups(policyId: string): Promise<GraphGroup[]>
  /** 그룹의 전이(중첩 포함) 사용자 구성원 — id · mail · userPrincipalName (법인별 ConfiguredUsers 를 센다) */
  groupMembers(groupId: string): Promise<GraphUser[]>
  subscriptions(): Promise<AzureSubscription[]>
  costQuery(subscriptionId: string, body: CostQueryRequest): Promise<CostQueryResult>
  retailPrices(): Promise<RetailPriceItem[]>
  reservations(): Promise<Reservation[]>
  reservationSummaries(orderId: string, reservationId: string): Promise<ReservationSummary[]>
}
