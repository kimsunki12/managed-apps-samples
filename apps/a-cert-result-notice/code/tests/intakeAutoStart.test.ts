import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { inboxRoundTable, type InboxRound } from "../src/domain/intakeInbox.ts";
import { buildConversionInput } from "../src/domain/intakeConvert.ts";
import { detectChanges, fieldSignature, parseSignatureBook, recordSignatures, signaturesOf } from "../src/domain/intakeAutoStart.ts";
import type { SourceFileInfo } from "../src/domain/sourceBoard.ts";

const RAW = JSON.parse(readFileSync(new URL("./fixtures/intakePlanSample.json", import.meta.url), "utf8")) as {
  shared: { hr: string };
  sittings: { field: string; round: number; online: boolean; files: Record<string, string | null> }[];
};
const ROOT = "/sites/x/CONTOSO/원천/2026-1";
const sitting = (field: string) => RAW.sittings.find(row => row.field === field && row.round === 1 && !row.online)!;
const at = (name: string, modified = "2026-11-02T01:00:00Z", folder?: string): SourceFileInfo => ({ name, modified, serverRelativePath: `${ROOT}/${folder ? `${folder}/` : ""}${name}`, ...(folder ? { folder } : {}) });
const fieldFiles = (field: string, roles = ["quiz", "results", "links", "word"], modified?: string) =>
  roles.map(role => sitting(field).files[role]).filter((name): name is string => !!name).map(name => at(name, modified, field));
const round = (files: SourceFileInfo[], folders: string[]): InboxRound => ({ key: "2026-1", files, fieldFolders: folders });
const tableOf = (value: InboxRound) => inboxRoundTable(value)!;

test("처음 읽으면 도착이 끝난 분야는 모두 변환 대상이고, 덜 온 분야는 기다린다", () => {
  const value = round([at(RAW.shared.hr), ...fieldFiles("PM"), ...fieldFiles("SW(WEB)", ["quiz"])], ["PM", "SW(WEB)"]);
  const changes = detectChanges(value, tableOf(value), {});
  assert.deepEqual(changes.changed, ["2026-1-PM"]);
  assert.deepEqual(changes.unchanged, []);
  assert.deepEqual(changes.waiting, ["SW(WEB)"]);
  assert.deepEqual(changes.commonReasons, []);
});

test("변환을 시작한 뒤에는 같은 파일이면 다시 시작하지 않고, 수정 시각이 바뀌면 그 분야만 다시 대상이 된다", () => {
  const value = round([at(RAW.shared.hr), ...fieldFiles("PM"), ...fieldFiles("SW(WEB)")], ["PM", "SW(WEB)"]);
  const first = detectChanges(value, tableOf(value), {});
  assert.deepEqual(first.changed.sort(), ["2026-1-PM", "2026-1-SW_WEB"]);
  const book = recordSignatures({}, "2026-1", first.signatures);
  const again = detectChanges(value, tableOf(value), book);
  assert.deepEqual(again.changed, []);
  assert.deepEqual(again.unchanged.sort(), ["2026-1-PM", "2026-1-SW_WEB"]);

  const replaced = round([at(RAW.shared.hr), ...fieldFiles("PM", undefined, "2026-11-02T05:00:00Z"), ...fieldFiles("SW(WEB)")], ["PM", "SW(WEB)"]);
  const changes = detectChanges(replaced, tableOf(replaced), book);
  assert.deepEqual(changes.changed, ["2026-1-PM"], "바뀐 분야만");
  assert.deepEqual(changes.unchanged, ["2026-1-SW_WEB"]);
});

test("공통 인사 Excel이 바뀌면 모든 분야가 다시 대상이 된다", () => {
  const files = (hrModified: string) => round([at(RAW.shared.hr, hrModified), ...fieldFiles("PM")], ["PM"]);
  const before = files("2026-11-02T01:00:00Z");
  const book = recordSignatures({}, "2026-1", detectChanges(before, tableOf(before), {}).signatures);
  const after = files("2026-11-02T06:00:00Z");
  assert.deepEqual(detectChanges(after, tableOf(after), book).changed, ["2026-1-PM"]);
});

test("인사 Excel이 없으면 아무 분야도 자동 대상이 아니고 이유를 말한다", () => {
  const value = round(fieldFiles("PM"), ["PM"]);
  const changes = detectChanges(value, tableOf(value), {});
  assert.deepEqual(changes.changed, []);
  assert.equal(changes.commonReasons.length, 1);
});

test("오류 · 중복이 있는 분야는 자동 대상이 아니다", () => {
  const dup = at(sitting("PM").files.quiz!.replace(".xlsx", " (1).xlsx"), undefined, "PM");
  const value = round([at(RAW.shared.hr), ...fieldFiles("PM"), dup], ["PM"]);
  assert.deepEqual(detectChanges(value, tableOf(value), {}).changed, []);
});

test("회차마다 따로 기록한다: 다른 회차 폴더의 같은 분야 키는 서로 영향을 주지 않는다", () => {
  const value = round([at(RAW.shared.hr), ...fieldFiles("PM")], ["PM"]);
  const sigs = detectChanges(value, tableOf(value), {}).signatures;
  const book = recordSignatures({}, "2026-2", sigs);
  assert.deepEqual(detectChanges(value, tableOf(value), book).changed, ["2026-1-PM"]);
});

test("지문: 파일 순서가 달라도 같고, 경로 · 이름 · 시각이 다르면 다르다", () => {
  const value = round([at(RAW.shared.hr), ...fieldFiles("PM")], ["PM"]);
  const prepared = buildConversionInput(value, tableOf(value), ["2026-1-PM"]);
  assert.ok(prepared.ok);
  if (!prepared.ok) return;
  const reversed = { ...prepared.input, files: [...prepared.input.files].reverse() };
  assert.equal(fieldSignature(reversed), fieldSignature(prepared.input));
  const touched = { ...prepared.input, files: prepared.input.files.map((file, index) => index ? file : { ...file, modified: "2026-11-03T00:00:00Z" }) };
  assert.notEqual(fieldSignature(touched), fieldSignature(prepared.input));
  assert.deepEqual(Object.keys(signaturesOf(value, tableOf(value), ["2026-1-PM", "2026-1-ZZ"])), ["2026-1-PM"], "만들 수 없는 줄은 뺀다");
});

test("장부 읽기: 깨진 저장값은 빈 장부로 보고 문자열 값만 받는다", () => {
  assert.deepEqual(parseSignatureBook(null), {});
  assert.deepEqual(parseSignatureBook("not json"), {});
  assert.deepEqual(parseSignatureBook("[1]"), {});
  assert.deepEqual(parseSignatureBook(JSON.stringify({ a: "1", b: 2 })), { a: "1" });
});

test("화면 연결: 자동 시작은 확인표가 열려 있으면 하지 않고, 변환 입구(runner)가 있을 때만 하며, 장부는 시작할 때 기록한다", () => {
  const source = readFileSync(new URL("../src/components/IntakeInboxTable.tsx", import.meta.url), "utf8");
  assert.match(source, /const canAuto = usable && !processMode && autoOn && !convert!\.busy && !plan;/);
  assert.ok(source.indexOf("writeBook(bookRef.current)") < source.indexOf("convert!.start(prepared.input)"), "시작 전에 기록해 실패해도 되풀이하지 않는다");
  assert.doesNotMatch(source, /from "\.\.\/data\/sharepoint"/);
});
