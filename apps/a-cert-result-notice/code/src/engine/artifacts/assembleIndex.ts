// 정본 assemble_index.py의 포팅: plan.json과 자식 meta만 읽어 산술 검사를 하고 result-index.json을 만든다(계약서 §4).
// 구간마다 가장 높은(또는 자식 행이 가리키는) 시도의 파일만 색인에 넣는다. 하나라도 끝난 시도가 없으면 색인을 만들지 않고 빠진 구간 번호를 모두 돌려준다(CHUNKS_INCOMPLETE).
// 어긋남(INDEX_INCONSISTENT)은 던진다. 합계가 REVIEW_LIMIT을 넘으면 Step 5와 보류 문구를 함께 돌려주되 색인은 그대로 만든다.

import {
  checkPlan, chunkMetaName, INDEX_NAME, partName, parsePlan, planShaOf, REVIEW_LIMIT, reviewLimitMessage, SCHEMA_INDEX, SCHEMA_META,
} from "./chunkFormat.ts";
import { ChunkError, check } from "./errors.ts";
import { decodeUtf8Sig, type ArtifactFile, makeFile } from "./files.ts";
import { dumps, type NumberMode, utf8 } from "./pyjson.ts";
import { artifactJsonOptions } from "./numberPaths.ts";
import { deepEqual, isInt, isObj, type Obj } from "./pyutil.ts";
import { sha256Hex } from "./sha256.ts";

const KIND_LABEL = { people: "people", diagnostics: "diag" } as const;

/** 자식 행에 적힌 값. 흐름은 이 세 값을 복사만 하고 색인의 chunks[].meta에 옮겨 적는다. */
export interface ChildClaim { ChunkMeta: string; MetaBytes: number; MetaSha256: string }
export type MetaFiles = Map<number, Map<number, Uint8Array>>;
export type RowAttempts = Map<number, number>;
export type Claims = Map<number, ChildClaim>;

export interface AssembleOptions {
  rowAttempts?: RowAttempts | null;
  claims?: Claims | null;
  reviewLimit?: number;
  numberMode?: NumberMode;
}

export interface AssembledIndex {
  status: "ok";
  index: Obj;
  indexFile: ArtifactFile;
  /** 합치기 결과의 부모 단계: 정상 3, 검수 한도 초과 보류 5 */
  Step: 3 | 5;
  ResultCount: number;
  RunError: string;
}
export interface IncompleteIndex { status: "incomplete"; missingChunks: number[]; detail: string }

const inconsistent = (detail: string) => new ChunkError("INDEX_INCONSISTENT", detail);
const pad3 = (no: number) => String(no).padStart(3, "0");

/** 자식 meta 파일 본문(바이트)에서 자식 행에 적을 세 값을 만든다(앱이 meta를 올릴 때 같은 갱신으로 자식 행에 쓴다). */
export function claimOf(metaFile: ArtifactFile): ChildClaim {
  return { ChunkMeta: decodeUtf8Sig(metaFile.bytes), MetaBytes: metaFile.size, MetaSha256: metaFile.sha256 };
}

function loadJson(raw: Uint8Array, name: string): unknown {
  try {
    return JSON.parse(decodeUtf8Sig(raw));
  } catch (error) {
    throw inconsistent(`${name}을 읽을 수 없습니다: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function missingChunks(plan: Obj, metas: MetaFiles, rowAttempts: RowAttempts | null | undefined): [number, string][] {
  const problems: [number, string][] = [];
  for (const entry of plan.chunks as Obj[]) {
    const no = entry.no as number;
    const attempts = metas.get(no);
    if (rowAttempts && rowAttempts.size > 0 && rowAttempts.has(no)) {
      if (!attempts?.has(rowAttempts.get(no) as number)) problems.push([no, `시도 ${rowAttempts.get(no)}의 meta가 없습니다(자식 미완료).`]);
    } else if (!attempts || attempts.size === 0) {
      problems.push([no, "meta가 없습니다(자식 미완료)."]);
    }
  }
  return problems;
}

function chooseAttempt(no: number, attempts: Map<number, Uint8Array>, rowAttempts: RowAttempts | null | undefined): number {
  if (rowAttempts && rowAttempts.size > 0 && rowAttempts.has(no)) {
    const attempt = rowAttempts.get(no) as number;
    check(attempts.has(attempt), "INDEX_INCONSISTENT", `구간 ${no}: 시도 ${attempt}의 meta가 없습니다(자식 미완료).`);
    return attempt;
  }
  check(attempts.size > 0, "INDEX_INCONSISTENT", `구간 ${no}: meta가 없습니다(자식 미완료).`);
  return Math.max(...attempts.keys());
}

/** meta가 계획의 이 구간·이 시도와 맞는지 본다(정본 check_meta와 같은 순서·같은 문구). */
export function checkMeta(meta: unknown, plan: Obj, planSha: string, entry: Obj, attempt: number): Obj {
  const no = entry.no as number;
  const expected: [string, unknown][] = [
    ["schemaVersion", SCHEMA_META], ["runId", plan.runId], ["batchKey", plan.batchKey], ["chunkNo", no], ["attempt", attempt],
    ["first", entry.first], ["last", entry.last], ["planSha256", planSha], ["orderHash", plan.orderHash],
    ["inputHash", plan.inputHash], ["criteriaVersion", plan.criteriaVersion], ["personKeys", entry.personKeys],
  ];
  for (const [field, value] of expected) {
    check(isObj(meta) && deepEqual(meta[field], value), "INDEX_INCONSISTENT", `구간 ${no}: meta.${field}가 계획과 다릅니다.`);
  }
  const record = meta as Obj;
  const count = isObj(record.counts) ? record.counts.candidates : undefined;
  check(count === entry.personKeys.length && count === entry.last - entry.first + 1, "INDEX_INCONSISTENT", `구간 ${no}: 후보 수가 구간 인원과 다릅니다.`);
  for (const field of ["reviewTargetCount", "reviewLimitCount"]) {
    check(isInt(record[field]) && record[field] >= 0 && record[field] <= count, "INDEX_INCONSISTENT", `구간 ${no}: meta.${field}가 0..${count} 범위의 정수가 아닙니다.`);
  }
  const files = record.files;
  check(Array.isArray(files) && files.length > 0, "INDEX_INCONSISTENT", `구간 ${no}: meta.files가 없습니다.`);
  const items = files as Obj[];
  for (const kind of Object.keys(KIND_LABEL) as (keyof typeof KIND_LABEL)[]) {
    const parts = items.filter(item => isObj(item) && item.kind === kind);
    check(parts.length > 0 && parts.every((item, offset) => item.seq === offset + 1), "INDEX_INCONSISTENT", `구간 ${no}: ${kind} 파트 번호가 1부터 이어지지 않습니다.`);
    for (const item of parts) {
      const name = partName(no, attempt, KIND_LABEL[kind], item.seq);
      check(item.name === name, "INDEX_INCONSISTENT", `구간 ${no}: 파일 이름 ${item.name}이 규칙(${name})과 다릅니다.`);
    }
    check(parts.reduce((total, item) => total + (item.items ?? 0), 0) === count, "INDEX_INCONSISTENT", `구간 ${no}: ${kind} 건수 합이 후보 수와 다릅니다.`);
  }
  check(items.every(item => isObj(item) && (item.kind === "people" || item.kind === "diagnostics")), "INDEX_INCONSISTENT", `구간 ${no}: 알 수 없는 파일 종류가 있습니다.`);
  return record;
}

/** 자식 행의 ChunkMeta·MetaBytes·MetaSha256이 meta 원본 바이트와 같은지 검사한다. */
export function checkClaim(no: number, attempt: number, raw: Uint8Array, claim: Obj): void {
  for (const field of ["ChunkMeta", "MetaBytes", "MetaSha256"]) {
    check(claim[field] !== null && claim[field] !== undefined && claim[field] !== "", "INDEX_INCONSISTENT", `구간 ${no}: 자식 행에 ${field}가 없습니다.`);
  }
  check(isInt(claim.MetaBytes), "INDEX_INCONSISTENT", `구간 ${no}: MetaBytes가 정수가 아닙니다.`);
  check(typeof claim.ChunkMeta === "string" && sameText(claim.ChunkMeta, raw), "INDEX_INCONSISTENT", `구간 ${no}: 자식 행의 ChunkMeta가 시도 ${attempt}의 meta 본문과 다릅니다.`);
  check(claim.MetaBytes === raw.length, "INDEX_INCONSISTENT", `구간 ${no}: MetaBytes ${claim.MetaBytes}가 meta 바이트 수 ${raw.length}와 다릅니다.`);
  check(claim.MetaSha256 === sha256Hex(raw), "INDEX_INCONSISTENT", `구간 ${no}: MetaSha256이 meta 바이트의 sha256과 다릅니다.`);
}

function sameText(text: string, raw: Uint8Array): boolean {
  const bytes = utf8(text);
  if (bytes.length !== raw.length) return false;
  for (let i = 0; i < raw.length; i += 1) if (bytes[i] !== raw[i]) return false;
  return true;
}

/** 자식 행 배열 → 합치기 입력. Completed가 아닌 행은 meta가 없는 것으로 본다(미완료). 정본 rows_to_inputs. */
export function rowsToInputs(rows: Obj[]): { metas: MetaFiles; rowAttempts: RowAttempts; claims: Claims } {
  const metas: MetaFiles = new Map();
  const rowAttempts: RowAttempts = new Map();
  const claims: Claims = new Map();
  const seen = new Set<number>();
  for (const row of rows) {
    const no = row.ChunkNo;
    const attempt = row.Attempt;
    check(isInt(no) && isInt(attempt) && attempt >= 1, "INDEX_INCONSISTENT", `자식 행의 ChunkNo·Attempt가 정수가 아닙니다: ${JSON.stringify(no)}·${JSON.stringify(attempt)}`);
    check(!seen.has(no), "INDEX_INCONSISTENT", `구간 ${no}: 자식 행이 둘 이상입니다.`);
    seen.add(no);
    rowAttempts.set(no, attempt);
    if (row.Status !== "Completed") continue;
    const text = row.ChunkMeta;
    check(typeof text === "string" && text.length > 0, "INDEX_INCONSISTENT", `구간 ${no}: Completed 행에 ChunkMeta가 없습니다.`);
    claims.set(no, { ChunkMeta: row.ChunkMeta, MetaBytes: row.MetaBytes, MetaSha256: row.MetaSha256 });
    if (!metas.has(no)) metas.set(no, new Map());
    (metas.get(no) as Map<number, Uint8Array>).set(attempt, utf8(text));
  }
  return { metas, rowAttempts, claims };
}

/** 정본 normalize_rows: 배열 또는 OData 응답 {"value":[…]}, 선택 열 객체({"Value":…}) 값만 쓴다. */
export function normalizeRows(document: unknown): Obj[] {
  const rows = isObj(document) && "value" in document ? document.value : document;
  check(Array.isArray(rows), "INDEX_INCONSISTENT", "자식 행 목록은 배열이어야 합니다.");
  return rows.map(row => {
    check(isObj(row), "INDEX_INCONSISTENT", "자식 행이 객체가 아닙니다.");
    const item: Obj = { ...row };
    if (isObj(item.Status)) item.Status = item.Status.Value;
    return item;
  });
}

/** plan 원본 바이트와 구간별 meta 바이트로 result-index.json을 만든다. 정본 assemble(). */
export function assembleIndex(planRaw: Uint8Array, metas: MetaFiles, options: AssembleOptions = {}): AssembledIndex | IncompleteIndex {
  const { rowAttempts = null, claims = null, reviewLimit = REVIEW_LIMIT, numberMode = "python" } = options;
  let plan: Obj;
  try {
    plan = parsePlan(planRaw);
  } catch (error) {
    if (error instanceof ChunkError) throw inconsistent(error.message);
    throw error;
  }
  const planSha = planShaOf(planRaw);
  const problems = missingChunks(plan, metas, rowAttempts);
  if (problems.length > 0) {
    return { status: "incomplete", missingChunks: problems.map(([no]) => no), detail: problems.map(([no, reason]) => `구간 ${no}: ${reason}`).join(" ") };
  }
  const chunks: Obj[] = [];
  let expectedFirst = 1;
  for (const entry of plan.chunks as Obj[]) {
    const no = entry.no as number;
    const attempts = metas.get(no) ?? new Map<number, Uint8Array>();
    const attempt = chooseAttempt(no, attempts, rowAttempts);
    const raw = attempts.get(attempt) as Uint8Array;
    if (claims) {
      check(claims.has(no), "INDEX_INCONSISTENT", `구간 ${no}: 자식 행 값(ChunkMeta·MetaBytes·MetaSha256)이 없습니다.`);
      checkClaim(no, attempt, raw, claims.get(no) as unknown as Obj);
    }
    const meta = checkMeta(loadJson(raw, `c${pad3(no)}.a${attempt}.meta.json`), plan, planSha, entry, attempt);
    check(meta.first === expectedFirst, "INDEX_INCONSISTENT", `구간 ${no}: 구간이 이어지지 않습니다(빈틈 또는 겹침).`);
    expectedFirst = meta.last + 1;
    const shown = claims ? (claims.get(no) as ChildClaim) : { MetaBytes: raw.length, MetaSha256: sha256Hex(raw) };
    chunks.push({
      no, attempt, first: meta.first, last: meta.last, candidateCount: meta.counts.candidates, reviewTargetCount: meta.reviewTargetCount,
      reviewLimitCount: meta.reviewLimitCount, meta: { name: chunkMetaName(no, attempt), bytes: shown.MetaBytes, sha256: shown.MetaSha256 }, files: meta.files,
    });
  }
  const sum = (field: string) => chunks.reduce((total, item) => total + (item[field] as number), 0);
  const total = sum("candidateCount");
  check(total === plan.headcount && expectedFirst - 1 === plan.headcount, "INDEX_INCONSISTENT", `후보 합계 ${total}가 계획 인원 ${plan.headcount}와 다릅니다.`);
  const totalBytes = (plan.common.files as Obj[]).reduce((bytes, file) => bytes + file.bytes, 0)
    + chunks.reduce((bytes, item) => bytes + item.meta.bytes + (item.files as Obj[]).reduce((inner, part) => inner + part.bytes, 0), 0);
  const limitTotal = sum("reviewLimitCount");
  const index: Obj = {
    schemaVersion: SCHEMA_INDEX, runId: plan.runId, batchKey: plan.batchKey, inputHash: plan.inputHash, planSha256: planSha, criteriaVersion: plan.criteriaVersion,
    headcount: plan.headcount, chunkCount: plan.chunkCount, common: plan.common, chunks,
    summary: { candidateCount: total, reviewTargetCount: sum("reviewTargetCount"), reviewLimitCount: limitTotal, totalBytes },
  };
  const held = limitTotal > reviewLimit;
  return {
    status: "ok", index, indexFile: makeFile(INDEX_NAME, utf8(dumps(index, artifactJsonOptions(numberMode)))),
    Step: held ? 5 : 3, ResultCount: plan.headcount, RunError: held ? reviewLimitMessage(limitTotal) : "",
  };
}

/** 정본 listed_files_problems: 색인이 적은 파일이 있고 바이트·sha256이 적힌 값과 같은지(흐름이 하지 않는 추가 검사). */
export function listedFilesProblems(files: ReadonlyMap<string, ArtifactFile>, index: Obj): string[] {
  const entries: Obj[] = [...index.common.files, ...index.chunks.map((chunk: Obj) => chunk.meta), ...index.chunks.flatMap((chunk: Obj) => chunk.files)];
  const problems: string[] = [];
  for (const entry of entries) {
    const file = files.get(entry.name);
    if (!file) {
      problems.push(`${entry.name}: 파일이 없습니다.`);
      continue;
    }
    if (file.bytes.length !== entry.bytes || sha256Hex(file.bytes) !== entry.sha256) problems.push(`${entry.name}: 바이트·sha256이 인덱스와 다릅니다.`);
  }
  return problems;
}

export { checkPlan };
