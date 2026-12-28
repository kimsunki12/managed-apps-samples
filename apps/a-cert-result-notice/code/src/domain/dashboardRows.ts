// 대시보드 입력 행 만들기
// 1) 현재 회차 결과: 받은 앱의 CandidateRecord(응시자, attended: true)에 처리가 normalized.json의 notTaken으로 넘긴 미응시자(attended: false)를 더한다.
//    notTaken이 없으면 응시자만 있으므로 응시율은 모두 100%가 된다(하위 호환). 미응시자는 점수 · 등급 · 스킬이 없다
// 2) 예시 데이터: 대상자 명단(미응시 포함)을 받기 전에 차트 모양을 보려고 만든 가상 600명. 실제 인물·조직이 아니다
import type { BatchRound, CandidateRecord } from "../data/store";
import { gradeOf } from "./certRules.ts";
import { STD_FIELD_ORDER } from "./fields.ts";
import { CORE_SKILLS } from "./coreSkills.ts";
import type { DashRow, DashboardSource } from "./dashboardModel.ts";
import { reportInputFromCandidate, scoreOfCandidate, stdFieldOf } from "./fromCandidate.ts";
import { countableNotTaken, type NotTakenPerson } from "./notTaken.ts";
import { scoreShown } from "./scoreDisplay.ts";

/** 점수·등급은 목록 · 결과지와 같은 값(scoreOfCandidate)이다. 점수는 화면에 보이는 글자와 같은 소수 첫째 자리 값이라 구간(90점 이상 등) 계산이 화면과 어긋나지 않는다.
 *  미응시자(notTaken)는 응시자와 이메일이 겹치면 버리고 같은 이메일은 한 명으로 센다. 분야는 응시자와 같은 이름 정리(SW개발 → SW(WEB) 등)를 거치며, 비어 있으면 빈 채로 둔다 */
export function rowsFromCandidates(cands: CandidateRecord[], batch: BatchRound, notTaken: NotTakenPerson[] = [], batchOf?: (c: CandidateRecord) => BatchRound): DashRow[] {
  const taken = cands.map((c) => {
    const input = reportInputFromCandidate(c, batchOf?.(c) ?? batch);
    const r = scoreOfCandidate(c);
    return {
      stdField: input.stdField, org: c.dept, rank: c.rank, isLeader: input.isLeader ?? false,
      attended: true, finalScore: scoreShown(r.finalScore), grade: r.grade,
      skillRates: Object.fromEntries(input.skills.filter((s) => s.max > 0).map((s) => [s.name, (s.earned / s.max) * 100])),
    };
  });
  const missing = countableNotTaken(notTaken, cands).people.map((p): DashRow => ({
    stdField: stdFieldOf(p.track), org: p.dept, rank: p.rank, isLeader: p.leader,
    attended: false, finalScore: null, grade: null,
  }));
  return [...taken, ...missing];
}

/** 현재 회차 결과를 대시보드 데이터 한 벌로 만든다. 미응시자 정보가 있을 때와 없을 때를 구분해 사실대로 안내한다.
 *  issues(notTaken에서 읽지 못한 항목)는 그대로 경고로 올려 응시율이 높게 나온 이유를 숨기지 않는다.
 *  batchOf는 한 연도 · 차수의 분야 회차를 합친 목록일 때 사람마다 자기 분야 회차를 알려 준다(없으면 모두 batch) */
export function currentRunSource(cands: CandidateRecord[], batch: BatchRound, notTaken: NotTakenPerson[] = [], issues: string[] = [], batchOf?: (c: CandidateRecord) => BatchRound): DashboardSource {
  const { people, overlapped } = countableNotTaken(notTaken, cands);
  const rows = rowsFromCandidates(cands, batch, notTaken, batchOf);
  if (!people.length) {
    return {
      id: "run", label: `현재 회차 결과 (${cands.length}명)`, rows, warnings: issues,
      note: overlapped
        ? `미응시자로 넘어온 ${overlapped}명이 모두 응시자와 이메일이 겹쳐 대상에서 뺐으므로 응시자만 대상으로 응시율이 모두 100%로 나옵니다.`
        : "현재 결과에는 미응시자 정보(notTaken)가 없어 응시자만 대상으로 응시율이 모두 100%로 나옵니다. 신청하지 않았거나 신청했지만 결과가 없는 사람이 있다면 " +
          "변환기가 신청 X 명단(NotApplied 시트)을 만들어 올렸는지 확인하세요.",
    };
  }
  const notApplied = people.filter((p) => p.reason === "NOT_APPLIED").length;
  const undecided = people.filter((p) => !stdFieldOf(p.track).trim()).length;
  return {
    id: "run", label: `현재 회차 결과 (응시 ${cands.length}명 + 미응시 ${people.length}명)`, rows, warnings: issues,
    note: `응시 ${cands.length}명 + 미응시 ${people.length}명(신청 X ${notApplied}명 · 신청했지만 결과 없음 ${people.length - notApplied}명) = 대상 ${cands.length + people.length}명. 응시율 = 응시 ÷ 대상.` +
      (undecided ? ` 기술분야를 알 수 없는 미응시 ${undecided}명은 기술분야 집계에서 「분야 미정」 한 줄로 묶고, 조직 · 직급 · 리더 집계에는 그대로 넣었습니다.` : "") +
      (overlapped ? ` 응시자와 이메일이 겹쳐 미응시에서 뺀 사람이 ${overlapped}명 있습니다.` : ""),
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

const SAMPLE_ORGS = ["가 담당", "나 담당", "다 담당", "라 담당", "마 담당", "바 담당", "사 담당", "아 담당"];
const SAMPLE_RANKS = ["Jr.Specialist", "Specialist", "Specialist", "Professional"];

/** 같은 seed면 같은 결과. 분야마다 응시율·점수 수준이 다르게 나오도록 분야별 편차를 둔다 */
export function sampleRows(count = 600, seed = 2026): DashRow[] {
  const rnd = mulberry32(seed);
  const fieldBias = STD_FIELD_ORDER.map(() => ({ attend: 0.45 + rnd() * 0.55, level: 45 + rnd() * 30 }));
  const rows: DashRow[] = [];
  for (let i = 0; i < count; i++) {
    const f = Math.floor(rnd() * STD_FIELD_ORDER.length);
    const attended = rnd() < fieldBias[f].attend;
    const score = attended
      ? Math.max(0, Math.min(100, Math.round((fieldBias[f].level + (rnd() + rnd() + rnd() - 1.5) * 30) * 10) / 10))
      : null;
    rows.push({
      stdField: STD_FIELD_ORDER[f],
      org: SAMPLE_ORGS[Math.floor(rnd() * SAMPLE_ORGS.length)],
      rank: SAMPLE_RANKS[Math.floor(rnd() * SAMPLE_RANKS.length)],
      isLeader: rnd() < 0.06,
      attended,
      finalScore: score,
      grade: score === null ? null : gradeOf(score),
      skillRates: score === null ? undefined : Object.fromEntries((CORE_SKILLS[STD_FIELD_ORDER[f]] ?? []).map((name, k) => [
        name, Math.max(0, Math.min(100, Math.round(score + ((k * 37) % 30) - 15 + (rnd() - 0.5) * 30))),
      ])),
    });
  }
  return rows;
}
