import { appSource } from "./appSource.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import vm from "node:vm";
import { webcrypto, createHash } from "node:crypto";
import ts from "typescript";
import * as fflate from "fflate";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// 환경 값은 environment.ts에서 읽어, 사이트 · 라이브러리 · 시험 수신자를 바꿔도 시험이 따라가게 한다
const environment = await import("../src/data/environment.ts");
const SITE = environment.SITE_URL;
const SITE_PATH = new URL(SITE).pathname;
const ROOT = `${SITE_PATH}/CONTOSO`;
const clone = value => JSON.parse(JSON.stringify(value));
const escapeRe = value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function harness(options = {}) {
  const calls = [];
  const tables = { CONTOSO_Batches: [{ Id: 1, Title: "2030-1", Year: 2030, Round: 1, ExamDate: "2030-05-15T00:00:00Z", Status: "Empty",
    ActiveRunId: "", PendingRunId: "", "odata.etag": '"1"' }], CONTOSO_Runs: [], CONTOSO_Results: [], CONTOSO_Diagnostics: [], CONTOSO_QuestionBank: [], CONTOSO_Responses: [], CONTOSO_ValidationLogs: [] };
  function bump(row) { row["odata.etag"] = `"${Number(row["odata.etag"].replaceAll('"', "")) + 1}"`; }
  const client = { async executeAsync(request) {
    const { operationName, parameters: p } = request.connectorOperation;
    calls.push({ operationName, parameters: p });
    if (options.intercept) {
      const override = await options.intercept(operationName, p, { tables, calls, bump });
      if (override !== undefined) return override;
    }
    if (operationName === "CreateNewFolder") {
      assert.equal(p.table, environment.LIBRARY_ID);
      return { success: true, data: { ID: 7 } };
    }
    if (operationName === "CreateFile") {
      assert.ok(p.body instanceof Uint8Array, "CreateFile must preserve raw bytes, not base64/UTF-8 text");
      return { success: true, data: { Id: encodeURIComponent(`${p.folderPath}/${p.name}`), Path: `${p.folderPath}/${p.name}`, Size: p.body.length } };
    }
    assert.equal(operationName, "HttpRequest");
    const requestHttp = p.parameters;
    if (requestHttp.uri.includes("GetFolderByServerRelativePath")) return { success: true, data: { statusCode: 404, body: "does not exist" } };
    const url = new URL(requestHttp.uri, `${SITE}/`);
    const match = url.pathname.match(/getbytitle\('([^']+)'\)\/items(?:\((\d+)\))?/);
    assert.ok(match, requestHttp.uri);
    const rows = tables[match[1]];
    if (requestHttp.method === "GET") {
      const predicates = [...(url.searchParams.get("$filter") ?? "").matchAll(/(\w+) eq '((?:[^']|'')*)'/g)];
      const filtered = rows.filter(row => predicates.every(([, key, value]) => row[key] === value.replaceAll("''", "'")));
      return { success: true, data: { statusCode: 200, body: { value: clone(filtered) } } };
    }
    if (!match[2]) {
      assert.equal(requestHttp.method, "POST");
      assert.equal(requestHttp.headers["Content-Type"], "application/json;odata=nometadata");
      const row = { ...JSON.parse(requestHttp.body), Id: rows.length + 1, "odata.etag": '"1"' };
      rows.push(row);
      return { success: true, data: { statusCode: 201, body: clone(row) } };
    }
    const row = rows.find(r => r.Id === Number(match[2]));
    assert.ok(row);
    assert.equal(requestHttp.headers["X-HTTP-Method"], "MERGE");
    if (requestHttp.headers["IF-MATCH"] !== row["odata.etag"]) return { success: false, error: new Error("412 ETag mismatch") };
    Object.assign(row, JSON.parse(requestHttp.body)); bump(row);
    return { success: true, data: { statusCode: 204, body: "" } };
  } };
  const cache = new Map();
  function load(path) {
    path = resolve(root, path);
    if (cache.has(path)) return cache.get(path);
    const exports = {};
    cache.set(path, exports);
    const code = ts.transpileModule(readFileSync(path, "utf8"), { compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.CommonJS } }).outputText;
    const require = specifier => {
      if (specifier === "@microsoft/managed-apps/data") return { getClient: () => client };
      if (specifier === "@microsoft/managed-apps/auth") return { getUser: async () => options.identity ?? { objectId: "actual-user-id", tenantId: "actual-tenant-id" } };
      if (specifier.includes("dataSources")) return { default: {} };
      if (specifier === "fflate") return fflate;
      if (specifier.endsWith(".json")) return JSON.parse(readFileSync(resolve(dirname(path), specifier), "utf8"));
      if (specifier.startsWith(".")) return load(resolve(dirname(path), specifier.endsWith(".ts") ? specifier : `${specifier}.ts`));
      throw new Error(`Unexpected import ${specifier}`);
    };
    vm.runInNewContext(code, { exports, require, URL, Uint8Array, ArrayBuffer, TextEncoder, TextDecoder, atob, crypto: webcrypto, setTimeout }, { filename: path });
    return exports;
  }
  return { service: load("src/data/sharepoint.ts"), load, tables, calls, bump };
}
function file(name = "source.xlsx", bytes = [0x50, 0x4b, 0x80, 0xff]) {
  const value = new Uint8Array(bytes);
  return { name, size: value.length, arrayBuffer: async () => value.buffer };
}
function seedPublished(h, prepare) {
  const candidate = clone(h.load("src/data/store.ts").DEFAULT_CANDIDATES["2026-1"][0]);
  prepare?.(candidate);
  const runId = "published-run";
  const batch = h.tables.CONTOSO_Batches[0];
  batch.ActiveRunId = runId; batch.PendingRunId = runId; batch.Status = "Review";
  h.tables.CONTOSO_Runs.push({ Id: 1, Title: runId, BatchKey: "2030-1", Status: "AwaitingReview", Step: 4, ResultCount: 1, SourceManifest: "[]", "odata.etag": '"1"' });
  h.tables.CONTOSO_Results.push({ Id: 1, Title: `${runId}:${candidate.id}`, RunId: runId, BatchKey: "2030-1", EmployeeId: candidate.id, CandidateJSON: JSON.stringify(candidate), "odata.etag": '"1"' });
  const diagnostic = { employeeId: candidate.id, summary: "실제 진단 초안입니다.", strengths: ["실제 근거 기반 강점입니다."], weaknesses: ["실제 근거 기반 보완점입니다."],
    skills: candidate.skills.map((s, index) => ({ title: s.title, comment: "실제 스킬 진단입니다.", evidenceQuestionKeys: [`q${index}`] })) };
  h.tables.CONTOSO_Diagnostics.push({ Id: 1, RunId: runId, BatchKey: "2030-1", EmployeeId: candidate.id, Status: "Draft",
    DiagnosticJSON: JSON.stringify(diagnostic), EvidenceJSON: '{"unchanged":true}', "odata.etag": '"1"' });
  candidate.skills.forEach((s, index) => {
    h.tables.CONTOSO_QuestionBank.push({ Id: index + 1, RunId: runId, BatchKey: "2030-1", QuestionKey: `q${index}`, Track: candidate.track, Skill: s.title, QuestionTitle: `문항 ${index}`, MaxPoints: 5 });
    h.tables.CONTOSO_Responses.push({ Id: index + 1, RunId: runId, EmployeeId: candidate.id, QuestionKey: `q${index}`, Correct: index === 0 });
  });
  return { candidate, runId, diagnostic };
}
function fileHarness(encode = value => value, options = {}) {
  let files;
  const h = harness({ ...options, async intercept(name, p, context) {
    if (options.intercept) {
      const custom = await options.intercept(name, p, context);
      if (custom !== undefined) return custom;
    }
    if (name !== "HttpRequest" || !p.parameters.uri.includes("GetFileByServerRelativePath")) return;
    const fileName = p.parameters.uri.includes("/normalized.json") ? "normalized.json" : "diagnostics.json";
    return { success: true, data: encode(clone(files[fileName]), fileName) };
  } });
  const { candidate, diagnostic } = seedPublished(h, options.prepare);
  candidate.totalQuestions = candidate.skills.length;
  candidate.correctQuestionsCount = 2;
  candidate.review = { required: true, reasons: [{ code: "MISSING_VIBE_STATUS", kind: "data", detail: "테스트" }] };
  const runId = "11111111-1111-4111-8111-111111111111";
  const manifest = [{ fileName: "original.xlsx", size: 123, sha256: "f".repeat(64),
    serverRelativePath: `${ROOT}/2030-1/${runId}/original.xlsx.bin`, id: "original-id" }];
  Object.assign(h.tables.CONTOSO_Batches[0], { ActiveRunId: runId, PendingRunId: "" });
  Object.assign(h.tables.CONTOSO_Runs[0], { Title: runId, ResultStorageVersion: "files-v1",
    CriteriaVersion: "demo", SourceManifest: JSON.stringify(manifest) });
  for (const name of ["Results", "Diagnostics", "QuestionBank", "Responses"]) h.tables[`CONTOSO_${name}`].length = 0;
  const normalized = {
    schemaVersion: "contoso-processing-v1", completedStep: 3, runId, batchKey: "2030-1", criteriaVersion: "demo",
    validation: { employeeUnmatched: 0, questionUnmatched: 0, totalsMatch: true, rowCountsMatch: true },
    manifest: [{ name: "original.xlsx", sha256: manifest[0].sha256, bytes: 123 }], candidates: [candidate],
    questions: candidate.skills.map((s, i) => ({ key: `q${i}`, track: candidate.track, skill: s.title, title: `문항 ${i}`, max: 25 })),
    responses: candidate.skills.map((_, i) => ({ employeeId: candidate.id, questionKey: `q${i}`, earned: i < 2 ? 25 : 0, correct: i < 2 })),
    diagnosticEvidence: candidate.skills.map((s, i) => ({ employeeId: candidate.id, skill: s.title, questions: [{ questionKey: `q${i}` }] })),
  };
  files = { "normalized.json": normalized, "diagnostics.json": [diagnostic] };
  return { ...h, candidate, diagnostic, normalized, files, runId };
}
function pdfHarness(extra) {
  const stored = new Map();
  const grants = [];
  const h = fileHarness(value => new TextEncoder().encode(JSON.stringify(value)), { intercept(name, p, context) {
    const custom = extra?.(name, p, context);
    if (custom !== undefined) return custom;
    if (name === "CreateFile") stored.set(`${SITE_PATH}${p.folderPath}/${p.name}`, p.body.slice());
    if (name === "GrantAccess") { grants.push(p); return { success: true, data: undefined }; }
    if (name === "HttpRequest" && /ListItemAllFields/.test(p.parameters.uri)) return { success: true, data: { Id: 7 } };
    if (name === "HttpRequest" && /\/pdf-[^']+\/report\.pdf/.test(decodeURIComponent(p.parameters.uri))) {
      const path = decodeURIComponent(p.parameters.uri).match(/decodedurl='([^']+)'/)[1];
      if (!stored.has(path)) return { success: true, data: { statusCode: 404, body: "" } };
      return { success: true, data: stored.get(path) };
    }
  } });
  const bytes = new Uint8Array(200).fill(32);
  bytes.set(new TextEncoder().encode("%PDF-1.7\n"));
  bytes.set(new TextEncoder().encode("%%EOF"), 195);
  return { ...h, stored, bytes, grants };
}

test("a failed or cancelled replacement leaves the successful active run reviewable, but an active replacement does not", async () => {
  for (const status of ["Failed", "Cancelled", "Queued", "Running", "CancelRequested"]) {
    const h = fileHarness();
    h.tables.CONTOSO_Batches[0].PendingRunId = "replacement";
    h.tables.CONTOSO_Runs.push({ Id: 2, Title: "replacement", BatchKey: "2030-1", Status: status, Step: 1, SourceManifest: "[]" });
    const person = (await h.service.loadSnapshot("2030-1")).candidates[0];
    if (["Failed", "Cancelled"].includes(status)) {
      await h.service.saveReview("2030-1", h.runId, person, true);
      assert.equal(h.tables.CONTOSO_Diagnostics[0].Status, "Confirmed");
      assert.equal(h.tables.CONTOSO_Batches[0].PendingRunId, "replacement");
    } else await assert.rejects(h.service.saveReview("2030-1", h.runId, person, true), /새 실행/);
  }
});
test("PDF creation refuses an unapproved candidate and requires actual reviewer metadata", async () => {
  const h = pdfHarness();
  await assert.rejects(h.service.prepareReviewedPdf("2030-1", h.runId, h.candidate.id), /검수 대상이거나 확정되지 않은/);
  const person = (await h.service.loadSnapshot("2030-1")).candidates[0];
  await h.service.saveReview("2030-1", h.runId, person, true);
  h.tables.CONTOSO_Diagnostics[0].ReviewedAt = null;
  await assert.rejects(h.service.prepareReviewedPdf("2030-1", h.runId, person.id), /검수자·검수 시각/);
  assert.equal(h.stored.size, 0);
});
// 결과지 PDF 저장 · 권한 부여 흐름을 지정한 모드로 돌려 본다. 모드는 environment.ts 값이 아니라 여기서 정해,
// CDX(테스트 모드 true) · Contoso 운영 빌드(false) 어느 쪽에서도 같은 시험이 통과한다
async function checkPdfUpload(testMode, email) {
  const h = pdfHarness();
  h.load("src/data/environment.ts").NOTICE_TEST_MODE = testMode;
  if (email) h.candidate.email = email;
  const person = (await h.service.loadSnapshot("2030-1")).candidates[0];
  if (email) assert.equal(person.email, email);
  const synthetic = /\.invalid$/i.test(person.email.trim());
  await h.service.saveReview("2030-1", h.runId, person, true);
  const source = await h.service.prepareReviewedPdf("2030-1", h.runId, person.id);
  assert.equal(await h.service.findReviewedPdf(source), null);
  const receipt = await h.service.saveReviewedPdf(source, h.bytes, 1);
  assert.equal(receipt.bytes, h.bytes.length);
  assert.equal(receipt.sha256, createHash("sha256").update(h.bytes).digest("hex"));
  assert.equal(h.stored.size, 1);
  // 4-7: 대상자 폴더 권한을 먼저 부여하고(SHARED), 그 뒤에 저장 이력(SAVED)을 남긴다. 메일 결과지 링크는 SAVED로 만들기 때문이다
  assert.deepEqual(h.tables.CONTOSO_ValidationLogs.map(row => row.Code), ["REVIEWED_PDF_SHARED", "REVIEWED_PDF_SAVED"]);
  const [shared, saved] = h.tables.CONTOSO_ValidationLogs;
  // J84: 결과지/<연도-차수>/<분야 폴더>/<성명_사번>/<runId>/pdf-… 아래 저장, 사람 폴더에 읽기 권한(안내 메일 없음).
  // 시험 회차 「2030-1」은 분야 조각이 없는 키라 분야 폴더가 「분야 구분 없음」이고, 모의 대상자는 사번이 없어 성명_이메일 앞부분이다.
  // 테스트 모드면 권한은 시험용 계정(PDF_TEST_GRANTEE)에, 운영이면 대상자 본인 주소에 준다
  const owner = `결과지/2030-1/분야 구분 없음/${person.name}_${person.email.trim().toLowerCase().split("@")[0]}`;
  assert.equal(owner, h.load("src/data/pdfSharing.ts").personPdfFolder("2030-1", person));
  assert.match(receipt.serverRelativePath, new RegExp(`^${escapeRe(`${ROOT}/${owner}/${h.runId}/pdf-${person.id}-`)}[a-f0-9-]{36}/report\\.pdf$`));
  assert.ok(h.calls.some(c => c.operationName === "CreateNewFolder" && c.parameters.parameters.path.startsWith(`${owner}/${h.runId}/pdf-${person.id}-`)));
  assert.equal(h.grants.length, 1);
  assert.deepEqual([h.grants[0].id, h.grants[0].parameter.roleValue, h.grants[0].parameter.sendEmail], [7, "role:1073741826", false]);
  const ownEmail = person.email.trim().toLowerCase();
  assert.notEqual(ownEmail, environment.PDF_TEST_GRANTEE.trim().toLowerCase(), "두 모드를 구별하려면 대상자 주소가 시험용 계정과 달라야 한다");
  assert.equal(h.grants[0].parameter.recipients, testMode || synthetic ? environment.PDF_TEST_GRANTEE : ownEmail);
  assert.equal(receipt.sharedWith, h.grants[0].parameter.recipients);
  // 영수증(반환값 · SAVED 이력)은 순서만 바뀌고 내용은 그대로다
  const { sharedWith, ...savedReceipt } = receipt;
  assert.equal(sharedWith, h.grants[0].parameter.recipients);
  assert.deepEqual(JSON.parse(saved.Detail), savedReceipt);
  assert.deepEqual(JSON.parse(shared.Detail), { employeeId: person.id, folder: `${ROOT}/${owner}`,
    grantee: sharedWith, role: "Read", testMode, syntheticRecipient: synthetic });
  // 권한은 사람 폴더(차수 · 분야 폴더가 아님) 하나에만 준다
  const itemLookups = h.calls.filter(c => c.operationName === "HttpRequest" && /ListItemAllFields/.test(c.parameters.parameters.uri))
    .map(c => decodeURIComponent(c.parameters.parameters.uri).match(/decodedurl='([^']+)'/)[1]);
  assert.deepEqual(itemLookups, [`${ROOT}/${owner}`]);
  assert.ok(shared.Id < saved.Id);
  assert.equal([...(await h.service.loadSavedPdfUrls("2030-1", h.runId)).keys()].join(), person.id);
  const fresh = await h.service.prepareReviewedPdf("2030-1", h.runId, person.id);
  assert.equal((await h.service.findReviewedPdf(fresh)).serverRelativePath, receipt.serverRelativePath);
  assert.equal(h.stored.size, 1, "reloading must not create a second file");
  assert.equal(h.tables.CONTOSO_Diagnostics[0].EvidenceJSON, undefined);
}
test("PDF upload verifies actual bytes, records a scoped receipt and reuses it after a fresh read (test mode: grant goes to PDF_TEST_GRANTEE)", () => checkPdfUpload(true));
test("PDF upload verifies actual bytes, records a scoped receipt and reuses it after a fresh read (production: grant goes to the candidate)", () => checkPdfUpload(false));
// J84 개인정보: 같은 사람 폴더에 다른 사람이 모이면 서로의 결과지를 열 수 있다. 권한 · SAVED 없이, 올리기 전에 멈춘다
test("J84: PDF save stops before upload, grant and SAVED when another person already holds the same person folder in this round", async () => {
  const h = pdfHarness();
  const person = (await h.service.loadSnapshot("2030-1")).candidates[0];
  const owner = h.load("src/data/pdfSharing.ts").personPdfFolder("2030-1", person);
  await h.service.saveReview("2030-1", h.runId, person, true);
  const source = await h.service.prepareReviewedPdf("2030-1", h.runId, person.id);
  // 예전 실행에서 사번이 없고 성명 · 이메일 앞부분이 같은 다른 사람(다른 식별 키)에게 같은 폴더 권한을 준 기록 (대소문자만 다름)
  h.tables.CONTOSO_ValidationLogs.push({ Id: 1, Title: "old:pdf-share:x", RunId: "older-run", BatchKey: "2030-1", Stage: 4, Severity: "Info", Code: "REVIEWED_PDF_SHARED",
    Detail: JSON.stringify({ employeeId: "Pother0000000000", folder: `${ROOT}/${owner}`.toUpperCase(), grantee: "other@contoso-sample.kr", role: "Read" }) });
  // 다른 회차의 같은 폴더 이름 기록은 상관없다(회차 폴더가 다르다)
  h.tables.CONTOSO_ValidationLogs.push({ Id: 2, Title: "x:pdf-share:y", RunId: "x", BatchKey: "2030-2", Stage: 4, Severity: "Info", Code: "REVIEWED_PDF_SHARED",
    Detail: JSON.stringify({ employeeId: "Pother0000000001", folder: `${ROOT}/${owner}`, grantee: "x@contoso-sample.kr", role: "Read" }) });
  await assert.rejects(h.service.saveReviewedPdf(source, h.bytes, 1), /다른 대상자\(Pother0000000000\)와 결과지 사람 폴더[\s\S]*겹칩니다[\s\S]*권한을 주지 않고 저장 완료로 기록하지 않았습니다/);
  assert.equal(h.grants.length, 0);
  assert.equal(h.stored.size, 0, "올리기 전에 멈춘다");
  assert.equal(h.calls.filter(c => c.operationName === "CreateNewFolder").length, 0);
  assert.deepEqual(h.tables.CONTOSO_ValidationLogs.map(row => row.Code), ["REVIEWED_PDF_SHARED", "REVIEWED_PDF_SHARED"]);
  // 같은 사람(같은 식별 키)의 예전 권한 기록은 막지 않는다: 다시 저장하면 같은 사람 폴더에 새 하위 폴더가 생긴다
  h.tables.CONTOSO_ValidationLogs.splice(0, 1);
  await h.service.saveReviewedPdf(source, h.bytes, 1);
  await h.service.saveReviewedPdf(source, h.bytes, 1);
  assert.equal(h.grants.length, 2);
  assert.equal(h.stored.size, 2);
});
test("J84: PDF save stops when another candidate of the same round snapshot maps to the same person folder", async () => {
  const h = pdfHarness();
  const pdfSharing = h.load("src/data/pdfSharing.ts");
  // 사번이 없고 성명 · 이메일 앞부분이 같은 다른 도메인 사람 (가짜 주소)
  const twin = { ...clone(h.candidate), id: "Ptwin000000000000", email: h.candidate.email.replace(/@.*/, "@contoso-sample.kr") };
  h.normalized.candidates.push(twin);
  h.normalized.responses.push(...h.normalized.responses.filter(r => r.employeeId === h.candidate.id).map(r => ({ ...r, employeeId: twin.id })));
  h.normalized.diagnosticEvidence.push(...h.normalized.diagnosticEvidence.filter(r => r.employeeId === h.candidate.id).map(r => ({ ...r, employeeId: twin.id })));
  h.files["diagnostics.json"].push({ ...clone(h.diagnostic), employeeId: twin.id });
  h.tables.CONTOSO_Runs[0].ResultCount = 2;
  const snapshot = await h.service.loadSnapshot("2030-1");
  const person = snapshot.candidates.find(c => c.id === h.candidate.id);
  assert.ok(snapshot.candidates.some(c => c.id === twin.id), "둘째 대상자가 스냅숏에 있다");
  assert.equal(pdfSharing.personPdfFolder("2030-1", twin), pdfSharing.personPdfFolder("2030-1", person));
  await h.service.saveReview("2030-1", h.runId, person, true);
  const source = await h.service.prepareReviewedPdf("2030-1", h.runId, person.id);
  await assert.rejects(h.service.saveReviewedPdf(source, h.bytes, 1), new RegExp(`다른 대상자\\(${twin.id}\\)와 결과지 사람 폴더[\\s\\S]*겹칩니다`));
  // 일괄 저장 길(reviewedPdfSession)도 같은 스냅숏으로 막는다
  const session = h.service.reviewedPdfSession("2030-1", h.runId);
  await assert.rejects(session.save(await session.prepare(person.id), h.bytes, 1), /겹칩니다/);
  assert.equal(h.grants.length, 0);
  assert.equal(h.stored.size, 0);
  assert.deepEqual(h.tables.CONTOSO_ValidationLogs.filter(row => /REVIEWED_PDF/.test(row.Code)), []);
});
// 예전 구조 호환: 이미 저장된 PDF · 보낸 링크는 옮기지 않는다. 예전 이메일 폴더 · 회차 폴더 바로 아래 저장 이력도 재사용한다
test("J84: a saved receipt in the legacy email folder or the legacy round folder is still reused; a receipt under someone else's person folder is refused", async () => {
  for (const [legacy, mailable] of [[person => `${ROOT}/결과지/${person.email.toLowerCase()}/2030-1`, true], [() => `${ROOT}/2030-1`, false]]) {
    const h = pdfHarness();
    const person = (await h.service.loadSnapshot("2030-1")).candidates[0];
    await h.service.saveReview("2030-1", h.runId, person, true);
    const source = await h.service.prepareReviewedPdf("2030-1", h.runId, person.id);
    const receipt = await h.service.saveReviewedPdf(source, h.bytes, 1);
    const saved = h.tables.CONTOSO_ValidationLogs.find(row => row.Code === "REVIEWED_PDF_SAVED");
    const uuid = receipt.serverRelativePath.match(/pdf-[^/]+-([a-f0-9-]{36})\/report\.pdf$/)[1];
    const oldPath = `${legacy(person)}/${h.runId}/pdf-${person.id}-${uuid}/report.pdf`;
    h.stored.set(oldPath, h.stored.get(receipt.serverRelativePath));
    h.stored.delete(receipt.serverRelativePath);
    saved.Detail = JSON.stringify({ ...JSON.parse(saved.Detail), serverRelativePath: oldPath });
    assert.equal((await h.service.findReviewedPdf(source)).serverRelativePath, oldPath);
    // 메일 링크는 결과지 폴더 안 것만 (회차 폴더 바로 아래 예전 저장본은 대상자가 열 수 없어 예전부터 쓰지 않았다)
    assert.equal((await h.service.loadSavedPdfUrls("2030-1", h.runId)).get(person.id), mailable ? new URL(oldPath, SITE).href : undefined);
    // 같은 회차 · 실행이어도 다른 사람 폴더 아래 경로는 거부한다
    saved.Detail = JSON.stringify({ ...JSON.parse(saved.Detail), serverRelativePath: `${ROOT}/결과지/2030-1/분야 구분 없음/다른사람_x/${h.runId}/pdf-${person.id}-${uuid}/report.pdf` });
    await assert.rejects(h.service.findReviewedPdf(source), /경로가 일치하지 않습니다/);
  }
});
// Contoso 2250-1 가명 시험 데이터: 운영 모드라도 예약 도메인(…@masked.invalid) 대상자는 실제 계정이 없어 GrantAccess가 404를 낸다. 시험용 계정에 주고 기록에 남긴다
test("PDF upload for a pseudonymised candidate (reserved domain) grants PDF_TEST_GRANTEE even in production and records syntheticRecipient", async () => {
  await checkPdfUpload(false, "p0001@masked.invalid");
  await checkPdfUpload(true, "p0001@masked.invalid");
});
// 관리 탭에서 PDF 시험 열람 계정을 저장해 두면, 테스트 모드 · 가명 응시자의 권한은 environment.ts 값 대신 그 계정으로 간다
test("PDF grant uses the PDF test grantee saved in the admin tab instead of the environment.ts default", async () => {
  const saved = "pdf-viewer@contoso-sample-box.kr";
  const settings = `${ROOT}/_settings`;
  const fileName = "notice-recipients-v1.json";
  const recipients = JSON.stringify({ version: 1, operatorRecipient: "operator@contoso-sample-box.kr", approver: "approver@contoso-sample-box.kr",
    pdfTestGrantee: saved, savedBy: "t:u", savedAt: "2030-01-01T00:00:00.000Z", note: "열람 계정 변경" });
  for (const [testMode, email, expected] of [[true, undefined, saved], [false, "p0001@masked.invalid", saved], [false, undefined, null]]) {
    const h = pdfHarness((name, p) => {
      if (name !== "HttpRequest") return;
      const uri = decodeURIComponent(p.parameters.uri);
      if (uri.includes(`GetFolderByServerRelativePath(decodedurl='${settings}')`))
        return { success: true, data: { statusCode: 200, body: { value: [{ Name: fileName }] } } };
      if (uri.includes(`GetFileByServerRelativePath(decodedurl='${settings}/${fileName}')`))
        return { success: true, data: { statusCode: 200, body: recipients } };
    });
    h.load("src/data/environment.ts").NOTICE_TEST_MODE = testMode;
    if (email) h.candidate.email = email;
    const person = (await h.service.loadSnapshot("2030-1")).candidates[0];
    await h.service.saveReview("2030-1", h.runId, person, true);
    const source = await h.service.prepareReviewedPdf("2030-1", h.runId, person.id);
    await h.service.saveReviewedPdf(source, h.bytes, 1);
    assert.equal(h.grants.length, 1);
    assert.equal(h.grants[0].parameter.recipients, expected ?? person.email.trim().toLowerCase());
    assert.notEqual(saved, environment.PDF_TEST_GRANTEE.trim().toLowerCase());
  }
});
test("PDF save for a real address still fails when the grant returns 404 (no fallback to the test account)", async () => {
  const h = pdfHarness(name => name === "GrantAccess" ? { success: false, error: new Error('{"status":404,"message":"User not found"}') } : undefined);
  h.load("src/data/environment.ts").NOTICE_TEST_MODE = false;
  const person = (await h.service.loadSnapshot("2030-1")).candidates[0];
  await h.service.saveReview("2030-1", h.runId, person, true);
  const source = await h.service.prepareReviewedPdf("2030-1", h.runId, person.id);
  await assert.rejects(h.service.saveReviewedPdf(source, h.bytes, 1), /대상자 폴더 읽기 권한 부여를 끝내지 못해[\s\S]*404/);
  assert.equal(h.grants.length, 0);
  assert.deepEqual(h.tables.CONTOSO_ValidationLogs.map(row => row.Code), []);
});
// 4-7: 메일 결과지 링크는 SAVED 이력으로 만든다. 대상자가 열 수 없는 PDF를 저장 완료로 남기면 그 대상자는 열리지 않는 링크를 받는다
test("PDF save records SAVED only after the owner folder grant succeeds, otherwise it raises a clear error and leaves no SAVED record", async () => {
  const cases = [
    ["the grant is rejected", name => name === "GrantAccess" ? { success: false, error: new Error("403 Forbidden") } : undefined],
    ["the owner folder cannot be found", (name, p) => name === "HttpRequest" && /ListItemAllFields/.test(p.parameters.uri)
      ? { success: true, data: { statusCode: 404, body: "does not exist" } } : undefined],
    ["the grant record cannot be written", (name, p) => name === "HttpRequest" && p.parameters.method === "POST" && String(p.parameters.body).includes("REVIEWED_PDF_SHARED")
      ? { success: false, error: new Error("500 Internal") } : undefined],
  ];
  for (const [label, failure] of cases) {
    let failing = true;
    const h = pdfHarness((name, p) => (failing ? failure(name, p) : undefined));
    const person = (await h.service.loadSnapshot("2030-1")).candidates[0];
    await h.service.saveReview("2030-1", h.runId, person, true);
    const source = await h.service.prepareReviewedPdf("2030-1", h.runId, person.id);
    await assert.rejects(h.service.saveReviewedPdf(source, h.bytes, 1), /대상자 폴더 읽기 권한 부여를 끝내지 못해 저장 완료로 기록하지 않았습니다[\s\S]*메일 결과지 링크로 쓰이지 않습니다[\s\S]*원인:/, label);
    assert.deepEqual(h.tables.CONTOSO_ValidationLogs.filter(row => row.Code === "REVIEWED_PDF_SAVED"), [], `${label}: SAVED 이력 없음`);
    assert.equal(h.stored.size, 1, `${label}: 이미 올린 파일은 그대로 둔다`);
    assert.equal(await h.service.findReviewedPdf(source), null, `${label}: 저장본으로 재사용하지 않는다`);
    assert.equal((await h.service.loadSavedPdfUrls("2030-1", h.runId)).size, 0, `${label}: 메일 결과지 링크가 만들어지지 않는다`);
    // 원인을 고친 뒤 다시 저장하면 새 폴더에 올라가고 SAVED가 남는다
    failing = false;
    const retried = await h.service.saveReviewedPdf(source, h.bytes, 1);
    assert.equal(h.stored.size, 2, `${label}: 새 폴더`);
    assert.deepEqual(h.tables.CONTOSO_ValidationLogs.map(row => row.Code), ["REVIEWED_PDF_SHARED", "REVIEWED_PDF_SAVED"], label);
    assert.equal((await h.service.findReviewedPdf(source)).serverRelativePath, retried.serverRelativePath, label);
    assert.equal((await h.service.loadSavedPdfUrls("2030-1", h.runId)).get(person.id), new URL(retried.serverRelativePath, SITE).href, label);
  }
});
test("review changes during PDF generation cannot publish stale PDFs", async () => {
  const h = pdfHarness();
  const person = (await h.service.loadSnapshot("2030-1")).candidates[0];
  await h.service.saveReview("2030-1", h.runId, person, true);
  const source = await h.service.prepareReviewedPdf("2030-1", h.runId, person.id);
  const row = h.tables.CONTOSO_Diagnostics[0];
  const d = JSON.parse(row.DiagnosticJSON);
  d.summary = "검수 확정 내용이 실제로 변경되었습니다.";
  row.DiagnosticJSON = JSON.stringify(d); h.bump(row);
  await assert.rejects(h.service.saveReviewedPdf(source, h.bytes, 1), /변경/);
  assert.equal(h.stored.size, 0);
  await h.service.saveReview("2030-1", h.runId, (await h.service.loadSnapshot("2030-1")).candidates[0], false);
  await assert.rejects(h.service.findReviewedPdf(source), /검수 확정본/);
});
// 검토 B#2: 검수를 다시 열어 고치면 그 전에 저장한 PDF는 메일 결과지 링크로 쓰지 않는다 (findReviewedPdf와 같은 규칙)
test("reopening and changing a review drops the old PDF from the notice links until a new PDF is saved", async () => {
  const h = pdfHarness();
  const person = (await h.service.loadSnapshot("2030-1")).candidates[0];
  await h.service.saveReview("2030-1", h.runId, person, true);
  await h.service.saveReviewedPdf(await h.service.prepareReviewedPdf("2030-1", h.runId, person.id), h.bytes, 1);
  assert.equal((await h.service.loadSavedPdfUrls("2030-1", h.runId)).size, 1);
  const row = h.tables.CONTOSO_Diagnostics[0];
  const d = JSON.parse(row.DiagnosticJSON);
  d.summary = "검수를 다시 열어 문장을 고쳤습니다.";
  row.DiagnosticJSON = JSON.stringify(d); h.bump(row);
  assert.equal((await h.service.loadSavedPdfUrls("2030-1", h.runId)).size, 0, "옛 PDF는 쓰지 않는다");
  const again = await h.service.saveReviewedPdf(await h.service.prepareReviewedPdf("2030-1", h.runId, person.id), h.bytes, 1);
  assert.equal((await h.service.loadSavedPdfUrls("2030-1", h.runId)).get(person.id), new URL(again.serverRelativePath, SITE).href);
  // 다른 실행의 링크를 묻으면 비운다
  assert.equal((await h.service.loadSavedPdfUrls("2030-1", "other-run")).size, 0);
});
// 업로드하는 동안 검수 내용이 바뀌면 그 PDF에는 대상자 권한도 주지 않는다 (T9: 권한 부여가 SAVED 앞으로 온 뒤에도 같은 보장)
test("a review change while the PDF is uploading grants no access and leaves no PDF records", async () => {
  let changeDuringUpload = false;
  const h = pdfHarness(name => {
    if (name !== "CreateFile" || !changeDuringUpload) return undefined;
    const row = h.tables.CONTOSO_Diagnostics[0];
    const d = JSON.parse(row.DiagnosticJSON);
    d.summary = "업로드 중에 검수 내용이 바뀌었습니다.";
    row.DiagnosticJSON = JSON.stringify(d); h.bump(row);
    return undefined;
  });
  const person = (await h.service.loadSnapshot("2030-1")).candidates[0];
  await h.service.saveReview("2030-1", h.runId, person, true);
  const source = await h.service.prepareReviewedPdf("2030-1", h.runId, person.id);
  changeDuringUpload = true;
  await assert.rejects(h.service.saveReviewedPdf(source, h.bytes, 1), /변경/);
  assert.equal(h.stored.size, 1, "이미 올린 파일은 그대로 둔다");
  assert.equal(h.grants.length, 0, "바뀐 검수 내용의 PDF에는 권한을 주지 않는다");
  assert.deepEqual(h.tables.CONTOSO_ValidationLogs, []);
});
test("stored PDF corruption is surfaced, never reused or silently replaced", async () => {
  const h = pdfHarness();
  const person = (await h.service.loadSnapshot("2030-1")).candidates[0];
  await h.service.saveReview("2030-1", h.runId, person, true);
  const source = await h.service.prepareReviewedPdf("2030-1", h.runId, person.id);
  const receipt = await h.service.saveReviewedPdf(source, h.bytes, 1);
  h.stored.get(receipt.serverRelativePath)[20] = 65;
  await assert.rejects(h.service.findReviewedPdf(source), /SHA256/);
  assert.equal(h.stored.size, 1);
});

// ── 결과지 PDF 묶음(reviewedPdfSession): 회차 스냅숏은 한 번만 읽고, 단계마다 회차·실행·그 사람의 진단만 다시 본다. 안전 보장은 한 명씩 경로와 같다 ──
async function confirmedPdfHarness(extra) {
  const h = pdfHarness(extra);
  const person = (await h.service.loadSnapshot("2030-1")).candidates[0];
  await h.service.saveReview("2030-1", h.runId, person, true);
  return { h, person };
}
const changeSummary = (h, text) => {
  const row = h.tables.CONTOSO_Diagnostics[0];
  const d = JSON.parse(row.DiagnosticJSON);
  d.summary = text;
  row.DiagnosticJSON = JSON.stringify(d); h.bump(row);
};
test("PDF session: same source, receipt and records as the single-person path, with far fewer SharePoint requests", async () => {
  const single = await confirmedPdfHarness();
  single.h.calls.length = 0;
  const expected = await single.h.service.prepareReviewedPdf("2030-1", single.h.runId, single.person.id);
  assert.equal(await single.h.service.findReviewedPdf(expected), null);
  await single.h.service.saveReviewedPdf(expected, single.h.bytes, 1);
  const before = single.h.calls.length;

  const { h, person } = await confirmedPdfHarness();
  h.calls.length = 0;
  const pdf = h.service.reviewedPdfSession("2030-1", h.runId);
  const source = await pdf.prepare(person.id);
  assert.deepEqual([source.sourceHash, source.diagnosticVersion, source.reviewedBy],
    [expected.sourceHash, expected.diagnosticVersion, expected.reviewedBy]);
  assert.equal(await pdf.find(source), null);
  const receipt = await pdf.save(source, h.bytes, 1);
  const after = h.calls.length;
  assert.ok(after * 2 < before, `요청 수 ${before} → ${after}`);
  assert.equal(receipt.sha256, createHash("sha256").update(h.bytes).digest("hex"));
  assert.equal(h.stored.size, 1);
  assert.equal(h.grants.length, 1);
  assert.deepEqual(h.tables.CONTOSO_ValidationLogs.map(row => row.Code), ["REVIEWED_PDF_SHARED", "REVIEWED_PDF_SAVED"]);
  // 한 명씩 경로와 묶음 모두 같은 저장본을 찾는다. 새 묶음은 저장 이력을 새로 읽는다
  assert.equal((await h.service.findReviewedPdf(await h.service.prepareReviewedPdf("2030-1", h.runId, person.id))).serverRelativePath, receipt.serverRelativePath);
  const next = h.service.reviewedPdfSession("2030-1", h.runId);
  assert.equal((await next.find(await next.prepare(person.id))).serverRelativePath, receipt.serverRelativePath);
  h.stored.get(receipt.serverRelativePath)[20] = 65;
  const third = h.service.reviewedPdfSession("2030-1", h.runId);
  await assert.rejects(third.find(await third.prepare(person.id)), /SHA256/, "저장된 파일이 깨졌으면 재사용하지 않는다");
});
test("PDF session: a review change after prepare blocks the upload; a change during upload blocks the grant and SAVED", async () => {
  {
    const { h, person } = await confirmedPdfHarness();
    const pdf = h.service.reviewedPdfSession("2030-1", h.runId);
    const source = await pdf.prepare(person.id);
    changeSummary(h, "검수 확정 내용이 실제로 변경되었습니다.");
    await assert.rejects(pdf.save(source, h.bytes, 1), /변경/);
    assert.equal(h.stored.size, 0);
    assert.equal(h.grants.length, 0);
  }
  let changeDuringUpload = false, h;
  ({ h } = await confirmedPdfHarness(name => {
    if (name === "CreateFile" && changeDuringUpload) changeSummary(h, "업로드 중에 검수 내용이 바뀌었습니다.");
    return undefined;
  }));
  const pdf = h.service.reviewedPdfSession("2030-1", h.runId);
  const source = await pdf.prepare(h.candidate.id);
  changeDuringUpload = true;
  await assert.rejects(pdf.save(source, h.bytes, 1), /변경/);
  assert.equal(h.stored.size, 1, "이미 올린 파일은 그대로 둔다");
  assert.equal(h.grants.length, 0, "바뀐 검수 내용의 PDF에는 권한을 주지 않는다");
  assert.deepEqual(h.tables.CONTOSO_ValidationLogs, []);
});
test("PDF session: a review changed by someone else is picked up by re-reading the snapshot, and the new PDF uses the new text", async () => {
  const { h, person } = await confirmedPdfHarness();
  const pdf = h.service.reviewedPdfSession("2030-1", h.runId);
  const first = await pdf.prepare(person.id);
  changeSummary(h, "다른 사람이 고친 검수 문장입니다.");
  const second = await pdf.prepare(person.id);
  assert.notEqual(second.sourceHash, first.sourceHash);
  assert.equal(second.candidate.aiSummaryComment, "다른 사람이 고친 검수 문장입니다.");
  await pdf.save(second, h.bytes, 1);
  assert.deepEqual(h.tables.CONTOSO_ValidationLogs.map(row => row.Code), ["REVIEWED_PDF_SHARED", "REVIEWED_PDF_SAVED"]);
  // 검수를 다시 열면(확정 해제) 묶음도 만들지 않는다
  await h.service.saveReview("2030-1", h.runId, (await h.service.loadSnapshot("2030-1")).candidates[0], false);
  await assert.rejects(pdf.prepare(person.id), /검수 확정본/);
});
test("PDF session: a new run requested for the round stops prepare and save", async () => {
  const { h, person } = await confirmedPdfHarness();
  const pdf = h.service.reviewedPdfSession("2030-1", h.runId);
  const source = await pdf.prepare(person.id);
  h.tables.CONTOSO_Batches[0].PendingRunId = "replacement";
  h.tables.CONTOSO_Runs.push({ Id: 2, Title: "replacement", BatchKey: "2030-1", Status: "Queued", Step: 1, SourceManifest: "[]" });
  await assert.rejects(pdf.save(source, h.bytes, 1), /새 실행/);
  await assert.rejects(pdf.prepare(person.id), /새 실행/);
  assert.equal(h.stored.size, 0);
  // 바뀐 실행 값(결과 건수 등)도 저장을 막는다
  const other = await confirmedPdfHarness();
  const session = other.h.service.reviewedPdfSession("2030-1", other.h.runId);
  const prepared = await session.prepare(other.person.id);
  other.h.tables.CONTOSO_Runs[0].FinishedAt = "2031-01-01T00:00:00Z";
  await assert.rejects(session.save(prepared, other.h.bytes, 1), /변경/);
  assert.equal(other.h.stored.size, 0);
});
test("PDF session: a failed grant leaves no SAVED record and the settings file is read once per session", async () => {
  let failing = true;
  const { h, person } = await confirmedPdfHarness(name => name === "GrantAccess" && failing ? { success: false, error: new Error("403 Forbidden") } : undefined);
  const pdf = h.service.reviewedPdfSession("2030-1", h.runId);
  const source = await pdf.prepare(person.id);
  await assert.rejects(pdf.save(source, h.bytes, 1), /대상자 폴더 읽기 권한 부여를 끝내지 못해 저장 완료로 기록하지 않았습니다/);
  assert.deepEqual(h.tables.CONTOSO_ValidationLogs.filter(row => row.Code === "REVIEWED_PDF_SAVED"), []);
  failing = false;
  const settingsReads = () => h.calls.filter(c => c.operationName === "HttpRequest" && decodeURIComponent(c.parameters.parameters.uri).includes("_settings")).length;
  const reads = settingsReads();
  await pdf.save(source, h.bytes, 1);
  assert.deepEqual(h.tables.CONTOSO_ValidationLogs.map(row => row.Code), ["REVIEWED_PDF_SHARED", "REVIEWED_PDF_SAVED"]);
  assert.equal(settingsReads(), reads, "시험 열람 계정 설정은 묶음에서 한 번만 읽는다");
});
test("PDF session resume: after a page refresh a new session finds who is already done without extra requests, and reuses their PDF only after the full checks", async () => {
  const { h, person } = await confirmedPdfHarness();
  const first = h.service.reviewedPdfSession("2030-1", h.runId);
  assert.deepEqual([...await first.likelySaved()], []);
  const receipt = await first.save(await first.prepare(person.id), h.bytes, 1);

  // 새로고침 뒤 새 묶음: 처음 한 번 읽은 저장 이력만으로 「이미 만든 사람」을 안다
  const next = h.service.reviewedPdfSession("2030-1", h.runId);
  const hint = await next.likelySaved();
  const counted = h.calls.length;
  assert.deepEqual([...await next.likelySaved()], [person.id]);
  assert.equal(h.calls.length, counted, "the hint reuses what the session already read");
  assert.deepEqual([...hint], [person.id]);
  // 재사용은 지금 검수 내용 확인 + 파일 SHA256 확인을 모두 거친다
  h.calls.length = 0;
  const reused = await next.find(await next.prepare(person.id));
  assert.equal(reused.serverRelativePath, receipt.serverRelativePath);
  assert.ok(h.calls.some(c => c.operationName === "GetFileContent" || JSON.stringify(c).includes("report.pdf")), "the stored file is read back");
  assert.equal(h.stored.size, 1, "nothing is uploaded again");

  // 검수 내용이 바뀌면 힌트에서도 빠지고, 옛 PDF는 재사용하지 않는다
  changeSummary(h, "다시 고친 검수 문장입니다.");
  const changed = h.service.reviewedPdfSession("2030-1", h.runId);
  assert.deepEqual([...await changed.likelySaved()], []);
  assert.equal(await changed.find(await changed.prepare(person.id)), null);
});
test("PDF session refuses ids that are not the round's real keys", async () => {
  const { h } = await confirmedPdfHarness();
  await assert.rejects(h.service.reviewedPdfSession("2030-1", h.runId).prepare("../x"), /식별 키가 올바르지 않습니다/);
  await assert.rejects(h.service.reviewedPdfSession("2030-1", "not-a-run").prepare("E1"), /식별 키가 올바르지 않습니다/);
});

test("loads actual SDK UTF-8 file bytes, including subviews, without querying replicated result tables", async () => {
  for (const encode of [
    value => new TextEncoder().encode(JSON.stringify(value)),
    value => {
      const bytes = new TextEncoder().encode(JSON.stringify(value));
      const padded = new Uint8Array(bytes.length + 2).fill(0xff);
      padded.set(bytes, 1);
      return padded.subarray(1, 1 + bytes.length);
    },
    value => new TextEncoder().encode(JSON.stringify(value)).buffer,
    value => ({ statusCode: 200, body: new TextEncoder().encode(JSON.stringify(value)) }),
    value => ({ statusCode: 200, body: JSON.stringify(value) }),
    value => JSON.stringify(value),
    value => value,
    // SharePoint $value는 octet-stream이라 연결 도구가 base64 껍질로 줄 수 있다(CDX 색인 회차 404 회귀)
    value => ({ "$content-type": "application/octet-stream", "$content": Buffer.from(JSON.stringify(value), "utf8").toString("base64") }),
    value => ({ "$content-type": "application/octet-stream", "$content": Buffer.from(`\uFEFF${JSON.stringify(value)}`, "utf8").toString("base64") }),
    value => ({ statusCode: 200, body: { "$content-type": "application/octet-stream", "$content": Buffer.from(JSON.stringify(value), "utf8").toString("base64") } }),
    value => `\uFEFF${JSON.stringify(value)}`,
    value => new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(JSON.stringify(value))]),
  ]) {
    const h = fileHarness(encode);
    const snapshot = await h.service.loadSnapshot("2030-1");
    assert.equal(snapshot.candidates.length, 1);
    assert.equal(snapshot.candidates[0].aiSummaryComment, h.diagnostic.summary);
    assert.equal(snapshot.candidates[0].finalScore, h.candidate.finalScore);
    assert.deepEqual(Array.from(snapshot.questions, q => q.correctRate), [100, 100, 0, 0]);
    const fileReads = h.calls.map(c => /GetFileByServerRelativePath\(decodedurl='[^']*\/([^/']+)'\)/.exec(c.parameters.parameters.uri)?.[1]).filter(Boolean);
    // 처음 읽을 때만 명세 · 색인을 단일 파일과 함께 물어본다(요청 하나 약 2초라 순서대로 묻지 않는다). 단일 파일이 이기면 그것만 쓴다
    assert.deepEqual(fileReads.sort(), ["diagnostics.json", "normalized.json", "result-chunks.json", "result-index.json"]);
    assert.equal(h.calls.some(c => /CONTOSO_(Results|QuestionBank|Responses)'/.test(c.parameters.parameters.uri)), false);
  }
});
test("invalid UTF-8, malformed JSON and failed file envelopes are explicit read failures", async () => {
  for (const [encode, message] of [
    [() => new Uint8Array([0xff]), /normalized.json UTF-8/],
    [() => new TextEncoder().encode("{"), /normalized.json/],
    [() => ({ statusCode: 404, body: {} }), /normalized.json: HTTP 404/],
  ]) await assert.rejects(fileHarness(encode).service.loadSnapshot("2030-1"), message);
});
test("1-3: 후보 JSON은 maskedId 없이 읽히고 옛 저장본의 maskedId는 무시하며 선택 사번(employeeNo)은 문자열만 받는다", async () => {
  const current = fileHarness();
  assert.equal("maskedId" in current.candidate, false);
  const loaded = (await current.service.loadSnapshot("2030-1")).candidates[0];
  assert.deepEqual([loaded.id, loaded.employeeNo], [current.candidate.id, undefined]);

  const legacy = fileHarness();
  legacy.candidate.maskedId = "PM00XXXX";
  assert.equal((await legacy.service.loadSnapshot("2030-1")).candidates[0].id, legacy.candidate.id);

  const numbered = fileHarness();
  numbered.candidate.employeeNo = "E0001";
  assert.equal((await numbered.service.loadSnapshot("2030-1")).candidates[0].employeeNo, "E0001");

  for (const bad of [1234, null, true]) {
    const broken = fileHarness();
    broken.candidate.employeeNo = bad;
    await assert.rejects(broken.service.loadSnapshot("2030-1"), /employeeNo/);
  }
});
test("T3: 후보 JSON의 learningLoungeUrl은 변환기가 빈 문자열로 내보내도, 없어도 읽히고 앱은 쓰지 않는다", async () => {
  const current = fileHarness();
  assert.equal("learningLoungeUrl" in current.candidate, false);
  assert.equal((await current.service.loadSnapshot("2030-1")).candidates[0].id, current.candidate.id);

  const legacy = fileHarness();
  legacy.candidate.learningLoungeUrl = "";
  assert.equal((await legacy.service.loadSnapshot("2030-1")).candidates[0].id, legacy.candidate.id);
});
test("③: 스킬의 breakdown(문항 유형별 내역)은 없어도 읽히고(옛 결과), 있으면 음수 · 숫자 아님 · 빠진 칸을 받지 않는다", async () => {
  const none = fileHarness();
  assert.equal("breakdown" in none.candidate.skills[0], false);
  assert.equal((await none.service.loadSnapshot("2030-1")).candidates[0].skills[0].breakdown, undefined);

  const typed = fileHarness();
  typed.candidate.skills[0].breakdown = { objCorrect: 4, objTotal: 5, essayEarned: 17, essayMax: 20 };
  const loaded = (await typed.service.loadSnapshot("2030-1")).candidates[0].skills[0].breakdown;
  assert.deepEqual({ ...loaded }, { objCorrect: 4, objTotal: 5, essayEarned: 17, essayMax: 20 });

  for (const bad of [null, "4/5", [], { objCorrect: 4, objTotal: 5, essayEarned: 17 }, { objCorrect: "4", objTotal: 5, essayEarned: 17, essayMax: 20 },
    { objCorrect: -1, objTotal: 5, essayEarned: 17, essayMax: 20 }, { objCorrect: 4, objTotal: 5, essayEarned: 17, essayMax: Number.POSITIVE_INFINITY }]) {
    const broken = fileHarness();
    broken.candidate.skills[0].breakdown = bad;
    await assert.rejects(broken.service.loadSnapshot("2030-1"), /breakdown|objCorrect|essayMax|essayEarned/, JSON.stringify(bad));
  }
});

// 처리 중인 회차(부모 Running · PendingRunId = 부모) 하나를 둔 시험대
function runningHarness() {
  const h = harness();
  h.tables.CONTOSO_Batches[0].PendingRunId = "request-1";
  h.tables.CONTOSO_Batches[0].Status = "Processing";
  h.tables.CONTOSO_Runs.push({ Id: 1, Title: "request-1", BatchKey: "2030-1", Status: "Running", Step: 2, SourceManifest: "[]",
    WorkflowRunId: "native-exec", "odata.etag": '"1"' });
  return { ...h, run: h.tables.CONTOSO_Runs[0], batch: h.tables.CONTOSO_Batches[0] };
}
const CHUNK_WAIT_ERROR = "[CHUNK_RETRIES_EXHAUSTED] 구간 3, 7을 끝내지 못해 기다리고 있습니다. 끝난 구간은 안전합니다. 해당 구간 행의 Status를 Queued로 바꾸면 그 구간만 다시 처리합니다";
test("B′: 구간 재시도 소진 상태(부모 Running + RunError [CHUNK_RETRIES_EXHAUSTED])여도 새 업로드는 그대로 막히고 아무것도 쓰지 않는다", async () => {
  const h = runningHarness();
  h.run.RunError = CHUNK_WAIT_ERROR;
  await assert.rejects(h.service.uploadRun("2030-1", [file()], () => {}), /이 회차의 진행 중인 실행이 있습니다/);
  assert.deepEqual(h.calls.filter(c => c.operationName !== "HttpRequest" || c.parameters.parameters.method !== "GET"), [], "쓰기 호출이 없어야 한다");
  assert.equal(h.tables.CONTOSO_Runs.length, 1);
  assert.equal(h.run.Status, "Running");
  assert.equal(h.run.RunError, CHUNK_WAIT_ERROR);
  assert.equal(h.batch.PendingRunId, "request-1");
  assert.equal(h.batch.Status, "Processing");
});
test("옛 흐름 실행 중단(처리 취소) 경로가 없다 — 앱은 Power Automate 관리 연결 없이 SharePoint · Agents 연결만으로 돈다", () => {
  const h = harness();
  assert.equal("cancelRun" in h.service, false);
  assert.equal("isProcessingCancellationEnabled" in h.service, false);
  const env = h.load("src/data/environment.ts");
  assert.equal("POWER_AUTOMATE_ENVIRONMENT_ID" in env, false);
  assert.equal("PROCESSING_FLOW_ID" in env, false);
});

test("시작 흐름이 만든 실행(SourceManifest에 SHA256 없음)도 읽히고, 실패 상태와 RunError가 그대로 보인다 — 「sha256: 문자열 누락」으로 전체 조회가 막히지 않는다", async () => {
  const h = harness();
  const runId = "22222222-2222-4222-8222-222222222222";
  const folder = `${ROOT}/2030-1/${runId}`;
  const manifest = [
    { fileName: "contoso-rules.json", serverRelativePath: `${folder}/contoso-rules.json.bin`, size: 570, id: "1", modified: "2026-11-04T04:30:00Z" },
    { fileName: "응시자.xlsx", serverRelativePath: `${ROOT}/원천/2030-1/응시자.xlsx`, size: 1000, id: "2", modified: "2026-11-04T04:30:00Z" }];
  Object.assign(h.tables.CONTOSO_Batches[0], { Status: "Failed", PendingRunId: runId, ActiveRunId: "" });
  h.tables.CONTOSO_Runs.push({ Id: 1, Title: runId, BatchKey: "2030-1", Status: "Failed", Step: 1, RunMode: "Parent",
    RunError: "[SOURCE_READ_FAILED] 원본을 읽지 못했습니다", SourceManifest: JSON.stringify(manifest), "odata.etag": '"1"' });
  const snapshot = await h.service.loadSnapshot("2030-1");
  assert.equal(snapshot.run.status, "Failed");
  assert.match(snapshot.run.error, /SOURCE_READ_FAILED/);
  assert.equal(snapshot.run.manifest.map(f => f.sha256).join("|"), "|");
  assert.equal(snapshot.sources.map(s => s.joinKey).join("|"), "지문 없음(자동 접수)|지문 없음(자동 접수)");
  assert.equal(h.calls.filter(c => c.operationName !== "HttpRequest" || c.parameters.parameters.method !== "GET").length, 0, "읽기만 한다");
});
test("SourceManifest의 sha256이 있는데 문자열이 아니거나 fileName이 없으면 여전히 거부한다", async () => {
  for (const entry of [{ fileName: "a.xlsx", sha256: 5, size: 1, id: "1" }, { sha256: "", size: 1, id: "1" }, { fileName: "a.xlsx", sha256: "" , size: "1", id: "1" }]) {
    const h = harness();
    Object.assign(h.tables.CONTOSO_Batches[0], { Status: "Failed", PendingRunId: "bad-run", ActiveRunId: "" });
    h.tables.CONTOSO_Runs.push({ Id: 1, Title: "bad-run", BatchKey: "2030-1", Status: "Failed", Step: 1,
      SourceManifest: JSON.stringify([{ serverRelativePath: `${ROOT}/2030-1/bad-run/a.xlsx`, ...entry }]), "odata.etag": '"1"' });
    await assert.rejects(h.service.loadSnapshot("2030-1"), /문자열 누락|숫자 누락/);
  }
});

test("binary file results retain validated human overrides and current-run completion safeguards", async () => {
  const h = fileHarness(value => new TextEncoder().encode(JSON.stringify(value)));
  const person = (await h.service.loadSnapshot("2030-1")).candidates[0];
  person.aiSummaryComment = "검수자가 실제 근거를 확인한 진단입니다.";
  await h.service.saveReview("2030-1", h.runId, person, true);
  assert.equal(h.tables.CONTOSO_Diagnostics.length, 1);
  assert.equal(h.tables.CONTOSO_Diagnostics[0].EvidenceJSON, undefined);
  assert.equal(h.tables.CONTOSO_Diagnostics[0].ReviewedBy, "actual-tenant-id:actual-user-id");
  const reloaded = await h.service.loadSnapshot("2030-1");
  assert.equal(reloaded.candidates[0].aiSummaryComment, person.aiSummaryComment);
  assert.equal(reloaded.candidates[0].aiStatus, "검수완료");
  assert.equal(reloaded.candidates[0].finalScore, h.candidate.finalScore);
  await h.service.finalizeReview("2030-1", h.runId);
  assert.equal(h.tables.CONTOSO_Runs[0].Status, "Completed");
  h.tables.CONTOSO_Batches[0].PendingRunId = "newer-request";
  await assert.rejects(h.service.saveReview("2030-1", h.runId, person, false), /새 실행/);
});

test("검수 확정은 실행(Run)을 먼저, 회차(Batch)를 나중에 확정한다 (중간에 멈추면 회차가 「검수 중」으로 남아 발송이 막힌다)", async () => {
  const h = fileHarness(value => new TextEncoder().encode(JSON.stringify(value)));
  const person = (await h.service.loadSnapshot("2030-1")).candidates[0];
  await h.service.saveReview("2030-1", h.runId, person, true);
  const from = h.calls.length;
  await h.service.finalizeReview("2030-1", h.runId);
  const merged = h.calls.slice(from).filter(c => c.operationName === "HttpRequest" && c.parameters.parameters.headers?.["X-HTTP-Method"] === "MERGE")
    .map(c => /getbytitle\('([^']+)'\)/.exec(c.parameters.parameters.uri)[1]);
  assert.deepEqual(merged, ["CONTOSO_Runs", "CONTOSO_Batches"]);
  assert.equal(h.tables.CONTOSO_Runs[0].Status, "Completed");
  assert.equal(h.tables.CONTOSO_Batches[0].Status, "Confirmed");
});

test("검수 확정 중 회차 확정이 실패하면 회차는 확정되지 않은 채로 남는다", async () => {
  const h = fileHarness(value => new TextEncoder().encode(JSON.stringify(value)), { intercept(name, p) {
    if (name === "HttpRequest" && p.parameters.headers?.["X-HTTP-Method"] === "MERGE" && p.parameters.uri.includes("CONTOSO_Batches"))
      return { success: false, error: new Error("SharePoint HTTP 500") };
    return undefined;
  } });
  const person = (await h.service.loadSnapshot("2030-1")).candidates[0];
  await h.service.saveReview("2030-1", h.runId, person, true);
  await assert.rejects(h.service.finalizeReview("2030-1", h.runId));
  assert.notEqual(h.tables.CONTOSO_Batches[0].Status, "Confirmed");
});

test("U7: 현재 실행의 결과 파일은 수정 시각·크기가 같으면 다시 내려받지 않고, 바뀐 파일만 다시 읽으며, 목록을 못 읽으면 기억하지 않는다", async () => {
  const RUN_FOLDER = "/2030-1/11111111-1111-4111-8111-111111111111'";
  const state = { listing: "ok", normalized: ["2030-01-01T00:00:00Z", 1000], diagnostics: ["2030-01-01T00:00:00Z", 500] };
  const h = fileHarness(value => new TextEncoder().encode(JSON.stringify(value)), { intercept(name, p) {
    if (name !== "HttpRequest" || !p.parameters.uri.includes("GetFolderByServerRelativePath") ||
      !decodeURIComponent(p.parameters.uri).includes(RUN_FOLDER)) return undefined;
    if (state.listing === "fail") return { success: true, data: { statusCode: 404, body: "does not exist" } };
    const row = (fileName, [modified, size]) => ({ Name: fileName, ServerRelativeUrl: `${ROOT}/2030-1/x/${fileName}`, TimeLastModified: modified, Length: size });
    return { success: true, data: { statusCode: 200, body: { value: [row("normalized.json", state.normalized), row("diagnostics.json", state.diagnostics)] } } };
  } });
  const downloads = () => h.calls.filter(c => c.operationName === "HttpRequest" && /GetFileByServerRelativePath/.test(c.parameters.parameters.uri) &&
    /(normalized|diagnostics)\.json/.test(c.parameters.parameters.uri)).length;
  const first = await h.service.loadSnapshot("2030-1");
  assert.equal(downloads(), 2);
  // 처음엔 목록과 내용을 함께 받아 앞뒤를 모르므로, 다음 읽기에서 목록을 먼저 받고 한 번 더 받아 확인한다
  const confirm = await h.service.loadSnapshot("2030-1");
  assert.equal(downloads(), 4, "확인 전 기억은 쓰지 않습니다");
  assert.deepEqual(confirm.candidates, first.candidates);
  const second = await h.service.loadSnapshot("2030-1");
  assert.equal(downloads(), 4, "변경이 없으면 큰 파일을 다시 내려받지 않습니다");
  assert.deepEqual(second.candidates, first.candidates);
  state.normalized = ["2030-01-01T00:00:05Z", 1000];
  await h.service.loadSnapshot("2030-1");
  assert.equal(downloads(), 5, "수정 시각이 바뀐 파일만 다시 읽습니다");
  state.diagnostics = ["2030-01-01T00:00:00Z", 501];
  await h.service.loadSnapshot("2030-1");
  assert.equal(downloads(), 6, "크기가 바뀐 파일만 다시 읽습니다");
  await h.service.loadSnapshot("2030-1");
  assert.equal(downloads(), 6);
  state.listing = "fail";
  const unlisted = await h.service.loadSnapshot("2030-1");
  assert.equal(downloads(), 8, "목록을 못 읽으면 기억 없이 읽습니다");
  assert.deepEqual(unlisted.candidates, first.candidates);
  await h.service.loadSnapshot("2030-1");
  assert.equal(downloads(), 10);
});

test("creates list items through REST JSON so SharePoint choice Status is not silently omitted", async () => {
  const h = harness();
  h.tables.CONTOSO_Batches.length = 0;
  const batch = await h.service.createBatch(2030, 1, "2030-05-15");
  assert.equal(batch.id, "2030-1");
  assert.equal(batch.status, "Empty");
  assert.equal(h.tables.CONTOSO_Batches[0].CriteriaVersion, "DEMO-NOT-CUSTOMER-APPROVED-v1");
  assert.equal(h.calls.some(c => c.operationName === "PostItem"), false);
  const creation = h.calls.find(c => c.operationName === "HttpRequest" && c.parameters.parameters.method === "POST");
  assert.equal(JSON.parse(creation.parameters.parameters.body).Status, "Empty");
});
test("rejects an exam date in another year before any call, so the 2030 default date cannot become a 2027 round's exam date", async () => {
  const h = harness();
  h.tables.CONTOSO_Batches.length = 0;
  await assert.rejects(h.service.createBatch(2027, 2, "2030-10-11"), /시험일의 연도\(2030\)가 시행 연도\(2027\)와 다릅니다/);
  assert.equal(h.calls.length, 0);
  assert.equal(h.tables.CONTOSO_Batches.length, 0);
  const batch = await h.service.createBatch(2027, 2, "2027-10-11");
  assert.equal(batch.id, "2027-2");
  assert.equal(batch.examDate, "2027-10-11");
  assert.equal(h.tables.CONTOSO_Batches[0].ExamDate.slice(0, 10), "2027-10-11");
});
test("createBatch with a field makes a 「연도-차수-분야」 key and keeps Year and Round in their own columns", async () => {
  const h = harness();
  h.tables.CONTOSO_Batches.length = 0;
  const web = await h.service.createBatch(2027, 1, "2027-10-12", { std: "SW(WEB)", online: false });
  const pm = await h.service.createBatch(2027, 1, "2027-10-12", { std: "PM", online: true });
  assert.deepEqual([web.id, web.year, web.round], ["2027-1-SW_WEB", 2027, 1]);
  assert.deepEqual([pm.id, pm.year, pm.round], ["2027-1-PM_ON", 2027, 1]);
  assert.deepEqual(h.tables.CONTOSO_Batches.map(row => [row.Title, row.Year, row.Round, row.Status]), [["2027-1-SW_WEB", 2027, 1, "Empty"], ["2027-1-PM_ON", 2027, 1, "Empty"]]);
  await assert.rejects(h.service.createBatch(2027, 1, "2027-10-12", { std: "PM", online: true }), /이미 존재하는 회차/);
  assert.equal(h.tables.CONTOSO_Batches.length, 2);
});
test("createBatch refuses to mix an old 「연도-차수」 round and field rounds of the same year and round (notice-code prefixes would overlap)", async () => {
  const h = harness();
  h.tables.CONTOSO_Batches.length = 0;
  await h.service.createBatch(2027, 2, "2027-10-12", { std: "PM", online: false });
  await assert.rejects(h.service.createBatch(2027, 2, "2027-10-12"), /섞어 만들 수 없습니다/);
  assert.deepEqual(h.tables.CONTOSO_Batches.map(row => row.Title), ["2027-2-PM"]);
});
test("createBatch ignores an unused empty 「연도-차수」 round (Empty, no run, no result) when a field round of the same year and round is created", async () => {
  const h = harness();
  h.tables.CONTOSO_Batches.length = 0;
  await h.service.createBatch(2027, 1, "2027-10-12");
  await h.service.createBatch(2027, 1, "2027-10-12", { std: "PM", online: false });
  assert.deepEqual(h.tables.CONTOSO_Batches.map(row => row.Title), ["2027-1", "2027-1-PM"]);
});
test("createBatch still refuses a field round when the old 「연도-차수」 round has a run row, a non-Empty status or a run id", async () => {
  const h = harness();
  h.tables.CONTOSO_Batches.length = 0;
  for (const year of [2027, 2028, 2029, 2030]) await h.service.createBatch(year, 1, `${year}-10-12`);
  h.tables.CONTOSO_Runs.push({ Id: 1, Title: "old-run", BatchKey: "2027-1", Status: "Cancelled", Step: 0, SourceManifest: "[]", "odata.etag": '"1"' });
  h.tables.CONTOSO_Batches.find(row => row.Title === "2028-1").Status = "AwaitingReview";
  h.tables.CONTOSO_Batches.find(row => row.Title === "2029-1").ActiveRunId = "run-3";
  h.tables.CONTOSO_Batches.find(row => row.Title === "2030-1").PendingRunId = "run-4";
  for (const year of [2027, 2028, 2029, 2030]) {
    await assert.rejects(h.service.createBatch(year, 1, `${year}-10-12`, { std: "PM", online: false }), /섞어 만들 수 없습니다/, `${year}-1`);
  }
  assert.equal(h.tables.CONTOSO_Batches.length, 4);
});
test("createBatch still refuses an old 「연도-차수」 round while an empty field round of the same year and round exists", async () => {
  const h = harness();
  h.tables.CONTOSO_Batches.length = 0;
  await h.service.createBatch(2027, 2, "2027-10-12", { std: "PM", online: false });
  await assert.rejects(h.service.createBatch(2027, 2, "2027-10-12"), /섞어 만들 수 없습니다.*2027-2-PM/);
});
// 처리 시작 직후처럼 읽는 도중 회차의 PendingRunId가 바뀌는 상황: 첫 읽기의 마지막 회차 행 조회 직전에 실행을 잡는다
function swapDuringRead(times) {
  const state = { swaps: 0 };
  const intercept = async (operationName, p, { tables, bump }) => {
    if (operationName !== "HttpRequest" || p.parameters.method !== "GET" || !p.parameters.uri.includes("getbytitle('CONTOSO_Batches')")) return undefined;
    state.batchReads = (state.batchReads ?? 0) + 1;
    if (state.batchReads % 2 === 0 && state.swaps < times) {
      state.swaps += 1;
      const runId = `claimed-${state.swaps}`;
      tables.CONTOSO_Runs.push({ Id: tables.CONTOSO_Runs.length + 1, Title: runId, BatchKey: "2030-1", Status: "Running", Step: 1, SourceManifest: "[]", "odata.etag": '"1"' });
      tables.CONTOSO_Batches[0].PendingRunId = runId; bump(tables.CONTOSO_Batches[0]);
    }
    return undefined;
  };
  return { state, intercept };
}
test("loadSnapshot은 읽는 도중 처리 시작이 PendingRunId를 바꿔도 오류 없이 다시 읽어 새 실행을 돌려준다", async () => {
  const { state, intercept } = swapDuringRead(1);
  const h = harness({ intercept });
  const snapshot = await h.service.loadSnapshot("2030-1");
  assert.equal(state.swaps, 1);
  assert.equal(snapshot.run.runId, "claimed-1");
  assert.equal(snapshot.batch.pendingRunId, "claimed-1");
});
test("loadSnapshot은 계속 바뀌어 다시 읽기를 다 쓰면 SnapshotMovedError(같은 문구)를 던져 화면이 조용히 다시 읽게 한다", async () => {
  const { intercept } = swapDuringRead(99);
  const h = harness({ intercept });
  await assert.rejects(h.service.loadSnapshot("2030-1"), error => {
    assert.equal(error.name, "SnapshotMovedError");
    assert.match(error.message, /처리 중 회차 실행이 변경되었습니다/);
    return true;
  });
});
test("examDateYearProblem flags only a complete, valid date whose year differs (the year edge falls on the stored UTC date)", () => {
  const { examDateYearProblem } = harness().service;
  assert.equal(examDateYearProblem(2027, "2027-10-11"), "");
  assert.equal(examDateYearProblem(2027, "2027.10.11"), "");
  assert.equal(examDateYearProblem(2027, "2027-12-31"), "");
  assert.equal(examDateYearProblem(2027, "2027-01-01"), "");
  assert.equal(examDateYearProblem(2027, "2030-05-15"), "시험일의 연도(2030)가 시행 연도(2027)와 다릅니다.");
  assert.equal(examDateYearProblem(2027, "2028-01-01"), "시험일의 연도(2028)가 시행 연도(2027)와 다릅니다.");
  assert.equal(examDateYearProblem(2030, "2030-05-15"), "");
  for (const unfinished of ["", "2027-10", "날짜"]) assert.equal(examDateYearProblem(2027, unfinished), "", unfinished);
  for (const typing of [2, 20, 202, 20270, Number.NaN]) assert.equal(examDateYearProblem(typing, "2030-05-15"), "", String(typing));
});
test("「+ 회차 개설」 창과 handleCreateBatch는 화면에서 없앴다(회차는 올린 파일에서 정해진다). 시험일 연도 검사 함수는 createBatch 안에서 그대로 쓴다", () => {
  const app = appSource();
  assert.doesNotMatch(app, /handleCreateBatch|\+ 회차 개설|실제 회차 생성|examYearProblem/);
  assert.match(readFileSync(resolve(root, "src/data/sharepoint.ts"), "utf8"), /const mismatch = examDateYearProblem\(year, examDate\);/);
});
test("identifies the malformed persisted round instead of treating a missing Status as empty data", async () => {
  const h = harness();
  h.tables.CONTOSO_Batches[0].Status = null;
  await assert.rejects(h.service.loadBatches(), /회차 2030-1 Status: 문자열 누락/);
  assert.ok(h.calls.every(c => c.parameters.parameters.method === "GET"));
});
test("loadActiveRuns reads only Runs with an in-progress or review status, by one read-only filter, grouped by round key", async () => {
  const filters = [];
  const h = harness({ intercept(name, p, { tables }) {
    if (name !== "HttpRequest" || !p.parameters.uri.includes("getbytitle('CONTOSO_Runs')")) return undefined;
    const filter = new URL(p.parameters.uri, `${SITE}/`).searchParams.get("$filter");
    filters.push(filter);
    const wanted = [...filter.matchAll(/Status eq '([^']+)'/g)].map(match => match[1]);
    return { success: true, data: { statusCode: 200, body: { value: clone(tables.CONTOSO_Runs.filter(row => wanted.includes(row.Status))) } } };
  } });
  const rows = [["2093-1-PM", "Running"], ["2093-1-PM", "AwaitingReview"], ["2093-1-SW", "AwaitingReview"], ["2093-1-AI", "Queued"],
    ["2093-1-QA", "Completed"], ["2093-1-UX", "Failed"], ["2093-1-DA", "Cancelled"]];
  rows.forEach(([BatchKey, Status], index) => h.tables.CONTOSO_Runs.push({ Id: index + 1, Title: `run-${index}`, BatchKey, Status, "odata.etag": '"1"' }));
  const active = await h.service.loadActiveRuns();
  assert.deepEqual([...active].map(([key, state]) => [key, state]).sort(), [["2093-1-AI", "processing"], ["2093-1-PM", "processing"], ["2093-1-SW", "review"]]);
  assert.deepEqual(filters, ["Status eq 'Uploaded' or Status eq 'Queued' or Status eq 'Running' or Status eq 'CancelRequested' or Status eq 'AwaitingReview'"]);
  assert.ok(h.calls.length > 0 && h.calls.every(c => c.parameters.parameters.method === "GET"), "읽기만 한다");
  h.tables.CONTOSO_Runs.length = 0;
  assert.equal((await h.service.loadActiveRuns()).size, 0);
});
test("loadActiveRuns rejects a malformed run row instead of hiding an active run", async () => {
  const h = harness({ intercept(name, p, { tables }) {
    if (name !== "HttpRequest" || !p.parameters.uri.includes("getbytitle('CONTOSO_Runs')")) return undefined;
    return { success: true, data: { statusCode: 200, body: { value: clone(tables.CONTOSO_Runs) } } };
  } });
  h.tables.CONTOSO_Runs.push({ Id: 1, Title: "run", BatchKey: null, Status: "Running", "odata.etag": '"1"' });
  await assert.rejects(h.service.loadActiveRuns(), /실행의 회차 키/);
});
test("rejects files >= 10,000,000 bytes before any network/run creation", async () => {
  const h = harness();
  await assert.rejects(h.service.uploadRun("2030-1", [{ name: "large.xlsx", size: 10_000_000 }], () => {}), /10,000,000/);
  assert.equal(h.calls.length, 0);
  await assert.rejects(h.service.uploadRun("2030-1", [file("input.zip")], () => {}), /압축 해제/);
  assert.equal(h.calls.length, 0);
});
test("uses the same CreateFile descriptor with typed original bytes; queues only complete persisted manifest", async () => {
  const h = harness();
  const files = [file("원본.xlsx"), file("문항.docx", [0x50, 0x4b, 0xfe, 0x00])];
  const runId = await h.service.uploadRun("2030-1", files, () => {});
  assert.equal(h.tables.CONTOSO_Runs.length, 1);
  const run = h.tables.CONTOSO_Runs[0];
  assert.equal(run.Title, runId); assert.equal(run.Status, "Queued"); assert.equal(run.Step, 0);
  const manifest = JSON.parse(run.SourceManifest);
  assert.equal(manifest.length, 2);
  assert.deepEqual(Object.keys(manifest[0]).sort(), ["fileName", "id", "serverRelativePath", "sha256", "size"].sort());
  assert.equal(manifest[0].fileName, "원본.xlsx");
  assert.equal(manifest[0].serverRelativePath, `${ROOT}/2030-1/${runId}/원본.xlsx.bin`);
  const uploadsByName = h.calls.filter(c => c.operationName === "CreateFile");
  assert.deepEqual(uploadsByName.map(c => c.parameters.name), ["원본.xlsx.bin", "문항.docx.bin", "_contoso_sources_0001.zip.part.bin"]);
  const bundled = fflate.unzipSync(uploadsByName[2].parameters.body);
  for (const source of files) assert.deepEqual(Buffer.from(bundled[source.name]), Buffer.from(await source.arrayBuffer()));
  assert.equal(manifest[0].sha256, createHash("sha256").update(Buffer.from(await files[0].arrayBuffer())).digest("hex"));
  assert.ok(manifest[0].id.startsWith("%2FCONTOSO"), "connector id is preserved, not called driveItemId");
  const queueIndex = h.calls.findIndex(c => c.operationName === "HttpRequest" && c.parameters.parameters.body?.includes('"Status":"Queued"'));
  const uploads = h.calls.map((c, i) => c.operationName === "CreateFile" ? i : -1).filter(i => i >= 0);
  assert.ok(uploads.every(i => i < queueIndex));
  assert.equal(h.tables.CONTOSO_Batches[0].PendingRunId, runId);
  assert.equal(h.tables.CONTOSO_Batches[0].ActiveRunId, "");
});
test("partial upload fails persisted run and never queues or replaces prior active", async () => {
  let count = 0;
  const h = harness({ intercept(name) {
    if (name === "CreateFile" && ++count === 2) return { success: false, error: new Error("upload unavailable") };
  } });
  h.tables.CONTOSO_Batches[0].ActiveRunId = "previous-success";
  await assert.rejects(h.service.uploadRun("2030-1", [file("one.xlsx"), file("two.docx")], () => {}), /업로드 실패/);
  assert.equal(h.tables.CONTOSO_Runs[0].Status, "Failed");
  assert.ok(h.tables.CONTOSO_Runs[0].RunError);
  assert.equal(JSON.parse(h.tables.CONTOSO_Runs[0].SourceManifest).length, 1);
  assert.equal(h.tables.CONTOSO_Batches[0].ActiveRunId, "previous-success");
  assert.equal(h.calls.some(c => c.parameters.parameters?.body?.includes('"Status":"Queued"')), false);
});
test("transport upload failure never queues incomplete files or replaces prior active", async () => {
  const h = harness({ intercept(name, p) {
    if (name === "CreateFile" && p.name.startsWith("_contoso_sources_")) {
      return { success: false, error: new Error("transport upload unavailable") };
    }
  } });
  h.tables.CONTOSO_Batches[0].ActiveRunId = "previous-success";
  await assert.rejects(h.service.uploadRun("2030-1", [file()], () => {}), /전송 묶음 업로드 실패/);
  assert.equal(h.tables.CONTOSO_Runs[0].Status, "Failed");
  assert.equal(h.tables.CONTOSO_Batches[0].ActiveRunId, "previous-success");
  assert.equal(h.calls.some(c => c.parameters.parameters?.body?.includes('"Status":"Queued"')), false);
});
test("source transport uses balanced bounded parts without altering any original", () => {
  const h = harness();
  const { sourceBundleParts, MAX_BUNDLE_PART_BYTES } = h.load("src/data/sourceBundle.ts");
  const original = new Uint8Array(MAX_BUNDLE_PART_BYTES + 137);
  original.fill(0xfe);
  const parts = sourceBundleParts([{ name: "source.xlsx", bytes: original }]);
  assert.equal(parts.length, 2);
  assert.ok(parts.every(p => p.bytes.length <= MAX_BUNDLE_PART_BYTES && p.bytes.length > 1_000_000));
  assert.ok(Math.abs(parts[0].bytes.length - parts[1].bytes.length) <= 1);
  const combined = Buffer.concat(parts.map(p => Buffer.from(p.bytes)));
  assert.deepEqual(Buffer.from(fflate.unzipSync(combined)["source.xlsx"]), Buffer.from(original));
  assert.equal(original[0], 0xfe);
});
test("raw bundle pads a small archive past the inline-response size and splits a large one into bounded parts", () => {
  const h = harness();
  const { rawBundleParts, MAX_BUNDLE_PART_BYTES, RAW_BUNDLE_MIN_BYTES, RAW_BUNDLE_PADDING_NAME } = h.load("src/data/sourceBundle.ts");
  const small = [{ name: "인사.xlsx", bytes: new Uint8Array(1000).fill(3) }, { name: "문항.docx", bytes: new Uint8Array(50).fill(4) }];
  const parts = rawBundleParts(small);
  assert.equal(parts.length, 1);
  assert.ok(parts[0].bytes.length >= RAW_BUNDLE_MIN_BYTES, "a small bundle is padded so the tool saves its response as a file");
  const unzipped = fflate.unzipSync(parts[0].bytes);
  assert.deepEqual(Object.keys(unzipped).sort(), [RAW_BUNDLE_PADDING_NAME, "문항.docx", "인사.xlsx"].sort());
  for (const file of small) assert.deepEqual(Buffer.from(unzipped[file.name]), Buffer.from(file.bytes));
  assert.ok(unzipped[RAW_BUNDLE_PADDING_NAME].every(byte => byte === 0));
  const big = [{ name: "해설.docx", bytes: Uint8Array.from({ length: 2_400_000 }, (_, i) => i % 251) }, { name: "결과.xlsx", bytes: new Uint8Array(400_000).fill(9) }];
  const bigParts = rawBundleParts(big);
  assert.equal(bigParts.length, 2);
  assert.ok(bigParts.every(p => p.bytes.length <= MAX_BUNDLE_PART_BYTES && p.bytes.length > RAW_BUNDLE_MIN_BYTES));
  const joined = fflate.unzipSync(Buffer.concat(bigParts.map(p => Buffer.from(p.bytes))));
  assert.equal(RAW_BUNDLE_PADDING_NAME in joined, false, "a bundle that is already large is not padded");
  for (const file of big) assert.deepEqual(Buffer.from(joined[file.name]), Buffer.from(file.bytes));
  const pm = rawBundleParts([{ name: "PM.xlsx", bytes: new Uint8Array(420_000).fill(1) }]);
  assert.equal(RAW_BUNDLE_PADDING_NAME in fflate.unzipSync(pm[0].bytes), false);
});
test("raw run uploads the rules file and one transport bundle before queueing; the originals stay where they are", async () => {
  let rulesText = "";
  const h = harness({ intercept(name, p, context) {
    if (name !== "HttpRequest") return;
    const uri = p.parameters.uri;
    if (uri.includes("GetFolderByServerRelativePath") && uri.includes("_rules")) return { success: true, data: { statusCode: 200, body: { value: [{ Name: "rules-v1.json" }] } } };
    if (uri.includes("GetFileByServerRelativePath")) return { success: true, data: JSON.parse(rulesText) };
  } });
  const { DEFAULT_RULES } = h.load("src/data/rules.ts");
  rulesText = JSON.stringify({ ...DEFAULT_RULES, rulesVersion: 1, savedBy: "t", savedAt: "2030-01-01T00:00:00Z", note: "" });
  const sources = [
    { name: "인사.xlsx", path: `${ROOT}/원천/2030-1/인사.xlsx`, bytes: new Uint8Array([1, 2, 3, 4]) },
    { name: "해설.docx", path: `${ROOT}/원천/2030-1/PM/해설.docx`, bytes: new Uint8Array([9, 8, 7]) },
  ].map(source => ({ ...source, size: source.bytes.length, sha256: createHash("sha256").update(source.bytes).digest("hex") }));
  const runId = await h.service.queueRawRun("2030-1", sources, () => {});
  const uploads = h.calls.filter(c => c.operationName === "CreateFile");
  assert.deepEqual(uploads.map(c => c.parameters.name), ["contoso-rules.json.bin", "_contoso_sources_0001.zip.part.bin"]);
  assert.ok(uploads[1].parameters.folderPath.endsWith(`/${runId}/_transport`));
  assert.ok(uploads[1].parameters.body.length >= 400_000);
  const bundled = fflate.unzipSync(uploads[1].parameters.body);
  assert.deepEqual(Buffer.from(bundled["contoso-rules.json"]), Buffer.from(uploads[0].parameters.body));
  for (const source of sources) assert.deepEqual(Buffer.from(bundled[source.name]), Buffer.from(source.bytes));
  const run = h.tables.CONTOSO_Runs[0];
  assert.equal(run.Status, "Queued");
  const manifest = JSON.parse(run.SourceManifest);
  assert.deepEqual(manifest.map(item => item.fileName), ["contoso-rules.json", "인사.xlsx", "해설.docx"]);
  assert.equal(manifest[1].serverRelativePath, sources[0].path, "originals are referenced in place, not copied");
  const queueIndex = h.calls.findIndex(c => c.operationName === "HttpRequest" && c.parameters.parameters.body?.includes('"Status":"Queued"'));
  assert.ok(h.calls.map((c, i) => c.operationName === "CreateFile" ? i : -1).filter(i => i >= 0).every(i => i < queueIndex));
});
test("raw run whose transport upload fails is never queued", async () => {
  const h = harness({ intercept(name, p) {
    if (name === "HttpRequest" && p.parameters.uri.includes("GetFolderByServerRelativePath") && p.parameters.uri.includes("_rules")) return { success: true, data: { statusCode: 200, body: { value: [{ Name: "rules-v1.json" }] } } };
    if (name === "HttpRequest" && p.parameters.uri.includes("GetFileByServerRelativePath")) return { success: true, data: rulesJson };
    if (name === "CreateFile" && p.name.startsWith("_contoso_sources_")) return { success: false, error: new Error("transport upload unavailable") };
  } });
  const { DEFAULT_RULES } = h.load("src/data/rules.ts");
  var rulesJson = { ...DEFAULT_RULES, rulesVersion: 1, savedBy: "t", savedAt: "2030-01-01T00:00:00Z", note: "" };
  const bytes = new Uint8Array([1, 2]);
  const sources = [{ name: "인사.xlsx", path: `${ROOT}/원천/2030-1/인사.xlsx`, bytes, size: 2, sha256: createHash("sha256").update(bytes).digest("hex") }];
  await assert.rejects(h.service.queueRawRun("2030-1", sources, () => {}), /전송 묶음 업로드 실패/);
  assert.equal(h.tables.CONTOSO_Runs[0].Status, "Failed");
  assert.equal(h.calls.some(c => c.parameters.parameters?.body?.includes('"Status":"Queued"')), false);
});
test("a changed batch ETag prevents queueing and preserves newer pointer", async () => {
  const h = harness({ intercept(name, p, state) {
    if (name === "CreateFile") { state.tables.CONTOSO_Batches[0].PendingRunId = "newer"; state.bump(state.tables.CONTOSO_Batches[0]); }
  } });
  await assert.rejects(h.service.uploadRun("2030-1", [file()], () => {}), /412/);
  assert.equal(h.tables.CONTOSO_Runs[0].Status, "Failed");
  assert.equal(h.tables.CONTOSO_Batches[0].PendingRunId, "newer");
});
test("an ambiguous queue response never overwrites a native Workflow claim with Failed", async () => {
  const h = harness({ intercept(name, p, state) {
    if (name !== "HttpRequest" || !p.parameters.body?.includes('"Status":"Queued"')) return;
    state.tables.CONTOSO_Runs[0].Status = "Running";
    state.bump(state.tables.CONTOSO_Runs[0]);
    return { success: false, error: new Error("queue response connection lost") };
  } });
  await assert.rejects(h.service.uploadRun("2030-1", [file()], () => {}), /실제 저장 상태 Running/);
  assert.equal(h.tables.CONTOSO_Runs[0].Status, "Running");
  assert.equal(h.tables.CONTOSO_Batches[0].Status, "Processing");
});
test("consumes all REST pages including dynamicProperties and rejects off-site next links", async () => {
  let pages = 0;
  const h = harness({ intercept(name, p) {
    if (name !== "HttpRequest") return;
    pages++;
    return { success: true, data: { body: JSON.stringify({ value: [{ Id: pages, dynamicProperties: { Title: `batch-${pages}` } }],
      ...(pages < 3 ? { "@odata.nextLink": `${SITE}/_api/web/lists/getbytitle('CONTOSO_Batches')/items?$skiptoken=${pages}` } : {}) }) } };
  } });
  const rows = await h.service.readRows("CONTOSO_Batches");
  assert.equal(rows.length, 3); assert.equal(rows[2].Title, "batch-3"); assert.equal(pages, 3);
  const malicious = harness({ intercept: () => ({ success: true, data: { value: [], "@odata.nextLink": "https://attacker.example/_api/items" } }) });
  await assert.rejects(malicious.service.readRows("CONTOSO_Batches"), /範囲|범위/);
  assert.equal(malicious.calls.length, 1);
  assert.throws(() => h.service.scopedUri(`${new URL(SITE).origin}/sites/Other/_api/items`), /범위/);
});
test("unsupported response shapes and connector errors are never empty-success data", async () => {
  const h = harness({ intercept: () => ({ success: true, data: {} }) });
  await assert.rejects(h.service.loadBatches(), /배열 누락/);
  const failed = harness({ intercept: () => ({ success: false, error: new Error("SSO unavailable") }) });
  await assert.rejects(failed.service.loadBatches(), /SSO unavailable/);
  const cyclic = harness({ intercept: () => ({ success: true, data: { value: [], "odata.nextLink": "_api/web/lists/getbytitle('CONTOSO_Batches')/items?$top=1000" } }) });
  await assert.rejects(cyclic.service.readRows("CONTOSO_Batches"), /순환/);
});
test("loads only published active data and retains it when a newer run fails", async () => {
  const h = harness(); const { candidate } = seedPublished(h);
  h.tables.CONTOSO_Runs.push({ Id: 2, Title: "new-failed", BatchKey: "2030-1", Status: "Failed", Step: 1, RunError: "UNMATCHED_EMPLOYEE_EMAIL", SourceManifest: "[]" });
  h.tables.CONTOSO_Batches[0].PendingRunId = "new-failed";
  h.tables.CONTOSO_Results.push({ Id: 2, RunId: "unpublished", BatchKey: "2030-1", EmployeeId: "not-current", CandidateJSON: "{}" });
  const snapshot = await h.service.loadSnapshot("2030-1");
  assert.equal(snapshot.candidates.length, 1); assert.equal(snapshot.candidates[0].id, candidate.id);
  assert.equal(snapshot.candidates[0].aiSummaryComment, "실제 진단 초안입니다.");
  assert.equal(snapshot.run.status, "Failed"); assert.equal(snapshot.questions[0].correctRate, 100); assert.equal(snapshot.questions[1].correctRate, 0);
});
test("옛 방식(목록 행) 실행은 미리 받아 본 결과 파일이 있어도 쓰지 않고 목록 행을 쓴다. 다음 읽기부터는 결과 파일을 미리 받지 않는다", async () => {
  const fileReads = [];
  const h = harness({ intercept(name, p) {
    if (name !== "HttpRequest" || !p.parameters.uri.includes("GetFileByServerRelativePath")) return undefined;
    fileReads.push(p.parameters.uri);
    return { success: true, data: { schemaVersion: "contoso-processing-v1", candidates: [{ id: "files-only" }] } };
  } });
  const { candidate } = seedPublished(h);
  const first = await h.service.loadSnapshot("2030-1");
  assert.deepEqual(JSON.parse(JSON.stringify(first.candidates.map(c => c.id))), [candidate.id]);
  assert.equal(first.candidates[0].aiSummaryComment, "실제 진단 초안입니다.");
  const seen = fileReads.length;
  const second = await h.service.loadSnapshot("2030-1");
  assert.deepEqual(JSON.parse(JSON.stringify(second.candidates)), JSON.parse(JSON.stringify(first.candidates)));
  assert.equal(fileReads.length, seen, "목록 방식으로 확인된 실행은 결과 파일을 미리 받지 않는다");
});
test("review preserves scores/evidence, uses SDK reviewer identity and current ETags; completion/reopen are real writes", async () => {
  const h = harness(); const { runId } = seedPublished(h);
  const candidate = (await h.service.loadSnapshot("2030-1")).candidates[0];
  const resultBefore = h.tables.CONTOSO_Results[0].CandidateJSON;
  candidate.aiSummaryComment = "검수자가 수정한 실제 진단입니다.";
  candidate.skills[0].aiComment = "검수자가 수정한 스킬 진단입니다.";
  await h.service.saveReview("2030-1", runId, candidate, true);
  const saved = h.tables.CONTOSO_Diagnostics[0];
  assert.equal(saved.Status, "Confirmed"); assert.equal(saved.ReviewedBy, "actual-tenant-id:actual-user-id"); assert.ok(saved.ReviewedAt);
  assert.equal(saved.EvidenceJSON, '{"unchanged":true}');
  const d = JSON.parse(saved.DiagnosticJSON);
  assert.equal(d.summary, candidate.aiSummaryComment); assert.deepEqual(d.skills[0].evidenceQuestionKeys, ["q0"]);
  assert.equal(h.tables.CONTOSO_Results[0].CandidateJSON, resultBefore);
  await h.service.finalizeReview("2030-1", runId);
  assert.equal(h.tables.CONTOSO_Batches[0].Status, "Confirmed"); assert.equal(h.tables.CONTOSO_Runs[0].Status, "Completed");
  await h.service.saveReview("2030-1", runId, candidate, false);
  await h.service.finalizeReview("2030-1", runId);
  assert.equal(saved.Status, "Draft"); assert.equal(saved.ReviewedAt, null);
  assert.equal(h.tables.CONTOSO_Batches[0].Status, "Review"); assert.equal(h.tables.CONTOSO_Runs[0].Status, "AwaitingReview");
});
test("review save shares reviewPolicy's text rule: 「우선순위」 saves, bare 「순위」/links are rejected with the person, sentence and quoted words", async () => {
  const h = harness(); const { runId } = seedPublished(h);
  const candidate = (await h.service.loadSnapshot("2030-1")).candidates[0];
  const diagnostic = () => JSON.parse(h.tables.CONTOSO_Diagnostics[0].DiagnosticJSON);
  candidate.aiSummaryComment = "일의 우선순위를 함께 정리하면 더 빠르게 성장할 수 있습니다.";
  candidate.strengthBullets = ["우선순위를 나누어 일정을 지켰습니다."];
  await h.service.saveReview("2030-1", runId, candidate, false);
  assert.equal(h.tables.CONTOSO_Diagnostics[0].Status, "Draft");
  assert.equal(diagnostic().summary, candidate.aiSummaryComment);
  const saved = h.tables.CONTOSO_Diagnostics[0].DiagnosticJSON;
  const rejected = async (edit, pattern) => {
    const target = JSON.parse(JSON.stringify(candidate));
    edit(target);
    await assert.rejects(h.service.saveReview("2030-1", runId, target, false), pattern);
    assert.equal(h.tables.CONTOSO_Diagnostics[0].DiagnosticJSON, saved, "걸린 저장은 SharePoint 행을 바꾸지 않는다");
  };
  const esc = value => value.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&");
  const who = new RegExp(`${esc(candidate.name)}\\(${esc(candidate.id)}\\)`);
  await rejected(c => { c.aiSummaryComment = "같은 직급에서 순위가 높은 편이라 매우 우수합니다."; }, new RegExp(`${who.source}[\\s\\S]*성장 가이드[\\s\\S]*「순위」`));
  await rejected(c => { c.weaknessBullets = ["보완할 점은 상위 10% 수준을 목표로 하는 것입니다."]; }, /보완할 점 1[\s\S]*「상위 1」/);
  await rejected(c => { c.skills[0].aiComment = "자세한 내용은 https://example.com 을 보세요."; }, new RegExp(`스킬 ${esc(candidate.skills[0].title)}[\\s\\S]*「https://」`));
  await rejected(c => { c.strengthBullets = ["좋음"]; }, /잘한 점 1[\s\S]*글자 수가 5~1000자/);
});
test("stale review or missing SDK identity never writes another run", async () => {
  const h = harness(); const { candidate, runId } = seedPublished(h);
  h.tables.CONTOSO_Batches[0].PendingRunId = "newer-run";
  await assert.rejects(h.service.saveReview("2030-1", runId, candidate, true), /새 실행/);
  assert.equal(h.tables.CONTOSO_Diagnostics[0].Status, "Draft");
  const anonymous = harness({ identity: { objectId: "", tenantId: "" } });
  await assert.rejects(anonymous.service.saveReview("2030-1", "some-run", candidate, true), /인증 ID/);
  assert.equal(anonymous.calls.length, 0);
});
test("review ETag conflicts and incomplete result counts cannot produce Completed", async () => {
  const h = harness({ intercept(name, p, state) {
    if (name === "HttpRequest" && p.parameters.body?.includes('"Status":"Confirmed"') && p.parameters.uri.includes("CONTOSO_Diagnostics")) {
      state.bump(state.tables.CONTOSO_Diagnostics[0]);
    }
  } });
  const { runId } = seedPublished(h);
  const candidate = (await h.service.loadSnapshot("2030-1")).candidates[0];
  await assert.rejects(h.service.saveReview("2030-1", runId, candidate, true), /412/);
  assert.equal(h.tables.CONTOSO_Diagnostics[0].Status, "Draft");
  h.tables.CONTOSO_Runs[0].ResultCount = 2;
  await assert.rejects(h.service.finalizeReview("2030-1", runId), /예상 인원수/);
  assert.equal(h.tables.CONTOSO_Runs[0].Status, "AwaitingReview");
});

// ── T10 (3-7) 2027년 이후 회차: History에 직전 등급이 없는 응시자는 직전년도 확정 회차 결과에서 이메일로 찾아 yearlyTrend에 보탠다 ──
const PREV_RUNS = ["22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"];
const prevFile = (key, runId) => `${ROOT}/${key}/${runId}/normalized.json`;
const readsOf = (h, part) => h.calls.filter(c => c.operationName === "HttpRequest" && c.parameters.parameters.uri.includes(part)).length;
const batchListReads = h => h.calls.filter(c => c.operationName === "HttpRequest" && c.parameters.parameters.uri.includes("CONTOSO_Batches") &&
  !c.parameters.parameters.uri.includes("$filter")).length;
const trendOf = async h => clone((await h.service.loadSnapshot("2030-1")).candidates[0].yearlyTrend);
function previousYearHarness(kind = "file", extra) {
  const served = new Map();
  const intercept = (name, p, context) => {
    if (name === "HttpRequest" && p.parameters.uri.includes("GetFileByServerRelativePath")) {
      const path = decodeURIComponent(p.parameters.uri).match(/decodedurl='([^']+)'/)?.[1];
      if (served.has(path)) {
        const value = served.get(path);
        return { success: true, data: typeof value === "number" ? { statusCode: value, body: "" } : clone(value) };
      }
    }
    return extra?.(name, p, context);
  };
  const h = kind === "pdf" ? pdfHarness(intercept) : fileHarness(undefined, { intercept });
  const prior = (score, grade, email = h.candidate.email) => ({ email, finalScore: score, finalGrade: grade });
  function addBatch({ key = "2029-1", runId = PREV_RUNS[0], status = "Confirmed", runStatus = "Completed", step = 4, people,
    storage = "files-v1", resultCount = people.length, runBatchKey = key }) {
    h.tables.CONTOSO_Batches.push({ Id: h.tables.CONTOSO_Batches.length + 1, Title: key, Year: Number(key.slice(0, 4)), Round: Number(key.slice(5)),
      ExamDate: `${key.slice(0, 4)}-05-15T00:00:00Z`, Status: status, ActiveRunId: runId, PendingRunId: "", "odata.etag": '"1"' });
    h.tables.CONTOSO_Runs.push({ Id: h.tables.CONTOSO_Runs.length + 1, Title: runId, BatchKey: runBatchKey, Status: runStatus, Step: step, ResultCount: resultCount,
      SourceManifest: "[]", "odata.etag": '"1"', ...(storage === "files-v1" ? { ResultStorageVersion: "files-v1" } : {}) });
    if (storage === "files-v1") served.set(prevFile(key, runId), { candidates: people });
    else people.forEach((person, index) => h.tables.CONTOSO_Results.push({ Id: h.tables.CONTOSO_Results.length + 1, Title: `${runId}:p${index}`,
      RunId: runId, BatchKey: key, EmployeeId: `p${index}`, CandidateJSON: JSON.stringify(person), "odata.etag": '"1"' }));
  }
  return { ...h, served, prior, addBatch };
}
test("T10: 직전년도 확정 회차가 있으면 History에 직전 등급이 없는 응시자의 yearlyTrend에 이메일로 찾은 직전년도 점수·등급을 같은 모양으로 보탠다", async () => {
  const h = previousYearHarness();
  const base = await h.service.loadSnapshot("2030-1");
  assert.ok(batchListReads(h) >= 1, "2027년 이후 회차는 직전년도 회차 목록을 본다");
  h.addBatch({ people: [h.prior(91.2, "Expert")] });
  const snapshot = await h.service.loadSnapshot("2030-1");
  const [before, after] = [clone(base.candidates[0]), clone(snapshot.candidates[0])];
  assert.deepEqual(after.yearlyTrend, [...before.yearlyTrend, { year: 2029, score: 91.2, grade: "Expert" }]);
  assert.deepEqual({ ...after, yearlyTrend: null }, { ...before, yearlyTrend: null }, "yearlyTrend 말고는 바뀌지 않는다");
  assert.deepEqual(clone(snapshot.reviewReasons), clone(base.reviewReasons));
  assert.equal(snapshot.batch.totalCandidates, base.batch.totalCandidates);
  assert.equal("previousYearWarnings" in snapshot, false);
});
test("T10: 직전년도 확정 회차가 없거나, 있어도 그 회차에 이 이메일이 없거나, 직전년도가 아니면 yearlyTrend는 그대로이고 경고도 없다", async () => {
  const h = previousYearHarness();
  const before = await trendOf(h);
  assert.equal("previousYearWarnings" in await h.service.loadSnapshot("2030-1"), false);
  h.addBatch({ people: [h.prior(70, "Basic", "someone.else@contoso.net")] });
  assert.deepEqual(await trendOf(h), before);
  h.addBatch({ key: "2028-1", runId: PREV_RUNS[1], people: [h.prior(88, "Advanced")] });
  assert.deepEqual(await trendOf(h), before, "전전년도(2028) 확정 회차는 직전년도가 아니다");
  assert.equal(readsOf(h, "/2028-1/"), 0);
  assert.equal("previousYearWarnings" in await h.service.loadSnapshot("2030-1"), false);
});
test("T10: 확정 전인 직전년도 회차(회차 Review·Processing·Empty, 공개 실행 AwaitingReview, Step 미완)는 쓰지도 읽지도 않고 경고도 없다", async () => {
  for (const variant of [
    { status: "Review", runStatus: "AwaitingReview" },
    { status: "Processing", runStatus: "Running", step: 2 },
    { status: "Empty", runStatus: "Uploaded", step: 0 },
    { status: "Confirmed", runStatus: "AwaitingReview" },
    { status: "Confirmed", runStatus: "Completed", step: 3 },
  ]) {
    const h = previousYearHarness();
    const before = await trendOf(h);
    h.addBatch({ ...variant, people: [h.prior(91.2, "Expert")] });
    const snapshot = await h.service.loadSnapshot("2030-1");
    assert.deepEqual(clone(snapshot.candidates[0].yearlyTrend), before, JSON.stringify(variant));
    assert.equal("previousYearWarnings" in snapshot, false, JSON.stringify(variant));
    assert.equal(readsOf(h, "/2029-1/"), 0, JSON.stringify(variant));
  }
});
test("T10: History에 직전년도 점수가 이미 있으면 History가 우선이고 확정 회차 값으로 덮지 않는다", async () => {
  const h = previousYearHarness();
  h.candidate.yearlyTrend.push({ year: 2029, score: 80, grade: "Advanced" });
  h.addBatch({ people: [h.prior(91.2, "Expert")] });
  const trend = await trendOf(h);
  assert.deepEqual(trend.filter(t => t.year === 2029), [{ year: 2029, score: 80, grade: "Advanced" }]);
  assert.equal(trend.length, 3);
});
test("T10: 2026 회차는 달라지지 않는다 — 전년도 조회를 하지 않고, 2027 회차부터 직전년도(2026) 확정 회차를 본다", async () => {
  const old = [{ year: 2024, score: 50, grade: "무등급" }];
  const h2026 = previousYearHarness();
  h2026.tables.CONTOSO_Batches[0].Year = 2026;
  h2026.candidate.yearlyTrend = clone(old);
  h2026.addBatch({ key: "2025-1", people: [h2026.prior(91.2, "Expert")] });
  const snapshot = await h2026.service.loadSnapshot("2030-1");
  assert.deepEqual(clone(snapshot.candidates[0].yearlyTrend), old);
  assert.equal("previousYearWarnings" in snapshot, false);
  assert.equal(batchListReads(h2026), 0, "회차 목록을 더 읽지 않는다");
  assert.equal(readsOf(h2026, "/2025-1/"), 0);
  assert.equal(readsOf(h2026, PREV_RUNS[0]), 0, "전년도 실행 행도 읽지 않는다");
  const h2027 = previousYearHarness();
  h2027.tables.CONTOSO_Batches[0].Year = 2027;
  h2027.candidate.yearlyTrend = clone(old);
  h2027.addBatch({ key: "2026-1", people: [h2027.prior(91.2, "Expert")] });
  assert.deepEqual(await trendOf(h2027), [...old, { year: 2026, score: 91.2, grade: "Expert" }]);
});
test("T10: 직전년도 확정 회차가 여러 개면 가장 늦은 회차 결과를 쓰고, 늦은 회차에 없는 사람은 이른 회차 결과를 쓴다", async () => {
  const latest = previousYearHarness();
  latest.addBatch({ key: "2029-1", runId: PREV_RUNS[0], people: [latest.prior(60, "Basic")] });
  latest.addBatch({ key: "2029-2", runId: PREV_RUNS[1], people: [latest.prior(91.2, "Expert")] });
  assert.deepEqual((await trendOf(latest)).filter(t => t.year === 2029), [{ year: 2029, score: 91.2, grade: "Expert" }]);
  const earlier = previousYearHarness();
  earlier.addBatch({ key: "2029-1", runId: PREV_RUNS[0], people: [earlier.prior(60, "Basic")] });
  earlier.addBatch({ key: "2029-2", runId: PREV_RUNS[1], people: [earlier.prior(91.2, "Expert", "someone.else@contoso.net")] });
  assert.deepEqual((await trendOf(earlier)).filter(t => t.year === 2029), [{ year: 2029, score: 60, grade: "Basic" }]);
  const only2 = previousYearHarness();
  only2.addBatch({ key: "2029-1", runId: PREV_RUNS[0], status: "Review", runStatus: "AwaitingReview", people: [only2.prior(60, "Basic")] });
  only2.addBatch({ key: "2029-2", runId: PREV_RUNS[1], people: [only2.prior(91.2, "Expert")] });
  assert.deepEqual((await trendOf(only2)).filter(t => t.year === 2029), [{ year: 2029, score: 91.2, grade: "Expert" }]);
});
test("T10: 직전년도 확정 결과를 읽지 못해도 올해 회차는 열리고 사유를 previousYearWarnings로 알리며, 원인을 고치면 다음 조회에서 채워진다", async () => {
  const h = previousYearHarness();
  const before = await trendOf(h);
  h.addBatch({ people: [h.prior(91.2, "Expert")] });
  h.served.set(prevFile("2029-1", PREV_RUNS[0]), 404);
  const failed = await h.service.loadSnapshot("2030-1");
  assert.deepEqual(clone(failed.candidates[0].yearlyTrend), before);
  assert.equal(failed.previousYearWarnings.length, 1);
  assert.match(failed.previousYearWarnings[0], /전년도 확정 회차 2029-1의 결과를 읽지 못했습니다: normalized\.json: HTTP 404/);
  h.served.set(prevFile("2029-1", PREV_RUNS[0]), { candidates: [h.prior(91.2, "Expert")] });
  const fixed = await h.service.loadSnapshot("2030-1");
  assert.equal("previousYearWarnings" in fixed, false, "실패는 기억하지 않는다");
  assert.deepEqual(clone(fixed.candidates[0].yearlyTrend).at(-1), { year: 2029, score: 91.2, grade: "Expert" });
});
test("T10: 전년도 결과가 완전하지 않으면(건수 불일치 · 등급/점수 오류 · 다른 회차 실행) 쓰지 않고 경고한다", async () => {
  const cases = [
    ["건수가 맞지 않음", h => h.addBatch({ people: [h.prior(91.2, "Expert")], resultCount: 2 }), /공개 결과 건수/],
    ["빈 결과", h => h.addBatch({ people: [] }), /공개 결과 건수/],
    ["최종 등급 없음", h => h.addBatch({ people: [{ email: h.candidate.email, finalScore: 91.2 }] }), /최종 등급/],
    ["최종 점수가 숫자가 아님", h => h.addBatch({ people: [{ email: h.candidate.email, finalScore: "91.2", finalGrade: "Expert" }] }), /finalScore/],
    ["다른 회차의 실행을 가리킴", h => h.addBatch({ people: [h.prior(91.2, "Expert")], runBatchKey: "2028-2" }), /회차가 다른 실행/],
  ];
  for (const [label, setup, pattern] of cases) {
    const h = previousYearHarness();
    const before = await trendOf(h);
    setup(h);
    const snapshot = await h.service.loadSnapshot("2030-1");
    assert.deepEqual(clone(snapshot.candidates[0].yearlyTrend), before, label);
    assert.equal(snapshot.previousYearWarnings?.length, 1, label);
    assert.match(snapshot.previousYearWarnings[0], pattern, label);
  }
});
test("T10: 한 회차를 못 읽어도 읽을 수 있는 다른 확정 회차 결과는 쓰고, 못 읽은 회차는 경고한다", async () => {
  const h = previousYearHarness();
  h.addBatch({ key: "2029-1", runId: PREV_RUNS[0], people: [h.prior(60, "Basic")] });
  h.addBatch({ key: "2029-2", runId: PREV_RUNS[1], people: [h.prior(91.2, "Expert")] });
  h.served.set(prevFile("2029-1", PREV_RUNS[0]), 503);
  const snapshot = await h.service.loadSnapshot("2030-1");
  assert.deepEqual(clone(snapshot.candidates[0].yearlyTrend).at(-1), { year: 2029, score: 91.2, grade: "Expert" });
  assert.equal(snapshot.previousYearWarnings.length, 1);
  assert.match(snapshot.previousYearWarnings[0], /2029-1/);
});
test("T10: 직전년도 회차 목록을 읽지 못해도 올해 회차는 열리고 경고만 남는다", async () => {
  let failing = false;
  const h = previousYearHarness("file", (name, p) => {
    if (failing && name === "HttpRequest" && p.parameters.uri.includes("CONTOSO_Batches") && !p.parameters.uri.includes("$filter"))
      return { success: false, error: new Error("503 서비스 이용 불가") };
  });
  const before = await trendOf(h);
  failing = true;
  const snapshot = await h.service.loadSnapshot("2030-1");
  assert.deepEqual(clone(snapshot.candidates[0].yearlyTrend), before);
  assert.match(snapshot.previousYearWarnings[0], /전년도\(2029\) 회차 목록을 읽지 못했습니다: .*503/);
});
test("T10: 예전 방식(CONTOSO_Results 행)으로 저장된 직전년도 확정 회차도 읽고, 행이 다른 회차에 속하면 쓰지 않고 경고한다", async () => {
  const h = previousYearHarness();
  h.addBatch({ storage: "legacy", people: [h.prior(91.2, "Expert"), h.prior(50, "무등급", "other@contoso.net")] });
  assert.deepEqual((await trendOf(h)).at(-1), { year: 2029, score: 91.2, grade: "Expert" });
  const bad = previousYearHarness();
  const before = await trendOf(bad);
  bad.addBatch({ storage: "legacy", people: [bad.prior(91.2, "Expert")] });
  bad.tables.CONTOSO_Results[0].BatchKey = "2028-1";
  const snapshot = await bad.service.loadSnapshot("2030-1");
  assert.deepEqual(clone(snapshot.candidates[0].yearlyTrend), before);
  assert.match(snapshot.previousYearWarnings[0], /결과 행의 회차\/실행 불일치/);
});
test("T10: 같은 실행의 직전년도 결과는 다시 받지 않지만(5초마다 도는 조회가 큰 파일을 매번 받지 않도록) 확정 여부는 매번 행으로 다시 본다", async () => {
  const h = previousYearHarness();
  h.addBatch({ people: [h.prior(91.2, "Expert")] });
  const expert = { year: 2029, score: 91.2, grade: "Expert" };
  assert.deepEqual((await trendOf(h)).at(-1), expert);
  assert.deepEqual((await trendOf(h)).at(-1), expert);
  assert.equal(readsOf(h, `/2029-1/${PREV_RUNS[0]}/normalized.json`), 1);
  const batch = h.tables.CONTOSO_Batches.find(b => b.Title === "2029-1");
  batch.Status = "Review";
  assert.equal((await trendOf(h)).some(t => t.year === 2029), false, "확정이 풀리면 기억해 둔 값도 쓰지 않는다");
  batch.Status = "Confirmed";
  assert.deepEqual((await trendOf(h)).at(-1), expert);
  assert.equal(readsOf(h, `/2029-1/${PREV_RUNS[0]}/normalized.json`), 1, "다시 확정되어도 같은 실행이면 다시 받지 않는다");
  h.served.set(prevFile("2029-1", PREV_RUNS[1]), { candidates: [h.prior(77.7, "Advanced")] });
  h.tables.CONTOSO_Runs.push({ Id: 9, Title: PREV_RUNS[1], BatchKey: "2029-1", Status: "Completed", Step: 4, ResultCount: 1,
    ResultStorageVersion: "files-v1", SourceManifest: "[]", "odata.etag": '"1"' });
  batch.ActiveRunId = PREV_RUNS[1];
  assert.deepEqual((await trendOf(h)).at(-1), { year: 2029, score: 77.7, grade: "Advanced" }, "처리를 다시 해 공개 실행이 바뀌면 새 파일을 읽는다");
  assert.equal(readsOf(h, `/2029-1/${PREV_RUNS[1]}/normalized.json`), 1);
});
test("T10: 전년도 확정 결과를 읽지 못하면 결과지 PDF를 만들지 않고(저장 단계도 같은 확인), 읽으면 직전년도 항목이 든 대상으로 만든다", async () => {
  const h = previousYearHarness("pdf");
  h.addBatch({ people: [h.prior(91.2, "Expert")] });
  const person = (await h.service.loadSnapshot("2030-1")).candidates[0];
  await h.service.saveReview("2030-1", h.runId, person, true);
  const source = await h.service.prepareReviewedPdf("2030-1", h.runId, person.id);
  assert.deepEqual(clone(source.candidate.yearlyTrend).at(-1), { year: 2029, score: 91.2, grade: "Expert" });
  h.tables.CONTOSO_Batches.find(b => b.Title === "2029-1").ActiveRunId = PREV_RUNS[1];
  h.tables.CONTOSO_Runs.push({ Id: 9, Title: PREV_RUNS[1], BatchKey: "2029-1", Status: "Completed", Step: 4, ResultCount: 1,
    ResultStorageVersion: "files-v1", SourceManifest: "[]", "odata.etag": '"1"' });
  h.served.set(prevFile("2029-1", PREV_RUNS[1]), 503);
  await assert.rejects(h.service.prepareReviewedPdf("2030-1", h.runId, person.id), /전년도 확정 결과를 읽지 못해 결과지 PDF를 만들지 않았습니다.*2029-1/s);
  await assert.rejects(h.service.saveReviewedPdf(source, h.bytes, 1), /전년도 확정 결과를 읽지 못해/);
  assert.equal(h.stored.size, 0);
});
test("T10 (PDF session): a previous-year round that changes during the batch blocks saving, and prepare then reports the failed read", async () => {
  const h = previousYearHarness("pdf");
  h.addBatch({ people: [h.prior(91.2, "Expert")] });
  const person = (await h.service.loadSnapshot("2030-1")).candidates[0];
  await h.service.saveReview("2030-1", h.runId, person, true);
  const pdf = h.service.reviewedPdfSession("2030-1", h.runId);
  const source = await pdf.prepare(person.id);
  assert.deepEqual(clone(source.candidate.yearlyTrend).at(-1), { year: 2029, score: 91.2, grade: "Expert" });
  h.tables.CONTOSO_Batches.find(b => b.Title === "2029-1").ActiveRunId = PREV_RUNS[1];
  h.tables.CONTOSO_Runs.push({ Id: 9, Title: PREV_RUNS[1], BatchKey: "2029-1", Status: "Completed", Step: 4, ResultCount: 1,
    ResultStorageVersion: "files-v1", SourceManifest: "[]", "odata.etag": '"1"' });
  h.served.set(prevFile("2029-1", PREV_RUNS[1]), 503);
  await assert.rejects(pdf.save(source, h.bytes, 1), /변경/);
  await assert.rejects(pdf.prepare(person.id), /전년도 확정 결과를 읽지 못해 결과지 PDF를 만들지 않았습니다.*2029-1/s);
  assert.equal(h.stored.size, 0);
});

// ── T11 (1-2) 미응시자: 활성 실행의 normalized.json 최상위 notTaken(선택)을 읽어 snapshot.notTaken으로 넘긴다 ──
const notTakenRaw = (o = {}) => ({ email: "m1@contoso.net", name: "미응시", dept: "가 담당", rank: "Specialist", track: "SW개발", leader: "N", reason: "NO_RESULT", ...o });
test("T11: normalized.json에 notTaken이 없거나 빈 목록이면 snapshot에는 미응시자도 읽기 문제도 없고 후보 읽기는 그대로다 (하위 호환)", async () => {
  const h = fileHarness();
  const base = await h.service.loadSnapshot("2030-1");
  assert.equal(base.candidates.length, 1);
  assert.equal("notTaken" in base, false);
  assert.equal("notTakenIssues" in base, false);
  h.normalized.notTaken = [];
  const snapshot = await h.service.loadSnapshot("2030-1");
  assert.equal("notTaken" in snapshot, false);
  assert.equal("notTakenIssues" in snapshot, false);
  assert.deepEqual(clone(snapshot.candidates), clone(base.candidates));
});
test("T11: notTaken이 있으면 읽기 규칙대로 정리해 snapshot.notTaken에 담고, 후보 · 검수 사유 · 회차 인원은 바뀌지 않는다", async () => {
  const h = fileHarness();
  const base = await h.service.loadSnapshot("2030-1");
  h.normalized.notTaken = [
    notTakenRaw({ email: " Not.Applied@contoso.net ", name: " 신청 X ", leader: "Y", reason: "NOT_APPLIED", track: "" }),
    notTakenRaw({ email: "no.result@contoso.net" }),
    notTakenRaw({ email: "NO.RESULT@contoso.net", dept: "나중에 나온 중복" }),
  ];
  const snapshot = await h.service.loadSnapshot("2030-1");
  assert.deepEqual(clone(snapshot.notTaken), [
    { email: "Not.Applied@contoso.net", name: "신청 X", dept: "가 담당", rank: "Specialist", track: "", leader: true, reason: "NOT_APPLIED" },
    { email: "no.result@contoso.net", name: "미응시", dept: "가 담당", rank: "Specialist", track: "SW개발", leader: false, reason: "NO_RESULT" },
  ]);
  assert.equal("notTakenIssues" in snapshot, false);
  assert.equal(snapshot.candidates.length, 1, "미응시자는 후보(응시자)에 섞이지 않는다");
  assert.deepEqual(clone(snapshot.candidates), clone(base.candidates));
  assert.deepEqual(clone(snapshot.reviewReasons), clone(base.reviewReasons));
  assert.equal(snapshot.batch.totalCandidates, base.batch.totalCandidates);
});
test("T11: notTaken 형식이 틀려도 결과 읽기는 막히지 않고, 읽을 수 없는 항목만 빼며 이유를 notTakenIssues로 남긴다", async () => {
  const h = fileHarness();
  h.normalized.notTaken = [notTakenRaw({ email: "ok@contoso.net" }), notTakenRaw({ email: "" }), notTakenRaw({ email: "x@contoso.net", reason: "UNKNOWN" }), null];
  const snapshot = await h.service.loadSnapshot("2030-1");
  assert.equal(snapshot.candidates.length, 1);
  assert.deepEqual(Array.from(snapshot.notTaken, p => p.email), ["ok@contoso.net"]);
  assert.equal(snapshot.notTakenIssues.length, 1);
  assert.match(snapshot.notTakenIssues[0], /읽을 수 없는 항목을 뺐습니다/);
  assert.match(snapshot.notTakenIssues[0], /응시율이 실제보다 높게 나올 수 있/);
  for (const bad of [null, {}, "미응시", 3]) {
    const broken = fileHarness();
    broken.normalized.notTaken = bad;
    const loaded = await broken.service.loadSnapshot("2030-1");
    assert.equal(loaded.candidates.length, 1);
    assert.equal("notTaken" in loaded, false);
    assert.match(loaded.notTakenIssues[0], /notTaken이 목록이 아니어서/);
  }
});
test("T11: 처리의 warnings 키는 앱이 읽지 않아 없어도 있어도(형식이 틀려도) 결과가 같다", async () => {
  const h = fileHarness();
  h.normalized.notTaken = [notTakenRaw({ reason: "NOT_APPLIED" })];
  const without = await h.service.loadSnapshot("2030-1");
  h.normalized.warnings = [{ code: "NOT_APPLIED_OVERLAP", message: "신청 X와 결과가 겹침", count: 2 }, { code: "ANY", message: "", count: 0 }];
  const withWarnings = await h.service.loadSnapshot("2030-1");
  assert.deepEqual(clone(withWarnings.notTaken), clone(without.notTaken));
  assert.deepEqual(clone(withWarnings.candidates), clone(without.candidates));
  assert.equal("notTakenIssues" in withWarnings, false);
  h.normalized.warnings = "형식이 틀려도";
  assert.deepEqual(clone((await h.service.loadSnapshot("2030-1")).notTaken), clone(without.notTaken));
});
test("T11: 예전 방식(CONTOSO_Results 행)으로 저장된 실행에는 미응시자 정보가 없어 snapshot에도 없다", async () => {
  const h = harness(); seedPublished(h);
  const snapshot = await h.service.loadSnapshot("2030-1");
  assert.equal(snapshot.candidates.length, 1);
  assert.equal("notTaken" in snapshot, false);
  assert.equal("notTakenIssues" in snapshot, false);
});
test("T11: 직전년도 확정 회차 파일에 notTaken이 있어도 올해 미응시자로 읽지 않는다 (활성 실행의 normalized.json만 본다)", async () => {
  const h = previousYearHarness();
  h.addBatch({ people: [h.prior(91.2, "Expert")] });
  h.served.get(prevFile("2029-1", PREV_RUNS[0])).notTaken = [notTakenRaw({ email: "last.year@contoso.net" })];
  const snapshot = await h.service.loadSnapshot("2030-1");
  assert.equal(clone(snapshot.candidates[0].yearlyTrend).at(-1).year, 2029, "직전년도 파일은 점수 추이에만 쓰인다");
  assert.equal("notTaken" in snapshot, false);
  assert.equal("notTakenIssues" in snapshot, false);
});

// 원천 파일 현황판(loadSourceFolder): 회차의 원천 폴더(/원천/<회차>)와, 실행 ID를 주면 앱이 올린 실행 폴더(/<회차>/<실행 ID>)를 함께 읽는다
const SOURCE_RUN = "00000000-0000-4000-8000-000000000001";
const SOURCE_DIRECT = `${ROOT}/원천/2030-1`;
const SOURCE_RUN_DIR = `${ROOT}/2030-1/${SOURCE_RUN}`;
const BUNDLE_WORD = "03_해설지_SW_WEB_2차수.docx";
// 변환기 묶음의 파일 이름과 첫 시트 열 이름·시트 이름만 옮긴 가짜 파일(값 없음)
const BUNDLE_XLSX = {
  "01_응시자.xlsx": { headers: ["이메일", "응시일", "본진단총점", "Monito개인링크"] },
  "02_문항별성적.xlsx": { headers: ["이메일", "문항제목", "획득점수", "정오답"] },
  "04_GHR인사.xlsx": { headers: ["이메일", "성명", "부서", "직급", "사번"] },
  "05_신청정보_과거성적.xlsx": { headers: ["이메일", "직무분야", "신청연도", "회차"], sheets: ["Data", "History", "NotApplied", "Meta"] },
  "06_GHR자격증.xlsx": { headers: ["이메일", "자격증명", "취득일"] },
  "07_바이브코딩.xlsx": { headers: ["이메일", "바이브점수", "진행상태"] },
  "08_운영기준표.xlsx": { headers: ["key", "value"], sheets: ["Settings", "Tracks", "Grades", "RecognizedCertificates", "CoreSkills", "ExpectedRows", "Meta"] },
  "09_results_대조전용.xlsx": { headers: ["이메일", "본진단총점"] },
};
function sourceXlsx(headers, sheets = ["Data", "Meta"]) {
  const cells = headers.map((header, index) => `<c r="${String.fromCharCode(65 + index)}1" t="inlineStr"><is><t>${header}</t></is></c>`).join("");
  return fflate.zipSync({
    "xl/workbook.xml": fflate.strToU8(`<workbook><sheets>${sheets.map((name, index) => `<sheet name="${name}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("")}</sheets></workbook>`),
    "xl/_rels/workbook.xml.rels": fflate.strToU8(`<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`),
    "xl/worksheets/sheet1.xml": fflate.strToU8(`<worksheet><sheetData><row r="1">${cells}</row></sheetData></worksheet>`),
  });
}
const sourceRow = (name, modified, bytes = new Uint8Array([1, 2, 3]), length = bytes.length) => ({ name, modified, bytes, length });
const bundleRows = (modified = "2030-05-02T09:00:00Z") => [
  ...Object.entries(BUNDLE_XLSX).map(([name, { headers, sheets }]) => sourceRow(`${name}.bin`, modified, sourceXlsx(headers, sheets))),
  sourceRow(`${BUNDLE_WORD}.bin`, modified), sourceRow("contoso-rules.json.bin", modified),
];
/** folders: 폴더 경로 → 파일 목록. 목록에 없는 폴더는 SharePoint의 「없음」 응답, "error"는 서버 오류. subfolders: 폴더 경로 → 하위 폴더 이름 목록 */
function sourceHarness(folders, subfolders = {}) {
  const listed = [], reads = [];
  const h = harness({ intercept(name, p) {
    if (name !== "HttpRequest") return;
    const uri = decodeURIComponent(p.parameters.uri);
    const sub = /GetFolderByServerRelativePath\(decodedurl='([^']+)'\)\/Folders\?/.exec(uri);
    if (sub) {
      if (!folders[sub[1]]) return { success: true, data: { statusCode: 404, body: "Folder does not exist" } };
      return { success: true, data: { statusCode: 200, body: { value: (subfolders[sub[1]] ?? []).map(folder => ({ Name: folder, ServerRelativeUrl: `${sub[1]}/${folder}` })) } } };
    }
    const list = /GetFolderByServerRelativePath\(decodedurl='([^']+)'\)\/Files\?/.exec(uri);
    if (list) {
      listed.push(list[1]);
      const rows = folders[list[1]];
      if (rows === "error") return { success: true, data: { statusCode: 500, body: "서버 오류" } };
      if (!rows) return { success: true, data: { statusCode: 404, body: "Folder does not exist" } };
      return { success: true, data: { statusCode: 200, body: { value: rows.map(row => ({ Name: row.name, ServerRelativeUrl: `${list[1]}/${row.name}`,
        TimeLastModified: row.modified, Length: row.length })) } } };
    }
    const read = /GetFileByServerRelativePath\(decodedurl='([^']+)'\)\/\$value/.exec(uri);
    if (read) {
      reads.push(read[1]);
      const folder = read[1].slice(0, read[1].lastIndexOf("/"));
      return { success: true, data: folders[folder].find(row => `${folder}/${row.name}` === read[1]).bytes };
    }
  } });
  return { ...h, listed, reads };
}
test("원천 현황판: 앱이 올린 실행 폴더의 파일은 .bin을 뗀 이름으로 돌려주고 Excel의 열·시트를 읽는다", async () => {
  const h = sourceHarness({ [SOURCE_RUN_DIR]: bundleRows() });
  const { files, folderMissing } = await h.service.loadSourceFolder("2030-1", SOURCE_RUN);
  assert.equal(folderMissing, false);
  assert.deepEqual(h.listed.sort(), [SOURCE_DIRECT, SOURCE_RUN_DIR].sort());
  assert.deepEqual(clone(files.map(file => file.name).sort()), [...Object.keys(BUNDLE_XLSX), BUNDLE_WORD, "contoso-rules.json"].sort());
  const by = name => files.find(file => file.name === name);
  assert.equal(by("01_응시자.xlsx").serverRelativePath, `${SOURCE_RUN_DIR}/01_응시자.xlsx.bin`);
  assert.deepEqual(clone(by("01_응시자.xlsx").headers), BUNDLE_XLSX["01_응시자.xlsx"].headers);
  assert.deepEqual(clone(by("01_응시자.xlsx").sheets), ["Data", "Meta"]);
  assert.deepEqual(clone(by("08_운영기준표.xlsx").sheets), BUNDLE_XLSX["08_운영기준표.xlsx"].sheets);
  assert.equal(by(BUNDLE_WORD).headers, undefined, "Word는 열을 읽지 않는다");
  assert.equal(by("contoso-rules.json").headers, undefined);
  assert.ok(files.every(file => !file.readError));
  assert.deepEqual(h.reads.sort(), Object.keys(BUNDLE_XLSX).map(name => `${SOURCE_RUN_DIR}/${name}.bin`).sort());
  assert.ok(h.calls.every(call => call.operationName === "HttpRequest"), "읽기만 한다(업로드·폴더 생성 없음)");
});
test("원천 현황판: 변환 묶음을 올린 직후 실행 폴더만 읽어도 필수 8개가 모두 완료이고 대조 전용(09)은 선택으로 보인다", async () => {
  const h = sourceHarness({ [SOURCE_RUN_DIR]: bundleRows() });
  const { files } = await h.service.loadSourceFolder("2030-1", SOURCE_RUN);
  const { buildSourceBoard, bundleSummary, bundleStatus } = h.load("src/domain/sourceBoard.ts");
  const board = buildSourceBoard(files, 2030);
  assert.deepEqual(clone(bundleSummary(board.bundle)), { requiredTotal: 8, requiredDone: 8, missing: [], found: 9, ready: true });
  assert.deepEqual(clone(board.bundle.map(slot => [slot.kind, slot.required, bundleStatus(slot)])), [
    ["participants", true, "완료"], ["responses", true, "완료"], ["word", true, "완료"], ["hr", true, "완료"], ["applications", true, "완료"],
    ["certificates", true, "완료"], ["vibe", true, "완료"], ["criteria", true, "완료"], ["comparison", false, "완료"],
  ]);
  assert.deepEqual(clone(board.unclassified), [], "contoso-rules.json은 목록에서 빠지고 분류 못 한 파일은 없다");
});
test("원천 현황판: 실행 ID 없이 부르면 예전처럼 원천 폴더만 읽는다", async () => {
  const pm = "2026 기술인증제 PM_1차수_quiz_and_essay_results.xlsx";
  const h = sourceHarness({ [SOURCE_DIRECT]: [sourceRow(pm, "2030-05-01T09:00:00Z", sourceXlsx(["내부 응시번호", "이름", "이메일", "상태", "[점수] - 변경통제"], ["Sheet1"]))] });
  for (const args of [["2030-1"], ["2030-1", null], ["2030-1", ""]]) {
    h.listed.length = 0;
    const loaded = await h.service.loadSourceFolder(...args);
    assert.deepEqual(clone(loaded.files.map(file => [file.name, file.serverRelativePath])), [[pm, `${SOURCE_DIRECT}/${pm}`]]);
    assert.deepEqual(clone(loaded.files[0].sheets), ["Sheet1"]);
    assert.equal(loaded.folderMissing, false);
    assert.deepEqual(h.listed, [SOURCE_DIRECT], "실행 폴더는 건드리지 않는다");
  }
  const none = sourceHarness({});
  assert.deepEqual(clone(await none.service.loadSourceFolder("2030-1")), { files: [], folderMissing: true });
});
test("원천 현황판: 두 폴더가 모두 없을 때만 folderMissing이고, 한쪽만 있으면 그 파일을 돌려준다", async () => {
  const both = sourceHarness({});
  assert.deepEqual(clone(await both.service.loadSourceFolder("2030-1", SOURCE_RUN)), { files: [], folderMissing: true });
  const runOnly = await sourceHarness({ [SOURCE_RUN_DIR]: bundleRows() }).service.loadSourceFolder("2030-1", SOURCE_RUN);
  assert.equal(runOnly.folderMissing, false);
  assert.equal(runOnly.files.length, 10);
  const directOnly = await sourceHarness({ [SOURCE_DIRECT]: [sourceRow("메모.txt", "2030-05-01T09:00:00Z")] }).service.loadSourceFolder("2030-1", SOURCE_RUN);
  assert.deepEqual(clone(directOnly.files.map(file => file.name)), ["메모.txt"]);
  assert.equal(directOnly.folderMissing, false);
  const empty = await sourceHarness({ [SOURCE_RUN_DIR]: [] }).service.loadSourceFolder("2030-1", SOURCE_RUN);
  assert.deepEqual(clone(empty), { files: [], folderMissing: false });
});
test("원천 현황판: 두 폴더에 같은 파일이 있으면 최근에 고친 쪽 하나만 남기고 그것만 읽는다 (같은 시각이면 앱 업로드 쪽)", async () => {
  const name = "01_응시자.xlsx";
  const directPath = `${SOURCE_DIRECT}/${name}`, runPath = `${SOURCE_RUN_DIR}/${name}.bin`;
  const cases = [
    ["앱 업로드가 더 최근", "2030-05-01T09:00:00Z", "2030-05-02T09:00:00Z", runPath, directPath, ["이메일", "응시일", "본진단총점", "Monito개인링크"]],
    ["원천 폴더가 더 최근", "2030-05-03T09:00:00Z", "2030-05-02T09:00:00Z", directPath, runPath, ["이메일", "응시일", "본진단총점"]],
    ["같은 시각", "2030-05-02T09:00:00Z", "2030-05-02T09:00:00Z", runPath, directPath, ["이메일", "응시일", "본진단총점", "Monito개인링크"]],
  ];
  for (const [label, directTime, runTime, winner, loser, headers] of cases) {
    const h = sourceHarness({
      [SOURCE_DIRECT]: [sourceRow(name, directTime, sourceXlsx(["이메일", "응시일", "본진단총점"])), sourceRow("기타.xlsx", directTime, sourceXlsx(["a"], ["Sheet1"]))],
      [SOURCE_RUN_DIR]: [sourceRow(`${name}.bin`, runTime, sourceXlsx(["이메일", "응시일", "본진단총점", "Monito개인링크"]))],
    });
    const { files } = await h.service.loadSourceFolder("2030-1", SOURCE_RUN);
    assert.deepEqual(clone(files.map(file => file.name).sort()), [name, "기타.xlsx"].sort(), label);
    const kept = files.find(file => file.name === name);
    assert.equal(kept.serverRelativePath, winner, label);
    assert.deepEqual(clone(kept.headers), headers, label);
    assert.ok(h.reads.includes(winner) && !h.reads.includes(loser), `${label}: 진 쪽은 내려받지 않는다`);
  }
  // 서로 다른 파일은 두 폴더에서 모두 남는다
  const merged = await sourceHarness({ [SOURCE_DIRECT]: [sourceRow("2026 기술인증제 DA_1차수_results.xlsx", "2030-05-01T09:00:00Z")], [SOURCE_RUN_DIR]: bundleRows() })
    .service.loadSourceFolder("2030-1", SOURCE_RUN);
  assert.equal(merged.files.length, 11);
});
test("원천 현황판: 크기가 큰 파일·임시 파일은 열을 읽지 않고, 열리지 않는 Excel은 읽기 오류로 남긴다", async () => {
  const h = sourceHarness({ [SOURCE_RUN_DIR]: [
    sourceRow("01_응시자.xlsx.bin", "2030-05-02T09:00:00Z", sourceXlsx(["이메일"]), 10_000_000),
    sourceRow("~$02_문항별성적.xlsx.bin", "2030-05-02T09:00:00Z"), sourceRow("04_GHR인사.xlsx.bin", "2030-05-02T09:00:00Z", new Uint8Array([1, 2, 3])),
  ] });
  const { files } = await h.service.loadSourceFolder("2030-1", SOURCE_RUN);
  const by = name => files.find(file => file.name === name);
  assert.equal(by("01_응시자.xlsx").headers, undefined);
  assert.equal(by("01_응시자.xlsx").readError, undefined);
  assert.equal(by("~$02_문항별성적.xlsx").readError, undefined);
  assert.match(by("04_GHR인사.xlsx").readError, /열리지 않습니다/);
  assert.deepEqual(h.reads, [`${SOURCE_RUN_DIR}/04_GHR인사.xlsx.bin`]);
});
test("원천 현황판: UUID 모양이 아닌 실행 ID는 폴더를 읽지 않고, 회차 키가 틀리면 읽기 전에 막고, 목록 조회 오류는 감추지 않는다", async () => {
  const h = sourceHarness({ [SOURCE_DIRECT]: [sourceRow("메모.txt", "2030-05-01T09:00:00Z")] });
  for (const runId of ["../원천", "ABC", "published-run", "AAAAAAAA-0000-4000-8000-000000000001"]) {
    h.listed.length = 0;
    assert.deepEqual(clone((await h.service.loadSourceFolder("2030-1", runId)).files.map(file => file.name)), ["메모.txt"], runId);
    assert.deepEqual(h.listed, [SOURCE_DIRECT], `${runId}: 실행 폴더를 읽지 않는다`);
  }
  h.listed.length = 0;
  await assert.rejects(h.service.loadSourceFolder("../2030-1", SOURCE_RUN), /회차 키 형식 오류/);
  assert.deepEqual(h.listed, []);
  const broken = sourceHarness({ [SOURCE_DIRECT]: [], [SOURCE_RUN_DIR]: "error" });
  await assert.rejects(broken.service.loadSourceFolder("2030-1", SOURCE_RUN), /SharePoint HTTP 500/);
});
const INBOX_ROOT = `${ROOT}/원천`;
test("업로드 현황: 원천/<회차>/<분야> 구조에서 회차 폴더 바로 아래와 분야 폴더의 파일을 .bin을 떼고 읽으며, 읽기만 한다", async () => {
  const pm = "2026 기술인증제 PM_1차수_quiz_and_essay_results.xlsx";
  const hr = "2026 인사기본사항.xlsx";
  const h = sourceHarness({
    [INBOX_ROOT]: [],
    [`${INBOX_ROOT}/2026-1`]: [sourceRow(`${hr}.bin`, "2026-11-02T01:00:00Z", sourceXlsx(["이메일", "성명", "부서", "직급"]))],
    [`${INBOX_ROOT}/2026-1/PM`]: [sourceRow(pm, "2026-11-02T02:30:00Z", sourceXlsx(["내부 응시번호", "이름", "이메일"], ["Sheet1"]))],
    [`${INBOX_ROOT}/2026-1/QA`]: [],
    [`${INBOX_ROOT}/2026-2`]: [],
    [`${INBOX_ROOT}/업로드함`]: [sourceRow("읽지 않는 파일.xlsx", "2026-11-02T01:00:00Z")],
  }, {
    [INBOX_ROOT]: ["2026-1", "2026-2", "업로드함", "Forms", "_private"],
    [`${INBOX_ROOT}/2026-1`]: ["PM", "QA", "Forms"],
  });
  const { rounds, ignoredFolders, folderMissing } = await h.service.loadInboxRounds();
  assert.equal(folderMissing, false);
  assert.deepEqual(clone(ignoredFolders), ["업로드함"], "회차 이름이 아닌 폴더는 읽지 않고 이름만 알린다");
  assert.deepEqual(clone(rounds.map(round => round.key)), ["2026-2", "2026-1"], "최근 회차가 앞이다");
  const first = rounds.find(round => round.key === "2026-1");
  assert.deepEqual(clone(first.fieldFolders), ["PM", "QA"]);
  assert.deepEqual(clone(first.files.map(file => [file.name, file.folder, file.modified]).sort()),
    [[hr, null, "2026-11-02T01:00:00Z"], [pm, "PM", "2026-11-02T02:30:00Z"]].sort());
  assert.deepEqual(clone(first.files.find(file => file.name === pm).sheets), ["Sheet1"]);
  assert.deepEqual(clone(rounds.find(round => round.key === "2026-2").files), []);
  assert.ok(!h.listed.some(path => path.includes("업로드함")), "업로드함은 읽지 않는다");
  assert.ok(h.calls.every(call => call.operationName === "HttpRequest" && call.parameters.parameters.method === "GET"), "GET만 쓴다");
});
test("업로드 현황: 원천 폴더가 없으면 folderMissing이고, 회차 폴더가 없으면 빈 목록이며, 서버 오류는 감추지 않는다", async () => {
  assert.deepEqual(clone(await sourceHarness({}).service.loadInboxRounds()), { rounds: [], ignoredFolders: [], folderMissing: true });
  assert.deepEqual(clone(await sourceHarness({ [INBOX_ROOT]: [] }).service.loadInboxRounds()), { rounds: [], ignoredFolders: [], folderMissing: false, unsorted: [] });
  const flat = await sourceHarness({ [INBOX_ROOT]: [], [`${INBOX_ROOT}/2026-1-PM`]: [sourceRow("메모.txt", "2026-11-02T01:00:00Z")] }, { [INBOX_ROOT]: ["2026-1-PM"] }).service.loadInboxRounds();
  assert.deepEqual(clone(flat.rounds.map(round => [round.key, round.files.map(file => file.name), round.fieldFolders])), [["2026-1-PM", ["메모.txt"], []]], "예전 방식 회차 키 폴더도 읽는다");
  await assert.rejects(sourceHarness({ [INBOX_ROOT]: "error" }).service.loadInboxRounds(), /SharePoint HTTP 500/);
});
test("업로드 현황: 원천 폴더 위치는 원천이고, 회차 폴더가 아닌 이름은 회차로 읽지 않는다", async () => {
  const h = sourceHarness({});
  assert.equal(h.service.INBOX_ROOT, INBOX_ROOT);
  await assert.rejects(h.service.loadSourceFolder("업로드함"), /회차 키 형식 오류/);
});
test("J99 회차 이름만: listInboxRounds는 회차 폴더를 열지 않고 대기 · 미분류 파일을 알리며, loadInboxRound는 그 회차만 읽는다", async () => {
  const pm = "2026 기술인증제 PM_1차수_results.xlsx";
  const h = sourceHarness({
    [INBOX_ROOT]: [sourceRow("방금 올린.xlsx.bin", "2026-11-19T01:00:00Z"), sourceRow("~$잠금.xlsx", "2026-11-19T01:00:00Z")],
    [`${INBOX_ROOT}/_미분류`]: [sourceRow("모르는 파일.xlsx", "2026-11-18T01:00:00Z")],
    [`${INBOX_ROOT}/2026-1`]: [],
    [`${INBOX_ROOT}/2026-1/PM`]: [sourceRow(pm, "2026-11-02T02:30:00Z", sourceXlsx(["이메일"], ["Sheet1"]))],
    [`${INBOX_ROOT}/2026-2`]: [],
  }, { [INBOX_ROOT]: ["2026-1", "2026-2", "업로드함", "_미분류"], [`${INBOX_ROOT}/2026-1`]: ["PM"] });
  const index = await h.service.listInboxRounds();
  assert.deepEqual(clone(index), {
    roundKeys: ["2026-2", "2026-1"], ignoredFolders: ["업로드함"], folderMissing: false,
    unsorted: [{ name: "방금 올린.xlsx", place: "waiting", modified: "2026-11-19T01:00:00Z" }, { name: "모르는 파일.xlsx", place: "unsorted", modified: "2026-11-18T01:00:00Z" }],
  });
  assert.deepEqual(h.listed, [INBOX_ROOT, `${INBOX_ROOT}/_미분류`], "회차 폴더 안은 열지 않는다");
  assert.equal(h.calls.length, 3);
  h.listed.length = 0;
  const round = await h.service.loadInboxRound("2026-1");
  assert.deepEqual(clone([round.key, round.fieldFolders, round.files.map(file => [file.name, file.folder, file.sheets])]), ["2026-1", ["PM"], [[pm, "PM", ["Sheet1"]]]]);
  assert.deepEqual(h.listed, [`${INBOX_ROOT}/2026-1`, `${INBOX_ROOT}/2026-1/PM`], "고른 회차만 읽는다");
  assert.deepEqual(clone(await h.service.loadInboxRound("2026-2")), { key: "2026-2", files: [], fieldFolders: [] }, "폴더는 있고 파일이 없는 회차");
  assert.equal(await h.service.loadInboxRound("2026-3"), null, "없는 회차 폴더");
  await assert.rejects(h.service.loadInboxRound("업로드함"), /회차 키 형식 오류/);
  const missing = sourceHarness({});
  assert.deepEqual(clone(await missing.service.listInboxRounds()), { roundKeys: [], ignoredFolders: [], folderMissing: true });
  assert.equal(missing.calls.length, 1, "원천 폴더가 없으면 한 번만 묻는다");
  assert.ok(h.calls.every(call => call.parameters.parameters.method === "GET"), "GET만 쓴다");
});
/** 최근 회차부터 roundCount개(2026-5, 2026-4, …, 2025-5 — 차수는 1–5) */
const recentRoundKeys = roundCount => Array.from({ length: roundCount }, (_, i) => `${2026 - Math.floor(i / 5)}-${5 - (i % 5)}`);
/** 회차 roundCount개 × 회차마다 분야 fieldCount개. 분야 폴더마다 Monito Excel 3개 + Word 1개, 회차 폴더 바로 아래 인사 Excel 1개(Contoso 실제 모양) */
function inboxAtScale(roundCount, fieldCount) {
  const at = "2026-11-19T01:00:00Z";
  const folders = { [INBOX_ROOT]: [], [`${INBOX_ROOT}/_미분류`]: [] }, subfolders = { [INBOX_ROOT]: [] };
  for (const key of [...recentRoundKeys(roundCount)].reverse()) {
    const r = key.split("-")[1];
    const path = `${INBOX_ROOT}/${key}`;
    subfolders[INBOX_ROOT].push(key);
    folders[path] = [sourceRow("2026 인사기본사항.xlsx.bin", at, sourceXlsx(["이메일", "성명"]))];
    subfolders[path] = [];
    for (let f = 1; f <= fieldCount; f++) {
      const field = `F${String(f).padStart(2, "0")}`;
      subfolders[path].push(field);
      folders[`${path}/${field}`] = [
        ...["results", "quiz_and_essay_results", "links"].map(kind => sourceRow(`2026 기술인증제 ${field}_${r}차수_${kind}.xlsx`, at, sourceXlsx(["이메일"], ["Sheet1"]))),
        sourceRow(`${field}_문항.docx`, at),
      ];
    }
  }
  return sourceHarness(folders, subfolders);
}
const inboxUris = h => h.calls.filter(call => call.operationName === "HttpRequest").map(call => decodeURIComponent(call.parameters.parameters.uri));
const roundsTouched = uris => [...new Set(uris.map(uri => /\/원천\/(\d{4}-\d+)/.exec(uri)?.[1]).filter(Boolean))].sort();
// 회차 · 분야 규모별 SharePoint 요청 수(J99 결정기록에 적은 숫자). 예전 60초마다는 회차가 6개면 Excel이 546개라 열 이름 기억(500개)을 넘어 Excel을 다시 모두 받았다
const J99_COUNTS = [
  { roundCount: 2, fieldCount: 30, beforeOpen: 498, beforePoll: 134, afterOpen: 3, afterPick: 123, afterPoll: 35 },
  { roundCount: 6, fieldCount: 30, beforeOpen: 1482, beforePoll: 1482, afterOpen: 3, afterPick: 123, afterPoll: 35 },
];
for (const expected of J99_COUNTS) {
  const { roundCount, fieldCount } = expected;
  test(`J99 요청 수(회차 ${roundCount}개 × 분야 ${fieldCount}개): 예전에는 화면을 열 때 모든 회차를 두 번 읽었고, 이제는 회차 이름만 읽고(3번) 고른 회차만 읽는다`, async () => {
    const perRound = 2 + fieldCount, excelPerRound = 1 + 3 * fieldCount;
    // 예전: 화면을 열면 회차 카드와 「고급」 도착 현황이 동시에 loadInboxRounds를 불렀다(둘 다 모든 회차)
    const before = inboxAtScale(roundCount, fieldCount);
    await Promise.all([before.service.loadInboxRounds(), before.service.loadInboxRounds()]);
    const beforeOpen = inboxUris(before);
    before.calls.length = 0;
    await Promise.all([before.service.loadInboxRounds(), before.service.loadInboxRounds()]);
    const beforePoll = inboxUris(before);
    // 이제: 화면을 열면 회차 이름만, 회차를 고르면 그 회차만, 60초마다 회차 이름 + 고른 회차만
    const after = inboxAtScale(roundCount, fieldCount);
    const index = await after.service.listInboxRounds();
    const afterOpen = inboxUris(after);
    after.calls.length = 0;
    const picked = await after.service.loadInboxRound(index.roundKeys[0]);
    const afterPick = inboxUris(after);
    after.calls.length = 0;
    await after.service.listInboxRounds();
    await after.service.loadInboxRound(index.roundKeys[0]);
    const afterPoll = inboxUris(after);
    const counts = { roundCount, fieldCount, beforeOpen: beforeOpen.length, beforePoll: beforePoll.length, afterOpen: afterOpen.length, afterPick: afterPick.length, afterPoll: afterPoll.length };

    assert.deepEqual(counts, expected);
    assert.deepEqual(clone(index.roundKeys), recentRoundKeys(roundCount), "최근 회차가 앞");
    assert.equal(picked.files.length, 1 + 4 * fieldCount);
    assert.equal(afterOpen.length, 3, "원천 파일 · 원천 하위 폴더 · 미분류 — 회차 폴더 안은 열지 않는다");
    assert.deepEqual(roundsTouched(afterOpen), [], "열 때 어느 회차 폴더도 읽지 않는다");
    assert.deepEqual(roundsTouched(afterPick), [index.roundKeys[0]], "고른 회차만 읽는다");
    assert.equal(afterPick.length, perRound + excelPerRound, "고른 회차: 분야 폴더 목록 · 회차 폴더 파일 · 분야마다 목록 1번 + 처음 보는 Excel 열 이름");
    assert.equal(afterPoll.length, 3 + perRound, "60초마다: 회차 이름 3번 + 고른 회차 목록(바뀌지 않은 Excel은 다시 받지 않는다)");
    assert.deepEqual(roundsTouched(afterPoll), [index.roundKeys[0]]);
    assert.equal(beforeOpen.length, 2 * (3 + roundCount * perRound) + 2 * roundCount * excelPerRound, "예전 열 때: 두 곳이 동시에 모든 회차 목록과 Excel을 읽었다");
    assert.ok(beforePoll.length >= 2 * (3 + roundCount * perRound), "예전 60초마다: 모든 회차 목록을 두 번(+ 기억을 넘으면 Excel 전부)");
    assert.equal(roundsTouched(beforePoll).length, roundCount);
  });
}

test("동시 편집: 편집을 시작할 때 본 버전과 서버 버전이 다르면 「다른 사람이 먼저 수정함」으로 거부하고 쓰지 않는다 (검토 B#3)", async () => {
  const h = harness(); const { runId } = seedPublished(h);
  const snapshot = await h.service.loadSnapshot("2030-1");
  const candidate = snapshot.candidates[0];
  const seen = snapshot.diagnosticVersions[candidate.id];
  assert.equal(seen, '"1"');
  h.bump(h.tables.CONTOSO_Diagnostics[0]);
  const before = JSON.stringify(h.tables.CONTOSO_Diagnostics[0]);
  candidate.aiSummaryComment = "검수자가 고친 진단입니다.";
  await assert.rejects(h.service.saveReview("2030-1", runId, candidate, true, seen), /다른 사람이 먼저 수정함[\s\S]*편집 버리기/);
  await assert.rejects(h.service.saveReview("2030-1", runId, candidate, true, null), /다른 사람이 먼저 수정함/, "행이 있는데 없던 것으로 본 편집도 거부");
  assert.equal(JSON.stringify(h.tables.CONTOSO_Diagnostics[0]), before);
  const next = await h.service.saveReview("2030-1", runId, candidate, true, '"2"');
  assert.equal(next, '"3"', "저장 뒤 다시 읽은 새 버전을 돌려준다");
  assert.equal(h.tables.CONTOSO_Diagnostics[0].Status, "Confirmed");
});
test("동시 편집 규칙: 행이 없던 사람은 null 또는 auto-<지금 실행>만 맞고, 버전을 넘기지 않은 옛 호출은 검사하지 않는다", () => {
  const h = harness();
  const same = h.service.sameDiagnosticVersion;
  assert.equal(same("run-a", null, null), true);
  assert.equal(same("run-a", null, "auto-run-a"), true);
  assert.equal(same("run-a", null, "auto-run-b"), false);
  assert.equal(same("run-a", '"2"', "auto-run-a"), false);
  assert.equal(same("run-a", '"2"', '"2"'), true);
  assert.equal(same("run-a", '"3"', '"2"'), false);
  assert.equal(same("run-a", '"3"', undefined), true);
});
test("첫 저장(POST)이 동시에 둘 생기면 늦게 생긴 내 행만 지우고 거부한다, 먼저 생겼으면 그대로 둔다 (검토 B#4)", async () => {
  const other = { RunId: "", BatchKey: "2030-1", EmployeeId: "", Status: "Draft", DiagnosticJSON: "{}", "odata.etag": '"1"' };
  const deletes = [];
  const late = fileHarness(undefined, { intercept(name, p, { tables }) {
    if (name !== "HttpRequest") return;
    const http = p.parameters;
    if (http.method === "POST" && /CONTOSO_Diagnostics'\)\/items$/.test(http.uri)) {
      const posted = JSON.parse(http.body);
      tables.CONTOSO_Diagnostics.push({ ...other, RunId: posted.RunId, EmployeeId: posted.EmployeeId, Id: tables.CONTOSO_Diagnostics.length + 1 });
    }
    if (http.headers?.["X-HTTP-Method"] === "DELETE") {
      const rowId = Number(http.uri.match(/items\((\d+)\)/)[1]);
      const rows = tables.CONTOSO_Diagnostics; const at = rows.findIndex(r => r.Id === rowId);
      assert.equal(http.headers["IF-MATCH"], rows[at]["odata.etag"]);
      deletes.push(rowId); rows.splice(at, 1);
      return { success: true, data: { statusCode: 204, body: "" } };
    }
  } });
  const person = (await late.service.loadSnapshot("2030-1")).candidates[0];
  await assert.rejects(late.service.saveReview("2030-1", late.runId, person, false, null), /다른 사람이 먼저 수정함/);
  assert.deepEqual(deletes, [2], "내 행(늦은 Id)만 지운다");
  assert.equal(late.tables.CONTOSO_Diagnostics.length, 1);
  assert.equal(late.tables.CONTOSO_Diagnostics[0].Id, 1, "먼저 생긴 남의 행은 남긴다");

  let posted = false;
  const early = fileHarness(undefined, { intercept(name, p, { tables }) {
    if (name !== "HttpRequest") return;
    const http = p.parameters;
    if (http.method === "POST" && /CONTOSO_Diagnostics'\)\/items$/.test(http.uri)) posted = true;
    else if (posted && http.method === "GET" && http.uri.includes("CONTOSO_Diagnostics") && tables.CONTOSO_Diagnostics.length === 1) {
      const mine = tables.CONTOSO_Diagnostics[0];
      tables.CONTOSO_Diagnostics.push({ ...other, RunId: mine.RunId, EmployeeId: mine.EmployeeId, Id: 9 });
    }
    assert.notEqual(http.headers?.["X-HTTP-Method"], "DELETE", "먼저 생긴 내 행도, 남의 행도 지우지 않는다");
  } });
  const first = (await early.service.loadSnapshot("2030-1")).candidates[0];
  assert.equal(await early.service.saveReview("2030-1", early.runId, first, false, null), '"1"');
  assert.deepEqual(early.tables.CONTOSO_Diagnostics.map(r => r.Id), [1, 9]);
});
test("첫 저장 POST가 Title 고유 값 때문에 서버에서 거부되면, 그사이 생긴 행을 보고 「다른 사람이 먼저 수정함」으로 알린다", async () => {
  const h = fileHarness(undefined, { intercept(name, p, { tables }) {
    if (name !== "HttpRequest") return;
    const http = p.parameters;
    if (http.method === "POST" && /CONTOSO_Diagnostics'\)\/items$/.test(http.uri)) {
      const posted = JSON.parse(http.body);
      tables.CONTOSO_Diagnostics.push({ Id: 1, Title: posted.Title, RunId: posted.RunId, BatchKey: posted.BatchKey, EmployeeId: posted.EmployeeId,
        Status: "Draft", DiagnosticJSON: "{}", "odata.etag": '"1"' });
      return { success: true, data: { statusCode: 500, body: "SPDuplicateValuesFoundException" } };
    }
  } });
  const person = (await h.service.loadSnapshot("2030-1")).candidates[0];
  await assert.rejects(h.service.saveReview("2030-1", h.runId, person, false, null), /다른 사람이 먼저 수정함/);
  assert.equal(h.tables.CONTOSO_Diagnostics.length, 1);
  const lonely = fileHarness(undefined, { intercept(name, p) {
    if (name === "HttpRequest" && p.parameters.method === "POST" && /CONTOSO_Diagnostics'\)\/items$/.test(p.parameters.uri)) return { success: true, data: { statusCode: 503, body: "busy" } };
  } });
  const other = (await lonely.service.loadSnapshot("2030-1")).candidates[0];
  await assert.rejects(lonely.service.saveReview("2030-1", lonely.runId, other, false, null), error => !/다른 사람이 먼저 수정함/.test(error.message), "행이 생기지 않았으면 원래 오류를 그대로 보인다");
});
test("CONTOSO_Diagnostics Title(실행:사람)은 고유 값이다: 스키마에 적혀 있고 provision_sharepoint.js가 모든 CONTOSO 목록 Title에 고유 값을 건다", () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const schema = JSON.parse(readFileSync(resolve(root, "backend/sharepoint_schema.json"), "utf8"));
  assert.equal(schema.lists.find(l => l.title === "CONTOSO_Diagnostics").uniqueTitle, "RunId:EmployeeId");
  const provision = readFileSync(resolve(root, "backend/provision_sharepoint.js"), "utf8");
  assert.match(provision, /template === 100 && !existing\.get\("Title"\)\?\.EnforceUniqueValues[\s\S]{0,200}EnforceUniqueValues: true/);
  assert.match(readFileSync(resolve(root, "src/data/sharepoint.ts"), "utf8"), /post\("CONTOSO_Diagnostics", \{ Title: `\$\{runId\}:\$\{candidate\.id\}`/);
});
// ── 스킬 수는 분야 정의 파일을 따른다: 실데이터 SW(WEB)은 5개(A~E), SW(APP)은 4개. A~D만 받던 읽기 검증 때문에 「읽지 못함: 스킬 형식 오류」가 났다 ──
const addFifthSkill = candidate => {
  const base = candidate.skills[candidate.skills.length - 1];
  candidate.skills.push({ ...clone(base), code: "E", title: "다섯 번째 핵심스킬", level: "집중 보완", aiComment: "다섯 번째 스킬 진단입니다." });
};
test("스킬 5개(A~E) 결과: 파일 저장(files-v1) 결과도, 목록 저장 결과도 읽고 다섯 스킬을 그대로 넘긴다", async () => {
  const h = fileHarness(undefined, { prepare: addFifthSkill });
  const snapshot = await h.service.loadSnapshot("2030-1");
  assert.deepEqual(Array.from(snapshot.candidates[0].skills, s => s.code), ["A", "B", "C", "D", "E"]);
  assert.equal(snapshot.candidates[0].skills[4].title, "다섯 번째 핵심스킬");
  const listed = harness(); seedPublished(listed, addFifthSkill);
  const fromList = await listed.service.loadSnapshot("2030-1");
  assert.deepEqual(Array.from(fromList.candidates[0].skills, s => s.code), ["A", "B", "C", "D", "E"]);
});
test("스킬 코드는 대문자 한 글자(A~Z)이고 한 사람 안에서 겹치지 않아야 한다", () => {
  const { parseCandidate } = harness().service;
  const candidate = clone(harness().load("src/data/store.ts").DEFAULT_CANDIDATES["2026-1"][0]);
  const withCodes = codes => ({ ...candidate, skills: codes.map((code, i) => ({ ...clone(candidate.skills[i % candidate.skills.length]), code })) });
  assert.equal(parseCandidate(withCodes(["A", "B", "C", "D", "E", "F"])).skills.length, 6);
  for (const codes of [["A", "b"], ["A", "AA"], ["A", "A"]]) assert.throws(() => parseCandidate(withCodes(codes)), /스킬 형식 오류/);
  for (const codes of [["A", ""], ["A", 5]]) assert.throws(() => parseCandidate(withCodes(codes)), /code/);
});
