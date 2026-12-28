import { appSource } from "./appSource.mjs";
// 원본 확인 화면의 규칙: 확정 전에는 키를 쓰지 않고, 파일이 빠진 분야는 체크할 수 없다.
// tests/fixtures/intakePlanSample.json은 backend/intake_plan.py가 만든 확인표(모의 원본, SW(APP)의 정오답 링크 파일만 뺌)다.
// 다시 만들 때: python backend/generate_standard_mock_inputs.py --output <빈 폴더> --include-not-applied 로 만든 뒤
// SW(APP)_1차수_result_links 파일을 지우고 python backend/intake_plan.py --input-dir <폴더> --output tests/fixtures/intakePlanSample.json
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  blockReasons, checkAllVisible, confirmIntake, confirmProblems, criteriaProblems, effectiveExamDate, emptySelection, examDateProblem,
  excludedTotal, expectedKey, fixedPlanSource, isSelectable, parseIntakePlan, setExamDate, summarize, toggleRow,
  uncheckAll, visibleRows, type BatchRequest, type IntakePlan, type IntakeRow,
} from "../src/domain/intake.ts";
import { batchKey } from "../src/domain/intakeKeys.ts";

const SAMPLE = JSON.parse(readFileSync(new URL("./fixtures/intakePlanSample.json", import.meta.url), "utf8")) as Record<string, unknown>;
const NONE: ReadonlySet<string> = new Set();

function sample(): IntakePlan {
  return parseIntakePlan(structuredClone(SAMPLE));
}

function row(plan: IntakePlan, label: string): IntakeRow {
  const found = plan.rows.find(item => item.label === label);
  assert.ok(found, label);
  return found;
}

function recorder(failOn: string[] = []) {
  const calls: BatchRequest[] = [];
  const create = async (request: BatchRequest) => {
    calls.push(request);
    if (failOn.includes(request.key)) throw new Error("이미 존재하는 회차입니다.");
    return request;
  };
  return { calls, create };
}

test("확인표: 파이썬이 만든 JSON을 읽고, 모든 줄의 키가 앱이 만드는 키와 글자까지 같다", () => {
  const plan = sample();
  assert.equal(plan.year, 2026);
  assert.equal(plan.rows.length, 24);
  for (const item of plan.rows) {
    assert.equal(item.key, batchKey(plan.year, item.round, item.field, item.online), item.label);
    assert.equal(expectedKey(plan.year, item), item.key);
  }
  assert.equal(new Set(plan.rows.map(item => item.key)).size, 24);
});

test("확인표: 모양이 틀리면 한국어 오류로 멈춘다", () => {
  assert.throws(() => parseIntakePlan("{"), /JSON으로 읽을 수 없습니다/);
  assert.throws(() => parseIntakePlan({ ...SAMPLE, schema: "intake-plan-v0" }), /지원하지 않는 확인표 버전/);
  assert.throws(() => parseIntakePlan({ ...SAMPLE, year: "2026" }), /시행 연도/);
  assert.throws(() => parseIntakePlan({ ...SAMPLE, sittings: undefined }), /분야 목록/);
  const broken = structuredClone(SAMPLE) as { sittings: Record<string, unknown>[] };
  broken.sittings[0].round = 6;
  assert.throws(() => parseIntakePlan(broken), /차수가 1~5 중 하나가 아닙니다/);
  const twice = structuredClone(SAMPLE) as { sittings: Record<string, unknown>[] };
  twice.sittings[1].key = twice.sittings[0].key;
  assert.throws(() => parseIntakePlan(twice), /같은 키가 두 번/);
  const unknownRole = structuredClone(SAMPLE) as { sittings: Record<string, unknown>[] };
  unknownRole.sittings[0].missing = ["zip"];
  assert.throws(() => parseIntakePlan(unknownRole), /알 수 없는 파일 종류/);
});

test("확인표: 사람 이름이나 이메일 칸이 없다", () => {
  assert.doesNotMatch(JSON.stringify(SAMPLE), /@/);
});

test("파일이 빠진 분야는 빨간 표시(막는 이유)가 있고 체크할 수 없다", () => {
  const plan = sample();
  const app = row(plan, "SW(APP)");
  assert.deepEqual(app.missing, ["links"]);
  assert.equal(isSelectable(plan, app), false);
  assert.match(blockReasons(plan, app).join("\n"), /파일이 없습니다: 정오답 링크/);
  const next = toggleRow(plan, emptySelection(), app.key);
  assert.deepEqual(next.checked, []);
  assert.equal(next, emptySelection());
});

test("체크할 수 있는 분야는 켜고 끌 수 있다", () => {
  const plan = sample();
  const pm = row(plan, "PM");
  assert.equal(isSelectable(plan, pm), true);
  const on = toggleRow(plan, emptySelection(), pm.key);
  assert.deepEqual(on.checked, [pm.key]);
  assert.deepEqual(toggleRow(plan, on, pm.key).checked, []);
});

test("이미 같은 키의 회차가 있으면 체크할 수 없다", () => {
  const plan = sample();
  const pm = row(plan, "PM");
  assert.equal(isSelectable(plan, pm, new Set([pm.key])), false);
  assert.match(blockReasons(plan, pm, new Set([pm.key])).join(), /이미 있습니다/);
  assert.deepEqual(toggleRow(plan, emptySelection(), pm.key, new Set([pm.key])).checked, []);
});

test("앱이 모르는 분야나 키가 다른 줄은 막는다", () => {
  const plan = sample();
  const odd: IntakePlan = { ...plan, rows: [{ ...row(plan, "PM"), field: "없는 분야" }, { ...row(plan, "DE"), key: "2026-1-ZZZ" }] };
  assert.match(blockReasons(odd, odd.rows[0]).join(), /키를 만들 수 없는 분야/);
  assert.match(blockReasons(odd, odd.rows[1]).join(), /키가 앱이 만드는 키와 다릅니다/);
});

test("준비가 안 됐다고 표시된 줄은 이유가 없어도 막는다", () => {
  const plan = sample();
  const pending: IntakePlan = { ...plan, rows: [{ ...row(plan, "PM"), ready: false }] };
  assert.deepEqual(blockReasons(pending, pending.rows[0]), ["처리 준비가 끝나지 않은 분야입니다"]);
});

test("검색은 이름 · 분야 · 키를 보고 대소문자를 가리지 않으며 공백으로 나눈 낱말이 모두 들어 있으면 일치한다", () => {
  const plan = sample();
  const web = visibleRows(plan, { query: "sw web", readyOnly: false });
  assert.deepEqual(web.map(item => item.field), ["SW(WEB)", "SW(WEB)"]);
  assert.ok(visibleRows(plan, { query: "2026-1-pm_on", readyOnly: false }).every(item => item.key === "2026-1-PM_ON"));
  assert.equal(visibleRows(plan, { query: "", readyOnly: false }).length, 24);
  assert.equal(visibleRows(plan, { query: "없는검색어", readyOnly: false }).length, 0);
});

test("「처리 가능만 보기」는 막힌 줄을 숨긴다", () => {
  const plan = sample();
  const all = visibleRows(plan, { query: "", readyOnly: false });
  const ready = visibleRows(plan, { query: "", readyOnly: true });
  assert.equal(all.length, 24);
  assert.equal(ready.length, 23);
  assert.ok(!ready.some(item => item.label === "SW(APP)"));
  const taken = new Set([row(plan, "PM").key]);
  assert.equal(visibleRows(plan, { query: "", readyOnly: true }, taken).length, 22);
});

test("보이는 분야 모두 체크는 막힌 줄을 건너뛰고, 모두 해제는 비운다", () => {
  const plan = sample();
  const visible = visibleRows(plan, { query: "", readyOnly: false });
  const all = checkAllVisible(plan, emptySelection(), visible);
  assert.equal(all.checked.length, 23);
  assert.ok(!all.checked.includes(row(plan, "SW(APP)").key));
  assert.equal(checkAllVisible(plan, all, visible).checked.length, 23);
  assert.deepEqual(uncheckAll(all).checked, []);
});

test("제외 인원: J76 뒤로는 신청 X(응시 안 함)만 빠지고, 신청여부 빈 칸은 신청자로 센다. 옛 확인표의 다른 칸도 더한다", () => {
  const plan = sample();
  const app = row(plan, "SW(APP)");
  assert.deepEqual(app.excluded, { notApplied: 0, blank: 0, unreadable: 0, took: 0 });
  assert.equal(excludedTotal(app), 0);
  assert.deepEqual([app.applicants, app.headcount], [8, 8], "신청여부가 빈 칸인 1명이 신청자 · 결과지 대상에 들어간다");
  assert.deepEqual(row(plan, "PM").excluded, { notApplied: 1, blank: 0, unreadable: 0, took: 0 });
  const synthetic = { ...row(plan, "PM"), excluded: { notApplied: 2, blank: 1, unreadable: 1, took: 1 } };
  assert.equal(excludedTotal(synthetic), 4);
  const custom: IntakePlan = { ...plan, rows: [synthetic] };
  const picked = toggleRow(custom, emptySelection(), synthetic.key);
  assert.deepEqual(summarize(custom, picked), { checked: 1, headcount: synthetic.headcount, excluded: 4, excludedTook: 1 });
});

test("시험일은 파일 값이 기본이고 확인 화면에서 고친 값이 우선한다", () => {
  const plan = sample();
  const pm = row(plan, "PM");
  assert.match(pm.examDate ?? "", /^2026-\d\d-\d\d$/);
  assert.equal(effectiveExamDate(pm, emptySelection()), pm.examDate);
  assert.equal(effectiveExamDate(pm, setExamDate(emptySelection(), pm.key, "2026-12-24")), "2026-12-24");
  assert.equal(effectiveExamDate({ ...pm, examDate: null }, emptySelection()), "");
});

test("시험일 검사: 비어 있음 · 모양 · 없는 날짜 · 다른 연도", () => {
  assert.equal(examDateProblem(2026, "2026-10-05"), "");
  assert.match(examDateProblem(2026, ""), /정해 주세요/);
  assert.match(examDateProblem(2026, "2026.10.05"), /YYYY-MM-DD/);
  assert.match(examDateProblem(2026, "2026-02-30"), /존재하지 않는/);
  assert.match(examDateProblem(2026, "2027-10-05"), /시행 연도\(2026\)와 다릅니다/);
});

test("확정 전에는 키를 쓰지 않는다: 체크만 하고 확정하지 않으면 만들기 호출이 0번", () => {
  const plan = sample();
  const { calls } = recorder();
  let selection = emptySelection();
  for (const label of ["PM", "DE", "SW(WEB)"]) selection = toggleRow(plan, selection, row(plan, label).key);
  selection = setExamDate(selection, row(plan, "PM").key, "2026-10-09");
  assert.equal(confirmProblems(plan, selection, NONE).length, 0);
  assert.equal(calls.length, 0);
});

test("확정: 아무것도 체크하지 않으면 거절하고 키를 쓰지 않는다", async () => {
  const plan = sample();
  const { calls, create } = recorder();
  const outcome = await confirmIntake(plan, emptySelection(), NONE, create);
  assert.deepEqual(outcome, { status: "refused", problems: ["처리할 분야를 하나 이상 체크하세요."] });
  assert.equal(calls.length, 0);
});

test("확정: 체크한 분야만 확인표 순서대로 만들고 시험일 · 분야 · 온라인 여부를 넘긴다", async () => {
  const plan = sample();
  const { calls, create } = recorder();
  const wanted = ["SW(WEB)", "PM", "PM 온라인"].filter(label => plan.rows.some(item => item.label === label));
  let selection = emptySelection();
  for (const label of [...wanted].reverse()) selection = toggleRow(plan, selection, row(plan, label).key);
  const pm = row(plan, "PM");
  selection = setExamDate(selection, pm.key, "2026-10-09");
  const outcome = await confirmIntake(plan, selection, NONE, create);
  assert.equal(outcome.status, "done");
  const order = plan.rows.filter(item => wanted.includes(item.label)).map(item => item.key);
  assert.deepEqual(calls.map(call => call.key), order);
  assert.deepEqual(outcome.status === "done" && outcome.created, order);
  const pmCall = calls.find(call => call.key === pm.key);
  assert.deepEqual(pmCall, { key: pm.key, year: 2026, round: 1, examDate: "2026-10-09", field: { std: "PM", online: false } });
  assert.equal(calls.find(call => call.key === row(plan, "PM 온라인").key)?.field.online, true);
  assert.ok(!calls.some(call => call.key === row(plan, "DE").key));
});

test("확정: 체크한 뒤 파일이 빠진 것으로 바뀌거나 이미 키가 생겼으면 하나도 만들지 않는다", async () => {
  const plan = sample();
  const pm = row(plan, "PM");
  const de = row(plan, "DE");
  let selection = toggleRow(plan, toggleRow(plan, emptySelection(), pm.key), de.key);
  const lost: IntakePlan = { ...plan, rows: plan.rows.map(item => item.key === de.key ? { ...item, missing: ["word"] } : item) };
  const first = recorder();
  const refused = await confirmIntake(lost, selection, NONE, first.create);
  assert.equal(refused.status, "refused");
  assert.match(refused.status === "refused" ? refused.problems.join("\n") : "", /DE: 파일이 없습니다: 문항 Word/);
  assert.equal(first.calls.length, 0);
  const second = recorder();
  const taken = await confirmIntake(plan, selection, new Set([pm.key]), second.create);
  assert.equal(taken.status, "refused");
  assert.equal(second.calls.length, 0);
  selection = { ...selection, checked: [...selection.checked, "2026-9-NOPE"] };
  assert.match(confirmProblems(plan, selection, NONE).join(), /확인표에 없는 분야/);
});

test("확정: 시험일이 비었거나 다른 해이면 거절한다", async () => {
  const plan = sample();
  const pm = row(plan, "PM");
  const { calls, create } = recorder();
  const picked = toggleRow(plan, emptySelection(), pm.key);
  const noDate: IntakePlan = { ...plan, rows: plan.rows.map(item => item.key === pm.key ? { ...item, examDate: null } : item) };
  const empty = await confirmIntake(noDate, picked, NONE, create);
  assert.match(empty.status === "refused" ? empty.problems.join() : "", /PM: 시험일을 정해 주세요/);
  const wrongYear = await confirmIntake(plan, setExamDate(picked, pm.key, "2027-10-09"), NONE, create);
  assert.match(wrongYear.status === "refused" ? wrongYear.problems.join() : "", /시행 연도\(2026\)와 다릅니다/);
  assert.equal(calls.length, 0);
});

test("확정: 한 분야가 실패해도 나머지는 계속하고 실패는 따로 적는다", async () => {
  const plan = sample();
  const pm = row(plan, "PM");
  const de = row(plan, "DE");
  const selection = toggleRow(plan, toggleRow(plan, emptySelection(), pm.key), de.key);
  const { calls, create } = recorder([pm.key]);
  const outcome = await confirmIntake(plan, selection, NONE, create);
  assert.equal(calls.length, 2);
  assert.deepEqual(outcome, { status: "done", created: [de.key], failed: [{ key: pm.key, message: "이미 존재하는 회차입니다." }] });
});

test("입구: 확인표 파일 입구는 같은 규칙으로 읽는다 (입구가 바뀌어도 확인 화면 이후는 같다)", async () => {
  const source = fixedPlanSource(structuredClone(SAMPLE));
  assert.equal(source.id, "offline-file");
  const plan = await source.readPlan();
  assert.equal(plan.rows.length, 24);
  await assert.rejects(fixedPlanSource({}).readPlan(), /지원하지 않는 확인표 버전/);
});

test("기준표 버전: 앱과 같으면 문제 없고, 확인표 전체나 한 분야가 다르면 문제로 알린다", () => {
  const plan = sample();
  assert.deepEqual(criteriaProblems(plan, plan.criteriaVersion), []);
  assert.equal(criteriaProblems(plan, "다른-버전").length, 1 + plan.rows.filter(item => item.criteriaVersion !== null).length);
  const odd: IntakePlan = { ...plan, rows: plan.rows.map(item => item.label === "PM" ? { ...item, criteriaVersion: "옛-버전" } : item) };
  assert.deepEqual(criteriaProblems(odd, plan.criteriaVersion), [`PM: 기준표 버전(옛-버전)이 앱의 버전과 다릅니다.`]);
});

test("화면 규칙: 확인 화면은 회차를 직접 만들지 않고(만들기는 위에서 받는다), 앱에서는 ?intake=1일 때만 보인다", () => {
  const panel = readFileSync(new URL("../src/components/IntakeConfirmPanel.tsx", import.meta.url), "utf8");
  assert.ok(!/data\/sharepoint/.test(panel), "확인 화면이 SharePoint 쓰기 함수를 직접 부르면 안 된다");
  const app = appSource();
  assert.match(app, /get\("intake"\) === "1"/);
  assert.match(app, /\{INTAKE_ENABLED && <IntakeConfirmPanel/);
});
