import { test } from "node:test";
import assert from "node:assert/strict";
import { startGroupPoll } from "../src/data/groupPoll.ts";
import { SnapshotMovedError } from "../src/domain/snapshotRetry.ts";
import type { BatchRound, CandidateRecord } from "../src/data/store.ts";

const batch = (id: string, status = "Review", extra: Partial<BatchRound> = {}): BatchRound => {
  const [year, round] = id.split("-");
  return { id, year: Number(year), round: Number(round) as 1 | 2, examDate: "", status, totalCandidates: 0, ...extra };
};
const snapshotOf = (key: string, status = "Review") => ({ batch: batch(key, status, { activeRunId: `R-${key}` }), run: { runId: `R-${key}`, status: "AwaitingReview" }, candidates: [] as CandidateRecord[] });

function harness(options: { others: () => BatchRound[]; load: (key: string) => Promise<ReturnType<typeof snapshotOf>>; movedQuiet?: number; initialDelayMs?: number; isLoaded?: (key: string) => boolean; isOwn?: (key: string) => boolean; now?: () => number; concurrency?: number }) {
  const scheduled: { run: () => void; ms: number; live: boolean }[] = [];
  const loaded: string[] = [];
  const failures: Record<string, string>[] = [];
  const stop = startGroupPoll({
    roundKey: "2220-1",
    getOthers: options.others,
    load: options.load,
    onLoaded: key => { loaded.push(key); },
    onFailures: next => { failures.push(next); },
    movedQuiet: options.movedQuiet,
    initialDelayMs: options.initialDelayMs,
    isLoaded: options.isLoaded,
    isOwn: options.isOwn,
    now: options.now,
    concurrency: options.concurrency,
    schedule: (run, ms) => { const entry = { run, ms, live: true }; scheduled.push(entry); return entry; },
    cancel: handle => { (handle as { live: boolean }).live = false; },
  });
  const flush = async () => { for (let i = 0; i < 20; i += 1) await new Promise(resolve => setImmediate(resolve)); };
  const next = async () => { const entry = scheduled.filter(s => s.live).pop(); assert.ok(entry, "다음 읽기가 예약돼 있어야 한다"); entry.live = false; entry.run(); await flush(); return entry; };
  return { scheduled, loaded, failures, stop, flush, next };
}

test("다른 분야만 읽고, 쉬는 분야는 60초 · 다른 곳에서 처리 중인 분야가 있으면 15초 뒤에 다시 읽는다 (J94)", async () => {
  let status = "Review";
  const calls: string[] = [];
  const h = harness({ others: () => [batch("2220-1-PM", status)], load: async key => { calls.push(key); return snapshotOf(key, status); } });
  await h.flush();
  assert.deepEqual(calls, ["2220-1-PM"]);
  assert.deepEqual(h.loaded, ["2220-1-PM"]);
  assert.equal(h.scheduled.at(-1)!.ms, 60000);
  status = "Processing";
  const entry = await h.next();
  assert.equal(entry.ms, 60000);
  assert.equal(h.scheduled.at(-1)!.ms, 15000);
  h.stop();
});

test("읽을 분야가 없으면 읽지 않고 오류 표시를 비운다", async () => {
  const calls: string[] = [];
  const h = harness({ others: () => [], load: async key => { calls.push(key); return snapshotOf(key); } });
  await h.flush();
  assert.deepEqual(calls, []);
  assert.deepEqual(h.failures.at(-1), {});
  h.stop();
});

test("실행이 바뀐 일시 불일치는 몇 번까지 알리지 않고 2초 뒤 다시 읽는다", async () => {
  let attempts = 0;
  const h = harness({ others: () => [batch("2220-1-PM")], movedQuiet: 2, load: async key => { attempts += 1; if (attempts <= 3) throw new SnapshotMovedError(); return snapshotOf(key); } });
  await h.flush();
  assert.deepEqual(h.failures.at(-1), {}, "첫 번째는 조용히 넘어간다");
  assert.equal(h.scheduled.at(-1)!.ms, 2000);
  await h.next();
  assert.deepEqual(h.failures.at(-1), {}, "두 번째도 조용하다");
  await h.next();
  assert.deepEqual(Object.keys(h.failures.at(-1)!), ["2220-1-PM"], "세 번째부터는 알린다");
  await h.next();
  assert.deepEqual(h.failures.at(-1), {}, "다시 읽혀 오류가 사라진다");
  assert.deepEqual(h.loaded, ["2220-1-PM"]);
  h.stop();
});

test("한 분야가 실패해도 다른 분야는 갱신하고, 실패 사유는 분야별로 알린다", async () => {
  const h = harness({
    others: () => [batch("2220-1-PM"), batch("2220-1-SW_BA")],
    load: async key => { if (key === "2220-1-SW_BA") throw new Error("429 Too Many Requests"); return snapshotOf(key); },
  });
  await h.flush();
  assert.deepEqual(h.loaded, ["2220-1-PM"]);
  assert.deepEqual(h.failures.at(-1), { "2220-1-SW_BA": "429 Too Many Requests" });
  h.stop();
});

test("멈춘 뒤에 끝난 읽기는 결과를 버리고 다음 읽기도 잡지 않는다", async () => {
  let release!: () => void;
  const h = harness({ others: () => [batch("2220-1-PM")], load: key => new Promise(resolve => { release = () => resolve(snapshotOf(key)); }) });
  await h.flush();
  h.stop();
  release();
  await h.flush();
  assert.deepEqual(h.loaded, []);
  assert.deepEqual(h.failures, []);
  assert.equal(h.scheduled.filter(s => s.live).length, 0);
});

test("첫 읽기를 미루면 그 시간 뒤에 처음 읽는다", async () => {
  const calls: string[] = [];
  const h = harness({ others: () => [batch("2220-1-PM")], initialDelayMs: 3000, load: async key => { calls.push(key); return snapshotOf(key); } });
  await h.flush();
  assert.deepEqual(calls, []);
  assert.equal(h.scheduled.at(-1)!.ms, 3000);
  await h.next();
  assert.deepEqual(calls, ["2220-1-PM"]);
  h.stop();
});

test("분야 하나를 읽으면 다른 분야를 기다리지 않고 바로 반영하고, 실패 사유도 그 분야만 바로 알린다", async () => {
  const pending = new Map<string, { ok: () => void; fail: (e: Error) => void }>();
  const h = harness({
    others: () => [batch("2220-1-PM"), batch("2220-1-SW_BA"), batch("2220-1-DA")],
    load: key => new Promise((resolve, reject) => { pending.set(key, { ok: () => resolve(snapshotOf(key)), fail: reject }); }),
  });
  await h.flush();
  assert.equal(pending.size, 3, "동시 4개 안이라 셋 다 읽기 시작");
  pending.get("2220-1-PM")!.ok();
  await h.flush();
  assert.deepEqual(h.loaded, ["2220-1-PM"], "나머지 둘이 끝나지 않아도 PM은 바로 들어간다");
  assert.equal(h.scheduled.filter(s => s.live).length, 0, "다음 차례는 이번 읽기가 다 끝난 뒤에 잡는다");
  pending.get("2220-1-SW_BA")!.fail(new Error("429 Too Many Requests"));
  await h.flush();
  assert.deepEqual(h.failures.at(-1), { "2220-1-SW_BA": "429 Too Many Requests" }, "실패도 바로 알린다");
  pending.get("2220-1-DA")!.ok();
  await h.flush();
  assert.deepEqual(h.loaded, ["2220-1-PM", "2220-1-DA"]);
  assert.deepEqual(h.failures.at(-1), { "2220-1-SW_BA": "429 Too Many Requests" });
  h.stop();
});

test("처음에는 값이 없는 분야부터, 그중 처리 중 · 검수 대기 분야를 먼저 읽는다", async () => {
  const calls: string[] = [];
  const h = harness({
    others: () => [batch("2220-1-PM", "Review"), batch("2220-1-SW_BA", "Confirmed"), batch("2220-1-DA", "Review"), batch("2220-1-AA", "Processing")],
    isLoaded: key => key === "2220-1-PM",
    concurrency: 1,
    load: async key => { calls.push(key); return snapshotOf(key); },
  });
  await h.flush();
  assert.deepEqual(new Set(calls.slice(0, 2)), new Set(["2220-1-DA", "2220-1-AA"]));
  assert.deepEqual(calls.slice(2), ["2220-1-SW_BA", "2220-1-PM"]);
  h.stop();
});

test("다른 곳에서 처리 중인 분야만 15초마다 읽고, 나머지는 60초마다 읽는다 (J94)", async () => {
  let clock = 0;
  const calls: string[][] = [];
  let round: string[] = [];
  const h = harness({
    others: () => [batch("2220-1-PM", "Processing"), batch("2220-1-DA", "Review")],
    now: () => clock,
    load: async key => { round.push(key); return snapshotOf(key, key === "2220-1-PM" ? "Processing" : "Review"); },
  });
  const take = () => { calls.push([...round].sort()); round = []; };
  await h.flush(); take();
  for (const at of [15000, 30000, 45000, 60000]) {
    assert.equal(h.scheduled.at(-1)!.ms, 15000);
    clock = at;
    await h.next(); take();
  }
  assert.deepEqual(calls, [["2220-1-DA", "2220-1-PM"], ["2220-1-PM"], ["2220-1-PM"], ["2220-1-PM"], ["2220-1-DA", "2220-1-PM"]]);
  h.stop();
});

test("이 탭이 처리 중인 분야는 주기적으로 읽지 않고, 처리가 끝나면 다음 차례에 1번만 읽는다 (J94)", async () => {
  let clock = 0;
  let own = true;
  const calls: string[] = [];
  const h = harness({
    others: () => [batch("2220-1-PM", own ? "Processing" : "Review"), batch("2220-1-DA", "Review")],
    isLoaded: () => true,
    isOwn: key => own && key === "2220-1-PM",
    initialDelayMs: 1000,
    now: () => clock,
    load: async key => { calls.push(key); return snapshotOf(key, key === "2220-1-PM" && own ? "Processing" : "Review"); },
  });
  await h.next();
  assert.deepEqual(calls, ["2220-1-DA"], "이미 값이 있는 내 처리 분야는 읽지 않는다");
  assert.equal(h.scheduled.at(-1)!.ms, 15000, "읽지는 않아도 끝났는지는 15초마다 본다");
  for (const at of [15000, 30000]) { clock = at; await h.next(); }
  assert.deepEqual(calls, ["2220-1-DA"], "처리 중에는 읽기 0번");
  own = false;
  clock = 45000;
  await h.next();
  assert.deepEqual(calls, ["2220-1-DA", "2220-1-PM"], "끝나면 1번 읽는다");
  assert.equal(h.scheduled.at(-1)!.ms, 60000, "그 뒤로는 쉬는 분야 간격");
  h.stop();
});
