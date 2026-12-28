import assert from "node:assert/strict";
import { createRunLedger } from "../src/engine/run/ledger.ts";
import { MemoryListStore } from "../src/engine/run/memoryStore.ts";
import type { ListRow } from "../src/engine/run/listStore.ts";
import type { ManifestFile, RunLedger } from "../src/engine/run/types.ts";

export const ROOT = "/sites/contoso-test/CONTOSO";
export const CRITERIA = "DEMO-NOT-CUSTOMER-APPROVED-v1";
export const BATCH = "2099-1-PM";
export const LEASE_MS = 120_000;

export function setup(options: { leaseMs?: number } = {}) {
  const store = new MemoryListStore();
  let ms = Date.parse("2099-10-20T09:00:00.000Z");
  const clock = {
    now: () => new Date(ms),
    advance: (by: number) => { ms += by; },
  };
  store.seed("CONTOSO_Batches", { Title: BATCH, Year: 2099, Round: 1, ExamDate: null, Status: "Empty", CriteriaVersion: CRITERIA });
  const tab = (owner: string, extra: { newRunId?: () => string } = {}): RunLedger => createRunLedger(store, {
    owner, criteriaVersion: CRITERIA, manifestRoot: ROOT, leaseMs: options.leaseMs ?? LEASE_MS, now: clock.now, ...extra,
  });
  return { store, clock, tab };
}

export function manifestFiles(count = 8): ManifestFile[] {
  return Array.from({ length: count }, (_, index) => ({
    fileName: `source-${index + 1}.xlsx`,
    serverRelativePath: `${ROOT}/${BATCH}/source-${index + 1}.xlsx`,
    sha256: (index + 1).toString(16).padStart(64, "0"),
    size: 1000 + index,
    id: String(100 + index),
  }));
}

// ── 앱 읽기 코드(src/data/sharepoint.ts run() · manifest() · batch() · loadSnapshot 로그 읽기)와 같은 규칙. 어긋나면 runLedgerShape 시험의 원문 확인이 먼저 알려 준다.
export const APP_RUN_STATUSES = ["Uploaded", "Queued", "Running", "CancelRequested", "Cancelled", "AwaitingReview", "Completed", "Failed"];
const str = (value: unknown, label: string) => { assert.equal(typeof value, "string", `${label}: 문자열이어야 함`); return value as string; };
const num = (value: unknown, label: string) => { assert.ok(typeof value === "number" && Number.isFinite(value), `${label}: 숫자여야 함`); return value as number; };
const optionalTime = (value: unknown, label: string) => {
  if (value == null || value === "") return;
  assert.ok(Number.isFinite(Date.parse(str(value, label))), `${label}: 유효한 시각이어야 함`);
};

export function appReadRun(row: ListRow) {
  const status = str(row.Status, "Run Status");
  assert.ok(APP_RUN_STATUSES.includes(status), `앱이 모르는 Run 상태: ${status}`);
  assert.ok(!row.ResultStorageVersion || row.ResultStorageVersion === "files-v1", "ResultStorageVersion");
  str(row.Title, "RunId");
  const step = num(row.Step, "Step");
  if (row.SourceManifest !== "" && row.SourceManifest != null) {
    const entries = JSON.parse(str(row.SourceManifest, "SourceManifest")) as Record<string, unknown>[];
    assert.ok(Array.isArray(entries), "SourceManifest는 배열");
    for (const file of entries) {
      assert.ok(str(file.serverRelativePath, "serverRelativePath").startsWith(`${ROOT}/`), "원본 경로가 CONTOSO 밖");
      str(file.fileName, "fileName"); num(file.size, "size"); str(file.id, "file id");
      if (file.sha256 != null) str(file.sha256, "sha256");
    }
  }
  optionalTime(row.StartedAt, "StartedAt"); optionalTime(row.FinishedAt, "FinishedAt");
  return { runId: row.Title as string, status, step, error: typeof row.RunError === "string" ? row.RunError : "",
    resultCount: row.ResultCount as number | null, batchKey: str(row.BatchKey, "BatchKey") };
}

export function appReadBatch(row: ListRow) {
  str(row.Title, "BatchKey"); num(row.Year, "Year");
  assert.ok(row.Round === 1 || row.Round === 2, "Round");
  str(row.Status, "Batch Status");
  return { key: row.Title as string, status: row.Status as string,
    activeRunId: typeof row.ActiveRunId === "string" ? row.ActiveRunId : "", pendingRunId: typeof row.PendingRunId === "string" ? row.PendingRunId : "" };
}

export function appReadLog(row: ListRow) {
  num(row.Stage, "Stage"); str(row.Severity, "Severity"); str(row.Code, "Code"); str(row.Detail, "Detail");
  assert.ok(["Info", "Warning", "Error"].includes(row.Severity as string), "Severity 선택지");
  assert.ok(String(row.Code).length > 0 && String(row.Detail).length > 0, "Code·Detail은 비면 안 됨");
}

/** 지금 목록 전체를 앱 읽기 코드로 읽어 본다(하나라도 어긋나면 앱 화면 전체가 막히므로 모든 단계 뒤에 부른다). */
export function assertAppReadable(store: MemoryListStore) {
  const runs = new Map(store.snapshot("CONTOSO_Runs").map(row => [row.Title as string, appReadRun(row)]));
  for (const row of store.snapshot("CONTOSO_ValidationLogs")) appReadLog(row);
  for (const row of store.snapshot("CONTOSO_Batches")) {
    const batch = appReadBatch(row);
    if (batch.activeRunId) {
      const active = runs.get(batch.activeRunId);
      assert.ok(active, "활성 Run 행이 있어야 함");
      assert.ok(["AwaitingReview", "Completed"].includes(active.status), "활성 Run 상태");
      assert.equal(active.step, 4, "활성 Run은 Step 4");
      assert.ok((active.resultCount ?? 0) > 0, "활성 Run은 ResultCount > 0");
    }
  }
}

export const runRows = (store: MemoryListStore) => store.snapshot("CONTOSO_Runs");
export const batchRow = (store: MemoryListStore) => store.snapshot("CONTOSO_Batches")[0];
export const logRows = (store: MemoryListStore) => store.snapshot("CONTOSO_ValidationLogs");

/** 정상 한 바퀴(원본 8개 · 응시자 30명 · 구간 3개). 모든 단계 뒤에 앱 읽기 검사를 한다. */
export async function runNormalRound(ledger: RunLedger, store: MemoryListStore, clock: { advance(ms: number): void }, withChunkCount = true) {
  const { runId } = await ledger.claimBatch(BATCH);
  assertAppReadable(store);
  const { inputHash } = await ledger.recordManifest(runId, manifestFiles());
  assertAppReadable(store);
  clock.advance(34_000);
  await ledger.setStep(runId, 1, "Running");
  await ledger.log(runId, 1, "Info", "SOURCE_FILES_VERIFIED", "원본 변환 완료. participants=30, files=9", { unique: true });
  assertAppReadable(store);
  clock.advance(60_000);
  await ledger.setStep(runId, 2);
  await ledger.setStep(runId, 3);
  await ledger.log(runId, 3, "Info", "DETERMINISTIC_PROCESSING_COMPLETED", "결정적 처리 완료", { unique: true });
  await ledger.log(runId, 3, "Warning", "APPLICANT_WITHOUT_RESULT", "결과가 없는 신청자가 있습니다.", { unique: true });
  assertAppReadable(store);
  clock.advance(3_000_000);
  await ledger.complete(runId, { resultCount: 30, ...(withChunkCount ? { chunkCount: 3 } : {}) });
  assertAppReadable(store);
  return { runId, inputHash };
}
