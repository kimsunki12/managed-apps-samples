// 담당자가 고르는 발송 방식(바로 발송 / 예약 발송)의 판단. SharePoint·화면 없이 domain/sendMode.ts와 scheduledSend의 한국 시간 변환만 본다
// 쓰기까지 이어지는 동작(요청 순서·열 쓰기)은 tests/noticeLists.test.mjs가 메모리 SharePoint로 본다
import { test } from "node:test";
import assert from "node:assert/strict";
import { BUSY_NOTICE_STATES } from "../src/domain/noticePlan.ts";
import { approvalHeadline, kstText, normalizeUtc } from "../src/domain/scheduledSend.ts";
import { kstLocalToUtc, utcToKstLocal } from "../src/domain/scheduledSend.ts";
import {
  NO_COLUMN_REASON, SEND_CHOICE_MISSING, approvalWhen, choiceFromRow, decideScheduleWrite, describeSendChoice, kstNowLocal,
  outcomeOf, outcomeText, resolveSendChoice, scheduleLabel, type NoticeRowView, type SendChoice, type SendPlan,
} from "../src/domain/sendMode.ts";

// 지금: 2026-11-04 09:00 KST = 00:00 UTC
const NOW = Date.parse("2026-11-04T00:00:00Z");
const FUTURE_KST = "2026-11-05T10:00"; // = 2026-11-05T01:00:00Z
const FUTURE_UTC = "2026-11-05T01:00:00Z";
const PAST_UTC = "2026-11-03T01:00:00Z";

const immediate: SendPlan = { mode: "immediate", scheduledAt: "" };
const scheduled = (scheduledAt = FUTURE_UTC): SendPlan => ({ mode: "scheduled", scheduledAt });
const ready = (over: Partial<Extract<NoticeRowView, { kind: "ready" }>> = {}): NoticeRowView => ({ kind: "ready", found: true, status: "작성중", scheduledAt: "", column: true, ...over });

// ── 한국 시간 입력 → UTC ────────────────────────────────────────
test("kstLocalToUtc: 한국 시간 입력 칸의 값을 UTC로 바꾼다 (KST = UTC+9)", () => {
  assert.equal(kstLocalToUtc("2026-11-05T10:00"), "2026-11-05T01:00:00Z");
  assert.equal(kstLocalToUtc("2026-11-05T10:00:00"), "2026-11-05T01:00:00Z");
  assert.equal(kstLocalToUtc("  2026-11-05T10:00 "), "2026-11-05T01:00:00Z");
});

test("kstLocalToUtc: 날짜가 바뀌는 경계 (오전 9시 전은 전날 UTC)", () => {
  assert.equal(kstLocalToUtc("2026-11-05T00:30"), "2026-11-04T15:30:00Z");
  assert.equal(kstLocalToUtc("2026-11-05T08:59"), "2026-11-04T23:59:00Z");
  assert.equal(kstLocalToUtc("2026-11-05T09:00"), "2026-11-05T00:00:00Z");
  assert.equal(kstLocalToUtc("2027-01-01T08:59"), "2026-12-31T23:59:00Z");
  assert.equal(kstLocalToUtc("2026-11-05T23:59"), "2026-11-05T14:59:00Z");
});

test("kstLocalToUtc: 윤일은 받고, 없는 날짜·시각과 형식이 다른 값은 null (브라우저 날짜 해석에 기대지 않는다)", () => {
  assert.equal(kstLocalToUtc("2028-02-29T12:00"), "2028-02-29T03:00:00Z");
  for (const bad of ["", "2026-02-29T10:00", "2026-02-30T10:00", "2026-11-31T10:00", "2026-13-05T10:00", "2026-00-10T10:00", "2026-11-05T24:00",
    "2026-11-05T10:60", "2026-11-05 10:00", "2026-11-05", "2026-11-05T10", "2026-11-05T10:00:30", "11/05/2026 10:00", "2026-11-05T10:00Z", "내일 10시"]) {
    assert.equal(kstLocalToUtc(bad), null, bad);
  }
});

test("utcToKstLocal: 입력 칸에 채울 값. 초는 버리고, 비었거나 읽을 수 없으면 빈 문자열", () => {
  assert.equal(utcToKstLocal(FUTURE_UTC), FUTURE_KST);
  assert.equal(utcToKstLocal("2026-11-05T01:00:45Z"), FUTURE_KST);
  assert.equal(utcToKstLocal("2026-11-04T15:30:00Z"), "2026-11-05T00:30");
  for (const none of ["", null, undefined, "garbage", "내일"]) assert.equal(utcToKstLocal(none), "", String(none));
});

test("kstLocalToUtc ↔ utcToKstLocal은 서로 되돌린다. kstText(흐름과 같은 문구)와도 같은 시각을 가리킨다", () => {
  for (const kst of ["2026-11-05T10:00", "2026-11-05T00:00", "2026-11-05T23:59", "2026-12-31T23:59", "2027-01-01T00:00", "2028-02-29T12:30", "2026-03-08T02:30", "2026-10-25T01:30"]) {
    const utc = kstLocalToUtc(kst);
    assert.ok(utc, kst);
    assert.equal(utcToKstLocal(utc), kst);
    assert.equal(kstText(utc), `${kst.replace("T", " ")} KST`);
  }
});

test("kstNowLocal: 지금을 한국 시간 입력 칸 형식으로 (입력 칸의 최소값 힌트)", () => {
  assert.equal(kstNowLocal(NOW), "2026-11-04T09:00");
});

// ── 고른 방식 → 쓸 값 ─────────────────────────────────────────
test("resolveSendChoice: 고르지 않으면 쓸 수 없다 (예약 시각이 비어 있다고 바로 발송으로 보지 않는다)", () => {
  for (const none of [null, undefined, {} as unknown as SendChoice, { mode: "now" } as unknown as SendChoice]) {
    const r = resolveSendChoice(none, NOW);
    assert.deepEqual(r, { ok: false, reason: SEND_CHOICE_MISSING });
  }
  assert.match(SEND_CHOICE_MISSING, /바로 발송으로 보지 않습니다/);
});

test("resolveSendChoice: 바로 발송은 예약 시각을 비운다. 목록에 값이 있어도 선택이 이긴다", () => {
  assert.deepEqual(resolveSendChoice({ mode: "immediate" }, NOW), { ok: true, plan: { mode: "immediate", scheduledAt: "" } });
  assert.deepEqual(resolveSendChoice({ mode: "immediate" }, NOW, FUTURE_UTC), { ok: true, plan: { mode: "immediate", scheduledAt: "" } });
});

test("resolveSendChoice: 예약 발송은 한국 시간 입력을 UTC로 바꾼다", () => {
  assert.deepEqual(resolveSendChoice({ mode: "scheduled", kstLocal: FUTURE_KST }, NOW), { ok: true, plan: { mode: "scheduled", scheduledAt: FUTURE_UTC } });
});

test("resolveSendChoice: 예약 시각이 없거나 읽을 수 없거나 지금보다 앞이거나 같으면 쓸 수 없다", () => {
  const reason = (kstLocal: string, at = NOW) => {
    const r = resolveSendChoice({ mode: "scheduled", kstLocal }, at);
    assert.equal(r.ok, false, kstLocal);
    return r.ok ? "" : r.reason;
  };
  assert.match(reason(""), /예약 시각을 입력/);
  assert.match(reason("   "), /예약 시각을 입력/);
  assert.match(reason("내일 10시"), /읽을 수 없습니다: 내일 10시/);
  assert.match(reason("2026-02-30T10:00"), /읽을 수 없습니다/);
  assert.match(reason("2026-11-03T10:00"), /지금보다 앞입니다.*2026-11-03 10:00 KST/);
  // 지금과 같은 분은 이미 지난 것으로 본다 (흐름의 modeAt도 같은 때를 바로 발송으로 본다)
  assert.match(reason("2026-11-04T09:00"), /지금보다 앞입니다/);
  assert.equal(resolveSendChoice({ mode: "scheduled", kstLocal: "2026-11-04T09:01" }, NOW).ok, true);
});

test("resolveSendChoice: 목록의 값과 분까지 같으면 그 값을 그대로 쓴다 (초까지 같게 해 불필요하게 다시 쓰지 않는다)", () => {
  const r = resolveSendChoice({ mode: "scheduled", kstLocal: FUTURE_KST }, NOW, "2026-11-05T01:00:30Z");
  assert.deepEqual(r, { ok: true, plan: { mode: "scheduled", scheduledAt: "2026-11-05T01:00:30Z" } });
  const other = resolveSendChoice({ mode: "scheduled", kstLocal: "2026-11-05T10:01" }, NOW, "2026-11-05T01:00:30Z");
  assert.deepEqual(other, { ok: true, plan: { mode: "scheduled", scheduledAt: "2026-11-05T01:01:00Z" } });
  // 읽을 수 없는 값은 비교에 쓰지 않는다
  assert.deepEqual(resolveSendChoice({ mode: "scheduled", kstLocal: FUTURE_KST }, NOW, "내일"), { ok: true, plan: { mode: "scheduled", scheduledAt: FUTURE_UTC } });
});

test("resolveSendChoice: 목록에 있던 값이어도 지금보다 앞이면 쓸 수 없다", () => {
  const r = resolveSendChoice({ mode: "scheduled", kstLocal: "2026-11-03T10:00" }, NOW, PAST_UTC);
  assert.equal(r.ok, false);
});

// ── 목록에 무엇을 쓸지 ────────────────────────────────────────
test("decideScheduleWrite: 바로 발송이고 이미 비어 있으면 아무것도 쓰지 않는다 (열이 없는 목록도 같다)", () => {
  assert.deepEqual(decideScheduleWrite(immediate, { column: true, scheduledAt: "" }, ""), { kind: "keep" });
  assert.deepEqual(decideScheduleWrite(immediate, { column: false, scheduledAt: "" }, ""), { kind: "keep" });
});

test("decideScheduleWrite: 바로 발송을 골랐는데 목록에 예약 시각이 있으면 비운다 (지난 값도)", () => {
  assert.deepEqual(decideScheduleWrite(immediate, { column: true, scheduledAt: FUTURE_UTC }, FUTURE_UTC), { kind: "clear", previous: FUTURE_UTC });
  assert.deepEqual(decideScheduleWrite(immediate, { column: true, scheduledAt: PAST_UTC }, PAST_UTC), { kind: "clear", previous: PAST_UTC });
  assert.deepEqual(decideScheduleWrite(immediate, { column: true, scheduledAt: "내일" }, "내일"), { kind: "clear", previous: "내일" });
});

test("decideScheduleWrite: 예약 발송이고 값이 다르면 쓰고, 같으면 쓰지 않는다 (표기가 달라도 같은 시각은 같다)", () => {
  assert.deepEqual(decideScheduleWrite(scheduled(), { column: true, scheduledAt: "" }, ""), { kind: "set", value: FUTURE_UTC, previous: "" });
  const other = "2026-11-06T01:00:00Z";
  assert.deepEqual(decideScheduleWrite(scheduled(), { column: true, scheduledAt: other }, other), { kind: "set", value: FUTURE_UTC, previous: other });
  assert.deepEqual(decideScheduleWrite(scheduled(), { column: true, scheduledAt: FUTURE_UTC }, FUTURE_UTC), { kind: "keep" });
  assert.deepEqual(decideScheduleWrite(scheduled(), { column: true, scheduledAt: "2026-11-05T01:00:00.000Z" }, "2026-11-05T01:00:00.000Z"), { kind: "keep" });
  assert.deepEqual(decideScheduleWrite(scheduled(), { column: true, scheduledAt: "2026-11-05T10:00:00+09:00" }, "2026-11-05T10:00:00+09:00"), { kind: "keep" });
});

test("decideScheduleWrite: 예약 발송인데 ScheduledAt 열이 없는 목록이면 쓰지 않고 이유를 알린다", () => {
  const r = decideScheduleWrite(scheduled(), { column: false, scheduledAt: "" }, "");
  assert.deepEqual(r, { kind: "no-column", reason: NO_COLUMN_REASON });
  assert.match(NO_COLUMN_REASON, /ScheduledAt/);
  assert.match(NO_COLUMN_REASON, /바로 발송」만 쓸 수 있습니다/);
});

test("decideScheduleWrite: 화면에 보이던 값과 지금 값이 다르면 덮지 않는다 (담당자가 목록에 직접 적었거나 다른 곳에서 바뀜)", () => {
  const stale = (plan: SendPlan, current: string, seen: string, column = true) => decideScheduleWrite(plan, { column, scheduledAt: current }, seen);
  for (const r of [
    stale(immediate, FUTURE_UTC, ""),          // 비어 있던 줄 알았는데 누가 적었다
    stale(scheduled(), FUTURE_UTC, ""),
    stale(scheduled(), "", FUTURE_UTC),        // 있던 값이 지워졌다
    stale(immediate, "2026-11-07T01:00:00Z", FUTURE_UTC),
    stale(immediate, "", FUTURE_UTC, false),   // 열이 사라진 것처럼 읽혀도 값이 다르면 멈춘다
  ]) {
    assert.equal(r.kind, "stale");
    assert.match((r as { reason: string }).reason, /화면에 보이던 값과 다릅니다.*아무것도 쓰지 않았습니다/);
  }
  const text = (stale(immediate, FUTURE_UTC, "") as { reason: string }).reason;
  assert.match(text, /화면: 비어 있음/);
  assert.match(text, /지금: 2026-11-05 10:00 KST/);
  // 읽을 수 없는 값끼리 같으면 바뀐 것이 아니다
  assert.equal(stale(immediate, "내일", "내일").kind, "clear");
  assert.equal(stale(immediate, "내일", "").kind, "stale");
});

test("decideScheduleWrite: ScheduledAt을 쓰는 경우는 set과 clear뿐이다 (그 밖에는 열을 건드리지 않는다)", () => {
  const plans = [immediate, scheduled()];
  const currents = ["", FUTURE_UTC, PAST_UTC, "내일"];
  for (const plan of plans) for (const current of currents) for (const column of [true, false]) {
    const r = decideScheduleWrite(plan, { column, scheduledAt: current }, current);
    if (r.kind === "set") { assert.equal(plan.mode, "scheduled"); assert.ok(column); assert.equal(r.value, plan.scheduledAt); }
    if (r.kind === "clear") { assert.equal(plan.mode, "immediate"); assert.ok(column); assert.notEqual(normalizeOrRaw(current), ""); }
    if (!column) assert.ok(r.kind === "keep" || r.kind === "no-column");
  }
});
const normalizeOrRaw = (v: string) => { try { return normalizeUtc(v); } catch { return v; } };

test("outcomeOf · outcomeText: 쓴 결과를 한 줄로", () => {
  assert.deepEqual(outcomeOf(immediate, { kind: "keep" }), { mode: "immediate", scheduledAt: "", change: "unchanged" });
  assert.deepEqual(outcomeOf(immediate, { kind: "clear", previous: FUTURE_UTC }), { mode: "immediate", scheduledAt: "", change: "cleared" });
  assert.deepEqual(outcomeOf(scheduled(), { kind: "set", value: FUTURE_UTC, previous: "" }), { mode: "scheduled", scheduledAt: FUTURE_UTC, change: "written" });
  assert.equal(outcomeText(outcomeOf(immediate, { kind: "keep" })), "발송 방식: 바로 발송 (예약 시각 비어 있음)");
  assert.equal(outcomeText(outcomeOf(immediate, { kind: "clear", previous: FUTURE_UTC })), "발송 방식: 바로 발송 (예약 시각을 비움)");
  assert.equal(outcomeText(outcomeOf(scheduled(), { kind: "set", value: FUTURE_UTC, previous: "" })), "발송 방식: 예약 발송 2026-11-05 10:00 KST (예약 시각을 씀)");
  assert.equal(outcomeText(outcomeOf(scheduled(), { kind: "keep" })), "발송 방식: 예약 발송 2026-11-05 10:00 KST (예약 시각 그대로)");
});

test("scheduleLabel: 비었으면 「비어 있음」, 읽을 수 없는 값은 그대로 보인다", () => {
  assert.equal(scheduleLabel(""), "비어 있음");
  assert.equal(scheduleLabel(null), "비어 있음");
  assert.equal(scheduleLabel(FUTURE_UTC), "2026-11-05 10:00 KST");
  assert.equal(scheduleLabel("내일"), "읽을 수 없는 값(내일)");
});

// ── 승인자가 볼 문구와 어긋나지 않는다 ──────────────────────────
test("approvalWhen: 승인 요청 문구의 첫 줄(approvalHeadline)이 이 말로 시작한다 — 화면 미리보기와 흐름의 문구가 어긋나지 않는다", () => {
  for (const [plan, headlineWhen] of [[immediate, "승인 직후"], [scheduled(), "2026-11-05 10:00 KST"]] as const) {
    const when = approvalWhen(plan);
    assert.equal(when, `발송 시작 예정 ${headlineWhen}`);
    const headline = approvalHeadline(plan.mode, plan.scheduledAt || null, 7);
    assert.equal(headline, `${when} · 대상 7명`);
  }
});

// ── 목록의 값으로 미리 채움 ───────────────────────────────────
test("choiceFromRow: 값이 있으면 그 시각의 예약 발송으로 미리 채우고, 비었으면(또는 읽을 수 없으면) 고르지 않은 상태다", () => {
  assert.deepEqual(choiceFromRow(FUTURE_UTC), { mode: "scheduled", kstLocal: FUTURE_KST });
  assert.deepEqual(choiceFromRow(PAST_UTC), { mode: "scheduled", kstLocal: "2026-11-03T10:00" });
  for (const none of ["", null, undefined, "내일"]) assert.equal(choiceFromRow(none), null, String(none));
});

// ── 화면이 보일 것 ────────────────────────────────────────────
const view = (choice: SendChoice | null, row: NoticeRowView, nowMs = NOW) => describeSendChoice({ choice, row, nowMs });

test("describeSendChoice: 목록을 읽는 중이거나 읽지 못했으면 쓸 수 없다", () => {
  const loading = view({ mode: "immediate" }, { kind: "loading" });
  assert.equal(loading.canWrite, false);
  assert.match(loading.problems[0], /읽는 중/);
  const failed = view({ mode: "immediate" }, { kind: "error", message: "SharePoint HTTP 500" });
  assert.equal(failed.canWrite, false);
  assert.match(failed.problems[0], /읽지 못해 쓰지 않습니다: SharePoint HTTP 500/);
});

test("describeSendChoice: 아무것도 고르지 않으면 쓸 수 없다 (목록의 예약 시각이 비어 있어도)", () => {
  const v = view(null, ready());
  assert.equal(v.canWrite, false);
  assert.deepEqual(v.problems, [SEND_CHOICE_MISSING]);
  assert.equal(v.approvalWhen, "");
  assert.equal(v.effect, "");
});

test("describeSendChoice: 바로 발송을 고르면 쓸 수 있고, 승인자에게는 「승인 직후」로 보인다", () => {
  const v = view({ mode: "immediate" }, ready());
  assert.equal(v.canWrite, true);
  assert.deepEqual(v.problems, []);
  assert.equal(v.approvalWhen, "발송 시작 예정 승인 직후");
  assert.match(v.effect, /이미 비어 있어서 다시 쓰지 않습니다 \(바로 발송\)/);
});

test("describeSendChoice: 예약 발송을 고르면 쓸 수 있고, 무엇을 쓰는지 알려 준다", () => {
  const v = view({ mode: "scheduled", kstLocal: FUTURE_KST }, ready());
  assert.equal(v.canWrite, true);
  assert.equal(v.approvalWhen, "발송 시작 예정 2026-11-05 10:00 KST");
  assert.equal(v.effect, "목록의 예약 시각을 바꿔 씁니다: 비어 있음 → 2026-11-05 10:00 KST");
  assert.equal(v.canSchedule, true);
});

test("describeSendChoice: 목록에 다른 예약 시각이 있으면 덮어쓰는 것을 보여 주고, 같으면 다시 쓰지 않는다", () => {
  const other = view({ mode: "scheduled", kstLocal: FUTURE_KST }, ready({ scheduledAt: "2026-11-06T01:00:00Z" }));
  assert.equal(other.canWrite, true);
  assert.equal(other.effect, "목록의 예약 시각을 바꿔 씁니다: 2026-11-06 10:00 KST → 2026-11-05 10:00 KST");
  const same = view({ mode: "scheduled", kstLocal: FUTURE_KST }, ready({ scheduledAt: FUTURE_UTC }));
  assert.equal(same.canWrite, true);
  assert.match(same.effect, /이미 2026-11-05 10:00 KST라서 다시 쓰지 않습니다/);
  const clear = view({ mode: "immediate" }, ready({ scheduledAt: FUTURE_UTC }));
  assert.equal(clear.canWrite, true);
  assert.equal(clear.effect, "목록의 예약 시각을 비웁니다: 2026-11-05 10:00 KST → 비어 있음 (바로 발송)");
  assert.equal(clear.approvalWhen, "발송 시작 예정 승인 직후");
});

test("describeSendChoice: 예약 시각이 없거나 지났거나 읽을 수 없으면 쓸 수 없다", () => {
  assert.match(view({ mode: "scheduled", kstLocal: "" }, ready()).problems[0], /예약 시각을 입력/);
  assert.match(view({ mode: "scheduled", kstLocal: "2026-11-03T10:00" }, ready()).problems[0], /지금보다 앞입니다/);
  assert.match(view({ mode: "scheduled", kstLocal: "2026-02-30T10:00" }, ready()).problems[0], /읽을 수 없습니다/);
  // 목록에 지난 값이 적혀 있어 미리 채웠지만 그대로는 쓸 수 없다: 다른 시각을 고르거나 바로 발송을 골라야 한다
  const prefilled = view(choiceFromRow(PAST_UTC), ready({ scheduledAt: PAST_UTC }));
  assert.equal(prefilled.canWrite, false);
  assert.match(prefilled.problems[0], /지금보다 앞입니다/);
});

test("describeSendChoice: ScheduledAt 열이 없는 목록 — 예약 발송은 막고 바로 발송은 그대로 쓸 수 있다", () => {
  const noColumn = ready({ column: false });
  const scheduledView = view({ mode: "scheduled", kstLocal: FUTURE_KST }, noColumn);
  assert.equal(scheduledView.canWrite, false);
  assert.equal(scheduledView.canSchedule, false);
  assert.deepEqual(scheduledView.problems, [NO_COLUMN_REASON]);
  const immediateView = view({ mode: "immediate" }, noColumn);
  assert.equal(immediateView.canWrite, true);
  assert.equal(immediateView.canSchedule, false);
  assert.match(immediateView.effect, /열이 없어 예약 시각은 쓰지 않습니다.*늘 바로 발송/);
});

test("describeSendChoice: 승인요청·예약됨·발송중이면 방식을 골라도 쓸 수 없다 (승인 뒤에는 바꾸지 못한다)", () => {
  assert.deepEqual([...BUSY_NOTICE_STATES].sort(), ["발송중", "승인요청", "예약됨"]);
  for (const status of BUSY_NOTICE_STATES) {
    const v = view({ mode: "immediate" }, ready({ status, scheduledAt: status === "예약됨" ? FUTURE_UTC : "" }));
    assert.equal(v.canWrite, false, status);
    assert.match(v.problems[0], new RegExp(`「${status}」`), status);
    assert.equal(v.approvalWhen, "", status);
    assert.equal(v.effect, "", status);
  }
  assert.match(view({ mode: "immediate" }, ready({ status: "예약됨" })).problems[0], /예약을 취소\(작성중\)한 뒤 다시 쓰세요/);
});

test("describeSendChoice: 작성중·검증완료·발송종료·중단·행 없음에서는 상태 때문에 막지 않는다 (고치면 작성중으로 되돌아간다)", () => {
  for (const status of ["작성중", "검증완료", "발송종료", "중단", ""]) {
    assert.equal(view({ mode: "immediate" }, ready({ status })).canWrite, true, status);
  }
  assert.equal(view({ mode: "immediate" }, ready({ found: false, status: "" })).canWrite, true);
});
