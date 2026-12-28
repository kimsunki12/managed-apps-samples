// 「N초 경과」 시계 (J90). CDX에서 20초쯤 걸린 개별 PDF가 「4761초 경과」로 보였다: 벽시계(Date.now)가 작업 중에 뛰면 경과가 그만큼 커진다.
// 경과는 단조 시계로 재고 작업마다 새로 시작하는지 가짜 시계로 확인하고, useAppModel이 그 길을 쓰는지 글로 확인한다
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { elapsedSeconds, monotonicNow, startElapsedJob } from "../src/domain/elapsedClock.ts";

/** 가짜 시계: mono는 실제로 흐른 시간만, wall은 시각 맞춤으로 뛸 수 있다 */
function fakeClocks() {
  let mono = 5_000, wall = Date.UTC(2026, 10, 10, 9, 0, 0);
  return {
    mono: () => mono,
    wall: () => wall,
    pass(ms: number) { mono += ms; wall += ms; },
    jumpWall(ms: number) { wall += ms; },
  };
}

test("벽시계가 4741초 앞으로 뛰어도 20초 작업은 20초로 보인다(예전 Date.now 계산은 4761초)", () => {
  const c = fakeClocks();
  const job = startElapsedJob(c.mono);
  const wallStart = c.wall();
  c.pass(7_000);
  c.jumpWall(4_741_000);
  c.pass(13_400);
  assert.equal(elapsedSeconds(job.startedAt, c.mono()), 20);
  assert.equal(Math.floor((c.wall() - wallStart) / 1000), 4761, "예전 계산(벽시계)이면 CDX에서 본 숫자");
});

test("벽시계가 뒤로 가도(시각 맞춤) 경과는 음수 · 이상한 값이 되지 않는다", () => {
  assert.equal(elapsedSeconds(10_000, 9_000), 0);
  assert.equal(elapsedSeconds(10_000, 10_999), 0);
  assert.equal(elapsedSeconds(10_000, 11_000), 1);
  assert.equal(elapsedSeconds(Number.NaN, 11_000), 0);
  assert.equal(elapsedSeconds(10_000, Number.POSITIVE_INFINITY), 0);
});

test("작업마다 시작 시각을 새로 잡는다: 앞 작업이 79분 전에 시작했어도 새 작업은 0초부터", () => {
  const c = fakeClocks();
  const first = startElapsedJob(c.mono);
  c.pass(4_761_000);
  assert.equal(elapsedSeconds(first.startedAt, c.mono()), 4761);
  const second = startElapsedJob(c.mono);
  assert.equal(elapsedSeconds(second.startedAt, c.mono()), 0);
  c.pass(20_500);
  assert.equal(elapsedSeconds(second.startedAt, c.mono()), 20);
});

test("monotonicNow는 performance.now(페이지를 연 뒤 흐른 시간)를 쓴다 — 벽시계 값이 아니다", () => {
  const a = monotonicNow();
  const b = monotonicNow();
  assert.ok(b >= a);
  assert.ok(Math.abs(a - performance.now()) < 1_000);
  assert.ok(a < Date.now() / 2, "벽시계(1970년부터 ms)보다 훨씬 작다");
});

test("useAppModel: PDF 경과는 작업(pdfJob)마다 단조 시계로 재고, 밖에서 경과 값을 바꾸는 길이 없다 · 일괄 생성 시계도 단조 시계", () => {
  const model = readFileSync(new URL("../src/screens/useAppModel.tsx", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
  const timer = model.slice(model.indexOf("const [pdfJob, setPdfJob]"), model.indexOf("const [bulk, setBulk]"));
  assert.ok(timer.length > 0, "PDF 경과 시계 블록");
  assert.doesNotMatch(timer, /Date\.now/, "경과에 벽시계를 쓰지 않는다");
  assert.match(timer, /elapsedSeconds\(pdfJob\.startedAt, monotonicNow\(\)\)/);
  assert.match(timer, /\}, \[pdfJob\]\);/, "작업이 바뀔 때마다 0초부터 다시");
  assert.doesNotMatch(model, /\[!!pdfProgress\]/, "진행 글자가 이어져도 이전 시작 시각을 쓰던 예전 조건은 없다");

  const handle = model.slice(model.indexOf("async function handlePdf"), model.indexOf("async function handleBulkPdf"));
  assert.ok(handle.indexOf("setPdfJob(startElapsedJob())") >= 0 && handle.indexOf("setPdfJob(startElapsedJob())") < handle.indexOf("setPdfProgress("), "진행 글자보다 먼저 새 작업 시작");
  assert.match(handle.slice(handle.indexOf("finally")), /setPdfJob\(null\)/, "끝나면(성공 · 실패 모두) 작업을 지운다");

  assert.equal(model.match(/setPdfElapsed/g)?.length, 3, "선언 · 0으로 · 타이머 안에서만 (밖으로 내보내지 않는다)");
  assert.doesNotMatch(model, /^\s*setPdfElapsed,\s*$/m);
  assert.match(model, /setBulkClock\(monotonicNow\(\)\)/);
  assert.match(model, /now: monotonicNow,/);
  assert.doesNotMatch(model, /setBulkClock\(Date\.now\(\)\)|now: Date\.now,/);
});
