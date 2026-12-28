import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { rankGroupOf, targetAchieved, targetGrade, type Grade } from "../src/domain/certRules.ts";
import { leaderOf } from "../src/domain/fromCandidate.ts";
import type { CandidateRecord } from "../src/data/store.ts";

// 처리(process_inputs.py)와 같은 사례 파일을 읽는다. backend/test_target_grade.py가 같은 파일로 Python 쪽을 시험한다
interface Fixture {
  targetCases: { name: string; rank: string; leader: string; target: Grade }[];
  achievedCases: { grade: Grade; target: Grade; achieved: boolean }[];
}
const data = JSON.parse(readFileSync(fileURLToPath(new URL("./fixtures/targetGradeCases.json", import.meta.url)), "utf8")) as Fixture;

// 결과지는 인사 자료의 리더여부(profile)를 leaderOf로 읽고, 값이 없으면 리더가 아닌 것으로 본다 (reportModel.ts)
const leaderCandidate = (leader: string) => ({ profile: { 리더여부: leader } }) as unknown as CandidateRecord;

test("공통 사례: 직급과 리더여부에서 Target 등급이 같은 답으로 나온다", () => {
  assert.ok(data.targetCases.length >= 20);
  for (const c of data.targetCases) {
    const group = rankGroupOf(c.rank, leaderOf(leaderCandidate(c.leader)) ?? false);
    assert.equal(targetGrade(group), c.target, c.name);
  }
});

test("공통 사례: 달성 여부는 등급 순서로 정한다", () => {
  for (const c of data.achievedCases) {
    const group = c.target === "Basic" ? "junior" : "professional";
    assert.equal(targetAchieved(c.grade, group), c.achieved, `${c.grade} / ${c.target}`);
  }
});

test("Professional · 리더 아님 · Basic 60점은 Target Advanced를 달성하지 못한 것이다 (01-004)", () => {
  const group = rankGroupOf("Professional", leaderOf(leaderCandidate("N")) ?? false);
  assert.equal(targetGrade(group), "Advanced");
  assert.equal(targetAchieved("Basic", group), false);
  assert.equal(targetAchieved("Advanced", group), true);
});

test("리더여부 칸이 없는 후보(profile이 없음)는 리더가 아닌 것으로 본다", () => {
  const nothing = {} as unknown as CandidateRecord;
  assert.equal(leaderOf(nothing), null);
  assert.equal(targetGrade(rankGroupOf("Specialist", leaderOf(nothing) ?? false)), "Basic");
});
