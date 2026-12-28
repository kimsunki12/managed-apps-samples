import { test } from "node:test";
import assert from "node:assert/strict";
import { ROUND_LOAD_CONCURRENCY, loadRoundSnapshots } from "../src/data/roundSnapshots.ts";
import type { RoundSnapshotDeps } from "../src/data/roundSnapshots.ts";
import type { RoundSnapshotInput } from "../src/domain/roundGroups.ts";
import { SnapshotMovedError } from "../src/domain/snapshotRetry.ts";
import type { BatchRound, CandidateRecord } from "../src/data/store.ts";

const batch = (id: string, status = "Review", extra: Partial<BatchRound> = {}): BatchRound => {
  const [year, round] = id.split("-");
  return { id, year: Number(year), round: Number(round) as 1 | 2, examDate: "", status, totalCandidates: 0, ...extra };
};
const person = (email: string, track: string) => ({
  id: `P-${email}`, name: email, email, track, aiSummaryComment: `요약 ${email}`, strengthBullets: [], weaknessBullets: [], skills: [],
}) as unknown as CandidateRecord;
const people = (count: number, prefix: string, track: string) => Array.from({ length: count }, (_, i) => person(`${prefix}${i + 1}@contoso.net`, track));
type Snap = RoundSnapshotInput & { previousYearWarnings?: string[] };
const snap = (key: string, candidates: CandidateRecord[], status = "Review", runStatus = "AwaitingReview", extra: Partial<Snap> = {}): Snap => ({
  batch: batch(key, status, { activeRunId: `R-${key}` }), run: { runId: `R-${key}`, status: runStatus }, candidates, ...extra,
});
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const CATALOG = [batch("2219-2-PM", "Confirmed"), batch("2220-1-PM"), batch("2220-2-QA"), batch("2220-1-SW_BA")];
const loaders: Record<string, () => Promise<Snap>> = {
  "2220-1-PM": async () => snap("2220-1-PM", people(31, "pm", "PM")),
  "2220-1-SW_BA": async () => snap("2220-1-SW_BA", people(11, "ba", "SW(BA)")),
  "2220-2-QA": async () => { throw new Error("다른 회차는 부르면 안 된다"); },
  "2219-2-PM": async () => { throw new Error("다른 회차는 부르면 안 된다"); },
};
const depsOf = (batches: BatchRound[] = CATALOG, overrides: Record<string, () => Promise<Snap>> = {}) => {
  const called: string[] = [];
  const deps: RoundSnapshotDeps<Snap> = {
    listBatches: async () => batches,
    loadSnapshot: async key => { called.push(key); return { ...loaders, ...overrides }[key](); },
  };
  return { deps, called };
};

test("2220-1-PM 31명 + 2220-1-SW_BA 11명을 읽어 42명 한 목록과 분야별 상태로 돌려준다 (다른 회차는 읽지 않는다)", async () => {
  const { deps, called } = depsOf();
  const load = await loadRoundSnapshots("2220-1", deps);
  assert.deepEqual([...called].sort(), ["2220-1-PM", "2220-1-SW_BA"]);
  assert.equal(load.roundKey, "2220-1");
  assert.equal(load.group.label, "2220년 1차");
  assert.equal(load.people.length, 42);
  assert.equal(load.people.filter(p => p.ownerBatchKey === "2220-1-PM").length, 31);
  assert.equal(load.people.filter(p => p.ownerBatchKey === "2220-1-SW_BA").length, 11);
  assert.deepEqual([load.complete, load.partial, load.failedAll, load.failures.length], [true, false, false, 0]);
  assert.deepEqual(load.members.map(m => [m.batchKey, m.loaded, m.reviewable, m.blockReason, m.people, m.activeRunId, m.pendingRunId]), [
    ["2220-1-SW_BA", true, true, null, 11, "R-2220-1-SW_BA", null],
    ["2220-1-PM", true, true, null, 31, "R-2220-1-PM", null],
  ]);
  assert.equal(load.status.label, "검수 대기 2/2");
  assert.equal(load.byRowKey.get("2220-1-PM:P-pm1@contoso.net"), load.people[11], "합친 목록 순서는 묶음 안 분야 순서(SW(BA) → PM)");
});

test("한 분야가 실패해도 나머지는 보여 준다: 일부만 불러옴(partial), 실패 분야는 사유와 함께 남고 목록(catalog) 상태를 쓴다", async () => {
  const { deps } = depsOf(CATALOG, { "2220-1-SW_BA": async () => { throw new Error("SharePoint 429"); } });
  const load = await loadRoundSnapshots("2220-1", deps);
  assert.equal(load.people.length, 31);
  assert.ok(load.people.every(p => p.ownerBatchKey === "2220-1-PM"));
  assert.deepEqual([load.complete, load.partial, load.failedAll], [false, true, false]);
  assert.equal(load.failures.length, 1);
  assert.deepEqual([load.failures[0].batchKey, load.failures[0].field, load.failures[0].label, load.failures[0].message, load.failures[0].moved],
    ["2220-1-SW_BA", "SW(BA)", "SW(BA)", "SharePoint 429", false]);
  const failed = load.members.find(m => m.batchKey === "2220-1-SW_BA")!;
  assert.deepEqual([failed.loaded, failed.reviewable, failed.blockReason, failed.people, failed.status], [false, false, "NOT_LOADED", 0, "Review"]);
  assert.match(failed.blockMessage ?? "", /읽지 못해/);
});

test("하나도 못 읽으면 failedAll. 목록에 있던 상태로 묶음 상태를 보여 준다", async () => {
  const fail = async (): Promise<Snap> => { throw new Error("연결 끊김"); };
  const { deps } = depsOf(CATALOG, { "2220-1-PM": fail, "2220-1-SW_BA": fail });
  const load = await loadRoundSnapshots("2220-1", deps);
  assert.deepEqual([load.complete, load.partial, load.failedAll, load.people.length, load.failures.length], [false, false, true, 0, 2]);
  assert.equal(load.status.label, "검수 대기 2/2");
});

test("읽는 동안 실행이 바뀐 분야(SnapshotMovedError)는 moved로 구분한다 (오류가 아니라 다음 읽기에서 풀린다)", async () => {
  const { deps } = depsOf(CATALOG, { "2220-1-PM": async () => { throw new SnapshotMovedError(); }, "2220-1-SW_BA": async () => { throw new Error("진짜 오류"); } });
  const load = await loadRoundSnapshots("2220-1", deps);
  assert.deepEqual(load.failures.map(f => [f.batchKey, f.moved]), [["2220-1-SW_BA", false], ["2220-1-PM", true]]);
  assert.ok(load.failures[1].error instanceof SnapshotMovedError);
});

test("이미 검수 완료인 분야와 검수 대기 분야가 섞여도 둘 다 읽고, 묶음은 「검수 완료」가 아니다", async () => {
  const { deps } = depsOf(CATALOG, { "2220-1-SW_BA": async () => snap("2220-1-SW_BA", people(11, "ba", "SW(BA)"), "Confirmed", "Completed") });
  const load = await loadRoundSnapshots("2220-1", deps);
  assert.equal(load.people.length, 42);
  assert.equal(load.status.allConfirmed, false);
  assert.equal(load.status.label, "일부 검수 완료 (검수 대기 1 · 검수 완료 1)");
  assert.deepEqual(load.members.map(m => [m.batchKey, m.status, m.reviewable]), [["2220-1-SW_BA", "Confirmed", true], ["2220-1-PM", "Review", true]]);
  const allDone = await loadRoundSnapshots("2220-1", depsOf(CATALOG, {
    "2220-1-PM": async () => snap("2220-1-PM", people(31, "pm", "PM"), "Confirmed", "Completed"),
    "2220-1-SW_BA": async () => snap("2220-1-SW_BA", people(11, "ba", "SW(BA)"), "Confirmed", "Completed"),
  }).deps);
  assert.equal(allDone.status.allConfirmed, true);
});

test("묶음 상태는 방금 읽은 회차 상태를 쓴다 (목록이 오래돼 Processing이어도 읽은 값이 이긴다)", async () => {
  const stale = [batch("2220-1-PM", "Processing"), batch("2220-1-SW_BA", "Processing")];
  const load = await loadRoundSnapshots("2220-1", depsOf(stale).deps);
  assert.equal(load.status.label, "검수 대기 2/2");
  assert.equal(load.status.busy, false);
});

test("분야마다 검수 가능 · 막힘이 members에 나온다 (처리 중 · 공개 실행 없음)", async () => {
  const catalog = [batch("2220-1-PM"), batch("2220-1-SW_BA"), batch("2220-1-QA", "Empty")];
  const { deps } = depsOf(catalog, {
    "2220-1-SW_BA": async () => snap("2220-1-SW_BA", people(2, "ba", "SW(BA)"), "Processing", "Running", { batch: batch("2220-1-SW_BA", "Processing", { activeRunId: "R-old", pendingRunId: "R-new" }) }),
    "2220-1-QA": async () => ({ batch: batch("2220-1-QA", "Empty"), run: null, candidates: [] }),
  });
  const load = await loadRoundSnapshots("2220-1", deps);
  assert.deepEqual(load.members.map(m => [m.batchKey, m.status, m.activeRunId, m.pendingRunId, m.reviewable, m.blockReason]), [
    ["2220-1-SW_BA", "Processing", "R-old", "R-new", false, "RUN_PENDING"],
    ["2220-1-PM", "Review", "R-2220-1-PM", null, true, null],
    ["2220-1-QA", "Empty", null, null, false, "NO_ACTIVE_RUN"],
  ]);
  assert.equal(load.status.busy, true);
  assert.equal(load.status.label, "일부 처리 중 (처리 중 1 · 검수 대기 1 · 업로드 전 1)");
});

test("rowKey 기준 진단 버전 · 검수 사유가 읽기 결과에도 담겨 있다", async () => {
  const { deps } = depsOf(CATALOG, {
    "2220-1-PM": async () => snap("2220-1-PM", people(2, "pm", "PM"), "Review", "AwaitingReview", {
      diagnosticVersions: { "P-pm1@contoso.net": "v1" }, reviewReasons: { "P-pm2@contoso.net": [{ kind: "판정 불가", detail: "x" }] },
    }),
  });
  const load = await loadRoundSnapshots("2220-1", deps);
  assert.deepEqual(load.diagnosticVersions, { "2220-1-PM:P-pm1@contoso.net": "v1" });
  assert.deepEqual(load.reviewReasons, { "2220-1-PM:P-pm2@contoso.net": [{ kind: "판정 불가", detail: "x" }] });
});

test("같은 사람이 두 분야에 있으면 두 행으로 읽고 duplicates로 알린다", async () => {
  const { deps } = depsOf(CATALOG, {
    "2220-1-PM": async () => snap("2220-1-PM", [person("kim@contoso.net", "PM")]),
    "2220-1-SW_BA": async () => snap("2220-1-SW_BA", [person("kim@contoso.net", "SW(BA)")]),
  });
  const load = await loadRoundSnapshots("2220-1", deps);
  assert.equal(load.people.length, 2);
  assert.deepEqual(load.duplicates.map(d => d.entries.map(e => e.batchKey)), [["2220-1-SW_BA", "2220-1-PM"]]);
});

const MANY = ["SW_WEB", "SW_APP", "SW_BA", "PM", "ERP_FI", "ERP_CO", "ERP_MM", "ERP_SD", "ERP_PP", "QA"].map(slug => `2220-1-${slug}`);
function trackedDeps(finish: (key: string) => number) {
  let inflight = 0, peak = 0;
  const started: string[] = [];
  const deps: RoundSnapshotDeps<Snap> = {
    listBatches: async () => MANY.map(k => batch(k)),
    loadSnapshot: async key => {
      started.push(key); inflight += 1; peak = Math.max(peak, inflight);
      await delay(finish(key));
      inflight -= 1;
      return snap(key, [person(`${key}@contoso.net`, key)]);
    },
  };
  return { deps, peak: () => peak, started };
}

test("동시에 읽는 분야 회차는 한도(기본 6)를 넘지 않는다", async () => {
  assert.equal(ROUND_LOAD_CONCURRENCY, 6);
  const run = trackedDeps(() => 5);
  const load = await loadRoundSnapshots("2220-1", run.deps);
  assert.equal(load.people.length, MANY.length);
  assert.equal(run.peak(), Math.min(6, MANY.length));
  const small = trackedDeps(() => 3);
  await loadRoundSnapshots("2220-1", small.deps, { concurrency: 2 });
  assert.equal(small.peak(), 2);
  for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    const again = trackedDeps(() => 3);
    await loadRoundSnapshots("2220-1", again.deps, { concurrency: bad });
    assert.equal(again.peak(), 6, `concurrency ${bad}`);
  }
});

test("읽기가 끝나는 순서가 뒤집혀도 결과 순서는 묶음 안 분야 순서다", async () => {
  const order = ["SW_WEB", "SW_APP", "SW_BA", "PM", "ERP_FI", "ERP_CO", "ERP_MM", "ERP_SD", "ERP_PP", "QA"];
  const run = trackedDeps(key => 40 - order.indexOf(key.slice("2220-1-".length)) * 4);
  const load = await loadRoundSnapshots("2220-1", run.deps, { concurrency: 10 });
  const expected = load.group.members.map(m => m.key);
  assert.deepEqual(load.snapshots.map(s => s.member.key), expected);
  assert.deepEqual(load.members.map(m => m.batchKey), expected);
  assert.deepEqual(load.people.map(p => p.ownerBatchKey), expected);
  assert.deepEqual(run.started.slice(0, 10), expected, "시작은 분야 순서대로");
});

test("직전년도 경고는 같은 문구를 한 줄로 묶고 어느 회차에서 나왔는지 단다", async () => {
  const { deps } = depsOf(CATALOG, {
    "2220-1-PM": async () => snap("2220-1-PM", [], "Review", "AwaitingReview", { previousYearWarnings: ["전년도 회차 목록을 읽지 못했습니다"] }),
    "2220-1-SW_BA": async () => snap("2220-1-SW_BA", [], "Review", "AwaitingReview", { previousYearWarnings: ["전년도 회차 목록을 읽지 못했습니다", "SW(BA) 전용 경고"] }),
  });
  const load = await loadRoundSnapshots("2220-1", deps);
  assert.deepEqual(load.warnings, [
    { message: "전년도 회차 목록을 읽지 못했습니다", batchKeys: ["2220-1-SW_BA", "2220-1-PM"] },
    { message: "SW(BA) 전용 경고", batchKeys: ["2220-1-SW_BA"] },
  ]);
});

test("엉뚱한 회차가 돌아오면 그 분야는 실패로 다룬다 (다른 분야 사람이 섞이지 않는다)", async () => {
  const { deps } = depsOf(CATALOG, { "2220-1-SW_BA": async () => snap("2220-1-PM", people(31, "pm", "PM")) });
  const load = await loadRoundSnapshots("2220-1", deps);
  assert.equal(load.people.length, 31);
  assert.deepEqual(load.failures.map(f => f.batchKey), ["2220-1-SW_BA"]);
  assert.match(load.failures[0].message, /다른 회차/);
});

test("묶음이 목록에 없거나 목록을 읽지 못하면 던진다. 이미 읽은 목록을 넘기면 다시 읽지 않는다", async () => {
  await assert.rejects(loadRoundSnapshots("2230-1", depsOf().deps), /2230-1.*없습니다/);
  const { deps } = depsOf();
  await assert.rejects(loadRoundSnapshots("2220-1", { ...deps, listBatches: async () => { throw new Error("목록 읽기 실패"); } }), /목록 읽기 실패/);
  let listed = 0;
  const reuse = { ...deps, listBatches: async () => { listed += 1; return CATALOG; } };
  await loadRoundSnapshots("2220-1", reuse);
  assert.equal(listed, 1, "목록은 한 번만 읽는다");
});

test("분야 없는 옛 회차 하나도 한 묶음으로 읽힌다", async () => {
  const { deps, called } = depsOf([batch("2219-2", "Confirmed")], { "2219-2": async () => snap("2219-2", people(3, "x", "PM"), "Confirmed", "Completed") });
  const load = await loadRoundSnapshots("2219-2", deps);
  assert.deepEqual(called, ["2219-2"]);
  assert.equal(load.people.length, 3);
  assert.equal(load.people[0].ownerLabel, "분야 구분 없음");
  assert.equal(load.status.label, "검수 완료");
});
