// 검토 B#6: SharePoint 커넥터 요청의 429 · 503 재시도 규칙 (src/domain/httpRetry.ts)
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BASE_DELAY_MS, MAX_WAIT_MS, RETRY_LIMIT, retryAfterMs, retryKind, sendWithRetry, throttleOf } from "../src/domain/httpRetry.ts";

const LIST = "_api/web/lists/getbytitle('CONTOSO_Diagnostics')/items";
const GET = { method: "GET", uri: `${LIST}?$top=10` };
const MERGE = { method: "POST", uri: `${LIST}(3)`, headers: { "IF-MATCH": '"4"', "X-HTTP-Method": "MERGE" } };
const CREATE = { method: "POST", uri: LIST, headers: { Accept: "application/json" } };
const ok = { success: true, data: { statusCode: 200, body: { value: [] } } };
const throttled = (statusCode: number, headers: Record<string, string> = {}) => ({ success: true, data: { statusCode, headers, body: {} } });

function scripted(results: unknown[]) {
  const waits: number[] = [];
  let calls = 0;
  return {
    waits, get calls() { return calls; },
    send: async () => results[Math.min(calls++, results.length - 1)],
    options: { sleep: async (ms: number) => { waits.push(ms); }, now: () => Date.parse("2026-11-05T00:00:00Z") },
  };
}

test("다시 보내도 되는 요청: GET · IF-MATCH MERGE · 목록 새 항목 POST. 그 밖은 다시 보내지 않는다", () => {
  assert.equal(retryKind(GET), "read");
  assert.equal(retryKind(MERGE), "merge");
  assert.equal(retryKind({ method: "post", uri: LIST, headers: { "x-http-method": "merge", "if-match": "*" } }), "merge");
  assert.equal(retryKind(CREATE), "create");
  assert.equal(retryKind({ ...CREATE, uri: `/sites/hr/${LIST}` }), "create");
  assert.equal(retryKind({ method: "POST", uri: `${LIST}(3)`, headers: { "X-HTTP-Method": "MERGE" } }), null, "IF-MATCH 없는 MERGE");
  assert.equal(retryKind({ method: "POST", uri: `${LIST}(3)`, headers: { "IF-MATCH": "*", "X-HTTP-Method": "DELETE" } }), null);
  assert.equal(retryKind({ method: "POST", uri: "_api/web/GetFolderByServerRelativePath(decodedurl='/x')/Files/add(url='a.pdf',overwrite=false)" }), null);
  assert.equal(retryKind({ method: "POST", uri: `${LIST}(3)/breakroleinheritance` }), null);
});

test("Retry-After는 초와 HTTP 날짜를 읽는다", () => {
  const now = Date.parse("2026-11-05T00:00:00Z");
  assert.equal(retryAfterMs("7", now), 7000);
  assert.equal(retryAfterMs("Thu, 05 Nov 2026 00:00:05 GMT", now), 5000);
  assert.equal(retryAfterMs("Thu, 05 Nov 2026 00:00:00 GMT", now + 1000), 0);
  assert.equal(retryAfterMs("곧", now), null);
  assert.equal(retryAfterMs(undefined, now), null);
});

test("조절 응답 모양: HTTP 봉투(글자 JSON 포함)와 커넥터 실패 문구", () => {
  const now = 0;
  assert.deepEqual(throttleOf(throttled(429, { "retry-after": "3" }), now), { status: 429, waitMs: 3000 });
  assert.deepEqual(throttleOf({ success: true, data: JSON.stringify({ statusCode: 503, body: "" }) }, now), { status: 503, waitMs: null });
  assert.deepEqual(throttleOf({ success: false, error: { message: "Too Many Requests. Retry-After: 4" } }, now), { status: 429, waitMs: 4000 });
  assert.deepEqual(throttleOf({ success: false, error: { message: "SharePoint HTTP 503 Service Unavailable" } }, now), { status: 503, waitMs: null });
  assert.equal(throttleOf(ok, now), null);
  assert.equal(throttleOf(throttled(500), now), null);
  assert.equal(throttleOf({ success: false, error: { message: "SharePoint HTTP 412" } }, now), null);
});

test("GET: Retry-After만큼 기다렸다 다시 보내고, 성공하면 그 결과를 돌려준다", async () => {
  const s = scripted([throttled(429, { "Retry-After": "2" }), throttled(503, { "Retry-After": "1" }), ok]);
  assert.equal(await sendWithRetry(GET, s.send, s.options), ok);
  assert.equal(s.calls, 3);
  assert.deepEqual(s.waits, [2000, 1000]);
});

test("Retry-After가 없으면 2 · 4 · 8초로 늘리고, 다시 보내기는 RETRY_LIMIT번까지다. 마지막 응답을 그대로 돌려준다", async () => {
  const last = throttled(429);
  const s = scripted([last]);
  assert.equal(await sendWithRetry(MERGE, s.send, s.options), last);
  assert.equal(RETRY_LIMIT, 3);
  assert.equal(s.calls, 1 + RETRY_LIMIT);
  assert.deepEqual(s.waits, [BASE_DELAY_MS, BASE_DELAY_MS * 2, BASE_DELAY_MS * 4]);
});

test("새 항목 POST는 429만 다시 보낸다. 503은 처리됐는지 몰라 한 번만 보낸다", async () => {
  const a = scripted([throttled(429, { "Retry-After": "0" }), ok]);
  assert.equal(await sendWithRetry(CREATE, a.send, a.options), ok);
  assert.equal(a.calls, 2);
  assert.deepEqual(a.waits, [], "0초면 기다리지 않는다");
  const b = scripted([throttled(503), ok]);
  assert.deepEqual(await sendWithRetry(CREATE, b.send, b.options), throttled(503));
  assert.equal(b.calls, 1);
});

test("다시 보내면 안 되는 요청 · 다른 오류 · 너무 긴 Retry-After는 다시 보내지 않는다", async () => {
  const del = scripted([throttled(429), ok]);
  await sendWithRetry({ method: "POST", uri: `${LIST}(3)`, headers: { "IF-MATCH": "*", "X-HTTP-Method": "DELETE" } }, del.send, del.options);
  assert.equal(del.calls, 1);
  const other = scripted([throttled(500), ok]);
  await sendWithRetry(GET, other.send, other.options);
  assert.equal(other.calls, 1);
  const long = scripted([throttled(429, { "Retry-After": String(MAX_WAIT_MS / 1000 + 1) }), ok]);
  await sendWithRetry(GET, long.send, long.options);
  assert.equal(long.calls, 1);
  assert.deepEqual(long.waits, []);
});

test("앱의 SharePoint HTTP 두 곳(sharepoint.ts · noticeLists.ts)이 모두 재시도를 거친다", () => {
  for (const path of ["src/data/sharepoint.ts", "src/data/noticeLists.ts"]) {
    const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
    const http = source.slice(source.indexOf("async function http("), source.indexOf("async function http(") + 600);
    assert.match(http, /await sendWithRetry\(/, path);
    assert.match(http, /onThrottle: \(\) => throttleSignal\.report\("sharepoint"\)/, `${path}: 429를 앱 전체 신호로 알린다`);
    assert.equal((source.match(/operationName: "HttpRequest"/g) ?? []).length, 1, `${path}: HttpRequest는 http 한 곳에서만 부른다`);
  }
});

test("폴더·파일 만들기(kind: create): 커넥터 조절 실패 문구의 「Try again in N seconds」만큼 기다려 다시 보내고, 503은 다시 보내지 않는다", async () => {
  // CDX run 130(옛 빌드)이 이 응답 한 번에 실패했다
  const folder429 = { success: false, error: { message: '{"statusCode":429,"message":"Rate limit is exceeded. Try again in 6 seconds. Please see https://docs.microsoft.com/azure/logic-apps/handle-throttling-problems-429-errors for more details."}' } };
  assert.deepEqual(throttleOf(folder429, 0), { status: 429, waitMs: 6000 });
  const a = scripted([folder429, ok]);
  assert.equal(await sendWithRetry({}, a.send, { ...a.options, kind: "create" }), ok);
  assert.deepEqual(a.waits, [6000]);
  const b = scripted([{ success: false, error: { message: "SharePoint HTTP 503 Service Unavailable" } }, ok]);
  await sendWithRetry({}, b.send, { ...b.options, kind: "create" });
  assert.equal(b.calls, 1);
  const live = readFileSync(new URL("../src/engine/store/live.ts", import.meta.url), "utf8");
  assert.match(live, /create429\(\(\) => SharePointService\.CreateNewFolder\(/, "앱 처리의 폴더 생성");
  assert.match(live, /create429\(\(\) => client\.executeAsync<[^>]+>\(\{\s+connectorOperation: \{ tableName: "sharepointonline", operationName: "CreateFile"/, "앱 처리의 파일 저장");
});

test("429마다 onThrottle을 부른다: 다시 보내는 요청 · 다시 보내지 않는 요청 · 재시도를 다 쓴 경우. 503은 부르지 않는다", async () => {
  const seen: number[] = [];
  const onThrottle = (status: number) => { seen.push(status); };
  const retried = scripted([throttled(429, { "Retry-After": "0" }), throttled(503, { "Retry-After": "0" }), ok]);
  await sendWithRetry(GET, retried.send, { ...retried.options, onThrottle });
  assert.deepEqual(seen, [429]);
  const upload = scripted([throttled(429), ok]);
  await sendWithRetry({ method: "POST", uri: "_api/web/GetFolderByServerRelativePath(decodedurl='/x')/Files/add(url='a.pdf',overwrite=false)" }, upload.send, { ...upload.options, onThrottle });
  assert.equal(upload.calls, 1);
  assert.deepEqual(seen, [429, 429]);
  const exhausted = scripted([throttled(429, { "Retry-After": "0" })]);
  await sendWithRetry(GET, exhausted.send, { ...exhausted.options, onThrottle });
  assert.equal(seen.length, 2 + 1 + RETRY_LIMIT);
});
