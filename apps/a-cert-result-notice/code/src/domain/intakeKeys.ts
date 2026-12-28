// 회차 키 「연도-차수」(옛 키) 또는 「연도-차수-분야」(원본 확인 흐름의 키, 예: 2027-1-SW_WEB · 2027-1-PM_ON).
// 분야 조각은 안내 코드의 분야 접미사 표(noticeScope.ts FIELD_CODE_SUFFIX)를 그대로 쓴다 — 영문 대문자 · 숫자 · 밑줄만이라 SharePoint 폴더 · OData 값에 안전하다.
// Python 쪽 표는 backend/standard_names.py KEY_SLUG이고, backend/test_standard_names.py가 두 표가 글자 단위로 같은지 확인한다.
import { FIELD_CODE_SUFFIX } from "./noticeScope.ts";

export const ONLINE_KEY_SLUG = "_ON";

/** 차수. 모든 분야가 1~5차수를 받는다(결과 파일 이름 「코드_N차수」) */
export type RoundNumber = 1 | 2 | 3 | 4 | 5;
export const MAX_ROUND = 5;
export function isRoundNumber(value: unknown): value is RoundNumber {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_ROUND;
}

/** 회차 키 전체 모양. 연도 4자리 · 차수 1~5 · (선택) 분야 조각 */
export const BATCH_KEY_PATTERN = /^(\d{4})-([1-5])(?:-([A-Z0-9]+(?:_[A-Z0-9]+)*))?$/;

export function batchKey(year: number, round: RoundNumber, field?: string, online = false): string {
  const base = `${year}-${round}`;
  if (field === undefined) return base;
  const slug = Object.hasOwn(FIELD_CODE_SUFFIX, field) ? FIELD_CODE_SUFFIX[field] : undefined;
  if (!slug) throw new Error(`회차 키를 만들 수 없는 분야입니다: ${field}`);
  return `${base}-${slug}${online ? ONLINE_KEY_SLUG : ""}`;
}

export function isBatchKey(key: string): boolean {
  return BATCH_KEY_PATTERN.test(key);
}

/** 키 → 연도 · 차수 · 분야 조각. 형식이 아니면 null */
export function splitBatchKey(key: string): { year: number; round: RoundNumber; slug: string | null } | null {
  const found = BATCH_KEY_PATTERN.exec(key);
  return found ? { year: Number(found[1]), round: Number(found[2]) as RoundNumber, slug: found[3] ?? null } : null;
}
