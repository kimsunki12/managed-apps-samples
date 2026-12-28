// 회차 전체 응시자 결과 엑셀(한 시트). ② 처리 현황의 「엑셀 다운로드」가 쓴다.
//   - 처리가 끝난 분야의 응시자를 한 줄씩. 점수는 화면 · 결과지와 같은 값(scoreViewOf + scoreShown)이다.
//   - 처리 중 · 실패 · 읽지 못한 분야는 사람 줄 없이 「결과 없음 · 사유」 한 줄만 둔다.
//   - 스킬은 분야마다 이름 · 개수가 달라 「스킬1 이름 / 스킬1 정답률(%)」 … 짝으로 붙인다(가장 많은 분야의 개수만큼).
import type { CandidateRecord } from "../data/store";
import { scoreViewOf } from "./fromCandidate.ts";
import { scoreShown } from "./scoreDisplay.ts";

export type WorkbookCell = string | number;

export interface WorkbookField {
  /** 분야 이름(예: SW(WEB)) */
  label: string;
  /** 처리가 끝나 읽은 응시자. excluded면 쓰지 않는다 */
  people?: readonly CandidateRecord[];
  /** 사람 id → 진단 버전. auto-로 시작하면 자동 통과 (statusBoard.ts snapTally와 같은 규칙) */
  diagnosticVersions?: Readonly<Record<string, string>>;
  /** 결과를 담지 않은 이유(예: 「처리 중」 · 「처리 실패」 · 「읽지 못함」) */
  excluded?: string;
}

export const ROUND_WORKBOOK_HEADERS = [
  "분야", "이름", "사번", "소속", "본진단 원점수", "환산점수", "바이브 점수", "자격증 가점", "최종점수", "등급", "Target 달성 여부", "검수 상태",
] as const;

/** 검수 숫자(reviewTally.ts)와 같은 세 갈래 */
export function reviewStateOf(c: CandidateRecord, versions?: Readonly<Record<string, string>>): "자동 통과" | "검수 확정" | "검수 대기" {
  if (versions?.[c.id]?.startsWith("auto-")) return "자동 통과";
  return c.aiStatus === "검수완료" ? "검수 확정" : "검수 대기";
}

const shown = (value: number): WorkbookCell => (Number.isFinite(value) ? scoreShown(value) : "");
const targetText = (c: CandidateRecord): string => (c.targetAchieved === undefined ? "" : c.targetAchieved ? "달성" : "미달성");

export function roundWorkbookTable(fields: readonly WorkbookField[]): { headers: string[]; rows: WorkbookCell[][] } {
  const skillCount = Math.max(0, ...fields.filter(f => !f.excluded).flatMap(f => (f.people ?? []).map(c => c.skills.length)));
  const headers: string[] = [...ROUND_WORKBOOK_HEADERS];
  for (let k = 1; k <= skillCount; k++) headers.push(`스킬${k} 이름`, `스킬${k} 정답률(%)`);
  const blank = (): WorkbookCell[] => headers.map(() => "");
  const rows: WorkbookCell[][] = [];
  for (const field of fields) {
    const people = field.excluded ? [] : [...(field.people ?? [])].sort((a, b) => a.name.localeCompare(b.name, "ko") || a.id.localeCompare(b.id));
    if (!people.length) {
      const row = blank();
      row[0] = field.label;
      row[1] = `결과 없음 · ${field.excluded ?? "응시자 없음"}`;
      rows.push(row);
      continue;
    }
    for (const c of people) {
      const { score } = scoreViewOf(c);
      const row: WorkbookCell[] = [
        field.label, c.name, c.employeeNo ?? "", c.dept,
        Number.isFinite(c.mainExamRaw) ? c.mainExamRaw : "", shown(score.mainWeighted), score.isVibe ? shown(score.vibe) : "",
        shown(score.certBonus), shown(score.finalScore), score.grade, targetText(c), reviewStateOf(c, field.diagnosticVersions),
      ];
      for (let k = 0; k < skillCount; k++) {
        const skill = c.skills[k];
        row.push(skill?.title ?? "", skill && Number.isFinite(skill.rate) ? skill.rate : "");
      }
      rows.push(row);
    }
  }
  return { headers, rows };
}
