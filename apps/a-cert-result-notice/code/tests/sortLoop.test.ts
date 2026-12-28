import { test } from "node:test";
import assert from "node:assert/strict";
import { createSortLoop, type SortLoopTimers } from "../src/pipeline/sortLoop.ts";
import type { SortReport } from "../src/pipeline/intakeMove.ts";

const REPORT: SortReport = { items: [], moved: 1, waiting: 0, refused: 0, failed: 0, deferredMs: null, stopped: false, mtimeChanged: 0 };

function fakeTimers() {
  const ticks: (() => void)[] = [];
  let cleared = 0;
  const timers: SortLoopTimers = { every: callback => { ticks.push(callback); return () => { cleared += 1; }; } };
  return { timers, tick: () => ticks.forEach(callback => callback()), get cleared() { return cleared; } };
}

test("타이머가 울리면 한 번 돌고 결과를 알린다", async () => {
  const clock = fakeTimers();
  const reports: SortReport[] = [];
  let calls = 0;
  const loop = createSortLoop({ timers: clock.timers, sort: async () => { calls += 1; return REPORT; }, onReport: report => reports.push(report) });
  clock.tick();
  await loop.trigger();
  assert.equal(calls, 1);
  assert.equal(reports.length, 1);
  loop.stop();
});

test("돌고 있는 동안 또 눌러도 겹쳐 돌지 않고 같은 결과를 받는다", async () => {
  const clock = fakeTimers();
  let release!: () => void;
  let calls = 0;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const busy: boolean[] = [];
  const loop = createSortLoop({ timers: clock.timers, onBusy: value => busy.push(value), sort: async () => { calls += 1; await gate; return REPORT; } });
  const first = loop.trigger();
  clock.tick();
  const second = loop.trigger();
  assert.equal(loop.running, true);
  release();
  assert.equal(await first, REPORT);
  assert.equal(await second, REPORT);
  assert.equal(calls, 1);
  assert.deepEqual(busy, [true, false]);
  assert.equal(loop.running, false);
  loop.stop();
});

test("정리가 실패해도 루프는 살아 있고 오류를 알린다", async () => {
  const clock = fakeTimers();
  const errors: unknown[] = [];
  let fail = true;
  const loop = createSortLoop({ timers: clock.timers, onError: error => errors.push(error), sort: async () => { if (fail) throw new Error("연결 끊김"); return REPORT; } });
  assert.equal(await loop.trigger(), null);
  assert.equal(errors.length, 1);
  fail = false;
  assert.equal(await loop.trigger(), REPORT);
  loop.stop();
});

test("멈춘 뒤에는 돌지도 알리지도 않는다", async () => {
  const clock = fakeTimers();
  let calls = 0;
  const reports: SortReport[] = [];
  const loop = createSortLoop({ timers: clock.timers, sort: async () => { calls += 1; return REPORT; }, onReport: report => reports.push(report) });
  loop.stop();
  assert.equal(clock.cleared, 1);
  assert.equal(await loop.trigger(), null);
  assert.equal(calls, 0);
  assert.equal(reports.length, 0);
});

test("돌던 중에 멈추면 끝난 결과를 화면에 알리지 않는다", async () => {
  const clock = fakeTimers();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const reports: SortReport[] = [];
  const loop = createSortLoop({ timers: clock.timers, sort: async () => { await gate; return REPORT; }, onReport: report => reports.push(report) });
  const pending = loop.trigger();
  loop.stop();
  release();
  await pending;
  assert.equal(reports.length, 0);
});

test("조용한 시간 옵션을 그대로 넘긴다(방금 올린 묶음은 0)", async () => {
  const clock = fakeTimers();
  const seen: (number | undefined)[] = [];
  const loop = createSortLoop({ timers: clock.timers, sort: async options => { seen.push(options.quietMs); return REPORT; } });
  await loop.trigger({ quietMs: 0 });
  await loop.trigger();
  assert.deepEqual(seen, [0, undefined]);
  loop.stop();
});

test("이 탭이 처리 중이거나 탭이 숨었거나 429로 멈춘 동안(canAutoRun false)은 타이머 차례를 건너뛰고, 「지금 정리」는 돈다 (J94)", async () => {
  const clock = fakeTimers();
  let allowed = false;
  let calls = 0;
  const loop = createSortLoop({ timers: clock.timers, canAutoRun: () => allowed, sort: async () => { calls += 1; return REPORT; } });
  clock.tick();
  clock.tick();
  assert.equal(loop.running, false);
  assert.equal(calls, 0, "자동 차례는 건너뛴다");
  await loop.trigger();
  assert.equal(calls, 1, "사람이 누른 정리는 막지 않는다");
  allowed = true;
  clock.tick();
  await loop.trigger();
  assert.equal(calls, 2, "다시 열리면 자동 차례가 돈다(겹친 trigger는 같은 결과를 받는다)");
  loop.stop();
});
