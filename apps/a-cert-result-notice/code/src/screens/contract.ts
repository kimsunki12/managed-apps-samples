// 화면(탭) 사이의 약속. 여러 사람이 화면을 나눠 고쳐도 서로 같은 파일을 건드리지 않게 하려는 것이다.
//  1) 상태와 저장 · 조회 동작은 useAppModel.tsx(AppModel) 하나에 있다. 화면은 { m }으로 받아 그리기만 한다.
//  2) 탭 이동은 m.setNav(key), 새로고침은 m.setRefreshTick(t => t + 1), 회차 바꾸기는 m.openBatch(key)로 한다.
//  3) 화면 파일(*Screen.tsx)은 서로 import하지 않는다. 같이 쓰는 조각은 RosterSidebar(검수 응시자 목록)와 components/fluent.tsx뿐이다.
//  4) 화면에서만 쓰는 상태(펼침 · 필터 등)는 그 화면 파일 안에 둔다. 여러 화면이 함께 써야 할 때만 useAppModel.tsx에 더한다.
//  5) 검수 확정 · 발송 보호 · 실패 원인 표시 · 관리 설정의 동작(AppModel의 함수와 잠금 조건)은 화면에서 다시 만들지 않고 그대로 부른다.
import type { AppModel } from "./useAppModel";

export type NavKey = "upload" | "status" | "review" | "mail" | "dashboard" | "admin";

/** 업무 순서대로 놓는 탭. 관리는 오른쪽 끝에 따로 둔다 */
export const WORK_TABS: readonly { key: Exclude<NavKey, "admin">; label: string }[] = [
  { key: "upload", label: "자료 올리기" },
  { key: "status", label: "처리 현황" },
  { key: "review", label: "검수" },
  { key: "mail", label: "메일 발송" },
  { key: "dashboard", label: "결과 대시보드" },
];
export const ADMIN_TAB = { key: "admin", label: "관리" } as const;
/** 앱을 열면 처음 보이는 탭 */
export const FIRST_TAB: NavKey = "status";

export interface ScreenProps {
  m: AppModel;
}
