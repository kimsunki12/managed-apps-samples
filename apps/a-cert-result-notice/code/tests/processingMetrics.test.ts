import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { processingMetrics } from "../src/domain/processingMetrics.ts";

const T0 = "2026-11-06T02:00:00Z";
const at = (iso: string) => Date.parse(iso);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const snap = (run: Record<string, unknown> | null, people = 22, activeRunId = "R1"): any => ({
  batch: { id: "2026-1-SW(WEB)", activeRunId },
  run: run && { runId: "R1", status: "AwaitingReview", step: 4, error: "", manifest: new Array(13).fill({}), createdAt: T0, ...run },
  candidates: new Array(people).fill({}), logs: [],
});

test("검수 대기: 처리 인원은 공개 결과 인원, 처리 소요는 시작부터 자동 처리 끝(FinishedAt)까지", () => {
  const m = processingMetrics(snap({ finishedAt: "2026-11-06T02:06:51Z" }), at("2026-11-06T05:00:00Z"));
  assert.deepEqual(m, { people: "22명", durationLabel: "처리 소요", duration: "6분 51초" });
});

test("검수 확정(Completed) 뒤에도 담당자 검수 시간은 더하지 않는다", () => {
  const m = processingMetrics(snap({ status: "Completed", finishedAt: "2026-11-06T02:06:51Z" }), at("2026-11-07T09:00:00Z"));
  assert.equal(m.duration, "6분 51초");
  assert.equal(m.people, "22명");
});

test("진행 중: 지금까지 걸린 시간을 보이고, 아직 공개 전이라 인원은 「-」", () => {
  const m = processingMetrics(snap({ status: "Running", step: 2 }, 22, "R0"), at("2026-11-06T02:03:05Z"));
  assert.deepEqual(m, { people: "-", durationLabel: "처리 소요(지금까지)", duration: "3분 5초" });
});

test("모르는 값은 지어내지 않고 「-」: 종료 시각 없음 · 시작 시각 없음 · 다른 실행의 결과 · 실패 · 실행 없음", () => {
  assert.equal(processingMetrics(snap({}), at(T0) + 999_000).duration, "-", "끝났는데 FinishedAt이 없음");
  assert.equal(processingMetrics(snap({ createdAt: undefined, finishedAt: "2026-11-06T02:06:51Z" }), 0).duration, "-");
  assert.equal(processingMetrics(snap({ status: "Running", createdAt: "bad" }), at(T0)).duration, "-");
  assert.equal(processingMetrics(snap({ finishedAt: "2026-11-06T02:06:51Z" }, 22, "OLD"), 0).people, "-", "성적표가 이전 실행 결과면 이번 인원이 아니다");
  const failed = processingMetrics(snap({ status: "Failed", finishedAt: "2026-11-06T02:01:00Z" }, 22, "OLD"), 0);
  assert.deepEqual(failed, { people: "-", durationLabel: "처리 소요", duration: "1분 0초" });
  assert.equal(processingMetrics(snap({ finishedAt: "2026-11-06T02:06:51Z" }, 0), 0).people, "-");
  assert.deepEqual(processingMetrics(null, 0), { people: "-", durationLabel: "처리 소요(지금까지)", duration: "-" });
});

test("카드는 「저장 원본」 대신 「처리 인원」을, 「요청 소요」 대신 「처리 소요」를 보인다", () => {
  const card = readFileSync(new URL("../src/components/ProcessingStatus.tsx", import.meta.url), "utf8");
  assert.match(card, /<dt>처리 인원<\/dt><dd>\{metrics\.people\}<\/dd>/);
  assert.match(card, /<dt>\{metrics\.durationLabel\}<\/dt><dd>\{metrics\.duration\}<\/dd>/);
  assert.doesNotMatch(card, /저장 원본|요청 소요|요청 후 경과/);
});
