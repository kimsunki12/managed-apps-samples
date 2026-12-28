import { appSource } from "./appSource.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { SNAPSHOT_MOVED_MESSAGE, SnapshotMovedError, readStable } from "../src/domain/snapshotRetry.ts";

function sleeper() {
  const waits: number[] = [];
  return { waits, sleep: async (ms: number) => { waits.push(ms); } };
}

test("처음 읽기가 맞으면 기다리지 않고 그대로 돌려준다", async () => {
  const { waits, sleep } = sleeper();
  let calls = 0;
  const value = await readStable(async () => { calls += 1; return "ok"; }, { sleep });
  assert.equal(value, "ok");
  assert.equal(calls, 1);
  assert.deepEqual(waits, []);
});

test("읽는 동안 실행이 바뀐 일시 불일치는 기다렸다가 다시 읽어 성공한다(오류로 새지 않는다)", async () => {
  const { waits, sleep } = sleeper();
  let calls = 0;
  const value = await readStable(async () => {
    calls += 1;
    if (calls < 3) throw new SnapshotMovedError();
    return "stable";
  }, { sleep });
  assert.equal(value, "stable");
  assert.equal(calls, 3);
  assert.deepEqual(waits, [300, 600]);
});

test("계속 바뀌면 횟수를 다 쓴 뒤 같은 오류를 던진다", async () => {
  const { waits, sleep } = sleeper();
  let calls = 0;
  await assert.rejects(readStable(async () => { calls += 1; throw new SnapshotMovedError(); }, { sleep, attempts: 3 }), error => {
    assert.ok(error instanceof SnapshotMovedError);
    assert.equal((error as Error).message, SNAPSHOT_MOVED_MESSAGE);
    return true;
  });
  assert.equal(calls, 3);
  assert.equal(waits.length, 2);
});

test("다른 오류는 다시 읽지 않고 바로 던진다", async () => {
  const { waits, sleep } = sleeper();
  let calls = 0;
  await assert.rejects(readStable(async () => { calls += 1; throw new Error("서버 오류"); }, { sleep }), /서버 오류/);
  assert.equal(calls, 1);
  assert.deepEqual(waits, []);
});

test("기다림 목록이 횟수보다 짧으면 마지막 값을 반복한다", async () => {
  const { waits, sleep } = sleeper();
  await assert.rejects(readStable(async () => { throw new SnapshotMovedError(); }, { sleep, attempts: 4, delaysMs: [10, 20] }));
  assert.deepEqual(waits, [10, 20, 20]);
});

test("loadSnapshot은 읽기를 readStable로 감싸고 불일치는 SnapshotMovedError로 던진다", () => {
  const source = readFileSync(new URL("../src/data/sharepoint.ts", import.meta.url), "utf8");
  assert.match(source, /export function loadSnapshot\(key: string\): Promise<Snapshot> \{\s+return readStable\(\(\) => readSnapshot\(key\)\);/);
  assert.match(source, /throw new SnapshotMovedError\(\);/);
  assert.doesNotMatch(source, /throw new Error\("처리 중 회차 실행이 변경되었습니다/);
});

test("앱의 조회 반복은 일시 불일치를 몇 번까지 오류로 띄우지 않고 짧게 다시 읽는다", () => {
  const app = appSource();
  assert.match(app, /import \{ SnapshotMovedError \} from "\.\.\/domain\/snapshotRetry"/);
  assert.match(app, /if \(e instanceof SnapshotMovedError && \+\+moved <= MOVED_QUIET_POLLS\) soon = true;\s+else setReadError\(errorMessage\(e\)\);/);
  assert.match(app, /const next = soon \|\| again \? \(again \? 0 : MOVED_REPOLL_MS\) : pollInterval\(\{ ownProcessing: own\.active, processingElsewhere: elsewhere \}\);/);
  assert.match(app, /if \(next !== null\) timer = timers\.schedule\(poll, next\);/);
  assert.match(app, /moved = 0;\s+snapStartedAt\.current\[key\] = startedAt;\s+setSnaps\(m => \(\{ \.\.\.m, \[key\]: value \}\)\)/);
});
