import { appSource } from "./appSource.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  BULK_PDF_FAILURE_STREAK_LIMIT, bulkPdfCounts, bulkPdfEndMessage, bulkPdfSummary, createPdfLock, formatElapsed,
  planBulkPdf, runBulkPdf,
  type BulkPdfAbort, type BulkPdfDeps, type BulkPdfPerson, type BulkPdfState,
} from "../src/data/bulkPdf.ts";
import type { PdfSource, SavedPdf } from "../src/data/reportPdfPolicy.ts";

type Step = "prepare" | "find" | "generate" | "save";

const people = (...names: string[]): BulkPdfPerson[] => names.map((name, index) => ({ id: `emp-${index + 1}`, name }));
const sourceOf = (person: BulkPdfPerson) => ({ runId: "run-1", candidate: { id: person.id, name: person.name } }) as unknown as PdfSource;
const savedOf = (id: string) => ({ employeeId: id, serverRelativePath: `example/${id}.pdf` }) as unknown as SavedPdf;

// 실제 SharePoint·렌더러 대신 단계 호출을 기록하는 가짜. store는 "이미 저장된 PDF가 있는 사람"
function fake() {
  const f = {
    calls: [] as string[],
    updates: [] as BulkPdfState[],
    store: new Set<string>(),
    failures: new Map<string, { step: Step; message: string }>(),
    hooks: new Map<string, () => void | Promise<void>>(),
    abort: null as BulkPdfAbort | null,
    stop: false,
    now: 1_000,
    active: 0,
    peak: 0,
  };
  const step = async <T>(name: Step, id: string, work: () => T): Promise<T> => {
    f.calls.push(`${name}:${id}`);
    f.active += 1;
    f.peak = Math.max(f.peak, f.active);
    try {
      await Promise.resolve();
      await f.hooks.get(`${name}:${id}`)?.();
      const failure = f.failures.get(id);
      if (failure?.step === name) throw new Error(failure.message);
      return work();
    } finally {
      f.active -= 1;
    }
  };
  const deps: BulkPdfDeps = {
    prepare: person => step("prepare", person.id, () => sourceOf(person)),
    find: source => step("find", source.candidate.id, () => f.store.has(source.candidate.id) ? savedOf(source.candidate.id) : null),
    generate: (source, progress) => step("generate", source.candidate.id, () => {
      progress("페이지 구성 중");
      return { bytes: new Uint8Array([1, 2, 3]), pages: 2 };
    }),
    save: source => step("save", source.candidate.id, () => {
      f.store.add(source.candidate.id);
      return savedOf(source.candidate.id);
    }),
    shouldAbort: () => f.abort,
    isStopRequested: () => f.stop,
    now: () => f.now,
    onUpdate: state => { f.updates.push(state); },
  };
  return Object.assign(f, { deps });
}
const callsFor = (calls: string[], id: string) => calls.filter(call => call.endsWith(`:${id}`));

test("planBulkPdf takes only 검수완료 people without an unsaved draft, in roster order, and counts the rest as skipped", () => {
  const roster = [
    { id: "a", name: "예시A", aiStatus: "검수완료" },
    { id: "b", name: "예시B", aiStatus: "초안" },
    { id: "c", name: "예시C", aiStatus: "검수완료" },
    { id: "d", name: "예시D", aiStatus: "검수완료" },
  ];
  const plan = planBulkPdf(roster, { c: { edited: true } });
  assert.deepEqual(plan.targets, [{ id: "a", name: "예시A" }, { id: "d", name: "예시D" }]);
  assert.equal(plan.skipped, 2);
  const retry = planBulkPdf(roster, { c: { edited: true } }, new Set(["d", "b", "unknown"]));
  assert.deepEqual(retry.targets, [{ id: "d", name: "예시D" }], "retry never adds a review target or an unknown id");
  assert.equal(retry.skipped, 2, "skipped is counted over the whole roster");
  assert.deepEqual(planBulkPdf([], {}), { targets: [], skipped: 0 });
});

test("runs one person at a time through prepare, find, generate, save in the same order as the single button", async () => {
  const f = fake();
  const lock = createPdfLock();
  const state = await runBulkPdf(people("예시A", "예시B", "예시C"), f.deps, lock);
  assert.deepEqual(f.calls, [
    "prepare:emp-1", "find:emp-1", "generate:emp-1", "save:emp-1",
    "prepare:emp-2", "find:emp-2", "generate:emp-2", "save:emp-2",
    "prepare:emp-3", "find:emp-3", "generate:emp-3", "save:emp-3",
  ]);
  assert.equal(f.peak, 1, "never two people at once");
  assert.deepEqual([state.end, state.total, state.done, state.saved, state.existing, state.failed.length], ["done", 3, 3, 3, 0, 0]);
  assert.equal(state.running, false);
  assert.equal(lock.held, false);
});

test("a person who already has a saved PDF is reused: not regenerated, not saved again, counted as 이미 있음", async () => {
  const f = fake();
  f.store.add("emp-2");
  const state = await runBulkPdf(people("예시A", "예시B", "예시C"), f.deps, createPdfLock());
  assert.deepEqual(callsFor(f.calls, "emp-2"), ["prepare:emp-2", "find:emp-2"]);
  assert.deepEqual([state.saved, state.existing, state.failed.length, state.end], [2, 1, 0, "done"]);
});

test("one failure does not stop the batch; failures keep name and reason, and the summary line lists them", async () => {
  const f = fake();
  f.failures.set("emp-1", { step: "prepare", message: "검수 내용이 변경되었습니다" });
  f.failures.set("emp-3", { step: "generate", message: "렌더링 시간 초과" });
  f.failures.set("emp-4", { step: "save", message: "저장 권한이 없습니다" });
  const state = await runBulkPdf(people("예시A", "예시B", "예시C", "예시D", "예시E"), f.deps, createPdfLock());
  assert.equal(state.end, "done");
  assert.deepEqual([state.saved, state.existing], [2, 0]);
  assert.deepEqual(state.failed, [
    { id: "emp-1", name: "예시A", reason: "검수 내용이 변경되었습니다" },
    { id: "emp-3", name: "예시C", reason: "렌더링 시간 초과" },
    { id: "emp-4", name: "예시D", reason: "저장 권한이 없습니다" },
  ]);
  assert.ok(f.calls.includes("prepare:emp-5"), "people after the failures are still processed");
  assert.equal(bulkPdfCounts(state), "5명 중 2명 저장 · 0명 이미 있음 · 3명 실패");
  assert.equal(bulkPdfSummary(state, 2),
    "5명 중 2명 저장 · 0명 이미 있음 · 3명 실패(예시A · 검수 내용이 변경되었습니다, 예시C · 렌더링 시간 초과, 예시D · 저장 권한이 없습니다) · 검수 대상 2명은 건너뜀");
});

test("failure reasons are flattened to one line and capped", async () => {
  const f = fake();
  f.failures.set("emp-1", { step: "find", message: `첫 줄\n  둘째 줄 ${"가".repeat(400)}` });
  const state = await runBulkPdf(people("예시A"), f.deps, createPdfLock());
  const [failure] = state.failed;
  assert.ok(failure.reason.startsWith("첫 줄 둘째 줄 가"));
  assert.ok(!/\s{2}|\n/.test(failure.reason));
  assert.ok(failure.reason.length <= 161 && failure.reason.endsWith("…"));
});

test("stops after BULK_PDF_FAILURE_STREAK_LIMIT consecutive failures instead of burning time on a systemic problem", async () => {
  assert.equal(BULK_PDF_FAILURE_STREAK_LIMIT, 3);
  const f = fake();
  for (const id of ["emp-1", "emp-2", "emp-3"]) f.failures.set(id, { step: "save", message: "403" });
  const state = await runBulkPdf(people("예시A", "예시B", "예시C", "예시D", "예시E"), f.deps, createPdfLock());
  assert.equal(state.end, "failure-streak");
  assert.equal(state.failed.length, 3);
  assert.equal(state.done, 3);
  assert.deepEqual(callsFor(f.calls, "emp-4"), [], "the fourth person is never started");
  assert.match(bulkPdfEndMessage(state), /연속 3명이 실패해 중지/);
  assert.match(bulkPdfSummary(state), /2명은 처리하지 못함/);
});

test("a success or a reused PDF resets the consecutive-failure count", async () => {
  const f = fake();
  f.store.add("emp-3");
  for (const id of ["emp-1", "emp-2", "emp-4", "emp-5", "emp-7"]) f.failures.set(id, { step: "prepare", message: "일시 오류" });
  const state = await runBulkPdf(people("예시A", "예시B", "예시C", "예시D", "예시E", "예시F", "예시G"), f.deps, createPdfLock());
  assert.equal(state.end, "done", "fail, fail, reused, fail, fail, saved, fail: without the resets the count would reach three");
  assert.equal(state.failed.length, 5);
  assert.equal(state.saved, 1);
  assert.equal(state.existing, 1);
});

test("a stop request is honored between people: the person in progress is finished and saved, the rest are left", async () => {
  const f = fake();
  f.hooks.set("generate:emp-2", () => { f.stop = true; });
  const state = await runBulkPdf(people("예시A", "예시B", "예시C", "예시D"), f.deps, createPdfLock());
  assert.equal(state.end, "stopped");
  assert.deepEqual([state.saved, state.done, state.failed.length], [2, 2, 0]);
  assert.ok(f.store.has("emp-2"), "the person being made when stop was pressed is saved");
  assert.deepEqual(callsFor(f.calls, "emp-3"), []);
  assert.match(bulkPdfEndMessage(state), /중지했습니다\. 남은 2명은 만들지 않았습니다\. 다시 누르면 이어서/);
  const early = fake();
  early.stop = true;
  const none = await runBulkPdf(people("예시A"), early.deps, createPdfLock());
  assert.equal(none.end, "stopped");
  assert.deepEqual(early.calls, []);
});

test("resume: pressing again after a stop reuses the saved people and continues with the rest", async () => {
  const f = fake();
  const roster = people("예시A", "예시B", "예시C", "예시D");
  f.hooks.set("generate:emp-2", () => { f.stop = true; });
  const first = await runBulkPdf(roster, f.deps, createPdfLock());
  assert.equal(first.end, "stopped");
  f.stop = false;
  f.hooks.clear();
  f.calls.length = 0;
  const second = await runBulkPdf(roster, f.deps, createPdfLock());
  assert.deepEqual([second.end, second.existing, second.saved, second.failed.length], ["done", 2, 2, 0]);
  assert.deepEqual(f.calls.filter(call => call.startsWith("generate:")), ["generate:emp-3", "generate:emp-4"]);
  assert.deepEqual(f.calls.filter(call => call.startsWith("save:")), ["save:emp-3", "save:emp-4"]);
});

test("retrying only the failed people leaves everyone else untouched", async () => {
  const f = fake();
  const roster = [
    { id: "emp-1", name: "예시A", aiStatus: "검수완료" },
    { id: "emp-2", name: "예시B", aiStatus: "검수완료" },
    { id: "emp-3", name: "예시C", aiStatus: "검수완료" },
  ];
  f.failures.set("emp-2", { step: "generate", message: "일시 오류" });
  const first = await runBulkPdf(planBulkPdf(roster, {}).targets, f.deps, createPdfLock());
  assert.deepEqual(first.failed.map(item => item.id), ["emp-2"]);
  f.failures.clear();
  f.calls.length = 0;
  const retryPlan = planBulkPdf(roster, {}, new Set(first.failed.map(item => item.id)));
  const retry = await runBulkPdf(retryPlan.targets, f.deps, createPdfLock());
  assert.deepEqual(f.calls, ["prepare:emp-2", "find:emp-2", "generate:emp-2", "save:emp-2"]);
  assert.deepEqual([retry.total, retry.saved, retry.failed.length, retry.end], [1, 1, 0, "done"]);
});

test("lock: a second bulk run is refused without touching anything while the first is in progress", async () => {
  const f = fake();
  const lock = createPdfLock();
  let open!: () => void;
  const gate = new Promise<void>(resolve => { open = resolve; });
  f.hooks.set("generate:emp-1", () => gate);
  const first = runBulkPdf(people("예시A", "예시B"), f.deps, lock);
  await Promise.resolve();
  assert.equal(lock.held, true);
  const callsBefore = f.calls.length;
  const updatesBefore = f.updates.length;
  const refused = await runBulkPdf(people("예시C"), f.deps, lock);
  assert.equal(refused.end, "locked");
  assert.equal(refused.running, false);
  assert.equal(f.calls.length, callsBefore, "the refused run calls no dependency");
  assert.equal(f.updates.length, updatesBefore, "the refused run does not overwrite the running screen state");
  open();
  const done = await first;
  assert.deepEqual([done.end, done.saved], ["done", 2]);
  assert.equal(lock.held, false);
  assert.equal((await runBulkPdf(people("예시C"), f.deps, lock)).end, "done", "lock is free again afterwards");
});

test("lock: two runs started in the same tick - exactly one runs", async () => {
  const f = fake();
  const lock = createPdfLock();
  const ends = (await Promise.all([runBulkPdf(people("예시A"), f.deps, lock), runBulkPdf(people("예시B"), f.deps, lock)])).map(state => state.end).sort();
  assert.deepEqual(ends, ["done", "locked"]);
  assert.equal(f.peak, 1);
});

test("lock is shared with the single-person button in both directions", async () => {
  const f = fake();
  const lock = createPdfLock();
  assert.equal(lock.tryAcquire(), true, "single-person button holds the lock");
  const refused = await runBulkPdf(people("예시A"), f.deps, lock);
  assert.equal(refused.end, "locked");
  assert.deepEqual(f.calls, []);
  lock.release();
  let open!: () => void;
  f.hooks.set("prepare:emp-1", () => new Promise<void>(resolve => { open = resolve; }));
  const running = runBulkPdf(people("예시A"), f.deps, lock);
  await Promise.resolve();
  assert.equal(lock.held, true);
  assert.equal(lock.tryAcquire(), false, "single-person button cannot start during the batch");
  await Promise.resolve();
  open();
  await running;
  assert.equal(lock.tryAcquire(), true);
});

test("lock is released even when an unexpected error escapes the run, and the screen state shows it ended", async () => {
  const f = fake();
  const lock = createPdfLock();
  f.deps.shouldAbort = () => { throw new Error("boom"); };
  await assert.rejects(runBulkPdf(people("예시A"), f.deps, lock), /boom/);
  assert.equal(lock.held, false);
  const last = f.updates.at(-1);
  assert.ok(last && !last.running && last.end === null);
  assert.match(bulkPdfEndMessage(last), /예기치 않은 오류/);
});

test("a failing screen update callback does not stop the run", async () => {
  const f = fake();
  f.deps.onUpdate = () => { throw new Error("render failed"); };
  const state = await runBulkPdf(people("예시A", "예시B"), f.deps, createPdfLock());
  assert.deepEqual([state.end, state.saved], ["done", 2]);
});

test("aborts when the run changes: the person in progress is neither saved nor counted as failed", async () => {
  const f = fake();
  f.hooks.set("generate:emp-2", () => { f.abort = "run-changed"; });
  const lock = createPdfLock();
  const state = await runBulkPdf(people("예시A", "예시B", "예시C"), f.deps, lock);
  assert.equal(state.end, "run-changed");
  assert.deepEqual([state.saved, state.done, state.failed.length], [1, 1, 0]);
  assert.ok(callsFor(f.calls, "emp-2").includes("generate:emp-2"));
  assert.ok(!f.calls.includes("save:emp-2"), "nothing is saved for the old run");
  assert.deepEqual(callsFor(f.calls, "emp-3"), []);
  assert.equal(lock.held, false);
  assert.match(bulkPdfEndMessage(state), /새로 바뀌어 중지했습니다\. 남은 2명/);
});

test("aborts when the round changes, checked before every step", async () => {
  for (const [hook, lastStep] of [["prepare:emp-1", "prepare"], ["find:emp-1", "find"], ["generate:emp-1", "generate"]] as const) {
    const f = fake();
    f.hooks.set(hook, () => { f.abort = "round-changed"; });
    const state = await runBulkPdf(people("예시A", "예시B"), f.deps, createPdfLock());
    assert.equal(state.end, "round-changed", hook);
    assert.equal(f.calls.at(-1), `${lastStep}:emp-1`, `no step after ${lastStep}`);
    assert.deepEqual([state.saved, state.existing, state.failed.length, state.done], [0, 0, 0, 0]);
    assert.match(bulkPdfEndMessage(state), /^회차가 바뀌어 중지했습니다\. 남은 2명/);
  }
});

test("a change before the next person stops the run without starting that person", async () => {
  const f = fake();
  f.hooks.set("save:emp-1", () => { f.abort = "round-changed"; });
  const state = await runBulkPdf(people("예시A", "예시B"), f.deps, createPdfLock());
  assert.equal(state.end, "round-changed");
  assert.deepEqual([state.saved, state.done], [1, 1]);
  assert.deepEqual(callsFor(f.calls, "emp-2"), []);
});

test("an error caused by the run change is not recorded as that person's failure", async () => {
  const f = fake();
  f.failures.set("emp-1", { step: "find", message: "실행이 바뀌었습니다" });
  f.hooks.set("find:emp-1", () => { f.abort = "run-changed"; });
  const state = await runBulkPdf(people("예시A", "예시B"), f.deps, createPdfLock());
  assert.equal(state.end, "run-changed");
  assert.deepEqual([state.failed.length, state.done], [0, 0]);
});

test("progress updates carry k/N, the current person, the stage and an injected clock; each update is a copy", async () => {
  const f = fake();
  f.hooks.set("generate:emp-1", () => { f.now += 42_000; });
  f.hooks.set("generate:emp-2", () => { f.now += 42_000; });
  const state = await runBulkPdf(people("예시A", "예시B"), f.deps, createPdfLock());
  const running = f.updates.filter(update => update.running);
  assert.ok(running.every(update => update.total === 2 && update.startedAt === 1_000 && update.endedAt === null));
  assert.deepEqual([...new Set(running.map(update => update.current?.name))], [undefined, "예시A", "예시B"]);
  assert.ok(running.some(update => update.stage === "성적표 PDF 만드는 중"));
  assert.ok(running.some(update => update.stage === "페이지 구성 중"), "the renderer's own progress text is passed through");
  assert.deepEqual(running.map(update => update.done), [...running.map(update => update.done)].sort(), "done never goes back");
  const last = f.updates.at(-1)!;
  assert.deepEqual([last.running, last.current, last.end, last.done], [false, null, "done", 2]);
  assert.equal(state.endedAt! - state.startedAt, 84_000);
  assert.equal(formatElapsed(state.endedAt! - state.startedAt), "01:24");
  assert.notEqual(f.updates[0].failed, f.updates[1].failed);
});

test("formatElapsed shows mm:ss and never goes negative", () => {
  assert.equal(formatElapsed(0), "00:00");
  assert.equal(formatElapsed(59_999), "00:59");
  assert.equal(formatElapsed(61_000), "01:01");
  assert.equal(formatElapsed(3_600_000), "60:00");
  assert.equal(formatElapsed(-5_000), "00:00");
  assert.equal(formatElapsed(Number.NaN), "00:00");
});

test("end messages say why it stopped and what pressing again does", () => {
  const base: BulkPdfState = { running: false, end: "done", total: 6, done: 6, saved: 4, existing: 2, failed: [], current: null, stage: "", startedAt: 0, endedAt: 1 };
  assert.equal(bulkPdfSummary(base), "6명 중 4명 저장 · 2명 이미 있음 · 0명 실패");
  assert.equal(bulkPdfSummary(base, 3), "6명 중 4명 저장 · 2명 이미 있음 · 0명 실패 · 검수 대상 3명은 건너뜀");
  assert.equal(bulkPdfEndMessage(base), "모두 끝났습니다.");
  assert.match(bulkPdfEndMessage({ ...base, failed: [{ id: "x", name: "예시A", reason: "r" }] }), /실패한 사람만 다시 시도/);
  assert.match(bulkPdfEndMessage({ ...base, end: "stopped", done: 3 }), /남은 3명.*다시 누르면 이어서/);
  assert.match(bulkPdfEndMessage({ ...base, end: "round-changed", done: 3 }), /회차가 바뀌어 중지했습니다/);
  assert.match(bulkPdfEndMessage({ ...base, end: "locked" }), /다른 PDF 작업/);
  const many = Array.from({ length: 7 }, (_, index) => ({ id: `emp-${index}`, name: `예시${index}`, reason: "시간 초과" }));
  const capped = bulkPdfSummary({ ...base, total: 9, done: 9, saved: 2, existing: 0, failed: many });
  assert.match(capped, /^9명 중 2명 저장 · 0명 이미 있음 · 7명 실패\(예시0 · 시간 초과, .*예시4 · 시간 초과, 외 2명\)$/);
  assert.ok(!capped.includes("예시5"), "the one-line summary lists only the first few; the panel lists everyone");
});

const app = appSource();
const sharepoint = readFileSync(new URL("../src/data/sharepoint.ts", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const panel = readFileSync(new URL("../src/components/BulkPdfPanel.tsx", import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("App wiring: one shared lock, the single-person defenses unchanged, the same SharePoint functions in the batch", () => {
  assert.ok(app.includes("createPdfLock"), "batch and single button share one lock object");
  assert.equal(app.match(/pdfLock\.current\.tryAcquire\(\)/g)?.length, 1, "single-person button takes the shared lock");
  assert.ok(app.includes("pdfLock.current.held"), "single-person button refuses while the batch holds the lock");
  assert.ok(app.includes("runBulkPdf("), "batch runs through the tested orchestration");
  assert.ok(app.includes("prepare: person => pdf.prepare(person.id)"), "batch prepares each person with the fixed round and run");
  assert.ok(app.includes("const pdf = reviewedPdfSession(key, runId);"), "batch and single button use one PDF session per press, fixed to the round and run");
  assert.ok(app.includes("find: source => pdf.find(source)") && app.includes("save: (source, bytes, pages) => pdf.save(source, bytes, pages)"), "batch reuses and saves through the session");
  assert.ok(app.includes("pdfLock.current, { saveConcurrency: BULK_PDF_SAVE_CONCURRENCY }"), "the app overlaps saving with the next person's rendering");
  assert.ok(app.includes("likelySaved: () => pdf.likelySaved()"), "resuming starts with the people left");
  assert.ok(app.includes("await pdf.prepare(employeeId)") && app.includes("await pdf.find(source)") && app.includes("await pdf.save(source, generated.bytes, generated.pages)"), "single button goes through the same session steps");
  assert.ok(app.includes('await import("../data/renderReportPdf")'), "renderer is still loaded on demand");
  assert.ok(app.includes("planBulkPdf("), "batch targets come from the shared eligibility rule");
  assert.ok(app.includes('"beforeunload"'), "closing the tab while it runs is warned about");
  // 5초 새로고침으로 canReview가 깜박이므로 사람마다 다시 보지 않는다
  const start = app.indexOf("runBulkPdf(");
  const end = app.indexOf("}, pdfLock.current", start);
  assert.ok(start > 0 && end > start, "the batch call hands the shared lock over");
  const deps = app.slice(start, end);
  assert.ok(!deps.includes("canReview"), "per-person checks must not read canReview");
  assert.ok(deps.includes("stillSelected(home.key, home.revision)") && deps.includes("fieldRunChanged(key, runId)"), "round and run are checked per person");
  const changed = app.slice(app.indexOf("function fieldRunChanged"), app.indexOf("function runFieldPdf"));
  assert.ok(changed.includes("loadedRun.current !== runId"), "the field on screen compares with the run just read");
  assert.ok(changed.includes("snapsRef.current[key]?.batch.activeRunId"), "another field compares with its own latest snapshot");
  assert.ok(deps.includes("isStopRequested: () => bulkStop.current"), "the stop button is read between people");
});

test("the progress panel keeps working through the 5-second refresh: its stop button never depends on canReview or busy", () => {
  assert.ok(!/canReview|busy/.test(panel), "the panel only gets plain props");
  assert.ok(panel.includes("disabled={stopping}"), "stop is disabled only after it was pressed");
  assert.ok(panel.includes("실패한 {failed.length}명만 다시 시도"), "failed people can be retried alone");
});

test("prepareReviewedPdf, used for every person by the batch, still re-checks the run and reads the saved review fresh", () => {
  const start = sharepoint.indexOf("export async function prepareReviewedPdf");
  const end = sharepoint.indexOf("\n}\n", start);
  assert.ok(start > 0 && end > start);
  const body = sharepoint.slice(start, end);
  assert.ok(body.includes("await assertReviewRun(key, runId);"), "run is re-checked");
  assert.equal(body.match(/assertReviewRun\(key, runId\)/g)?.length, 2, "checked up front and before returning");
  assert.ok(body.includes('readRows("CONTOSO_Diagnostics"'), "the saved review is always read fresh");
  // 묶음(reviewedPdfSession)은 스냅숏을 기억하되, 사람마다·저장 단계마다 실행 행과 그 사람의 진단 행을 새로 읽는다
  const session = sharepoint.slice(sharepoint.indexOf("async function readPdfState"), sharepoint.indexOf("export function reviewedPdfSession"));
  assert.ok(session.includes('readRows("CONTOSO_Diagnostics", pdfDiagnosticFilter(runId, employeeId))') && session.includes("runRow(runId)"));
  assert.ok(session.includes("const latest = await batchRow(key);"), "the round row is read again after the other reads");
});

test("resume: people whose saved PDF still matches go last, so the batch starts with the people left; a wrong hint only changes the order", async () => {
  const f = fake();
  f.store.add("emp-1"); f.store.add("emp-3");
  const hinted = new Set(["emp-1", "emp-3", "emp-4"]); // emp-4는 힌트가 틀렸다(저장본 없음)
  f.deps.likelySaved = async () => hinted;
  const state = await runBulkPdf(people("예시A", "예시B", "예시C", "예시D", "예시E"), f.deps, createPdfLock());
  assert.deepEqual(f.calls.filter(call => call.startsWith("prepare:")), ["prepare:emp-2", "prepare:emp-5", "prepare:emp-1", "prepare:emp-3", "prepare:emp-4"]);
  assert.deepEqual([state.end, state.done, state.saved, state.existing, state.failed.length], ["done", 5, 3, 2, 0]);
  assert.deepEqual(callsFor(f.calls, "emp-1"), ["prepare:emp-1", "find:emp-1"], "a reused PDF is still confirmed by find, never re-rendered");
  assert.deepEqual(callsFor(f.calls, "emp-4"), ["prepare:emp-4", "find:emp-4", "generate:emp-4", "save:emp-4"]);
});

test("resume: a failing hint falls back to roster order, and stopping during the hint still releases the lock", async () => {
  const f = fake();
  f.deps.likelySaved = async () => { throw new Error("읽기 실패"); };
  const lock = createPdfLock();
  const state = await runBulkPdf(people("예시A", "예시B"), f.deps, lock, { saveConcurrency: 2 });
  assert.deepEqual(f.calls.filter(call => call.startsWith("prepare:")), ["prepare:emp-1", "prepare:emp-2"]);
  assert.equal(state.saved, 2);
  const g = fake();
  g.deps.likelySaved = async () => { g.stop = true; return new Set(); };
  const stopped = await runBulkPdf(people("예시A"), g.deps, lock);
  assert.deepEqual([stopped.end, stopped.done, g.calls.length, lock.held], ["stopped", 0, 0, false]);
});

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
function counted(f: ReturnType<typeof fake>, step: "generate" | "save") {
  const meter = { now: 0, peak: 0 };
  const inner = f.deps[step] as (...args: unknown[]) => Promise<unknown>;
  (f.deps as unknown as Record<string, unknown>)[step] = async (...args: unknown[]) => {
    meter.now += 1;
    meter.peak = Math.max(meter.peak, meter.now);
    try { return await inner(...args); } finally { meter.now -= 1; }
  };
  return meter;
}

test("with saveConcurrency 2, saving overlaps the next person's rendering, rendering stays one at a time in roster order, and at most 2 saves run", async () => {
  const f = fake();
  const generating = counted(f, "generate");
  const saving = counted(f, "save");
  let secondStarted!: () => void;
  const started = new Promise<void>(resolve => { secondStarted = resolve; });
  f.hooks.set("generate:emp-2", () => { secondStarted(); });
  f.hooks.set("save:emp-1", () => Promise.race([started, sleep(1000).then(() => { throw new Error("저장이 다음 사람 그리기와 겹치지 않았다"); })]));
  for (const id of ["emp-2", "emp-3", "emp-4", "emp-5"]) f.hooks.set(`save:${id}`, () => sleep(10));
  const lock = createPdfLock();
  const state = await runBulkPdf(people("예시A", "예시B", "예시C", "예시D", "예시E"), f.deps, lock, { saveConcurrency: 2 });
  assert.deepEqual([state.end, state.done, state.saved, state.failed.length], ["done", 5, 5, 0]);
  assert.equal(generating.peak, 1, "rendering is never doubled");
  assert.equal(saving.peak, 2, "saves overlap but stay within the limit");
  assert.deepEqual(f.calls.filter(call => call.startsWith("generate:")), ["generate:emp-1", "generate:emp-2", "generate:emp-3", "generate:emp-4", "generate:emp-5"]);
  for (const id of ["emp-1", "emp-3", "emp-5"]) assert.deepEqual(callsFor(f.calls, id), [`prepare:${id}`, `find:${id}`, `generate:${id}`, `save:${id}`]);
  assert.equal(lock.held, false);
  const last = f.updates.at(-1)!;
  assert.deepEqual([last.running, last.saved, last.current], [false, 5, null]);
});

test("with saveConcurrency 2, failures are counted as saves finish and 3 in a row still stop new people", async () => {
  const f = fake();
  for (const id of ["emp-1", "emp-2", "emp-3"]) f.failures.set(id, { step: "save", message: "403" });
  const state = await runBulkPdf(people("예시A", "예시B", "예시C", "예시D", "예시E", "예시F"), f.deps, createPdfLock(), { saveConcurrency: 2 });
  assert.equal(state.end, "failure-streak");
  assert.deepEqual(state.failed.map(item => item.id), ["emp-1", "emp-2", "emp-3"]);
  assert.ok(!f.calls.includes("save:emp-5") && !f.calls.includes("prepare:emp-6"), "no new save or person after the streak");
  assert.equal(state.done, state.saved + state.existing + state.failed.length);
});

test("with saveConcurrency 2, stop finishes the person being rendered and waits for saves in flight before releasing the lock", async () => {
  const f = fake();
  const lock = createPdfLock();
  f.hooks.set("save:emp-1", () => sleep(30));
  f.hooks.set("generate:emp-2", () => { f.stop = true; });
  let heldDuringSave = false;
  f.hooks.set("save:emp-2", async () => { await sleep(10); heldDuringSave = lock.held; });
  const state = await runBulkPdf(people("예시A", "예시B", "예시C"), f.deps, lock, { saveConcurrency: 2 });
  assert.deepEqual([state.end, state.saved, state.done], ["stopped", 2, 2]);
  assert.ok(!f.calls.includes("prepare:emp-3"));
  assert.ok(heldDuringSave, "the lock is kept until every save finished");
  assert.equal(lock.held, false);
  assert.match(bulkPdfEndMessage(state), /남은 1명/);
});

test("with saveConcurrency 2, a run change during a save in flight is not counted as a failure and stops the batch", async () => {
  const f = fake();
  f.hooks.set("save:emp-1", async () => { await sleep(5); f.abort = "run-changed"; throw new Error("PDF 생성 중 공개 실행 또는 검수 내용이 변경되었습니다."); });
  f.hooks.set("generate:emp-2", () => sleep(30));
  const state = await runBulkPdf(people("예시A", "예시B", "예시C"), f.deps, createPdfLock(), { saveConcurrency: 2 });
  assert.equal(state.end, "run-changed");
  assert.equal(state.failed.length, 0);
  assert.ok(!f.calls.includes("prepare:emp-3"));
});
