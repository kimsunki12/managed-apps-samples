// 결과안내·대상자 쓰기 절차를 메모리 목록으로 돌려 본다. 흐름·다른 쓰기가 끼어드는 순간은 요청 전후 훅으로 만든다
import test from "node:test";
import assert from "node:assert/strict";
import { NOTICE_TITLE, RECIPIENT_TITLE, writeNotice, type NoticeHttp } from "../src/data/noticeWriter.ts";
import { APP_LOCK_STATE, planRecipients, type ExistingRecipient, type Row } from "../src/domain/noticePlan.ts";

const CODE = "CONTOSO-2026-1";
type Req = Parameters<NoticeHttp>[0];
interface Item extends Row { Id: number }

/** SharePoint 목록 흉내. ETag는 행 버전, 412·중복 오류 문구는 CONTOSO_Lab 실측과 같은 꼴 */
class FakeSp {
  clock = Date.parse("2026-10-27T09:00:00Z");
  lists: Record<string, Item[]> = { [NOTICE_TITLE]: [], [RECIPIENT_TITLE]: [] };
  versions = new Map<Item, number>();
  unique: Record<string, string> = { [NOTICE_TITLE]: "NoticeCode", [RECIPIENT_TITLE]: "RecipientKey" };
  nextId = 1;
  posts = 0;
  before?: (req: Req) => void;
  after?: (req: Req, item: Item | undefined) => void;

  add(title: string, fields: Row): Item {
    const item = { ...fields, Id: this.nextId++, Modified: new Date(this.clock).toISOString() } as Item;
    this.lists[title].push(item);
    this.versions.set(item, 1);
    return item;
  }
  /** 흐름·다른 쓰기가 바꾼 것처럼 바꾼다 (ETag 증가) */
  touch(item: Item, fields: Row) {
    Object.assign(item, fields, { Modified: new Date(this.clock).toISOString() });
    this.versions.set(item, (this.versions.get(item) ?? 0) + 1);
  }
  notice() { return this.lists[NOTICE_TITLE][0]; }

  http: NoticeHttp = async (req) => {
    this.before?.(req);
    const m = /getbytitle\('(.+?)'\)\/items(?:\((\d+)\))?(?:\?(.*))?$/.exec(req.uri);
    if (!m) throw new Error(`알 수 없는 요청 ${req.uri}`);
    const [, title, id, qs] = m;
    const rows = this.lists[title];
    if (req.method === "GET") {
      const filter = decodeURIComponent(/\$filter=([^&]*)/.exec(qs ?? "")?.[1] ?? "");
      const f = /^(\w+) eq '(.*)'$/.exec(filter);
      const hit = f ? rows.filter((r) => String(r[f[1]] ?? "") === f[2].replaceAll("''", "'")) : rows;
      const value = hit.map((r) => ({ ...r, "odata.etag": `"${this.versions.get(r)}"` }));
      this.after?.(req, undefined);
      return { value };
    }
    this.posts++;
    const body = JSON.parse(req.body ?? "{}") as Row;
    if (!id) {
      const key = this.unique[title];
      if (rows.some((r) => r[key] === body[key])) throw new Error("SharePoint HTTP 500: SPDuplicateValuesFoundException 목록의 다음 필드에 중복된 값이 있어서 …");
      const item = this.add(title, body);
      this.after?.(req, item);
      return { Id: item.Id };
    }
    const item = rows.find((r) => r.Id === Number(id));
    if (!item) throw new Error("SharePoint HTTP 404");
    const ifMatch = req.headers["IF-MATCH"];
    const etag = `"${this.versions.get(item)}"`;
    if (ifMatch !== "*" && ifMatch !== etag) throw new Error(`SharePoint HTTP 412: 요청 ETag 값 ${ifMatch}이(가) 개체의 ETag 값 ${etag}과(와) 일치하지 않습니다`);
    this.touch(item, body);
    this.after?.(req, item);
    return {};
  };
}

const noticeFields: Row = { Title: "2026년 1차 기술인증제 결과 안내", NoticeCode: CODE, MailSubject: "결과 안내" };
const people: { employeeId: string; fields: Row }[] = [
  { employeeId: "E1", fields: { Title: "가", RecipientEmail: "contoso-test01@example.com", Value1: "A" } },
  { employeeId: "E2", fields: { Title: "나", RecipientEmail: "contoso-test02@example.com", Value1: "B" } },
];
const input = (sp: FakeSp, lockId = "A", next = people) => ({
  noticeCode: CODE, noticeFields, newLockId: () => lockId, now: () => sp.clock,
  planFor: (existing: ExistingRecipient[]) => ({ next, actions: planRecipients(CODE, existing, next), notWritten: 0 }),
});
const body = (req: Req) => JSON.parse(req.body ?? "{}") as Row;
const isNoticeWrite = (req: Req) => req.method === "POST" && req.uri.includes(NOTICE_TITLE);
const isLockWrite = (req: Req, lockId = "A") => isNoticeWrite(req) && body(req).AppLockId === lockId;
const recipients = (sp: FakeSp) => sp.lists[RECIPIENT_TITLE];

test("새 결과안내를 선점해 쓰고 작성중으로 풀며 토큰을 지운다", async () => {
  const sp = new FakeSp();
  const r = await writeNotice(sp.http, input(sp));
  assert.equal(r.notice, "created");
  assert.equal(r.created, 2);
  assert.equal(sp.notice().NoticeStatus, "작성중");
  assert.equal(sp.notice().AppLockId, null);
  assert.deepEqual(recipients(sp).map((x) => x.SendStatus), ["대기", "대기"]);
});

test("바뀐 것이 없으면 선점하지 않고 검증완료를 둔다", async () => {
  const sp = new FakeSp();
  await writeNotice(sp.http, input(sp));
  sp.touch(sp.notice(), { NoticeStatus: "검증완료" });
  sp.posts = 0;
  const r = await writeNotice(sp.http, input(sp, "B"));
  assert.equal(r.notice, "unchanged");
  assert.equal(sp.posts, 0);
  assert.equal(sp.notice().NoticeStatus, "검증완료");
});

test("선점 직후 조회가 실패해도 내 토큰이면 풀어 앱쓰기중을 남기지 않는다 (Codex 재리뷰4 ②)", async () => {
  const sp = new FakeSp();
  let locked = false, failed = false;
  sp.after = (req) => { if (isLockWrite(req)) locked = true; };
  sp.before = (req) => {
    if (locked && !failed && req.method === "GET") { failed = true; throw new Error("SharePoint: 일시 오류"); }
  };
  await assert.rejects(writeNotice(sp.http, input(sp)), /일시 오류/);
  assert.equal(sp.notice().NoticeStatus, "작성중");
  assert.equal(sp.notice().AppLockId, null);
  assert.equal(recipients(sp).length, 0);
});

test("선점 쓰기가 반영되고 응답만 실패해도 토큰으로 찾아 푼다", async () => {
  const sp = new FakeSp();
  let lost = false;
  sp.after = (req) => { if (!lost && isLockWrite(req)) { lost = true; throw new Error("SharePoint: 응답 없음"); } };
  await assert.rejects(writeNotice(sp.http, input(sp)), /응답 없음/);
  assert.equal(sp.notice().NoticeStatus, "작성중");
  assert.equal(sp.notice().AppLockId, null);
});

test("선점 직후 멈춘 사이 다른 쓰기가 넘겨받으면 그 선점을 내 것으로 보지 않고 멈춘다 (Codex 재리뷰4 ①)", async () => {
  const sp = new FakeSp();
  sp.after = (req, item) => {
    if (isLockWrite(req) && item) { sp.clock += 31 * 60000; sp.touch(item, { NoticeStatus: APP_LOCK_STATE, AppLockId: "B" }); }
  };
  await assert.rejects(writeNotice(sp.http, input(sp)), /넘겨받아/);
  assert.equal(recipients(sp).length, 0);
  // B의 선점은 그대로 둔다
  assert.equal(sp.notice().NoticeStatus, APP_LOCK_STATE);
  assert.equal(sp.notice().AppLockId, "B");
});

test("쓰는 도중 넘겨받히면 남은 대상자를 쓰지 않고 선점도 풀지 않는다", async () => {
  const sp = new FakeSp();
  sp.after = (req) => {
    if (req.method === "POST" && req.uri.includes(RECIPIENT_TITLE) && recipients(sp).length === 1)
      sp.touch(sp.notice(), { NoticeStatus: APP_LOCK_STATE, AppLockId: "B" });
  };
  await assert.rejects(writeNotice(sp.http, input(sp)), /넘겨받아/);
  assert.equal(recipients(sp).length, 1);
  assert.equal(sp.notice().AppLockId, "B");
});

test("늦게 끝난 검증이 덮으면 다시 선점해 쓰고, 끝나면 작성중으로 되돌린다", async () => {
  const sp = new FakeSp();
  let done = false;
  sp.after = (req, item) => {
    if (!done && isLockWrite(req) && item) { done = true; sp.touch(item, { NoticeStatus: "검증완료" }); }
  };
  const r = await writeNotice(sp.http, input(sp));
  assert.equal(r.created, 2);
  assert.match(r.warning ?? "", /검증이 끝났습니다/);
  assert.equal(sp.notice().NoticeStatus, "작성중");
});

test("다시 선점한 직후 중단되면 대상자를 쓰지 않는다 (Codex 재리뷰4 ③)", async () => {
  const sp = new FakeSp();
  let locks = 0;
  sp.after = (req, item) => {
    if (!isLockWrite(req) || !item) return;
    locks++;
    if (locks === 1) sp.touch(item, { NoticeStatus: "검증완료" });   // 처음 선점 뒤 늦은 검증
    else if (locks === 2) sp.touch(item, { NoticeStatus: "중단" });  // 다시 선점한 직후 긴급 중단
  };
  await assert.rejects(writeNotice(sp.http, input(sp)), /다시 선점한 직후.*중단/);
  assert.equal(recipients(sp).length, 0);
  assert.equal(sp.notice().NoticeStatus, "중단");
});

test("읽은 뒤 선점 전에 결과안내가 바뀌면 412로 멈추고 아무것도 쓰지 않는다", async () => {
  const sp = new FakeSp();
  await writeNotice(sp.http, input(sp));
  sp.before = (req) => { if (isLockWrite(req, "B")) sp.touch(sp.notice(), { NoticeStatus: "작성중" }); };
  await assert.rejects(writeNotice(sp.http, input(sp, "B", [...people, { employeeId: "E3", fields: { Title: "다", RecipientEmail: "contoso-test03@example.com" } }])), /읽은 뒤 바뀌었습니다/);
  assert.equal(recipients(sp).length, 2);
  assert.equal(sp.notice().AppLockId, null);
});

test("오래 남은 선점은 바뀐 것이 없어도 넘겨받아 풀고 토큰을 지운다", async () => {
  const sp = new FakeSp();
  await writeNotice(sp.http, input(sp));
  sp.touch(sp.notice(), { NoticeStatus: APP_LOCK_STATE, AppLockId: "old" });
  sp.clock += 31 * 60000;
  const r = await writeNotice(sp.http, input(sp, "B"));
  assert.equal(r.notice, "updated");
  assert.equal(sp.notice().NoticeStatus, "작성중");
  assert.equal(sp.notice().AppLockId, null);
});

test("30분이 안 된 선점은 쓰지 않는다", async () => {
  const sp = new FakeSp();
  await writeNotice(sp.http, input(sp));
  sp.touch(sp.notice(), { NoticeStatus: APP_LOCK_STATE, AppLockId: "old" });
  sp.clock += 10 * 60000;
  await assert.rejects(writeNotice(sp.http, input(sp, "B")), /쓰는 중입니다/);
  assert.equal(sp.notice().AppLockId, "old");
});

test("예약됨이면 아무것도 쓰지 않는다: 예약을 취소(작성중)한 뒤에야 다시 쓸 수 있다 (7-6)", async () => {
  const sp = new FakeSp();
  const row = sp.add(NOTICE_TITLE, { ...noticeFields, MailSubject: "이전 제목", NoticeStatus: "예약됨", ScheduledAt: "2026-11-12T01:00:00Z", ApprovedBy: "approver@example.com", ApprovedSnapshot: "{\"v\":\"v1\"}" });
  await assert.rejects(writeNotice(sp.http, input(sp)), /「예약됨」.*예약을 취소\(작성중\)한 뒤 다시 쓰세요/);
  assert.equal(sp.posts, 0);
  assert.equal(row.NoticeStatus, "예약됨");
  assert.equal(row.MailSubject, "이전 제목");
  assert.equal(recipients(sp).length, 0);
  // 예약을 취소해 작성중이 되면 쓸 수 있다
  sp.touch(row, { NoticeStatus: "작성중" });
  const r = await writeNotice(sp.http, input(sp));
  assert.equal(r.notice, "updated");
  assert.equal(row.MailSubject, "결과 안내");
});

/** 목록 쓰기가 쓰지 않는 열: 승인 스냅샷 · 승인한 사람 · 승인 시각 · 실행 요청. 실행 요청 두 값(검증 요청 · 테스트승인 요청)은 목록 쓰기가 아니라 noticeRun.ts만 쓴다 (tests\noticeRun.test.ts) */
const FLOW_ONLY = ["ApprovedSnapshot", "ApprovedBy", "ApprovedAt", "RunRequest"];
const SCHEDULED = "2026-11-12T01:00:00Z";
/** 발송 방식을 고른 쓰기: 예약 시각(UTC)을 결과안내 열에 담는다. null은 바로 발송(비움). 담지 않으면 그 열을 건드리지 않는다 */
const withSchedule = (sp: FakeSp, scheduledAt: string | null, lockId = "A") => ({ ...input(sp, lockId), noticeFields: { ...noticeFields, ScheduledAt: scheduledAt } });

test("앱 쓰기는 승인 스냅샷·승인 열·실행 요청을 쓰지 않고, 예약 시각도 noticeFields에 없으면 담당자가 적은 값을 그대로 둔다 (7-6)", async () => {
  const sp = new FakeSp();
  const row = sp.add(NOTICE_TITLE, { ...noticeFields, MailSubject: "이전 제목", NoticeStatus: "작성중", ScheduledAt: SCHEDULED, ApprovedBy: "", ApprovedSnapshot: "" });
  const sent: Row[] = [];
  sp.before = (req) => { if (isNoticeWrite(req)) sent.push(body(req)); };
  const r = await writeNotice(sp.http, input(sp));
  assert.equal(r.notice, "updated");
  assert.ok(sent.length >= 2, "선점과 풀기 두 번은 결과안내에 쓴다");
  for (const b of sent) for (const key of [...FLOW_ONLY, "ScheduledAt"]) assert.ok(!(key in b), `${key}를 앱이 썼다: ${JSON.stringify(b)}`);
  assert.equal(row.ScheduledAt, SCHEDULED);
  assert.equal(row.ApprovedSnapshot, "");
  assert.equal(row.NoticeStatus, "작성중");
  // 새로 만들 때도 마찬가지
  const sp2 = new FakeSp();
  const sent2: Row[] = [];
  sp2.before = (req) => { if (isNoticeWrite(req)) sent2.push(body(req)); };
  await writeNotice(sp2.http, input(sp2));
  for (const b of sent2) for (const key of [...FLOW_ONLY, "ScheduledAt"]) assert.ok(!(key in b), `${key}를 앱이 썼다: ${JSON.stringify(b)}`);
});

test("발송 방식: 예약 시각을 noticeFields에 담으면 선점 쓰기에 한 번만 쓰고, 풀기 쓰기에는 다시 쓰지 않는다 (승인 열은 여전히 쓰지 않는다)", async () => {
  const sp = new FakeSp();
  const sent: Row[] = [];
  sp.before = (req) => { if (isNoticeWrite(req)) sent.push(body(req)); };
  const r = await writeNotice(sp.http, withSchedule(sp, SCHEDULED));
  assert.equal(r.notice, "created");
  assert.equal(sp.notice().ScheduledAt, SCHEDULED);
  assert.equal(sp.notice().NoticeStatus, "작성중");
  assert.equal(sent.filter((b) => "ScheduledAt" in b).length, 1, "선점 쓰기에만 담긴다");
  assert.ok(!("ScheduledAt" in sent[sent.length - 1]), "풀기 쓰기는 상태와 토큰만 쓴다");
  for (const b of sent) for (const key of FLOW_ONLY) assert.ok(!(key in b), `${key}를 앱이 썼다: ${JSON.stringify(b)}`);
});

test("발송 방식: 예약 시각이 이미 같은 값이면 다시 쓰지 않아 검증완료가 작성중으로 돌아가지 않는다", async () => {
  const sp = new FakeSp();
  await writeNotice(sp.http, withSchedule(sp, SCHEDULED));
  sp.touch(sp.notice(), { NoticeStatus: "검증완료" });
  sp.posts = 0;
  const r = await writeNotice(sp.http, withSchedule(sp, SCHEDULED, "B"));
  assert.equal(r.notice, "unchanged");
  assert.equal(sp.posts, 0);
  assert.equal(sp.notice().NoticeStatus, "검증완료");
});

test("발송 방식: 예약 시각이 바뀌면 작성중으로 돌려 다시 검증·승인하게 한다 (승인한 시각과 다른 시각으로 나가지 않는다)", async () => {
  const sp = new FakeSp();
  await writeNotice(sp.http, withSchedule(sp, SCHEDULED));
  sp.touch(sp.notice(), { NoticeStatus: "검증완료" });
  const later = "2026-11-13T01:00:00Z";
  const r = await writeNotice(sp.http, withSchedule(sp, later, "B"));
  assert.equal(r.notice, "updated");
  assert.equal(sp.notice().ScheduledAt, later);
  assert.equal(sp.notice().NoticeStatus, "작성중");
});

test("발송 방식: 예약 시각을 null로 담으면 비운다(바로 발송). 이미 비어 있으면 바뀐 것이 없다", async () => {
  const sp = new FakeSp();
  await writeNotice(sp.http, withSchedule(sp, SCHEDULED));
  sp.touch(sp.notice(), { NoticeStatus: "검증완료" });
  const cleared = await writeNotice(sp.http, withSchedule(sp, null, "B"));
  assert.equal(cleared.notice, "updated");
  assert.equal(sp.notice().ScheduledAt, null);
  assert.equal(sp.notice().NoticeStatus, "작성중");
  sp.touch(sp.notice(), { NoticeStatus: "검증완료" });
  sp.posts = 0;
  const again = await writeNotice(sp.http, withSchedule(sp, null, "C"));
  assert.equal(again.notice, "unchanged");
  assert.equal(sp.posts, 0);
  assert.equal(sp.notice().NoticeStatus, "검증완료");
});

test("발송 방식: 예약됨·승인요청·발송중인 행에는 예약 시각을 바꾸려 해도 아무것도 쓰지 않는다 (승인 뒤에는 앱이 시각을 바꾸지 못한다)", async () => {
  for (const status of ["예약됨", "승인요청", "발송중"]) {
    const sp = new FakeSp();
    const row = sp.add(NOTICE_TITLE, { ...noticeFields, NoticeStatus: status, ScheduledAt: SCHEDULED, ApprovedBy: "approver@example.com", ApprovedSnapshot: "{\"v\":\"v1\"}" });
    await assert.rejects(writeNotice(sp.http, withSchedule(sp, "2026-12-01T01:00:00Z")), new RegExp(`「${status}」`), status);
    assert.equal(sp.posts, 0, status);
    assert.equal(row.ScheduledAt, SCHEDULED, status);
    assert.equal(row.NoticeStatus, status);
    assert.equal(row.ApprovedSnapshot, "{\"v\":\"v1\"}", status);
  }
});
