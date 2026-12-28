import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BATCH_LIST_POLL_MS, BUSY_ELSEWHERE_POLL_MS, IDLE_POLL_MS, MANUAL_REFRESH_COOLDOWN_MS, THROTTLE_TITLE, agoText, canManualRefresh, gateOf,
  gatedClock, gatedInterval, gatedTimers, ownKeysFinished, ownRunOf, pollInterval, readOnOwnChange, remainText, throttleDetail,
} from "../src/domain/pollPlan.ts";
import { PAUSE_MS, createThrottleSignal, type VisibilityDoc } from "../src/domain/throttleSignal.ts";
import { OTHER_FIELDS_BUSY_POLL_MS, OTHER_FIELDS_POLL_MS } from "../src/data/groupPoll.ts";

function fakeDoc() {
  const listeners = new Set<() => void>();
  const state = { hidden: false };
  const doc: VisibilityDoc & { set(hidden: boolean): void } = {
    get hidden() { return state.hidden; },
    addEventListener: (_: "visibilitychange", listener: () => void) => { listeners.add(listener); },
    removeEventListener: (_: "visibilitychange", listener: () => void) => { listeners.delete(listener); },
    set(hidden: boolean) { state.hidden = hidden; for (const listener of [...listeners]) listener(); },
  };
  return doc;
}

// 진짜 타이머 없이 시간을 앞으로 돌리는 시계
function fakeClock() {
  let at = 0;
  const due: { fn: () => void; when: number; live: boolean }[] = [];
  const clock = {
    now: () => at,
    schedule: (fn: () => void, ms: number) => { const entry = { fn, when: at + ms, live: true }; due.push(entry); return entry; },
    cancel: (handle: unknown) => { if (handle) (handle as { live: boolean }).live = false; },
    advance(ms: number) {
      const end = at + ms;
      for (;;) {
        const next = due.filter(d => d.live && d.when <= end).sort((a, b) => a.when - b.when)[0];
        if (!next) break;
        at = next.when;
        next.live = false;
        next.fn();
      }
      at = end;
    },
  };
  return clock;
}

function world() {
  const clock = fakeClock();
  const doc = fakeDoc();
  const signal = createThrottleSignal({ now: clock.now, doc, schedule: clock.schedule, cancel: clock.cancel });
  const base = { schedule: clock.schedule, cancel: clock.cancel };
  return { clock, doc, signal, gate: gateOf(signal), base };
}

test("간격: 이 탭이 처리 중이면 주기 조회 없음, 다른 곳에서 처리 중이면 15초, 쉬면 60초, 숨김 · 멈춤이면 없음 (J94)", () => {
  assert.equal(pollInterval({ ownProcessing: true, processingElsewhere: true }), null);
  assert.equal(pollInterval({ ownProcessing: false, processingElsewhere: true }), 15_000);
  assert.equal(pollInterval({ ownProcessing: false, processingElsewhere: false }), 60_000);
  assert.equal(pollInterval({ ownProcessing: false, processingElsewhere: true, hidden: true }), null);
  assert.equal(pollInterval({ ownProcessing: false, processingElsewhere: false, paused: true }), null);
  assert.equal(BUSY_ELSEWHERE_POLL_MS, 15_000);
  assert.equal(IDLE_POLL_MS, 60_000);
  assert.equal(BATCH_LIST_POLL_MS, 30_000);
  assert.equal(OTHER_FIELDS_POLL_MS, 60_000, "같은 묶음 다른 분야도 60초");
  assert.equal(OTHER_FIELDS_BUSY_POLL_MS, 15_000, "다른 곳에서 처리 중인 분야만 15초");
});

test("이 탭의 처리: 대기 · 시작 · 실행 중은 모두 내 처리, 끝나면 아니다. 시작(Run 생김) · 끝에서만 1번 읽는다", () => {
  const none = ownRunOf(undefined);
  const queued = ownRunOf({ phase: "queued" });
  const running = ownRunOf({ phase: "running", runId: "R1" });
  const done = ownRunOf({ phase: "done", runId: "R1" });
  assert.deepEqual([none.active, queued.active, running.active, done.active], [false, true, true, false]);
  assert.equal(readOnOwnChange(none, queued), false, "대기만으로는 읽지 않는다");
  assert.equal(readOnOwnChange(queued, running), true, "Run이 생기면 1번");
  assert.equal(readOnOwnChange(running, { ...running }), false, "진행 중 변화로는 읽지 않는다");
  assert.equal(readOnOwnChange(running, done), true, "끝나면 1번");
  assert.equal(readOnOwnChange(done, done), false);
  assert.equal(ownKeysFinished(["a", "b"], ["a", "b"]), false);
  assert.equal(ownKeysFinished(["a", "b"], ["b"]), true);
  assert.equal(ownKeysFinished([], ["a"]), false);
});

test("탭이 숨은 동안은 자동 조회를 하지 않고, 다시 보이면 정확히 1번 읽은 뒤 간격을 다시 센다", () => {
  const { clock, doc, gate, base } = world();
  let reads = 0;
  const stop = gatedInterval(() => { reads += 1; }, 60_000, gate, base);
  clock.advance(60_000);
  assert.equal(reads, 1);
  doc.set(true);
  clock.advance(60_000 * 5);
  assert.equal(reads, 1, "숨은 동안 0번");
  doc.set(false);
  assert.equal(reads, 2, "보이면 1번");
  doc.set(true); doc.set(false);
  assert.equal(reads, 2, "밀린 것이 없으면 더 읽지 않는다");
  clock.advance(59_999);
  assert.equal(reads, 2);
  clock.advance(1);
  assert.equal(reads, 3, "그 뒤로는 다시 60초마다");
  stop();
  clock.advance(60_000 * 3);
  assert.equal(reads, 3, "멈춘 뒤에는 읽지 않는다");
});

test("429를 받으면 2분 동안 자동 조회를 멈추고, 멈춤이 끝나면 1번 읽는다. 숨김과 겹치면 둘 다 풀려야 읽는다", () => {
  const { clock, doc, signal, gate, base } = world();
  let reads = 0;
  const timers = gatedTimers(gate, base);
  timers.schedule(() => { reads += 1; }, 15_000);
  signal.report("sharepoint");
  clock.advance(15_000);
  assert.equal(reads, 0, "멈춘 동안 울린 조회는 미룬다");
  doc.set(true);
  clock.advance(PAUSE_MS);
  assert.equal(reads, 0, "멈춤이 끝나도 탭이 숨어 있으면 읽지 않는다");
  doc.set(false);
  assert.equal(reads, 1, "보이면 1번");

  timers.schedule(() => { reads += 1; }, 1_000);
  signal.report("sharepoint");
  clock.advance(1_000);
  doc.set(true); doc.set(false);
  assert.equal(reads, 1, "보여도 멈춤 중이면 읽지 않는다");
  clock.advance(PAUSE_MS);
  assert.equal(reads, 2, "멈춤이 끝나면 1번");
  clock.advance(PAUSE_MS);
  assert.equal(reads, 2);
});

test("취소한 조회는 문이 열려도 읽지 않는다", () => {
  const { clock, doc, gate, base } = world();
  let reads = 0;
  const timers = gatedTimers(gate, base);
  const handle = timers.schedule(() => { reads += 1; }, 5_000);
  doc.set(true);
  clock.advance(5_000);
  timers.cancel(handle);
  doc.set(false);
  assert.equal(reads, 0);
});

test("수동 새로고침은 멈춤 중에도 된다: 읽는 중이거나 방금(5초 안) 눌렀을 때만 막는다", () => {
  const { signal, clock } = world();
  signal.report("sharepoint");
  assert.equal(signal.canAutoPoll(), false);
  assert.equal(canManualRefresh({ loading: false, lastClickAt: null, now: clock.now() }), true, "멈춤 중에도 1번은 읽는다");
  assert.equal(canManualRefresh({ loading: true, lastClickAt: null, now: clock.now() }), false);
  assert.equal(canManualRefresh({ loading: false, lastClickAt: 0, now: MANUAL_REFRESH_COOLDOWN_MS - 1 }), false);
  assert.equal(canManualRefresh({ loading: false, lastClickAt: 0, now: MANUAL_REFRESH_COOLDOWN_MS }), true);
});

test("사용자가 시작한 일을 기다리는 시계: 숨김 · 멈춤 동안은 다음 조회를 미루고 그 시간은 기다린 시간에 넣지 않는다", async () => {
  const { clock, doc, gate } = world();
  const base = { sleep: (ms: number) => new Promise<void>(resolve => { clock.schedule(resolve, ms); }), now: clock.now };
  const waited = gatedClock(gate, base);
  const flush = async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); };
  let woke = false;
  const sleeping = waited.sleep(10_000).then(() => { woke = true; });
  doc.set(true);
  clock.advance(10_000); await flush();
  clock.advance(50_000); await flush();
  assert.equal(woke, false, "숨은 동안은 다음 조회를 하지 않는다");
  doc.set(false);
  await sleeping;
  assert.equal(woke, true, "보이면 이어서 조회한다");
  assert.equal(clock.now(), 60_000);
  assert.equal(waited.now(), 10_000, "숨어 있던 50초는 제한 시간에 넣지 않는다");
});

test("안내 글: 마지막 확인 n초 전 · 429 띠", () => {
  assert.equal(agoText(0), "0초 전");
  assert.equal(agoText(42_900), "42초 전");
  assert.equal(agoText(125_000), "2분 전");
  assert.equal(remainText(120_000), "2분");
  assert.equal(remainText(95_200), "1분 36초");
  assert.equal(remainText(4_100), "5초");
  assert.equal(THROTTLE_TITLE, "요청이 많아 잠시 멈췄습니다");
  assert.equal(throttleDetail(90_000), "1분 30초 뒤 자동으로 다시 확인합니다. 지금 확인하려면");
});
