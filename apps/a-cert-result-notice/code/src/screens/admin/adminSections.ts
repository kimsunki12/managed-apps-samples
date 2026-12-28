// 「관리」 화면 왼쪽 설정 목록. 새 설정 화면은 여기에 한 줄 더하고 AdminScreen.tsx에 같은 key의 <AdminPane>을 하나 두면 된다.
export type AdminGroupKey = "process" | "mail" | "tools" | "danger";
export type AdminSectionKey = "auto" | "rules" | "judging" | "dashboard-excluded" | "dashboard-thresholds" | "download-admins" | "mail" | "manual-upload" | "test-files" | "round-delete";

export interface AdminGroup { key: AdminGroupKey; label: string }
export interface AdminSection { key: AdminSectionKey; group: AdminGroupKey; label: string; hint: string }

export const ADMIN_GROUPS: readonly AdminGroup[] = [
  { key: "process", label: "처리" },
  { key: "mail", label: "메일" },
  { key: "tools", label: "보조 도구" },
  { key: "danger", label: "위험 작업" },
];

export const ADMIN_SECTIONS: readonly AdminSection[] = [
  { key: "auto", group: "process", label: "자동 처리", hint: "새 자료가 들어오면 사람이 누르지 않아도 처리를 시작할지 정합니다." },
  { key: "rules", group: "process", label: "점수 규칙", hint: "등급 하한 점수 · 분야별 가중치 · 가산점을 정하고 바꾼 이력을 봅니다. 다음 업로드부터 적용됩니다." },
  { key: "judging", group: "process", label: "판정 예외(직무변경)", hint: "직무변경으로 Case E(25년 · 26년 응시 분야 등급 중 높은 등급 반영)로 볼 사번을 정합니다. 저장하면 다음 결과지 · 검수 화면부터 적용됩니다." },
  { key: "download-admins", group: "process", label: "결과 다운로드 관리자", hint: "결과 대시보드의 전체 구성원 결과 다운로드 버튼을 볼 인재육성팀 관리자 계정을 정하고 다운로드 이력을 봅니다." },
  { key: "dashboard-excluded", group: "process", label: "대시보드 제외(특수 직급) 사번", hint: "결과 대시보드 대상자 · 응시자에서 뺄 특수 직급 사번을 정합니다. 저장한 적이 없으면 코드 기본값을 씁니다. 결과지 · 판정 · 발송은 바뀌지 않습니다." },
  { key: "dashboard-thresholds", group: "process", label: "대시보드 기준값", hint: "결과 대시보드의 직급 Target과 점수 분포 구간을 정합니다. 등급 하한 · 바이브 반영 비율은 점수 규칙 값을 읽기 전용으로 봅니다. 결과지는 바뀌지 않습니다." },
  { key: "mail", group: "mail", label: "메일 주소", hint: "발신 메일함 · 승인 요청 받는 주소 · 검증 요약 받는 주소 · 테스트 모드 수신 주소 · 결과지 시험 열람 계정을 한곳에서 정합니다." },
  { key: "manual-upload", group: "tools", label: "변환된 원본 직접 올리기", hint: "평소에는 쓰지 않습니다. 자동 변환을 쓸 수 없을 때만 이미 변환된 Word · Excel을 직접 올립니다." },
  { key: "test-files", group: "tools", label: "테스트 파일", hint: "데모 · 시험용 원본 ZIP을 내려받고 쓰는 방법을 봅니다." },
  { key: "round-delete", group: "danger", label: "회차 삭제", hint: "고른 회차의 처리 자료를 모두 지웁니다. 되돌릴 수 없습니다." },
];

export const FIRST_ADMIN_SECTION: AdminSectionKey = "auto";

export function sectionsOf(group: AdminGroupKey): AdminSection[] {
  return ADMIN_SECTIONS.filter(s => s.group === group);
}

export function adminSection(key: AdminSectionKey): AdminSection {
  return ADMIN_SECTIONS.find(s => s.key === key) ?? ADMIN_SECTIONS[0];
}
