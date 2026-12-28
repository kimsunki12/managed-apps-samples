// B′ 방식(부모·자식 실행 + 사람 구간 조각)으로 올린 실행의 결과를 읽는다. 파일 규칙은 B프라임_계약서 §1과 같다.
// 색인(result-index.json)에 적힌 파일만 읽고, 모든 파일이 색인의 크기·SHA-256과 맞고 서로의 교차 검사(실행·구간·사람 순서·건수)도 통과할 때만
// normalized.json · diagnostics.json 한 객체로 합쳐 돌려준다. 하나라도 다르면 던지고, 틀린 값을 일부라도 돌려주지 않는다.
// resultChunks.ts의 조각 읽기(㉮)와는 따로 움직이며, 서로를 실행 시점에 불러오지 않는다(필요한 읽기 함수는 createIndexRoute에 넘겨 받는다).

export const RESULT_INDEX_NAME = "result-index.json";
export const RESULT_INDEX_SCHEMA = "contoso-result-index-v2";
const INDEX_FAMILY = "contoso-result-index-";
const META_SCHEMA = "contoso-chunk-meta-v1";
const COMMON_SCHEMA = "contoso-chunk-common-v1";
const PEOPLE_SCHEMA = "contoso-chunk-people-v1";
const DIAG_SCHEMA = "contoso-chunk-diag-v1";

// 앱이 받아들이는 상한. 계약서 기본(파일 하나 ≤ 60,000B)보다 넉넉히 잡아, 저장 한도 실측으로 값이 바뀌어도 앱을 고치지 않게 한다.
const MAX_FILE_BYTES = 200_000;
const MAX_TOTAL_BYTES = 60_000_000;
const MAX_FILES = 5_000;
const MAX_CHUNKS = 1_000;
const MAX_SEQ = 99;
const MAX_ATTEMPT = 99;
const MAX_HEADCOUNT = 1_000_000;
const READ_CONCURRENCY = 6;
// 연 · 차수 묶음 화면(③)은 분야 회차(운영 26개)를 돌아가며 모두 읽는다. 기억이 분야 수보다 적으면 반복 읽기마다 조각을 전부 다시 받으므로 넉넉히 둔다
export const MAX_SESSIONS = 40;
const HEX = /^[0-9a-f]{64}$/;
const encoder = new TextEncoder();

type Json = Record<string, unknown>;
export type IndexPartKind = "people" | "diagnostics";
export interface IndexFile { name: string; bytes: number; sha256: string }
export interface IndexPart extends IndexFile { kind: IndexPartKind; seq: number; items: number }
export interface IndexChunk {
  no: number; attempt: number; first: number; last: number;
  candidateCount: number; reviewTargetCount: number; reviewLimitCount: number;
  meta: IndexFile; files: IndexPart[];
}
export interface ResultIndex {
  runId: string; batchKey: string; inputHash: string; planSha256: string; criteriaVersion: string;
  headcount: number; common: IndexFile[]; chunks: IndexChunk[];
  summary: { candidateCount: number; reviewTargetCount: number; reviewLimitCount: number; totalBytes: number };
}

// 파일 이름은 색인의 글자를 믿지 않고 번호에서 만들어 같은지 비교한다(경로를 바꿔치는 이름을 막는다).
const pad = (value: number, width: number) => String(value).padStart(width, "0");
export const commonFileName = (seq: number) => `common.p${pad(seq, 2)}.json`;
export const chunkMetaName = (no: number, attempt: number) => `c${pad(no, 3)}.a${attempt}.meta.json`;
export const indexPartName = (no: number, attempt: number, kind: IndexPartKind, seq: number) =>
  `c${pad(no, 3)}.a${attempt}.${kind === "people" ? "people" : "diag"}.p${pad(seq, 2)}.json`;

function record(value: unknown, label: string): Json {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label}: 객체가 필요합니다.`);
  return value as Json;
}
function list(value: unknown, label: string, max: number): unknown[] {
  if (!Array.isArray(value) || !value.length || value.length > max) throw new Error(`${label}: 목록이 올바르지 않습니다.`);
  return value;
}
function array(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${label}: 배열이 필요합니다.`);
  return value;
}
function int(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) throw new Error(`${label}: 올바른 정수가 필요합니다.`);
  return value;
}
function hex(value: unknown, label: string): string {
  if (typeof value !== "string" || !HEX.test(value)) throw new Error(`${label}: 검증값이 올바르지 않습니다.`);
  return value;
}
function idOf(value: unknown, key: string, label: string): string {
  const id = record(value, label)[key];
  if (typeof id !== "string" || !id) throw new Error(`${label}: ${key}가 필요합니다.`);
  return id;
}

function fileEntry(value: unknown, expectedName: string, label: string): IndexFile {
  const item = record(value, `${RESULT_INDEX_NAME} ${label}`);
  if (item.name !== expectedName) throw new Error(`${RESULT_INDEX_NAME}: ${label}의 파일 이름이 올바르지 않습니다.`);
  return { name: expectedName, bytes: int(item.bytes, `${expectedName} 크기`, 1, MAX_FILE_BYTES), sha256: hex(item.sha256, `${expectedName} 검증값`) };
}

/** 색인의 모양과 안쪽 일관성(구간 이음새 · 건수 합 · 파일 이름 · 번호)을 검사한다. 요청한 회차·실행과 다르면 던진다. */
export function parseResultIndex(value: unknown, runId: string, batchKey: string): ResultIndex {
  const root = record(value, RESULT_INDEX_NAME);
  if (root.schemaVersion !== RESULT_INDEX_SCHEMA) throw new Error(`${RESULT_INDEX_NAME}: 형식 버전이 다릅니다.`);
  if (root.runId !== runId || root.batchKey !== batchKey) throw new Error(`${RESULT_INDEX_NAME}: 회차·실행이 요청과 다릅니다.`);
  const inputHash = hex(root.inputHash, "inputHash");
  const planSha256 = hex(root.planSha256, "planSha256");
  if (typeof root.criteriaVersion !== "string" || !root.criteriaVersion) throw new Error(`${RESULT_INDEX_NAME}: criteriaVersion이 올바르지 않습니다.`);
  const headcount = int(root.headcount, "headcount", 1, MAX_HEADCOUNT);
  const chunkCount = int(root.chunkCount, "chunkCount", 1, MAX_CHUNKS);

  let fileCount = 0;
  let listedBytes = 0;
  const counted = (file: IndexFile): IndexFile => {
    fileCount += 1;
    listedBytes += file.bytes;
    if (fileCount > MAX_FILES || listedBytes > MAX_TOTAL_BYTES) throw new Error(`${RESULT_INDEX_NAME}: 파일 수 · 크기 합이 한도를 넘습니다.`);
    return file;
  };
  const common = list(record(root.common, "common").files, "common 파일", MAX_SEQ)
    .map((item, offset) => counted(fileEntry(item, commonFileName(offset + 1), `common ${offset + 1}번`)));

  const chunkItems = list(root.chunks, "chunks", MAX_CHUNKS);
  if (chunkItems.length !== chunkCount) throw new Error(`${RESULT_INDEX_NAME}: chunkCount가 구간 수와 다릅니다.`);
  let next = 1;
  let reviewTargetCount = 0;
  let reviewLimitCount = 0;
  const chunks: IndexChunk[] = chunkItems.map((item, offset) => {
    const no = offset + 1;
    const label = `구간 ${no}`;
    const chunk = record(item, `${RESULT_INDEX_NAME} ${label}`);
    if (chunk.no !== no) throw new Error(`${RESULT_INDEX_NAME}: ${label}의 번호·순서가 올바르지 않습니다.`);
    const attempt = int(chunk.attempt, `${label} attempt`, 1, MAX_ATTEMPT);
    const first = int(chunk.first, `${label} first`, 1, headcount);
    const last = int(chunk.last, `${label} last`, first, headcount);
    const candidateCount = int(chunk.candidateCount, `${label} candidateCount`, 1, headcount);
    if (first !== next || candidateCount !== last - first + 1) throw new Error(`${RESULT_INDEX_NAME}: ${label}이 앞 구간과 이어지지 않습니다.`);
    next = last + 1;
    const targets = int(chunk.reviewTargetCount, `${label} reviewTargetCount`, 0, candidateCount);
    const limits = int(chunk.reviewLimitCount, `${label} reviewLimitCount`, 0, candidateCount);
    reviewTargetCount += targets;
    reviewLimitCount += limits;
    const meta = counted(fileEntry(chunk.meta, chunkMetaName(no, attempt), `${label} meta`));
    const seqs: Record<IndexPartKind, number> = { people: 0, diagnostics: 0 };
    const items: Record<IndexPartKind, number> = { people: 0, diagnostics: 0 };
    const files = list(chunk.files, `${label} 파일`, 2 * MAX_SEQ).map((fileItem, fileOffset): IndexPart => {
      const entry = record(fileItem, `${RESULT_INDEX_NAME} ${label} 파일 ${fileOffset + 1}`);
      const kind = entry.kind;
      if (kind !== "people" && kind !== "diagnostics") throw new Error(`${RESULT_INDEX_NAME}: ${label} 파일 ${fileOffset + 1}의 종류가 올바르지 않습니다.`);
      const seq = seqs[kind] + 1;
      if (seq > MAX_SEQ || entry.seq !== seq) throw new Error(`${RESULT_INDEX_NAME}: ${label} ${kind} 파일의 순번이 올바르지 않습니다.`);
      seqs[kind] = seq;
      const file = counted(fileEntry(entry, indexPartName(no, attempt, kind, seq), `${label} ${kind} ${seq}번`));
      const itemCount = int(entry.items, `${file.name} items`, 1, candidateCount);
      items[kind] += itemCount;
      return { ...file, kind, seq, items: itemCount };
    });
    if (!seqs.people || !seqs.diagnostics || items.people !== candidateCount || items.diagnostics !== candidateCount) {
      throw new Error(`${RESULT_INDEX_NAME}: ${label}의 사람 · 진단 파일이 구간 인원을 다 덮지 않습니다.`);
    }
    return { no, attempt, first, last, candidateCount, reviewTargetCount: targets, reviewLimitCount: limits, meta, files };
  });
  if (next - 1 !== headcount) throw new Error(`${RESULT_INDEX_NAME}: 구간이 headcount를 다 덮지 않습니다.`);

  const summary = record(root.summary, "summary");
  if (int(summary.candidateCount, "summary.candidateCount", 0, MAX_HEADCOUNT) !== headcount ||
    int(summary.reviewTargetCount, "summary.reviewTargetCount", 0, MAX_HEADCOUNT) !== reviewTargetCount ||
    int(summary.reviewLimitCount, "summary.reviewLimitCount", 0, MAX_HEADCOUNT) !== reviewLimitCount) {
    throw new Error(`${RESULT_INDEX_NAME}: summary가 구간 합과 다릅니다.`);
  }
  const totalBytes = int(summary.totalBytes, "summary.totalBytes", 0, Number.MAX_SAFE_INTEGER);
  return { runId, batchKey, inputHash, planSha256, criteriaVersion: root.criteriaVersion, headcount, common, chunks,
    summary: { candidateCount: headcount, reviewTargetCount, reviewLimitCount, totalBytes } };
}

export type IndexResultName = "normalized.json" | "diagnostics.json";
export interface IndexDeps {
  /** 단일 파일 읽기와 같은 JSON 읽기(색인용). 파일이 없으면 던진다. */
  json(fileName: string): Promise<unknown>;
  /** 응답 모양을 그대로 돌려주는 읽기(조각 · 명세용). */
  raw(fileName: string): Promise<unknown>;
  /** 응답 모양이 무엇이든 명세의 크기·SHA-256과 맞는 글자를 찾아 돌려주고, 못 찾으면 던진다. */
  verifiedText(raw: unknown, file: { name: string; size: number; sha256: string }): Promise<string>;
  /** 응답 모양이 무엇이든 글자로 볼 수 있는 후보를 모두 돌려준다(구간 명세 끝 줄바꿈 예외용). 오류 상태 · 잘린 응답이면 던진다. */
  texts(raw: unknown, name: string): string[];
  sha256Hex(text: string): Promise<string>;
}
export interface IndexRoute {
  /** 색인이 없으면 undefined(이 방식이 아닌 실행), 색인이 있는데 올바르지 않거나 파일이 다르면 던진다. */
  read(fileName: string): Promise<{ value: unknown } | undefined>;
  /** 색인 파일만 미리 요청해 둔다(조각은 받지 않는다). 결과 · 오류는 뒤의 read가 그대로 쓴다. */
  prefetch(): void;
}

type Limiter = <T>(task: () => Promise<T>) => Promise<T>;
function limiter(max: number): Limiter {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active < max) active += 1;
    else await new Promise<void>(resolve => waiting.push(resolve)); // 자리를 넘겨받으면 이미 센 자리다
    try { return await task(); } finally {
      const nextTask = waiting.shift();
      if (nextTask) nextTask(); else active -= 1;
    }
  };
}

// 검증을 마치고 파싱한 파일은 (이름, SHA-256)으로 기억한다. 5초마다 다시 읽어도 색인(작은 파일)만 다시 받고, 바뀐 파일만 새로 받는다.
// 실행(회차/실행 ID)마다 하나씩, 최근 MAX_SESSIONS개만 둔다(메모리 상한).
interface Session { parts: Map<string, Promise<Json>>; limit: Limiter }
const sessions = new Map<string, Session>();
export function resetResultIndexCache(): void { sessions.clear(); }
function sessionOf(base: string): Session {
  let session = sessions.get(base);
  if (session) sessions.delete(base);
  else session = { parts: new Map(), limit: limiter(READ_CONCURRENCY) };
  sessions.set(base, session);
  while (sessions.size > MAX_SESSIONS) sessions.delete(sessions.keys().next().value as string);
  return session;
}
const partKey = (file: IndexFile) => `${file.name}|${file.sha256}`;
/** 색인에서 빠진 파일(옛 시도 등)의 기억은 버린다. */
function prune(session: Session, index: ResultIndex): void {
  const wanted = new Set<string>();
  for (const file of index.common) wanted.add(partKey(file));
  for (const chunk of index.chunks) {
    wanted.add(partKey(chunk.meta));
    for (const file of chunk.files) wanted.add(partKey(file));
  }
  for (const key of session.parts.keys()) if (!wanted.has(key)) session.parts.delete(key);
}

/** 읽기 오류가 「파일 없음」인지. SharePoint는 없는 파일에 404(… does not exist)를 준다 */
export function isNotFoundError(error: unknown): boolean {
  const message = error && typeof (error as { message?: unknown }).message === "string" ? (error as Error).message : String(error);
  return /\b404\b|does not exist|not found|FileNotFound/i.test(message);
}
/** 결과 명세·색인 파일이 있는데(또는 있는지 모르는데) 읽거나 풀지 못한 오류. 「파일 없음」과 달리 화면에 보여야 한다 */
export class LocatorReadError extends Error {}
function fromBase64(text: string, name: string): Uint8Array {
  let binary: string;
  try { binary = atob(text); } catch { throw new Error(`${name}: 읽어 온 조각이 명세와 다릅니다.`); }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
/** {statusCode, body} 껍질을 벗기고({"$content"} base64도 풀어) 오류 상태를 던진다. 나머지 모양은 그대로 둔다. */
function unwrap(raw: unknown, name: string): unknown {
  let value = raw;
  for (let depth = 0; depth < 3 && value && typeof value === "object" && !Array.isArray(value) && !(value instanceof Uint8Array) && !(value instanceof ArrayBuffer); depth += 1) {
    const envelope = value as Json;
    if ("statusCode" in envelope) {
      const status = envelope.statusCode;
      if (typeof status !== "number" || status < 200 || status >= 300) throw new Error(`${name}: HTTP ${String(status)}`);
      if ("body" in envelope) { value = envelope.body; continue; }
    }
    if (typeof envelope["$content"] === "string") return fromBase64(envelope["$content"], name);
    break;
  }
  return value;
}
/**
 * 구간 명세(meta)에만 주는 예외: 파일 끝에 줄바꿈(LF) 정확히 1바이트가 더 있고, 그것을 뺀 글자가 색인의 크기·SHA-256과 맞을 때 뺀 글자를 돌려준다.
 * 스킬이 meta를 쓸 때 끝에 줄바꿈을 붙이고 색인에는 붙이기 전 값을 적은 경우를 위한 것이다. 그 밖의 모든 불일치는 undefined(거부)다.
 */
const META_FILE_NAME = /^c\d{3,}\.a\d+\.meta\.json$/;
async function metaWithoutTrailingNewline(deps: IndexDeps, raw: unknown, file: IndexFile): Promise<string | undefined> {
  if (!META_FILE_NAME.test(file.name)) return undefined;
  let candidates: string[];
  try { candidates = deps.texts(raw, file.name); } catch { return undefined; }
  for (const candidate of candidates) {
    if (!candidate.endsWith("\n") || encoder.encode(candidate).length !== file.bytes + 1) continue;
    const stripped = candidate.slice(0, -1);
    if (encoder.encode(stripped).length === file.bytes && await deps.sha256Hex(stripped) === file.sha256) return stripped;
  }
  return undefined;
}
/** 읽은 글자가 색인의 크기·SHA-256과 맞을 때만 돌려준다. 날 글자는 바로 확인하고, 그 밖의 응답 모양은 넘겨 받은 verifiedText가 푼다. */
async function verifiedFileText(deps: IndexDeps, file: IndexFile): Promise<string> {
  const raw = unwrap(await deps.raw(file.name), file.name);
  if (typeof raw === "string" && encoder.encode(raw).length === file.bytes && await deps.sha256Hex(raw) === file.sha256) return raw;
  try {
    return await deps.verifiedText(raw, { name: file.name, size: file.bytes, sha256: file.sha256 });
  } catch (error) {
    const relaxed = await metaWithoutTrailingNewline(deps, raw, file);
    if (relaxed !== undefined) return relaxed;
    throw error;
  }
}
function loadFile(session: Session, deps: IndexDeps, file: IndexFile): Promise<Json> {
  const key = partKey(file);
  const known = session.parts.get(key);
  if (known) return known;
  const task = session.limit(async () => {
    const text = await verifiedFileText(deps, file);
    try { return record(JSON.parse(text), file.name); } catch (error) { throw new Error(`${file.name}: ${error instanceof Error ? error.message : String(error)}`); }
  });
  session.parts.set(key, task);
  task.catch(() => { if (session.parts.get(key) === task) session.parts.delete(key); }); // 실패는 기억하지 않아 다음 읽기에서 다시 받는다
  return task;
}

function checkEnvelope(envelope: Json, name: string, schema: string, keys: readonly string[]): void {
  if ((envelope.schemaVersion ?? envelope.schema) !== schema) throw new Error(`${name}: 형식 버전이 다릅니다.`);
  for (const key of Object.keys(envelope)) {
    if (key !== "schemaVersion" && key !== "schema" && !keys.includes(key)) throw new Error(`${name}: 계약에 없는 항목(${key})이 있습니다.`);
  }
}
function checkPart(envelope: Json, index: ResultIndex, chunk: IndexChunk, part: IndexPart): void {
  if (envelope.runId !== index.runId) throw new Error(`${part.name}: 실행이 색인과 다릅니다.`);
  if (envelope.chunkNo !== chunk.no || envelope.attempt !== chunk.attempt || envelope.seq !== part.seq) throw new Error(`${part.name}: 구간·시도·순번이 색인과 다릅니다.`);
}

interface MetaFacts { personKeys: string[]; responses: number; evidence: number }
/** 자식이 마지막에 쓴 명세(meta)가 색인의 구간 정보와 모두 같은지 본다. */
function checkMeta(index: ResultIndex, chunk: IndexChunk, meta: Json): MetaFacts {
  const name = chunk.meta.name;
  if ((meta.schemaVersion ?? meta.schema) !== META_SCHEMA) throw new Error(`${name}: 형식 버전이 다릅니다.`);
  if (meta.runId !== index.runId || meta.batchKey !== index.batchKey) throw new Error(`${name}: 회차·실행이 색인과 다릅니다.`);
  if (meta.chunkNo !== chunk.no || meta.attempt !== chunk.attempt || meta.first !== chunk.first || meta.last !== chunk.last) throw new Error(`${name}: 구간 번호·범위가 색인과 다릅니다.`);
  if (meta.planSha256 !== index.planSha256 || meta.inputHash !== index.inputHash || meta.criteriaVersion !== index.criteriaVersion) throw new Error(`${name}: 계획·입력·기준 버전이 색인과 다릅니다.`);
  if (meta.reviewTargetCount !== chunk.reviewTargetCount || meta.reviewLimitCount !== chunk.reviewLimitCount) throw new Error(`${name}: 검수 건수가 색인과 다릅니다.`);
  const listed = array(meta.files, `${name} files`);
  if (listed.length !== chunk.files.length) throw new Error(`${name}: 파일 목록이 색인과 다릅니다.`);
  chunk.files.forEach((file, offset) => {
    const entry = record(listed[offset], `${name} files ${offset + 1}`);
    if (entry.name !== file.name || entry.bytes !== file.bytes || entry.sha256 !== file.sha256 || entry.kind !== file.kind || entry.seq !== file.seq || entry.items !== file.items) {
      throw new Error(`${name}: ${file.name}의 파일 정보가 색인과 다릅니다.`);
    }
  });
  const personKeys = array(meta.personKeys, `${name} personKeys`).map(key => {
    if (typeof key !== "string" || !key) throw new Error(`${name}: personKeys가 올바르지 않습니다.`);
    return key;
  });
  const counts = record(meta.counts, `${name} counts`);
  if (personKeys.length !== chunk.candidateCount || counts.candidates !== chunk.candidateCount || counts.diagnostics !== chunk.candidateCount) throw new Error(`${name}: 인원 수가 색인과 다릅니다.`);
  return { personKeys, responses: int(counts.responses, `${name} counts.responses`, 0, Number.MAX_SAFE_INTEGER), evidence: int(counts.evidence, `${name} counts.evidence`, 0, Number.MAX_SAFE_INTEGER) };
}

const COMMON_ARRAYS = ["questions", "warnings", "notTaken"] as const;
const RESERVED_FIELDS: readonly string[] = [...COMMON_ARRAYS, "responses", "candidates", "diagnosticEvidence"];
/** 공통 값(fields는 첫 파일에만)과 배열(questions · warnings · notTaken)을 합친다. */
function mergeCommon(index: ResultIndex, envelopes: Json[]): Json {
  let fields: Json | undefined;
  const arrays: Partial<Record<(typeof COMMON_ARRAYS)[number], unknown[]>> = {};
  for (let offset = 0; offset < envelopes.length; offset += 1) {
    const envelope = envelopes[offset];
    const name = index.common[offset].name;
    checkEnvelope(envelope, name, COMMON_SCHEMA, ["runId", "seq", "fields", ...COMMON_ARRAYS]);
    if (envelope.runId !== index.runId || envelope.seq !== offset + 1) throw new Error(`${name}: 실행·순번이 색인과 다릅니다.`);
    if (offset === 0) fields = record(envelope.fields, `${name} fields`);
    else if ("fields" in envelope) throw new Error(`${name}: 공통 값(fields)은 첫 파일에만 있어야 합니다.`);
    for (const key of COMMON_ARRAYS) {
      if (!(key in envelope)) continue;
      const target = arrays[key] ??= [];
      for (const item of array(envelope[key], `${name} ${key}`)) target.push(item);
    }
  }
  const name = index.common[0].name;
  if (!fields) throw new Error(`${name}: 공통 값(fields)이 없습니다.`);
  const keys = Object.keys(fields);
  if (keys.includes("__proto__") || keys.some(key => RESERVED_FIELDS.includes(key))) throw new Error(`${name}: fields에 쓸 수 없는 이름이 있습니다.`);
  for (const key of ["runId", "batchKey", "inputHash", "criteriaVersion"] as const) {
    if (fields[key] !== index[key]) throw new Error(`${name}: fields.${key}가 색인과 다릅니다.`);
  }
  if (!arrays.questions) throw new Error(`${name}: 문항(questions)이 없습니다.`);
  return { ...fields, questions: arrays.questions, ...(arrays.warnings ? { warnings: arrays.warnings } : {}), ...(arrays.notTaken ? { notTaken: arrays.notTaken } : {}) };
}

function filesToRead(index: ResultIndex, name: IndexResultName): IndexFile[] {
  const kind: IndexPartKind = name === "normalized.json" ? "people" : "diagnostics";
  const files: IndexFile[] = name === "normalized.json" ? [...index.common] : [];
  for (const chunk of index.chunks) {
    files.push(chunk.meta);
    for (const file of chunk.files) if (file.kind === kind) files.push(file);
  }
  return files;
}

function assembleNormalized(index: ResultIndex, byName: Map<string, Json>): Json {
  const common = mergeCommon(index, index.common.map(file => byName.get(file.name) as Json));
  const candidates: unknown[] = [];
  const responses: unknown[] = [];
  const evidence: unknown[] = [];
  const seen = new Set<string>();
  for (const chunk of index.chunks) {
    const facts = checkMeta(index, chunk, byName.get(chunk.meta.name) as Json);
    let position = 0;
    let responseCount = 0;
    let evidenceCount = 0;
    for (const part of chunk.files) {
      if (part.kind !== "people") continue;
      const envelope = byName.get(part.name) as Json;
      checkEnvelope(envelope, part.name, PEOPLE_SCHEMA, ["runId", "chunkNo", "attempt", "seq", "candidates", "responses", "diagnosticEvidence"]);
      checkPart(envelope, index, chunk, part);
      const own = array(envelope.candidates, `${part.name} candidates`);
      const ownResponses = array(envelope.responses, `${part.name} responses`);
      const ownEvidence = array(envelope.diagnosticEvidence, `${part.name} diagnosticEvidence`);
      if (own.length !== part.items) throw new Error(`${part.name}: 사람 수가 색인과 다릅니다.`);
      const owned = new Set<string>();
      for (const candidate of own) {
        const id = idOf(candidate, "id", `${part.name} 응시자`);
        if (id !== facts.personKeys[position]) throw new Error(`${part.name}: 사람 순서가 구간 명세와 다릅니다.`);
        if (seen.has(id)) throw new Error(`${part.name}: 응시자 식별 키가 겹칩니다.`);
        position += 1;
        seen.add(id);
        owned.add(id);
        candidates.push(candidate);
      }
      for (const item of ownResponses) {
        if (!owned.has(idOf(item, "employeeId", `${part.name} 응답`))) throw new Error(`${part.name}: 이 조각 사람이 아닌 응답이 있습니다.`);
        responses.push(item);
      }
      for (const item of ownEvidence) {
        if (!owned.has(idOf(item, "employeeId", `${part.name} 진단 근거`))) throw new Error(`${part.name}: 이 조각 사람이 아닌 진단 근거가 있습니다.`);
        evidence.push(item);
      }
      responseCount += ownResponses.length;
      evidenceCount += ownEvidence.length;
    }
    if (responseCount !== facts.responses || evidenceCount !== facts.evidence) throw new Error(`${chunk.meta.name}: 응답 · 진단 근거 건수가 조각과 다릅니다.`);
  }
  return { ...common, responses, candidates, diagnosticEvidence: evidence };
}

function assembleDiagnostics(index: ResultIndex, byName: Map<string, Json>): unknown[] {
  const drafts: unknown[] = [];
  const seen = new Set<string>();
  for (const chunk of index.chunks) {
    const facts = checkMeta(index, chunk, byName.get(chunk.meta.name) as Json);
    let position = 0;
    for (const part of chunk.files) {
      if (part.kind !== "diagnostics") continue;
      const envelope = byName.get(part.name) as Json;
      checkEnvelope(envelope, part.name, DIAG_SCHEMA, ["runId", "chunkNo", "attempt", "seq", "diagnostics"]);
      checkPart(envelope, index, chunk, part);
      const own = array(envelope.diagnostics, `${part.name} diagnostics`);
      if (own.length !== part.items) throw new Error(`${part.name}: 진단 수가 색인과 다릅니다.`);
      for (const draft of own) {
        const id = idOf(draft, "employeeId", `${part.name} 진단`);
        if (id !== facts.personKeys[position]) throw new Error(`${part.name}: 진단 순서가 구간 명세와 다릅니다.`);
        if (seen.has(id)) throw new Error(`${part.name}: 진단 식별 키가 겹칩니다.`);
        position += 1;
        seen.add(id);
        drafts.push(draft);
      }
    }
  }
  return drafts;
}

/**
 * 색인(result-index.json)을 읽어 결과 파일(normalized.json · diagnostics.json)을 조립한다. 색인은 작아서 읽을 때마다 다시 받고,
 * 색인에 적힌 파일은 (이름, SHA-256)으로 기억해 바뀐 것만 새로 받는다. 파일은 동시에 READ_CONCURRENCY개까지 읽는다.
 */
export function createIndexRoute(deps: IndexDeps, batchKey: string, runId: string): IndexRoute {
  const base = `${batchKey}/${runId}`;
  let loaded: Promise<ResultIndex | undefined> | undefined;
  /** 색인 파일이 없거나(404) 이 방식의 색인이 아니면 undefined, 그 밖의 읽기 오류나 이 방식인데 올바르지 않으면 던진다. 읽기 한 번에 한 번만 읽는다. */
  const loadIndex = (): Promise<ResultIndex | undefined> => loaded ??= (async () => {
    let value: unknown;
    try { value = await deps.json(RESULT_INDEX_NAME); } catch (error) {
      if (isNotFoundError(error)) return undefined;
      throw new LocatorReadError(`결과 색인(${RESULT_INDEX_NAME})을 읽지 못했습니다: ${error instanceof Error ? error.message : String(error)}`);
    }
    const version = value && typeof value === "object" ? (value as Json).schemaVersion : undefined;
    if (typeof version !== "string" || !version.startsWith(INDEX_FAMILY)) return undefined;
    return parseResultIndex(value, runId, batchKey);
  })();
  return {
    prefetch() { loadIndex().catch(() => undefined); },
    async read(fileName) {
      if (fileName !== "normalized.json" && fileName !== "diagnostics.json") return undefined;
      const index = await loadIndex();
      if (!index) return undefined;
      const session = sessionOf(base);
      prune(session, index);
      const files = filesToRead(index, fileName);
      const envelopes = await Promise.all(files.map(file => loadFile(session, deps, file)));
      const byName = new Map(files.map((file, offset) => [file.name, envelopes[offset]]));
      return { value: fileName === "normalized.json" ? assembleNormalized(index, byName) : assembleDiagnostics(index, byName) };
    },
  };
}
