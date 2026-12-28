// 「이미 실행이 있는 분야」 판단(순수). 앱 없이 흐름(시작-1 · 시작-2)이 회차의 실행(Run)을 먼저 만들어 처리 중이면,
// 업로드 현황 표는 그 분야를 「처리 시작」 대상으로 내놓지 않는다. 같은 회차에 실행이 겹치는 것을 화면에서 먼저 막는다.
// 상태의 뜻은 기존 코드를 따른다. 진행 중 = 새 업로드를 막는 상태(sharepoint.ts uploadRun · App.tsx pending · roundDelete.ts RUN_BUSY_STATUSES와 같은 정의),
// 검수 대기 = AwaitingReview(공개 · 검수 대상 실행).
// Completed · Failed · Cancelled 는 끝난 실행이라 여기서 막지 않는다(이미 같은 키의 회차가 있으면 처리 시작이 따로 거절한다).

export const IN_PROGRESS_RUN_STATUSES = ["Uploaded", "Queued", "Running", "CancelRequested"] as const;
export const REVIEW_RUN_STATUS = "AwaitingReview";
/** 목록에서 읽어 올 실행 상태 */
export const ACTIVE_RUN_STATUSES = [...IN_PROGRESS_RUN_STATUSES, REVIEW_RUN_STATUS] as const;

export type ActiveRunState = "processing" | "review";
/** 분야 키(회차 키) → 그 분야의 살아 있는 실행 상태 */
export type ActiveRuns = ReadonlyMap<string, ActiveRunState>;

export const ACTIVE_RUN_LABEL: Record<ActiveRunState, string> = {
  processing: "자동 처리 진행 중",
  review: "처리 끝 · 검수 대기",
};

export function activeRunState(status: unknown): ActiveRunState | null {
  if ((IN_PROGRESS_RUN_STATUSES as readonly unknown[]).includes(status)) return "processing";
  return status === REVIEW_RUN_STATUS ? "review" : null;
}

/** 실행 행들(회차 키 · 상태)에서 분야별 상태를 모은다. 같은 분야에 둘이 있으면 진행 중이 우선이다 */
export function activeRunsOf(runs: Iterable<{ key: string; status: unknown }>): Map<string, ActiveRunState> {
  const out = new Map<string, ActiveRunState>();
  for (const run of runs) {
    const state = activeRunState(run.status);
    if (!state || !run.key) continue;
    if (out.get(run.key) !== "processing") out.set(run.key, state);
  }
  return out;
}

/** 주기적으로 다시 읽어도 내용이 같으면 화면을 다시 그리지 않도록 비교한다 */
export function sameActiveRuns(a: ActiveRuns, b: ActiveRuns): boolean {
  if (a.size !== b.size) return false;
  for (const [key, state] of a) if (b.get(key) !== state) return false;
  return true;
}

export function splitByActiveRun(keys: readonly string[], active: ActiveRuns): { free: string[]; busy: string[] } {
  const free: string[] = [];
  const busy: string[] = [];
  for (const key of keys) (active.has(key) ? busy : free).push(key);
  return { free, busy };
}

/** 한 분야의 안내(표 · 처리 시작 거절 이유). 이유를 알려 줄 때는 어떻게 하면 되는지도 함께 쓴다 */
export function activeRunNote(state: ActiveRunState): string {
  return state === "processing"
    ? "이 분야는 이미 처리 중인 실행이 있어 다시 시작할 수 없습니다. 끝나면 「검수」에서 확인하세요. 오래 멈춰 있으면 「처리 현황」에서 이 회차를 골라 「현재 처리 취소」를 누른 뒤 다시 시작하세요."
    : "이 분야는 처리가 끝나 검수를 기다리는 실행이 있어 다시 시작할 수 없습니다. 「검수」에서 확인하세요.";
}

/** 처리 시작을 막는 이유. 체크한 분야 가운데 살아 있는 실행이 있는 분야마다 한 줄 */
export function activeRunProblems(keys: readonly string[], active: ActiveRuns, labelOf: (key: string) => string): string[] {
  const problems: string[] = [];
  for (const key of keys) {
    const state = active.get(key);
    if (state) problems.push(`${labelOf(key)}(${key}): ${activeRunNote(state)}`);
  }
  return problems;
}
