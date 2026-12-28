import type { Dept, EventDept, RuleRow } from "../types";

// 경품번호는 콘텐츠별 고정값 → 부서별 목록에서 고름 (Fabrikam 회신 요청 22). 저장 값은 번호 문자열(앞자리 0 유지)
export interface PrizeNoOption { label: string; no: string }

// AllocationRules 에 이 키가 있으면 기본 목록 대신 씀. 값: "라벨:번호" 를 쉼표·줄바꿈으로 구분
export const PRIZE_NO_KEY = "PRIZE_NO_OPTIONS";

export const DEFAULT_PRIZE_NO: Record<Dept, PrizeNoOption[]> = {
  콘텐츠운영: [
    { label: "현장이벤트용(콘텐츠기획)", no: "0225070007402" },
    { label: "현장이벤트용(콘텐츠운영)", no: "0225070007400" },
    { label: "현장이벤트용(ICECON)", no: "0225070007395" },
  ],
  IMC: [{ label: "현장이벤트용경품(IMC)", no: "0225070007397" }],
};

export function parsePrizeNo(v: string | undefined): PrizeNoOption[] {
  return (v ?? "")
    .split(/[,\n;]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const i = s.lastIndexOf(":");
      const no = (i >= 0 ? s.slice(i + 1) : s).trim();
      return { label: i >= 0 ? s.slice(0, i).trim() : "", no };
    })
    .filter((o) => /^\d+$/.test(o.no))
    .map((o) => ({ ...o, label: o.label || o.no }));
}

// 미지정 건은 콘텐츠운영 목록. 규칙은 같은 부서 행만 봄 (IMC 에 콘텐츠운영 목록이 섞이지 않게)
export function prizeNoOptions(dept: EventDept, rules: RuleRow[] = []): PrizeNoOption[] {
  const d: Dept = dept === "IMC" ? "IMC" : "콘텐츠운영";
  const row = rules.find((r) => r.key === PRIZE_NO_KEY && (r.dept ?? "콘텐츠운영") === d);
  const opts = parsePrizeNo(row?.value);
  return opts.length ? opts : DEFAULT_PRIZE_NO[d];
}

export const prizeNoLabel = (no: string, opts: PrizeNoOption[]) => opts.find((o) => o.no === no)?.label ?? "";
