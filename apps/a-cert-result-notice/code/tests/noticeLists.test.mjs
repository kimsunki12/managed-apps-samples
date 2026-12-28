// writeNoticeLists가 환경 설정(environment.ts)을 어떻게 쓰는지 실제 모듈로 돌려 본다. 커넥터는 메모리 SharePoint로 바꾼다.
// 확인할 것: 테스트 모드 켬·끔에 따른 TestRecipient와 RecipientEmail, 운영 테스트 수신자가 비면 요청을 하나도 보내지 않고 멈춤,
// 치환 안 된 자리가 있으면 쓰기 전에 멈춤, 사이트 주소가 설정에서 옴,
// 발송 방식(바로 발송 / 예약 발송): 고르지 않으면 요청 0건으로 멈춤, 바로 = ScheduledAt 비움, 예약 = 한국 시간 입력을 UTC로,
// 목록에 담당자가 적어 둔 예약 시각은 화면에 보이던 값과 같을 때, 그리고 바뀔 때만 덮음
// 환경 설정은 모듈 로드 때 덮어쓴다. 시험용 주소는 실제로 있을 수 없는 .invalid 도메인으로 만든다
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import vm from "node:vm";
import { webcrypto } from "node:crypto";
import ts from "typescript";
import * as fflate from "fflate";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const mailbox = name => `${name}@no-such-domain.invalid`;
const clone = value => JSON.parse(JSON.stringify(value));
const ENVIRONMENT_FILE = resolve(root, "src/data/environment.ts");
const SHAREPOINT_FILE = resolve(root, "src/data/sharepoint.ts");

/** 메모리 SharePoint. 목록 이름은 getbytitle('…')에서 읽고, $filter는 `열 eq '값'`(여럿이면 모두 만족)과 `startswith(열,'값')`을 ` or `로 이은 것까지 지원한다.
 *  failures: 목록 이름 → { statusCode, body } 또는 { connectorError }. 그 목록으로 가는 모든 요청이 그렇게 실패한다 (목록 없음 404 등을 재현)
 *  failures[목록].throttle = { left, method, statusCode, headers }: 그 목록의 그 방식 요청 처음 left번만 조절(429·503)로 돌려주고, 그 뒤는 정상 처리한다 */
function fakeSharePoint(failures = {}, folderFiles = null, settingsFiles = null) {
  const calls = [];
  const lists = new Map();
  const shareLinks = new Map();
  const rowsOf = title => { if (!lists.has(title)) lists.set(title, []); return lists.get(title); };
  let nextId = 1;
  const client = { async executeAsync(request) {
    const { operationName, parameters } = request.connectorOperation;
    assert.equal(operationName, "HttpRequest");
    const http = parameters.parameters;
    calls.push({ dataset: parameters.dataset, method: http.method, uri: http.uri, headers: http.headers, body: http.body });
    // 「관리」 탭 메일 받는 사람 설정(CONTOSO/_settings). settingsFiles(파일 이름 → 내용)가 없으면 저장한 적 없음(폴더 없음 404)
    if (/_settings/.test(http.uri)) {
      assert.equal(http.method, "GET");
      if (!settingsFiles) return { success: true, data: { statusCode: 404, body: "does not exist" } };
      if (/GetFolderByServerRelativePath/.test(http.uri)) return { success: true, data: { statusCode: 200, body: { value: Object.keys(settingsFiles).map(Name => ({ Name })) } } };
      const name = /_settings\/([^']+)'/.exec(http.uri)[1];
      return { success: true, data: settingsFiles[name] === undefined ? { statusCode: 404, body: "does not exist" } : { statusCode: 200, body: settingsFiles[name] } };
    }
    // 해설지 폴더 읽기(GET만). folderFiles는 차수 폴더(해설지/연도-차수)의 파일이고, 연도 폴더·해설지 맨 위·folderFiles가 없을 때는 폴더가 없는 것(404)으로 둔다
    if (/GetFolderByServerRelativePath/.test(http.uri)) {
      assert.equal(http.method, "GET");
      const roundFolder = /해설지\/\d{4}-\d{1,2}'\)/.test(http.uri);
      return { success: true, data: folderFiles && roundFolder ? { statusCode: 200, body: { value: clone(folderFiles) } } : { statusCode: 404, body: { error: "folder" } } };
    }
    // 해설지 파일의 조직 내 보기 공유 링크(ShareLink). 파일마다 링크 하나, createLink일 때만 만들고 다시 부르면 같은 링크
    if (/\/ListItemAllFields\/ShareLink$/.test(http.uri)) {
      assert.equal(http.method, "POST");
      const { request } = JSON.parse(http.body);
      assert.equal(request.settings.linkKind, 2, "조직 내 보기 링크만");
      assert.equal(request.settings.allowAnonymousAccess, false, "익명 링크는 만들지 않는다");
      const path = /decodedurl='((?:[^']|'')*)'\)/.exec(http.uri)[1];
      if (request.createLink && !shareLinks.has(path)) shareLinks.set(path, `https://example.sharepoint.com/:b:/s/x/L${shareLinks.size + 1}`);
      const Url = shareLinks.get(path);
      return { success: true, data: { statusCode: 200, body: { sharingLinkInfo: Url ? { Url, LinkKind: 2, AllowsAnonymousAccess: false } : null } } };
    }
    const m = /getbytitle\('(.+?)'\)\/items(?:\((\d+)\))?(?:\?(.*))?$/.exec(http.uri);
    assert.ok(m, http.uri);
    const [, title, id, query] = m;
    const failure = failures[title];
    const throttle = failure?.throttle;
    if (throttle && throttle.method === (http.headers?.["X-HTTP-Method"] ?? http.method) && throttle.left > 0) {
      throttle.left--;
      return { success: true, data: { statusCode: throttle.statusCode, headers: throttle.headers ?? {}, body: { error: "throttled" } } };
    }
    if (failure && !throttle) return failure.connectorError !== undefined
      ? { success: false, error: { message: failure.connectorError } }
      : { success: true, data: { statusCode: failure.statusCode, body: failure.body } };
    const rows = rowsOf(title);
    if (http.method === "GET") {
      const filter = decodeURIComponent(/\$filter=([^&]*)/.exec(query ?? "")?.[1] ?? "");
      const unquote = value => value.replaceAll("''", "'");
      const matches = row => filter.split(" or ").some(term => {
        const starts = /^\s*startswith\((\w+),'((?:[^']|'')*)'\)\s*$/.exec(term);
        if (starts) return String(row[starts[1]] ?? "").startsWith(unquote(starts[2]));
        return [...term.matchAll(/(\w+) eq '((?:[^']|'')*)'/g)].every(([, key, value]) => String(row[key] ?? "") === unquote(value));
      });
      return { success: true, data: { statusCode: 200, body: { value: clone(rows.filter(matches)) } } };
    }
    const body = JSON.parse(http.body ?? "{}");
    if (!id) {
      const row = { ...body, Id: nextId++, "odata.etag": '"1"', Modified: new Date().toISOString() };
      rows.push(row);
      return { success: true, data: { statusCode: 201, body: { Id: row.Id } } };
    }
    const row = rows.find(r => r.Id === Number(id));
    assert.ok(row, `행 ${id}`);
    assert.equal(http.headers["X-HTTP-Method"], "MERGE");
    if (http.headers["IF-MATCH"] !== "*" && http.headers["IF-MATCH"] !== row["odata.etag"]) return { success: false, error: { message: "SharePoint HTTP 412" } };
    Object.assign(row, body, { "odata.etag": `"${Number(row["odata.etag"].replaceAll('"', "")) + 1}"` });
    return { success: true, data: { statusCode: 204, body: "" } };
  } };
  return { client, calls, rowsOf };
}

/** src 모듈을 타입 제거 뒤 CommonJS로 실행한다. environment.ts만 덮어쓴 값으로 바꿔 끼운다. options.failures는 fakeSharePoint로 넘긴다.
 *  결과지 PDF 주소(sharepoint.ts loadSavedPdfUrls)는 대상자 전원이 지금 검수본 PDF를 가진 것으로 둔다. options.pdfIds(식별 키 목록)를 주면 그 사람만 가진다
 *  (버전·지문 대조 자체는 tests/sharepoint.test.mjs와 tests/pdfSharing.test.ts가 본다) */
function harness(environment = {}, options = {}) {
  const sp = fakeSharePoint(options.failures, options.folderFiles, options.settingsFiles);
  const cache = new Map();
  let pdfOwners = [];
  const loadSavedPdfUrls = async () => new Map(pdfOwners.filter(c => !options.pdfIds || options.pdfIds.includes(c.id))
    .map(c => [c.id, `https://example.sharepoint.com/sites/x/CONTOSO/결과지/${c.email.toLowerCase()}/r/pdf-${c.id}-1/report.pdf`]));
  // 테스트 모드 목록 쓰기의 시험 열람 계정 권한 추가(sharepoint.ts ensureTestGranteeAccess)는 위 가짜 PDF 주소에 맞춰 부른 것만 남긴다 (실제 동작은 tests/noticeModeSwitch.test.ts)
  const testGrants = [];
  const ensureTestGranteeAccess = async (batchKey, runId, items, grantee) => { testGrants.push({ batchKey, runId, items, grantee }); return { granted: items.length, skipped: 0 }; };
  function load(path) {
    path = resolve(root, path);
    if (cache.has(path)) return cache.get(path);
    const exports = {};
    cache.set(path, exports);
    const source = readFileSync(path, "utf8");
    const code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.CommonJS } }).outputText;
    const require = specifier => {
      if (specifier === "@microsoft/managed-apps/data") return { getClient: () => sp.client };
      if (specifier === "@microsoft/managed-apps/auth") return { getUser: async () => ({ objectId: "actual-user-id", tenantId: "actual-tenant-id" }) };
      if (specifier.includes("dataSources")) return { default: {} };
      if (specifier === "fflate") return fflate;
      if (specifier.startsWith(".")) {
        const target = resolve(dirname(path), specifier);
        if (target.endsWith(".json")) return { default: JSON.parse(readFileSync(target, "utf8")) };
        const file = target.endsWith(".ts") ? target : `${target}.ts`;
        return file === ENVIRONMENT_FILE ? { ...load(file), ...environment } : file === SHAREPOINT_FILE ? { ...load(file), loadSavedPdfUrls, ensureTestGranteeAccess } : load(file);
      }
      throw new Error(`Unexpected import ${specifier}`);
    };
    vm.runInNewContext(code, { exports, require, URL, Uint8Array, ArrayBuffer, TextEncoder, TextDecoder, crypto: webcrypto }, { filename: path });
    return exports;
  }
  const store = load("src/data/store.ts");
  const batch = clone(store.INITIAL_BATCHES.find(b => store.DEFAULT_CANDIDATES[b.id]?.length >= 2));
  const candidates = clone(store.DEFAULT_CANDIDATES[batch.id]);
  // 모의 2026 바이브 대상 행(isVibeTrack)은 J73 이전 처리 모양이라 그대로 두면 옛 결과로 막힌다(J83). 막힘 시험만 options.keepStaleVibe로 남긴다
  if (!options.keepStaleVibe) for (const c of candidates) c.isVibeTrack = false;
  pdfOwners = candidates;
  // 검수 확정 게이트(noticeGate.ts)를 지나도록 회차·공개 실행을 확정 상태로, 대상자를 검수완료로 둔다. options.review로 상태를 바꿔 막힘을 시험한다
  const review = { batch: "Confirmed", run: "Completed", aiStatus: "검수완료", ...options.review };
  batch.status = review.batch;
  batch.activeRunId = "run-ready";
  for (const c of candidates) c.aiStatus = review.aiStatus;
  sp.rowsOf("CONTOSO_Batches").push({ Id: 9001, Title: batch.id, Status: review.batch, ActiveRunId: "run-ready", PendingRunId: review.pendingRunId ?? "", "odata.etag": '"1"' });
  sp.rowsOf("CONTOSO_Runs").push({ Id: 9002, Title: "run-ready", BatchKey: batch.id, Status: review.run, "odata.etag": '"1"' });
  if (review.pendingRunId) sp.rowsOf("CONTOSO_Runs").push({ Id: 9003, Title: review.pendingRunId, BatchKey: batch.id, Status: review.pendingStatus ?? "Queued", "odata.etag": '"1"' });
  for (const row of review.diagnostics ?? []) sp.rowsOf("CONTOSO_Diagnostics").push({ RunId: "run-ready", ...row });
  // 화면은 앱이 시작할 때 테스트 모드 설정을 한 번 읽어 띠에 보인 뒤 쓰기 버튼을 연다 (useNoticeMode). 쓰기 전에 그 읽기를 흉내 낸다.
  // 요청 수를 세는 시험이 있어 HTTP로 읽지 않고, 화면이 본 값(설정 파일에 testMode가 없으면 빌드 기본값)을 넣는다. writeNoticeLists는 쓰기 전에 설정을 다시 읽는다
  const raw = load("src/data/noticeLists.ts");
  const testMode = environment.NOTICE_TEST_MODE ?? load("src/data/environment.ts").NOTICE_TEST_MODE;
  const seeMode = () => { const mode = load("src/domain/noticeMode.ts"); if (mode.noticeModeState().kind !== "ready") mode.publishNoticeMode({ kind: "ready", testMode, source: "default", version: null }); };
  const seen = fn => async (...args) => { seeMode(); return fn(...args); };
  const notices = { ...raw, writeNoticeLists: seen(raw.writeNoticeLists), writeBundleNoticeLists: seen(raw.writeBundleNoticeLists), sendBundleForApproval: seen(raw.sendBundleForApproval) };
  return { ...sp, notices, load, batch, candidates, testGrants };
}

const NOTICE_LIST = "[HR] Assessment Result Notice";
const RECIPIENT_LIST = "[HR] Assessment Result Recipients";
const base = { SENDER_MAILBOX: mailbox("sender"), APPROVER: `${mailbox("approver1")};${mailbox("approver2")}`, TEST_MAILBOXES: [mailbox("tester1"), mailbox("tester2")] };
const posts = calls => calls.filter(c => c.method === "POST");

// 담당자가 고른 발송 방식과, 고를 때 화면에 보이던 목록의 예약 시각(seenScheduledAt). 쓰기 함수는 고르지 않은 채로는 아무것도 쓰지 않는다
const IMMEDIATE = { choice: { mode: "immediate" }, seenScheduledAt: "" };
// 한국 시간 입력칸의 값 (UTC+9). 구현의 변환 함수를 쓰지 않고 따로 계산해 기대값으로 삼는다
const kstInput = utc => new Date(Date.parse(utc) + 9 * 3600 * 1000).toISOString().slice(0, 16);
const futureUtc = (days = 2) => new Date(Math.ceil((Date.now() + days * 864e5) / 60000) * 60000).toISOString().replace(".000Z", "Z");
const scheduledFor = (utc, seen = "") => ({ choice: { mode: "scheduled", kstLocal: kstInput(utc) }, seenScheduledAt: seen });

test("테스트 모드 켬: TestRecipient는 테스트 사서함 첫 번째이고, 대상자 수신 주소는 테스트 사서함이다", async () => {
  const h = harness({ ...base, NOTICE_TEST_MODE: true, PRODUCTION_TEST_RECIPIENT: mailbox("operator") });
  const result = await h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE);
  assert.equal(result.notice, "created");
  const [notice] = h.rowsOf(NOTICE_LIST);
  assert.equal(notice.TestRecipient, mailbox("tester1"));
  assert.equal(notice.SenderMailbox, base.SENDER_MAILBOX);
  assert.equal(notice.ApproverEmails, base.APPROVER);
  const recipients = h.rowsOf(RECIPIENT_LIST);
  // 사서함(2개)보다 사람이 많아도 대상자를 모두 쓰고, 사서함을 돌아가며 준다 (인원 상한 없음)
  assert.equal(recipients.length, h.candidates.length);
  assert.ok(h.candidates.length > 2);
  assert.deepEqual([...new Set(recipients.map(r => r.RecipientEmail))].sort(), [mailbox("tester1"), mailbox("tester2")]);
  assert.ok(!JSON.stringify(h.calls).includes(mailbox("operator")), "테스트 모드에서는 운영 테스트 수신자를 쓰지 않는다");
});

test("테스트 모드 끔 + 운영 테스트 수신자 있음: TestRecipient는 운영 테스트 수신자이고, 대상자는 실제 주소로 간다", async () => {
  const h = harness({ ...base, NOTICE_TEST_MODE: false, PRODUCTION_TEST_RECIPIENT: mailbox("operator") });
  const result = await h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE);
  assert.equal(result.notice, "created");
  const [notice] = h.rowsOf(NOTICE_LIST);
  assert.equal(notice.TestRecipient, mailbox("operator"));
  const recipients = h.rowsOf(RECIPIENT_LIST);
  assert.equal(recipients.length, h.candidates.length);
  assert.deepEqual(recipients.map(r => r.RecipientEmail).sort(), h.candidates.map(c => c.email).sort());
  assert.ok(!JSON.stringify(h.calls).includes(mailbox("tester1")), "운영에서는 개발용 테스트 사서함을 쓰지 않는다");
});

test("테스트 모드 끔 + 운영 테스트 수신자가 비어 있으면 쓰기 요청을 하나도 보내지 않고 설정 오류로 멈춘다 (메일 받는 사람 설정만 읽는다)", async () => {
  for (const empty of ["", "  "]) {
    const h = harness({ ...base, NOTICE_TEST_MODE: false, PRODUCTION_TEST_RECIPIENT: empty });
    await assert.rejects(h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE), error => {
      assert.match(error.message, /설정 오류/);
      assert.match(error.message, /PRODUCTION_TEST_RECIPIENT/);
      assert.match(error.message, /「관리」 탭/);
      assert.ok(!error.message.includes(mailbox("tester1")));
      return true;
    });
    assert.ok(h.calls.length > 0 && h.calls.every(c => c.method === "GET" && /_settings/.test(c.uri)), "메일 받는 사람 설정 읽기 말고는 요청이 없다");
    assert.equal(h.rowsOf(NOTICE_LIST).length, 0);
  }
});

// 「관리」 탭에서 저장한 메일 받는 사람 · 발신 메일함 (CONTOSO/_settings/notice-recipients-vN.json). senderMailbox를 주지 않으면 칸이 없는 예전 파일
const savedFile = (version, operatorRecipient, approver, senderMailbox) =>
  JSON.stringify({ version, operatorRecipient, approver, senderMailbox, savedBy: "t:u", savedAt: "2030-01-01T00:00:00.000Z", note: "담당자 변경" });
const SAVED = {
  "notice-recipients-v1.json": savedFile(1, mailbox("old-operator"), mailbox("old-approver")),
  "notice-recipients-v2.json": savedFile(2, mailbox("saved-operator"), `${mailbox("boss1")};${mailbox("boss2")}`),
};

test("관리 탭 저장 값(운영): 최신 버전의 담당자 알림 주소가 TestRecipient, 승인자가 ApproverEmails에 들어간다. environment.ts 값은 쓰지 않는다", async () => {
  const h = harness({ ...base, NOTICE_TEST_MODE: false, PRODUCTION_TEST_RECIPIENT: mailbox("env-operator") }, { settingsFiles: SAVED });
  const result = await h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE);
  assert.equal(result.notice, "created");
  const [notice] = h.rowsOf(NOTICE_LIST);
  assert.equal(notice.TestRecipient, mailbox("saved-operator"));
  assert.equal(notice.ApproverEmails, `${mailbox("boss1")};${mailbox("boss2")}`);
  const written = JSON.stringify(posts(h.calls));
  for (const unused of [mailbox("env-operator"), mailbox("approver1"), mailbox("old-operator"), mailbox("old-approver")]) assert.ok(!written.includes(unused), unused);
});

test("관리 탭 저장 값(테스트 모드): 담당자 알림은 그대로 테스트 사서함 첫 번째이고, 승인자는 저장 값을 쓴다", async () => {
  const h = harness({ ...base, NOTICE_TEST_MODE: true, PRODUCTION_TEST_RECIPIENT: "" }, { settingsFiles: SAVED });
  await h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE);
  const [notice] = h.rowsOf(NOTICE_LIST);
  assert.equal(notice.TestRecipient, mailbox("tester1"));
  assert.equal(notice.ApproverEmails, `${mailbox("boss1")};${mailbox("boss2")}`);
  assert.ok(!JSON.stringify(posts(h.calls)).includes(mailbox("saved-operator")), "테스트 모드에서는 저장된 담당자 알림 주소를 쓰지 않는다");
});

test("관리 탭 저장 파일이 깨졌으면 기본값으로 넘어가지 않고 쓰기 전에 멈춘다", async () => {
  const h = harness({ ...base, NOTICE_TEST_MODE: false, PRODUCTION_TEST_RECIPIENT: mailbox("env-operator") },
    { settingsFiles: { ...SAVED, "notice-recipients-v3.json": savedFile(3, "not-an-address", mailbox("x")) } });
  await assert.rejects(h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE), /메일 받는 사람 설정 v3/);
  assert.equal(posts(h.calls).length, 0);
  assert.equal(h.rowsOf(NOTICE_LIST).length, 0);
});

test("관리 탭 발신 메일함: 저장 값이 결과안내 SenderMailbox에 들어가고, 비어 있거나 칸이 없는 예전 파일이면 environment.ts 값을 쓴다", async () => {
  const saved = harness({ ...base, NOTICE_TEST_MODE: false, PRODUCTION_TEST_RECIPIENT: mailbox("env-operator") },
    { settingsFiles: { ...SAVED, "notice-recipients-v3.json": savedFile(3, mailbox("saved-operator"), mailbox("boss1"), ` ${mailbox("hr-outbox")} `) } });
  await saved.notices.writeNoticeLists(saved.batch, saved.candidates, IMMEDIATE);
  assert.equal(saved.rowsOf(NOTICE_LIST)[0].SenderMailbox, mailbox("hr-outbox"));
  assert.ok(!JSON.stringify(posts(saved.calls)).includes(base.SENDER_MAILBOX), "environment.ts 발신 주소를 쓰지 않는다");
  for (const files of [SAVED, { ...SAVED, "notice-recipients-v3.json": savedFile(3, mailbox("saved-operator"), mailbox("boss1"), "") }]) {
    const h = harness({ ...base, NOTICE_TEST_MODE: false, PRODUCTION_TEST_RECIPIENT: mailbox("env-operator") }, { settingsFiles: files });
    await h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE);
    assert.equal(h.rowsOf(NOTICE_LIST)[0].SenderMailbox, base.SENDER_MAILBOX);
  }
});

test("관리 탭 발신 메일함이 주소 형식이 아니면 기본값으로 넘어가지 않고 쓰기 전에 멈춘다", async () => {
  const h = harness({ ...base, NOTICE_TEST_MODE: false, PRODUCTION_TEST_RECIPIENT: mailbox("env-operator") },
    { settingsFiles: { ...SAVED, "notice-recipients-v3.json": savedFile(3, mailbox("saved-operator"), mailbox("boss1"), "hr-notice") } });
  await assert.rejects(h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE), /메일 받는 사람 설정 v3/);
  assert.equal(posts(h.calls).length, 0);
});

test("발신 메일함을 바꿔도 승인요청 · 예약됨 · 발송중인 결과안내는 앱이 쓰지 않아 그 발송의 발신 주소가 몰래 바뀌지 않는다", async () => {
  for (const status of ["승인요청", "예약됨", "발송중"]) {
    const files = { ...SAVED };
    const h = harness({ ...base, NOTICE_TEST_MODE: false, PRODUCTION_TEST_RECIPIENT: mailbox("env-operator") }, { settingsFiles: files });
    await h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE);
    const [notice] = h.rowsOf(NOTICE_LIST);
    Object.assign(notice, { NoticeStatus: status, ScheduledAt: status === "예약됨" ? futureUtc() : notice.ScheduledAt, ApprovedSnapshot: "v1:approved" });
    files["notice-recipients-v3.json"] = savedFile(3, mailbox("saved-operator"), `${mailbox("boss1")};${mailbox("boss2")}`, mailbox("new-sender"));
    const before = posts(h.calls).length;
    await assert.rejects(h.notices.writeNoticeLists(h.batch, h.candidates, { ...IMMEDIATE, seenScheduledAt: notice.ScheduledAt ?? "" }), new RegExp(status), status);
    assert.equal(posts(h.calls).length, before, `${status}: 쓰기 요청이 없어야 한다`);
    assert.equal(notice.SenderMailbox, base.SENDER_MAILBOX, status);
    assert.equal(notice.NoticeStatus, status);
    assert.equal(notice.ApprovedSnapshot, "v1:approved");
  }
});

test("발신 메일함을 바꾼 뒤 검증완료인 결과안내를 다시 쓰면 새 주소로 고치고 작성중으로 되돌린다 (검증 · 승인부터 다시, 승인 스냅샷은 그대로라 예전 승인으로는 발송이 막힌다)", async () => {
  const files = { ...SAVED };
  const h = harness({ ...base, NOTICE_TEST_MODE: false, PRODUCTION_TEST_RECIPIENT: mailbox("env-operator") }, { settingsFiles: files });
  await h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE);
  const [notice] = h.rowsOf(NOTICE_LIST);
  Object.assign(notice, { NoticeStatus: "검증완료", ApprovedSnapshot: "v1:old" });
  assert.equal((await h.notices.loadNoticeSchedule(h.batch)).senderMailbox, base.SENDER_MAILBOX, "화면은 행에 적힌 발신 주소를 읽는다");
  files["notice-recipients-v3.json"] = savedFile(3, mailbox("saved-operator"), `${mailbox("boss1")};${mailbox("boss2")}`, mailbox("new-sender"));
  const result = await h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE);
  assert.equal(result.notice, "updated");
  assert.equal(notice.SenderMailbox, mailbox("new-sender"));
  assert.equal(notice.NoticeStatus, "작성중");
  assert.equal(notice.ApprovedSnapshot, "v1:old", "앱은 승인 스냅샷을 쓰지 않는다");
  assert.equal((await h.notices.loadNoticeSchedule(h.batch)).senderMailbox, mailbox("new-sender"));
});

test("개인별 본문에 치환 안 된 자리가 있으면 결과안내·대상자를 쓰기 전에 멈춘다", async () => {
  const h = harness({ ...base, NOTICE_TEST_MODE: false, PRODUCTION_TEST_RECIPIENT: mailbox("operator") });
  h.candidates[1].name = "{{Oops}}";
  await assert.rejects(h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE), /PersonalBodyHtml.*\{\{Oops\}\}/s);
  assert.equal(posts(h.calls).length, 0, "쓰기 요청이 없어야 한다");
  assert.equal(h.rowsOf(NOTICE_LIST).length, 0);
  assert.equal(h.rowsOf(RECIPIENT_LIST).length, 0);
});

test("요청의 사이트 주소는 환경 설정에서 온다", async () => {
  const site = `${["https:", "", "no-such-domain.invalid"].join("/")}/sites/Other`;
  const h = harness({ ...base, SITE_URL: site, NOTICE_TEST_MODE: true, PRODUCTION_TEST_RECIPIENT: "" });
  assert.equal(h.notices.NOTICE_SITE, site);
  await h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE);
  assert.ok(h.calls.length > 0);
  assert.ok(h.calls.every(c => c.dataset === site));
});

test("설정을 덮어쓰지 않으면 지금 설정(environment.ts)을 그대로 쓴다. 이전 이름 NOTICE_SITE·NOTICE_TEST_MODE·TEST_MAILBOXES도 내보낸다", async () => {
  const { notices } = harness();
  const real = await import("../src/data/environment.ts");
  assert.equal(notices.NOTICE_SITE, real.SITE_URL);
  assert.equal(notices.NOTICE_TEST_MODE, real.NOTICE_TEST_MODE);
  assert.deepEqual([...notices.TEST_MAILBOXES], real.TEST_MAILBOXES);
});

// 7-6 예약 발송: 앱은 담당자가 고른 발송 방식을 결과안내의 ScheduledAt에 쓴다 (바로 발송 = 비움, 예약 발송 = 한국 시간 입력을 UTC로 바꿔 씀).
// 승인 스냅샷(ApprovedSnapshot)·승인 열(ApprovedBy·ApprovedAt)·실행 요청(RunRequest)은 승인자와 흐름이 쓰는 열이라 앱은 쓰지도 덮지도 않는다
const APP_NEVER_WRITES = ["ApprovedSnapshot", "ApprovedBy", "ApprovedAt", "RunRequest"];
const noticeWrites = calls => posts(calls).filter(c => c.uri.includes("getbytitle('[HR] Assessment Result Notice')"));
const noticeBodies = calls => noticeWrites(calls).map(c => JSON.parse(c.body));
const assertNeverWritten = calls => { for (const body of noticeBodies(calls)) for (const key of APP_NEVER_WRITES) assert.ok(!(key in body), `${key}를 앱이 썼다: ${JSON.stringify(body)}`); };
const scheduledAtWrites = calls => noticeBodies(calls).filter(body => "ScheduledAt" in body);

test("앱은 결과안내에 승인 스냅샷·승인 열·실행 요청을 쓰지 않는다. 바로 발송이고 예약 시각이 이미 비어 있으면 ScheduledAt도 쓰지 않는다", async () => {
  const h = harness({ ...base, NOTICE_TEST_MODE: true, PRODUCTION_TEST_RECIPIENT: "" });
  const first = await h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE);
  const [notice] = h.rowsOf(NOTICE_LIST);
  assert.ok(noticeWrites(h.calls).length >= 2, "선점과 풀기가 결과안내에 쓰인다");
  assert.equal(scheduledAtWrites(h.calls).length, 0, "ScheduledAt은 바뀔 때만 쓴다");
  assertNeverWritten(h.calls);
  assert.deepEqual(clone(first.schedule), { mode: "immediate", scheduledAt: "", change: "unchanged" });
  // 승인 기록이 적힌 뒤 대상자가 바뀌어 다시 써도 승인 열은 그대로다
  Object.assign(notice, { NoticeStatus: "작성중", ApprovedSnapshot: "v1:abc", ApprovedBy: "approver", ApprovedAt: "2026-11-11T05:00:00Z" });
  h.candidates[0].name = `${h.candidates[0].name}2`;
  const before = h.calls.length;
  await h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE);
  assert.ok(noticeWrites(h.calls.slice(before)).length >= 2, "대상자가 바뀌어 결과안내도 선점·풀기를 한다");
  assertNeverWritten(h.calls.slice(before));
  assert.deepEqual([notice.ApprovedSnapshot, notice.ApprovedBy, notice.ApprovedAt], ["v1:abc", "approver", "2026-11-11T05:00:00Z"]);
});

test("결과안내가 예약됨이면 앱은 아무것도 쓰지 않고 예약 취소를 안내한다 (바로 발송·예약 발송 어느 쪽을 골라도)", async () => {
  const h = harness({ ...base, NOTICE_TEST_MODE: true, PRODUCTION_TEST_RECIPIENT: "" });
  await h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE);
  const [notice] = h.rowsOf(NOTICE_LIST);
  const booked = futureUtc();
  Object.assign(notice, { NoticeStatus: "예약됨", ScheduledAt: booked });
  const before = posts(h.calls).length;
  for (const send of [{ ...IMMEDIATE, seenScheduledAt: booked }, scheduledFor(futureUtc(3), booked), scheduledFor(booked, booked)]) {
    await assert.rejects(h.notices.writeNoticeLists(h.batch, h.candidates, send), /예약됨.*예약을 취소\(작성중\)한 뒤 다시 쓰세요/);
  }
  assert.equal(posts(h.calls).length, before, "쓰기 요청이 없어야 한다");
  assert.equal(notice.NoticeStatus, "예약됨");
  assert.equal(notice.ScheduledAt, booked);
});

// 해설지 링크 목록 [HR] Explanation Links가 SharePoint에 없을 때(404): 링크 없이 쓰면 모든 대상자 메일의 「해설지 보기」 칸이 회색 「링크 준비 중」 상자로 나가므로 쓰기를 시작하지 않는다
const EXPLANATION_LIST = "[HR] Explanation Links";
const listGone = { statusCode: 404, body: { error: { message: { value: `List '${EXPLANATION_LIST}' does not exist at site with URL 'https://site.invalid/sites/hr'.` } } } };
const testMode = { ...base, NOTICE_TEST_MODE: true, PRODUCTION_TEST_RECIPIENT: "" };

test("해설지 링크 목록이 없으면(404) 안내 목록 쓰기는 아무것도 쓰지 않고 이유를 알리며 멈춘다", async () => {
  const h = harness(testMode, { failures: { [EXPLANATION_LIST]: listGone } });
  await assert.rejects(h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE), error => {
    assert.equal(error.name, "ExplanationListMissingError");
    assert.match(error.message, /\[HR\] Explanation Links/);
    assert.match(error.message, /아무것도 쓰지 않았습니다/);
    assert.match(error.message, /해설지 보기/);
    return true;
  });
  assert.equal(posts(h.calls).length, 0, "쓰기 요청이 없어야 한다");
  assert.equal(h.rowsOf(NOTICE_LIST).length, 0);
  assert.equal(h.rowsOf(RECIPIENT_LIST).length, 0);
  const reads = h.calls.filter(c => !/_settings/.test(c.uri));
  assert.equal(reads.length, 1, "(메일 받는 사람 설정 말고는) 해설지 링크 목록을 읽는 요청 하나에서 멈춘다");
  assert.ok(reads[0].uri.includes(`getbytitle('${EXPLANATION_LIST}')`));
});

test("커넥터가 404를 상태 코드 없이 실패로 돌려줘도(SharePoint: …) 같은 안내로 쓰기 전에 멈춘다", async () => {
  const h = harness(testMode, { failures: { [EXPLANATION_LIST]: { connectorError: "Request failed with status 404" } } });
  await assert.rejects(h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE), error => error.name === "ExplanationListMissingError" && /아무것도 쓰지 않았습니다/.test(error.message));
  assert.equal(posts(h.calls).length, 0);
});

test("해설지 링크를 읽는 화면용 함수도 목록이 없으면 「목록 없음」 오류를 던진다 (편집기 · 운영 현황 · 미리보기가 구분해 보인다)", async () => {
  const h = harness(testMode, { failures: { [EXPLANATION_LIST]: listGone } });
  await assert.rejects(h.notices.loadExplanationLinks("2026-1"), error => error.name === "ExplanationListMissingError" && !/아무것도 쓰지 않았습니다/.test(error.message));
  assert.equal(posts(h.calls).length, 0);
});

test("해설지 링크 목록 읽기가 404가 아닌 오류(409 · 412 · 500)면 목록 없음으로 안내하지 않고 원문 오류로 멈춘다", async () => {
  for (const statusCode of [409, 412, 500]) {
    const h = harness(testMode, { failures: { [EXPLANATION_LIST]: { statusCode, body: { error: `status ${statusCode}` } } } });
    await assert.rejects(h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE), error => {
      assert.notEqual(error.name, "ExplanationListMissingError", `HTTP ${statusCode}`);
      assert.match(error.message, new RegExp(`^SharePoint HTTP ${statusCode}:`));
      return true;
    });
    assert.equal(posts(h.calls).length, 0);
    assert.equal(h.rowsOf(NOTICE_LIST).length, 0);
  }
});

test("해설지 링크 목록은 있는데 링크가 하나도 없으면 쓰기는 막지 않고, 링크 없는 사람 수를 결과로 알린다", async () => {
  const h = harness(testMode);
  const result = await h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE);
  assert.equal(result.notice, "created");
  assert.equal(h.rowsOf(RECIPIENT_LIST).length, h.candidates.length);
  assert.equal(result.missingLinks.explanation, h.candidates.length);
});

// ── 해설지 폴더 → 링크 자동 채움 (쓰기 직전) ───────────────────────────────────
/** 이 회차의 해설지 폴더 안 파일 목록 응답과, 시험 대상자 한 명의 분야·그 분야 Word 코드 */
function folderCase(h) {
  const root = h.load("src/data/sharepoint.ts").ROOT;
  const dir = `${root}/해설지/${h.batch.year}-${h.batch.round}`;
  const field = h.load("src/domain/fromCandidate.ts").stdFieldOfCandidate(h.candidates[0]);
  const code = h.load("src/domain/sourceBoard.ts").WORD_CODES[field];
  return { root, dir, field, code, item: (name, folder = dir) => ({ Name: name, ServerRelativeUrl: `${folder}/${name}` }) };
}

test("해설지 폴더에 그 분야 Word가 있으면 링크 목록을 채우고, 같은 쓰기의 메일 해설지 칸에 들어간다", async () => {
  const probe = harness(testMode);
  const p = folderCase(probe);
  assert.ok(p.code, `시험 분야 ${p.field}의 Word 코드`);
  const h = harness(testMode, { folderFiles: [p.item(`CONTOSO_${p.code}_Set01_V3.0.docx`), p.item("메모.docx")] });
  const result = await h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE);
  const saved = h.rowsOf(EXPLANATION_LIST);
  assert.deepEqual(saved.map(r => r.Title), [`${h.batch.year}-${h.batch.round}|${p.field}`]);
  assert.match(saved[0].ExplanationUrl, /^https:\/\/example\.sharepoint\.com\/:b:\/s\/x\/L\d+$/, "파일 주소(?web=1)가 아니라 조직 내 보기 공유 링크");
  const shares = h.calls.filter(c => /\/ShareLink$/.test(c.uri));
  assert.equal(shares.length, 1, "넣은 파일 하나에만 공유 링크를 만든다");
  assert.match(decodeURIComponent(shares[0].uri), new RegExp(`/해설지/${h.batch.year}-${h.batch.round}/CONTOSO_`));
  assert.equal(result.explanationSync.filled, 1);
  assert.equal(result.explanationSync.unmatched, 1);
  const html = h.rowsOf(RECIPIENT_LIST).find(r => String(r.PersonalBodyHtml).includes(saved[0].ExplanationUrl));
  assert.ok(html, "대상자 본문에 해설지 주소가 들어간다");
  assert.ok(h.calls.filter(c => /GetFolderByServerRelativePath/.test(c.uri)).every(c => c.method === "GET"), "폴더는 읽기만 한다");
});

test("해설지 폴더의 파일이 원천 폴더 경로로 돌아오면 링크로 쓰지 않는다", async () => {
  const probe = harness(testMode);
  const p = folderCase(probe);
  const h = harness(testMode, { folderFiles: [p.item(`CONTOSO_${p.code}_Set01.docx`, `${p.root}/원천/${h0(probe)}`)] });
  const result = await h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE);
  assert.equal(h.rowsOf(EXPLANATION_LIST).length, 0);
  assert.equal(result.explanationSync.filled, 0);
  assert.equal(result.explanationSync.unmatched, 1);
  assert.equal(result.missingLinks.explanation, h.candidates.length);
});
function h0(h) { return `${h.batch.year}-${h.batch.round}`; }

test("해설지 폴더가 없거나 읽지 못해도 안내 목록 쓰기는 멈추지 않고, 이유를 결과에 남긴다", async () => {
  const none = harness(testMode);
  const r1 = await none.notices.writeNoticeLists(none.batch, none.candidates, IMMEDIATE);
  assert.equal(r1.notice, "created");
  assert.equal(r1.explanationSync.folderMissing, true);
  assert.equal(none.rowsOf(EXPLANATION_LIST).length, 0);
  assert.ok(none.calls.filter(c => /GetFolder/.test(c.uri)).every(c => c.method === "GET"));

  const h = harness(testMode);
  const original = h.client.executeAsync.bind(h.client);
  h.client.executeAsync = async request => {
    const uri = request.connectorOperation.parameters.parameters.uri;
    return /GetFolderByServerRelativePath/.test(uri) && !/_settings/.test(uri)
      ? { success: false, error: { message: "Access denied" } } : original(request);
  };
  const r2 = await h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE);
  assert.equal(r2.notice, "created");
  assert.match(r2.explanationSync.error, /Access denied/);
  assert.equal(h.rowsOf(RECIPIENT_LIST).length, h.candidates.length);
});

test("직접 넣은 링크는 폴더의 파일이 있어도 덮지 않는다", async () => {
  const probe = harness(testMode);
  const p = folderCase(probe);
  const h = harness(testMode, { folderFiles: [p.item(`CONTOSO_${p.code}_Set01.docx`)] });
  await h.notices.putExplanationLink(`${h.batch.year}-${h.batch.round}`, p.field, "https://manual.example.invalid/ds");
  const result = await h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE);
  assert.equal(h.rowsOf(EXPLANATION_LIST).length, 1);
  assert.equal(h.rowsOf(EXPLANATION_LIST)[0].ExplanationUrl, "https://manual.example.invalid/ds");
  assert.equal(result.explanationSync.kept, 1);
  assert.equal(result.explanationSync.filled, 0);
});

test("한 분야에 해설지 파일이 여럿이면 채우지 않고 알린 뒤, 사람이 고른 파일의 링크가 다음 쓰기에 들어간다", async () => {
  const probe = harness(testMode);
  const p = folderCase(probe);
  const h = harness(testMode, { folderFiles: [p.item(`CONTOSO_${p.code}_Set01_V3.0.docx`), p.item(`CONTOSO_${p.code}_Set01_V3.0 (1).docx`)] });
  const key = `${h.batch.year}-${h.batch.round}`;
  const first = await h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE);
  assert.equal(h.rowsOf(EXPLANATION_LIST).length, 0, "추측해서 채우지 않는다");
  assert.equal(first.explanationSync.filled, 0);
  assert.equal(first.explanationSync.ambiguous, 1);
  assert.deepEqual([...first.explanationSync.ambiguousFields], [p.field]);
  assert.equal(first.missingLinks.explanation, h.candidates.length);

  const choices = await h.notices.loadExplanationFolderChoices(key);
  assert.equal(choices.ambiguous[0].files.length, 2);
  const picked = choices.ambiguous[0].files[0];
  assert.equal(await h.notices.putExplanationFileLink(key, p.field, picked), "created");
  const link = h.rowsOf(EXPLANATION_LIST)[0].ExplanationUrl;
  assert.match(link, /^https:\/\/example\.sharepoint\.com\/:b:\/s\/x\/L\d+$/, "고른 파일의 조직 내 보기 공유 링크");

  const second = await h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE);
  assert.equal(second.explanationSync.ambiguous, 0);
  assert.equal(second.explanationSync.filled, 0);
  assert.equal(h.rowsOf(EXPLANATION_LIST)[0].ExplanationUrl, link, "고른 값은 그대로");
  assert.ok(h.rowsOf(RECIPIENT_LIST).some((r) => r.ExplanationUrl === link));
  const fieldOf = h.load("src/domain/fromCandidate.ts").stdFieldOfCandidate;
  const others = h.candidates.filter((c) => fieldOf(c) !== p.field).length;
  assert.ok(others > 0);
  assert.equal(second.missingLinks.explanation, others, "고른 분야 사람만 채워지고, 다른 분야 사람은 링크 없음");
});

// ── 발송 방식(바로 발송 / 예약 발송) ───────────────────────────────────────────
/** ScheduledAt 열을 아직 만들지 않은 결과안내 목록: 그 열을 읽거나 쓰려는 요청은 SharePoint처럼 열이 없다고 실패한다 (쓰려던 요청도 calls에 남는다) */
function withoutScheduledAtColumn(h) {
  const original = h.client.executeAsync.bind(h.client);
  h.client.executeAsync = async request => {
    const http = request.connectorOperation.parameters.parameters;
    const touchesColumn = http.uri.includes(`getbytitle('${NOTICE_LIST}')`) && (/ScheduledAt/.test(http.uri) || /"ScheduledAt"/.test(http.body ?? ""));
    if (!touchesColumn) return original(request);
    h.calls.push({ dataset: request.connectorOperation.parameters.dataset, method: http.method, uri: http.uri, headers: http.headers, body: http.body });
    return { success: true, data: { statusCode: 400, body: { error: { message: { value: "Column 'ScheduledAt' does not exist. It may have been deleted by another user." } } } } };
  };
}

test("발송 방식을 고르지 않으면 요청을 하나도 보내지 않고 멈춘다 (예약 시각이 비어 있어도 바로 발송으로 보지 않는다)", async () => {
  for (const none of [undefined, null, {}, { seenScheduledAt: "" }, { choice: null, seenScheduledAt: "" }, { choice: { mode: "now" }, seenScheduledAt: "" }]) {
    const h = harness(testMode);
    await assert.rejects(h.notices.writeNoticeLists(h.batch, h.candidates, none), /발송 방식을 고르지 않았습니다.*바로 발송으로 보지 않습니다/);
    assert.equal(h.calls.length, 0);
    assert.equal(h.rowsOf(NOTICE_LIST).length, 0);
  }
});

test("예약 시각이 비었거나 읽을 수 없거나 지났으면 요청을 하나도 보내지 않고 멈춘다", async () => {
  const oneMinuteAgo = kstInput(new Date(Date.now() - 60000).toISOString());
  for (const [kstLocal, reason] of [["", /예약 시각을 입력/], ["내일 10시", /읽을 수 없습니다/], ["2099-02-30T10:00", /읽을 수 없습니다/], ["2020-01-01T10:00", /지금보다 앞입니다/], [oneMinuteAgo, /지금보다 앞입니다/]]) {
    const h = harness(testMode);
    await assert.rejects(h.notices.writeNoticeLists(h.batch, h.candidates, { choice: { mode: "scheduled", kstLocal }, seenScheduledAt: "" }), reason, kstLocal);
    assert.equal(h.calls.length, 0, kstLocal);
  }
});

test("예약 발송: 한국 시간 입력을 UTC로 바꿔 ScheduledAt에 쓴다. 쓴 뒤 결과안내는 작성중이고 승인 열은 건드리지 않는다", async () => {
  const h = harness(testMode);
  const result = await h.notices.writeNoticeLists(h.batch, h.candidates, { choice: { mode: "scheduled", kstLocal: "2099-03-04T10:00" }, seenScheduledAt: "" });
  const [notice] = h.rowsOf(NOTICE_LIST);
  assert.equal(notice.ScheduledAt, "2099-03-04T01:00:00Z", "한국 시간 오전 10시는 UTC 01시");
  assert.equal(notice.NoticeStatus, "작성중");
  assert.deepEqual(clone(result.schedule), { mode: "scheduled", scheduledAt: "2099-03-04T01:00:00Z", change: "written" });
  assert.equal(scheduledAtWrites(h.calls).length, 1, "선점 쓰기에 한 번만 담긴다");
  assertNeverWritten(h.calls);
  assert.equal(h.rowsOf(RECIPIENT_LIST).length, h.candidates.length);
});

test("예약 시각이 목록에 이미 같은 값으로 있으면 다시 쓰지 않는다 (같은 선택을 다시 눌러도 목록이 바뀌지 않는다)", async () => {
  const h = harness(testMode);
  const utc = futureUtc();
  await h.notices.writeNoticeLists(h.batch, h.candidates, scheduledFor(utc));
  const writes = posts(h.calls).length;
  const again = await h.notices.writeNoticeLists(h.batch, h.candidates, scheduledFor(utc, utc));
  assert.equal(again.notice, "unchanged");
  assert.deepEqual(clone(again.schedule), { mode: "scheduled", scheduledAt: utc, change: "unchanged" });
  assert.equal(posts(h.calls).length, writes, "쓰기 요청이 없어야 한다");
  assert.equal(h.rowsOf(NOTICE_LIST)[0].ScheduledAt, utc);
});

test("바로 발송을 고르면 목록에 적혀 있던 예약 시각을 비운다 (null). 그 뒤 같은 선택은 다시 쓰지 않는다", async () => {
  const h = harness(testMode);
  const utc = futureUtc();
  await h.notices.writeNoticeLists(h.batch, h.candidates, scheduledFor(utc));
  const [notice] = h.rowsOf(NOTICE_LIST);
  const before = h.calls.length;
  const cleared = await h.notices.writeNoticeLists(h.batch, h.candidates, { ...IMMEDIATE, seenScheduledAt: utc });
  assert.equal(notice.ScheduledAt, null);
  assert.equal(notice.NoticeStatus, "작성중");
  assert.deepEqual(clone(cleared.schedule), { mode: "immediate", scheduledAt: "", change: "cleared" });
  assert.deepEqual(scheduledAtWrites(h.calls.slice(before)).map(body => body.ScheduledAt), [null]);
  const writes = posts(h.calls).length;
  const again = await h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE);
  assert.equal(again.notice, "unchanged");
  assert.deepEqual(clone(again.schedule), { mode: "immediate", scheduledAt: "", change: "unchanged" });
  assert.equal(posts(h.calls).length, writes);
  assertNeverWritten(h.calls);
});

test("담당자가 목록에 직접 적어 둔 예약 시각은 화면에 보이던 값과 같을 때만 덮는다 (다르면 아무것도 쓰지 않고 멈춘다)", async () => {
  const h = harness(testMode);
  await h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE);
  const [notice] = h.rowsOf(NOTICE_LIST);
  const typed = futureUtc(3); // 담당자가 SharePoint 화면에서 직접 적은 값
  notice.ScheduledAt = typed;
  const mine = futureUtc(5);
  // 앱 화면은 비어 있다고 알고 있었다 (그 뒤에 적혔다): 예약을 골랐든 바로 발송을 골랐든 덮지 않는다
  for (const send of [scheduledFor(mine, ""), IMMEDIATE]) {
    const before = posts(h.calls).length;
    await assert.rejects(h.notices.writeNoticeLists(h.batch, h.candidates, send), /화면에 보이던 값과 다릅니다.*아무것도 쓰지 않았습니다/);
    assert.equal(posts(h.calls).length, before);
    assert.equal(notice.ScheduledAt, typed);
  }
  // 화면에서 그 값을 보고 다른 시각을 골랐다: 그 값으로 바꿔 쓴다
  const written = await h.notices.writeNoticeLists(h.batch, h.candidates, scheduledFor(mine, typed));
  assert.equal(notice.ScheduledAt, mine);
  assert.deepEqual(clone(written.schedule), { mode: "scheduled", scheduledAt: mine, change: "written" });
});

test("검증완료 뒤에 발송 방식을 바꿔 쓰면 작성중으로 돌아가 다시 검증·승인해야 한다. 같은 선택이면 그대로 둔다", async () => {
  const h = harness(testMode);
  await h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE);
  const [notice] = h.rowsOf(NOTICE_LIST);
  notice.NoticeStatus = "검증완료"; // 흐름이 검증을 마쳤다
  const same = await h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE);
  assert.equal(same.notice, "unchanged");
  assert.equal(notice.NoticeStatus, "검증완료");
  const utc = futureUtc();
  const changed = await h.notices.writeNoticeLists(h.batch, h.candidates, scheduledFor(utc));
  assert.equal(changed.notice, "updated");
  assert.equal(notice.NoticeStatus, "작성중");
  assert.equal(notice.ScheduledAt, utc);
});

test("승인요청·발송중이면 발송 방식을 어떻게 골라도 아무것도 쓰지 않는다 (승인 뒤에는 앱이 바꾸지 못한다)", async () => {
  for (const status of ["승인요청", "발송중"]) {
    const h = harness(testMode);
    await h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE);
    const [notice] = h.rowsOf(NOTICE_LIST);
    notice.NoticeStatus = status;
    const before = posts(h.calls).length;
    for (const send of [scheduledFor(futureUtc()), IMMEDIATE]) {
      await assert.rejects(h.notices.writeNoticeLists(h.batch, h.candidates, send), new RegExp(`「${status}」라 쓰지 않았습니다. 흐름이 끝난 뒤 다시 쓰세요`), status);
    }
    assert.equal(posts(h.calls).length, before, status);
    assert.equal(notice.NoticeStatus, status);
    assert.ok(!notice.ScheduledAt, status);
  }
});

test("결과안내 목록에 ScheduledAt 열이 없으면 바로 발송은 그대로 쓰고, 예약 발송은 아무것도 쓰지 않고 이유를 알린다", async () => {
  const h = harness(testMode);
  withoutScheduledAtColumn(h);
  await assert.rejects(h.notices.writeNoticeLists(h.batch, h.candidates, scheduledFor(futureUtc())), /\(ScheduledAt\) 열이 아직 없어.*「바로 발송」만 쓸 수 있습니다/s);
  assert.equal(posts(h.calls).length, 0);
  assert.equal(h.rowsOf(NOTICE_LIST).length, 0);
  const result = await h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE);
  assert.equal(result.notice, "created");
  assert.deepEqual(clone(result.schedule), { mode: "immediate", scheduledAt: "", change: "unchanged" });
  assert.equal(scheduledAtWrites(h.calls).length, 0);
  assert.equal(h.rowsOf(RECIPIENT_LIST).length, h.candidates.length);
  assert.equal(posts(h.calls).filter(c => /ScheduledAt/.test(c.body ?? "")).length, 0, "열이 없는 목록에는 그 열을 쓰는 요청을 보내지 않는다");
});

test("열이 없다는 오류가 아닌 읽기 오류(500)는 열이 없는 것으로 보지 않고 아무것도 쓰지 않은 채 원문 오류로 멈춘다", async () => {
  const h = harness(testMode, { failures: { [NOTICE_LIST]: { statusCode: 500, body: { error: "status 500" } } } });
  await assert.rejects(h.notices.writeNoticeLists(h.batch, h.candidates, scheduledFor(futureUtc())), /SharePoint HTTP 500:/);
  assert.equal(posts(h.calls).length, 0);
});

test("loadNoticeSchedule: 행이 없으면 found=false, 있으면 상태와 예약 시각, 열이 없는 목록이면 column=false (화면이 예약 발송을 막는 근거)", async () => {
  const h = harness(testMode);
  assert.deepEqual(clone(await h.notices.  loadNoticeSchedule(h.batch)), { found: false, status: "", scheduledAt: "", column: true, runRequest: "", senderMailbox: "" });
  const utc = futureUtc();
  await h.notices.writeNoticeLists(h.batch, h.candidates, scheduledFor(utc));
  assert.deepEqual(clone(await h.notices.loadNoticeSchedule(h.batch)),   { found: true, status: "작성중", scheduledAt: utc, column: true, runRequest: "", senderMailbox: base.SENDER_MAILBOX });
  const g = harness(testMode);
  withoutScheduledAtColumn(g);
  assert.deepEqual(clone(await g.notices.loadNoticeSchedule(g.batch)), { found: false, status: "", scheduledAt: "", column: false, runRequest: "", senderMailbox: "" });
  assert.equal(posts(g.calls).length, 0, "읽기만 한다");
});

// ── 분야별 발송 (Wave 2 T2 · 결정 D2): 전체 회차 안내(기본)와 분야 안내 건 ─────────────────────────
// 샘플 회차(2026-1)의 응시자 6명: SW개발(=SW(WEB)) 2명 · Cloud 1명 · AA 1명 · 표준 기술분야에 없는 「Data / AI」 1명 · 「정보보안」 1명.
// 대상자 행의 고유 키는 「안내코드|EmployeeId」라 안내 코드가 다르면 SharePoint가 겹침을 막지 못한다. 겹침은 앱이 쓰기 전에 읽어서 막는다
const live = { ...base, NOTICE_TEST_MODE: false, PRODUCTION_TEST_RECIPIENT: mailbox("operator") };
const ALL_CODE = "CONTOSO-2026-1";
const SW_CODE = `${ALL_CODE}-SW_WEB`;
const CLOUD_CODE = `${ALL_CODE}-CLOUD`;
const everyone = { kind: "all" };
const fieldOf = field => ({ kind: "field", field });
const writeScope = (h, scope, send = IMMEDIATE) => h.notices.writeNoticeLists(h.batch, h.candidates, send, undefined, scope);
const idsOf = (h, track) => h.candidates.filter(c => c.track === track).map(c => c.id);
const rowsOfCode = (h, code) => h.rowsOf(RECIPIENT_LIST).filter(r => r.NoticeCode === code);
const noticeOfCode = (h, code) => h.rowsOf(NOTICE_LIST).find(r => r.NoticeCode === code);

test("전체 회차(기본): 범위를 주지 않아도 전체를 골라도 같다. 안내 코드는 CONTOSO-{year}-{round} 그대로이고 응시자 전원이 안내 건 하나에 들어간다", async () => {
  const h = harness(live);
  const first = await h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE);
  assert.equal(first.notice, "created");
  const again = await writeScope(h, everyone);
  assert.equal(again.notice, "unchanged");
  assert.deepEqual(h.rowsOf(NOTICE_LIST).map(n => [n.NoticeCode, n.Title]), [[ALL_CODE, "2026년 1차 기술인증제 결과 안내"]]);
  const recipients = h.rowsOf(RECIPIENT_LIST);
  assert.equal(recipients.length, 6);
  assert.ok(recipients.every(r => r.NoticeCode === ALL_CODE && r.RecipientKey === `${ALL_CODE}|${r.EmployeeId}`));
});

test("분야 하나: 그 분야 사람만 그 분야 안내 코드로 쓴다. 안내명에 분야 이름이 들어가고, 응시자가 받는 메일 제목·본문은 전체 안내와 같다", async () => {
  const h = harness(live);
  const result = await writeScope(h, fieldOf("SW(WEB)"));
  assert.equal(result.notice, "created");
  const notices = h.rowsOf(NOTICE_LIST);
  assert.equal(notices.length, 1, "분야 안내 건만 만들고 전체 안내 건은 만들지 않는다");
  assert.equal(notices[0].NoticeCode, SW_CODE);
  assert.equal(notices[0].Title, "2026년 1차 기술인증제 결과 안내 · SW(WEB)");
  const recipients = h.rowsOf(RECIPIENT_LIST);
  assert.deepEqual(recipients.map(r => r.EmployeeId).sort(), idsOf(h, "SW개발").sort());
  assert.ok(recipients.every(r => r.NoticeCode === SW_CODE && r.RecipientKey === `${SW_CODE}|${r.EmployeeId}` && r.SendStatus === "대기"));
  const whole = harness(live);
  await writeScope(whole, everyone);
  assert.equal(notices[0].MailSubject, whole.rowsOf(NOTICE_LIST)[0].MailSubject);
  assert.equal(notices[0].BodyHtml, whole.rowsOf(NOTICE_LIST)[0].BodyHtml);
});

test("분야 둘: 서로 다른 안내 건 둘로 쓰이고 안내 건마다 그 분야 사람만 들어간다. 사람이 겹치지 않으면 막히지 않고, 같은 분야를 다시 써도 바뀌는 것이 없다", async () => {
  const h = harness(live);
  await writeScope(h, fieldOf("SW(WEB)"));
  const cloud = await writeScope(h, fieldOf("Cloud"));
  assert.equal(cloud.notice, "created");
  assert.deepEqual(h.rowsOf(NOTICE_LIST).map(n => n.NoticeCode).sort(), [CLOUD_CODE, SW_CODE]);
  assert.deepEqual(rowsOfCode(h, SW_CODE).map(r => r.EmployeeId).sort(), idsOf(h, "SW개발").sort());
  assert.deepEqual(rowsOfCode(h, CLOUD_CODE).map(r => r.EmployeeId), idsOf(h, "Cloud"));
  assert.equal(h.rowsOf(RECIPIENT_LIST).length, 3);
  const posted = posts(h.calls).length;
  const again = await writeScope(h, fieldOf("SW(WEB)"));
  assert.equal(again.notice, "unchanged");
  assert.equal(posts(h.calls).length, posted, "자기 안내 건의 행은 겹침이 아니라서 막히지도 쓰지도 않는다");
});

test("전체 안내가 이미 있으면 분야 안내는 아무것도 쓰지 않고 멈춘다 (같은 사람이 두 번 받지 않게). 이유에 사람 수·이름·안내 건·상태가 보인다", async () => {
  const h = harness(live);
  await writeScope(h, everyone);
  const before = posts(h.calls).length;
  await assert.rejects(writeScope(h, fieldOf("SW(WEB)")), error => {
    assert.match(error.message, /^SW\(WEB\) 분야 안내의 대상 2명 중 2명\(.+\)이 같은 회차의 다른 안내 건에 이미 올라 있어 아무것도 쓰지 않았습니다/);
    for (const c of h.candidates.filter(c => c.track === "SW개발")) assert.ok(error.message.includes(c.name), c.name);
    assert.match(error.message, /겹친 곳 — 전체 회차 안내 건\(CONTOSO-2026-1\): 대기 2명/);
    assert.match(error.message, /「제외」/);
    return true;
  });
  assert.equal(posts(h.calls).length, before, "쓰기 요청이 없어야 한다");
  assert.equal(noticeOfCode(h, SW_CODE), undefined, "분야 안내 건의 행도 만들지 않는다");
});

test("분야 안내가 이미 있으면 전체 안내도 멈춘다. 발송완료인 행이 겹쳐도 같고, 되돌릴 수 없다고 알린다", async () => {
  const h = harness(live);
  await writeScope(h, fieldOf("SW(WEB)"));
  for (const row of rowsOfCode(h, SW_CODE)) row.SendStatus = "발송완료";
  const before = posts(h.calls).length;
  await assert.rejects(writeScope(h, everyone), error => {
    assert.match(error.message, /^전체 회차 안내의 대상 6명 중 2명\(/);
    assert.match(error.message, /겹친 곳 — SW\(WEB\) 분야 안내 건\(CONTOSO-2026-1-SW_WEB\): 발송완료 2명/);
    assert.match(error.message, /「발송완료」인 사람은 되돌릴 수 없으니/);
    return true;
  });
  assert.equal(posts(h.calls).length, before);
  assert.equal(h.rowsOf(NOTICE_LIST).length, 1);
  assert.equal(noticeOfCode(h, ALL_CODE), undefined);
});

test("겹친 행을 「제외」로 바꾸면 겹침이 풀려 쓸 수 있다. 다른 회차(CONTOSO-2026-10)의 행은 겹침으로 보지 않는다", async () => {
  const h = harness(live);
  await writeScope(h, fieldOf("SW(WEB)"));
  // 같은 사람이 10차 안내 건에 있어도 이 회차(1차)와 관계없다. 코드가 「CONTOSO-2026-1」로 시작하는 다른 회차이므로 접두사 비교가 하이픈까지 봐야 한다
  h.rowsOf(NOTICE_LIST).push({ Id: 901, NoticeCode: "CONTOSO-2026-10", NoticeStatus: "작성중", Title: "10차" });
  idsOf(h, "SW개발").forEach((id, i) => h.rowsOf(RECIPIENT_LIST).push({ Id: 910 + i, NoticeCode: "CONTOSO-2026-10", EmployeeId: id, RecipientKey: `CONTOSO-2026-10|${id}`, SendStatus: "발송완료" }));
  await assert.rejects(writeScope(h, everyone), error => {
    assert.match(error.message, /SW\(WEB\) 분야 안내 건\(CONTOSO-2026-1-SW_WEB\): 대기 2명/);
    assert.ok(!error.message.includes("CONTOSO-2026-10"), error.message);
    return true;
  });
  for (const row of rowsOfCode(h, SW_CODE)) row.SendStatus = "제외";
  const written = await writeScope(h, everyone);
  assert.equal(written.notice, "created");
  assert.equal(rowsOfCode(h, ALL_CODE).length, 6);
});

test("대상자가 0명인 분야는 요청을 하나도 보내지 않고 멈춘다", async () => {
  const h = harness(live);
  await assert.rejects(writeScope(h, fieldOf("QA")), /QA 분야 안내: 이 회차에 QA 분야 응시자가 없어 쓸 대상자가 없습니다\. 아무것도 쓰지 않았습니다/);
  assert.equal(h.calls.length, 0);
  assert.equal(h.rowsOf(NOTICE_LIST).length, 0);
  assert.equal(h.rowsOf(RECIPIENT_LIST).length, 0);
});

test("분야 안내 코드 접미사가 정해져 있지 않은 이름(표준 기술분야에 없는 「Data / AI」)은 요청 전에 멈춘다. 그 분야 사람도 전체 회차 안내에는 담긴다", async () => {
  const h = harness(live);
  await assert.rejects(writeScope(h, fieldOf("Data / AI")), /「Data \/ AI」.*접미사가 정해져 있지 않아.*전체 회차 안내에는 담깁니다/);
  assert.equal(h.calls.length, 0);
  assert.equal((await writeScope(h, everyone)).notice, "created");
  assert.equal(h.rowsOf(RECIPIENT_LIST).length, 6);
});

test("발송 방식은 안내 건마다 따로다. 분야 안내의 예약 시각은 다른 안내 건을 건드리지 않고, 화면용 읽기도 그 안내 건의 행만 본다", async () => {
  const h = harness(live);
  const utc = futureUtc();
  const sw = await writeScope(h, fieldOf("SW(WEB)"), scheduledFor(utc));
  assert.deepEqual(clone(sw.schedule), { mode: "scheduled", scheduledAt: utc, change: "written" });
  const cloud = await writeScope(h, fieldOf("Cloud"), IMMEDIATE);
  assert.deepEqual(clone(cloud.schedule), { mode: "immediate", scheduledAt: "", change: "unchanged" });
  assert.equal(noticeOfCode(h, SW_CODE).ScheduledAt, utc);
  assert.ok(!noticeOfCode(h, CLOUD_CODE).ScheduledAt);
  assert.deepEqual(clone(await h.notices.loadNoticeSchedule(h.batch, fieldOf("SW(WEB)"))), { found: true, status: "작성중",   scheduledAt: utc, column: true, runRequest: "", senderMailbox: base.SENDER_MAILBOX });
    assert.deepEqual(clone(await h.notices.loadNoticeSchedule(h.batch, fieldOf("Cloud"))), { found: true, status: "작성중", scheduledAt: "", column: true, runRequest: "", senderMailbox: base.SENDER_MAILBOX });
    assert.deepEqual(clone(await h.notices.loadNoticeSchedule(h.batch, everyone)), { found: false, status: "", scheduledAt: "", column: true, runRequest: "", senderMailbox: "" });
    assert.deepEqual(clone(await h.notices.loadNoticeSchedule(h.batch)), { found: false, status: "", scheduledAt: "", column: true, runRequest: "", senderMailbox: "" });
  const later = futureUtc(4);
  await writeScope(h, fieldOf("Cloud"), scheduledFor(later));
  assert.equal(noticeOfCode(h, CLOUD_CODE).ScheduledAt, later);
  assert.equal(noticeOfCode(h, SW_CODE).ScheduledAt, utc, "다른 안내 건의 예약 시각은 그대로");
});

test("발송 중인 안내 건이 있어도 다른 분야 안내 건은 쓸 수 있다 (막는 것은 그 안내 건 자신의 상태뿐이다)", async () => {
  const h = harness(live);
  await writeScope(h, fieldOf("SW(WEB)"));
  noticeOfCode(h, SW_CODE).NoticeStatus = "발송중";
  assert.equal((await writeScope(h, fieldOf("Cloud"))).notice, "created");
  await assert.rejects(writeScope(h, fieldOf("SW(WEB)")), /「발송중」라 쓰지 않았습니다/);
});

test("테스트 모드: 안내 건마다 테스트 사서함을 따로 배정한다 (분야 안내 건 둘이 같은 테스트 사서함을 각자 쓴다). 실제 주소는 쓰지 않는다", async () => {
  const h = harness(testMode);
  await writeScope(h, fieldOf("SW(WEB)"));
  await writeScope(h, fieldOf("Cloud"));
  const mailboxesOf = code => rowsOfCode(h, code).map(r => r.RecipientEmail).sort();
  assert.deepEqual(mailboxesOf(SW_CODE), [mailbox("tester1"), mailbox("tester2")]);
  assert.deepEqual(mailboxesOf(CLOUD_CODE), [mailbox("tester1")]);
  assert.ok(h.rowsOf(RECIPIENT_LIST).every(r => r.RecipientEmail.endsWith(".invalid")));
  assert.deepEqual(h.rowsOf(NOTICE_LIST).map(n => n.TestRecipient), [mailbox("tester1"), mailbox("tester1")]);
});

test("운영 현황용 읽기: 이 회차의 안내 건 전부와 그 대상자 행을 안내 코드를 붙여 읽는다 (다른 회차의 행은 읽지 않는다)", async () => {
  const h = harness(live);
  await writeScope(h, fieldOf("Cloud"));
  await writeScope(h, fieldOf("SW(WEB)"));
  h.rowsOf(NOTICE_LIST).push({ Id: 901, NoticeCode: "CONTOSO-2026-10", NoticeStatus: "작성중", Title: "10차" }, { Id: 902, NoticeCode: "CONTOSO-2026-10-QA", NoticeStatus: "작성중", Title: "10차 QA" });
  const round = await h.notices.loadRoundNotices(h.batch);
  assert.deepEqual(clone(round.notices).map(n => [n.code, n.status]), [[SW_CODE, "작성중"], [CLOUD_CODE, "작성중"]], "표준 기술분야 순서");
  assert.equal(round.truncated, false);
  const rows = await h.notices.loadRoundRecipientRows(h.batch, round.notices);
  const byCode = {};
  for (const r of rows.rows) byCode[r.noticeCode] = (byCode[r.noticeCode] ?? 0) + 1;
  assert.deepEqual(byCode, { [SW_CODE]: 2, [CLOUD_CODE]: 1 });
  assert.equal(rows.truncated, false);
});

test("겹침 확인(읽기 전용): 이 범위의 대상이 다른 안내 건에 올라 있는지 읽어 알린다. 자기 안내 건의 행은 겹침이 아니다", async () => {
  const h = harness(live);
  await writeScope(h, fieldOf("SW(WEB)"));
  const swIds = idsOf(h, "SW개발");
  const cloudIds = idsOf(h, "Cloud");
  const before = posts(h.calls).length;
  assert.deepEqual(clone(await h.notices.loadScopeOverlaps(h.batch, cloudIds, fieldOf("Cloud"))), { overlaps: [], incomplete: false });
  const some = clone(await h.notices.loadScopeOverlaps(h.batch, [...swIds, ...cloudIds], everyone));
  assert.deepEqual(some.overlaps.map(o => [o.id, o.noticeCode, o.status]).sort(), swIds.map(id => [id, SW_CODE, "대기"]).sort());
  assert.equal(some.incomplete, false);
  assert.deepEqual(clone(await h.notices.loadScopeOverlaps(h.batch, swIds, fieldOf("SW(WEB)"))), { overlaps: [], incomplete: false });
  assert.equal(posts(h.calls).length, before, "읽기만 한다");
});

test("겹침을 읽지 못하면 아무것도 쓰지 않고 멈춘다: 읽기 오류는 원문 오류로, 한 번에 읽는 상한을 넘겨 다 읽지 못해도 멈춘다 (모르는 채로 통과시키지 않는다)", async () => {
  const h = harness(live);
  await writeScope(h, fieldOf("SW(WEB)"));
  const original = h.client.executeAsync.bind(h.client);
  let mode = "error";
  h.client.executeAsync = async request => {
    const http = request.connectorOperation.parameters.parameters;
    const readsSw = http.method === "GET" && http.uri.includes(`getbytitle('${RECIPIENT_LIST}')`) && decodeURIComponent(http.uri).includes(`NoticeCode eq '${SW_CODE}'`);
    if (!readsSw) return original(request);
    if (mode === "error") return { success: true, data: { statusCode: 500, body: { error: "status 500" } } };
    const response = await original(request);
    response.data.body["odata.nextLink"] = "https://example.com/next";
    return response;
  };
  const before = posts(h.calls).length;
  await assert.rejects(writeScope(h, fieldOf("Cloud")), /SharePoint HTTP 500:/);
  mode = "truncated";
  await assert.rejects(writeScope(h, fieldOf("Cloud")), /한 번에 읽는 상한까지 읽고도 끝나지 않아.*아무것도 쓰지 않았습니다/);
  assert.equal(posts(h.calls).length, before, "쓰기 요청이 없어야 한다");
  assert.equal(noticeOfCode(h, CLOUD_CODE), undefined);
  // 화면용 읽기: 다 읽지 못했다는 사실을 알려 주어 버튼을 닫게 하고, 읽기 오류는 그대로 던진다
  assert.equal(clone(await h.notices.loadScopeOverlaps(h.batch, idsOf(h, "Cloud"), fieldOf("Cloud"))).incomplete, true);
  mode = "error";
  await assert.rejects(h.notices.loadScopeOverlaps(h.batch, idsOf(h, "Cloud"), fieldOf("Cloud")), /SharePoint HTTP 500:/);
});

test("scopeTargets · noticeCodeOf: 전체는 전원, 분야는 그 분야 사람만 (직무명을 표준 기술분야로 본다). 접미사 없는 분야의 안내 코드는 만들지 못한다", async () => {
  const { notices, candidates, batch } = harness(live);
  const targets = (scope) => clone(notices.scopeTargets(candidates, scope)).map(c => c.id);
  assert.equal(targets(everyone).length, 6);
  assert.deepEqual(targets(fieldOf("SW(WEB)")).sort(), candidates.filter(c => c.track === "SW개발").map(c => c.id).sort());
  assert.equal(targets(fieldOf("AA")).length, 1);
  assert.equal(targets(fieldOf("Data / AI")).length, 1);
  assert.equal(targets(fieldOf("QA")).length, 0);
  assert.equal(notices.noticeCodeOf(batch), ALL_CODE);
  assert.equal(notices.noticeCodeOf(batch, everyone), ALL_CODE);
  assert.equal(notices.noticeCodeOf(batch, fieldOf("SW(WEB)")), SW_CODE);
  assert.throws(() => notices.noticeCodeOf(batch, fieldOf("Data / AI")), /접미사가 정해져 있지 않아/);
});

// ── 재발송 준비 (Wave 2 T5): 운영 현황에서 고른 「오류」 행(반송 포함)을 「대기」로 ─────────────────────────
// 누구를 되돌리는지는 tests/resendPlan.test.ts, 쓰기 절차는 tests/noticeResend.test.ts. 여기서는 화면이 부르는 함수가
// 안내 건마다 나눠 처리하고, 막히거나 실패해도 던지지 않고 안내 건의 오류로 돌려주는지, 되돌린 뒤 운영 현황 읽기에 어떻게 보이는지를 본다
const pick = (noticeCode, employeeId) => ({ noticeCode, employeeId });
const BOUNCE = "반송: 사서함이 없습니다 (550 5.1.1)";
/** 분야 안내 건 둘(SW(WEB) 2명 · Cloud 1명)을 쓰고 발송이 끝난 모습으로 만든다. SW 한 명은 반송, 한 명은 발송완료, Cloud 한 명은 반송이 아닌 오류 */
async function afterSending() {
  const h = harness(live);
  await writeScope(h, fieldOf("SW(WEB)"));
  await writeScope(h, fieldOf("Cloud"));
  for (const code of [SW_CODE, CLOUD_CODE]) noticeOfCode(h, code).NoticeStatus = "발송종료";
  const [swBounced, swSent] = rowsOfCode(h, SW_CODE);
  Object.assign(swBounced, { SendStatus: "오류", ErrorMessage: BOUNCE });
  Object.assign(swSent, { SendStatus: "발송완료", SentAt: "2026-11-02T01:05:00Z" });
  const [cloudFailed] = rowsOfCode(h, CLOUD_CODE);
  Object.assign(cloudFailed, { SendStatus: "오류", ErrorMessage: "[수신자] 주소가 올바르지 않습니다" });
  return { h, swBounced, swSent, cloudFailed };
}

test("재발송 준비: 고른 오류 행만 「대기」로 되돌리고 ErrorMessage를 비운다. 안내 건마다 따로 처리하고 진행은 합쳐서 알린다. 결과안내 행은 그대로", async () => {
  const { h, swBounced, swSent, cloudFailed } = await afterSending();
  const noticesBefore = JSON.stringify(h.rowsOf(NOTICE_LIST));
  const progress = [];
  const outcomes = clone(await h.notices.prepareRecipientResend(h.batch, [pick(SW_CODE, swBounced.EmployeeId), pick(CLOUD_CODE, cloudFailed.EmployeeId)], (done, total) => progress.push([done, total])));
  assert.deepEqual(outcomes, [
    { noticeCode: SW_CODE, result: { noticeCode: SW_CODE, reset: [swBounced.EmployeeId], skipped: [], conflicts: [] } },
    { noticeCode: CLOUD_CODE, result: { noticeCode: CLOUD_CODE, reset: [cloudFailed.EmployeeId], skipped: [], conflicts: [] } },
  ]);
  for (const row of [swBounced, cloudFailed]) {
    assert.equal(row.SendStatus, "대기", row.EmployeeId);
    assert.equal(row.ErrorMessage, null, row.EmployeeId);
  }
  assert.equal(swSent.SendStatus, "발송완료");
  assert.equal(JSON.stringify(h.rowsOf(NOTICE_LIST)), noticesBefore, "결과안내 행은 건드리지 않는다");
  assert.deepEqual(progress.at(-1), [2, 2]);
  assert.ok(progress.every(([done, total], i) => total === 2 && done >= 1 && done <= 2 && (i === 0 || done >= progress[i - 1][0])), JSON.stringify(progress));
});

test("재발송 준비: 되돌린 뒤 운영 현황 읽기에는 「대기」로 보이고 반송 사유는 비어 있다. 발송완료인 사람은 그대로 발송완료다", async () => {
  const { h, swBounced, swSent } = await afterSending();
  const read = async () => {
    const round = await h.notices.loadRoundNotices(h.batch);
    return clone((await h.notices.loadRoundRecipientRows(h.batch, round.notices)).rows);
  };
  const statusOf = (rows, id) => rows.find(r => r.key === id);
  const before = await read();
  assert.equal(statusOf(before, swBounced.EmployeeId).status, "오류");
  assert.equal(statusOf(before, swBounced.EmployeeId).errorMessage, BOUNCE);
  await h.notices.prepareRecipientResend(h.batch, [pick(SW_CODE, swBounced.EmployeeId), pick(SW_CODE, swSent.EmployeeId)]);
  const after = await read();
  assert.equal(statusOf(after, swBounced.EmployeeId).status, "대기");
  assert.equal(statusOf(after, swBounced.EmployeeId).errorMessage, undefined);
  assert.equal(statusOf(after, swSent.EmployeeId).status, "발송완료");
  assert.equal(statusOf(after, swSent.EmployeeId).sentAt, "2026-11-02T01:05:00Z");
});

test("재발송 준비: 같은 안내 건의 고른 사람 중 발송완료는 이유와 함께 건너뛰고, 오류만 되돌린다", async () => {
  const { h, swBounced, swSent } = await afterSending();
  const [outcome] = clone(await h.notices.prepareRecipientResend(h.batch, [pick(SW_CODE, swSent.EmployeeId), pick(SW_CODE, swBounced.EmployeeId)]));
  assert.deepEqual(outcome.result.reset, [swBounced.EmployeeId]);
  assert.deepEqual(outcome.result.skipped.map(s => s.employeeId), [swSent.EmployeeId]);
  assert.match(outcome.result.skipped[0].reason, /발송완료라 다시 보내지 않습니다/);
  assert.equal(swSent.SendStatus, "발송완료");
});

test("재발송 준비: 이 회차의 안내 건이 아닌 코드(다른 회차 · 모르는 코드)는 요청 없이 건너뛰고 이유를 돌려준다", async () => {
  const h = harness(live);
  const outcomes = clone(await h.notices.prepareRecipientResend(h.batch, [pick("CONTOSO-2026-10", "E1"), pick("CONTOSO-2026-1-qa", "E2"), pick("OTHER", "E3")]));
  assert.deepEqual(outcomes.map(o => o.noticeCode), ["CONTOSO-2026-10", "CONTOSO-2026-1-qa", "OTHER"]);
  for (const o of outcomes) assert.equal(o.error, "이 회차의 안내 건이 아니라 되돌리지 않았습니다");
  assert.equal(h.calls.length, 0, "요청을 하나도 보내지 않는다");
});

test("재발송 준비: 고른 것이 없으면 아무 요청도 하지 않고 빈 결과를 돌려준다", async () => {
  const { h } = await afterSending();
  const before = h.calls.length;
  assert.deepEqual(clone(await h.notices.prepareRecipientResend(h.batch, [])), []);
  assert.equal(h.calls.length, before);
});

test("재발송 준비: 발송 단계인 안내 건은 그 안내 건만 막히고(하나도 쓰지 않는다) 다른 안내 건은 계속한다. 던지지 않는다", async () => {
  const { h, swBounced, cloudFailed } = await afterSending();
  noticeOfCode(h, SW_CODE).NoticeStatus = "발송중";
  const outcomes = clone(await h.notices.prepareRecipientResend(h.batch, [pick(SW_CODE, swBounced.EmployeeId), pick(CLOUD_CODE, cloudFailed.EmployeeId)]));
  assert.match(outcomes[0].error, /발송중/);
  assert.equal(outcomes[0].result, undefined);
  assert.deepEqual(outcomes[1].result.reset, [cloudFailed.EmployeeId]);
  assert.equal(swBounced.SendStatus, "오류");
  assert.equal(swBounced.ErrorMessage, BOUNCE);
  assert.equal(cloudFailed.SendStatus, "대기");
});

test("재발송 준비: 결과안내 행이 없는 안내 코드는 그 안내 건의 오류로 돌려준다 (쓰지 않는다)", async () => {
  const h = harness(live);
  const [outcome] = clone(await h.notices.prepareRecipientResend(h.batch, [pick(SW_CODE, "E1")]));
  assert.match(outcome.error, /결과안내에 CONTOSO-2026-1-SW_WEB 행이 없어/);
  assert.equal(posts(h.calls).length, 0);
});

test("재발송 준비: 읽기가 실패해도 던지지 않고 안내 건마다 오류로 돌려주며, 아무것도 쓰지 않는다", async () => {
  const { h, swBounced, cloudFailed } = await afterSending();
  const original = h.client.executeAsync.bind(h.client);
  h.client.executeAsync = async request => {
    const http = request.connectorOperation.parameters.parameters;
    if (http.method === "GET" && http.uri.includes(`getbytitle('${RECIPIENT_LIST}')`)) return { success: true, data: { statusCode: 500, body: { error: "status 500" } } };
    return original(request);
  };
  const before = posts(h.calls).length;
  const outcomes = clone(await h.notices.prepareRecipientResend(h.batch, [pick(SW_CODE, swBounced.EmployeeId), pick(CLOUD_CODE, cloudFailed.EmployeeId)]));
  assert.equal(outcomes.length, 2);
  for (const o of outcomes) assert.match(o.error, /SharePoint HTTP 500:/);
  assert.equal(posts(h.calls).length, before, "쓰기 요청이 없어야 한다");
  assert.equal(swBounced.SendStatus, "오류");
  assert.equal(cloudFailed.SendStatus, "오류");
});

// 검수 확정 게이트 (검토 B#1·#7): 쓰기 직전 SharePoint에서 회차·공개 실행·진단을 다시 읽어, 하나라도 확정이 아니면 쓰기 요청 없이 멈춘다
const gateEnv = { ...base, NOTICE_TEST_MODE: true, PRODUCTION_TEST_RECIPIENT: "" };
for (const [title, review, pattern] of [
  ["회차가 검수 중", { batch: "Review" }, /회차 검수가 아직 확정되지 않았습니다\(현재: 검수 중\)/],
  ["공개 실행이 검수 중", { run: "AwaitingReview" }, /처리 결과가 아직 확정되지 않았습니다\(현재: 검수 중\)/],
  ["새 처리가 걸려 있음", { pendingRunId: "run-next" }, /새 처리가 걸려 있어/],
]) {
  test(`발송 게이트: ${title}이면 발송 목록을 쓰지 않는다`, async () => {
    const h = harness(gateEnv, { review });
    // 화면 값은 확정으로 두고 서버만 바꿔, 쓰기 함수가 서버를 다시 읽는지 본다
    h.batch.status = "Confirmed";
    await assert.rejects(h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE), pattern);
    assert.equal(posts(h.calls).length, 0, "쓰기 요청이 없어야 한다");
    assert.ok(h.calls.every(c => c.method === "GET"));
  });
}

test("발송 게이트: 실패·취소된 새 처리는 막지 않는다", async () => {
  const h = harness(gateEnv, { review: { pendingRunId: "run-old", pendingStatus: "Failed" } });
  const result = await h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE);
  assert.equal(result.notice, "created");
});

test("발송 게이트: 서버 진단 행이 초안인 사람이 있으면 이름을 보이고 막는다", async () => {
  const probe = harness(gateEnv);
  const draft = probe.candidates[0];
  const h = harness(gateEnv, { review: { diagnostics: [{ EmployeeId: draft.id, Status: "Draft" }] } });
  await assert.rejects(h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE), error => {
    assert.match(error.message, /검수완료가 아닌 대상자 1명/);
    assert.ok(error.message.includes(draft.name));
    return true;
  });
  assert.equal(posts(h.calls).length, 0);
});

test("발송 게이트: 화면이 연 뒤 공개 실행이 바뀌었으면 막는다", async () => {
  const h = harness(gateEnv);
  h.batch.activeRunId = "run-older";
  await assert.rejects(h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE), /공개 결과가 바뀌었습니다/);
  assert.equal(posts(h.calls).length, 0);
});

// 결정기록 J83: 2026 회차에 J73 이전 빌드가 저장한 바이브 가중 점수가 남아 있으면, 일반 양식으로 조용히 보내지 않고 다시 처리할 때까지 막는다
test("발송 게이트: 2026 회차에 옛 바이브 가중 결과가 남은 사람이 있으면 요청 없이 막고 인원을 보인다 (J83)", async () => {
  const h = harness(gateEnv, { keepStaleVibe: true });
  assert.equal(h.batch.year, 2026);
  const stale = h.candidates.filter(c => c.isVibeTrack === true);
  assert.ok(stale.length > 0, "모의 자료에 옛 바이브 대상 행이 있어야 시험이 뜻이 있다");
  await assert.rejects(h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE), error => {
    assert.match(error.message, /^발송 목록을 쓰지 않았습니다\. /);
    assert.ok(error.message.includes(`옛 처리 결과인 대상자 ${stale.length}명`));
    assert.match(error.message, /다시 처리한 뒤/);
    return true;
  });
  assert.equal(h.calls.length, 0, "서버 요청 없이 멈춘다");
  // 같은 사람을 바이브 반영 연도(2027) 회차로 보면 막지 않는다
  const later = harness(gateEnv, { keepStaleVibe: true });
  later.batch.year = 2027;
  const result = await later.notices.writeNoticeLists(later.batch, later.candidates, IMMEDIATE);
  assert.equal(result.notice, "created");
});

test("발송 게이트(검토 B#2): 지금 검수본 결과지 PDF가 없는 사람이 있으면 쓰지 않는다", async () => {
  const probe = harness(gateEnv);
  const [first, ...rest] = probe.candidates;
  const h = harness(gateEnv, { pdfIds: rest.map(c => c.id) });
  await assert.rejects(h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE), error => {
    assert.match(error.message, /결과지 PDF가 없거나 검수를 다시 연 뒤 새로 저장하지 않은 대상자 1명/);
    assert.ok(error.message.includes(first.name));
    return true;
  });
  assert.equal(posts(h.calls).length, 0);
});

// J117 (검토 B#5를 대신한다): 두 분야 응시자는 분야 회차마다 결과지가 따로라 메일도 분야마다 한 통씩 받는다.
// 같은 연·차수의 다른 분야 회차(2026-1-PM ↔ 2026-1-SW_BA) 안내 건에 같은 사람이 있어도 겹침이 아니다. 같은 분야 회차를 다루는 안내 건(그 회차를 담은 묶음 포함)만 겹침이다
test("겹침(J117): 다른 분야 회차 안내 건(대기 · 발송완료)이나 이 회차를 담지 않은 묶음에 같은 사람이 있어도 쓴다. 이 회차를 담은 묶음에 있으면 막는다. 다른 차수(2026-10)는 보지 않는다", async () => {
  const h = harness(live);
  const key = "2026-1-PM";
  h.batch.id = key;
  h.rowsOf("CONTOSO_Batches")[0].Title = key;
  h.rowsOf("CONTOSO_Runs")[0].BatchKey = key;
  const person = h.candidates[0];
  const SIB = "CONTOSO-2026-1-SW_BA", OTHER_BUNDLE = "CONTOSO-2026-1-MULTI-SW_BA-QA", OWN_BUNDLE = "CONTOSO-2026-1-MULTI-PM-QA";
  h.rowsOf(NOTICE_LIST).push({ Id: 801, NoticeCode: SIB, NoticeStatus: "발송종료", Title: "SW(BA)" },
    { Id: 802, NoticeCode: "CONTOSO-2026-10-PM", NoticeStatus: "작성중", Title: "10차" },
    { Id: 803, NoticeCode: OTHER_BUNDLE, NoticeStatus: "작성중", Title: "묶음 SW(BA) · QA" });
  h.rowsOf(RECIPIENT_LIST).push({ Id: 811, NoticeCode: SIB, EmployeeId: person.id, RecipientKey: `${SIB}|${person.id}`, SendStatus: "발송완료" },
    { Id: 812, NoticeCode: "CONTOSO-2026-10-PM", EmployeeId: h.candidates[1].id, RecipientKey: `CONTOSO-2026-10-PM|${h.candidates[1].id}`, SendStatus: "대기" },
    { Id: 813, NoticeCode: OTHER_BUNDLE, EmployeeId: h.candidates[2].id, RecipientKey: `${OTHER_BUNDLE}|${h.candidates[2].id}`, SendStatus: "대기" });
  const ids = h.candidates.map(c => c.id);
  assert.deepEqual(clone(await h.notices.loadScopeOverlaps(h.batch, ids, everyone)), { overlaps: [], incomplete: false });
  h.rowsOf(RECIPIENT_LIST).find(r => r.Id === 811).SendStatus = "대기";
  assert.deepEqual(clone(await h.notices.loadScopeOverlaps(h.batch, ids, everyone)).overlaps, [], "상대 분야 안내 건이 아직 대기여도 같다");
  // 이 회차(PM)를 담은 묶음에 같은 사람이 있으면 진짜 중복이다
  h.rowsOf(NOTICE_LIST).push({ Id: 804, NoticeCode: OWN_BUNDLE, NoticeStatus: "작성중", Title: "묶음 PM · QA" });
  h.rowsOf(RECIPIENT_LIST).push({ Id: 814, NoticeCode: OWN_BUNDLE, EmployeeId: person.id, RecipientKey: `${OWN_BUNDLE}|${person.id}`, SendStatus: "대기" });
  await assert.rejects(writeScope(h, everyone), error => {
    assert.match(error.message, /겹친 곳 — 묶음: PM · QA 안내 건\(CONTOSO-2026-1-MULTI-PM-QA\): 대기 1명\./);
    assert.ok(!error.message.includes(SIB) && !error.message.includes(OTHER_BUNDLE) && !error.message.includes("CONTOSO-2026-10"), error.message);
    return true;
  });
  assert.equal(posts(h.calls).length, 0);
  h.rowsOf(RECIPIENT_LIST).find(r => r.Id === 814).SendStatus = "제외";
  assert.equal((await writeScope(h, everyone)).notice, "created");
  assert.ok(rowsOfCode(h, "CONTOSO-2026-1-PM").some(r => r.EmployeeId === person.id && r.SendStatus === "대기"), "두 분야 응시자도 PM 안내 건에 들어간다");
  assert.equal(rowsOfCode(h, SIB)[0].SendStatus, "대기", "다른 분야 안내 건의 행은 건드리지 않는다");
});
// ── 여러 분야 묶음 안내 (J112) ─────────────────────────
// 샘플 회차(2026-1)의 응시자 6명을 같은 차수의 분야 회차 셋으로 나눈다: 2026-1-PM(앞 2명, 공개 실행 run-ready) · 2026-1-QA(가운데 2명, run-qa) · 2026-1-SW_BA(뒤 2명, run-ba).
// 묶음 안내는 결과안내 1행 + 담은 회차 응시자 전원의 대상자 행이다. 흐름은 안내 코드 하나로만 대상자를 고르므로 그대로 돈다
const PM_QA = "CONTOSO-2026-1-MULTI-PM-QA";
const MODE_LOGS = "CONTOSO_ValidationLogs";
function fieldRounds(h, review = {}) {
  const parts = [["PM", "run-ready", 0], ["QA", "run-qa", 2], ["SW_BA", "run-ba", 4]];
  return Object.fromEntries(parts.map(([slug, runId, from], i) => {
    const id = `2026-1-${slug}`;
    if (i === 0) { h.rowsOf("CONTOSO_Batches")[0].Title = id; h.rowsOf("CONTOSO_Runs")[0].BatchKey = id; }
    else {
      h.rowsOf("CONTOSO_Batches").push({ Id: 9100 + i, Title: id, Status: review[slug]?.batch ?? "Confirmed", ActiveRunId: runId, PendingRunId: "", "odata.etag": '"1"' });
      h.rowsOf("CONTOSO_Runs").push({ Id: 9200 + i, Title: runId, BatchKey: id, Status: review[slug]?.run ?? "Completed", "odata.etag": '"1"' });
    }
    return [slug, { batch: { ...clone(h.batch), id, activeRunId: runId }, candidates: h.candidates.slice(from, from + 2) }];
  }));
}
const modeLogs = h => h.rowsOf(MODE_LOGS).filter(r => r.Code === "NOTICE_LIST_MODE")
  .map(r => { const d = JSON.parse(r.Detail); return [r.BatchKey, r.RunId, d.noticeCode, d.testMode, d.complete].join(" "); });

test("묶음 안내(J112): 같은 차수 분야 회차 둘을 결과안내 1행(묶음 코드 · 안내명)과 두 회차 응시자 전원의 대상자 행으로 쓴다. 메일 제목 · 본문은 전체 안내와 같고, 모드 기록은 회차(공개 실행)마다 남는다. 고른 순서를 바꿔 다시 써도 같은 안내 건이다", async () => {
  const h = harness(live);
  const { PM, QA } = fieldRounds(h);
  assert.equal(h.notices.bundleCodeOf([QA, PM]), PM_QA);
  assert.equal((await h.notices.writeBundleNoticeLists([QA, PM], IMMEDIATE)).notice, "created");
  assert.deepEqual(h.rowsOf(NOTICE_LIST).map(n => [n.NoticeCode, n.Title]), [[PM_QA, "2026년 1차 기술인증제 결과 안내 · 묶음: PM · QA"]]);
  const rows = rowsOfCode(h, PM_QA);
  assert.equal(h.rowsOf(RECIPIENT_LIST).length, 4);
  assert.deepEqual(rows.map(r => r.EmployeeId).sort(), [...PM.candidates, ...QA.candidates].map(c => c.id).sort());
  assert.ok(rows.every(r => r.RecipientKey === `${PM_QA}|${r.EmployeeId}` && r.SendStatus === "대기" && r.ResultPdfUrl));
  const whole = harness(live);
  await writeScope(whole, everyone);
  assert.equal(noticeOfCode(h, PM_QA).MailSubject, whole.rowsOf(NOTICE_LIST)[0].MailSubject);
  assert.equal(noticeOfCode(h, PM_QA).BodyHtml, whole.rowsOf(NOTICE_LIST)[0].BodyHtml);
  assert.deepEqual(modeLogs(h).sort(), [
    `2026-1-PM run-ready ${PM_QA} false false`, `2026-1-PM run-ready ${PM_QA} false true`,
    `2026-1-QA run-qa ${PM_QA} false false`, `2026-1-QA run-qa ${PM_QA} false true`,
  ]);
  const posted = posts(h.calls).length;
  assert.equal((await h.notices.writeBundleNoticeLists([PM, QA], IMMEDIATE)).notice, "unchanged");
  assert.equal(posts(h.calls).length, posted, "바뀐 것이 없으면 목록도 모드 기록도 다시 쓰지 않는다");
  assert.equal(h.rowsOf(NOTICE_LIST).length, 1);
});

test("묶음 안내(테스트 모드): 대상자는 전원 테스트 사서함으로 쓰고, 시험 열람 권한은 회차마다 그 회차 공개 실행과 그 회차 사람의 결과지로 더한다", async () => {
  const h = harness(testMode);
  const { PM, QA } = fieldRounds(h);
  await h.notices.writeBundleNoticeLists([PM, QA], IMMEDIATE);
  const ids = m => m.candidates.map(c => c.id).sort();
  assert.deepEqual(h.testGrants.map(g => [g.batchKey, g.runId, g.items.map(i => i.employeeId).sort()]), [["2026-1-PM", "run-ready", ids(PM)], ["2026-1-QA", "run-qa", ids(QA)]]);
  assert.ok(h.testGrants.every(g => g.items.every(i => i.url.includes(`/pdf-${i.employeeId}-`))));
  const rows = rowsOfCode(h, PM_QA);
  assert.equal(rows.length, 4);
  assert.ok(rows.every(r => [mailbox("tester1"), mailbox("tester2")].includes(r.RecipientEmail)));
  assert.ok(modeLogs(h).every(line => line.endsWith(" true false") || line.endsWith(" true true")), "테스트 모드로 쓴 기록");
});

test("묶음 게이트: 담은 회차 하나라도 검수 확정이 아니거나 결과지 PDF가 지금 검수본이 아니면 아무것도 쓰지 않고 그 회차 이름을 붙여 알린다", async () => {
  const review = harness(gateEnv);
  const { PM, QA } = fieldRounds(review, { QA: { batch: "Review" } });
  await assert.rejects(review.notices.writeBundleNoticeLists([PM, QA], IMMEDIATE), error => {
    assert.match(error.message, /^QA 회차: 발송 목록을 쓰지 않았습니다\. 회차 검수가 아직 확정되지 않았습니다\(현재: 검수 중\)/);
    return true;
  });
  assert.equal(posts(review.calls).length, 0, "PM 회차가 확정이어도 아무것도 쓰지 않는다");

  const probe = harness(gateEnv);
  const missing = probe.candidates[3];
  const pdf = harness(gateEnv, { pdfIds: probe.candidates.filter(c => c.id !== missing.id).map(c => c.id) });
  const rounds = fieldRounds(pdf);
  await assert.rejects(pdf.notices.writeBundleNoticeLists([rounds.PM, rounds.QA], IMMEDIATE), error => {
    assert.match(error.message, /^QA 회차: 발송 목록을 쓰지 않았습니다\. .*결과지 PDF가 없거나 검수를 다시 연 뒤 새로 저장하지 않은 대상자 1명/);
    assert.ok(error.message.includes(missing.name));
    return true;
  });
  assert.equal(posts(pdf.calls).length, 0);
});

test("묶음 게이트: 담은 회차에 옛 바이브 가중 결과가 남은 사람이 있으면 요청 없이 그 회차 이름을 붙여 막는다 (J83)", async () => {
  const h = harness(gateEnv, { keepStaleVibe: true });
  const rounds = fieldRounds(h);
  const members = [rounds.PM, rounds.QA, rounds.SW_BA];
  const first = members.find(m => m.candidates.some(c => c.isVibeTrack === true));
  assert.ok(first, "모의 자료에 옛 바이브 대상 행이 있어야 시험이 뜻이 있다");
  const label = { "2026-1-PM": "PM", "2026-1-QA": "QA", "2026-1-SW_BA": "SW(BA)" }[first.batch.id];
  await assert.rejects(h.notices.writeBundleNoticeLists(members, IMMEDIATE), error => {
    assert.ok(error.message.startsWith(`발송 목록을 쓰지 않았습니다. ${label} 회차: `), error.message);
    assert.ok(error.message.includes("옛 처리 결과인 대상자 "), error.message);
    return true;
  });
  assert.equal(h.calls.length, 0, "서버 요청 없이 멈춘다");
});

test("묶음 겹침: 담은 분야 회차의 개별 안내에 이미 있는 사람이 있으면 묶음을 쓰지 않는다. 반대로 묶음에 들어간 사람을 분야 회차 개별 안내로 쓰려 해도 막힌다. 다른 차수(2026-10)는 보지 않는다", async () => {
  const h = harness(live);
  const { PM, QA } = fieldRounds(h);
  const PM_CODE = "CONTOSO-2026-1-PM";
  assert.equal((await h.notices.writeNoticeLists(PM.batch, PM.candidates, IMMEDIATE)).notice, "created");
  const OTHER = "CONTOSO-2026-10-MULTI-PM-QA";
  h.rowsOf(NOTICE_LIST).push({ Id: 803, NoticeCode: OTHER, NoticeStatus: "작성중", Title: "10차 묶음" });
  h.rowsOf(RECIPIENT_LIST).push({ Id: 813, NoticeCode: OTHER, EmployeeId: QA.candidates[0].id, RecipientKey: `${OTHER}|${QA.candidates[0].id}`, SendStatus: "대기" });
  const check = clone(await h.notices.loadBundleOverlaps([PM, QA], [...PM.candidates, ...QA.candidates].map(c => c.id)));
  assert.deepEqual(check.overlaps.map(o => [o.id, o.noticeCode]).sort(), PM.candidates.map(c => [c.id, PM_CODE]).sort());
  const before = posts(h.calls).length;
  await assert.rejects(h.notices.writeBundleNoticeLists([PM, QA], IMMEDIATE), error => {
    assert.match(error.message, /^묶음 안내\(PM · QA\)의 대상 4명 중 2명\(.+\)이 같은 회차의 다른 안내 건에 이미 올라 있어 아무것도 쓰지 않았습니다/);
    assert.match(error.message, /겹친 곳 — PM 분야 회차 안내 건\(CONTOSO-2026-1-PM\): 대기 2명\./);
    assert.ok(!error.message.includes("2026-10"), error.message);
    return true;
  });
  assert.equal(posts(h.calls).length, before, "쓰기 요청이 없어야 한다");
  assert.equal(noticeOfCode(h, PM_QA), undefined);
  // 개별 안내 행을 「제외」로 바꾸면 겹침이 풀려 묶음을 쓴다
  for (const r of rowsOfCode(h, PM_CODE)) r.SendStatus = "제외";
  assert.equal((await h.notices.writeBundleNoticeLists([PM, QA], IMMEDIATE)).notice, "created");
  // 묶음 → 분야 회차 개별 안내
  await assert.rejects(h.notices.writeNoticeLists(QA.batch, QA.candidates, IMMEDIATE), /겹친 곳 — 묶음: PM · QA 안내 건\(CONTOSO-2026-1-MULTI-PM-QA\): 대기 2명/);
  assert.equal(noticeOfCode(h, "CONTOSO-2026-1-QA"), undefined);
});

test("묶음 겹침: 다른 묶음 안내 건에 이미 있는 사람이 있으면 쓰지 않는다 (PM·QA 묶음 뒤 QA·SW(BA) 묶음). 겹치지 않는 회차는 그대로 쓸 수 있다", async () => {
  const h = harness(live);
  const { PM, QA, SW_BA } = fieldRounds(h);
  await h.notices.writeBundleNoticeLists([PM, QA], IMMEDIATE);
  await assert.rejects(h.notices.writeBundleNoticeLists([QA, SW_BA], IMMEDIATE), error => {
    assert.match(error.message, /^묶음 안내\(SW\(BA\) · QA\)의 대상 4명 중 2명/);
    assert.match(error.message, /겹친 곳 — 묶음: PM · QA 안내 건\(CONTOSO-2026-1-MULTI-PM-QA\): 대기 2명/);
    return true;
  });
  assert.equal(noticeOfCode(h, "CONTOSO-2026-1-MULTI-SW_BA-QA"), undefined);
  assert.equal((await h.notices.writeNoticeLists(SW_BA.batch, SW_BA.candidates, IMMEDIATE)).notice, "created");
});

test("묶음 겹침(J117): 두 분야 응시자는 자기 분야 회차 기준으로만 겹침을 본다. PM 개별 안내(발송완료)에 있는 사람이 SW(BA)에도 응시했으면 QA · SW(BA) 묶음을 쓴다. SW(BA) 회차 개별 안내와 그 묶음의 겹침은 그대로 막는다", async () => {
  const h = harness(live);
  const { PM, QA, SW_BA } = fieldRounds(h);
  const both = PM.candidates[0];
  const BA = { ...SW_BA, candidates: [...SW_BA.candidates, both] };
  const PM_CODE = "CONTOSO-2026-1-PM", QA_BA = "CONTOSO-2026-1-MULTI-SW_BA-QA";
  assert.equal((await h.notices.writeNoticeLists(PM.batch, PM.candidates, IMMEDIATE)).notice, "created");
  rowsOfCode(h, PM_CODE).forEach(r => { r.SendStatus = "발송완료"; });
  assert.deepEqual(clone(await h.notices.loadBundleOverlaps([QA, BA], [...QA.candidates, ...BA.candidates].map(c => c.id))), { overlaps: [], incomplete: false });
  assert.equal((await h.notices.writeBundleNoticeLists([QA, BA], IMMEDIATE)).notice, "created");
  assert.ok(rowsOfCode(h, QA_BA).some(r => r.EmployeeId === both.id), "두 분야 응시자가 SW(BA) 몫으로 묶음에 들어간다");
  // PM 회차를 다시 써도(멱등) SW(BA)를 담은 묶음은 겹침이 아니다
  assert.deepEqual(clone(await h.notices.loadScopeOverlaps(PM.batch, PM.candidates.map(c => c.id))).overlaps, []);
  // 진짜 중복은 그대로 막는다: SW(BA) 회차 개별 안내는 같은 회차를 담은 묶음과 겹친다
  await assert.rejects(h.notices.writeNoticeLists(BA.batch, BA.candidates, IMMEDIATE), /겹친 곳 — 묶음: SW\(BA\) · QA 안내 건\(CONTOSO-2026-1-MULTI-SW_BA-QA\): 대기 3명/);
});

test("묶음 안내: 묶을 수 없는 선택(두 회차에 함께 있는 사람 · 같은 회차 두 번 · 응시자 없는 회차 · 회차 하나 · 다른 차수 · 연도가 키와 다른 회차)은 요청을 하나도 보내기 전에 멈춘다", async () => {
  const h = harness(live);
  const { PM, QA } = fieldRounds(h);
  for (const [members, pattern] of [
    [[PM, { ...QA, candidates: [...QA.candidates, PM.candidates[0]] }], /: 묶은 회차 두 곳에 함께 있는 사람 1명\(.+\(PM · QA\)\)이 있어 아무것도 쓰지 않았습니다.*분야별로 한 통씩/],
    [[PM, PM], /같은 분야 회차를 묶음에 두 번 넣었습니다/],
    [[PM, { ...QA, candidates: [] }], /: QA 회차에 응시자가 없어/],
    [[PM], /2개 이상 골라야/],
    [[PM, { ...QA, batch: { ...QA.batch, id: "2026-2-QA" } }], /같은 연도·차수의 분야 회차만/],
    [[PM, { ...QA, batch: { ...QA.batch, year: 2027 } }], /: QA 회차\(2026-1-QA\)의 연도·차수가 회차 키와 맞지 않아/],
  ]) await assert.rejects(h.notices.writeBundleNoticeLists(members, IMMEDIATE), pattern);
  assert.equal(h.calls.length, 0);
});

test("묶음 안내: 운영 현황 읽기는 담은 분야 회차에서 묶음 안내 건도 이 회차의 안내 건으로 읽고(담지 않은 회차는 읽지 않는다), 재발송 준비는 담은 회차에서만 묶음 코드를 받는다", async () => {
  const h = harness(live);
  const { PM, QA, SW_BA } = fieldRounds(h);
  await h.notices.writeBundleNoticeLists([PM, QA], IMMEDIATE);
  const codesOf = async batch => clone(await h.notices.loadRoundNotices(batch)).notices.map(n => n.code);
  assert.deepEqual(await codesOf(QA.batch), [PM_QA]);
  assert.deepEqual(await codesOf(SW_BA.batch), []);
  noticeOfCode(h, PM_QA).NoticeStatus = "발송종료";
  const failed = rowsOfCode(h, PM_QA).find(r => r.EmployeeId === QA.candidates[0].id);
  Object.assign(failed, { SendStatus: "오류", ErrorMessage: BOUNCE });
  const [refused] = clone(await h.notices.prepareRecipientResend(SW_BA.batch, [pick(PM_QA, failed.EmployeeId)]));
  assert.equal(refused.error, "이 회차의 안내 건이 아니라 되돌리지 않았습니다");
  assert.equal(failed.SendStatus, "오류");
  const [outcome] = clone(await h.notices.prepareRecipientResend(QA.batch, [pick(PM_QA, failed.EmployeeId)]));
  assert.deepEqual(outcome.result.reset, [failed.EmployeeId]);
  assert.equal(failed.SendStatus, "대기");
});

test("묶음 한 번 누름: 실행 요청을 쓰기 전에 담은 회차마다 목록을 쓴 모드를 본다. 한 회차라도 지금 모드와 다르면 그 회차 이름을 붙여 멈추고 실행 요청을 쓰지 않는다. 진행 중에는 고른 순서와 관계없이 같은 묶음으로 보인다", async () => {
  const h = harness(live);
  const { PM, QA } = fieldRounds(h);
  const active = [];
  const blocked = await h.notices.sendBundleForApproval([PM, QA], IMMEDIATE, {
    onWritten: () => {
      active.push(h.notices.isBundleRunActive([QA, PM]));
      // 목록을 쓴 뒤 QA 회차의 마지막 기록만 다른 모드로 바뀐 경우
      h.rowsOf(MODE_LOGS).push({ Id: 99999, RunId: "run-qa", BatchKey: "2026-1-QA", Code: "NOTICE_LIST_MODE", Detail: JSON.stringify({ noticeCode: PM_QA, testMode: true, settingsVersion: null, complete: true }) });
    },
  });
  assert.deepEqual(active, [true]);
  assert.equal(h.notices.isBundleRunActive([PM, QA]), false, "끝나면 진행 중이 아니다");
  assert.equal(blocked.written.notice, "created");
  assert.equal(blocked.outcome.kind, "blocked");
  assert.match(blocked.outcome.reason, /^QA 회차: /);
  assert.ok(!noticeOfCode(h, PM_QA).RunRequest, "실행 요청을 쓰지 않는다");
  // 기록이 맞으면 두 회차 다 통과해 검증 요청을 쓴다 (흐름을 기다리는 곳에서 멈춰 본다)
  h.rowsOf(MODE_LOGS).splice(h.rowsOf(MODE_LOGS).findIndex(r => r.Id === 99999), 1);
  const started = await h.notices.sendBundleForApproval([QA, PM], IMMEDIATE, { sleep: async () => {}, now: () => 0, isStopped: () => true });
  assert.equal(started.outcome.kind, "stopped");
  assert.ok(noticeOfCode(h, PM_QA).RunRequest, "검증 요청을 썼다");
});

// 검토 B#6: 조절(429)·일시 불가(503)는 Retry-After만큼 기다렸다 다시 보낸다. 다시 보내도 되는 요청(GET · IF-MATCH MERGE · 새 항목 POST의 429)만
test("목록 읽기(GET)가 429 · 503으로 두 번 돌아와도 Retry-After를 따라 다시 읽고 쓰기를 마친다", async () => {
  const throttle = { left: 2, method: "GET", statusCode: 429, headers: { "Retry-After": "0" } };
  const h = harness({ ...base, NOTICE_TEST_MODE: true }, { failures: { [NOTICE_LIST]: { throttle } } });
  const result = await h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE);
  assert.equal(result.notice, "created");
  assert.equal(throttle.left, 0, "두 번 모두 조절 응답을 받았다");
  assert.equal(h.rowsOf(NOTICE_LIST).length, 1);
});

test("새 항목 POST가 429로 돌아오면 다시 보내 한 행만 생긴다", async () => {
  const throttle = { left: 1, method: "POST", statusCode: 429, headers: { "retry-after": "0" } };
  const h = harness({ ...base, NOTICE_TEST_MODE: true }, { failures: { [NOTICE_LIST]: { throttle } } });
  const result = await h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE);
  assert.equal(result.notice, "created");
  assert.equal(throttle.left, 0);
  assert.equal(h.rowsOf(NOTICE_LIST).length, 1);
});

test("새 항목 POST가 503이면 처리됐는지 모르므로 다시 보내지 않고 오류로 멈춘다", async () => {
  const throttle = { left: 1, method: "POST", statusCode: 503, headers: { "Retry-After": "0" } };
  const h = harness({ ...base, NOTICE_TEST_MODE: true }, { failures: { [NOTICE_LIST]: { throttle } } });
  await assert.rejects(h.notices.writeNoticeLists(h.batch, h.candidates, IMMEDIATE), /HTTP 503/);
  assert.equal(h.calls.filter(c => c.method === "POST" && !c.headers?.["X-HTTP-Method"] && c.uri.includes("Notice")).length, 1, "새 항목 POST는 한 번만");
});
