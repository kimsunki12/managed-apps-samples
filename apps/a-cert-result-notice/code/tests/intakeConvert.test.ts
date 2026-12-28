import { appSource } from "./appSource.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildInboxTable, inboxRoundTable, type InboxRound } from "../src/domain/intakeInbox.ts";
import {
  buildConversionInput, conversionBlockReasons, conversionCommonReasons, convertedPlanProblems, convertedPlanSource,
  type ConversionInput, type ConversionRunner,
} from "../src/domain/intakeConvert.ts";
import { confirmIntake, emptySelection, toggleRow, type BatchRequest } from "../src/domain/intake.ts";
import type { SourceFileInfo } from "../src/domain/sourceBoard.ts";

const RAW = JSON.parse(readFileSync(new URL("./fixtures/intakePlanSample.json", import.meta.url), "utf8")) as {
  year: number;
  shared: { hr: string; mapping: string };
  sittings: { field: string; round: number; online: boolean; files: Record<string, string | null> }[];
};
const ROOT = "/sites/x/CONTOSO/원천/2026-1";
const T = "2026-11-02T01:00:00Z";
const sitting = (field: string, round = 1, online = false) => RAW.sittings.find(row => row.field === field && row.round === round && row.online === online)!;
const at = (name: string, folder?: string): SourceFileInfo => ({ name, modified: T, serverRelativePath: `${ROOT}/${folder ? `${folder}/` : ""}${name}`, ...(folder ? { folder } : {}) });
const fieldFiles = (field: string, folder: string, roles = ["quiz", "results", "links", "word"]) =>
  roles.map(role => sitting(field).files[role]).filter((name): name is string => !!name).map(name => at(name, folder));
const round = (files: SourceFileInfo[], fieldFolders: string[]): InboxRound => ({ key: "2026-1", files, fieldFolders });
const tableOf = (value: InboxRound) => inboxRoundTable(value)!;
const rowOf = (value: InboxRound, field: string) => tableOf(value).rows.find(row => row.field === field && row.round === 1 && !row.online)!;

const full = () => round([at(RAW.shared.hr), ...fieldFiles("PM", "PM"), ...fieldFiles("SW(WEB)", "SW(WEB)")], ["PM", "SW(WEB)"]);

function fakeRunner(plan: unknown = structuredClone(RAW)): ConversionRunner & { calls: ConversionInput[] } {
  const calls: ConversionInput[] = [];
  return { id: "offline-fake", label: "시험용 가짜 변환기", calls, convert: async input => { calls.push(input); return structuredClone(plan); } };
}

test("파일이 다 도착하고 인사 Excel이 있으면 그 줄은 변환 대상으로 체크할 수 있다", () => {
  const value = full();
  const table = tableOf(value);
  assert.deepEqual(conversionBlockReasons(table, rowOf(value, "PM")), []);
  assert.deepEqual(conversionCommonReasons(table), []);
});

test("퀴즈 · 결과 · 결과 링크 · Word 중 하나라도 없으면 체크할 수 없고 이유를 말한다", () => {
  const value = round([at(RAW.shared.hr), ...fieldFiles("PM", "PM", ["quiz", "results", "word"])], ["PM"]);
  const reasons = conversionBlockReasons(tableOf(value), rowOf(value, "PM"));
  assert.deepEqual(reasons, ["결과 링크 파일이 없습니다"]);
  const empty = rowOf(round([at(RAW.shared.hr)], []), "SW(APP)");
  assert.ok(conversionBlockReasons(tableOf(round([at(RAW.shared.hr)], [])), empty).length >= 4, "아직 아무것도 안 온 분야는 체크할 수 없다");
});

test("분야 폴더와 파일 이름의 분야가 다르면(오류) 체크할 수 없다", () => {
  const value = round([at(RAW.shared.hr), ...fieldFiles("PM", "SW(WEB)")], ["SW(WEB)"]);
  assert.match(conversionBlockReasons(tableOf(value), rowOf(value, "PM")).join(), /파일에 오류가 있습니다/);
});

test("인사 Excel이 회차 폴더에 없으면 변환 전체를 막는다(분야 폴더 안에 있어도 읽히지만 이 줄은 오류가 아니다)", () => {
  const value = round(fieldFiles("PM", "PM"), ["PM"]);
  assert.deepEqual(conversionCommonReasons(tableOf(value)), ["인사 Excel(인사기본사항)이 회차 폴더 바로 아래에 없습니다"]);
  const prepared = buildConversionInput(value, tableOf(value), ["2026-1-PM"]);
  assert.equal(prepared.ok, false);
});

test("변환 입력: 체크한 분야의 파일 + 인사 Excel을 경로와 함께, 같은 파일은 한 번만 담는다", () => {
  const value = full();
  const prepared = buildConversionInput(value, tableOf(value), ["2026-1-PM"]);
  assert.ok(prepared.ok);
  if (!prepared.ok) return;
  const { input } = prepared;
  assert.equal(input.roundKey, "2026-1");
  assert.equal(input.year, 2026);
  assert.deepEqual(input.fields.map(field => field.key), ["2026-1-PM"]);
  const roles = input.files.map(file => file.role).sort();
  assert.deepEqual(roles, ["hr", "links", "quiz", "results", "word"]);
  assert.ok(input.files.every(file => file.path?.startsWith(ROOT)), "경로를 모른 채 넘기지 않는다");
  assert.equal(input.files.find(file => file.role === "hr")!.folder, null);
  assert.equal(input.files.find(file => file.role === "quiz")!.folder, "PM");
  assert.ok(!input.files.some(file => /SW\(WEB\)/.test(file.name)), "체크하지 않은 분야 파일은 넘기지 않는다");
  assert.equal(new Set(input.files.map(file => file.path)).size, input.files.length);
});

test("두 분야를 체크하면 두 분야 파일이 모두 들어가고 인사 Excel은 한 번이다", () => {
  const value = full();
  const prepared = buildConversionInput(value, tableOf(value), ["2026-1-PM", "2026-1-SW_WEB"]);
  assert.ok(prepared.ok);
  if (!prepared.ok) return;
  assert.equal(prepared.input.fields.length, 2);
  assert.equal(prepared.input.files.filter(file => file.role === "hr").length, 1);
  assert.equal(prepared.input.files.length, 1 + 4 + 4);
});

test("아무것도 체크하지 않았거나 현황 표에 없는 키 · 막힌 줄이 있으면 변환 입력을 만들지 않는다", () => {
  const value = round([at(RAW.shared.hr), ...fieldFiles("PM", "PM"), ...fieldFiles("SW(WEB)", "SW(WEB)", ["quiz"])], ["PM", "SW(WEB)"]);
  const table = tableOf(value);
  assert.deepEqual(buildConversionInput(value, table, []), { ok: false, problems: ["변환할 분야를 먼저 체크하세요"] });
  const unknown = buildConversionInput(value, table, ["2026-1-ZZ"]);
  assert.ok(!unknown.ok && /현황 표에 없는/.test(unknown.problems.join()));
  const blocked = buildConversionInput(value, table, ["2026-1-PM", "2026-1-SW_WEB"]);
  assert.ok(!blocked.ok && /SW\(WEB\): .*파일이 없습니다/.test(blocked.problems.join()), "한 분야라도 막히면 아무것도 넘기지 않는다");
});

test("회차 폴더 이름이 회차 키 모양이 아니면 변환 입력을 만들지 않는다", () => {
  const value: InboxRound = { key: "업로드함", files: [at(RAW.shared.hr)], fieldFolders: [] };
  const prepared = buildConversionInput(value, buildInboxTable(value.files, 2026), []);
  assert.ok(!prepared.ok && /회차 키 모양/.test(prepared.problems.join()));
});

test("변환 입구는 변환기를 한 번만 부르고, 체크한 분야 줄만 확인표에 남기며, 회차 키를 만들지 않는다", async () => {
  const value = full();
  const prepared = buildConversionInput(value, tableOf(value), ["2026-1-PM"]);
  assert.ok(prepared.ok);
  if (!prepared.ok) return;
  const runner = fakeRunner();
  const source = convertedPlanSource(runner, prepared.input);
  assert.equal(runner.calls.length, 0, "입구를 만든 것만으로는 변환하지 않는다");
  const plan = await source.readPlan();
  assert.equal(runner.calls.length, 1);
  assert.deepEqual(plan.rows.map(row => row.key), ["2026-1-PM"]);
  assert.match(source.label, /2026-1/);
  const created: BatchRequest[] = [];
  let selection = emptySelection();
  selection = toggleRow(plan, selection, "2026-1-PM", new Set());
  assert.equal(created.length, 0, "변환 · 체크만으로는 회차를 만들지 않는다");
  const outcome = await confirmIntake(plan, selection, new Set(), async request => { created.push(request); });
  assert.equal(outcome.status === "done" ? outcome.created.length : -1, plan.rows[0].ready ? 1 : -1);
  assert.equal(created.length, plan.rows[0].ready ? 1 : 0, "확정을 눌러야 비로소 만든다");
});

test("변환 결과의 연도가 다르거나 요청한 분야가 없으면 확인표를 내지 않는다", async () => {
  const value = full();
  const prepared = buildConversionInput(value, tableOf(value), ["2026-1-PM"]);
  assert.ok(prepared.ok);
  if (!prepared.ok) return;
  await assert.rejects(convertedPlanSource(fakeRunner({ ...RAW, year: 2027 }), prepared.input).readPlan(), /연도\(2027\)/);
  const without = { ...structuredClone(RAW), sittings: RAW.sittings.filter(row => row.field !== "PM") };
  await assert.rejects(convertedPlanSource(fakeRunner(without), prepared.input).readPlan(), /변환 결과가 요청과 다릅니다/);
  assert.deepEqual(convertedPlanProblems({ ...(await convertedPlanSource(fakeRunner(), prepared.input).readPlan()), year: 1999 }, prepared.input).length, 1);
});

test("변환기가 실패하면 이유를 붙여 알리고 확인표를 만들지 않는다", async () => {
  const value = full();
  const prepared = buildConversionInput(value, tableOf(value), ["2026-1-PM"]);
  assert.ok(prepared.ok);
  if (!prepared.ok) return;
  const failing: ConversionRunner = { id: "offline-fake", label: "실패", convert: async () => { throw new Error("시간 초과"); } };
  await assert.rejects(convertedPlanSource(failing, prepared.input).readPlan(), /변환에 실패했습니다: 시간 초과/);
});

test("예전 평면 구조(회차 폴더 바로 아래 모든 파일)도 도착으로 보이고 변환 입력에 담긴다", () => {
  const flat = round([at(RAW.shared.hr), ...["quiz", "results", "links", "word"].map(role => at(sitting("PM").files[role]!))], []);
  assert.deepEqual(conversionBlockReasons(tableOf(flat), rowOf(flat, "PM")), []);
  const prepared = buildConversionInput(flat, tableOf(flat), ["2026-1-PM"]);
  assert.ok(prepared.ok && prepared.input.files.length === 5 && prepared.input.files.every(file => file.folder === null));
});

test("화면 연결: 변환 입구는 SharePoint를 직접 부르지 않고, App은 변환기를 아직 연결하지 않는다(null)", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  for (const path of ["../src/components/IntakeInboxTable.tsx", "../src/components/IntakeConfirmPanel.tsx", "../src/domain/intakeConvert.ts"]) {
    assert.doesNotMatch(read(path), /from "\.\.\/data\/sharepoint"|from "\.\/sharepoint"/);
  }
  assert.match(appSource(), /converter=\{preview \? undefined : null\}/);
  assert.match(read("../src/components/IntakeConfirmPanel.tsx"), /convertedPlanSource\(converter, input\)/);
});
