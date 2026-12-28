// 담당자가 고르는 발송 방식 (바로 발송 / 예약 발송). 판단만 한다 (SharePoint 호출·화면 없음)
// 결과안내 ScheduledAt 열에 무엇을 쓸지, 쓸지 말지를 여기서 정한다. 쓰는 일은 data/noticeLists.ts, 화면은 components/NoticeListPanel.tsx
//   바로 발송 = ScheduledAt을 비운다. 흐름은 비었거나 이미 지난 시각을 「승인 직후 발송」으로 본다 (scheduledSend.modeAt)
//   예약 발송 = 한국 시간(KST)으로 입력받아 UTC로 바꿔 ScheduledAt에 쓴다. 지금보다 뒤의 시각만 받는다
// 원칙
//   - 고르기 전에는 쓰지 않는다. 열이 비어 있다는 것만으로 「바로 발송을 골랐다」로 보지 않는다 (조용한 기본값 없음)
//   - 목록에 담당자가 직접 적어 둔 값을 모르고 덮지 않는다. 화면에 보이던 값(seen)과 지금 값이 다르면 쓰지 않고, 값이 바뀔 때만 쓴다
//   - 승인요청·예약됨·발송중이면 앱은 아무것도 쓰지 않는다 (noticePlan.writeBlockReason). 승인 뒤에 바꾸려면 예약 취소 → 다시 쓰기 → 검증 → 승인 요청이다
//   - 승인 스냅샷·승인 열(ApprovedSnapshot·ApprovedBy·ApprovedAt)과 RunRequest는 여전히 흐름만 쓴다
import { BUSY_NOTICE_STATES, writeBlockReason } from "./noticePlan.ts";
import { kstLocalToUtc, kstText, normalizeUtc, utcToKstLocal, type SendMode } from "./scheduledSend.ts";

export type SendChoice = { mode: "immediate" } | { mode: "scheduled"; kstLocal: string };

export interface SendPlan {
  mode: SendMode;
  /** 바로 발송이면 빈 문자열, 예약이면 UTC yyyy-MM-ddTHH:mm:ssZ */
  scheduledAt: string;
}
export type SendResolution = { ok: true; plan: SendPlan } | { ok: false; reason: string };

/** 쓰기 함수에 넘기는 담당자의 선택. choice가 없으면 쓰지 않는다. seenScheduledAt은 고를 때 화면에 보이던 목록의 예약 시각(UTC, 비었으면 빈 문자열) */
export interface SendSelection {
  choice: SendChoice | null;
  seenScheduledAt: string;
}

export const SEND_CHOICE_MISSING = "발송 방식을 고르지 않았습니다. 「바로 발송」이나 「예약 발송」을 고르세요 (예약 시각이 비어 있어도 바로 발송으로 보지 않습니다)";
export const NO_COLUMN_REASON = "결과안내 목록에 예약 시각(ScheduledAt) 열이 아직 없어 예약 발송을 쓸 수 없습니다. 예약 발송의 라이브 반영(열·선택지 추가, 수정한 흐름 가져오기)이 끝난 뒤에 고르세요. 지금은 「바로 발송」만 쓸 수 있습니다";

/** 담당자가 고른 방식을 목록에 쓸 값으로 바꾼다. 고르지 않았거나 예약 시각이 없거나 읽을 수 없거나 지금보다 앞이면 쓸 수 없다
 *  existingUtc: 목록에 지금 적힌 값. 입력한 시각이 이 값과 분까지 같으면 이 값을 그대로 쓴다 (초 단위까지 맞춰 불필요하게 다시 쓰지 않는다) */
export function resolveSendChoice(choice: SendChoice | null | undefined, nowMs: number, existingUtc?: string | null): SendResolution {
  if (!choice) return { ok: false, reason: SEND_CHOICE_MISSING };
  if (choice.mode === "immediate") return { ok: true, plan: { mode: "immediate", scheduledAt: "" } };
  if (choice.mode !== "scheduled") return { ok: false, reason: SEND_CHOICE_MISSING };
  const typed = (choice.kstLocal ?? "").trim();
  if (!typed) return { ok: false, reason: "예약 시각을 입력하세요 (한국 시간)" };
  const utc = kstLocalToUtc(typed);
  if (!utc) return { ok: false, reason: `예약 시각을 읽을 수 없습니다: ${typed} (한국 시간, 날짜와 시각 YYYY-MM-DD HH:mm)` };
  const existing = instantOf(existingUtc);
  const scheduledAt = existing && utcToKstLocal(existing) === utcToKstLocal(utc) ? existing : utc;
  if (!(Date.parse(scheduledAt) > nowMs)) return { ok: false, reason: `예약 시각이 지금보다 앞입니다 (${kstText(scheduledAt)}). 지금 이후의 시각을 고르세요` };
  return { ok: true, plan: { mode: "scheduled", scheduledAt } };
}

/** 쓰기 직전에 읽은 결과안내의 예약 시각 */
export interface ScheduleRow {
  /** 결과안내 목록에 ScheduledAt 열이 있는가. 예약 발송의 라이브 반영(열 추가) 전이면 false */
  column: boolean;
  /** 지금 목록에 적힌 예약 시각(UTC). 비었거나 행·열이 없으면 빈 문자열 */
  scheduledAt: string;
}
export type ScheduleDecision =
  /** 쓰지 않는다. 이미 그 값이거나, 열이 없는 목록에 바로 발송을 고른 경우 (열이 없으면 늘 바로 발송이다) */
  | { kind: "keep" }
  /** 예약 시각을 value(UTC)로 쓴다. previous는 지금 적힌 값 */
  | { kind: "set"; value: string; previous: string }
  /** 예약 시각을 비운다 (null을 쓴다). previous는 지금 적힌 값 */
  | { kind: "clear"; previous: string }
  /** 화면에 보이던 값과 지금 값이 달라 쓰지 않는다 (다른 곳에서 바뀜) */
  | { kind: "stale"; reason: string }
  /** 예약을 골랐는데 열이 없어 쓰지 않는다 */
  | { kind: "no-column"; reason: string };

/** 읽을 수 없는 값도 같은 값끼리는 같게 보이도록 정규화 (읽을 수 없는 값을 비었다고 보지 않는다) */
const UNREADABLE = "읽을 수 없음:";
function instantOf(value: string | null | undefined): string {
  try { return normalizeUtc(value); } catch { return ""; }
}
function instantKey(value: string | null | undefined): string {
  try { return normalizeUtc(value); } catch { return `${UNREADABLE}${value}`; }
}

/** 목록에 적힌 예약 시각을 사람이 읽는 말로 */
export function scheduleLabel(value: string | null | undefined): string {
  const key = instantKey(value);
  if (key === "") return "비어 있음";
  return key.startsWith(UNREADABLE) ? `읽을 수 없는 값(${value})` : kstText(key);
}

/** 고른 방식으로 목록의 예약 시각을 어떻게 할지. 앱이 ScheduledAt을 쓰는 유일한 경우는 set과 clear다 (바뀔 때만)
 *  seenScheduledAt: 담당자가 고를 때 화면에 보이던 목록의 값. 지금 값과 다르면 담당자가 모르는 사이 바뀐 것이라 덮지 않는다 */
export function decideScheduleWrite(plan: SendPlan, current: ScheduleRow, seenScheduledAt: string): ScheduleDecision {
  if (plan.mode === "scheduled" && !current.column) return { kind: "no-column", reason: NO_COLUMN_REASON };
  if (instantKey(seenScheduledAt) !== instantKey(current.scheduledAt)) {
    return { kind: "stale", reason: `목록의 예약 시각이 화면에 보이던 값과 다릅니다 (화면: ${scheduleLabel(seenScheduledAt)}, 지금: ${scheduleLabel(current.scheduledAt)}). 다른 곳에서 바뀐 것이라 아무것도 쓰지 않았습니다. 「목록에서 다시 읽기」로 확인한 뒤 다시 고르세요` };
  }
  if (!current.column) return { kind: "keep" };
  const now = instantKey(current.scheduledAt);
  if (plan.mode === "immediate") return now === "" ? { kind: "keep" } : { kind: "clear", previous: current.scheduledAt };
  return instantKey(plan.scheduledAt) === now ? { kind: "keep" } : { kind: "set", value: plan.scheduledAt, previous: current.scheduledAt };
}

/** 쓰고 난 결과. 화면 결과 문구와 운영 현황이 쓴다 */
export interface ScheduleOutcome {
  mode: SendMode;
  /** 바로 발송이면 빈 문자열 */
  scheduledAt: string;
  change: "unchanged" | "written" | "cleared";
}
export function outcomeOf(plan: SendPlan, decision: ScheduleDecision): ScheduleOutcome {
  const change = decision.kind === "set" ? "written" : decision.kind === "clear" ? "cleared" : "unchanged";
  return { mode: plan.mode, scheduledAt: plan.scheduledAt, change };
}
export function outcomeText(o: ScheduleOutcome): string {
  if (o.mode === "immediate") return `발송 방식: 바로 발송 (${o.change === "cleared" ? "예약 시각을 비움" : "예약 시각 비어 있음"})`;
  return `발송 방식: 예약 발송 ${kstText(o.scheduledAt)} (${o.change === "written" ? "예약 시각을 씀" : "예약 시각 그대로"})`;
}

/** 승인자가 승인 요청 문구 첫 줄에서 보게 될 앞부분. 뒤에 「 · 대상 N명」이 이어진다 (scheduledSend.approvalHeadline과 같은 말) */
export const approvalWhen = (plan: SendPlan): string => `발송 시작 예정 ${plan.mode === "scheduled" ? kstText(plan.scheduledAt) : "승인 직후"}`;

/** 목록의 값으로 미리 채울 선택. 값이 있으면 그 시각의 예약 발송, 비어 있으면 아직 고르지 않은 것 (비었다고 바로 발송을 고른 것이 아니다) */
export function choiceFromRow(scheduledAt: string | null | undefined): Extract<SendChoice, { mode: "scheduled" }> | null {
  const kstLocal = utcToKstLocal(scheduledAt);
  return kstLocal ? { mode: "scheduled", kstLocal } : null;
}
/** 지금을 한국 시간 입력칸 형식으로 (입력칸의 최소값 힌트) */
export const kstNowLocal = (nowMs: number): string => utcToKstLocal(new Date(nowMs).toISOString());

/** 화면이 읽어 둔 결과안내 행 */
export type NoticeRowView =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; found: boolean; status: string; scheduledAt: string; column: boolean; runRequest?: string };

export interface SendChoiceView {
  /** 이 선택으로 쓸 수 있는가 */
  canWrite: boolean;
  /** 쓰기를 막는 이유 (비어 있으면 쓸 수 있다) */
  problems: string[];
  /** 예약 발송을 고를 수 있는가 (목록에 ScheduledAt 열이 있을 때만) */
  canSchedule: boolean;
  /** 고른 방식이 쓸 수 있을 때, 승인자가 보게 될 승인 요청 문구 첫 줄의 앞부분 */
  approvalWhen: string;
  /** 고른 방식이 쓸 수 있을 때, 이번에 쓰면 목록의 예약 시각이 어떻게 되는지 */
  effect: string;
}

/** 화면이 보일 것을 한곳에서 정한다 (화면은 이 값을 그대로 그린다). 목록의 값(seen)은 읽어 둔 행의 값이다 */
export function describeSendChoice(input: { choice: SendChoice | null | undefined; row: NoticeRowView; nowMs: number }): SendChoiceView {
  const { choice, row, nowMs } = input;
  const view: SendChoiceView = { canWrite: false, problems: [], canSchedule: false, approvalWhen: "", effect: "" };
  if (row.kind === "loading") { view.problems.push("목록의 현재 값을 읽는 중입니다"); return view; }
  if (row.kind === "error") { view.problems.push(`목록의 현재 값을 읽지 못해 쓰지 않습니다: ${row.message}`); return view; }
  view.canSchedule = row.column;
  // 상태만으로 정해지는 막힘(승인요청·예약됨·발송중). 앱쓰기중·실행 요청은 쓰는 순간 writer가 확인한다
  if (BUSY_NOTICE_STATES.includes(row.status)) {
    const why = writeBlockReason({ status: row.status, runRequest: "", modified: "" }, nowMs);
    if (why) view.problems.push(why);
  }
  const resolved = resolveSendChoice(choice, nowMs, row.scheduledAt);
  if (!resolved.ok) { view.problems.push(resolved.reason); }
  else {
    const decision = decideScheduleWrite(resolved.plan, { column: row.column, scheduledAt: row.scheduledAt }, row.scheduledAt);
    if (decision.kind === "stale" || decision.kind === "no-column") view.problems.push(decision.reason);
    else {
      view.approvalWhen = approvalWhen(resolved.plan);
      view.effect = decision.kind === "set" ? `목록의 예약 시각을 바꿔 씁니다: ${scheduleLabel(decision.previous)} → ${kstText(decision.value)}`
        : decision.kind === "clear" ? `목록의 예약 시각을 비웁니다: ${scheduleLabel(decision.previous)} → 비어 있음 (바로 발송)`
        : !row.column ? "이 목록에는 예약 시각 열이 없어 예약 시각은 쓰지 않습니다 (열이 없으면 늘 바로 발송입니다)"
        : resolved.plan.mode === "scheduled" ? `목록의 예약 시각이 이미 ${kstText(resolved.plan.scheduledAt)}라서 다시 쓰지 않습니다`
        : "목록의 예약 시각이 이미 비어 있어서 다시 쓰지 않습니다 (바로 발송)";
    }
  }
  view.canWrite = view.problems.length === 0;
  // 쓸 수 없는 선택의 결과를 보여 주면 쓴 것처럼 읽힌다
  if (!view.canWrite) { view.approvalWhen = ""; view.effect = ""; }
  return view;
}
