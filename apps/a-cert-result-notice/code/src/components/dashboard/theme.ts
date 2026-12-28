// 결과 대시보드 색 (ⓐ 소유). TO-BE 캡처(인재육성팀 시안) 기준. 화면마다 같은 뜻에는 같은 색을 쓴다.
import type { Grade } from "../../domain/dashboard/contract.ts";
import type { AttendBand } from "../../domain/dashboard/aggregate.ts";

/** 등급 색 (등급 구성 도넛 · 명단 배지). 무등급(응시)은 모래색 */
export const GRADE_COLOR: Readonly<Record<Grade, string>> = { Expert: "#1a2f6b", Advanced: "#2f6fe0", Basic: "#a9c6f5", 무등급: "#cfc0ab" };
/** 글자색: 밝은 배경(Basic · 무등급)은 남색 글자 */
export const GRADE_TEXT: Readonly<Record<Grade, string>> = { Expert: "#fff", Advanced: "#fff", Basic: "#1a2f6b", 무등급: "#3d342a" };
/** 등급 구성에서 「무등급(미응시)」 조각 */
export const NOT_TAKEN_GRADE_COLOR = "#e2e5ee";
/** 응시 현황(응시 / 미응시) */
export const ATTEND_COLOR = { 응시: "#1f5fd6", 미응시: "#cfc0ab" } as const;
/** KPI 링 색: 응시율 · 취득률 · 응시자 대비 취득률 · Target 달성률 */
export const KPI_COLOR = { attend: "#b8650a", acquire: "#1f5fd6", acquireOfAttended: "#1a2f6b", target: "#1f8a4c" } as const;
/** 응시율 구간 색: 90% 이상 녹색 · 60% 이상 주황 · 그 아래 빨강 */
export const BAND_COLOR: Readonly<Record<AttendBand, string>> = { high: "#1f8a4c", mid: "#d97706", low: "#d64545" };
export const ACCENT = "#1f5fd6";
export const UP_COLOR = "#1f8a4c";
export const DOWN_COLOR = "#d64545";
export const MUTED = "#6b7280";
