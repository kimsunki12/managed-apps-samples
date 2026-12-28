// 예약 발송 판정의 실행 가능한 명세 (SharePoint·Power Automate 호출 없이 판단만)
// 발송 흐름이 같은 규칙을 표현식으로 구현한다: FL-M02(승인 요청 때 갈래, 승인 인정), FL-M03(발송 직전 판정), FL-M04(도래한 건 찾기)
// 앱은 승인·발송 판정에는 쓰지 않는다. 담당자가 고른 예약 시각을 한국 시간 입력으로 받아 UTC로 바꾸는 변환(kstLocalToUtc·utcToKstLocal)과
// 승인자가 볼 문구를 미리 보이는 데(kstText·modeAt·approvalHeadline)만 쓴다 (domain/sendMode.ts). 흐름 표현식과 이 규칙이 어긋나지 않게 하는 기준이며
// tests/scheduledSend.test.ts가 규칙을, backend/test_notice_schedule_flows.py가 흐름 표현식을 같은 사례로 고정한다
// 시각은 UTC로 저장·비교하고, 사람에게 보이는 문구만 KST(UTC+9, 서머타임 없음)로 바꾼다
import type { Row } from "./noticePlan.ts";

/** 예약 시각이 지난 뒤에도 자동으로 발송하는 허용 지연(분). 넘기면 발송하지 않고 담당자에게 알린다.
 *  흐름에서는 FL-M03 맨 앞 Compose 「허용_지연_분」 한 곳에만 있다 (FL-M04는 지연을 판단하지 않는다) */
export const SCHEDULE_LATE_MINUTES = 60;
/** 즉시 경로(예약 시각이 없거나 이미 지남)에서 승인한 뒤 이 시간 안에만 발송을 시작한다. 옛 승인의 재사용을 막는다 */
export const IMMEDIATE_APPROVAL_WINDOW_MINUTES = 10;
/** 스냅샷 형식 표시. 구성 열이나 순서를 바꾸면 올린다 */
export const SNAPSHOT_VERSION = "v1";

const MINUTE_MS = 60000;
const KST_OFFSET_MS = 9 * 60 * MINUTE_MS;

/** UTC 시각 문자열을 ms로. 비었으면 null, 읽을 수 없으면 오류 (잘못된 값을 비었다고 보고 즉시 발송하지 않도록) */
function parseUtc(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) throw new Error(`시각을 읽을 수 없습니다: ${value}`);
  return ms;
}

/** UTC 시각을 yyyy-MM-ddTHH:mm:ssZ로 맞춘다. 비었으면 빈 문자열 */
export function normalizeUtc(value: string | null | undefined): string {
  const ms = parseUtc(value);
  return ms === null ? "" : new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** UTC 시각을 YYYY-MM-DD HH:mm KST 문구로. 흐름은 convertTimeZone(값, 'UTC', 'Korea Standard Time', 'yyyy-MM-dd HH:mm')에 ' KST'를 붙인다 */
export function kstText(utc: string | number): string {
  const ms = typeof utc === "number" ? utc : parseUtc(utc);
  if (ms === null || !Number.isFinite(ms)) throw new Error("KST로 바꿀 시각이 없습니다");
  const d = new Date(ms + KST_OFFSET_MS);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} KST`;
}

/** 한국 시간(KST) 입력 「YYYY-MM-DDTHH:mm」(HTML datetime-local 값 형식)을 UTC yyyy-MM-ddTHH:mm:ssZ로. 형식이 다르거나 없는 날짜·시각(2월 30일, 25시 등)이면 null
 *  브라우저의 시간대나 날짜 해석에 기대지 않으려고 문자열을 직접 읽는다. KST는 서머타임이 없어 9시간을 뺀다 */
export function kstLocalToUtc(kstLocal: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::00)?$/.exec(kstLocal.trim());
  if (!m) return null;
  const [year, month, day, hour, minute] = m.slice(1, 6).map(Number);
  const wallClock = Date.UTC(year, month - 1, day, hour, minute);
  const back = new Date(wallClock);
  // Date는 없는 날짜·시각을 다음 날로 넘겨 받아 주므로, 다시 풀어 입력과 같은지 본다
  if (back.getUTCFullYear() !== year || back.getUTCMonth() !== month - 1 || back.getUTCDate() !== day || back.getUTCHours() !== hour || back.getUTCMinutes() !== minute) return null;
  return new Date(wallClock - KST_OFFSET_MS).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** UTC 시각을 한국 시간 입력칸에 채울 「YYYY-MM-DDTHH:mm」으로 (초는 버린다). 비었거나 읽을 수 없으면 빈 문자열 */
export function utcToKstLocal(utc: string | null | undefined): string {
  let ms: number | null;
  try { ms = parseUtc(utc); } catch { return ""; }
  return ms === null ? "" : kstText(ms).slice(0, 16).replace(" ", "T");
}

/** 승인을 요청하는 시점에 정하는 갈래. 예약 시각이 비었거나 이미 지났으면 즉시, 미래면 예약 */
export type SendMode = "immediate" | "scheduled";
export function modeAt(scheduledAt: string | null | undefined, nowMs: number): SendMode {
  const t = parseUtc(scheduledAt);
  return t !== null && t > nowMs ? "scheduled" : "immediate";
}

/** 승인 요청 문구(Details)의 첫 줄과 마지막 줄 */
export function approvalHeadline(mode: SendMode, scheduledAt: string | null | undefined, recipientCount: number): string {
  const when = mode === "scheduled" ? kstText(scheduledAt ?? "") : "승인 직후";
  return `발송 시작 예정 ${when} · 대상 ${recipientCount}명`;
}
export const approvalFooter = (mode: SendMode) =>
  mode === "scheduled" ? "승인하면 위 일정에 개별 발송이 시작됩니다." : "승인하면 바로 개별 발송이 시작됩니다.";

/** FL-M02가 승인 응답을 받았을 때 인정할지. 상태가 아직 승인요청이고, 승인을 요청한 때와 응답을 받은 때의 스냅샷이 같아야 한다
 *  revert는 승인요청 상태에서 내용이 바뀐 경우만 true(상태를 작성중으로 되돌림). 그 사이 상태가 바뀌었으면
 *  (긴급 중단·취소 등) 그 상태를 덮어쓰지 않고 알리기만 한다 */
export function judgeApproval(i: { statusNow: string; snapshotAtRequest: string; snapshotAtApproval: string }): { accepted: boolean; reason: string; revert: boolean } {
  if (i.statusNow !== "승인요청") return { accepted: false, reason: `승인 응답이 왔을 때 결과안내 상태가 「${i.statusNow}」라 승인을 인정하지 않았습니다`, revert: false };
  if (i.snapshotAtRequest !== i.snapshotAtApproval) return { accepted: false, reason: "승인을 요청한 뒤 본문·대상자·예약 시각이 바뀌어 승인을 인정하지 않았습니다. 검증부터 다시 하세요", revert: true };
  return { accepted: true, reason: "", revert: false };
}

/** 승인이 인정된 뒤 갈래: 즉시는 상태를 승인요청으로 둔 채 FL-M03을 바로 부르고, 예약은 상태를 예약됨으로 쓰고 FL-M03을 부르지 않는다 */
export function afterApproval(mode: SendMode): { status: "승인요청" | "예약됨"; startNow: boolean } {
  return mode === "scheduled" ? { status: "예약됨", startNow: false } : { status: "승인요청", startNow: true };
}

/** FL-M04가 FL-M03에 넘길 행인지. 예약 시각이 비었거나 현재 시각 이하 */
export function isDue(scheduledAt: string | null | undefined, nowMs: number): boolean {
  const t = parseUtc(scheduledAt);
  return t === null || t <= nowMs;
}

/** 예약 시각을 넘긴 시간(분, 내림). 도래 전이거나 시각이 없으면 0 */
export function lateMinutesOf(scheduledAt: string | null | undefined, nowMs: number): number {
  const t = parseUtc(scheduledAt);
  return t === null ? 0 : Math.max(0, Math.floor((nowMs - t) / MINUTE_MS));
}

/** 스냅샷에 넣는 결과안내 열. 응시자가 받는 메일에 영향을 주는 열만이다. FL-M02·FL-M03이 실제로 읽어 쓰는 열이며
 *  제외: Title·ApproverEmails·TestRecipient(담당자 알림용), 상태·승인·잠금·RunRequest 열 */
export const SNAPSHOT_NOTICE_FIELDS = [
  "NoticeCode", "SenderMailbox", "MailSubject", "BodyHtml",
  "Label1", "Label2", "Label3", "Label4", "Label5",
  "Format1", "Format2", "Format3", "Format4", "Format5",
] as const;

/** 대상자 지문: 같은 NoticeCode 대상자 행 전체의 개수와 가장 늦은 Modified(UTC). 행이 없으면 0과 빈 문자열.
 *  내용을 비교하지 않으므로 저장만 해도 바뀐 것으로 본다 (보수적). 흐름은 Modified 내림차순 조회의 첫 행을 쓴다 */
export function recipientFingerprint(rows: { Modified?: string | null }[]): { count: number; latest: string } {
  const times = rows.map((r) => parseUtc(r.Modified)).filter((t): t is number => t !== null);
  return { count: rows.length, latest: times.length ? new Date(Math.max(...times)).toISOString().replace(/\.\d{3}Z$/, "Z") : "" };
}

/** 승인 시점에 보인 내용을 문자열로 남긴 스냅샷 (해시 함수가 없어 문자열 그대로 비교한다)
 *  v1 형식: 키 순서가 고정된 한 줄 JSON 텍스트
 *    v, NoticeCode, SenderMailbox, MailSubject, BodyHtml, Label1~5, Format1~5, ScheduledAt, RecipientCount, RecipientLatest
 *  값은 모두 문자열이고 빈 값은 빈 문자열이다. ScheduledAt은 UTC yyyy-MM-ddTHH:mm:ssZ, RecipientCount는 대상자 행 수, RecipientLatest는 가장 늦은 Modified
 *  JSON으로 이어 붙이므로 값 안의 줄바꿈이 이스케이프되어 한 줄이고 필드가 서로 섞이지 않는다. 흐름은 같은 순서의 Compose 개체를 string()으로 바꾼다 */
export function buildSnapshot(notice: Row, recipients: { Modified?: string | null }[]): string {
  const text = (v: unknown) => (v === null || v === undefined ? "" : String(v));
  const fingerprint = recipientFingerprint(recipients);
  const body: Record<string, string> = { v: SNAPSHOT_VERSION };
  for (const key of SNAPSHOT_NOTICE_FIELDS) body[key] = text(notice[key]);
  body.ScheduledAt = normalizeUtc(text(notice.ScheduledAt));
  body.RecipientCount = String(fingerprint.count);
  body.RecipientLatest = fingerprint.latest;
  return JSON.stringify(body);
}

/** 발송 직전 판정 결과
 *  send: 발송을 시작한다 / wait: 예약 시각 전이라 조용히 끝낸다 / blocked: 조건이 안 맞아 발송하지 않고 끝낸다
 *  late: 허용 지연을 넘겼다 / changed: 승인 뒤 내용이 바뀌었다
 *  revert가 true(late·changed)면 상태를 작성중으로 되돌리고(승인 기록·스냅샷 비움, 예약 시각은 남김) 담당자에게 사유를 알린다 */
export type SendVerdict = "send" | "wait" | "blocked" | "late" | "changed";
export interface SendCheck { verdict: SendVerdict; reason: string; revert: boolean }
export interface SendCheckInput {
  /** 결과안내 NoticeStatus */
  status: string;
  approvedBy: string;
  approvedAt: string | null;
  scheduledAt: string | null;
  /** 승인 때 저장한 스냅샷 */
  approvedSnapshot: string;
  /** 발송 직전에 다시 계산한 스냅샷 */
  currentSnapshot: string;
  testRecipient: string;
  nowMs: number;
}

/** FL-M03이 발송시작_선점 앞에서 하는 단일 판정. 통과 조건:
 *  (승인요청이고 승인 기록이 있고 승인한 지 10분 이내) 또는 (예약됨이고 승인 기록이 있고 예약 시각이 도래했고 지연이 허용 지연 이내),
 *  그리고 스냅샷이 같고, 담당자 알림 주소(TestRecipient)가 있다
 *  예약됨인데 예약 시각이 비어 있으면 도래한 것으로 보고 지연은 0이다 (승인 때의 스냅샷과 달라져 내용 변경으로 막힌다) */
export function checkBeforeSend(i: SendCheckInput): SendCheck {
  const stop = (verdict: SendVerdict, reason: string, revert = false): SendCheck => ({ verdict, reason, revert });
  const immediate = i.status === "승인요청";
  if (!immediate && i.status !== "예약됨") return stop("blocked", `결과안내 상태가 「${i.status}」라 발송하지 않습니다`);
  const approvedAt = parseUtc(i.approvedAt);
  if (!i.approvedBy || approvedAt === null) return stop("blocked", "승인 기록이 없어 발송하지 않습니다");
  const scheduledAt = parseUtc(i.scheduledAt);
  if (immediate) {
    if (!(i.nowMs - approvedAt < IMMEDIATE_APPROVAL_WINDOW_MINUTES * MINUTE_MS)) return stop("blocked", `승인한 지 ${IMMEDIATE_APPROVAL_WINDOW_MINUTES}분이 지나 발송하지 않습니다`);
  } else if (scheduledAt !== null && scheduledAt > i.nowMs) {
    return stop("wait", "예약 시각이 아직 되지 않았습니다");
  }
  if (!i.testRecipient.trim()) return stop("blocked", "담당자 알림 주소(TestRecipient)가 비어 있어 발송하지 않습니다");
  if (!immediate && scheduledAt !== null && i.nowMs - scheduledAt > SCHEDULE_LATE_MINUTES * MINUTE_MS)
    return stop("late", `예약 시각을 ${lateMinutesOf(i.scheduledAt, i.nowMs)}분 넘겨 자동 발송하지 않았습니다. 확인 후 검증부터 다시 하세요`, true);
  if (!i.approvedSnapshot || i.approvedSnapshot !== i.currentSnapshot)
    return stop("changed", "승인 뒤 본문·대상자·예약 시각이 바뀌어 발송하지 않았습니다. 검증부터 다시 하세요", true);
  return stop("send", "발송을 시작합니다");
}
