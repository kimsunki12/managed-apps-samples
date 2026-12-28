// 발송 범위 테스트 (분야별 발송 · Wave 2 T2): 안내 코드 규칙 · 안내명 · 분야 선택지 · 겹침 판단. 순수 함수라 입력만으로 확인한다
// 접미사 표는 docs/Wave2_T_보고.md에도 적혀 있다. 표를 바꾸면 이 시험과 그 표를 같이 바꾼다
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ALL_SCOPE, BUNDLE_CODE_MAX, BUNDLE_TITLE_MAX, FIELD_CODE_SUFFIX, ONLINE_SLUG, SUFFIX_PATTERN, baseNoticeCode, bundleIncludes, bundleLabel, bundleName, bundleNoticeCode, bundleTitle,
  compareNoticeCodes, fieldChoices, fieldOfSuffix, fieldScope, findOverlaps, inScope, isBundleCode, isRoundNoticeCode, noticeCodeFor, noticeTitle,
  overlapBlockReason, ownBundleRows, parseBundleCode, roundCodes, scopeLabel, scopeName, scopeOfNoticeCode, slugLabel, splitMemberKey, suffixOfField,
} from "../src/domain/noticeScope.ts";
import { ONLINE_KEY_SLUG } from "../src/domain/intakeKeys.ts";
import { STD_FIELDS, STD_FIELD_ORDER } from "../src/domain/fields.ts";
import type { OpsRecipient } from "../src/domain/operationsStatus.ts";

const R1 = { year: 2026, round: 1 };
const R10 = { year: 2026, round: 10 };

test("분야 접미사 표: 표준 기술분야 27개를 빠짐없이, 더 보태지 않고 다룬다", () => {
  assert.equal(STD_FIELDS.length, 27);
  assert.deepEqual(Object.keys(FIELD_CODE_SUFFIX).sort(), STD_FIELDS.map((f) => f.std).sort());
});

test("분야 접미사 표: 접미사는 모두 다르고 대문자·숫자·밑줄 모양이며, 접미사로 분야를 되짚을 수 있다", () => {
  const suffixes = Object.values(FIELD_CODE_SUFFIX);
  assert.equal(new Set(suffixes).size, suffixes.length);
  for (const [field, suffix] of Object.entries(FIELD_CODE_SUFFIX)) {
    assert.match(suffix, SUFFIX_PATTERN, `${field} → ${suffix}`);
    assert.equal(suffix.includes("-"), false, `${field}: 접미사에 하이픈이 있으면 안내 코드의 조각 수가 달라집니다`);
    assert.equal(fieldOfSuffix(suffix), field);
    assert.equal(suffixOfField(field), suffix);
  }
  assert.equal(fieldOfSuffix("NOPE"), null);
  assert.equal(suffixOfField("없는 분야"), null);
  // 프로토타입 키(toString 등)를 분야 이름으로 착각하지 않는다
  assert.equal(suffixOfField("constructor"), null);
  assert.equal(suffixOfField("toString"), null);
});

test("접미사 모양: 대문자·숫자·밑줄만, 글자는 하나 이상, 밑줄은 마디 사이에만", () => {
  for (const ok of ["QA", "SW_WEB", "ERP_FI", "NW", "A1", "AI_MLOPS", "X9_Y2_Z3"]) assert.match(ok, SUFFIX_PATTERN, ok);
  for (const bad of ["", "1", "12", "_", "_QA", "QA_", "SW__WEB", "sw_web", "SW-WEB", "SW WEB", "SW(WEB)", "한글", "QA\n"]) assert.doesNotMatch(bad, SUFFIX_PATTERN, JSON.stringify(bad));
});

test("안내 코드: 전체 회차는 CONTOSO-{year}-{round} 그대로, 분야는 뒤에 -{접미사}", () => {
  assert.equal(baseNoticeCode(R1), "CONTOSO-2026-1");
  assert.equal(noticeCodeFor(R1), "CONTOSO-2026-1");
  assert.equal(noticeCodeFor(R1, ALL_SCOPE), "CONTOSO-2026-1");
  assert.equal(noticeCodeFor({ year: 2026, round: 2 }, fieldScope("SW(WEB)")), "CONTOSO-2026-2-SW_WEB");
  assert.equal(noticeCodeFor(R1, fieldScope("Security(PC/서버/내부정보)")), "CONTOSO-2026-1-SEC_PCSERVER");
  assert.equal(noticeCodeFor(R1, fieldScope("N/W")), "CONTOSO-2026-1-NW");
});

test("안내 코드: 모든 표준 기술분야의 코드가 하이픈으로 나눠 4조각이고 전체 코드로 시작한다 (전체 코드는 3조각)", () => {
  assert.equal(noticeCodeFor(R1).split("-").length, 3);
  for (const std of STD_FIELD_ORDER) {
    const code = noticeCodeFor(R1, fieldScope(std));
    assert.equal(code.split("-").length, 4, code);
    assert.ok(code.startsWith(`${baseNoticeCode(R1)}-`), code);
    assert.deepEqual(scopeOfNoticeCode(code, baseNoticeCode(R1)), { kind: "field", field: std, suffix: FIELD_CODE_SUFFIX[std] });
  }
});

test("안내 코드: 접미사가 정해져 있지 않은 분야는 요청 전에 멈춘다 (전체 회차 안내에는 담긴다고 알린다)", () => {
  assert.throws(() => noticeCodeFor(R1, fieldScope("새 분야")), /「새 분야」.*접미사가 정해져 있지 않아.*전체 회차 안내에는 담깁니다/);
  assert.throws(() => noticeCodeFor(R1, fieldScope("")), /접미사가 정해져 있지 않아/);
});

test("안내명(Title): 전체 회차는 현행 그대로, 분야는 뒤에 분야 이름", () => {
  assert.equal(noticeTitle(R1), "2026년 1차 기술인증제 결과 안내");
  assert.equal(noticeTitle(R1, ALL_SCOPE), "2026년 1차 기술인증제 결과 안내");
  assert.equal(noticeTitle({ year: 2026, round: 2 }, fieldScope("AI(언어)")), "2026년 2차 기술인증제 결과 안내 · AI(언어)");
});

test("화면 이름: 범위와 안내 코드", () => {
  assert.equal(scopeName(ALL_SCOPE), "전체 회차 안내");
  assert.equal(scopeName(fieldScope("QA")), "QA 분야 안내");
  const base = baseNoticeCode(R1);
  assert.equal(scopeLabel("CONTOSO-2026-1", base), "전체 회차");
  assert.equal(scopeLabel("CONTOSO-2026-1-SW_WEB", base), "SW(WEB) 분야");
  assert.equal(scopeLabel("CONTOSO-2026-1-NEWFIELD", base), "분야 NEWFIELD");
  // 이 회차의 코드가 아니면 코드를 그대로
  assert.equal(scopeLabel("CONTOSO-2026-10", base), "CONTOSO-2026-10");
  assert.equal(scopeLabel("다른 값", base), "다른 값");
});

test("코드가 가리키는 범위: 회차 1과 회차 10을 헷갈리지 않는다", () => {
  const b1 = baseNoticeCode(R1);
  const b10 = baseNoticeCode(R10);
  assert.deepEqual(scopeOfNoticeCode("CONTOSO-2026-1", b1), { kind: "all" });
  assert.equal(scopeOfNoticeCode("CONTOSO-2026-10", b1), null);
  assert.equal(scopeOfNoticeCode("CONTOSO-2026-10-QA", b1), null);
  assert.deepEqual(scopeOfNoticeCode("CONTOSO-2026-10-QA", b10), { kind: "field", field: "QA", suffix: "QA" });
  assert.equal(scopeOfNoticeCode("CONTOSO-2026-1", b10), null);
  assert.equal(isRoundNoticeCode("CONTOSO-2026-1-QA", b1), true);
  assert.equal(isRoundNoticeCode("CONTOSO-2026-1-QA", b10), false);
});

test("코드가 가리키는 범위: 접미사 모양이 아니면 이 회차의 안내 코드가 아니다. 모양만 맞고 표에 없으면 field가 null", () => {
  const base = baseNoticeCode(R1);
  for (const bad of ["CONTOSO-2026-1-", "CONTOSO-2026-1-qa", "CONTOSO-2026-1-SW-WEB", "CONTOSO-2026-1-SW WEB", "CONTOSO-2026-1-1", "CONTOSO-2026-1-_A", "CONTOSO-2026-1x", ""]) {
    assert.equal(scopeOfNoticeCode(bad, base), null, JSON.stringify(bad));
  }
  assert.deepEqual(scopeOfNoticeCode("CONTOSO-2026-1-NEWFIELD", base), { kind: "field", field: null, suffix: "NEWFIELD" });
});

test("코드 정렬: 전체 회차가 맨 앞, 분야는 표준 기술분야 순서, 표에 없는 접미사는 뒤에 코드순", () => {
  const base = baseNoticeCode(R1);
  const shuffled = ["CONTOSO-2026-1-ZZZ", "CONTOSO-2026-1-DS", "CONTOSO-2026-1-SW_WEB", "CONTOSO-2026-1", "CONTOSO-2026-1-AAA", "CONTOSO-2026-1-PM"];
  assert.deepEqual([...shuffled].sort(compareNoticeCodes(base)), ["CONTOSO-2026-1", "CONTOSO-2026-1-SW_WEB", "CONTOSO-2026-1-PM", "CONTOSO-2026-1-DS", "CONTOSO-2026-1-AAA", "CONTOSO-2026-1-ZZZ"]);
});

test("회차의 안내 코드 전부: 전체 코드가 맨 앞(행이 없어도 넣는다), 읽은 코드는 중복 없이 뒤에", () => {
  const base = baseNoticeCode(R1);
  assert.deepEqual(roundCodes(base, []), [base]);
  assert.deepEqual(roundCodes(base, [{ code: `${base}-QA` }, { code: base }, { code: `${base}-QA` }, { code: `${base}-DA` }, {}]), [base, `${base}-QA`, `${base}-DA`]);
  assert.deepEqual(roundCodes(base, [{ code: `${base}-QA` }]), [base, `${base}-QA`]);
});

test("분야 선택지: 응시자 수를 세고 표준 순서로 늘어놓는다. 표에 없는 이름은 가나다순으로 뒤에, 접미사는 null", () => {
  const choices = fieldChoices(["QA", "SW(WEB)", "QA", "DA", "새 분야", "SW(WEB)", "SW(WEB)", "가나다분야"]);
  assert.deepEqual(choices, [
    { field: "SW(WEB)", count: 3, suffix: "SW_WEB" },
    { field: "QA", count: 2, suffix: "QA" },
    { field: "DA", count: 1, suffix: "DA" },
    { field: "가나다분야", count: 1, suffix: null },
    { field: "새 분야", count: 1, suffix: null },
  ]);
});

test("분야 선택지: 앞뒤 공백은 같은 분야로 보고, 비었거나 공백뿐인 분야는 선택지에 넣지 않는다", () => {
  assert.deepEqual(fieldChoices(["QA", " QA ", "", "   "]), [{ field: "QA", count: 2, suffix: "QA" }]);
  assert.deepEqual(fieldChoices([]), []);
});

test("분야 선택지: 표준 기술분야 27개가 모두 있으면 27개 모두 접미사가 있다", () => {
  const choices = fieldChoices(STD_FIELD_ORDER);
  assert.equal(choices.length, 27);
  assert.deepEqual(choices.map((c) => c.field), STD_FIELD_ORDER);
  assert.ok(choices.every((c) => c.count === 1 && c.suffix !== null));
});

test("범위에 드는 사람: 전체 회차는 모두, 분야는 그 분야 사람만 (공백은 무시)", () => {
  assert.equal(inScope(ALL_SCOPE, "QA"), true);
  assert.equal(inScope(ALL_SCOPE, ""), true);
  assert.equal(inScope(fieldScope("QA"), "QA"), true);
  assert.equal(inScope(fieldScope("QA"), " QA "), true);
  assert.equal(inScope(fieldScope("QA"), "DA"), false);
  assert.equal(inScope(fieldScope("QA"), ""), false);
});

// ───── 겹침 ─────

const OWN = "CONTOSO-2026-1-QA";
const ALL = "CONTOSO-2026-1";
const DA = "CONTOSO-2026-1-DA";
const row = (key: string, status: string, noticeCode: string | undefined): OpsRecipient => ({ key, status, noticeCode });

test("겹침: 내 대상이 다른 안내 건에도 행이 있으면 겹침이다. 안내 건·상태를 같이 알린다", () => {
  const found = findOverlaps(["P1", "P2"], OWN, [row("P1", "발송완료", ALL), row("P2", "대기", DA), row("P3", "대기", ALL)]);
  assert.deepEqual(found, [{ id: "P1", noticeCode: ALL, status: "발송완료" }, { id: "P2", noticeCode: DA, status: "대기" }]);
});

test("겹침: 내 안내 건의 행 · 「제외」 행 · 대상이 아닌 사람 · 안내 코드를 모르는 행은 겹침이 아니다", () => {
  const found = findOverlaps(["P1"], OWN, [
    row("P1", "대기", OWN), row("P1", "제외", ALL), row("P2", "대기", ALL), row("P1", "대기", undefined),
  ]);
  assert.deepEqual(found, []);
});

test("겹침: 상태가 비었거나 낯선 낱말(오류 · 확인필요 포함)이어도 보낼 수 있는 행으로 보고 겹침으로 센다", () => {
  const found = findOverlaps(["P1", "P2", "P3", "P4"], OWN, [row("P1", "", ALL), row("P2", "오류", ALL), row("P3", "확인필요", ALL), row("P4", "이상한값", ALL)]);
  assert.deepEqual(found.map((o) => o.id), ["P1", "P2", "P3", "P4"]);
});

test("겹침: 같은 안내 건의 같은 사람이 두 줄이어도 한 번만 센다. 안내 건이 다르면 따로 센다", () => {
  const found = findOverlaps(["P1"], OWN, [row("P1", "대기", ALL), row("P1", "대기", ALL), row("P1", "대기", DA)]);
  assert.deepEqual(found.map((o) => o.noticeCode), [ALL, DA]);
});

test("겹침: 대상자가 없으면 겹침도 없다", () => {
  assert.deepEqual(findOverlaps([], OWN, [row("P1", "대기", ALL)]), []);
});

const ctx = (extra: Partial<Parameters<typeof overlapBlockReason>[1]> = {}) => ({
  ownLabel: "QA 분야 안내", people: 3, labelOf: (code: string) => scopeLabel(code, "CONTOSO-2026-1"), ...extra,
});

test("겹침 안내 문구: 아무것도 쓰지 않았다는 것 · 몇 명 · 누구 · 어느 안내 건에 어떤 상태 · 푸는 법 · 발송완료는 되돌릴 수 없다는 것", () => {
  const reason = overlapBlockReason(
    { overlaps: [{ id: "P1", noticeCode: ALL, status: "발송완료" }, { id: "P2", noticeCode: ALL, status: "대기" }, { id: "P2", noticeCode: DA, status: "" }], incomplete: false },
    ctx({ nameOf: (id) => (id === "P1" ? "홍길동" : undefined) }),
  );
  assert.ok(reason);
  assert.match(reason, /^QA 분야 안내의 대상 3명 중 2명\(홍길동, P2\)이 같은 회차의 다른 안내 건에 이미 올라 있어 아무것도 쓰지 않았습니다/);
  assert.match(reason, /같은 결과를 두 번 받는 사람이 생깁니다/);
  assert.match(reason, /겹친 곳 — 전체 회차 안내 건\(CONTOSO-2026-1\): 발송완료 1명 · 대기 1명 \/ DA 분야 안내 건\(CONTOSO-2026-1-DA\): 상태 없음 1명/);
  assert.match(reason, /SendStatus를 「제외」로 바꾸면 겹침이 풀립니다/);
  assert.match(reason, /「발송완료」인 사람은 되돌릴 수 없으니/);
});

test("겹침 안내 문구: 이름은 다섯 명까지만 보이고 나머지는 외 N명", () => {
  const overlaps = Array.from({ length: 7 }, (_, i) => ({ id: `P${i + 1}`, noticeCode: ALL, status: "대기" }));
  const reason = overlapBlockReason({ overlaps, incomplete: false }, ctx({ people: 10 }));
  assert.match(reason ?? "", /대상 10명 중 7명\(P1, P2, P3, P4, P5 외 2명\)이/);
});

test("겹침 안내 문구: 한 사람이 여러 안내 건에 겹쳐도 사람 수는 한 번만 센다", () => {
  const reason = overlapBlockReason({ overlaps: [{ id: "P1", noticeCode: ALL, status: "대기" }, { id: "P1", noticeCode: DA, status: "대기" }], incomplete: false }, ctx());
  assert.match(reason ?? "", /대상 3명 중 1명\(P1\)이/);
});

test("겹침 안내 문구: 겹침이 없고 다 읽었으면 null (써도 된다)", () => {
  assert.equal(overlapBlockReason({ overlaps: [], incomplete: false }, ctx()), null);
});

test("겹침 안내 문구: 겹침은 없어도 다른 안내 건을 다 읽지 못했으면 쓰지 않고 이유를 알린다 (겹침이 없다고 말할 수 없다)", () => {
  const reason = overlapBlockReason({ overlaps: [], incomplete: true }, ctx());
  assert.match(reason ?? "", /한 번에 읽는 상한까지 읽고도 끝나지 않아.*QA 분야 안내의 대상이 다른 안내 건에도 있는지 확인할 수 없습니다.*아무것도 쓰지 않았습니다.*직접 확인하세요/);
});

test("겹침 안내 문구: 겹침이 보이면 못 읽은 것이 있어도 겹침 이유를 먼저 보인다", () => {
  const reason = overlapBlockReason({ overlaps: [{ id: "P1", noticeCode: ALL, status: "대기" }], incomplete: true }, ctx());
  assert.match(reason ?? "", /이미 올라 있어/);
});

// ───── 여러 분야 묶음 안내 (J112) ─────
const BUNDLE = "CONTOSO-2027-1-MULTI-SW_BA-PM-QA";

test("묶음 코드: 같은 연·차수 분야 회차 키를 표준 순서로 정렬해 MULTI 뒤에 잇는다. 고른 순서와 관계없이 같은 코드다(멱등)", () => {
  assert.equal(bundleNoticeCode(["2027-1-QA", "2027-1-PM", "2027-1-SW_BA"]), BUNDLE);
  assert.equal(bundleNoticeCode(["2027-1-PM", "2027-1-SW_BA", "2027-1-QA"]), BUNDLE);
  assert.equal(bundleNoticeCode(new Set(["2027-1-SW_BA", "2027-1-QA", "2027-1-PM"])), BUNDLE);
  // 같은 분야는 오프라인 먼저 · 온라인 뒤, 표에 없는 꼬리는 맨 뒤
  assert.equal(bundleNoticeCode(["2027-1-PM_ON", "2027-1-ZZZ", "2027-1-PM", "2027-1-SW_WEB"]), "CONTOSO-2027-1-MULTI-SW_WEB-PM-PM_ON-ZZZ");
  assert.equal(bundleNoticeCode(["2026-12-QA", "2026-12-PM"]), "CONTOSO-2026-12-MULTI-PM-QA");
});

test("묶음 코드: 분야 회차 2개 미만 · 연도·차수가 다른 회차 · 분야 회차가 아닌 키 · MULTI 꼬리는 요청 전에 막는다", () => {
  assert.throws(() => bundleNoticeCode(["2027-1-PM"]), /2개 이상/);
  assert.throws(() => bundleNoticeCode(["2027-1-PM", "2027-1-PM"]), /2개 이상/);
  assert.throws(() => bundleNoticeCode([]), /2개 이상/);
  assert.throws(() => bundleNoticeCode(["2027-1-PM", "2027-2-QA"]), /같은 연도·차수/);
  assert.throws(() => bundleNoticeCode(["2027-1", "2027-1-PM"]), /분야 회차가 아니라/);
  assert.throws(() => bundleNoticeCode(["2027-1-MULTI", "2027-1-PM"]), /분야 회차가 아니라/);
  assert.throws(() => bundleNoticeCode(["2027-1-pm", "2027-1-QA"]), /분야 회차가 아니라/);
  assert.equal(Object.values(FIELD_CODE_SUFFIX).includes("MULTI"), false, "분야 접미사가 MULTI면 분야 안내 코드와 묶음 코드가 섞인다");
  assert.equal(ONLINE_SLUG, ONLINE_KEY_SLUG, "온라인 회차 키 꼬리는 intakeKeys와 같아야 한다");
});

test(`묶음 코드: ${BUNDLE_CODE_MAX}자를 넘으면 나눠 묶으라고 막는다 (대상자 행 키 「안내코드|사번」 255자 안에 들게)`, () => {
  const all = Object.values(FIELD_CODE_SUFFIX).map((s) => `2027-1-${s}`);
  assert.throws(() => bundleNoticeCode(all), new RegExp(`${BUNDLE_CODE_MAX}자를 넘습니다.*나눠서 묶으세요`));
  const half = bundleNoticeCode(all.slice(0, 14));
  assert.ok(half.length <= BUNDLE_CODE_MAX, half);
  assert.ok(BUNDLE_CODE_MAX + 1 + 40 <= 255, "사번 40자까지는 대상자 행 키에 들어간다");
});

test("묶음 코드: 어느 분야 회차의 안내 코드도 아니다. 분야 회차 쪽 겹침 확인은 그 회차를 담은 묶음(bundleIncludes)만 따로 읽는다 (J117)", () => {
  for (const base of ["CONTOSO-2027-1-PM", "CONTOSO-2027-1-QA", "CONTOSO-2027-1-SW_BA", "CONTOSO-2027-1"]) {
    assert.equal(isRoundNoticeCode(BUNDLE, base), false, base);
    assert.equal(scopeOfNoticeCode(BUNDLE, base), null, base);
  }
  assert.equal(bundleIncludes("CONTOSO-2027-10-MULTI-PM-QA", "2027-1-PM"), false, "2027년 10차는 1차가 아니다");
  // 분야 회차의 분야 안내 코드(base-접미사)는 묶음 코드로 보지 않는다
  assert.equal(isBundleCode("CONTOSO-2027-1-PM-QA"), false);
});

test("묶음 코드 읽기: 연·차수와 담은 분야 회차 꼬리, 그 회차를 담는지", () => {
  assert.deepEqual(parseBundleCode(BUNDLE), { roundKey: "2027-1", slugs: ["SW_BA", "PM", "QA"] });
  assert.deepEqual(parseBundleCode("CONTOSO-2027-1-MULTI-PM-PM_ON"), { roundKey: "2027-1", slugs: ["PM", "PM_ON"] });
  for (const not of ["CONTOSO-2027-1-MULTI-PM", "CONTOSO-2027-1-MULTI", "CONTOSO-2027-1-PM", "CONTOSO-2027-1", "CONTOSO-2027-1-MULTI-PM--QA", "XCONTOSO-2027-1-MULTI-PM-QA"]) {
    assert.equal(parseBundleCode(not), null, not);
    assert.equal(isBundleCode(not), false, not);
  }
  assert.equal(bundleIncludes(BUNDLE, "2027-1-PM"), true);
  assert.equal(bundleIncludes(BUNDLE, "2027-1-SW_BA"), true);
  assert.equal(bundleIncludes(BUNDLE, "2027-1-DA"), false);
  assert.equal(bundleIncludes(BUNDLE, "2027-2-PM"), false);
  assert.equal(bundleIncludes(BUNDLE, "2027-1"), false);
  assert.equal(bundleIncludes("CONTOSO-2027-1-PM", "2027-1-PM"), false);
  assert.deepEqual(splitMemberKey("2027-1-PM_ON"), { roundKey: "2027-1", slug: "PM_ON" });
  assert.equal(splitMemberKey("2027-1"), null);
});

test("묶음 이름: 꼬리 → 분야 이름(온라인 포함), 화면 이름 「묶음: …」, 다른 안내 건 이름(scopeLabel)과 정렬(맨 뒤)", () => {
  assert.equal(slugLabel("SW_BA"), "SW(BA)");
  assert.equal(slugLabel("SEC_PCSERVER"), "Security(PC/서버/내부정보)");
  assert.equal(slugLabel("PM_ON"), "PM 온라인");
  assert.equal(slugLabel("ZZZ"), "ZZZ");
  assert.equal(bundleLabel(BUNDLE), "묶음: SW(BA) · PM · QA");
  assert.equal(bundleName(BUNDLE), "묶음 안내(SW(BA) · PM · QA)");
  assert.equal(bundleName("CONTOSO-2027-1-MULTI-PM-PM_ON"), "묶음 안내(PM · PM 온라인)");
  for (const base of ["", "CONTOSO-2027-1-PM", "CONTOSO-2027-1"]) assert.equal(scopeLabel(BUNDLE, base), "묶음: SW(BA) · PM · QA", base);
  // 묶음이 아닌 코드는 그대로 (회귀)
  assert.equal(scopeLabel("CONTOSO-2027-1-SW_BA", ""), "SW(BA) 분야 회차");
  assert.equal(scopeLabel("CONTOSO-2027-1-PM", "CONTOSO-2027-1-PM"), "전체 회차");
  assert.deepEqual([BUNDLE, "CONTOSO-2027-1-PM-QA", "CONTOSO-2027-1-PM"].sort(compareNoticeCodes("CONTOSO-2027-1-PM")), ["CONTOSO-2027-1-PM", "CONTOSO-2027-1-PM-QA", BUNDLE]);
});

test(`묶음 안내명(Title): 담은 분야를 적고, ${BUNDLE_TITLE_MAX}자를 넘으면 「외 N개 분야」로 줄인다. 응시자 메일 제목과는 관계없다`, () => {
  assert.equal(bundleTitle(BUNDLE), "2027년 1차 기술인증제 결과 안내 · 묶음: SW(BA) · PM · QA");
  assert.equal(bundleTitle("CONTOSO-2026-02-MULTI-PM-QA"), "2026년 2차 기술인증제 결과 안내 · 묶음: PM · QA");
  // 분야 안내명과 같은 머리말이라 담당자 알림 메일에서 나란히 보인다
  assert.ok(bundleTitle(BUNDLE).startsWith(noticeTitle({ year: 2027, round: 1 })));
  const long = bundleNoticeCode(["SEC_NETWORK", "SEC_PENTEST", "SEC_PCSERVER", "SEC_PRIVACY", "ERP_FI", "ERP_CO", "AI_LANGUAGE", "AI_VISION"].map((s) => `2027-1-${s}`));
  const title = bundleTitle(long);
  assert.ok(title.length <= BUNDLE_TITLE_MAX, `${title.length}: ${title}`);
  assert.match(title, /^2027년 1차 기술인증제 결과 안내 · 묶음: ERP\(FI\) · .* 외 \d+개 분야$/);
  const shown = title.replace(/^.*묶음: /, "").replace(/ 외 \d+개 분야$/, "").split(" · ").length;
  assert.equal(shown + Number(/외 (\d+)개/.exec(title)![1]), 8, "줄여도 분야 수는 맞다");
  assert.throws(() => bundleTitle("CONTOSO-2027-1-PM"), /묶음 안내 코드가 아닙니다/);
});

test("운영 현황: 묶음 안내의 대상자 행은 이 회차 사람 것만 남기고, 묶음이 아닌 안내 건의 행은 그대로 둔다", () => {
  const rows = [
    { key: "E1", noticeCode: BUNDLE }, { key: "E9", noticeCode: BUNDLE },
    { key: "E9", noticeCode: "CONTOSO-2027-1-QA" }, { key: "E2", noticeCode: "CONTOSO-2027-1-PM" }, { key: "E3" },
  ];
  assert.deepEqual(ownBundleRows(rows, new Set(["E1", "E2", "E3"])), [rows[0], rows[2], rows[3], rows[4]]);
});
