// 해설지 링크 목록 [HR] Explanation Links 읽기·쓰기. 커넥터 호출(http)을 받아서 쓴다 (noticeLists.ts가 붙인다)
// 열: Title(차수 키|표준 기술분야명, 고유), RoundKey, StdField, ExplanationUrl(정규화한 https 주소)
// 목록이 SharePoint에 없으면(HTTP 404) 읽기가 ExplanationListMissingError로 실패한다. 409·412·500 같은 다른 오류는 그대로 던진다
import { explanationKey, normalizeExplanationUrl } from "../domain/explanationLinks.ts";
import { isConflictError, isDuplicateError, type Row } from "../domain/noticePlan.ts";
import type { NoticeHttp } from "./noticeWriter.ts";

export const EXPLANATION_TITLE = "[HR] Explanation Links";

export interface ExplanationLink { id: number; stdField: string; url: string; etag?: string }

/** 목록이 SharePoint에 없다. 화면은 이 오류만 「목록 없음」으로 따로 안내하고, 다른 오류는 읽은 그대로 보인다.
 *  이름으로 알아보게 한 것은 같은 클래스가 아닌 곳(다른 번들·시험 하네스)에서 던져도 알아보기 위해서다 */
const MISSING_ERROR_NAME = "ExplanationListMissingError";
export class ExplanationListMissingError extends Error {
  constructor(message: string, options?: ErrorOptions) { super(message, options); this.name = MISSING_ERROR_NAME; }
}
export const isExplanationListMissing = (e: unknown): e is ExplanationListMissingError =>
  typeof e === "object" && e !== null && (e as { name?: unknown }).name === MISSING_ERROR_NAME;

const MISSING_WHAT = `해설지 링크 목록 「${EXPLANATION_TITLE}」이(가) SharePoint에 없습니다 (HTTP 404).`;
// 주소가 틀려도 404가 나므로, 목록이 이미 있는데도 이 안내가 나오면 사이트 주소부터 본다
const MISSING_HINT = "목록이 있는데도 나오면 앱 설정의 사이트 주소(SITE_URL)를 확인하세요.";

/** 읽기가 404로 실패했을 때의 오류 문구. 운영 현황의 오류 줄(200자까지 보임)에 다 들어가는 길이로 둔다 */
export const EXPLANATION_LIST_MISSING_MESSAGE = `${MISSING_WHAT} 목록을 만든 뒤 다시 시도하세요. ${MISSING_HINT}`;

/** 안내 목록 쓰기를 시작하지 못할 때의 오류. 링크 없이 쓰면 안 되는 이유와 아무것도 쓰지 않았다는 것을 함께 알린다 */
const explanationListMissingForWrite = (cause: unknown) => new ExplanationListMissingError(
  `${MISSING_WHAT} 결과안내·대상자 목록에는 아무것도 쓰지 않았습니다. 링크 없이 쓰면 모든 대상자 메일의 「해설지 보기」 칸이 회색 「링크 준비 중」 상자로 나갑니다. 목록을 만든 뒤 다시 쓰세요. ${MISSING_HINT}`,
  { cause });

const messageOf = (e: unknown): string =>
  typeof e === "object" && e !== null && typeof (e as { message?: unknown }).message === "string" ? (e as { message: string }).message : String(e);

/** 읽기 실패가 「목록 없음」인가.
 *  - 상태 코드가 붙은 오류(noticePlan.unwrapResponse가 「SharePoint HTTP <코드>: …」로 만든 것)는 404일 때만 그렇다. 409·412·500 등은 목록 문제가 아니다
 *    (열이 없다는 오류도 500이라 여기서 걸러진다)
 *  - 커넥터가 상태 코드 없이 실패로 돌려준 경우(「SharePoint: …」)는 404나 「목록이 없다」는 문구가 있을 때만 그렇게 본다.
 *    열·필드가 없다는 문구와 구분하려고 「목록」·list가 함께 있어야 한다 (이 문구의 실제 모양은 라이브에서 확인하지 못했다) */
export function isListMissingFailure(e: unknown): boolean {
  const text = messageOf(e);
  const status = /\bSharePoint HTTP (\d{3})\b/.exec(text)?.[1];
  if (status) return status === "404";
  return /\b404\b|\blist\b[^.]{0,80}does not exist|목록[^.]{0,80}(없|존재하지)/i.test(text);
}

const items = `_api/web/lists/getbytitle('${EXPLANATION_TITLE}')/items`;
const literal = (v: string) => `'${v.replaceAll("'", "''")}'`;
const H_READ = { Accept: "application/json;odata=minimalmetadata" };
const H_WRITE = { Accept: "application/json;odata=nometadata", "Content-Type": "application/json;odata=nometadata" };

/** 그 차수의 링크. 기술분야 → 링크. 목록이 없으면 ExplanationListMissingError */
export async function listExplanationLinks(http: NoticeHttp, roundKey: string): Promise<Map<string, ExplanationLink>> {
  let page: Row;
  try {
    page = await http({ method: "GET", uri: `${items}?$select=Id,StdField,ExplanationUrl&$top=500&$filter=${encodeURIComponent(`RoundKey eq ${literal(roundKey)}`)}`, headers: H_READ });
  } catch (e) {
    throw isListMissingFailure(e) ? new ExplanationListMissingError(EXPLANATION_LIST_MISSING_MESSAGE, { cause: e }) : e;
  }
  const rows = (page.value ?? []) as Row[];
  return new Map(rows.map((r) => [String(r.StdField ?? ""), {
    id: Number(r.Id), stdField: String(r.StdField ?? ""), url: String(r.ExplanationUrl ?? ""),
    etag: typeof r["odata.etag"] === "string" ? (r["odata.etag"] as string) : undefined,
  }]));
}

/** 안내 목록 쓰기 전용 읽기. 목록이 없으면 쓰기를 시작하지 않도록 그 이유를 담은 오류로 멈춘다.
 *  목록은 있는데 링크가 하나도 없는 경우는 막지 않는다(그 수는 쓰기 결과의 missingLinks로 알린다). 그 밖의 오류는 그대로 던진다 */
export async function listExplanationLinksForWrite(http: NoticeHttp, roundKey: string): Promise<Map<string, ExplanationLink>> {
  try {
    return await listExplanationLinks(http, roundKey);
  } catch (e) {
    throw isExplanationListMissing(e) ? explanationListMissingForWrite(e) : e;
  }
}

/** 링크를 넣거나 고치거나(빈 값이면) 지운다. 읽은 뒤 다른 곳에서 바꿨으면 멈춘다(ETag) */
export async function saveExplanationLink(http: NoticeHttp, roundKey: string, stdField: string, url: string, current?: ExplanationLink): Promise<"created" | "updated" | "deleted" | "unchanged"> {
  const raw = url.trim();
  try {
    if (!raw) {
      if (!current) return "unchanged";
      await http({ method: "POST", uri: `${items}(${current.id})`, headers: { ...H_WRITE, "IF-MATCH": current.etag ?? "*", "X-HTTP-Method": "DELETE" } });
      return "deleted";
    }
    const normalized = normalizeExplanationUrl(raw);
    if (current) {
      if (current.url === normalized) return "unchanged";
      await http({ method: "POST", uri: `${items}(${current.id})`, headers: { ...H_WRITE, "IF-MATCH": current.etag ?? "*", "X-HTTP-Method": "MERGE" }, body: JSON.stringify({ ExplanationUrl: normalized }) });
      return "updated";
    }
    await http({ method: "POST", uri: items, headers: H_WRITE,
      body: JSON.stringify({ Title: explanationKey(roundKey, stdField), RoundKey: roundKey, StdField: stdField, ExplanationUrl: normalized }) });
    return "created";
  } catch (e) {
    if (isConflictError(e) || isDuplicateError(e)) throw new Error(`「${stdField}」 링크를 다른 곳에서 먼저 바꿨습니다. 다시 읽은 뒤 저장하세요.`);
    throw e;
  }
}
