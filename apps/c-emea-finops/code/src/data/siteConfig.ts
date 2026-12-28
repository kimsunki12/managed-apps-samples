import { DEFAULT_SITE_URL } from './schema.ts'

const STORAGE_KEY = 'copilot-credit-management-site-url'

type Env = Record<string, string | undefined>
const env = (import.meta as { env?: Env }).env ?? {}

/** 주소의 `?site=<사이트 URL>` (링크로 사이트를 알려 줄 때). 없으면 undefined */
export function siteFromQuery(search: string = typeof location === 'undefined' ? '' : location.search): string | undefined {
  try {
    const value = new URLSearchParams(search).get('site')?.trim()
    return value && /^https:\/\/[^/]+\.sharepoint\.com\//i.test(value) ? value : undefined
  } catch {
    return undefined
  }
}

function stored(): string | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : (localStorage.getItem(STORAGE_KEY) ?? undefined)
  } catch {
    return undefined
  }
}

export function normalizeSiteUrl(url: string): string {
  return url.trim().replace(/\/+$/, '')
}

/**
 * 앱이 읽는 사이트 URL (SharePoint 커넥터의 `dataset`). 비어 있으면 사이트가 아직 정해지지 않은 것 (앱이 Setup 을 연다).
 * 우선순위: 빌드 설정(.env 의 VITE_FINOPS_SP_SITE — 모든 사용자) → 주소의 `?site=` → Setup 화면에서 저장한 값(이 브라우저) → 없음.
 */
export function getSiteUrl(): string {
  return normalizeSiteUrl(env.VITE_FINOPS_SP_SITE || siteFromQuery() || stored() || DEFAULT_SITE_URL)
}

/** 빌드 설정(.env)으로 모든 사용자의 사이트가 정해져 있는지 */
export function siteFromBuild(): boolean {
  return Boolean(env.VITE_FINOPS_SP_SITE?.trim())
}

/** Setup 이 만든/확인한 사이트를 이 브라우저에 기억한다. 모든 사용자에게 적용하려면 .env 의 `VITE_FINOPS_SP_SITE` 에 넣고 다시 배포한다. */
export function rememberSiteUrl(url: string): void {
  try {
    localStorage.setItem(STORAGE_KEY, normalizeSiteUrl(url))
  } catch {
    /* 저장할 수 없으면 기본 사이트를 계속 쓴다 */
  }
}
