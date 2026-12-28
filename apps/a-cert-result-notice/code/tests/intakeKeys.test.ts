// 회차 키 「연도-차수-분야」: 만들기 · 쪼개기 · 안내 코드와의 관계. Python 표와의 일치는 backend/test_standard_names.py가 본다
import { test } from "node:test";
import assert from "node:assert/strict";
import { BATCH_KEY_PATTERN, batchKey, isBatchKey, splitBatchKey } from "../src/domain/intakeKeys.ts";
import { STD_FIELDS } from "../src/domain/fields.ts";
import { baseNoticeCode, isRoundNoticeCode } from "../src/domain/noticeScope.ts";

test("키: 분야가 없으면 옛 키, 있으면 분야 조각을 붙이고 온라인은 _ON", () => {
  assert.equal(batchKey(2027, 1), "2027-1");
  assert.equal(batchKey(2027, 1, "SW(WEB)"), "2027-1-SW_WEB");
  assert.equal(batchKey(2027, 2, "SW(WEB)"), "2027-2-SW_WEB");
  assert.equal(batchKey(2027, 1, "PM", true), "2027-1-PM_ON");
  assert.equal(batchKey(2027, 1, "Security(PC/서버/내부정보)"), "2027-1-SEC_PCSERVER");
});

test("키: 표준 분야 27개 모두 키를 만들 수 있고 서로 다르며 모양을 지킨다", () => {
  const keys = STD_FIELDS.flatMap((f) => [batchKey(2027, 1, f.std), batchKey(2027, 1, f.std, true)]);
  assert.equal(new Set(keys).size, 54);
  for (const key of keys) assert.ok(isBatchKey(key), key);
});

test("키: 표에 없는 분야나 프로토타입 이름은 만들지 않고 멈춘다", () => {
  assert.throws(() => batchKey(2027, 1, "없는 분야"), /회차 키를 만들 수 없는 분야/);
  assert.throws(() => batchKey(2027, 1, "constructor"), /회차 키를 만들 수 없는 분야/);
});

test("키 모양: 옛 키와 새 키만 받고 나머지는 거부한다", () => {
  for (const ok of ["2026-1", "2026-2", "2026-5", "2026-3-SW_WEB", "2026-1-PM", "2026-2-SEC_PCSERVER_ON"]) assert.ok(isBatchKey(ok), ok);
  for (const bad of ["2026-6", "2026-0", "2026-1-", "2026-1-sw_web", "2026-1-SW-WEB", "2026-1-_A", "2026-1-A_", "2026-1-A__B", "26-1", "2026-1\n", "", "2026-1-한글"]) {
    assert.equal(isBatchKey(bad), false, JSON.stringify(bad));
  }
  assert.ok(BATCH_KEY_PATTERN.test("2026-1-PM"));
});

test("키 쪼개기: 연도 · 차수 · 분야 조각", () => {
  assert.deepEqual(splitBatchKey("2026-1"), { year: 2026, round: 1, slug: null });
  assert.deepEqual(splitBatchKey("2026-2-AI_MLOPS_ON"), { year: 2026, round: 2, slug: "AI_MLOPS_ON" });
  assert.equal(splitBatchKey("bad"), null);
});

test("안내 코드: 분야 회차는 키를 그대로 쓰고, 옛 회차는 지금과 같은 코드다", () => {
  assert.equal(baseNoticeCode({ year: 2026, round: 1 }), "CONTOSO-2026-1");
  assert.equal(baseNoticeCode({ year: 2026, round: 1, id: "2026-1" }), "CONTOSO-2026-1");
  assert.equal(baseNoticeCode({ year: 2027, round: 1, id: "2027-1-SW_WEB" }), "CONTOSO-2027-1-SW_WEB");
  assert.equal(baseNoticeCode({ year: 2027, round: 1, id: "2027-1-PM_ON" }), "CONTOSO-2027-1-PM_ON");
});

test("안내 코드: 분야 회차 둘의 안내 코드는 서로의 안내 건으로 읽히지 않는다", () => {
  const web = baseNoticeCode({ year: 2027, round: 1, id: "2027-1-SW_WEB" });
  const pm = baseNoticeCode({ year: 2027, round: 1, id: "2027-1-PM" });
  const pmOnline = baseNoticeCode({ year: 2027, round: 1, id: "2027-1-PM_ON" });
  assert.equal(isRoundNoticeCode(pm, web), false);
  assert.equal(isRoundNoticeCode(web, pm), false);
  assert.equal(isRoundNoticeCode(pmOnline, pm), false);
  assert.equal(isRoundNoticeCode(pm, pmOnline), false);
  assert.equal(isRoundNoticeCode(`${pm}-QA`, pm), true);
});
