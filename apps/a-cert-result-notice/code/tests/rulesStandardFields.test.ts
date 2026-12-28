import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DEFAULT_RULES, defaultStandardWeight, defaultsFor, describeRuleChanges, fromRulesDraft, missingStandardFields,
  rulesFileText, toRulesDraft, validateRules, weightNamesInOrder, withStandardFieldWeights, type ScoreRules,
} from "../src/data/rules.ts";
import { STD_FIELD_ORDER } from "../src/domain/fields.ts";
import { VIBE_FIELDS } from "../src/domain/vibeFields.ts";

// Wave 3 T14: 규칙 화면에서 표준 분야명별 본진단 가중치를 채워 새 버전으로 저장한다.
// 처리는 규칙 파일이 붙으면 기준표의 모든 직무가 규칙에 있어야 해서(없으면 INVALID_RULES), 표준 이름 자료의 첫 처리가 옛 규칙에서 멈춘다.

const PROCESS_INPUTS = new URL("../agents/certification-operations/behaviors/contoso-processing/scripts/process_inputs.py", import.meta.url);
const RULES_PAGE = new URL("../src/components/RulesPage.tsx", import.meta.url);
const RULES_SOURCE = new URL("../src/data/rules.ts", import.meta.url);
const RULES_CSS = new URL("../src/components/rulesPage.css", import.meta.url);

/** 라이브에 이미 있는 v1처럼 표준 분야명이 아닌 옛 표기(SW개발)와 옛 값으로 저장된 규칙 */
const legacy = (): ScoreRules => ({
  rulesVersion: 1, gradeCuts: { Expert: 90, Advanced: 75, Basic: 60 },
  weights: { Cloud: 1, "SW개발": 0.7, AA: 0.8 }, certificateBonus: 3, scoreCap: 100, retentionYears: 2,
});
const LEGACY_MISSING = STD_FIELD_ORDER.filter((field) => field !== "Cloud" && field !== "AA");

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const inner of Object.values(value)) deepFreeze(inner);
    Object.freeze(value);
  }
  return value;
}

test("표준 분야명의 기본 가중치는 바이브 대상 0.8, 그 밖 1이다", () => {
  for (const field of STD_FIELD_ORDER) assert.equal(defaultStandardWeight(field), VIBE_FIELDS.includes(field) ? 0.8 : 1, field);
  // 바이브 대상의 표준 이름은 vibeFields.ts가 정하고, 모두 앱의 표준 분야명이어야 한다
  for (const field of VIBE_FIELDS) assert.ok(STD_FIELD_ORDER.includes(field), `${field}는 표준 기술분야명이 아닙니다`);
  assert.deepEqual(STD_FIELD_ORDER.filter((field) => defaultStandardWeight(field) === 0.8), ["SW(WEB)", "SW(APP)", "AA"]);
});

test("빠진 표준 분야명을 표준명 순서로 알려 준다", () => {
  assert.deepEqual(missingStandardFields(legacy()), LEGACY_MISSING);
  assert.equal(LEGACY_MISSING.length, 25);
  assert.deepEqual(missingStandardFields({ weights: {} }), STD_FIELD_ORDER);
  assert.deepEqual(missingStandardFields({ weights: Object.fromEntries(STD_FIELD_ORDER.map((field) => [field, 1])) }), []);
});

test("없는 이름만 기본값으로 채우고 저장된 값은 덮지 않는다", () => {
  const saved = deepFreeze({ ...legacy(), weights: { Cloud: 0.5, AA: 1, "SW(WEB)": 0.6, "SW개발": 0.7 } });
  const filled = withStandardFieldWeights(saved);
  // 저장된 값은 기본값과 달라도 그대로다
  assert.equal(filled.weights.Cloud, 0.5);
  assert.equal(filled.weights.AA, 1);
  assert.equal(filled.weights["SW(WEB)"], 0.6);
  assert.equal(filled.weights["SW개발"], 0.7);
  // 없던 이름만 기본값이다
  assert.equal(filled.weights["SW(APP)"], 0.8);
  assert.equal(filled.weights.PM, 1);
  assert.equal(filled.weights.DA, 1);
  assert.deepEqual(Object.keys(filled.weights), [...Object.keys(saved.weights), ...missingStandardFields(saved)]);
  assert.deepEqual(missingStandardFields(filled), []);
  // 가중치 밖의 값은 건드리지 않는다
  assert.deepEqual({ ...filled, weights: {} }, { ...saved, weights: {} });
});

test("기존 이름은 지우지 않는다 (SW개발·Cloud 같은 옛 표기와 알 수 없는 이름 모두)", () => {
  const saved = { ...legacy(), weights: { Cloud: 1, "SW개발": 0.7, AA: 0.8, "알 수 없는 이름": 0.9 } };
  const filled = withStandardFieldWeights(saved);
  for (const [name, value] of Object.entries(saved.weights)) assert.equal(filled.weights[name], value, name);
  assert.deepEqual(Object.keys(filled.weights).sort(), [...new Set([...STD_FIELD_ORDER, "SW개발", "알 수 없는 이름"])].sort());
});

test("두 번 채워도 같다", () => {
  const once = withStandardFieldWeights(legacy());
  const twice = withStandardFieldWeights(once);
  assert.deepEqual(twice, once);
  assert.equal(twice, once);
  assert.equal(withStandardFieldWeights(DEFAULT_RULES), DEFAULT_RULES);
  assert.deepEqual(toRulesDraft(fromRulesDraft(toRulesDraft(legacy()), 1)), toRulesDraft(legacy()));
});

test("채워도 입력한 규칙은 바뀌지 않는다", () => {
  const saved = deepFreeze(legacy());
  const filled = withStandardFieldWeights(saved);
  assert.notEqual(filled, saved);
  assert.notEqual(filled.weights, saved.weights);
  assert.deepEqual(saved, legacy());
});

test("변경 목록에 「SW(WEB) 가중치 없음 → 0.8」처럼 채운 이름이 나온다", () => {
  const before = legacy();
  const changes = describeRuleChanges(before, withStandardFieldWeights(before));
  assert.equal(changes.length, LEGACY_MISSING.length);
  assert.ok(changes.includes("SW(WEB) 가중치 없음 → 0.8"));
  assert.ok(changes.includes("SW(APP) 가중치 없음 → 0.8"));
  assert.ok(changes.includes("PM 가중치 없음 → 1"));
  assert.ok(changes.every((line) => /^.+ 가중치 없음 → (0\.8|1)$/.test(line)), changes.join("\n"));
  assert.deepEqual(describeRuleChanges(withStandardFieldWeights(before), withStandardFieldWeights(before)), []);
});

test("규칙 화면의 흐름: 채운 초안은 변경이 있고, 사유만 쓰면 모든 표준 이름이 든 새 버전이 된다 (승인 대기 ①)", () => {
  const saved = legacy();
  const draft = toRulesDraft(saved);
  // 화면이 처음 열릴 때: 저장된 규칙과 견주면 채운 이름이 변경이다 → 사유만 쓰면 저장 버튼이 켜진다
  const opened = fromRulesDraft(draft, saved.rulesVersion);
  assert.deepEqual(validateRules(opened), []);
  assert.equal(describeRuleChanges(saved, opened).length, LEGACY_MISSING.length);
  // 운영자가 옛 값(SW개발 0.7 · 가산점 3)을 Contoso 값으로 고친다
  draft.weights["SW개발"] = "0.8";
  draft.certificateBonus = "5";
  const edited = fromRulesDraft(draft, saved.rulesVersion);
  const changes = describeRuleChanges(saved, edited);
  assert.equal(changes.length, LEGACY_MISSING.length + 2);
  assert.ok(changes.includes("SW개발 가중치 0.7 → 0.8"));
  assert.ok(changes.includes("자격증 가산점 3 → 5"));
  // saveRules가 하는 것과 같게 버전만 올려 파일 본문을 만든다
  const file = JSON.parse(rulesFileText({ ...edited, rulesVersion: saved.rulesVersion + 1 }));
  assert.equal(file.rulesVersion, 2);
  for (const field of STD_FIELD_ORDER) assert.equal(typeof file.weights[field], "number", field);
  assert.equal(file.weights["SW(WEB)"], 0.8);
  assert.equal(file.weights["SW개발"], 0.8);
  assert.equal(file.weights.Cloud, 1);
  assert.equal(file.certificateBonus, 5);
  assert.deepEqual(missingStandardFields(file), []);
});

test("규칙 기본값은 모든 표준 분야명을 담고 옛 표기도 지우지 않는다", () => {
  assert.deepEqual(missingStandardFields(DEFAULT_RULES), []);
  assert.deepEqual(validateRules(DEFAULT_RULES), []);
  assert.equal(DEFAULT_RULES.weights.Cloud, 1);
  for (const field of VIBE_FIELDS) assert.equal(DEFAULT_RULES.weights[field], 0.8, field);
  assert.equal(DEFAULT_RULES.weights["SW개발"], 0.8);
  assert.equal(Object.keys(DEFAULT_RULES.weights).length, STD_FIELD_ORDER.length + 1);
});

test("표준 이름 목록 = 초안 키 (저장된 이름은 뒤에 그대로)", () => {
  for (const rules of [legacy(), DEFAULT_RULES, { ...legacy(), weights: { PM: 0.9 } }]) {
    const draft = toRulesDraft(rules);
    const names = weightNamesInOrder(draft.weights);
    assert.deepEqual(names.standard, STD_FIELD_ORDER);
    assert.deepEqual(names.other, Object.keys(rules.weights).filter((name) => !STD_FIELD_ORDER.includes(name)));
    assert.deepEqual(Object.keys(draft.weights).sort(), [...new Set([...STD_FIELD_ORDER, ...Object.keys(rules.weights)])].sort());
    for (const value of Object.values(draft.weights)) assert.equal(typeof value, "string");
  }
  assert.deepEqual(weightNamesInOrder(toRulesDraft(legacy()).weights).other, ["SW개발"]);
  assert.equal(toRulesDraft({ ...legacy(), weights: { PM: 0.9 } }).weights.PM, "0.9");
});

test("입력칸 순서: 표준명은 표준명 순서로, 그 밖은 들어온 순서로", () => {
  const names = weightNamesInOrder({ Zeta: 1, N: 1, "N/W": 1, Cloud: 1, "SW(WEB)": 1, Alpha: 1, "SW개발": 1 });
  assert.deepEqual(names.standard, ["SW(WEB)", "Cloud", "N/W"]);
  assert.deepEqual(names.other, ["Zeta", "N", "Alpha", "SW개발"]);
});

test("초안 → 규칙 변환은 칸의 글자를 숫자로 바꾼다", () => {
  const draft = toRulesDraft(legacy());
  assert.deepEqual(fromRulesDraft(draft, 1), withStandardFieldWeights(legacy()));
  draft.weights.PM = "0.75";
  draft.Expert = "92";
  const rules = fromRulesDraft(draft, 7);
  assert.equal(rules.rulesVersion, 7);
  assert.equal(rules.weights.PM, 0.75);
  assert.equal(rules.gradeCuts.Expert, 92);
});

test("가중치 범위 검증은 그대로다: 0 초과 1 이하", () => {
  const MESSAGE = "직무별 본진단 가중치는 0 초과 1 이하여야 합니다.";
  const check = (name: string, value: string) => {
    const draft = toRulesDraft(legacy());
    draft.weights[name] = value;
    return validateRules(fromRulesDraft(draft, 1));
  };
  for (const bad of ["0", "-0.1", "1.01", "2", "", "abc"]) assert.deepEqual(check("SW(WEB)", bad), [MESSAGE], `SW(WEB)=${JSON.stringify(bad)}`);
  for (const good of ["0.05", "0.8", "1"]) assert.deepEqual(check("SW(WEB)", good), [], `SW(WEB)=${good}`);
  // 채운 기본값도 같은 검증을 받는다 (옛 이름 칸도 마찬가지)
  assert.deepEqual(check("PM", "1.5"), [MESSAGE]);
  assert.deepEqual(check("SW개발", "0"), [MESSAGE]);
  assert.deepEqual(validateRules(withStandardFieldWeights(legacy())), []);
});

test("처리와 같은 기준으로 이름을 견준다: NFKC로 같아지거나 앞뒤 공백만 다르면 있는 것으로 본다", () => {
  const saved = { ...legacy(), weights: { "SW（WEB）": 0.9, "SW(APP) ": 0.85, AA: 0.8 } };
  const missing = missingStandardFields(saved);
  assert.ok(!missing.includes("SW(WEB)"));
  assert.ok(!missing.includes("SW(APP)"));
  const filled = withStandardFieldWeights(saved);
  assert.equal(filled.weights["SW(WEB)"], undefined);
  assert.equal(filled.weights["SW(APP)"], undefined);
  assert.equal(filled.weights["SW（WEB）"], 0.9);
  assert.equal(Object.keys(filled.weights).length, Object.keys(saved.weights).length + missing.length);
});

test("처리 쪽 원문: 규칙이 붙으면 기준표의 모든 직무가 규칙에 있어야 하고, 규칙 이름은 NFKC·공백 정리로 읽는다", () => {
  const source = readFileSync(PROCESS_INPUTS, "utf8");
  assert.match(source, /require\(track in rules\["weights"\], "INVALID_RULES", f"\{track\}: 규칙에 가중치가 없습니다\."\)/);
  assert.match(source, /parsed_weights\[text\(track\)\] = weight/);
  assert.match(source, /def text\(value\):\s+return unicodedata\.normalize\("NFKC", str\(value if value is not None else ""\)\)\.strip\(\)/);
});

test("첫 저장본은 그 버전에 있는 이름만 기본값과 견준다 (채움 이전 버전이 「→ 없음」으로 줄줄이 나오지 않는다)", () => {
  assert.deepEqual(describeRuleChanges(defaultsFor(legacy()), legacy()), ["SW개발 가중치 0.8 → 0.7", "자격증 가산점 5 → 3"]);
  assert.deepEqual(describeRuleChanges(defaultsFor(DEFAULT_RULES), DEFAULT_RULES), []);
  const extra = { ...legacy(), weights: { ...legacy().weights, "알 수 없는 이름": 0.9 } };
  assert.ok(describeRuleChanges(defaultsFor(extra), extra).includes("알 수 없는 이름 가중치 없음 → 0.9"));
  assert.ok(!describeRuleChanges(defaultsFor(legacy()), legacy()).some((line) => line.includes("→ 없음")));
});

test("규칙 화면 배선: 초안은 항상 채워서 만들고, 변경은 저장된 규칙과 견준다", () => {
  const page = readFileSync(RULES_PAGE, "utf8");
  assert.match(page, /useState<RulesDraft>\(toRulesDraft\(DEFAULT_RULES\)\)/);
  assert.match(page, /setDraft\(toRulesDraft\(rows\[0\]\?\.rules \?\? DEFAULT_RULES\)\)/);
  assert.match(page, /setDraft\(toRulesDraft\(current\)\)\}>되돌리기/);
  assert.match(page, /const next = fromRulesDraft\(draft, current\.rulesVersion\)/);
  assert.match(page, /const changes = describeRuleChanges\(current, next\)/);
  // 입력칸은 초안 키에서 나온다 (예전처럼 저장된 키만 그리지 않는다)
  assert.match(page, /weightNamesInOrder\(draft\.weights\)/);
  assert.match(page, /names\.standard\.map\(weightInput\)/);
  assert.match(page, /names\.other\.map\(weightInput\)/);
  assert.doesNotMatch(page, /Object\.keys\(draft\.weights\)/);
  // 가중치 묶음 뒤의 가산점 · 상한 · 유지 기간은 별도 제목으로 갈라 옛 이름 묶음의 일부처럼 보이지 않게 한다
  assert.match(page, /<h3 className="rules-weights-head">가산점 · 점수 상한 · 등급 유지 기간<\/h3>/);
  // 첫 저장본의 변경 이력은 채움 이전 기준으로 견준다
  assert.match(page, /history\[i \+ 1\]\?\.rules \?\? defaultsFor\(r\.rules\)/);
  assert.match(page, /import "\.\/rulesPage\.css"/);
});

test("규칙 화면 안내: 저장된 규칙에 표준 이름이 빠졌으면 개수와 멈춘다는 점을 눈에 띄게 알린다", () => {
  const page = readFileSync(RULES_PAGE, "utf8");
  // 저장된 규칙이 있을 때만(이력이 있을 때만) 센다: 이력이 없으면 규칙 파일이 붙지 않아 처리가 멈추지 않는다
  assert.match(page, /const missing = history\?\.length \? missingStandardFields\(current\) : \[\]/);
  assert.match(page, /missing\.length > 0 && <section className="rules-missing-alert" role="alert">/);
  assert.match(page, /표준 분야명 \{missing\.length\}개의 가중치가 없습니다/);
  assert.match(page, /\{missing\.join\(" · "\)\}/);
  assert.match(page, /INVALID_RULES/);
  assert.match(page, /처리가 끝나지 않습니다/);
  assert.match(page, /새 버전으로 저장/);
  // 「기본값으로 채움」 표시는 저장된 규칙에 없던 이름에만 붙는다
  assert.match(page, /filled\.has\(track\) && <em className="rules-filled-tag">기본값으로 채움<\/em>/);
  const css = readFileSync(RULES_CSS, "utf8");
  for (const name of ["rules-missing-alert", "rules-filled-tag", "rules-weights-head", "rules-weights-help", "rules-weight-name"]) assert.ok(css.includes(`.${name}`), name);
  // 이름이 한 줄이든 두 줄이든 같은 행의 입력칸이 같은 높이에 놓이도록 입력칸을 칸 아래로 붙인다
  assert.match(page, /<label key=\{track\} className="rules-weight">/);
  assert.match(css, /\.rules-weight input\s*\{\s*margin-top:\s*auto/);
});

test("rules.ts의 바이브 대상 주석은 처리의 실제 기본값(SW(WEB)·SW(APP)·AA)을 말한다", () => {
  const source = readFileSync(RULES_SOURCE, "utf8");
  assert.doesNotMatch(source, /DEFAULT_VIBE_TRACKS\(SW개발, AA\)/);
  assert.match(source, /SW\(WEB\)·SW\(APP\)·AA\(DEFAULT_VIBE_TRACKS\)/);
});
