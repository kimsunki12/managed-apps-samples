// 재발송 준비 계획 테스트 (domain/resendPlan.ts). SharePoint 호출 없이 판단만 하는 순수 함수라 입력만으로 확인한다
// 쓰기 절차(data/noticeResend.ts)는 tests/noticeResend.test.ts에서 메모리 목록으로 확인한다
import { test } from "node:test";
import assert from "node:assert/strict";
import { BUSY_NOTICE_STATES } from "../src/domain/noticePlan.ts";
import { RESEND_NEXT_STEPS, isResendable, planResend, resendBlockReason, type ResendRow } from "../src/domain/resendPlan.ts";

const row = (id: number, employeeId: string, sendStatus: string, etag = `"${id}"`): ResendRow => ({ id, employeeId, sendStatus, etag });
const reasonOf = (actions: ReturnType<typeof planResend>, employeeId: string) => {
  const a = actions.find((x) => x.employeeId === employeeId);
  assert.ok(a, employeeId);
  return a.kind === "skip" ? a.reason : null;
};

test("재발송 준비 대상: 반송과 그 밖의 오류만, 그리고 어느 안내 건의 행인지 알 때만. 확인필요는 사람이 정한다", () => {
  assert.equal(isResendable({ status: "반송", noticeCode: "CONTOSO-2026-1" }), true);
  assert.equal(isResendable({ status: "오류", noticeCode: "CONTOSO-2026-1" }), true);
  assert.equal(isResendable({ status: "확인필요", noticeCode: "CONTOSO-2026-1" }), false);
  assert.equal(isResendable({ status: "오류", noticeCode: undefined }), false);
  assert.equal(isResendable({ status: "반송", noticeCode: "" }), false);
});

test("막는 조건: 발송 단계(승인요청 · 예약됨 · 발송중)와 앱쓰기중은 막고, 흐름이 서 있는 상태는 허용한다", () => {
  for (const status of ["작성중", "검증완료", "발송종료", "중단"]) assert.equal(resendBlockReason({ status }), null, status);
  assert.match(resendBlockReason({ status: "예약됨" }) ?? "", /예약됨/);
  assert.match(resendBlockReason({ status: "승인요청" }) ?? "", /승인요청/);
  assert.match(resendBlockReason({ status: "발송중" }) ?? "", /발송중/);
  assert.match(resendBlockReason({ status: "앱쓰기중" }) ?? "", /앱쓰기중/);
  // 안내 건 쓰기와 같은 기준의 발송 단계 목록은 하나도 빠짐없이 막는다
  for (const status of BUSY_NOTICE_STATES) assert.ok(resendBlockReason({ status }), status);
});

test("막는 조건: 실행 요청(RunRequest)이 걸려 있으면 흐름이 곧 시작하므로 막는다. 빈 값은 걸린 것이 아니다", () => {
  assert.match(resendBlockReason({ status: "검증완료", runRequest: "테스트승인 요청" }) ?? "", /실행 요청 「테스트승인 요청」/);
  assert.match(resendBlockReason({ status: "작성중", runRequest: "검증 요청" }) ?? "", /실행 요청/);
  assert.equal(resendBlockReason({ status: "검증완료", runRequest: "" }), null);
  assert.equal(resendBlockReason({ status: "검증완료" }), null);
  // 상태가 이미 막고 있으면 그 이유가 먼저다
  assert.match(resendBlockReason({ status: "발송중", runRequest: "검증 요청" }) ?? "", /발송중/);
});

test("계획: 고른 오류 행만 되돌린다. 행의 id · ETag · 사람을 그대로 담고 고른 순서를 지킨다", () => {
  const rows = [row(11, "E1", "오류"), row(12, "E2", "오류"), row(13, "E3", "오류")];
  assert.deepEqual(planResend({ rows, chosen: ["E3", "E1"], overlaps: [] }), [
    { kind: "reset", id: 13, etag: '"13"', employeeId: "E3" },
    { kind: "reset", id: 11, etag: '"11"', employeeId: "E1" },
  ]);
});

test("계획: 고르지 않은 사람은 건드리지 않고, 같은 사람을 두 번 골라도 한 번만 본다", () => {
  const rows = [row(11, "E1", "오류"), row(12, "E2", "오류")];
  const actions = planResend({ rows, chosen: ["E2", "E2"], overlaps: [] });
  assert.deepEqual(actions, [{ kind: "reset", id: 12, etag: '"12"', employeeId: "E2" }]);
  assert.deepEqual(planResend({ rows, chosen: [], overlaps: [] }), []);
});

test("계획: 발송완료는 어떤 경우에도 되돌리지 않는다. 발송중 · 확인필요 · 대기 · 제외도 건너뛰고 이유를 밝힌다", () => {
  const rows = [row(1, "OK", "발송완료"), row(2, "SEND", "발송중"), row(3, "UNSURE", "확인필요"), row(4, "WAIT", "대기"), row(5, "OUT", "제외")];
  const actions = planResend({ rows, chosen: ["OK", "SEND", "UNSURE", "WAIT", "OUT"], overlaps: [] });
  assert.equal(actions.every((a) => a.kind === "skip"), true);
  assert.match(reasonOf(actions, "OK") ?? "", /발송완료라 다시 보내지 않습니다/);
  assert.match(reasonOf(actions, "SEND") ?? "", /발송 중인 행/);
  assert.match(reasonOf(actions, "UNSURE") ?? "", /나갔는지 불확실.*보낸 편지함/);
  assert.match(reasonOf(actions, "WAIT") ?? "", /이미 「대기」/);
  assert.match(reasonOf(actions, "OUT") ?? "", /「제외」한 행/);
});

test("계획: 알 수 없는 상태 · 빈 상태는 되돌리지 않는다 (객체 기본 속성 이름이어도 그렇다)", () => {
  const rows = [row(1, "X", "새상태"), row(2, "BLANK", ""), row(3, "PROTO", "constructor"), row(4, "OWN", "toString")];
  const actions = planResend({ rows, chosen: ["X", "BLANK", "PROTO", "OWN"], overlaps: [] });
  assert.equal(reasonOf(actions, "X"), "상태 「새상태」는 재발송 준비 대상이 아닙니다");
  assert.equal(reasonOf(actions, "BLANK"), "상태 「(빈 값)」는 재발송 준비 대상이 아닙니다");
  assert.equal(reasonOf(actions, "PROTO"), "상태 「constructor」는 재발송 준비 대상이 아닙니다");
  assert.equal(reasonOf(actions, "OWN"), "상태 「toString」는 재발송 준비 대상이 아닙니다");
});

test("계획: 이 안내 건에 행이 없거나 같은 사람의 행이 여럿이면 어느 행인지 알 수 없어 건너뛴다", () => {
  const rows = [row(1, "DUP", "오류"), row(2, "DUP", "오류"), row(3, "E1", "오류")];
  const actions = planResend({ rows, chosen: ["NONE", "DUP", "E1"], overlaps: [] });
  assert.match(reasonOf(actions, "NONE") ?? "", /대상자 목록에 행이 없습니다/);
  assert.match(reasonOf(actions, "DUP") ?? "", /행이 여러 개/);
  assert.deepEqual(actions.filter((a) => a.kind === "reset").map((a) => a.employeeId), ["E1"]);
});

test("계획: 읽은 행에 ETag가 없으면 읽은 뒤 바뀐 행을 덮을 수 있어 쓰지 않는다", () => {
  const rows: ResendRow[] = [{ id: 1, employeeId: "E1", sendStatus: "오류" }, row(2, "E2", "오류", "")];
  const actions = planResend({ rows, chosen: ["E1", "E2"], overlaps: [] });
  assert.equal(actions.every((a) => a.kind === "skip"), true);
  assert.match(reasonOf(actions, "E1") ?? "", /ETag/);
  assert.match(reasonOf(actions, "E2") ?? "", /ETag/);
});

test("계획: 같은 회차의 다른 안내 건에도 행이 있는 사람은 건너뛴다. 안내 건 이름은 labelOf로, 여러 곳이면 · 로 잇는다", () => {
  const rows = [row(1, "E1", "오류"), row(2, "E2", "오류"), row(3, "E3", "오류")];
  const overlaps = [{ id: "E1", noticeCode: "CONTOSO-2026-1" }, { id: "E1", noticeCode: "CONTOSO-2026-1-QA" }, { id: "E1", noticeCode: "CONTOSO-2026-1" }, { id: "E3", noticeCode: "CONTOSO-2026-1-DA" }];
  const labelOf = (code: string) => (code === "CONTOSO-2026-1" ? "전체 회차" : code.endsWith("-QA") ? "QA 분야" : code);
  const actions = planResend({ rows, chosen: ["E1", "E2", "E3"], overlaps, labelOf });
  assert.match(reasonOf(actions, "E1") ?? "", /다른 안내 건\(전체 회차 · QA 분야\)에도 행이 있어/);
  assert.match(reasonOf(actions, "E1") ?? "", /「제외」로 바꾼 뒤 다시 하세요/);
  assert.match(reasonOf(actions, "E3") ?? "", /다른 안내 건\(CONTOSO-2026-1-DA\)/);
  assert.deepEqual(actions.filter((a) => a.kind === "reset").map((a) => a.employeeId), ["E2"]);
  // 이름 함수가 없으면 코드 그대로
  assert.match(reasonOf(planResend({ rows, chosen: ["E1"], overlaps }), "E1") ?? "", /\(CONTOSO-2026-1 · CONTOSO-2026-1-QA\)/);
});

test("계획: 한 사람을 건너뛰어도 다른 사람은 계속 본다 (사람마다 한 가지 결과)", () => {
  const rows = [row(1, "A", "발송완료"), row(2, "B", "오류"), row(3, "C", "확인필요"), row(4, "D", "오류")];
  const actions = planResend({ rows, chosen: ["A", "B", "C", "D"], overlaps: [] });
  assert.deepEqual(actions.map((a) => [a.employeeId, a.kind]), [["A", "skip"], ["B", "reset"], ["C", "skip"], ["D", "reset"]]);
});

test("화면 안내: 재발송 준비는 대기로 바꿀 뿐이고, 이어서 FL-M01 → FL-M02 → FL-M03 순서이며, 발송완료는 다시 보내지 않는다고 적는다", () => {
  const text = RESEND_NEXT_STEPS.join("\n");
  assert.equal(RESEND_NEXT_STEPS.length, 4);
  assert.match(text, /반송이면 원인/);
  assert.match(text, /RecipientEmail/);
  assert.match(text, /메일은 나가지 않습니다/);
  assert.ok(text.indexOf("FL-M01") < text.indexOf("FL-M02") && text.indexOf("FL-M02") < text.indexOf("FL-M03"), "흐름 순서");
  assert.match(text, /FL-M03은 「대기」인 사람에게만/);
  assert.match(text, /「발송완료」인 사람에게는 다시 보내지 않습니다/);
  for (const step of RESEND_NEXT_STEPS) assert.ok(step.trim().length > 10, step);
});

test("화면 안내: F 보고서 §8의 절차대로 — 발송종료·중단에서도 FL-M01이 시작하고, 승인 요청 대상 인원을 확인하고, 승인 뒤 행이 바뀌면 FL-M01부터 다시 하고, 발송완료·제외 행의 검증 오류를 알린다", () => {
  const text = RESEND_NEXT_STEPS.join("\n");
  assert.match(text, /오류 사유가 지워질 뿐 메일은 나가지 않습니다/);
  assert.match(text, /「발송종료」나 「중단」이어도 여기서 시작하니 안내 건의 상태를 되돌릴 필요는 없습니다/);
  assert.match(text, /승인 요청의 「대상 N명」이 이번에 다시 보낼 사람 수와 같은지 확인/);
  assert.match(text, /검증 결과가 OK가 아닌 행은 보내지 않습니다/);
  assert.match(text, /\(새 반송 기록 포함\) 그 승인은 무효/);
  assert.ok(text.lastIndexOf("FL-M01") > text.indexOf("FL-M03"), "승인이 무효가 되면 FL-M01부터 다시");
  assert.match(text, /「발송완료」·「제외」인 사람의 행도 다시 보므로, 그 행에 오류가 있으면 안내 건이 「검증완료」가 되지 않습니다/);
});
