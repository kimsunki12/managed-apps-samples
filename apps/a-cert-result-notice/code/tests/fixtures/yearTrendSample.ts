// ⑥ 연도별 추이 시험 · 미리보기용 가상 데이터. 실제 인물 · 조직 · 점수가 아니다(이름 · 사번 · 이메일 모두 지어낸 값)
// 같은 가상 사번이 해마다 이어지고(입사 · 퇴사로 일부 바뀜), 응시율과 점수가 해마다 조금씩 오른다
import { gradeOf } from "../../src/domain/certRules.ts";
import type { Grade, MemberRow, RankTier, YearRows } from "../../src/domain/dashboard/contract.ts";
import { STD_FIELDS } from "../../src/domain/fields.ts";
import { dashFieldOf } from "../../src/domain/dashboard/aggregate.ts";

const ACQUIRED: readonly Grade[] = ["Basic", "Advanced", "Expert"];
const ORDER: readonly Grade[] = ["무등급", "Basic", "Advanced", "Expert"];

/** 가상 MemberRow 한 줄(분야는 대시보드 16개 분야 · 27개 표준명). 넘긴 값으로 덮어쓰고, 등급 · 응시 여부에 딸린 값(acquired · targetMet …)은 맞춰 채운다 */
export function fakeMember(o: Partial<MemberRow> = {}): MemberRow {
  const status = o.status ?? (o.attended === false ? "미응시" : "응시");
  const taken = status === "응시";
  const grade = taken ? (o.grade === undefined ? "Basic" : o.grade) : null;
  const rankTier: RankTier = o.rankTier ?? "Specialist";
  const targetGrade = o.targetGrade ?? (rankTier === "Professional" ? "Advanced" : "Basic");
  const empNo = o.empNo ?? "";
  const email = o.email ?? "";
  const team = o.team ?? "가1팀";
  const std = STD_FIELDS.find((f) => f.std === o.stdField) ?? STD_FIELDS[0];
  return {
    key: empNo ? `E:${empNo}` : `M:${email.toLowerCase()}`,
    year: 2026,
    empNo,
    name: "가상 인물",
    email,
    dept: team,
    division: "가 담당",
    team,
    org: team,
    rank: rankTier,
    rankTier,
    isLeader: false,
    noticeField: dashFieldOf(std.std),
    stdField: std.std,
    fieldAssumed: false,
    noticeAssumed: false,
    orgAssumed: false,
    notTakenKind: taken ? null : "미신청",
    finalScore: taken ? 70 : null,
    targetGrade,
    bonus: 0,
    batchKey: taken ? "2026-1-가상" : null,
    examDate: taken ? "2026.10.17" : null,
    judgment: null,
    inStdLevel: true,
    offField: null,
    prevScore: null,
    prevGrade: null,
    ...o,
    status,
    attended: taken,
    grade,
    curScore: o.curScore !== undefined ? o.curScore : taken ? (o.finalScore ?? 70) : null,
    curGrade: o.curGrade !== undefined ? o.curGrade : grade,
    resultScore: o.resultScore !== undefined ? o.resultScore : taken ? (o.finalScore ?? 70) : null,
    resultGrade: o.resultGrade !== undefined ? o.resultGrade : grade,
    resultBasis: o.resultBasis !== undefined ? o.resultBasis : taken ? "current" : null,
    acquired: grade !== null && ACQUIRED.includes(grade),
    targetMet: grade === null ? null : ORDER.indexOf(grade) >= ORDER.indexOf(targetGrade),
  };
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DIVISIONS = ["가 담당", "나 담당", "다 담당", "라 담당", "마 담당"];
const TIERS: readonly RankTier[] = ["Jr.Specialist", "Specialist", "Specialist", "Professional"];

/** years 순서대로(그대로 돌려준다). 같은 seed면 같은 결과 */
export function sampleYears(years: readonly number[] = [2026, 2025], count = 600, seed = 2026): YearRows[] {
  const asc = [...years].sort((a, b) => a - b);
  const rnd = mulberry32(seed);
  const people = Array.from({ length: Math.round(count * 1.2) }, (_, i) => {
    const di = Math.floor(rnd() * (DIVISIONS.length + 0.3));
    const division = DIVISIONS[di] ?? "담당 미지정";
    const team = di < DIVISIONS.length ? `${division.slice(0, 1)}${1 + Math.floor(rnd() * 3)}팀` : "팀 미지정";
    return {
      empNo: `S${String(i + 1).padStart(4, "0")}`,
      email: `p${String(i + 1).padStart(4, "0")}@example.test`,
      field: STD_FIELDS[Math.floor(rnd() * STD_FIELDS.length)],
      division,
      team,
      tier: TIERS[Math.floor(rnd() * TIERS.length)],
      level: 45 + rnd() * 42,
      joins: Math.floor(rnd() * 4) - 1,
      leaves: rnd() < 0.12 ? Math.floor(rnd() * asc.length) : 99,
    };
  });
  const byYear = new Map<number, YearRows>();
  asc.forEach((year, yi) => {
    const rows: MemberRow[] = [];
    for (const p of people) {
      if (yi < p.joins || yi > p.leaves) continue;
      const attended = rnd() < 0.5 + yi * 0.06;
      const score = Math.max(0, Math.min(100, Math.round((p.level + yi * 4 + (rnd() - 0.5) * 22) * 10) / 10));
      rows.push(fakeMember({
        year, empNo: p.empNo, email: p.email, division: p.division, team: p.team, org: p.team, dept: p.team,
        stdField: p.field.std, noticeField: dashFieldOf(p.field.std), rankTier: p.tier, rank: p.tier, isLeader: p.tier === "Professional" && rnd() < 0.2,
        status: attended ? "응시" : "미응시",
        grade: attended ? gradeOf(score) : null,
        finalScore: attended ? score : null,
        batchKey: attended ? `${year}-1-${p.field.notice}` : null,
        examDate: attended ? `${year}.10.17` : null,
      }));
    }
    byYear.set(year, { year, rows });
  });
  return years.map((y) => byYear.get(y)!);
}
