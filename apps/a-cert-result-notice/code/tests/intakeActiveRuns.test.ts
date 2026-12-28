import { appSource } from "./appSource.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ACTIVE_RUN_LABEL, ACTIVE_RUN_STATUSES, IN_PROGRESS_RUN_STATUSES, activeRunNote, activeRunProblems, activeRunState, activeRunsOf,
  sameActiveRuns, splitByActiveRun,
} from "../src/domain/intakeActiveRuns.ts";
import { RUN_BUSY_STATUSES } from "../src/domain/roundDelete.ts";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("활성 실행: 진행 중은 새 업로드를 막는 상태와 같고, 검수 대기를 더하며, 끝난 실행은 막지 않는다", () => {
  assert.deepEqual([...IN_PROGRESS_RUN_STATUSES], ["Uploaded", "Queued", "Running", "CancelRequested"]);
  assert.deepEqual([...IN_PROGRESS_RUN_STATUSES], [...RUN_BUSY_STATUSES], "회차 삭제의 진행 중 정의와 같다");
  assert.deepEqual([...ACTIVE_RUN_STATUSES], ["Uploaded", "Queued", "Running", "CancelRequested", "AwaitingReview"]);
  for (const status of IN_PROGRESS_RUN_STATUSES) assert.equal(activeRunState(status), "processing", status);
  assert.equal(activeRunState("AwaitingReview"), "review");
  for (const status of ["Completed", "Failed", "Cancelled", "", "unknown", undefined, null, 3]) assert.equal(activeRunState(status), null, String(status));
  // sharepoint.ts의 진행 중 정의(업로드 거절)와 어긋나지 않는다
  const sp = read("src/data/sharepoint.ts");
  assert.ok(sp.includes('["Uploaded", "Queued", "Running", "CancelRequested"]'), "업로드 거절 쪽 정의가 그대로다");
});

test("활성 실행: 분야별로 모으고, 같은 분야에 둘이 있으면 진행 중이 우선이며, 끝난 실행 · 키 없는 행은 무시한다", () => {
  const active = activeRunsOf([
    { key: "2093-1-PM", status: "Running" },
    { key: "2093-1-PM", status: "AwaitingReview" },
    { key: "2093-1-SW", status: "AwaitingReview" },
    { key: "2093-1-SW", status: "Running" },
    { key: "2093-1-AI", status: "Completed" },
    { key: "2093-1-QA", status: "Failed" },
    { key: "", status: "Running" },
  ]);
  assert.deepEqual([...active].sort(), [["2093-1-PM", "processing"], ["2093-1-SW", "processing"]]);
  assert.equal(activeRunsOf([{ key: "2093-1-PM", status: "AwaitingReview" }]).get("2093-1-PM"), "review");
  assert.equal(activeRunsOf([]).size, 0);
});

test("활성 실행: 체크 대상을 갈라 주고, 거절 이유는 분야 · 상태 · 다음 행동을 말하며, 시작할 분야가 없으면 이유가 없다", () => {
  const active = activeRunsOf([{ key: "2093-1-PM", status: "Running" }, { key: "2093-1-SW", status: "AwaitingReview" }]);
  assert.deepEqual(splitByActiveRun(["2093-1-PM", "2093-1-AI", "2093-1-SW"], active), { free: ["2093-1-AI"], busy: ["2093-1-PM", "2093-1-SW"] });
  assert.deepEqual(splitByActiveRun([], active), { free: [], busy: [] });
  assert.deepEqual(splitByActiveRun(["2093-1-AI"], new Map()), { free: ["2093-1-AI"], busy: [] });
  const labels: Record<string, string> = { "2093-1-PM": "PM", "2093-1-SW": "SW" };
  const problems = activeRunProblems(["2093-1-PM", "2093-1-AI", "2093-1-SW"], active, key => labels[key] ?? key);
  assert.equal(problems.length, 2, "실행이 없는 분야는 이유가 없다");
  assert.match(problems[0], /^PM\(2093-1-PM\): .*처리 중인 실행이 있어 다시 시작할 수 없습니다/);
  assert.match(problems[1], /^SW\(2093-1-SW\): .*검수를 기다리는 실행이 있어 다시 시작할 수 없습니다/);
  assert.deepEqual(activeRunProblems(["2093-1-AI"], active, key => key), []);
  assert.equal(ACTIVE_RUN_LABEL.processing, "자동 처리 진행 중");
  assert.notEqual(activeRunNote("processing"), activeRunNote("review"));
});

test("활성 실행: 같은 내용이면 같다고 보고(다시 그리지 않음), 상태가 다르면 다르다고 본다", () => {
  const a = activeRunsOf([{ key: "K1", status: "Running" }, { key: "K2", status: "AwaitingReview" }]);
  assert.equal(sameActiveRuns(a, activeRunsOf([{ key: "K2", status: "AwaitingReview" }, { key: "K1", status: "Queued" }])), true);
  assert.equal(sameActiveRuns(a, activeRunsOf([{ key: "K1", status: "Running" }])), false);
  assert.equal(sameActiveRuns(a, activeRunsOf([{ key: "K1", status: "Running" }, { key: "K2", status: "Running" }])), false);
  assert.equal(sameActiveRuns(new Map(), new Map()), true);
});

test("화면 연결: 실행 읽기는 읽기 전용 목록 읽기이고, 표는 체크를 막으며, 시작 직전에 한 번 더 읽고, 읽지 못해도 기존 동작을 막지 않는다", () => {
  const sp = read("src/data/sharepoint.ts");
  assert.match(sp, /export async function loadActiveRuns\(\): Promise<ActiveRuns> \{\n\s+const rows = await readRows\("CONTOSO_Runs", ACTIVE_RUN_STATUSES\.map/);
  assert.match(appSource(), /existingKeys: \(\) => new Set\(appRunner\.available \? batches\.filter\(b => b\.activeRunId\)\.map\(b => b\.id\) : batches\.map\(b => b\.id\)\),\s+createRun: processFromInbox, activeRuns: loadActiveRuns,/, "앱 처리 모드에서는 공개 결과가 있는 회차만 막고, 옛 모드는 모든 회차를 막는다");
  const panel = read("src/components/InboxStatusPanel.tsx");
  assert.match(panel, /activeRuns: processing\.activeRuns/);
  assert.match(panel, /guard\(\)\.then\(problems => \(problems\.length \? \{ status: "refused" as const, problems \} : begin\(\)\)\)/, "막히면 회차를 만들지 않는다");
  assert.match(panel, /try \{ return activeRunProblems\(keys, await processing\.activeRuns\(\), labelOf\); \} catch \{ return \[\]; \}/, "읽지 못하면 기존 검사만 남긴다");
  const table = read("src/components/IntakeInboxTable.tsx");
  assert.match(table, /!active\.has\(row\.key\) && !conversionBlockReasons\(table, row\)\.length/, "이미 실행이 있는 분야는 체크할 수 없다");
  assert.match(table, /ACTIVE_RUN_LABEL\[active\.get\(row\.key\)!\]/, "표에 상태를 보인다");
  assert.match(table, /changes\.changed\.filter\(key => !active\.has\(key\)\)/, "안내 개수에서 이미 실행이 있는 분야를 뺀다");
  assert.match(table, /splitByActiveRun\(wanted, active\)/, "자동 시작도 이미 실행이 있는 분야를 시작하지 않는다");
  assert.match(table, /!activeReady \|\| !round \|\| !table/, "실행 상태를 읽기 전에는 자동 시작하지 않는다");
  assert.doesNotMatch(table, /from "\.\.\/data\/sharepoint"/);
});
