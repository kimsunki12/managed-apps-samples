import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { CHUNK_RETRIES_EXHAUSTED_CODE } from "../src/data/processingProgress.ts";
import { explainFailure, knownFailureCodes } from "../src/domain/failureReason.ts";

const SCRIPTS = "../agents/certification-operations/behaviors/contoso-processing/scripts/";
const scriptUrl = (name: string) => new URL(SCRIPTS + name, import.meta.url);
const read = (name: string) => readFileSync(scriptUrl(name), "utf8");
const codesIn = (source: string) =>
  new Set([...source.matchAll(/["']([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)["']/g)].map(match => match[1]));

const processInputs = codesIn(read("process_inputs.py"));
const stage = codesIn(read("stage_tool_outputs.py"));
const resultPayloads = codesIn(read("result_payloads.py"));
const diagnostics = codesIn(read("validate_diagnostics.py"));
const coreSkills = codesIn(read("core_skill_definitions.py"));
const verifyArtifacts = codesIn(read("verify_artifacts.py"));

// 원본을 구간으로 나눠 처리하는 스크립트(수백 명 규모). 이 작업 트리에 아직 없으면 건너뛰고, 일부만 있으면 시험이 실패한다.
const CHUNK_SCRIPTS = ["chunk_format.py", "plan_chunks.py", "assemble_index.py", "slim_chunk.py", "verify_chunk.py"];
const presentChunkScripts = CHUNK_SCRIPTS.filter(name => existsSync(scriptUrl(name)));
const chunkModeInScripts = presentChunkScripts.length > 0 || processInputs.has("PLAN_ORDER_MISMATCH");
const chunkScripts = new Set(presentChunkScripts.flatMap(name => [...codesIn(read(name))]));

// 경고로만 기록되고 실행을 실패시키지 않는 코드
const WARNING_ONLY = new Set([
  "APPLICANT_WITHOUT_RESULT", "NOT_APPLIED_OVERLAP", "NOT_APPLIED_UNREGISTERED", "ROUNDING_SETTING_OVERRIDDEN",
  "SKILL_BANDS_NONSTANDARD", "SPARE_QUESTION_SKIPPED", "TRACK_WITHOUT_PARTICIPANTS", "VIBE_OFF_YEAR", "VIBE_ROW_IGNORED",
]);
// 코드가 아니라 값으로 쓰이는 문자열
const NOT_FAILURE_CODES = new Set([
  "ROUND_DOWN", "ROUND_HALF_UP", // 반올림 설정 값
  "NOT_APPLIED", "NO_RESULT", // 비응시자 행의 사유 값
]);
// 성공 보고에 쓰이는 코드
const SUCCESS_CODES = new Set([
  "COMPLETE_DIAGNOSTIC_PAYLOADS_PREPARED", "COMPLETE_RESPONSE_PAYLOADS_PREPARED", "COMPLETE_RESULT_PAYLOADS_PREPARED",
  "PERSISTED_DIAGNOSTICS_VERIFIED", "PERSISTED_RESPONSES_VERIFIED", "PERSISTED_RESULTS_VERIFIED", "PERSISTED_RUN_PAYLOADS_VERIFIED",
]);

const known = new Set(knownFailureCodes());
const text = (code: string) => {
  const result = explainFailure("Failed", { error: `[${code}] detail` })!;
  return { ...result, all: [result.title, result.reason, result.todo].join("\n") };
};

test("every failure code in the processing scripts has a reason entry", () => {
  const failureCodes = new Set<string>([
    ...[...processInputs].filter(code => !WARNING_ONLY.has(code) && !NOT_FAILURE_CODES.has(code)),
    ...[...stage],
    ...[...resultPayloads].filter(code => !SUCCESS_CODES.has(code)),
    ...[...verifyArtifacts],
    ...[...chunkScripts],
    "INVALID_DIAGNOSIS", // validate_diagnostics.py는 이 코드로 실패한다. 나머지는 문장 검사 표시다.
  ]);
  assert.ok(failureCodes.size > 60, `코드를 충분히 뽑지 못했습니다: ${failureCodes.size}`);
  const missing = [...failureCodes].filter(code => !known.has(code)).sort();
  assert.deepEqual(missing, []);
});

test("chunk-mode scripts are either all present (and scanned) or all absent", () => {
  const missing = CHUNK_SCRIPTS.filter(name => !presentChunkScripts.includes(name));
  assert.equal(chunkModeInScripts, missing.length === 0,
    `구간 처리 스크립트가 일부만 있습니다(없는 파일: ${missing.join(", ")}). 파일 이름이 바뀌었다면 이 시험의 CHUNK_SCRIPTS를 고치세요.`);
});

test("codes that only the flow or the skill guide write are explained too", () => {
  // 스크립트에는 없어서 위의 훑기로는 못 잡는다. 흐름이 부모 RunError에 쓰는 코드와 스킬 안내문의 코드
  for (const code of ["CHUNK_RETRIES_EXHAUSTED", "DIAG_MODE_UNSUPPORTED", "RESULT_UPLOAD_FAILED", "RESULT_VERIFY_FAILED"]) {
    assert.ok(known.has(code), `${code}의 사유가 없습니다`);
  }
  assert.ok(known.has(CHUNK_RETRIES_EXHAUSTED_CODE.slice(1, -1)), "처리 중 경고가 쓰는 코드의 사유가 표에 있어야 합니다");
});

test("chunk-mode errors tell the user the right next step", () => {
  const retryAsNewRequest = ["PLAN_INVALID", "INVALID_NORMALIZED", "PLAN_ORDER_MISMATCH", "INDEX_INCONSISTENT", "RESULT_UPLOAD_FAILED", "RESULT_VERIFY_FAILED"];
  const askAdministrator = ["CHUNK_TOO_LARGE", "CHUNK_INCONSISTENT", "CHUNK_FILE_EXISTS", "DIAG_MODE_UNSUPPORTED", "CHUNK_RETRIES_EXHAUSTED"];
  for (const code of retryAsNewRequest) assert.match(text(code).todo, /새 요청으로/, code);
  for (const code of askAdministrator) assert.match(text(code).todo, /앱 관리자에게/, code);
  assert.match(text("CHUNKS_INCOMPLETE").todo, /기다리세요/);
  // 끝난 구간은 보존된다는 말: 이 말이 없으면 사용자가 전체를 처음부터 다시 올리게 된다
  for (const code of ["CHUNK_INCONSISTENT", "CHUNK_RETRIES_EXHAUSTED", "CHUNKS_INCOMPLETE"]) assert.match(text(code).all, /끝난 구간은/, code);
  assert.match(text("CHUNK_RETRIES_EXHAUSTED").todo, /Status를 Queued로 바꾸면/);
});

test("core skill definition errors reach the user only through INVALID_CORE_SKILLS", () => {
  assert.ok(coreSkills.size > 20);
  assert.ok(known.has("INVALID_CORE_SKILLS"));
  assert.ok(known.has("SKILL_NOT_IN_DEFINITION"));
  const wrapper = read("process_inputs.py");
  assert.match(wrapper, /InputError\("INVALID_CORE_SKILLS", f"criteria\/CoreSkills: \{error\}"\)/);
  const core = read("core_skill_definitions.py");
  assert.doesNotMatch(core, /def __str__[\s\S]{0,120}\.code/, "내부 코드가 오류 문구에 들어가면 이 시험의 전제가 깨집니다");
});

test("warning-only and value codes still exist in the scripts and are not shown as failures", () => {
  for (const code of WARNING_ONLY) assert.ok(processInputs.has(code), `${code}가 스크립트에서 사라졌습니다. 시험의 목록을 고치세요.`);
  for (const code of NOT_FAILURE_CODES) assert.ok(processInputs.has(code), code);
  for (const code of SUCCESS_CODES) assert.ok(resultPayloads.has(code), code);
  for (const code of WARNING_ONLY) assert.equal(known.has(code), false, `${code}는 경고 전용이라 실패 사유 표에 두지 않습니다`);
  assert.ok(diagnostics.has("INVALID_DIAGNOSIS"));
});

test("review reasons that can appear in a failed run text are explained", () => {
  for (const code of ["TOTAL_SCORE_MISMATCH", "COMPARISON_TOTAL_MISMATCH", "MISSING_VIBE_STATUS", "CERTIFICATE_NAME_MISMATCH"]) {
    assert.ok(processInputs.has(code), code);
    assert.equal(text(code).known, true, code);
  }
});

test("every entry text is plain Korean without internal terms or personal data", () => {
  const forbidden = /세션|라이브|로컬|PwC|CONS\b|Contoso_Demo|테넌트|코디네이터|FL-M|미구현|GUID|해시|SHA|커밋/;
  for (const code of known) {
    const { all, known: isKnown, title, reason, todo } = text(code);
    assert.equal(isKnown, true, code);
    assert.ok(title.length >= 6 && reason.length >= 10 && todo.length >= 10, `${code}: 문구가 너무 짧습니다`);
    assert.doesNotMatch(all, forbidden, `${code}: 사용자 화면에 쓰지 않는 말이 있습니다`);
    assert.doesNotMatch(all, /[\w.+-]+@[\w-]+\.[\w.]+/, `${code}: 이메일이 들어 있습니다`);
    assert.match(all, /[가-힣]/, code);
    assert.match(todo, /[.]$/, `${code}: 할 일은 안내 문장으로 끝나야 합니다`);
  }
});

test("a code inside surrounding text is still recognised", () => {
  const result = explainFailure("Failed", { error: "[SOURCE_HASH_MISMATCH] 3개 파일: 원본 SHA256이 업로드 명세와 다릅니다." })!;
  assert.equal(result.code, "SOURCE_HASH_MISMATCH");
  assert.equal(result.known, true);
});
