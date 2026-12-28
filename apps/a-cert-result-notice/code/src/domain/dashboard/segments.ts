// 결과 대시보드 ① 전사 요약 · ② 기술분야별 현황이 함께 쓰는 조각(도넛 조각 · 막대 칸) 계산
// 대상 · 응시 · 취득 · Target 집계와 기술분야 · 직급 · 조직 묶기는 공통 집계(aggregate.ts)를 그대로 쓴다.
// 조각마다 그 조각에 든 행(rows)을 함께 돌려준다. 누르면 이 행이 그대로 명단 팝업으로 가므로 화면 인원 = 명단 인원 (Ⅲ-1 A51 3)
import { FIELD_LEVEL_LABEL, type FieldLevel, type MemberRow } from "./contract.ts";
import { fieldAssumedAt, inLevel, rate } from "./aggregate.ts";

export const isAttended = (r: MemberRow): boolean => r.status === "응시";

/** 지금 보는 층위의 기술분야를 원천(인사 「기술분야」)이 아닌 값으로 센 행: 인사 기술분야가 빈 응시자를 응시 분야로 셌다.
 *  16개 분야 → noticeAssumed, 27개 표준명 → fieldAssumed (ⓐ fieldAssumedAt) */
export const assumedRowsAt = (rows: readonly MemberRow[], level: FieldLevel): MemberRow[] => rows.filter((r) => fieldAssumedAt(r, level));

/** 27개 표준명 층위에서 빠진 행(표준명이 정해지지 않는 미응시자, inStdLevel=false · Contoso 회신 I7). 16개 분야 층위면 없다.
 *  yearRows = 그해 필터 전 행, matches = 지금 필터(층위 제외 조건을 뺀 판정을 위해 inStdLevel을 true로 놓고 본다) */
export function levelDroppedRows(yearRows: readonly MemberRow[], level: FieldLevel, matches: (r: MemberRow) => boolean): MemberRow[] {
  return yearRows.filter((r) => !inLevel(r, level) && matches({ ...r, inStdLevel: true }));
}

/** ① 기술분야 현황 · ② 화면 주석. 알릴 인원이 없으면 undefined */
export function assumedNote(rows: readonly MemberRow[], level: FieldLevel, dropped = 0): string | undefined {
  const n = assumedRowsAt(rows, level).length;
  const parts = [
    n ? `인사 기술분야가 빈칸이라 응시 분야로 센 응시자 ${n.toLocaleString()}명이 포함돼 있습니다(명단에 * 표시).` : "",
    dropped ? `${FIELD_LEVEL_LABEL[level]}이 정해지지 않는 미응시 ${dropped.toLocaleString()}명은 이 층위에서 뺐습니다(16개 분야 층위에서는 셉니다).` : "",
  ].filter(Boolean);
  return parts.length ? parts.join(" ") : undefined;
}

/** 그래프 한 조각 · 막대 한 칸. share는 분모(보통 대상자)에 대한 비율(0~100) */
export interface Segment {
  key: string;
  label: string;
  rows: MemberRow[];
  count: number;
  share: number | null;
}

export const segment = (key: string, label: string, rows: MemberRow[], denominator: number): Segment => ({
  key,
  label,
  rows,
  count: rows.length,
  share: rate(rows.length, denominator),
});

/** 등급 5구분(대상자 전원). 무등급을 응시 · 미응시로 나눈다 (① 등급 구성 · ② 등급 분포) */
export type GradePart = "Expert" | "Advanced" | "Basic" | "noneAttended" | "absent";
export const GRADE_PART_LABEL: Readonly<Record<GradePart, string>> = {
  Expert: "Expert",
  Advanced: "Advanced",
  Basic: "Basic",
  noneAttended: "무등급(응시)",
  absent: "무등급(미응시)",
};

/** 응시했는데 등급이 비어 있으면(자료 오류) 무등급(응시)으로 둔다. 조각 합이 대상 · 응시 인원과 어긋나지 않게 한다 */
export function gradePartOf(r: MemberRow): GradePart {
  if (!isAttended(r)) return "absent";
  return r.grade === null || r.grade === "무등급" ? "noneAttended" : r.grade;
}

export function gradeParts(rows: readonly MemberRow[], order: readonly GradePart[], labels: Partial<Record<GradePart, string>> = {}): Segment[] {
  const by = new Map<GradePart, MemberRow[]>(order.map((k) => [k, []]));
  for (const r of rows) by.get(gradePartOf(r))?.push(r);
  return order.map((k) => segment(k, labels[k] ?? GRADE_PART_LABEL[k], by.get(k) ?? [], rows.length));
}

/** 표의 칸. 표시 글자(text)와 누르면 열 명단(rows)을 함께 둔다. 비율 칸의 명단은 분자 인원. rows가 비면 누르지 않는 칸 */
export interface TableCell {
  text: string;
  rows: MemberRow[];
}

/** 표 → CSV 한 벌(머리 + 행). 첫 칸(이름)만 그대로, 나머지는 쉼표 · %를 뗀 숫자 글자 */
export function cellsCsv(head: readonly string[], body: readonly (readonly TableCell[])[]): string[][] {
  return [[...head], ...body.map((cells) => cells.map((c, i) => (i === 0 ? c.text : c.text.replace(/[,%]/g, ""))))];
}
