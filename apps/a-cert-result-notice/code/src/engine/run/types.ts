// 앱 내장 처리의 Run·Batch·검증 로그 기록과 잠금(RunLedger) 계약.
// 옛 시작·처리 흐름이 CONTOSO_Runs / CONTOSO_Batches / CONTOSO_ValidationLogs에 하던 쓰기를 앱이 똑같은 모양으로 한다.
// 이 파일은 타입만 둔다(런타임 코드 없음). 상세 설명: docs/앱_Run기록_설계.md

/** 앱 읽기 코드(sharepoint.ts run())가 받는 Run 상태 8개. 새 값을 만들면 화면 조회 전체가 실패한다. */
export type RunStatus =
  | "Uploaded" | "Queued" | "Running" | "CancelRequested"
  | "Cancelled" | "AwaitingReview" | "Completed" | "Failed";

export type BatchStatus = "Empty" | "Uploaded" | "Processing" | "Review" | "Confirmed" | "Failed" | "Cancelled";

export type LogSeverity = "Info" | "Warning" | "Error";

/**
 * Step 의미(옛 처리 흐름과 같은 번호).
 * 0 업로드됨 · 1 원본 확인·변환 · 2 채점·AI 진단 · 3 산출물 저장·검증 · 4 공개(검수 대기). 4는 complete()만 쓴다.
 */
export type ProgressStep = 0 | 1 | 2 | 3;
export type RunStep = ProgressStep | 4;

/** 앱 경로는 Queued를 쓰지 않는다: Uploaded에서 바로 Running으로 간다. */
export type ProgressStatus = "Uploaded" | "Running";

/** SourceManifest 한 항목. 앱 읽기 코드가 요구하는 모양 그대로(serverRelativePath는 앱 루트 아래여야 한다). */
export interface ManifestFile {
  fileName: string;
  serverRelativePath: string;
  /** 원본 파일 SHA-256(소문자 hex 64자). 없어도 앱이 읽는다(J63). */
  sha256?: string;
  size: number;
  /** 문서 라이브러리 항목 ID(문자열) */
  id: string;
}

/** claimBatch / resume이 돌려주는 잠금 손잡이. 이후 모든 쓰기에 runId를 넘기면 owner가 맞는지 확인한다. */
export interface RunHandle {
  runId: string;
  batchKey: string;
  /** 이 장부(탭)의 식별자 */
  owner: string;
}

/** 'mine' 내 임대 · 'other-live' 다른 탭이 임대 중(만료 전) · 'free' 임대 없음 또는 만료 */
export type LockState = "mine" | "other-live" | "free";

export interface ResumableRun {
  runId: string;
  batchKey: string;
  status: RunStatus;
  step: number;
  manifest: ManifestFile[];
  /** Run 행에 이미 적힌 InputHash(없으면 ""). 이어하기 때 매니페스트를 다시 직렬화하지 말고 이 값을 쓴다. */
  inputHash: string;
  lock: LockState;
  /** Run은 이미 AwaitingReview인데 Batch 포인터 교체만 남은 상태. complete()를 다시 부르면 마무리한다. */
  publishPending: boolean;
}

export interface CompleteInput {
  resultCount: number;
  /** 기본 "files-v1" (앱 읽기 코드가 허용하는 값은 빈 값과 "files-v1"뿐) */
  resultStorageVersion?: "files-v1";
  /** 주면 부모 Run 모양(RunMode "Parent" + ChunkCount)으로 적는다. 앱은 읽지 않는다(기준 Run 27 호환 선택 항목). */
  chunkCount?: number;
}

export interface LogOptions {
  /** true면 Title이 `{runId}:{code}` 하나로 고정되어 다시 불러도 중복 행이 생기지 않는다(재개용). 기본 false는 시각·순번을 붙여 반복 기록 */
  unique?: boolean;
}

export interface CancelResult {
  runId: string;
  batchStatus: BatchStatus;
}

export interface RunLedger {
  /**
   * 회차를 잡는다(잠금). Batch.PendingRunId를 선점하고 새 Run(Uploaded, Step 0)을 만든다.
   * 이 회차에 진행 중인 Run(Uploaded·Queued·Running·CancelRequested)이 있으면 RunLockedError로 거부한다.
   * 이어서 하려면 findResumable → resume을 쓴다.
   */
  claimBatch(batchKey: string): Promise<RunHandle>;

  /** 이 회차에서 이어서 할 수 있는 Run을 찾는다(없으면 null). 읽기만 한다. */
  findResumable(batchKey: string): Promise<ResumableRun | null>;

  /** 이어서 하기: 임대를 넘겨받는다. 다른 탭이 살아 있는 임대를 쥐고 있으면 RunLockedError. */
  resume(runId: string): Promise<RunHandle>;

  /** 임대 연장. 다른 탭이 가져갔으면 RunLockLostError(RUN_LOCK_LOST), 다른 곳이 취소·종료했으면 RunLedgerError(RUN_NOT_ACTIVE)를 던진다. 둘 다 '쓰기를 멈춰라'는 뜻이다(errors.ts isStopSignal). 오래 걸리는 단계 중간에 주기적으로 부른다. */
  heartbeat(runId: string): Promise<void>;

  /** SourceManifest와 InputHash를 적고 InputHash를 돌려준다(= sha256(JSON.stringify(entries)), 앱 업로드가 한 일과 같은 값). 결과 색인·구간 meta의 inputHash는 이 값을 그대로 쓴다. */
  recordManifest(runId: string, files: readonly ManifestFile[]): Promise<{ inputHash: string }>;

  /** Step·Status 갱신. Step은 줄어들지 않는다. 첫 Running 전환 때 StartedAt을 적는다. */
  setStep(runId: string, step: ProgressStep, status?: ProgressStatus): Promise<void>;

  /** 검증·진행 로그 한 줄. Code·Detail은 비어 있으면 안 된다(null이 있으면 앱 조회가 통째로 실패). */
  log(runId: string, stage: number, severity: LogSeverity, code: string, detail: string, options?: LogOptions): Promise<void>;

  /**
   * 실패 확정: Run Failed + FinishedAt + RunError "[CODE] 사유" + Error 로그, Batch 상태 정리.
   * code는 UPPER_SNAKE(예: SOURCE_READ_FAILED). 안내표(failureReason.ts ENTRIES)에 있는 코드면 화면이 쉬운 말로 풀어 준다.
   */
  recordFailure(runId: string, code: string, detail: string): Promise<void>;

  /** 공개: Run AwaitingReview(Step 4) → Batch ActiveRunId 교체·PendingRunId 비움·Review → RESULT_FILES_PUBLISHED 로그. 다시 불러도 안전하다. */
  complete(runId: string, input: CompleteInput): Promise<void>;

  /** 사용자 취소: Run Cancelled + [USER_CANCELLED] + 로그 + Batch 복구. 앱 내장 처리는 WorkflowRunId가 없어 기존 cancelRun을 쓸 수 없다. */
  cancel(runId: string, actor?: string): Promise<CancelResult>;

  /** 임대만 놓는다. Run은 진행 중으로 남아 나중에 findResumable → resume으로 이어갈 수 있다. */
  release(batchKey: string): Promise<void>;
}

export interface RunLedgerOptions {
  /** 이 장부(탭) 식별자. 기본 crypto.randomUUID() */
  owner?: string;
  /** 앱이 쓰는 기준 버전(sharepoint.ts CRITERIA). 값을 여기서 만들지 않고 주입한다. */
  criteriaVersion: string;
  /** SourceManifest 경로가 시작해야 하는 앱 루트(sharepoint.ts ROOT). 밖의 경로가 있으면 앱 화면이 통째로 막힌다. */
  manifestRoot: string;
  /** 임대 길이(ms). 기본 120000. 이 시간 안에 heartbeat/변경이 없으면 다른 탭이 resume으로 가져갈 수 있다. */
  leaseMs?: number;
  now?: () => Date;
  newRunId?: () => string;
}

export type RunLedgerErrorCode =
  | "BATCH_NOT_FOUND"
  | "RUN_NOT_FOUND"
  | "RUN_LOCKED"
  | "RUN_LOCK_LOST"
  | "RUN_NOT_ACTIVE"
  | "INVALID_ARGUMENT"
  | "WRITE_NOT_CONFIRMED";
