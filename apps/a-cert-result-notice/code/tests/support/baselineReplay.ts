// 기준(기존 Python) 결과와 앱 안 처리의 파일 단위 대조 하니스.
// 원본·운영 규칙은 기준 회차 그대로 넣고, 진단은 AI 대신 기록된 진단(diag)을 그대로 돌려준다(정확성 기준 5번).
// 저장·Run 기록은 실제 모듈의 메모리 구현을 쓰고, 계산은 실제 변환·채점·산출물 엔진을 쓴다.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createRunLedger } from "../../src/engine/run/index.ts";
import { MemoryListStore } from "../../src/engine/run/memoryStore.ts";
import { createMemoryStore } from "../../src/engine/store/index.ts";
import { withTextCheckIgnored } from "../../src/engine/artifacts/index.ts";
import { createAppEngine, createComputeEngine, scoreWithEngine } from "../../src/pipeline/engine.ts";
import { buildRequest, defaultRefs, toModelOutput, toText, type DiagSource } from "../../src/pipeline/diagContract.ts";
import type { AgentCaller } from "../../src/pipeline/diagnosis.ts";
import type { ComputeEngine, Obj, SourceInput } from "../../src/pipeline/ports.ts";
import { startPipeline, type PipelineDeps, type PipelineOutcome } from "../../src/pipeline/runner.ts";
import { asyncSha, createFakeTimers, sha } from "./pipelineFakes.ts";
import { TARGET_FIELDS } from "../../src/engine/convert/standardNames.ts";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { readXlsxRows } from "../../src/data/xlsxHeaders.ts";
import { headerRowIndex } from "../../src/domain/headerMatch.ts";

const RULES_AFTER_RECORDS = ["ITEM_COUNT", "HIGHLIGHT_SKILL", "HIGHLIGHT_CONFLICT", "HIGHLIGHT_OVERPRAISE", "HIGHLIGHT_NO_EVIDENCE", "UNDETERMINED", "SENTENCE_COUNT"];

export const BASELINE_ROOT = process.env.CONTOSO_BASELINE_ROOT ?? "C:\\Contoso_Contoso\\이관묶음_B프라임";
export const P10_DIR = process.env.CONTOSO_P10_DIR ?? "C:\\Contoso_Contoso\\성능시험\\P10_보정전_원본";
// 기준 결과를 만든 옛 스킬 묶음의 기준표·핵심스킬 대체본(원본 폴더에 통합파일이 없어 변환이 이 사본을 썼다). 앱은 대체본을 쓰지 않으므로 이 대조에서만 넣는다
export const FALLBACK_DIR = process.env.CONTOSO_FALLBACKS ?? join(BASELINE_ROOT, "_zip8_cmp", "z9", "contoso-processing", "scripts");
export const SERVER_ROOT = "/sites/Contoso_Demo/CONTOSO";
export const CRITERIA = "DEMO-NOT-CUSTOMER-APPROVED-v1";

export interface BaselineCase {
  id: string;
  batchKey: string;
  /** 기준 결과 폴더(색인·계획·진단·운영 규칙 .bin이 있는 곳) */
  resultsDir: string;
  /** baseline_list.json의 tests[].id */
  listId: string;
}

export const BASELINE_CASES: BaselineCase[] = [
  { id: "30명", batchKey: "2099-1-PM", resultsDir: join(BASELINE_ROOT, "_baseline", "results", "2099-1-PM"), listId: "30명" },
  { id: "100명", batchKey: "2096-1-PM", resultsDir: join(BASELINE_ROOT, "_baseline", "results", "2096-1-PM"), listId: "100명 P=5" },
  { id: "BA 11명", batchKey: "2088-1-SW_BA", resultsDir: join(BASELINE_ROOT, "_baseline", "results", "2088-1-SW_BA"), listId: "BA 11명" },
  { id: "P10 100명", batchKey: "2089-1-PM", resultsDir: P10_DIR, listId: "P10 100명" },
];

interface ListedTest { id: string; batchKey: string; runId: string; inputFolder: string; sources: { name: string; localFile: string }[] }

const listPath = join(BASELINE_ROOT, "_baseline", "baseline_list.json");

export function baselineAvailable(item: BaselineCase): { ok: true } | { ok: false; reason: string } {
  if (!existsSync(listPath)) return { ok: false, reason: `기준 목록이 없습니다: ${listPath}` };
  if (!existsSync(join(item.resultsDir, "result-index.json"))) return { ok: false, reason: `기준 결과가 없습니다: ${item.resultsDir}` };
  const entry = listedTest(item);
  const missing = entry.sources.find(source => !existsSync(source.localFile));
  if (missing) return { ok: false, reason: `원본이 없습니다: ${missing.localFile}` };
  const fallback = ["criteria_fallback.xlsx", "core_skills_fallback.xlsx"].find(name => !existsSync(join(FALLBACK_DIR, name)));
  return fallback ? { ok: false, reason: `대체본이 없습니다: ${join(FALLBACK_DIR, fallback)}` } : { ok: true };
}

function listedTest(item: BaselineCase): ListedTest {
  const list = JSON.parse(readFileSync(listPath, "utf8")) as { tests: ListedTest[] };
  const found = list.tests.find(test => test.id === item.listId);
  if (!found) throw new Error(`baseline_list.json에 ${item.listId}가 없습니다.`);
  return found;
}

const read = (path: string): Uint8Array => new Uint8Array(readFileSync(path));
const json = (path: string): any => JSON.parse(readFileSync(path, "utf8"));

interface IndexedFile { name: string; bytes: number; sha256: string }

/** 기준 색인이 가리키는 파일(공통 + 구간) */
function indexedFiles(index: any): IndexedFile[] {
  const files: IndexedFile[] = [...index.common.files];
  for (const chunk of index.chunks) files.push(chunk.meta, ...chunk.files);
  return files;
}

export interface Mismatch { name: string; kind: "missing" | "size" | "sha256" | "baseline-bytes"; detail: string }

/**
 * 색인과 다르지만 원인이 앱이 아니라 기준 자료에 있는 경우.
 * - index-sha-typo: 앱 결과는 기준 폴더의 실제 파일과 바이트까지 같고, 기준 색인에 적힌 sha256만 옮겨 적다 틀렸다(에이전트가 해시를 받아 적던 때의 오류).
 * - evidence-order: 진단 파일이 evidenceQuestionKeys의 순서만 다르다(기준에서는 에이전트가 문항 해시 순서를 바꿔 적었고, 앱은 근거 목록의 정해진 순서로 조립한다. 집합은 같다).
 * - meta-of-explained: 위 두 경우의 파일을 가리키는 같은 구간의 meta(해당 파일의 sha256 항목만 다르다).
 * - target-fields-widened: 공통 파일의 notTaken에서, 기준을 만들 때는 변환 대상 분야가 아니어서 모든 묶음에 실렸던 신청 X(NOT_APPLIED) 사람이
 *   빠졌다. 실제 결과 파일 55세트(2026-11-03)로 그 분야(예: QA)가 변환 대상이 되어 이제 그 분야 묶음에만 싣는다. 그 사람들을 빼면 기준과 같다
 *   (변환 입력 05 · 08이 바뀌어 inputHash · planSha256 · 크기 · sha256만 따라 바뀐다).
 * - meta-of-widened: 위 경우에 inputHash · planSha256만 따라 바뀐 meta.
 * - judging-columns-added: 실제 결과 파일(2026-11-03) 인사 파일에 「주 직무 신청여부」 열이 있어 Case 판정 재료(Contoso 11/9 요청서 1-1)가
 *   candidates[].profile과 notTaken[](employeeNo · profile)에 더 실렸다. 그 키를 빼면 기준과 같다(변환 입력 04 · 05가 바뀌어 이어지는 값만 다르다).
 * - cert-bonus-columns: J98(Contoso 고객 담당자 11-18) 뒤로 자격증은 인사 파일의 가점 두 열로만 정한다. 기준(J98 전)은 자격명 · 취득일을 모두 실었으므로
 *   사람 파일 certificates에서 가점 인정 자격증만 남기고 취득일을 빼면 같다(가점 · 점수 · 등급은 그대로). 변환 입력 04 · 06이 바뀌어 이어지는 값만 다르다.
 */
export type ExplainedKind = "index-sha-typo" | "evidence-order" | "meta-of-explained" | "target-fields-widened" | "meta-of-widened" | "judging-columns-added" | "cert-bonus-columns";
export interface Explained { name: string; kind: ExplainedKind }

export interface BaselineRun {
  outcome: PipelineOutcome;
  runId: string;
  /** 기준 색인이 가리키는 파일 수 */
  expectedCount: number;
  /** 색인의 크기·sha256과 다른 파일(설명되는 것 포함) */
  mismatches: Mismatch[];
  /** 위 mismatches 중 기준 자료 쪽 원인으로 설명되는 것 */
  explained: Explained[];
  /** 설명되지 않는 불일치(있으면 안 된다) */
  unexplained: Mismatch[];
  /** result-index.json이 기준 색인과 같거나, 설명되는 파일의 sha256 항목만 다르다 */
  indexExplained: boolean;
  /** 색인과는 같지만 기준 폴더의 실제 파일 바이트와 다른 파일(기준 쪽 수집 문제) */
  baselineFileDiffs: Mismatch[];
  /** 앱이 만든 result-index.json과 기준 색인이 바이트까지 같은지 */
  indexIdentical: boolean;
  planIdentical: boolean;
  /** plan.json이 기준과 같거나, 분야가 넓어진 경우 이어지는 값만 다르다 */
  planExplained: boolean;
  calls: { count: number; retries: number; peopleLists: number[][] };
  files: Map<string, Uint8Array>;
  seededAttempts: Map<number, number>;
}

const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

/** evidenceQuestionKeys의 순서를 무시한 진단 파일 글 */
function diagWithoutEvidenceOrder(bytes: Uint8Array): string {
  const doc = JSON.parse(decode(bytes));
  for (const diagnostic of doc.diagnostics ?? []) for (const skill of diagnostic.skills ?? []) skill.evidenceQuestionKeys = [...skill.evidenceQuestionKeys].sort();
  return JSON.stringify(doc);
}

// 변환 대상 분야가 넓어져 바뀌는 변환 입력(05: NotApplied 시트, 08: ExpectedRows의 그 시트 행 수)
const WIDENED_INPUTS = new Set(["05_신청정보_과거성적.xlsx", "08_운영기준표.xlsx"]);
// 위 입력에서 이어져 값만 바뀌는 항목
const DERIVED_KEYS = new Set(["inputHash", "planSha256", "totalBytes"]);

/** 두 JSON이 같은지. 다만 DERIVED_KEYS와, 이름이 names에 든 파일 항목의 sha256 · bytes는 달라도 된다 */
function sameExceptDerived(base: any, got: any, names: Set<string>, owner = ""): boolean {
  if (base === null || got === null || typeof base !== "object" || typeof got !== "object") return base === got;
  if (Array.isArray(base) !== Array.isArray(got)) return false;
  const keys = Object.keys(base);
  if (keys.length !== Object.keys(got).length || keys.some((key, i) => Object.keys(got)[i] !== key)) return false;
  const name = typeof base.name === "string" ? base.name : owner;
  return keys.every((key) => {
    if (DERIVED_KEYS.has(key)) return typeof base[key] === typeof got[key];
    if ((key === "sha256" || key === "bytes") && names.has(name)) return typeof base[key] === typeof got[key];
    return sameExceptDerived(base[key], got[key], names, name);
  });
}

// Case 판정 재료 키(src/engine/score/process.ts PROFILE_COLUMNS 끝 7개)와 판정 재료가 실려 바뀌는 변환 입력(04: hr 시트, 05: NotApplied 시트)
const JUDGING_PROFILE_KEYS = ["경력경로", "주기술분야", "주직무신청여부", "25년기술분야", "25년세부분야", "25년등급", "응시분야", "25년점수", "25년응시"];
const JUDGING_INPUTS = new Set(["04_GHR인사.xlsx", ...WIDENED_INPUTS]);
// J98: 인사 파일의 가점 두 열로만 자격증을 정하므로 변환 입력 04(인사) · 06(자격증)이 늘 바뀐다
const CERT_INPUTS = ["04_GHR인사.xlsx", "06_GHR자격증.xlsx"];
const withCertInputs = (names: Set<string>) => new Set([...names, ...CERT_INPUTS]);

/** J98 전 기준의 자격증 목록을 J98 모양으로: 가점 인정 자격증만, 취득일 없이(J98은 인사 파일 「가점 반영 자격증」 이름만 싣는다) */
function withJ98Certificates(doc: any): any {
  const copy = JSON.parse(JSON.stringify(doc));
  for (const candidate of copy.candidates ?? []) {
    if (!Array.isArray(candidate.certificates)) continue;
    candidate.certificates = candidate.certificates.filter((cert: Obj) => cert.recognized).map(({ acquiredDate: _, ...cert }: Obj) => cert);
  }
  return copy;
}

/** 사람 파일이 J98 자격증 모양(과 판정 재료 키)만 다른지. 가점 · 점수 · 등급은 그대로여야 한다 */
function peopleCertBonusOnly(baseline: Uint8Array, got: Uint8Array): boolean {
  const base = JSON.parse(decode(baseline));
  const { doc } = withoutJudging(JSON.parse(decode(got)), base);
  return JSON.stringify(doc) === JSON.stringify(withJ98Certificates(base));
}

/**
 * 판정 재료 키를 뺀 사본과, 뺀 것이 있었는지. 판정 재료가 실린 사람의 리더 값(profile.리더여부 · leader)은
 * 1-1 A3(리더 = 경력경로 Manager)으로 바뀌므로 기준 쪽 값으로 맞춰 놓고 비교한다
 */
function withoutJudging(doc: any, base: any = {}): { doc: any; stripped: boolean } {
  const copy = JSON.parse(JSON.stringify(doc));
  let stripped = false;
  const baseCandidates = new Map<string, any>((base.candidates ?? []).map((entry: any) => [entry.id, entry]));
  const baseNotTaken = new Map<string, any>((base.notTaken ?? []).map((entry: any) => [entry.email, entry]));
  for (const candidate of copy.candidates ?? []) {
    if (candidate.profile && "주직무신청여부" in candidate.profile && "리더여부" in candidate.profile) {
      const before = baseCandidates.get(candidate.id)?.profile;
      if (before && "리더여부" in before) candidate.profile["리더여부"] = before["리더여부"];
    }
    for (const key of JUDGING_PROFILE_KEYS) if (candidate.profile && key in candidate.profile) { delete candidate.profile[key]; stripped = true; }
  }
  for (const entry of copy.notTaken ?? []) {
    if (entry.profile && "주직무신청여부" in entry.profile) {
      if (baseNotTaken.has(entry.email)) entry.leader = baseNotTaken.get(entry.email).leader;
      delete entry.profile; delete entry.employeeNo; stripped = true;
    }
  }
  return { doc: copy, stripped };
}

/** 사람 파일이 판정 재료 키만 더해졌는지 */
function peopleJudgingAdded(baseline: Uint8Array, got: Uint8Array): boolean {
  const base = JSON.parse(decode(baseline));
  const { doc, stripped } = withoutJudging(JSON.parse(decode(got)), base);
  return stripped && JSON.stringify(doc) === JSON.stringify(base);
}

/** 공통 파일이 판정 재료 키만 더해졌는지(변환 대상 분야가 넓어지지 않은 경우). 미응시자가 없으면 변환 입력 04 · 05의 해시만 다르다 */
function commonJudgingAdded(baseline: Uint8Array, got: any): boolean {
  const base = JSON.parse(decode(baseline));
  const { doc } = withoutJudging(got, base);
  return sameExceptDerived(base, doc, withCertInputs(JUDGING_INPUTS));
}

/** 기준 공통 파일에서, 지금은 변환 대상 분야가 되어 그 분야 묶음에만 실리는 신청 X 사람을 빼면 앱 결과와 같은지(판정 재료 키는 빼고 본다) */
function commonWidened(baseline: Uint8Array, got: any): boolean {
  const doc = JSON.parse(decode(baseline));
  const { doc: mine, stripped } = withoutJudging(got, doc);
  const own = new Set((mine.notTaken ?? []).map((entry: { track: string }) => entry.track));
  const before = (doc.notTaken ?? []).length;
  doc.notTaken = (doc.notTaken ?? []).filter((entry: { reason: string; track: string }) =>
    !(entry.reason === "NOT_APPLIED" && TARGET_FIELDS.includes(entry.track) && !own.has(entry.track)));
  return doc.notTaken.length < before && sameExceptDerived(doc, mine, withCertInputs(stripped ? JUDGING_INPUTS : WIDENED_INPUTS));
}

function explainMismatches(mismatches: Mismatch[], files: Map<string, Uint8Array>, resultsDir: string): { explained: Explained[]; unexplained: Mismatch[] } {
  const explained: Explained[] = [];
  const pending: Mismatch[] = [];
  const diskOf = (name: string): Uint8Array | undefined => (existsSync(join(resultsDir, name)) ? read(join(resultsDir, name)) : undefined);
  // 판정 재료가 실려 공통 파일이 커지면 미응시자 목록이 다음 쪽(기준에 없는 common.pNN)으로 넘친다. 그 쪽들을 이어 붙여 본다
  const commonOf = (name: string, got: Uint8Array): any => {
    const doc = JSON.parse(decode(got));
    for (const [extra, bytes] of [...files].filter(([key]) => /^common\.p\d+\.json$/.test(key) && key > name && !diskOf(key)).sort(([a], [b]) => a.localeCompare(b))) {
      const page = JSON.parse(decode(bytes));
      doc.notTaken = [...(doc.notTaken ?? []), ...(page.notTaken ?? [])];
      if ((page.questions ?? []).length) doc.questions = [...(doc.questions ?? []), ...page.questions];
    }
    return doc;
  };
  for (const mismatch of mismatches) {
    const got = files.get(mismatch.name);
    const disk = diskOf(mismatch.name);
    if (!got || !disk) { pending.push(mismatch); continue; }
    if (got.byteLength === disk.byteLength && sha(got) === sha(disk)) explained.push({ name: mismatch.name, kind: "index-sha-typo" });
    else if (/\.diag\.p\d+\.json$/.test(mismatch.name) && diagWithoutEvidenceOrder(got) === diagWithoutEvidenceOrder(disk)) explained.push({ name: mismatch.name, kind: "evidence-order" });
    else if (/^common\.p\d+\.json$/.test(mismatch.name) && commonWidened(disk, commonOf(mismatch.name, got))) explained.push({ name: mismatch.name, kind: "target-fields-widened" });
    else if (/^common\.p\d+\.json$/.test(mismatch.name) && commonJudgingAdded(disk, commonOf(mismatch.name, got))) explained.push({ name: mismatch.name, kind: "judging-columns-added" });
    else if (/\.people\.p\d+\.json$/.test(mismatch.name) && peopleJudgingAdded(disk, got)) explained.push({ name: mismatch.name, kind: "judging-columns-added" });
    else if (/\.people\.p\d+\.json$/.test(mismatch.name) && peopleCertBonusOnly(disk, got)) explained.push({ name: mismatch.name, kind: "cert-bonus-columns" });
    else pending.push(mismatch);
  }
  // 설명된 파일을 가리키는 같은 구간·시도의 meta
  const unexplained: Mismatch[] = [];
  const explainedNames = new Set(explained.map(entry => entry.name));
  const widened = explained.some(entry => entry.kind === "target-fields-widened" || entry.kind === "judging-columns-added" || entry.kind === "cert-bonus-columns");
  for (const mismatch of pending) {
    const match = /^(c\d+\.a\d+)\.meta\.json$/.exec(mismatch.name);
    const got = files.get(mismatch.name);
    const disk = diskOf(mismatch.name);
    let ok = false;
    if (match && got && disk) {
      const gotMeta = JSON.parse(decode(got));
      const diskMeta = JSON.parse(decode(disk));
      for (const file of gotMeta.files ?? []) {
        if (!explainedNames.has(file.name)) continue;
        const counterpart = (diskMeta.files ?? []).find((candidate: { name: string }) => candidate.name === file.name);
        if (counterpart) file.sha256 = counterpart.sha256;
      }
      ok = JSON.stringify(gotMeta) === JSON.stringify(diskMeta) && (gotMeta.files ?? []).some((file: { name: string }) => explainedNames.has(file.name));
    }
    if (ok) explained.push({ name: mismatch.name, kind: "meta-of-explained" });
    else if (match && got && disk && widened && sameExceptDerived(JSON.parse(decode(disk)), JSON.parse(decode(got)), explainedNames)) {
      explained.push({ name: mismatch.name, kind: "meta-of-widened" });
    }
    else unexplained.push(mismatch);
  }
  return { explained, unexplained };
}

/** 설명되는 파일의 sha256 항목만 맞춰 놓고 나머지가 기준 색인과 같은지(분야가 넓어진 경우는 이어지는 값도 달라도 된다) */
function sameIndexExceptSha(got: any, baseline: any, explainedNames: Set<string>, widened: boolean): boolean {
  if (widened) return sameExceptDerived(baseline, got, explainedNames);
  const copy = JSON.parse(JSON.stringify(got));
  const baselineByName = new Map<string, IndexedFile>(indexedFiles(baseline).map(file => [file.name, file]));
  for (const entry of indexedFiles(copy)) {
    const counterpart = baselineByName.get(entry.name);
    if (explainedNames.has(entry.name) && counterpart) entry.sha256 = counterpart.sha256;
  }
  return JSON.stringify(copy) === JSON.stringify(baseline);
}

const BONUS_FLAG = "자격증 가점 여부";
const BONUS_NAMES = "가점 반영 자격증";
const colName = (index: number) => { let name = ""; for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name; return name; };
const esc = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** 기준이 인정한 자격증(사람 파일 certificates의 recognized)을 이메일별로 모은다 */
function recognizedByEmail(resultsDir: string, index: any): Map<string, string[]> {
  const byEmail = new Map<string, string[]>();
  for (const chunk of index.chunks) for (const file of chunk.files as (IndexedFile & { kind: string })[]) {
    if (!/\.people\.p\d+\.json$/.test(file.name) || !existsSync(join(resultsDir, file.name))) continue;
    for (const candidate of json(join(resultsDir, file.name)).candidates ?? []) {
      const names = (candidate.certificates ?? []).filter((cert: Obj) => cert.recognized).map((cert: Obj) => String(cert.name));
      if (names.length) byEmail.set(String(candidate.email).toLowerCase(), names);
    }
  }
  return byEmail;
}

/**
 * J98 전 인사 파일(자격명 · 취득일로 가점을 판정하던 모의 파일)에 J98의 두 열을 붙인다. 기준이 인정한 자격증이 있는 사람은 O와 그 이름들(;),
 * 나머지는 빈칸. 두 열이 이미 있으면 그대로 둔다. 같은 사람이 여러 행이면 행마다 같은 값을 적는다(변환은 이메일로 모은다)
 */
export function withBonusColumns(bytes: Uint8Array, recognized: Map<string, string[]>): Uint8Array {
  const { rows } = readXlsxRows(bytes);
  const header = rows[headerRowIndex(rows.map(row => row.cells))];
  if (!header || header.cells.some(cell => cell === BONUS_NAMES)) return bytes;
  const emailAt = header.cells.findIndex(cell => cell.replace(/\s/g, "") === "전자메일주소" || cell === "이메일");
  if (emailAt < 0) throw new Error("기준 인사 파일에서 이메일 열을 찾지 못했습니다.");
  const flagAt = header.cells.length, namesAt = flagAt + 1;
  const extra = new Map<number, [string, string]>([[header.row, [BONUS_FLAG, BONUS_NAMES]]]);
  for (const row of rows) {
    if (row.row <= header.row) continue;
    const names = recognized.get((row.cells[emailAt] ?? "").toLowerCase());
    if (names) extra.set(row.row, ["O", names.join("; ")]);
  }
  const files = unzipSync(bytes);
  const path = Object.keys(files).filter(name => /^xl\/worksheets\/sheet\d+\.xml$/.test(name)).sort()[0];
  const noSpans = (attrs: string) => attrs.replace(/\bspans="[^"]*"/, "");
  const sheet = strFromU8(files[path]).replace(/<row\b([^>]*?)\br="(\d+)"([^>]*?)(?<!\/)>([\s\S]*?)<\/row>/g, (whole, a: string, r: string, b: string, body: string) => {
    const values = extra.get(Number(r));
    if (!values) return whole;
    const add = values.map((value, k) => `<c r="${colName(k ? namesAt : flagAt)}${r}" t="inlineStr"><is><t xml:space="preserve">${esc(value)}</t></is></c>`).join("");
    return `<row${noSpans(a)}r="${r}"${noSpans(b)}>${body}${add}</row>`;
  }).replace(/<dimension\b[^>]*\/>/, "");
  files[path] = strToU8(sheet);
  return zipSync(files);
}

export interface RunOptions {
  /** 한 번에 보내는 사람 수(기본 10: 한 구간 = 한 호출). 운영 값(5)을 시험하려면 5 */
  diagCallSize?: number;
  diagConcurrency?: number;
  concurrency?: number;
  /** 기준 규칙 대신 쓸 규칙 파일. 기준과 다른 규칙으로 처리가 끝까지 가는지만 볼 때 쓴다(파일 대조 결과는 의미가 없다) */
  rulesBytes?: Uint8Array;
}

export async function runBaselineCase(item: BaselineCase, options: RunOptions = {}): Promise<BaselineRun> {
  const entry = listedTest(item);
  const indexBytes = read(join(item.resultsDir, "result-index.json"));
  const index = JSON.parse(new TextDecoder().decode(indexBytes));
  const runId: string = index.runId;
  if (entry.runId !== runId) throw new Error(`색인의 runId(${runId})가 목록(${entry.runId})과 다릅니다.`);
  const rulesBytes = options.rulesBytes ?? read(join(item.resultsDir, "contoso-rules.json.bin"));

  const recognized = recognizedByEmail(item.resultsDir, index);
  const sources: SourceInput[] = entry.sources.map(source => {
    const original = read(source.localFile);
    // J98: 기준 인사 파일에는 자격증 가점 두 열이 없다. 기준이 인정한 자격증으로 두 열을 붙여 같은 가점이 나오게 한다
    const bytes = /인사기본사항/.test(source.name) ? withBonusColumns(original, recognized) : original;
    return { name: source.name, path: `${entry.inputFolder}/${source.name}`, size: bytes.byteLength, sha256: sha(bytes), bytes };
  });

  // 기준에서 구간별로 기록된 진단(색인이 가리키는 시도의 diag 파일)
  const recorded = new Map<number, Map<string, Obj>>();
  const seededAttempts = new Map<number, number>();
  const seeds: { name: string; bytes: Uint8Array }[] = [];
  for (const chunk of index.chunks) {
    const diagFile = chunk.files.find((file: IndexedFile & { kind: string }) => file.kind === "diagnostics");
    if (!diagFile) throw new Error(`c${chunk.no}에 진단 파일이 없습니다.`);
    const byId = new Map<string, Obj>();
    for (const diagnostic of json(join(item.resultsDir, diagFile.name)).diagnostics as Obj[]) byId.set(diagnostic.employeeId, diagnostic);
    recorded.set(chunk.no, byId);
    // 기준이 재시도(a2 이상)로 끝난 구간은 앞선 시도의 조각 파일이 저장소에 남아 있던 상태에서 다시 만든 것이다. 같은 상태를 만들어 준다
    if (chunk.attempt > 1) {
      seededAttempts.set(chunk.no, chunk.attempt);
      const prefix = `c${String(chunk.no).padStart(3, "0")}.a`;
      const earlier = readdirSync(item.resultsDir).filter(name => name.startsWith(prefix) && Number(name.slice(prefix.length).split(".")[0]) < chunk.attempt);
      if (earlier.length) for (const name of earlier) seeds.push({ name, bytes: read(join(item.resultsDir, name)) });
      else seeds.push({ name: `${prefix}${chunk.attempt - 1}.people.p01.json`, bytes: new TextEncoder().encode("{}") });
    }
  }

  const fallbackOf = (name: string) => ({ name, serverRelativePath: `/${name}`, bytes: read(join(FALLBACK_DIR, name)) });
  const engine = createComputeEngine({
    criteriaVersion: CRITERIA, score: scoreWithEngine,
    fallbacks: { criteria: fallbackOf("criteria_fallback.xlsx"), core: fallbackOf("core_skills_fallback.xlsx") },
  });
  const chunkInputs = new Map<number, unknown>();
  const spy: ComputeEngine = {
    ...engine,
    chunkInput: (plan, normalizedFull, chunkNo) => {
      const value = engine.chunkInput(plan, normalizedFull, chunkNo);
      chunkInputs.set(chunkNo, value);
      return value;
    },
  };

  const calls = { count: 0, retries: 0, peopleLists: [] as number[][] };
  const caller: AgentCaller = async prompt => {
    const request = JSON.parse(prompt) as Obj;
    calls.count += 1;
    if (request.retry) {
      calls.retries += 1;
      throw new Error(`기록된 진단은 문장 점검을 통과해야 합니다. 다시 묻는 요청이 왔습니다(c${request.chunk}).`);
    }
    const chunkInput = chunkInputs.get(request.chunk);
    if (!chunkInput) throw new Error(`c${request.chunk}의 구간 입력을 모릅니다.`);
    const source: DiagSource = engine.diagnosisSource(chunkInput);
    const ids = engine.employeeIds(chunkInput);
    const size = (request.people as Obj[]).length;
    // 요청의 사람 목록과 같은 조각을 찾는다(요청 글은 사람 순서·문항 번호까지 정해져 있다)
    let start = -1;
    for (let offset = 0; offset < ids.length; offset += size) {
      const expected = buildRequest(source, ids.slice(offset, offset + size), request.chunk, request.attempt).request;
      if (toText(expected.people) === toText(request.people)) { start = offset; break; }
    }
    if (start < 0) throw new Error(`c${request.chunk}: 요청이 기대한 사람 조각과 맞지 않습니다.`);
    const slice = ids.slice(start, start + size);
    calls.peopleLists.push([request.chunk, start, size]);
    const refs = defaultRefs(slice);
    const candidates = new Map((source.candidates as Obj[]).map(candidate => [candidate.id as string, candidate]));
    const byId = recorded.get(request.chunk)!;
    const diagnostics = [...refs].map(([ref, employeeId]) => {
      const diagnostic = byId.get(employeeId);
      if (!diagnostic) throw new Error(`기록된 진단에 ${employeeId}가 없습니다(c${request.chunk}).`);
      return toModelOutput(diagnostic, candidates.get(employeeId)!, ref);
    });
    return JSON.stringify({ diagnostics });
  };

  const lists = new MemoryListStore();
  const [year, round] = item.batchKey.split("-");
  lists.seed("CONTOSO_Batches", { Title: item.batchKey, Year: Number(year), Round: Number(round), Status: "Empty", CriteriaVersion: CRITERIA });
  const { store, memory } = createMemoryStore();
  const ledger = createRunLedger(lists, { owner: "baseline", criteriaVersion: CRITERIA, manifestRoot: SERVER_ROOT, newRunId: () => runId });
  const folder = `${item.batchKey}/${runId}`;
  const seededLedger = {
    ...ledger,
    claimBatch: async (batchKey: string) => {
      const handle = await ledger.claimBatch(batchKey);
      for (const seed of seeds) memory.seed(`${folder}/${seed.name}`, seed.bytes);
      return handle;
    },
  };

  const deps: PipelineDeps = {
    store, ledger: seededLedger as PipelineDeps["ledger"], engine: spy, caller, sha256: asyncSha, serverRoot: SERVER_ROOT,
    concurrency: options.concurrency ?? 1, diagConcurrency: options.diagConcurrency ?? 1, diagCallSize: options.diagCallSize ?? 10,
    timers: createFakeTimers().timers,
  };
  // 기록은 그때 규칙의 문장 점검을 통과한 AI 문장이다. 기록 뒤에 생긴 점검(핵심 요약 스킬 대조·부분 점수)은 빼고 재생한다(backend/test_diag_contract.py와 같은 목록)
  const outcome = await withTextCheckIgnored(RULES_AFTER_RECORDS, () => startPipeline({ batchKey: item.batchKey, rulesBytes, sources }, deps));

  const files = new Map<string, Uint8Array>();
  for (const path of memory.paths()) if (path.startsWith(`${folder}/`)) files.set(path.slice(folder.length + 1), memory.bytesOf(path)!);
  const mismatches: Mismatch[] = [];
  const baselineFileDiffs: Mismatch[] = [];
  const expected = indexedFiles(index);
  for (const file of expected) {
    const got = files.get(file.name);
    if (!got) { mismatches.push({ name: file.name, kind: "missing", detail: "앱 결과에 없음" }); continue; }
    if (got.byteLength !== file.bytes) mismatches.push({ name: file.name, kind: "size", detail: `${got.byteLength} ≠ ${file.bytes}` });
    else if (sha(got) !== file.sha256) mismatches.push({ name: file.name, kind: "sha256", detail: `${sha(got)} ≠ ${file.sha256}` });
    const onDisk = join(item.resultsDir, file.name);
    if (existsSync(onDisk) && sha(read(onDisk)) !== sha(got)) baselineFileDiffs.push({ name: file.name, kind: "baseline-bytes", detail: `기준 폴더 파일 ${read(onDisk).byteLength}바이트와 다름` });
  }
  const sameBytes = (a: Uint8Array | undefined, b: Uint8Array) => !!a && a.byteLength === b.byteLength && sha(a) === sha(b);
  const { explained, unexplained } = explainMismatches(mismatches, files, item.resultsDir);
  const explainedNames = new Set(explained.map(entry => entry.name));
  const gotIndex = files.get("result-index.json");
  const widened = explained.some(entry => entry.kind === "target-fields-widened" || entry.kind === "judging-columns-added" || entry.kind === "cert-bonus-columns");
  // 판정 재료로 넘친 공통 쪽(기준 색인에 없는 common.pNN)은 위에서 앞 쪽에 이어 붙여 대조했으므로 색인 대조에서는 뺀다
  const judged = explained.some(entry => entry.kind === "judging-columns-added") || [...files.keys()].some(name => /^common\.p\d+\.json$/.test(name) && !index.common.files.some((file: IndexedFile) => file.name === name));
  const indexToCompare = (bytes: Uint8Array): any => {
    const doc = JSON.parse(decode(bytes));
    if (judged) doc.common.files = doc.common.files.filter((file: IndexedFile) => index.common.files.some((base: IndexedFile) => base.name === file.name));
    return doc;
  };
  const indexExplained = !!gotIndex && (sameBytes(gotIndex, indexBytes) || sameIndexExceptSha(indexToCompare(gotIndex), index, explainedNames, widened));
  const basePlan = read(join(item.resultsDir, "plan.json"));
  const gotPlan = files.get("plan.json");
  const planIdentical = sameBytes(gotPlan, basePlan);
  const planExplained = planIdentical || (widened && !!gotPlan && sameExceptDerived(JSON.parse(decode(basePlan)), indexToCompare(gotPlan), explainedNames));
  return {
    outcome, runId, expectedCount: expected.length, mismatches, explained, unexplained, indexExplained, baselineFileDiffs,
    indexIdentical: sameBytes(files.get("result-index.json"), indexBytes),
    planIdentical, planExplained,
    calls, files, seededAttempts,
  };
}
