// J56-a: 운영 현황 자동 불러오기. 읽기(GET)만 하고 쓰기는 없다. 간격 · 중복 방지 · 숨김 중지 · 실패 시 직전 값 유지를 고정한다
import test from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { OPS_REFRESH_SECONDS, canAutoRead, keepPreviousOnFailure, type QuietReadShape } from "../src/domain/operationsAutoRead.ts";

const panel = readFileSync(new URL("../src/components/OperationsStatusPanel.tsx", import.meta.url), "utf8");
const ok = { visible: true, loading: false, resendBusy: false, preview: false, hasPeople: true };

test("간격은 60초", () => assert.equal(OPS_REFRESH_SECONDS, 60));

test("보이고 한가할 때만 읽는다: 숨김 · 읽는 중 · 재발송 준비 중 · 시연 회차 · 응시자 없음이면 읽지 않는다", () => {
  assert.equal(canAutoRead(ok), true);
  assert.equal(canAutoRead({ ...ok, visible: false }), false);
  assert.equal(canAutoRead({ ...ok, loading: true }), false);
  assert.equal(canAutoRead({ ...ok, resendBusy: true }), false);
  assert.equal(canAutoRead({ ...ok, preview: true }), false);
  assert.equal(canAutoRead({ ...ok, hasPeople: false }), false);
});

const read = (over: Partial<QuietReadShape> = {}): QuietReadShape => ({ pdfKeys: "pdf", explanationFields: "exp", recipients: "rec", notices: "not", noticesTruncated: false, errors: {}, ...over });

test("전부 읽으면 새 값 그대로, 직전 값이 없어도 그대로", () => {
  const next = read({ pdfKeys: "new" });
  assert.deepEqual(keepPreviousOnFailure(read(), next), next);
  assert.deepEqual(keepPreviousOnFailure(null, read({ pdfKeys: null, errors: { pdf: "x" } })).pdfKeys, null);
});

test("읽지 못한 쪽은 직전 값을 두고 이유와 stale을 남긴다 (읽은 쪽은 새 값)", () => {
  const prev = read();
  const merged = keepPreviousOnFailure(prev, read({ pdfKeys: null, explanationFields: "new-exp", errors: { pdf: "시간 초과" } }));
  assert.equal(merged.pdfKeys, "pdf");
  assert.equal(merged.explanationFields, "new-exp");
  assert.deepEqual(merged.stale, ["pdf"]);
  assert.equal(merged.errors.pdf, "시간 초과");
});

test("결과안내와 대상자 행은 함께 직전 값을 둔다", () => {
  const prev = read({ noticesTruncated: true });
  const merged = keepPreviousOnFailure(prev, read({ notices: undefined, recipients: null, noticesTruncated: false, errors: { notice: "x", recipients: "y" } }));
  assert.equal(merged.notices, "not");
  assert.equal(merged.recipients, "rec");
  assert.equal(merged.noticesTruncated, true);
  assert.deepEqual(merged.stale, ["recipients", "notice"]);
  const onlyRecipients = keepPreviousOnFailure(read(), read({ notices: "new-not", recipients: null, errors: { recipients: "y" } }));
  assert.equal(onlyRecipients.notices, "not");
});

test("화면: 열 때 한 번 + 간격 반복, 숨김 중지 · 겹침 방지, 읽기만 한다", () => {
  assert.match(panel, /setInterval\(tick, OPS_REFRESH_SECONDS \* 1000\)/);
  assert.match(panel, /visibilityState/);
  assert.match(panel, /!throttleSignal\.paused\(\)/, "429로 멈춘 동안도 건너뛴다(J94)");
  assert.match(panel, /throttleSignal\.onResume\(onShow\)/, "멈춤이 끝나면 1번 읽는다");
  assert.match(panel, /canAutoRead\(/);
  assert.match(panel, /inFlight\.current/);
  assert.match(panel, /keepPreviousOnFailure\(prev, fresh\)/);
  // 자동으로 부르는 것은 load뿐이고 재발송 준비(쓰기)는 단추로만 부른다
  assert.doesNotMatch(panel, /tick[^\n]*prepareRecipientResend/);
  assert.match(panel, /onClick=\{onLoad\}/);
  assert.match(panel, /불러온 시각 \{read\.at\}/);
  assert.match(panel, /다시 불러오기/);
});
