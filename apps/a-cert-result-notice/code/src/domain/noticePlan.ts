// 발송 목록 쓰기 계획 (SharePoint 호출 없이 판단만). data/noticeWriter.ts가 이 결과대로 쓴다
// 원칙
//   - 상태 열(SendStatus)은 새로 만들 때와 제외를 되돌릴 때만 넣는다. 다시 쓸 때 흐름이 기록한 상태를 덮지 않는다
//   - 결과안내가 승인요청·예약됨·발송중이거나 실행 요청이 걸려 있으면 쓰지 않는다 (흐름이 도는 중이거나 곧 돈다. 예약됨은 승인된 예약이 걸려 있어 시각이 되면 발송이 시작된다)
//   - 바꿀 것이 하나라도 있으면 결과안내를 앱쓰기중으로 선점하고 쓴 뒤 작성중으로 풀어 다시 검증하게 한다 (needsRevalidation)
//   - 발송완료·발송중 대상자는 건드리지 않는다
//   - 값이 바뀐 대상자는 CheckResult를 비워 다시 검증하게 한다
//   - 이번 입력에 없는 대기 대상자는 제외로, 입력에 다시 들어온 제외 대상자는 대기로 바꾼다
export type Row = Record<string, unknown>;

/** 승인된 예약이 걸린 상태. 시각이 되면 FL-M04가 FL-M03을 불러 발송이 시작된다. 목록의 NoticeStatus 선택지에 들어 있어야 한다 */
export const SCHEDULED_NOTICE_STATE = "예약됨";
export const BUSY_NOTICE_STATES = ["승인요청", SCHEDULED_NOTICE_STATE, "발송중"];
/** 앱이 쓰는 동안 결과안내에 두는 상태. FL-M01은 작성중·검증완료·발송종료·중단에서만, FL-M02는 검증완료에서만 시작하므로
 *  이 상태인 동안 두 흐름과 다른 앱 쓰기가 새로 시작하지 못한다. 목록의 NoticeStatus 선택지에 들어 있어야 한다 */
export const APP_LOCK_STATE = "앱쓰기중";
/** 앱이 쓰다 멈춰 남은 선점은 이 시간이 지나면 넘겨받는다 */
export const APP_LOCK_STALE_MINUTES = 30;

/** 선점할 때 결과안내 AppLockId 열에 실행마다 새로 만든 토큰을 같이 쓴다. 흐름은 이 열을 쓰지 않으므로
 *  결과안내를 다시 읽어 토큰이 내 것이면 내 선점이다
 *  - ours: 앱쓰기중이고 토큰이 내 것
 *  - taken: 토큰이 내 것이 아님. 오래된 선점으로 보고 다른 쓰기가 넘겨받았거나, 내 선점 쓰기가 반영되지 않았다
 *  - verified: 토큰은 내 것인데 선점 전에 시작한 검증(FL-M01, IF-MATCH *)이 끝나 검증완료로 덮었다
 *  - changed: 토큰은 내 것이고 그 밖의 상태 */
export type LockState = "ours" | "taken" | "verified" | "changed";
export function lockStateOf(current: { status: string; lockId: string }, myLockId: string): LockState {
  if (current.lockId !== myLockId) return "taken";
  if (current.status === APP_LOCK_STATE) return "ours";
  return current.status === "검증완료" ? "verified" : "changed";
}

/** 결과안내 상태로 보아 지금 쓰면 안 되는 이유. 쓸 수 있으면 null */
export function writeBlockReason(n: { status: string; runRequest: string; modified: string }, nowMs: number): string | null {
  if (n.status === SCHEDULED_NOTICE_STATE) return `결과안내 상태가 「${n.status}」라 쓰지 않았습니다. 예약을 취소(작성중)한 뒤 다시 쓰세요`;
  if (BUSY_NOTICE_STATES.includes(n.status)) return `결과안내 상태가 「${n.status}」라 쓰지 않았습니다. 흐름이 끝난 뒤 다시 쓰세요`;
  if (n.status === APP_LOCK_STATE) {
    const age = (nowMs - Date.parse(n.modified)) / 60000;
    if (!(age >= APP_LOCK_STALE_MINUTES)) return `다른 곳에서 목록에 쓰는 중입니다 (${Math.max(0, Math.floor(age))}분 전 시작). 끝난 뒤 다시 쓰세요`;
  }
  if (n.runRequest) return `실행 요청 「${n.runRequest}」이(가) 걸려 있어 곧 흐름이 시작합니다. 흐름이 끝난 뒤 다시 쓰세요`;
  return null;
}

export interface ExistingRecipient {
  id: number;
  employeeId: string;
  sendStatus: string;
  /** 읽은 시점의 ETag. 쓸 때 IF-MATCH에 넣어 그 사이 흐름이 바꾼 행은 덮지 않는다 */
  etag?: string;
  fields: Row;
}

export type RecipientAction =
  | { kind: "create"; employeeId: string; fields: Row }
  | { kind: "update"; id: number; etag?: string; employeeId: string; fields: Row }
  | { kind: "skip"; employeeId: string; reason: string }
  | { kind: "exclude"; id: number; etag?: string; employeeId: string };

export const recipientKey = (noticeCode: string, employeeId: string) => `${noticeCode}|${employeeId}`;

const COMPARED = ["Title", "RecipientEmail", "ExplanationUrl", "ResultPdfUrl", "MonitoUrl", "PersonalBodyHtml", "Value1", "Value2", "Value3", "Value4", "Value5"];
const LOCKED = ["발송완료", "발송중"];

export function planRecipients(noticeCode: string, existing: ExistingRecipient[], next: { employeeId: string; fields: Row }[]): RecipientAction[] {
  const byId = new Map(existing.map((e) => [e.employeeId, e]));
  const actions: RecipientAction[] = [];
  for (const n of next) {
    const e = byId.get(n.employeeId);
    if (!e) {
      actions.push({ kind: "create", employeeId: n.employeeId,
        fields: { ...n.fields, NoticeCode: noticeCode, EmployeeId: n.employeeId, RecipientKey: recipientKey(noticeCode, n.employeeId), SendStatus: "대기" } });
      continue;
    }
    if (LOCKED.includes(e.sendStatus)) {
      actions.push({ kind: "skip", employeeId: n.employeeId, reason: e.sendStatus });
      continue;
    }
    if (e.sendStatus === "제외") {
      actions.push({ kind: "update", id: e.id, etag: e.etag, employeeId: n.employeeId, fields: { ...n.fields, SendStatus: "대기", CheckResult: null } });
      continue;
    }
    const changed = COMPARED.some((k) => String(e.fields[k] ?? "") !== String(n.fields[k] ?? ""));
    if (!changed) {
      actions.push({ kind: "skip", employeeId: n.employeeId, reason: "변경 없음" });
      continue;
    }
    actions.push({ kind: "update", id: e.id, etag: e.etag, employeeId: n.employeeId, fields: { ...n.fields, CheckResult: null } });
  }
  const nextIds = new Set(next.map((n) => n.employeeId));
  for (const e of existing) {
    if (!nextIds.has(e.employeeId) && e.sendStatus === "대기") actions.push({ kind: "exclude", id: e.id, etag: e.etag, employeeId: e.employeeId });
  }
  return actions;
}

/** 결과안내 값이 바뀌었는지 (상태 열은 보지 않는다) */
export function noticeChanged(existing: Row, next: Row): boolean {
  return Object.keys(next).some((k) => String(existing[k] ?? "") !== String(next[k] ?? ""));
}

/** 쓸 것이 있으면 true. 그때는 결과안내를 작성중으로 되돌려 이전 검증으로 승인·발송하지 못하게 한다 */
export function needsRevalidation(actions: RecipientAction[], noticeFieldsChanged: boolean): boolean {
  return noticeFieldsChanged || actions.some((a) => a.kind !== "skip");
}

/** 테스트 모드 수신 주소 배정. 대상자를 모두 쓴다 (사서함이 사람보다 적으면 돌아가며 같은 사서함을 여러 명이 받는다)
 *  흐름(FL-M01)의 중복 확인은 EmployeeId 기준이라 같은 주소를 여러 행이 써도 된다. 앱의 계획(planRecipients)도 EmployeeId 기준이다
 *  - 이미 행이 있는 사람은 그 행의 테스트 주소를 그대로 쓴다 (다시 써도 받는 사서함이 바뀌지 않는다)
 *  - 새 사람에게는 가장 적게 쓰인 사서함을 준다 (같으면 앞의 것). 안 쓰인 사서함부터 채운 뒤 돌아가며 준다
 *  - 사서함이 하나도 없을 때만 쓰지 않는다 (notWritten) */
export function assignTestMailboxes(existing: { employeeId: string; email: string }[], employeeIds: string[], mailboxes: string[]):
  { assigned: Map<string, string>; notWritten: string[] } {
  const norm = (s: string) => s.trim().toLowerCase();
  const count = new Map(mailboxes.map((m) => [norm(m), 0]));
  const own = new Map<string, string>();
  for (const e of existing) {
    const m = norm(e.email);
    if (!count.has(m)) continue;
    count.set(m, (count.get(m) ?? 0) + 1);
    if (!own.has(e.employeeId)) own.set(e.employeeId, m);
  }
  const assigned = new Map<string, string>();
  const notWritten: string[] = [];
  for (const id of employeeIds) {
    const mine = own.get(id);
    if (mine) { assigned.set(id, mine); continue; }
    let pick: string | undefined;
    for (const m of mailboxes) if (pick === undefined || (count.get(norm(m)) ?? 0) < (count.get(norm(pick)) ?? 0)) pick = m;
    if (pick === undefined) { notWritten.push(id); continue; }
    count.set(norm(pick), (count.get(norm(pick)) ?? 0) + 1);
    assigned.set(id, pick);
  }
  return { assigned, notWritten };
}

/** SharePoint 커넥터 HttpRequest 응답을 행으로 푼다. 빈 본문(204 등)은 빈 객체 */
export function unwrapResponse(value: unknown): Row {
  const parse = (v: unknown): unknown => (typeof v === "string" ? (v.trim() === "" ? {} : JSON.parse(v)) : v ?? {});
  let parsed = parse(value);
  const envelope = (parsed ?? {}) as Row;
  if (typeof envelope.statusCode === "number" && (envelope.statusCode < 200 || envelope.statusCode >= 300))
    throw new Error(`SharePoint HTTP ${envelope.statusCode}: ${JSON.stringify(envelope.body).slice(0, 300)}`);
  if ("body" in envelope) parsed = parse(envelope.body);
  const row = (parsed && typeof parsed === "object" ? parsed : {}) as Row;
  return "d" in row && row.d && typeof row.d === "object" ? (row.d as Row) : row;
}

/** 고유 열 충돌(다른 실행이 먼저 만듦). CONTOSO_Lab 실측(2026-10-27): HTTP 500, code "SPDuplicateValuesFoundException",
 *  문구 "목록의 다음 필드에 중복된 값이 있어서 …" */
export const isDuplicateError = (e: unknown) => /duplicate|unique|고유|중복/i.test(e instanceof Error ? e.message : String(e));
/** ETag 불일치(읽은 뒤 다른 실행이 바꿈). 실측: HTTP 412, 문구 "요청 ETag 값 …이(가) 개체의 ETag 값 …과(와) 일치하지 않습니다" */
export const isConflictError = (e: unknown) => /\b412\b|precondition|etag/i.test(e instanceof Error ? e.message : String(e));
