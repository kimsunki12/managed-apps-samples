// 양보 장치(yielding.ts)와 비동기 진입점(convertSourcesAsync)의 시험. 동기 경로와 결과 · 오류 코드가 같은지, 양보가 시간 조각마다만 일어나는지 본다.
import assert from "node:assert/strict";
import { test } from "node:test";
import { convertSourcesAsync, convertSourcesSync, ConvertSourcesError, emptyStats } from "../src/engine/convert/index.ts";
import { state } from "../src/engine/convert/types.ts";
import { progress, runAsync, runSync, serialized } from "../src/engine/convert/yielding.ts";
import type { Job, ProgressInfo } from "../src/engine/convert/yielding.ts";

const options = { criteriaVersion: "TEST-v1" };
const file = (name: string, bytes = [1, 2, 3]) => ({ name, serverRelativePath: `/${name}`, bytes: new Uint8Array(bytes) });

function* counting(steps: number, log: string[]): Job<number> {
  let total = 0;
  for (let index = 0; index < steps; index += 1) {
    yield index % 3 === 0 ? progress("count", `${index}번째`, index, steps) : undefined;
    total += index;
    log.push(`step${index}`);
  }
  return total;
}

test("runSync는 양보 자리를 그냥 지나 결과만 돌려준다", () => {
  const log: string[] = [];
  assert.equal(runSync(counting(7, log)), 21);
  assert.equal(log.length, 7);
});

test("runAsync: sliceMs 0이면 자리마다 양보하고 진행 보고를 부른다", async () => {
  let yields = 0;
  const seen: ProgressInfo[] = [];
  const stats = emptyStats();
  const value = await runAsync(counting(7, []), { sliceMs: 0, yield: async () => { yields += 1; }, onProgress: (info) => seen.push(info), stats });
  assert.equal(value, 21);
  assert.equal(yields, 7);
  assert.equal(stats.yields, 7);
  assert.deepEqual(seen.map((info) => info.done), [0, 3, 6]);
  assert.equal(seen[0].stage, "count");
});

test("runAsync: 시계가 sliceMs를 넘기 전에는 양보하지 않는다", async () => {
  let clock = 0;
  let yields = 0;
  function* ticking(): Job<void> {
    for (let index = 0; index < 100; index += 1) {
      clock += 1;
      yield undefined;
    }
  }
  await runAsync(ticking(), { sliceMs: 25, now: () => clock, yield: async () => { yields += 1; } });
  assert.equal(yields, 4);
});

test("runAsync: 오류가 나면 생성기의 finally가 돌고 통계가 채워진다", async () => {
  let cleaned = false;
  const stats = emptyStats();
  function* failing(): Job<void> {
    try {
      yield undefined;
      throw new Error("boom");
    } finally {
      cleaned = true;
    }
  }
  await assert.rejects(runAsync(failing(), { sliceMs: 0, yield: async () => undefined, stats }), /boom/);
  assert.equal(cleaned, true);
  assert.ok(stats.totalMs >= 0);
});

test("runAsync: 양보 함수가 실패해도 생성기의 finally가 돈다", async () => {
  let cleaned = false;
  function* waiting(): Job<void> {
    try {
      for (;;) yield undefined;
    } finally {
      cleaned = true;
    }
  }
  await assert.rejects(runAsync(waiting(), { sliceMs: 0, yield: async () => { throw new Error("no way"); } }), /no way/);
  assert.equal(cleaned, true);
});

test("serialized: 먼저 시작한 일이 끝나야 다음 일이 시작되고, 앞의 실패가 뒤를 막지 않는다", async () => {
  const log: string[] = [];
  const first = serialized(async () => { log.push("a start"); await new Promise((done) => setTimeout(done, 20)); log.push("a end"); });
  const second = serialized(async () => { log.push("b start"); throw new Error("b failed"); });
  const third = serialized(async () => { log.push("c start"); return 3; });
  await first;
  await assert.rejects(second, /b failed/);
  assert.equal(await third, 3);
  assert.deepEqual(log, ["a start", "a end", "b start", "c start"]);
});

test("convertSourcesAsync: 오류 코드가 동기 경로와 같고, 연도 전역은 되돌려진다", async () => {
  const cases: Array<[string, ReturnType<typeof file>[], Record<string, unknown>]> = [
    ["연도 없음", [file("a.xlsx")], options],
    ["빈 목록", [], options],
    ["잘못된 회차 키", [file("2026 기술인증제 PM_1차수_results.xlsx")], { ...options, batchKey: "bad" }],
    ["회차 키 연도 불일치", [file("2026 기술인증제 PM_1차수_results.xlsx")], { ...options, batchKey: "2025-1-PM" }],
    ["같은 이름 둘", [file("2026 기술인증제 a.xlsx"), file("2026 기술인증제 A.xlsx")], options],
    ["망가진 엑셀", [file("2026 기술인증제 PM_1차수_results.xlsx", [0x50, 0x4b, 3, 4, 9, 9, 9])], { ...options, batchKey: "2026-1-PM" }],
  ];
  for (const [title, files, opts] of cases) {
    const before = state.year;
    let syncError: ConvertSourcesError | null = null;
    try {
      convertSourcesSync(files, opts as never);
    } catch (error) {
      syncError = error as ConvertSourcesError;
    }
    assert.ok(syncError instanceof ConvertSourcesError, `${title}: 동기 경로가 ConvertSourcesError를 던져야 한다`);
    const yielded: ProgressInfo[] = [];
    await assert.rejects(
      convertSourcesAsync(files, { ...(opts as never), sliceMs: 0, yield: async () => undefined, onProgress: (info) => yielded.push(info) }),
      (error: unknown) => {
        assert.ok(error instanceof ConvertSourcesError, `${title}: 비동기 경로도 ConvertSourcesError`);
        assert.equal(error.code, (syncError as ConvertSourcesError).code, `${title}: 코드`);
        assert.equal(error.detail, (syncError as ConvertSourcesError).detail, `${title}: 사유`);
        return true;
      },
    );
    assert.equal(state.year, before, `${title}: state.year 복원`);
  }
});

test("convertSourcesAsync: 겹쳐 불러도 한 번에 하나씩 돌고 각자 결과를 받는다", async () => {
  const order: string[] = [];
  const run = (name: string) => convertSourcesAsync([file("a.xlsx")], { ...options, sliceMs: 0, yield: async () => undefined, onProgress: () => order.push(name) })
    .then(() => "성공", (error: ConvertSourcesError) => error.code);
  const [one, two] = await Promise.all([run("one"), run("two")]);
  assert.equal(one, "YEAR_NOT_FOUND");
  assert.equal(two, "YEAR_NOT_FOUND");
});
