// ③ · ④ · ⑤ 화면 부품이 쓰는 색 · 클래스 도우미 (ⓒ 소유). 등급 색은 ../theme.ts(공통)를 그대로 쓴다.
import type { SkillLevel } from "../../../domain/certRules.ts";
import type { PrevDelta } from "../../../domain/dashboard/orgCommon.ts";
import type { DashGrade } from "../../../domain/dashboardModel.ts";
import { GRADE_COLOR, GRADE_TEXT, NOT_TAKEN_GRADE_COLOR } from "../theme.ts";

/** 등급 조각 바탕색. 미응시는 공통 「무등급(미응시)」 색 */
export const gradeFill = (g: DashGrade): string => (g === "미응시" ? NOT_TAKEN_GRADE_COLOR : GRADE_COLOR[g]);
export const gradeInk = (g: DashGrade): string => (g === "미응시" ? "#374151" : GRADE_TEXT[g]);

const LEVEL_CLASS: Readonly<Record<SkillLevel, string>> = { 강점: "org-lv-strong", 보완: "org-lv-mid", "집중 보완": "org-lv-weak" };
/** 핵심스킬 3구간 클래스 (강점 초록 · 보완 주황 · 집중 보완 빨강) */
export const levelClass = (level: SkillLevel | null): string => (level ? LEVEL_CLASS[level] : "");

/** 기술보유율 셀 구간 클래스 (0 이상 1 미만 · 1 이상 2 미만 · 2 이상) */
export const bandClass = (band: 0 | 1 | 2 | null): string => (band === null ? "" : `org-band-${band}`);

/** 직전 대비 글자 색 */
export const deltaClass = (d: PrevDelta): string => (d.kind === "delta" ? (d.up ? "org-up" : "org-down") : d.kind === "new" ? "" : "dsh-muted");
