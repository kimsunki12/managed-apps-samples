// 정본 slim_chunk.py의 포팅: 구간 입력(normalized.chunk)과 구간 진단으로 저장 파일(people·diag 파트, meta)을 만든다.
// 진단이 규칙을 어기면(구조 검사) 아무 파일도 만들지 않고 INVALID_DIAGNOSIS로 던진다. 올리는 순서는 uploadOrder 그대로 — meta가 마지막이다.

import { chunkDocuments, checkChunkInput, parsePlan, planShaOf, CHUNK_MARKER } from "./chunkFormat.ts";
import { ChunkError } from "./errors.ts";
import type { ArtifactFile } from "./files.ts";
import type { NumberMode } from "./pyjson.ts";
import { isObj, type Obj } from "./pyutil.ts";
import { DiagnosticError, validate, validateChunkShape } from "./validateDiagnostics.ts";

/** 정본 validate_diagnostics.validate_chunk: 구간 표지 → 진단 대상 → 계획 대조 → 구조 검사 순서. */
export function validateChunk(normalized: Obj, diagnostics: unknown, plan?: Obj | null, planSha?: string | null): void {
  const { marker } = validateChunkShape(normalized, diagnostics);
  if (plan) {
    try {
      checkChunkInput(normalized, plan, marker.no, planSha ?? null);
    } catch (error) {
      if (error instanceof ChunkError) throw new DiagnosticError(`[${error.code}] ${error.message}`);
      throw error;
    }
  }
  validate(normalized, diagnostics);
}

export interface BuiltChunk {
  /** 올리는 순서 그대로: people 파트 → diag 파트 → meta(마지막) */
  files: ArtifactFile[];
  roles: ("people" | "diagnostics" | "meta")[];
  meta: Obj;
  metaFile: ArtifactFile;
  summary: ChunkSummary;
}

export interface ChunkSummary {
  status: "ok";
  chunk: number;
  attempt: number;
  first: number;
  last: number;
  candidateCount: number;
  reviewTargetCount: number;
  reviewLimitCount: number;
  textCheckFailed: number;
  uploadOrder: { name: string; bytes: number; sha256: string; role: "people" | "diagnostics" | "meta" }[];
}

export interface BuildChunkOptions {
  childRunId?: string | null;
  numberMode?: NumberMode;
  /** 호출자가 이미 아는 구간 번호. 있으면 구간 입력 표지의 번호와 같아야 한다. */
  chunkNo?: number;
}

/** 검증 후 저장 파일을 만든다(파일은 쓰지 않는다). plan은 plan.json의 원본 바이트다. */
export function buildChunkFiles(planRaw: Uint8Array, normalizedChunk: Obj, diagnostics: Obj[], attempt: number, options: BuildChunkOptions = {}): BuiltChunk {
  const plan = parsePlan(planRaw);
  const planSha = planShaOf(planRaw);
  const marker = normalizedChunk[CHUNK_MARKER];
  if (options.chunkNo !== undefined && !(isObj(marker) && marker.no === options.chunkNo)) {
    throw new ChunkError("CHUNK_INCONSISTENT", `구간 입력의 번호가 요청한 구간 ${options.chunkNo}와 다릅니다.`);
  }
  try {
    validateChunk(normalizedChunk, diagnostics, plan, planSha);
  } catch (error) {
    if (error instanceof DiagnosticError) throw new ChunkError("INVALID_DIAGNOSIS", error.message);
    throw error;
  }
  const built = chunkDocuments(normalizedChunk, diagnostics, plan, planSha, attempt, options.childRunId ?? null, options.numberMode ?? "python");
  const files = [...built.parts.map(part => part.file), built.metaFile];
  const roles = [...built.parts.map(part => part.kind), "meta" as const];
  const meta = built.meta;
  const summary: ChunkSummary = {
    status: "ok", chunk: meta.chunkNo, attempt: meta.attempt, first: meta.first, last: meta.last,
    candidateCount: meta.counts.candidates, reviewTargetCount: meta.reviewTargetCount, reviewLimitCount: meta.reviewLimitCount, textCheckFailed: meta.textCheckFailed,
    uploadOrder: files.map((file, offset) => ({ name: file.name, bytes: file.size, sha256: file.sha256, role: roles[offset] })),
  };
  return { files, roles, meta, metaFile: built.metaFile, summary };
}
