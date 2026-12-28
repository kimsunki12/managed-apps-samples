import { test } from "node:test";
import assert from "node:assert/strict";
import { HIGHLIGHT_PENDING, NO_IMPROVEMENT_TEXT, highlightLines } from "../src/domain/reportModel.ts";
import { fieldFlags } from "../src/data/reviewPolicy.ts";

test("핵심 요약 두 칸이 모두 비면 자료 수령 전 자리 표시를 보인다", () => {
  assert.deepEqual(highlightLines([], []), { strengths: [HIGHLIGHT_PENDING], improvements: [HIGHLIGHT_PENDING] });
});

test("잘한 점만 비면 부재 문장 없이 자리 표시를 보인다(Contoso 11/9 요청 2_결과지 6번: 잘한 점은 늘 채운다)", () => {
  const lines = highlightLines([], ["보완 1", "보완 2"]);
  assert.deepEqual(lines, { strengths: [HIGHLIGHT_PENDING], improvements: ["보완 1", "보완 2"] });
  assert.ok(lines.strengths.every(line => !/없습니다|이른 영역/u.test(line)));
});

test("보완할 점만 비면 따로 보완할 영역이 없다고 안내한다", () => {
  assert.deepEqual(highlightLines(["잘한 점 1"], []), { strengths: ["잘한 점 1"], improvements: [NO_IMPROVEMENT_TEXT] });
});

test("글이 있으면 그대로 보이고 원래 배열을 바꾸지 않는다", () => {
  const strengths = ["잘한 점 1", "잘한 점 2"];
  const lines = highlightLines(strengths, ["보완 1"]);
  assert.deepEqual(lines, { strengths: ["잘한 점 1", "잘한 점 2"], improvements: ["보완 1"] });
  assert.notEqual(lines.strengths, strengths);
});

test("안내 문구에는 금지 표현·숫자가 없다", () => {
  for (const text of [NO_IMPROVEMENT_TEXT]) {
    const codes = fieldFlags("highlight", text).map(flag => flag.code).filter(code => code !== "LENGTH_RANGE");
    assert.deepEqual(codes, [], text);
  }
});
