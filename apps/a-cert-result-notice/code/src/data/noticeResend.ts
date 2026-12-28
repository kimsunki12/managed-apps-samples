// 재발송 준비 쓰기 절차. SharePoint 호출(http)을 받아서 쓴다 (noticeLists.ts가 커넥터를 붙여 부르고, 테스트는 메모리 목록을 붙여 부른다)
// 고른 「오류」 대상자 행(반송 포함)을 「대기」로 되돌리고 ErrorMessage를 비우는 것까지만 한다 (지시서 약속 E). 메일은 보내지 않는다
// 결과안내 상태 · RunRequest · CheckResult · 받는 주소는 건드리지 않는다. 이 뒤의 순서(검증 → 승인 → 발송)는 담당자가 흐름으로 이어 간다 (domain/resendPlan.ts RESEND_NEXT_STEPS)
// 무엇을 되돌리고 무엇을 두는지는 domain/resendPlan.ts가 정한다
// 흐름과 겹치지 않게
//   - 결과안내가 승인요청 · 예약됨 · 발송중 · 앱쓰기중이거나 RunRequest가 걸려 있으면 하나도 쓰지 않는다
//   - 행은 읽은 ETag로만 고친다 (412면 읽은 뒤 흐름이 바꾼 행이라 건너뛴다)
//   - 이 안내 건의 행을 다 읽지 못했거나 같은 회차의 다른 안내 건을 읽지 못하면(겹침을 알 수 없으면) 하나도 쓰지 않는다
// 앱쓰기중 선점은 하지 않는다. 선점은 결과안내 상태를 바꿔 검증을 다시 하게 만드는데, 재발송 준비는 결과안내를 건드리지 않는다.
// 대신 쓴 뒤 결과안내를 다시 읽어 그 사이 발송 단계로 넘어갔으면 알린다 (읽고 쓰는 사이의 짧은 틈은 막지 못한다)
import { isConflictError, type Row } from "../domain/noticePlan.ts";
import { findOverlaps, roundCodes, scopeLabel } from "../domain/noticeScope.ts";
import { planResend, resendBlockReason, type ResendRow } from "../domain/resendPlan.ts";
import { readRoundNotices, readRoundRecipientRows } from "./noticeStatusReader.ts";
import { NOTICE_TITLE, RECIPIENT_TITLE, type NoticeHttp } from "./noticeWriter.ts";

const items = (title: string) => `_api/web/lists/getbytitle('${title}')/items`;
const literal = (v: string) => `'${v.replaceAll("'", "''")}'`;
// minimalmetadata라야 행마다 odata.etag가 온다
const H_READ = { Accept: "application/json;odata=minimalmetadata" };
const H_WRITE = { Accept: "application/json;odata=nometadata", "Content-Type": "application/json;odata=nometadata" };
const text = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));
const nextLinkOf = (page: Row) => Boolean(page["odata.nextLink"] ?? page["@odata.nextLink"]);
const etagOf = (r: Row) => (typeof r["odata.etag"] === "string" ? r["odata.etag"] : undefined);
/** 한 번에 읽는 대상자 행 수. 회차 응시자 수(수천 명)보다 크지만 넘으면 nextLink가 오므로 쓰지 않고 멈춘다 */
const PAGE = 5000;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface ResendInput {
  /** 되돌릴 대상자가 속한 안내 건 */
  noticeCode: string;
  /** 이 회차의 전체 회차 안내 코드 (CONTOSO-{year}-{round}). 같은 회차의 다른 안내 건을 찾는 기준 */
  baseCode: string;
  /** 되돌릴 대상자 (EmployeeId). 같은 사람이 여럿이어도 한 번만 본다 */
  employeeIds: readonly string[];
  /** 처리한 사람 수 / 고른 사람 수 (건너뛴 사람도 센다) */
  onProgress?: (done: number, total: number) => void;
}

export interface ResendResult {
  noticeCode: string;
  /** 「대기」로 되돌리고 ErrorMessage를 비운 사람 */
  reset: string[];
  /** 되돌리지 않은 사람과 이유 (발송완료 · 확인필요 · 다른 안내 건과 겹침 등) */
  skipped: { employeeId: string; reason: string }[];
  /** 읽은 뒤 흐름이 먼저 바꿔 쓰지 않은 사람. 다시 불러오면 바뀐 상태가 보인다 */
  conflicts: string[];
  /** 쓰는 도중 결과안내가 바뀌었을 때 안내 */
  warning?: string;
}

export async function prepareResend(http: NoticeHttp, input: ResendInput): Promise<ResendResult> {
  const { noticeCode, baseCode, onProgress } = input;
  const chosen = [...new Set(input.employeeIds)];
  const result: ResendResult = { noticeCode, reset: [], skipped: [], conflicts: [] };
  if (!chosen.length) return result;

  const query = (title: string, select: string, filter: string, top: number): Promise<Row> =>
    http({ method: "GET", uri: `${items(title)}?$select=${select}&$top=${top}&$filter=${encodeURIComponent(filter)}`, headers: H_READ });
  const readNotice = async (): Promise<Row> => {
    const found = ((await query(NOTICE_TITLE, "Id,NoticeStatus,RunRequest", `NoticeCode eq ${literal(noticeCode)}`, 2)).value ?? []) as Row[];
    if (!found.length) throw new Error(`결과안내에 ${noticeCode} 행이 없어 되돌릴 수 없습니다`);
    if (found.length > 1) throw new Error(`결과안내에 ${noticeCode} 행이 여러 개라 어느 쪽인지 알 수 없어 되돌릴 수 없습니다. SharePoint에서 확인하세요`);
    return found[0];
  };
  const blockOf = (n: Row) => resendBlockReason({ status: text(n.NoticeStatus), runRequest: text(n.RunRequest) });

  // 1. 결과안내가 발송 단계이거나 흐름이 곧 시작하면 아무것도 읽지도 쓰지도 않는다
  const blocked = blockOf(await readNotice());
  if (blocked) throw new Error(blocked);

  // 2. 이 안내 건의 대상자 행을 읽는다. 다 읽지 못했으면 고른 사람의 행을 놓칠 수 있어 쓰지 않는다
  const page = await query(RECIPIENT_TITLE, "Id,EmployeeId,SendStatus", `NoticeCode eq ${literal(noticeCode)}`, PAGE);
  if (nextLinkOf(page)) throw new Error(`이 안내 건의 대상자 행이 한 번에 읽는 상한(${PAGE}행)을 넘어 일부만 읽었습니다. 아무것도 쓰지 않았습니다`);
  const rows: ResendRow[] = ((page.value ?? []) as Row[]).map((r) => ({ id: Number(r.Id), employeeId: text(r.EmployeeId), sendStatus: text(r.SendStatus), etag: etagOf(r) }));

  // 3. 같은 회차의 다른 안내 건에 이 사람들의 행이 있는지 (되돌리면 같은 결과를 두 번 받을 수 있다). 읽지 못하거나 다 읽지 못하면 알 수 없으니 쓰지 않는다
  const round = await readRoundNotices(http, baseCode);
  const elsewhere = await readRoundRecipientRows(http, roundCodes(baseCode, round.notices).filter((code) => code !== noticeCode));
  if (round.truncated || elsewhere.truncated) throw new Error("같은 회차의 다른 안내 건을 한 번에 읽는 상한까지 읽고도 끝나지 않아, 선택한 사람이 다른 안내 건에도 있는지 확인할 수 없습니다. 아무것도 쓰지 않았습니다");

  // 4. 사람마다 되돌릴지 건너뛸지 정하고 5. 되돌린다 (하나씩, 읽은 ETag로만)
  const actions = planResend({ rows, chosen, overlaps: findOverlaps(chosen, noticeCode, elsewhere.rows), labelOf: (code) => scopeLabel(code, baseCode) });
  try {
    for (const [i, a] of actions.entries()) {
      if (a.kind === "skip") result.skipped.push({ employeeId: a.employeeId, reason: a.reason });
      else {
        try {
          // ErrorMessage를 null로 쓰면 Note 열도 비워진다 (라이브 확인 대상: docs/Wave2_T_보고.md 승인 대기)
          await http({ method: "POST", uri: `${items(RECIPIENT_TITLE)}(${a.id})`, headers: { ...H_WRITE, "IF-MATCH": a.etag, "X-HTTP-Method": "MERGE" }, body: JSON.stringify({ SendStatus: "대기", ErrorMessage: null }) });
          result.reset.push(a.employeeId);
        } catch (e) {
          if (!isConflictError(e)) throw e;
          result.conflicts.push(a.employeeId);
        }
      }
      onProgress?.(i + 1, actions.length);
    }
  } catch (e) {
    throw new Error(`${message(e)} — 재발송 준비 도중 멈췄습니다. 이미 「대기」로 되돌린 ${result.reset.length}명은 그대로입니다. 화면을 다시 불러와 남은 행을 확인하세요`);
  }

  // 6. 쓴 뒤 결과안내를 다시 읽는다. 그 사이 발송 단계로 넘어갔다면 방금 되돌린 행이 그 발송에 들어갔을 수 있다
  if (result.reset.length) {
    try {
      const why = blockOf(await readNotice());
      if (why) result.warning = `되돌리는 도중 결과안내가 바뀌었습니다: ${why} 방금 되돌린 행이 그 발송에 들어갔을 수 있으니 SharePoint에서 확인하세요`;
    } catch (e) {
      result.warning = `쓴 뒤 결과안내를 다시 읽지 못했습니다 (${message(e)}). 결과안내 상태를 SharePoint에서 확인하세요`;
    }
  }
  return result;
}
