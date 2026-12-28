// 앱 한 번 누름으로 이어 가는 발송 준비: 실행 요청 「검증 요청」을 쓰고, 검증완료를 확인한 뒤 「테스트승인 요청」을 쓴다
// 목록 쓰기(noticeWriter.ts)가 끝난 뒤에 부른다. 앱이 쓰는 열은 결과안내 RunRequest 하나뿐이다. 승인 스냅샷 · 승인자 · 승인 시각 · 상태는 쓰지 않는다 (승인은 사람이 Approvals에서 한다)
// 흐름과 겹치지 않게
//   - 요청을 쓴 뒤에는 흐름이 요청을 가져가기(RunRequest 비움, ETag 조건) 전까지 결과안내를 쓰지 않고 읽기만 한다
//   - 요청은 방금 읽은 ETag로 쓴다. 그 사이 바뀌었으면 쓰지 않는다
//   - 실행 요청이 이미 걸려 있거나 상태가 맞지 않으면 쓰지 않는다 (검증 요청을 겹쳐 쓰면 FL-M01이 막힌다)
import type { Row } from "../domain/noticePlan.ts";
import { isConflictError } from "../domain/noticePlan.ts";
import { RUN_TEST_APPROVE, RUN_VALIDATE, runStartBlockReason, type RunOutcome, type RunStep } from "../domain/noticeRun.ts";
import { NOTICE_TITLE, RECIPIENT_TITLE, type NoticeHttp } from "./noticeWriter.ts";
import { gatedClock, screenGate } from "../domain/pollPlan.ts";

const items = (title: string) => `_api/web/lists/getbytitle('${title}')/items`;
const literal = (v: string) => `'${v.replaceAll("'", "''")}'`;
const H_READ = { Accept: "application/json;odata=minimalmetadata" };
const H_WRITE = { Accept: "application/json;odata=nometadata", "Content-Type": "application/json;odata=nometadata" };
const text = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));

/** 흐름이 1분마다 확인하므로 이보다 자주 읽을 필요는 없지만, 상태가 바뀐 것을 빨리 보이려고 10초마다 읽는다 */
export const POLL_MS = 10_000;
/** 요청을 흐름이 가져가는 데 걸리는 최대 시간. 넘으면 흐름이 꺼졌거나 늦은 것이라 더 기다리지 않는다 */
export const CLAIM_TIMEOUT_MS = 5 * 60_000;
/** 검증이 끝나기를 기다리는 최대 시간 (요청을 쓴 때부터). 응시자 수백 명이면 오래 걸릴 수 있다 */
export const CHECK_TIMEOUT_MS = 20 * 60_000;
/** 테스트승인 요청 뒤 승인 요청이 만들어지기를 기다리는 최대 시간 */
export const APPROVAL_TIMEOUT_MS = 10 * 60_000;

export interface RunHooks {
  onStep?: (step: RunStep) => void;
  /** true면 다음 확인 때 멈춘다 (이미 건 요청은 흐름이 계속 처리한다) */
  isStopped?: () => boolean;
  /** 테스트에서만 넘긴다 */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  pollMs?: number;
  /** 실행 요청을 쓰기 바로 전에 부른다. 이유(글)를 돌려주면 쓰지 않고 멈춘다. 테스트 모드 확인(목록에 쓴 모드 = 지금 모드)에 쓴다 (data/noticeLists.ts) */
  beforeRequest?: () => Promise<string | null>;
}

interface NoticeRunRow { id: number; status: string; runRequest: string; etag?: string }

async function readNotice(http: NoticeHttp, noticeCode: string): Promise<NoticeRunRow | null> {
  const page = await http({ method: "GET", uri: `${items(NOTICE_TITLE)}?$select=Id,NoticeStatus,RunRequest&$top=2&$filter=${encodeURIComponent(`NoticeCode eq ${literal(noticeCode)}`)}`, headers: H_READ });
  const rows = (page.value ?? []) as Row[];
  if (rows.length > 1) throw new Error(`결과안내에 ${noticeCode}가 ${rows.length}건 있습니다`);
  const r = rows[0];
  if (!r) return null;
  const etag = r["odata.etag"];
  return { id: Number(r.Id), status: text(r.NoticeStatus), runRequest: text(r.RunRequest), etag: typeof etag === "string" ? etag : undefined };
}

/** 검증 문제가 적힌 대상자 수 (CheckResult가 비어 있지 않고 OK가 아닌 행, 제외 제외) */
async function countCheckProblems(http: NoticeHttp, noticeCode: string): Promise<number> {
  const page = await http({ method: "GET", uri: `${items(RECIPIENT_TITLE)}?$select=SendStatus,CheckResult&$top=5000&$filter=${encodeURIComponent(`NoticeCode eq ${literal(noticeCode)}`)}`, headers: H_READ });
  return ((page.value ?? []) as Row[]).filter((r) => text(r.SendStatus) !== "제외" && text(r.CheckResult) && text(r.CheckResult) !== "OK").length;
}

/** 실행 요청을 쓴다. 방금 읽은 ETag가 그대로일 때만 (흐름이나 다른 쓰기가 그 사이 바꿨으면 쓰지 않는다) */
async function writeRequest(http: NoticeHttp, row: NoticeRunRow, value: string): Promise<void> {
  try {
    await http({ method: "POST", uri: `${items(NOTICE_TITLE)}(${row.id})`, headers: { ...H_WRITE, "IF-MATCH": row.etag ?? "*", "X-HTTP-Method": "MERGE" }, body: JSON.stringify({ RunRequest: value }) });
  } catch (e) {
    if (isConflictError(e)) throw new Error("결과안내가 읽은 뒤 바뀌어 실행 요청을 쓰지 않았습니다. 상태를 다시 읽고 하세요");
    throw e;
  }
}

/** 이 안내 건의 목록 쓰기가 끝난 상태에서 검증 요청 → 검증완료 확인 → 테스트승인 요청 → 승인 요청 확인까지 진행한다.
 *  이미 검증완료이면 검증 요청은 건너뛴다 (바뀐 것이 없어 목록 쓰기가 상태를 그대로 둔 경우) */
export async function runValidationAndApproval(http: NoticeHttp, noticeCode: string, hooks: RunHooks = {}): Promise<RunOutcome> {
  // 기본 시계: 탭이 안 보이거나 429로 멈춘 동안은 다음 확인을 미룬다(이미 건 요청은 흐름이 계속 처리한다). 그 시간은 제한 시간에 넣지 않는다(J94)
  const clock = gatedClock(screenGate);
  const sleep = hooks.sleep ?? clock.sleep;
  const now = hooks.now ?? clock.now;
  const poll = hooks.pollMs ?? POLL_MS;
  const step = (s: RunStep) => hooks.onStep?.(s);
  const blockedBy = (row: NoticeRunRow | null, want: string): RunOutcome | null => {
    if (!row) return { kind: "blocked", reason: "결과안내 행을 읽지 못했습니다. 목록에 쓴 뒤 다시 하세요" };
    const why = runStartBlockReason({ found: true, status: row.status, runRequest: row.runRequest });
    if (why) return { kind: "blocked", reason: why };
    if (row.status !== want) return { kind: "blocked", reason: `결과안내 상태가 「${row.status || "(비어 있음)"}」라 이어 가지 않습니다 (기대: 「${want}」). 상태를 확인하세요` };
    return null;
  };

  let row = await readNotice(http, noticeCode);
  if (row && row.status !== "검증완료") {
    const blocked = blockedBy(row, "작성중");
    if (blocked) return blocked;
    step("requesting-check");
    const refused = await hooks.beforeRequest?.();
    if (refused) return { kind: "blocked", reason: refused };
    await writeRequest(http, row, RUN_VALIDATE);
    const startedAt = now();
    let claimed = false;
    step("waiting-claim");
    for (;;) {
      await sleep(poll);
      if (hooks.isStopped?.()) return { kind: "stopped", step: claimed ? "checking" : "waiting-claim" };
      row = await readNotice(http, noticeCode);
      if (!row) return { kind: "blocked", reason: "결과안내 행을 읽지 못했습니다" };
      if (row.status === "검증완료" && !row.runRequest) break;
      if (row.status !== "작성중") return { kind: "blocked", reason: `검증 중 결과안내 상태가 「${row.status || "(비어 있음)"}」로 바뀌어 멈췄습니다. 상태를 확인하세요` };
      if (!row.runRequest && !claimed) { claimed = true; step("checking"); }
      const waited = now() - startedAt;
      if (!claimed && waited >= CLAIM_TIMEOUT_MS) return { kind: "not-claimed", step: "waiting-claim" };
      if (waited >= CHECK_TIMEOUT_MS) return { kind: "check-timeout", problems: await countCheckProblems(http, noticeCode) };
    }
    row = await readNotice(http, noticeCode);
  }

  const blocked = blockedBy(row, "검증완료");
  if (blocked) return blocked;
  step("requesting-approval");
  const refused = await hooks.beforeRequest?.();
  if (refused) return { kind: "blocked", reason: refused };
  await writeRequest(http, row!, RUN_TEST_APPROVE);
  const startedAt = now();
  let claimed = false;
  step("waiting-approval");
  for (;;) {
    await sleep(poll);
    if (hooks.isStopped?.()) return { kind: "stopped", step: "waiting-approval" };
    const cur = await readNotice(http, noticeCode);
    if (!cur) return { kind: "blocked", reason: "결과안내 행을 읽지 못했습니다" };
    if (cur.status === "승인요청") return { kind: "approval-pending" };
    if (cur.status !== "검증완료") return { kind: "blocked", reason: `승인 요청 중 결과안내 상태가 「${cur.status || "(비어 있음)"}」로 바뀌었습니다. 상태를 확인하세요` };
    if (!cur.runRequest) claimed = true;
    const waited = now() - startedAt;
    if (!claimed && waited >= CLAIM_TIMEOUT_MS) return { kind: "not-claimed", step: "waiting-approval" };
    if (waited >= APPROVAL_TIMEOUT_MS) return { kind: "approval-timeout" };
  }
}
