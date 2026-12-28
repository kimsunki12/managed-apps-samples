// ③ 검수 화면 전용 계산. 상태(statusOf)와 목록 순서(shown)는 AppModel 것을 그대로 받아 쓰고, 여기서는 세기 · 다음 사람 고르기만 한다.
import { tallyOf, type ReviewTally } from "../../domain/reviewTally.ts";

/** 아직 확정하지 않은 사람(검수 대상 · 저장 안 한 편집) */
export const isRemaining = (status: string): boolean => status === "검수대상" || status === "미저장";

export interface ReviewProgress { total: number; done: number; remaining: number; percent: number }

/** 지금 분야 사람 중 끝난(확정 · 자동 통과) 사람과 남은 사람. 분야마다 인원이 달라도 그대로 센다.
 *  화면 글자는 reviewTallyOf로 자동 통과와 검수 확정을 나눠 보인다(막대 길이만 done을 쓴다) */
export function reviewProgress<T>(people: readonly T[], statusOf: (c: T) => string): ReviewProgress {
  const total = people.length;
  const remaining = people.filter(c => isRemaining(statusOf(c))).length;
  const done = total - remaining;
  return { total, done, remaining, percent: total ? Math.round((done / total) * 100) : 0 };
}

/** 처리 현황 · 메일 발송과 같은 숫자(자동 통과 · 검수 확정 · 남은 검수) */
export const reviewTallyOf = <T,>(people: readonly T[], statusOf: (c: T) => string): ReviewTally => tallyOf(people.map(statusOf));

/**
 * 확정한 뒤 넘어갈 다음 사람: 목록(shown)에서 지금 사람 다음부터 찾고, 없으면 처음부터 지금 사람 앞까지 찾는다.
 * 같은 분야(sameField)이고 아직 남은(isTarget) 사람만. 지금 사람은 고르지 않는다. 없으면 null
 */
export function nextReviewTarget<T>(shown: readonly T[], currentKey: string, keyOf: (c: T) => string,
  isTarget: (c: T) => boolean, sameField: (c: T) => boolean): { row: T; index: number } | null {
  const at = shown.findIndex(c => keyOf(c) === currentKey);
  const all = [...shown.keys()];
  const order = at < 0 ? all : all.slice(at + 1).concat(all.slice(0, at));
  for (const i of order) {
    const c = shown[i];
    if (keyOf(c) !== currentKey && sameField(c) && isTarget(c)) return { row: c, index: i };
  }
  return null;
}

/** 결과지 위 상태 표시(쉬운 말) */
export function statusBadge(status: string): { tone: "warning" | "success" | "info"; text: string } {
  if (status === "검수완료") return { tone: "success", text: "확정됨" };
  if (status === "자동통과") return { tone: "info", text: "자동 통과" };
  if (status === "미저장") return { tone: "warning", text: "저장 안 한 편집 있음" };
  return { tone: "warning", text: "검수 대상" };
}
