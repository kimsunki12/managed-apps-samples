// 화면 머리말(dsh-hero) 안의 화면별 자리 (ⓐ 소유). 셸이 머리말 설명 아래 칸을 넘기고, 화면은 ui.tsx HeroSlot으로 그 칸에 넣는다.
//   예: ③ 조직별 현황의 담당 / 팀 전환 버튼 (요청서 A95: 조직 비교는 화면 머리말의 담당 / 팀 전환 버튼으로 합니다)
import { createContext } from "react";

export const HeroSlotContext = createContext<HTMLElement | null>(null);
