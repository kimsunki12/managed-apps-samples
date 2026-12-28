import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { batchKeysIn, explainFailure } from "../src/domain/failureReason.ts";

const failed = (error: string, selected?: string, logs: { time?: string; action: string; detail: string }[] = []) =>
  explainFailure("Failed", { error, logs }, selected);

test("only failed runs get an explanation", () => {
  for (const status of ["Queued", "Running", "AwaitingReview", "Completed", "Cancelled", undefined])
    assert.equal(explainFailure(status, { error: "[WRONG_WORKSPACE] x" }, "2031-2"), null);
});

test("WRONG_WORKSPACE shows selected and in-file batch when both keys are in the message", () => {
  const result = failed("[WRONG_WORKSPACE] 운영기준표 내부 batch_key는 2028-1인데 요청 회차는 2031-2", "2031-2")!;
  assert.equal(result.code, "WRONG_WORKSPACE");
  assert.equal(result.known, true);
  assert.deepEqual(result.batch, { selected: "2031-2", found: "2028-1" });
  assert.match(result.title, /다른 회차/);
  assert.ok(result.todo.length > 20);
});

test("code can come from the Error log when the run error has no code", () => {
  const result = failed("요청이 실패했습니다", "2028-2", [
    { time: "2026-11-01T00:00:00Z", action: "Info · SOURCE_FILES_VERIFIED", detail: "" },
    { time: "2026-11-01T00:01:00Z", action: "Error · WRONG_WORKSPACE", detail: "batch_key 2031-2, requested 2028-2" },
  ])!;
  assert.equal(result.code, "WRONG_WORKSPACE");
  assert.deepEqual(result.batch, { selected: "2028-2", found: "2031-2" });
});

test("batch codes without a reliable key pair keep the raw message only", () => {
  assert.equal(failed("[WRONG_WORKSPACE] 회차가 다릅니다", "2031-2")!.batch, null);
  assert.equal(failed("[WRONG_WORKSPACE] 2028-1 2029-1 2031-2", "2031-2")!.batch, null, "two other keys are ambiguous");
  assert.equal(failed("[WRONG_WORKSPACE] 2028-1 vs 2029-1", "2031-2")!.batch, null);
  assert.equal(failed("[WRONG_WORKSPACE] 2031-2만 있음", "2031-2")!.batch, null);
  assert.equal(failed("[WRONG_WORKSPACE] 2028-1", undefined)!.batch, null);
});

test("batch pairing is limited to batch codes and ignores dates", () => {
  assert.equal(failed("[UNMATCHED_EMPLOYEE_EMAIL] 2028-1 2031-2", "2031-2")!.batch, null);
  assert.deepEqual(failed("[WRONG_WORKSPACE] 응시일 2028-10-11, 파일 회차 2028-1, 선택 2031-2", "2031-2")!.batch, { selected: "2031-2", found: "2028-1" });
  assert.deepEqual(batchKeysIn("2026-1-SW_WEB 와 2026-2 그리고 2026-10-11"), ["2026-1-SW_WEB", "2026-2"]);
});

test("CRITERIA_BATCH_MISMATCH and MIXED_BATCH have their own reasons", () => {
  const criteria = failed("[CRITERIA_BATCH_MISMATCH] x")!;
  const mixed = failed("[MIXED_BATCH] x")!;
  assert.match(criteria.reason, /운영 기준표/);
  assert.match(mixed.reason, /회차 키/);
  assert.notEqual(criteria.title, mixed.title);
  assert.ok(criteria.known && mixed.known);
});

test("codes the app already distinguishes are mapped", () => {
  for (const code of ["UNMATCHED_EMPLOYEE_EMAIL", "UserAssertionExpired", "TRANSPORT_TOOL_UNAVAILABLE", "REVIEW_LIMIT_EXCEEDED"]) {
    const result = failed(`[${code}] something`)!;
    assert.equal(result.code, code);
    assert.equal(result.known, true, code);
  }
});

test("unknown codes get the generic text and keep the original code", () => {
  const result = failed("[SOMETHING_NEW] boom")!;
  assert.equal(result.code, "SOMETHING_NEW");
  assert.equal(result.known, false);
  assert.match(result.reason, /정리돼 있지 않습니다/);
  assert.ok(result.todo.length > 10);
  const none = failed("요청이 실패했습니다")!;
  assert.equal(none.code, null);
  assert.equal(none.known, false);
});

test("an earlier known code wins over a later one, and personal data from the message is never copied", () => {
  assert.equal(failed("[MIXED_BATCH] then WRONG_WORKSPACE")!.code, "MIXED_BATCH");
  const result = failed("[UNMATCHED_EMPLOYEE_EMAIL] kim.minsu@example.com 홍길동 매칭 실패")!;
  const shown = JSON.stringify(result);
  assert.doesNotMatch(shown, /example\.com|홍길동|kim\.minsu/);
});

test("the failure card sits above the stages and the original error details stay", () => {
  const source = readFileSync(new URL("../src/components/ProcessingStatus.tsx", import.meta.url), "utf8");
  assert.ok(source.indexOf("<FailureReason") > 0 && source.indexOf("<FailureReason") < source.indexOf('className="processing-stages"'));
  assert.match(source, /요청 ID · 서버 기록 · 오류 상세/);
  assert.match(source, /원본 오류/);
});
