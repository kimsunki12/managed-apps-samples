import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DEFAULT_RULES, describeRuleChanges, fromRulesDraft, rulesSaveRefusal, toRulesDraft } from "../src/data/rules.ts";

// Contoso 사이트에 /CONTOSO/_rules가 비어 있으면 처리가 「고정된 운영 규칙을 찾지 못했습니다」로 멈춘다.
// 저장 이력이 없을 때는 값을 바꾸지 않아도 기본값을 v1로 저장할 수 있어야 한다(처리 중 기본값 자동 사용은 하지 않는다)
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("저장 이력이 없으면 바꾼 값 없이도 기본값을 v1로 저장할 수 있다", () => {
  const next = fromRulesDraft(toRulesDraft(DEFAULT_RULES), DEFAULT_RULES.rulesVersion);
  const changes = describeRuleChanges(DEFAULT_RULES, next);
  assert.deepEqual(changes, []);
  assert.equal(rulesSaveRefusal(false, changes), null);
  assert.equal(DEFAULT_RULES.rulesVersion + 1, 1, "기본값 다음 버전이 v1이다");
});

test("저장 이력이 있으면 바꾼 값이 없는 저장은 지금처럼 막는다", () => {
  assert.equal(rulesSaveRefusal(true, []), "변경된 값이 없습니다.");
  assert.equal(rulesSaveRefusal(true, ["Expert 하한 90 → 91"]), null);
  assert.equal(rulesSaveRefusal(false, ["Expert 하한 90 → 91"]), null);
});

test("saveRules는 이력 유무로 거절 여부를 정하고, 사유·검증·바이브 검사는 그대로 둔다", () => {
  const data = read("../src/data/sharepoint.ts");
  const body = data.slice(data.indexOf("export async function saveRules"), data.indexOf("export async function uploadRun"));
  assert.match(body, /if \(!note\.trim\(\)\) throw new Error\("변경 사유를 입력하세요\."\)/);
  assert.match(body, /const errors = validateRules\(rules\);\s*if \(errors\.length\) throw/);
  assert.match(body, /const fullVibe = vibeWeightProblems\(rules\);\s*if \(fullVibe\.length\) throw/);
  assert.match(body, /rulesSaveRefusal\(history\.length > 0, describeRuleChanges\(latest, rules\)\)/);
  assert.doesNotMatch(body, /if \(!describeRuleChanges\(latest, rules\)\.length\) throw/);
});

test("규칙 화면은 이력이 없으면 안내를 보이고 「기본값으로 v1 저장」 단추를 켠다", () => {
  const page = read("../src/components/RulesPage.tsx");
  assert.match(page, /const firstSave = history !== null && history\.length === 0;/);
  assert.match(page, /"기본값으로 v1 저장"/);
  assert.match(page, /아직 저장된 규칙이 없어 처리를 시작할 수 없습니다/);
  assert.match(page, /!!rulesSaveRefusal\(!firstSave, changes\)/);
  assert.doesNotMatch(page, /!changes\.length \|\| !note\.trim\(\)/);
  assert.match(page, /!note\.trim\(\)\} onClick/, "변경 사유는 계속 필수");
  assert.doesNotMatch(page, /업로드 시 기본값\(원본 Excel의 기준표\)이 사용됩니다/);
});

test("처리 시작 오류는 관리 탭에서 v1로 저장하라고 안내하고, 기본값으로 넘어가지 않는다", () => {
  const start = read("../src/pipeline/startFromInbox.ts");
  assert.match(start, /관리 탭에서 규칙을 v1로 저장한 뒤 다시 시작하세요/);
  assert.doesNotMatch(start, /DEFAULT_RULES/);
});
