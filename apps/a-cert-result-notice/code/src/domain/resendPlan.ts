// 재발송 준비 계획 (SharePoint 호출 없이 판단만). data/noticeResend.ts가 이 결과대로 쓴다
// 재발송 준비 = 담당자가 고른 「오류」 대상자 행(반송 포함)을 「대기」로 되돌리고 ErrorMessage를 비우는 것까지다 (지시서 약속 E). 메일은 보내지 않는다
// 원칙
//   - 바꾸는 것은 고른 오류 행의 SendStatus와 ErrorMessage뿐이다. 결과안내 상태 · CheckResult · 받는 주소 등은 건드리지 않는다
//   - 발송완료 행은 어떤 경우에도 바꾸지 않는다 (다시 보내지 않는다). 발송중 · 확인필요 · 대기 · 제외 행도 바꾸지 않는다
//   - 결과안내가 발송 단계(승인요청 · 예약됨 · 발송중)이거나 앱이 쓰는 중이거나 실행 요청이 걸려 있으면 하나도 바꾸지 않는다
//   - 같은 회차의 다른 안내 건에 「제외」가 아닌 행이 있는 사람은 건너뛴다 (되돌리면 같은 결과를 두 번 받을 수 있다)
//   - 읽은 행의 ETag가 없으면 쓰지 않는다 (읽은 뒤 흐름이 바꾼 행을 덮지 않으려면 ETag가 있어야 한다)
import { APP_LOCK_STATE, BUSY_NOTICE_STATES, SCHEDULED_NOTICE_STATE } from "./noticePlan.ts";
import type { SendProblem } from "./operationsStatus.ts";

/** 재발송 준비 대상이 될 수 있는 행인가: 반송 또는 그 밖의 오류이고 어느 안내 건의 행인지 안다. 확인필요는 나갔는지 불확실해 사람이 정한다 */
export const isResendable = (p: Pick<SendProblem, "status" | "noticeCode">): boolean => (p.status === "반송" || p.status === "오류") && !!p.noticeCode;

/** 이 안내 건에서 재발송 준비를 지금 할 수 없는 이유. 할 수 있으면 null. 결과안내 상태로만 보는 값(runRequest는 쓰기 직전에만 읽는다) */
export function resendBlockReason(n: { status: string; runRequest?: string }): string | null {
  if (n.status === APP_LOCK_STATE) return "앱이 이 안내 건의 목록을 쓰는 중(앱쓰기중)입니다. 끝난 뒤 다시 하세요. 오래 이 상태라면 쓰다 멈춘 것이니 결과안내 상태를 확인하세요";
  if (n.status === SCHEDULED_NOTICE_STATE) return "결과안내 상태가 「예약됨」이라 예약 시각에 발송이 시작됩니다. 발송이 끝난 뒤(또는 예약을 취소한 뒤) 다시 하세요";
  if (n.status === "승인요청") return "결과안내 상태가 「승인요청」이라 승인을 기다리는 중입니다. 승인 결과가 나와 발송이 끝나거나 중단된 뒤 다시 하세요";
  if (n.status === "발송중") return "결과안내 상태가 「발송중」입니다. 발송이 끝난 뒤 다시 하세요";
  if (BUSY_NOTICE_STATES.includes(n.status)) return `결과안내 상태가 「${n.status}」입니다. 흐름이 끝난 뒤 다시 하세요`;
  if (n.runRequest) return `실행 요청 「${n.runRequest}」이(가) 걸려 있어 곧 흐름이 시작합니다. 흐름이 끝난 뒤 다시 하세요`;
  return null;
}

/** 이 안내 건 대상자 목록의 한 행 (재발송 준비가 읽는 열). etag는 읽은 시점의 버전 */
export interface ResendRow { id: number; employeeId: string; sendStatus: string; etag?: string }
/** 같은 회차의 다른 안내 건에서 「제외」가 아닌 행이 발견된 사람 (noticeScope.findOverlaps의 결과) */
export interface ResendOverlap { id: string; noticeCode: string }

export type ResendAction =
  | { kind: "reset"; id: number; etag: string; employeeId: string }
  | { kind: "skip"; employeeId: string; reason: string };

const NOT_RESENDABLE: Record<string, string> = {
  발송완료: "이미 발송완료라 다시 보내지 않습니다",
  발송중: "발송 중인 행입니다. 흐름이 끝난 뒤 확인하세요",
  확인필요: "나갔는지 불확실한 행입니다. 보낸 편지함을 확인한 뒤 SharePoint에서 직접 정하세요",
  대기: "이미 「대기」입니다",
  제외: "「제외」한 행입니다",
};
const notResendable = (status: string) => (Object.hasOwn(NOT_RESENDABLE, status) ? NOT_RESENDABLE[status] : `상태 「${status || "(빈 값)"}」는 재발송 준비 대상이 아닙니다`);

/** 고른 사람마다 「되돌린다(reset)」 또는 「건너뛴다(skip)」를 정한다. 고른 순서를 지키고, 같은 사람을 두 번 골라도 한 번만 본다 */
export function planResend(input: { rows: readonly ResendRow[]; chosen: readonly string[]; overlaps: readonly ResendOverlap[]; labelOf?: (code: string) => string }): ResendAction[] {
  const labelOf = input.labelOf ?? ((code: string) => code);
  const rowsOf = new Map<string, ResendRow[]>();
  for (const r of input.rows) rowsOf.set(r.employeeId, [...(rowsOf.get(r.employeeId) ?? []), r]);
  const elsewhere = new Map<string, string[]>();
  for (const o of input.overlaps) elsewhere.set(o.id, [...(elsewhere.get(o.id) ?? []), o.noticeCode]);

  const actions: ResendAction[] = [];
  for (const id of new Set(input.chosen)) {
    const skip = (reason: string) => { actions.push({ kind: "skip", employeeId: id, reason }); };
    const rows = rowsOf.get(id) ?? [];
    if (!rows.length) { skip("이 안내 건의 대상자 목록에 행이 없습니다"); continue; }
    if (rows.length > 1) { skip("같은 사람의 행이 여러 개라 어느 행을 되돌릴지 알 수 없습니다. SharePoint에서 확인하세요"); continue; }
    const row = rows[0];
    if (row.sendStatus !== "오류") { skip(notResendable(row.sendStatus)); continue; }
    const codes = [...new Set(elsewhere.get(id) ?? [])];
    if (codes.length) {
      skip(`같은 회차의 다른 안내 건(${codes.map(labelOf).join(" · ")})에도 행이 있어 되돌리면 같은 결과를 두 번 받을 수 있습니다. 한쪽 행을 SharePoint에서 「제외」로 바꾼 뒤 다시 하세요`);
      continue;
    }
    if (!row.etag) { skip("행의 버전 정보(ETag)를 읽지 못해 안전하게 쓸 수 없습니다"); continue; }
    actions.push({ kind: "reset", id: row.id, etag: row.etag, employeeId: id });
  }
  return actions;
}

/** 재발송 준비를 마친 뒤 담당자가 밟는 순서. 화면이 이 목록을 그대로 보인다. docs/Wave2_F_보고.md §8(F7)의 재발송 절차에 맞춘 것이므로 그 절차가 바뀌면 여기와 tests/resendPlan.test.ts만 고친다 */
export const RESEND_NEXT_STEPS: readonly string[] = [
  "반송이면 원인(받는 주소 오타 · 퇴사 · 사서함 용량 등)을 먼저 풉니다. 받는 주소는 SharePoint 대상자 목록의 RecipientEmail에서 고칩니다. 그 뒤 앱에서 「안내 목록 쓰기」를 다시 하면 주소가 응시자 데이터의 값으로 되돌아가니, 응시자 데이터의 주소도 같이 고쳐 두세요.",
  "이 화면에서 고른 사람을 「재발송 준비」합니다. 발송 상태가 「대기」로 바뀌고 오류 사유가 지워질 뿐 메일은 나가지 않습니다.",
  "결과안내를 데이터 검증(FL-M01)부터 다시 돌립니다. 안내 건이 「발송종료」나 「중단」이어도 여기서 시작하니 안내 건의 상태를 되돌릴 필요는 없습니다. 그다음 테스트 발송·승인(FL-M02) → 발송(FL-M03)입니다. 승인 요청의 「대상 N명」이 이번에 다시 보낼 사람 수와 같은지 확인하세요. FL-M03은 「대기」인 사람에게만 보내고, 검증 결과가 OK가 아닌 행은 보내지 않습니다. 승인한 뒤에 대상자 행이 하나라도 바뀌면(새 반송 기록 포함) 그 승인은 무효이고 발송되지 않으니, 그때는 FL-M01부터 다시 돌립니다.",
  "「발송완료」인 사람에게는 다시 보내지 않습니다. 다만 검증은 「발송완료」·「제외」인 사람의 행도 다시 보므로, 그 행에 오류가 있으면 안내 건이 「검증완료」가 되지 않습니다. 그 행의 값부터 고치세요.",
];
