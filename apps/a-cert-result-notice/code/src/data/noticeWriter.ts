// 결과안내·대상자 목록 쓰기 절차. SharePoint 호출(http)과 대상자 계획(planFor)을 받아서 쓴다
// noticeLists.ts가 커넥터와 회차 데이터를 붙여 부르고, 테스트는 메모리 목록을 붙여 부른다
// 무엇을 쓰고 무엇을 두는지는 domain/noticePlan.ts가 정한다
// 흐름과 겹치지 않게: 읽은 ETag로 결과안내를 앱쓰기중으로 바꾸고 AppLockId에 실행마다 만든 토큰을 써서 선점한다
// 대상자를 쓴 뒤 토큰이 내 것일 때만 작성중으로 푼다. 목록에 AppLockId 열(한 줄 텍스트)이 있어야 한다
// 앱쓰기중인 동안 FL-M01·FL-M02와 다른 앱 쓰기는 새로 시작하지 못한다. 대상자 행도 읽은 ETag로만 고친다
// 선점 전에 이미 돌던 FL-M01이 풀린 뒤에 끝나 검증완료를 쓰는 경우는 앱에서 막지 못한다 (흐름 쪽 요청 사항)
import { APP_LOCK_STATE, lockStateOf, isConflictError, isDuplicateError, needsRevalidation, noticeChanged, planRecipients, recipientKey,
  writeBlockReason, type ExistingRecipient, type RecipientAction, type Row } from "../domain/noticePlan.ts";

export type NoticeHttp = (p: { method: "GET" | "POST"; uri: string; headers: Record<string, string>; body?: string }) => Promise<Row>;

export const NOTICE_TITLE = "[HR] Assessment Result Notice";
export const RECIPIENT_TITLE = "[HR] Assessment Result Recipients";

const items = (title: string) => `_api/web/lists/getbytitle('${title}')/items`;
const literal = (v: string) => `'${v.replaceAll("'", "''")}'`;
// minimalmetadata라야 행마다 odata.etag가 온다
const H_READ = { Accept: "application/json;odata=minimalmetadata" };
const H_WRITE = { Accept: "application/json;odata=nometadata", "Content-Type": "application/json;odata=nometadata" };
const etagOf = (r: Row | undefined) => (r && typeof r["odata.etag"] === "string" ? (r["odata.etag"] as string) : undefined);

export interface NoticeWriteResult {
  noticeCode: string;
  notice: "created" | "updated" | "unchanged";
  created: number; updated: number; skipped: number; excluded: number; notWritten: number;
  /** 읽은 뒤 흐름이 먼저 바꿔 쓰지 않은 대상자 수 */
  conflicts: number;
  /** 쓰는 도중 흐름 상태가 바뀌었을 때 안내 */
  warning?: string;
  /** 링크가 없어 그 칸이 회색 「링크 준비 중」 상자로 나가는 대상자 수 (결과지 PDF·Monito 정오답·해설지) */
  missingLinks?: { pdf: number; monito: number; explanation: number };
}

export interface NoticeWriteInput {
  noticeCode: string;
  /** 결과안내에 쓸 값. 이 키들을 읽어 바뀌었는지 본다 */
  noticeFields: Row;
  /** 기존 대상자로 쓸 대상자와 계획을 만든다 (선점 전과 선점 뒤 두 번 부른다) */
  planFor: (existing: ExistingRecipient[]) => { next: { employeeId: string; fields: Row }[]; actions: RecipientAction[]; notWritten: number };
  onProgress?: (done: number, total: number) => void;
  /** 바뀐 것이 있어 실제로 쓰기 시작하기 바로 전(선점 전)에 한 번 부른다. 던지면 쓰지 않는다 (목록 쓰기 모드 기록, data/noticeLists.ts) */
  beforeWrite?: () => Promise<void>;
  /** 테스트에서 토큰·시각을 정할 때만 넘긴다 */
  newLockId?: () => string;
  now?: () => number;
}

const RECIPIENT_SELECT = "Id,EmployeeId,SendStatus,Title,RecipientEmail,ExplanationUrl,ResultPdfUrl,MonitoUrl,PersonalBodyHtml,Value1,Value2,Value3,Value4,Value5";
const toExisting = (r: Row): ExistingRecipient => ({ id: Number(r.Id), employeeId: String(r.EmployeeId ?? ""), sendStatus: String(r.SendStatus ?? ""), etag: etagOf(r), fields: r });

export async function writeNotice(http: NoticeHttp, input: NoticeWriteInput): Promise<NoticeWriteResult> {
  const { noticeCode, noticeFields, planFor, onProgress } = input;
  const query = async (title: string, select: string, filter: string): Promise<Row[]> => {
    const page = await http({ method: "GET", uri: `${items(title)}?$select=${select}&$top=5000&$filter=${encodeURIComponent(filter)}`, headers: H_READ });
    return (page.value ?? []) as Row[];
  };
  const create = (title: string, fields: Row) => http({ method: "POST", uri: items(title), headers: H_WRITE, body: JSON.stringify(fields) });
  const update = (title: string, id: number, fields: Row, etag?: string) =>
    http({ method: "POST", uri: `${items(title)}(${id})`, headers: { ...H_WRITE, "IF-MATCH": etag ?? "*", "X-HTTP-Method": "MERGE" }, body: JSON.stringify(fields) });
  // 비교할 열은 쓰는 열 그대로 읽는다
  const findNotice = () => query(NOTICE_TITLE, `Id,NoticeStatus,RunRequest,Modified,AppLockId,${Object.keys(noticeFields).join(",")}`, `NoticeCode eq ${literal(noticeCode)}`);
  const statusOf = (r: Row | undefined) => String((r?.NoticeStatus as string | undefined) ?? "");
  const refuseIfBlocked = (r: Row | undefined) => {
    if (!r) return;
    const why = writeBlockReason({ status: statusOf(r), runRequest: String(r.RunRequest ?? ""), modified: String(r.Modified ?? "") }, (input.now ?? Date.now)());
    if (why) throw new Error(why);
  };
  const readRecipients = async () => (await query(RECIPIENT_TITLE, RECIPIENT_SELECT, `NoticeCode eq ${literal(noticeCode)}`)).map(toExisting);

  // 1. 읽기만 하고 판단한다
  let found = await findNotice();
  if (found.length > 1) throw new Error(`결과안내에 ${noticeCode}가 ${found.length}건 있습니다`);
  refuseIfBlocked(found[0]);
  let plan = planFor(await readRecipients());
  const result: NoticeWriteResult = { noticeCode, notice: "updated", created: 0, updated: 0, skipped: 0, excluded: 0, notWritten: plan.notWritten, conflicts: 0 };
  // 오래 남은 선점을 넘겨받는 경우는 바뀐 것이 없어도 선점했다가 풀어 앱쓰기중을 남기지 않는다
  const unchanged = (r: Row) => statusOf(r) !== APP_LOCK_STATE && !needsRevalidation(plan.actions, noticeChanged(r, noticeFields));
  const keepAsIs = () => { result.notice = "unchanged"; result.skipped = plan.actions.length; return result; };
  if (found[0] && unchanged(found[0])) return keepAsIs();
  await input.beforeWrite?.();

  // 선점 토큰. 결과안내 AppLockId가 이 값일 때만 내 선점이다
  const lockId = (input.newLockId ?? (() => crypto.randomUUID()))();
  const lock: Row = { NoticeStatus: APP_LOCK_STATE, AppLockId: lockId };
  let noticeId = Number(found[0]?.Id ?? 0);
  const readNotice = async () => {
    const rows = await findNotice();
    const r = noticeId ? rows.find((x) => Number(x.Id) === noticeId) : rows[0];
    if (r && !noticeId) noticeId = Number(r.Id);
    return r;
  };
  const lockOf = (r: Row | undefined) => (r ? lockStateOf({ status: statusOf(r), lockId: String(r.AppLockId ?? "") }, lockId) : "changed");
  // 쓰기 전마다 선점을 확인한다. 넘겨받혔으면 멈추고, 늦게 끝난 검증이 덮었으면 다시 선점한다
  const ensureLock = async () => {
    const now = await readNotice();
    const state = lockOf(now);
    if (state === "ours") return;
    if (state === "verified" && now) {
      // 다시 선점하다 412면 그 사이 또 바뀐 것이다. 대상자 충돌(건너뜀)로 세지 않고 멈춘다
      try { await update(NOTICE_TITLE, noticeId, lock, etagOf(now)); }
      catch (e) { throw isConflictError(e) ? new Error("쓰는 도중 결과안내가 여러 번 바뀌어 멈췄습니다. 상태를 확인하세요") : e; }
      // 다시 선점한 뒤에도 읽어 본다. 그 사이 중단 등으로 바뀌었으면 쓰지 않는다
      const again = await readNotice();
      if (lockOf(again) !== "ours") throw new Error(`다시 선점한 직후 결과안내 상태가 「${statusOf(again)}」로 바뀌어 멈췄습니다. 상태를 확인하세요`);
      result.warning = "쓰는 도중 검증이 끝났습니다. 그 검증은 이번 변경을 다 보지 못했을 수 있어 다시 검증해야 합니다";
      return;
    }
    throw new Error(state === "taken"
      ? `다른 곳에서 선점을 넘겨받아 멈췄습니다 (새로 ${result.created} · 고침 ${result.updated} · 제외 ${result.excluded}까지 씀). 그쪽 쓰기가 끝난 뒤 다시 쓰세요`
      : `쓰는 도중 결과안내 상태가 「${statusOf(now)}」로 바뀌어 멈췄습니다. 상태를 확인하세요`);
  };

  // 대상자는 읽은 ETag로만 고친다. 412면 흐름이 먼저 잡은 행이라 건너뛴다
  const run = async (a: RecipientAction): Promise<void> => {
    try {
      if (a.kind !== "skip") await ensureLock();
      if (a.kind === "update") { await update(RECIPIENT_TITLE, a.id, a.fields, a.etag); result.updated++; }
      else if (a.kind === "exclude") { await update(RECIPIENT_TITLE, a.id, { SendStatus: "제외" }, a.etag); result.excluded++; }
      else if (a.kind === "skip") result.skipped++;
      else {
        try { await create(RECIPIENT_TITLE, a.fields); result.created++; }
        catch (e) {
          if (!isDuplicateError(e)) throw e;
          // 다른 실행이 먼저 만든 행: 다시 읽어 같은 규칙으로 한 번만 판단한다 (발송완료·발송중이면 건너뜀)
          const again = (await query(RECIPIENT_TITLE, RECIPIENT_SELECT, `RecipientKey eq ${literal(recipientKey(noticeCode, a.employeeId))}`)).map(toExisting);
          if (again.length !== 1) throw e;
          const n = plan.next.find((x) => x.employeeId === a.employeeId);
          const [retry] = planRecipients(noticeCode, again, n ? [n] : []);
          if (!retry || retry.kind === "create") throw e;
          await run(retry);
        }
      }
    } catch (e) {
      if (!isConflictError(e)) throw e;
      result.conflicts++;
    }
  };

  // 2~3. 선점부터 대상자 쓰기까지. 여기서 무엇이 실패하든 4에서 토큰을 보고 내 선점이면 푼다
  //      (선점 쓰기가 응답 없이 반영된 경우나 선점 직후 조회가 실패한 경우도 포함)
  let failure: unknown = null;
  try {
    // 2. 선점: 결과안내를 앱쓰기중 + 내 토큰으로. 기존 행은 읽은 ETag로 바꿔 그 사이 흐름·다른 쓰기가 바꿨으면 412로 멈춘다
    if (!found[0]) {
      try {
        const made = await create(NOTICE_TITLE, { ...noticeFields, ...lock });
        noticeId = Number(made.Id ?? made.ID ?? 0);
        result.notice = "created";
      } catch (e) {
        if (!isDuplicateError(e)) throw e;
        found = await findNotice();
        if (!found[0]) throw e;
        refuseIfBlocked(found[0]);
        noticeId = Number(found[0].Id);
        if (unchanged(found[0])) return keepAsIs();
      }
    }
    if (result.notice !== "created") {
      try { await update(NOTICE_TITLE, noticeId, { ...noticeFields, ...lock }, etagOf(found[0])); }
      catch (e) {
        if (isConflictError(e)) throw new Error("결과안내가 읽은 뒤 바뀌었습니다 (흐름이나 다른 쓰기가 실행 중일 수 있음). 잠시 뒤 다시 쓰세요");
        throw e;
      }
    }
    await ensureLock();

    // 3. 선점한 뒤 대상자를 다시 읽고 다시 계획한다 (읽은 뒤 선점 전까지 다른 쓰기가 끝났을 수 있다)
    plan = planFor(await readRecipients());
    result.notWritten = plan.notWritten;
    for (const [i, a] of plan.actions.entries()) {
      await run(a);
      onProgress?.(i + 1, plan.actions.length);
    }
  } catch (e) {
    failure = e;
  }

  // 4. 토큰이 내 것일 때만 작성중으로 풀고 토큰을 지운다. 넘겨받혔으면 건드리지 않는다
  //    읽은 ETag로 쓰므로 읽은 뒤 다른 쪽이 바꿨으면 412로 멈춘다
  try {
    const after = await readNotice();
    const state = lockOf(after);
    const release = async () => { await update(NOTICE_TITLE, noticeId, { NoticeStatus: "작성중", AppLockId: null }, etagOf(after)); };
    if (after && state === "ours") {
      try { await release(); }
      catch (e) { if (!isConflictError(e)) throw e; result.warning = "쓰기를 마칠 때 결과안내 상태가 바뀌어 작성중으로 되돌리지 못했습니다. 상태를 확인하세요"; }
    } else if (after && state === "verified") {
      // 마지막 확인과 해제 사이에 검증이 끝났다
      try { await release(); }
      catch (e) { if (!isConflictError(e)) throw e; }
      result.warning = "쓰는 도중 검증이 끝났습니다. 그 검증은 이번 변경을 다 보지 못했을 수 있어 작성중으로 되돌렸습니다. 다시 검증하세요";
    } else if (after && state === "taken") {
      result.warning = "다른 곳에서 선점을 넘겨받아 이쪽에서는 선점을 풀지 않았습니다";
    } else if (after) {
      result.warning = `쓰는 도중 결과안내 상태가 「${statusOf(after)}」로 바뀌었습니다. 이번에 바꾼 대상자는 검증 전이라 발송에서 빠집니다`;
    }
  } catch (e) {
    if (!failure) throw e;
  }
  if (failure) throw failure;
  return result;
}
