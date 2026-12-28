// 검수 숫자는 여기 한 곳에서 센다: ② 처리 현황 · ③ 검수 · ④ 메일 발송이 같은 말과 같은 숫자를 보인다.
//   - 자동 통과는 사람이 확정한 것이 아니라서 「검수 확정」과 따로 센다. 「모두 검수가 끝났다」고 말하지 않는다.
//   - 발송 조건(noticeGate)은 자동 통과도 검수완료로 치지만, 회차(Batch)가 확정(Confirmed)이어야 보낸다.
//     처리가 끝나면 회차는 늘 「검수 중」(Review)으로 열리고, 남은 검수가 0명이어도 「검수 완료 처리」(finalizeReview)를 눌러야 확정된다.
// 이 파일은 import가 없어야 한다: 테스트가 .ts로 바로 읽는다.

export interface ReviewTally {
  total: number;
  /** 자동 통과(검수에서 제외된 사람) */
  auto: number;
  /** 사람이 검수를 확정한 사람 */
  confirmed: number;
  /** 아직 확정하지 않은 사람(검수 대상 + 저장 안 한 편집) */
  left: number;
  /** left 중 저장 안 한 편집이 있는 사람 */
  unsaved: number;
}

/** 사람마다의 상태(자동통과 · 검수완료 · 검수대상 · 미저장)를 센다. 모르는 상태는 남은 검수로 센다 */
export function tallyOf(states: Iterable<string>): ReviewTally {
  const t: ReviewTally = { total: 0, auto: 0, confirmed: 0, left: 0, unsaved: 0 };
  for (const s of states) {
    t.total++;
    if (s === "자동통과") t.auto++;
    else if (s === "검수완료") t.confirmed++;
    else { t.left++; if (s === "미저장") t.unsaved++; }
  }
  return t;
}

/** 「자동 통과 94명 · 검수 확정 0명 · 남은 검수 0명」 */
export const tallyText = (t: ReviewTally): string =>
  `자동 통과 ${t.auto}명 · 검수 확정 ${t.confirmed}명 · 남은 검수 ${t.left}명${t.unsaved ? `(저장 안 한 편집 ${t.unsaved}명 포함)` : ""}`;

export const isRoundConfirmed = (batchStatus: string | undefined): boolean => batchStatus === "Confirmed";

/** 남은 검수가 없는데 회차가 아직 확정 전일 때 할 일. 버튼 글자는 검수 목록 아래 「… · 검수 완료 처리」와 맞춘다 */
export const ROUND_CONFIRM_TODO = "남은 검수는 없지만 회차 확정 전입니다. 「검수」에서 「검수 완료 처리」를 눌러야 메일을 보낼 수 있습니다.";
