import type { PrizeEvent, RuleRow } from "../types";
import { MOCK_RULE_VALUES, TODAY, mockRulesOf } from "../data/mock";
import { splitKeys } from "../data/fields";
import { Q_ASK_NONE, Q_KEYS, type QKey } from "./allocate";

// AllocationRules 값 (실데이터 모드에서 로드 시 교체). 항상 현재 부서 규칙 한 벌만 넣음
let ruleValues: Record<string, string> = MOCK_RULE_VALUES;
let ruleRows: RuleRow[] = mockRulesOf("콘텐츠운영");
let today = TODAY;

export const setRules = (rows: RuleRow[]) => {
  ruleRows = rows;
  ruleValues = Object.fromEntries(rows.map((r) => [r.key, r.value]));
};
export const getRules = () => ruleRows;
export const rule = (key: string) => ruleValues[key];
export const setToday = (d: string) => { today = d; };
export const getToday = () => today;

// 승인 시점별 필수 컬럼: 정보 입력 승인 → 배분요청, 배분 검수 승인 → COS등록
// 유형별 규칙(REQUIRED_배분요청_얼터 등)이 있으면 우선 적용
export function requiredFor(stage: "alloc" | "cos", type?: string) {
  const base = stage === "alloc" ? "REQUIRED_배분요청" : "REQUIRED_COS등록";
  return splitKeys((type && rule(`${base}_${type}`)) ?? rule(base));
}

const filled = (e: PrizeEvent, key: string) => (key === "EventType" ? !!e.type : !!(e.fields[key] ?? "").trim());

export function missingFor(e: PrizeEvent, stage: "alloc" | "cos", fields: Record<string, string> = e.fields) {
  const probe = { ...e, fields };
  return requiredFor(stage, e.type).filter((k) => !filled(probe, k));
}

// 규칙 Q_ASK (질문 카드로 물어볼 항목). '없음'·빈 값 = 묻지 않음. 모르는 값은 빼고 읽음
export const askOf = (v: string | undefined): QKey[] =>
  (v ?? "").trim() === Q_ASK_NONE ? [] : Q_KEYS.filter((k) => splitKeys(v).includes(k));
export const askText = (keys: readonly string[]) => Q_KEYS.filter((k) => keys.includes(k)).join(",") || Q_ASK_NONE;
