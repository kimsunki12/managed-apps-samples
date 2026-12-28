import { test } from "node:test";
import assert from "node:assert/strict";
import { isRoundConfirmed, tallyOf, tallyText } from "../src/domain/reviewTally.ts";

test("검수 셈: 자동 통과와 검수 확정을 나누고, 그 밖의 상태는 남은 검수로 센다", () => {
  const t = tallyOf(["자동통과", "자동통과", "검수완료", "검수대상", "미저장", "모름"]);
  assert.deepEqual(t, { total: 6, auto: 2, confirmed: 1, left: 3, unsaved: 1 });
  assert.equal(tallyText(t), "자동 통과 2명 · 검수 확정 1명 · 남은 검수 3명(저장 안 한 편집 1명 포함)");
  assert.equal(tallyText(tallyOf(Array(94).fill("자동통과"))), "자동 통과 94명 · 검수 확정 0명 · 남은 검수 0명");
});

test("회차 확정은 Batch 상태 Confirmed일 때만", () => {
  assert.equal(isRoundConfirmed("Confirmed"), true);
  for (const s of ["Review", "Processing", "Empty", undefined]) assert.equal(isRoundConfirmed(s), false);
});
