import type { CandidateRecord, Grade, YearlyTrendItem } from "../data/store";
import { emailKey } from "./emailKey.ts";

/** 전년도 결과를 앱에 쌓인 확정 회차에서 찾아 보태기 시작하는 해.
 *  2026년은 인사기본사항 「25년 등급」(처리가 `yearlyTrend`에 넣는 History)만 쓰므로 이 모듈이 아무것도 바꾸지 않는다 (Wave 3 §4) */
export const PREVIOUS_RESULT_FROM_YEAR = 2027;

/** 「확정」은 새로 만든 정의가 아니다: 검수를 모두 끝낸 `finalizeReview`가 회차 Status `Confirmed`와 공개 실행 Status `Completed`를 함께 쓴다.
 *  둘이 모두 그럴 때만 확정으로 본다 (검수 중·처리 중·재처리 중인 회차의 점수는 아직 바뀔 수 있어 쓰지 않는다) */
export const CONFIRMED_BATCH_STATUS = "Confirmed";
export const CONFIRMED_RUN_STATUS = "Completed";
export const isConfirmed = (batchStatus: string, runStatus: string) =>
  batchStatus === CONFIRMED_BATCH_STATUS && runStatus === CONFIRMED_RUN_STATUS;

export interface PreviousResult { email: string; score: number; grade: Grade }
export interface PreviousBatchResults { year: number; round: number; results: PreviousResult[] }

export { emailKey };

/** 인사기본사항에 직전 등급(History)이 없는 응시자의 `yearlyTrend`에 직전년도 확정 결과를 같은 모양 `{year, score, grade}`으로 보탠다.
 *  - 2027년 이전 회차는 입력 배열을 그대로(같은 참조로) 돌려준다
 *  - 직전년도(회차 연도 - 1)의 확정 회차만 본다. 그보다 오래된 결과는 쓰지 않는다 (`reflectedGrade`와 같은 해석)
 *  - 같은 사람이 직전년도 1·2회차에 모두 있으면 나중 회차를 쓴다
 *  - 응시자 찾기는 이메일만으로 한다. 직무분야는 비교하지 않는다 (History는 이메일 + 직무분야로 맞춘다. 분야가 바뀐 사람의 직전 등급을 어떻게 볼지는 Contoso 확인 대기)
 *  - 점수·등급은 그 회차가 내보낸 `finalScore`·`finalGrade` 그대로다. 처리가 올해 항목을 `yearlyTrend`에 넣는 방식과 같다
 *  - 이미 직전년도 항목이 있으면(History) 그대로 둔다. 바뀌지 않은 응시자는 같은 객체를 돌려준다 */
export function withPreviousYear(candidates: CandidateRecord[], batchYear: number, previous: PreviousBatchResults[]): CandidateRecord[] {
  if (batchYear < PREVIOUS_RESULT_FROM_YEAR) return candidates;
  const target = batchYear - 1;
  const found = new Map<string, YearlyTrendItem>();
  for (const batch of previous.filter(b => b.year === target).sort((a, b) => a.round - b.round)) {
    for (const r of batch.results) {
      const key = emailKey(r.email);
      if (key) found.set(key, { year: batch.year, score: r.score, grade: r.grade });
    }
  }
  if (!found.size) return candidates;
  let changed = false;
  const filled = candidates.map(c => {
    const entry = found.get(emailKey(c.email));
    if (!entry || c.yearlyTrend.some(t => t.year === target)) return c;
    changed = true;
    return { ...c, yearlyTrend: [...c.yearlyTrend, { ...entry }].sort((a, b) => a.year - b.year) };
  });
  return changed ? filled : candidates;
}
