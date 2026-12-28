import { SharePointService } from "../../generated/services/SharePointService";
import { SITE_URL, choiceOf } from "./dept";

// 특별관 경품 방식 (Fabrikam 회신 결정 3: 가·나 모두 가능). Events.SpecialPrizeMode (선택형, 선택 사항)
export type SpecialMode = "가" | "나";
export const SPECIAL_MODE_COL = "SpecialPrizeMode";

export const SPECIAL_MODES: { v: SpecialMode; label: string; hint: string }[] = [
  { v: "가", label: "가 · 특별관 전용 경품", hint: "특별관 전용 경품 별도 입고 · IMC가 IMC 표 수량대로 진행" },
  { v: "나", label: "나 · 일반관 경품 나눠 씀", hint: "콘텐츠운영 담당자가 이 건 안에서 특별관 극장·수량 직접 지정" },
];

export const modeOf = (v: string | undefined) => SPECIAL_MODES.find((m) => m.v === v);

export const MODE_NA_NOTE = "특별관 경품 방식 '나' · 일반관 경품 나눠 씀 · 특별관 극장·수량은 콘텐츠운영 담당자가 직접 지정 (자동 배분 미반영)";

// 칼럼이 아직 없을 수 있어 본 저장과 따로 보냄. 실패해도 본 저장은 유지
export async function saveSpecialMode(id: number, v: string): Promise<boolean> {
  try {
    const r = await SharePointService.PatchItem(SITE_URL, "Events", id, { [SPECIAL_MODE_COL]: choiceOf(v) });
    return !!r.success;
  } catch {
    return false;
  }
}
