// ② 처리 현황 「처리 결과」 카드 오른쪽 위 숫자 두 개. 모르는 값은 지어내지 않고 「-」로 둔다.
import type { Snapshot } from "../data/sharepoint";
import { elapsedTime } from "../data/processingProgress.ts";

const TERMINAL = new Set(["Failed", "Cancelled", "AwaitingReview", "Completed"]);

export interface ProcessingMetrics { people: string; durationLabel: string; duration: string }

/**
 * 처리 인원: 이 실행이 공개한 결과의 인원(공개 결과는 읽을 때 ResultCount와 같은지 확인된다). 아직 공개 전이거나 다른 실행이면 「-」.
 * 처리 소요: 처리 시작(실행 요청 시각)부터 자동 처리 끝(FinishedAt: 검수 대기 · 실패 · 취소로 바뀐 시각)까지.
 * 검수 확정(Completed)은 FinishedAt을 다시 쓰지 않으므로 담당자 검수 시간은 들어가지 않는다. 진행 중이면 지금까지 걸린 시간.
 */
export function processingMetrics(snapshot: Snapshot | null, now: number): ProcessingMetrics {
  const run = snapshot?.run ?? null;
  const published = !!run && run.runId === snapshot?.batch.activeRunId && (run.status === "AwaitingReview" || run.status === "Completed");
  const count = published ? snapshot!.candidates.length : 0;
  const terminal = !!run && TERMINAL.has(run.status);
  const from = run?.createdAt || run?.startedAt;
  const to = terminal ? (run?.finishedAt ? Date.parse(run.finishedAt) : NaN) : now;
  const shown = from && Number.isFinite(Date.parse(from)) && Number.isFinite(to) && to >= Date.parse(from) ? elapsedTime(from, to) : "-";
  return { people: count > 0 ? `${count}명` : "-", durationLabel: terminal ? "처리 소요" : "처리 소요(지금까지)", duration: shown };
}
