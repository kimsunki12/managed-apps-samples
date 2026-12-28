import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  AUTO_LIMIT_NOTE, AUTO_ON_CONFIRM, AUTO_PROCESS_SWITCH_KEY, AUTO_SWITCH_DEFAULT, autoSwitchLabel, parseSwitch, readSwitch, writeSwitch,
} from "../src/domain/autoProcessSwitch.ts";
import { AUTO_PROCESS_ENABLED, autoProcessKeys } from "../src/domain/intakeStart.ts";
import { autoStartPlan, detectChanges, recordSignatures, signaturesOf, type SignatureBook } from "../src/domain/intakeAutoStart.ts";
import { inboxRoundTable, type InboxRound } from "../src/domain/intakeInbox.ts";
import { processingStageActors, workflowLegendSteps } from "../src/domain/workflowLegend.ts";
import { ADMIN_CODE } from "../src/domain/adminUnlock.ts";
import type { SourceFileInfo } from "../src/domain/sourceBoard.ts";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const memory = () => {
  const map = new Map<string, string>();
  return { map, getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => { map.set(key, value); } };
};

const RAW = JSON.parse(readFileSync(new URL("./fixtures/intakePlanSample.json", import.meta.url), "utf8")) as {
  shared: { hr: string };
  sittings: { field: string; round: number; online: boolean; files: Record<string, string | null> }[];
};
const ROOT = "/sites/x/CONTOSO/원천/2026-1";
const SINCE = Date.parse("2026-11-02T03:00:00Z");
const BEFORE = "2026-11-02T01:00:00Z";
const AFTER = "2026-11-02T04:00:00Z";
const sitting = (field: string) => RAW.sittings.find(row => row.field === field && row.round === 1 && !row.online)!;
const at = (name: string, modified: string | null, folder?: string): SourceFileInfo =>
  ({ name, modified: modified as string, serverRelativePath: `${ROOT}/${folder ? `${folder}/` : ""}${name}`, ...(folder ? { folder } : {}) });
const fieldFiles = (field: string, modified: string | null) =>
  ["quiz", "results", "links", "word"].map(role => sitting(field).files[role]).filter((name): name is string => !!name).map(name => at(name, modified, field));
const roundOf = (pm: string | null, web: string | null = null): InboxRound => ({
  key: "2026-1", fieldFolders: web ? ["PM", "SW(WEB)"] : ["PM"],
  files: [at(RAW.shared.hr, BEFORE), ...fieldFiles("PM", pm), ...(web ? fieldFiles("SW(WEB)", web) : [])],
});
const PM = "2026-1-PM";
const WEB = "2026-1-SW_WEB";

test("스위치 기본값은 꺼짐이고, 저장 값이 없거나 깨졌거나 켜짐인데 켠 시각이 없으면 꺼짐으로 본다", () => {
  assert.equal(AUTO_PROCESS_ENABLED, false);
  assert.deepEqual(AUTO_SWITCH_DEFAULT, { enabled: false, since: null });
  for (const raw of [null, undefined, "", "x", "[]", "null", "{}", '{"enabled":true}', '{"enabled":true,"since":"a"}', '{"enabled":true,"since":0}', '{"enabled":"yes","since":5}']) {
    assert.deepEqual(parseSwitch(raw), AUTO_SWITCH_DEFAULT, String(raw));
  }
  assert.deepEqual(readSwitch(null), AUTO_SWITCH_DEFAULT);
  assert.equal(autoSwitchLabel(AUTO_SWITCH_DEFAULT), "자동 처리 꺼짐");
  assert.equal(autoSwitchLabel({ enabled: true, since: 1 }), "자동 처리 켜짐");
});

test("켜짐 · 꺼짐은 브라우저 저장소에 남아 다시 읽어도 유지되고, 켤 때만 켠 시각을 남긴다", () => {
  const storage = memory();
  assert.deepEqual(writeSwitch(storage, true, SINCE), { enabled: true, since: SINCE });
  assert.ok(storage.map.has(AUTO_PROCESS_SWITCH_KEY));
  assert.deepEqual(readSwitch(storage), { enabled: true, since: SINCE }, "새로고침 뒤에도 유지");
  assert.deepEqual(writeSwitch(storage, false, SINCE + 5), { enabled: false, since: null });
  assert.deepEqual(readSwitch(storage), { enabled: false, since: null });
});

test("저장소를 쓸 수 없어도 오류 없이 이 화면 안에서는 바뀐다", () => {
  const broken = { getItem: () => { throw new Error("막힘"); }, setItem: () => { throw new Error("막힘"); } };
  assert.deepEqual(writeSwitch(broken, true, SINCE), { enabled: true, since: SINCE });
  assert.deepEqual(readSwitch(broken), AUTO_SWITCH_DEFAULT);
  assert.deepEqual(writeSwitch(null, true, SINCE), { enabled: true, since: SINCE });
});

test("스위치 값은 단계 카드와 범례를 따라 바뀐다: 꺼짐이면 처리 시작은 직접, 켜짐이면 자동이고 검수 · 승인은 계속 직접", () => {
  assert.deepEqual(processingStageActors(false), ["manual", "manual", "auto", "auto", "auto", "manual"]);
  assert.deepEqual(processingStageActors(true), ["manual", "auto", "auto", "auto", "auto", "manual"]);
  const off = workflowLegendSteps(false);
  assert.equal(off.find(step => step.text === "처리 시작")?.actor, "manual");
  const on = workflowLegendSteps(true);
  assert.ok(!on.some(step => step.actor === "manual" && step.text.includes("처리 시작")), "켜짐: 처리 시작이 직접으로 남지 않는다");
  assert.equal(on.find(step => step.text.includes("처리 시작"))?.actor, "auto");
  assert.equal(on.find(step => step.text.includes("검수"))?.actor, "manual");
  assert.equal(on.find(step => step.text === "승인 뒤 발송")?.actor, "auto", "발송은 승인 뒤에 한다");
});

test("자동 시작 키: 꺼짐이면 아무것도 시작하지 않고, 켜짐이어도 공통 문제가 있으면 시작하지 않는다", () => {
  const changes = { changed: [PM], waiting: [], commonReasons: [] } as never;
  assert.deepEqual(autoProcessKeys(changes, false), []);
  assert.deepEqual(autoProcessKeys(changes, true), [PM]);
  assert.deepEqual(autoProcessKeys({ changed: [PM], waiting: [], commonReasons: ["x"] } as never, true), []);
});

test("켠 시각 이후에 온 원본만 시작하고, 켜기 전에 와 있던 원본 · 수정 시각을 알 수 없는 원본 · 이미 있는 회차 키는 지문만 기록한다", () => {
  const value = roundOf(AFTER, BEFORE);
  const table = inboxRoundTable(value)!;
  assert.deepEqual(autoStartPlan(value, table, [PM, WEB], SINCE, new Set()), { start: [PM], baseline: [WEB] });
  assert.deepEqual(autoStartPlan(value, table, [PM], SINCE, new Set([PM])), { start: [], baseline: [PM] }, "이미 회차가 있는 분야");
  assert.deepEqual(autoStartPlan(value, table, [PM, WEB], null, new Set()), { start: [], baseline: [] }, "꺼짐(켠 시각 없음)이면 아무것도 하지 않는다");
  const unknown = roundOf(null);
  assert.deepEqual(autoStartPlan(unknown, inboxRoundTable(unknown)!, [PM], SINCE, new Set()), { start: [], baseline: [PM] }, "수정 시각을 읽지 못하면 시작하지 않는다");
});

test("같은 원본으로 중복 · 되풀이 시작이 없다(J42): 시작할 때 지문을 기록하므로 실패해도 다음 확인에서 다시 시작하지 않는다", () => {
  const value = roundOf(AFTER);
  const table = inboxRoundTable(value)!;
  let book: SignatureBook = {};
  let starts = 0;
  const check = () => {
    const keys = autoProcessKeys(detectChanges(value, table, book), true);
    const plan = autoStartPlan(value, table, keys, SINCE, new Set());
    const touched = [...plan.start, ...plan.baseline];
    if (!touched.length) return;
    book = recordSignatures(book, value.key, signaturesOf(value, table, touched));
    starts += plan.start.length;
  };
  for (let i = 0; i < 5; i++) check();
  assert.equal(starts, 1, "30초마다 5번 확인해도 한 번만 시작");

  const touched = roundOf(AFTER.replace("04:00", "05:00"));
  const nextTable = inboxRoundTable(touched)!;
  const again = autoStartPlan(touched, nextTable, autoProcessKeys(detectChanges(touched, nextTable, book), true), SINCE, new Set());
  assert.deepEqual(again.start, [PM], "파일이 바뀐 경우에만 다시 대상이 된다(키가 이미 있으면 처리 시작이 거절한다)");
});

test("켜기 전에 와 있던 원본은 장부에 기록만 되고 다시 확인해도 시작하지 않는다", () => {
  const value = roundOf(BEFORE);
  const table = inboxRoundTable(value)!;
  let book: SignatureBook = {};
  const keys = autoProcessKeys(detectChanges(value, table, book), true);
  const plan = autoStartPlan(value, table, keys, SINCE, new Set());
  assert.deepEqual(plan, { start: [], baseline: [PM] });
  book = recordSignatures(book, value.key, signaturesOf(value, table, plan.baseline));
  assert.deepEqual(autoProcessKeys(detectChanges(value, table, book), true), []);
});

test("화면 연결: 스위치는 관리 기능 코드로 활성화한 안에서만 보이고, 켜기 전에 확인 문구를 거친다", () => {
  const page = read("src/screens/AdminScreen.tsx");
  const inside = page.match(/<AdminToolsSection>([\s\S]*?)<\/AdminToolsSection>/);
  assert.ok(inside, "관리 기능 영역");
  assert.match(inside[1], /<AutoProcessSwitch \/>/);
  assert.equal(page.replace(inside[1], "").includes("<AutoProcessSwitch"), false, "잠긴 영역 밖에는 스위치가 없다");
  const view = read("src/components/AutoProcessSwitch.tsx");
  assert.equal((view.match(/setAutoProcess\(true\)/g) ?? []).length, 1, "켜기는 한 곳뿐");
  assert.match(view, /AUTO_ON_CONFIRM/);
  assert.match(view.slice(0, view.indexOf("setAutoProcess(true)")), /confirming\s*\?/, "확인 단계 안에서만 켠다");
  assert.match(AUTO_ON_CONFIRM, /사람의 확인 없이 처리가 시작됩니다/);
  assert.match(AUTO_LIMIT_NOTE, /닫혀 있는 동안에는 돌지 않습니다/);
});

test("저장은 이 브라우저(localStorage)뿐이고 SharePoint · 흐름 · Agent를 부르지 않으며, 코드 값은 어디에도 쓰지 않는다", () => {
  const files = ["src/domain/autoProcessSwitch.ts", "src/components/useAutoProcess.ts", "src/components/AutoProcessSwitch.tsx"];
  for (const file of files) {
    const source = read(file);
    assert.doesNotMatch(source, /sharepoint|fetch\(|createRun|sessionStorage/i, file);
    assert.ok(!source.includes(ADMIN_CODE), `${file}에 코드 값이 없다`);
  }
  assert.match(read("src/components/useAutoProcess.ts"), /window\.localStorage/);
  for (const file of ["docs/결정기록.md", "docs/HANDOVER.md", "tests/autoProcessSwitch.test.ts"]) assert.ok(!read(file).includes(ADMIN_CODE), `${file}에 코드 값이 없다`);
});

test("업로드 현황 표의 자동 시작은 스위치 값과 켠 시각을 쓰고, 이미 있는 회차 키는 건드리지 않는다", () => {
  const table = read("src/components/IntakeInboxTable.tsx");
  assert.match(table, /useAutoProcess\(\)/);
  assert.match(table, /autoProcessKeys\(detectChanges\(round, table, bookRef\.current\), autoSwitch\.enabled\)/);
  assert.match(table, /autoStartPlan\(round, table, keys, autoSwitch\.since, convert!\.existingKeys\?\.\(\) \?\? new Set\(\)\)/);
  assert.match(read("src/components/InboxStatusPanel.tsx"), /existingKeys: processing\.existingKeys/);
  assert.match(read("src/components/InboxStatusPanel.tsx"), /AUTO_LIMIT_NOTE/, "켜짐일 때 앱이 닫혀 있으면 돌지 않는다는 한 줄 안내");
});
