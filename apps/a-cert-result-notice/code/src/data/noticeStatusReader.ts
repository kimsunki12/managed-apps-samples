// 운영 현황이 읽는 SharePoint 목록 두 개 (읽기만 한다). 커넥터 호출(http)을 받아서 쓴다 (noticeLists.ts가 붙인다)
//   대상자 목록의 발송 상태 열 · 결과안내 행의 상태 열
// 쓰기 쪽(noticeWriter.ts)과 목록 이름만 공유하고 쿼리는 따로 둔다. 여기서는 보내기 상태를 보여 주는 열만 읽는다
// 한 회차의 안내 건은 여러 개일 수 있다 (전체 회차 안내 + 분야별 안내, domain/noticeScope.ts). 안내 코드를 통째로 비교해 읽는다
import type { OpsNotice, OpsRecipient } from "../domain/operationsStatus.ts";
import type { Row } from "../domain/noticePlan.ts";
import { bundleIncludes, compareNoticeCodes, isRoundNoticeCode } from "../domain/noticeScope.ts";
import { NOTICE_TITLE, RECIPIENT_TITLE, type NoticeHttp } from "./noticeWriter.ts";

const items = (title: string) => `_api/web/lists/getbytitle('${title}')/items`;
const literal = (v: string) => `'${v.replaceAll("'", "''")}'`;
const H_READ = { Accept: "application/json;odata=minimalmetadata" };
/** 한 번에 읽는 행 수. 회차 응시자 수(수천 명)보다 크지만, 넘으면 nextLink가 오므로 truncated로 알린다 */
const PAGE = 5000;
/** 한 회차의 결과안내 행을 읽는 상한. 안내 건은 전체 1개 + 분야 최대 27개라 넉넉하다 */
const NOTICE_PAGE = 200;
/** 안내 건별 대상자 읽기를 한꺼번에 보내는 개수 */
const READ_CONCURRENCY = 4;

const text = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));
const nextLinkOf = (page: Row) => Boolean(page["odata.nextLink"] ?? page["@odata.nextLink"]);

export interface RecipientRows {
  rows: OpsRecipient[];
  /** 한 번에 읽는 상한을 넘겨 일부만 읽었다. 건수가 모자랄 수 있다 */
  truncated: boolean;
}

/** 이 안내 건(NoticeCode)의 대상자 행에서 발송 상태 · 검증 결과 · 링크 칸 채움을 읽는다. 읽은 행에는 noticeCode를 붙인다.
 *  링크 주소 값은 화면에 내지 않으므로 채워졌는지(true/false)만 남긴다. 응답에 그 열이 없으면 「읽지 않음」으로 두어 모름과 없음을 섞지 않는다 */
export async function readRecipientRows(http: NoticeHttp, noticeCode: string): Promise<RecipientRows> {
  const select = "EmployeeId,SendStatus,SentAt,ErrorMessage,CheckResult,ResultPdfUrl,MonitoUrl,ExplanationUrl";
  const page = await http({ method: "GET", uri: `${items(RECIPIENT_TITLE)}?$select=${select}&$top=${PAGE}&$filter=${encodeURIComponent(`NoticeCode eq ${literal(noticeCode)}`)}`, headers: H_READ });
  const filled = (v: unknown) => text(v).trim() !== "";
  const rows = ((page.value ?? []) as Row[]).map((r): OpsRecipient => ({
    key: text(r.EmployeeId), status: text(r.SendStatus), sentAt: text(r.SentAt) || undefined, errorMessage: text(r.ErrorMessage) || undefined, noticeCode,
    ...("CheckResult" in r ? { check: text(r.CheckResult) } : {}),
    ...("ResultPdfUrl" in r ? { hasPdfLink: filled(r.ResultPdfUrl) } : {}),
    ...("MonitoUrl" in r ? { hasMonitoLink: filled(r.MonitoUrl) } : {}),
    ...("ExplanationUrl" in r ? { hasExplanationLink: filled(r.ExplanationUrl) } : {}),
  }));
  return { rows, truncated: nextLinkOf(page) };
}

/** 정확히 이 안내 코드들의 대상자 행을 읽어 합친다 (코드마다 NoticeCode eq 조회. 큰 대상자 목록에 startswith를 쓰지 않는다). 하나라도 실패하면 실패 */
export async function readRoundRecipientRows(http: NoticeHttp, noticeCodes: readonly string[]): Promise<RecipientRows> {
  const parts: RecipientRows[] = [];
  for (let i = 0; i < noticeCodes.length; i += READ_CONCURRENCY) {
    parts.push(...await Promise.all(noticeCodes.slice(i, i + READ_CONCURRENCY).map((code) => readRecipientRows(http, code))));
  }
  return { rows: parts.flatMap((p) => p.rows), truncated: parts.some((p) => p.truncated) };
}

/** 이 안내 건(결과안내 행)의 상태와 예약 시각. 예약 발송을 고르는 화면과 쓰기 직전 확인이 쓴다 */
export interface NoticeSchedule {
  /** 이 안내 건의 결과안내 행이 있는가 */
  found: boolean;
  status: string;
  /** 목록에 적힌 예약 시각(UTC). 비었거나 행이 없거나 열이 없으면 빈 문자열 */
  scheduledAt: string;
  /** 목록에 ScheduledAt 열이 있는가. 예약 발송의 라이브 반영(열 추가) 전이면 false */
  column: boolean;
  /** 걸려 있는 실행 요청(RunRequest). 비었으면 빈 문자열. 흐름이 가져가면 비워진다 */
  runRequest: string;
  /** 행에 적힌 발신 메일함(SenderMailbox). 흐름은 이 값으로 보낸다. 행이 없으면 빈 문자열 */
  senderMailbox: string;
}

/** 결과안내 목록 조회. ScheduledAt(예약 시각) 열을 아직 만들지 않은 목록이면 SharePoint가 그 열이 없다고 답하므로, 열 없이 다시 읽고 column=false로 알린다 */
async function readNoticePage(http: NoticeHttp, fields: string, query: string): Promise<{ page: Row; column: boolean }> {
  const read = (select: string) => http({ method: "GET", uri: `${items(NOTICE_TITLE)}?$select=${select}&${query}`, headers: H_READ });
  try { return { page: await read(`${fields},ScheduledAt`), column: true }; }
  catch (e) {
    if (!/ScheduledAt/.test(e instanceof Error ? e.message : String(e))) throw e;
    return { page: await read(fields), column: false };
  }
}

/** 이 안내 건의 결과안내 행에서 상태와 예약 시각을 읽는다. NoticeCode는 고유라 한 건이어야 하며, 여러 건이면 첫 건을 쓴다 */
export async function readNoticeSchedule(http: NoticeHttp, noticeCode: string): Promise<NoticeSchedule> {
  const { page, column } = await readNoticePage(http,   "Id,NoticeStatus,RunRequest,SenderMailbox", `$top=2&$filter=${encodeURIComponent(`NoticeCode eq ${literal(noticeCode)}`)}`);
  const row = ((page.value ?? []) as Row[])[0];
    return { found: Boolean(row), status: row ? text(row.NoticeStatus) : "", scheduledAt: row ? text(row.ScheduledAt) : "", column, runRequest: row ? text(row.RunRequest) : "", senderMailbox: row ? text(row.SenderMailbox) : "" };
}

/** 한 회차의 결과안내 행 하나. code는 NoticeCode */
export type RoundNotice = OpsNotice & { code: string };

export interface RoundNotices {
  /** 전체 회차 안내가 먼저, 그다음 분야 안내 (표준 기술분야 순서). 같은 안내 코드의 행은 첫 행만 */
  notices: RoundNotice[];
  /** 목록에 ScheduledAt 열이 있는가 */
  column: boolean;
  /** 한 번에 읽는 상한을 넘겨 일부만 읽었다. 안내 건이 모자랄 수 있다 */
  truncated: boolean;
}

/** 한 회차의 결과안내 행 전부 (전체 회차 안내 + 분야 안내). baseCode는 전체 회차 안내 코드(CONTOSO-{year}-{round}).
 *  서버에서는 「baseCode이거나 baseCode-로 시작」으로 좁히고, 분야 접미사 모양이 아닌 행(예: 다른 회차 CONTOSO-2026-10)은 여기서 한 번 더 걸러 낸다 */
export async function readRoundNotices(http: NoticeHttp, baseCode: string): Promise<RoundNotices> {
  const filter = `NoticeCode eq ${literal(baseCode)} or startswith(NoticeCode,${literal(`${baseCode}-`)})`;
  const { page, column } = await readNoticePage(http, "Id,NoticeCode,NoticeStatus", `$top=${NOTICE_PAGE}&$filter=${encodeURIComponent(filter)}`);
  const seen = new Set<string>();
  const notices: RoundNotice[] = [];
  for (const row of (page.value ?? []) as Row[]) {
    const code = text(row.NoticeCode);
    if (seen.has(code) || !isRoundNoticeCode(code, baseCode)) continue;
    seen.add(code);
    notices.push({ code, status: text(row.NoticeStatus), scheduledAt: text(row.ScheduledAt) || undefined });
  }
  const order = compareNoticeCodes(baseCode);
  notices.sort((a, b) => order(a.code, b.code));
  return { notices, column, truncated: nextLinkOf(page) };
}

/** 같은 연·차수(roundKey)의 안내 코드 전부 (분야 회차 안내 · 그 분야 안내 · 묶음 안내). 묶음 안내의 겹침 확인이 쓴다 (J112).
 *  묶음 코드는 다른 묶음 코드의 앞부분일 수 있어(「…-PM-QA」와 「…-PM-QA-SW_BA」) 접두사로 빼지 않고 통째로 받는다 */
export async function readRoundKeyCodes(http: NoticeHttp, roundKey: string): Promise<{ codes: string[]; truncated: boolean }> {
  const filter = `startswith(NoticeCode,${literal(`CONTOSO-${roundKey}-`)})`;
  const { page } = await readNoticePage(http, "Id,NoticeCode", `$top=${NOTICE_PAGE}&$filter=${encodeURIComponent(filter)}`);
  const codes = [...new Set(((page.value ?? []) as Row[]).map((row) => text(row.NoticeCode)).filter(Boolean))];
  return { codes, truncated: nextLinkOf(page) };
}

/** 이 분야 회차(batchId 「2027-1-PM」)를 담은 묶음 안내의 결과안내 행 (J112). 운영 현황 · 재발송이 묶음 안내 건도 이 회차의 안내 건으로 보게 한다 */
export async function readBundleNotices(http: NoticeHttp, roundKey: string, batchId: string): Promise<RoundNotices> {
  const filter = `startswith(NoticeCode,${literal(`CONTOSO-${roundKey}-MULTI-`)})`;
  const { page, column } = await readNoticePage(http, "Id,NoticeCode,NoticeStatus", `$top=${NOTICE_PAGE}&$filter=${encodeURIComponent(filter)}`);
  const seen = new Set<string>();
  const notices: RoundNotice[] = [];
  for (const row of (page.value ?? []) as Row[]) {
    const code = text(row.NoticeCode);
    if (seen.has(code) || !bundleIncludes(code, batchId)) continue;
    seen.add(code);
    notices.push({ code, status: text(row.NoticeStatus), scheduledAt: text(row.ScheduledAt) || undefined });
  }
  notices.sort((a, b) => a.code.localeCompare(b.code));
  return { notices, column, truncated: nextLinkOf(page) };
}