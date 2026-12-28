import type { RunLedgerErrorCode } from "./types.ts";

export class RunLedgerError extends Error {
  code: RunLedgerErrorCode;
  constructor(code: RunLedgerErrorCode, message: string) {
    super(message);
    this.name = "RunLedgerError";
    this.code = code;
  }
}

/** 이 회차에 진행 중인 Run이 있거나, 같은 Run을 다른 탭이 쥐고 있을 때 */
export class RunLockedError extends RunLedgerError {
  /** 가로막고 있는 Run */
  blockingRunId: string;
  /** 그 Run의 임대가 아직 살아 있는지(false면 findResumable → resume으로 이어갈 수 있다) */
  leaseLive: boolean;
  constructor(blockingRunId: string, leaseLive: boolean, message = "이 회차의 진행 중인 실행이 있습니다.") {
    super("RUN_LOCKED", message);
    this.name = "RunLockedError";
    this.blockingRunId = blockingRunId;
    this.leaseLive = leaseLive;
  }
}

/** 다른 탭이 임대를 가져갔거나 Run이 이미 끝나서 더 쓰면 안 될 때 */
export class RunLockLostError extends RunLedgerError {
  constructor(message = "이 실행의 잠금을 다른 곳이 가져갔습니다. 쓰기를 멈춥니다.") {
    super("RUN_LOCK_LOST", message);
    this.name = "RunLockLostError";
  }
}

/** 처리 중이던 탭이 쓰기를 멈춰야 하는 신호: 잠금을 잃었거나(RUN_LOCK_LOST), 취소·종료된 Run에 쓰려 했을 때(RUN_NOT_ACTIVE) */
export function isStopSignal(error: unknown): error is RunLedgerError {
  return error instanceof RunLedgerError && (error.code === "RUN_LOCK_LOST" || error.code === "RUN_NOT_ACTIVE");
}
