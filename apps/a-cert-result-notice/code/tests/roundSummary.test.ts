import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SUMMARY_BUSY_POLL_MS, SUMMARY_POLL_MS, forgetReviewReasons, readRoundSummary, rememberReviewReasons, startSummaryPoll,
  summaryTally, type RoundSummary, type SummaryDeps, type SummaryRow,
} from "../src/data/roundSummary.ts";
import { boardRows, boardSummary, needsTally, snapTally } from "../src/domain/statusBoard.ts";
import type { CandidateRecord } from "../src/data/store.ts";
import type { Run } from "../src/data/sharepoint.ts";

// 가짜 SharePoint 목록. readRows는 「Col eq 'v' or …」와 「startswith(Title,'p')」만 알아듣는다(roundSummary가 쓰는 모양)
type Lists = Record<string, SummaryRow[]>;
function match(row: SummaryRow, filter: string) {
  return filter.split(" or ").some(term => {
    const starts = /^startswith\((\w+),'(.*)'\)$/.exec(term);
    if (starts) return String(row[starts[1]] ?? "").startsWith(starts[2].replaceAll("''", "'"));
    const eq = /^(\w+) eq '(.*)'$/.exec(term);
    if (!eq) throw new Error(`모르는 조건: ${term}`);
    return String(row[eq[1]] ?? "") === eq[2].replaceAll("''", "'");
  });
}
function fakeDeps(lists: Lists, options: { reasons?: Record<string, string[]>; failOr?: string; failReasons?: Set<string> } = {}) {
  const calls: { list: string; filter: string; select?: readonly string[] }[] = [];
  const reasonCalls: string[] = [];
  const deps: SummaryDeps = {
    readRows: async (list, filter, select) => {
      calls.push({ list, filter, select });
      if (options.failOr === list && filter.includes(" or ")) throw new Error("SharePoint HTTP: 500");
      return (lists[list] ?? []).filter(row => !filter || match(row, filter)).map(row => ({ ...row }));
    },
    parseBatch: row => ({ id: String(row.Title), year: 2099, round: 1, examDate: "", status: String(row.Status), totalCandidates: 0,
      ...(row.ActiveRunId ? { activeRunId: String(row.ActiveRunId) } : {}), ...(row.PendingRunId ? { pendingRunId: String(row.PendingRunId) } : {}) }),
    parseRun: row => ({ id: 1, runId: String(row.Title), status: row.Status, step: Number(row.Step ?? 0), error: String(row.Error ?? ""), manifest: [],
      ...(row.ResultStorageVersion ? { resultStorageVersion: row.ResultStorageVersion } : {}) }) as unknown as Run,
    parseLogs: rows => [...rows].reverse().map(l => ({ time: "", agent: `Step ${l.Stage}`, action: `${l.Severity} · ${l.Code}`, detail: String(l.Detail), status: l.Severity === "Error" ? "wait" as const : "done" as const })),
    needsTally,
    readReasonIds: async (key) => {
      reasonCalls.push(key);
      if (options.failReasons?.has(key)) throw new Error(`SharePoint HTTP: {"status":404,"message":"The file /sites/x/CONTOSO/${key}/R/diagnostics.json does not exist"}`);
      return options.reasons?.[key] ?? [];
    },
  };
  return { deps, calls, reasonCalls };
}

const ROUND = "2099-1";
const keyOf = (i: number) => `${ROUND}-F${String(i).padStart(2, "0")}`;
interface FieldSpec { key: string; status?: string; run?: string; runStatus?: string; step?: number; people?: number; file?: boolean; diag?: [string, "Draft" | "Confirmed"][]; pending?: string; logs?: SummaryRow[] }
function listsOf(fields: FieldSpec[]): Lists {
  const lists: Lists = { CONTOSO_Batches: [], CONTOSO_Runs: [], CONTOSO_Diagnostics: [], CONTOSO_ValidationLogs: [] };
  lists.CONTOSO_Batches.push({ Title: "2098-1-F01", Status: "Review", ActiveRunId: "OTHER" }); // 다른 회차 행은 거른다
  for (const f of fields) {
    const run = f.run ?? `${f.key}-R`;
    const published = f.runStatus === undefined || ["AwaitingReview", "Completed"].includes(f.runStatus);
    lists.CONTOSO_Batches.push({ Title: f.key, Status: f.status ?? "Review", ActiveRunId: published ? run : "", PendingRunId: f.pending ?? (published ? "" : run) });
    lists.CONTOSO_Runs.push({ Title: run, BatchKey: f.key, Status: f.runStatus ?? "AwaitingReview", Step: f.step ?? 4, ResultCount: f.people ?? 0, ResultStorageVersion: f.file === false ? "" : "files-v1" });
    if (f.pending) lists.CONTOSO_Runs.push({ Title: f.pending, BatchKey: f.key, Status: "Running", Step: 2, ResultCount: 0 });
    for (const [id, status] of f.diag ?? []) lists.CONTOSO_Diagnostics.push({ RunId: run, BatchKey: f.key, EmployeeId: id, Status: status });
    for (const log of f.logs ?? []) lists.CONTOSO_ValidationLogs.push({ RunId: f.pending ?? run, ...log });
  }
  return lists;
}

// loadSnapshot이 같은 저장 상태에서 만드는 후보 · 진단 버전(sharepoint.ts readSnapshot · reviewedFileCandidates 규칙)
function snapOf(people: string[], rows: [string, "Draft" | "Confirmed"][], reasons: string[], fileMode: boolean) {
  const saved = new Map(rows);
  const reason = new Set(reasons);
  const candidates = people.map(id => ({ id, aiStatus: saved.get(id) === "Confirmed" || (fileMode && !saved.has(id) && !reason.has(id)) ? "검수완료" : "초안" }) as unknown as CandidateRecord);
  const diagnosticVersions = Object.fromEntries(people.map(id => [id, saved.has(id) ? `"etag-${id}"` : fileMode && !reason.has(id) ? "auto-R" : ""]).filter(([, v]) => v));
  return { candidates, diagnosticVersions };
}
const ids = (n: number, prefix = "p") => Array.from({ length: n }, (_, i) => `${prefix}${i}`);

test("요약 숫자는 전체 조회(snapTally)와 같다: 파일 방식 · 옛 방식 · 모두 자동 통과 · 사유 없는 사람의 저장 행", () => {
  const cases: { name: string; people: string[]; rows: [string, "Draft" | "Confirmed"][]; reasons: string[]; file: boolean }[] = [
    { name: "파일 방식 · 저장 행 없음", people: ids(10), rows: [], reasons: ["p1", "p4", "p7"], file: true },
    { name: "파일 방식 · 섞임", people: ids(12), rows: [["p1", "Confirmed"], ["p2", "Draft"], ["p9", "Confirmed"]], reasons: ["p1", "p2", "p3", "p5"], file: true },
    { name: "모두 자동 통과", people: ids(94), rows: [], reasons: [], file: true },
    { name: "옛 방식", people: ids(5), rows: [["p0", "Confirmed"], ["p1", "Draft"], ["p2", "Draft"], ["p3", "Confirmed"], ["p4", "Draft"]], reasons: [], file: false },
  ];
  for (const c of cases) {
    const fromSummary = summaryTally({ runId: "R", fileMode: c.file, activeRow: {}, rows: c.rows.map(([id, status]) => ({ id, status })) }, c.people.length, new Set(c.reasons));
    assert.deepEqual(fromSummary, snapTally(snapOf(c.people, c.rows, c.reasons, c.file)), c.name);
  }
});

test("파일 방식에서 검수 사유를 모르면 숫자를 null로 둔다(틀린 숫자를 먼저 보이지 않는다). 모두 저장 행이 있으면 사유 없이 센다", () => {
  assert.equal(summaryTally({ runId: "R", fileMode: true, activeRow: {}, rows: [] }, 3, undefined), null);
  assert.deepEqual(summaryTally({ runId: "R", fileMode: true, activeRow: {}, rows: [{ id: "a", status: "Draft" }, { id: "b", status: "Confirmed" }] }, 2, undefined),
    { total: 2, auto: 0, confirmed: 1, left: 1, unsaved: 0 });
});

test("26분야를 목록 질의 몇 번으로 읽는다(예전: 분야마다 8~10번). 결과 파일은 읽지 않는다", async () => {
  forgetReviewReasons();
  const fields: FieldSpec[] = Array.from({ length: 26 }, (_, i) => ({ key: keyOf(i), people: 20, diag: [["p0", "Confirmed"]] }));
  const { deps, calls, reasonCalls } = fakeDeps(listsOf(fields));
  const value = await readRoundSummary(ROUND, fields.map(f => f.key), deps);
  assert.equal(Object.keys(value.summaries).length, 26);
  assert.deepEqual(value.failures, {});
  assert.equal(reasonCalls.length, 0, "요약 읽기는 결과 파일을 읽지 않는다");
  assert.deepEqual(calls.map(c => c.list).sort(), ["CONTOSO_Batches", "CONTOSO_Diagnostics", "CONTOSO_Diagnostics", "CONTOSO_Diagnostics", "CONTOSO_Runs", "CONTOSO_Runs", "CONTOSO_Runs"]);
  assert.equal(calls[0].list, "CONTOSO_Batches", "회차 행을 먼저 읽고, 실행 · 진단은 그 뒤에 함께 읽는다");
  assert.ok(calls.length <= 8, `요청 ${calls.length}번`);
  assert.ok(calls.length < 26 * 8 / 20, "예전 전체 조회보다 20배 이상 적다");
  assert.deepEqual(calls.find(c => c.list === "CONTOSO_Diagnostics")?.select, ["EmployeeId", "Status", "RunId", "BatchKey"]);
  assert.ok(Object.values(value.summaries).every(s => s.tally === null), "사유를 읽기 전에는 숫자가 없다");
});

test("처리 중 · 실패 · 자료 없음은 회차 · 실행 행만으로 바로 정해지고, 기록은 그 분야만 읽는다", async () => {
  forgetReviewReasons();
  const fields: FieldSpec[] = [
    { key: keyOf(0), status: "Processing", runStatus: "Running", step: 2, logs: [{ Stage: 2, Severity: "Info", Code: "STEP", Detail: "변환" }] },
    { key: keyOf(1), status: "Failed", runStatus: "Failed", step: 2, logs: [{ Stage: 2, Severity: "Error", Code: "MISSING_COLUMN", Detail: "열 없음" }] },
    { key: keyOf(2), status: "Draft", runStatus: "Cancelled" },
    { key: keyOf(3), people: 4, diag: [["p0", "Confirmed"], ["p1", "Confirmed"], ["p2", "Confirmed"], ["p3", "Confirmed"]] },
  ];
  const lists = listsOf(fields);
  lists.CONTOSO_Batches.push({ Title: keyOf(4), Status: "Draft", ActiveRunId: "", PendingRunId: "" });
  const { deps, calls } = fakeDeps(lists);
  const keys = [...fields.map(f => f.key), keyOf(4)];
  const value = await readRoundSummary(ROUND, keys, deps);
  assert.deepEqual(value.failures, {});
  assert.equal(value.summaries[keyOf(0)].logs.length, 1);
  assert.equal(value.summaries[keyOf(1)].logs[0].action, "Error · MISSING_COLUMN");
  assert.deepEqual(value.summaries[keyOf(3)].tally, { total: 4, auto: 0, confirmed: 4, left: 0, unsaved: 0 }, "모두 저장 행이 있으면 파일 없이 바로 센다");
  const logQuery = calls.find(c => c.list === "CONTOSO_ValidationLogs");
  assert.ok(logQuery && !logQuery.filter.includes(`${keyOf(3)}-R`), "검수 단계 분야의 기록은 읽지 않는다");
  const rows = boardRows({ members: keys.map(key => ({ key, label: key.slice(-3), status: "" })), snaps: {}, failures: {}, activeKey: "", summaries: value.summaries, summaryFailures: value.failures });
  assert.deepEqual(rows.map(r => r.state), ["busy", "failed", "cancelled", "confirm", "empty"]);
  assert.match(rows[1].detail, /./);
});

test("행이 이상한 분야만 「읽지 못함」이고 다른 분야는 보인다(행 없음 · 다른 회차 실행 · 진단 상태 이상 · 결과 건수 불일치)", async () => {
  forgetReviewReasons();
  const fields: FieldSpec[] = [{ key: keyOf(0), people: 3 }, { key: keyOf(1), people: 3 }, { key: keyOf(2), people: 2, diag: [["a", "Draft"], ["b", "Draft"], ["c", "Draft"]] }, { key: keyOf(3), people: 2, file: false, diag: [["a", "Draft"]] }];
  const lists = listsOf(fields);
  lists.CONTOSO_Runs.find(r => r.Title === `${keyOf(1)}-R`)!.BatchKey = keyOf(0);
  const { deps } = fakeDeps(lists);
  const value = await readRoundSummary(ROUND, [...fields.map(f => f.key), keyOf(9)], deps);
  assert.deepEqual(Object.keys(value.summaries), [keyOf(0)]);
  assert.match(value.failures[keyOf(1)], /다른 실행/);
  assert.match(value.failures[keyOf(2)], /건수/);
  assert.match(value.failures[keyOf(3)], /건수/);
  assert.match(value.failures[keyOf(9)], /0건/);
});

test("10개 묶음 질의가 거절되면 그 묶음만 하나씩 다시 읽는다", async () => {
  forgetReviewReasons();
  const fields: FieldSpec[] = Array.from({ length: 12 }, (_, i) => ({ key: keyOf(i), people: 2, diag: [["a", "Draft"], ["b", "Confirmed"]] }));
  const { deps, calls } = fakeDeps(listsOf(fields), { failOr: "CONTOSO_Diagnostics" });
  const value = await readRoundSummary(ROUND, fields.map(f => f.key), deps);
  assert.equal(Object.keys(value.summaries).length, 12);
  assert.ok(Object.values(value.summaries).every(s => s.tally?.left === 1 && s.tally.confirmed === 1));
  assert.equal(calls.filter(c => c.list === "CONTOSO_Diagnostics").length, 2 + 12, "묶음 2번(실패 1 · 2개짜리 실패 1) + 하나씩 12번");
});

function manualClock() {
  const timers: { run: () => void; ms: number }[] = [];
  return { timers, schedule: (run: () => void, ms: number) => { timers.push({ run, ms }); return timers.length; }, cancel: () => {} };
}
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve)); };

test("숫자는 「세는 중」으로 먼저 보이고, 분야마다 사유를 읽는 대로 채운다. 두 번째 읽기부터는 기억한 사유를 쓴다", async () => {
  forgetReviewReasons();
  const fields: FieldSpec[] = Array.from({ length: 4 }, (_, i) => ({ key: keyOf(i), people: 5, diag: [["p0", "Confirmed"]] }));
  const { deps, reasonCalls, calls } = fakeDeps(listsOf(fields), { reasons: Object.fromEntries(fields.map(f => [f.key, ["p0", "p1", "p2"]])) });
  const updates: RoundSummary[] = [];
  const clock = manualClock();
  const stop = startSummaryPoll({ roundKey: ROUND, getKeys: () => fields.map(f => f.key), deps, onUpdate: v => updates.push(v), schedule: clock.schedule, cancel: clock.cancel });
  await settle();
  const first = updates[0];
  assert.ok(Object.values(first.summaries).every(s => s.tally === null), "처음 알림은 숫자 없이(세는 중)");
  const firstRows = boardRows({ members: fields.map(f => ({ key: f.key, label: f.key, status: "Review" })), snaps: {}, failures: {}, activeKey: "", summaries: first.summaries, summaryFailures: first.failures });
  assert.deepEqual(firstRows.map(r => r.state), ["counting", "counting", "counting", "counting"]);
  assert.equal(boardSummary(firstRows).counting, 4);
  assert.equal(updates.length, 1 + 4, "목록 1번 + 분야마다 1번씩 점진 반영");
  assert.equal(updates[1].summaries[keyOf(0)].tally?.left, 2, "사유 3명 중 1명은 확정 → 남은 검수 2명");
  assert.equal(updates[1].summaries[keyOf(3)].tally, null, "아직 안 읽은 분야는 그대로 세는 중");
  const done = updates.at(-1)!;
  assert.deepEqual(done.summaries[keyOf(2)].tally, { total: 5, auto: 2, confirmed: 1, left: 2, unsaved: 0 });
  assert.equal(reasonCalls.length, 4);
  assert.equal(clock.timers.at(-1)?.ms, SUMMARY_POLL_MS, "처리 중인 분야가 없으면 60초");
  const before = calls.length;
  clock.timers.at(-1)!.run();
  await settle();
  assert.equal(reasonCalls.length, 4, "두 번째 읽기는 결과 파일을 다시 읽지 않는다");
  assert.ok(updates.at(-1)!.summaries[keyOf(1)].tally, "두 번째 읽기는 처음부터 숫자가 있다");
  assert.ok(calls.length - before <= 3, "두 번째 읽기도 목록 질의 몇 번");
  stop();
});

test("전체 조회(loadSnapshot)가 읽은 검수 사유를 요약도 쓴다: 검수 화면에서 본 분야는 바로 숫자가 나온다", async () => {
  forgetReviewReasons();
  const fields: FieldSpec[] = [{ key: keyOf(0), people: 3 }];
  rememberReviewReasons(keyOf(0), `${keyOf(0)}-R`, ["p1"]);
  const { deps } = fakeDeps(listsOf(fields));
  const value = await readRoundSummary(ROUND, [keyOf(0)], deps);
  assert.deepEqual(value.summaries[keyOf(0)].tally, { total: 3, auto: 2, confirmed: 0, left: 1, unsaved: 0 });
});

test("결과 파일이 없어 사유를 못 읽은 분야는 「읽지 못함」(쉬운 말 · 자료 다시 올리기)이고 다음 읽기 동안에도 깜박이지 않는다", async () => {
  forgetReviewReasons();
  const fields: FieldSpec[] = [{ key: keyOf(0), people: 3 }, { key: keyOf(1), people: 3 }];
  const { deps, reasonCalls } = fakeDeps(listsOf(fields), { reasons: { [keyOf(1)]: [] }, failReasons: new Set([keyOf(0)]) });
  const updates: RoundSummary[] = [];
  const clock = manualClock();
  const stop = startSummaryPoll({ roundKey: ROUND, getKeys: () => fields.map(f => f.key), deps, onUpdate: v => updates.push(v), schedule: clock.schedule, cancel: clock.cancel });
  await settle();
  const last = updates.at(-1)!;
  assert.match(last.failures[keyOf(0)], /404/);
  assert.equal(last.summaries[keyOf(1)].tally?.auto, 3);
  const rows = boardRows({ members: fields.map(f => ({ key: f.key, label: f.key, status: "Review" })), snaps: {}, failures: {}, activeKey: "", summaries: last.summaries, summaryFailures: last.failures });
  assert.equal(rows[0].state, "unreadable");
  assert.equal(rows[0].action?.kind, "upload");
  assert.doesNotMatch(rows[0].detail, /SharePoint|HTTP|odata/);
  const seen = updates.length;
  clock.timers.at(-1)!.run();
  await settle();
  assert.ok(updates.slice(seen).every(v => v.failures[keyOf(0)]), "다시 읽는 동안에도 「읽지 못함」을 유지한다");
  assert.equal(reasonCalls.filter(k => k === keyOf(0)).length, 2, "다음 차례에 다시 시도한다");
  stop();
});

test("다른 곳에서 처리 중인 분야가 있으면 15초 뒤(이 탭이 처리 중인 분야뿐이면 60초), 목록 질의가 실패하면 모든 분야를 같은 사유로 「읽지 못함」, 멈춘 뒤 결과는 버린다", async () => {
  forgetReviewReasons();
  const fields: FieldSpec[] = [{ key: keyOf(0), status: "Processing", runStatus: "Running", step: 2 }, { key: keyOf(1), people: 2, diag: [["a", "Draft"], ["b", "Draft"]] }];
  const { deps } = fakeDeps(listsOf(fields));
  const clock = manualClock();
  assert.equal(SUMMARY_POLL_MS, 60000);
  assert.equal(SUMMARY_BUSY_POLL_MS, 15000);
  const stopOwn = startSummaryPoll({ roundKey: ROUND, getKeys: () => fields.map(f => f.key), deps, isOwn: key => key === keyOf(0), onUpdate: () => undefined, schedule: clock.schedule, cancel: clock.cancel });
  await settle();
  assert.equal(clock.timers.at(-1)?.ms, SUMMARY_POLL_MS, "이 탭이 처리 중인 분야는 진행을 이 탭 상태로 보이니 빨리 읽지 않는다 (J94)");
  stopOwn();
  let updates = 0;
  const stop = startSummaryPoll({ roundKey: ROUND, getKeys: () => fields.map(f => f.key), deps, onUpdate: () => { updates++; }, schedule: clock.schedule, cancel: clock.cancel });
  await settle();
  assert.equal(clock.timers.at(-1)?.ms, SUMMARY_BUSY_POLL_MS);
  stop();
  clock.timers.at(-1)!.run();
  await settle();
  assert.equal(updates, 1, "멈춘 뒤에는 알리지 않는다");

  const broken: SummaryDeps = { ...deps, readRows: async () => { throw new Error("SharePoint HTTP: 429"); } };
  let value: RoundSummary | undefined;
  const stop2 = startSummaryPoll({ roundKey: ROUND, getKeys: () => fields.map(f => f.key), deps: broken, onUpdate: v => { value = v; }, schedule: clock.schedule, cancel: clock.cancel });
  await settle();
  assert.deepEqual(Object.keys(value!.failures), fields.map(f => f.key));
  assert.deepEqual(value!.summaries, {});
  stop2();
});

test("처리 현황 화면 연결: 처리 현황 탭에서는 분야마다 전체 조회 대신 요약을 쓰고, KPI는 세는 중이면 숫자를 보이지 않는다", async () => {
  const { readFileSync } = await import("node:fs");
  const model = readFileSync(new URL("../src/screens/useAppModel.tsx", import.meta.url), "utf8");
  assert.match(model, /enabled: nav !== "status"/);
  assert.match(model, /useRoundSummaries\(\{\s*roundKey: grouped && nav === "status" \? activeRoundKey : null/);
  const screen = readFileSync(new URL("../src/screens/StatusScreen.tsx", import.meta.url), "utf8");
  assert.match(screen, /summaries: roundSummary\.summaries, summaryFailures: roundSummary\.failures/);
  assert.match(screen, /summary\.counting \? <b>세는 중<\/b>/);
});

const unused: BatchRound | undefined = undefined;
void unused;
