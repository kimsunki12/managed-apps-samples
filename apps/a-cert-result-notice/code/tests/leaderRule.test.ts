import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { leaderOfRow, targetGrade } from "../src/engine/score/process.ts";
import { judgmentOfNotTaken } from "../src/domain/fromCandidate.ts";
import { NO_JUDGING_SETTINGS } from "../src/domain/caseJudging.ts";
import type { NotTakenPerson } from "../src/domain/notTaken.ts";

// 처리 단계 후보의 Target · leader가 Case 판정과 같은 리더 규칙(경력경로 Manager)을 쓰는지. backend/test_target_grade.py가 같은 사례로 Python을 시험한다
interface Case { name: string; row: Record<string, string>; leader: string; target: string }
const data = JSON.parse(readFileSync(fileURLToPath(new URL("./fixtures/leaderRuleCases.json", import.meta.url)), "utf8")) as { cases: Case[] };

test("처리 단계 leader · Target 등급이 공통 사례와 같다", () => {
  assert.ok(data.cases.length >= 8);
  for (const c of data.cases) {
    const row = new Map(Object.entries(c.row));
    assert.equal(leaderOfRow(row), c.leader, c.name);
    assert.equal(targetGrade(c.row["직급"]!, leaderOfRow(row)), c.target, c.name);
  }
});

test("판정 재료가 있는 사례는 Case 판정의 Target · 리더와 같은 답이다", () => {
  let checked = 0;
  for (const c of data.cases.filter((x) => "주직무신청여부" in x.row)) {
    const person = { profile: c.row, rank: c.row["직급"], track: "DS", employeeNo: "" } as unknown as NotTakenPerson;
    const j = judgmentOfNotTaken(person, 2026, NO_JUDGING_SETTINGS);
    assert.ok(j, c.name);
    assert.equal(j.targetGrade, c.target, c.name);
    assert.equal(j.isLeader, c.leader === "Y", c.name);
    checked += 1;
  }
  assert.ok(checked >= 6);
});