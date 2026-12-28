export type MailTabEntry = {
  // 사용자가 상태 탭(전체 · 검수 대상 · …)을 직접 눌렀는가
  picked: boolean;
  // 이 화면이 처음 들어올 때 기본값을 바꿔 놓았는가
  defaulted: boolean;
};

export const REPORT_DEFAULT_FILTER = "검수대상";

/** 「검수」와 「메일 발송」은 같은 응시자 목록과 같은 상태 탭을 쓴다. 기본 탭 규칙도 이 두 화면이 함께 쓴다. */
export function sharesRosterFilter(nav: string): boolean {
  return nav === "review" || nav === "mail";
}

/** 오른쪽 창이 비었을 때의 안내. 응시자가 있는데 필터 결과만 비면 처리 실패처럼 보이지 않게 따로 안내한다. */
export function emptyStageMessage(loading: boolean, candidateCount: number): string {
  if (loading) return "실제 결과 조회 중…";
  if (candidateCount > 0) return "선택한 상태 · 조건에 해당하는 응시자가 없습니다. 왼쪽에서 다른 상태를 고르세요.";
  return "공개된 응시자 결과가 없습니다. 원본을 업로드하고, 처리 현황의 「저장·검증·공개」 단계가 끝나기를 기다리세요.";
}

/**
 * 응시자 목록 화면(성적표 · 검수 / 메일 미리보기)에 들어올 때만 쓰는 기본 필터.
 * 검수 대상이 0명이고 자동 통과가 있으면 「자동 통과」를 보여 주고, 사용자가 이미 고른 필터는 건드리지 않는다.
 */
export function mailEntryFilter(current: string, entry: MailTabEntry, reviewTargets: number, autoPassed: number): string {
  if (entry.picked || current !== REPORT_DEFAULT_FILTER) return current;
  return reviewTargets === 0 && autoPassed > 0 ? "자동통과" : current;
}

/** 응시자 목록 화면(성적표 · 검수 / 메일 미리보기)을 떠나면, 우리가 바꿔 놓은 기본값만 원래대로 되돌린다. 다시 들어오면 그때 상황으로 다시 정한다. */
export function reportReturnFilter(current: string, entry: MailTabEntry): string {
  return entry.defaulted && !entry.picked ? REPORT_DEFAULT_FILTER : current;
}
