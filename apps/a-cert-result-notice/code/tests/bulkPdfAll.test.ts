// J108: 「모든 분야 PDF 일괄 생성」 계획 · 차례 진행 · 완료 알림(창 · 알림음)
import { appSource } from "./appSource.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { BulkPdfEnd, BulkPdfState } from "../src/data/bulkPdf.ts";
import {
  bulkDoneHeadline, bulkFieldLine, fieldPdfBlock, planBulkPdfAll, runBulkPdfAll,
  type BulkAllFieldInput, type BulkAllPlanItem, type BulkAllState,
} from "../src/data/bulkPdfAll.ts";
import { createDoneChime, notifyIfAllowed } from "../src/data/doneChime.ts";

const done = (id: string, name = id) => ({ id, name, aiStatus: "검수완료" });
const pending = (id: string) => ({ id, name: id, aiStatus: "검수대상" });
const field = (key: string, over: Partial<BulkAllFieldInput> = {}): BulkAllFieldInput => ({
  key, label: key, loaded: true, readError: null, activeRunId: `run-${key}`, run: { runId: `run-${key}`, status: "AwaitingReview" },
  candidates: [done(`${key}-1`), done(`${key}-2`)], drafts: {}, ...over,
});

test("plan: a field runs only when its own per-field button would run; otherwise it is skipped with a plain reason", () => {
  const plan = planBulkPdfAll([
    field("PM"),
    field("BA", { loaded: false }),
    field("WEB", { loaded: false, readError: "429" }),
    field("APP", { activeRunId: null, run: null }),
    field("AA", { run: { runId: "run-AA", status: "Running" } }),
    field("SEC", { run: { runId: "run-SEC", status: "Failed" } }),
    field("OLD", { run: { runId: "run-prev", status: "Failed" } }),
    field("REV", { candidates: [pending("r1"), pending("r2")] }),
    field("DRAFT", { candidates: [done("d1")], drafts: { d1: {} } }),
    field("NONE", { candidates: [] }),
  ]);
  const reasons = Object.fromEntries(plan.map(item => [item.key, item.kind === "skip" ? item.reason : "run"]));
  assert.deepEqual(reasons, {
    PM: "run",
    BA: "결과를 아직 읽는 중입니다",
    WEB: "결과를 읽지 못했습니다",
    APP: "처리 결과가 없습니다",
    AA: "처리 중입니다",
    SEC: "검수할 수 있는 상태가 아닙니다",
    OLD: "run",
    REV: "검수완료 인원이 없습니다(검수 대상 2명)",
    DRAFT: "검수완료 인원이 없습니다(검수 대상 1명)",
    NONE: "PDF를 만들 사람이 없습니다",
  });
  const pm = plan[0] as Extract<BulkAllPlanItem, { kind: "run" }>;
  assert.equal(pm.runId, "run-PM");
  assert.deepEqual(pm.targets.map(p => p.id), ["PM-1", "PM-2"]);
  assert.equal(fieldPdfBlock({ loaded: true, readError: null, activeRunId: "r", run: { runId: "r", status: "Completed" } }), null);
});

function finalOf(item: Extract<BulkAllPlanItem, { kind: "run" }>, end: BulkPdfEnd, failed = 0): BulkPdfState {
  const total = item.targets.length;
  return {
    running: false, end, total, done: end === "done" ? total : 1, saved: (end === "done" ? total : 1) - failed, existing: 0,
    failed: Array.from({ length: failed }, (_, i) => ({ id: `${item.key}-f${i}`, name: `${item.key} 실패${i}`, reason: "시간 초과" })),
    current: null, stage: "", startedAt: 0, endedAt: 1,
  } as BulkPdfState;
}

async function runPlan(plan: BulkAllPlanItem[], ends: Record<string, BulkPdfEnd | "throw">, opts: { stopAfter?: string; roundAfter?: string; failed?: Record<string, number> } = {}) {
  const order: string[] = [];
  const updates: BulkAllState[] = [];
  let active = 0, peak = 0, stop = false, round = false, clock = 100;
  const final = await runBulkPdfAll(plan, {
    runField: async (item, onField) => {
      active += 1; peak = Math.max(peak, active);
      order.push(item.key);
      await new Promise(resolve => setTimeout(resolve, 1));
      const end = ends[item.key] ?? "done";
      active -= 1;
      if (item.key === opts.stopAfter) stop = true;
      if (item.key === opts.roundAfter) round = true;
      if (end === "throw") throw new Error("boom");
      const state = finalOf(item, end, opts.failed?.[item.key]);
      onField(state);
      return state;
    },
    isStopRequested: () => stop,
    roundChanged: () => round,
    now: () => (clock += 10),
    onUpdate: state => updates.push(state),
  });
  return { order, updates, final, peak };
}

test("run: fields go strictly one at a time in plan order, skipped fields are listed, and the overall counts add up", async () => {
  const plan = planBulkPdfAll([field("PM"), field("BA", { run: { runId: "run-BA", status: "Running" } }), field("WEB"), field("AA")]);
  const { order, updates, final, peak } = await runPlan(plan, {}, { failed: { WEB: 1 } });
  assert.deepEqual(order, ["PM", "WEB", "AA"]);
  assert.equal(peak, 1, "never two fields at once (SharePoint request limits)");
  assert.equal(final.end, "done");
  assert.equal(final.running, false);
  assert.deepEqual(final.fields.map(f => [f.key, f.outcome]), [["PM", "done"], ["BA", "skipped"], ["WEB", "partial"], ["AA", "done"]]);
  assert.equal(final.runnable, 3);
  assert.equal(final.peopleTotal, 6);
  assert.equal(final.peopleDone, 6);
  assert.deepEqual(final.fields[2].failures, ["WEB 실패0 · 시간 초과"]);
  assert.ok(updates.some(u => u.running && u.position === 2 && u.current === "WEB"), "progress shows which field is running");
  assert.equal(updates.filter(u => !u.running).length, 1, "only one final update");
});

test("run: a field whose result changed is reported but the next field still runs", async () => {
  const plan = planBulkPdfAll([field("PM"), field("WEB"), field("AA")]);
  const { order, final } = await runPlan(plan, { PM: "run-changed" });
  assert.deepEqual(order, ["PM", "WEB", "AA"]);
  assert.equal(final.end, "done");
  assert.equal(final.fields[0].outcome, "stopped");
  assert.equal(final.fields[0].reason, "처리 결과가 새로 바뀌어 멈췄습니다");
});

for (const [end, expected] of [["stopped", "stopped"], ["failure-streak", "failure-streak"], ["round-changed", "round-changed"], ["locked", "locked"], ["throw", "error"]] as const) {
  test(`run: a field ending in ${end} halts the remaining fields as not started`, async () => {
    const plan = planBulkPdfAll([field("PM"), field("WEB"), field("AA")]);
    const { order, final } = await runPlan(plan, { WEB: end });
    assert.deepEqual(order, ["PM", "WEB"]);
    assert.equal(final.end, expected);
    assert.deepEqual(final.fields.map(f => f.outcome), ["done", "stopped", "not-started"]);
  });
}

test("run: stop pressed or round changed between fields stops before the next field starts", async () => {
  const plan = planBulkPdfAll([field("PM"), field("WEB"), field("AA")]);
  const stopped = await runPlan(plan, {}, { stopAfter: "PM" });
  assert.deepEqual(stopped.order, ["PM"]);
  assert.equal(stopped.final.end, "stopped");
  const moved = await runPlan(plan, {}, { roundAfter: "WEB" });
  assert.deepEqual(moved.order, ["PM", "WEB"]);
  assert.equal(moved.final.end, "round-changed");
  assert.equal(moved.final.fields[2].outcome, "not-started");
});

test("completion window text: tone and wording tell done, needs-check, stopped and failed apart", () => {
  const ok = { key: "PM", label: "PM", outcome: "done" as const, failed: 0, skippedPeople: 0 };
  const partial = { ...ok, key: "WEB", label: "SW(WEB)", outcome: "partial" as const, failed: 2, counts: "5명 중 3명 저장 · 0명 이미 있음 · 2명 실패" };
  assert.deepEqual(bulkDoneHeadline("done", [ok], true), { title: "모든 분야 PDF 일괄 생성 완료", tone: "ok", text: "모두 끝났습니다." });
  const warn = bulkDoneHeadline("done", [ok, partial], true);
  assert.equal(warn.tone, "warn");
  assert.match(warn.text, /2명이 실패했습니다\. 다시 누르면 이미 만든 PDF는 그대로 두고 나머지만 만듭니다\./);
  assert.match(bulkDoneHeadline("done", [partial], false).text, /「실패한 사람만 다시 시도」/);
  assert.equal(bulkDoneHeadline("stopped", [ok], true).title, "모든 분야 PDF 일괄 생성 중지됨");
  assert.equal(bulkDoneHeadline("failure-streak", [ok], false).tone, "error");
  assert.equal(bulkDoneHeadline("error", [], true).tone, "error");
  assert.equal(bulkFieldLine(partial), "SW(WEB) · 일부 실패 · 5명 중 3명 저장 · 0명 이미 있음 · 2명 실패");
  assert.equal(bulkFieldLine({ key: "AA", label: "AA", outcome: "skipped", reason: "처리 중입니다", failed: 0, skippedPeople: 0 }), "AA · 건너뜀 · 처리 중입니다");
  assert.equal(bulkFieldLine({ ...ok, skippedPeople: 3 }), "PM · 완료 · 검수 대상 3명은 건너뜀");
});

function fakeAudio(state = "suspended") {
  const log: string[] = [];
  const param = { setValueAtTime: (v: number) => log.push(`set ${v}`), exponentialRampToValueAtTime: () => undefined };
  const ctx = {
    state, currentTime: 0, destination: {},
    resume: async () => { log.push("resume"); ctx.state = "running"; },
    createOscillator: () => ({ type: "", frequency: param, connect: () => undefined, start: () => log.push("start"), stop: () => undefined }),
    createGain: () => ({ gain: { setValueAtTime: () => undefined, exponentialRampToValueAtTime: () => undefined }, connect: () => undefined }),
  };
  return { ctx, log };
}

test("chime: the audio context is created and woken on the click, and the finish plays a few short notes", () => {
  const { ctx, log } = fakeAudio();
  let made = 0;
  const chime = createDoneChime(() => { made += 1; return ctx; });
  assert.equal(chime.play("ok"), false, "no sound if the button never woke the audio");
  chime.prime();
  chime.prime();
  assert.equal(made, 1, "one context per app");
  assert.ok(log.includes("resume"), "a suspended context is resumed inside the click");
  assert.equal(chime.play("ok"), true);
  assert.equal(log.filter(line => line === "start").length, 3);
  assert.equal(chime.play("error"), true);
});

test("chime and browser notification never break the app: errors are swallowed, no permission is asked", () => {
  const broken = createDoneChime(() => { throw new Error("blocked"); });
  broken.prime();
  assert.equal(broken.play("warn"), false);
  const g = globalThis as unknown as { Notification?: unknown };
  const before = g.Notification;
  let asked = 0;
  let shown = 0;
  try {
    g.Notification = Object.assign(function () { shown += 1; }, { permission: "default", requestPermission: () => { asked += 1; } });
    assert.equal(notifyIfAllowed("t", "b"), false);
    g.Notification = Object.assign(function () { shown += 1; }, { permission: "granted", requestPermission: () => { asked += 1; } });
    assert.equal(notifyIfAllowed("t", "b"), true, "shown when already allowed and there is no document");
    assert.equal(asked, 0);
    assert.equal(shown, 1);
  } finally { g.Notification = before; }
});

const app = appSource();
const sidebar = readFileSync(new URL("../src/screens/RosterSidebar.tsx", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const dialog = readFileSync(new URL("../src/components/BulkPdfDoneDialog.tsx", import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("App wiring: both buttons share one field runner, prime the chime on the click, and announce once at the end", () => {
  assert.equal(app.match(/runBulkPdf\(targets,/g)?.length, 1, "the per-field button and all-fields use one runner");
  assert.ok(app.includes("runField: (item, onField) => runFieldPdf(item.key, item.runId, item.targets, item.skipped, home, onField)"));
  const all = app.slice(app.indexOf("async function handleBulkPdfAll"), app.indexOf("function stopBulkPdf"));
  const single = app.slice(app.indexOf("async function handleBulkPdf("), app.indexOf("async function handleBulkPdfAll"));
  for (const body of [all, single]) {
    assert.ok(body.indexOf("chime.current.prime()") >= 0 && body.indexOf("chime.current.prime()") < body.indexOf("await "), "the sound is woken before the first await");
    assert.equal(body.match(/announceDone\(/g)?.length, 1, "one alert per press");
  }
  assert.ok(all.includes("if (!canBulkAll || pdfLock.current.held) return;"), "all-fields obeys the same lock");
  assert.ok(app.includes("const bulkRunning = !!bulk?.running || !!bulkAll?.running;"), "tab-close warning covers the all-fields run");
  assert.ok(sidebar.includes("disabled={!canBulkAll}") && sidebar.includes("bp-start-all"), "the all-fields button is next to the per-field one");
  assert.ok(app.includes("<BulkPdfDoneDialog done={bulkDone}"), "the completion window is shown from the app frame on every tab");
  assert.ok(dialog.includes('role="alertdialog"') && dialog.includes("ok.current?.focus()"), "the window is announced and focused");
});
