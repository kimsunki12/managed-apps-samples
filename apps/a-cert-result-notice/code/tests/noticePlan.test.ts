import { test } from "node:test";
import assert from "node:assert/strict";
import { APP_LOCK_STALE_MINUTES, APP_LOCK_STATE, BUSY_NOTICE_STATES, SCHEDULED_NOTICE_STATE, assignTestMailboxes, lockStateOf, isConflictError, isDuplicateError, needsRevalidation, noticeChanged, planRecipients, unwrapResponse, writeBlockReason, type ExistingRecipient } from "../src/domain/noticePlan.ts";

const f = (name: string, email: string, v1 = "Basic") => ({ Title: name, RecipientEmail: email, Value1: v1, Value2: "69", Value3: "", Value4: "", Value5: "" });
const ex = (id: number, employeeId: string, sendStatus: string, fields = f("가", "a@x")): ExistingRecipient => ({ id, employeeId, sendStatus, fields });

test("새 대상자만 상태를 넣어 만든다. 키 열도 같이", () => {
  const [a] = planRecipients("N1", [], [{ employeeId: "1", fields: f("가", "a@x") }]);
  assert.equal(a.kind, "create");
  assert.equal(a.kind === "create" && a.fields.SendStatus, "대기");
  assert.equal(a.kind === "create" && a.fields.RecipientKey, "N1|1");
});

test("다시 쓸 때 상태를 덮지 않고, 값이 바뀌면 검증 결과만 비운다 (Codex ①)", () => {
  const acts = planRecipients("N1", [ex(10, "1", "확인필요"), ex(11, "2", "대기")], [
    { employeeId: "1", fields: f("가", "a@x", "Advanced") }, { employeeId: "2", fields: f("가", "a@x") }]);
  const up = acts.find((a) => a.employeeId === "1");
  assert.equal(up?.kind, "update");
  assert.ok(up?.kind === "update" && !("SendStatus" in up.fields) && up.fields.CheckResult === null);
  assert.equal(acts.find((a) => a.employeeId === "2")?.kind, "skip");
});

test("발송완료 대상자는 건드리지 않는다", () => {
  const [a] = planRecipients("N1", [ex(10, "1", "발송완료")], [{ employeeId: "1", fields: f("가", "a@x", "Expert") }]);
  assert.equal(a.kind, "skip");
});

test("이번 입력에 없는 대기 대상자는 제외로 바꾼다 (Codex ②)", () => {
  const acts = planRecipients("N1", [ex(10, "1", "대기"), ex(11, "2", "대기"), ex(12, "3", "발송완료")], [{ employeeId: "1", fields: f("가", "a@x") }]);
  assert.deepEqual(acts.filter((a) => a.kind === "exclude").map((a) => a.employeeId), ["2"]);
});

test("빈 본문 응답은 빈 객체 (Codex ③)", () => {
  assert.deepEqual(unwrapResponse({ statusCode: 204, body: "" }), {});
  assert.deepEqual(unwrapResponse(""), {});
  assert.deepEqual(unwrapResponse(JSON.stringify({ d: { Id: 3 } })), { Id: 3 });
  assert.throws(() => unwrapResponse({ statusCode: 409, body: "conflict" }), /409/);
});

test("제외된 대상자가 입력에 다시 들어오면 대기로 되돌리고 다시 검증하게 한다 (Codex 재리뷰 ④)", () => {
  const [a] = planRecipients("N1", [ex(10, "1", "제외")], [{ employeeId: "1", fields: f("가", "a@x") }]);
  assert.equal(a.kind, "update");
  assert.ok(a.kind === "update" && a.fields.SendStatus === "대기" && a.fields.CheckResult === null);
});

test("고칠 때는 읽은 ETag를 함께 넘긴다 (Codex 재리뷰 ②)", () => {
  const acts = planRecipients("N1", [{ ...ex(10, "1", "대기"), etag: '"3"' }, { ...ex(11, "2", "대기"), etag: '"7"' }],
    [{ employeeId: "1", fields: f("가", "a@x", "Expert") }]);
  assert.deepEqual(acts.map((a) => (a.kind === "update" || a.kind === "exclude" ? [a.kind, a.etag] : [a.kind])), [["update", '"3"'], ["exclude", '"7"']]);
});

test("바꿀 것이 있으면 결과안내를 다시 검증하게 한다 (Codex 재리뷰 ①)", () => {
  const skipOnly = planRecipients("N1", [ex(10, "1", "대기")], [{ employeeId: "1", fields: f("가", "a@x") }]);
  assert.equal(needsRevalidation(skipOnly, false), false);
  assert.equal(needsRevalidation(skipOnly, true), true);
  const changed = planRecipients("N1", [ex(10, "1", "대기")], [{ employeeId: "1", fields: f("가", "a@x", "Expert") }]);
  assert.equal(needsRevalidation(changed, false), true);
  assert.equal(noticeChanged({ MailSubject: "a", NoticeStatus: "검증완료" }, { MailSubject: "a" }), false);
  assert.equal(noticeChanged({ MailSubject: "a" }, { MailSubject: "b" }), true);
});

test("테스트 사서함은 사람마다 고정하고, 안 쓰인 사서함부터 준 뒤 돌아가며 준다 (대상자를 모두 쓴다)", () => {
  const M = ["t1@x", "t2@x", "t3@x"];
  // 1·2가 t1·t2를 썼고 1은 제외된 상태. 3만 새로 쓰면 안 쓰인 t3를 받는다
  const r1 = assignTestMailboxes([{ employeeId: "1", email: "t1@x" }, { employeeId: "2", email: "T2@x" }], ["3"], M);
  assert.equal(r1.assigned.get("3"), "t3@x");
  // 다시 들어온 사람은 원래 주소. 사서함이 다 쓰였어도 새 사람(4)을 쓰고 돌아가며 준다
  const r2 = assignTestMailboxes([{ employeeId: "1", email: "t1@x" }, { employeeId: "2", email: "t2@x" }, { employeeId: "3", email: "t3@x" }], ["2", "1", "4", "5"], M);
  assert.equal(r2.assigned.get("1"), "t1@x");
  assert.equal(r2.assigned.get("2"), "t2@x");
  assert.equal(r2.assigned.get("4"), "t1@x");
  assert.equal(r2.assigned.get("5"), "t2@x");
  assert.deepEqual(r2.notWritten, []);
  // 테스트 주소가 아닌 행(수동으로 바꾼 주소)은 테스트 사서함으로 다시 배정한다
  const r3 = assignTestMailboxes([{ employeeId: "6", email: "noreply@x" }], ["6"], M);
  assert.equal(r3.assigned.get("6"), "t1@x");
});

test("인원 상한 없이 대상자를 모두 쓴다: 사서함 1개면 모두 그 사서함, 여럿이면 고르게 돌아가며. 사서함이 없을 때만 쓰지 않는다", () => {
  const ids = Array.from({ length: 301 }, (_, i) => String(i + 1));
  const one = assignTestMailboxes([], ids, ["only@x"]);
  assert.equal(one.assigned.size, ids.length);
  assert.ok([...one.assigned.values()].every((m) => m === "only@x"));
  assert.deepEqual(one.notWritten, []);
  // 두 개면 고르게 나눈다 (앞의 사서함이 하나 더)
  const two = assignTestMailboxes([], ids, ["a@x", "b@x"]);
  assert.equal([...two.assigned.values()].filter((m) => m === "a@x").length, Math.ceil(ids.length / 2));
  assert.equal([...two.assigned.values()].filter((m) => m === "b@x").length, Math.floor(ids.length / 2));
  assert.deepEqual(assignTestMailboxes([], ["1"], []).notWritten, ["1"]);
});

test("오류 문자열 판별", () => {
  assert.ok(isDuplicateError(new Error("SharePoint HTTP 500: The list item could not be added or updated because duplicate values were found in the following field(s) in the list: [RecipientKey].")));
  assert.ok(isConflictError(new Error("SharePoint HTTP 412: The request ETag value '\"3\"' does not match the object's ETag value '\"4\"'.")));
  assert.ok(!isConflictError(new Error("SharePoint HTTP 404: not found")));
});

test("앱쓰기중·실행 요청·흐름 진행 중에는 쓰지 않고, 오래 남은 선점은 넘겨받는다 (Codex 재리뷰2 ①③)", () => {
  const now = Date.parse("2026-10-27T03:00:00Z");
  const at = (min: number) => new Date(now - min * 60000).toISOString();
  assert.equal(writeBlockReason({ status: "작성중", runRequest: "", modified: at(1) }, now), null);
  assert.equal(writeBlockReason({ status: "검증완료", runRequest: "", modified: at(1) }, now), null);
  assert.match(writeBlockReason({ status: "승인요청", runRequest: "", modified: at(1) }, now) ?? "", /승인요청/);
  assert.match(writeBlockReason({ status: APP_LOCK_STATE, runRequest: "", modified: at(5) }, now) ?? "", /쓰는 중/);
  assert.equal(writeBlockReason({ status: APP_LOCK_STATE, runRequest: "", modified: at(APP_LOCK_STALE_MINUTES) }, now), null);
  assert.match(writeBlockReason({ status: APP_LOCK_STATE, runRequest: "", modified: "" }, now) ?? "", /쓰는 중/);
  assert.match(writeBlockReason({ status: "작성중", runRequest: "검증 요청", modified: at(1) }, now) ?? "", /실행 요청/);
});

test("예약됨은 쓰지 않는다: 시각을 바꾸거나 고치려면 예약을 취소(작성중)한 뒤 다시 쓴다 (7-6)", () => {
  const now = Date.parse("2026-10-27T03:00:00Z");
  const at = (min: number) => new Date(now - min * 60000).toISOString();
  assert.equal(SCHEDULED_NOTICE_STATE, "예약됨");
  assert.deepEqual(BUSY_NOTICE_STATES, ["승인요청", "예약됨", "발송중"]);
  assert.match(writeBlockReason({ status: "예약됨", runRequest: "", modified: at(1) }, now) ?? "", /「예약됨」.*예약을 취소\(작성중\)한 뒤 다시 쓰세요/);
  assert.match(writeBlockReason({ status: "발송중", runRequest: "", modified: at(1) }, now) ?? "", /「발송중」.*흐름이 끝난 뒤 다시 쓰세요/);
  assert.equal(writeBlockReason({ status: "작성중", runRequest: "", modified: at(1) }, now), null);
});

test("CONTOSO_Lab에서 받은 실제 오류 문구를 판별한다 (2026-10-27 실측)", () => {
  const conflict = `SharePoint HTTP 412: {"odata.error":{"code":"-1, Microsoft.SharePoint.Client.ClientServiceException","message":{"lang":"ko-KR","value":"요청 ETag 값 '\\"1\\"'이(가) 개체의 ETag 값 '\\"fb54,12\\"'과(와) 일치하지 않습니다."}}}`;
  const dup = `SharePoint HTTP 500: {"odata.error":{"code":"-2130575169, Microsoft.SharePoint.SPDuplicateValuesFoundException","message":{"lang":"ko-KR","value":"목록의 다음 필드에 중복된 값이 있어서 목록 항목을 추가하거나 업데이트하지 못했습니다. [대상자 키]."}}}`;
  assert.ok(isConflictError(new Error(conflict)) && !isDuplicateError(new Error(conflict)));
  assert.ok(isDuplicateError(new Error(dup)) && !isConflictError(new Error(dup)));
});

test("안내 코드까지 같으면 결과안내는 바뀌지 않은 것 (Codex 재리뷰2 ②)", () => {
  assert.equal(noticeChanged({ NoticeCode: "N1", Title: "t", NoticeStatus: "검증완료" }, { NoticeCode: "N1", Title: "t" }), false);
  assert.equal(noticeChanged({ Title: "t" }, { NoticeCode: "N1", Title: "t" }), true);
});

test("선점 토큰으로 내 선점인지 판단한다 (Codex 재리뷰4 ①)", () => {
  assert.equal(lockStateOf({ status: APP_LOCK_STATE, lockId: "A" }, "A"), "ours");
  // 오래된 선점을 B가 넘겨받음. ETag를 언제 읽었는지와 상관없이 토큰으로 가린다
  assert.equal(lockStateOf({ status: APP_LOCK_STATE, lockId: "B" }, "A"), "taken");
  // 내 선점 쓰기가 반영되지 않았거나 다른 쓰기가 끝내고 풀었음
  assert.equal(lockStateOf({ status: "작성중", lockId: "B" }, "A"), "taken");
  assert.equal(lockStateOf({ status: APP_LOCK_STATE, lockId: "" }, "A"), "taken");
  // 늦게 끝난 검증은 토큰 열을 건드리지 않는다
  assert.equal(lockStateOf({ status: "검증완료", lockId: "A" }, "A"), "verified");
  assert.equal(lockStateOf({ status: "검증완료", lockId: "B" }, "A"), "taken");
  assert.equal(lockStateOf({ status: "중단", lockId: "A" }, "A"), "changed");
});
