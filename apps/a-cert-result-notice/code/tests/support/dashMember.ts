// 결과 대시보드 ① · ② 시험용 가상 1인 1행 (이름 · 사번 · 이메일은 비워 둔다)
import type { Grade, MemberRow, RankTier } from "../../src/domain/dashboard/contract.ts";
import { DASH_SW_FIELDS, dashFieldOf } from "../../src/domain/dashboard/aggregate.ts";

export interface MemberOpt {
  std?: string;
  notice?: string;
  division?: string;
  team?: string;
  tier?: RankTier;
  leader?: boolean;
  attended?: boolean;
  score?: number | null;
  grade?: Grade | null;
  skillRates?: Record<string, number>;
  /** 27개 표준명을 원천이 아닌 값으로 셈(인사 기술분야 빈칸 응시자 → 응시 분야). noticeAssumed면 언제나 true */
  fieldAssumed?: boolean;
  /** 16개 분야를 원천이 아닌 값으로 셈 */
  noticeAssumed?: boolean;
  /** false = 27개 표준명이 정해지지 않는 미응시자(27개 층위에서 빠짐, stdField "") */
  inStdLevel?: boolean;
}

const LEVEL = { 무등급: 0, Basic: 1, Advanced: 2, Expert: 3 } as const;
let seq = 0;

/** 취득 · Target 달성은 계약 규칙(Basic 이상 · 직급 Target 이상)대로 채운다. 16개 분야는 SW(WEB) · SW(APP) → SW(SE), SW(BA) → SW(BA), 그 밖은 표준명 앞부분(Security(…) → Security) */
export function member(o: MemberOpt = {}): MemberRow {
  const attended = o.attended ?? true;
  const grade = attended ? (o.grade === undefined ? "Basic" : o.grade) : null;
  const tier = o.tier ?? "Specialist";
  const targetGrade = tier === "Professional" ? "Advanced" : "Basic";
  const std = o.std ?? "Cloud";
  const team = o.team ?? "가팀";
  return {
    key: `K:${++seq}`,
    year: 2026,
    empNo: "",
    name: "",
    email: "",
    dept: "",
    division: o.division ?? "가담당",
    team,
    org: team,
    rank: tier,
    rankTier: tier,
    isLeader: o.leader ?? false,
    noticeField: o.notice ?? (DASH_SW_FIELDS.includes(dashFieldOf(std)) ? dashFieldOf(std) : std.split("(")[0]),
    stdField: o.inStdLevel === false ? "" : std,
    inStdLevel: o.inStdLevel ?? true,
    fieldAssumed: o.fieldAssumed ?? o.noticeAssumed ?? false,
    noticeAssumed: o.noticeAssumed ?? false,
    orgAssumed: false,
    status: attended ? "응시" : "미응시",
    attended,
    notTakenKind: attended ? null : "미신청",
    finalScore: attended ? (o.score === undefined ? 70 : o.score) : null,
    grade,
    curScore: attended ? (o.score === undefined ? 70 : o.score) : null,
    curGrade: grade,
    prevScore: null,
    prevGrade: null,
    resultScore: attended ? (o.score === undefined ? 70 : o.score) : null,
    resultGrade: grade,
    resultBasis: attended ? "current" : null,
    acquired: grade !== null && LEVEL[grade] >= 1,
    targetGrade,
    targetMet: attended ? grade !== null && LEVEL[grade] >= LEVEL[targetGrade] : null,
    offField: null,
    bonus: 0,
    skillRates: attended ? o.skillRates : undefined,
    batchKey: null,
    examDate: null,
    judgment: null,
  };
}

export const absent = (o: MemberOpt = {}): MemberRow => member({ ...o, attended: false });

/** 「AI 질문」 개인정보 시험용: 분야 · 담당 · 팀 · 직급 · 등급이 섞인 n명. 이름 · 이메일 · 사번에 가상의 값을 넣어 밖으로 새지 않는지 본다 */
export function crowdWithIdentity(n: number): MemberRow[] {
  const std = ["Cloud", "Java", "SW(WEB)", "Data", "Security"];
  const division = ["가 담당", "나 담당", "다 담당"];
  const tiers: RankTier[] = ["Jr.Specialist", "Specialist", "Professional"];
  const grades: Grade[] = ["Expert", "Advanced", "Basic", "무등급"];
  return Array.from({ length: n }, (_, i) => {
    const attended = i % 4 !== 0;
    const d = division[i % 3];
    const row = member({
      std: std[i % 5], division: d, team: `${d} ${i % 2 ? "A" : "B"}팀`, tier: tiers[i % 3], leader: i % 17 === 0,
      attended, score: attended ? 40 + ((i * 7) % 60) : null, grade: attended ? grades[i % 4] : null,
    });
    return { ...row, name: `가상인물${i}`, email: `virtual.person${i}@corp.test`, empNo: `E${String(900000 + i)}` };
  });
}
