// 카드 [데이터 다운로드] 구분 만들기 (v2 Ⅲ-1 A60)
// · 표 카드: 화면의 표 그대로 → ⓐ CardDownload {table}
// · 그래프 카드: 구분(막대 · 조각 이름) + 카드 명단 열 → ⓐ CardDownload {groups, year}(csv.ts cardMembersCsv · cardMemberColumns).
//   구분마다 화면에서 그 막대 · 조각을 누를 때 열리는 명단과 같은 행을 같은 순서로 넣는다 → 다운로드 인원 = 화면 인원
import type { CardMemberGroup } from "./csv.ts";
import type { Segment } from "./segments.ts";

export type RowGroup = CardMemberGroup;

/** 조각(Segment) → 구분. prefix가 있으면 「prefix · 조각 이름」 */
export const segmentGroups = (segments: readonly Segment[], prefix?: string): RowGroup[] =>
  segments.map((s) => ({ label: prefix ? `${prefix} · ${s.label}` : s.label, rows: s.rows }));

/** 다운로드에 넣은 인원(구분 겹침 포함) */
export const groupedCount = (groups: readonly RowGroup[]): number => groups.reduce((n, g) => n + g.rows.length, 0);