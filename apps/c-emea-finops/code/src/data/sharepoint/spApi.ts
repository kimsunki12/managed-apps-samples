import type { ApiResult, HttpReq, SpApi } from './setup.ts'

interface ConnectorResult {
  success: boolean
  data?: unknown
  error?: { message?: string; status?: number } | Error
}

interface SharePointConnector {
  HttpRequest(dataset: string, parameters: { method: string; uri: string; headers?: Record<string, unknown>; body?: string }): Promise<ConnectorResult>
  PostItem(dataset: string, table: string, item: Record<string, unknown>): Promise<ConnectorResult>
}

function toResult(res: ConnectorResult): ApiResult {
  if (res.success) return { ok: true, data: res.data }
  const err = res.error as { message?: string; status?: number } | undefined
  const message = err?.message ?? 'The SharePoint connector returned an error'
  const status = err?.status ?? Number(message.match(/\b(4\d\d|5\d\d)\b/)?.[1])
  return { ok: false, status: Number.isFinite(status) ? status : undefined, message, data: res.data }
}

/** Managed Runtime 의 SharePoint 커넥터(SSO 연결)로 SharePoint REST 와 항목 만들기를 호출한다. 호스트 밖에서는 연결 오류가 난다. */
export async function createConnectorSetupApi(connectorOverride?: SharePointConnector): Promise<SpApi> {
  const connector = connectorOverride ?? ((await import('../../../generated/index.ts')) as unknown as { SharePointService: SharePointConnector }).SharePointService

  const guard = async (call: () => Promise<ConnectorResult>): Promise<ApiResult> => {
    try {
      return toResult(await call())
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) }
    }
  }

  return {
    http(dataset: string, req: HttpReq) {
      const odata = req.verbose ? 'application/json;odata=verbose' : 'application/json;odata=nometadata'
      return guard(() =>
        connector.HttpRequest(dataset, {
          method: req.method,
          uri: req.uri,
          headers: { Accept: odata, 'Content-Type': odata, ...req.headers },
          body: req.body === undefined ? undefined : JSON.stringify(req.body),
        }),
      )
    },

    postItem(dataset, table, item) {
      return guard(() => connector.PostItem(dataset, table, item))
    },

    async currentUser() {
      try {
        const { getUser } = await import('@microsoft/managed-apps/auth')
        const user = await getUser()
        return { objectId: user.objectId, fullName: user.fullName }
      } catch {
        return undefined
      }
    },
  }
}
