import { test } from "node:test";
import assert from "node:assert/strict";
import { strToU8, zipSync } from "fflate";
import { readXlsxRows } from "../src/data/xlsxHeaders.ts";
import {
  MONITO_LINKS_CODE, applyMonitoLinks, latestMonitoLinksFile, mergeStoredLinks, parseMonitoLinksFile, planLinkReplace, readLinkRows, routeLinkFile, type LinkTarget,
} from "../src/domain/monitoLinkReplace.ts";

const OFF = "2026-1-AI_LANGUAGE";
const ON = "2026-1-AI_LANGUAGE_ON";
const OFF_FILE = "2026 기술인증제 AI(언어)_1차수._invitation_links.xlsx";
const ON_FILE = "2026 기술인증제 AI(언어)_1차수_온라인_invitation_links.xlsx";
const OLD = (n: number) => `https://business.monito.io/tryout_tokens/${n}`;
const NEW = (n: string) => `https://monito.io/tests/1/test_token?token=${n}`;
const person = (id: string, email: string, monitoUrl: string) => ({ id, name: `가짜${id}`, email, monitoUrl });
const targets = (): LinkTarget[] => [
  { key: OFF, label: "AI(언어)", runId: "11111111-1111-1111-1111-111111111111", people: [person("A1", "a1@example.com", OLD(1)), person("A2", "a2@example.com", OLD(2)), person("A3", "a3@example.com", OLD(3))] },
  { key: ON, label: "AI(언어) 온라인", runId: "22222222-2222-2222-2222-222222222222", people: [person("B1", "b1@example.com", OLD(4))] },
];
const rows = (lines: string[][]) => lines.map((cells, i) => ({ row: i + 1, cells }));
const HEAD = ["이름", "이메일", "URL", "인증 코드"];

test("링크 파일: 머리줄(이메일 · URL)로 읽고 다른 열 · 빈 행은 무시, 빈 칸 · http 주소는 행 문제로 알린다", () => {
  const read = readLinkRows("x.xlsx", rows([HEAD, ["가", " A1@Example.com ", NEW("a1"), ""], ["", "", "", ""], ["나", "a2@example.com", "", ""], ["다", "", NEW("z"), ""], ["라", "a3@example.com", "http://monito.io/x", ""]]));
  assert.deepEqual(read.rows.map((r) => [r.email, r.url]), [["a1@example.com", NEW("a1")]]);
  assert.equal(read.problems.length, 3);
  assert.match(readLinkRows("y.xlsx", rows([["이름", "점수"]])).error ?? "", /머리줄/);
});

test("실제 엑셀 읽기(readXlsxRows)로 invitation_links 모양 파일을 읽는다", () => {
  const sheet = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${[HEAD, ["가", "a1@example.com", NEW("a1"), ""]]
    .map((r, i) => `<row r="${i + 1}">${r.map((v, j) => `<c r="${String.fromCharCode(65 + j)}${i + 1}" t="inlineStr"><is><t>${v}</t></is></c>`).join("")}</row>`).join("")}</sheetData></worksheet>`;
  const bytes = zipSync({
    "xl/workbook.xml": strToU8('<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    "xl/_rels/workbook.xml.rels": strToU8('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'),
    "xl/worksheets/sheet1.xml": strToU8(sheet),
  });
  assert.deepEqual(readLinkRows(OFF_FILE, readXlsxRows(bytes).rows).rows.map((r) => r.url), [NEW("a1")]);
});

test("파일 이름으로 회차를 고른다: 오프라인 · 온라인은 다른 회차, 다른 차수 · 링크 파일이 아닌 이름은 넣지 않는다", () => {
  assert.deepEqual(routeLinkFile(OFF_FILE, 2026, 1, targets()), { key: OFF });
  assert.deepEqual(routeLinkFile(ON_FILE, 2026, 1, targets()), { key: ON });
  assert.deepEqual(routeLinkFile("2026 기술인증제 AI(언어)_1차수._result_links.xlsx", 2026, 1, targets()), { key: OFF });
  assert.ok("reason" in routeLinkFile("2026 기술인증제 SW(WEB)_5차수_invitation_links.xlsx", 2026, 1, targets()));
  assert.ok("reason" in routeLinkFile("2026 기술인증제 AI(언어)_1차수._result.xlsx", 2026, 1, targets()));
  // 분야 구분 없는 옛 회차 하나면 그 회차
  assert.deepEqual(routeLinkFile(OFF_FILE, 2026, 1, [{ key: "2026-1", label: "분야 구분 없음", runId: null, people: [] }]), { key: "2026-1" });
});

test("여러 파일을 합쳐 회차별로 대조: 바뀜 · 같음 · 없음 · 응시자 아님 · 파일끼리 중복(바꾸지 않음)", () => {
  const off1 = readLinkRows(OFF_FILE, rows([HEAD, ["", "a1@example.com", NEW("a1"), ""], ["", "a2@example.com", OLD(2), ""], ["", "x@example.com", NEW("x"), ""]]));
  const off2 = readLinkRows("2026 기술인증제 AI(언어)_1차수._result_links.xlsx", rows([HEAD, ["", "a1@example.com", NEW("other"), ""]]));
  const on = readLinkRows(ON_FILE, rows([HEAD, ["", "b1@example.com", NEW("b1"), ""]]));
  const plan = planLinkReplace([off1, off2, on, { name: "bad.xlsx", rows: [], problems: [], error: "열리지 않음" }], 2026, 1, targets());
  assert.deepEqual(plan.fileErrors.map((f) => f.file), ["bad.xlsx"]);
  const [a, b] = plan.batches;
  assert.equal(a.key, OFF);
  assert.deepEqual(a.conflicts.map((c) => c.email), ["a1@example.com"]);
  assert.deepEqual(a.changed, []);
  assert.equal(a.same, 1);
  assert.deepEqual(a.missing.map((p) => p.id), ["A3"]);
  assert.deepEqual(a.extra, ["x@example.com"]);
  assert.deepEqual(a.links, { "a2@example.com": OLD(2) });
  assert.deepEqual(b.changed.map((c) => [c.id, c.from, c.to]), [["B1", OLD(4), NEW("b1")]]);
});

test("처리 전 회차 · 아직 읽지 못한 회차는 저장하지 않는다", () => {
  const file = readLinkRows(OFF_FILE, rows([HEAD, ["", "a1@example.com", NEW("a1"), ""]]));
  const [notRun] = planLinkReplace([file], 2026, 1, [{ ...targets()[0], runId: null }]).batches;
  assert.match(notRun.blocked ?? "", /처리하지 않은/);
  const [unread] = planLinkReplace([file], 2026, 1, [{ ...targets()[0], people: null }]).batches;
  assert.match(unread.blocked ?? "", /읽지 못했/);
  assert.deepEqual(unread.links, {});
});

test("누적: 이번 파일에 없는 사람은 직전 교체 값을 지키고, 덮어쓴 표가 응시자 링크가 된다", () => {
  const first = mergeStoredLinks(null, { "a1@example.com": NEW("1"), "a2@example.com": NEW("2") });
  const second = mergeStoredLinks(first, { "a1@example.com": NEW("1b") });
  assert.deepEqual(second, { "a1@example.com": NEW("1b"), "a2@example.com": NEW("2") });
  const people = applyMonitoLinks(targets()[0].people!, { "a2@example.com": NEW("2"), "a1@example.com": NEW("1b") });
  assert.deepEqual(people.map((p) => p.monitoUrl), [NEW("1b"), NEW("2"), OLD(3)]);
  // 응시자 이메일의 대소문자 · 공백이 달라도 같은 사람
  assert.equal(applyMonitoLinks([person("C", " C@Example.com", OLD(9))], { "c@example.com": NEW("c") })[0].monitoUrl, NEW("c"));
});

test("저장 파일 검사와 가장 최근 기록 고르기", () => {
  const runId = "11111111-1111-1111-1111-111111111111";
  const ok = { batchKey: OFF, runId, links: { "a1@example.com": NEW("1") }, sources: [], savedAt: "t", savedBy: "u" };
  assert.deepEqual(parseMonitoLinksFile(ok, OFF, runId).links, ok.links);
  assert.throws(() => parseMonitoLinksFile(ok, ON, runId), /회차/);
  assert.throws(() => parseMonitoLinksFile({ ...ok, links: { "a1@example.com": "http://x" } }, OFF, runId), /올바르지/);
  const file = (n: number) => `monito-links-0000000${n}-0000-0000-0000-000000000000.json`;
  const log = (Id: number, f: string, RunId = runId, Code = MONITO_LINKS_CODE) => ({ Id, RunId, Code, Detail: JSON.stringify({ file: f }) });
  assert.equal(latestMonitoLinksFile([log(5, file(1)), log(9, file(2)), log(12, file(3), "other"), log(20, file(4), runId, "X"), log(30, "../evil.json")], runId), file(2));
  assert.equal(latestMonitoLinksFile([], runId), null);
});
