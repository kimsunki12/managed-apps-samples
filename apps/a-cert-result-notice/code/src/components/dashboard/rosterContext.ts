// 명단 팝업 열기 API (ⓐ 소유). 그래프 · 표의 막대 · 조각 · 점 · 행 · 셀을 누르면 openRoster({ title, rows })를 부른다(A59).
// 명단 인원 = 클릭한 집계 인원(A51.3): aggregate.ts의 Group.rows(또는 같은 걸러내기로 만든 행)를 그대로 넘긴다.
import { createContext, useContext } from "react";
import type { MemberRow } from "../../domain/dashboard/contract.ts";

export interface RosterRequest {
  /** 팝업 제목 뒤쪽. 예: 「Expert」 · 「SW · 미응시」 */
  title: string;
  /** 제목 앞쪽 범위. 생략하면 현재 필터 범위(「전사」 · 「담당 · 팀」) */
  scope?: string;
  rows: readonly MemberRow[];
  /** 연도(생략하면 선택 연도). 연도별 추이에서 지난 연도 점을 누를 때 넘긴다 */
  year?: number;
}

export type OpenRoster = (request: RosterRequest) => void;

export const RosterContext = createContext<OpenRoster>(() => {});
/** 화면 깊은 곳(차트 조각 등)에서 props 없이 명단을 열 때 */
export const useRoster = (): OpenRoster => useContext(RosterContext);
