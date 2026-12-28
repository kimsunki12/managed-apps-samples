// 앱 내장 처리가 기대하는 바깥 조각의 인터페이스(docs/앱내장_처리_설계.md 1-1). 통합(src/pipeline)은 SDK로 직접 저장하거나
// 행을 기록하지 않고 오직 이 인터페이스만 부른다. 조각의 types.ts가 합쳐지면 아래 로컬 정의를 import type으로 바꾼다.
//  - 저장: 확정(src/engine/store/types.ts, 커밋 7a97099) — StorePort는 그 ResultStore의 구조적 부분집합이다.
//  - Run 기록: 확정(src/engine/run/types.ts, 커밋 078b76d) — LedgerPort는 그 RunLedger와 같은 이름·모양이다.
//  - 계산(①②③): 아직 가정한 모양이다.

import type { DiagSource, FlaggedPerson, Obj } from "./diagContract.ts";
export type { DiagSource, FlaggedPerson, Obj } from "./diagContract.ts";

export type MaybePromise<T> = T | Promise<T>;

/** 저장하는 파일 한 개. sha256은 bytes(저장될 원 바이트)에 대한 값이다 */
export interface ProducedFile { name: string; bytes: Uint8Array; sha256: string; size: number }

/** 처리 시작 때 앱이 이미 읽어 둔 원본(startRawProcessing의 RawSource와 같은 필드). role은 이어하기에는 남지 않으므로 변환이 기대지 않는다 */
export interface SourceInput { name: string; path: string; size: number; sha256: string; role?: string; bytes: Uint8Array }

export interface FailureInfo { code: string; detail: string }

// ─────────────────────────── ①②③ 계산 조각(순수) ───────────────────────────

/** 문장 점검에 걸린 사람과 사유(진단 문장 본문은 담지 않는다) */
export interface DiagnosisFlag { field: string; code: string; message: string }
export type DiagnosisCheck =
  | { ok: true; flagged: { employeeId: string; flags: DiagnosisFlag[] }[] }
  | { ok: false; code: string; detail: string };

export interface BuiltChunk {
  chunkNo: number;
  attempt: number;
  /** people·diag 파트: 올리는 순서 그대로 */
  files: ProducedFile[];
  /** 마지막에 올린다. 있으면 그 시도는 끝난 것 */
  meta: ProducedFile;
  reviewTargets: string[];
}

/** 끝난 구간 하나(방금 만든 것이든 저장소에서 읽어 확인한 것이든 같은 모양) */
export interface ChunkRecord { chunkNo: number; attempt: number; files: ProducedFile[]; meta: ProducedFile }

export interface AssembledIndex {
  /** result-index.json. 보류(Step 5)여도 만든다(앱이 보류 내용을 볼 수 있게) */
  indexFile: ProducedFile;
  index: unknown;
  step: 3 | 5;
  resultCount: number;
  /** 보류일 때 RunError에 쓸 문구([REVIEW_LIMIT_EXCEEDED] …) */
  runError: string;
}

export interface PlanOutput {
  plan: unknown;
  /** plan.json(저장 바이트). 이어하기는 이 바이트가 저장된 plan.json과 같은지 본다 */
  planFile: ProducedFile;
  /** common.pNN.json */
  commonFiles: ProducedFile[];
  chunkNos: number[];
  /** 검수 대상이 상한을 넘어 처리를 보류해야 할 때의 RunError 글("[REVIEW_LIMIT_EXCEEDED] …"). 있으면 파일을 하나도 저장하지 않는다 */
  hold?: string;
}

/** 변환·채점 단계 진행(화면의 진행 표시용). done·total은 조각이 알려 줄 때만 있다 */
export interface ComputeProgress {
  phase: "convert" | "score";
  done?: number;
  total?: number;
  label?: string;
}

export interface ConvertRequest {
  batchKey: string;
  runId: string;
  rulesBytes: Uint8Array;
  /** Run.InputHash와 같은 값(결과 색인·구간 meta에 들어간다) */
  inputHash: string;
  sources: { name: string; path: string; role?: string; bytes: Uint8Array }[];
  /** 변환·채점이 단계마다 부른다(없어도 된다) */
  onProgress?: (progress: ComputeProgress) => void;
}

export interface ComputeEngine {
  /** 원본 → inputs·source-manifest → 채점(normalized.full.json). 오류는 code를 가진 Error로 던진다 */
  compute(request: ConvertRequest): MaybePromise<unknown>;
  plan(normalizedFull: unknown): MaybePromise<PlanOutput>;
  /** 구간 입력(normalized.chunk.json). 불투명 값이며 아래 함수에만 넘긴다 */
  chunkInput(plan: PlanOutput, normalizedFull: unknown, chunkNo: number): unknown;
  /** 구간 사람 키(식별 키) 목록 */
  employeeIds(chunkInput: unknown): string[];
  /** 진단 요청·조립에 쓰는 값(normalized.chunk의 candidates·diagnosticEvidence·skillDefinitions). 요청 글·응답 조립은 diagContract.ts가 한다 */
  diagnosisSource(chunkInput: unknown): DiagSource;
  /** 일부 사람의 문장 점검만(구조 검사 아님). 걸린 사람과 사유만 돌려준다 */
  textFlags(chunkInput: unknown, diagnostics: Obj[]): FlaggedPerson[];
  /** 구간 전체의 구조 검사 + 문장 점검. 구조 오류(ok:false)는 앱 버그이므로 에이전트를 다시 부르지 않는다 */
  checkDiagnostics(plan: PlanOutput, chunkInput: unknown, diagnostics: Obj[]): DiagnosisCheck;
  buildChunk(plan: PlanOutput, chunkInput: unknown, diagnostics: Obj[], attempt: number): MaybePromise<BuiltChunk>;
  assemble(plan: PlanOutput, chunks: ChunkRecord[]): MaybePromise<AssembledIndex>;
}

// ─────────────────────────── ④ 저장 ───────────────────────────
// src/engine/store/types.ts의 ResultStore 중 파이프라인이 쓰는 것만 같은 이름·모양으로 적었다(진짜 ResultStore가 그대로 들어간다).

export interface StorePutOptions {
  /** 같은 이름에 다른 내용이 이미 있을 때 덮어쓸지. 기본 false(EXISTS 오류). 같은 내용이면 다시 쓰지 않는다 */
  overwrite?: boolean;
  /** 임시 이름으로 쓰고 되읽어 맞는 것을 확인한 뒤 제 이름으로 바꾼다 */
  atomic?: boolean;
  retries?: number;
  sha256?: string;
  signal?: AbortSignal;
}
export interface StorePutResult { size: number; sha256: string; attempts: number; replaced: boolean; reused: boolean }
export interface StoreListEntry { path: string; name: string; isFolder: boolean; size: number }
export interface StorePort {
  ensureFolder(path: string): Promise<void>;
  putFile(path: string, bytes: Uint8Array, options?: StorePutOptions): Promise<StorePutResult>;
  /** 없으면 code가 NOT_FOUND인 오류를 던진다 */
  getFile(path: string, expect?: { size?: number; sha256?: string }): Promise<Uint8Array>;
  list(path: string): Promise<StoreListEntry[]>;
  exists(path: string): Promise<boolean>;
}

/** 결과 폴더(라이브러리 기준 상대): `<BatchKey>/<runId>` — 저장 모듈 paths.ts의 resultFolder와 같은 규칙 */
export const resultFolderOf = (batchKey: string, runId: string): string => `${batchKey}/${runId}`;

// ─────────────────────────── ⑤ 행 기록·잠금 ───────────────────────────

export type RunStatus = "Uploaded" | "Queued" | "Running" | "CancelRequested" | "Cancelled" | "AwaitingReview" | "Completed" | "Failed";
export type LogSeverity = "Info" | "Warning" | "Error";
export type ProgressStep = 0 | 1 | 2 | 3;

/** SourceManifest 한 항목(앱 읽기 코드가 요구하는 모양 그대로) */
export interface ManifestFile { fileName: string; serverRelativePath: string; sha256?: string; size: number; id: string }

/** claimBatch / resume이 돌려주는 잠금 손잡이 */
export interface RunHandle { runId: string; batchKey: string; owner: string }

export interface ResumableRun {
  runId: string;
  batchKey: string;
  status: RunStatus;
  step: number;
  manifest: ManifestFile[];
  /** Run 행에 이미 적힌 InputHash(이어하기가 매니페스트를 다시 직렬화하지 않고 쓴다). 조각이 주기 전까지는 없을 수 있다 */
  inputHash?: string;
  lock: "mine" | "other-live" | "free";
  /** Run은 이미 AwaitingReview인데 Batch 포인터 교체만 남은 상태. complete()를 다시 부르면 마무리한다 */
  publishPending: boolean;
}

export interface LedgerPort {
  claimBatch(batchKey: string): Promise<RunHandle>;
  findResumable(batchKey: string): Promise<ResumableRun | null>;
  resume(runId: string): Promise<RunHandle>;
  /** 다른 곳이 가져갔거나 Run이 이미 끝났으면 RunLockLostError(code RUN_LOCK_LOST) */
  heartbeat(runId: string): Promise<void>;
  recordManifest(runId: string, files: readonly ManifestFile[]): Promise<{ inputHash?: string } | void>;
  setStep(runId: string, step: ProgressStep, status?: "Uploaded" | "Running"): Promise<void>;
  log(runId: string, stage: number, severity: LogSeverity, code: string, detail: string, options?: { unique?: boolean }): Promise<void>;
  recordFailure(runId: string, code: string, detail: string): Promise<void>;
  complete(runId: string, input: { resultCount: number; resultStorageVersion?: "files-v1"; chunkCount?: number }): Promise<void>;
  cancel(runId: string, actor?: string): Promise<{ runId: string; batchStatus: string }>;
  /** 임대만 놓는다. Run은 진행 중으로 남아 나중에 findResumable → resume으로 이어갈 수 있다 */
  release(batchKey: string): Promise<void>;
}

/** 쓰기를 멈추라는 신호의 code: 다른 탭이 임대를 가져갔거나(RUN_LOCKED·RUN_LOCK_LOST) Run이 이미 끝났다(RUN_NOT_ACTIVE — 다른 곳에서 취소 등). RunLedger의 isStopSignal과 같은 판단 */
export const LOCK_ERROR_CODES: ReadonlySet<string> = new Set(["RUN_LOCKED", "RUN_LOCK_LOST", "RUN_NOT_ACTIVE"]);
export const isLockError = (error: unknown): boolean =>
  !!error && typeof error === "object" && LOCK_ERROR_CODES.has(String((error as { code?: unknown }).code));

/** SharePoint 원천 파일 읽기(읽기만) */
export interface SourceReader { read(path: string): Promise<Uint8Array> }
