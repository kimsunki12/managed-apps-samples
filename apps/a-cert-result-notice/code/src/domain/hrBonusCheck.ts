// 인사 파일의 자격증 가점 두 열 점검(J98, Contoso 고객 담당자 11-18). 업로드 화면이 올리기 전에 쓴다.
// 열 찾기(findHeader)와 행 판정(bonusOf · BONUS_WARNING)은 변환기와 같은 것을 쓴다. 변환기는 사람(이메일) 단위로 세어 경고하고, 여기는 Excel 행 단위로 알린다
import { BONUS_COLUMNS, HR_COLUMNS } from "../engine/convert/crConstants.ts";
import { BONUS_WARNING, bonusOf, type Person } from "../engine/convert/crPeople.ts";
import { findHeader } from "../engine/convert/crSources.ts";
import { headerRowIndex } from "./headerMatch.ts";

export interface BonusRowIssue {
  /** Excel 행 번호 */
  row: number;
  name: string;
  kind: "E" | "F" | "G";
  /** G일 때 「자격증 가점 여부」 칸의 값 */
  value: string;
}
export interface HrBonusCheck {
  /** 찾지 못한 가점 열 이름 */
  missing: string[];
  issues: BonusRowIssue[];
}

/** 한 종류에서 이름을 보여 줄 행 수. 넘으면 「외 n행」 */
export const BONUS_ISSUE_SHOWN = 10;

export const BONUS_ISSUE_DETAIL: Record<BonusRowIssue["kind"], string> = {
  E: "가점 여부 O인데 가점 반영 자격증이 빈칸 → +5점, 결과지에는 「가점 자격증 보유」",
  F: "가점 반영 자격증만 있고 가점 여부가 O가 아님 → 가점 0점, 결과지에는 「해당 없음」",
  G: "가점 여부가 O · 빈칸 · X 외의 값 → 가점 0점",
};

/** rows: 첫 시트의 행(Excel 행 번호 · 칸 글자). 열 이름 행은 변환기 · 현황판과 같이 위쪽에서 찾는다 */
export function checkHrBonusRows(rows: ReadonlyArray<{ row: number; cells: readonly string[] }>): HrBonusCheck {
  const headerAt = headerRowIndex(rows.map(row => row.cells));
  const header = rows[headerAt]?.cells ?? [];
  const named = header.filter(name => name);
  const columnOf = (key: string) => {
    const found = findHeader(named, HR_COLUMNS[key]);
    return found === null ? -1 : header.indexOf(found);
  };
  const markAt = columnOf("자격증 가점 여부");
  const namesAt = columnOf("가점 반영 자격증");
  const missing = BONUS_COLUMNS.filter(key => columnOf(key) < 0);
  if (missing.length) return { missing, issues: [] };
  const nameAt = columnOf("성명");
  const issues: BonusRowIssue[] = [];
  for (const { row, cells } of rows.slice(headerAt + 1)) {
    const person = { "자격증 가점 여부": cells[markAt] ?? "", "가점 반영 자격증": cells[namesAt] ?? "" } as unknown as Person;
    const { mismatch, odd } = bonusOf([person]);
    if (mismatch) issues.push({ row, name: nameAt >= 0 ? cells[nameAt] ?? "" : "", kind: mismatch, value: odd });
  }
  return { missing, issues };
}

/** 가점 열이 없어 올리지 않는 이유 */
export function bonusMissingReason(missing: readonly string[]): string {
  return `인사 파일에서 자격증 가점 열을 찾지 못해 올리지 않습니다: ${missing.map(name => `「${name}」`).join(", ")}. ` +
    "자격증 가점은 「자격증 가점 여부」(O면 +5점)와 「가점 반영 자격증」(결과지에 보일 자격증 이름, 여러 개면 ;로 구분) 두 열로만 정하므로 두 열이 모두 있어야 합니다" +
    "(열 위치는 상관없고 열 이름이 같아야 합니다). 열 이름을 고쳐 저장한 뒤 다시 올려 주세요.";
}

/** 두 열이 맞지 않는 행을 종류마다 한 줄로. 올리기는 막지 않는다 */
export function bonusIssueNotes(issues: readonly BonusRowIssue[]): string[] {
  return (["E", "F", "G"] as const).flatMap(kind => {
    const list = issues.filter(issue => issue.kind === kind);
    if (!list.length) return [];
    const shown = list.slice(0, BONUS_ISSUE_SHOWN).map(issue =>
      `${issue.row}행${issue.name ? ` ${issue.name}` : ""}${kind === "G" ? `(값: ${issue.value})` : ""}`);
    const more = list.length > BONUS_ISSUE_SHOWN ? ` 외 ${list.length - BONUS_ISSUE_SHOWN}행` : "";
    return [`${BONUS_WARNING[kind]} ${list.length}행(${BONUS_ISSUE_DETAIL[kind]}): ${shown.join(", ")}${more}. 올리기는 합니다. 인사 파일을 확인해 주세요.`];
  });
}
