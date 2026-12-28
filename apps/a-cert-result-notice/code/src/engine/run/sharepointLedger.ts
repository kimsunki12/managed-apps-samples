import { CRITERIA, ROOT, sharePointListStore } from "../../data/sharepoint";
import { createRunLedger } from "./ledger.ts";
import type { RunLedger, RunLedgerOptions } from "./types.ts";

/** 실제 앱용 RunLedger: SharePoint 목록(CONTOSO_Runs·Batches·ValidationLogs)에 쓴다. 시험은 이 파일 대신 createRunLedger + MemoryListStore를 쓴다. */
export function createSharePointRunLedger(options: Partial<RunLedgerOptions> = {}): RunLedger {
  return createRunLedger(sharePointListStore, { criteriaVersion: CRITERIA, manifestRoot: ROOT, ...options });
}
