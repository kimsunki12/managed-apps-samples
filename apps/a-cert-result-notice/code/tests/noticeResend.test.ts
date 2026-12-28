// 재발송 준비 쓰기 절차(data/noticeResend.ts)를 메모리 목록으로 돌려 본다. 흐름이 끼어드는 순간은 요청 전후 훅으로 만든다
// 판단(누구를 되돌리고 누구를 건너뛰는가)은 tests/resendPlan.test.ts. 여기서는 읽기 · 쓰기 요청의 모양과 막는 조건, 도중에 어긋나는 경우를 본다
import test from "node:test";
import assert from "node:assert/strict";
import { prepareResend } from "../src/data/noticeResend.ts";
import { NOTICE_TITLE, RECIPIENT_TITLE, type NoticeHttp } from "../src/data/noticeWriter.ts";
import type { Row } from "../src/domain/noticePlan.ts";

const BASE = "CONTOSO-2026-1";
const QA = `${BASE}-QA`;
type Req = Parameters<NoticeHttp>[0];
interface Item extends Row { Id: number }

/** SharePoint 목록 흉내. ETag는 행 버전, 412 문구는 CONTOSO_Lab 실측과 같은 꼴. $select로 고른 열만 돌려주고 $top·nextLink를 따른다 */
class FakeSp {
  lists: Record<string, Item[]> = { [NOTICE_TITLE]: [], [RECIPIENT_TITLE]: [] };
  versions = new Map<Item, number>();
  nextId = 1;
  calls: Req[] = [];
  /** 이 안내 코드의 대상자 조회에는 다음 쪽이 있다고 답한다 */
  moreFor = new Set<string>();
  /** 결과안내 목록(회차 전체) 조회에는 다음 쪽이 있다고 답한다 */
  moreNotices = false;
  before?: (req: Req) => void;
  after?: (req: Req, item: Item | undefined) => void;

  private add(title: string, fields: Row): Item {
    const item = { ...fields, Id: this.nextId++ } as Item;
    this.lists[title].push(item);
    this.versions.set(item, 1);
    return item;
  }
  addNotice(code: string, status: string, extra: Row = {}) { return this.add(NOTICE_TITLE, { NoticeCode: code, NoticeStatus: status, ...extra }); }
  addRecipient(code: string, employeeId: string, sendStatus: string, extra: Row = {}) {
    return this.add(RECIPIENT_TITLE, {
      NoticeCode: code, EmployeeId: employeeId, SendStatus: sendStatus, RecipientKey: `${code}|${employeeId}`, RecipientEmail: `${employeeId.toLowerCase()}@example.com`, CheckResult: "OK", ...extra,
    });
  }
  /** 흐름·다른 쓰기가 바꾼 것처럼 바꾼다 (ETag 증가) */
  touch(item: Item, fields: Row) {
    Object.assign(item, fields);
    this.versions.set(item, (this.versions.get(item) ?? 0) + 1);
  }
  notice(code: string) { return this.lists[NOTICE_TITLE].find((r) => r.NoticeCode === code) as Item; }
  recipient(code: string, employeeId: string) { return this.lists[RECIPIENT_TITLE].find((r) => r.NoticeCode === code && r.EmployeeId === employeeId) as Item; }
  get posts() { return this.calls.filter((c) => c.method === "POST"); }
  noticeGets() { return this.calls.filter((c) => c.method === "GET" && c.uri.includes(`'${NOTICE_TITLE}'`)).length; }

  http: NoticeHttp = async (req) => {
    this.calls.push(req);
    this.before?.(req);
    const m = /getbytitle\('(.+?)'\)\/items(?:\((\d+)\))?(?:\?(.*))?$/.exec(req.uri);
    if (!m) throw new Error(`알 수 없는 요청 ${req.uri}`);
    const [, title, id, qs = ""] = m;
    const rows = this.lists[title];
    const unq = (s: string) => s.replaceAll("''", "'");
    if (req.method === "GET") {
      const filter = decodeURIComponent(/\$filter=([^&]*)/.exec(qs)?.[1] ?? "");
      const orStarts = /^NoticeCode eq '((?:[^']|'')*)' or startswith\(NoticeCode,'((?:[^']|'')*)'\)$/.exec(filter);
      const eq = /^NoticeCode eq '((?:[^']|'')*)'$/.exec(filter);
      if (!orStarts && !eq) throw new Error(`알 수 없는 필터 ${filter}`);
      const hit = orStarts ? rows.filter((r) => r.NoticeCode === unq(orStarts[1]) || String(r.NoticeCode).startsWith(unq(orStarts[2]))) : rows.filter((r) => r.NoticeCode === unq((eq as RegExpExecArray)[1]));
      const top = Number(/\$top=(\d+)/.exec(qs)?.[1] ?? 100);
      const select = (/\$select=([^&]*)/.exec(qs)?.[1] ?? "").split(",").filter(Boolean);
      const value = hit.slice(0, top).map((r) => ({ ...Object.fromEntries(select.filter((k) => k in r).map((k) => [k, r[k]])), "odata.etag": `"${this.versions.get(r)}"` }));
      const more = title === RECIPIENT_TITLE ? this.moreFor.has(unq((eq as RegExpExecArray | null)?.[1] ?? "")) : this.moreNotices;
      this.after?.(req, undefined);
      return more ? { value, "odata.nextLink": "https://example.invalid/next" } : { value };
    }
    if (!id) throw new Error("재발송 준비는 새 행을 만들지 않는다");
    if (req.headers["X-HTTP-Method"] !== "MERGE") throw new Error("SharePoint HTTP 400: MERGE가 아닌 쓰기");
    const item = rows.find((r) => r.Id === Number(id));
    if (!item) throw new Error("SharePoint HTTP 404");
    const ifMatch = req.headers["IF-MATCH"];
    const etag = `"${this.versions.get(item)}"`;
    if (ifMatch !== "*" && ifMatch !== etag) throw new Error(`SharePoint HTTP 412: 요청 ETag 값 ${ifMatch}이(가) 개체의 ETag 값 ${etag}과(와) 일치하지 않습니다`);
    this.touch(item, JSON.parse(req.body ?? "{}") as Row);
    this.after?.(req, item);
    return {};
  };
}

/** 이 안내 건(BASE, 발송종료)에 오류 2 · 발송완료 · 확인필요 · 대기 · 제외 각 1, 다른 안내 건(QA, 검증완료)에는 E7만 */
function fixture(baseStatus = "발송종료") {
  const sp = new FakeSp();
  sp.addNotice(BASE, baseStatus);
  sp.addNotice(QA, "검증완료");
  sp.addRecipient(BASE, "E1", "오류", { ErrorMessage: "반송: 주소 없음 (550 5.1.1)" });
  sp.addRecipient(BASE, "E2", "오류", { ErrorMessage: "[수신자] 주소가 올바르지 않습니다" });
  sp.addRecipient(BASE, "E3", "발송완료", { SentAt: "2026-11-02T01:05:00Z" });
  sp.addRecipient(BASE, "E4", "확인필요", { ErrorMessage: "[전송] 응답 없음" });
  sp.addRecipient(BASE, "E5", "대기");
  sp.addRecipient(BASE, "E6", "제외");
  sp.addRecipient(QA, "E7", "대기");
  return sp;
}
const run = (sp: FakeSp, employeeIds: string[], extra: { noticeCode?: string; onProgress?: (done: number, total: number) => void } = {}) =>
  prepareResend(sp.http, { noticeCode: extra.noticeCode ?? BASE, baseCode: BASE, employeeIds, onProgress: extra.onProgress });
const snapshot = (sp: FakeSp) => JSON.stringify([sp.lists, [...sp.versions.values()]]);

test("고른 오류 행만 「대기」로 되돌리고 ErrorMessage를 비운다. 다른 행 · 결과안내는 그대로", async () => {
  const sp = fixture();
  const others = ["E3", "E4", "E5", "E6"].map((id) => JSON.stringify(sp.recipient(BASE, id)));
  const noticeBefore = JSON.stringify(sp.notice(BASE));
  const noticeVersion = sp.versions.get(sp.notice(BASE));
  const r = await run(sp, ["E1", "E2"]);
  assert.deepEqual(r, { noticeCode: BASE, reset: ["E1", "E2"], skipped: [], conflicts: [] });
  for (const id of ["E1", "E2"]) {
    assert.equal(sp.recipient(BASE, id).SendStatus, "대기", id);
    assert.equal(sp.recipient(BASE, id).ErrorMessage, null, id);
  }
  assert.deepEqual(["E3", "E4", "E5", "E6"].map((id) => JSON.stringify(sp.recipient(BASE, id))), others);
  assert.equal(JSON.stringify(sp.notice(BASE)), noticeBefore);
  assert.equal(sp.versions.get(sp.notice(BASE)), noticeVersion);
  assert.equal(JSON.stringify(sp.recipient(QA, "E7")), JSON.stringify(fixture().recipient(QA, "E7")));
  // 받는 주소 · 검증 결과는 건드리지 않는다
  assert.equal(sp.recipient(BASE, "E1").RecipientEmail, "e1@example.com");
  assert.equal(sp.recipient(BASE, "E1").CheckResult, "OK");
});

test("쓰기 요청은 사람마다 한 번. 읽은 ETag로 MERGE하고 SendStatus와 ErrorMessage만 보낸다", async () => {
  const sp = fixture();
  const e1 = sp.recipient(BASE, "E1");
  const etag = `"${sp.versions.get(e1)}"`;
  await run(sp, ["E1", "E2"]);
  assert.equal(sp.posts.length, 2);
  const first = sp.posts[0];
  assert.match(first.uri, new RegExp(`getbytitle\\('${RECIPIENT_TITLE.replace(/[[\]()]/g, "\\$&")}'\\)/items\\(${e1.Id}\\)$`));
  assert.equal(first.headers["IF-MATCH"], etag);
  assert.equal(first.headers["X-HTTP-Method"], "MERGE");
  assert.deepEqual(JSON.parse(first.body ?? "{}"), { SendStatus: "대기", ErrorMessage: null });
  for (const post of sp.posts) assert.equal(post.uri.includes(NOTICE_TITLE), false, "결과안내 행은 쓰지 않는다");
});

test("고르지 않으면 요청하지 않는다. 같은 사람을 두 번 골라도 한 번만 되돌린다", async () => {
  const sp = fixture();
  assert.deepEqual(await run(sp, []), { noticeCode: BASE, reset: [], skipped: [], conflicts: [] });
  assert.equal(sp.calls.length, 0);
  const twice = await run(sp, ["E1", "E1"]);
  assert.deepEqual(twice.reset, ["E1"]);
  assert.equal(sp.posts.length, 1);
});

test("발송완료 · 확인필요 · 대기 · 제외 행을 골라도 쓰지 않고, 이유와 함께 건너뛴다", async () => {
  const sp = fixture();
  const before = snapshot(sp);
  const r = await run(sp, ["E3", "E4", "E5", "E6", "E99"]);
  assert.deepEqual(r.reset, []);
  assert.deepEqual(r.skipped.map((s) => s.employeeId), ["E3", "E4", "E5", "E6", "E99"]);
  assert.match(r.skipped[0].reason, /발송완료라 다시 보내지 않습니다/);
  assert.match(r.skipped[1].reason, /나갔는지 불확실/);
  assert.match(r.skipped[2].reason, /이미 「대기」/);
  assert.match(r.skipped[3].reason, /「제외」한 행/);
  assert.match(r.skipped[4].reason, /행이 없습니다/);
  assert.equal(sp.posts.length, 0);
  assert.equal(snapshot(sp), before);
  // 되돌린 행이 없으면 쓰고 나서 결과안내를 다시 읽을 일도 없다
  assert.equal(sp.noticeGets(), 2);
});

test("고른 오류와 못 되돌리는 행이 섞여 있으면 되돌릴 수 있는 것만 되돌린다. 진행은 건너뛴 사람도 센다", async () => {
  const sp = fixture();
  const progress: [number, number][] = [];
  const r = await run(sp, ["E1", "E3", "E2"], { onProgress: (done, total) => progress.push([done, total]) });
  assert.deepEqual(r.reset, ["E1", "E2"]);
  assert.deepEqual(r.skipped.map((s) => s.employeeId), ["E3"]);
  assert.deepEqual(progress, [[1, 3], [2, 3], [3, 3]]);
  assert.equal(sp.recipient(BASE, "E3").SendStatus, "발송완료");
});

test("결과안내가 발송 단계이거나 앱이 쓰는 중이면 대상자 행은 읽지도 쓰지도 않는다", async () => {
  for (const status of ["승인요청", "예약됨", "발송중", "앱쓰기중"]) {
    const sp = fixture(status);
    const before = snapshot(sp);
    await assert.rejects(run(sp, ["E1"]), new RegExp(status), status);
    assert.equal(sp.posts.length, 0, status);
    assert.equal(snapshot(sp), before, status);
    assert.equal(sp.calls.every((c) => c.uri.includes(`'${NOTICE_TITLE}'`)), true, `${status}: 결과안내만 읽는다`);
  }
});

test("흐름이 서 있는 상태(작성중 · 검증완료 · 발송종료 · 중단)에서는 되돌린다", async () => {
  for (const status of ["작성중", "검증완료", "발송종료", "중단"]) {
    const sp = fixture(status);
    assert.deepEqual((await run(sp, ["E1"])).reset, ["E1"], status);
  }
});

test("결과안내에 실행 요청(RunRequest)이 걸려 있으면 흐름이 곧 시작하므로 쓰지 않는다", async () => {
  const sp = fixture("검증완료");
  sp.touch(sp.notice(BASE), { RunRequest: "테스트승인 요청" });
  await assert.rejects(run(sp, ["E1"]), /실행 요청 「테스트승인 요청」/);
  assert.equal(sp.posts.length, 0);
  sp.touch(sp.notice(BASE), { RunRequest: "" });
  assert.deepEqual((await run(sp, ["E1"])).reset, ["E1"]);
});

test("이 안내 건의 결과안내 행이 없거나 둘 이상이면 어느 쪽인지 알 수 없어 쓰지 않는다", async () => {
  const none = fixture();
  none.lists[NOTICE_TITLE] = none.lists[NOTICE_TITLE].filter((r) => r.NoticeCode !== BASE);
  await assert.rejects(run(none, ["E1"]), /결과안내에 CONTOSO-2026-1 행이 없어/);
  assert.equal(none.posts.length, 0);

  const dup = fixture();
  dup.addNotice(BASE, "발송종료");
  await assert.rejects(run(dup, ["E1"]), /행이 여러 개/);
  assert.equal(dup.posts.length, 0);
});

test("이 안내 건의 대상자 행을 다 읽지 못하면(다음 쪽이 있으면) 쓰지 않는다", async () => {
  const sp = fixture();
  sp.moreFor.add(BASE);
  await assert.rejects(run(sp, ["E1"]), /한 번에 읽는 상한.*아무것도 쓰지 않았습니다/);
  assert.equal(sp.posts.length, 0);
});

test("같은 회차의 다른 안내 건을 읽지 못하거나 다 읽지 못하면 겹침을 알 수 없으니 쓰지 않는다", async () => {
  const failing = fixture();
  failing.before = (req) => {
    if (req.method === "GET" && req.uri.includes(`'${RECIPIENT_TITLE}'`) && decodeURIComponent(req.uri).includes(`'${QA}'`)) throw new Error("SharePoint HTTP 429: 요청이 너무 많습니다");
  };
  await assert.rejects(run(failing, ["E1"]), /429/);
  assert.equal(failing.posts.length, 0);

  const longOther = fixture();
  longOther.moreFor.add(QA);
  await assert.rejects(run(longOther, ["E1"]), /다른 안내 건.*확인할 수 없습니다.*아무것도 쓰지 않았습니다/);
  assert.equal(longOther.posts.length, 0);

  const longNotices = fixture();
  longNotices.moreNotices = true;
  await assert.rejects(run(longNotices, ["E1"]), /확인할 수 없습니다/);
  assert.equal(longNotices.posts.length, 0);
});

test("다른 안내 건에도 「제외」가 아닌 행이 있는 사람은 건너뛴다. 제외한 행은 겹침이 아니다", async () => {
  const sp = fixture();
  sp.addRecipient(QA, "E1", "대기");
  const r = await run(sp, ["E1", "E2"]);
  assert.deepEqual(r.reset, ["E2"]);
  assert.match(r.skipped[0].reason, /다른 안내 건\(QA 분야\)에도 행이 있어/);
  assert.equal(sp.recipient(BASE, "E1").SendStatus, "오류");

  const excluded = fixture();
  excluded.addRecipient(QA, "E1", "제외");
  assert.deepEqual((await run(excluded, ["E1"])).reset, ["E1"]);
});

test("분야 안내 건에서도 같은 방식으로 되돌린다. 전체 회차 안내 건의 같은 사람은 겹침이다", async () => {
  const sp = fixture();
  sp.recipient(QA, "E7").SendStatus = "오류";
  sp.recipient(QA, "E7").ErrorMessage = "반송: 사서함 가득 참";
  const alone = await run(sp, ["E7"], { noticeCode: QA });
  assert.deepEqual(alone.reset, ["E7"]);
  assert.equal(sp.recipient(QA, "E7").SendStatus, "대기");

  const both = fixture();
  both.recipient(QA, "E7").SendStatus = "오류";
  both.addRecipient(BASE, "E7", "대기");
  const r = await run(both, ["E7"], { noticeCode: QA });
  assert.deepEqual(r.reset, []);
  assert.match(r.skipped[0].reason, /다른 안내 건\(전체 회차\)/);
});

test("읽은 뒤 흐름이 행을 먼저 바꾸면(412) 그 행은 덮지 않고 충돌로 알리고, 나머지는 계속한다", async () => {
  const sp = fixture();
  const e1 = sp.recipient(BASE, "E1");
  let touched = false;
  sp.before = (req) => {
    if (!touched && req.method === "POST" && req.uri.endsWith(`(${e1.Id})`)) { touched = true; sp.touch(e1, { SendStatus: "발송완료", ErrorMessage: null }); }
  };
  const r = await run(sp, ["E1", "E2"]);
  assert.deepEqual(r.conflicts, ["E1"]);
  assert.deepEqual(r.reset, ["E2"]);
  assert.equal(e1.SendStatus, "발송완료", "흐름이 바꾼 값이 남는다");
  assert.equal(sp.recipient(BASE, "E2").SendStatus, "대기");
});

test("412가 아닌 오류는 멈추고, 이미 되돌린 사람 수를 알린다. 나머지 행은 그대로", async () => {
  const sp = fixture();
  sp.addRecipient(BASE, "E8", "오류", { ErrorMessage: "반송: x" });
  let n = 0;
  sp.before = (req) => { if (req.method === "POST" && ++n === 2) throw new Error("SharePoint HTTP 500: 서버 오류"); };
  await assert.rejects(run(sp, ["E1", "E2", "E8"]), /서버 오류 — 재발송 준비 도중 멈췄습니다\. 이미 「대기」로 되돌린 1명은 그대로입니다\. 화면을 다시 불러와 남은 행을 확인하세요/);
  assert.equal(sp.recipient(BASE, "E1").SendStatus, "대기");
  assert.equal(sp.recipient(BASE, "E2").SendStatus, "오류");
  assert.equal(sp.recipient(BASE, "E8").SendStatus, "오류");
});

test("쓴 뒤 결과안내를 다시 읽어, 그 사이 발송 단계로 넘어갔으면 알린다 (되돌린 행은 그대로 보고한다)", async () => {
  const sp = fixture("검증완료");
  let changed = false;
  sp.after = (req) => { if (!changed && req.method === "POST") { changed = true; sp.touch(sp.notice(BASE), { NoticeStatus: "발송중" }); } };
  const r = await run(sp, ["E1", "E2"]);
  assert.deepEqual(r.reset, ["E1", "E2"]);
  assert.match(r.warning ?? "", /되돌리는 도중 결과안내가 바뀌었습니다: 결과안내 상태가 「발송중」/);
  assert.match(r.warning ?? "", /SharePoint에서 확인하세요/);
  assert.equal(sp.noticeGets(), 3);
});

test("쓴 뒤 결과안내를 다시 읽지 못해도 던지지 않고 알린다", async () => {
  const sp = fixture();
  let wrote = false;
  sp.after = (req) => { if (req.method === "POST") wrote = true; };
  sp.before = (req) => { if (wrote && req.method === "GET") throw new Error("SharePoint: 일시 오류"); };
  const r = await run(sp, ["E1"]);
  assert.deepEqual(r.reset, ["E1"]);
  assert.match(r.warning ?? "", /다시 읽지 못했습니다 \(SharePoint: 일시 오류\)/);
});

test("정상이면 경고가 없다. 대상자 행이 하나도 없는 안내 건에서도 던지지 않고 건너뛴다", async () => {
  const sp = fixture();
  assert.equal((await run(sp, ["E1"])).warning, undefined);
  const empty = new FakeSp();
  empty.addNotice(BASE, "발송종료");
  const r = await run(empty, ["E1"]);
  assert.deepEqual(r.reset, []);
  assert.match(r.skipped[0].reason, /행이 없습니다/);
  assert.equal(empty.posts.length, 0);
});
