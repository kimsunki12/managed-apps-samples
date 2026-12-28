import { appSource } from "./appSource.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { batchStatusLabel, elapsedTime, processingLogLabel, processingProgress } from "../src/data/processingProgress.ts";
import type { Run, Snapshot } from "../src/data/sharepoint.ts";

const run = (status: Run["status"], extra: Partial<Run> = {}): Run => ({
  id: 1, runId: "test-run", status, step: 0, error: "", manifest: [], ...extra,
});
const log = (code: string, severity = "Info"): Snapshot["logs"][number] => ({
  time: "2026-10-19T00:00:00Z", agent: "Step 4", action: `${severity} · ${code}`, detail: "", status: "done",
});

test("empty state and uploaded state do not fabricate completed steps", () => {
  assert.deepEqual(processingProgress(null, []).done, [false, false, false, false, false, false]);
  assert.deepEqual(processingProgress(run("Uploaded"), []).done, [false, false, false, false, false, false]);
});
test("queued means upload confirmed, not extraction started", () => {
  const progress = processingProgress(run("Queued"), []);
  assert.equal(progress.stage, 1);
  assert.deepEqual(progress.done, [true, false, false, false, false, false]);
  assert.match(progress.title, /시작 대기/);
});
test("running step 1 alone cannot show scoring or diagnosis complete", () => {
  const progress = processingProgress(run("Running", { step: 1 }), []);
  assert.deepEqual(progress.done, [true, true, false, false, false, false]);
  assert.equal(progress.stage, 2);
});
test("actual scoring receipt advances despite stale coarse server Step", () => {
  const progress = processingProgress(run("Running", { step: 1 }), [log("DETERMINISTIC_PROCESSING_COMPLETED")]);
  assert.deepEqual(progress.done, [true, true, true, false, false, false]);
  assert.equal(progress.stage, 3);
});
test("prepared artifacts are not persisted/published success", () => {
  const progress = processingProgress(run("Running", { step: 1 }), [log("PREPARED_ARTIFACTS_VERIFIED")]);
  assert.equal(progress.stage, 4);
  assert.equal(progress.done[4], false);
  assert.match(progress.detail, /아직/);
});
test("only exact successful log codes count as completion evidence", () => {
  for (const logs of [[log("PREPARED_ARTIFACTS_VERIFIED", "Error")], [log("PREPARED_ARTIFACTS_VERIFIED_EXTRA")]]) {
    assert.equal(processingProgress(run("Running", { step: 1 }), logs).stage, 2);
  }
});
test("AwaitingReview means automatic processing, not human review complete", () => {
  const progress = processingProgress(run("AwaitingReview", { step: 4 }), []);
  assert.deepEqual(progress.done, [true, true, true, true, true, false]);
  assert.match(progress.title, /검수 대기/);
});
test("completed does not imply mail or PDF delivery", () => {
  const progress = processingProgress(run("Completed", { step: 4 }), []);
  assert.ok(progress.done.every(Boolean));
  assert.match(progress.detail, /완료를 뜻하지/);
});
test("failed email and authentication errors have distinct explanations", () => {
  const email = processingProgress(run("Failed", { step: 1, error: "[UNMATCHED_EMPLOYEE_EMAIL] unmatched" }), []);
  assert.equal(email.tone, "error");
  assert.equal(email.stage, 2);
  assert.match(email.title, /이메일/);
  assert.equal(email.done[2], false);
  assert.match(processingProgress(run("Failed", { error: "UserAssertionExpired" }), []).title, /연결/);
  assert.match(processingProgress(run("Failed", { error: "other failure" }), []).title, /중단/);
});
test("failed partial upload does not pretend all originals were saved", () => {
  assert.equal(processingProgress(run("Failed"), []).stage, 0);
});
test("elapsed time uses server timestamps, clamps clock skew and handles missing data", () => {
  const start = "2026-10-19T00:00:00Z";
  assert.equal(elapsedTime(start, Date.parse(start) + 125000), "2분 5초");
  assert.equal(elapsedTime(start, Date.parse(start) - 1000), "0초");
  assert.equal(elapsedTime(undefined, Date.now()), "기록 없음");
  assert.equal(elapsedTime("invalid", Date.now()), "기록 확인 필요");
});
test("batch status is localized without hiding unfamiliar server states", () => {
  assert.equal(batchStatusLabel("Processing"), "처리 중");
  assert.equal(batchStatusLabel("Review"), "검수 대기");
  assert.equal(batchStatusLabel("unexpected"), "unexpected");
});
test("known milestones are readable while unfamiliar log codes remain visible", () => {
  assert.equal(processingLogLabel("Info · DETERMINISTIC_PROCESSING_COMPLETED"), "추출·정합성 검증·점수 계산 완료");
  assert.equal(processingLogLabel("Error · NEW_ERROR"), "Error · NEW_ERROR");
});
test("cancellation distinguishes pending acknowledgement from a canceled request", () => {
  assert.match(processingProgress(run("CancelRequested", { step: 1 }), []).title, /취소 진행 중/);
  assert.match(processingProgress(run("Cancelled", { workflowRunId: "native-execution", step: 1 }), []).detail, /종료는 지연/);
  assert.match(processingProgress(run("Cancelled"), []).detail, /시작 전에/);
  assert.match(processingProgress(run("Cancelled", { step: 1 }), []).detail, /처리가 시작된 뒤 취소/);
  assert.doesNotMatch(processingProgress(run("Cancelled", { step: 1 }), []).detail, /시작 전에/);
  assert.equal(batchStatusLabel("Cancelled"), "요청 취소");
});

const marker = () => log("APP_PROCESSING_STARTED");
test("앱이 처리한 회차의 처리 중 안내는 화면을 닫으면 멈춘다고 알린다", () => {
  const progress = processingProgress(run("Running", { step: 1 }), [marker()]);
  assert.match(progress.next, /닫으면 처리가 멈춥니다/);
  assert.doesNotMatch(progress.next, /서버 처리는 계속/);
  assert.equal(progress.stage, 2);
});
test("앱 회차는 점수 계산 뒤 AI 진단 작성 중으로 표시한다", () => {
  const progress = processingProgress(run("Running", { step: 2 }), [marker(), log("DETERMINISTIC_PROCESSING_COMPLETED")]);
  assert.match(progress.title, /AI 진단 작성 중/);
  assert.deepEqual(progress.done, [true, true, true, false, false, false]);
});
test("연결·AI 응답 문제로 멈춘 앱 회차는 잠시 멈춤으로 표시한다", () => {
  const paused = processingProgress(run("Running", { step: 2 }), [log("APP_CONNECTION_LOST", "Warning"), marker()]);
  assert.equal(paused.title, "처리가 잠시 멈춰 있습니다");
  assert.match(paused.next, /새 파일을 올리지 마세요/);
  const diagnosis = processingProgress(run("Running", { step: 2 }), [log("APP_DIAGNOSIS_UNAVAILABLE", "Warning"), marker()]);
  assert.equal(diagnosis.title, "처리가 잠시 멈춰 있습니다");
});
test("멈춤 경고가 있어도 표식이 없으면 옛 흐름 문구를 쓴다", () => {
  const progress = processingProgress(run("Running", { step: 1 }), [log("APP_CONNECTION_LOST", "Warning")]);
  assert.notEqual(progress.title, "처리가 잠시 멈춰 있습니다");
  assert.match(progress.next, /서버 처리는 계속/);
});
test("앱 회차의 취소 안내에는 Power Automate 이력 문구가 없다", () => {
  const progress = processingProgress(run("Cancelled", { step: 1 }), [marker()]);
  assert.match(progress.detail, /앱이 처리를 멈추고/);
  assert.doesNotMatch(progress.detail + progress.next, /Power Automate/);
  assert.match(progress.next, /새로 업로드/);
});
const inboxFile = { fileName: "a.xlsx", serverRelativePath: "/sites/x/CONTOSO/원천/2200-1/PM/a.xlsx", sha256: "", size: 1, id: "1" };
const runFolderFile = { ...inboxFile, serverRelativePath: "/sites/x/CONTOSO/runs/test-run/a.xlsx" };

test("취소 뒤 원본이 원천 폴더에 남아 있고 앱 처리가 켜져 있으면 표에서 다시 처리 시작하라고 안내한다(앱 취소)", () => {
  const progress = processingProgress(run("Cancelled", { step: 1, manifest: [inboxFile] }), [marker()], { restartFromInbox: true });
  assert.match(progress.next, /아래 표에서 분야를 체크하고 「처리 시작」을 누르세요/);
  assert.match(progress.next, /다시 올리지 않아도/);
  assert.doesNotMatch(progress.next, /원본을 새로 업로드하세요/);
});

test("취소 뒤 원본이 원천 폴더에 남아 있으면 처리 시작 전 취소(옛 경로 대기 중이던 Run)에도 같은 안내를 한다", () => {
  const progress = processingProgress(run("Cancelled", { manifest: [inboxFile] }), [], { restartFromInbox: true });
  assert.match(progress.detail, /처리 시작 전에 요청을 취소/);
  assert.match(progress.next, /아래 표에서 분야를 체크하고 「처리 시작」을 누르세요/);
  assert.match(progress.next, /재개하지 않습니다/);
});

test("취소 뒤 원본이 실행 폴더에만 있거나 앱 처리가 꺼져 있으면 기존 「새로 업로드」 안내를 유지한다", () => {
  for (const [label, target, options] of [
    ["원본 기록 없음", run("Cancelled", { step: 1 }), { restartFromInbox: true }],
    ["실행 폴더 사본", run("Cancelled", { step: 1, manifest: [runFolderFile] }), { restartFromInbox: true }],
    ["앱 처리 꺼짐", run("Cancelled", { step: 1, manifest: [inboxFile] }), { restartFromInbox: false }],
    ["옵션 없음", run("Cancelled", { step: 1, manifest: [inboxFile] }), undefined],
  ] as const) {
    const progress = processingProgress(target, [marker()], options);
    assert.match(progress.next, /원본을 새로 업로드하세요/, label);
    assert.doesNotMatch(progress.next, /「처리 시작」을 누르세요/, label);
  }
});

test("취소 외 상태의 안내는 옵션과 무관하다", () => {
  const options = { restartFromInbox: true };
  const target = run("Failed", { manifest: [inboxFile], error: "[X] 실패" });
  assert.deepEqual(processingProgress(target, [], options), processingProgress(target, []));
});

test("화면은 원본이 남아 있을 때 처리 시작 재실행을 안내한다(옛 취소 모달은 J68로 없어짐)", async () => {
  const { readFileSync } = await import("node:fs");
  const panel = readFileSync(new URL("../src/components/ProcessingStatus.tsx", import.meta.url), "utf8");
  assert.match(panel, /processingProgress\(uploading \? null : run, uploading \? \[\] : snapshot\?\.logs \?\? \[\], \{ restartFromInbox: appRunner\?\.available \?\? false \}\)/);
  const app = appSource();
  assert.doesNotMatch(app, /현재 처리를 취소할까요\?/);
  assert.doesNotMatch(app, /다시 처리하려면 원본을 새로 업로드해야 합니다/);
});

test("앱 처리 로그 코드는 읽기 쉬운 문구로 보인다", () => {
  assert.equal(processingLogLabel("Info · APP_PROCESSING_STARTED"), "앱 처리 시작 확인");
  assert.equal(processingLogLabel("Info · APP_CHUNK_SAVED"), "구간 결과 저장·확인 완료");
  assert.match(processingLogLabel("Warning · APP_CONNECTION_LOST"), /연결이 끊겨/);
  assert.match(processingLogLabel("Warning · APP_DIAGNOSIS_UNAVAILABLE"), /AI 진단/);
});
