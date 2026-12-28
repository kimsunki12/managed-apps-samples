import { test } from "node:test";
import assert from "node:assert/strict";
import { add, ceilAt, cmp, dec, floorDiv, mul, roundHalfUp, sub, toNumber, toText, truncateAt } from "../src/domain/exactDecimal.ts";

const text = (a: { int: bigint; scale: number }) => `${a.int}e-${a.scale}`;

test("JS 숫자를 String 표기 그대로의 십진수로 읽는다 (지수 표기 포함)", () => {
  assert.equal(text(dec(0.1)), "1e-1");
  assert.equal(text(dec(82)), "82e-0");
  assert.equal(text(dec("-1.50")), "-150e-2");
  assert.equal(text(dec(1e-7)), "1e-7");
  assert.equal(text(dec(1.5e-7)), "15e-8");
  assert.equal(text(dec(1e21)), `${10n ** 21n}e-0`);
  assert.equal(text(dec(".5")), "5e-1");
  assert.equal(text(dec("5.")), "5e-0");
  for (const bad of ["", ".", "-", "e5", "1,5", "NaN", "Infinity", "1.2.3"]) assert.throws(() => dec(bad), /십진수가 아닙니다/, bad);
  assert.throws(() => dec(Number.NaN), /십진수가 아닙니다/);
});

test("부동소수점으로는 어긋나는 계산이 정확하다", () => {
  assert.notEqual(0.1 + 0.2, 0.3);
  assert.equal(toNumber(add(dec(0.1), dec(0.2))), 0.3);
  assert.notEqual(92.1 * 0.8 + 1.32, 75);
  assert.equal(toNumber(add(mul(dec(92.1), dec(0.8)), dec(1.32))), 75);
  assert.equal(toNumber(sub(dec(90), dec(85.6))), 4.4);
  assert.equal(toNumber(sub(dec(60), dec(59.95))), 0.05);
});

test("크기 비교", () => {
  assert.equal(cmp(dec(75), dec("75.0")), 0);
  assert.equal(cmp(dec(74.99), dec(75)), -1);
  assert.equal(cmp(dec(75.01), dec(75)), 1);
  assert.equal(cmp(dec(-0.5), dec(0)), -1);
});

test("ROUND_HALF_UP: 딱 절반은 0에서 먼 쪽, 절반 미만은 버림", () => {
  const rounded = (value: number | string, places: number) => toNumber(roundHalfUp(dec(value), places));
  assert.equal(rounded(74.995, 2), 75);
  assert.equal(rounded(74.994999, 2), 74.99);
  assert.equal(rounded(23.345, 2), 23.35);
  assert.equal(rounded(0.125, 2), 0.13);
  assert.equal(rounded(2.5, 0), 3);
  assert.equal(rounded(-2.5, 0), -3);
  assert.equal(rounded(-0.125, 2), -0.13);
  assert.equal(rounded(1.005, 2), 1.01); // 일반 반올림은 1.00이 되기 쉽다
  assert.equal(rounded(33.345, 1), 33.3);
  assert.equal(rounded(12, 2), 12);
  assert.equal(rounded("1e-7", 2), 0);
  assert.throws(() => roundHalfUp(dec(1), -1), /자릿수/);
  assert.throws(() => roundHalfUp(dec(1), 1.5), /자릿수/);
});

test("정수·큰 수·0도 문제없다", () => {
  assert.equal(toNumber(dec(0)), 0);
  assert.equal(toNumber(mul(dec(1e15), dec(1e3))), 1e18);
  assert.equal(toNumber(dec("-0")), 0);
  assert.equal(toNumber(roundHalfUp(dec(0.004), 2)), 0);
});

// 점수 표시 규칙(명세 S-10): 점수는 소수 첫째 자리에서 버리고, 다음 등급까지 남은 점수는 올린다
test("버림: 소수 places자리 아래를 0 쪽으로 자른다. 반올림하지 않는다", () => {
  const cut = (value: number | string, places: number) => toText(truncateAt(dec(value), places));
  assert.equal(cut(74.995, 1), "74.9");
  assert.equal(cut(89.995, 1), "89.9");
  assert.equal(cut(59.95, 1), "59.9");
  assert.equal(cut(74.99, 0), "74");
  assert.equal(cut(60, 1), "60");
  assert.equal(cut("60.00", 1), "60");
  assert.equal(cut(0.05, 1), "0");
  assert.equal(cut(-0.05, 1), "0");
  assert.equal(cut(-1.99, 1), "-1.9");
  assert.equal(cut(100, 1), "100");
  assert.equal(cut("1e-7", 2), "0");
  assert.equal(cut(74.9, 4), "74.9"); // 이미 자릿수가 모자라면 그대로
  assert.throws(() => truncateAt(dec(1), -1), /자릿수/);
  assert.throws(() => truncateAt(dec(1), 0.5), /자릿수/);
});

test("올림: 소수 places자리까지 큰 쪽으로 올린다. 딱 떨어지면 그대로, 남았는데 0이 되지 않는다", () => {
  const up = (value: number | string, places: number) => toText(ceilAt(dec(value), places));
  assert.equal(up(0.005, 1), "0.1");
  assert.equal(up(0.0001, 1), "0.1");
  assert.equal(up(0.09, 1), "0.1");
  assert.equal(up(0.1, 1), "0.1");
  assert.equal(up(0.2, 1), "0.2");
  assert.equal(up(2.7, 1), "2.7");
  assert.equal(toText(ceilAt(sub(dec(75), dec(72.3)), 1)), "2.7"); // 부동소수점 뺄셈은 2.700000000000003이라 올림하면 2.8이 된다 (B5-13)
  assert.equal(Math.ceil((75 - 72.3) * 10) / 10, 2.8);
  assert.equal(up(4.4, 1), "4.4");
  assert.equal(up(15, 1), "15");
  assert.equal(up(14.01, 0), "15");
  assert.equal(up(0, 1), "0");
  assert.equal(up(-0.05, 1), "0");
  assert.equal(up(-1.99, 1), "-1.9");
  assert.throws(() => ceilAt(dec(1), -1), /자릿수/);
});

test("나눗셈 내림: 부동소수점 나눗셈이 아니라 정확한 값에서 정수 부분을 구한다", () => {
  const rate = (earned: number, max: number) => floorDiv(mul(dec(earned), dec(100)), dec(max));
  assert.equal(rate(14.25, 25), 57n);
  assert.equal(Math.floor((14.25 / 25) * 100), 56); // 부동소수점 나눗셈은 한 칸 아래로 어긋난다
  assert.equal(rate(7.25, 25), 29n);
  assert.equal(rate(14.5, 25), 58n);
  assert.equal(rate(18.75, 25), 75n);
  assert.equal(rate(0, 25), 0n);
  assert.equal(rate(25, 25), 100n);
  assert.equal(rate(1, 3), 33n);
  assert.equal(floorDiv(dec(-1), dec(3)), -1n);
  assert.equal(floorDiv(dec("0.5"), dec("0.25")), 2n);
  assert.throws(() => floorDiv(dec(1), dec(0)), /0보다/);
  assert.throws(() => floorDiv(dec(1), dec(-2)), /0보다/);
});

test("십진 글자: 소수부 끝의 0은 떼고, 정수 부분이 0이어도 앞의 0은 지킨다", () => {
  assert.equal(toText(dec("74.90")), "74.9");
  assert.equal(toText(dec("60.0")), "60");
  assert.equal(toText(dec(0.05)), "0.05");
  assert.equal(toText(dec(0)), "0");
  assert.equal(toText(dec("-0.50")), "-0.5");
  assert.equal(toText(dec(1e21)), "1000000000000000000000");
  assert.equal(toText(dec("1e-7")), "0.0000001");
  assert.equal(toText(mul(dec(0.1), dec(0.1))), "0.01");
});
