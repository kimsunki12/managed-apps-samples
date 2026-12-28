import assert from "node:assert/strict";
import test from "node:test";
import { applyFileDiagnostic, isRawSourceRun, parseFileResults } from "../src/data/artifactResults.ts";
import { DEFAULT_CANDIDATES } from "../src/data/store.ts";

function fixture() {
  const original = DEFAULT_CANDIDATES["2026-1"][0];
  const person = { ...structuredClone(original), id: "employee-1", track: "Cloud", totalQuestions: 1,
    correctQuestionsCount: 1, skills: [{ ...original.skills[0], title: "Cloud skill" }] };
  const context = { runId: "test-run", batchKey: "2030-1", criteriaVersion: "demo", resultCount: 1,
    manifest: [{ fileName: "original.xlsx", sha256: "original-hash", size: 123 }] };
  const normalized = {
    schemaVersion: "contoso-processing-v1", completedStep: 3, runId: context.runId, batchKey: context.batchKey,
    criteriaVersion: context.criteriaVersion, validation: { employeeUnmatched: 0, questionUnmatched: 0, totalsMatch: true, rowCountsMatch: true },
    manifest: [{ name: "original.xlsx", sha256: "original-hash", bytes: 123 }], candidates: [person],
    questions: [{ key: "question-1", track: "Cloud", skill: "Cloud skill", title: "Actual question", max: 10 }],
    responses: [{ employeeId: person.id, questionKey: "question-1", earned: 10, correct: true }],
    diagnosticEvidence: [{ employeeId: person.id, skill: "Cloud skill", questions: [{ questionKey: "question-1", correct: true }] }],
  };
  const drafts = [{ employeeId: person.id, summary: "Actual grounded summary", strengths: ["Actual strength"], weaknesses: [],
    skills: [{ title: "Cloud skill", comment: "Actual explanation", evidenceQuestionKeys: ["question-1"] }] }];
  return { person, context, normalized, drafts };
}
test("complete files produce question statistics and grounded drafts without six business tables", () => {
  const f = fixture();
  const parsed = parseFileResults(f.normalized, f.drafts, f.context, [f.person]);
  assert.equal(parsed.questions[0].correctRate, 100);
  assert.equal(parsed.drafts[0].summary, f.drafts[0].summary);
  assert.equal(applyFileDiagnostic(f.person, parsed.drafts[0], true).aiStatus, "검수완료");
  assert.equal(applyFileDiagnostic(f.person, parsed.drafts[0], true).finalScore, f.person.finalScore);
});
test("wrong run, source hash, criteria and result counts are refused", () => {
  for (const change of [
    (f: ReturnType<typeof fixture>) => { f.normalized.runId = "another-run"; },
    (f: ReturnType<typeof fixture>) => { f.normalized.criteriaVersion = "other"; },
    (f: ReturnType<typeof fixture>) => { f.normalized.manifest[0].sha256 = "changed"; },
    (f: ReturnType<typeof fixture>) => { f.context.resultCount = 2; },
  ]) {
    const f = fixture(); change(f);
    assert.throws(() => parseFileResults(f.normalized, f.drafts, f.context, [f.person]), /결과 파일 검증 실패/);
  }
});
test("missing, duplicate and foreign response or diagnosis joins are refused", () => {
  for (const change of [
    (f: ReturnType<typeof fixture>) => { f.normalized.responses = []; },
    (f: ReturnType<typeof fixture>) => { f.normalized.responses.push({ ...f.normalized.responses[0] }); },
    (f: ReturnType<typeof fixture>) => { f.normalized.responses[0].employeeId = "other"; },
    (f: ReturnType<typeof fixture>) => { f.drafts[0].employeeId = "other"; },
    (f: ReturnType<typeof fixture>) => { f.drafts[0].skills[0].evidenceQuestionKeys = ["unrelated"]; },
    (f: ReturnType<typeof fixture>) => { f.drafts[0].skills[0].title = "different skill"; },
    (f: ReturnType<typeof fixture>) => { f.normalized.responses[0].correct = false; },
  ]) {
    const f = fixture(); change(f);
    assert.throws(() => parseFileResults(f.normalized, f.drafts, f.context, [f.person]));
  }
});
test("human diagnosis changes do not change calculation fields", () => {
  const f = fixture();
  f.drafts[0].summary = "Human reviewed explanation";
  const parsed = parseFileResults(f.normalized, f.drafts, f.context, [f.person]);
  const updated = applyFileDiagnostic(f.person, parsed.drafts[0], true);
  for (const field of ["finalScore", "finalGrade", "certBonus", "mainExamRaw", "vibeRaw"] as const) {
    assert.deepEqual(updated[field], f.person[field]);
  }
});
test("question correct rate from files drops digits after the first decimal (2 of 3 is 66.6, not 66.7)", () => {
  const f = fixture();
  const people = [f.person, ...["employee-2", "employee-3"].map((id, i) => ({ ...structuredClone(f.person), id, correctQuestionsCount: 1 - i }))];
  f.normalized.candidates = people;
  f.normalized.responses.push(
    { employeeId: "employee-2", questionKey: "question-1", earned: 10, correct: true },
    { employeeId: "employee-3", questionKey: "question-1", earned: 0, correct: false });
  for (const person of people.slice(1)) {
    f.normalized.diagnosticEvidence.push({ employeeId: person.id, skill: "Cloud skill", questions: [{ questionKey: "question-1", correct: person.correctQuestionsCount === 1 }] });
    f.drafts.push({ ...structuredClone(f.drafts[0]), employeeId: person.id });
  }
  f.context.resultCount = 3;
  const parsed = parseFileResults(f.normalized, f.drafts, f.context, people);
  assert.equal(parsed.questions[0].correctRate, 66.6);
});

// J62: 원본 그대로 요청은 요청 manifest(원본 + 규칙 파일)와 결과 manifest(스킬이 변환한 묶음)가 다르다
const RAW_DIR = "/sites/Contoso_Contoso/CONTOSO/원천/2096-1-PM";
const RUN_DIR = "/sites/Contoso_Contoso/CONTOSO/2096-1-PM/test-run";
const sha = (n: number) => String(n).padStart(64, "0");
function rawFixture() {
  const f = fixture();
  f.context.manifest = [
    { fileName: "contoso-rules.json", sha256: sha(1), size: 10, serverRelativePath: `${RUN_DIR}/contoso-rules.json.bin` },
    ...["(모의회사) 인사기본사항.xlsx", "2096 PM_1차수_results (1).xlsx", "2096 PM 문항.docx"].map((fileName, i) =>
      ({ fileName, sha256: sha(i + 2), size: 100 + i, serverRelativePath: `${RAW_DIR}/${fileName}` })),
  ];
  f.normalized.manifest = ["01_응시자.xlsx", "02_문항.xlsx", "03_결과.xlsx", "04_정답.xlsx", "contoso-rules.json"].map((name, i) =>
    ({ name, sha256: sha(i + 50), bytes: 500 + i }));
  return f;
}
const parseOf = (f: ReturnType<typeof fixture>) => () => parseFileResults(f.normalized, f.drafts, f.context, [f.person]);
test("원본 그대로 요청: 요청 manifest와 결과 manifest의 건수 · 이름 · 해시가 달라도 통과한다 (정합성 합계 불일치는 기존대로 허용)", () => {
  const f = rawFixture();
  f.normalized.validation.totalsMatch = false;
  assert.equal(parseFileResults(f.normalized, f.drafts, f.context, [f.person]).drafts.length, 1);
});
test("옛 변환 방식(경로가 원천 폴더 밖)은 같은 모양이어도 건수 · 이름 · 해시 대조를 그대로 한다", () => {
  const f = rawFixture();
  f.context.manifest = f.context.manifest.map(file => ({ ...file, serverRelativePath: `${RUN_DIR}/${file.fileName}` }));
  assert.throws(parseOf(f), /원본 명세 건수·중복/);
  const sameCount = rawFixture();
  sameCount.context.manifest = sameCount.normalized.manifest.map(file => ({ fileName: String(file.name), sha256: file.sha256, size: file.bytes, serverRelativePath: `${RUN_DIR}/${file.name}` }));
  assert.equal(parseFileResults(sameCount.normalized, sameCount.drafts, sameCount.context, [sameCount.person]).drafts.length, 1);
  sameCount.context.manifest[0].sha256 = sha(999);
  assert.throws(parseOf(sameCount), /원본 해시·크기 불일치/);
  const renamed = rawFixture();
  renamed.context.manifest = [{ fileName: "other.xlsx", sha256: sha(7), size: 5 }];
  renamed.normalized.manifest = [{ name: "original.xlsx", sha256: sha(7), bytes: 5 }];
  assert.throws(parseOf(renamed), /원본 해시·크기 불일치/);
});
test("경로 없는 manifest(기존 호출)는 원본 그대로로 보지 않는다", () => {
  const f = rawFixture();
  f.context.manifest = f.context.manifest.map(({ fileName, sha256, size }) => ({ fileName, sha256, size }));
  assert.throws(parseOf(f), /원본 명세 건수·중복/);
});
test("원본 그대로 요청에서도 결과 manifest가 비었거나 이름이 겹치거나 이름이 없으면 거부한다", () => {
  for (const change of [
    (f: ReturnType<typeof rawFixture>) => { f.normalized.manifest = []; },
    (f: ReturnType<typeof rawFixture>) => { f.normalized.manifest[1].name = f.normalized.manifest[0].name; },
    (f: ReturnType<typeof rawFixture>) => { (f.normalized.manifest[0] as { name: unknown }).name = ""; },
    (f: ReturnType<typeof rawFixture>) => { (f.normalized.manifest[0] as { name: unknown }).name = undefined; },
    (f: ReturnType<typeof rawFixture>) => { (f.normalized as { manifest: unknown }).manifest = "not-a-list"; },
    (f: ReturnType<typeof rawFixture>) => { (f.normalized as { manifest: unknown }).manifest = [null]; },
  ]) {
    const f = rawFixture(); change(f);
    assert.throws(parseOf(f), /결과 파일 검증 실패/);
  }
  const empty = rawFixture(); empty.normalized.manifest = [];
  assert.throws(parseOf(empty), /원본 명세 건수·중복/);
});
test("원본 그대로 요청도 manifest 밖의 검사는 그대로다: 실행 · 회차 · 기준, 정합성, 건수, 응답 · 진단", () => {
  for (const change of [
    (f: ReturnType<typeof rawFixture>) => { f.normalized.runId = "another-run"; },
    (f: ReturnType<typeof rawFixture>) => { f.normalized.batchKey = "2096-2-PM"; },
    (f: ReturnType<typeof rawFixture>) => { f.normalized.criteriaVersion = "other"; },
    (f: ReturnType<typeof rawFixture>) => { f.normalized.validation.rowCountsMatch = false; },
    (f: ReturnType<typeof rawFixture>) => { f.normalized.validation.employeeUnmatched = 1; },
    (f: ReturnType<typeof rawFixture>) => { f.normalized.validation.questionUnmatched = 1; },
    (f: ReturnType<typeof rawFixture>) => { (f.normalized.validation as { totalsMatch: unknown }).totalsMatch = undefined; },
    (f: ReturnType<typeof rawFixture>) => { f.context.resultCount = 2; },
    (f: ReturnType<typeof rawFixture>) => { f.normalized.responses = []; },
    (f: ReturnType<typeof rawFixture>) => { f.drafts[0].employeeId = "other"; },
  ]) {
    const f = rawFixture(); change(f);
    assert.throws(parseOf(f), /결과 파일 검증 실패/);
  }
});
test("원본 그대로 요청의 판별 기준: 경로에 /CONTOSO/원천/ 이 있는 항목이 하나라도 있을 때만(스킬 SKILL.md와 같은 기준)", () => {
  const entry = (serverRelativePath?: string) => ({ fileName: "a.xlsx", sha256: sha(1), size: 1, serverRelativePath });
  assert.equal(isRawSourceRun([entry(`${RUN_DIR}/contoso-rules.json.bin`), entry(`${RAW_DIR}/a.xlsx`)]), true);
  assert.equal(isRawSourceRun([entry("/sites/Contoso_Contoso/CONTOSO/원천/2096-1/a.xlsx")]), true);
  assert.equal(isRawSourceRun([entry(`${RUN_DIR}/a.xlsx`)]), false);
  assert.equal(isRawSourceRun([entry(`${RUN_DIR}/원천/a.xlsx`)]), false);
  assert.equal(isRawSourceRun([entry("/sites/Contoso_Contoso/Other/원천/a.xlsx")]), false);
  assert.equal(isRawSourceRun([entry(undefined)]), false);
  assert.equal(isRawSourceRun([]), false);
});

// 시작 흐름이 만든 실행은 SourceManifest에 지문이 없다(빈 값). 원본 그대로 경로에서는 통과하고, 엄격 대조 경로에서는 거부한다
test("지문 없는 manifest(시작 흐름): 원천 폴더 경로(원본 그대로)면 통과, 원천 밖 경로면 엄격 대조에서 거부한다", () => {
  const f = rawFixture();
  f.context.manifest = f.context.manifest.map(file => ({ ...file, sha256: "" }));
  assert.equal(parseFileResults(f.normalized, f.drafts, f.context, [f.person]).drafts.length, 1);
  const strict = rawFixture();
  strict.context.manifest = strict.normalized.manifest.map(file => ({ fileName: String(file.name), sha256: "", size: Number(file.bytes), serverRelativePath: `${RUN_DIR}/${file.name}` }));
  assert.throws(parseOf(strict), /원본 해시·크기 불일치/);
});
