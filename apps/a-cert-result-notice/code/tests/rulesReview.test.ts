import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DEFAULT_RULES, validateRules, rulesFileText, describeRuleChanges, type ScoreRules } from "../src/data/rules.ts";
import { parseReview, reviewReasons, REVIEW_CRITERIA, scoreAdvisories, textCheckFlags, textCheckResults, type DiagnosticCandidate } from "../src/data/reviewPolicy.ts";

// 규칙을 만족하는 진단 문장은 공용 픽스처에서 가져온다. 규칙별 판정 사례는 diagnosisText.test.ts가 맡는다.
const fixture = JSON.parse(readFileSync(fileURLToPath(new URL("./fixtures/diagnosisTextCases.json", import.meta.url)), "utf8")) as {
  texts: Record<string, string>; candidates: Record<string, DiagnosticCandidate>;
};
const text = (name: string) => fixture.texts[name]!;
const advanced = fixture.candidates.advanced!;
const draft = (summary = text("growth.adv")) => ({
  summary, strengths: [text("highlight.strong1"), text("highlight.strong2")], weaknesses: [text("highlight.weak1"), text("highlight.weak2")],
  skills: [{ title: "데이터 모델링", comment: text("skill.all") }, { title: "SQL 활용", comment: text("skill.mixed") }],
});
const growthCodes = (summary: string) => textCheckResults(draft(summary), advanced).map(result => result.code);

const rules = (patch: Partial<ScoreRules> = {}): ScoreRules => ({ ...structuredClone(DEFAULT_RULES), rulesVersion: 1, ...patch });

test("default rules are valid and invalid rules are refused", () => {
  assert.deepEqual(validateRules(rules()), []);
  assert.ok(validateRules(rules({ gradeCuts: { Expert: 70, Advanced: 75, Basic: 60 } })).length);
  assert.ok(validateRules(rules({ weights: { Cloud: 1.5 } })).length);
  assert.ok(validateRules(rules({ retentionYears: 0 })).length);
  assert.ok(validateRules(rules({ certificateBonus: -1 })).length);
});
test("rules file text carries only schema keys and requires a version", () => {
  const parsed = JSON.parse(rulesFileText(rules()));
  assert.deepEqual(Object.keys(parsed).sort(), ["certificateBonus", "gradeCuts", "retentionYears", "rulesVersion", "scoreCap", "weights"]);
  assert.throws(() => rulesFileText(rules({ rulesVersion: 0 })));
});
test("rule changes are described", () => {
  assert.deepEqual(describeRuleChanges(rules(), rules()), []);
  const changes = describeRuleChanges(rules(), rules({ certificateBonus: 3, gradeCuts: { Expert: 92, Advanced: 75, Basic: 60 } }));
  assert.equal(changes.length, 2);
  assert.match(changes.join(" "), /Expert 하한 90 → 92/);
});
test("text checks flag comparisons, interpretations and wrong sentence count or length", () => {
  assert.deepEqual(textCheckFlags(draft(), advanced), []);
  assert.deepEqual(textCheckFlags(draft()), []);
  const growth = text("growth.adv");
  assert.deepEqual(growthCodes(growth.replace("안정적인 위치", () => "안정적인 순위")), ["COMPARISON"]);
  assert.deepEqual(growthCodes(growth.replace("꾸준한 학습", () => "바이브 학습")), ["INTERPRETATION"]);
  assert.deepEqual(growthCodes(growth.replace("차근차근 다져", () => `차근차근 ${"아주 ".repeat(20)}다져`)), ["LENGTH_RANGE"]);
  assert.deepEqual(growthCodes(growth.slice(0, growth.lastIndexOf(" Expert 등급에 오르시면"))), ["SENTENCE_COUNT", "LENGTH_RANGE"]);
});
test("review reasons combine data reasons with text-check failures", () => {
  assert.deepEqual(reviewReasons(undefined, draft()), []);
  assert.deepEqual(reviewReasons(undefined, draft(), advanced), []);
  const reasons = reviewReasons({ reasons: [{ kind: "판정 불가", detail: "x" }, { kind: "데이터 이상", detail: "y" }] }, draft(text("growth.adv").replace("안정적인 위치", () => "안정적인 순위")));
  assert.deepEqual(reasons.map(r => r.kind), ["판정 불가", "데이터 이상", "진단 문장 점검 실패"]);
});
test("vibe-track people and certificate-bonus holders are review targets only for the processing's reasons (Wave 2 D1)", () => {
  // 처리(Python)의 검수 사유가 없으면 바이브 대상·가점 보유자도 검수 대상이 아니다. 02 C14의 제안(합산 확인)은 안내로만 남긴다
  const plain = { ...advanced, isVibeTrack: false, certBonus: 0 };
  assert.deepEqual(reviewReasons(undefined, draft(), plain), []);
  assert.deepEqual(reviewReasons(undefined, draft(), { ...advanced, isVibeTrack: false, certBonus: 5 }), []);
  assert.deepEqual(reviewReasons(undefined, draft(), { ...advanced, isVibeTrack: true, certBonus: 0 }), []);
  const merged = reviewReasons({ reasons: [{ kind: "데이터 이상", detail: "y" }] }, draft(), { ...advanced, isVibeTrack: false, certBonus: 5 });
  assert.deepEqual(merged.map(r => r.kind), ["데이터 이상"]);
  assert.ok(!REVIEW_CRITERIA.some(line => line.startsWith("합산 확인")));
});
test("score advisories are display-only notes and never review reasons", () => {
  assert.deepEqual(scoreAdvisories({ isVibeTrack: false, certBonus: 0 }), []);
  assert.deepEqual(scoreAdvisories({ isVibeTrack: true, certBonus: 5 }).map(a => a.kind), ["확인 권장", "확인 권장"]);
  assert.match(scoreAdvisories({ isVibeTrack: false, certBonus: 3 })[0]!.detail, /자격증 가점 3점/);
  assert.match(scoreAdvisories({ isVibeTrack: true, certBonus: 0 })[0]!.detail, /바이브코딩 응시 대상 직무/);
});
test("review parsing rejects inconsistent shapes", () => {
  assert.equal(parseReview(undefined), undefined);
  assert.equal(parseReview({ required: false, reasons: [] })?.required, false);
  assert.throws(() => parseReview({ required: true, reasons: [] }));
  assert.throws(() => parseReview({ required: true, reasons: [{ code: "A" }] }));
});
