// SharePoint 읽기 속도 측정용 가짜 세계. CDX 시험 사이트(Contoso_Demo) 2026년 1차의 실제 모양을 본뜬다(2026-11 직접 조회):
//   분야 회차 25개 = 검수 대기(Review · 색인 B′ 방식 결과 파일) 22개 + 처리 실패(Failed) 3개, 분야당 1~22명, 실행마다 기록 1~9줄.
// 연결 도구(HttpRequest) 요청마다 지연(latencyMs)을 두고 요청 수 · 종류 · 동시 수를 센다. 실제 앱 코드(sharepoint.ts 등)를 그대로 읽는다.
// 시험(tests/readSpeed.test.mjs)과 숫자 출력 스크립트(scripts/read_speed.mjs)가 함께 쓴다. 이름이 *.test.*가 아니라 npm test가 직접 돌리지 않는다.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import vm from "node:vm";
import { webcrypto, createHash } from "node:crypto";
import ts from "typescript";
import * as fflate from "fflate";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const environment = await import("../src/data/environment.ts");
const SITE = environment.SITE_URL;
const SITE_PATH = new URL(SITE).pathname;
const ROOT = `${SITE_PATH}/CONTOSO`;
const sha = text => createHash("sha256").update(text, "utf8").digest("hex");
const size = text => Buffer.byteLength(text, "utf8");
const clone = value => JSON.parse(JSON.stringify(value));

export const YEAR = 2026;
export const ROUND_KEY = `${YEAR}-1`;
// 실제 CDX의 분야 · 인원(검수 대기 22개). 실패 3개는 SW_BA_ON · ERP_FI · ERP_SD
export const REVIEW_FIELDS = [
  ["SW_WEB", 22], ["SW_APP", 6], ["SW_BA", 4], ["PM", 3], ["ERP_CO", 2], ["ERP_MM", 2], ["ERP_PP", 1], ["SEC_NETWORK", 2],
  ["SEC_PENTEST", 1], ["SEC_PCSERVER", 1], ["SEC_PRIVACY", 1], ["QA", 2], ["TA", 1], ["AA", 3], ["DBA_ORACLE", 2], ["DBA_MSSQL", 1],
  ["DA", 2], ["AI_LANGUAGE", 3], ["AI_VISION", 2], ["AI_MLOPS", 1], ["DS", 2], ["DE", 3],
];
export const FAILED_FIELDS = ["SW_BA_ON", "ERP_FI", "ERP_SD"];
const PER_CHUNK = 10;
const INPUT_HASH = "a".repeat(64);
const PLAN_HASH = "b".repeat(64);
const runIdOf = n => `${String(n).padStart(8, "0")}-2222-4333-8444-555555555555`;

/** 응시자 한 명(CandidateRecord 검사를 통과하는 모양). 문항은 스킬마다 하나 */
function person(template, key, index) {
  const id = `P${sha(`${key}-${index}`).slice(0, 16)}`;
  const skills = template.skills.map(skill => ({ ...clone(skill) }));
  const questions = skills.map(skill => ({ key: `q-${skill.code}`, track: template.track, skill: skill.title, title: `${skill.title} 문항`, max: 5 }));
  let correct = 0;
  const responses = questions.map((q, i) => {
    const right = (index + i) % 3 !== 0;
    if (right) correct += 1;
    return { employeeId: id, questionKey: q.key, earned: right ? 5 : 0, correct: right };
  });
  const review = index % 3 === 0 ? { required: true, reasons: [{ code: "MISSING_VIBE_STATUS", kind: "data", detail: "측정용" }] } : { required: false, reasons: [] };
  const candidate = { ...clone(template), id, email: `${id.toLowerCase()}@example.com`, name: `응시자 ${index}`, skills,
    totalQuestions: questions.length, correctQuestionsCount: correct, review, yearlyTrend: [] };
  const evidence = skills.map(skill => ({ employeeId: id, track: template.track, skill: skill.title, questions: [{ questionKey: `q-${skill.code}` }] }));
  const draft = { employeeId: id, summary: `요약 ${index}입니다.`, strengths: ["실제 근거 기반 강점입니다."], weaknesses: ["실제 근거 기반 보완점입니다."],
    skills: skills.map(skill => ({ title: skill.title, comment: `${skill.title} 해설입니다.`, evidenceQuestionKeys: [`q-${skill.code}`] })) };
  return { candidate, responses, evidence, draft, questions };
}

/** 한 실행의 색인 방식(B′) 결과 파일. resultIndex.ts의 검사를 모두 통과한다 */
function publish(template, key, runId, count) {
  const people = Array.from({ length: count }, (_, i) => person(template, key, i));
  const questions = people[0].questions;
  const fields = { schemaVersion: "contoso-processing-v1", batchKey: key, runId, inputHash: INPUT_HASH, criteriaVersion: "demo", rulesVersion: null,
    completedStep: 3, status: "awaiting-diagnosis", manifest: [{ name: "01_응시자.xlsx", sha256: "c".repeat(64), bytes: 1234 }],
    validation: { employeeUnmatched: 0, questionUnmatched: 0, totalsMatch: true, rowCountsMatch: true } };
  const files = new Map();
  const put = (name, doc) => { const text = JSON.stringify(doc); files.set(name, text); return { name, bytes: size(text), sha256: sha(text) }; };
  const pad = (n, w) => String(n).padStart(w, "0");
  const common = [put("common.p01.json", { schemaVersion: "contoso-chunk-common-v1", runId, seq: 1, fields, questions })];
  const chunks = [];
  for (let from = 0, no = 1; from < count; from += PER_CHUNK, no += 1) {
    const slice = people.slice(from, from + PER_CHUNK);
    const ids = slice.map(p => p.candidate.id);
    const peopleFile = { ...put(`c${pad(no, 3)}.a1.people.p01.json`, { schemaVersion: "contoso-chunk-people-v1", runId, chunkNo: no, attempt: 1, seq: 1,
      candidates: slice.map(p => p.candidate), responses: slice.flatMap(p => p.responses), diagnosticEvidence: slice.flatMap(p => p.evidence) }), kind: "people", seq: 1, items: slice.length };
    const diagFile = { ...put(`c${pad(no, 3)}.a1.diag.p01.json`, { schemaVersion: "contoso-chunk-diag-v1", runId, chunkNo: no, attempt: 1, seq: 1,
      diagnostics: slice.map(p => p.draft) }), kind: "diagnostics", seq: 1, items: slice.length };
    const reviewTargetCount = slice.filter(p => p.candidate.review.required).length;
    const meta = put(`c${pad(no, 3)}.a1.meta.json`, { schemaVersion: "contoso-chunk-meta-v1", runId, childRunId: null, batchKey: key, chunkNo: no, attempt: 1,
      first: from + 1, last: from + slice.length, planSha256: PLAN_HASH, orderHash: "d".repeat(64), inputHash: INPUT_HASH, criteriaVersion: "demo", personKeys: ids,
      counts: { candidates: slice.length, responses: slice.reduce((n, p) => n + p.responses.length, 0), evidence: slice.reduce((n, p) => n + p.evidence.length, 0), diagnostics: slice.length },
      reviewTargetCount, reviewLimitCount: 0, textCheckFailed: 0, files: [peopleFile, diagFile], encoding: "json", maxFileBytes: 60000 });
    chunks.push({ no, attempt: 1, first: from + 1, last: from + slice.length, candidateCount: slice.length, reviewTargetCount, reviewLimitCount: 0, meta, files: [peopleFile, diagFile] });
  }
  const all = [...common, ...chunks.flatMap(c => [c.meta, ...c.files])];
  files.set("result-index.json", JSON.stringify({ schemaVersion: "contoso-result-index-v2", runId, batchKey: key, inputHash: INPUT_HASH, planSha256: PLAN_HASH,
    criteriaVersion: "demo", headcount: count, chunkCount: chunks.length, common: { files: common }, chunks,
    summary: { candidateCount: count, reviewTargetCount: chunks.reduce((n, c) => n + c.reviewTargetCount, 0), reviewLimitCount: 0, totalBytes: all.reduce((n, f) => n + f.bytes, 0) } }));
  // 실제 실행 폴더에도 있는 파일(앱은 읽지 않는다)
  files.set("plan.json", "{}");
  files.set("contoso-rules.json.bin", "{}");
  return { files, ids: people.filter(p => p.candidate.review.required).map(p => p.candidate.id) };
}

/**
 * 측정용 세계를 만든다. latencyMs: 요청 하나의 지연(실제 CDX 연결 도구 ≈ 2,000ms를 축소한 값).
 * 돌려주는 load(path)로 앱 모듈을 읽는다(같은 세계 · 같은 캐시를 나눠 쓴다).
 */
export function createWorld({ latencyMs = 20 } = {}) {
  const tables = { CONTOSO_Batches: [], CONTOSO_Runs: [], CONTOSO_Results: [], CONTOSO_Diagnostics: [], CONTOSO_QuestionBank: [], CONTOSO_Responses: [], CONTOSO_ValidationLogs: [] };
  const folders = new Map();
  const stats = { requests: 0, bytes: 0, inFlight: 0, peak: 0, kinds: new Map(), urls: new Map() };
  const reset = () => { stats.requests = 0; stats.bytes = 0; stats.peak = 0; stats.kinds.clear(); stats.urls.clear(); };
  const count = (kind, uri, bytes) => {
    stats.requests += 1;
    stats.bytes += bytes;
    stats.kinds.set(kind, (stats.kinds.get(kind) ?? 0) + 1);
    stats.urls.set(uri, (stats.urls.get(uri) ?? 0) + 1);
  };
  const sleep = ms => new Promise(done => setTimeout(done, ms));
  let modules;
  const client = { async executeAsync(request) {
    const { operationName, parameters } = request.connectorOperation;
    if (operationName !== "HttpRequest") throw new Error(`측정 세계는 읽기만 합니다: ${operationName}`);
    const p = parameters.parameters;
    if (p.method !== "GET") throw new Error(`측정 세계는 읽기만 합니다: ${p.method} ${p.uri}`);
    stats.inFlight += 1;
    stats.peak = Math.max(stats.peak, stats.inFlight);
    try {
      await sleep(latencyMs);
      return answer(p.uri);
    } finally { stats.inFlight -= 1; }
  } };
  function answer(uri) {
    const decoded = decodeURIComponent(uri);
    const folder = decoded.match(/GetFolderByServerRelativePath\(decodedurl='([^']+)'\)\/Files/);
    if (folder) {
      const files = folders.get(folder[1]);
      if (!files) { count("folder-list(404)", uri, 0); return { success: true, data: { statusCode: 404, body: "does not exist" } }; }
      const value = [...files].map(([name, text]) => ({ Name: name, ServerRelativeUrl: `${folder[1]}/${name}`, TimeLastModified: "2026-11-01T00:00:00Z", Length: String(size(text)) }));
      const body = { value };
      count("folder-list", uri, size(JSON.stringify(body)));
      return { success: true, data: { statusCode: 200, body } };
    }
    const file = decoded.match(/GetFileByServerRelativePath\(decodedurl='([^']+)\/([^'/]+)'\)\/\$value/);
    if (file) {
      const text = folders.get(file[1])?.get(file[2]);
      if (text === undefined) { count(`file-404:${file[2]}`, uri, 0); return { success: true, data: { statusCode: 404, body: "File Not Found." } }; }
      const kind = file[2] === "result-index.json" ? "file:index" : /\.(people|diag)\.p\d+\.json$/.test(file[2]) ? "file:part" : /meta\.json$/.test(file[2]) ? "file:meta" : /^common/.test(file[2]) ? "file:common" : `file:${file[2]}`;
      count(kind, uri, size(text));
      return { success: true, data: text };
    }
    const url = new URL(uri, `${SITE}/`);
    const match = url.pathname.match(/getbytitle\('([^']+)'\)\/items$/);
    if (!match) throw new Error(`알 수 없는 요청: ${uri}`);
    const rows = tables[match[1]];
    const filter = url.searchParams.get("$filter") ?? "";
    const clauses = filter ? filter.split(" or ") : [];
    const matches = row => !clauses.length || clauses.some(clause => {
      const eq = clause.match(/^(\w+) eq '((?:[^']|'')*)'$/);
      if (eq) return row[eq[1]] === eq[2].replaceAll("''", "'");
      const starts = clause.match(/^startswith\((\w+),'((?:[^']|'')*)'\)$/);
      if (starts) return typeof row[starts[1]] === "string" && row[starts[1]].startsWith(starts[2].replaceAll("''", "'"));
      throw new Error(`측정 세계가 모르는 조건: ${clause}`);
    });
    const select = url.searchParams.get("$select");
    const picked = rows.filter(matches).map(row => select ? Object.fromEntries(select.split(",").map(k => [k, row[k]]).filter(([, v]) => v !== undefined)) : clone(row));
    const body = { value: picked };
    count(`list:${match[1].replace("CONTOSO_", "")}`, uri, size(JSON.stringify(body)));
    return { success: true, data: { statusCode: 200, body } };
  }

  const cache = new Map();
  function load(path) {
    path = resolve(root, path);
    if (cache.has(path)) return cache.get(path);
    const exports = {};
    cache.set(path, exports);
    const code = ts.transpileModule(readFileSync(path, "utf8"), { compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.CommonJS } }).outputText;
    const require = specifier => {
      if (specifier === "@microsoft/managed-apps/data") return { getClient: () => client };
      if (specifier === "@microsoft/managed-apps/auth") return { getUser: async () => ({ objectId: "measure-user", tenantId: "measure-tenant" }) };
      if (specifier.includes("dataSources")) return { default: {} };
      if (specifier === "fflate") return fflate;
      if (specifier.endsWith(".json")) return JSON.parse(readFileSync(resolve(dirname(path), specifier), "utf8"));
      if (specifier.startsWith(".")) return load(resolve(dirname(path), specifier.endsWith(".ts") ? specifier : `${specifier}.ts`));
      throw new Error(`Unexpected import ${specifier}`);
    };
    vm.runInNewContext(code, { exports, require, URL, Uint8Array, ArrayBuffer, TextEncoder, TextDecoder, atob, crypto: webcrypto, setTimeout, clearTimeout, console }, { filename: path });
    return exports;
  }

  const template = load("src/data/store.ts").DEFAULT_CANDIDATES["2026-1"][0];
  let id = 0;
  let runNo = 0;
  const reasons = new Map();
  const addBatch = (key, status, activeRunId, pendingRunId) => tables.CONTOSO_Batches.push({ Id: ++id, Title: key, Year: YEAR, Round: 1,
    ExamDate: "2026-05-15T00:00:00Z", Status: status, ActiveRunId: activeRunId, PendingRunId: pendingRunId, "odata.etag": '"1"' });
  const addRun = (key, runId, status, extra) => tables.CONTOSO_Runs.push({ Id: tables.CONTOSO_Runs.length + 1, Title: runId, BatchKey: key, Status: status,
    SourceManifest: JSON.stringify([{ fileName: "01_응시자.xlsx", size: 1234, sha256: "c".repeat(64), serverRelativePath: `${ROOT}/원천/${key}/01_응시자.xlsx`, id: "src" }]),
    Created: "2026-11-01T00:00:00Z", "odata.etag": '"1"', ...extra });
  const addLogs = (key, runId, n) => {
    for (let i = 0; i < n; i += 1) tables.CONTOSO_ValidationLogs.push({ Id: tables.CONTOSO_ValidationLogs.length + 1, RunId: runId, BatchKey: key, Stage: 1 + (i % 4),
      Severity: i === n - 1 ? "Error" : "Info", Code: `STEP_${i}`, Detail: `기록 ${i} ${"·".repeat(80)}`, Created: "2026-11-01T00:00:00Z" });
  };
  for (const [slug, people] of REVIEW_FIELDS) {
    const key = `${ROUND_KEY}-${slug}`;
    const runId = runIdOf(++runNo);
    const { files, ids } = publish(template, key, runId, people);
    folders.set(`${ROOT}/${key}/${runId}`, files);
    reasons.set(key, ids);
    addBatch(key, "Review", runId, "");
    addRun(key, runId, "AwaitingReview", { Step: 4, ResultCount: people, ResultStorageVersion: "files-v1", CriteriaVersion: "demo" });
    addLogs(key, runId, 1 + (runNo % 9));
  }
  for (const slug of FAILED_FIELDS) {
    const key = `${ROUND_KEY}-${slug}`;
    const runId = runIdOf(++runNo);
    folders.set(`${ROOT}/${key}/${runId}`, new Map([["plan.json", "{}"]]));
    addBatch(key, "Failed", "", runId);
    addRun(key, runId, "Failed", { Step: 2, ResultCount: 0, RunError: "측정용 실패" });
    addLogs(key, runId, 5);
  }
  // 다른 연도 회차(실제 목록처럼 섞여 있다)
  for (let n = 0; n < 19; n += 1) addBatch(`2025-${1 + (n % 2)}-${REVIEW_FIELDS[n][0]}`, "Empty", "", "");

  const keys = tables.CONTOSO_Batches.filter(b => b.Title.startsWith(`${ROUND_KEY}-`)).map(b => b.Title);
  return { tables, folders, stats, reset, load, keys, reasons, SITE, ROOT };
}

/** 측정 결과 요약(요청 수 · 종류별 · 같은 주소를 두 번 이상 부른 수) */
export function summarize(stats) {
  const duplicates = [...stats.urls.values()].filter(n => n > 1).reduce((n, c) => n + c - 1, 0);
  return { requests: stats.requests, bytes: stats.bytes, peak: stats.peak, duplicates, kinds: Object.fromEntries([...stats.kinds].sort()) };
}
