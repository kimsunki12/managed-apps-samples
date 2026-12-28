// ① 자료 올리기 화면(src/screens/UploadScreen.tsx · src/screens/upload/*)의 인식 결과 묶기와 화면 구조 시험. 그리기는 하지 않는다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { inboxRoundTable } from "../src/domain/intakeInbox.ts";
import type { SourceFileInfo } from "../src/domain/sourceBoard.ts";
import type { UploadRow } from "../src/domain/uploadScreen.ts";
import { CARD_COLUMNS, columnMark, fieldLines, readyKeys, recognitionSummary, recognizeRows, roundTitle } from "../src/screens/upload/recognize.ts";
import { screenSource } from "./appSource.mjs";

const RAW = JSON.parse(readFileSync(new URL("./fixtures/intakePlanSample.json", import.meta.url), "utf8")) as {
  shared: { hr: string; mapping: string };
  sittings: { field: string; round: number; online: boolean; files: Record<string, string | null> }[];
};
const T1 = "2026-11-02T01:00:00Z";
const sitting = (field: string) => RAW.sittings.find(row => row.field === field && row.round === 1 && !row.online)!;
const inField = (folder: string, names: (string | null)[]): SourceFileInfo[] => names.filter((name): name is string => !!name).map(name => ({ name, modified: T1, folder }));
const row = (index: number, name: string, state: UploadRow["state"], folder: string, reason = ""): UploadRow => ({ index, name, size: 10, state, folder, reason, notes: [] });
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("회차 이름: 폴더 키를 「2026년 1차」처럼 쉬운 말로 바꾸고, 모르는 모양은 그대로 둔다", () => {
  assert.equal(roundTitle("2026-1"), "2026년 1차");
  assert.equal(roundTitle("2027-2-PM"), "2027년 2차 · PM");
  assert.equal(roundTitle("업로드함"), "업로드함");
});

test("인식 결과: 올릴 폴더로 회차별로 묶고(최근 회차 먼저), 회차를 모르는 파일과 올리지 않는 파일은 따로 이유와 함께 둔다", () => {
  const found = recognizeRows([
    row(0, "a.xlsx", "save", "원천/2026-1/PM"),
    row(1, "b.docx", "save", "원천/2026-1/SW(WEB)"),
    row(2, "hr.xlsx", "save", "원천/2026-1"),
    row(3, "c.xlsx", "save", "원천/2026-2/PM"),
    row(4, "모름.xlsx", "wait", "원천", "회차를 알 수 없습니다"),
    row(5, "같은이름.xlsx", "blocked", "", "같은 이름의 다른 파일이 있습니다"),
    row(6, "메모.txt", "rejected", "", "올릴 수 없는 종류입니다"),
  ]);
  assert.deepEqual(found.rounds.map(round => [round.key, round.title, round.fields]), [["2026-2", "2026년 2차", ["PM"]], ["2026-1", "2026년 1차", ["PM", "SW(WEB)"]]]);
  assert.equal(found.rounds[1].files.find(file => file.name === "hr.xlsx")?.field, null, "회차 공통 파일은 분야 없이 그 회차에 든다");
  assert.deepEqual(found.unknown, [{ index: 4, name: "모름.xlsx", reason: "회차를 알 수 없습니다" }]);
  assert.deepEqual(found.refused.map(file => file.name), ["같은이름.xlsx", "메모.txt"]);
  const summary = recognitionSummary(found);
  assert.match(summary, /^파일 7개를 2개 회차로 인식했습니다 → 2026년 2차 \(PM\) · 2026년 1차 \(PM · SW\(WEB\)\)\./);
  assert.match(summary, /1개는 회차를 알 수 없습니다\. 2개는 올리지 않습니다\.$/);
  assert.equal(recognitionSummary(recognizeRows([row(0, "x.xlsx", "wait", "원천", "모름")])), "파일 1개 가운데 회차를 알아본 파일이 없습니다. 1개는 회차를 알 수 없습니다.");
});

test("회차 카드: 파일이 다 온 분야만 「준비됨」, 빠진 분야는 이유와 함께, 이미 실행 중인 분야는 다시 시작하지 않는다", () => {
  const pm = sitting("PM");
  const web = sitting("SW(WEB)");
  const table = inboxRoundTable({
    key: "2026-1", fieldFolders: ["PM", "SW(WEB)"],
    files: [...inField("PM", [pm.files.quiz, pm.files.results, pm.files.links, pm.files.word]), ...inField("SW(WEB)", [web.files.quiz, web.files.results, web.files.links])],
  })!;
  const lines = fieldLines(table, new Map());
  const byField = (field: string) => lines.find(line => line.row.field === field)!;
  assert.equal(lines.length, 2, "파일이 하나라도 온 분야만 보인다");
  assert.equal(byField("PM").state, "ready");
  assert.equal(byField("SW(WEB)").state, "missing");
  assert.ok(byField("SW(WEB)").reasons.length > 0, "빠진 이유를 함께 준다");
  assert.equal(columnMark(byField("SW(WEB)").row, CARD_COLUMNS[1].roles).mark, "빠짐", "문항 Word 칸이 빠짐");
  assert.equal(columnMark(byField("PM").row, CARD_COLUMNS[0].roles).mark, "있음", "Monito 결과 세 파일은 한 칸으로 본다");
  assert.deepEqual(readyKeys(lines), [byField("PM").row.key]);
  const busy = fieldLines(table, new Map([[byField("PM").row.key!, "processing" as const]]));
  assert.equal(busy.find(line => line.row.field === "PM")!.state, "active");
  assert.deepEqual(readyKeys(busy), [], "같은 회차가 겹치지 않게 처리 중인 분야는 고르지 않는다");
});

test("화면 구조: 끌어다 놓는 칸 → 회차별 카드 → 「고급」 접힘(자세한 도착 현황), 위쪽 회차 선택은 쓰지 않고 시작 전 확인 · 시작 후 처리 현황으로 간다", () => {
  const page = screenSource("UploadScreen");
  const drop = page.indexOf("<UploadDrop");
  const cards = page.indexOf("<RoundCards");
  const advanced = page.indexOf('<details className="up-advanced"');
  assert.ok(drop > 0 && cards > drop && advanced > cards, "① 놓기 → ② 회차별 카드 → 고급 순서");
  assert.ok(page.indexOf("<InboxStatusPanel") > advanced, "자세한 도착 현황은 고급 안에 있다");
  assert.match(page, /!INTAKE_ENABLED && inboxPanelShown && <InboxStatusPanel/, "고급을 펼쳤거나 자동 처리가 켜졌을 때만 그려 따로 회차를 읽는다(J99)");
  assert.match(page, /const inboxPanelShown = advancedUsed \|\| autoSwitch\.enabled;/, "자동 처리가 켜져 있으면 접혀 있어도 그려 둔다");
  assert.doesNotMatch(page, /batch-select|<select/, "이 화면에는 위쪽 회차 선택이 없다");
  assert.match(page, /onStarted=\{keys => \{ if \(keys\[0\]\) showProgressOf\(keys\[0\]\); \}\}/, "시작하면 그 회차의 처리 현황으로 간다");
  assert.match(page, /import "\.\/upload\/upload\.css"/, "모양은 화면 전용 CSS");
  const cardsSource = read("../src/screens/upload/RoundCards.tsx");
  assert.match(cardsSource, /<ConfirmDialog/, "처리 시작 전에 한 번 묻는다");
  assert.match(cardsSource, /activeRunProblems\(keys, await processing\.activeRuns\(\), labelOf\)/, "시작 직전에 실행 상태를 다시 읽어 막는다");
  assert.match(cardsSource, /startRawProcessing\(round, table, keys/);
  assert.match(cardsSource, /startProcessing\(round, table, keys/);
  assert.match(cardsSource, /disabled=\{!canStart\}/, "준비된 분야가 없으면 시작할 수 없다");
  assert.match(cardsSource, /회차를 알 수 없음/);
  const dropSource = read("../src/screens/upload/UploadDrop.tsx");
  assert.match(dropSource, /createUploadScreen\(/, "파일 검사 · 회차 인식은 기존 두뇌를 그대로 쓴다");
  assert.match(dropSource, /회차를 알 수 없음/);
  for (const source of [page, cardsSource, dropSource]) {
    assert.doesNotMatch(source, /지문|fingerprint|SHA-?256 값|Power Apps/i, "개발자 용어 · 옛 이름을 화면 글자에 쓰지 않는다");
  }
});
