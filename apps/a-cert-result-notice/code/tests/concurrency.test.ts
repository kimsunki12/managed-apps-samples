import assert from "node:assert/strict";
import test from "node:test";
import { createConcurrencyLimit, LIMIT_STORAGE_KEY, RAISE_AFTER_MS, readLimitOverride, THROTTLE_DEBOUNCE_MS, type LimitChange } from "../src/pipeline/concurrency.ts";

function fakeClock() {
  let at = 0;
  const pending = new Map<number, { fn: () => void; due: number }>();
  let next = 1;
  return {
    now: () => at,
    schedule: (fn: () => void, ms: number) => { const id = next++; pending.set(id, { fn, due: at + ms }); return id; },
    cancel: (id: unknown) => { pending.delete(id as number); },
    pending: () => pending.size,
    advance(ms: number) {
      at += ms;
      for (const [id, item] of [...pending].sort((a, b) => a[1].due - b[1].due)) {
        if (item.due <= at && pending.has(id)) { pending.delete(id); item.fn(); }
      }
    },
  };
}

test("429는 30초 안에 몰려 와도 한 번만 줄이고, 최소 1 아래로는 줄이지 않는다", () => {
  const clock = fakeClock();
  const limiter = createConcurrencyLimit(clock);
  const changes: LimitChange[] = [];
  limiter.subscribe(change => changes.push(change));
  assert.equal(limiter.limit(), 4);
  limiter.throttled("sharepoint");
  clock.advance(10_000);
  limiter.throttled("sharepoint");
  limiter.throttled("ai");
  assert.equal(limiter.limit(), 3, "30초 안의 429는 한 번만 센다");
  for (let i = 0; i < 5; i++) { clock.advance(THROTTLE_DEBOUNCE_MS); limiter.throttled("sharepoint"); }
  assert.equal(limiter.limit(), 1);
  assert.deepEqual(changes.map(change => `${change.from}->${change.to}`), ["4->3", "3->2", "2->1"]);
  assert.equal(changes[0].source, "sharepoint");
  limiter.dispose();
});

test("429 없이 3분마다 하나씩 되돌려 최대까지만 올리고, 중간의 429는 되돌리기 시계를 다시 잰다", () => {
  const clock = fakeClock();
  const limiter = createConcurrencyLimit(clock);
  limiter.throttled("sharepoint");
  clock.advance(THROTTLE_DEBOUNCE_MS);
  limiter.throttled("sharepoint");
  assert.equal(limiter.limit(), 2);
  clock.advance(RAISE_AFTER_MS - 1);
  limiter.throttled("ai"); // 30초가 지났으니 또 줄이고, 되돌리기 시계는 이때부터 다시 잰다
  assert.equal(limiter.limit(), 1);
  clock.advance(RAISE_AFTER_MS - 1);
  assert.equal(limiter.limit(), 1, "마지막 429에서 3분이 안 됐다");
  clock.advance(1);
  assert.equal(limiter.limit(), 2);
  clock.advance(RAISE_AFTER_MS);
  clock.advance(RAISE_AFTER_MS);
  assert.equal(limiter.limit(), 4);
  assert.equal(clock.pending(), 0, "최대에 닿으면 더 잴 것이 없다");
  clock.advance(RAISE_AFTER_MS);
  assert.equal(limiter.limit(), 4);
});

test("측정용 스위치: localStorage에 1~4 정수가 있으면 그 값을 상한·시작값으로 쓰고, 아니면 4", () => {
  const storage = (value: string | null) => ({ getItem: (key: string) => (key === LIMIT_STORAGE_KEY ? value : null) });
  assert.equal(readLimitOverride(storage("2")), 2);
  assert.equal(readLimitOverride(storage("1")), 1);
  for (const bad of ["0", "5", "x", "2.5", "", null]) assert.equal(readLimitOverride(storage(bad)), 4, String(bad));
  assert.equal(readLimitOverride({ getItem: () => { throw new Error("blocked"); } }), 4);
  assert.equal(readLimitOverride(undefined), 4);
  const limiter = createConcurrencyLimit({ max: readLimitOverride(storage("2")), ...fakeClock() });
  assert.equal(limiter.max, 2);
  assert.equal(limiter.limit(), 2);
});
