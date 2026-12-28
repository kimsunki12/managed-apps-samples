// 정본 chunk_format.py의 포팅: B′(부모/자식 Run) 결과 조각 형식. 파일은 모두 UTF-8 compact JSON(BOM·끝 줄바꿈 없음)이고 한 파일은 plan.params.maxFileBytes 이하다.
// 분할은 사람(또는 배열 원소) 경계에서만 하며 후보·응답·근거·진단은 personKey 오름차순이다. 파이썬과 글자(바이트)가 같아야 하므로
// 키 순서·구분자·실수 표기는 pyjson이, 어느 경로가 실수인지는 numberPaths가 맡는다.

import { ChunkError, check } from "./errors.ts";
import { type ArtifactFile, decodeUtf8Sig, entryOf, makeFile } from "./files.ts";
import { dumps, type NumberMode, type PyJsonOptions, utf8 } from "./pyjson.ts";
import { artifactJsonOptions, commonJsonOptions } from "./numberPaths.ts";
import { compareCodePoints, deepEqual, isInt, isObj, type Obj, sortedStrings, truthy } from "./pyutil.ts";
import { reviewTargets, textCheckResultsOf } from "./validateDiagnostics.ts";
import { sha256Hex } from "./sha256.ts";

export const SCHEMA_PLAN = "contoso-chunk-plan-v1";
export const SCHEMA_PEOPLE = "contoso-chunk-people-v1";
export const SCHEMA_DIAG = "contoso-chunk-diag-v1";
export const SCHEMA_COMMON = "contoso-chunk-common-v1";
export const SCHEMA_META = "contoso-chunk-meta-v1";
export const SCHEMA_INDEX = "contoso-result-index-v2";
export const PLAN_NAME = "plan.json";
export const INDEX_NAME = "result-index.json";
export const DEFAULT_PARAMS = { chunkSize: 10, maxFileBytes: 60000, maxAttempts: 3, diagMode: "agent", encoding: "json" } as const;
export const DIAG_MODES = ["agent", "hybrid", "template"] as const;
export const REVIEW_LIMIT = 100;
export const MAX_CHUNKS = 999;
export const PEOPLE_ARRAYS = ["candidates", "responses", "diagnosticEvidence"] as const;
export const COMMON_ARRAYS = ["questions", "warnings", "notTaken"] as const;
const NOT_STORED = ["skillDefinitions"];
const QUESTION_FIELDS = ["key", "track", "skill", "title", "max"];
const CHUNK_LOCAL_OMIT = ["notTaken"];
export const CHUNK_MARKER = "chunk";

export type ChunkParams = { chunkSize: number; maxFileBytes: number; maxAttempts: number; diagMode: string; encoding: string };
export type ChunkParamOverrides = Partial<Record<keyof ChunkParams, number | string | null | undefined>>;

const pad = (value: number, width: number) => String(value).padStart(width, "0");
export const commonFileName = (seq: number) => `common.p${pad(seq, 2)}.json`;
export const chunkPrefix = (no: number, attempt: number) => `c${pad(no, 3)}.a${attempt}`;
export const chunkMetaName = (no: number, attempt: number) => `${chunkPrefix(no, attempt)}.meta.json`;
export const partName = (no: number, attempt: number, label: "people" | "diag", seq: number) => `${chunkPrefix(no, attempt)}.${label}.p${pad(seq, 2)}.json`;

export { ChunkError, check };

/** 이 직렬화 옵션으로 쓴 바이트 수. 정본 len(encode(value)). */
function byteLength(value: unknown, options: PyJsonOptions): number {
  return utf8(dumps(value, options)).length;
}
const encode = (value: unknown, options: PyJsonOptions): Uint8Array => utf8(dumps(value, options));

export const sha256Bytes = sha256Hex;

export function orderHash(personKeys: string[]): string {
  return sha256Hex(utf8(personKeys.join("\n")));
}

/** plan.json의 해시. 저장소에서 읽어 온 글자의 줄바꿈·공백이 달라도 같은 값이 나오도록 compact로 다시 쓴 바이트의 SHA-256. plan에는 정수와 글자만 있어 실수 규칙이 필요 없다. */
export function planShaOf(raw: Uint8Array): string {
  try {
    return sha256Hex(encode(JSON.parse(decodeUtf8Sig(raw)), {}));
  } catch (error) {
    throw new ChunkError("PLAN_INVALID", `plan.json을 읽을 수 없습니다: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function resolveParams(overrides?: ChunkParamOverrides | null): ChunkParams {
  const params: Obj = { ...DEFAULT_PARAMS };
  for (const [key, value] of Object.entries(overrides ?? {})) {
    if (value === null || value === undefined) continue;
    check(Object.hasOwn(params, key), "PLAN_INVALID", `알 수 없는 ChunkParams 항목입니다: ${key}`);
    params[key] = value;
  }
  for (const key of ["chunkSize", "maxFileBytes", "maxAttempts"]) {
    check(isInt(params[key]) && params[key] > 0, "PLAN_INVALID", `ChunkParams.${key}는 1 이상의 정수여야 합니다.`);
  }
  check((DIAG_MODES as readonly unknown[]).includes(params.diagMode), "PLAN_INVALID", `ChunkParams.diagMode는 ${DIAG_MODES.join(", ")} 중 하나여야 합니다.`);
  check(params.encoding === "json", "PLAN_INVALID", "ChunkParams.encoding은 json만 지원합니다.");
  return params as ChunkParams;
}

export function personIds(normalized: Obj): string[] {
  const ids = sortedStrings((normalized.candidates as Obj[]).map(candidate => candidate.id as string));
  check(ids.length > 0, "PLAN_INVALID", "응시자가 없어 구간을 나눌 수 없습니다.");
  check(ids.length === new Set(ids).size, "PLAN_INVALID", "응시자 식별 키(personKey)가 중복되었습니다.");
  return ids;
}

function required(item: Obj, key: string): unknown {
  if (item[key] === undefined) throw new ChunkError("INVALID_NORMALIZED", `결과에 ${key}가 없습니다.`);
  return item[key];
}

export function slimEvidence(item: Obj): Obj {
  return {
    employeeId: required(item, "employeeId"), track: required(item, "track"), skill: required(item, "skill"),
    questions: (required(item, "questions") as Obj[]).map(question => ({ questionKey: required(question, "questionKey") })),
  };
}

export function slimQuestion(question: Obj): Obj {
  const result: Obj = {};
  for (const key of QUESTION_FIELDS) if (Object.hasOwn(question, key)) result[key] = question[key];
  return result;
}

export function reviewRequiredCount(candidates: Obj[]): number {
  return candidates.filter(candidate => truthy(isObj(candidate.review) ? candidate.review.required : undefined)).length;
}

/** 알림 흐름의 검수 대상 규칙(검수 필요 · 바이브 트랙 · 인증 가산점 있음). 계약서 reviewTargetCount. */
export function mailReviewCount(candidates: Obj[]): number {
  return candidates.filter(candidate => {
    const review = candidate.review;
    const bonus = candidate.certBonus;
    return (isObj(review) && review.required === true) || candidate.isVibeTrack === true || (typeof bonus === "number" && bonus > 0);
  }).length;
}

/** REVIEW_LIMIT 기준(검수 필요 또는 진단 문장 점검 실패). 사람 단위 판정이라 구간 합 = 전체. 계약서 reviewLimitCount. */
export function reviewLimitCount(candidates: Obj[], diagnostics: Obj[]): number {
  return reviewTargets({ candidates }, diagnostics).length;
}

export function textCheckFailedCount(candidates: Obj[], diagnostics: Obj[]): number {
  const byId = new Map(candidates.map(candidate => [candidate.id as string, candidate]));
  return diagnostics.filter(item => textCheckResultsOf(item, byId.get(item.employeeId)).length > 0).length;
}

export function reviewLimitMessage(count: number): string {
  return `[REVIEW_LIMIT_EXCEEDED] 검수 대상 ${count}건이 기준 ${REVIEW_LIMIT}건을 넘어 보류했습니다. 입력 파일과 규칙을 먼저 확인하세요.`;
}

export interface PackGroup { items: Record<string, unknown[]>; weight: number }

/**
 * groups를 순서대로 담아 문서 목록을 만든다. 한 그룹은 쪼개지 않는다. 각 문서는 wrapper(배열 이름 없는 머리)에 배열을 붙인 것이고
 * 그 자체로 유효한 JSON이며 UTF-8 maxBytes 이하다. 원소 길이는 그 원소가 문서 안에서 놓이는 경로(배열 이름)로 재야 실수 표기까지 같다.
 */
export function pack(groups: PackGroup[], wrapper: Obj, maxBytes: number, name: string, options: PyJsonOptions): { document: Obj; weight: number }[] {
  const keys: string[] = [];
  for (const { items } of groups) for (const key of Object.keys(items)) if (!keys.includes(key)) keys.push(key);
  const emptyArrays: Obj = {};
  for (const key of keys) emptyArrays[key] = [];
  const overhead = byteLength({ ...wrapper, ...emptyArrays }, options);
  const elementOptions = (key: string): PyJsonOptions => ({ ...options, topPath: undefined, basePath: key });
  const bodies: { body: Record<string, unknown[]>; count: number }[] = [];
  let current: Record<string, unknown[]> | null = null;
  let size = 0;
  let count = 0;
  for (const { items, weight } of groups) {
    let need = 0;
    for (const [key, elements] of Object.entries(items)) for (const element of elements) need += byteLength(element, elementOptions(key)) + 1;
    check(overhead + need <= maxBytes, "CHUNK_TOO_LARGE", `${name}: 한 묶음(${weight}건)이 ${maxBytes}바이트를 넘습니다 (${overhead + need}).`);
    if (current !== null && size + need > maxBytes) {
      bodies.push({ body: current, count });
      current = null;
      size = 0;
      count = 0;
    }
    if (current === null) {
      current = {};
      size = overhead;
    }
    for (const [key, elements] of Object.entries(items)) (current[key] ??= []).push(...elements);
    size += need;
    count += weight;
  }
  if (current !== null) bodies.push({ body: current, count });
  return bodies.map(({ body, count: weight }) => {
    const document = { ...wrapper, ...body };
    check(byteLength(document, options) <= maxBytes, "CHUNK_TOO_LARGE", `${name}: 파일이 ${maxBytes}바이트를 넘습니다.`);
    return { document, weight };
  });
}

/** 부모 계획이 한 번 쓰는 공통 파일 문서 목록. fields(스칼라·객체)는 첫 파일에만, 배열은 원소 경계로 나눠 담는다. */
export function commonDocuments(normalized: Obj, runId: string, maxBytes: number, mode: NumberMode = "python"): Obj[] {
  const options = commonJsonOptions(mode);
  const skip = new Set<string>([...PEOPLE_ARRAYS, ...COMMON_ARRAYS, ...NOT_STORED]);
  const fields: Obj = {};
  for (const [key, value] of Object.entries(normalized)) if (!skip.has(key)) fields[key] = value;
  const arrays: Record<string, unknown[]> = { questions: (required(normalized, "questions") as Obj[]).map(slimQuestion) };
  for (const key of ["warnings", "notTaken"]) {
    if (Array.isArray(normalized[key])) arrays[key] = normalized[key];
    else if (key in normalized) fields[key] = normalized[key];
  }
  const wrapper = { schemaVersion: SCHEMA_COMMON, runId };
  const headBudget = maxBytes - byteLength({ fields }, options) - 16;
  const groups: PackGroup[] = Object.entries(arrays).flatMap(([key, elements]) => elements.map(element => ({ items: { [key]: [element] }, weight: 1 })));
  const packed = groups.length ? pack(groups, { ...wrapper, seq: 99 }, headBudget, "common", options) : [];
  const documents: Obj[] = packed.map(({ document }, offset) => {
    document.seq = offset + 1;
    return document;
  });
  if (!documents.length) documents.push({ ...wrapper, seq: 1 });
  const rest: Obj = {};
  for (const [key, value] of Object.entries(documents[0] as Obj)) if (!["schemaVersion", "runId", "seq"].includes(key)) rest[key] = value;
  documents[0] = { schemaVersion: SCHEMA_COMMON, runId, seq: 1, fields, ...rest };
  for (const document of documents) check(byteLength(document, options) <= maxBytes, "CHUNK_TOO_LARGE", `common: 파일이 ${maxBytes}바이트를 넘습니다.`);
  return documents;
}

export interface PlanDocuments {
  commonFiles: ArtifactFile[];
  planFile: ArtifactFile;
  plan: Obj;
  planSha256: string;
  hold: { Step: number; RunError: string; reviewRequiredCount: number } | null;
}

/** 전체 계산 결과(normalized.full)에서 common 파일들과 plan을 만든다. 보류면 hold에 값을 담는다(만들어는 둔다. 쓸지는 호출자가 정한다). */
export function buildPlanDocuments(normalized: Obj, paramOverrides?: ChunkParamOverrides | null, runIdOverride?: string | null, mode: NumberMode = "python"): PlanDocuments {
  const params = resolveParams(paramOverrides);
  const runId = runIdOverride || (normalized.runId as string);
  const ids = personIds(normalized);
  const size = params.chunkSize;
  const groups: string[][] = [];
  for (let start = 0; start < ids.length; start += size) groups.push(ids.slice(start, start + size));
  check(groups.length <= MAX_CHUNKS, "PLAN_INVALID", `구간 ${groups.length}개는 파일 이름 번호(3자리) 한도 ${MAX_CHUNKS}를 넘습니다.`);
  const commonOptions = commonJsonOptions(mode);
  const commonFiles = commonDocuments(normalized, runId, params.maxFileBytes, mode)
    .map(document => makeFile(commonFileName(document.seq), encode(document, commonOptions)));
  const requiredCount = reviewRequiredCount(normalized.candidates);
  const plan: Obj = {
    schemaVersion: SCHEMA_PLAN, runId, batchKey: normalized.batchKey, inputHash: normalized.inputHash, criteriaVersion: normalized.criteriaVersion,
    params, order: "personKey-asc", headcount: ids.length, chunkCount: groups.length, orderHash: orderHash(ids),
    chunks: groups.map((keys, offset) => ({ no: offset + 1, first: offset * size + 1, last: offset * size + keys.length, personKeys: keys })),
    reviewRequiredCount: requiredCount, common: { files: commonFiles.map(file => entryOf(file)) },
  };
  const planFile = makeFile(PLAN_NAME, encode(plan, artifactJsonOptions(mode)));
  const hold = requiredCount > REVIEW_LIMIT ? { Step: 5, RunError: reviewLimitMessage(requiredCount), reviewRequiredCount: requiredCount } : null;
  return { commonFiles, planFile, plan, planSha256: planFile.sha256, hold };
}

export function checkPlan(plan: unknown): Obj {
  check(isObj(plan) && plan.schemaVersion === SCHEMA_PLAN, "PLAN_INVALID", "plan.json이 contoso-chunk-plan-v1이 아닙니다.");
  for (const key of ["runId", "batchKey", "inputHash", "criteriaVersion", "orderHash", "headcount", "chunkCount", "chunks", "params"]) {
    check(key in plan, "PLAN_INVALID", `plan.json에 ${key}가 없습니다.`);
  }
  const chunks = plan.chunks;
  check(Array.isArray(chunks) && chunks.length === plan.chunkCount && plan.chunkCount > 0, "PLAN_INVALID", "plan.json의 구간 목록이 chunkCount와 다릅니다.");
  (chunks as unknown[]).forEach((entry, offset) => {
    check(isObj(entry) && entry.no === offset + 1 && Array.isArray(entry.personKeys) && entry.personKeys.length > 0,
      "PLAN_INVALID", `plan.json 구간 ${offset + 1}의 번호·인원 목록이 잘못되었습니다.`);
  });
  return plan;
}

export function parsePlan(raw: Uint8Array): Obj {
  let plan: unknown;
  try {
    plan = JSON.parse(decodeUtf8Sig(raw));
  } catch (error) {
    throw new ChunkError("PLAN_INVALID", `plan.json을 읽을 수 없습니다: ${error instanceof Error ? error.message : String(error)}`);
  }
  return checkPlan(plan);
}

export function planEntry(plan: Obj, no: unknown): Obj {
  check(isInt(no) && no >= 1 && no <= plan.chunkCount, "PLAN_INVALID", `구간 번호 ${String(no)}가 1..${plan.chunkCount} 범위가 아닙니다.`);
  return plan.chunks[(no as number) - 1];
}

/** 계획과 지금 계산한 전체 결과가 같은 입력·같은 순서인지 확인한다. 다르면 PLAN_ORDER_MISMATCH(원본이 중간에 바뀐 경우 등). */
export function checkAgainstPlan(normalized: Obj, plan: Obj): void {
  for (const field of ["runId", "batchKey", "inputHash", "criteriaVersion"]) {
    check(normalized[field] === plan[field], "PLAN_ORDER_MISMATCH", `계획의 ${field}와 이번 계산의 값이 다릅니다. 계획 이후 원본이 바뀌었을 수 있습니다.`);
  }
  const ids = personIds(normalized);
  check(ids.length === plan.headcount, "PLAN_ORDER_MISMATCH", `계획 인원 ${plan.headcount}명과 이번 계산 ${ids.length}명이 다릅니다.`);
  check(orderHash(ids) === plan.orderHash, "PLAN_ORDER_MISMATCH", "응시자 순서(orderHash)가 계획과 다릅니다. 계획 이후 원본이 바뀌었을 수 있습니다.");
  const flat = (plan.chunks as Obj[]).flatMap(entry => entry.personKeys as string[]);
  check(deepEqual(flat, ids), "PLAN_ORDER_MISMATCH", "계획의 구간별 인원 목록이 전체 순서와 맞지 않습니다.");
}

/** 전체 계산 결과에서 no번 구간만 내보낸 구간 입력(normalized.chunk)을 만든다. 값은 전체 한 번 계산과 같고 notTaken(이름·이메일 목록)만 뺀다. */
export function selectChunk(normalized: Obj, plan: Obj, no: number, planSha: string | null = null): Obj {
  checkPlan(plan);
  checkAgainstPlan(normalized, plan);
  const entry = planEntry(plan, no);
  const keys = entry.personKeys as string[];
  const rank = new Map(keys.map((key, offset) => [key, offset]));
  const byRank = (idOf: (item: Obj) => string) => (a: Obj, b: Obj) => (rank.get(idOf(a)) as number) - (rank.get(idOf(b)) as number);
  const result: Obj = {};
  for (const [key, value] of Object.entries(normalized)) if (!CHUNK_LOCAL_OMIT.includes(key)) result[key] = value;
  result.candidates = (normalized.candidates as Obj[]).filter(item => rank.has(item.id)).sort(byRank(item => item.id));
  result.responses = (normalized.responses as Obj[]).filter(item => rank.has(item.employeeId)).sort(byRank(item => item.employeeId));
  result.diagnosticEvidence = (normalized.diagnosticEvidence as Obj[]).filter(item => rank.has(item.employeeId)).sort(byRank(item => item.employeeId));
  result[CHUNK_MARKER] = { no, first: entry.first, last: entry.last, personKeys: keys, orderHash: plan.orderHash, planSha256: planSha };
  return result;
}

/** 구간 입력이 이 계획의 이 구간인지 확인한다(정본 check_chunk_input). */
export function checkChunkInput(normalizedChunk: Obj, plan: Obj, no: unknown, planSha: string | null): Obj {
  const marker = normalizedChunk[CHUNK_MARKER];
  check(isObj(marker), "CHUNK_INCONSISTENT", "구간 입력(normalized.chunk.json)이 아닙니다. process_inputs.py --plan/--chunk로 만든 파일이 필요합니다.");
  const entry = planEntry(plan, no);
  check(marker.no === no && deepEqual(marker.personKeys, entry.personKeys) && marker.orderHash === plan.orderHash,
    "CHUNK_INCONSISTENT", "구간 입력이 계획의 이 구간과 맞지 않습니다.");
  if (planSha !== null && marker.planSha256 !== null && marker.planSha256 !== undefined) {
    check(marker.planSha256 === planSha, "CHUNK_INCONSISTENT", "구간 입력을 만들 때의 계획과 지금 계획이 다릅니다.");
  }
  for (const field of ["runId", "batchKey", "inputHash", "criteriaVersion"]) {
    check(normalizedChunk[field] === plan[field], "CHUNK_INCONSISTENT", `구간 입력의 ${field}가 계획과 다릅니다.`);
  }
  const ids = (normalizedChunk.candidates as Obj[]).map(candidate => candidate.id);
  check(deepEqual(ids, entry.personKeys), "CHUNK_INCONSISTENT", "구간 입력의 후보가 계획의 인원 목록과 다릅니다.");
  return entry;
}

export interface ChunkPart { file: ArtifactFile; kind: "people" | "diagnostics"; seq: number; items: number }
export interface ChunkDocuments { parts: ChunkPart[]; meta: Obj; metaFile: ArtifactFile }

/** 한 자식의 저장 파일(people·diag 파트)과 meta를 만든다. meta는 파일을 올린 뒤 마지막에 올린다(그 순서는 호출자의 몫). */
export function chunkDocuments(
  normalizedChunk: Obj, diagnostics: Obj[], plan: Obj, planSha: string, attempt: number, childRunId: string | null = null, mode: NumberMode = "python",
): ChunkDocuments {
  checkPlan(plan);
  check(isInt(attempt) && attempt >= 1, "PLAN_INVALID", "attempt는 1 이상의 정수여야 합니다.");
  const no = isObj(normalizedChunk[CHUNK_MARKER]) ? normalizedChunk[CHUNK_MARKER].no : undefined;
  const entry = checkChunkInput(normalizedChunk, plan, no, planSha);
  const maxBytes = plan.params.maxFileBytes as number;
  const keys = entry.personKeys as string[];
  const keySet = new Set(keys);
  const options = artifactJsonOptions(mode);
  const candidates = new Map((normalizedChunk.candidates as Obj[]).map(candidate => [candidate.id as string, candidate]));
  const responses = new Map<string, Obj[]>();
  const evidence = new Map<string, Obj[]>();
  for (const item of normalizedChunk.responses as Obj[]) (responses.get(item.employeeId) ?? responses.set(item.employeeId, []).get(item.employeeId) as Obj[]).push(item);
  for (const item of normalizedChunk.diagnosticEvidence as Obj[]) (evidence.get(item.employeeId) ?? evidence.set(item.employeeId, []).get(item.employeeId) as Obj[]).push(slimEvidence(item));
  const drafts = new Map<string, Obj>();
  for (const item of diagnostics) {
    check(!drafts.has(item.employeeId), "CHUNK_INCONSISTENT", "진단의 응시자가 중복되었습니다.");
    drafts.set(item.employeeId, item);
  }
  check(drafts.size === keys.length && keys.every(key => drafts.has(key)), "CHUNK_INCONSISTENT", `구간 ${no}: 진단이 계획 구간의 인원과 맞지 않습니다.`);
  check([...responses.keys()].every(key => keySet.has(key)) && [...evidence.keys()].every(key => keySet.has(key)), "CHUNK_INCONSISTENT", `구간 ${no}: 구간 밖 사람의 응답·근거가 있습니다.`);
  const base = { runId: plan.runId, chunkNo: no, attempt };
  const peopleGroups: PackGroup[] = keys.map(key => ({
    items: { candidates: [candidates.get(key)], responses: responses.get(key) ?? [], diagnosticEvidence: evidence.get(key) ?? [] }, weight: 1,
  }));
  const diagGroups: PackGroup[] = keys.map(key => ({ items: { diagnostics: [drafts.get(key)] }, weight: 1 }));
  const parts: ChunkPart[] = [];
  for (const [kind, schema, groups, label] of [
    ["people", SCHEMA_PEOPLE, peopleGroups, "people"], ["diagnostics", SCHEMA_DIAG, diagGroups, "diag"],
  ] as const) {
    pack(groups, { schemaVersion: schema, ...base, seq: 99 }, maxBytes, `${chunkPrefix(no, attempt)}.${label}`, options).forEach(({ document, weight }, offset) => {
      document.seq = offset + 1;
      parts.push({ file: makeFile(partName(no, attempt, label, offset + 1), encode(document, options)), kind, seq: offset + 1, items: weight });
    });
  }
  const chunkCandidates = keys.map(key => candidates.get(key) as Obj);
  const chunkDrafts = keys.map(key => drafts.get(key) as Obj);
  const sumLengths = (map: Map<string, Obj[]>) => [...map.values()].reduce((total, list) => total + list.length, 0);
  const meta: Obj = {
    schemaVersion: SCHEMA_META, runId: plan.runId, childRunId: childRunId ?? null, batchKey: plan.batchKey,
    chunkNo: no, attempt, first: entry.first, last: entry.last, planSha256: planSha, orderHash: plan.orderHash, inputHash: plan.inputHash,
    criteriaVersion: plan.criteriaVersion, personKeys: keys,
    counts: { candidates: chunkCandidates.length, responses: sumLengths(responses), evidence: sumLengths(evidence), diagnostics: chunkDrafts.length },
    reviewTargetCount: mailReviewCount(chunkCandidates),
    reviewLimitCount: reviewLimitCount(chunkCandidates, chunkDrafts),
    textCheckFailed: textCheckFailedCount(chunkCandidates, chunkDrafts),
    files: parts.map(part => entryOf(part.file, { kind: part.kind, seq: part.seq, items: part.items })),
    encoding: "json", maxFileBytes: maxBytes,
  };
  return { parts, meta, metaFile: makeFile(chunkMetaName(no, attempt), encode(meta, options)) };
}

export { compareCodePoints };
