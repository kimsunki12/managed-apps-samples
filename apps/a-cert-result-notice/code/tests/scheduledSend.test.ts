import { test } from "node:test";
import assert from "node:assert/strict";
import {
  IMMEDIATE_APPROVAL_WINDOW_MINUTES, SCHEDULE_LATE_MINUTES, SNAPSHOT_NOTICE_FIELDS, SNAPSHOT_VERSION,
  afterApproval, approvalFooter, approvalHeadline, buildSnapshot, checkBeforeSend, isDue, judgeApproval,
  kstText, lateMinutesOf, modeAt, normalizeUtc, recipientFingerprint, type SendCheckInput,
} from "../src/domain/scheduledSend.ts";

const MIN = 60000;
// 예약 시각: 2026-11-12 10:00 KST = 01:00 UTC
const SCHEDULED = "2026-11-12T01:00:00Z";
const T = Date.parse(SCHEDULED);

const notice = {
  Title: "2026년 1차 결과 안내", NoticeCode: "CONTOSO-2026-1", SenderMailbox: "sender@example.com",
  MailSubject: "[기술인증] {{Name}}님 결과 안내", BodyHtml: "<p>공통 본문</p>\n<p>둘째 줄</p>",
  Label1: "총점", Label2: "등급", Label3: null, Label4: "", Label5: undefined,
  Format1: "0.0", Format2: "", Format3: "", Format4: "", Format5: "",
  TestRecipient: "owner@example.com", ApproverEmails: "approver@example.com",
  NoticeStatus: "승인요청", ApprovedBy: "", ApprovedAt: null, RunRequest: null, AppLockId: "",
};
const recipients = [{ Modified: "2026-11-10T02:00:00Z" }, { Modified: "2026-11-10T03:30:00Z" }, { Modified: "2026-11-09T23:00:00Z" }];
const snapshotOf = (over: Record<string, unknown> = {}, rows = recipients) => buildSnapshot({ ...notice, ScheduledAt: SCHEDULED, ...over }, rows);
const approved = snapshotOf();

/** 예약 경로: 예약됨 + 승인 기록 + 스냅샷 일치 + 도래 시각 정각 */
const scheduled = (over: Partial<SendCheckInput> = {}): SendCheckInput => ({
  status: "예약됨", approvedBy: "approver@example.com", approvedAt: "2026-11-11T05:00:00Z", scheduledAt: SCHEDULED,
  approvedSnapshot: approved, currentSnapshot: approved, testRecipient: "owner@example.com", nowMs: T, ...over,
});
/** 즉시 경로: 승인요청 + 예약 시각 없음. 승인한 지 1분 */
const NOW = Date.parse("2026-11-11T05:01:00Z");
const immediateSnapshot = snapshotOf({ ScheduledAt: null });
const immediate = (over: Partial<SendCheckInput> = {}): SendCheckInput => ({
  status: "승인요청", approvedBy: "approver@example.com", approvedAt: "2026-11-11T05:00:00Z", scheduledAt: null,
  approvedSnapshot: immediateSnapshot, currentSnapshot: immediateSnapshot, testRecipient: "owner@example.com", nowMs: NOW, ...over,
});

test("상수: 허용 지연 60분, 즉시 승인 유효 10분, 스냅샷 v1", () => {
  assert.equal(SCHEDULE_LATE_MINUTES, 60);
  assert.equal(IMMEDIATE_APPROVAL_WINDOW_MINUTES, 10);
  assert.equal(SNAPSHOT_VERSION, "v1");
});

// ── 시각 형식 ───────────────────────────────────────────────
test("UTC를 KST 문구로: 오전 10:00 KST = 01:00 UTC", () => {
  assert.equal(kstText("2026-11-12T01:00:00Z"), "2026-11-12 10:00 KST");
  assert.equal(kstText(T), "2026-11-12 10:00 KST");
});

test("UTC를 KST 문구로: 날짜·해·달이 넘어가는 경우", () => {
  assert.equal(kstText("2026-11-12T15:30:00Z"), "2026-11-13 00:30 KST");
  assert.equal(kstText("2026-12-31T15:00:00Z"), "2027-01-01 00:00 KST");
  assert.equal(kstText("2026-11-12T14:59:00Z"), "2026-11-12 23:59 KST");
  assert.equal(kstText("2028-02-28T15:00:00Z"), "2028-02-29 00:00 KST");
});

test("KST 문구: 읽을 수 없는 시각은 오류", () => {
  assert.throws(() => kstText("어제"), /읽을 수 없/);
  assert.throws(() => kstText(""), /없습니다/);
});

test("시각 정규화: yyyy-MM-ddTHH:mm:ssZ, 비면 빈 문자열", () => {
  assert.equal(normalizeUtc("2026-11-12T01:00:00Z"), "2026-11-12T01:00:00Z");
  assert.equal(normalizeUtc("2026-11-12T01:00:00.000Z"), "2026-11-12T01:00:00Z");
  assert.equal(normalizeUtc(""), "");
  assert.equal(normalizeUtc(null), "");
  assert.equal(normalizeUtc(undefined), "");
});

// ── 갈래와 승인 요청 문구 ───────────────────────────────────
test("갈래: 비었거나 이미 지났으면 즉시, 미래면 예약", () => {
  assert.equal(modeAt(null, T), "immediate");
  assert.equal(modeAt("", T), "immediate");
  assert.equal(modeAt(SCHEDULED, T + 1), "immediate");
  assert.equal(modeAt(SCHEDULED, T), "immediate");
  assert.equal(modeAt(SCHEDULED, T - 1), "scheduled");
  assert.equal(modeAt(SCHEDULED, T - 24 * 60 * MIN), "scheduled");
});

test("승인 요청 문구 첫 줄: 예약은 KST 일시, 즉시는 승인 직후", () => {
  assert.equal(approvalHeadline("scheduled", SCHEDULED, 900), "발송 시작 예정 2026-11-12 10:00 KST · 대상 900명");
  assert.equal(approvalHeadline("immediate", null, 3), "발송 시작 예정 승인 직후 · 대상 3명");
  assert.equal(approvalHeadline("immediate", SCHEDULED, 0), "발송 시작 예정 승인 직후 · 대상 0명");
});

test("승인 요청 문구 마지막 줄: 갈래에 맞는 안내", () => {
  assert.equal(approvalFooter("immediate"), "승인하면 바로 개별 발송이 시작됩니다.");
  assert.equal(approvalFooter("scheduled"), "승인하면 위 일정에 개별 발송이 시작됩니다.");
});

test("승인 인정: 상태가 아직 승인요청이고 스냅샷이 같을 때만", () => {
  assert.deepEqual(judgeApproval({ statusNow: "승인요청", snapshotAtRequest: approved, snapshotAtApproval: approved }), { accepted: true, reason: "", revert: false });
  const cancelled = judgeApproval({ statusNow: "작성중", snapshotAtRequest: approved, snapshotAtApproval: approved });
  assert.equal(cancelled.accepted, false);
  assert.match(cancelled.reason, /작성중/);
  assert.equal(judgeApproval({ statusNow: "중단", snapshotAtRequest: approved, snapshotAtApproval: approved }).accepted, false);
  const changed = judgeApproval({ statusNow: "승인요청", snapshotAtRequest: approved, snapshotAtApproval: snapshotOf({ BodyHtml: "<p>수정</p>" }) });
  assert.equal(changed.accepted, false);
  assert.match(changed.reason, /바뀌어/);
});

test("승인 무효: 내용이 바뀐 경우만 상태를 되돌리고, 그 사이 바뀐 상태(긴급 중단 등)는 덮어쓰지 않는다", () => {
  const changedSnapshot = snapshotOf({ ScheduledAt: "2026-11-12T02:00:00Z" });
  assert.equal(judgeApproval({ statusNow: "승인요청", snapshotAtRequest: approved, snapshotAtApproval: changedSnapshot }).revert, true);
  for (const statusNow of ["중단", "작성중", "발송중", "발송종료", "예약됨"])
    assert.equal(judgeApproval({ statusNow, snapshotAtRequest: approved, snapshotAtApproval: changedSnapshot }).revert, false, statusNow);
  assert.equal(judgeApproval({ statusNow: "승인요청", snapshotAtRequest: approved, snapshotAtApproval: approved }).revert, false);
});

test("승인 뒤 갈래: 즉시는 FL-M03을 바로 부르고, 예약은 예약됨으로 쓰고 부르지 않는다", () => {
  assert.deepEqual(afterApproval("immediate"), { status: "승인요청", startNow: true });
  assert.deepEqual(afterApproval("scheduled"), { status: "예약됨", startNow: false });
});

// ── 도래·지연 ───────────────────────────────────────────────
test("도래 여부와 지연 분: 비었으면 도래, 정각이면 도래", () => {
  assert.equal(isDue(null, T), true);
  assert.equal(isDue("", T), true);
  assert.equal(isDue(SCHEDULED, T - 1), false);
  assert.equal(isDue(SCHEDULED, T), true);
  assert.equal(isDue(SCHEDULED, T + 1), true);
  assert.equal(lateMinutesOf(SCHEDULED, T - 5 * MIN), 0);
  assert.equal(lateMinutesOf(SCHEDULED, T + 59 * MIN + 59999), 59);
  assert.equal(lateMinutesOf(SCHEDULED, T + 61 * MIN), 61);
  assert.equal(lateMinutesOf(null, T), 0);
});

// ── 필수 6개 사례 ───────────────────────────────────────────
test("사례 1 도래 전: 조용히 기다린다", () => {
  const r = checkBeforeSend(scheduled({ nowMs: T - 1 }));
  assert.equal(r.verdict, "wait");
  assert.equal(r.revert, false);
  assert.equal(checkBeforeSend(scheduled({ nowMs: T - 3 * 24 * 60 * MIN })).verdict, "wait");
});

test("사례 2 도래: 발송한다 (정각, 지연 안)", () => {
  assert.equal(checkBeforeSend(scheduled()).verdict, "send");
  assert.equal(checkBeforeSend(scheduled({ nowMs: T + 5 * MIN })).verdict, "send");
  assert.equal(checkBeforeSend(scheduled({ nowMs: T + 59 * MIN })).verdict, "send");
});

test("사례 3 지연 초과: 발송하지 않고 되돌린 뒤 알린다", () => {
  const r = checkBeforeSend(scheduled({ nowMs: T + 61 * MIN }));
  assert.equal(r.verdict, "late");
  assert.equal(r.revert, true);
  assert.match(r.reason, /61분 넘겨 자동 발송하지 않았습니다/);
  assert.match(r.reason, /검증부터 다시/);
  assert.equal(checkBeforeSend(scheduled({ nowMs: T + 3 * 24 * 60 * MIN })).verdict, "late");
});

test("사례 4 내용 변경 후: 본문·예약 시각·대상자 지문이 바뀌면 막고 되돌린다", () => {
  const changedBody = checkBeforeSend(scheduled({ currentSnapshot: snapshotOf({ BodyHtml: "<p>수정한 본문</p>" }) }));
  assert.equal(changedBody.verdict, "changed");
  assert.equal(changedBody.revert, true);
  assert.match(changedBody.reason, /본문·대상자·예약 시각이 바뀌어/);

  const changedTime = checkBeforeSend(scheduled({ currentSnapshot: snapshotOf({ ScheduledAt: "2026-11-12T02:00:00Z" }) }));
  assert.equal(changedTime.verdict, "changed");

  const added = checkBeforeSend(scheduled({ currentSnapshot: snapshotOf({}, [...recipients, { Modified: "2026-11-11T04:00:00Z" }]) }));
  assert.equal(added.verdict, "changed");

  const saved = checkBeforeSend(scheduled({ currentSnapshot: snapshotOf({}, [{ Modified: "2026-11-11T04:00:00Z" }, ...recipients.slice(1)]) }));
  assert.equal(saved.verdict, "changed");

  const removed = checkBeforeSend(scheduled({ currentSnapshot: snapshotOf({}, recipients.slice(1)) }));
  assert.equal(removed.verdict, "changed");

  const sender = checkBeforeSend(scheduled({ currentSnapshot: snapshotOf({ SenderMailbox: "other@example.com" }) }));
  assert.equal(sender.verdict, "changed");
});

test("사례 5 취소: 작성중·중단이면 차단 (되돌릴 것도 알릴 것도 없다)", () => {
  for (const status of ["작성중", "중단", "검증완료"]) {
    const r = checkBeforeSend(scheduled({ status }));
    assert.equal(r.verdict, "blocked", status);
    assert.equal(r.revert, false, status);
    assert.match(r.reason, new RegExp(status));
  }
});

test("사례 6 예약 시각 없음: 즉시 경로, 승인 뒤 10분 안이면 통과", () => {
  assert.equal(checkBeforeSend(immediate()).verdict, "send");
  assert.equal(checkBeforeSend(immediate({ nowMs: Date.parse("2026-11-11T05:09:59Z") })).verdict, "send");
});

test("사례 6 예약 시각 없음: 승인 뒤 10분이 지나면 차단", () => {
  const r = checkBeforeSend(immediate({ nowMs: Date.parse("2026-11-11T05:10:00Z") }));
  assert.equal(r.verdict, "blocked");
  assert.match(r.reason, /10분/);
  assert.equal(checkBeforeSend(immediate({ nowMs: Date.parse("2026-11-11T05:30:00Z") })).verdict, "blocked");
});

// ── 보강 사례 ───────────────────────────────────────────────
test("즉시 경로에도 스냅샷을 비교한다 (승인 뒤 10분 안의 수정도 막는다)", () => {
  const r = checkBeforeSend(immediate({ currentSnapshot: snapshotOf({ ScheduledAt: null, MailSubject: "바뀐 제목" }) }));
  assert.equal(r.verdict, "changed");
  assert.equal(r.revert, true);
});

test("즉시 경로에서 승인 뒤 예약 시각이 새로 적히면 내용 변경으로 막는다", () => {
  const r = checkBeforeSend(immediate({ scheduledAt: SCHEDULED, currentSnapshot: snapshotOf() }));
  assert.equal(r.verdict, "changed");
});

test("승인 기록이 없으면 차단: ApprovedBy 또는 ApprovedAt이 비었을 때", () => {
  assert.equal(checkBeforeSend(scheduled({ approvedBy: "" })).verdict, "blocked");
  assert.equal(checkBeforeSend(scheduled({ approvedAt: null })).verdict, "blocked");
  assert.equal(checkBeforeSend(immediate({ approvedBy: "" })).verdict, "blocked");
  assert.equal(checkBeforeSend(immediate({ approvedAt: "" })).verdict, "blocked");
  assert.match(checkBeforeSend(scheduled({ approvedBy: "" })).reason, /승인 기록/);
});

test("발송중·발송종료·앱쓰기중 상태는 차단 (중복 발송 방지)", () => {
  for (const status of ["발송중", "발송종료", "앱쓰기중"]) {
    const r = checkBeforeSend(scheduled({ status }));
    assert.equal(r.verdict, "blocked", status);
    assert.equal(r.revert, false, status);
  }
});

test("경계값: 정확히 도래 시각은 발송, 1ms 전은 대기", () => {
  assert.equal(checkBeforeSend(scheduled({ nowMs: T })).verdict, "send");
  assert.equal(checkBeforeSend(scheduled({ nowMs: T - 1 })).verdict, "wait");
});

test("경계값: 정확히 허용 지연(60분)은 발송, 1ms 넘으면 지연 초과", () => {
  assert.equal(checkBeforeSend(scheduled({ nowMs: T + SCHEDULE_LATE_MINUTES * MIN })).verdict, "send");
  const over = checkBeforeSend(scheduled({ nowMs: T + SCHEDULE_LATE_MINUTES * MIN + 1 }));
  assert.equal(over.verdict, "late");
  assert.match(over.reason, /60분 넘겨/);
});

test("경계값: 승인 뒤 정확히 10분은 차단, 1ms 모자라면 통과", () => {
  const approvedAt = "2026-11-11T05:00:00Z";
  const at = Date.parse(approvedAt);
  assert.equal(checkBeforeSend(immediate({ nowMs: at + IMMEDIATE_APPROVAL_WINDOW_MINUTES * MIN })).verdict, "blocked");
  assert.equal(checkBeforeSend(immediate({ nowMs: at + IMMEDIATE_APPROVAL_WINDOW_MINUTES * MIN - 1 })).verdict, "send");
});

test("담당자 알림 주소가 없으면 도래했어도 발송하지 않는다 (알릴 곳이 없다). 도래 전이면 그냥 기다린다", () => {
  const r = checkBeforeSend(scheduled({ testRecipient: "" }));
  assert.equal(r.verdict, "blocked");
  assert.equal(r.revert, false);
  assert.match(r.reason, /TestRecipient/);
  assert.equal(checkBeforeSend(scheduled({ testRecipient: "", nowMs: T - 1 })).verdict, "wait");
  assert.equal(checkBeforeSend(immediate({ testRecipient: "" })).verdict, "blocked");
  // 흐름은 trim으로 공백만 있는 주소도 빈 것으로 본다
  assert.equal(checkBeforeSend(scheduled({ testRecipient: "   " })).verdict, "blocked");
});

test("옛 승인(스냅샷이 없는 승인)은 내용 변경으로 보아 재승인을 요구한다", () => {
  const r = checkBeforeSend(scheduled({ approvedSnapshot: "" }));
  assert.equal(r.verdict, "changed");
  assert.equal(r.revert, true);
});

test("지연 초과와 내용 변경이 겹치면 지연 초과로 알린다", () => {
  const r = checkBeforeSend(scheduled({ nowMs: T + 2 * 60 * MIN, currentSnapshot: snapshotOf({ BodyHtml: "다른 본문" }) }));
  assert.equal(r.verdict, "late");
});

test("예약됨인데 예약 시각이 비면 도래로 보고 스냅샷이 달라 막힌다", () => {
  const r = checkBeforeSend(scheduled({ scheduledAt: null, currentSnapshot: snapshotOf({ ScheduledAt: null }) }));
  assert.equal(r.verdict, "changed");
});

test("승인요청 상태에서는 예약 시각이 미래여도 10분 규칙으로만 본다 (예약됨이 아니므로 기다리지 않는다)", () => {
  const r = checkBeforeSend(immediate({ scheduledAt: SCHEDULED, approvedSnapshot: approved, currentSnapshot: approved }));
  assert.equal(r.verdict, "send");
});

// ── 스냅샷 ──────────────────────────────────────────────────
test("스냅샷 v1: 키 순서가 고정된 한 줄 JSON, 값은 모두 문자열", () => {
  const snap = snapshotOf();
  assert.equal(snap.includes("\n"), false);
  const parsed = JSON.parse(snap) as Record<string, unknown>;
  assert.deepEqual(Object.keys(parsed), [
    "v", "NoticeCode", "SenderMailbox", "MailSubject", "BodyHtml",
    "Label1", "Label2", "Label3", "Label4", "Label5",
    "Format1", "Format2", "Format3", "Format4", "Format5",
    "ScheduledAt", "RecipientCount", "RecipientLatest",
  ]);
  assert.deepEqual([...SNAPSHOT_NOTICE_FIELDS], Object.keys(parsed).slice(1, -3));
  assert.ok(Object.values(parsed).every((v) => typeof v === "string"));
  assert.equal(parsed.v, "v1");
  assert.equal(parsed.BodyHtml, "<p>공통 본문</p>\n<p>둘째 줄</p>");
  assert.equal(parsed.ScheduledAt, SCHEDULED);
  assert.equal(parsed.RecipientCount, "3");
  assert.equal(parsed.RecipientLatest, "2026-11-10T03:30:00Z");
});

test("스냅샷: 같은 입력은 같은 문자열, 빈 값·null·없음은 같다, 예약 시각 표기 차이는 정규화한다", () => {
  assert.equal(snapshotOf(), snapshotOf());
  assert.equal(snapshotOf({ Label3: null }), snapshotOf({ Label3: "" }));
  assert.equal(snapshotOf({ Label5: undefined }), snapshotOf({ Label5: "" }));
  assert.equal(snapshotOf({ ScheduledAt: "2026-11-12T01:00:00.000Z" }), snapshotOf());
  assert.equal(snapshotOf({ ScheduledAt: null }), snapshotOf({ ScheduledAt: "" }));
  assert.equal(JSON.parse(snapshotOf({ ScheduledAt: null })).ScheduledAt, "");
});

test("스냅샷: 응시자 메일에 영향을 주는 열이 바뀌면 달라진다", () => {
  const base = snapshotOf();
  for (const key of SNAPSHOT_NOTICE_FIELDS) assert.notEqual(snapshotOf({ [key]: "바뀐 값" }), base, key);
  assert.notEqual(snapshotOf({ ScheduledAt: "2026-11-12T02:00:00Z" }), base);
  assert.notEqual(snapshotOf({ ScheduledAt: null }), base);
});

test("스냅샷: 담당자 알림·상태·승인·잠금 열은 넣지 않는다 (바뀌어도 같다)", () => {
  const base = snapshotOf();
  const excluded = {
    Title: "다른 안내명", ApproverEmails: "other@example.com", TestRecipient: "other@example.com", NoticeStatus: "예약됨",
    ApprovedBy: "someone@example.com", ApprovedAt: "2026-11-11T05:00:00Z", ApprovedSnapshot: "x", RunRequest: "검증 요청", AppLockId: "lock",
  };
  for (const [key, value] of Object.entries(excluded)) assert.equal(snapshotOf({ [key]: value }), base, key);
});

test("스냅샷: 값 안의 따옴표·줄바꿈·구분 문자가 섞여도 필드가 서로 섞이지 않는다", () => {
  const a = snapshotOf({ MailSubject: "a\",\"BodyHtml\":\"b", BodyHtml: "c" });
  const b = snapshotOf({ MailSubject: "a", BodyHtml: "b\",\"BodyHtml\":\"c" });
  assert.notEqual(a, b);
  assert.equal(JSON.parse(a).MailSubject, "a\",\"BodyHtml\":\"b");
});

test("대상자 지문: 개수와 가장 늦은 Modified, 행이 없으면 0과 빈 문자열", () => {
  assert.deepEqual(recipientFingerprint([]), { count: 0, latest: "" });
  assert.deepEqual(recipientFingerprint(recipients), { count: 3, latest: "2026-11-10T03:30:00Z" });
  assert.deepEqual(recipientFingerprint([...recipients].reverse()), { count: 3, latest: "2026-11-10T03:30:00Z" });
  assert.deepEqual(recipientFingerprint([{ Modified: "2026-11-10T03:30:00.000Z" }]), { count: 1, latest: "2026-11-10T03:30:00Z" });
});
