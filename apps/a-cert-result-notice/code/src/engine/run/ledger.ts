import { IN_PROGRESS_RUN_STATUSES } from "../../domain/intakeActiveRuns.ts";
import { RunLedgerError, RunLockedError, RunLockLostError } from "./errors.ts";
import type { ListRow, ListStore } from "./listStore.ts";
import type {
  CancelResult, CompleteInput, LockState, LogOptions, LogSeverity, ManifestFile, ProgressStatus,
  ProgressStep, ResumableRun, RunHandle, RunLedger, RunLedgerOptions,
} from "./types.ts";

/** 임대(잠금) 정보를 담는 Run 열. 새 열 없이 기존 ChunkParams(Note, 앱이 읽지 않음, 부모 Run은 원래 비어 있음)를 쓴다. 끝난 Run은 다시 비워 둔다. */
export const LEASE_FIELD = "ChunkParams";
export const DEFAULT_LEASE_MS = 120_000;
/** recordFailure 코드 모양: 안내표(failureReason.ts)가 알아보는 UPPER_SNAKE(예: SOURCE_READ_FAILED)와, 안내표에 이미 있는 인증 오류 이름 같은 CamelCase(UserAssertionExpired) */
export const FAILURE_CODE = /^(?:[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+|(?:[A-Z][a-z0-9]+){2,})$/;
export const PUBLISHED_CODE = "RESULT_FILES_PUBLISHED";
export const PUBLISHED_DETAIL = "검증된 결과 파일을 검수 대상으로 공개했습니다. 사람 검수 · PDF · 메일 발송은 완료하지 않았습니다.";

const WRITABLE = ["Uploaded", "Queued", "Running"];
const CANCELLABLE: readonly string[] = [...IN_PROGRESS_RUN_STATUSES];
const SEVERITIES: readonly string[] = ["Info", "Warning", "Error"];
const HEX64 = /^[0-9a-f]{64}$/;

const text = (value: unknown): string => typeof value === "string" ? value : "";
const stepOf = (row: ListRow): number => typeof row.Step === "number" ? row.Step : 0;
const isConflict = (error: unknown) => /\b412\b|precondition|etag/i.test(error instanceof Error ? error.message : String(error));
const invalid = (message: string) => new RunLedgerError("INVALID_ARGUMENT", message);

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

interface Lease { owner: string; until: number }
function readLease(row: ListRow): Lease | null {
  const raw = row[LEASE_FIELD];
  if (typeof raw !== "string" || !raw) return null;
  try {
    const value = JSON.parse(raw) as { owner?: unknown; until?: unknown };
    const until = typeof value.until === "string" ? Date.parse(value.until) : NaN;
    if (typeof value.owner === "string" && value.owner && Number.isFinite(until)) return { owner: value.owner, until };
  } catch { /* 알 수 없는 내용은 임대 없음으로 본다 */ }
  return null;
}

export function parseManifest(raw: unknown): ManifestFile[] {
  if (typeof raw !== "string" || !raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? value as ManifestFile[] : [];
  } catch { return []; }
}

export function createRunLedger(store: ListStore, options: RunLedgerOptions): RunLedger {
  const owner = options.owner ?? crypto.randomUUID();
  const leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
  const now = options.now ?? (() => new Date());
  const newRunId = options.newRunId ?? (() => crypto.randomUUID());
  const root = options.manifestRoot.replace(/\/+$/, "");
  if (!options.criteriaVersion.trim()) throw invalid("criteriaVersion이 필요합니다.");
  if (!root) throw invalid("manifestRoot가 필요합니다.");
  if (!(leaseMs > 0)) throw invalid("leaseMs는 0보다 커야 합니다.");
  let sequence = 0;

  const iso = () => now().toISOString();
  const leaseValue = () => JSON.stringify({ owner, until: new Date(now().getTime() + leaseMs).toISOString() });
  function lockOf(row: ListRow): LockState {
    const lease = readLease(row);
    if (!lease) return "free";
    if (lease.owner === owner) return "mine";
    return lease.until > now().getTime() ? "other-live" : "free";
  }
  const isPublishPending = (run: ListRow, batch: ListRow) =>
    text(run.Status) === "AwaitingReview" && text(batch.PendingRunId) === text(run.Title) && text(batch.Status) === "Processing";

  async function readBatch(batchKey: string): Promise<ListRow> {
    const rows = await store.read("CONTOSO_Batches", { Title: batchKey });
    if (rows.length === 0) throw new RunLedgerError("BATCH_NOT_FOUND", `회차 ${batchKey}를 찾을 수 없습니다.`);
    if (rows.length > 1) throw new RunLedgerError("INVALID_ARGUMENT", `회차 ${batchKey}가 여러 행입니다.`);
    return rows[0];
  }
  async function findRun(runId: string): Promise<ListRow | null> {
    const rows = await store.read("CONTOSO_Runs", { Title: runId });
    if (rows.length > 1) throw new RunLedgerError("INVALID_ARGUMENT", `실행 ${runId}가 여러 행입니다.`);
    return rows[0] ?? null;
  }
  async function readRun(runId: string): Promise<ListRow> {
    const row = await findRun(runId);
    if (!row) throw new RunLedgerError("RUN_NOT_FOUND", `실행 ${runId}를 찾을 수 없습니다.`);
    return row;
  }

  function assertWritable(row: ListRow, allowed: readonly string[]): void {
    const status = text(row.Status);
    if (!allowed.includes(status)) {
      throw new RunLedgerError("RUN_NOT_ACTIVE", `이 실행은 더 이상 쓸 수 없는 상태입니다(${status || "알 수 없음"}). 처리를 멈추세요.`);
    }
    const lease = readLease(row);
    if (!lease || lease.owner !== owner) throw new RunLockLostError();
  }
  async function own(runId: string, allowed: readonly string[] = WRITABLE): Promise<ListRow> {
    const row = await readRun(runId);
    assertWritable(row, allowed);
    return row;
  }
  /** 같은 Run 행을 읽고 고치는 일을 이 탭 안에서 하나씩 한다. 하트비트(타이머)가 단계·공개 쓰기의 읽기와 쓰기 사이에 끼면
   *  읽은 etag가 낡아 412로 처리가 실패하므로(Contoso 2250-1-PM), 앞 작업이 끝난 뒤에 다음 작업이 읽게 한다. 실패해도 줄은 이어진다. */
  const runQueues = new Map<string, Promise<unknown>>();
  function serial<T>(runId: string, task: () => Promise<T>): Promise<T> {
    const result = (runQueues.get(runId) ?? Promise.resolve()).then(task);
    const tail = result.then(() => undefined, () => undefined);
    runQueues.set(runId, tail);
    void tail.then(() => { if (runQueues.get(runId) === tail) runQueues.delete(runId); });
    return result;
  }

  /** 내 임대 아래에서 Run을 고친다. 다른 탭이 먼저 고쳤다면(412) 다시 읽어 잠금을 잃었는지 가려 낸다. */
  async function writeOwnedRun(row: ListRow, fields: ListRow, allowed: readonly string[] = WRITABLE): Promise<void> {
    try { await store.update("CONTOSO_Runs", row, fields); }
    catch (error) {
      const latest = await findRun(text(row.Title));
      if (latest) assertWritable(latest, allowed);
      throw error;
    }
  }

  async function createLog(runId: string, batchKey: string, title: string, stage: number, severity: LogSeverity, code: string, detail: string) {
    await store.create("CONTOSO_ValidationLogs", { Title: title, RunId: runId, BatchKey: batchKey, Stage: stage, Severity: severity, Code: code, Detail: detail });
  }
  async function logExists(title: string): Promise<boolean> {
    return (await store.read("CONTOSO_ValidationLogs", { Title: title })).length > 0;
  }
  function checkLog(stage: number, severity: string, code: string, detail: string) {
    if (!Number.isInteger(stage) || stage < 0) throw invalid("Stage는 0 이상의 정수여야 합니다.");
    if (!SEVERITIES.includes(severity)) throw invalid("Severity는 Info·Warning·Error 중 하나여야 합니다.");
    if (typeof code !== "string" || !code.trim() || code.length > 100) throw invalid("Code는 100자 이하의 비어 있지 않은 문자열이어야 합니다.");
    if (typeof detail !== "string" || !detail.trim()) throw invalid("Detail은 비어 있지 않은 문자열이어야 합니다.");
  }

  /** Batch.PendingRunId가 이 Run일 때만 고친다. 읽은 etag로 고치고, 다른 탭이 먼저 고쳤으면 다시 읽어 최대 3번 시도한다. */
  async function updateBatchFor(batchKey: string, build: (batch: ListRow) => ListRow | null | Promise<ListRow | null>): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      const batch = await readBatch(batchKey);
      const fields = await build(batch);
      if (fields === null) return;
      try { await store.update("CONTOSO_Batches", batch, fields); return; }
      catch (error) { if (attempt >= 2 || !isConflict(error)) throw error; }
    }
  }

  const leaseLive = (row: ListRow) => { const lease = readLease(row); return !!lease && lease.until > now().getTime(); };
  /** 회차를 잡다가(Run 생성 뒤 Batch 갱신 전) 탭이 죽으면 Uploaded Run이 홀로 남아 입고 화면이 그 회차를 '처리 중'으로 막는다.
   *  회차를 잡은 직후, 임대가 끝난 Uploaded Run을 Failed로 정리한다(진행 중인 다른 탭의 Run은 임대가 살아 있어 건드리지 않는다). 못 해도 claim은 성공으로 둔다. */
  async function sweepOrphans(batchKey: string, keep: string) {
    try {
      for (const row of await store.read("CONTOSO_Runs", { BatchKey: batchKey, Status: "Uploaded" })) {
        if (text(row.Title) === keep || leaseLive(row)) continue;
        try {
          await store.update("CONTOSO_Runs", row, { Status: "Failed", FinishedAt: iso(), [LEASE_FIELD]: null,
            RunError: "[RUN_ORPHANED] 회차를 잡다가 중단된 실행입니다. 처리는 시작되지 않았습니다." });
        } catch { /* 다른 탭이 먼저 고쳤으면 그대로 둔다 */ }
      }
    } catch { /* 정리는 최선만 한다 */ }
  }

  async function failOrphan(runId: string, code: string, detail: string) {
    try {
      const row = await findRun(runId);
      if (row && text(row.Status) === "Uploaded") {
        await store.update("CONTOSO_Runs", row, { Status: "Failed", FinishedAt: iso(), RunError: `[${code}] ${detail}`, [LEASE_FIELD]: null });
      }
    } catch { /* 표시를 못 해도 원래 오류를 우선한다 */ }
  }

  return {
    async claimBatch(batchKey) {
      if (!batchKey?.trim()) throw invalid("batchKey가 필요합니다.");
      const batch = await readBatch(batchKey);
      const pendingId = text(batch.PendingRunId);
      if (pendingId) {
        const pending = await findRun(pendingId);
        if (pending && CANCELLABLE.includes(text(pending.Status))) {
          throw new RunLockedError(pendingId, lockOf(pending) !== "free");
        }
        if (pending && isPublishPending(pending, batch)) {
          throw new RunLockedError(pendingId, lockOf(pending) !== "free", "이 회차의 공개가 끝나지 않은 실행이 있습니다. 이어서 마무리하세요.");
        }
      }
      const runId = newRunId();
      await store.create("CONTOSO_Runs", {
        Title: runId, BatchKey: batchKey, Status: "Uploaded", Step: 0, SourceManifest: "[]",
        CriteriaVersion: options.criteriaVersion, [LEASE_FIELD]: leaseValue(),
      });
      try {
        await store.update("CONTOSO_Batches", batch, { PendingRunId: runId, Status: "Processing" });
      } catch (error) {
        const latest = await readBatch(batchKey);
        if (text(latest.PendingRunId) === runId) { await sweepOrphans(batchKey, runId); return { runId, batchKey, owner }; }
        const rival = text(latest.PendingRunId);
        if (rival && rival !== pendingId) {
          await failOrphan(runId, "RUN_LOCKED", "같은 회차를 다른 곳이 먼저 잡았습니다. 이 실행은 시작하지 않았습니다.");
          throw new RunLockedError(rival, true);
        }
        await failOrphan(runId, "RUN_CLAIM_FAILED", "회차를 잡지 못했습니다.");
        throw error;
      }
      await sweepOrphans(batchKey, runId);
      return { runId, batchKey, owner };
    },

    async findResumable(batchKey): Promise<ResumableRun | null> {
      const batch = await readBatch(batchKey);
      const runId = text(batch.PendingRunId);
      if (!runId) return null;
      const run = await findRun(runId);
      if (!run) return null;
      const publishPending = isPublishPending(run, batch);
      if (!WRITABLE.includes(text(run.Status)) && !publishPending) return null;
      return {
        runId, batchKey, status: text(run.Status) as ResumableRun["status"], step: stepOf(run),
        manifest: parseManifest(run.SourceManifest), inputHash: text(run.InputHash), lock: lockOf(run), publishPending,
      };
    },

    async resume(runId): Promise<RunHandle> {
      return serial(runId, async () => {
      const run = await readRun(runId);
      const batchKey = text(run.BatchKey);
      const batch = await readBatch(batchKey);
      if (text(batch.PendingRunId) !== runId || (!WRITABLE.includes(text(run.Status)) && !isPublishPending(run, batch))) {
        throw new RunLedgerError("RUN_NOT_ACTIVE", "이 실행은 이어서 할 수 있는 상태가 아닙니다.");
      }
      if (lockOf(run) === "other-live") throw new RunLockedError(runId, true, "다른 탭이 이 실행을 처리하고 있습니다.");
      try { await store.update("CONTOSO_Runs", run, { [LEASE_FIELD]: leaseValue() }); }
      catch (error) {
        const latest = await findRun(runId);
        if (latest && lockOf(latest) === "other-live") throw new RunLockedError(runId, true, "다른 탭이 이 실행을 처리하고 있습니다.");
        throw error;
      }
      return { runId, batchKey, owner };
      });
    },

    async heartbeat(runId) {
      return serial(runId, async () => {
        // 임대 시각만 고치는 쓰기라 다시 읽어 한 번 더 써도 안전하다. 다시 읽은 행이 내 것이 아니거나 끝났으면 assertWritable이 막는다
        for (let attempt = 0; ; attempt++) {
          const row = await readRun(runId);
          const allowed = isPublishPending(row, await readBatch(text(row.BatchKey))) ? ["AwaitingReview"] : WRITABLE;
          assertWritable(row, allowed);
          try { await writeOwnedRun(row, { [LEASE_FIELD]: leaseValue() }, allowed); return; }
          catch (error) { if (attempt >= 1 || !isConflict(error)) throw error; }
        }
      });
    },

    async recordManifest(runId, files) {
      if (!Array.isArray(files) || files.length === 0) throw invalid("원본 파일 목록이 비어 있습니다.");
      const entries = files.map(file => {
        if (!file || typeof file.fileName !== "string" || !file.fileName.trim()) throw invalid("fileName이 필요합니다.");
        if (typeof file.serverRelativePath !== "string" || !file.serverRelativePath.startsWith(`${root}/`)) {
          throw invalid(`serverRelativePath는 ${root}/ 아래여야 합니다: ${String(file.serverRelativePath)}`);
        }
        if (typeof file.size !== "number" || !Number.isFinite(file.size) || file.size < 0) throw invalid("size는 0 이상의 숫자여야 합니다.");
        if (typeof file.id !== "string" || !file.id) throw invalid("id는 비어 있지 않은 문자열이어야 합니다.");
        if (file.sha256 !== undefined && !HEX64.test(file.sha256)) throw invalid("sha256은 소문자 hex 64자여야 합니다.");
        const entry: ManifestFile = { fileName: file.fileName, serverRelativePath: file.serverRelativePath, ...(file.sha256 ? { sha256: file.sha256 } : {}), size: file.size, id: file.id };
        return entry;
      });
      const serialized = JSON.stringify(entries);
      const inputHash = await sha256Hex(serialized);
      await serial(runId, async () => {
        const row = await own(runId);
        await writeOwnedRun(row, { SourceManifest: serialized, InputHash: inputHash, [LEASE_FIELD]: leaseValue() });
      });
      return { inputHash };
    },

    async setStep(runId, step: ProgressStep, status?: ProgressStatus) {
      if (![0, 1, 2, 3].includes(step)) throw invalid("step은 0~3입니다(4는 complete가 씁니다).");
      const next = status ?? (step === 0 ? "Uploaded" : "Running");
      if (next !== "Uploaded" && next !== "Running") throw invalid("status는 Uploaded 또는 Running입니다(Queued는 앱 경로에서 쓰지 않습니다).");
      return serial(runId, async () => {
      const row = await own(runId);
      if (next === "Uploaded" && text(row.Status) !== "Uploaded") throw invalid("진행 중인 실행을 Uploaded로 되돌릴 수 없습니다.");
      const fields: ListRow = { Step: Math.max(stepOf(row), step), [LEASE_FIELD]: leaseValue() };
      if (next === "Running") {
        fields.Status = "Running";
        if (!text(row.StartedAt)) { fields.StartedAt = iso(); fields.RunError = null; }
      }
      await writeOwnedRun(row, fields);
      });
    },

    async log(runId, stage, severity, code, detail, logOptions?: LogOptions) {
      checkLog(stage, severity, code, detail);
      const run = await own(runId);
      const title = logOptions?.unique ? `${runId}:${code}` : `${runId}:${code}:${iso()}:${++sequence}`;
      if (logOptions?.unique && await logExists(title)) return;
      await createLog(runId, text(run.BatchKey), title, stage, severity, code, detail);
    },

    async recordFailure(runId, code, detail) {
      if (typeof code !== "string" || !FAILURE_CODE.test(code)) throw invalid("실패 코드는 UPPER_SNAKE 형식이어야 합니다(예: SOURCE_READ_FAILED).");
      if (typeof detail !== "string" || !detail.trim()) throw invalid("실패 사유가 비어 있습니다.");
      const reason = detail.trim().slice(0, 2000);
      return serial(runId, async () => {
      const run = await own(runId);
      const batchKey = text(run.BatchKey);
      await writeOwnedRun(run, { Status: "Failed", FinishedAt: iso(), RunError: `[${code}] ${reason}`, [LEASE_FIELD]: null });
      const title = `${runId}:${code}`;
      if (!(await logExists(title))) await createLog(runId, batchKey, title, stepOf(run), "Error", code, reason);
      await updateBatchFor(batchKey, batch =>
        text(batch.PendingRunId) !== runId ? null : { Status: text(batch.ActiveRunId) ? "Review" : "Failed" });
      });
    },

    async complete(runId, input: CompleteInput) {
      if (!Number.isInteger(input?.resultCount) || input.resultCount < 1) throw invalid("resultCount는 1 이상의 정수여야 합니다.");
      if (input.chunkCount !== undefined && (!Number.isInteger(input.chunkCount) || input.chunkCount < 1)) throw invalid("chunkCount는 1 이상의 정수여야 합니다.");
      return serial(runId, async () => {
      const run = await readRun(runId);
      const batchKey = text(run.BatchKey);
      const batch = await readBatch(batchKey);
      const status = text(run.Status);
      const ensurePublishedLog = async () => {
        const logs = await store.read("CONTOSO_ValidationLogs", { RunId: runId, Code: PUBLISHED_CODE });
        if (logs.length === 0) await createLog(runId, batchKey, `${runId}:공개_이력:${iso()}`, 4, "Info", PUBLISHED_CODE, PUBLISHED_DETAIL);
      };
      if (status === "AwaitingReview" && text(batch.ActiveRunId) === runId && text(batch.PendingRunId) !== runId) {
        await ensurePublishedLog();
        return;
      }
      if (status === "Running") {
        assertWritable(run, ["Running"]);
        if (text(batch.PendingRunId) !== runId || text(batch.Status) !== "Processing") {
          throw new RunLedgerError("RUN_NOT_ACTIVE", "회차의 현재 실행이 이 실행이 아니거나 처리 중 상태가 아니어서 공개하지 않았습니다.");
        }
        await writeOwnedRun(run, {
          Status: "AwaitingReview", Step: 4, FinishedAt: iso(), ResultCount: input.resultCount,
          ResultStorageVersion: input.resultStorageVersion ?? "files-v1", RunError: null, [LEASE_FIELD]: null,
          ...(input.chunkCount === undefined ? {} : { RunMode: "Parent", ChunkCount: input.chunkCount }),
        }, ["Running"]);
      } else if (status === "AwaitingReview") {
        assertWritable(run, ["AwaitingReview"]);
        if (!isPublishPending(run, batch)) throw new RunLedgerError("RUN_NOT_ACTIVE", "이 실행은 공개를 이어서 마무리할 수 있는 상태가 아닙니다.");
      } else {
        throw new RunLedgerError("RUN_NOT_ACTIVE", `공개는 Running 상태에서만 할 수 있습니다(${status || "알 수 없음"}).`);
      }
      await updateBatchFor(batchKey, current => {
        if (text(current.ActiveRunId) === runId && !text(current.PendingRunId)) return null;
        if (text(current.PendingRunId) !== runId) {
          throw new RunLedgerError("RUN_NOT_ACTIVE", "회차의 현재 실행이 바뀌어 공개 포인터를 바꾸지 않았습니다.");
        }
        return { ActiveRunId: runId, PendingRunId: null, Status: "Review" };
      });
      if (status === "AwaitingReview") {
        const latest = await readRun(runId);
        if (readLease(latest)?.owner === owner) await store.update("CONTOSO_Runs", latest, { [LEASE_FIELD]: null });
      }
      await ensurePublishedLog();
      });
    },

    async cancel(runId, actor = "앱 사용자"): Promise<CancelResult> {
      if (!actor.trim()) throw invalid("취소 요청자가 필요합니다.");
      let batchKey = "";
      // 처리 중인 탭이 같은 Run 행을 하트비트·단계로 고치는 사이에 읽은 etag가 낡을 수 있다 — 다시 읽어 상태를 확인하고 최대 4번 시도한다
      for (let attempt = 0; ; attempt++) {
        const run = await readRun(runId);
        batchKey = text(run.BatchKey);
        const batch = await readBatch(batchKey);
        if (!CANCELLABLE.includes(text(run.Status))) throw new RunLedgerError("RUN_NOT_ACTIVE", "취소 가능한 처리 대기·진행 상태가 아닙니다.");
        if (text(batch.PendingRunId) !== runId || text(batch.ActiveRunId) === runId) {
          throw new RunLedgerError("RUN_NOT_ACTIVE", "현재 요청이 변경됐거나 이미 공개됐습니다. 다른 실행은 취소하지 않았습니다.");
        }
        try {
          await store.update("CONTOSO_Runs", run, {
            Status: "Cancelled", FinishedAt: iso(), [LEASE_FIELD]: null,
            RunError: "[USER_CANCELLED] 앱 처리를 사용자가 취소했습니다. 결과 공개는 차단됐습니다. 원본과 기존 공개 결과는 보존합니다.",
          });
          break;
        } catch (error) { if (attempt >= 3 || !isConflict(error)) throw error; }
      }
      const title = `${runId}:user-cancelled`;
      if (!(await logExists(title))) {
        await createLog(runId, batchKey, title, 0, "Info", "USER_CANCELLED", `요청자 ${actor.trim()}. 앱 처리 취소 · 원본·이력·기존 정상 성적표 보존.`);
      }
      let batchStatus = "Cancelled" as CancelResult["batchStatus"];
      await updateBatchFor(batchKey, async current => {
        if (text(current.PendingRunId) !== runId) { batchStatus = text(current.Status) as CancelResult["batchStatus"]; return null; }
        const activeId = text(current.ActiveRunId);
        const active = activeId ? await findRun(activeId) : null;
        if (activeId && (!active || text(active.BatchKey) !== batchKey || !["AwaitingReview", "Completed"].includes(text(active.Status)))) {
          throw new RunLedgerError("RUN_NOT_ACTIVE", "기존 공개 실행의 회차·상태를 확인할 수 없습니다.");
        }
        batchStatus = active ? text(active.Status) === "Completed" ? "Confirmed" : "Review" : "Cancelled";
        return { Status: batchStatus };
      });
      return { runId, batchStatus };
    },

    async release(batchKey) {
      const batch = await readBatch(batchKey);
      const runId = text(batch.PendingRunId);
      if (!runId) return;
      const run = await findRun(runId);
      if (!run || lockOf(run) !== "mine") return;
      try { await store.update("CONTOSO_Runs", run, { [LEASE_FIELD]: null }); }
      catch (error) { if (!isConflict(error)) throw error; }
    },
  };
}
