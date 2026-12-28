import type { ReportStatus, TeamReport } from "@/lib/mock";

export const DEADLINE = "12-05 17:00";
export const STATUS_ORDER: ReportStatus[] = ["정상", "주의", "위험", "미제출"];
const RANK: Record<ReportStatus, number> = { 정상: 0, 미제출: 1, 주의: 2, 위험: 3 };

/** 본부 집계 상태 — 제출된 팀 중 가장 나쁜 상태 */
export function worstOf(list: TeamReport[]): ReportStatus {
  const submitted = list.filter((r) => r.status !== "미제출");
  if (submitted.length === 0) return "미제출";
  return submitted.reduce<ReportStatus>((w, r) => (RANK[r.status] > RANK[w] ? r.status : w), "정상");
}

/** 제출 시각이 마감 이후인지 (마감일 당일 MM-DD HH:mm 비교) */
export const isLate = (submitted: string | null) => !!submitted && submitted.slice(0, 5) === DEADLINE.slice(0, 5) && submitted > DEADLINE;

export function nowLabel() {
  const d = new Date();
  const z = (n: number) => String(n).padStart(2, "0");
  return `${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}`;
}
