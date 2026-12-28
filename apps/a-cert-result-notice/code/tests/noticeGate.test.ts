// 발송 게이트(검토 B#1·#7): 대상 전원 검수완료 · 공개 실행 확정 · 회차 확정이 아니면 이유를 낸다
import { test } from "node:test";
import assert from "node:assert/strict";
import { noticeGateReason, staleVibeReason, type NoticeGateInput } from "../src/domain/noticeGate.ts";
import { panelStatus } from "../src/domain/noticePanelStatus.ts";

const people = [
  { id: "P1", name: "가", aiStatus: "검수완료" },
  { id: "P2", name: "나", aiStatus: "검수완료" },
];
const ready: NoticeGateInput = { batchStatus: "Confirmed", activeRunId: "run-1", runStatus: "Completed", targets: people };

test("모두 확정이면 빈 이유", () => {
  assert.equal(noticeGateReason(ready), "");
  // 화면처럼 실행 상태를 모르면 회차·대상자만 본다
  assert.equal(noticeGateReason({ ...ready, runStatus: undefined }), "");
});

test("막는 경우마다 쉬운 이유를 낸다", () => {
  assert.match(noticeGateReason({ ...ready, activeRunId: "" }), /공개된 처리 결과가 없어/);
  assert.match(noticeGateReason({ ...ready, expectedRunId: "run-0" }), /공개 결과가 바뀌었습니다/);
  assert.match(noticeGateReason({ ...ready, pendingRun: true }), /새 처리가 걸려 있어/);
  assert.match(noticeGateReason({ ...ready, targets: [] }), /발송할 대상자가 없습니다/);
  assert.match(noticeGateReason({ ...ready, runStatus: "AwaitingReview" }), /처리 결과가 아직 확정되지 않았습니다\(현재: 검수 중\)/);
  assert.match(noticeGateReason({ ...ready, batchStatus: "Review" }), /회차 검수가 아직 확정되지 않았습니다\(현재: 검수 중\)/);
});

test("검수완료가 아닌 사람은 화면 값과 서버 진단 행 둘 다 본다. 셋까지 이름, 나머지는 「외 n명」", () => {
  const many = ["가", "나", "다", "라", "마"].map((name, i) => ({ id: `P${i}`, name, aiStatus: "초안" }));
  assert.match(noticeGateReason({ ...ready, targets: many }), /대상자 5명\(가, 나, 다 외 2명\)/);
  assert.match(noticeGateReason({ ...ready, unconfirmedIds: new Set(["P2"]) }), /대상자 1명\(나\)/);
});

test("대상자 막힘이 실행·회차 상태보다 먼저 보인다 (가장 손쓸 수 있는 이유)", () => {
  assert.match(noticeGateReason({ ...ready, batchStatus: "Review", targets: [{ id: "P1", name: "가", aiStatus: "초안" }] }), /검수완료가 아닌 대상자/);
});

test("패널 상태: 게이트 이유가 있으면 그 이유를 단추 옆에 보인다", () => {
  const s = panelStatus({ hasScope: true, targets: 2, row: { kind: "ready", found: false, status: "", scheduledAt: "", column: true }, overlap: { kind: "ready", reason: null },
    problems: [], canWrite: false, canRun: false, running: false, busy: false, runBlock: null, reviewGate: "회차 검수가 아직 확정되지 않았습니다." });
  assert.equal(s.tone, "warn");
  assert.match(s.headline, /검수가 확정되지 않아/);
  assert.equal(s.reason, "회차 검수가 아직 확정되지 않았습니다.");
});

test("검토 B#2: 지금 검수본 PDF가 없는 대상자가 있으면 막는다. 화면처럼 모르면(pdfIds 생략) PDF는 보지 않는다", () => {
  assert.equal(noticeGateReason({ ...ready, pdfIds: new Set(["P1", "P2"]) }), "");
  assert.match(noticeGateReason({ ...ready, pdfIds: new Set(["P1"]) }), /결과지 PDF가 없거나 검수를 다시 연 뒤 새로 저장하지 않은 대상자 1명\(나\)/);
  assert.equal(noticeGateReason({ ...ready }), "");
  // 검수·확정 문제가 PDF보다 먼저 보인다
  assert.match(noticeGateReason({ ...ready, batchStatus: "Review", pdfIds: new Set() }), /회차 검수가 아직 확정되지 않았습니다/);
});

// 결정기록 J83: 바이브를 반영하지 않는 연도(2026)인데 바이브 가중 점수가 저장된 옛 처리 결과는 검수완료여도 보내지 않는다. 다시 처리하는 것이 가장 먼저 할 일이라 맨 앞에 보인다
test("J83: 옛 바이브 가중 결과인 대상자가 있으면 인원과 함께 막고, 검수·확정 문제보다 먼저 보인다", () => {
  const stale = [{ ...people[0], staleVibe: true }, people[1]];
  assert.equal(staleVibeReason(people), "");
  assert.match(staleVibeReason(stale), /옛 처리 결과인 대상자 1명\(가\).*다시 처리한 뒤/);
  assert.equal(noticeGateReason({ ...ready, targets: stale }), staleVibeReason(stale));
  assert.equal(noticeGateReason({ ...ready, batchStatus: "Review", targets: [{ ...stale[0], aiStatus: "초안" }] }), staleVibeReason(stale));
  assert.equal(noticeGateReason({ ...ready, targets: [{ ...people[0], staleVibe: false }] }), "");
});