import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import vm from "node:vm";
import { planNoticeLists, renderPlan } from "../backend/plan_notice_lists.js";
import {
  ORIGIN, SITE, USER, folderOf, column, plain, fakeSite, assertSiteMatchesSchema,
} from "./support/fakeNoticeSite.mjs";

// backend/provision_notice_lists.js 는 브라우저 콘솔에 붙여 쓰는 async 함수 하나다.
// 라이브 사이트에 닿지 않도록 fetch·location을 가짜 SharePoint(tests/support/fakeNoticeSite.mjs)로 바꿔
// 확인 모드 · 반영 · 두 번째 실행(변화 없음) · 부분 상태 · 막아야 할 문제 · 사이트 일치 점검(F5)을 확인한다.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(resolve(root, "backend/provision_notice_lists.js"), "utf8").replace(/\r\n/g, "\n");
const provisionerSource = readFileSync(resolve(root, "backend/provision_sharepoint.js"), "utf8");
const schema = JSON.parse(readFileSync(resolve(root, "backend/notice_lists_schema.json"), "utf8"));
const clone = () => structuredClone(schema);

const [NOTICE, RECIPIENTS, LINKS] = schema.lists;
const OLD_STATUS = ["작성중", "검증완료", "승인요청", "발송중", "발송종료", "중단", "앱쓰기중"];
const uriOf = (title) => `_api/web/lists/getbytitle('${encodeURIComponent(title)}')`;

function load(site, { withConsole = true } = {}) {
  const sandbox = { URL, fetch: site.fetch, location: { origin: ORIGIN } };
  if (withConsole) sandbox.console = site.console;
  return vm.runInNewContext(`(${source})`, sandbox);
}
const execute = (site, overrides = {}, loadOptions) => load(site, loadOptions)({
  schema: clone(), siteUrl: SITE, expectedUser: USER, appSiteUrl: SITE, ...overrides,
});
const onlyReads = (site) => site.requests.every((request) => request.kind === "GET");
const columnNames = (request) => /Name="(\w+)"/.exec(request.body.parameters.SchemaXml)[1];
const liveList = (site, title) => site.lists.find((list) => list.title === title);
const liveField = (site, title, name) => liveList(site, title).fields.find((field) => field.internalName === name);

const mini = () => ({
  version: "contoso-notice-lists-v1",
  lists: [{
    title: "Test List", url: "TestList", role: "시험용",
    fields: [{ name: "Title", type: "Text", required: true }, { name: "Kind", type: "Choice", choices: ["A", "B"] }],
  }],
});

test("한 덩어리 async 함수 식이고, 파일 · 프로세스 · 삭제 코드가 없다", () => {
  assert.match(source, /^async \(\{/);
  assert.ok(source.endsWith("}\n"));
  assert.equal(typeof load(fakeSite()), "function");
  for (const forbidden of [/\bimport\b/, /\brequire\b/, /\bprocess\b/, /\bXMLHttpRequest\b/, /\blocalStorage\b/, /\beval\b/, /new Function/, /\b(delete|DELETE|PUT|PATCH|recycle)\b/]) {
    assert.doesNotMatch(source, forbidden);
  }
});

test("인수가 틀리면 요청을 보내기 전에 멈추고, 아무것도 바꾸지 않았다고 알린다", async () => {
  const cases = [
    [{ apply: "true" }, /apply에는 true 또는 false만/],
    [{ apply: 1 }, /apply에는 true 또는 false만/],
    [{ schema: undefined }, /schema, siteUrl, expectedUser가 모두 필요/],
    [{ siteUrl: "" }, /schema, siteUrl, expectedUser가 모두 필요/],
    [{ expectedUser: "" }, /schema, siteUrl, expectedUser가 모두 필요/],
    [{ apply: true, appSiteUrl: undefined }, /appSiteUrl/],
    [{ apply: true, appSiteUrl: "  " }, /appSiteUrl/],
    [{ siteUrl: "주소가 아님" }, /주소 형식이 아닙니다/],
    [{ siteUrl: "https://other.example.com/sites/hr" }, /승인된 SharePoint 사이트를 연 탭/],
  ];
  for (const [overrides, message] of cases) {
    const site = fakeSite();
    await assert.rejects(execute(site, overrides), message);
    await assert.rejects(execute(site, overrides), /아무것도 바꾸지 않았습니다\.$/);
    assert.equal(site.requests.length, 0, `요청을 보냈습니다: ${JSON.stringify(overrides)}`);
  }
});

test("스키마가 틀리면 요청을 보내기 전에 멈춘다 (이름 · 형식 · 중복 · CONTOSO_ 자원 · 선택지 · 인덱스)", async () => {
  const broken = [
    ["버전이 다름", (s) => { s.version = "v0"; }, /version이 contoso-notice-lists-v1이\(가\) 아닙니다/],
    ["목록이 비었음", (s) => { s.lists = []; }, /lists가 없거나 비었습니다/],
    ["제목 없음", (s) => { s.lists[0].title = ""; }, /title\(목록 제목\)/],
    ["제목 앞뒤 공백", (s) => { s.lists[0].title = " Test List"; }, /title\(목록 제목\)/],
    ["CONTOSO_ 자원", (s) => { s.lists[0].title = "CONTOSO_Lab"; }, /CONTOSO_ 처리용 자원은 이 스크립트로 바꾸지 않습니다/],
    ["제목 중복(대소문자 무시)", (s) => { s.lists.push({ ...structuredClone(s.lists[0]), url: "Other", title: "test list" }); }, /다른 목록과 제목이 같습니다/],
    ["주소 이름 형식", (s) => { s.lists[0].url = "bad name"; }, /url\(주소 이름\)은 영문으로 시작/],
    ["주소 이름 중복", (s) => { s.lists.push({ ...structuredClone(s.lists[0]), title: "Other" }); }, /다른 목록과 주소 이름이 같습니다/],
    ["열 없음", (s) => { s.lists[0].fields = []; }, /fields\(열 목록\)가 없거나 비었습니다/],
    ["열 이름 형식", (s) => { s.lists[0].fields[1].name = "1bad"; }, /열 이름은 영문으로 시작/],
    ["열 이름 중복(대소문자 무시)", (s) => { s.lists[0].fields.push({ name: "kind", type: "Text" }); }, /이름이 같은 열이 있습니다/],
    ["지원하지 않는 형식", (s) => { s.lists[0].fields[1] = { name: "Kind", type: "Lookup" }; }, /지원하지 않는 열 형식입니다: Lookup/],
    ["Title이 Text가 아님", (s) => { s.lists[0].fields[0].type = "Note"; }, /Title은 SharePoint 기본 열이라 Text여야 합니다/],
    ["required가 글", (s) => { s.lists[0].fields[0].required = "yes"; }, /required는 true 또는 false여야 합니다/],
    ["Note 고유", (s) => { s.lists[0].fields.push({ name: "Body", type: "Note", unique: true }); }, /Note\) 열에는 인덱스를 걸 수 없습니다/],
    ["Note 인덱스", (s) => { s.lists[0].fields.push({ name: "Body", type: "Note", indexed: true }); }, /Note\) 열에는 인덱스를 걸 수 없습니다/],
    ["선택지 없음", (s) => { delete s.lists[0].fields[1].choices; }, /choices가 없거나 비었습니다/],
    ["선택지 중복", (s) => { s.lists[0].fields[1].choices = ["A", "A"]; }, /같은 선택지가 두 번/],
    ["빈 선택지", (s) => { s.lists[0].fields[1].choices = ["A", " "]; }, /비었거나 글이 아닌 선택지/],
    ["선택 열이 아닌데 choices", (s) => { s.lists[0].fields[0].choices = ["A"]; }, /선택 열이 아닌데 choices가 있습니다/],
    ["display가 글이 아님", (s) => { s.lists[0].fields[0].display = 3; }, /display는 글이어야 합니다/],
  ];
  for (const [name, change, message] of broken) {
    const site = fakeSite();
    const bad = mini();
    change(bad);
    await assert.rejects(execute(site, { schema: bad }), message, name);
    await assert.rejects(execute(site, { schema: bad }), /아무것도 바꾸지 않았습니다\.$/, name);
    assert.equal(site.requests.length, 0, `${name}: 요청을 보냈습니다`);
  }
  const fine = fakeSite();
  await execute(fine, { schema: mini() });
  assert.ok(fine.requests.length > 0, "올바른 스키마는 읽기를 시작한다");
});

test("로그인한 계정이 다르면 다른 요청 없이 멈춘다 (대소문자는 무시)", async () => {
  const site = fakeSite({ user: "someone.else@example.com" });
  await assert.rejects(execute(site), /로그인한 계정이 다릅니다: someone\.else@example\.com\. 아무것도 바꾸지 않았습니다\./);
  assert.equal(site.requests.length, 1);
  const upper = fakeSite({ user: USER.toUpperCase() });
  assert.equal((await execute(upper)).ok, true);
});

test("확인 모드(기본값): 빈 사이트에서도 읽기만 하고, 만들 것의 개수를 알려 준다", async () => {
  const site = fakeSite();
  const result = plain(await execute(site));
  const totals = planNoticeLists(schema).totals;
  assert.equal(result.mode, "dry-run");
  assert.equal(result.ok, true);
  assert.deepEqual(result.toAdd.lists, schema.lists.map((list) => list.title));
  assert.equal(result.toAdd.columns.length, totals.columns);
  assert.deepEqual(result.toAdd.choices, []);
  assert.deepEqual(result.alreadyPresent, { lists: [], columns: [], choices: [] });
  assert.deepEqual(result.written, []);
  assert.deepEqual(result.lists.map((list) => list.exists), [false, false, false]);
  assert.equal(result.summary, `목록 ${totals.lists}개 만들기 · 열 ${totals.columns}개 추가 · 기존 열에 선택지 0개 추가`);
  assert.match(result.note, /확인 모드라 아무것도 바꾸지 않았습니다/);
  assert.ok(onlyReads(site), "다이제스트(contextinfo)를 포함해 쓰기 요청이 하나도 없어야 한다");
  assert.equal(site.lists.length, 0);
  assert.deepEqual(plain(await execute(fakeSite(), { apply: false })), result, "apply: false 는 기본값과 같다");
});

test("반영: 읽기를 모두 마친 뒤 목록마다 만들기 → 제목 바꾸기 → 기본 열 설정 → 열 추가 순으로 쓰고, 결과가 스키마와 같다", async () => {
  const site = fakeSite();
  const result = plain(await execute(site, { apply: true }));
  assert.equal(result.mode, "apply");
  assert.equal(result.ok, true);
  assert.match(result.note, /반영하고 다시 읽어 확인했습니다/);
  const firstWrite = site.requests.findIndex((request) => request.kind !== "GET");
  assert.equal(site.requests[firstWrite].uri, "_api/contextinfo");
  assert.ok(site.requests.slice(0, firstWrite).every((request) => request.kind === "GET"));
  assert.ok(firstWrite > 0 && site.requests.slice(firstWrite).some((request) => request.kind === "GET"), "쓴 뒤 다시 읽어 확인한다");

  const expected = [];
  for (const list of schema.lists) {
    expected.push("POST _api/web/lists", `MERGE ${uriOf(list.url)}`, `MERGE ${uriOf(list.title)}/fields/getbyinternalnameortitle('Title')`);
    for (const field of list.fields.filter((item) => item.name !== "Title")) expected.push(`POST ${uriOf(list.title)}/fields/createfieldasxml [${field.name}]`);
  }
  const actual = site.writes().map((request) => `${request.kind} ${request.uri}${request.uri.endsWith("createfieldasxml") ? ` [${columnNames(request)}]` : ""}`);
  assert.deepEqual(actual, expected);

  const writes = site.writes();
  assert.deepEqual(writes[0].body, { Title: NOTICE.url, Description: NOTICE.role, BaseTemplate: 100 });
  assert.deepEqual(writes[1].body, { Title: NOTICE.title });
  assert.deepEqual(writes[2].body, { Required: true, Description: "안내명" });
  const linksTitle = writes.find((request) => request.uri === `${uriOf(LINKS.title)}/fields/getbyinternalnameortitle('Title')`);
  assert.deepEqual(linksTitle.body, { Indexed: true, EnforceUniqueValues: true, Required: true, Description: "차수 키|표준 기술분야명" });
  for (const request of writes) {
    assert.equal(request.headers["X-RequestDigest"], "digest-1");
    if (request.uri.endsWith("createfieldasxml")) assert.equal(request.body.parameters.Options, 8, "열을 기본 보기에 넣지 않는다");
  }
  assert.deepEqual(result.verified.created, schema.lists.map((list) => list.title));
  assertSiteMatchesSchema(site, schema);
});

test("두 번째 반영은 바뀐 것이 없다: 쓰기 0회 · 다이제스트 요청도 없고 상태가 그대로다", async () => {
  const site = fakeSite();
  await execute(site, { apply: true });
  const before = site.snapshot();
  const count = site.requests.length;
  const second = plain(await execute(site, { apply: true }));
  assert.equal(second.ok, true);
  assert.deepEqual(second.written, []);
  assert.equal(second.note, "추가할 것이 없어 아무것도 바꾸지 않았습니다.");
  assert.deepEqual(second.toAdd, { lists: [], columns: [], choices: [] });
  const totals = planNoticeLists(schema).totals;
  assert.equal(second.alreadyPresent.lists.length, totals.lists);
  assert.equal(second.alreadyPresent.columns.length, totals.columns);
  assert.equal(second.alreadyPresent.choices.length, schema.lists.flatMap((l) => l.fields).reduce((sum, f) => sum + (f.choices?.length ?? 0), 0));
  assert.ok(site.requests.slice(count).every((request) => request.kind === "GET"));
  assert.deepEqual(site.snapshot(), before);
  const third = plain(await execute(site));
  assert.deepEqual(third.toAdd, { lists: [], columns: [], choices: [] });
});

test("중간에 실패해도 같은 스크립트를 다시 실행하면 남은 것만 더한다 (중복 · 삭제 없음)", async () => {
  let seen = 0;
  const site = fakeSite({ failWhen: (request) => request.uri.endsWith("/fields/createfieldasxml") && (seen += 1) === 5 });
  await assert.rejects(execute(site, { apply: true }), (error) => {
    assert.match(error.message, /이미 반영한 것: .*목록 만들기: HRAssessmentNotice.*열 추가: .*› NoticeCode/);
    assert.match(error.message, /같은 스크립트를 다시 실행하면 남은 것만 추가합니다/);
    return true;
  });
  const half = liveList(site, NOTICE.title);
  assert.equal(half.fields.length, 5, "Title + 4개 열까지 만들어진 상태");
  const created = site.writes().length;
  const second = plain(await execute(site, { apply: true }));
  assert.equal(second.ok, true);
  assertSiteMatchesSchema(site, schema);
  const retry = site.writes().slice(created);
  assert.ok(!retry.some((request) => request.uri.endsWith("createfieldasxml") && ["NoticeCode", "MailSubject", "BodyHtml", "Label1"].includes(columnNames(request)) && request.uri.includes(encodeURIComponent(NOTICE.title))), "이미 만든 열을 다시 만들지 않는다");
  assert.deepEqual(second.toAdd.lists, [RECIPIENTS.title, LINKS.title]);
});

test("목록을 만들고 제목을 바꾸지 못해 멈춘 경우: 안내 → 다시 실행하면 흔적을 막고 알림 → 직접 바꾼 뒤 다시 실행하면 완료", async () => {
  let armed = true;
  const site = fakeSite({ failWhen: (request) => armed && request.kind === "MERGE" && request.uri === uriOf(NOTICE.url) });
  await assert.rejects(execute(site, { apply: true }), (error) => {
    assert.match(error.message, /목록 「HRAssessmentNotice」을 만들었지만 제목을 바꾸지 못했습니다/);
    assert.match(error.message, /직접 바꾼 뒤 다시 실행하세요/);
    return true;
  });
  armed = false;
  const writesAfterFailure = site.writes().length;
  const check = plain(await execute(site));
  assert.equal(check.ok, false);
  assert.match(check.problems.join("\n"), /주소 이름과 같은 제목의 목록 「HRAssessmentNotice」이 이미 있습니다/);
  await assert.rejects(execute(site, { apply: true }), /반영하지 않았습니다: .*HRAssessmentNotice/);
  assert.equal(site.writes().length, writesAfterFailure, "막힌 상태에서는 쓰지 않는다");
  liveList(site, NOTICE.url).title = NOTICE.title;
  const done = plain(await execute(site, { apply: true }));
  assert.equal(done.ok, true);
  assertSiteMatchesSchema(site, schema, { builtinDescriptions: false });
});

test("부분 상태: 빠진 열 · 선택지와 없는 목록만 더하고, 이미 있는 것은 그대로 둔다 (예약됨은 승인요청 바로 뒤)", async () => {
  const site = fakeSite();
  site.seed(NOTICE, { skip: ["ScheduledAt", "ApprovedSnapshot"], choices: { NoticeStatus: OLD_STATUS } });
  const before = site.snapshot();
  const check = plain(await execute(site));
  assert.equal(check.ok, true);
  assert.deepEqual(check.toAdd.lists, [RECIPIENTS.title, LINKS.title]);
  assert.ok(check.toAdd.columns.includes(`${NOTICE.title} › ScheduledAt`) && check.toAdd.columns.includes(`${NOTICE.title} › ApprovedSnapshot`));
  assert.deepEqual(check.toAdd.choices, [`${NOTICE.title} › NoticeStatus: 예약됨`]);
  assert.ok(check.alreadyPresent.choices.includes(`${NOTICE.title} › NoticeStatus: 승인요청`));
  assert.deepEqual(site.snapshot(), before);

  await execute(site, { apply: true });
  const choices = liveField(site, NOTICE.title, "NoticeStatus").choices;
  assert.deepEqual(choices, schema.lists[0].fields.find((field) => field.name === "NoticeStatus").choices);
  assert.equal(choices.indexOf("예약됨"), choices.indexOf("승인요청") + 1);
  const noticeWrites = site.writes().filter((request) => request.uri.startsWith(uriOf(NOTICE.title)));
  assert.deepEqual(noticeWrites.map((request) => `${request.kind} ${request.uri.slice(uriOf(NOTICE.title).length)}`), [
    "POST /fields/createfieldasxml", "POST /fields/createfieldasxml", "MERGE /fields/getbyinternalnameortitle('NoticeStatus')",
  ]);
  const after = liveList(site, NOTICE.title);
  for (const field of before[0].fields) {
    const now = after.fields.find((item) => item.internalName === field.internalName);
    assert.deepEqual(plain(now), field.internalName === "NoticeStatus" ? { ...field, choices: choices } : field, `${field.internalName}은 그대로`);
  }
});

test("선택지: 라이브에만 있는 선택지는 지우지 않고, 앞선 선택지가 없으면 맨 끝에 붙인다", async () => {
  const site = fakeSite();
  site.seed(NOTICE, { choices: { NoticeStatus: [...OLD_STATUS, "수동추가"], RunRequest: ["테스트승인 요청"] } });
  const result = plain(await execute(site, { apply: true }));
  assert.equal(result.ok, true);
  assert.deepEqual(liveField(site, NOTICE.title, "NoticeStatus").choices, ["작성중", "검증완료", "승인요청", "예약됨", "발송중", "발송종료", "중단", "앱쓰기중", "수동추가"]);
  assert.deepEqual(liveField(site, NOTICE.title, "RunRequest").choices, ["테스트승인 요청", "검증 요청"]);
  assert.deepEqual(result.written.filter((line) => line.startsWith("선택지 추가")), [
    `선택지 추가: ${NOTICE.title} › NoticeStatus: 예약됨`, `선택지 추가: ${NOTICE.title} › RunRequest: 검증 요청`,
  ]);
});

test("막아야 할 문제(형식 불일치 · 이전 실행 흔적 · 다른 목록이 주소 차지 · 템플릿 · 선택지 읽기 실패 · 기본 열 없음)는 쓰기 전에 알리고 반영을 거부한다", async () => {
  const scenarios = [
    ["형식이 다른 열", (site) => site.seed(NOTICE, { types: { ScheduledAt: "Text" } }), /같은 이름의 열이 다른 형식\(Text\)으로 이미 있습니다\(스키마 DateTime\)/],
    ["이전 실행이 남긴 목록", (site) => site.makeList({ title: NOTICE.url, folder: folderOf(NOTICE.url), fields: [column("Title", "Text")] }), /주소 이름과 같은 제목의 목록 「HRAssessmentNotice」이 이미 있습니다/],
    ["다른 목록이 주소를 차지", (site) => site.makeList({ title: "Other List", folder: folderOf(NOTICE.url), fields: [column("Title", "Text")] }), /목록 주소 .*HRAssessmentNotice에 다른 목록\(「Other List」\)이 이미 있어 만들 수 없습니다/],
    ["일반 목록이 아님", (site) => site.seed(NOTICE, { template: 101 }), /일반 목록\(템플릿 100\)이 아닙니다\(실제 101\)/],
    ["선택지를 읽지 못함", (site) => { site.seed(NOTICE); liveField(site, NOTICE.title, "NoticeStatus").hideChoices = true; }, /NoticeStatus: 기존 선택지를 읽지 못했습니다/],
    ["기본 열(Title)이 없음", (site) => site.seed(NOTICE, { skip: ["Title"] }), /Title: SharePoint 기본 열이 없습니다/],
  ];
  for (const [name, arrange, message] of scenarios) {
    const site = fakeSite();
    arrange(site);
    const before = site.snapshot();
    const check = plain(await execute(site));
    assert.equal(check.mode, "dry-run", name);
    assert.equal(check.ok, false, name);
    assert.match(check.problems.join("\n"), message, name);
    assert.match(check.note, /문제가 있어 반영할 수 없습니다/, name);
    assert.equal(site.errors.length, 1, `${name}: 확인 모드는 문제를 크게 알린다`);
    assert.match(site.errors[0], /^⚠ 문제가 있어 이 상태로는 반영할 수 없습니다/, name);
    await assert.rejects(execute(site, { apply: true }), /^Error: 반영하지 않았습니다: .*아무것도 바꾸지 않았습니다\.$/s, name);
    assert.ok(onlyReads(site), `${name}: 쓰기 요청이나 다이제스트 요청이 없어야 한다`);
    assert.deepEqual(site.snapshot(), before, name);
  }
});

test("설정이 스키마와 달라도 지우거나 고치지 않고 warnings로만 알린다", async () => {
  const site = fakeSite();
  site.seed(NOTICE, { flags: { NoticeCode: { unique: false, indexed: false }, MailSubject: { required: false } } });
  site.seed(RECIPIENTS, { flags: { NoticeCode: { indexed: false } } });
  site.seed(LINKS, { folder: folderOf("OtherUrl") });
  const before = site.snapshot();
  const result = plain(await execute(site, { apply: true }));
  const warnings = result.warnings.join("\n");
  assert.equal(result.ok, true);
  assert.equal(result.note, "추가할 것이 없어 아무것도 바꾸지 않았습니다.");
  assert.match(warnings, /NoticeCode: 고유 값 설정이 스키마와 다릅니다\(실제 false, 스키마 true\)/);
  assert.match(warnings, /MailSubject: 필수 설정이 스키마와 다릅니다\(실제 false, 스키마 true\)/);
  assert.match(warnings, new RegExp(`${RECIPIENTS.title.replace(/[\][]/g, "\\$&")} › NoticeCode: 인덱스가 없습니다`));
  assert.match(warnings, /목록 주소가 스키마와 다릅니다/);
  assert.equal(result.warnings.length, 5);
  assert.deepEqual(site.snapshot(), before);
  assert.ok(onlyReads(site));
});

test("이미 있는 것은 절대 바꾸지 않는다: 어긋난 설정이 있어도 빠진 열 하나와 선택지 하나만 더한다", async () => {
  const site = fakeSite();
  site.seed(NOTICE, { skip: ["AppLockId"], choices: { NoticeStatus: OLD_STATUS }, flags: { MailSubject: { required: false } } });
  site.seed(RECIPIENTS, { flags: { Value1: { required: true } } });
  site.seed(LINKS, { folder: folderOf("OtherUrl") });
  const before = site.snapshot();
  await execute(site, { apply: true });
  assert.deepEqual(site.writes().map((request) => `${request.kind} ${request.uri.replace(uriOf(NOTICE.title), "<notice>")}`), [
    "POST <notice>/fields/createfieldasxml", "MERGE <notice>/fields/getbyinternalnameortitle('NoticeStatus')",
  ]);
  const after = site.snapshot();
  assert.deepEqual(after.slice(1), before.slice(1), "다른 목록은 그대로");
  const kept = after[0].fields.filter((field) => field.internalName !== "AppLockId" && field.internalName !== "NoticeStatus");
  assert.deepEqual(kept, before[0].fields.filter((field) => field.internalName !== "NoticeStatus"));
  assert.equal(after.length, before.length, "목록을 더하거나 없애지 않았다");
});

test("요청은 스키마의 목록 제목 · 주소 이름 · 열 이름 안에서만 가고, 읽기 · 쓰기 · MERGE 외의 방식은 없다", async () => {
  const site = fakeSite();
  site.seed(NOTICE, { skip: ["ScheduledAt"], choices: { NoticeStatus: OLD_STATUS } });
  await execute(site, { apply: true });
  const allowed = new Set(schema.lists.flatMap((list) => [list.title, list.url]));
  const titles = new Set();
  for (const request of site.requests) {
    assert.ok(["GET", "POST", "MERGE"].includes(request.kind));
    const match = /getbytitle\('([^']+)'\)/.exec(request.uri);
    if (match) titles.add(decodeURIComponent(match[1]));
    assert.doesNotMatch(request.uri, /CONTOSO_/);
    if (request.kind !== "GET") assert.ok(request.uri === "_api/contextinfo" || request.uri === "_api/web/lists" || match, `쓰기 대상이 목록이 아닙니다: ${request.uri}`);
  }
  for (const title of titles) assert.ok(allowed.has(title), `스키마에 없는 목록을 건드렸습니다: ${title}`);
  assert.ok(titles.size >= 3);
});

test("작은따옴표 · 특수문자가 든 제목과 설명도 요청 주소와 열 정의(XML)에서 안전하게 처리된다", async () => {
  const special = {
    version: "contoso-notice-lists-v1",
    lists: [{
      title: "Bob's [Q&A] <List>", url: "BobList", role: "R & D \"역할\"",
      fields: [
        { name: "Title", type: "Text", required: true, display: "T \"따옴표\" & <태그> 'x'" },
        { name: "Pick", type: "Choice", required: true, choices: ["A&B", "C<D>", "E'F", "G\"H", "가나"], display: "x > y & z" },
        { name: "Memo", type: "Note", display: "줄\n바꿈 & 〈기호〉" },
      ],
    }],
  };
  const site = fakeSite();
  const result = plain(await execute(site, { schema: special, apply: true }));
  assert.equal(result.ok, true);
  assertSiteMatchesSchema(site, special);
  assert.ok(site.requests.some((request) => request.uri.includes("getbytitle('Bob''s%20%5BQ%26A%5D%20%3CList%3E')")), "작은따옴표는 두 번 쓰고 나머지는 퍼센트 인코딩");
  const again = plain(await execute(site, { schema: special, apply: true }));
  assert.equal(again.note, "추가할 것이 없어 아무것도 바꾸지 않았습니다.");
});

test("열 형식 6종(Text · Note · Number · DateTime · Boolean · Choice)을 모두 만들 수 있고, 형식별 옵션이 provision_sharepoint.js와 같다", async () => {
  const everything = {
    version: "contoso-notice-lists-v1",
    lists: [{
      title: "All Types", url: "AllTypes",
      fields: [
        { name: "Title", type: "Text" }, { name: "T", type: "Text" }, { name: "N", type: "Note" }, { name: "Num", type: "Number" },
        { name: "D", type: "DateTime" }, { name: "B", type: "Boolean" }, { name: "C", type: "Choice", choices: ["x"] },
      ],
    }],
  };
  const site = fakeSite();
  await execute(site, { schema: everything, apply: true });
  assertSiteMatchesSchema(site, everything);
  const options = {
    T: ['MaxLength="255"', 'MaxLength="255"'], N: ['NumLines="6" RichText="FALSE" AppendOnly="FALSE"', 'NumLines="6" RichText="FALSE" AppendOnly="FALSE"'],
    Num: ['Decimals="2"', 'Decimals="${field.decimals ?? 2}"'], D: ['Format="DateTime" StorageTZ="UTC"', 'Format="DateTime" StorageTZ="UTC"'],
    C: ['Format="Dropdown" FillInChoice="FALSE"', 'Format="Dropdown" FillInChoice="FALSE"'],
  };
  for (const [name, [text, inProvisioner]] of Object.entries(options)) {
    assert.ok(provisionerSource.includes(inProvisioner), `기존 provision_sharepoint.js에 ${inProvisioner}가 있어야 한다`);
    assert.ok(liveField(site, "All Types", name).xml.includes(` ${text} `), `${name} 열 정의에 ${text}`);
  }
  assert.doesNotMatch(liveField(site, "All Types", "B").xml, /MaxLength|Decimals|Format=|NumLines/);
  assert.deepEqual(planNoticeLists(everything).problems, []);
});

test("인덱스: 고유 열은 고유+인덱스, indexed 열은 인덱스만, 나머지는 인덱스 없이 만든다", async () => {
  const site = fakeSite();
  await execute(site, { apply: true });
  const noticeCode = liveField(site, NOTICE.title, "NoticeCode");
  const recipientCode = liveField(site, RECIPIENTS.title, "NoticeCode");
  const plainColumn = liveField(site, RECIPIENTS.title, "Value1");
  assert.match(noticeCode.xml, /EnforceUniqueValues="TRUE" Indexed="TRUE"/);
  assert.match(recipientCode.xml, /Required="TRUE" Indexed="TRUE"/);
  assert.doesNotMatch(recipientCode.xml, /EnforceUniqueValues/);
  assert.match(plainColumn.xml, /Required="FALSE" Indexed="FALSE"/);
  assert.equal(liveField(site, RECIPIENTS.title, "RecipientKey").unique, true);
  assert.equal(liveField(site, LINKS.title, "Title").indexed, true);
});

test("실제 스키마의 열 수 · 필수 · 고유 · 선택 열 개수만큼 만든다 (개수는 스키마에서 읽는다)", async () => {
  const site = fakeSite();
  const result = plain(await execute(site, { apply: true }));
  const totals = planNoticeLists(schema).totals;
  const count = (prefix) => result.written.filter((line) => line.startsWith(prefix)).length;
  assert.equal(count("목록 만들기"), totals.lists);
  assert.equal(count("목록 제목 설정"), totals.lists);
  assert.equal(count("기본 열 설정"), totals.lists);
  assert.equal(count("열 추가"), totals.columns - totals.lists, "Title은 목록과 함께 생기므로 새 열로 만들지 않는다");
  const live = site.lists.flatMap((list) => list.fields);
  assert.equal(live.length, totals.columns);
  assert.equal(live.filter((field) => field.required).length, totals.required);
  assert.equal(live.filter((field) => field.unique).length, totals.unique);
  assert.equal(live.filter((field) => field.type === "Choice").length, totals.choice);
});

test("F5 사이트 일치 점검: 같은 사이트면 통과하고, 흐름 환경 변수 값을 주지 않으면 비교하지 않았다고 알린다", async () => {
  const site = fakeSite();
  const result = plain(await execute(site));
  assert.equal(result.siteCheck.ok, true);
  assert.deepEqual(result.siteCheck.compared.map((item) => [item.name, item.same]), [
    ["앱 SITE_URL(src/data/environment.ts)", true], ["접속한 사이트(web.Url)", true],
  ]);
  assert.equal(result.siteCheck.notCompared.length, 1);
  assert.match(result.siteCheck.notCompared[0], /cto_HRNoticeSite/);
  const withFlow = plain(await execute(fakeSite(), { flowSiteValue: SITE }));
  assert.equal(withFlow.siteCheck.compared.length, 3);
  assert.equal(withFlow.siteCheck.notCompared.length, 0);
  const withoutApp = plain(await execute(fakeSite(), { appSiteUrl: undefined }));
  assert.equal(withoutApp.siteCheck.ok, true);
  assert.match(withoutApp.siteCheck.notCompared.join("\n"), /앱 SITE_URL/);
});

test("F5: 대소문자 · 끝 슬래시 · 퍼센트 인코딩 · 쿼리 · 기본 포트 차이는 같은 사이트로 본다", async () => {
  for (const value of [
    `${SITE}/`, "https://EXAMPLE.com/sites/HR", "https://example.com/sites/hr?x=1#y", "https://example.com:443/sites/hr", "https://example.com/sites/%68r", ` ${SITE} `,
  ]) {
    const result = plain(await execute(fakeSite(), { appSiteUrl: value, flowSiteValue: value }));
    assert.equal(result.siteCheck.ok, true, value);
    assert.ok(result.siteCheck.compared.every((item) => item.same), value);
  }
});

test("F5: 앱 SITE_URL · 흐름 환경 변수 · 접속한 사이트 중 하나라도 다르면 확인 모드는 크게 알리고, 반영은 아무것도 쓰지 않고 멈춘다", async () => {
  const cases = [
    ["앱이 다른 사이트 모음", { appSiteUrl: "https://example.com/sites/hr2" }, /앱 SITE_URL\(src\/data\/environment\.ts\)이\(가\) 지정한 사이트와 다릅니다/],
    ["앱이 하위 사이트", { appSiteUrl: `${SITE}/sub` }, /앱 SITE_URL/],
    ["앱이 다른 호스트", { appSiteUrl: "https://other.example.com/sites/hr" }, /앱 SITE_URL/],
    ["앱 주소가 http", { appSiteUrl: "http://example.com/sites/hr" }, /앱 SITE_URL\(src\/data\/environment\.ts\): https 주소로 읽을 수 없습니다/],
    ["앱 주소가 주소가 아님", { appSiteUrl: "사이트" }, /앱 SITE_URL\(src\/data\/environment\.ts\): https 주소로 읽을 수 없습니다/],
    ["흐름 환경 변수가 다름", { flowSiteValue: "https://example.com/sites/other" }, /흐름 환경 변수 cto_HRNoticeSite이\(가\) 지정한 사이트와 다릅니다/],
  ];
  for (const [name, overrides, message] of cases) {
    const site = fakeSite();
    const check = plain(await execute(site, overrides));
    assert.equal(check.ok, false, name);
    assert.equal(check.siteCheck.ok, false, name);
    assert.match(check.siteCheck.problems.join("\n"), message, name);
    assert.equal(site.errors.length, 1, name);
    assert.ok(onlyReads(site), `${name}: 확인 모드는 읽기만 한다`);
    const apply = fakeSite();
    await assert.rejects(execute(apply, { ...overrides, apply: true }), /^Error: 반영하지 않았습니다: .*아무것도 바꾸지 않았습니다\.$/s, name);
    assert.ok(onlyReads(apply), `${name}: 반영 모드도 어긋나면 쓰지 않는다`);
    assert.equal(apply.lists.length, 0);
  }
  const webMismatch = fakeSite({ webUrl: "https://example.com/sites/elsewhere" });
  const check = plain(await execute(webMismatch));
  assert.equal(check.ok, false);
  assert.match(check.siteCheck.problems.join("\n"), /접속한 사이트\(web\.Url\)이\(가\) 지정한 사이트와 다릅니다/);
  await assert.rejects(execute(fakeSite({ webUrl: "https://example.com/sites/elsewhere" }), { apply: true }), /접속한 사이트\(web\.Url\)/);
});

test("F5: console이 없는 곳에서도 확인 모드는 결과를 돌려준다 (경고 출력은 있을 때만)", async () => {
  const site = fakeSite();
  const result = plain(await execute(site, { appSiteUrl: "https://example.com/sites/hr2" }, { withConsole: false }));
  assert.equal(result.ok, false);
  assert.equal(site.errors.length, 0);
});

test("계획 도구(plan_notice_lists.js)도 indexed를 읽는다: 인덱스 표시 · needsIndex가 켜지고 고유 열 합계는 그대로다", () => {
  const plan = planNoticeLists(schema);
  const recipientCode = plan.lists[1].columns.find((item) => item.name === "NoticeCode");
  assert.deepEqual([recipientCode.indexed, recipientCode.unique, recipientCode.needsIndex], [true, false, true]);
  const text = renderPlan(plan);
  assert.match(text, /NoticeCode\s+Text\s+필수 · 인덱스\n/);
  assert.match(text, /필수 · 고유\(인덱스 필요\) · SharePoint 기본 열/);
  assert.equal(plan.totals.unique, schema.lists.flatMap((list) => list.fields).filter((field) => field.unique).length);
  assert.deepEqual(plan.problems, []);
  assert.match(text, /backend\\provision_notice_lists_command\.js/);
  assert.doesNotMatch(text, /아직 없습니다/);
  const bad = mini();
  bad.lists[0].fields.push({ name: "X", type: "Text", indexed: "yes" }, { name: "Y", type: "Note", indexed: true });
  const problems = planNoticeLists(bad).problems.join("\n");
  assert.match(problems, /indexed는 true 또는 false여야 합니다/);
  assert.match(problems, /Note\) 열에는 인덱스를 걸 수 없습니다/);
});

test("ScheduledAt 열 설명이 앱의 발송 방식 선택과 맞다 (승인된 §5.8 문구)", () => {
  const field = schema.lists.flatMap((list) => list.fields).find((item) => item.name === "ScheduledAt");
  for (const part of ["UTC로 저장", "발송 방식", "덮어쓰지 않는다", "비우면 승인 직후 바로 발송한다", "오전 10:00 KST", "사이트 지역 설정과 무관"]) {
    assert.ok(field.display.includes(part), `ScheduledAt 설명에 「${part}」가 있어야 합니다`);
  }
  assert.ok(!field.display.includes("앱은 쓰지 않는다"));
});
