// 맥은 한글 파일 이름을 자모로 풀어(NFD) 넘기고 SharePoint도 그 이름 그대로 저장한다(Contoso 실데이터 시험에서 기준 정보 통합파일 · 핵심스킬 정의가 거부됐다).
// 업로드 판정 · 원천 정리 · 업로드 현황 · 변환 입력 검사가 NFD 이름에도 NFC 이름과 같은 결과를 내는지 본다
import { test } from "node:test";
import assert from "node:assert/strict";
import { planUpload } from "../src/pipeline/intakeUpload.ts";
import { planSort, planSortDetail } from "../src/domain/intakeSort.ts";
import { buildInboxTable, isCoreSkillsFileName, isCriteriaFileName } from "../src/domain/intakeInbox.ts";
import { checkRawFiles } from "../src/engine/convert/convertSources.ts";
import { ConvertSourcesError, InputError } from "../src/engine/convert/errors.ts";

const CRITERIA = "[Contoso] 기술인증제 및 기준 정보 통합파일_261016.xlsx";
const CORE = "(Contoso)(공유)기술분야별 핵심스킬 정의_261026.xlsx";
const P = "2026 기술인증제 ";
const PM = [`${P}PM_1차수_quiz_and_essay_results.xlsx`, `${P}PM_1차수_results.xlsx`, `${P}PM_1차수_result_links.xlsx`];
const HR = "(Contoso) 인사기본사항_261026.xlsx";
const MAPPING = "문항별_핵심스킬매핑.xlsx";
const WORD = "CONTOSO_PM_Set01.docx";
const NFC_NAMES = [...PM, WORD, HR, MAPPING, CRITERIA, CORE];
const nfd = (name: string) => name.normalize("NFD");
const NFD_NAMES = NFC_NAMES.map(nfd);

test("시험 이름은 정말로 NFD와 NFC가 다르다", () => {
  assert.notEqual(nfd(CRITERIA), CRITERIA);
  assert.notEqual(nfd(CORE), CORE);
  assert.notEqual(nfd(PM[0]), PM[0]);
});

test("공용 파일 이름 판정은 NFD 이름도 알아본다", () => {
  assert.ok(isCriteriaFileName(nfd(CRITERIA)));
  assert.ok(isCoreSkillsFileName(nfd(CORE)));
  assert.ok(!isCriteriaFileName(nfd(CORE)));
  assert.ok(!isCoreSkillsFileName(nfd(CRITERIA)));
});

test("Contoso 12/2 실제 이름: 띄어 쓰지 않은 「핵심스킬정의」도 핵심스킬 정의로, 매핑은 매핑으로 올리고 현황에 도착으로 본다 (J113)", () => {
  const realCore = "핵심스킬정의_261026_최종_1202.xlsx";
  const realMapping = "문항_핵심스킬매핑_261110_최종_1202.xlsx";
  assert.ok(isCoreSkillsFileName(realCore));
  assert.ok(isCoreSkillsFileName(nfd(realCore)));
  assert.ok(!isCoreSkillsFileName(realMapping));
  assert.ok(!isCoreSkillsFileName("'26년 기술인증제_핵심스킬정의.xlsx"), "옛 정의 파일(분야별 시트)은 변환기도 쓰지 않는다");
  const names = [...PM, WORD, HR, realMapping, CRITERIA, realCore];
  const detail = planSortDetail(names.map(name => ({ name })));
  const at = (name: string) => detail.moves[names.indexOf(name)];
  assert.deepEqual([at(realCore).action, at(realCore).to, detail.shared[names.indexOf(realCore)]], ["move", "2026-1", true]);
  assert.equal(detail.shared[names.indexOf(realMapping)], true);
  assert.deepEqual(planUpload(names.map(name => ({ name, size: 1000 }))).map(v => v.status), names.map(() => "save"));
  const table = buildInboxTable(names.map(name => ({ name, modified: "2026-11-02T01:00:00Z" })), 2026);
  assert.deepEqual([table.shared.coreSkills.state, table.shared.coreSkills.files], ["도착", [realCore]]);
  assert.deepEqual([table.common.mapping.state, table.common.mapping.files], ["도착", [realMapping]]);
  assert.deepEqual(table.unclassified, []);
});

test("planUpload: NFD 이름의 기준 정보 통합파일 · 핵심스킬 정의도 원천/2026-1에 저장하고, 결과가 NFC와 같다", () => {
  const verdictsOf = (names: string[]) => planUpload(names.map(name => ({ name, size: 1000 }))).map(v => [v.status, v.folder]);
  const fromMac = verdictsOf(NFD_NAMES);
  assert.deepEqual(fromMac, verdictsOf(NFC_NAMES));
  const at = (name: string) => fromMac[NFC_NAMES.indexOf(name)];
  assert.deepEqual(at(CRITERIA), ["save", "원천/2026-1"]);
  assert.deepEqual(at(CORE), ["save", "원천/2026-1"]);
  assert.ok(fromMac.every(([status]) => status === "save"), JSON.stringify(fromMac));
});

test("planUpload: NFD와 NFC로 같은 이름을 두 번 고르면 같은 파일로 본다", () => {
  const verdicts = planUpload([{ name: CRITERIA, size: 1000 }, { name: nfd(CRITERIA), size: 1000 }, ...PM.map(name => ({ name, size: 1000 }))]);
  assert.equal(verdicts[1].status, "rejected");
  assert.match(verdicts[1].reason, /이미 선택/);
});

test("planSort: 원천 바로 아래의 NFD 공용 파일을 2026-1로 옮기고, 결과가 NFC와 같다", () => {
  const strip = (moves: ReturnType<typeof planSort>) => moves.map(move => [move.action, move.to]);
  const fromMac = planSortDetail(NFD_NAMES.map(name => ({ name })));
  assert.deepEqual(strip(fromMac.moves), strip(planSort(NFC_NAMES.map(name => ({ name })))));
  for (const name of [CRITERIA, CORE]) {
    const index = NFC_NAMES.indexOf(name);
    assert.deepEqual([fromMac.moves[index].action, fromMac.moves[index].to], ["move", "2026-1"]);
    assert.equal(fromMac.shared[index], true);
  }
  assert.deepEqual(fromMac.roundKeys, ["2026-1"]);
});

test("planSort: 맥에서 만든 NFD 분야 폴더도 이미 있는 회차로 알아본다", () => {
  const field = "Security(PC-서버-내부정보)";
  const nfcMoves = planSort([{ name: "CONTOSO_SEC(PC서버내부정보)_Set01.docx" }], { rounds: [{ key: "2026-1", fields: [field] }] });
  const nfdMoves = planSort([{ name: nfd("CONTOSO_SEC(PC서버내부정보)_Set01.docx") }], { rounds: [{ key: "2026-1", fields: [nfd(field)] }] });
  assert.deepEqual([nfcMoves[0].action, nfcMoves[0].to], ["move", `2026-1/${field}`]);
  assert.deepEqual(nfdMoves.map(move => [move.action, move.to]), nfcMoves.map(move => [move.action, move.to]));
});

test("업로드 현황: NFD 이름의 기준 정보 통합파일 · 핵심스킬 정의도 도착으로 보고, 미분류에 남기지 않는다", () => {
  const table = buildInboxTable(NFD_NAMES.map(name => ({ name, modified: "2026-11-02T01:00:00Z" })), 2026);
  const same = buildInboxTable(NFC_NAMES.map(name => ({ name, modified: "2026-11-02T01:00:00Z" })), 2026);
  assert.equal(table.shared.criteria.state, "도착");
  assert.equal(table.shared.coreSkills.state, "도착");
  assert.deepEqual(table.shared.criteria.files, [nfd(CRITERIA)]);
  assert.deepEqual(table.unclassified, []);
  assert.deepEqual([table.shared.criteria.state, table.shared.coreSkills.state, table.common.hr.state, table.counts],
    [same.shared.criteria.state, same.shared.coreSkills.state, same.common.hr.state, same.counts]);
});

test("변환 입력 검사: NFD와 NFC로 같은 이름이 함께 오면 중복으로 막는다", () => {
  const bytes = new Uint8Array([1]);
  assert.doesNotThrow(() => checkRawFiles([{ name: nfd(CRITERIA), bytes }, { name: PM[0], bytes }]));
  assert.throws(() => checkRawFiles([{ name: CRITERIA, bytes }, { name: nfd(CRITERIA), bytes }]),
    (error: unknown) => (error instanceof ConvertSourcesError || error instanceof InputError) && /같은 이름/.test(String((error as Error).message ?? "") + String((error as { detail?: string }).detail ?? "")));
});
