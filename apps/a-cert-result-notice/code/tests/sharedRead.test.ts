import { test } from "node:test";
import assert from "node:assert/strict";
import { createSharedRead } from "../src/domain/sharedRead.ts";

test("읽는 중인 같은 키는 한 번만 읽고 함께 기다린다", async () => {
  let calls = 0;
  let release!: (v: string) => void;
  const shared = createSharedRead((key: string) => { calls += 1; return new Promise<string>(resolve => { release = resolve; }); }, { ttlMs: 1000 });
  const a = shared("y1");
  const b = shared("y1");
  assert.equal(calls, 1);
  release("값");
  assert.deepEqual(await Promise.all([a, b]), ["값", "값"]);
});

test("끝난 결과는 keep이 참일 때만 ttl 동안 다시 쓴다", async () => {
  let now = 0;
  let calls = 0;
  const shared = createSharedRead(async (key: string) => ({ key, warnings: calls++ ? ["경고"] : [] }), { ttlMs: 1000, now: () => now, keep: v => !v.warnings.length });
  await shared("y1");
  now = 500;
  await shared("y1");
  assert.equal(calls, 1);
  now = 1500;
  const third = await shared("y1");
  assert.equal(calls, 2);
  assert.deepEqual(third.warnings, ["경고"]);
  await shared("y1");
  assert.equal(calls, 3, "경고가 있는 결과는 기억하지 않아 다음 호출이 다시 읽는다");
});

test("ttl 0이면 읽는 중인 것만 합치고, 끝난 읽기는 매번 다시 읽는다", async () => {
  let calls = 0;
  const shared = createSharedRead(async (key: string) => `${key}:${++calls}`, { ttlMs: 0 });
  const [a, b] = await Promise.all([shared("y1"), shared("y1")]);
  assert.equal(a, b);
  assert.equal(calls, 1);
  assert.equal(await shared("y1"), "y1:2");
  assert.equal(calls, 2);
});

test("실패한 읽기는 기억하지 않고, 키마다 따로 읽는다", async () => {
  let calls = 0;
  const shared = createSharedRead(async (key: string) => { calls += 1; if (calls === 1) throw new Error("실패"); return key; }, { ttlMs: 1000 });
  await assert.rejects(() => shared("y1"), /실패/);
  assert.equal(await shared("y1"), "y1");
  assert.equal(calls, 2);
  assert.equal(await shared("y2"), "y2");
  assert.equal(calls, 3);
  assert.equal(await shared("y2"), "y2");
  assert.equal(calls, 3);
});
