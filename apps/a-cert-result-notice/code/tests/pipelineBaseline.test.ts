import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { BASELINE_CASES, baselineAvailable, runBaselineCase, type Explained } from "./support/baselineReplay.ts";

// 기준(기존 Python) 결과와 파일 단위로 같아야 통과한다. 기준 자료(저장소 밖)가 없으면 건너뛴다.
// 진단은 기록된 진단을 그대로 돌려주는 가짜 에이전트가 맡는다(문장은 AI가 쓰므로 대조에서는 고정 입력).
// 같지 않은 파일은 기준 자료 쪽 원인으로 설명되는 것만 허용하고, 그 목록을 사례마다 여기에 못 박는다(새 불일치가 생기면 실패).
// QA처럼 실제 결과 파일 55세트(2026-11-03)로 변환 대상이 된 분야의 신청 X 사람은 이제 그 분야 묶음에만 실린다(target-fields-widened)
const WIDENED: Explained = { name: "common.p01.json", kind: "target-fields-widened" };
const KNOWN: Record<string, Explained[]> = {
  "30명": [WIDENED],
  // 기준에서 에이전트가 두 구간의 evidenceQuestionKeys 순서를 바꿔 적었다(집합은 같음). 앱은 근거 목록의 정해진 순서로 조립한다
  "100명": [
    // 두 구간의 meta는 inputHash도 함께 바뀌어 meta-of-widened로 설명된다
    { name: "c006.a1.diag.p01.json", kind: "evidence-order" },
    { name: "c010.a2.diag.p01.json", kind: "evidence-order" },
    WIDENED,
  ],
  // 기준 색인에 diag 파일의 sha256이 두 글자 틀리게 적혀 있다(기준 폴더의 파일·meta는 앱과 같다)
  "P10 100명": [{ name: "c001.a1.diag.p01.json", kind: "index-sha-typo" }, WIDENED],
};
const byName = (a: Explained, b: Explained) => a.name.localeCompare(b.name);

// 결정기록 J69: SW(BA)는 바이브 대상이 아니다. BA 11명 기준은 Contoso 10/19 「BA 데이터를 바이브 대상으로 가정해 1차 개발」에 따라
// SW(BA)를 바이브 대상(규칙 가중치 0.8)으로 만든 결과라 파일 단위로 같을 수 없다. 대신 배포 뒤 상황을 그대로 시험한다:
// 그때 저장한 규칙(SW(BA) 0.8)으로는 NON_VIBE_WEIGHT_REDUCED로 멈추고, SW(BA)를 1(100%)로 고친 규칙으로는 끝까지 처리된다
const NOT_VIBE_ANY_MORE = new Set(["BA 11명"]);

for (const item of BASELINE_CASES.filter(entry => NOT_VIBE_ANY_MORE.has(entry.id))) {
  const available = baselineAvailable(item);
  test(`기준 대조 ${item.id}(${item.batchKey}): J66 때 규칙(SW(BA) 0.8)은 멈추고, SW(BA) 100%로 고친 규칙은 끝까지 처리된다 (J69)`, { skip: available.ok ? false : (available as { reason: string }).reason }, async () => {
    const stopped = await runBaselineCase(item);
    assert.equal(stopped.outcome.status, "failed", JSON.stringify(stopped.outcome));
    assert.equal((stopped.outcome as { failure?: { code?: string } }).failure?.code, "NON_VIBE_WEIGHT_REDUCED", JSON.stringify(stopped.outcome));
    const rules = JSON.parse(readFileSync(join(item.resultsDir, "contoso-rules.json.bin"), "utf8"));
    assert.equal(rules.weights["SW(BA)"], 0.8, "기준 규칙은 J66 때처럼 SW(BA) 0.8이어야 이 시험이 뜻이 있습니다");
    rules.weights["SW(BA)"] = 1;
    const fixed = await runBaselineCase(item, { rulesBytes: new TextEncoder().encode(JSON.stringify(rules)) });
    assert.equal(fixed.outcome.status, "published", JSON.stringify(fixed.outcome));
  });
}

for (const item of BASELINE_CASES.filter(entry => !NOT_VIBE_ANY_MORE.has(entry.id))) {
  const available = baselineAvailable(item);
  test(`기준 대조 ${item.id}(${item.batchKey}): 앱 안 처리 결과가 기존 결과와 파일 단위로 같다`, { skip: available.ok ? false : (available as { reason: string }).reason }, async () => {
    const run = await runBaselineCase(item);
    assert.equal(run.outcome.status, "published", JSON.stringify(run.outcome));
    assert.equal(run.calls.retries, 0, "문장 점검에 걸려 다시 묻는 요청이 없어야 합니다");
    assert.deepEqual(run.unexplained, [], "색인이 가리키는 파일 중 크기·sha256이 다르고 기준 자료 쪽 원인으로도 설명되지 않는 것");
    const widenedMeta = run.explained.filter(entry => entry.kind === "meta-of-widened");
    assert.ok(widenedMeta.every(entry => /^c\d+\.a\d+\.meta\.json$/.test(entry.name)), "분야가 넓어져 바뀌는 것은 meta뿐이어야 합니다");
    // 실제 인사 파일(11/3)에 Case 판정 재료 열이 있어 사람 · 공통 파일에 판정 재료 키만 더해진 것(그 키를 빼면 기준과 같다)
    const judging = run.explained.filter(entry => entry.kind === "judging-columns-added");
    assert.ok(judging.every(entry => /^(c\d+\.a\d+\.people|common)\.p\d+\.json$/.test(entry.name)), "판정 재료가 더해지는 것은 사람 · 공통 파일뿐이어야 합니다");
    // J98: 기준 인사 파일에 가점 두 열을 붙여 넣어(기준이 인정한 자격증) 돌린다. 사람 파일의 자격증 목록만 J98 모양(인정 자격증 · 취득일 없음)으로 바뀐다
    const certShape = run.explained.filter(entry => entry.kind === "cert-bonus-columns");
    assert.ok(certShape.every(entry => /^c\d+\.a\d+\.people\.p\d+\.json$/.test(entry.name)), "J98 자격증 모양이 바뀌는 것은 사람 파일뿐이어야 합니다");
    const listed = run.explained.filter(entry => entry.kind !== "meta-of-widened" && entry.kind !== "judging-columns-added" && entry.kind !== "cert-bonus-columns");
    assert.deepEqual([...listed].sort(byName), [...(KNOWN[item.id] ?? [])].sort(byName), "설명되는 불일치가 알려진 목록과 같아야 합니다");
    assert.ok(run.expectedCount >= 8, `비교한 파일 수 ${run.expectedCount}`);
    const derived = KNOWN[item.id]?.includes(WIDENED) || judging.length > 0 || certShape.length > 0;
    assert.equal(derived ? run.planExplained : run.planIdentical, true, "plan.json이 기준과 바이트까지 같아야 합니다(분야가 넓어지거나 판정 재료가 더해진 사례는 이어지는 값만 다를 수 있음)");
    assert.equal(run.indexExplained, true, "result-index.json이 기준과 같아야 합니다(설명되는 파일의 sha256 항목만 다를 수 있음)");
    if (!KNOWN[item.id] && !judging.length && !certShape.length) assert.equal(run.indexIdentical, true, "알려진 불일치가 없는 사례는 색인이 바이트까지 같아야 합니다");
  });
}
