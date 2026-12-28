import { test } from "node:test";
import assert from "node:assert/strict";
import { buildGrowthPath, nextGoalOf } from "../src/domain/growthPath.ts";
import { GRADE_ORDER, type Grade } from "../src/domain/certRules.ts";

test("다음 목표는 한 등급 위이고, Expert의 다음 목표는 Tech Master", () => {
  assert.deepEqual(GRADE_ORDER.map(nextGoalOf), ["Basic", "Advanced", "Expert", "Tech Master"]);
  const p = buildGrowthPath({ field: "PM", grade: "Expert" });
  assert.equal(p.nextGoal, "Tech Master");
  assert.equal(p.steps.filter((s) => s.state === "next").length, 0);
  assert.equal(p.steps.find((s) => s.state === "current")?.grade, "Expert");
});

test("계단은 등급 네 칸이고, 현재 등급과 다음 등급만 표시된다", () => {
  const p = buildGrowthPath({ field: "SW(BA)", grade: "Advanced" });
  assert.deepEqual(p.steps.map((s) => s.grade), ["무등급", "Basic", "Advanced", "Expert"]);
  assert.deepEqual(p.steps.map((s) => s.state), ["other", "other", "current", "next"]);
  assert.deepEqual(buildGrowthPath({ field: "PM", grade: "무등급" }).steps.map((s) => s.state), ["current", "next", "other", "other"]);
});

// J109(Contoso 11/30 메일 2-②): 무등급도 시작점만 쓴다. 예전 「~59점」은 59점과 60점 사이 소수 점수를 가리키지 못했다
test("등급 구간 문구는 고정이고 모두 시작점만이다 (무등급 0점~ · Basic 60점~ · Advanced 75점~ · Expert 90점~, J109)", () => {
  for (const grade of GRADE_ORDER)
    assert.deepEqual(buildGrowthPath({ field: "PM", grade }).steps.map((s) => s.range), ["0점~", "60점~", "75점~", "90점~"]);
});

test("개인별 값은 분야명·현재 등급·다음 목표뿐이다 (그 밖의 입력은 결과에 영향이 없다)", () => {
  const plain = buildGrowthPath({ field: "Cloud", grade: "Basic" });
  const noisy = buildGrowthPath({ field: "Cloud", grade: "Basic", pointsToNext: 4.4, mainRaw: 82, isVibe: true, skills: [{ name: "x", rate: 10 }] } as never);
  assert.deepEqual(noisy, plain);
  assert.deepEqual(Object.keys(plain).sort(), ["field", "grade", "nextGoal", "steps", "track"]);
  assert.equal(plain.field, "Cloud");
  assert.equal(plain.grade, "Basic");
  assert.equal(plain.nextGoal, "Advanced");
});

test("전문가 성장 Track은 고정 문구이고 분야명만 들어간다", () => {
  const grades: Grade[] = [...GRADE_ORDER];
  const tracks = grades.map((grade) => buildGrowthPath({ field: "SW(BA)", grade }).track);
  for (const t of tracks) assert.deepEqual(t, tracks[0]);
  assert.deepEqual(tracks[0], {
    via: "Expert 中 선발",
    master: { title: "Tech Master", sub: "(SW(BA) 분야)" },
    director: { title: "Tech Director", sub: "(전문위원)" },
  });
});

test("점수·남은 점수·문항 수 같은 숫자 문구가 없다 (고정 구간 표기 제외)", () => {
  for (const grade of GRADE_ORDER) {
    const p = buildGrowthPath({ field: "PM", grade });
    const text = JSON.stringify({ ...p, steps: p.steps.map((s) => ({ grade: s.grade, state: s.state })) });
    assert.doesNotMatch(text, /\d/, `${grade}: 숫자가 들어 있다`);
    assert.doesNotMatch(text, /다음 한 걸음|문항|환산|까지|TOP|전문위원으로/);
  }
});
