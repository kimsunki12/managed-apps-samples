// 수집기용 SharePoint REST 클라이언트 — 앱의 Setup 탭과 같은 `runSetup` 을 커넥터 대신 이 호출로 돌린다.
// (앱은 SharePoint 커넥터 · 수집기는 사용자 위임 토큰. 둘 다 같은 로그인 사용자의 권한으로 같은 REST 를 호출한다.)
import type { ApiResult, HttpReq, SpApi } from '../src/data/sharepoint/setup.ts'

export interface RestApiConfig {
  token: () => string
  /** 401 이면 새 토큰을 받아 온다 (refresh) */
  refresh?: () => Promise<string>
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
}

/** SharePoint 오류 본문(`odata.error` / `error`)에서 사람이 읽을 메시지를 뽑는다. */
export function errorMessage(body: unknown, fallback: string): string {
  const o = body as { 'odata.error'?: { message?: { value?: string } | string }; error?: { message?: { value?: string } | string; code?: string }; error_description?: string } | undefined
  const raw = o?.['odata.error']?.message ?? o?.error?.message ?? o?.error_description
  const text = typeof raw === 'string' ? raw : raw?.value
  return text ? text.split('\n')[0] : fallback
}

export function createRestSetupApi(config: RestApiConfig): SpApi {
  const doFetch = config.fetchImpl ?? fetch
  const sleep = config.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))

  async function call(dataset: string, req: HttpReq): Promise<ApiResult> {
    const url = `${dataset.replace(/\/+$/, '')}/${req.uri.replace(/^\/+/, '')}`
    const odata = req.verbose ? 'application/json;odata=verbose' : 'application/json;odata=nometadata'
    let refreshed = false
    for (let attempt = 0; ; attempt++) {
      let res: Response
      try {
        res = await doFetch(url, {
          method: req.method,
          headers: { Authorization: `Bearer ${config.token()}`, Accept: odata, 'Content-Type': odata, ...req.headers },
          body: req.body === undefined ? undefined : JSON.stringify(req.body),
        })
      } catch (e) {
        if (attempt >= 3) return { ok: false, message: e instanceof Error ? e.message : String(e) }
        await sleep(1000 * 2 ** attempt)
        continue
      }
      if ((res.status === 429 || res.status === 503) && attempt < 5) {
        await sleep(Math.min(60_000, (Number(res.headers.get('retry-after')) || 2 ** attempt * 2) * 1000))
        continue
      }
      if (res.status === 401 && config.refresh && !refreshed) {
        refreshed = true
        await config.refresh()
        continue
      }
      const text = await res.text()
      let body: unknown = text
      try {
        body = text ? JSON.parse(text) : undefined
      } catch {
        // 본문이 JSON 이 아니면 그대로 둔다
      }
      if (res.ok) return { ok: true, status: res.status, data: body }
      return { ok: false, status: res.status, data: body, message: errorMessage(body, `${res.status} ${res.statusText}`) }
    }
  }

  return {
    http: call,
    postItem: (dataset, table, item) => call(dataset, { method: 'POST', uri: `_api/web/lists/getbytitle('${table.replace(/'/g, "''")}')/items`, body: item }),
    // 수집기의 Setup 에서는 현재 사용자 조회가 필요 없다
    currentUser: async () => undefined,
  }
}
