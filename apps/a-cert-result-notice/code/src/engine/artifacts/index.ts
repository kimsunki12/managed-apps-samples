// 앱 산출물·검증 TS 포팅의 진입점. 정본은 파이썬(plan_chunks · chunk_format · slim_chunk · assemble_index · validate_diagnostics · run_error).
//   planChunks(normalizedFull, options)            → common 파일들 + plan.json (보류면 files 비어 있음)
//   selectChunk(normalizedFull, plan, no, planSha) → 구간 입력(normalized.chunk)
//   buildChunkFiles(planRaw, chunk, diagnostics, attempt, options) → people·diag 파트 → meta(마지막), uploadOrder 그대로
//   assembleIndex(planRaw, metas, options)         → result-index.json 또는 {status:"incomplete", missingChunks}
//   selfVerify(files)                              → 올리기 전 자기 검증(sha256·크기·색인·앱 읽기)
// WASM · Worker · eval · 외부 네트워크 없이 도는 순수 JS다.

export { ChunkError } from "./errors.ts";
export { makeFile, entryOf, type ArtifactFile } from "./files.ts";
export { sha256Hex } from "./sha256.ts";
export { dumps, encodeJson, floatRepr, utf8, type NumberMode } from "./pyjson.ts";
export {
  chunkMetaName, commonFileName, DEFAULT_PARAMS, INDEX_NAME, parsePlan, partName, PLAN_NAME, planShaOf, REVIEW_LIMIT, reviewLimitMessage, selectChunk,
  type ChunkParamOverrides, type ChunkParams,
} from "./chunkFormat.ts";
export { checkFullInput, planChunks, type PlanOptions, type PlanResult } from "./planChunks.ts";
export { buildChunkFiles, validateChunk, type BuildChunkOptions, type BuiltChunk, type ChunkSummary } from "./slimChunk.ts";
export {
  assembleIndex, claimOf, normalizeRows, rowsToInputs,
  type AssembleOptions, type AssembledIndex, type ChildClaim, type Claims, type IncompleteIndex, type MetaFiles, type RowAttempts,
} from "./assembleIndex.ts";
export { DiagnosticError, reviewTargets, textCheckResultsOf, textCheckSummary, validate as validateDiagnostics, withTextCheckIgnored } from "./validateDiagnostics.ts";
export { failure, plainSentence, runError, RUN_ERROR_LIMIT } from "./runError.ts";
export {
  assertVerified, selfVerify, verifyAppRead, verifyChunkStage, verifyIndexStage, verifyIntegrity, verifyPlanStage,
  type VerifyProblem, type VerifyReport, type VerifyStage,
} from "./selfVerify.ts";
