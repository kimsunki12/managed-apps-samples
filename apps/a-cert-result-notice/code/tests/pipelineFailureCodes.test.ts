import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { knownFailureCodes } from "../src/domain/failureReason.ts";

const runner = readFileSync(new URL("../src/pipeline/runner.ts", import.meta.url), "utf8");

// Run을 Failed로 끝내는 코드(기록되는 코드)만 뽑는다. 일시 중단(Warning 로그)은 실패 사유 표에 두지 않는다
const failureCodes = new Set<string>([
  ...[...runner.matchAll(/new PipelineFailure\(\s*"([A-Z][A-Z0-9_]+)"/g)].map(match => match[1]),
  ...[...runner.matchAll(/kind: "fail", failure: \{ code: "([A-Z][A-Z0-9_]+)"/g)].map(match => match[1]),
  ...[...runner.matchAll(/splitRunError\([^,]+,\s*"([A-Z][A-Z0-9_]+)"\)/g)].map(match => match[1]),
  ...[...runner.matchAll(/\? "([A-Z][A-Z0-9_]+)" : "([A-Z][A-Z0-9_]+)"/g)].flatMap(match => [match[1], match[2]]),
]);
const PAUSE_CODES = ["APP_CONNECTION_LOST", "APP_DIAGNOSIS_UNAVAILABLE"];

test("앱 처리 경로가 Run 실패로 기록하는 코드는 모두 화면용 사유가 있다", () => {
  assert.ok(failureCodes.size >= 8, `코드를 충분히 뽑지 못했습니다: ${[...failureCodes].join(", ")}`);
  const known = new Set(knownFailureCodes());
  assert.deepEqual([...failureCodes].filter(code => !known.has(code)).sort(), []);
});

test("일시 중단 코드는 실패 사유 표가 아니라 경고 로그로만 쓴다", () => {
  const known = new Set(knownFailureCodes());
  for (const code of PAUSE_CODES) {
    assert.ok(runner.includes(`"${code}"`), `${code}가 runner에서 사라졌습니다`);
    assert.equal(known.has(code), false, code);
    assert.equal(failureCodes.has(code), false, code);
  }
});
