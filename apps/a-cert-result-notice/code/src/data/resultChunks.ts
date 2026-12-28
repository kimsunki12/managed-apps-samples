// 결과 파일(normalized.json · diagnostics.json)을 작은 조각으로 올린 실행을 읽는다.
// 조각 이름·명세 형식은 스킬의 result_chunks.py와 같다. 조각을 합친 글자가 명세의 크기·SHA-256과 모두 맞을 때만 돌려준다.
// 세 번째 방식(B′ 색인 + 사람 구간 조각)은 resultIndex.ts가 읽고, createResultReader가 단일 파일 → 이 조각 방식 → 색인 순서로 찾는다.

import { createIndexRoute, isNotFoundError, LocatorReadError, resetResultIndexCache } from "./resultIndex.ts";

export const CHUNK_MANIFEST_NAME = "result-chunks.json";
export const CHUNK_SCHEMA = "contoso-result-chunks-v1";
export type ChunkKind = "normalized" | "diagnostics";
export interface ChunkPart { name: string; size: number; sha256: string }
export interface ChunkEntry { size: number; sha256: string; parts: ChunkPart[] }
export interface ChunkManifest {
  runId: string; batchKey: string; files: Record<ChunkKind, ChunkEntry>;
  summary?: { candidateCount: number; reviewTargetCount: number };
}

const MAX_PARTS = 400;
const MAX_PART_BYTES = 200_000;
const MAX_TOTAL_BYTES = 40_000_000;
const READ_CONCURRENCY = 6;
const HEX = /^[0-9a-f]{64}$/;
const encoder = new TextEncoder();

export const chunkKindOf = (name: string): ChunkKind => name === "normalized.json" ? "normalized" : "diagnostics";
export const chunkPartName = (kind: ChunkKind, index: number) => `${kind}.part${String(index).padStart(4, "0")}.txt`;

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label}: 객체가 필요합니다.`);
  return value as Record<string, unknown>;
}
function int(value: unknown, label: string, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > max) throw new Error(`${label}: 올바른 정수가 필요합니다.`);
  return value;
}

export function parseChunkManifest(value: unknown, runId: string, batchKey: string): ChunkManifest {
  const root = record(value, CHUNK_MANIFEST_NAME);
  if (root.schemaVersion !== CHUNK_SCHEMA) throw new Error(`${CHUNK_MANIFEST_NAME}: 형식 버전이 다릅니다.`);
  if (root.runId !== runId || root.batchKey !== batchKey) throw new Error(`${CHUNK_MANIFEST_NAME}: 회차·실행이 요청과 다릅니다.`);
  const files = record(root.files, `${CHUNK_MANIFEST_NAME} files`);
  const parsed = {} as Record<ChunkKind, ChunkEntry>;
  for (const kind of ["normalized", "diagnostics"] as const) {
    const entry = record(files[kind], `${kind} 조각 정보`);
    const size = int(entry.size, `${kind} 크기`, MAX_TOTAL_BYTES);
    if (typeof entry.sha256 !== "string" || !HEX.test(entry.sha256)) throw new Error(`${kind}: 검증값이 올바르지 않습니다.`);
    if (!Array.isArray(entry.parts) || !entry.parts.length || entry.parts.length > MAX_PARTS) throw new Error(`${kind}: 조각 목록이 올바르지 않습니다.`);
    const parts = entry.parts.map((item, index) => {
      const part = record(item, `${kind} 조각`);
      if (part.name !== chunkPartName(kind, index + 1)) throw new Error(`${kind}: 조각 이름·번호가 올바르지 않습니다.`);
      if (typeof part.sha256 !== "string" || !HEX.test(part.sha256)) throw new Error(`${kind}: 조각 검증값이 올바르지 않습니다.`);
      return { name: part.name, size: int(part.size, `${part.name} 크기`, MAX_PART_BYTES), sha256: part.sha256 };
    });
    if (parts.reduce((sum, part) => sum + part.size, 0) !== size) throw new Error(`${kind}: 조각 크기 합이 다릅니다.`);
    parsed[kind] = { size, sha256: entry.sha256, parts };
  }
  const summary = root.summary === undefined ? undefined : record(root.summary, "summary");
  return { runId, batchKey, files: parsed, summary: summary && {
    candidateCount: int(summary.candidateCount, "candidateCount", 1_000_000), reviewTargetCount: int(summary.reviewTargetCount, "reviewTargetCount", 1_000_000) } };
}

const BOM = "\uFEFF";
const messageOf = (error: unknown) => error && typeof (error as { message?: unknown }).message === "string" ? (error as Error).message : String(error);
function base64Bytes(text: string, name: string): Uint8Array {
  let binary: string;
  try { binary = atob(text); } catch (error) { throw new Error(`${name} base64: ${messageOf(error)}`); }
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}
/**
 * JSON 파일 읽기 응답을 값으로 푼다. 날 글자(앞 BOM 허용) · 바이트 · {statusCode, body} 껍질 · {"$content-type", "$content"(base64)} 껍질이
 * 겹쳐 와도 푼다. SharePoint는 파일 내용($value)을 application/octet-stream으로 주므로 연결 도구가 base64 껍질로 돌려줄 수 있다.
 * 이미 해석된 값(껍질이 아닌 객체·배열)은 그대로 돌려준다. 오류 상태면 「이름: HTTP 상태」로 던진다.
 */
export function responseJson(raw: unknown, name: string): unknown {
  let value = raw;
  for (let depth = 0; depth < 6; depth += 1) {
    if (value instanceof ArrayBuffer) value = new Uint8Array(value);
    if (value instanceof Uint8Array) {
      try { value = new TextDecoder("utf-8", { fatal: true }).decode(value); }
      catch (error) { throw new Error(`${name} UTF-8: ${messageOf(error)}`); }
    }
    if (typeof value === "string") {
      const text = value.startsWith(BOM) ? value.slice(1) : value;
      try { value = JSON.parse(text); } catch (error) { throw new Error(`${name}: ${messageOf(error)}`); }
      // 본문이 JSON 글자로 한 번 더 싸여 온 경우만 다시 푼다
      if (typeof value === "string" && /^\s*[\[{\uFEFF]/.test(value)) continue;
      if (typeof value === "string") return value;
    }
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const envelope = value as Record<string, unknown>;
      if ("statusCode" in envelope) {
        const status = envelope.statusCode;
        if (typeof status !== "number" || status < 200 || status >= 300) throw new Error(`${name}: HTTP ${String(status)}`);
        value = envelope.body;
        continue;
      }
      if (typeof envelope["$content"] === "string") { value = base64Bytes(envelope["$content"], name); continue; }
    }
    return value;
  }
  throw new Error(`${name}: 응답 껍질이 너무 깊습니다.`);
}

/** 읽기 응답이 날 글자·바이트·{statusCode, body}·{"$content"} 껍질 어느 모양이든, 글자로 볼 수 있는 후보를 모두 모은다. 오류 상태나 잘린 응답이면 던진다. */
export function responseTexts(raw: unknown, name: string): string[] {
  const candidates: string[] = [];
  const add = (value: unknown, depth: number) => {
    if (depth > 4) return;
    if (value instanceof Uint8Array || value instanceof ArrayBuffer) {
      try { candidates.push(new TextDecoder("utf-8", { fatal: true }).decode(value)); } catch { /* 글자가 아닌 응답은 건너뜁니다 */ }
    } else if (typeof value === "string") {
      candidates.push(value);
      try { add(JSON.parse(value), depth + 1); } catch { /* 날 글자 조각입니다 */ }
    } else if (value && typeof value === "object") {
      const envelope = value as Record<string, unknown>;
      if ("statusCode" in envelope) {
        const status = envelope.statusCode;
        if (typeof status !== "number" || status < 200 || status >= 300) throw new Error(`${name}: HTTP ${String(status)}`);
      }
      if (envelope.truncated === true) throw new Error(`${name}: 잘린 응답입니다.`);
      if (typeof envelope["$content"] === "string") { add(base64Bytes(envelope["$content"], name), depth + 1); return; }
      for (const key of ["body", "text", "content", "structuredContent", "result", "value"]) if (key in envelope) add(envelope[key], depth + 1);
      if (Array.isArray(value) && value.length === 1) add(value[0], depth + 1);
      if (!("statusCode" in envelope) && !("body" in envelope) && !Array.isArray(value)) candidates.push(JSON.stringify(value));
    } else if (typeof value === "number" || typeof value === "boolean" || value === null) {
      candidates.push(JSON.stringify(value));
    }
  };
  add(raw, 0);
  return candidates;
}

/** 조각 읽기 응답에서 명세의 크기·SHA-256과 맞는 글자를 찾는다. */
async function partText(raw: unknown, part: ChunkPart): Promise<string> {
  for (const candidate of responseTexts(raw, part.name)) {
    if (encoder.encode(candidate).length === part.size && await sha256Hex(candidate) === part.sha256) return candidate;
  }
  throw new Error(`${part.name}: 읽어 온 조각이 명세와 다릅니다.`);
}

/** 명세의 조각을 모두 읽어 합치고 전체 크기·SHA-256까지 맞는지 확인한다. */
export async function assembleChunks(entry: ChunkEntry, read: (partName: string) => Promise<unknown>): Promise<string> {
  const texts: string[] = new Array(entry.parts.length);
  let next = 0;
  const worker = async () => {
    while (next < entry.parts.length) {
      const index = next++;
      texts[index] = await partText(await read(entry.parts[index].name), entry.parts[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(READ_CONCURRENCY, entry.parts.length) }, worker));
  const whole = texts.join("");
  if (encoder.encode(whole).length !== entry.size || await sha256Hex(whole) !== entry.sha256) {
    throw new Error("합친 결과가 올리기 전 원본과 다릅니다.");
  }
  return whole;
}

export interface ResultFileReaders {
  /** 단일 파일 방식과 같은 읽기: 실행 폴더의 파일 하나를 JSON으로 돌려준다(날 응답 모양이어도 responseJson으로 푼다). 파일이 없으면 던진다. */
  json(fileName: string): Promise<unknown>;
  /** 조각 읽기: 응답 모양을 그대로 돌려준다. */
  raw(fileName: string): Promise<unknown>;
}
export type ResultFileReader = (fileName: "normalized.json" | "diagnostics.json") => Promise<unknown>;

// 합친 글자는 명세의 SHA-256으로 구분해 기억한다. 명세(작은 파일)는 매번 읽으므로 올린 내용이 바뀌면 바로 새로 읽는다.
// 실행 하나가 normalized · diagnostics 두 개라, ③ 묶음 화면이 분야 회차(운영 26개)를 돌아가며 읽어도 밀려나지 않게 넉넉히 둔다
const MAX_CACHED_TEXTS = 64;
const textCache = new Map<string, { text: string; parsed?: { value: unknown } }>();
const modeMemo = new Map<string, "single" | "chunks" | "index">();
export function resetResultChunkCache(): void { textCache.clear(); modeMemo.clear(); resetResultIndexCache(); }
function remember(key: string, value: { text: string; parsed?: { value: unknown } }): void {
  textCache.delete(key);
  textCache.set(key, value);
  while (textCache.size > MAX_CACHED_TEXTS) textCache.delete(textCache.keys().next().value as string);
}

/**
 * 결과 파일 읽기. 단일 파일(normalized.json · diagnostics.json)이 있으면 그것을 쓰고(기존 실행과 같은 동작),
 * 없을 때만 result-chunks.json 명세의 조각을 합쳐 읽는다. 명세도 없으면 result-index.json 색인(B′ 방식)을 찾는다.
 * 방식을 모르는 첫 읽기는 단일 파일 · 명세 · 색인을 한꺼번에 요청해 왕복을 줄이되, 고르는 순서(단일 → 조각 → 색인)는 그대로다
 * (앞 순서가 있으면 뒤 요청의 결과 · 오류는 버린다. 색인은 색인 파일만 미리 받고 조각은 고른 뒤에 받는다).
 * 한 번 방식이 확인된 실행은 다음부터 그 방식만 먼저 읽고, 그 방식의 파일이 없어지면 처음처럼 다시 찾는다.
 */
export function createResultReader(readers: ResultFileReaders, batchKey: string, runId: string): ResultFileReader {
  const base = `${batchKey}/${runId}`;
  const readJson = async (name: string) => responseJson(await readers.json(name), name);
  const index = createIndexRoute({ json: readJson, raw: name => readers.raw(name), verifiedText: partText, texts: responseTexts, sha256Hex }, batchKey, runId);
  let manifestValue: Promise<unknown> | undefined;
  /** 명세 파일이 없으면(404) undefined, 그 밖의 읽기 오류나 읽었는데 올바르지 않으면 던진다. */
  const loadManifest = async (): Promise<ChunkManifest | undefined> => {
    let value: unknown;
    try { value = await (manifestValue ??= readJson(CHUNK_MANIFEST_NAME)); } catch (error) {
      if (isNotFoundError(error)) return undefined;
      throw new LocatorReadError(`결과 조각 명세(${CHUNK_MANIFEST_NAME})를 읽지 못했습니다: ${messageOf(error)}`);
    }
    if (!value || typeof value !== "object" || (value as Record<string, unknown>).schemaVersion !== CHUNK_SCHEMA) return undefined;
    return parseChunkManifest(value, runId, batchKey);
  };
  const viaChunks = async (fileName: "normalized.json" | "diagnostics.json", known: ChunkManifest): Promise<unknown> => {
    const kind = chunkKindOf(fileName);
    const entry = known.files[kind];
    const cacheKey = `${base}/${kind}/${entry.sha256}`;
    let cached = textCache.get(cacheKey);
    if (cached === undefined) {
      cached = { text: await assembleChunks(entry, name => readers.raw(name)) };
      remember(cacheKey, cached);
    }
    if (cached.parsed) return cached.parsed.value;
    try {
      const value = JSON.parse(cached.text);
      cached.parsed = { value };
      return value;
    } catch (error) { throw new Error(`${fileName}: ${error instanceof Error ? error.message : String(error)}`); }
  };
  return async fileName => {
    if (modeMemo.get(base) === "chunks") {
      const known = await loadManifest();
      if (known) return viaChunks(fileName, known);
      modeMemo.delete(base);
      return readJson(fileName);
    }
    if (modeMemo.get(base) === "index") {
      const found = await index.read(fileName);
      if (found) return found.value;
      modeMemo.delete(base);
      return readJson(fileName);
    }
    if (modeMemo.get(base) === "single") {
      try { return await readJson(fileName); } catch (error) {
        if (!isNotFoundError(error)) throw error;
        modeMemo.delete(base);
      }
    }
    const single = readJson(fileName);
    const manifest = loadManifest();
    manifest.catch(() => undefined);
    index.prefetch();
    try {
      const value = await single;
      modeMemo.set(base, "single");
      return value;
    } catch (singleError) {
      // 명세·색인을 읽다 난 오류(파일 없음 404가 아닌 것)는 삼키지 않고, 처음 받은 단일 파일 오류 뒤에 붙여 화면에 보인다
      const located = async <T>(step: () => Promise<T>): Promise<T> => {
        try { return await step(); } catch (error) {
          if (error instanceof LocatorReadError) throw new Error(`${messageOf(singleError)} · ${error.message}`);
          throw error;
        }
      };
      const known = await located(() => manifest);
      if (known) {
        const value = await viaChunks(fileName, known);
        modeMemo.set(base, "chunks");
        return value;
      }
      const found = await located(() => index.read(fileName));
      if (!found) throw singleError;
      modeMemo.set(base, "index");
      return found.value;
    }
  };
}
