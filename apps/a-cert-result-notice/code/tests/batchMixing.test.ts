import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { looksUnused, mixingConflicts, mixingMessage, type BatchRowLike } from "../src/domain/batchMixing.ts";

const row = (Title: string, extra: Partial<BatchRowLike> = {}): BatchRowLike => ({ Title, Status: "Empty", ActiveRunId: "", PendingRunId: "", ...extra });

function reads(bareRows: BatchRowLike[], fieldRows: BatchRowLike[] = [], runs: Record<string, number> = {}) {
  const asked: string[] = [];
  return {
    asked,
    reads: {
      bareRows: async () => bareRows,
      fieldRows: async () => fieldRows,
      runCount: async (key: string) => { asked.push(key); return runs[key] ?? 0; },
    },
  };
}

test("분야 회차를 만들 때 Empty이고 Run·공개 결과가 없는 빈 일반 회차는 충돌이 아니다", async () => {
  const { reads: r, asked } = reads([row("2201-1")]);
  assert.deepEqual(await mixingConflicts("2201-1", true, r), []);
  assert.deepEqual(asked, ["2201-1"], "Run 행이 없는지 실제로 확인한다");
});

test("분야 회차를 만들 때 Run 행이 하나라도 있는 일반 회차는 상태가 Empty여도 막는다", async () => {
  const { reads: r } = reads([row("2201-1")], [], { "2201-1": 1 });
  assert.deepEqual(await mixingConflicts("2201-1", true, r), ["2201-1"]);
});

test("분야 회차를 만들 때 상태가 Empty가 아니거나 공개·대기 실행이 있는 일반 회차는 막고 Run 수는 읽지 않는다", async () => {
  for (const extra of [{ Status: "Processing" }, { Status: "Review" }, { Status: "Confirmed" }, { Status: "Failed" }, { Status: "Cancelled" },
    { ActiveRunId: "run-1" }, { PendingRunId: "run-2" }, { Status: undefined }]) {
    const { reads: r, asked } = reads([row("2201-1", extra)]);
    assert.deepEqual(await mixingConflicts("2201-1", true, r), ["2201-1"], JSON.stringify(extra));
    assert.deepEqual(asked, [], "행만으로 막히면 Run 목록을 읽지 않는다");
  }
});

test("분야 회차를 만들 때 일반 회차가 없으면 막지 않는다", async () => {
  assert.deepEqual(await mixingConflicts("2201-1", true, reads([]).reads), []);
});

test("일반 회차를 만들 때는 같은 연도·차수의 분야 회차가 있으면 비어 있어도 막는다", async () => {
  const { reads: r } = reads([], [row("2201-1-PM"), row("2201-1-SW_BA"), row("2201-10-PM")]);
  assert.deepEqual(await mixingConflicts("2201-1", false, r), ["2201-1-PM", "2201-1-SW_BA"]);
  assert.deepEqual(await mixingConflicts("2201-1", false, reads([], []).reads), []);
});

test("looksUnused는 Empty이고 공개·대기 실행이 없는 행만 참이다", () => {
  assert.equal(looksUnused(row("2201-1")), true);
  assert.equal(looksUnused({ Title: "2201-1", Status: "Empty" }), true);
  assert.equal(looksUnused(row("2201-1", { Status: "Review" })), false);
  assert.equal(looksUnused(row("2201-1", { ActiveRunId: "a" })), false);
  assert.equal(looksUnused(row("2201-1", { PendingRunId: "p" })), false);
});

test("막는 안내에 충돌한 회차 키가 들어 있고 기존 안내 문구를 유지한다", () => {
  assert.match(mixingMessage(true, ["2201-1"]), /옛 방식 회차와 분야별 회차를 섞어 만들 수 없습니다.*2201-1/);
  assert.match(mixingMessage(false, ["2201-1-PM", "2201-1-SW_BA"]), /분야별 회차\(2201-1-PM, 2201-1-SW_BA\)/);
});

test("createBatch는 이 판단을 거치고 막을 때 같은 오류로 알린다", () => {
  const source = readFileSync(new URL("../src/data/sharepoint.ts", import.meta.url), "utf8");
  assert.match(source, /import \{ mixingConflicts, mixingMessage \} from "\.\.\/domain\/batchMixing"/);
  assert.match(source, /const conflicts = await mixingConflicts\(bare, !!field,/);
  assert.match(source, /runCount: async batchKey => \(await readRows\("CONTOSO_Runs", `BatchKey eq \$\{literal\(batchKey\)\}`\)\)\.length/);
  assert.match(source, /if \(conflicts\.length\) throw new Error\(mixingMessage\(!!field, conflicts\)\)/);
  assert.doesNotMatch(source, /const siblings = field/);
});
