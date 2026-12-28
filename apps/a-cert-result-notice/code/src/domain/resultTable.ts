// 결과 테이블 (01_요구사항 4절): 응시자 1명 = 1행. 인사기본사항(②)에서 온 열 + 계산 열
import type { CandidateRecord } from "../data/store";
import { rankAssumptions } from "./certRules.ts";
import { leaderOf } from "./fromCandidate.ts";
// 본진단 원점수 열 이름은 결과지 · 메일과 같은 「기술인증제 본 진단점수」다 (01_요구사항 4절의 「기술인증제 점수」, Contoso 11/10 회신으로 이름 변경 J82)
import { MAIN_SCORE_LABEL, bonusCertLabel } from "./reportModel.ts";

type Cell = string | number;
const PROFILE_HEADERS: [string, string][] = [
  ["회사", "회사"], ["인사영역명", "인사영역명"], ["하위영역명", "하위영역명"],
];
const PROFILE_AFTER_RANK: [string, string][] = [["포지션", "포지션"]];
const PROFILE_AFTER_TRACK: [string, string][] = [
  ["직군", "직군"], ["기술인증제 대상 여부", "기술인증제대상여부"], ["26년 신청 여부", "26년신청여부"],
];

/** 응시자들이 가진 핵심스킬 이름을 처음 나온 순서대로. 기술분야마다 스킬이 달라 해당 없는 칸은 비운다 */
export function skillTitles(candidates: CandidateRecord[]): string[] {
  return [...new Set(candidates.flatMap(c => c.skills.map(s => s.title)))];
}

export function buildResultTable(candidates: CandidateRecord[]): { headers: string[]; rows: Cell[][] } {
  const skills = skillTitles(candidates);
  // 응시자는 전자메일주소로 구분한다. 사번은 인사파일에 사번 열이 있어 값이 들어온 때만 첫 열로 둔다
  const withEmployeeNo = candidates.some(c => c.employeeNo);
  // 바이브코딩 점수는 인사파일의 20점 값을 환산 없이 그대로 쓰므로 원점수·환산 열을 따로 두지 않는다
  const headers = [
    ...(withEmployeeNo ? ["사번"] : []), "성명", ...PROFILE_HEADERS.map(([h]) => h), "부서", "직급", ...PROFILE_AFTER_RANK.map(([h]) => h),
    "기술분야", ...PROFILE_AFTER_TRACK.map(([h]) => h), "전자메일주소", "자격명", "취득일",
    "바이브코딩 진단 응시 여부", "바이브코딩 점수",
    MAIN_SCORE_LABEL, "본진단 환산 점수", "가점 자격증 점수", "총점", "최종 등급", "유효 등급",
    ...skills.map(title => `핵심스킬 ${title} 정답률(%)`),
    "리더 여부", "가정",
  ];
  const profile = (c: CandidateRecord, pairs: [string, string][]) => pairs.map(([, key]) => c.profile?.[key] ?? "");
  const rows = candidates.map(c => [
    ...(withEmployeeNo ? [c.employeeNo ?? ""] : []), c.name, ...profile(c, PROFILE_HEADERS), c.dept, c.rank, ...profile(c, PROFILE_AFTER_RANK),
    c.track, ...profile(c, PROFILE_AFTER_TRACK), c.email,
    c.certificates.map(x => bonusCertLabel(x.name)).join("; "), c.certificates.map(x => x.acquiredDate ?? "").join("; "),
    c.vibeStatus, c.vibeConverted ?? "",
    c.mainExamRaw, c.mainExamWeighted, c.certBonus, c.finalScore, c.finalGrade, c.effectiveGrade,
    ...skills.map(title => c.skills.find(s => s.title === title)?.rate ?? ""),
    c.profile?.["리더여부"] ?? "", rankAssumptions(c.rank, leaderOf(c)).join("; "),
  ]);
  return { headers, rows };
}
