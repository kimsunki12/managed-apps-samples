// 대시보드 비율 반올림(J80, Contoso 11/10 회신 「반올림 해주십시오」): 경계값 · 정수 기준 함수 전수 대조 · %p · AI 질문 숫자
import { test } from "node:test";
import assert from "node:assert/strict";
import { deltaPp, deltaText, pct, rate, statOf, summaryLine } from "../src/domain/dashboard/aggregate.ts";
import { defaultFilter, type DashFilter, type MemberRow } from "../src/domain/dashboard/contract.ts";
import { ppDiff } from "../src/domain/dashboard/orgCommon.ts";
import { pctInt } from "../src/domain/dashboard/yearTrend.ts";
import { RATE_ROUNDING, pctText, rateTenth, rateTenthOf, scaledRatio, tenthText, type RateRounding } from "../src/domain/dashboardModel.ts";
import { answerByRules, buildChatFacts, chatScopeOf, uncitedNumbers } from "../src/domain/dashboardChat.ts";
import { member, type MemberOpt } from "./support/dashMember.ts";

/** 앱 화면 경로: rate(n, d) → pct(소수 첫째 자리 글자) */
const shown = (n: number, d: number) => pct(rate(n, d));

test("규칙: Contoso 11/10 회신대로 반올림(사사오입)", () => {
  assert.equal(RATE_ROUNDING, "round");
});

test("경계값: 화면 글자와 정수 기준 함수가 같다 (반올림 · 예전 버림 비교)", () => {
  // [분자, 분모, 반올림 글자, 예전 버림 글자]
  const cases: [number, number, string, string][] = [
    [8, 12, "66.7%", "66.6%"], // Contoso 질문의 예
    [1, 8, "12.5%", "12.5%"], // 정확히 나눠떨어짐
    [1, 16, "6.3%", "6.2%"], // 6.25 → x.x5 올림
    [1, 40, "2.5%", "2.5%"],
    [3, 40, "7.5%", "7.5%"],
    [1, 80, "1.3%", "1.2%"], // 1.25
    [3, 80, "3.8%", "3.7%"], // 3.75
    [7, 16, "43.8%", "43.7%"], // 43.75
    [11, 16, "68.8%", "68.7%"], // 68.75
    [21, 80, "26.3%", "26.2%"], // 26.25
    [1, 400, "0.3%", "0.2%"], // 0.25
    [1333, 2000, "66.7%", "66.6%"], // 66.65
    [1, 2000, "0.1%", "0.0%"], // 0.05
    [1, 2001, "0.0%", "0.0%"], // 0.04997…
    [5, 9, "55.6%", "55.5%"],
    [1, 3, "33.3%", "33.3%"],
    [2, 3, "66.7%", "66.6%"],
    [1999, 2000, "100.0%", "99.9%"], // 99.95 → 화면 100.0%
    [0, 5, "0.0%", "0.0%"],
    [5, 5, "100.0%", "100.0%"],
  ];
  for (const [n, d, round, floor] of cases) {
    const label = `${n}/${d}`;
    assert.equal(shown(n, d), round, label);
    assert.equal(`${rateTenthOf(n, d)!.toFixed(1)}%`, round, `${label} 정수 기준`);
    assert.equal(`${tenthText(rate(n, d)!, "floor")}%`, floor, `${label} 예전 버림`);
    assert.equal(`${rateTenthOf(n, d, "floor")!.toFixed(1)}%`, floor, `${label} 정수 기준 버림`);
  }
});

test("분모 0 · 음수 · 0/0은 값 없음(「-」)", () => {
  assert.equal(rate(0, 0), null);
  assert.equal(rate(3, 0), null);
  assert.equal(shown(0, 0), "-");
  assert.equal(pctText(null), "-");
  assert.equal(rateTenthOf(0, 0), null);
  assert.equal(rateTenthOf(1, 0), null);
  assert.equal(rateTenthOf(1, -4), null);
  assert.equal(scaledRatio(1, 0, 100), null);
  assert.equal(pctInt(0, 0), null);
  assert.equal(pctInt(3, 0), null);
});

test("x.x5에 정확히 걸리는 분자 · 분모를 모두 올린다(부동소수점으로 한 칸 내려가지 않는다)", () => {
  let hits = 0;
  for (let d = 1; d <= 2000; d++) {
    for (let n = 0; n <= d; n++) {
      // 1000n/d의 소수 부분이 정확히 0.5 ⇔ 2000n이 d의 홀수 배
      if ((2000 * n) % d !== 0 || ((2000 * n) / d) % 2 !== 1) continue;
      hits++;
      const up = ((2000 * n) / d + 1) / 2; // 올린 뒤의 정수(0.1% 단위)
      assert.equal(rateTenth(rate(n, d)!), up / 10, `${n}/${d}`);
      assert.equal(rateTenthOf(n, d), up / 10, `${n}/${d} 정수 기준`);
    }
  }
  assert.ok(hits > 1000, `경계에 걸리는 조합 ${hits}개`);
});

test("전수 대조: 1 ≤ d ≤ 2000, 0 ≤ n ≤ d에서 화면 값(rateTenth)과 정수 기준 함수(rateTenthOf)가 같다 (반올림 · 버림)", () => {
  for (const mode of ["round", "floor"] as RateRounding[]) {
    for (let d = 1; d <= 2000; d++) {
      for (let n = 0; n <= d; n++) {
        const want = rateTenthOf(n, d, mode)!;
        const got = rateTenth((n / d) * 100, mode);
        if (got !== want) assert.fail(`${mode} ${n}/${d}: ${got} ≠ ${want}`);
      }
    }
  }
});

test("정수 기준 함수의 성질: k = 반올림한 0.1% 단위 정수이면 −d ≤ 2(1000n − k·d) < d. pctInt도 100n으로 같다", () => {
  for (let d = 1; d <= 600; d++) {
    for (let n = 0; n <= d; n++) {
      const k = scaledRatio(n, d, 1000)!;
      const r = 2 * (1000 * n - k * d);
      if (!(r >= -d && r < d)) assert.fail(`${n}/${d}: k=${k}`);
      const p = pctInt(n, d)!;
      const q = 2 * (100 * n - p * d);
      if (!(q >= -d && q < d)) assert.fail(`pctInt ${n}/${d}: ${p}`);
      if (p < 0 || p > 100) assert.fail(`pctInt 범위 ${n}/${d}: ${p}`);
    }
  }
  assert.deepEqual([pctInt(8, 12), pctInt(1, 8), pctInt(1, 40), pctInt(1, 200), pctInt(199, 200), pctInt(12, 12)], [67, 13, 3, 1, 100, 100]);
});

test("%p 차이: 화면에 보이는 반올림된 두 비율끼리 뺀다(J80). 원래 값으로 뺀 뒤 반올림하면 화면 차와 어긋나는 예", () => {
  const a = rate(1333, 2000)!; // 66.65 → 66.7
  const b = rate(1666, 2500)!; // 66.64 → 66.6
  assert.equal(pct(a), "66.7%");
  assert.equal(pct(b), "66.6%");
  assert.equal(deltaPp(a, b), 0.1);
  assert.equal(deltaText(deltaPp(a, b)), "▲ 0.1%p");
  assert.equal(ppDiff(a, b), 0.1);
  assert.equal(rateTenth(a - b), 0, "원래 값 차 0.01을 반올림하면 0.0이라 화면 차 0.1과 다르다");
  // 화면 차와 언제나 같다: 여러 분모 조합에서 deltaPp = 화면 글자 두 개의 차
  for (const [n1, d1, n2, d2] of [[8, 12, 7, 12], [1, 16, 1, 40], [11, 16, 5, 9], [2, 3, 1, 3], [1999, 2000, 1, 2001], [0, 7, 7, 7]]) {
    const x = rate(n1, d1)!;
    const y = rate(n2, d2)!;
    const screenDiff = Math.round((parseFloat(pct(x)) - parseFloat(pct(y))) * 10) / 10;
    assert.equal(deltaPp(x, y), screenDiff, `${n1}/${d1} − ${n2}/${d2}`);
    assert.equal(ppDiff(x, y), screenDiff, `ppDiff ${n1}/${d1} − ${n2}/${d2}`);
  }
});

const row = (o: MemberOpt = {}): MemberRow => member({ std: "Java", division: "가담당", team: "가팀", ...o });
const filterOf = (o: Partial<DashFilter> = {}): DashFilter => ({ ...defaultFilter(2026), level: "std", ...o });

test("AI 질문: Agent에 넘기는 비율은 이미 반올림한 값이고 요약 줄 · 고정 응답과 같은 숫자다(8/12 = 66.7%)", () => {
  // 12명 중 8명 응시, 응시자 중 5명 취득(3명 무등급)
  const rows = [
    ...Array.from({ length: 5 }, () => row({ grade: "Basic" })),
    ...Array.from({ length: 3 }, () => row({ grade: "무등급" })),
    ...Array.from({ length: 4 }, () => row({ attended: false })),
  ];
  const filter = filterOf();
  const facts = buildChatFacts(rows, chatScopeOf(filter));
  assert.equal(facts.total.attendRate, 66.7);
  assert.equal(facts.total.acquireRate, 41.7); // 5/12 = 41.66…
  assert.equal(facts.total.acquireRateOfAttended, 62.5); // 5/8
  assert.ok(facts.notes.some((n) => /반올림/.test(n)), "notes가 반올림이라고 알린다");
  assert.ok(!facts.notes.some((n) => /내림|자른/.test(n)), "notes에 예전 「자른 값(내림)」 문구가 없다");
  const stat = statOf(rows);
  assert.equal(pctText(facts.total.attendRate), pct(stat.attendRate));
  assert.match(summaryLine(filter, rows), /응시 8명 \(66\.7%\) · 취득 5명 \(41\.7%\)$/);
  const reply = answerByRules("전체 현황 요약", facts);
  assert.match(reply.text, /응시율 66\.7%/);
  assert.match(reply.text, /전체인원 대비 취득률 41\.7%/);
  assert.deepEqual(uncitedNumbers(reply.text, facts), []);
  assert.deepEqual(uncitedNumbers("응시율은 66.7%입니다", facts), []);
  assert.deepEqual(uncitedNumbers("응시율은 66.6%입니다", facts), ["66.6"], "예전 버림 값은 근거에 없는 숫자로 잡는다");
});
