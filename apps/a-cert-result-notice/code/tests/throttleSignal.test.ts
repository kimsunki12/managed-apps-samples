import { test } from "node:test";
import assert from "node:assert/strict";
import { PAUSE_MS, createThrottleSignal, type VisibilityDoc } from "../src/domain/throttleSignal.ts";

function fakeDoc() {
  const listeners = new Set<() => void>();
  const state = { hidden: false };
  const doc: VisibilityDoc & { set(hidden: boolean): void; readonly listeners: number } = {
    get hidden() { return state.hidden; },
    addEventListener: (_: "visibilitychange", listener: () => void) => { listeners.add(listener); },
    removeEventListener: (_: "visibilitychange", listener: () => void) => { listeners.delete(listener); },
    set(hidden: boolean) { state.hidden = hidden; for (const listener of [...listeners]) listener(); },
    get listeners() { return listeners.size; },
  };
  return doc;
}

function fakeClock() {
  let at = 0;
  const due: { fn: () => void; when: number; live: boolean }[] = [];
  return {
    now: () => at,
    schedule: (fn: () => void, ms: number) => { const entry = { fn, when: at + ms, live: true }; due.push(entry); return entry; },
    cancel: (handle: unknown) => { (handle as { live: boolean }).live = false; },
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
}

test("429를 받으면 2분 동안 자동 조회를 멈추고, 끝나면 onResume을 1번 부른다 (J94)", () => {
  const clock = fakeClock();
  const signal = createThrottleSignal({ now: clock.now, doc: fakeDoc(), schedule: clock.schedule, cancel: clock.cancel });
  let resumed = 0;
  const events: number[] = [];
  signal.onResume(() => { resumed += 1; });
  signal.subscribe(event => events.push(event.pausedUntil));
  assert.equal(PAUSE_MS, 120_000);
  assert.equal(signal.canAutoPoll(), true);
  signal.report("sharepoint");
  assert.deepEqual(events, [120_000]);
  assert.equal(signal.paused(), true);
  assert.equal(signal.canAutoPoll(), false);
  clock.advance(60_000);
  signal.report("sharepoint");
  assert.equal(signal.pausedUntil(), 180_000, "다시 429면 그때부터 2분");
  clock.advance(119_999);
  assert.equal(resumed, 0);
  assert.equal(signal.canAutoPoll(), false);
  clock.advance(1);
  assert.equal(resumed, 1, "멈춤이 끝나면 1번");
  assert.equal(signal.paused(), false);
  assert.equal(signal.pausedUntil(), 0);
  assert.equal(signal.canAutoPoll(), true);
  clock.advance(PAUSE_MS * 3);
  assert.equal(resumed, 1, "그 뒤로는 부르지 않는다");
});

test("탭이 숨으면 자동 조회를 하지 않고, 다시 보이면 onVisible을 부른다", () => {
  const clock = fakeClock();
  const doc = fakeDoc();
  const signal = createThrottleSignal({ now: clock.now, doc, schedule: clock.schedule, cancel: clock.cancel });
  let visible = 0;
  const off = signal.onVisible(() => { visible += 1; });
  doc.set(true);
  assert.equal(signal.hidden(), true);
  assert.equal(signal.canAutoPoll(), false);
  assert.equal(visible, 0, "숨을 때는 부르지 않는다");
  doc.set(false);
  assert.equal(visible, 1);
  assert.equal(signal.canAutoPoll(), true);
  off();
  assert.equal(doc.listeners, 0);
});
