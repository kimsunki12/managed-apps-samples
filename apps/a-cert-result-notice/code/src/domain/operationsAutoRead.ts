// 운영 현황 자동 불러오기의 판단 (읽기만). 화면을 열 때 한 번, 보이는 동안 일정 간격으로 읽는다
// 읽는 중이거나 재발송 준비 중이거나 탭이 숨겨졌으면 읽지 않는다. 자동으로 읽다 실패하면 직전에 읽은 값을 그대로 두고 이유만 보인다

/** 자동으로 다시 읽는 간격 (초) */
export const OPS_REFRESH_SECONDS = 60;

export type OpsSource = "pdf" | "explanation" | "recipients" | "notice";

export function canAutoRead(state: { visible: boolean; loading: boolean; resendBusy: boolean; preview: boolean; hasPeople: boolean }): boolean {
  return state.visible && !state.loading && !state.resendBusy && !state.preview && state.hasPeople;
}

/** 읽은 값의 모양 (화면의 OpsRead와 같은 칸) */
export interface QuietReadShape {
  pdfKeys: unknown;
  explanationFields: unknown;
  recipients: unknown;
  notices: unknown;
  noticesTruncated: boolean;
  errors: Partial<Record<OpsSource, string>>;
  stale?: OpsSource[];
}

/**
 * 자동으로 읽은 결과에서 읽지 못한 쪽은 직전 값을 그대로 쓰고 stale에 적는다. 직전 값이 없으면 그대로 돌려준다.
 * 대상자 행은 결과안내 목록을 기준으로 읽으므로 둘은 함께 다룬다 (한쪽만 새 값이면 서로 어긋난다)
 */
export function keepPreviousOnFailure<T extends QuietReadShape>(prev: T | null, next: T): T {
  if (!prev) return next;
  const stale: OpsSource[] = [];
  const merged: T = { ...next };
  if (next.errors.pdf) { merged.pdfKeys = prev.pdfKeys; stale.push("pdf"); }
  if (next.errors.explanation) { merged.explanationFields = prev.explanationFields; stale.push("explanation"); }
  if (next.errors.recipients || next.errors.notice) {
    merged.recipients = prev.recipients; merged.notices = prev.notices; merged.noticesTruncated = prev.noticesTruncated;
    if (next.errors.recipients) stale.push("recipients");
    if (next.errors.notice) stale.push("notice");
  }
  return stale.length ? { ...merged, stale } : merged;
}
