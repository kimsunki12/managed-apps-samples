import { appSource } from "./appSource.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CHUNK_RETRIES_EXHAUSTED_CODE, chunkRetryNotice, processingProgress } from "../src/data/processingProgress.ts";
import type { Run, Snapshot } from "../src/data/sharepoint.ts";

// B′ 부분 실패 정책 (B): 한 구간이 재시도를 다 써도 부모 실행은 Running으로 남고, RunError가 [CHUNK_RETRIES_EXHAUSTED]로 시작한다.
// 「처리 중」 카드는 이때 코드를 뺀 RunError 문구를 맨 위 경고로 그대로 보여 준다. 새 업로드 잠금과 취소는 바뀌지 않는다.
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const run = (status: Run["status"], error: string, extra: Partial<Run> = {}): Run => ({
  id: 1, runId: "parent-run", status, step: 2, error, manifest: [], ...extra,
});
const BODY = "구간 3, 7을 끝내지 못해 기다리고 있습니다. 끝난 구간은 안전합니다. 해당 구간 행의 Status를 Queued로 바꾸면 그 구간만 다시 처리합니다";
const SAMPLE = `[CHUNK_RETRIES_EXHAUSTED] ${BODY}`;
const OLD_NEXT = "이 화면을 닫아도 서버 처리는 계속됩니다. 완료 전에는 새 파일을 올리지 마세요.";
const sentence = (chunks: number[]) => `구간 ${chunks.join(", ")}을 끝내지 못해 기다리고 있습니다. 끝난 구간은 안전합니다. 해당 구간 행의 Status를 Queued로 바꾸면 그 구간만 다시 처리합니다`;
const log = (code: string): Snapshot["logs"][number] => ({
  time: "2026-10-19T00:00:00Z", agent: "Step 4", action: `Info · ${code}`, detail: "", status: "done",
});

test("부모가 Running이고 RunError가 [CHUNK_RETRIES_EXHAUSTED]로 시작하면 코드만 뺀 문구를 그대로 돌려준다", () => {
  assert.equal(CHUNK_RETRIES_EXHAUSTED_CODE, "[CHUNK_RETRIES_EXHAUSTED]");
  const notice = chunkRetryNotice(run("Running", SAMPLE));
  assert.equal(notice, BODY);
  assert.doesNotMatch(notice!, /CHUNK_RETRIES_EXHAUSTED|\[|\]/);
});

test("Running이 아니면 경고를 만들지 않는다 — Failed는 실패 안내 카드의 몫이고, 취소·검수 단계에는 해당 없다", () => {
  for (const status of ["Uploaded", "Queued", "CancelRequested", "Cancelled", "AwaitingReview", "Completed", "Failed"] as const) {
    assert.equal(chunkRetryNotice(run(status, SAMPLE)), null, status);
  }
  assert.equal(chunkRetryNotice(null), null);
  assert.equal(chunkRetryNotice(undefined), null);
});

test("코드가 맨 앞에 정확히 있을 때만 경고한다 — 다른 코드 · 빈 값 · 중간에 낀 코드 · 대소문자 · 괄호 빠짐은 경고가 아니다", () => {
  for (const error of [
    "", "   ", "\n", "[REVIEW_LIMIT_EXCEEDED] 검수 대상이 너무 많습니다", "UNMATCHED_EMPLOYEE_EMAIL",
    `구간 3 실패 ${SAMPLE}`, "[chunk_retries_exhausted] 소문자", "CHUNK_RETRIES_EXHAUSTED 괄호 없음", "[CHUNK_RETRIES_EXHAUSTED 닫는 괄호 없음",
    "[CHUNK_RETRIES_EXHAUSTED_V2] 다른 코드", "[CHUNK_RETRIES] 짧은 코드",
  ]) assert.equal(chunkRetryNotice(run("Running", error)), null, JSON.stringify(error));
});

test("앞쪽 공백 · BOM · 줄바꿈은 무시하고, 코드 바로 뒤에 공백이 없어도 문구를 찾는다", () => {
  assert.equal(chunkRetryNotice(run("Running", `\uFEFF  \n${SAMPLE}`)), BODY);
  assert.equal(chunkRetryNotice(run("Running", `[CHUNK_RETRIES_EXHAUSTED]${BODY}`)), BODY);
  assert.equal(chunkRetryNotice(run("Running", `[CHUNK_RETRIES_EXHAUSTED]\n\n  ${BODY}\n  `)), BODY);
});

test("줄바꿈은 보존한다 — CRLF · CR는 LF로 통일하고 맨 끝의 공백만 다듬는다", () => {
  assert.equal(chunkRetryNotice(run("Running", "[CHUNK_RETRIES_EXHAUSTED] 구간 3: 실패\r\n구간 7: 실패\r\n   ")), "구간 3: 실패\n구간 7: 실패");
  assert.equal(chunkRetryNotice(run("Running", "[CHUNK_RETRIES_EXHAUSTED] 첫 줄\r둘째 줄")), "첫 줄\n둘째 줄");
  assert.equal(chunkRetryNotice(run("Running", "[CHUNK_RETRIES_EXHAUSTED] 첫 줄\n\n셋째 줄")), "첫 줄\n\n셋째 줄");
});

test("코드만 있고 문구가 없어도 경고를 숨기지 않는다 — 원본 오류를 보라는 안내를 대신 보여 준다", () => {
  for (const error of ["[CHUNK_RETRIES_EXHAUSTED]", "[CHUNK_RETRIES_EXHAUSTED]   ", "  [CHUNK_RETRIES_EXHAUSTED]\r\n\r\n"]) {
    const notice = chunkRetryNotice(run("Running", error));
    assert.ok(notice, JSON.stringify(error));
    assert.match(notice!, /원본 오류/);
    assert.doesNotMatch(notice!, /CHUNK_RETRIES_EXHAUSTED/);
  }
});

test("구간이 많아도(20개 · 1,000개 · 아주 긴 문구) 글자를 자르거나 빼지 않는다", () => {
  for (const count of [1, 20, 1000]) {
    const body = sentence(Array.from({ length: count }, (_, i) => i + 1));
    assert.equal(chunkRetryNotice(run("Running", `[CHUNK_RETRIES_EXHAUSTED] ${body}`)), body, `${count}개`);
  }
  const long = `${"가".repeat(20_000)} 끝`;
  assert.equal(chunkRetryNotice(run("Running", `[CHUNK_RETRIES_EXHAUSTED] ${long}`)), long);
  const lines = Array.from({ length: 20 }, (_, i) => `구간 ${i + 1}: 3번 모두 실패 (원인 확인 필요)`);
  const multiline = chunkRetryNotice(run("Running", `[CHUNK_RETRIES_EXHAUSTED]\n${lines.join("\n")}`))!;
  assert.deepEqual(multiline.split("\n"), lines);
});

test("지금 할 일은 경고 상태에서만 바뀌고, 제목 · 설명 · 단계 · 색조는 그대로다", () => {
  for (const logs of [[], [log("DETERMINISTIC_PROCESSING_COMPLETED")], [log("PREPARED_ARTIFACTS_VERIFIED")]]) {
    const plain = processingProgress(run("Running", ""), logs);
    const waiting = processingProgress(run("Running", SAMPLE), logs);
    assert.equal(plain.next, OLD_NEXT);
    assert.match(waiting.next, /위 경고/);
    assert.doesNotMatch(waiting.next, /서버 처리는 계속됩니다/);
    assert.match(waiting.next, /새 파일을 올리지 마세요/);
    assert.deepEqual({ ...waiting, next: "" }, { ...plain, next: "" });
    assert.equal(waiting.tone, "working");
  }
  for (const error of ["[REVIEW_LIMIT_EXCEEDED] x", "UserAssertionExpired", "임의의 오류"]) {
    assert.equal(processingProgress(run("Running", error), []).next, OLD_NEXT, error);
  }
  assert.equal(processingProgress(run("Queued", SAMPLE), []).next, "자동으로 시작됩니다. 같은 파일을 다시 올리지 마세요.");
  assert.equal(processingProgress(run("CancelRequested", SAMPLE), []).next.includes("위 경고"), false);
});

test("새 업로드 잠금은 이 경고에 기대지 않는다 — 잠금 코드는 RunError 문구를 보지 않는다", () => {
  const sharepoint = read("../src/data/sharepoint.ts");
  const guard = /if \(\["Uploaded", "Queued", "Running", "CancelRequested"\]\.includes\(pending\.status\)\) throw new Error\("이 회차의 진행 중인 실행이 있습니다\."\);/g;
  assert.equal((sharepoint.match(guard) ?? []).length, 2, "새 업로드 시작 · 재업로드 두 곳의 잠금이 그대로여야 한다");
  for (const file of ["../src/data/sharepoint.ts", "../src/App.tsx"]) {
    assert.doesNotMatch(read(file), /CHUNK_RETRIES_EXHAUSTED|chunkRetryNotice/, `${file}는 구간 재시도 경고를 몰라야 한다`);
  }
  assert.doesNotMatch(appSource(), /CHUNK_RETRIES_EXHAUSTED|chunkRetryNotice/, "탭 화면(src/screens/)도 구간 재시도 경고를 몰라야 한다");
});

test("RunError는 읽을 때 글자 수를 자르지 않고 그대로 가져온다", () => {
  assert.match(read("../src/data/sharepoint.ts"), /error: typeof row\.RunError === "string" \? row\.RunError : "",/);
});

test("카드 맨 위에 경고로 보인다 — 위쪽 줄 바로 아래 · 요약보다 앞 · 업로드 중에는 안 보임 · 코드 글자는 화면에 쓰지 않음", () => {
  const card = read("../src/components/ProcessingStatus.tsx");
  assert.match(card, /import \{[^}]*\bchunkRetryNotice\b[^}]*\} from "\.\.\/data\/processingProgress";/);
  assert.match(card, /const chunkWait = uploading \? null : chunkRetryNotice\(run\);/);
  assert.match(card, /\{chunkWait !== null && <div className="processing-chunk-wait" role="alert">\s*<strong>[^<]+<\/strong>\s*<p>\{chunkWait\}<\/p>\s*<\/div>\}/);
  const at = (needle: string) => { const i = card.indexOf(needle); assert.ok(i >= 0, needle); return i; };
  assert.ok(at('className="processing-topline"') < at('className="processing-chunk-wait"'));
  assert.ok(at('className="processing-chunk-wait"') < at('className="processing-summary"'));
  assert.ok(at('className="processing-chunk-wait"') < at("<FailureReason"));
  assert.ok(at('className="processing-chunk-wait"') < at('className="processing-stages"'));
  assert.doesNotMatch(card, /CHUNK_RETRIES_EXHAUSTED/);
  assert.match(card, /<dt>원본 오류<\/dt>/, "접힌 오류 상세의 원본 오류는 그대로 둔다");
});

test("경고 칸은 길어도 잘리지 않고 줄바꿈이 보이며, 글자 대비가 4.5 이상이다", () => {
  const css = read("../src/styles.css");
  const body = (selector: string) => {
    const escaped = selector.replace(/[.\\[\]()]/g, "\\$&");
    const match = css.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`));
    assert.ok(match, `${selector} 규칙이 있어야 한다`);
    return match![1];
  };
  const box = body(".processing-chunk-wait");
  const text = body(".processing-chunk-wait p");
  const title = body(".processing-chunk-wait strong");
  assert.match(text, /white-space:\s*pre-wrap/);
  assert.match(text, /overflow-wrap:\s*anywhere/);
  assert.match(text, /word-break:\s*keep-all/, "한글 낱말 가운데서 줄이 바뀌지 않게 한다");
  for (const part of [box, text, title]) {
    assert.doesNotMatch(part, /max-height|overflow:|text-overflow|line-clamp|(?:^|[;\s])height:/, "글자를 자르는 속성이 없어야 한다");
    assert.doesNotMatch(part, /var\(|--/, "새 색 변수를 만들지 않는다");
  }
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map(v => v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const hex = (declarations: string, property: string) => {
    const match = declarations.match(new RegExp(`(?:^|[;\\s])${property}\\s*:\\s*(#[0-9a-fA-F]{6})`));
    assert.ok(match, `${property} 색이 있어야 한다`);
    return match![1];
  };
  const [light, dark] = [luminance(hex(box, "background")), luminance(hex(box, "color"))].sort((a, b) => b - a);
  assert.ok((light + 0.05) / (dark + 0.05) >= 4.5, "경고 글자 대비");
});
