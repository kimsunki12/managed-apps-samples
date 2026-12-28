import { test } from "node:test";
import assert from "node:assert/strict";
import { fieldNameTable, fieldFolderName, planSort, planSortDetail } from "../src/domain/intakeSort.ts";
import { fieldFolderMatches, RESULT_FILES } from "../src/domain/sourceBoard.ts";
import { buildInboxTable } from "../src/domain/intakeInbox.ts";
import { RESULT_NAMES } from "../src/engine/convert/standardNames.ts";

const P = "2026 기술인증제 ";
const pm = [`${P}PM_1차수_quiz_and_essay_results.xlsx`, `${P}PM_1차수_results.xlsx`, `${P}PM_1차수_result_links.xlsx`];
const HR = "2026 인사기본사항.xlsx";
const CRITERIA = "2026 기술인증제 및 기준 정보 통합파일.xlsx";
const toOf = (moves: ReturnType<typeof planSort>, name: string) => moves.find(move => move.name === name)!;

test("결과 파일은 이름의 연도 · 차수 · 분야로 회차/분야 폴더에 간다", () => {
  const moves = planSort(pm.map(name => ({ name })));
  for (const name of pm) assert.deepEqual([toOf(moves, name).action, toOf(moves, name).to], ["move", "2026-1/PM"]);
});

test("온라인 변형 · 꼬리 (1) · 공백 온라인은 같은 분야 폴더로 간다", () => {
  const names = [`${P}PM_1차수_온라인_results (1).xlsx`, `${P}SW(BA)_1차수 온라인_results.xlsx`, `${P}SW(WEB)_2차수_result_links.xlsx`];
  const moves = planSort(names.map(name => ({ name })));
  assert.deepEqual(moves.map(move => move.to), ["2026-1/PM", "2026-1/SW(BA)", "2026-2/SW(WEB)"]);
});

test("분야 이름에 슬래시가 있으면 폴더 이름은 하이픈으로 바꾸고 앱은 같은 분야로 읽는다", () => {
  const name = `${P}SECU(PC서버내부정보)_1차수_results.xlsx`;
  const move = planSort([{ name }])[0];
  assert.equal(move.to, "2026-1/Security(PC-서버-내부정보)");
  assert.ok(fieldFolderMatches("Security(PC/서버/내부정보)", move.to.split("/")[1]));
  assert.equal(fieldFolderName("N/W"), "N-W");
});

test("이름에 「_N차수」가 없는 결과 파일(AA, DS_온라인)은 1차수 회차/분야 폴더로 간다", () => {
  const names = [
    `${P}AA_results.xlsx`,
    `${P}AA_result_links.xlsx`,
    `${P}AA_quiz_and_essay_results.xlsx`,
    `${P}DS_온라인_results.xlsx`,
    `${P}DS_온라인_quiz_and_essay_results (1).xlsx`,
  ];
  const detail = planSortDetail(names.map(name => ({ name })));
  assert.deepEqual(detail.moves.map(move => [move.action, move.to]), [
    ["move", "2026-1/AA"], ["move", "2026-1/AA"], ["move", "2026-1/AA"], ["move", "2026-1/DS"], ["move", "2026-1/DS"],
  ]);
  assert.deepEqual(detail.roundKeys, ["2026-1"]);
  // 문항 Word는 이름에 차수가 없어도 지금처럼 같이 올라온 결과 파일의 회차를 따른다
  const word = planSort([...names, "CONTOSO_AA_Set01.docx"].map(name => ({ name }))).at(-1)!;
  assert.deepEqual([word.action, word.to], ["move", "2026-1/AA"]);
});

test("문항 Word는 같은 분야 결과 파일이 같이 올라온 회차의 분야 폴더로 간다", () => {
  const moves = planSort([...pm, "CONTOSO_PM_Set01.docx"].map(name => ({ name })));
  assert.deepEqual([toOf(moves, "CONTOSO_PM_Set01.docx").action, toOf(moves, "CONTOSO_PM_Set01.docx").to], ["move", "2026-1/PM"]);
});

test("문항 Word만 올라오면 기다리고, 회차 폴더에 그 분야가 이미 하나뿐이면 거기로 간다", () => {
  const alone = planSort([{ name: "CONTOSO_PM_Set01.docx" }])[0];
  assert.equal(alone.action, "wait");
  assert.match(alone.reason, /회차를 정할 수 없습니다/);
  const tree = planSort([{ name: "CONTOSO_PM_Set01.docx" }], { rounds: [{ key: "2026-1", fields: ["PM"] }, { key: "2027-1", fields: ["SW(BA)"] }] })[0];
  assert.deepEqual([tree.action, tree.to], ["move", "2026-1/PM"]);
  const many = planSort([{ name: "CONTOSO_PM_Set01.docx" }], { rounds: [{ key: "2026-1", fields: ["PM"] }, { key: "2026-2", fields: ["PM"] }] })[0];
  assert.equal(many.action, "wait");
  assert.match(many.reason, /여러 회차/);
});

test("인사 · 기준 · 매핑 파일은 같이 올라온 결과 파일의 회차 폴더 바로 아래로 간다", () => {
  const moves = planSort([...pm, HR, CRITERIA, "핵심스킬 매핑.xlsx", "핵심스킬 정의.xlsx"].map(name => ({ name })));
  for (const name of [HR, CRITERIA, "핵심스킬 매핑.xlsx", "핵심스킬 정의.xlsx"]) assert.deepEqual([toOf(moves, name).action, toOf(moves, name).to], ["move", "2026-1"]);
});

test("인사 파일만 올라오면 기다린다. 회차가 둘 이상 섞여도 추측하지 않는다", () => {
  const alone = planSort([{ name: HR }])[0];
  assert.deepEqual([alone.action, alone.to], ["wait", ""]);
  assert.match(alone.reason, /결과 파일이 올라오면/);
  const mixed = planSort([{ name: HR }, { name: pm[0] }, { name: `${P}SW(WEB)_2차수_results.xlsx` }]);
  assert.equal(toOf(mixed, HR).action, "wait");
  assert.match(toOf(mixed, HR).reason, /2026-1 · 2026-2/);
  assert.equal(toOf(mixed, pm[0]).to, "2026-1/PM");
});

test("알아보지 못한 파일은 이유와 함께 _미분류로 간다", () => {
  const names = ["~$인사기본사항.xlsx", "메모.txt", `${P}PM_9차수_results.xlsx`, "CONTOSO_XX_Set01.docx", `${P}QA_6차수_results.xlsx`, `${P}DS_1차수_온라인_results.xlsx`];
  const moves = planSort([...pm, ...names].map(name => ({ name })));
  for (const name of names) {
    const move = toOf(moves, name);
    assert.equal(move.action, "unsorted", name);
    assert.equal(move.to, "_미분류");
    assert.ok(move.reason.length > 10, name);
  }
});

test("이름은 바꾸지 않고, 다시 돌려도 이미 정리된 파일은 목록에 없어 같은 결과다", () => {
  const files = [...pm, HR, "CONTOSO_PM_Set01.docx"].map(name => ({ name }));
  const first = planSort(files);
  assert.deepEqual(first.map(move => move.name), files.map(file => file.name));
  assert.deepEqual(planSort(files), first);
});

test("정리된 결과를 앱이 읽으면 그 분야 줄에 5종이 도착으로 보인다", () => {
  const files = [...pm, "CONTOSO_PM_Set01.docx", HR];
  const moves = planSort(files.map(name => ({ name })));
  const placed = moves.map(move => ({ name: move.name, folder: move.to.split("/")[1] }));
  const table = buildInboxTable(placed, 2026, null, { folders: placed.filter(item => item.folder).map(item => item.folder!) });
  const row = table.rows.find(item => item.field === "PM")!;
  assert.deepEqual(["quiz", "results", "links", "word"].map(role => row.cells[role as "quiz"].state), ["도착", "도착", "도착", "도착"]);
});

test("분야 이름표는 표준 결과 파일 목록 전부를 덮고 폴더 이름은 모두 앱이 같은 분야로 읽는다", () => {
  const table = fieldNameTable();
  const expected = RESULT_NAMES.length;
  assert.equal(table.length, expected);
  for (const { base, folder } of table) {
    const field = Object.keys(RESULT_FILES).find(name => fieldFolderName(name) === folder)!;
    assert.ok(fieldFolderMatches(field, folder), `${base} → ${folder}`);
  }
});

test("planSortDetail: planSort와 같은 판정에 공용 파일 표시와 같이 올라온 회차 목록을 더한다", () => {
  const files = [pm[1], `${P}SW(WEB)_2차수_results.xlsx`, CRITERIA, HR].map(name => ({ name }));
  const detail = planSortDetail(files);
  assert.deepEqual(detail.moves, planSort(files));
  assert.deepEqual(detail.shared, [false, false, true, true]);
  assert.deepEqual(detail.roundKeys.sort(), ["2026-1", "2026-2"]);
  assert.equal(toOf(detail.moves, CRITERIA).action, "wait", "회차가 둘이면 이동 흐름은 공용 파일을 기다리게 둔다(복사는 업로드 화면만)");
  const single = planSortDetail([pm[1], CRITERIA].map(name => ({ name })));
  assert.deepEqual(single.roundKeys, ["2026-1"]);
  assert.equal(toOf(single.moves, CRITERIA).to, "2026-1");
  assert.deepEqual(planSortDetail([{ name: CRITERIA }]).roundKeys, []);
});
