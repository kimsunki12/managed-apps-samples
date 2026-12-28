import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DEFAULT_RULES, nonVibeWeightProblems, validateRules, vibeWeightProblems, type ScoreRules } from "../src/data/rules.ts";
import { computeScore } from "../src/domain/certRules.ts";
import { explainFailure } from "../src/domain/failureReason.ts";
import { Dec } from "../src/engine/score/decimal.ts";
import { ScoreError } from "../src/engine/score/errors.ts";
import { ruleTrackWeight } from "../src/engine/score/process.ts";

// 규칙 파일에 바이브 대상 1(100%)이 남아 있으면 점수가 부풀려지므로 처리가 멈추고 규칙 화면이 막는다(J66).
// J69: SW(BA)는 바이브 대상이 아니다(J66을 되돌림). 반대로 비대상인데 1이 아니면(예: J66 때 저장한 SW(BA) 0.8) 바이브 없이 점수가 깎이므로 같은 방식으로 막는다
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const weights = (entries: Record<string, string>) => new Map(Object.entries(entries).map(([name, value]) => [name, Dec.parse(value)!]));
const codeOf = (run: () => unknown) => { try { run(); return null; } catch (error) { assert.ok(error instanceof ScoreError); return error.code; } };

test("SW(BA) 점수: 비대상이라 본진단 100%이고 바이브는 더하지 않는다 (81 → 81)", () => {
  const r = computeScore({ stdField: "SW(BA)", mainRaw: 81, vibeConverted: 14, hasBonusCert: false });
  assert.equal(r.isVibe, false);
  assert.equal(r.mainWeighted, 81);
  assert.ok(Math.abs(r.finalScore - 81) < 0.051, String(r.finalScore));
});

test("채점: 규칙에서 바이브 대상 직무의 가중치가 1이면 VIBE_WEIGHT_NOT_REDUCED로 멈춘다", () => {
  assert.equal(codeOf(() => ruleTrackWeight("AA", true, weights({ AA: "1" }))), "VIBE_WEIGHT_NOT_REDUCED");
  assert.equal(codeOf(() => ruleTrackWeight("SW(WEB)", true, weights({ "SW(WEB)": "1.0" }))), "VIBE_WEIGHT_NOT_REDUCED");
  assert.ok(ruleTrackWeight("AA", true, weights({ AA: "0.8" })).eq(Dec.parse("0.8")!));
  // 바이브 대상이 아니면 1이 정상이다
  assert.ok(ruleTrackWeight("PM", false, weights({ PM: "1" })).eq(Dec.fromInt(1)));
  assert.equal(codeOf(() => ruleTrackWeight("PM", false, weights({}))), "INVALID_RULES");
});

test("채점: 규칙에서 비대상 직무의 가중치가 1이 아니면 NON_VIBE_WEIGHT_REDUCED로 멈춘다 (J69, 옛 SW(BA) 0.8 저장본)", () => {
  assert.equal(codeOf(() => ruleTrackWeight("SW(BA)", false, weights({ "SW(BA)": "0.8" }))), "NON_VIBE_WEIGHT_REDUCED");
  assert.equal(codeOf(() => ruleTrackWeight("PM", false, weights({ PM: "0.5" }))), "NON_VIBE_WEIGHT_REDUCED");
  assert.ok(ruleTrackWeight("SW(BA)", false, weights({ "SW(BA)": "1.0" })).eq(Dec.fromInt(1)));
});

test("처리 실패 안내가 있다 (쉬운 말 · 규칙 화면에서 0.8로 고치라는 할 일)", () => {
  const reason = explainFailure("Failed", { error: "[VIBE_WEIGHT_NOT_REDUCED] SW(BA): ..." })!;
  assert.equal(reason.known, true);
  assert.match(reason.todo, /0\.8/);
  const nonVibe = explainFailure("Failed", { error: "[NON_VIBE_WEIGHT_REDUCED] SW(BA): ..." })!;
  assert.equal(nonVibe.known, true);
  assert.match(nonVibe.todo, /가중치를 1로/);
});

test("Python 처리도 같은 검사를 한다", () => {
  const source = read("../agents/certification-operations/behaviors/contoso-processing/scripts/process_inputs.py");
  assert.match(source, /require\(not \(is_vibe and rules\["weights"\]\[track\] == 1\), "VIBE_WEIGHT_NOT_REDUCED"/);
  assert.match(source, /require\(is_vibe or rules\["weights"\]\[track\] == 1, "NON_VIBE_WEIGHT_REDUCED"/);
});

const stored = (overrides: Record<string, number>): ScoreRules => ({ ...DEFAULT_RULES, rulesVersion: 4, weights: { ...DEFAULT_RULES.weights, ...overrides } });

test("규칙 검사: 바이브 대상 1을 찾되, 이미 저장된 버전은 계속 읽을 수 있다", () => {
  assert.deepEqual(vibeWeightProblems(DEFAULT_RULES), []);
  const oldVersion = stored({ AA: 1 });
  assert.deepEqual(vibeWeightProblems(oldVersion), ["AA"]);
  // validateRules는 저장본을 읽을 때도 쓰므로 여기서 막으면 규칙 화면 전체가 열리지 않는다
  assert.deepEqual(validateRules(oldVersion), []);
  assert.deepEqual(vibeWeightProblems(stored({ " AA ": 1, SW개발: 1, PM: 1 })).sort(), [" AA ", "SW개발"]);
});

test("규칙 검사: 비대상인데 1이 아닌 직무를 찾되(J66 때 저장한 SW(BA) 0.8), 저장본은 계속 읽을 수 있다 (J69)", () => {
  assert.deepEqual(nonVibeWeightProblems(DEFAULT_RULES), []);
  const j66Version = stored({ "SW(BA)": 0.8 });
  assert.deepEqual(nonVibeWeightProblems(j66Version), ["SW(BA)"]);
  assert.deepEqual(validateRules(j66Version), []);
  assert.deepEqual(nonVibeWeightProblems(stored({ AA: 0.8, PM: 1 })), []);
});

test("규칙 화면은 바이브 대상 1이 든 새 버전을 저장하지 않고, 저장본에 남아 있으면 알린다", () => {
  const page = read("../src/components/RulesPage.tsx");
  assert.match(page, /const fullVibeDraft = vibeWeightProblems\(next\)/);
  assert.match(page, /\.\.\.\(fullVibeDraft\.length \? \[/, "저장 단추를 끄는 problems에 들어가야 합니다");
  assert.match(page, /fullVibeSaved\.length > 0 && <section className="rules-missing-alert" role="alert">/);
  const data = read("../src/data/sharepoint.ts");
  assert.match(data, /const fullVibe = vibeWeightProblems\(rules\);\s*if \(fullVibe\.length\) throw/);
});

test("규칙 화면은 비대상 직무가 1이 아닌 새 버전을 저장하지 않고, 저장본(J66의 SW(BA) 0.8)에 남아 있으면 알린다 (J69)", () => {
  const page = read("../src/components/RulesPage.tsx");
  assert.match(page, /const reducedNonVibeDraft = nonVibeWeightProblems\(next\)/);
  assert.match(page, /\.\.\.\(reducedNonVibeDraft\.length \? \[/, "저장 단추를 끄는 problems에 들어가야 합니다");
  assert.match(page, /reducedNonVibeSaved\.length > 0 && <section className="rules-missing-alert" role="alert">/);
  const data = read("../src/data/sharepoint.ts");
  assert.match(data, /const reducedNonVibe = nonVibeWeightProblems\(rules\);\s*if \(reducedNonVibe\.length\) throw/);
});
