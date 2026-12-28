// 정본(파이썬)은 정수와 실수를 구분해 쓴다(90 ≠ 90.0). JS는 구분하지 못하므로, 결과에서 실수로 나오는 경로를 여기에 모아 두고
// pyjson이 정수값이어도 x.0으로 쓰게 한다. 경로는 정본 결과(normalized) 루트부터 키를 .로 잇고 배열 인덱스는 건너뛴 것이다.
// 이 목록은 기록된 시험 데이터 전체(30명·100명·BA·P10·합성 300명 등)의 실수·정수 위치를 훑어 만들었다(scripts/parity/artifacts_parity.py scan).

import type { PyJsonOptions } from "./pyjson.ts";

export const ARTIFACT_FLOAT_PATHS: ReadonlySet<string> = new Set([
  "candidates.certBonus",
  "candidates.combinedScore",
  "candidates.correctRate",
  "candidates.finalScore",
  "candidates.mainExamRaw",
  "candidates.mainExamWeighted",
  "candidates.pointsToNextGrade",
  "candidates.rawTotalBeforeCap",
  "candidates.vibeConverted",
  "candidates.skills.earned",
  "candidates.skills.max",
  "candidates.skills.rate",
  "candidates.skills.breakdown.essayEarned",
  "candidates.skills.breakdown.essayMax",
  "candidates.yearlyTrend.score",
  "diagnosticEvidence.rate",
  "diagnosticEvidence.questions.earned",
  "diagnosticEvidence.questions.max",
  "questions.max",
  "responses.earned",
]);

/** 같은 경로에 정수와 실수가 섞이는 경우: 인정된 자격증의 가산점만 실수(5.0), 인정되지 않으면 정수 0이다. */
export const ARTIFACT_FLOAT_WHEN: Readonly<Record<string, (parent: Record<string, unknown>) => boolean>> = {
  "candidates.certificates.bonusPoints": parent => parent.recognized === true,
};

/** 사람 조각(people)·진단·meta·plan·색인에 쓰는 직렬화 옵션. 최상위 키가 곧 경로의 시작이다. */
export function artifactJsonOptions(numberMode: "python" | "js" = "python"): PyJsonOptions {
  return { floatPaths: ARTIFACT_FLOAT_PATHS, floatWhen: ARTIFACT_FLOAT_WHEN, numberMode };
}

/** common 파일: 첫 파일의 fields 안은 normalized 루트와 같은 경로를 쓰도록 fields를 빈 경로로 돌려준다. */
export function commonJsonOptions(numberMode: "python" | "js" = "python"): PyJsonOptions {
  return { ...artifactJsonOptions(numberMode), topPath: key => (key === "fields" ? "" : key) };
}
