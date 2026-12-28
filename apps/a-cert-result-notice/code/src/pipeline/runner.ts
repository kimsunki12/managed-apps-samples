// 앱 안 처리 파이프라인(docs/앱내장_처리_설계.md 2장). 원본 읽기는 호출한 쪽이 끝냈다고 가정하고:
//   claim → 규칙 고정·매니페스트 → 변환·채점·구간 계획 → (구간마다 진단 → 검증 → 산출물 → 저장·되읽기) → 색인(맨 마지막) → 완료.
// 저장은 ResultStore, 행 기록·잠금은 RunLedger만 부른다(SDK 직접 호출 없음). 계산은 ComputeEngine 어댑터가 한다.
// 막히면 숨기지 않는다: 연결 문제·진단 한도 초과는 일시 중단(이어하기 가능), 검증 실패·알 수 없는 오류는 실패, 잠금을 잃으면 쓰기를 멈춘다.
import { parseResultIndex, RESULT_INDEX_NAME } from "../data/resultIndex.ts";
import {
  createDiagnosisGate, DiagnosisError, DiagnosisExhaustedError, obtainDiagnostics, type AgentCaller, type DiagnosisEvent,
} from "./diagnosis.ts";
import { loadFinishedChunks } from "./chunkResume.ts";
import { utf8 } from "./hash.ts";
import {
  isLockError,
  resultFolderOf,
  type ChunkRecord,
  type ComputeEngine,
  type ComputeProgress,
  type FailureInfo,
  type LedgerPort,
  type ManifestFile,
  type PlanOutput,
  type RunHandle,
  type SourceInput,
  type StorePort,
} from "./ports.ts";

export const RULES_FILE_NAME = "contoso-rules.json";
export const RULES_STORED_NAME = `${RULES_FILE_NAME}.bin`;
/** 이 로그가 있으면 앱이 직접 처리하는 Run이다(화면이 "화면을 닫아도 서버가 계속 처리"라고 말하지 않게 하는 표지) */
export const APP_PROCESSING_MARKER = "APP_PROCESSING_STARTED";
export const DEFAULT_CONCURRENCY = 4;
export const DEFAULT_HEARTBEAT_MS = 20_000;
/** 이 시간 동안 하트비트가 연달아 실패하면 임대가 곧 끝나므로 스스로 멈춘다(기본 임대 2분보다 짧게) */
export const DEFAULT_MAX_SILENT_MS = 60_000;

export interface StartRequest { batchKey: string; rulesBytes: Uint8Array; sources: SourceInput[] }

export interface PipelineTimers { every(callback: () => void, ms: number): () => void }
const defaultTimers: PipelineTimers = { every: (callback, ms) => { const id = setInterval(callback, ms); return () => clearInterval(id); } };

export type PipelineStage = "claim" | "rules" | "convert" | "plan" | "diagnose" | "save" | "index" | "verify" | "publish";
export type PipelineEvent =
  | { type: "started"; runId: string; resumed: boolean }
  | { type: "stage"; stage: PipelineStage; message: string }
  | { type: "chunk"; chunkNo: number; total: number; done: number; resumed: boolean }
  /** 변환·채점 단계 진행(convert 단계 안에서 일어난다) */
  | { type: "compute"; progress: ComputeProgress }
  | { type: "diagnosis"; chunkNo: number; event: DiagnosisEvent }
  | { type: "heartbeat-problem"; message: string };

export type PipelineOutcome =
  | { status: "published"; runId: string; resultCount: number; chunkCount: number }
  /** 검수 상한을 넘어 Run을 실패로 기록했다(결과 파일은 저장돼 있다) */
  | { status: "held"; runId: string; failure: FailureInfo }
  | { status: "paused"; runId: string; failure: FailureInfo }
  | { status: "failed"; runId: string; failure: FailureInfo; recorded: boolean }
  | { status: "cancelled"; runId: string }
  | { status: "lock-lost"; runId: string }
  | { status: "locked"; blockingRunId?: string }
  | { status: "nothing-to-resume" };

export interface PipelineDeps {
  store: StorePort;
  ledger: LedgerPort;
  engine: ComputeEngine;
  caller: AgentCaller;
  sha256: (bytes: Uint8Array) => Promise<string>;
  /** 이어하기 때 원본을 다시 읽는다(읽기 전용). 시작할 때는 쓰지 않는다 */
  readSource?: (serverRelativePath: string) => Promise<Uint8Array>;
  /** 라이브러리 서버 상대 루트. 매니페스트 경로의 앞부분(예: /sites/…/CONTOSO) */
  serverRoot: string;
  concurrency?: number;
  /** 진단 호출 동시 수(실행 전체, 기본 DIAG_CONCURRENCY) · 한 번에 보내는 사람 수(기본 DIAG_CALL_SIZE) · 429 대기용 sleep */
  diagConcurrency?: number;
  diagCallSize?: number;
  diagSleep?: (ms: number) => Promise<void>;
  maxSilentMs?: number;
  /** 임대를 갱신하는 간격(기본 DEFAULT_HEARTBEAT_MS) */
  heartbeatMs?: number;
  timers?: PipelineTimers;
  /** 이 탭에서 사용자가 취소했을 때 abort한다 */
  signal?: AbortSignal;
  onEvent?: (event: PipelineEvent) => void;
}

/** 파이프라인이 스스로 판단해 실패로 끝내는 경우(code는 failureReason.ts에 안내가 있어야 한다) */
export class PipelineFailure extends Error {
  readonly code: string;
  constructor(code: string, detail: string) {
    super(detail);
    this.name = "PipelineFailure";
    this.code = code;
  }
}

const brief = (error: unknown, n = 300): string => (error instanceof Error ? error.message : String(error)).slice(0, n);
const codeOf = (error: unknown): string | undefined => {
  const code = error && typeof error === "object" ? (error as { code?: unknown }).code : undefined;
  return typeof code === "string" ? code : undefined;
};
const STORE_CODES = new Set(["PATH_INVALID", "INVALID_ARGUMENT", "NOT_FOUND", "EXISTS", "WRITE_FAILED", "VERIFY_MISMATCH", "READ_FAILED", "ABORTED", "RESUME_STATE_INVALID"]);
const LEDGER_CODES = new Set(["BATCH_NOT_FOUND", "RUN_NOT_FOUND", "RUN_LOCKED", "RUN_LOCK_LOST", "RUN_NOT_ACTIVE", "INVALID_ARGUMENT", "WRITE_NOT_CONFIRMED"]);
const CONNECTION_CODES = new Set(["WRITE_FAILED", "READ_FAILED", "WRITE_NOT_CONFIRMED"]);
/** 변환기 기록([실패] 줄)을 싣는 코드: 300자로 자르면 [실패] 줄이 잘려 화면에 원인을 보여 줄 수 없다. 2000자는 recordFailure 한도 */
const LONG_DETAIL_CODES = new Set(["CONVERSION_FAILED", "PLAN_FAILED"]);

/** "[CODE] 문장" 형식의 RunError 글을 코드와 문장으로 나눈다(run_error.py와 같은 형식) */
export function splitRunError(runError: string, fallbackCode: string): FailureInfo {
  const match = /^\[([A-Z][A-Z0-9_]*)\]\s*([\s\S]*)$/.exec(runError.trim());
  return match ? { code: match[1], detail: match[2] || fallbackCode } : { code: fallbackCode, detail: runError.trim() || fallbackCode };
}

interface RunState { cancelRequested: boolean; lockLost: boolean; netLost: boolean; netDetail: string }

interface RunInfo {
  handle: RunHandle;
  folder: string;
  rulesBytes: Uint8Array;
  inputHash: string;
  sources: { name: string; path: string; role?: string; bytes: Uint8Array }[];
  resumed: boolean;
}

type Disposition =
  | { kind: "cancel" }
  | { kind: "lock-lost" }
  | { kind: "pause"; failure: FailureInfo }
  | { kind: "fail"; failure: FailureInfo };

function classify(error: unknown, state: RunState): Disposition {
  if (state.lockLost || isLockError(error)) return { kind: "lock-lost" };
  if (state.cancelRequested) return { kind: "cancel" };
  if (state.netLost) return { kind: "pause", failure: { code: "APP_CONNECTION_LOST", detail: state.netDetail } };
  if (error instanceof DiagnosisExhaustedError) {
    // 연결·에이전트 쪽 문제는 이어하기로 다시 시도할 수 있게 일시 중단하고, 답 내용을 끝내 못 고친 조각은 실패로 끝낸다(진단을 비워 통과시키지 않는다)
    return error.retryable
      ? { kind: "pause", failure: { code: "APP_DIAGNOSIS_UNAVAILABLE", detail: brief(error) } }
      : { kind: "fail", failure: { code: "DIAG_CHUNK_FAILED", detail: brief(error) } };
  }
  if (error instanceof PipelineFailure) return { kind: "fail", failure: { code: error.code, detail: brief(error) } };
  const code = codeOf(error);
  if (code && CONNECTION_CODES.has(code)) return { kind: "pause", failure: { code: "APP_CONNECTION_LOST", detail: brief(error) } };
  if (code === "VERIFY_MISMATCH") return { kind: "fail", failure: { code: "RESULT_VERIFY_FAILED", detail: brief(error) } };
  if (code && (STORE_CODES.has(code) || LEDGER_CODES.has(code))) return { kind: "fail", failure: { code: "APP_SAVE_FAILED", detail: brief(error) } };
  if (error instanceof DiagnosisError) return { kind: "fail", failure: { code: "APP_UNEXPECTED", detail: brief(error) } };
  // 계산 조각이 던지는 오류는 Python 정본과 같은 코드를 가진다
  if (code && /^[A-Z][A-Z0-9_]{2,}$/.test(code)) return { kind: "fail", failure: { code, detail: brief(error, LONG_DETAIL_CODES.has(code) ? 2000 : 300) } };
  return { kind: "fail", failure: { code: "APP_UNEXPECTED", detail: brief(error) } };
}

class Aborted extends Error {
  constructor() { super("처리가 멈췄습니다."); this.name = "Aborted"; }
}

async function runPool<T>(items: readonly T[], size: number, controller: AbortController, work: (item: T, signal: AbortSignal) => Promise<void>): Promise<void> {
  let next = 0;
  let failure: { error: unknown } | null = null;
  const worker = async () => {
    while (!failure && !controller.signal.aborted) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      try {
        await work(items[index], controller.signal);
      } catch (error) {
        if (!failure) failure = { error };
        controller.abort();
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(size, items.length)) }, worker));
  if (failure) throw (failure as { error: unknown }).error;
  if (controller.signal.aborted) throw new Aborted();
}

async function manifestHash(entries: readonly ManifestFile[], sha256: PipelineDeps["sha256"]): Promise<string> {
  return sha256(utf8(JSON.stringify(entries)));
}

/** 새 회차 처리를 시작해 끝까지 돌린다. 이미 진행 중인 Run이 있으면 { status: "locked" } */
export async function startPipeline(request: StartRequest, deps: PipelineDeps): Promise<PipelineOutcome> {
  const { ledger, store } = deps;
  const emit = deps.onEvent ?? (() => undefined);
  let handle: RunHandle;
  try {
    emit({ type: "stage", stage: "claim", message: "회차 잠금" });
    handle = await ledger.claimBatch(request.batchKey);
  } catch (error) {
    if (isLockError(error)) return { status: "locked", blockingRunId: (error as { blockingRunId?: string }).blockingRunId };
    throw error;
  }
  const folder = resultFolderOf(request.batchKey, handle.runId);
  return guarded(handle, request.batchKey, deps, async () => {
    // 시작 단계의 오류는 이어갈 원본 기록이 아직 없으므로 일시 중단하지 않고 실패로 끝낸다(회차를 다시 쓸 수 있게)
    let entries: ManifestFile[];
    let inputHash: string;
    try {
      emit({ type: "stage", stage: "rules", message: "운영 규칙 고정" });
      await store.ensureFolder(folder);
      await store.putFile(`${folder}/${RULES_STORED_NAME}`, request.rulesBytes, { signal: deps.signal });
      entries = [
        { fileName: RULES_FILE_NAME, serverRelativePath: `${deps.serverRoot}/${folder}/${RULES_STORED_NAME}`, sha256: await deps.sha256(request.rulesBytes), size: request.rulesBytes.byteLength, id: `${deps.serverRoot}/${folder}/${RULES_STORED_NAME}` },
        ...request.sources.map(source => ({ fileName: source.name, serverRelativePath: source.path, sha256: source.sha256, size: source.size, id: source.path })),
      ];
      const recorded = await ledger.recordManifest(handle.runId, entries);
      inputHash = (recorded && recorded.inputHash) || await manifestHash(entries, deps.sha256);
      await ledger.setStep(handle.runId, 1, "Running");
      await ledger.log(handle.runId, 1, "Info", APP_PROCESSING_MARKER, `원본 ${request.sources.length}개를 앱에서 직접 처리합니다.`, { unique: true });
    } catch (error) {
      if (error instanceof PipelineFailure || isLockError(error) || deps.signal?.aborted) throw error;
      if (codeOf(error) === "ABORTED") throw error;
      throw new PipelineFailure(codeOf(error) === "VERIFY_MISMATCH" ? "RESULT_VERIFY_FAILED" : "APP_SAVE_FAILED", brief(error));
    }
    return { handle, folder, rulesBytes: request.rulesBytes, inputHash, sources: request.sources.map(({ name, path, role, bytes }) => ({ name, path, role, bytes })), resumed: false };
  });
}

/** 멈춘 Run을 이어서 끝까지 돌린다. 끝난 구간은 저장본을 되읽어 확인한 뒤 건너뛴다 */
export async function resumePipeline(batchKey: string, deps: PipelineDeps): Promise<PipelineOutcome> {
  const { ledger, store } = deps;
  const found = await ledger.findResumable(batchKey);
  if (!found) return { status: "nothing-to-resume" };
  if (found.lock === "other-live") return { status: "locked", blockingRunId: found.runId };
  const folder = resultFolderOf(batchKey, found.runId);

  if (found.publishPending) {
    // 색인까지 올라간 Run이고 Batch 포인터 교체만 남았다
    try {
      const parsed = parseResultIndex(JSON.parse(new TextDecoder().decode(await store.getFile(`${folder}/${RESULT_INDEX_NAME}`))), found.runId, batchKey);
      await ledger.complete(found.runId, { resultCount: parsed.headcount, chunkCount: parsed.chunks.length });
      return { status: "published", runId: found.runId, resultCount: parsed.headcount, chunkCount: parsed.chunks.length };
    } catch (error) {
      if (isLockError(error)) return { status: "lock-lost", runId: found.runId };
      return { status: "paused", runId: found.runId, failure: { code: "APP_CONNECTION_LOST", detail: brief(error) } };
    }
  }

  let handle: RunHandle;
  try {
    handle = await ledger.resume(found.runId);
  } catch (error) {
    if (isLockError(error)) return { status: "locked", blockingRunId: (error as { blockingRunId?: string }).blockingRunId ?? found.runId };
    throw error;
  }
  return guarded(handle, batchKey, deps, async () => {
    const rules = found.manifest.find(entry => entry.fileName === RULES_FILE_NAME);
    const sourceEntries = found.manifest.filter(entry => entry !== rules);
    if (!rules || !sourceEntries.length) throw new PipelineFailure("APP_RESUME_NO_SOURCES", "이어서 처리할 원본 기록이 없습니다.");
    if (!deps.readSource) throw new PipelineFailure("APP_UNEXPECTED", "원본을 다시 읽는 수단이 없습니다.");
    deps.onEvent?.({ type: "stage", stage: "rules", message: "원본 다시 읽기·확인" });
    const rulesBytes = await store.getFile(`${folder}/${RULES_STORED_NAME}`, { size: rules.size, ...(rules.sha256 ? { sha256: rules.sha256 } : {}) });
    const sources: RunInfo["sources"] = [];
    for (const entry of sourceEntries) {
      let bytes: Uint8Array;
      try {
        bytes = await deps.readSource(entry.serverRelativePath);
      } catch (error) {
        if (codeOf(error) === "NOT_FOUND") throw new PipelineFailure("SOURCE_READ_FAILED", `원본 ${entry.fileName}을 찾지 못했습니다.`);
        throw error;
      }
      if (bytes.byteLength !== entry.size || (entry.sha256 && (await deps.sha256(bytes)) !== entry.sha256)) {
        throw new PipelineFailure("APP_SOURCE_CHANGED", `원본 ${entry.fileName}이 처리를 시작한 뒤 바뀌었습니다. 새 회차 처리를 다시 시작해 주세요.`);
      }
      sources.push({ name: entry.fileName, path: entry.serverRelativePath, bytes });
    }
    const inputHash = found.inputHash ?? await manifestHash(found.manifest, deps.sha256);
    return { handle, folder, rulesBytes, inputHash, sources, resumed: true };
  });
}

/** 잠금(임대) 유지·취소·오류 분류를 맡는 공통 겉틀. prepare가 던지면 그것도 같은 분류를 거친다 */
async function guarded(handle: RunHandle, batchKey: string, deps: PipelineDeps, prepare: () => Promise<RunInfo>): Promise<PipelineOutcome> {
  const { ledger } = deps;
  const emit = deps.onEvent ?? (() => undefined);
  const state: RunState = { cancelRequested: false, lockLost: false, netLost: false, netDetail: "" };
  const controller = new AbortController();
  const onCancel = () => { state.cancelRequested = true; controller.abort(); };
  if (deps.signal?.aborted) onCancel();
  else deps.signal?.addEventListener("abort", onCancel, { once: true });

  const heartbeatMs = deps.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  const maxSilentMs = deps.maxSilentMs ?? DEFAULT_MAX_SILENT_MS;
  let inFlight = false;
  let failedSince = 0;
  const stopTimer = (deps.timers ?? defaultTimers).every(() => {
    if (inFlight || state.lockLost) return;
    inFlight = true;
    ledger.heartbeat(handle.runId).then(() => { failedSince = 0; }, error => {
      if (isLockError(error)) { state.lockLost = true; controller.abort(); return; }
      failedSince += heartbeatMs;
      emit({ type: "heartbeat-problem", message: brief(error) });
      if (failedSince >= maxSilentMs) { state.netLost = true; state.netDetail = `연결이 ${Math.round(failedSince / 1000)}초 동안 끊겨 처리를 멈췄습니다.`; controller.abort(); }
    }).finally(() => { inFlight = false; });
  }, heartbeatMs);

  try {
    const info = await prepare();
    emit({ type: "started", runId: handle.runId, resumed: info.resumed });
    return await execute(info, deps, controller);
  } catch (error) {
    return await settle(handle, batchKey, deps, classify(error, state));
  } finally {
    stopTimer();
    deps.signal?.removeEventListener("abort", onCancel);
  }
}

/** 오류 분류에 맞게 Run·회차 행을 정리한다. 잠금을 잃었으면 아무것도 쓰지 않는다 */
async function settle(handle: RunHandle, batchKey: string, deps: PipelineDeps, disposition: Disposition): Promise<PipelineOutcome> {
  const { ledger } = deps;
  const runId = handle.runId;
  switch (disposition.kind) {
    case "lock-lost":
      return { status: "lock-lost", runId };
    case "cancel":
      try { await ledger.cancel(runId); } catch (error) { if (isLockError(error)) return { status: "lock-lost", runId }; }
      return { status: "cancelled", runId };
    case "pause": {
      try { await ledger.log(runId, 2, "Warning", disposition.failure.code, disposition.failure.detail); } catch { /* 연결 문제일 수 있다. 임대만이라도 놓는다 */ }
      try { await ledger.release(batchKey); } catch { /* 임대는 시간이 지나면 끝난다 */ }
      return { status: "paused", runId, failure: disposition.failure };
    }
    case "fail": {
      let recorded = true;
      try { await ledger.recordFailure(runId, disposition.failure.code, disposition.failure.detail); } catch (error) {
        if (isLockError(error)) return { status: "lock-lost", runId };
        recorded = false;
      }
      return { status: "failed", runId, failure: disposition.failure, recorded };
    }
  }
}

async function execute(info: RunInfo, deps: PipelineDeps, controller: AbortController): Promise<PipelineOutcome> {
  const { store, ledger, engine } = deps;
  const { handle, folder } = info;
  const runId = handle.runId;
  const emit = deps.onEvent ?? (() => undefined);
  const signal = controller.signal;
  const stop = () => { if (signal.aborted) throw new Aborted(); };

  emit({ type: "stage", stage: "convert", message: "원본 변환·채점" });
  const normalized = await engine.compute({
    batchKey: handle.batchKey, runId, rulesBytes: info.rulesBytes, inputHash: info.inputHash, sources: info.sources,
    onProgress: progress => emit({ type: "compute", progress }),
  });
  stop();
  emit({ type: "stage", stage: "plan", message: "구간 계획" });
  const plan: PlanOutput = await engine.plan(normalized);
  stop();
  if (plan.hold) {
    // 계획 단계의 보류(검수 대상이 상한 초과): 정본과 같이 파일을 저장하지 않고 Step 5 보류로 끝낸다
    const failure = splitRunError(plan.hold, "REVIEW_LIMIT_EXCEEDED");
    await ledger.recordFailure(runId, failure.code, failure.detail);
    return { status: "held", runId, failure };
  }
  await ledger.setStep(runId, 2, "Running");
  await ledger.log(runId, 2, "Info", "DETERMINISTIC_PROCESSING_COMPLETED", `구간 ${plan.chunkNos.length}개 계획`, { unique: true });

  // 계획·공통 파일: 같은 내용이면 다시 쓰지 않고, 다르면(원본·규칙·계산이 달라진 것) 이어갈 수 없으므로 중단한다
  for (const file of [plan.planFile, ...plan.commonFiles]) {
    try {
      await store.putFile(`${folder}/${file.name}`, file.bytes, { sha256: file.sha256, signal });
    } catch (error) {
      if (codeOf(error) === "EXISTS") throw new PipelineFailure("PLAN_ORDER_MISMATCH", `이미 저장된 ${file.name}이 이번 계산과 다릅니다. 새 회차 처리를 다시 시작해 주세요.`);
      throw error;
    }
  }
  stop();

  const finished = await loadFinishedChunks(store, folder, plan.chunkNos, deps.sha256);
  const total = plan.chunkNos.length;
  const records = new Map<number, ChunkRecord>(finished.done);
  for (const no of plan.chunkNos) if (finished.done.has(no)) emit({ type: "chunk", chunkNo: no, total, done: records.size, resumed: true });
  const pending = plan.chunkNos.filter(no => !records.has(no));
  emit({ type: "stage", stage: "diagnose", message: `진단·저장 ${records.size}/${total}` });
  // 진단 호출 동시 수는 구간 병렬과 별개로 실행 전체에서 센다(429류면 줄어든다)
  const diagnosisGate = createDiagnosisGate({ limit: deps.diagConcurrency, sleep: deps.diagSleep });

  await runPool(pending, deps.concurrency ?? DEFAULT_CONCURRENCY, controller, async (no, poolSignal) => {
    const chunkInput = engine.chunkInput(plan, normalized, no);
    const obtained = await obtainDiagnostics(
      {
        chunkNo: no,
        employeeIds: engine.employeeIds(chunkInput),
        source: engine.diagnosisSource(chunkInput),
        textFlags: diagnostics => engine.textFlags(chunkInput, diagnostics),
        check: diagnostics => engine.checkDiagnostics(plan, chunkInput, diagnostics),
      },
      { caller: deps.caller, gate: diagnosisGate, callSize: deps.diagCallSize, signal: poolSignal, onEvent: event => emit({ type: "diagnosis", chunkNo: no, event }) },
    );
    const built = await engine.buildChunk(plan, chunkInput, obtained.diagnostics, finished.nextAttempt(no));
    for (const file of built.files) await store.putFile(`${folder}/${file.name}`, file.bytes, { sha256: file.sha256, signal: poolSignal });
    // meta는 맨 마지막에, 임시 이름으로 쓰고 되읽어 맞는 것을 확인한 뒤 제 이름으로 바꾼다(있으면 그 시도는 끝난 것)
    await store.putFile(`${folder}/${built.meta.name}`, built.meta.bytes, { sha256: built.meta.sha256, atomic: true, signal: poolSignal });
    records.set(no, { chunkNo: no, attempt: built.attempt, files: built.files, meta: built.meta });
    await ledger.log(runId, 3, "Info", "APP_CHUNK_SAVED", `구간 ${no}/${total} 저장·확인 완료`);
    emit({ type: "chunk", chunkNo: no, total, done: records.size, resumed: false });
  });
  stop();

  emit({ type: "stage", stage: "index", message: "결과 색인 만들기" });
  const assembled = await engine.assemble(plan, plan.chunkNos.map(no => records.get(no)!));
  const indexPath = `${folder}/${RESULT_INDEX_NAME}`;
  // 색인은 항상 맨 마지막에 쓴다. 보류(Step 5)여도 만들어 앱이 보류 내용을 볼 수 있게 한다
  await store.putFile(indexPath, assembled.indexFile.bytes, { sha256: assembled.indexFile.sha256, overwrite: true, atomic: true, signal });
  stop();

  emit({ type: "stage", stage: "verify", message: "저장본 확인" });
  const stored = await store.getFile(indexPath, { size: assembled.indexFile.size, sha256: assembled.indexFile.sha256 });
  let parsed: ReturnType<typeof parseResultIndex>;
  try {
    parsed = parseResultIndex(JSON.parse(new TextDecoder().decode(stored)), runId, handle.batchKey);
  } catch (error) {
    throw new PipelineFailure("INDEX_INCONSISTENT", `저장된 결과 색인이 올바르지 않습니다: ${brief(error, 160)}`);
  }
  if (parsed.headcount !== assembled.resultCount) throw new PipelineFailure("INDEX_INCONSISTENT", "결과 색인의 인원이 계산한 인원과 다릅니다.");
  const sizes = new Map((await store.list(folder)).map(entry => [entry.name, entry.size]));
  const referenced = [...parsed.common, ...parsed.chunks.flatMap(chunk => [chunk.meta, ...chunk.files])];
  for (const file of referenced) {
    if (sizes.get(file.name) !== file.bytes) throw new PipelineFailure("INDEX_INCONSISTENT", `결과 색인이 가리키는 ${file.name}이 저장소에 없거나 크기가 다릅니다.`);
  }
  stop();

  if (assembled.step === 5) {
    // Python 정본은 Step 5 보류를 Warning으로 적지만 RunLedger에는 보류 API가 없어 recordFailure(Error)로 기록한다
    const failure = splitRunError(assembled.runError, "REVIEW_LIMIT_EXCEEDED");
    await ledger.recordFailure(runId, failure.code, failure.detail);
    return { status: "held", runId, failure };
  }
  await ledger.setStep(runId, 3, "Running");
  await ledger.log(runId, 3, "Info", "PREPARED_ARTIFACTS_VERIFIED", `구간 ${total}개 · ${assembled.resultCount}명 저장·확인 완료`, { unique: true });
  emit({ type: "stage", stage: "publish", message: "공개" });
  await ledger.complete(runId, { resultCount: assembled.resultCount, chunkCount: total });
  return { status: "published", runId, resultCount: assembled.resultCount, chunkCount: total };
}
