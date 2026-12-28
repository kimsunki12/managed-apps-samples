// 인증: 환경 변수의 토큰, 저장된 로그인(refresh), 또는 자체 Entra 앱 등록(--client-id)으로 한 번의 디바이스 코드 로그인.
// 수집기가 쓰는 Copilot 비용 API(사용자 사용량 · 정책 · 정책 그룹)는 위임(사용자) 권한만 지원한다 — 그래서 "로그인한 FinOps 담당자" 로 실행하는 구조다.
// 비밀번호는 다루지 않고, 제3자(1st-party) 클라이언트 ID 도 쓰지 않는다 — client id 는 고객 테넌트의 앱 등록이어야 한다.
// 한 번 로그인하면 refresh token 을 보호해 저장해(tokenCache.ts) 이후 실행과 긴 실행(토큰 만료)이 재로그인 없이 이어진다.
import type { Tokens } from './api.ts'
import { defaultProtector, loadLogin, saveLogin, type Protector } from './tokenCache.ts'

const GRAPH = 'https://graph.microsoft.com'

/** 읽기 API 용 Graph 위임 권한 — 각각 어떤 호출에 쓰이는지는 docs/collector.md 의 표 참고 */
export const GRAPH_READ_SCOPES = [
  `${GRAPH}/CopilotCostManagement-UserData.Read.All`, // userUsageRecords
  `${GRAPH}/CopilotCostManagement-Policy.Read.All`, // spendingPolicies
  `${GRAPH}/CopilotCostManagement-Assignment.Read.All`, // assignedGroups
  `${GRAPH}/User.Read.All`, // users (id · displayName · mail · userPrincipalName · department — department 는 기본 프로필 밖이라 ReadBasic 으로는 null 이 온다. 관리자 동의 필요)
  `${GRAPH}/GroupMember.Read.All`, // groups/{id}/transitiveMembers (정책 구성원)
]
/** SharePoint 리스트 쓰기 (같은 로그인으로 함께 요청) */
export const GRAPH_WRITE_SCOPES = [`${GRAPH}/Sites.ReadWrite.All`]
export const ARM_SCOPE = 'https://management.azure.com/user_impersonation'
/** SharePoint REST 로 사이트 · 리스트 · 열을 만들 때 (--setup) — 위임 권한, 관리자 동의 필요. 리소스는 테넌트의 SharePoint 주소. */
export const SHAREPOINT_SCOPE_NAME = 'AllSites.Manage'

const OIDC_SCOPES = new Set(['offline_access', 'openid', 'profile', 'email'])

/** 토큰 요청의 scope 는 리소스 하나(Graph 또는 ARM)만 담을 수 있다(AADSTS28000). 로그인 전에 로컬에서 확인한다. */
export function assertSingleResource(scopes: string[]): void {
  const resources = new Set(scopes.filter((s) => !OIDC_SCOPES.has(s)).map((s) => (s.startsWith('http') ? new URL(s).origin : s)))
  if (resources.size > 1) throw new Error(`A token request may name scopes of one resource only, got: ${[...resources].join(', ')}`)
}

export interface AuthOptions {
  env: Record<string, string | undefined>
  tenant?: string
  clientId?: string
  /** 어떤 토큰이 필요한가 */
  need: { graph: boolean; arm: boolean; sharepoint: boolean; /** SharePoint REST (--setup) */ spRest?: boolean }
  /** 테넌트의 SharePoint 주소 (예: https://contoso.sharepoint.com) — spRest 토큰의 리소스 */
  spOrigin?: string
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  print?: (message: string) => void
  /** 로그인 유지(refresh token 보호 저장). null 이면 저장하지 않는다. */
  cache?: { path: string; protector?: Protector } | null
}

export interface AcquiredTokens extends Tokens {
  /** SharePoint 쓰기에 쓸 Graph 토큰 (기본: graph 와 같은 토큰) */
  sharepoint?: string
  /** SharePoint REST 토큰 (--setup 에만) */
  spRest?: string
  spRestError?: string
  via: 'env' | 'saved-login' | 'device-code'
  /** 토큰이 만료되면(401) 새 토큰을 받는다 — refresh token 사용, 재로그인 없음. env 토큰만 쓰면 없다. */
  refresh?: () => Promise<AcquiredTokens>
}

interface TokenResponse {
  access_token?: string
  refresh_token?: string
  error?: string
  error_description?: string
  user_code?: string
  device_code?: string
  verification_uri?: string
  interval?: number
  expires_in?: number
  message?: string
}

async function form(doFetch: typeof fetch, url: string, params: Record<string, string>): Promise<TokenResponse> {
  const res = await doFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params).toString() })
  return (await res.json()) as TokenResponse
}

/** 디렉터리 역할 템플릿 ID → 이름 (토큰의 wids 클레임). 수집에 의미 있는 역할만. */
const ROLE_NAMES: Record<string, string> = {
  '62e90394-69f5-4237-9190-012177145e10': 'Global Administrator',
  'f2ef992c-3afb-46b9-b7cf-a126ee74c451': 'Global Reader',
  'b0f54661-2d74-4c50-afa3-1ec803f12efe': 'Billing Administrator',
  'd2562ede-74db-457e-a7b6-544e236ebe0e': 'AI Administrator',
  '4d6ac14f-3453-41d0-bef9-a3e0c569773a': 'License Administrator',
  '4a5d8f65-41da-4de4-8968-e035b65339cf': 'Reports Reader',
}

export interface TokenInfo {
  user?: string
  name?: string
  scopes: string[]
  roles: string[]
}

/** 토큰이 누구의 것이고 어떤 권한을 받았는지(검증 없이 로컬에서 디코딩) — 로그인한 계정이 관리자였는지 확인하는 용도. 토큰 자체는 출력하지 않는다. */
export function describeToken(token: string | undefined): TokenInfo {
  try {
    const payload = JSON.parse(Buffer.from((token ?? '').split('.')[1] ?? '', 'base64url').toString('utf8')) as { upn?: string; unique_name?: string; preferred_username?: string; name?: string; scp?: string; wids?: string[] }
    return {
      user: payload.upn ?? payload.preferred_username ?? payload.unique_name,
      name: payload.name,
      scopes: (payload.scp ?? '').split(' ').filter(Boolean),
      roles: (payload.wids ?? []).map((id) => ROLE_NAMES[id] ?? id),
    }
  } catch {
    return { scopes: [], roles: [] }
  }
}

export async function acquireTokens(opts: AuthOptions): Promise<AcquiredTokens> {
  const envGraph = opts.env.GRAPH_ACCESS_TOKEN
  const envArm = opts.env.ARM_ACCESS_TOKEN
  const envSp = opts.env.SP_GRAPH_ACCESS_TOKEN || envGraph
  const needGraph = opts.need.graph || opts.need.sharepoint
  const lacksGraph = (opts.need.graph && !envGraph) || (opts.need.sharepoint && !envSp)
  const lacksArm = opts.need.arm && !envArm
  const envSpRest = opts.env.SHAREPOINT_ACCESS_TOKEN
  const lacksSpRest = opts.need.spRest === true && !envSpRest
  if (!lacksGraph && !lacksArm && !lacksSpRest) return { graph: envGraph, arm: envArm, sharepoint: envSp, ...(envSpRest ? { spRest: envSpRest } : {}), via: 'env' }
  if (lacksSpRest && !opts.spOrigin) throw new Error('--setup needs the SharePoint address (from --site-url) to request a SharePoint token.')

  const clientId = opts.clientId ?? opts.env.COLLECTOR_CLIENT_ID
  const tenant = opts.tenant ?? opts.env.COLLECTOR_TENANT
  if (!clientId || !tenant) {
    const lacking = [lacksGraph ? 'GRAPH_ACCESS_TOKEN' : '', lacksArm ? 'ARM_ACCESS_TOKEN' : ''].filter(Boolean).join(' and ')
    throw new Error(`Missing ${lacking}. Either set the token(s) in the environment, or sign in with your own Entra app registration: --tenant <id> --client-id <id> (see docs/collector.md).`)
  }

  const doFetch = opts.fetchImpl ?? fetch
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const print = opts.print ?? console.log
  const base = `https://login.microsoftonline.com/${tenant}/oauth2/v2.0`
  const protector = opts.cache?.protector ?? defaultProtector()
  const graphScopes = [...(opts.need.graph ? GRAPH_READ_SCOPES : []), ...(opts.need.sharepoint ? GRAPH_WRITE_SCOPES : []), 'offline_access']
  // 디바이스 코드 로그인은 한 번에 리소스 하나의 범위만 받는다(AADSTS28000): Graph 로 로그인하고, Azure 토큰은 refresh 로 받는다.
  const loginScopes = needGraph ? graphScopes : lacksSpRest ? [`${opts.spOrigin}/${SHAREPOINT_SCOPE_NAME}`, 'offline_access'] : [ARM_SCOPE, 'offline_access']
  assertSingleResource(loginScopes)

  let refreshToken: string | undefined
  const remember = () => {
    if (opts.cache && refreshToken) saveLogin(opts.cache.path, { refreshToken, tenant, clientId, savedAt: new Date().toISOString() }, protector)
  }

  /** refresh token 으로 필요한 리소스별 access token 을 새로 받는다 (refresh token 은 사용할 때마다 새로 발급되므로 즉시 다시 저장). */
  async function exchange(scope: string[]): Promise<TokenResponse> {
    assertSingleResource(scope)
    const t = await form(doFetch, `${base}/token`, { grant_type: 'refresh_token', client_id: clientId as string, refresh_token: refreshToken as string, scope: scope.join(' ') })
    if (t.refresh_token) {
      refreshToken = t.refresh_token
      remember()
    }
    return t
  }

  async function mint(via: AcquiredTokens['via']): Promise<AcquiredTokens> {
    const out: AcquiredTokens = { via, graph: envGraph, arm: envArm, sharepoint: envSp, spRest: envSpRest, refresh: () => mint(via) }
    if (needGraph && lacksGraph) {
      const t = await exchange(graphScopes)
      if (!t.access_token) throw new Error(`${t.error ?? 'token_error'}: ${t.error_description?.split('\n')[0] ?? 'could not refresh the Graph token'}`)
      if (opts.need.graph && !envGraph) out.graph = t.access_token
      if (opts.need.sharepoint && !envSp) out.sharepoint = t.access_token
    }
    if (lacksSpRest) {
      const t = await exchange([`${opts.spOrigin}/${SHAREPOINT_SCOPE_NAME}`, 'offline_access'])
      if (t.access_token) out.spRest = t.access_token
      else out.spRestError = `Could not get a SharePoint token (${SHAREPOINT_SCOPE_NAME} needs admin consent): ${t.error_description?.split('\n')[0] ?? t.error ?? 'unknown error'}`
    }
    if (opts.need.arm && !envArm) {
      const t = await exchange([ARM_SCOPE, 'offline_access'])
      // Azure 가 안 돼도 Graph 단계는 계속한다 — Azure 단계만 이 사유와 함께 실패로 보고된다
      if (t.access_token) out.arm = t.access_token
      else out.armError = `Could not get an Azure token: ${t.error_description?.split('\n')[0] ?? t.error ?? 'unknown error'}`
    }
    return out
  }

  // 1) 저장된 로그인으로 조용히 갱신
  const saved = opts.cache ? loadLogin(opts.cache.path, protector) : undefined
  if (saved && saved.tenant === tenant && saved.clientId === clientId) {
    refreshToken = saved.refreshToken
    try {
      const tokens = await mint('saved-login')
      print('Using the saved sign-in (no new login needed). Run with --logout to forget it.')
      return tokens
    } catch (e) {
      print(`The saved sign-in could not be refreshed (${e instanceof Error ? e.message : String(e)}) — signing in again.`)
      refreshToken = undefined
    }
  }

  // 2) 디바이스 코드 로그인 (한 번)
  const dc = await form(doFetch, `${base}/devicecode`, { client_id: clientId, scope: loginScopes.join(' ') })
  if (!dc.device_code) throw new Error(`Device code request failed: ${dc.error_description ?? dc.error ?? 'unknown error'}`)
  print(dc.message ?? `Open ${dc.verification_uri} and enter the code ${dc.user_code}.`)
  const deadline = Date.now() + (dc.expires_in ?? 900) * 1000
  let interval = (dc.interval ?? 5) * 1000
  while (Date.now() < deadline && !refreshToken) {
    await sleep(interval)
    const t = await form(doFetch, `${base}/token`, { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', client_id: clientId, device_code: dc.device_code })
    if (t.access_token || t.refresh_token) refreshToken = t.refresh_token
    else if (t.error === 'authorization_pending') continue
    else if (t.error === 'slow_down') interval += 5000
    else throw new Error(`Sign-in failed: ${t.error_description ?? t.error ?? 'unknown error'}`)
  }
  if (!refreshToken) throw new Error('Sign-in timed out before the device code was entered, or no refresh token was issued (offline_access).')
  remember()
  if (opts.cache) print(`Saved the sign-in (encrypted: ${protector.name}) so later runs need no login: ${opts.cache.path}`)
  return mint('device-code')
}
