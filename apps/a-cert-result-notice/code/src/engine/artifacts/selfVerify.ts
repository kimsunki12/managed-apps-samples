// 올리기 전에 앱이 스스로 하는 「자기 검증」. 만든 파일 바이트에서 sha256·크기를 다시 계산해 plan·meta·색인에 적힌 값과 맞는지,
// 색인이 가리키는 모든 파일이 실제로 있는지 본다. 기준은 옛 assemble_index.py --dir 엄격 모드와 앱이 읽을 때의 검사(src/data/resultIndex.ts)다.
// 단계별로 쓴다: 계획 단계(common + plan) → 구간 단계(people·diag·meta) → 색인 단계(모든 파일 + result-index.json). 있는 파일에 해당하는 검사만 한다.

import { createIndexRoute, parseResultIndex, resetResultIndexCache, type IndexDeps } from "../../data/resultIndex.ts";
import {
  commonFileName, INDEX_NAME, parsePlan, planEntry, planShaOf, PLAN_NAME, SCHEMA_COMMON, SCHEMA_DIAG, SCHEMA_PEOPLE,
} from "./chunkFormat.ts";
import { ChunkError } from "./errors.ts";
import { decodeUtf8Sig, type ArtifactFile } from "./files.ts";
import { assembleIndex, checkMeta, listedFilesProblems, type MetaFiles } from "./assembleIndex.ts";
import { type NumberMode, utf8 } from "./pyjson.ts";
import { deepEqual, isObj, type Obj } from "./pyutil.ts";
import { sha256Hex } from "./sha256.ts";

export type VerifyStage = "integrity" | "plan" | "chunk" | "index" | "app";
export interface VerifyProblem { stage: VerifyStage; file?: string; code: string; detail: string }
export interface VerifyReport { ok: boolean; problems: VerifyProblem[] }

const META_PATTERN = /^c(\d{3})\.a(\d+)\.meta\.json$/;

function report(problems: VerifyProblem[]): VerifyReport {
  return { ok: problems.length === 0, problems };
}

function describe(error: unknown): { code: string; detail: string } {
  if (error instanceof ChunkError) return { code: error.code, detail: error.message };
  return { code: "SELF_VERIFY_FAILED", detail: error instanceof Error ? error.message : String(error) };
}

function guarded(problems: VerifyProblem[], stage: VerifyStage, file: string | undefined, task: () => void): void {
  try {
    task();
  } catch (error) {
    problems.push({ stage, file, ...describe(error) });
  }
}

function parseJson(file: ArtifactFile): unknown {
  return JSON.parse(decodeUtf8Sig(file.bytes));
}

/** 파일마다: 이름이 겹치지 않는지, 적힌 sha256·크기가 바이트에서 다시 계산한 값과 같은지, UTF-8 JSON(BOM 없음)인지. */
export function verifyIntegrity(files: readonly ArtifactFile[]): VerifyReport {
  const problems: VerifyProblem[] = [];
  const seen = new Set<string>();
  for (const file of files) {
    if (seen.has(file.name)) problems.push({ stage: "integrity", file: file.name, code: "DUPLICATE_FILE", detail: `${file.name}: 같은 이름의 파일이 둘 이상입니다.` });
    seen.add(file.name);
    if (file.bytes.length !== file.size) problems.push({ stage: "integrity", file: file.name, code: "SIZE_MISMATCH", detail: `${file.name}: 적힌 크기 ${file.size}와 바이트 수 ${file.bytes.length}가 다릅니다.` });
    if (sha256Hex(file.bytes) !== file.sha256) problems.push({ stage: "integrity", file: file.name, code: "SHA256_MISMATCH", detail: `${file.name}: 적힌 sha256이 바이트에서 다시 계산한 값과 다릅니다.` });
    if (file.bytes.length >= 3 && file.bytes[0] === 0xef && file.bytes[1] === 0xbb && file.bytes[2] === 0xbf) {
      problems.push({ stage: "integrity", file: file.name, code: "BOM", detail: `${file.name}: UTF-8 BOM이 있습니다.` });
    }
    guarded(problems, "integrity", file.name, () => { parseJson(file); });
  }
  return report(problems);
}

function byName(files: readonly ArtifactFile[]): Map<string, ArtifactFile> {
  return new Map(files.map(file => [file.name, file]));
}

function listedEntry(problems: VerifyProblem[], stage: VerifyStage, files: Map<string, ArtifactFile>, entry: Obj, maxBytes: number | undefined): ArtifactFile | undefined {
  const file = files.get(entry.name);
  if (!file) {
    problems.push({ stage, file: entry.name, code: "FILE_MISSING", detail: `${entry.name}: 파일이 없습니다.` });
    return undefined;
  }
  if (file.bytes.length !== entry.bytes || sha256Hex(file.bytes) !== entry.sha256) {
    problems.push({ stage, file: entry.name, code: "ENTRY_MISMATCH", detail: `${entry.name}: 바이트·sha256이 적힌 값과 다릅니다.` });
  }
  if (maxBytes !== undefined && file.bytes.length > maxBytes) {
    problems.push({ stage: stage, file: entry.name, code: "FILE_TOO_LARGE", detail: `${entry.name}: ${file.bytes.length}바이트가 한 파일 상한 ${maxBytes}바이트를 넘습니다.` });
  }
  return file;
}

/** 계획 단계: plan.json이 올바르고, 적힌 common 파일이 모두 있고 바이트·sha256·이름·번호가 맞는지. */
export function verifyPlanStage(files: readonly ArtifactFile[]): VerifyReport {
  const problems: VerifyProblem[] = [];
  const map = byName(files);
  const planFile = map.get(PLAN_NAME);
  if (!planFile) return report([{ stage: "plan", file: PLAN_NAME, code: "FILE_MISSING", detail: `${PLAN_NAME}: 파일이 없습니다.` }]);
  let plan: Obj | undefined;
  guarded(problems, "plan", PLAN_NAME, () => { plan = parsePlan(planFile.bytes); });
  if (!plan) return report(problems);
  const current = plan as Obj;
  const maxBytes = current.params?.maxFileBytes as number | undefined;
  guarded(problems, "plan", PLAN_NAME, () => {
    if (!isObj(current.common) || !Array.isArray(current.common.files) || current.common.files.length === 0) throw new ChunkError("PLAN_INVALID", "plan.json에 common.files가 없습니다.");
  });
  if (!Array.isArray(current.common?.files)) return report(problems);
  if (maxBytes !== undefined && planFile.bytes.length > maxBytes) {
    problems.push({ stage: "plan", file: PLAN_NAME, code: "FILE_TOO_LARGE", detail: `${PLAN_NAME}: ${planFile.bytes.length}바이트가 한 파일 상한 ${maxBytes}바이트를 넘습니다.` });
  }
  (current.common.files as Obj[]).forEach((entry, offset) => {
    if (entry.name !== commonFileName(offset + 1)) problems.push({ stage: "plan", file: entry.name, code: "NAME_MISMATCH", detail: `${entry.name}: 공통 파일 이름이 규칙(${commonFileName(offset + 1)})과 다릅니다.` });
    const file = listedEntry(problems, "plan", map, entry, maxBytes);
    if (!file) return;
    guarded(problems, "plan", entry.name, () => {
      const document = parseJson(file);
      const ok = isObj(document) && document.schemaVersion === SCHEMA_COMMON && document.runId === current.runId && document.seq === offset + 1 && (offset > 0 || isObj(document.fields));
      if (!ok) throw new ChunkError("PLAN_INVALID", `${entry.name}: 공통 파일의 스키마·runId·번호가 계획과 다릅니다.`);
    });
  });
  return report(problems);
}

function partCheck(plan: Obj, meta: Obj, part: Obj, document: unknown, people: boolean): void {
  const schema = people ? SCHEMA_PEOPLE : SCHEMA_DIAG;
  const ok = isObj(document) && document.schemaVersion === schema && document.runId === plan.runId && document.chunkNo === meta.chunkNo
    && document.attempt === meta.attempt && document.seq === part.seq;
  if (!ok) throw new ChunkError("CHUNK_INCONSISTENT", `${part.name}: 스키마·runId·구간·시도·번호가 meta와 다릅니다.`);
  const doc = document as Obj;
  const count = (key: string) => (Array.isArray(doc[key]) ? (doc[key] as unknown[]).length : -1);
  if (people) {
    if (!Array.isArray(doc.candidates) || count("responses") < 0 || count("diagnosticEvidence") < 0) throw new ChunkError("CHUNK_INCONSISTENT", `${part.name}: candidates·responses·diagnosticEvidence 배열이 없습니다.`);
    if (doc.candidates.length !== part.items) throw new ChunkError("CHUNK_INCONSISTENT", `${part.name}: 후보 ${doc.candidates.length}명이 meta의 items ${part.items}와 다릅니다.`);
  } else {
    if (!Array.isArray(doc.diagnostics) || doc.diagnostics.length !== part.items) throw new ChunkError("CHUNK_INCONSISTENT", `${part.name}: 진단 건수가 meta의 items ${part.items}와 다릅니다.`);
  }
}

/** 구간 단계: 구간마다 meta가 계획과 맞고, meta가 적은 파트가 모두 있고 바이트·sha256·내용(구간·시도·번호·건수·순서)이 맞는지. */
export function verifyChunkStage(planRaw: Uint8Array, files: readonly ArtifactFile[]): VerifyReport {
  const problems: VerifyProblem[] = [];
  let plan: Obj | undefined;
  let planSha = "";
  guarded(problems, "chunk", PLAN_NAME, () => { plan = parsePlan(planRaw); planSha = planShaOf(planRaw); });
  if (!plan) return report(problems);
  const current = plan as Obj;
  const map = byName(files);
  const metaFiles = files.filter(file => META_PATTERN.test(file.name));
  if (metaFiles.length === 0) problems.push({ stage: "chunk", code: "FILE_MISSING", detail: "구간 meta 파일이 없습니다." });
  for (const metaFile of metaFiles) {
    guarded(problems, "chunk", metaFile.name, () => {
      const match = META_PATTERN.exec(metaFile.name) as RegExpExecArray;
      const no = Number(match[1]);
      const attempt = Number(match[2]);
      const entry = planEntry(current, no);
      const meta = checkMeta(parseJson(metaFile), current, planSha, entry, attempt);
      const maxBytes = current.params.maxFileBytes as number;
      if (meta.maxFileBytes !== maxBytes) throw new ChunkError("INDEX_INCONSISTENT", `${metaFile.name}: meta.maxFileBytes가 계획의 ${maxBytes}와 다릅니다.`);
      if (metaFile.bytes.length > maxBytes) throw new ChunkError("CHUNK_TOO_LARGE", `${metaFile.name}: ${metaFile.bytes.length}바이트가 한 파일 상한 ${maxBytes}바이트를 넘습니다.`);
      const people: ArtifactFile[] = [];
      const peopleKeys: string[] = [];
      const diagKeys: string[] = [];
      let responses = 0;
      let evidence = 0;
      for (const part of meta.files as Obj[]) {
        const file = listedEntry(problems, "chunk", map, part, maxBytes);
        if (!file) continue;
        guarded(problems, "chunk", part.name, () => {
          const document = parseJson(file);
          partCheck(current, meta, part, document, part.kind === "people");
          const doc = document as Obj;
          if (part.kind === "people") {
            people.push(file);
            peopleKeys.push(...(doc.candidates as Obj[]).map(candidate => candidate.id));
            responses += (doc.responses as unknown[]).length;
            evidence += (doc.diagnosticEvidence as unknown[]).length;
          } else {
            diagKeys.push(...(doc.diagnostics as Obj[]).map(item => item.employeeId));
          }
        });
      }
      if (!deepEqual(peopleKeys, meta.personKeys)) throw new ChunkError("CHUNK_INCONSISTENT", `${metaFile.name}: people 파트의 후보 순서가 meta.personKeys와 다릅니다.`);
      if (!deepEqual(diagKeys, meta.personKeys)) throw new ChunkError("CHUNK_INCONSISTENT", `${metaFile.name}: diag 파트의 진단 순서가 meta.personKeys와 다릅니다.`);
      if (meta.counts.responses !== responses || meta.counts.evidence !== evidence || meta.counts.diagnostics !== diagKeys.length) {
        throw new ChunkError("CHUNK_INCONSISTENT", `${metaFile.name}: meta.counts가 파트의 건수와 다릅니다.`);
      }
    });
  }
  return report(problems);
}

/** 색인에 적힌 구간 시도를 모아 다시 합치기에 쓸 입력으로 만든다. */
function collectMetas(files: readonly ArtifactFile[]): MetaFiles {
  const metas: MetaFiles = new Map();
  for (const file of files) {
    const match = META_PATTERN.exec(file.name);
    if (!match) continue;
    const no = Number(match[1]);
    if (!metas.has(no)) metas.set(no, new Map());
    (metas.get(no) as Map<number, Uint8Array>).set(Number(match[2]), file.bytes);
  }
  return metas;
}

/**
 * 색인 단계(옛 assemble_index.py --dir 엄격 모드 + 앱의 색인 검사): plan·meta에서 색인을 다시 만들어 만든 색인과 바이트가 같은지,
 * 색인이 적은 모든 파일(common · meta · 파트)이 있고 바이트·sha256이 같은지, 앱의 parseResultIndex가 받아들이는지 본다.
 */
export function verifyIndexStage(files: readonly ArtifactFile[], numberMode: NumberMode = "python"): VerifyReport {
  const problems: VerifyProblem[] = [];
  const map = byName(files);
  const planFile = map.get(PLAN_NAME);
  const indexFile = map.get(INDEX_NAME);
  if (!planFile) problems.push({ stage: "index", file: PLAN_NAME, code: "FILE_MISSING", detail: `${PLAN_NAME}: 파일이 없습니다.` });
  if (!indexFile) problems.push({ stage: "index", file: INDEX_NAME, code: "FILE_MISSING", detail: `${INDEX_NAME}: 파일이 없습니다.` });
  if (!planFile || !indexFile) return report(problems);
  let index: Obj | undefined;
  guarded(problems, "index", INDEX_NAME, () => {
    const parsed = parseJson(indexFile);
    if (!isObj(parsed)) throw new ChunkError("INDEX_INCONSISTENT", `${INDEX_NAME}이 객체가 아닙니다.`);
    index = parsed;
  });
  if (!index) return report(problems);
  const current = index as Obj;
  guarded(problems, "index", INDEX_NAME, () => {
    const rowAttempts = new Map<number, number>((current.chunks as Obj[]).map(chunk => [chunk.no, chunk.attempt]));
    const result = assembleIndex(planFile.bytes, collectMetas(files), { rowAttempts, numberMode });
    if (result.status === "incomplete") throw new ChunkError("CHUNKS_INCOMPLETE", result.detail, result.missingChunks);
    const same = result.indexFile.bytes.length === indexFile.bytes.length && result.indexFile.bytes.every((byte, offset) => byte === indexFile.bytes[offset]);
    if (!same) throw new ChunkError("INDEX_INCONSISTENT", `${INDEX_NAME}이 plan·meta에서 다시 만든 색인과 다릅니다.`);
  });
  guarded(problems, "index", INDEX_NAME, () => {
    for (const message of listedFilesProblems(map, current)) problems.push({ stage: "index", code: "ENTRY_MISMATCH", detail: message });
  });
  guarded(problems, "app", INDEX_NAME, () => { parseResultIndex(current, current.runId, current.batchKey); });
  return report(problems);
}

/** 앱이 읽는 것과 같은 길(createIndexRoute)로 normalized.json·diagnostics.json을 합쳐 읽을 수 있는지 본다. 읽은 값 요약을 함께 돌려준다. */
export async function verifyAppRead(files: readonly ArtifactFile[]): Promise<VerifyReport & { candidates?: number; diagnostics?: number }> {
  const problems: VerifyProblem[] = [];
  const map = byName(files);
  const indexFile = map.get(INDEX_NAME);
  if (!indexFile) return report([{ stage: "app", file: INDEX_NAME, code: "FILE_MISSING", detail: `${INDEX_NAME}: 파일이 없습니다.` }]);
  let index: Obj;
  try {
    index = parseJson(indexFile) as Obj;
  } catch (error) {
    return report([{ stage: "app", file: INDEX_NAME, ...describe(error) }]);
  }
  const texts = new Map(files.map(file => [file.name, decodeUtf8Sig(file.bytes)]));
  const deps: IndexDeps = {
    json: async name => {
      const text = texts.get(name);
      if (text === undefined) throw new Error(`${name}: 파일이 없습니다.`);
      return JSON.parse(text);
    },
    raw: async name => {
      const text = texts.get(name);
      if (text === undefined) throw new Error(`${name}: 파일이 없습니다.`);
      return text;
    },
    verifiedText: async (_raw, file) => { throw new Error(`${file.name}: 읽어 온 조각이 명세와 다릅니다.`); },
    texts: raw => (typeof raw === "string" ? [raw] : []),
    sha256Hex: async text => sha256Hex(utf8(text)),
  };
  let candidates: number | undefined;
  let diagnostics: number | undefined;
  try {
    const route = createIndexRoute(deps, index.batchKey, index.runId);
    const normalized = await route.read("normalized.json");
    const drafted = await route.read("diagnostics.json");
    if (!normalized || !drafted) throw new ChunkError("INDEX_INCONSISTENT", "앱이 색인을 이 방식의 색인으로 읽지 못했습니다.");
    candidates = (((normalized.value as Obj).candidates) as unknown[]).length;
    diagnostics = (drafted.value as unknown[]).length;
    if (candidates !== index.headcount || diagnostics !== index.headcount) throw new ChunkError("INDEX_INCONSISTENT", `앱이 읽은 후보 ${candidates}명·진단 ${diagnostics}건이 색인의 인원 ${index.headcount}와 다릅니다.`);
  } catch (error) {
    problems.push({ stage: "app", ...describe(error) });
  } finally {
    resetResultIndexCache();
  }
  return { ...report(problems), candidates, diagnostics };
}

/** 한 번에 모두: 무결성 → 계획 → 구간 → 색인 → (async) 앱 읽기. 있는 파일에 해당하는 단계만 한다. final이면 result-index.json이 없는 것도 문제로 본다(올리기 직전 확인용). */
export async function selfVerify(files: readonly ArtifactFile[], options: { numberMode?: NumberMode; appRead?: boolean; final?: boolean } = {}): Promise<VerifyReport> {
  const problems = [...verifyIntegrity(files).problems];
  const map = byName(files);
  const planFile = map.get(PLAN_NAME);
  if (planFile) {
    problems.push(...verifyPlanStage(files).problems);
    if (files.some(file => META_PATTERN.test(file.name))) problems.push(...verifyChunkStage(planFile.bytes, files).problems);
  }
  if (map.has(INDEX_NAME)) {
    problems.push(...verifyIndexStage(files, options.numberMode ?? "python").problems);
    if (options.appRead !== false) problems.push(...(await verifyAppRead(files)).problems);
  } else if (options.final) {
    problems.push({ stage: "index", file: INDEX_NAME, code: "FILE_MISSING", detail: `${INDEX_NAME}: 파일이 없습니다.` });
  }
  return report(problems);
}

/** 자기 검증에 실패하면 던진다: 올리지 않는다. */
export function assertVerified(result: VerifyReport): void {
  if (result.ok) return;
  const listed = result.problems.slice(0, 5).map(problem => problem.detail).join("; ");
  throw new ChunkError("SELF_VERIFY_FAILED", `올리기 전 자기 검증에 실패했습니다(${result.problems.length}건): ${listed}`);
}
