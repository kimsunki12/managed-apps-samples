// 결과 배열의 순서에 앱이 기대는 곳. B′는 조각을 personKey 오름차순으로 올리고, 단일 파일(전체 계산)은 변환 순서다.
// 결론: 점수 · 등급 · 집계 값은 순서와 무관하고, 순서를 따르는 것은 줄 순서(결과 테이블 · 일괄 PDF · 미응시자 중복 처리)뿐이다.
//   1) 대시보드 집계 · 기술보유율 · 분포 · 스킬 성숙도: 응시자 · 미응시자 순서를 섞어도 같은 값
//      (스킬 평균은 부동소수점 끝자리가 달라질 수 있지만 화면 값 rateTenth는 같다)
//   2) 결과 테이블 · 일괄 PDF 대상: 같은 사람은 같은 값이고, 줄 순서(와 스킬 열 순서)는 입력 순서를 그대로 따른다
//   3) 미응시자 목록: 같은 이메일이 두 번 나오면 먼저 나온 항목이 남는다 (중복이 없으면 순서와 무관)
// 읽는 쪽(색인 조립)과 parseFileResults의 순서 규칙은 tests/resultIndex.test.ts에 있다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { planBulkPdf } from "../src/data/bulkPdf.ts";
import type { BatchRound, CandidateRecord } from "../src/data/store.ts";
import {
  byField, byOrg, byRankGroup, holdingMatrix, holdingRate, rateTenth, scoreHistogram, skillMaturity, statOf, type DashRow,
} from "../src/domain/dashboardModel.ts";
import { rowsFromCandidates } from "../src/domain/dashboardRows.ts";
import { stdFieldOf } from "../src/domain/fromCandidate.ts";
import { countableNotTaken, parseNotTaken, type NotTakenPerson } from "../src/domain/notTaken.ts";
import { buildResultTable, skillTitles } from "../src/domain/resultTable.ts";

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
// 같은 seed는 같은 순서(시험이 매번 같은 결과를 내도록)
function shuffled<T>(list: readonly T[], seed: number): T[] {
  const out = [...list];
  const next = mulberry32(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const batch = { year: 2026, round: 1, examDate: "2026.10.17" } as BatchRound;
const SEEDS = [1, 2, 3, 4, 5];
const TRACKS = ["SW개발", "AA (애플리케이션 아키텍트)", "PM (프로젝트 매니저)", "Cloud", "Data"];
const VIBE_TRACKS = new Set(["SW개발", "AA (애플리케이션 아키텍트)"]);
const ORGS = ["가 담당", "나 담당", "다 담당", "라 담당"];
const RANKS = ["Jr.Specialist", "Specialist", "Professional", "Specialist"];
// 정답률이 끝없는 소수(예: 7점 만점의 3점 = 42.857…)가 되도록 만점을 섞는다
const MAXES = [20, 35, 45, 7, 13];

// 분야마다 특화 스킬이 하나씩 있어서, 사람 순서가 바뀌면 스킬 이름이 처음 나오는 순서도 바뀐다
function takers(count: number): CandidateRecord[] {
  const next = mulberry32(2029);
  return Array.from({ length: count }, (_, i) => {
    const track = TRACKS[Math.floor(next() * TRACKS.length)];
    const skills = ["스킬1", "스킬2", `${track.split(" (")[0]} 특화`].map((title, k) => {
      const max = MAXES[(i + k) % MAXES.length];
      const earned = Math.floor(next() * (max + 1));
      return { code: `S${k}`, title, earned, max, rate: (earned / max) * 100 };
    });
    return {
      id: `P${i.toString(16).padStart(16, "0")}`, name: `응시자${i}`, email: `t${i}@example.test`, dept: ORGS[i % ORGS.length],
      rank: RANKS[Math.floor(next() * RANKS.length)], track, mainExamRaw: Math.round(300 + next() * 700) / 10,
      vibeConverted: VIBE_TRACKS.has(track) ? Math.floor(next() * 21) : null,
      certificates: next() < 0.2 ? [{ name: "자격증", recognized: true, bonusPoints: 3 }] : [],
      yearlyTrend: [], aiSummaryComment: "", strengthBullets: [], weaknessBullets: [], aiStatus: i % 3 ? "검수완료" : "초안", skills,
      profile: { 리더여부: next() < 0.2 ? "Y" : "N" }, vibeStatus: "", mainExamWeighted: i, certBonus: 0, finalScore: i,
      finalGrade: "Basic", effectiveGrade: "Basic",
    } as unknown as CandidateRecord;
  });
}

function notTakenOf(count: number): NotTakenPerson[] {
  return Array.from({ length: count }, (_, i) => ({
    email: `n${i}@example.test`, name: `미응시${i}`, dept: ORGS[i % ORGS.length], rank: RANKS[i % RANKS.length],
    track: TRACKS[i % TRACKS.length], leader: i % 7 === 0, reason: i % 2 ? "NO_RESULT" : "NOT_APPLIED",
  }));
}

/** 화면이 쓰는 집계 전부 (스킬 성숙도는 평균이라 따로 비교한다) */
const summaryOf = (rows: DashRow[]) => ({
  std: byField(rows, "std"), notice: byField(rows, "notice"), org: byOrg(rows), rank: byRankGroup(rows), total: statOf("전체", rows),
  holding: (["all", "attended"] as const).map(base => holdingRate(rows, base)),
  matrix: (["std", "notice"] as const).flatMap(level => (["all", "attended"] as const).map(base => holdingMatrix(rows, level, base))),
  hist: (["ten", "grade"] as const).map(bins => scoreHistogram(rows, bins)),
});
const maturityOf = (rows: DashRow[]) => {
  const out: Record<string, { name: string; rate: number; n: number }[]> = {};
  for (const level of ["std", "notice"] as const) {
    for (const field of byField(rows, level).map(stat => stat.key)) {
      out[`${level}:${field}`] = skillMaturity(rows, field, level).sort((a, b) => a.name.localeCompare(b.name));
    }
  }
  return out;
};
type Maturity = ReturnType<typeof maturityOf>;
// 스킬 평균은 더하는 순서에 따라 끝자리가 달라질 수 있다: 이름 · 인원은 같고, 화면 값(소수 첫째 자리)은 같아야 하고, 원값은 1e-9 안이어야 한다
function assertSameMaturity(actual: Maturity, expected: Maturity, label: string) {
  assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), label);
  let compared = 0;
  for (const [key, list] of Object.entries(expected)) {
    assert.deepEqual(actual[key].map(s => [s.name, s.n]), list.map(s => [s.name, s.n]), `${label} ${key}`);
    list.forEach((s, i) => {
      assert.ok(Math.abs(actual[key][i].rate - s.rate) < 1e-9, `${label} ${key} ${s.name}: ${actual[key][i].rate} ≠ ${s.rate}`);
      assert.equal(rateTenth(actual[key][i].rate), rateTenth(s.rate), `${label} ${key} ${s.name} 화면 값`);
      compared++;
    });
  }
  assert.ok(compared > 10, "비교한 스킬 평균이 너무 적으면 시험이 의미가 없다");
}

test("대시보드 집계 · 기술보유율 · 분포는 응시자 · 미응시자 순서를 섞어도 같은 값이다 (스킬 성숙도는 화면 값이 같다)", () => {
  const cands = takers(120), missing = notTakenOf(24);
  const baseRows = rowsFromCandidates(cands, batch, missing);
  assert.equal(baseRows.length, 144);
  const base = summaryOf(baseRows);
  const baseMaturity = maturityOf(baseRows);
  assert.ok(base.total.attended === 120 && base.total.targets === 144 && base.std.length >= 4);
  for (const seed of SEEDS) {
    const rows = rowsFromCandidates(shuffled(cands, seed), batch, shuffled(missing, seed + 100));
    assert.deepStrictEqual(summaryOf(rows), base, `seed ${seed}`);
    assertSameMaturity(maturityOf(rows), baseMaturity, `seed ${seed}`);
  }
  const reversed = rowsFromCandidates([...cands].reverse(), batch, [...missing].reverse());
  assert.deepStrictEqual(summaryOf(reversed), base, "거꾸로");
  assertSameMaturity(maturityOf(reversed), baseMaturity, "거꾸로");
});

test("한 사람의 대시보드 행은 순서와 무관하다: 응시자 먼저 · 미응시자 뒤, 각각 입력 순서를 그대로 따른다", () => {
  const cands = takers(40), missing = notTakenOf(10);
  const expectedByEmail = new Map(rowsFromCandidates(cands, batch).map((row, i) => [cands[i].email, row]));
  for (const seed of SEEDS) {
    const order = shuffled(cands, seed);
    const rows = rowsFromCandidates(order, batch, shuffled(missing, seed));
    order.forEach((c, i) => assert.deepStrictEqual(rows[i], expectedByEmail.get(c.email), `${c.email} seed ${seed}`));
    assert.deepEqual(rows.slice(40).map(r => r.attended), Array(10).fill(false));
    assert.deepEqual(rows.slice(40).map(r => r.stdField), shuffled(missing, seed).map(p => stdFieldOf(p.track)));
  }
});

test("결과 테이블: 같은 사람은 같은 줄이고, 줄 순서와 스킬 열 순서만 입력 순서를 따른다", () => {
  const cands = takers(60);
  const tableOf = (list: CandidateRecord[]) => {
    const { headers, rows } = buildResultTable(list);
    const at = headers.indexOf("전자메일주소");
    return { headers, order: rows.map(row => row[at]),
      byEmail: new Map(rows.map(row => [row[at], Object.fromEntries(headers.map((h, i) => [h, row[i]]))])) };
  };
  const base = tableOf(cands);
  assert.deepEqual(base.order, cands.map(c => c.email));
  let columnOrderDiffers = false;
  for (const seed of SEEDS) {
    const order = shuffled(cands, seed);
    const table = tableOf(order);
    assert.deepEqual(table.order, order.map(c => c.email), `줄 순서는 입력 순서 seed ${seed}`);
    assert.deepStrictEqual(table.byEmail, base.byEmail, `같은 사람은 같은 줄 seed ${seed}`);
    assert.deepEqual([...table.headers].sort(), [...base.headers].sort(), `열 이름 집합 seed ${seed}`);
    assert.deepEqual(table.headers.filter(h => h.startsWith("핵심스킬 ")), skillTitles(order).map(t => `핵심스킬 ${t} 정답률(%)`),
      `스킬 열은 처음 나온 순서 seed ${seed}`);
    if (table.headers.join("|") !== base.headers.join("|")) columnOrderDiffers = true;
  }
  assert.ok(columnOrderDiffers, "분야별 특화 스킬 때문에 사람 순서에 따라 스킬 열 순서가 달라지는 경우가 있어야 이 시험이 의미가 있다");
});

test("일괄 PDF 대상: 대상 집합 · 건너뛴 수는 순서와 무관하고, 대상 순서는 입력(화면 명단) 순서다", () => {
  const cands = takers(60);
  const drafts = Object.fromEntries(cands.filter((_, i) => i % 5 === 0).map(c => [c.id, {}]));
  const plan = (list: CandidateRecord[], only?: ReadonlySet<string>) => planBulkPdf(list, drafts, only);
  const base = plan(cands);
  assert.ok(base.targets.length > 10 && base.skipped > 10);
  const only = new Set(cands.slice(0, 30).map(c => c.id));
  for (const seed of SEEDS) {
    const order = shuffled(cands, seed);
    const planned = plan(order);
    assert.equal(planned.skipped, base.skipped);
    assert.deepEqual(planned.targets.map(t => t.id), order.filter(c => c.aiStatus === "검수완료" && !drafts[c.id]).map(c => c.id));
    assert.deepEqual(new Set(planned.targets.map(t => t.id)), new Set(base.targets.map(t => t.id)));
    const narrowed = plan(order, only);
    assert.equal(narrowed.skipped, base.skipped, "only로 좁혀도 건너뛴 수는 전체 기준");
    assert.deepEqual(narrowed.targets.map(t => t.id), planned.targets.map(t => t.id).filter(id => only.has(id)));
  }
});

test("미응시자 목록: 같은 이메일이 두 번 나오면 먼저 나온 항목이 남고(순서 의존), 중복이 없으면 순서와 무관하다", () => {
  const first = { email: "dup@example.test", name: "가", dept: "가 담당", rank: "Specialist", track: "Cloud", leader: "N", reason: "NOT_APPLIED" };
  const second = { ...first, reason: "NO_RESULT" };
  assert.equal(parseNotTaken([first, second]).people[0].reason, "NOT_APPLIED");
  assert.equal(parseNotTaken([second, first]).people[0].reason, "NO_RESULT");
  assert.equal(parseNotTaken([first, second]).people.length, 1);

  const raw = notTakenOf(30).map(p => ({ ...p, leader: p.leader ? "Y" : "N" }));
  const baseline = parseNotTaken(raw);
  assert.equal(baseline.people.length, 30);
  assert.deepEqual(baseline.issues, []);
  const byEmail = (people: NotTakenPerson[]) => new Map(people.map(p => [p.email, p]));
  for (const seed of SEEDS) {
    const parsed = parseNotTaken(shuffled(raw, seed));
    assert.deepStrictEqual(byEmail(parsed.people), byEmail(baseline.people), `seed ${seed}`);
    assert.deepEqual(parsed.issues, []);
  }

  // 응시자와 겹치는 미응시자는 순서와 무관하게 같은 사람이 빠진다
  const cands = takers(40);
  const overlapping = [...baseline.people, ...cands.slice(0, 6).map(c => ({ ...baseline.people[0], email: c.email }))];
  const expected = countableNotTaken(overlapping, cands);
  assert.equal(expected.overlapped, 6);
  for (const seed of SEEDS) {
    const counted = countableNotTaken(shuffled(overlapping, seed), shuffled(cands, seed));
    assert.equal(counted.overlapped, 6);
    assert.deepStrictEqual(byEmail(counted.people), byEmail(expected.people));
  }
});

// G-0 픽스처(키 오름차순)와 같은 사람을 변환 순서로 섞은 것의 집계가 같다. 실제 모양(분야 · 조직 · 스킬 정답률)으로 한 번 더 본다
const FIXTURE_DIR = "C:/Contoso_Contoso/성능시험/b프라임_픽스처/_expected";
for (const name of ["n300", "n1000"]) {
  const file = `${FIXTURE_DIR}/${name}.normalized.json`;
  test(`G-0 픽스처 ${name}: 키 오름차순과 섞은 순서의 대시보드 집계가 같다`, { skip: !existsSync(file) }, () => {
    const cands = JSON.parse(readFileSync(file, "utf8")).candidates as CandidateRecord[];
    const ids = cands.map(c => c.id);
    assert.deepEqual(ids, [...ids].sort(), "픽스처는 키 오름차순이다");
    const baseRows = rowsFromCandidates(cands, batch);
    const base = summaryOf(baseRows);
    const baseMaturity = maturityOf(baseRows);
    assert.equal(base.total.attended, cands.length);
    for (const seed of SEEDS.slice(0, 3)) {
      const rows = rowsFromCandidates(shuffled(cands, seed), batch);
      assert.deepStrictEqual(summaryOf(rows), base, `seed ${seed}`);
      assertSameMaturity(maturityOf(rows), baseMaturity, `seed ${seed}`);
    }
  });
}
