import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import vm from "node:vm";

// backend/provision_notice_schedule.js 는 브라우저 콘솔에 붙여 쓰는 async 함수 하나다.
// 라이브 사이트에 닿지 않도록 fetch·location을 가짜로 바꿔 요청 순서·멱등성·확인 모드를 확인한다.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(resolve(root, "backend/provision_notice_schedule.js"), "utf8");
const schema = JSON.parse(readFileSync(resolve(root, "backend/notice_lists_schema.json"), "utf8"));

const ORIGIN = "https://example.com";
const SITE = `${ORIGIN}/sites/hr`;
const USER = "user@example.com";
const DIGEST = "digest-1";
const LIST_ID = "11111111-1111-1111-1111-111111111111";
const TITLE = schema.lists.find((list) => list.fields.some((field) => field.name === "ScheduledAt")).title;
const OLD_CHOICES = ["작성중", "검증완료", "승인요청", "발송중", "발송종료", "중단", "앱쓰기중"];
const NEW_CHOICES = ["작성중", "검증완료", "승인요청", "예약됨", "발송중", "발송종료", "중단", "앱쓰기중"];
const STATUS_PATH = "/fields/getbyinternalnameortitle('NoticeStatus')";
const STATUS_READ = `${STATUS_PATH}?$select=InternalName,TypeAsString,Choices`;
const BOTH_COLUMNS = { ScheduledAt: "DateTime", ApprovedSnapshot: "Note" };

const listPath = (title) => `_api/web/lists/getbytitle('${encodeURIComponent(title)}')`;
const plain = (value) => JSON.parse(JSON.stringify(value));
const clone = () => structuredClone(schema);

// 요청 순서·본문을 기록하고, 열과 선택지를 실제 목록처럼 들고 있는 가짜 SharePoint
function fakeSite({
  title = TITLE, user = USER, fields = {}, choices = OLD_CHOICES, statusType = "Choice",
  hideChoices = false, ignoreChoiceWrite = false, failCreate = "",
} = {}) {
  const state = {
    fields: new Map(Object.entries({ Title: "Text", NoticeCode: "Text", NoticeStatus: statusType, ApprovedBy: "Text", ApprovedAt: "DateTime", ...fields })),
    choices: [...choices],
    created: [],
    requests: [],
  };
  const prefix = listPath(title);
  const reply = (status, body = {}) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });
  const fetch = async (url, init = {}) => {
    assert.ok(url.startsWith(`${SITE}/`), `사이트 밖으로 요청했습니다: ${url}`);
    const path = url.slice(SITE.length + 1);
    const method = init.method ?? "GET";
    const headers = plain(init.headers ?? {});
    const body = init.body === undefined ? undefined : JSON.parse(init.body);
    state.requests.push({ method, path, headers, body });
    if (path === "_api/web/currentuser?$select=Email,LoginName") return reply(200, { Email: user, LoginName: "synthetic" });
    if (path === "_api/contextinfo") return method === "POST" ? reply(200, { FormDigestValue: DIGEST }) : reply(405);
    if (!path.startsWith(prefix)) return reply(404, { error: "목록이 없습니다" });
    const rest = path.slice(prefix.length);
    if (method === "GET" && rest === "?$select=Id,Title,BaseTemplate") return reply(200, { Id: LIST_ID, Title: title, BaseTemplate: 100 });
    if (method === "GET" && rest === "/fields?$select=InternalName,TypeAsString") {
      return reply(200, { value: [...state.fields].map(([InternalName, TypeAsString]) => ({ InternalName, TypeAsString })) });
    }
    if (method === "GET" && rest === STATUS_READ) {
      return reply(200, { InternalName: "NoticeStatus", TypeAsString: state.fields.get("NoticeStatus"), Choices: hideChoices ? undefined : [...state.choices] });
    }
    if (method !== "POST" || headers["X-RequestDigest"] !== DIGEST) return reply(403, { error: "쓰기 요청에 다이제스트가 없습니다" });
    if (rest === "/fields/createfieldasxml") {
      const attributes = Object.fromEntries([...body.parameters.SchemaXml.matchAll(/(\w+)="([^"]*)"/g)].map(([, key, value]) => [key, value]));
      if (state.fields.has(attributes.Name) || attributes.Name === failCreate) return reply(500, { error: "열을 만들 수 없습니다" });
      state.fields.set(attributes.Name, attributes.Type);
      state.created.push({ ...attributes, Options: body.parameters.Options });
      return reply(200, { InternalName: attributes.Name });
    }
    if (rest === STATUS_PATH && headers["X-HTTP-Method"] === "MERGE") {
      if (!ignoreChoiceWrite) state.choices = body.Choices.results;
      return reply(204, null);
    }
    return reply(400, { error: `알 수 없는 요청: ${method} ${rest}` });
  };
  return { state, fetch };
}

function runScript(site, args = {}, { origin = ORIGIN } = {}) {
  const script = vm.runInNewContext(`(${source})`, { URL, fetch: site.fetch, location: { origin } }, { filename: "provision_notice_schedule.js" });
  return script({ schema, siteUrl: SITE, expectedUser: USER, ...args });
}

const short = (path) => path.replace(listPath(TITLE), "LIST");
const trace = (site) => site.state.requests.map(({ method, path }) => `${method} ${short(path)}`);
const writes = (site) => site.state.requests.filter(({ method }) => method !== "GET");
const READS = [
  "GET _api/web/currentuser?$select=Email,LoginName",
  "GET LIST?$select=Id,Title,BaseTemplate",
  "GET LIST/fields?$select=InternalName,TypeAsString",
  `GET LIST${STATUS_READ}`,
];

test("스크립트는 첫 줄부터 async 함수 표현식이다 (콘솔에 붙여 쓰는 형식)", () => {
  assert.match(source, /^async \(\{/);
  assert.equal(typeof vm.runInNewContext(`(${source})`, { URL, location: { origin: ORIGIN } }), "function");
});

test("확인 모드(기본): 읽기만 하고 추가할 열·선택지를 알려 준다", async () => {
  const site = fakeSite();
  const result = plain(await runScript(site));
  assert.deepEqual(trace(site), READS);
  assert.equal(result.mode, "dry-run");
  assert.deepEqual(result.toAdd, { columns: ["ScheduledAt", "ApprovedSnapshot"], choices: ["예약됨"] });
  assert.deepEqual(result.alreadyPresent, { columns: [], choices: [] });
  assert.deepEqual(result.choicesAfter, NEW_CHOICES);
  assert.deepEqual(result.written, []);
  assert.equal(result.list.title, TITLE);
  assert.deepEqual([...site.state.fields.keys()].filter((name) => name in BOTH_COLUMNS), []);
  assert.deepEqual(site.state.choices, OLD_CHOICES);
});

test("apply: false 를 명시해도 확인 모드와 같다", async () => {
  const site = fakeSite();
  const result = plain(await runScript(site, { apply: false }));
  assert.equal(result.mode, "dry-run");
  assert.deepEqual(trace(site), READS);
});

test("반영 모드의 요청 순서: 읽기 → 다이제스트 → ScheduledAt → ApprovedSnapshot → 선택지 → 다시 읽어 확인", async () => {
  const site = fakeSite();
  const result = plain(await runScript(site, { apply: true }));
  assert.deepEqual(trace(site), [
    ...READS,
    "POST _api/contextinfo",
    "POST LIST/fields/createfieldasxml",
    "POST LIST/fields/createfieldasxml",
    `POST LIST${STATUS_PATH}`,
    "GET LIST/fields?$select=InternalName,TypeAsString",
    `GET LIST${STATUS_READ}`,
  ]);
  assert.deepEqual(site.state.created.map((field) => field.Name), ["ScheduledAt", "ApprovedSnapshot"]);
  assert.equal(result.mode, "apply");
  assert.deepEqual(result.written, ["열 추가: ScheduledAt", "열 추가: ApprovedSnapshot", "선택지 추가: NoticeStatus에 예약됨"]);
  assert.deepEqual(result.verified.choices, NEW_CHOICES);
});

test("새 열은 스키마의 형식대로 만든다 (날짜·시간은 UTC 저장, 여러 줄 일반 텍스트, 이름 힌트 옵션)", async () => {
  const site = fakeSite();
  await runScript(site, { apply: true });
  const [scheduled, snapshot] = site.state.created;
  assert.deepEqual(scheduled, {
    Name: "ScheduledAt", StaticName: "ScheduledAt", DisplayName: "ScheduledAt", Type: "DateTime",
    Format: "DateTime", StorageTZ: "UTC", Indexed: "FALSE", Options: 8,
  });
  assert.deepEqual(snapshot, {
    Name: "ApprovedSnapshot", StaticName: "ApprovedSnapshot", DisplayName: "ApprovedSnapshot", Type: "Note",
    NumLines: "6", RichText: "FALSE", AppendOnly: "FALSE", Indexed: "FALSE", Options: 8,
  });
});

test("선택지: 기존 선택지를 모두 그대로 두고 「예약됨」만 「승인요청」 바로 다음에 끼운다", async () => {
  const site = fakeSite();
  await runScript(site, { apply: true });
  assert.deepEqual(site.state.choices, NEW_CHOICES);
  assert.deepEqual(site.state.choices.filter((choice) => choice !== "예약됨"), OLD_CHOICES);
});

test("선택지: 라이브에만 있는 선택지·순서도 보존한다", async () => {
  const live = ["작성중", "검증완료", "승인요청", "보류", "발송중", "발송종료", "중단", "앱쓰기중", "점검"];
  const site = fakeSite({ choices: live });
  await runScript(site, { apply: true });
  assert.deepEqual(site.state.choices, ["작성중", "검증완료", "승인요청", "예약됨", "보류", "발송중", "발송종료", "중단", "앱쓰기중", "점검"]);
});

test("선택지: 「승인요청」이 없으면 맨 끝에 붙이고 나머지는 그대로 둔다", async () => {
  const site = fakeSite({ choices: ["가", "나"] });
  await runScript(site, { apply: true });
  assert.deepEqual(site.state.choices, ["가", "나", "예약됨"]);
});

test("두 번째 실행은 아무것도 쓰지 않는다 (여러 번 실행해도 같은 결과)", async () => {
  const site = fakeSite();
  await runScript(site, { apply: true });
  const stateAfterFirst = plain({ fields: [...site.state.fields], choices: site.state.choices, created: site.state.created });
  const firstRequests = site.state.requests.length;
  const second = plain(await runScript(site, { apply: true }));
  assert.deepEqual(site.state.requests.slice(firstRequests).map(({ method, path }) => `${method} ${short(path)}`), READS);
  assert.deepEqual(plain({ fields: [...site.state.fields], choices: site.state.choices, created: site.state.created }), stateAfterFirst);
  assert.deepEqual(second.toAdd, { columns: [], choices: [] });
  assert.deepEqual(second.alreadyPresent, { columns: ["ScheduledAt", "ApprovedSnapshot"], choices: ["예약됨"] });
  assert.deepEqual(second.written, []);
  assert.deepEqual(second.choicesAfter, NEW_CHOICES);
});

test("확인 모드도 반영이 끝난 뒤에는 추가할 것이 없다고 답한다", async () => {
  const site = fakeSite({ fields: BOTH_COLUMNS, choices: NEW_CHOICES });
  const result = plain(await runScript(site));
  assert.deepEqual(result.toAdd, { columns: [], choices: [] });
  assert.deepEqual(trace(site), READS);
});

test("일부만 있으면 없는 것만 더한다: 열 하나만 있을 때", async () => {
  const site = fakeSite({ fields: { ApprovedSnapshot: "Note" } });
  await runScript(site, { apply: true });
  assert.deepEqual(site.state.created.map((field) => field.Name), ["ScheduledAt"]);
  assert.deepEqual(site.state.choices, NEW_CHOICES);
});

test("일부만 있으면 없는 것만 더한다: 열은 있고 선택지만 없을 때", async () => {
  const site = fakeSite({ fields: BOTH_COLUMNS });
  await runScript(site, { apply: true });
  assert.deepEqual(site.state.created, []);
  assert.deepEqual(writes(site).map(({ path }) => short(path)), ["_api/contextinfo", `LIST${STATUS_PATH}`]);
  assert.deepEqual(site.state.choices, NEW_CHOICES);
});

test("일부만 있으면 없는 것만 더한다: 선택지는 있고 열만 없을 때", async () => {
  const site = fakeSite({ choices: NEW_CHOICES });
  await runScript(site, { apply: true });
  assert.deepEqual(site.state.created.map((field) => field.Name), ["ScheduledAt", "ApprovedSnapshot"]);
  assert.ok(!writes(site).some(({ path }) => path.endsWith(STATUS_PATH)), "선택지는 다시 쓰지 않는다");
  assert.deepEqual(site.state.choices, NEW_CHOICES);
});

test("같은 이름의 열이 다른 형식이면 아무것도 쓰기 전에 중단한다", async () => {
  for (const [name, type] of [["ScheduledAt", "Text"], ["ApprovedSnapshot", "Text"], ["ScheduledAt", "Note"]]) {
    const site = fakeSite({ fields: { [name]: type } });
    await assert.rejects(runScript(site, { apply: true }), new RegExp(`${name}: 같은 이름의 열이 다른 형식\\(${type}\\)`));
    assert.deepEqual(writes(site), [], `${name}/${type}`);
  }
});

test("NoticeStatus가 선택 열이 아니거나 기존 선택지를 읽지 못하면 쓰지 않는다", async () => {
  const notChoice = fakeSite({ statusType: "Text" });
  await assert.rejects(runScript(notChoice, { apply: true }), /선택 열이 아니거나 없습니다/);
  assert.deepEqual(writes(notChoice), []);
  const unreadable = fakeSite({ hideChoices: true });
  await assert.rejects(runScript(unreadable, { apply: true }), /기존 선택지를 읽지 못했습니다/);
  assert.deepEqual(writes(unreadable), []);
});

test("사이트(origin)가 다르면 요청을 하나도 보내기 전에 중단한다", async () => {
  const site = fakeSite();
  await assert.rejects(runScript(site, { apply: true }, { origin: "https://other.example.com" }), /승인된 SharePoint 사이트를 연 탭/);
  assert.deepEqual(site.state.requests, []);
});

test("로그인 계정이 다르면 계정 확인 한 번만 하고 중단한다", async () => {
  const site = fakeSite({ user: "someone@example.com" });
  await assert.rejects(runScript(site, { apply: true }), /로그인한 계정이 다릅니다/);
  assert.deepEqual(trace(site), ["GET _api/web/currentuser?$select=Email,LoginName"]);
});

test("계정 비교는 대소문자를 가리지 않는다", async () => {
  const site = fakeSite({ user: "User@Example.com" });
  await runScript(site);
  assert.deepEqual(trace(site), READS);
});

test("apply에 true·false 말고 다른 값을 주면 요청 전에 중단한다", async () => {
  for (const apply of ["true", "yes", 1, 0, null]) {
    const site = fakeSite();
    await assert.rejects(runScript(site, { apply }), /apply에는 true 또는 false만/, String(apply));
    assert.deepEqual(site.state.requests, [], String(apply));
  }
});

test("필수 인자가 빠지면 요청 전에 중단한다", async () => {
  for (const args of [{ schema: undefined }, { siteUrl: "" }, { expectedUser: "" }]) {
    const site = fakeSite();
    await assert.rejects(runScript(site, args), /schema, siteUrl, expectedUser가 모두 필요/);
    assert.deepEqual(site.state.requests, []);
  }
});

test("스키마 점검: CONTOSO_ 처리용 자원 이름이면 중단한다", async () => {
  const changed = clone();
  changed.lists.find((list) => list.title === TITLE).title = "CONTOSO_Notice";
  const site = fakeSite({ title: "CONTOSO_Notice" });
  await assert.rejects(runScript(site, { schema: changed, apply: true }), /CONTOSO_ 처리용 자원은 이 스크립트로 바꾸지 않습니다/);
  assert.deepEqual(site.state.requests, []);
});

test("스키마 점검: 대상 목록을 하나로 정하지 못하면 중단한다", async () => {
  const none = clone();
  none.lists.find((list) => list.title === TITLE).fields = none.lists.find((list) => list.title === TITLE).fields.filter((field) => field.name !== "ScheduledAt");
  const two = clone();
  two.lists.push({ ...structuredClone(two.lists.find((list) => list.title === TITLE)), title: "[HR] Another" });
  for (const [label, changed, count] of [["없음", none, 0], ["둘", two, 2]]) {
    const site = fakeSite();
    await assert.rejects(runScript(site, { schema: changed, apply: true }), new RegExp(`목록이 ${count}개입니다`), label);
    assert.deepEqual(site.state.requests, [], label);
  }
});

test("스키마 점검: NoticeStatus 선택지에 예약됨이 없는 옛 스키마면 중단한다", async () => {
  const old = clone();
  const status = old.lists.find((list) => list.title === TITLE).fields.find((field) => field.name === "NoticeStatus");
  status.choices = status.choices.filter((choice) => choice !== "예약됨");
  const site = fakeSite();
  await assert.rejects(runScript(site, { schema: old, apply: true }), /선택지에 예약됨이\(가\) 없습니다/);
  assert.deepEqual(site.state.requests, []);
});

test("대상 목록 제목은 스키마에서 읽는다 (바뀐 제목이면 그 이름으로 요청한다)", async () => {
  const renamed = clone();
  renamed.lists.find((list) => list.title === TITLE).title = "[Synthetic] Result Notice 100%";
  const site = fakeSite({ title: "[Synthetic] Result Notice 100%" });
  const result = plain(await runScript(site, { schema: renamed, apply: true }));
  assert.equal(result.list.title, "[Synthetic] Result Notice 100%");
  assert.ok(site.state.requests.every(({ path }) => path.startsWith("_api/contextinfo") || path.startsWith("_api/web/currentuser") || path.startsWith(listPath("[Synthetic] Result Notice 100%"))));
  const wrong = fakeSite();
  await assert.rejects(runScript(wrong, { schema: renamed }), /HTTP 404/);
});

test("목록 제목의 작은따옴표는 두 번 쓴다", async () => {
  const quoted = clone();
  quoted.lists.find((list) => list.title === TITLE).title = "[HR] Owner's Notice";
  const site = fakeSite({ title: "[HR] Owner''s Notice" });
  await runScript(site, { schema: quoted });
  assert.ok(site.state.requests[1].path.includes("Owner''s"));
});

test("사이트 주소 끝의 슬래시는 무시한다", async () => {
  const site = fakeSite();
  await runScript(site, { siteUrl: `${SITE}/` });
  assert.deepEqual(trace(site), READS);
});

test("정해 둔 주소 밖으로는 요청하지 않는다 (다른 목록·CONTOSO_ 자원 접근 없음)", async () => {
  const site = fakeSite();
  await runScript(site, { apply: true });
  const allowed = new Set([
    "_api/web/currentuser?$select=Email,LoginName",
    "_api/contextinfo",
    `${listPath(TITLE)}?$select=Id,Title,BaseTemplate`,
    `${listPath(TITLE)}/fields?$select=InternalName,TypeAsString`,
    `${listPath(TITLE)}/fields/createfieldasxml`,
    `${listPath(TITLE)}${STATUS_PATH}`,
    `${listPath(TITLE)}${STATUS_READ}`,
  ]);
  assert.ok(site.state.requests.length > 0);
  for (const { path } of site.state.requests) {
    assert.ok(allowed.has(path), path);
    assert.ok(!path.includes("CONTOSO_"), path);
  }
});

test("쓰기 요청은 다이제스트를 싣고, 선택지 수정만 MERGE에 IF-MATCH * 를 쓴다", async () => {
  const site = fakeSite();
  await runScript(site, { apply: true });
  const posts = writes(site).filter(({ path }) => path !== "_api/contextinfo");
  assert.equal(posts.length, 3);
  for (const { headers } of posts) assert.equal(headers["X-RequestDigest"], DIGEST);
  const [firstCreate, secondCreate, merge] = posts;
  for (const create of [firstCreate, secondCreate]) {
    assert.equal(create.headers["X-HTTP-Method"], undefined);
    assert.equal(create.headers["Content-Type"], "application/json;odata=nometadata");
  }
  assert.equal(merge.headers["X-HTTP-Method"], "MERGE");
  assert.equal(merge.headers["IF-MATCH"], "*");
  assert.equal(merge.headers["Content-Type"], "application/json;odata=verbose");
  assert.deepEqual(merge.body, {
    __metadata: { type: "SP.FieldChoice" },
    Choices: { __metadata: { type: "Collection(Edm.String)" }, results: NEW_CHOICES },
  });
  const reads = site.state.requests.filter(({ method }) => method === "GET");
  assert.ok(reads.every(({ headers }) => headers["X-RequestDigest"] === undefined && headers["X-HTTP-Method"] === undefined));
});

test("확인 모드에서는 다이제스트도 받지 않는다", async () => {
  const site = fakeSite();
  await runScript(site);
  assert.ok(!site.state.requests.some(({ path }) => path === "_api/contextinfo"));
  assert.deepEqual(writes(site), []);
});

test("서버가 선택지 변경을 무시하면 반영 뒤 확인에서 실패로 알린다", async () => {
  const site = fakeSite({ ignoreChoiceWrite: true });
  await assert.rejects(runScript(site, { apply: true }), /반영 뒤 확인에 실패했습니다: NoticeStatus 선택지가 계획과 다릅니다/);
});

test("쓰다가 실패하면 이미 반영한 것을 알리고, 다시 실행하면 남은 것만 더한다", async () => {
  const site = fakeSite({ failCreate: "ApprovedSnapshot" });
  await assert.rejects(runScript(site, { apply: true }), /HTTP 500.*이미 반영한 것: 열 추가: ScheduledAt.*다시 실행하면 남은 것만 추가/s);
  assert.deepEqual(site.state.choices, OLD_CHOICES);
  const healthy = fakeSite({ fields: { ScheduledAt: "DateTime" } });
  const result = plain(await runScript(healthy, { apply: true }));
  assert.deepEqual(result.written, ["열 추가: ApprovedSnapshot", "선택지 추가: NoticeStatus에 예약됨"]);
});
