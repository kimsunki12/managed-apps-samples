// SharePoint 커넥터 HTTP 요청이 조절(429)·일시 불가(503)로 돌아오면 잠깐 기다렸다가 다시 보낸다 (검토 B#6).
// 다시 보내도 결과가 같은 요청만 다시 보낸다:
//   - GET (읽기)
//   - IF-MATCH가 붙은 MERGE (읽은 뒤 다른 사람이 바꿨으면 412로 거절되므로 두 번 반영되지 않는다)
//   - 새 항목 POST는 429일 때만. 429는 서버가 요청을 처리하지 않고 돌려보낸 것이고, 503은 처리됐는지 알 수 없어 다시 보내면 행이 둘 생길 수 있다.
//     (진단 첫 저장은 저장 뒤 다시 읽어 중복을 정리한다 — sharepoint.ts saveReview)
// 기다리는 시간은 응답의 Retry-After(초 또는 HTTP 날짜)를 따르고, 없으면 2·4·8초로 늘린다. 다시 보내기는 최대 RETRY_LIMIT번.
// Retry-After가 MAX_WAIT_MS보다 길면 기다리지 않고 그 응답을 그대로 돌려준다(원래처럼 오류로 보인다).
// SDK를 부르지 않는 순수 모듈이다. 커넥터 호출은 data/sharepoint.ts · data/noticeLists.ts의 http가 넘긴다

export const RETRY_LIMIT = 3;
export const BASE_DELAY_MS = 2_000;
export const MAX_WAIT_MS = 60_000;

export interface HttpRequestLike { method?: string; uri?: string; headers?: unknown }
export type RetryKind = "read" | "merge" | "create";

function header(headers: unknown, name: string): string | undefined {
  if (!headers || typeof headers !== "object") return undefined;
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
    if (key.toLowerCase() === lower && value !== undefined && value !== null) return String(value);
  }
  return undefined;
}

/** 다시 보내도 되는 요청의 종류. 그 밖(DELETE · 파일 올리기 · 권한 주기 …)은 null */
export function retryKind(request: HttpRequestLike): RetryKind | null {
  const method = (request.method ?? "").toUpperCase();
  if (method === "GET") return "read";
  if (method !== "POST") return null;
  const override = header(request.headers, "X-HTTP-Method")?.toUpperCase();
  if (override === "MERGE") return header(request.headers, "IF-MATCH") ? "merge" : null;
  if (override) return null;
  return /\/_api\/web\/lists\/getbytitle\('[^']+'\)\/items$/i.test(`/${(request.uri ?? "").split("?")[0].replace(/^\/+/, "")}`) ? "create" : null;
}

/** Retry-After 값 → 기다릴 밀리초. 초(정수) 또는 HTTP 날짜. 읽을 수 없으면 null */
export function retryAfterMs(value: string | undefined, now: number): number | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const at = Date.parse(trimmed);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

export interface Throttle { status: 429 | 503; waitMs: number | null }

/** 커넥터 결과가 조절·일시 불가인가. 두 모양을 본다:
 *  - 성공으로 돌아온 HTTP 봉투 { statusCode, headers, body } (글자로 온 JSON도 푼다)
 *  - 실패(success: false)의 오류 문구에 429 · 503 · Too Many Requests · Service Unavailable가 있는 것 [라이브 모양은 확인 못 함] */
export function throttleOf(result: unknown, now: number): Throttle | null {
  if (!result || typeof result !== "object") return null;
  const r = result as { success?: unknown; data?: unknown; error?: { message?: unknown } };
  if (r.success === false) {
    const message = typeof r.error?.message === "string" ? r.error.message : "";
    const status = /\b429\b|too many requests|throttl/i.test(message) ? 429 : /\b503\b|service unavailable/i.test(message) ? 503 : null;
    if (!status) return null;
    // 커넥터 조절 문구는 「Rate limit is exceeded. Try again in 6 seconds.」 모양이다(CDX run 130에서 확인)
    const after = /retry-after["'\s:=]+(\d+)/i.exec(message)?.[1] ?? /try again in (\d+) seconds?/i.exec(message)?.[1];
    return { status, waitMs: after === undefined ? null : Number(after) * 1000 };
  }
  let data = r.data;
  if (typeof data === "string") { try { data = JSON.parse(data); } catch { return null; } }
  if (!data || typeof data !== "object") return null;
  const status = Number((data as { statusCode?: unknown }).statusCode);
  if (status !== 429 && status !== 503) return null;
  return { status, waitMs: retryAfterMs(header((data as { headers?: unknown }).headers, "Retry-After"), now) };
}

export const backoffMs = (retry: number) => BASE_DELAY_MS * 2 ** retry;

export interface RetryOptions {
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  limit?: number;
  /** 요청 모양으로 정하지 못하는 커넥터 동작(폴더 · 파일 만들기)에 종류를 직접 준다. "create"면 429일 때만 다시 보낸다 */
  kind?: RetryKind;
  /** 다시 보내기 직전에 한 번씩 (화면 안내 · 시험용) */
  onRetry?: (info: { retry: number; status: number; waitMs: number }) => void;
  /** 응답이 429일 때마다 (다시 보내지 않는 요청 · 다시 보내기를 다 쓴 경우도). 앱 전체 조절 신호(domain/throttleSignal.ts)에 쓴다 */
  onThrottle?: (status: 429) => void;
}

const defaultSleep = (ms: number) => new Promise<void>(done => setTimeout(done, ms));

/** send를 부르고, 다시 보내도 되는 요청이 조절·일시 불가로 돌아오면 기다렸다가 다시 부른다. 마지막 결과를 그대로 돌려준다 */
export async function sendWithRetry<R>(request: HttpRequestLike, send: () => Promise<R>, options: RetryOptions = {}): Promise<R> {
  const kind = options.kind ?? retryKind(request);
  const limit = options.limit ?? RETRY_LIMIT;
  const now = options.now ?? Date.now;
  const sendOnce = async () => {
    const value = await send();
    if (options.onThrottle && throttleOf(value, now())?.status === 429) options.onThrottle(429);
    return value;
  };
  let result = await sendOnce();
  for (let retry = 0; kind && retry < limit; retry++) {
    const throttle = throttleOf(result, now());
    if (!throttle || (kind === "create" && throttle.status !== 429)) break;
    const waitMs = throttle.waitMs ?? backoffMs(retry);
    if (waitMs > MAX_WAIT_MS) break;
    options.onRetry?.({ retry: retry + 1, status: throttle.status, waitMs });
    if (waitMs > 0) await (options.sleep ?? defaultSleep)(waitMs);
    result = await sendOnce();
  }
  return result;
}
