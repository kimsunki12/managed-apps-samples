// 결과 대시보드 화면 계약 (ⓐ 소유). 화면 6개(①~⑥)는 모두 DashScreenProps 하나만 받는다.
import type { DashData, DashFilter, DashScreenKey, MemberRow, YearRows } from "../../domain/dashboard/contract.ts";
import type { OpenRoster } from "./rosterContext.ts";

export interface DashScreenProps {
  filter: DashFilter;
  /** 필터 바꾸기(부분). 화면 안에서 담당 · 팀을 고르게 할 때(④ · ⑤) */
  setFilter: (patch: Partial<DashFilter>) => void;
  /** 선택 연도(= filter.year) */
  year: number;
  /** 선택 연도 · 범위 필터를 적용한 1인 1행. 담당 · 팀 필터를 숨기는 화면(③)에서는 담당 · 팀을 적용하지 않은 행 */
  rows: readonly MemberRow[];
  /** 선택 연도 전체 행(필터 전). 「전사 대비」 · 선택지 목록용 */
  yearRows: readonly MemberRow[];
  /** 직전 연도(year - 1) */
  prevYear: number;
  /** 직전 연도에 같은 필터를 적용한 행. 자료가 없으면 null → 「직전 회차 없음」 */
  prevRows: readonly MemberRow[] | null;
  /** 읽은 모든 연도(⑥ 연도별 추이) */
  data: DashData;
  /** 기준 연도 이하의 연도 묶음(최신이 앞, 필터 전). ⑥은 각 연도 행에 matches를 걸어 쓴다 */
  upToYear: readonly YearRows[];
  /** 현재 범위 필터(기술분야 · 담당 · 팀)에 맞는 행인지. 연도는 보지 않는다 — 각 연도 행의 소속 · 분야 값으로 거른다.
   *  담당 · 팀 필터를 숨기는 화면에서는 담당 · 팀을 보지 않는다 */
  matches: (row: MemberRow) => boolean;
  openRoster: OpenRoster;
  /** 현재 범위 이름(「전사」 · 「담당」 · 「담당 · 팀」) */
  scopeLabel: string;
}

export type MenuIcon = "home" | "bars" | "grid" | "building" | "people" | "trend";

export interface DashMenuItem {
  key: DashScreenKey;
  label: string;
  icon: MenuIcon;
  /** 화면 머리말 설명 */
  desc: string;
  /** 담당 · 팀 필터를 숨긴다(A54: 조직별 현황은 전사 비교 화면) */
  hidesOrgFilter?: boolean;
}

export interface DashMenuGroup {
  group: string;
  items: readonly DashMenuItem[];
}

/** 왼쪽 고정 메뉴 4그룹 · 6화면 (A58) */
export const DASH_MENU: readonly DashMenuGroup[] = [
  { group: "Home", items: [
    { key: "summary", label: "전사 요약", icon: "home", desc: "등급 현황과 보고에 필요한 핵심 지표를 한 화면에 모았습니다. 분석 기준은 기술분야와 조직이며, 상단 필터에서 고른 범위가 모든 화면에 적용됩니다." },
  ] },
  { group: "현황 조회", items: [
    { key: "field", label: "기술분야별 현황", icon: "bars", desc: "기술분야별 응시 · 취득 · 등급 분포를 비교합니다. 층위(16개 분야 / 27개 표준명)는 상단에서 고릅니다." },
    { key: "org", label: "조직별 현황", icon: "grid", desc: "담당 · 팀을 나란히 비교합니다. 전사 비교 화면이라 상단의 담당 · 팀 필터는 적용하지 않습니다.", hidesOrgFilter: true },
  ] },
  { group: "조직 상세", items: [
    { key: "division", label: "담당 대시보드", icon: "building", desc: "고른 담당 하나의 결과를 팀 · 기술분야 · 직급별로 자세히 봅니다." },
    { key: "team", label: "팀 대시보드", icon: "people", desc: "고른 팀 하나의 결과와 구성원별 진단 결과를 봅니다." },
  ] },
  { group: "추이", items: [
    { key: "trend", label: "연도별 추이", icon: "trend", desc: "연도별 응시 · 취득 · 등급 변화를 비교합니다. 같은 사람은 사번으로 연도 간 연결합니다." },
  ] },
];

export const DASH_MENU_ITEMS: readonly DashMenuItem[] = DASH_MENU.flatMap((g) => g.items);
export const menuItemOf = (key: DashScreenKey): DashMenuItem => DASH_MENU_ITEMS.find((i) => i.key === key) ?? DASH_MENU_ITEMS[0];
