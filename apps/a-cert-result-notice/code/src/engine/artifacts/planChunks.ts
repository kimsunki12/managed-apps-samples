// 정본 plan_chunks.py의 포팅: 전체 계산 결과(normalized.full)로 common 파일들과 plan.json을 만든다.
// 검수 대상이 REVIEW_LIMIT(100)을 넘으면 파일을 만들지 않고 보류(hold)한다. 같은 입력이면 같은 바이트(같은 plan sha256)가 나온다.

import { buildPlanDocuments, CHUNK_MARKER, type ChunkParamOverrides } from "./chunkFormat.ts";
import { ChunkError, check } from "./errors.ts";
import type { ArtifactFile } from "./files.ts";
import type { NumberMode } from "./pyjson.ts";
import { isObj, type Obj } from "./pyutil.ts";

export interface PlanOptions {
  params?: ChunkParamOverrides | null;
  runId?: string | null;
  numberMode?: NumberMode;
}

export interface PlanSummaryBase {
  runId: string;
  headcount: number;
  chunkCount: number;
  reviewRequiredCount: number;
  params: Obj;
}

export type PlanResult =
  | (PlanSummaryBase & {
    status: "ok";
    /** 올리는 순서 그대로: common 파일들 → plan.json(마지막) */
    files: ArtifactFile[];
    plan: Obj;
    planFile: ArtifactFile;
    planSha256: string;
    parentRow: { Step: 2; ChunkCount: number };
  })
  | (PlanSummaryBase & {
    status: "hold";
    files: [];
    plan: Obj;
    planFile: ArtifactFile;
    planSha256: string;
    parentRow: { Step: number; RunError: string };
  });

/** 정본 load_full: 전체 계산 결과(completedStep 3)이고 구간 입력이 아니며 후보가 있어야 한다. */
export function checkFullInput(normalized: unknown): Obj {
  check(isObj(normalized) && Array.isArray(normalized.candidates) && normalized.completedStep === 3,
    "INVALID_NORMALIZED", "전체 결과(completedStep 3)가 아닙니다.");
  check(!(CHUNK_MARKER in normalized), "INVALID_NORMALIZED", "구간 입력(normalized.chunk.json)입니다. 계획에는 전체 결과가 필요합니다.");
  check(normalized.candidates.length > 0, "INVALID_NORMALIZED", "후보가 한 명도 없어 구간을 나눌 수 없습니다.");
  return normalized;
}

export function planChunks(normalizedFull: unknown, options: PlanOptions = {}): PlanResult {
  const normalized = checkFullInput(normalizedFull);
  const built = buildPlanDocuments(normalized, options.params, options.runId, options.numberMode ?? "python");
  const base: PlanSummaryBase = {
    runId: built.plan.runId, headcount: built.plan.headcount, chunkCount: built.plan.chunkCount,
    reviewRequiredCount: built.plan.reviewRequiredCount, params: built.plan.params,
  };
  if (built.hold) {
    return { ...base, status: "hold", files: [], plan: built.plan, planFile: built.planFile, planSha256: built.planSha256, parentRow: { Step: built.hold.Step, RunError: built.hold.RunError } };
  }
  return {
    ...base, status: "ok", files: [...built.commonFiles, built.planFile], plan: built.plan, planFile: built.planFile,
    planSha256: built.planSha256, parentRow: { Step: 2, ChunkCount: built.plan.chunkCount },
  };
}

export { ChunkError };
