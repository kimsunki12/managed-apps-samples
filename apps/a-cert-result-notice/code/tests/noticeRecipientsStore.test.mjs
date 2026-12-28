// 「관리」 탭 메일 받는 사람 · 발신 메일함의 SharePoint 저장 · 읽기 (data/sharepoint.ts). 커넥터는 메모리 문서 라이브러리로 바꾼다.
// 확인할 것: 저장한 적이 없으면 environment.ts 기본값, 처음 저장은 _settings 폴더를 만들고 v1, 저장마다 새 버전(덮지 않음),
// 사유 필수 · 바뀐 값 필요 · 다른 사람이 먼저 저장했으면 거부 · 주소 검사, 최신 파일이 깨졌으면 던짐. 시험용 주소는 .invalid 도메인으로 만든다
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
const real = await import("../src/data/environment.ts");
const SITE_PATH = new URL(real.SITE_URL).pathname;
const DIR = `${SITE_PATH}/CONTOSO/_settings`;
const ENVIRONMENT_FILE = resolve(root, "src/data/environment.ts");
const mailbox = name => `${name}@no-such-domain.invalid`;
// 테스트 사서함 · 결과지 시험 열람 계정은 예약 도메인을 거부하므로, 저장 시험에는 예약 도메인이 아닌 가짜 도메인을 쓴다 (실제로 보내지 않는다)
const box = name => `${name}@contoso-sample-box.kr`;
const DEFAULTS = {
  PRODUCTION_TEST_RECIPIENT: mailbox("default-operator"), APPROVER: mailbox("default-approver"), SENDER_MAILBOX: mailbox("default-sender"),
  TEST_MAILBOXES: [box("default-t1"), box("default-t2")], PDF_TEST_GRANTEE: box("default-viewer"), NOTICE_TEST_MODE: true,
};
// 담당자 알림 주소 · 승인자를 정하지 않은(빈 칸) 설정이 실제로 쓰는 값 (앱 기본값)과, 저장 값을 쓸 때의 출처
const DEFAULT_AB = { operatorRecipient: DEFAULTS.PRODUCTION_TEST_RECIPIENT, operatorSource: "default", approver: DEFAULTS.APPROVER, approverSource: "default" };
const SAVED_AB = { operatorSource: "saved", approverSource: "saved" };
// 발신 메일함을 정하지 않은 설정이 실제로 쓰는 값 (앱 기본값)
const DEFAULT_SENDER = { senderMailbox: DEFAULTS.SENDER_MAILBOX, senderSource: "default" };
// 테스트 사서함 · 결과지 시험 열람 계정을 정하지 않은 설정이 실제로 쓰는 값 (앱 기본값)
const DEFAULT_TEST = {
  testMailboxes: DEFAULTS.TEST_MAILBOXES.join(";"), testMailboxList: DEFAULTS.TEST_MAILBOXES, testMailboxesSource: "default",
  pdfTestGrantee: DEFAULTS.PDF_TEST_GRANTEE, pdfTestGranteeSource: "default",
  testMode: DEFAULTS.NOTICE_TEST_MODE, testModeSource: "default",
};

/** files: 서버 상대 경로 → 내용(글). folderExists가 거짓이면 폴더 목록 읽기는 404 */
function harness(options = {}) {
  const calls = [];
  const files = new Map(Object.entries(options.files ?? {}));
  let folderExists = files.size > 0 || !!options.folderExists;
  const client = { async executeAsync(request) {
    const { operationName, parameters: p } = request.connectorOperation;
    calls.push({ operationName, parameters: p });
    if (operationName === "CreateNewFolder") {
      assert.equal(p.table, real.LIBRARY_ID);
      assert.equal(p.parameters.path, "_settings");
      folderExists = true;
      return options.folderError ? { success: false, error: { message: options.folderError } } : { success: true, data: { ID: 7 } };
    }
    if (operationName === "CreateFile") {
      assert.ok(p.body instanceof Uint8Array);
      const path = `${SITE_PATH}${p.folderPath}/${p.name}`;
      assert.ok(!files.has(path), "같은 이름 파일을 덮지 않는다");
      files.set(path, options.corruptOnWrite ? "{}" : new TextDecoder().decode(p.body));
      return { success: true, data: { Path: options.wrongPath ?? `${p.folderPath}/${p.name}` } };
    }
    assert.equal(operationName, "HttpRequest");
    const http = p.parameters;
    assert.equal(http.method, "GET");
    const target = decodeURIComponent(/decodedurl='((?:[^']|'')*)'/.exec(http.uri)[1]).replaceAll("''", "'");
    if (/GetFolderByServerRelativePath/.test(http.uri)) {
      assert.equal(target, DIR);
      if (options.listError) return { success: false, error: { message: options.listError } };
      if (!folderExists) return { success: true, data: { statusCode: 404, body: "File Not Found. does not exist" } };
      const names = [...files.keys()].filter(k => k.startsWith(`${DIR}/`)).map(k => k.slice(DIR.length + 1));
      return { success: true, data: { statusCode: 200, body: { value: names.map(Name => ({ Name })) } } };
    }
    assert.match(http.uri, /GetFileByServerRelativePath\(decodedurl='.*'\)\/\$value$/);
    if (!files.has(target)) return { success: true, data: { statusCode: 404, body: "does not exist" } };
    return { success: true, data: { statusCode: 200, body: files.get(target) } };
  } };
  const cache = new Map();
  function load(path) {
    path = resolve(root, path);
    if (cache.has(path)) return cache.get(path);
    const exports = {};
    cache.set(path, exports);
    const code = ts.transpileModule(readFileSync(path, "utf8"), { compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.CommonJS } }).outputText;
    const require = specifier => {
      if (specifier === "@microsoft/managed-apps/data") return { getClient: () => client };
      if (specifier === "@microsoft/managed-apps/auth") return { getUser: async () => options.identity ?? { objectId: "actual-user-id", tenantId: "actual-tenant-id" } };
      if (specifier.includes("dataSources")) return { default: {} };
      if (specifier === "fflate") return fflate;
      if (specifier.endsWith(".json")) return JSON.parse(readFileSync(resolve(dirname(path), specifier), "utf8"));
      if (specifier.startsWith(".")) {
        const file = resolve(dirname(path), specifier.endsWith(".ts") ? specifier : `${specifier}.ts`);
        return file === ENVIRONMENT_FILE ? { ...load(file), ...DEFAULTS, ...options.environment } : load(file);
      }
      throw new Error(`Unexpected import ${specifier}`);
    };
    vm.runInNewContext(code, { exports, require, URL, Uint8Array, ArrayBuffer, TextEncoder, TextDecoder, atob, crypto: webcrypto, setTimeout }, { filename: path });
    return exports;
  }
  return { service: load("src/data/sharepoint.ts"), files, calls, writes: () => calls.filter(c => c.operationName === "CreateFile") };
}
// vm 안에서 만든 배열(testMailboxList)은 프로토타입이 달라 그대로는 deepStrictEqual이 같다고 보지 않는다
const plain = value => JSON.parse(JSON.stringify(value));
const fileText = (version, value, extra = {}) => JSON.stringify({ version, ...value, savedBy: "t:u", savedAt: "2030-01-01T00:00:00.000Z", note: "이전 저장", ...extra });
const A = { operatorRecipient: mailbox("operator-a"), approver: `${mailbox("approver-a1")};${mailbox("approver-a2")}` };

test("저장한 적이 없으면(폴더 없음) environment.ts 기본값을 쓰고, 이력은 비어 있다", async () => {
  const h = harness();
  assert.deepEqual([...await h.service.loadNoticeRecipientsHistory()], []);
  assert.deepEqual(plain(await h.service.loadNoticeRecipients()),
    { ...DEFAULT_AB, ...DEFAULT_SENDER, ...DEFAULT_TEST, source: "default", version: null });
  assert.equal(h.writes().length, 0);
});

test("처음 저장: _settings 폴더를 만들고 v1 파일에 두 주소 · 변경자 · 사유를 남기고, 저장 뒤 읽으면 그 값이 적용된다", async () => {
  const h = harness();
  const saved = await h.service.saveNoticeRecipients({ operatorRecipient: ` ${A.operatorRecipient} `, approver: ` ${mailbox("approver-a1")} ; ${mailbox("approver-a2")} ;` }, " 담당자 지정 ", 0);
  assert.equal(saved.version, 1);
  assert.equal(saved.operatorRecipient, A.operatorRecipient);
  assert.equal(saved.approver, A.approver, "세미콜론 사이 공백을 지워 저장한다");
  assert.equal(h.calls.filter(c => c.operationName === "CreateNewFolder").length, 1);
  const [write] = h.writes();
  assert.equal(write.parameters.folderPath, "/CONTOSO/_settings");
  assert.equal(write.parameters.name, "notice-recipients-v1.json");
  const stored = JSON.parse(h.files.get(`${DIR}/notice-recipients-v1.json`));
  assert.deepEqual(Object.keys(stored).sort(), ["approver", "note", "operatorRecipient", "pdfTestGrantee", "savedAt", "savedBy", "senderMailbox", "testMailboxes", "testMode", "version"]);
  assert.equal(stored.senderMailbox, "", "발신 메일함을 비워 두면 빈 칸으로 저장하고 앱 기본값을 쓴다");
  assert.deepEqual([stored.testMailboxes, stored.pdfTestGrantee], ["", ""], "테스트 사서함 · 결과지 시험 열람 계정도 비워 두면 빈 칸(앱 기본값)");
  assert.equal(stored.savedBy, "actual-tenant-id:actual-user-id");
  assert.equal(stored.note, "담당자 지정");
  assert.ok(Number.isFinite(Date.parse(stored.savedAt)));
  assert.deepEqual(plain(await h.service.loadNoticeRecipients()), { ...A, ...SAVED_AB, ...DEFAULT_SENDER, ...DEFAULT_TEST, source: "saved", version: 1 });
});

test("처음 저장은 기본값 그대로도 된다 (값을 바꾸지 않아도 v1로 고정)", async () => {
  const h = harness();
  const saved = await h.service.saveNoticeRecipients({ operatorRecipient: DEFAULTS.PRODUCTION_TEST_RECIPIENT, approver: DEFAULTS.APPROVER }, "기본값 확정", 0);
  assert.equal(saved.version, 1);
});

test("저장 이력이 없을 때(CDX smoke 결함): 담당자 알림 주소 · 승인자를 비운 채 처음 저장하면 빈 칸으로 남고, 적용 값은 저장 전과 같은 앱 기본값이다", async () => {
  const h = harness();
  const before = plain(await h.service.loadNoticeRecipients());
  const saved = await h.service.saveNoticeRecipients({ operatorRecipient: "", approver: " ; " }, "지금 값 그대로 확정", 0);
  assert.equal(saved.version, 1);
  const stored = JSON.parse(h.files.get(`${DIR}/notice-recipients-v1.json`));
  assert.deepEqual([stored.operatorRecipient, stored.approver], ["", ""], "빈 칸(앱 기본값)으로 저장한다");
  const after = plain(await h.service.loadNoticeRecipients());
  assert.deepEqual(after, { ...before, source: "saved", version: 1 }, "실제로 쓰는 주소는 저장 전과 같다");
  assert.deepEqual([after.operatorSource, after.approverSource], ["default", "default"]);
  // 빈 칸에서 기본값과 같은 주소를 적으면 바뀐 값이 아니다
  await assert.rejects(h.service.saveNoticeRecipients({ operatorRecipient: DEFAULTS.PRODUCTION_TEST_RECIPIENT, approver: DEFAULTS.APPROVER }, "사유", 1), /바뀐 값이 없습니다/);
  assert.equal(h.writes().length, 1);
  // 저장한 주소를 다시 비우면 앱 기본값으로 돌아간다
  await h.service.saveNoticeRecipients({ operatorRecipient: A.operatorRecipient, approver: A.approver }, "담당자 지정", 1);
  assert.deepEqual(plain(await h.service.loadNoticeRecipients()), { ...A, ...SAVED_AB, ...DEFAULT_SENDER, ...DEFAULT_TEST, source: "saved", version: 2 });
  await h.service.saveNoticeRecipients({ operatorRecipient: "", approver: "" }, "기본값으로", 2);
  assert.deepEqual(plain(await h.service.loadNoticeRecipients()), { ...DEFAULT_AB, ...DEFAULT_SENDER, ...DEFAULT_TEST, source: "saved", version: 3 });
});

test("폴더가 이미 있다는 오류는 넘어가고 저장한다. 다른 폴더 오류면 저장하지 않는다", async () => {
  const h = harness({ folderError: "A file or folder with the name already exists" });
  assert.equal((await h.service.saveNoticeRecipients(A, "사유", 0)).version, 1);
  const denied = harness({ folderError: "Access denied" });
  await assert.rejects(denied.service.saveNoticeRecipients(A, "사유", 0), /Access denied/);
  assert.equal(denied.writes().length, 0);
});

test("저장마다 새 버전 파일을 만들고 예전 파일은 그대로 둔다. 이력은 최신이 앞이고, 폴더의 다른 파일은 무시한다", async () => {
  const h = harness({ files: { [`${DIR}/notice-recipients-v1.json`]: fileText(1, A), [`${DIR}/readme.txt`]: "메모" } });
  const next = { ...A, approver: mailbox("approver-b") };
  const saved = await h.service.saveNoticeRecipients(next, "승인자 변경", 1);
  assert.equal(saved.version, 2);
  assert.equal(h.calls.filter(c => c.operationName === "CreateNewFolder").length, 0, "폴더가 있으면 만들지 않는다");
  assert.equal(JSON.parse(h.files.get(`${DIR}/notice-recipients-v1.json`)).approver, A.approver, "v1은 그대로");
  const history = await h.service.loadNoticeRecipientsHistory();
  assert.deepEqual([...history.map(r => r.version)], [2, 1]);
  assert.deepEqual(plain(await h.service.loadNoticeRecipients()), { ...next, ...SAVED_AB, ...DEFAULT_SENDER, ...DEFAULT_TEST, source: "saved", version: 2 });
});

test("거부: 사유 없음 · 바뀐 값 없음 · 다른 사람이 먼저 저장 · 주소 형식 · 변경자 확인 불가면 파일을 쓰지 않는다", async () => {
  const files = { [`${DIR}/notice-recipients-v1.json`]: fileText(1, A), [`${DIR}/notice-recipients-v2.json`]: fileText(2, A, { approver: mailbox("approver-b") }) };
  const cases = [
    ["사유 없음", { ...A, approver: mailbox("x") }, "  ", 2, {}, /변경 사유를 입력/],
    ["바뀐 값 없음 (공백만 다름)", { ...A, approver: ` ${mailbox("approver-b")} ` }, "사유", 2, {}, /바뀐 값이 없습니다/],
    ["먼저 저장됨", { ...A, approver: mailbox("x") }, "사유", 1, {}, /다른 사용자가 먼저/],
    ["담당자 둘", { ...A, operatorRecipient: `${mailbox("a")};${mailbox("b")}` }, "사유", 2, {}, /1개만/],
    ["승인자 형식", { ...A, approver: "nobody" }, "사유", 2, {}, /세미콜론/],
    ["발신 메일함 형식", { ...A, senderMailbox: "hr-notice" }, "사유", 2, {}, /발신 메일함\(보내는 주소\)은 메일 주소 1개만/],
    ["발신 메일함 둘", { ...A, senderMailbox: `${mailbox("s1")};${mailbox("s2")}` }, "사유", 2, {}, /발신 메일함/],
    ["발신 메일함을 기본값 주소로 적어도 바뀐 값 없음", { ...A, approver: mailbox("approver-b"), senderMailbox: DEFAULTS.SENDER_MAILBOX.toUpperCase() }, "사유", 2, {}, /바뀐 값이 없습니다/],
    ["변경자 없음", { ...A, approver: mailbox("x") }, "사유", 2, { identity: { objectId: "", tenantId: "t" } }, /변경자 인증 ID/],
  ];
  for (const [name, value, note, base, extra, message] of cases) {
    const h = harness({ files, ...extra });
    await assert.rejects(h.service.saveNoticeRecipients(value, note, base), message, name);
    assert.equal(h.writes().length, 0, name);
  }
});

test("최신 파일이 깨졌거나 이름과 버전이 다르면 읽기가 던진다 (예전 값 · 기본값으로 조용히 바꾸지 않는다)", async () => {
  const broken = [
    ["JSON 아님", "{"],
    ["버전 다름", fileText(3, A)],
    ["주소 형식", fileText(2, { ...A, operatorRecipient: "nope" })],
  ];
  for (const [name, text] of broken) {
    const h = harness({ files: { [`${DIR}/notice-recipients-v1.json`]: fileText(1, A), [`${DIR}/notice-recipients-v2.json`]: text } });
    await assert.rejects(h.service.loadNoticeRecipients(), /메일 받는 사람 설정 v2/, name);
  }
});

test("폴더 목록 읽기가 404가 아닌 오류면 기본값으로 넘어가지 않고 던진다", async () => {
  const h = harness({ listError: "Forbidden" });
  await assert.rejects(h.service.loadNoticeRecipients(), /Forbidden/);
  await assert.rejects(h.service.saveNoticeRecipients(A, "사유", 0), /Forbidden/);
  assert.equal(h.writes().length, 0);
});

test("저장 경로가 예상과 다르거나 저장 뒤 읽은 값이 다르면 실패로 알린다", async () => {
  const wrong = harness({ wrongPath: "/CONTOSO/other/notice-recipients-v1.json" });
  await assert.rejects(wrong.service.saveNoticeRecipients(A, "사유", 0), /저장 경로가 예상과 다릅니다/);
  const corrupt = harness({ corruptOnWrite: true });
  await assert.rejects(corrupt.service.saveNoticeRecipients(A, "사유", 0), /메일 받는 사람 설정 v1/);
});


test("발신 메일함: 저장하면 새 버전 파일에 남고 그 주소가 적용된다. 다시 비우면 앱 기본값으로 돌아간다", async () => {
  const h = harness({ files: { [`${DIR}/notice-recipients-v1.json`]: fileText(1, A) } });
  const saved = await h.service.saveNoticeRecipients({ ...A, senderMailbox: ` ${mailbox("new-sender")} ` }, "발신 메일함 변경", 1);
  assert.equal(saved.senderMailbox, mailbox("new-sender"));
  assert.equal(JSON.parse(h.files.get(`${DIR}/notice-recipients-v2.json`)).senderMailbox, mailbox("new-sender"));
  assert.deepEqual(plain(await h.service.loadNoticeRecipients()), { ...A, ...SAVED_AB, senderMailbox: mailbox("new-sender"), senderSource: "saved", ...DEFAULT_TEST, source: "saved", version: 2 });
  await h.service.saveNoticeRecipients({ ...A, senderMailbox: "" }, "기본값으로", 2);
  assert.deepEqual(plain(await h.service.loadNoticeRecipients()), { ...A, ...SAVED_AB, ...DEFAULT_SENDER, ...DEFAULT_TEST, source: "saved", version: 3 });
});

test("발신 메일함 칸이 없는 예전 파일(v1)은 앱 기본값으로 읽고, 칸 값이 글이 아니면 던진다", async () => {
  const old = harness({ files: { [`${DIR}/notice-recipients-v1.json`]: fileText(1, A) } });
  assert.equal(JSON.parse(old.files.get(`${DIR}/notice-recipients-v1.json`)).senderMailbox, undefined);
  assert.deepEqual(plain(await old.service.loadNoticeRecipients()), { ...A, ...SAVED_AB, ...DEFAULT_SENDER, ...DEFAULT_TEST, source: "saved", version: 1 });
  for (const bad of [5, null, "not-an-address"]) {
    const h = harness({ files: { [`${DIR}/notice-recipients-v1.json`]: fileText(1, A, { senderMailbox: bad }) } });
    await assert.rejects(h.service.loadNoticeRecipients(), /메일 받는 사람 설정 (파일: senderMailbox|v1)/, String(bad));
  }
});

test("테스트 사서함 · 결과지 시험 열람 계정: 저장하면 새 버전 파일에 남고 그 값이 적용된다. 다시 비우면 앱 기본값으로 돌아간다", async () => {
  const h = harness({ files: { [`${DIR}/notice-recipients-v1.json`]: fileText(1, A) } });
  const saved = await h.service.saveNoticeRecipients({ ...A, testMailboxes: ` ${box("t1")} ; ${box("t2")} ; ${box("t3")} `, pdfTestGrantee: ` ${box("viewer")} ` }, "테스트 사서함 교체", 1);
  assert.deepEqual([saved.testMailboxes, saved.pdfTestGrantee], [`${box("t1")};${box("t2")};${box("t3")}`, box("viewer")]);
  const stored = JSON.parse(h.files.get(`${DIR}/notice-recipients-v2.json`));
  assert.deepEqual([stored.testMailboxes, stored.pdfTestGrantee], [saved.testMailboxes, saved.pdfTestGrantee]);
  const now = await h.service.loadNoticeRecipients();
  assert.deepEqual([[...now.testMailboxList], now.testMailboxesSource, now.pdfTestGrantee, now.pdfTestGranteeSource], [[box("t1"), box("t2"), box("t3")], "saved", box("viewer"), "saved"]);
  await h.service.saveNoticeRecipients({ ...A, testMailboxes: "", pdfTestGrantee: "" }, "기본값으로", 2);
  assert.deepEqual(plain(await h.service.loadNoticeRecipients()), { ...A, ...SAVED_AB, ...DEFAULT_SENDER, ...DEFAULT_TEST, source: "saved", version: 3 });
});

test("테스트 사서함 · 결과지 시험 열람 계정 거부: 형식 · 중복 · 예약 도메인 · 기본값과 같은 값이면 파일을 쓰지 않는다", async () => {
  const files = { [`${DIR}/notice-recipients-v1.json`]: fileText(1, A) };
  const cases = [
    ["사서함 형식", { ...A, testMailboxes: `${box("a")},${box("b")}` }, /테스트 모드 수신 주소\(테스트 사서함\)가 메일 주소 형식이 아닙니다/],
    ["사서함 중복", { ...A, testMailboxes: `${box("a")};${box("a")}` }, /같은 주소가 두 번/],
    ["사서함 예약 도메인", { ...A, testMailboxes: mailbox("t") }, /예약 도메인/],
    ["열람 계정 둘", { ...A, pdfTestGrantee: `${box("a")};${box("b")}` }, /결과지 시험 열람 계정은 메일 주소 1개만/],
    ["열람 계정 예약 도메인", { ...A, pdfTestGrantee: mailbox("v") }, /예약 도메인/],
    ["기본값과 같은 값", { ...A, testMailboxes: DEFAULTS.TEST_MAILBOXES.join(" ; ").toUpperCase(), pdfTestGrantee: DEFAULTS.PDF_TEST_GRANTEE }, /바뀐 값이 없습니다/],
  ];
  for (const [name, value, message] of cases) {
    const h = harness({ files });
    await assert.rejects(h.service.saveNoticeRecipients(value, "사유", 1), message, name);
    assert.equal(h.writes().length, 0, name);
  }
});

test("회차 삭제의 테스트 사서함 구분: 앱 기본값과 저장 이력의 모든 테스트 사서함. 이력 파일이 깨졌으면 던진다", async () => {
  const h = harness({ files: {
    [`${DIR}/notice-recipients-v1.json`]: fileText(1, A, { testMailboxes: box("old1") }),
    [`${DIR}/notice-recipients-v2.json`]: fileText(2, A),
    [`${DIR}/notice-recipients-v3.json`]: fileText(3, A, { testMailboxes: `${box("new1")};${box("DEFAULT-T1").toLowerCase()}` }),
  } });
  assert.deepEqual([...await h.service.loadKnownTestMailboxes()], [...DEFAULTS.TEST_MAILBOXES, box("new1"), box("old1")]);
  assert.deepEqual([...await harness().service.loadKnownTestMailboxes()], DEFAULTS.TEST_MAILBOXES, "저장한 적이 없으면 앱 기본값");
  const broken = harness({ files: { [`${DIR}/notice-recipients-v1.json`]: "{", [`${DIR}/notice-recipients-v2.json`]: fileText(2, A) } });
  await assert.rejects(broken.service.loadKnownTestMailboxes(), /메일 받는 사람 설정 v1/);
});
