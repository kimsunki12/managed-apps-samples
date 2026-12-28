// 담당 · 팀 매핑 (ⓐ 소유). 조직 기준(요청서 4_미결사항 7번)이 아직 없어 임시 기준을 이 파일 한 곳에 둔다 — 기준이 정해지면 여기만 고친다.
// 임시 기준 (2026-11 인사기본사항 기준으로 확인)
//   - 팀 = 인사 「부서」(58종). 부서 → 하위영역명이 한 가지로 정해진다(부서 하나가 두 하위영역명에 걸치는 경우 없음).
//   - 담당 = 인사 「하위영역명」(○○담당 · ○○사업단 · 대표이사직속 등 14종). 「상위부서」(15종)는 한 부서가 여러 상위부서에 걸치고(예: 한 팀이 3곳) 빈칸이 있어 쓰지 않았다.
//   - 미응시자 profile에 하위영역명이 있으면 그 값, 없으면(예전 처리 결과) 같은 부서 사람의 하위영역명을 쓴다(learnDivisions).
//     그래도 모르면 DIVISION_OF_TEAM 표 → 그래도 없으면 「소속 미지정」. 부서가 비었거나 #N/A면 팀은 「소속 미지정」(Contoso 회신: 소속 #N/A), 담당도 모르면 「소속 미지정」.
import type { MemberRow } from "./contract.ts";

/** 부서(팀) → 담당을 직접 정하는 표. 비어 있으면 자료에서 배운 값을 쓴다. Contoso가 기준을 주면 여기에 넣는다 */
export const DIVISION_OF_TEAM: Readonly<Record<string, string>> = {};
/** 담당 이름을 바꿔 부르는 표(원천 이름 → 화면 이름). 예: 하위영역명 대신 ○○담당 이름을 쓰기로 하면 여기에 넣는다 */
export const DIVISION_RENAME: Readonly<Record<string, string>> = {};

/** 소속을 모를 때의 담당 · 팀 이름(Contoso 회신: 소속 #N/A → 「소속 미지정」) */
export const UNASSIGNED_ORG = "소속 미지정";
/** 예전 이름(형제 화면이 쓴다). 값은 둘 다 UNASSIGNED_ORG */
export const UNMAPPED_DIVISION = UNASSIGNED_ORG;
export const UNMAPPED_TEAM = UNASSIGNED_ORG;

const BLANK = /^(|-|#N\/A|#REF!|#VALUE!|N\/A|null|undefined)$/i;
const clean = (value: string | null | undefined): string => {
  const text = (value ?? "").trim();
  return BLANK.test(text) ? "" : text;
};

export interface OrgInput {
  /** 인사 「부서」 */
  dept: string;
  /** 인사 「하위영역명」. 처리 결과의 profile에 있다(예전 미응시 자료에는 없다) */
  subArea?: string | null;
}

export interface OrgUnit {
  division: string;
  team: string;
  /** 원천 하위영역명이 아니라 배운 값 · 표 · 「소속 미지정」으로 정했다 */
  assumed: boolean;
}

/** 하위영역명을 아는 사람들에서 부서 → 담당을 배운다. 한 부서에 값이 여럿이면 가장 많은 값(같으면 가나다순 앞) */
export function learnDivisions(inputs: Iterable<OrgInput>): Map<string, string> {
  const counts = new Map<string, Map<string, number>>();
  for (const input of inputs) {
    const team = clean(input.dept), division = clean(input.subArea);
    if (!team || !division) continue;
    const byDivision = counts.get(team) ?? new Map<string, number>();
    byDivision.set(division, (byDivision.get(division) ?? 0) + 1);
    counts.set(team, byDivision);
  }
  const learned = new Map<string, string>();
  for (const [team, byDivision] of counts) {
    const best = [...byDivision].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "ko"))[0];
    learned.set(team, best[0]);
  }
  return learned;
}

/** 한 사람의 담당 · 팀. learned는 learnDivisions 결과 */
export function orgOf(input: OrgInput, learned: ReadonlyMap<string, string> = new Map()): OrgUnit {
  const team = clean(input.dept);
  const own = clean(input.subArea);
  const raw = DIVISION_OF_TEAM[team] ?? (own || (team ? learned.get(team) ?? "" : ""));
  const division = raw ? DIVISION_RENAME[raw] ?? raw : UNMAPPED_DIVISION;
  return { division, team: team || UNMAPPED_TEAM, assumed: !own || DIVISION_OF_TEAM[team] !== undefined || !team };
}

/** 담당 → 팀 목록 (필터의 팀 선택지 · ④ 담당 대시보드의 팀 비교용) */
export function teamsByDivision(rows: readonly Pick<MemberRow, "division" | "team">[]): Map<string, string[]> {
  const map = new Map<string, Set<string>>();
  for (const r of rows) {
    const set = map.get(r.division) ?? new Set<string>();
    set.add(r.team);
    map.set(r.division, set);
  }
  return new Map([...map].map(([division, teams]) => [division, [...teams].sort((a, b) => a.localeCompare(b, "ko"))]));
}
