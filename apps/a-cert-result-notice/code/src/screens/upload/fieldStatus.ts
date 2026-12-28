// ① 회차 카드의 분야별 「최근 처리」 상태(그리기 없음 · 시험 가능).
// ② 처리 현황과 같은 판단을 쓰려고 domain/statusBoard.ts의 boardRow를 그대로 부른다(읽기만 하고 고치지 않는다).
// 같은 회차 목록 값 · 같은 loadSnapshot 결과 · 같은 읽기 실패 사유를 넣으면 두 화면이 같은 배지를 보인다.
// ③ 이 화면이 직접 읽을 때는 분야마다 전체 조회(loadSnapshot)를 하지 않고 ② 처리 현황의 가벼운 묶음 읽기(roundSummary → BoardView)를 쓴다(J94: 429 줄이기).
import { boardRow, boardView, type BoardTone, type BoardView } from "../../domain/statusBoard.ts";
import type { ActiveRunState } from "../../domain/intakeActiveRuns.ts";
import type { BatchRound } from "../../data/store";

export type FieldSnapshot = NonNullable<Parameters<typeof boardRow>[1]>;
/** 분야 상태 값: 다른 화면이 읽어 둔 전체 조회(Snapshot) 또는 이 화면의 가벼운 읽기(BoardView) */
export type FieldState = FieldSnapshot | BoardView;
type BatchInfo = Pick<BatchRound, "id" | "status" | "activeRunId" | "pendingRunId">;

/** new 아직 처리 안 함 · loading 읽는 중 · busy 처리 중 · failed 처리 실패 · cancelled 취소됨 · done 처리 끝(검수 대기 · 회차 확정 전 · 회차 확정됨) · unreadable 읽지 못함 · other 그 밖 */
export type FieldRunKind = "new" | "loading" | "busy" | "failed" | "cancelled" | "done" | "unreadable" | "other";
export interface FieldRun {
  kind: FieldRunKind;
  badge: string;
  tone: BoardTone;
  detail: string;
  /** 처음 열 때 체크해 둘지: 아직 처리 안 한 분야만 */
  preselect: boolean;
  /** 지금 다시 시작하면 안 되는 상태(처리 중). 체크 칸을 막는다 */
  locked: boolean;
  /** 최근 실행을 만든 시각. 모르면 null */
  ranAt?: string | null;
}

/** 이 분야의 실행 결과를 읽어 봐야 하는지. 실행 흔적이 없으면 읽지 않고 「처리 전」으로 둔다(SharePoint 읽기를 줄인다) */
export function needsSnapshot(batch: BatchInfo | undefined, active: ActiveRunState | undefined): boolean {
  return !!active || (!!batch && (!!batch.activeRunId || !!batch.pendingRunId || batch.status === "Processing"));
}

const NEW: FieldRun = { kind: "new", badge: "처리 전", tone: "neutral", detail: "아직 처리한 적이 없습니다.", preselect: true, locked: false };

/** 처리는 끝났는데 검수 숫자를 세려면 결과 파일을 더 읽어야 하는 분야. 이 화면은 결과 파일을 읽지 않으므로 숫자 없이 「처리 끝」으로 보인다 */
const COUNTING_BADGE = "처리 끝";
const COUNTING_DETAIL = "처리가 끝났습니다. 검수 숫자는 「처리 현황」에서 봅니다.";

export function fieldRunOf(input: { key: string; label: string; batch?: BatchInfo; active?: ActiveRunState; snap?: FieldState; failure?: string }): FieldRun {
  const { key, label, batch, active, snap, failure } = input;
  if (!needsSnapshot(batch, active)) return NEW;
  const member = { key, label, status: batch?.status ?? "" };
  const row = snap && !("candidates" in snap) ? boardView(member, snap, failure, "") : boardRow(member, snap, failure, "");
  const kind: FieldRunKind = row.state === "empty" ? "new"
    : row.state === "busy" || row.state === "stuck" ? "busy"
    : row.state === "review" || row.state === "confirm" || row.state === "reviewed" || row.state === "counting" ? "done"
    : row.state === "failed" || row.state === "cancelled" || row.state === "unreadable" || row.state === "loading" || row.state === "other" ? row.state
    : "other";
  const counting = row.state === "counting";
  const ranAt = snap?.run?.createdAt || snap?.run?.startedAt || snap?.run?.finishedAt || null;
  return { kind, badge: counting ? COUNTING_BADGE : row.badge, tone: row.tone, detail: counting ? COUNTING_DETAIL : row.detail, preselect: kind === "new", locked: kind === "busy", ranAt };
}

type CellTime = { state: string; uploadedAt: string | null };
/** 이 분야 처리에 들어가는 파일(분야 파일 + 회차 공통 파일) 가운데 가장 늦게 올라온 시각. 하나라도 시각을 모르면 null */
export function latestInputAt(cells: readonly CellTime[]): string | null {
  const arrived = cells.filter(cell => cell.state === "도착");
  if (!arrived.length || arrived.some(cell => !cell.uploadedAt || Number.isNaN(Date.parse(cell.uploadedAt)))) return null;
  return arrived.map(cell => cell.uploadedAt!).reduce((a, b) => Date.parse(a) >= Date.parse(b) ? a : b);
}

/** 최근 처리가 실패했고 그 뒤로 새 파일이 올라오지 않았는지. 파일 시각이나 실행 시각을 모르면 보수적으로 「다시 올리기 필요」로 본다 */
export function needsReupload(run: Pick<FieldRun, "kind" | "ranAt"> | undefined, inputAt: string | null): boolean {
  if (run?.kind !== "failed") return false;
  const ran = run.ranAt ? Date.parse(run.ranAt) : NaN;
  const files = inputAt ? Date.parse(inputAt) : NaN;
  return Number.isNaN(ran) || Number.isNaN(files) || files <= ran;
}

/** 체크한 분야: 사용자가 직접 고른 값이 먼저, 없으면 처음 체크(preselect). 시작할 수 있는 분야(ready) 안에서만 고른다 */
export function selectedKeys(readyKeys: readonly string[], runs: Readonly<Record<string, FieldRun>>, picked: Readonly<Record<string, boolean>>): string[] {
  return readyKeys.filter(key => !runs[key]?.locked && (picked[key] ?? runs[key]?.preselect ?? false));
}

/** 한 번에 이보다 많이 시작하면 SharePoint가 잠시 요청을 막을 수 있다고 알린다(429) */
export const START_MANY = 5;

/** 이 시간 넘게 읽고 있으면 「읽기가 늦어지고 있습니다」를 보인다 */
export const SLOW_READ_MS = 60_000;

export type ReadNotice = "reading" | "slow" | "error" | null;
/** 회차별 카드 위에 보일 읽기 안내. 오류가 먼저, 다음이 늦어짐(조용한 자동 다시 읽기도 포함), 아직 아무것도 못 읽었으면 「읽는 중」 */
export function readNotice(state: { loading: boolean; slow: boolean; error: string; hasReading: boolean }): ReadNotice {
  if (state.error) return "error";
  if (state.slow) return "slow";
  if (state.loading && !state.hasReading) return "reading";
  return null;
}

/** 동시에 limit개까지만 읽는다(분야가 20개를 넘는 회차도 있다). 하나가 실패해도 나머지는 계속 읽는다 */
export async function loadEach<T>(keys: readonly string[], load: (key: string) => Promise<T>, limit: number,
  onLoaded: (key: string, value: T) => void, onFailed: (key: string, message: string) => void, alive: () => boolean = () => true): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < keys.length && alive()) {
      const key = keys[next++];
      try { const value = await load(key); if (alive()) onLoaded(key, value); }
      catch (error) { if (alive()) onFailed(key, error instanceof Error ? error.message : String(error)); }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, keys.length) }, worker));
}
