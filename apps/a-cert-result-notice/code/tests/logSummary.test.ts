import test from "node:test";
import assert from "node:assert/strict";
import { summarizeLogs } from "../src/domain/logSummary.ts";
import type { AgentLog } from "../src/data/store.ts";

const log = (action: string, agent = "Step 4", time = "2027-10-12T10:00:00Z", detail = "{}"): AgentLog => ({ time, agent, action, detail, status: "done" });

test("PDF 저장·공유 기록은 응시자 수와 상관없이 한 줄로 묶는다", () => {
  const logs: AgentLog[] = [];
  for (let i = 0; i < 6; i++) { logs.push(log("Info · REVIEWED_PDF_SHARED")); logs.push(log("Info · REVIEWED_PDF_SAVED")); }
  const s = summarizeLogs(logs);
  assert.equal(s.lines.length, 1);
  assert.equal(s.lines[0].text, "결과지 PDF 6건 저장 · 공유 완료");
  assert.ok(!("stage" in s.lines[0]), "단계 번호는 표시하지 않는다");
  assert.equal(s.problems.length, 0);
  assert.equal(s.total, 12);
  assert.ok(!s.lines.some(l => /REVIEWED_PDF/.test(l.text)));
});

test("저장과 공유 건수가 다르면 따로 적는다", () => {
  const s = summarizeLogs([log("Info · REVIEWED_PDF_SHARED"), log("Info · REVIEWED_PDF_SAVED"), log("Info · REVIEWED_PDF_SAVED")]);
  assert.equal(s.lines.length, 1);
  assert.equal(s.lines[0].text, "결과지 PDF 2건 저장 · 결과지 PDF 1건 공유 권한 부여");
});

test("처리 단계 기록은 쉬운 말로, 모르는 코드는 영어 코드 없이 건수만 적는다", () => {
  const s = summarizeLogs([
    log("Info · SOURCE_FILES_VERIFIED", "Step 1"),
    log("Info · DETERMINISTIC_PROCESSING_COMPLETED", "Step 2"),
    log("Info · BRAND_NEW_CODE", "Step 3"), log("Info · BRAND_NEW_CODE", "Step 3"),
  ]);
  assert.deepEqual(s.lines.map(l => l.text), ["업로드 원본의 개수·해시 확인 완료", "추출·정합성 검증·점수 계산 완료", "처리 기록 2건"]);
  assert.ok(s.lines.every(l => !/\d단계/.test(l.text)));
});

test("Warning · Error는 묶지 않고 개별로 남긴다", () => {
  const w = log("Warning · UNMATCHED_EMPLOYEE_EMAIL", "Step 2", "t1", "불일치");
  const e = log("Error · NATIVE_PROCESSING_FAILED", "Step 3", "t2", "실패");
  const s = summarizeLogs([log("Info · REVIEWED_PDF_SAVED"), w, e]);
  assert.deepEqual(s.problems, [w, e]);
  assert.equal(s.lines.length, 1);
});

test("기록이 없으면 빈 요약", () => {
  const s = summarizeLogs([]);
  assert.deepEqual([s.lines, s.problems, s.total], [[], [], 0]);
});
