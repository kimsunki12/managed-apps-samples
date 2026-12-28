import { test } from "node:test";
import assert from "node:assert/strict";
import { parseEmphasis, stripEmphasis } from "../src/domain/emphasis.ts";

test("**…** 구간만 강조로 나눈다", () => {
  assert.deepEqual(parseEmphasis("현재 **Advanced 등급**에서 꾸준히 성장하셨고, **Expert 등급**에 오르시면 좋습니다."), [
    { text: "현재 ", strong: false },
    { text: "Advanced 등급", strong: true },
    { text: "에서 꾸준히 성장하셨고, ", strong: false },
    { text: "Expert 등급", strong: true },
    { text: "에 오르시면 좋습니다.", strong: false },
  ]);
});

test("표기가 없으면 글 전체가 일반 글씨 한 조각이고, 빈 글은 조각이 없다", () => {
  assert.deepEqual(parseEmphasis("강조 없는 문장입니다."), [{ text: "강조 없는 문장입니다.", strong: false }]);
  assert.deepEqual(parseEmphasis(""), []);
  assert.deepEqual(parseEmphasis("별표 하나 a*b 는 그대로"), [{ text: "별표 하나 a*b 는 그대로", strong: false }]);
});

test("문장 맨 앞·맨 뒤 강조와 별표 3개 이상도 강조로 읽는다", () => {
  assert.deepEqual(parseEmphasis("**SW(WEB):** 설명"), [
    { text: "SW(WEB):", strong: true },
    { text: " 설명", strong: false },
  ]);
  assert.deepEqual(parseEmphasis("목표는 ***Expert 등급***"), [
    { text: "목표는 ", strong: false },
    { text: "Expert 등급", strong: true },
  ]);
});

test("짝이 안 맞는 표기는 일반 글씨로 돌리고 별표를 남기지 않는다", () => {
  assert.deepEqual(parseEmphasis("현재 **Advanced 등급에서 성장 중"), [{ text: "현재 Advanced 등급에서 성장 중", strong: false }]);
  assert.deepEqual(parseEmphasis("**"), []);
  assert.deepEqual(parseEmphasis("가 **** 나"), [{ text: "가  나", strong: false }]);
  assert.deepEqual(parseEmphasis("가 ** ** 나"), [{ text: "가   나", strong: false }]);
});

test("어떤 입력에서도 결과 글에 ** 가 남지 않는다", () => {
  const atoms = ["**", "*", "***", " ", "가", "Expert", "\n"];
  let seed = 7;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
  for (let n = 0; n < 500; n++) {
    const text = Array.from({ length: 1 + (next() % 9) }, () => atoms[next() % atoms.length]).join("");
    const parts = parseEmphasis(text);
    for (const p of parts) assert.ok(!p.text.includes("**"), `${JSON.stringify(text)} → ${JSON.stringify(parts)}`);
    assert.ok(!stripEmphasis(text).includes("**"));
  }
});

test("stripEmphasis는 강조 표기만 걷어 낸다", () => {
  assert.equal(stripEmphasis("현재 **Advanced 등급**에서 **Expert 등급**으로"), "현재 Advanced 등급에서 Expert 등급으로");
  assert.equal(stripEmphasis("닫히지 않은 **표기"), "닫히지 않은 표기");
  assert.equal(stripEmphasis("표기 없음"), "표기 없음");
});
