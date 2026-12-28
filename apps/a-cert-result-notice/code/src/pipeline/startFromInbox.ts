// 「처리 시작」(업로드 현황 표)을 앱 안 처리(appRunner)로 잇는 조각. SharePoint SDK를 직접 부르지 않고 App이 넘겨 주는 함수만 쓴다.
// 순서: 규칙 읽기 → 시작 요청 검사(toStartRequest) → 회차 읽기(공개 결과가 있으면 거절) → appRunner.start → (실제로 시작할 때) 없으면 회차 만들기.
// 검사를 회차 만들기보다 먼저 하므로 원본·규칙이 잘못됐을 때 빈 회차가 남지 않는다. 동시 처리 상한에 걸려 기다리는 동안에는 회차도 만들지 않는다.
// 회차가 이미 있으면(빈 회차 · 실패 · 취소) 새로 만들지 않고 그대로 다시 시작한다. 같은 회차의 진행 중 Run은 RunLedger.claimBatch가 막는다.
import type { BatchRequest } from "../domain/intake.ts";
import { outcomeMessage, QUEUED_MESSAGE, type AppRunner } from "./appRunner.ts";
import type { SourceInput } from "./ports.ts";
import { toStartRequest } from "./startRequest.ts";

/** 서버의 회차 행에서 시작 판단에 쓰는 값 */
export interface StartBatchRow { id: string; status?: string; activeRunId?: string; pendingRunId?: string }

/** started: Run을 잡았다 · queued: 동시 처리 상한에 걸려 이 탭에서 기다린다(position은 1부터) */
export type AppStartResult = { kind: "started"; runId: string } | { kind: "queued"; position: number };

export interface AppStartDeps {
  runner: Pick<AppRunner, "start" | "available" | "unavailableReason">;
  /** 고정 운영 규칙 글(`rulesFileText(loadRulesHistory()[0].rules)`). 저장된 규칙이 없으면 null */
  loadRulesText(): Promise<string | null>;
  /** 원천 루트(sharepoint.ts INBOX_ROOT). 원본 경로가 이 아래에 있어야 한다 */
  sourcePrefix: string;
  /** 서버에서 회차 행을 새로 읽는다. 없으면 undefined */
  readBatch(key: string): Promise<StartBatchRow | undefined>;
  /** 회차를 만든다(시험일 미정). 만든 뒤 화면 목록에도 넣는다 */
  createBatch(request: BatchRequest): Promise<void>;
  progress?(message: string): void;
}

/** 같은 회차를 다시 시작할 수 없는 이유. 없으면 null. 공개된 결과가 있는 회차는 실수로 다시 돌리지 않는다 */
export function restartRefusal(batch: StartBatchRow): string | null {
  return batch.activeRunId
    ? `${batch.id}: 이미 공개된 결과가 있는 회차라 다시 처리할 수 없습니다. 「검수」에서 확인하세요.`
    : null;
}

const LOCKED = "이 회차는 이미 처리 중입니다(이 탭이나 다른 탭). 「처리 현황」에서 이 회차를 선택해 확인하세요. 멈춰 있는 요청이면 「현재 처리 취소」 뒤에 다시 시작하세요.";

/** 앱 안 처리로 한 분야를 시작한다. Run을 잡고 규칙·원본 기록·표식 로그까지 마치면 곧 돌아오고, 처리는 백그라운드에서 이어진다. 시작하지 못하면 한국어 문장의 Error를 던진다.
 * 동시 처리 상한에 걸리면 queued로 곧 돌아온다. 이때는 서버에 아무것도 쓰지 않고(회차 행도 만들지 않는다), 차례가 오면 회차 확인·만들기부터 한다 */
export async function startAppRun(request: BatchRequest, sources: readonly SourceInput[], deps: AppStartDeps): Promise<AppStartResult> {
  if (!deps.runner.available) throw new Error(`앱 안 처리를 쓸 수 없어 시작하지 않았습니다. ${deps.runner.unavailableReason}`);
  deps.progress?.(`${request.key}: 운영 규칙 읽기`);
  const rulesText = await deps.loadRulesText();
  if (!rulesText) throw new Error("고정된 운영 규칙을 찾지 못했습니다. 관리 탭에서 규칙을 v1로 저장한 뒤 다시 시작하세요. 처리 요청을 만들지 않았습니다.");
  const start = toStartRequest(request.key, rulesText, sources, deps.sourcePrefix);

  const existing = await deps.readBatch(request.key);
  if (existing) {
    const refusal = restartRefusal(existing);
    if (refusal) throw new Error(refusal);
  }
  // 회차 만들기는 실제로 시작할 때 한다. 기다렸다 시작하면 그 사이 바뀌었을 수 있어 다시 읽는다
  const prepare = async (waited: boolean) => {
    const row = waited ? await deps.readBatch(request.key) : existing;
    if (row) {
      const refusal = restartRefusal(row);
      if (refusal) throw new Error(refusal);
      return;
    }
    if (!waited) deps.progress?.(`${request.key}: 회차 만들기`);
    await deps.createBatch(request);
  };

  deps.progress?.(`${request.key}: 처리 시작`);
  const ack = await deps.runner.start(start, { prepare });
  if (ack.kind === "started") return { kind: "started", runId: ack.runId };
  if (ack.kind === "queued") {
    deps.progress?.(`${request.key}: ${QUEUED_MESSAGE}`);
    return { kind: "queued", position: ack.position };
  }
  const { outcome } = ack;
  if (outcome.status === "published") return { kind: "started", runId: outcome.runId };
  if (outcome.status === "locked") throw new Error(LOCKED);
  throw new Error(`처리를 시작하지 못했습니다. ${outcomeMessage(outcome)}`);
}
