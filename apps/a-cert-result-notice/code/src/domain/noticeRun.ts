// 앱에서 한 번에 진행하는 발송 준비의 판단 (SharePoint 호출 없이). data/noticeRun.ts가 이 규칙대로 쓰고 기다린다
// 순서: 목록 쓰기(noticeWriter) → 실행 요청 「검증 요청」(FL-M01) → 검증완료 확인 → 실행 요청 「테스트승인 요청」(FL-M02) → 승인 대기
// 앱이 쓰는 실행 요청은 이 두 값뿐이다. 승인 스냅샷 · 승인한 사람 · 승인 시각은 쓰지 않는다 (승인은 사람이 Approvals에서 한다)
export const RUN_VALIDATE = "검증 요청";
export const RUN_TEST_APPROVE = "테스트승인 요청";
export const APP_RUN_REQUESTS: readonly string[] = [RUN_VALIDATE, RUN_TEST_APPROVE];

export type RunStep =
  | "writing"            // 목록 쓰기
  | "requesting-check"   // 「검증 요청」 쓰는 중
  | "waiting-claim"      // 흐름이 요청을 가져가기를 기다림 (흐름은 1분마다 확인)
  | "checking"           // 흐름이 검증하는 중
  | "requesting-approval" // 「테스트승인 요청」 쓰는 중
  | "waiting-approval"   // 흐름이 승인 요청을 만들기를 기다림
  | "approval-pending";  // 승인 요청이 만들어졌다. 사람이 승인한다

export const RUN_STEP_TEXT: Record<RunStep, string> = {
  "writing": "① 목록에 쓰는 중",
  "requesting-check": "② 검증 요청을 쓰는 중",
  "waiting-claim": "② 검증 요청을 흐름이 가져가기를 기다리는 중 (흐름은 1분마다 확인합니다)",
  "checking": "③ 흐름이 검증하는 중 (작성중 → 검증완료)",
  "requesting-approval": "④ 테스트승인 요청을 쓰는 중",
  "waiting-approval": "④ 흐름이 테스트 메일과 승인 요청을 만들기를 기다리는 중",
  "approval-pending": "⑤ 승인 요청까지 끝났습니다. 승인자가 승인하면 발송이 시작됩니다",
};

/** 이 안내 건에서 「한 번에 진행」을 시작할 수 없는 이유. 시작할 수 있으면 null
 *  행이 아직 없으면(처음 쓰기) 시작할 수 있다. 실행 요청이 이미 걸려 있으면 두 번째 요청을 쓰지 않는다 (검증 요청을 겹쳐 쓰면 FL-M01이 막힌다) */
export function runStartBlockReason(row: { found: boolean; status: string; runRequest: string }): string | null {
  if (!row.found) return null;
  if (row.runRequest) return `실행 요청 「${row.runRequest}」이(가) 이미 걸려 있습니다. 흐름이 가져가 끝낸 뒤 다시 하세요 (겹쳐 쓰지 않습니다)`;
  switch (row.status) {
    case "": case "작성중": case "검증완료": return null;
    case "앱쓰기중": return "다른 곳에서 목록에 쓰는 중입니다. 끝난 뒤 다시 하세요";
    case "승인요청": return "승인을 기다리는 중입니다. 승인자가 승인하거나 거절한 뒤에 다시 하세요";
    case "예약됨": return "예약이 걸려 있습니다. 예약을 취소(작성중)한 뒤 다시 하세요";
    case "발송중": return "발송 중입니다. 끝난 뒤에 다시 하세요";
    default: return `결과안내 상태가 「${row.status}」라 한 번에 진행하지 않습니다. 목록에만 쓰거나 상태를 확인하세요`;
  }
}

/** 「한 번에 진행할 수 없습니다」 안내를 화면에 보일지. 이 화면이 직접 쓰는 중(busy)이거나 이 안내 건이 이미 진행 중(running)이면 걸려 있는 실행 요청은 앱이 방금 쓴 것이라
 *  차단 이유가 아니므로 숨긴다 (진행 상태 줄이 대신 보인다) */
export function showRunBlock(runBlock: string | null, busy: boolean, running: boolean): boolean {
  return !!runBlock && !busy && !running;
}

export type RunOutcome =
  | { kind: "approval-pending" }
  | { kind: "stopped"; step: RunStep }
  | { kind: "blocked"; reason: string }
  | { kind: "not-claimed"; step: "waiting-claim" | "waiting-approval" }
  | { kind: "check-timeout"; problems: number }
  | { kind: "approval-timeout" };

/** 끝난 결과를 담당자에게 보이는 한 줄. 어느 쪽이든 어디까지 되었는지와 다음에 할 일을 적는다 */
export function runOutcomeText(o: RunOutcome): string {
  switch (o.kind) {
    case "approval-pending": return RUN_STEP_TEXT["approval-pending"];
    case "stopped": return `중지했습니다 (${RUN_STEP_TEXT[o.step]}에서). 이미 건 요청은 흐름이 계속 처리합니다. 상태를 다시 읽어 확인하세요`;
    case "blocked": return o.reason;
    case "not-claimed": return o.step === "waiting-claim"
      ? "검증 요청을 흐름이 가져가지 않았습니다 (5분 넘게 요청이 남아 있음). 흐름이 꺼져 있거나 늦을 수 있어 앱은 더 기다리지 않습니다. 흐름 실행 기록을 확인하세요"
      : "테스트승인 요청을 흐름이 가져가지 않았습니다 (5분 넘게 요청이 남아 있음). 흐름 실행 기록을 확인하세요";
    case "check-timeout": return o.problems > 0
      ? `검증이 끝나지 않았거나 문제가 있어 멈췄습니다. 대상자 ${o.problems}명에 검증 문제가 적혀 있습니다 (담당자 알림 메일의 검증 요약 확인). 고친 뒤 다시 하세요`
      : "검증이 제한 시간 안에 끝나지 않아 멈췄습니다. 흐름이 아직 돌고 있을 수 있으니 검증이 끝난 뒤 상태를 다시 읽고 하세요 (겹쳐 누르지 마세요). 문제가 있으면 담당자 알림 메일의 검증 요약을 확인하세요";
    case "approval-timeout": return "테스트승인 요청 뒤 승인 요청이 제한 시간 안에 만들어지지 않았습니다. 승인자 · 테스트 수신자 설정과 흐름 실행 기록을 확인하세요";
  }
}
