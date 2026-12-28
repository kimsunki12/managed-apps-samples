import { appSource } from "./appSource.mjs";
// 회차 삭제 (J33) 시험: 메모리 가짜 SharePoint로 읽기 · 지우기 · 막기 · 다른 회차 보존 · 중간 실패 후 재시도를 본다
import { test } from "node:test";
import assert from "node:assert/strict";
import { NOTICE_TITLE, RECIPIENT_TITLE, type NoticeHttp } from "../src/data/noticeWriter.ts";
import { deleteRound, surveyRound, type RoundDeleteEnv } from "../src/data/roundDelete.ts";
import {
  assertDeletableFolder, batchConfirmMatches, blockReasons, checkBlocks, confirmPrompt, countTotal, deletableKeys, deletedSummary, deleteRounds, roundDeleteGroups, surveyRounds, overlappingKeys, ownedNoticeCodes, ownerRoundFolderOfPath, resultRoundFolder, statusWarnings, summarizeSent, typedKeyMatches, type DeleteFacts,
} from "../src/domain/roundDelete.ts";
import { isBatchKey } from "../src/domain/intakeKeys.ts";
import { resultBatchFolder } from "../src/domain/resultSheetFolder.ts";
import { ownerFolder } from "../src/data/pdfSharing.ts";
import { isRoundNoticeCode } from "../src/domain/noticeScope.ts";
import { EXPLANATION_TITLE } from "../src/data/explanationLinkStore.ts";

type Row = Record<string, unknown>;
const ROOT = "/sites/Contoso_Demo/CONS/CONTOSO";
const TEST_BOX = ["test.a@example.test", "test.b@example.test"];

class FakeSharePoint {
  lists = new Map<string, Row[]>();
  folders = new Set<string>();
  log: { method: string; uri: string }[] = [];
  failWhen: ((method: string, uri: string) => boolean) | null = null;
  private nextId = 1;
  add(title: string, row: Row) { const list = this.lists.get(title) ?? []; list.push({ Id: this.nextId++, ...row }); this.lists.set(title, list); }
  rows(title: string) { return [...(this.lists.get(title) ?? [])]; }
  hasFolder(path: string) { return [...this.folders].some((f) => f === path || f.startsWith(`${path}/`)); }
  writes() { return this.log.filter((r) => r.method !== "GET"); }
  snapshot() { return JSON.stringify([[...this.lists].map(([t, r]) => [t, r]), [...this.folders].sort()]); }

  http: NoticeHttp = async (p) => {
    this.log.push({ method: p.method, uri: p.uri });
    if (this.failWhen?.(p.method, p.uri)) throw new Error("SharePoint HTTP 403: 접근 거부");
    const item = /^_api\/web\/lists\/getbytitle\('(.+?)'\)\/items(?:\((\d+)\)\/recycle\(\)|\?(.*))$/.exec(p.uri);
    if (item) {
      const [, title, id, query] = item;
      const rows = this.lists.get(title) ?? [];
      if (id) {
        const at = rows.findIndex((r) => r.Id === Number(id));
        if (at < 0) throw new Error("SharePoint HTTP 404: 항목이 없습니다");
        rows.splice(at, 1);
        return {};
      }
      const params = new URLSearchParams(query);
      const top = Number(params.get("$top") ?? 100);
      const filter = params.get("$filter") ?? "";
      const last = Number(/ ?Id gt (\d+)$/.exec(filter)?.[1] ?? 0);
      const clause = filter.replace(/ ?(and )?Id gt \d+$/, "").replace(/^\((.*)\)$/, "$1");
      const matches = (row: Row): boolean => {
        const test = (t: string): boolean => {
          const eq = /^(\w+) eq '(.*)'$/.exec(t.trim());
          if (eq) return String(row[eq[1]] ?? "") === eq[2];
          const sw = /^startswith\((\w+),'(.*)'\)$/.exec(t.trim());
          if (sw) return String(row[sw[1]] ?? "").startsWith(sw[2]);
          throw new Error(`가짜 SharePoint가 모르는 조건: ${t}`);
        };
        if (!clause.trim()) return true;
        if (clause.includes(" or ")) return clause.split(" or ").some(test);
        return clause.split(" and ").every(test);
      };
      const found = rows.filter((r) => Number(r.Id) > last && matches(r)).sort((a, b) => Number(a.Id) - Number(b.Id)).slice(0, top);
      return { value: found.map((r) => ({ ...r })) };
    }
    const folder = /^_api\/web\/GetFolderByServerRelativePath\(decodedurl='(.*)'\)(\/recycle\(\)|\?.*)$/.exec(p.uri);
    if (folder) {
      const [, path, tail] = folder;
      if (!this.hasFolder(path)) throw new Error("SharePoint HTTP 404: 폴더가 없습니다");
      if (tail === "/recycle()") {
        for (const f of [...this.folders]) if (f === path || f.startsWith(`${path}/`)) this.folders.delete(f);
        return {};
      }
      const children = new Set([...this.folders].filter((f) => f.startsWith(`${path}/`)).map((f) => f.slice(path.length + 1).split("/")[0]));
      return { Exists: true, ItemCount: children.size };
    }
    throw new Error(`가짜 SharePoint가 모르는 요청: ${p.method} ${p.uri}`);
  };
}

const env = (sp: FakeSharePoint, now = Date.parse("2026-11-03T00:00:00Z")): RoundDeleteEnv => ({ http: sp.http, root: ROOT, testMailboxes: TEST_BOX, now: () => now });
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

interface SeedOptions { runId: string; batchStatus?: string; runStatus?: string; noticeSuffixes?: string[]; noticeStatus?: string; sentTo?: string; people?: string[]; pending?: string; layout?: "old" | "new" }
/** 한 회차의 자료를 모든 목록 · 폴더에 만든다 (사람마다 결과 · 문항 응답 · 결과지 PDF 폴더 하나)
 *  결과지 PDF 경로: old = 결과지/<이메일>/<키>/… (이 변경 전), new = 결과지/<연도-차수>/<분야 폴더>/<성명_사번>/<runId>/… (resultBatchFolder) */
function seedRound(sp: FakeSharePoint, key: string, o: SeedOptions) {
  const people = o.people ?? ["kim@corp.test", "lee@corp.test"];
  sp.add("CONTOSO_Batches", { Title: key, Status: o.batchStatus ?? "Confirmed", PendingRunId: o.pending ?? "", ActiveRunId: o.runId });
  sp.add("CONTOSO_Runs", { Title: o.runId, BatchKey: key, Status: o.runStatus ?? "Completed" });
  people.forEach((email, i) => {
    const employeeId = `E${i}`;
    sp.add("CONTOSO_Candidates", { RunId: o.runId, BatchKey: key, EmployeeId: employeeId, Email: email });
    sp.add("CONTOSO_Results", { RunId: o.runId, BatchKey: key, EmployeeId: employeeId });
    sp.add("CONTOSO_Diagnostics", { RunId: o.runId, BatchKey: key, EmployeeId: employeeId });
    sp.add("CONTOSO_Responses", { RunId: o.runId, EmployeeId: employeeId, QuestionKey: "Q1" });
    sp.add("CONTOSO_SkillResults", { RunId: o.runId, EmployeeId: employeeId, Skill: "S1" });
    const folder = o.layout === "new"
      ? `${ROOT}/결과지/${resultBatchFolder(key)}/사람${i}_${employeeId}/${o.runId}/pdf-${employeeId}-x`
      : `${ROOT}/결과지/${email}/${key}/${o.runId}/pdf-${employeeId}-x`;
    sp.folders.add(folder);
    sp.add("CONTOSO_ValidationLogs", { RunId: o.runId, BatchKey: key, Code: "REVIEWED_PDF_SAVED", Severity: "Info", Detail: JSON.stringify({ employeeId, serverRelativePath: `${folder}/report.pdf` }) });
  });
  sp.add("CONTOSO_QuestionBank", { RunId: o.runId, BatchKey: key, QuestionKey: "Q1" });
  sp.add("CONTOSO_ValidationLogs", { RunId: o.runId, BatchKey: key, Code: "STEP_DONE", Severity: "Info", Detail: "" });
  sp.folders.add(`${ROOT}/${key}/${o.runId}/_transport`);
  sp.folders.add(`${ROOT}/원천/${key}`);
  for (const suffix of ["", ...(o.noticeSuffixes ?? [])]) {
    const code = suffix ? `CONTOSO-${key}-${suffix}` : `CONTOSO-${key}`;
    sp.add(NOTICE_TITLE, { NoticeCode: code, NoticeStatus: o.noticeStatus ?? "발송종료", RunRequest: "", AppLockId: "", Modified: "2026-11-02T00:00:00Z" });
    people.forEach((_, i) => sp.add(RECIPIENT_TITLE, { NoticeCode: code, EmployeeId: `E${i}`, SendStatus: o.sentTo ? "발송완료" : "대기", RecipientEmail: o.sentTo ?? TEST_BOX[0], ErrorMessage: "" }));
  }
}

/** 지울 회차(2027-1)와, 키 · 코드 · 폴더 이름이 비슷하거나 같은 사람이 있는 다른 회차들 */
function world() {
  const sp = new FakeSharePoint();
  seedRound(sp, "2027-1", { runId: uuid(1), noticeSuffixes: ["SW_WEB"], sentTo: TEST_BOX[0] });
  seedRound(sp, "2027-2", { runId: uuid(2), people: ["kim@corp.test", "park@corp.test"] });
  seedRound(sp, "2028-1", { runId: uuid(3) });
  seedRound(sp, "2028-1-SW_WEB", { runId: uuid(4) });
  // 이름이 비슷한 남의 자료: 안내 코드 「CONTOSO-2027-10」, 같은 사람의 「2027-10」 폴더, 규칙 폴더, 해설지 링크
  sp.add(NOTICE_TITLE, { NoticeCode: "CONTOSO-2027-10", NoticeStatus: "작성중", RunRequest: "", AppLockId: "", Modified: "2026-11-02T00:00:00Z" });
  sp.add(RECIPIENT_TITLE, { NoticeCode: "CONTOSO-2027-10", EmployeeId: "E0", SendStatus: "대기", RecipientEmail: "real@corp.test", ErrorMessage: "" });
  sp.add(NOTICE_TITLE, { NoticeCode: "CONTOSO-2027-1X", NoticeStatus: "작성중", RunRequest: "", AppLockId: "", Modified: "2026-11-02T00:00:00Z" });
  sp.folders.add(`${ROOT}/결과지/kim@corp.test/2027-10/${uuid(9)}/pdf-E0-x`);
  sp.folders.add(`${ROOT}/_rules`);
  sp.add(EXPLANATION_TITLE, { Title: "2027-1|SW(WEB)", Url: "https://example.test/x" });
  return sp;
}
const KEY = "2027-1";

// ───── 순수 판단 ─────

const facts = (over: Partial<DeleteFacts> = {}): DeleteFacts => ({
  key: KEY, batchFound: true, batchStatus: "Confirmed", pendingRunId: "", allKeys: [KEY, "2027-2"], runs: [{ runId: uuid(1), status: "Completed" }],
  notices: [{ code: "CONTOSO-2027-1", status: "발송종료", runRequest: "", appLockId: "", modifiedMs: 0 }], noticesTruncated: false,
  sent: summarizeSent([], TEST_BOX, false), nowMs: Date.parse("2026-11-03T00:00:00Z"), ...over,
});
const notice = (status: string, over: Partial<DeleteFacts["notices"][number]> = {}) => ({ code: "CONTOSO-2027-1", status, runRequest: "", appLockId: "", modifiedMs: 0, ...over });

test("막지 않는 상태에서는 이유가 없다", () => { assert.deepEqual(blockReasons(facts()), []); });

test("진행 상태는 막지 않고 경고만 한다: 처리 중 · 승인 대기 · 발송 중 · 예약됨 · 실행 요청 · 앱 쓰기 중", () => {
  const free = (f: DeleteFacts, word: string) => {
    assert.deepEqual(blockReasons(f), [], word);
    assert.ok(statusWarnings(f).some((w) => w.includes(word) && w.includes("삭제를 허용합니다")), word);
  };
  free(facts({ batchStatus: "Processing" }), "처리 중");
  free(facts({ pendingRunId: uuid(5) }), "대기 중");
  free(facts({ runs: [{ runId: uuid(1), status: "Running" }] }), "진행 중");
  free(facts({ runs: [{ runId: uuid(1), status: "Queued" }] }), "진행 중");
  free(facts({ runs: [{ runId: uuid(1), status: "CancelRequested" }] }), "진행 중");
  free(facts({ notices: [notice("승인요청")] }), "승인 대기");
  free(facts({ notices: [notice("발송중")] }), "발송 중");
  free(facts({ notices: [notice("예약됨")] }), "예약");
  free(facts({ notices: [notice("검증완료", { runRequest: "검증 요청" })] }), "실행 요청");
  free(facts({ notices: [notice("앱쓰기중", { modifiedMs: Date.parse("2026-11-02T23:50:00Z") })] }), "쓰는 중");
  // 30분 넘게 멈춘 앱 쓰기 선점 · 끝난 상태는 경고도 없다
  assert.deepEqual(statusWarnings(facts({ notices: [notice("앱쓰기중", { modifiedMs: Date.parse("2026-11-02T22:00:00Z") })] })), []);
  for (const status of ["Completed", "AwaitingReview", "Failed", "Cancelled"]) assert.deepEqual(statusWarnings(facts({ runs: [{ runId: uuid(1), status }] })), [], status);
  assert.deepEqual(statusWarnings(facts()), []);
});

test("진행 상태가 겹쳐도 실제 발송 · 겹치는 키 막기는 그대로다", () => {
  const busy = { batchStatus: "Processing", pendingRunId: uuid(5), runs: [{ runId: uuid(1), status: "Running" }], notices: [notice("발송중")] };
  const real = summarizeSent([{ status: "발송완료", email: "real@corp.test" }], TEST_BOX, false);
  assert.ok(blockReasons(facts({ ...busy, sent: real })).some((r) => r.includes("실제 발송")));
  assert.ok(blockReasons(facts({ ...busy, sent: summarizeSent([], TEST_BOX, true) })).some((r) => r.includes("끝까지 읽지 못")));
  assert.ok(blockReasons(facts({ ...busy, allKeys: [KEY, "2027-1-SW_WEB"] })).some((r) => r.includes("겹치는")));
  assert.ok(blockReasons(facts({ ...busy, noticesTruncated: true })).some((r) => r.includes("끝까지 읽지 못")));
  assert.equal(blockReasons(facts({ ...busy, batchFound: false })).length, 1);
  assert.equal(blockReasons(facts({ ...busy, key: "2027-6" })).length, 1);
});

test("회차 행이 없거나 키 모양이 틀리면 막는다", () => {
  assert.equal(blockReasons(facts({ batchFound: false })).length, 1);
  assert.equal(blockReasons(facts({ key: "2027-6" })).length, 1);
});

test("발송 이력: 테스트 사서함 주소만이면 허용, 실제 주소 · 빈 주소 · 못 읽음은 막는다", () => {
  const row = (status: string, email: string, errorMessage = "") => ({ status, email, errorMessage });
  const test = summarizeSent([row("발송완료", "TEST.A@example.test "), row("확인필요", TEST_BOX[1]), row("대기", "real@corp.test"), row("제외", "")], TEST_BOX, false);
  assert.deepEqual([test.rows, test.sent, test.test, test.other], [4, 2, 2, 0]);
  assert.deepEqual(blockReasons(facts({ sent: test })), []);

  const real = summarizeSent([row("발송완료", TEST_BOX[0]), row("발송완료", "real@corp.test")], TEST_BOX, false);
  assert.equal(real.other, 1);
  assert.ok(blockReasons(facts({ sent: real })).some((r) => r.includes("실제 발송")));
  assert.equal(summarizeSent([row("발송완료", "")], TEST_BOX, false).other, 1, "주소가 비었으면 구분할 수 없다 → 막는 쪽");
  assert.equal(summarizeSent([row("발송완료", "x@y.test")], [], false).other, 1, "테스트 사서함 목록이 비면 전부 실제로 본다");
  assert.ok(blockReasons(facts({ sent: summarizeSent([], TEST_BOX, true) })).some((r) => r.includes("끝까지 읽지 못")));
});

test("나가지 않은 행은 발송으로 세지 않고, 반송 · 처음 보는 상태는 나간 것으로 센다", () => {
  const sent = (status: string, errorMessage = "") => summarizeSent([{ status, email: "real@corp.test", errorMessage }], TEST_BOX, false).sent;
  assert.equal(sent("대기"), 0);
  assert.equal(sent("제외"), 0);
  assert.equal(sent("오류", "SMTP 연결 실패"), 0, "보내기 전에 실패한 오류");
  assert.equal(sent("오류", "반송: 주소 없음"), 1, "반송은 메일이 나간 뒤의 결과");
  assert.equal(sent("발송중"), 1);
  assert.equal(sent("확인필요"), 1);
  assert.equal(sent("Sent"), 1, "처음 보는 낱말은 나간 것으로");
});

test("회차 키를 직접 입력해야 한다", () => {
  assert.ok(typedKeyMatches("2027-1", "2027-1"));
  assert.ok(typedKeyMatches(" 2027-1 ", "2027-1"));
  assert.ok(!typedKeyMatches("2027-2", "2027-1"));
  assert.ok(!typedKeyMatches("2027-1-SW_WEB", "2027-1"));
  assert.ok(!typedKeyMatches("2027", "2027-1"));
  assert.ok(!typedKeyMatches("", ""));
});

test("키가 겹치는 회차: 옛 키와 분야 키는 겹치고, 글자만 비슷한 키는 겹치지 않는다", () => {
  assert.deepEqual(overlappingKeys("2027-1", ["2027-1", "2027-2", "2028-1", "2027-1-SW_WEB"]), ["2027-1-SW_WEB"]);
  assert.deepEqual(overlappingKeys("2027-1-SW_WEB", ["2027-1", "2027-1-SW_WEB"]), ["2027-1"]);
  assert.deepEqual(overlappingKeys("2027-1", ["2027-1", "2027-2", "2028-1", "2027-1-SW_WEB".replace("-1-", "-2-")]), []);
  assert.deepEqual(overlappingKeys("2027-1-SW", ["2027-1-SW", "2027-1-SW_WEB"]), []);
  assert.ok(blockReasons(facts({ allKeys: [KEY, "2027-1-SW_WEB"] })).some((r) => r.includes("겹치는")));
});

test("안내 코드: 이 회차 것만 고른다 (비슷한 코드는 남의 것)", () => {
  const codes = ["CONTOSO-2027-1", "CONTOSO-2027-1-SW_WEB", "CONTOSO-2027-10", "CONTOSO-2027-10-SW_WEB", "CONTOSO-2027-1X", "CONTOSO-2027-2", "CONTOSO-2028-1", "CONTOSO-2027-1-", "CONTOSO-2027-1-sw"];
  assert.deepEqual(ownedNoticeCodes("2027-1", codes), ["CONTOSO-2027-1", "CONTOSO-2027-1-SW_WEB"]);
  assert.deepEqual(ownedNoticeCodes("2027-1-SW_WEB", codes), ["CONTOSO-2027-1-SW_WEB"]);
  assert.ok(!isRoundNoticeCode("CONTOSO-2027-1-SW_WEB", "CONTOSO-2027-1-SW"));
});

test("지울 수 있는 폴더 모양: 이 회차 것만, 결과지 폴더 · 차수 폴더 · 대상자 폴더 · 규칙 폴더 · 다른 회차는 거부", () => {
  for (const ok of [`${ROOT}/2027-1`, `${ROOT}/원천/2027-1`, `${ROOT}/결과지/2027-1/분야 구분 없음`, `${ROOT}/결과지/kim@corp.test/2027-1`]) assert.doesNotThrow(() => assertDeletableFolder(ok, ROOT, KEY), ok);
  for (const bad of [
    ROOT, `${ROOT}/_rules`, `${ROOT}/결과지`, `${ROOT}/결과지/kim@corp.test`, `${ROOT}/결과지/kim@corp.test/2027-10`, `${ROOT}/결과지/kim@corp.test/2027-1/${uuid(1)}`,
    `${ROOT}/2027-10`, `${ROOT}/2027-2`, `${ROOT}/2027-1-SW_WEB`, `${ROOT}/원천/2027-2`, `${ROOT}/2027-1/${uuid(1)}`, `${ROOT}/결과지/a/b/2027-1`, `${ROOT}/결과지/../2027-1`, `/sites/Other/CONS/CONTOSO/2027-1`,
    // 새 구조: 차수 폴더(얕은 경로) · 다른 분야 · 사람 폴더(깊은 경로) · 다른 차수 · 다른 라이브러리
    `${ROOT}/결과지/2027-1`, `${ROOT}/결과지/2027-10`, `${ROOT}/결과지/2027-1-SW_WEB`, `${ROOT}/결과지/2027-1/SW(WEB)`, `${ROOT}/결과지/2027-1/분야 구분 없음/사람0_E0`,
    `${ROOT}/결과지/2027-2/분야 구분 없음`, `${ROOT}/결과지/2027-2/2027-1`, `${ROOT}/결과지/_rules`, `${ROOT}/결과지/_rules/2027-1`, `/sites/Other/CONS/CONTOSO/결과지/2027-1/분야 구분 없음`,
  ]) assert.throws(() => assertDeletableFolder(bad, ROOT, KEY), /지우지 않습니다/, bad);
  assert.throws(() => assertDeletableFolder(`${ROOT}/2027-6`, ROOT, "2027-6"), /회차 키 형식/);
});

test("새 구조 결과지 폴더는 정확히 결과지/<연도-차수>/<분야 폴더> 깊이만 지운다 (차수 폴더 · 같은 차수의 다른 분야는 거부)", () => {
  const ok = (key: string, rel: string) => assert.doesNotThrow(() => assertDeletableFolder(`${ROOT}/결과지/${rel}`, ROOT, key), `${key} ${rel}`);
  const bad = (key: string, path: string) => assert.throws(() => assertDeletableFolder(path, ROOT, key), /지우지 않습니다/, `${key} ${path}`);
  ok("2026-2-TA", "2026-2/TA");
  ok("2026-2-TA_ON", "2026-2/TA_온라인");
  ok("2026-2-DBA_ORACLE", "2026-2/DBA(Oracle)");
  ok("2026-2", "2026-2/분야 구분 없음");
  assert.equal(resultRoundFolder(ROOT, "2026-2-TA"), `${ROOT}/결과지/2026-2/TA`);
  for (const path of [
    `${ROOT}/결과지`, `${ROOT}/결과지/2026-2`, `${ROOT}/결과지/2026-2/`, `${ROOT}/결과지/2026-2-TA`, `${ROOT}/결과지/2026-2/TA_온라인`, `${ROOT}/결과지/2026-2/DBA(Oracle)`,
    `${ROOT}/결과지/2026-2/TA/홍길동_E0`, `${ROOT}/결과지/2026-1/TA`, `${ROOT}/결과지/2026-2/TA/../DBA(Oracle)`, `${ROOT}/결과지/2026-2/TAX`,
  ]) bad("2026-2-TA", path);
  for (const path of [`${ROOT}/결과지/2026-2`, `${ROOT}/결과지/2026-2/TA`]) bad("2026-2-TA_ON", path);
  for (const path of [`${ROOT}/결과지/2026-2`, `${ROOT}/결과지/2026-2/TA`]) bad("2026-2-DBA_ORACLE", path);
});

test("이메일(대상자) 폴더 이름에는 @가 있어 회차 키와 겹치지 않는다: 대상자 폴더는 어떤 키로도 지울 수 없다", () => {
  for (const email of ["kim@corp.test", "2027-1@corp.test", "a@b", "x@2027-1"]) {
    assert.ok(email.includes("@") && !isBatchKey(email), email);
    assert.equal(ownerFolder(email), `결과지/${email}`, "대상자 폴더 이름은 그대로");
    assert.throws(() => assertDeletableFolder(`${ROOT}/${ownerFolder(email)}`, ROOT, email), /회차 키 형식/, email);
    assert.throws(() => assertDeletableFolder(`${ROOT}/${ownerFolder(email)}`, ROOT, KEY), /지우지 않습니다/, email);
  }
  for (const key of ["2027-1", "2027-2", "2028-1-SW_WEB", "2026-5-PM"]) assert.ok(isBatchKey(key) && !key.includes("@"), key);
  // @가 없는 한 단계 아래 키 폴더는 옛 구조(대상자 폴더/키)로 보지 않는다
  assert.throws(() => assertDeletableFolder(`${ROOT}/결과지/2027-2/2027-1`, ROOT, KEY), /지우지 않습니다/);
  assert.doesNotThrow(() => assertDeletableFolder(`${ROOT}/결과지/2027-1@corp.test/2027-1`, ROOT, KEY));
});

test("PDF 이력 경로에서 지울 이 회차 결과지 폴더만 뽑는다 (옛 구조는 대상자별, 새 구조는 분야 회차 폴더)", () => {
  const p = (key: string) => `${ROOT}/결과지/kim@corp.test/${key}/${uuid(1)}/pdf-E0-x/report.pdf`;
  assert.equal(ownerRoundFolderOfPath(p("2027-1"), ROOT, KEY), `${ROOT}/결과지/kim@corp.test/2027-1`);
  assert.equal(ownerRoundFolderOfPath(p("2027-10"), ROOT, KEY), null);
  assert.equal(ownerRoundFolderOfPath(p("2027-1-SW_WEB"), ROOT, KEY), null);
  assert.equal(ownerRoundFolderOfPath(`${ROOT}/${KEY}/${uuid(1)}/pdf-E0-x/report.pdf`, ROOT, KEY), null, "옛 경로는 회차 폴더 삭제가 지운다");

  const n = (rel: string) => `${ROOT}/결과지/${rel}/홍길동_E0/${uuid(1)}/pdf-E0-x/report.pdf`;
  assert.equal(ownerRoundFolderOfPath(n("2026-2/TA"), ROOT, "2026-2-TA"), `${ROOT}/결과지/2026-2/TA`);
  assert.equal(ownerRoundFolderOfPath(n("2026-2/TA"), ROOT, "2026-2-TA"), resultRoundFolder(ROOT, "2026-2-TA"));
  assert.equal(ownerRoundFolderOfPath(n("2026-2/TA_온라인"), ROOT, "2026-2-TA_ON"), `${ROOT}/결과지/2026-2/TA_온라인`);
  assert.equal(ownerRoundFolderOfPath(n("2026-2/DBA(Oracle)"), ROOT, "2026-2-DBA_ORACLE"), `${ROOT}/결과지/2026-2/DBA(Oracle)`);
  assert.equal(ownerRoundFolderOfPath(n("2027-1/분야 구분 없음"), ROOT, KEY), `${ROOT}/결과지/2027-1/분야 구분 없음`);
  for (const other of ["2026-2/TA_온라인", "2026-2/DBA(Oracle)", "2026-1/TA", "2026-2-TA"]) assert.equal(ownerRoundFolderOfPath(n(other), ROOT, "2026-2-TA"), null, other);
  assert.equal(ownerRoundFolderOfPath(n("2026-2/TA"), ROOT, "2026-2-TA_ON"), null, "TA_ON 회차는 TA 폴더를 뽑지 않음");
  assert.equal(ownerRoundFolderOfPath(`${ROOT}/결과지/2026-2/report.pdf`, ROOT, "2026-2-TA"), null, "차수 폴더 바로 아래는 이 분야 것이 아님");
  assert.equal(ownerRoundFolderOfPath(`${ROOT}/결과지/2026-2/TA`, ROOT, "2026-2-TA"), null, "폴더 자체(파일 경로 아님)");
  assert.equal(ownerRoundFolderOfPath(`/sites/Other/CONS/CONTOSO/결과지/2026-2/TA/x/report.pdf`, ROOT, "2026-2-TA"), null, "다른 라이브러리");
});

test("지운 결과 한 줄: 전체 항목 수와 결과지 PDF 폴더 수를 따로 보인다", () => {
  assert.equal(deletedSummary({ CONTOSO_Results: 3, "결과지 PDF 폴더": 3 }), "6개 항목 · 결과지 PDF 폴더 3개");
  assert.equal(deletedSummary({ CONTOSO_Results: 3 }), "3개 항목");
  assert.equal(deletedSummary({}), "0개 항목");
});

// ───── 읽기: 확인 화면 ─────

test("확인 화면 읽기: 항목별 건수를 세고 아무것도 쓰지 않는다", async () => {
  const sp = world();
  const before = sp.snapshot();
  const survey = await surveyRound(env(sp), KEY);
  assert.equal(sp.writes().length, 0, "읽기만");
  assert.equal(sp.snapshot(), before);
  assert.deepEqual(survey.blocks, []);
  const n = (label: string) => survey.counts.find((c) => c.label.startsWith(label))?.count;
  assert.equal(n("회차 행"), 1);
  assert.equal(n("처리 요청"), 1);
  assert.equal(n("응시자"), 2);
  assert.equal(n("결과 행"), 2);
  assert.equal(n("진단"), 2);
  assert.equal(n("검증"), 3, "이력 2 + 단계 기록 1");
  assert.equal(n("문항 행"), 1);
  assert.equal(n("문항 응답"), 2);
  assert.equal(n("영역별"), 2);
  assert.equal(n("발송용 결과안내"), 2, "전체 + SW(WEB) 분야 안내");
  assert.equal(n("발송용 대상자"), 4);
  assert.equal(n("결과지 PDF 폴더"), 2, "옛 구조만 있는 회차: 대상자별 폴더 2개 + 새 분야 폴더 없음");
  assert.equal(survey.plan.resultFolder, `${ROOT}/결과지/2027-1/분야 구분 없음`);
  assert.equal(survey.sent.sent, 4);
  assert.equal(survey.sent.test, 4);
  assert.deepEqual(survey.plan.noticeCodes.sort(), ["CONTOSO-2027-1", "CONTOSO-2027-1-SW_WEB"]);
  assert.deepEqual(survey.plan.runIds, [uuid(1)]);
});

test("확인 화면 읽기: 발송 이력의 실제 주소가 보이면 막는다", async () => {
  const sp = new FakeSharePoint();
  seedRound(sp, KEY, { runId: uuid(1), sentTo: "someone@corp.test" });
  const survey = await surveyRound(env(sp), KEY);
  assert.ok(survey.blocks.some((r) => r.includes("실제 발송")));
});

// ───── 지우기 ─────

test("키를 잘못 입력하면 아무 요청도 보내지 않는다 (읽기 포함)", async () => {
  const sp = world();
  for (const typed of ["", "2027-2", "2027-1-SW_WEB", "2027-10"]) {
    await assert.rejects(deleteRound(env(sp), KEY, typed), /회차 키가 지울 회차와 다릅니다/);
  }
  assert.equal(sp.log.length, 0);
});

test("막는 이유가 있으면 키를 맞게 입력해도 아무것도 지우지 않는다 (실제 발송)", async () => {
  const sp = world();
  sp.lists.get(RECIPIENT_TITLE)![0].RecipientEmail = "real@corp.test";
  const before = sp.snapshot();
  await assert.rejects(deleteRound(env(sp), KEY, KEY), /지울 수 없습니다/);
  assert.equal(sp.writes().length, 0);
  assert.equal(sp.snapshot(), before);
});

test("진행 상태(처리 중 · 대기 번호 · 실행 중 · 승인 대기 · 발송 중 · 예약됨 · 실행 요청 · 앱 쓰기 중)가 남아 있어도 확인 화면은 경고만 하고 지워진다 (J43)", async () => {
  const sp = world();
  const batch = sp.lists.get("CONTOSO_Batches")!.find((r) => r.Title === KEY)!;
  batch.Status = "Processing"; batch.PendingRunId = uuid(5);
  sp.lists.get("CONTOSO_Runs")!.find((r) => r.Title === uuid(1))!.Status = "Running";
  const notices = sp.lists.get(NOTICE_TITLE)!;
  notices[0].NoticeStatus = "승인요청"; notices[0].RunRequest = "검증 요청";
  notices[1].NoticeStatus = "앱쓰기중"; notices[1].Modified = "2026-11-02T23:50:00Z";
  const survey = await surveyRound(env(sp), KEY);
  assert.deepEqual(survey.blocks, []);
  for (const word of ["회차가 처리 중", "대기 중", "진행 중", "승인 대기", "쓰는 중", "실행 요청"]) assert.ok(survey.warnings.some((w) => w.includes(word)), word);
  assert.ok(survey.warnings.every((w) => w.includes("삭제를 허용합니다")));

  const outcome = await deleteRound(env(sp), KEY, KEY);
  assert.equal(outcome.ok, true);
  assert.deepEqual(remainder(sp).ours, []);
  assert.ok(!sp.hasFolder(`${ROOT}/${KEY}`) && !sp.hasFolder(`${ROOT}/원천/${KEY}`));
  assert.equal(sp.rows("CONTOSO_Batches").filter((r) => r.Title === "2027-2").length, 1, "다른 회차는 그대로");
});

test("진행 상태가 있어도 키를 잘못 입력하면 아무 요청도 보내지 않는다", async () => {
  const sp = world();
  sp.lists.get("CONTOSO_Batches")!.find((r) => r.Title === KEY)!.Status = "Processing";
  await assert.rejects(deleteRound(env(sp), KEY, ""), /회차 키가 지울 회차와 다릅니다/);
  assert.equal(sp.log.length, 0);
});

test("키가 겹치는 회차(옛 키 + 분야 키)가 있으면 어느 쪽도 지우지 않는다", async () => {
  const sp = world();
  seedRound(sp, "2027-1-SW_WEB", { runId: uuid(7) });
  const before = sp.snapshot();
  await assert.rejects(deleteRound(env(sp), "2027-1", "2027-1"), /겹치는/);
  await assert.rejects(deleteRound(env(sp), "2027-1-SW_WEB", "2027-1-SW_WEB"), /겹치는/);
  assert.equal(sp.writes().length, 0);
  assert.equal(sp.snapshot(), before);
});

/** 지운 회차(2027-1)의 흔적만 걸러낸 나머지 */
function remainder(sp: FakeSharePoint) {
  const ours = (row: Row) => JSON.stringify(row).includes(uuid(1)) || row.BatchKey === KEY || row.Title === KEY || /^CONTOSO-2027-1(-SW_WEB)?$/.test(String(row.NoticeCode ?? ""));
  return { lists: [...sp.lists].map(([t, rows]) => [t, rows.filter((r) => !ours(r))]), ours: [...sp.lists].flatMap(([, rows]) => rows.filter(ours)) };
}

test("지우면 이 회차만 사라지고 다른 회차 · 비슷한 이름 · 해설지 링크 · 규칙 폴더는 그대로", async () => {
  const sp = world();
  const expectedOthers = JSON.stringify(remainder(sp).lists);
  const foldersBefore = [...sp.folders];
  const outcome = await deleteRound(env(sp), KEY, KEY);
  assert.equal(outcome.ok, true);

  assert.deepEqual(remainder(sp).ours, [], "이 회차 행이 목록에 남지 않음");
  assert.equal(JSON.stringify(remainder(sp).lists), expectedOthers, "다른 행은 한 줄도 바뀌지 않음");
  assert.ok(sp.rows(NOTICE_TITLE).some((r) => r.NoticeCode === "CONTOSO-2027-10"), "코드 CONTOSO-2027-10 유지");
  assert.ok(sp.rows(NOTICE_TITLE).some((r) => r.NoticeCode === "CONTOSO-2027-1X"), "코드 CONTOSO-2027-1X 유지");
  assert.ok(sp.rows(RECIPIENT_TITLE).some((r) => r.NoticeCode === "CONTOSO-2027-10"));
  assert.equal(sp.rows(EXPLANATION_TITLE).length, 1, "해설지 링크 유지");
  assert.ok(!sp.log.some((r) => r.uri.includes(EXPLANATION_TITLE) && r.method !== "GET"));

  assert.ok(!sp.hasFolder(`${ROOT}/${KEY}`) && !sp.hasFolder(`${ROOT}/원천/${KEY}`), "회차 폴더 · 원천 폴더 삭제");
  assert.ok(!sp.hasFolder(`${ROOT}/결과지/kim@corp.test/${KEY}`) && !sp.hasFolder(`${ROOT}/결과지/lee@corp.test/${KEY}`), "대상자별 이 회차 폴더 삭제");
  const removed = foldersBefore.filter((f) => !sp.folders.has(f));
  assert.ok(removed.every((f) => f.includes(`/${KEY}/`) || f.endsWith(`/${KEY}`)), "지운 폴더는 모두 이 회차 폴더 아래");
  for (const keep of [`${ROOT}/_rules`, `${ROOT}/결과지/kim@corp.test/2027-10`, `${ROOT}/결과지/kim@corp.test/2027-2`, `${ROOT}/결과지/park@corp.test/2027-2`, `${ROOT}/2027-2`.replace("/2027-2", "/원천/2027-2"), `${ROOT}/2028-1`, `${ROOT}/2028-1-SW_WEB`]) {
    assert.ok(sp.hasFolder(keep), `유지: ${keep}`);
  }
  assert.ok(sp.hasFolder(`${ROOT}/결과지/kim@corp.test`), "대상자 폴더 자체는 유지");
  // 다른 회차의 목록 행 수
  for (const key of ["2027-2", "2028-1", "2028-1-SW_WEB"]) {
    assert.equal(sp.rows("CONTOSO_Batches").filter((r) => r.Title === key).length, 1, key);
    assert.equal(sp.rows("CONTOSO_Results").filter((r) => r.BatchKey === key).length, 2, key);
  }
});

test("원천/<회차>/<분야> 하위 폴더는 회차 폴더째 지워지고, 다른 회차의 분야 폴더는 그대로", async () => {
  const sp = world();
  for (const nested of [`${ROOT}/원천/2027-1/PM`, `${ROOT}/원천/2027-1/SW(WEB)/_x`, `${ROOT}/원천/2027-2/PM`, `${ROOT}/원천/2028-1/PM`, `${ROOT}/원천/2028-1-SW_WEB/PM`]) sp.folders.add(nested);
  const outcome = await deleteRound(env(sp), KEY, KEY);
  assert.equal(outcome.ok, true);
  assert.ok(!sp.hasFolder(`${ROOT}/원천/2027-1`) && !sp.hasFolder(`${ROOT}/원천/2027-1/PM`) && !sp.hasFolder(`${ROOT}/원천/2027-1/SW(WEB)`), "분야 폴더까지 함께 지움");
  for (const keep of [`${ROOT}/원천/2027-2/PM`, `${ROOT}/원천/2028-1/PM`, `${ROOT}/원천/2028-1-SW_WEB/PM`]) assert.ok(sp.hasFolder(keep), `유지: ${keep}`);
  const recycled = sp.writes().map((r) => r.uri).filter((u) => u.includes("GetFolderByServerRelativePath"));
  assert.ok(!recycled.some((u) => /원천\/2027-1\/[^']/.test(decodeURIComponent(u))), "분야 폴더를 따로 지우는 요청은 없다(회차 폴더 하나만 지움)");
});

test("지우는 순서: 폴더 → 발송용 → 응답 → 응시자 · 결과 → 실행 → 회차 행이 맨 마지막", async () => {
  const sp = world();
  await deleteRound(env(sp), KEY, KEY);
  const posts = sp.writes().map((r) => r.uri);
  const first = (needle: string) => posts.findIndex((u) => u.includes(needle));
  const last = (needle: string) => posts.map((u) => u.includes(needle)).lastIndexOf(true);
  assert.ok(last("GetFolderByServerRelativePath") < first(RECIPIENT_TITLE));
  assert.ok(last(RECIPIENT_TITLE) < first(NOTICE_TITLE));
  assert.ok(last(NOTICE_TITLE) < first("CONTOSO_Responses"));
  assert.ok(last("CONTOSO_SkillResults") < first("CONTOSO_Results"));
  assert.ok(last("CONTOSO_ValidationLogs") < first("CONTOSO_Runs"));
  assert.equal(first("CONTOSO_Batches"), posts.length - 1, "회차 행은 맨 마지막 요청");
  assert.ok(posts.every((u) => u.endsWith("/recycle()")), "모든 삭제는 휴지통 보내기");
});

test("중간에 멈추면 남은 단계를 알리고, 회차 행은 그대로 남아 다시 시도할 수 있다", async () => {
  const sp = world();
  // 결과 행 삭제에서 권한 오류
  sp.failWhen = (method, uri) => method === "POST" && uri.includes("CONTOSO_Results");
  const stopped = await deleteRound(env(sp), KEY, KEY);
  assert.equal(stopped.ok, false);
  if (stopped.ok) return;
  assert.equal(stopped.failedStep, "batch-children");
  assert.deepEqual(stopped.remainingSteps, ["batch-children", "runs", "batch"]);
  assert.match(stopped.message, /403/);
  assert.equal(sp.rows("CONTOSO_Batches").filter((r) => r.Title === KEY).length, 1, "회차 행은 아직 있다 (남은 조각이 보이는 동안 목록에 남음)");
  assert.equal(sp.rows("CONTOSO_Runs").filter((r) => r.BatchKey === KEY).length, 1);
  assert.ok(!sp.hasFolder(`${ROOT}/${KEY}`), "앞 단계(폴더)는 이미 지움");
  assert.equal(sp.rows("CONTOSO_Responses").filter((r) => r.RunId === uuid(1)).length, 0);

  // 이어서 다시: 이미 지운 것은 다시 지우지 않고 남은 것만
  sp.failWhen = null;
  sp.log.length = 0;
  const retried = await deleteRound(env(sp), KEY, KEY);
  assert.equal(retried.ok, true);
  assert.equal(sp.rows("CONTOSO_Batches").filter((r) => r.Title === KEY).length, 0);
  assert.ok(!sp.log.some((r) => r.method !== "GET" && r.uri.includes(RECIPIENT_TITLE)), "발송용 행은 이미 없어 다시 지우지 않는다");
  assert.equal(sp.rows("CONTOSO_Batches").length, 3);
});

test("폴더 삭제 권한이 없으면 목록을 건드리기 전에 멈춘다", async () => {
  const sp = world();
  sp.failWhen = (method, uri) => method === "POST" && uri.includes("GetFolderByServerRelativePath");
  const before = JSON.stringify([...sp.lists]);
  const stopped = await deleteRound(env(sp), KEY, KEY);
  assert.equal(stopped.ok, false);
  if (stopped.ok) return;
  assert.equal(stopped.failedStep, "owner-folders");
  assert.equal(stopped.remainingSteps.length, 8);
  assert.equal(JSON.stringify([...sp.lists]), before, "목록은 그대로");
});

test("이미 없는 항목 · 폴더(404)는 지운 것으로 본다 (한 번 더 눌러도 안전)", async () => {
  const sp = world();
  assert.equal((await deleteRound(env(sp), KEY, KEY)).ok, true);
  await assert.rejects(deleteRound(env(sp), KEY, KEY), /회차 행을 찾지 못/);
  assert.equal(sp.rows("CONTOSO_Batches").length, 3);
});

test("지워지지 않는 행은 무한 반복하지 않고 멈춘다", async () => {
  const sp = world();
  const real = sp.http;
  sp.http = async (p) => { if (p.method === "POST" && p.uri.includes("CONTOSO_Diagnostics")) { sp.log.push({ method: p.method, uri: p.uri }); return {}; } return real(p); };
  const stopped = await deleteRound({ ...env(sp), http: sp.http }, KEY, KEY);
  assert.equal(stopped.ok, false);
  if (!stopped.ok) assert.match(stopped.message, /지워지지 않았습니다/);
});

test("대상자 목록이 상한을 넘게 커서 끝까지 못 읽으면 막는다", async () => {
  const sp = new FakeSharePoint();
  seedRound(sp, KEY, { runId: uuid(1), people: [] });
  for (let i = 0; i < 30 * 1000 + 5; i++) sp.add(RECIPIENT_TITLE, { NoticeCode: `CONTOSO-${KEY}`, EmployeeId: `E${i}`, SendStatus: "대기", RecipientEmail: TEST_BOX[0], ErrorMessage: "" });
  const survey = await surveyRound(env(sp), KEY, { checkFolders: false });
  assert.equal(survey.sent.truncated, true);
  assert.ok(survey.blocks.some((r) => r.includes("끝까지 읽지 못")));
});

test("PDF 이력만 있고 응시자 행에는 없는 대상자 폴더도 찾아 지운다", async () => {
  const sp = new FakeSharePoint();
  seedRound(sp, KEY, { runId: uuid(1), people: ["kim@corp.test"] });
  const stray = `${ROOT}/결과지/stray@corp.test/${KEY}/${uuid(1)}/pdf-E9-x`;
  sp.folders.add(stray);
  sp.add("CONTOSO_ValidationLogs", { RunId: uuid(1), BatchKey: KEY, Code: "REVIEWED_PDF_SAVED", Severity: "Info", Detail: JSON.stringify({ employeeId: "E9", serverRelativePath: `${stray}/report.pdf` }) });
  // 다른 회차를 가리키는 이력 경로는 따라가지 않는다
  sp.folders.add(`${ROOT}/결과지/other@corp.test/2027-2/${uuid(2)}/pdf-E1-x`);
  sp.add("CONTOSO_ValidationLogs", { RunId: uuid(1), BatchKey: KEY, Code: "REVIEWED_PDF_SAVED", Severity: "Info", Detail: JSON.stringify({ employeeId: "E1", serverRelativePath: `${ROOT}/결과지/other@corp.test/2027-2/${uuid(2)}/pdf-E1-x/report.pdf` }) });
  assert.equal((await deleteRound(env(sp), KEY, KEY)).ok, true);
  assert.ok(!sp.hasFolder(`${ROOT}/결과지/stray@corp.test/${KEY}`));
  assert.ok(sp.hasFolder(`${ROOT}/결과지/other@corp.test/2027-2`), "다른 회차 폴더는 그대로");
});

/** 새 구조(결과지/<연도-차수>/<분야 폴더>/<사람>)로 저장된 같은 차수의 세 분야 회차 + 이 변경 전에 옛 구조로 저장된 TA PDF 한 사람 */
const TA = "2026-2-TA", DBA = "2026-2-DBA_ORACLE", TA_ON = "2026-2-TA_ON";
function newWorld() {
  const sp = new FakeSharePoint();
  seedRound(sp, TA, { runId: uuid(1), layout: "new", sentTo: TEST_BOX[0] });
  seedRound(sp, DBA, { runId: uuid(2), layout: "new", people: ["kim@corp.test", "park@corp.test"] });
  seedRound(sp, TA_ON, { runId: uuid(3), layout: "new" });
  seedRound(sp, "2026-1-TA", { runId: uuid(4), layout: "new" });
  sp.folders.add(`${ROOT}/결과지/2026-2`); // 차수 폴더 자체(빈 폴더로 남아도 지우지 않는다)
  const legacy = `${ROOT}/결과지/old@corp.test/${TA}/${uuid(1)}/pdf-E8-x`;
  sp.folders.add(legacy);
  sp.folders.add(`${ROOT}/결과지/old@corp.test/${TA_ON}/${uuid(3)}/pdf-E8-x`);
  sp.add("CONTOSO_ValidationLogs", { RunId: uuid(1), BatchKey: TA, Code: "REVIEWED_PDF_SAVED", Severity: "Info", Detail: JSON.stringify({ employeeId: "E8", serverRelativePath: `${legacy}/report.pdf` }) });
  sp.folders.add(`${ROOT}/_rules`);
  return sp;
}
const folderPosts = (sp: FakeSharePoint) => sp.writes().map((r) => r.uri).filter((u) => u.includes("GetFolderByServerRelativePath")).map((u) => /decodedurl='(.*)'\)/.exec(u)![1]);

test("새 구조: 확인 화면의 결과지 PDF 폴더 건수는 새 분야 폴더와 옛 구조 대상자별 폴더를 합친다", async () => {
  const sp = newWorld();
  const survey = await surveyRound(env(sp), TA);
  assert.equal(sp.writes().length, 0);
  assert.equal(survey.plan.resultFolder, `${ROOT}/결과지/2026-2/TA`);
  assert.ok(!survey.plan.ownerFolders.includes(survey.plan.resultFolder), "분야 회차 폴더는 옛 구조 후보에 섞지 않는다");
  assert.ok(survey.plan.ownerFolders.includes(`${ROOT}/결과지/old@corp.test/${TA}`), "옛 구조 PDF 이력");
  const lines = survey.counts.filter((c) => c.label.includes("결과지"));
  assert.equal(lines.length, 1, "한 줄로 합친다");
  assert.equal(lines[0].count, 2, "새 2026-2/TA 1개 + 옛 old@ 1개");
  assert.match(lines[0].note ?? "", /결과지\/2026-2\/TA 1개\(사람 폴더 2개/);
});

test("시험 1: 2026-2-TA를 지워도 같은 차수의 2026-2/DBA(Oracle) · 2026-2/TA_온라인 · 차수 폴더는 남는다", async () => {
  const sp = newWorld();
  const outcome = await deleteRound(env(sp), TA, TA);
  assert.equal(outcome.ok, true);
  if (!outcome.ok) return;
  assert.equal(outcome.deleted["결과지 PDF 폴더"], 2, "새 분야 폴더 1 + 옛 대상자별 1");
  assert.match(deletedSummary(outcome.deleted), / · 결과지 PDF 폴더 2개$/);

  assert.ok(!sp.hasFolder(`${ROOT}/결과지/2026-2/TA`), "분야 회차 폴더(사람 폴더 포함) 삭제");
  assert.ok(!sp.hasFolder(`${ROOT}/결과지/old@corp.test/${TA}`), "옛 구조 폴더 삭제");
  for (const keep of [
    `${ROOT}/결과지`, `${ROOT}/결과지/2026-2`, `${ROOT}/결과지/2026-2/DBA(Oracle)`, `${ROOT}/결과지/2026-2/TA_온라인`, `${ROOT}/결과지/2026-1/TA`,
    `${ROOT}/결과지/old@corp.test`, `${ROOT}/결과지/old@corp.test/${TA_ON}`, `${ROOT}/_rules`, `${ROOT}/${DBA}`, `${ROOT}/원천/${TA_ON}`,
  ]) assert.ok(sp.hasFolder(keep), `유지: ${keep}`);
  const posts = folderPosts(sp);
  assert.equal(posts[0], `${ROOT}/결과지/2026-2/TA`, "결과지 분야 폴더를 맨 먼저, 한 번에");
  assert.ok(!posts.includes(`${ROOT}/결과지/2026-2`) && !posts.includes(`${ROOT}/결과지`), "차수 폴더 · 결과지 폴더는 지우기 요청조차 보내지 않는다");
  assert.deepEqual(sp.rows("CONTOSO_Batches").map((r) => r.Title).sort(), ["2026-1-TA", DBA, TA_ON].sort());
});

test("시험 2: 2026-2-TA_ON을 지워도 2026-2/TA는 남는다. 같은 차수 분야를 모두 지워 차수 폴더가 비어도 차수 폴더는 지우지 않는다", async () => {
  const sp = newWorld();
  const first = await deleteRound(env(sp), TA_ON, TA_ON);
  assert.equal(first.ok, true);
  assert.ok(!sp.hasFolder(`${ROOT}/결과지/2026-2/TA_온라인`));
  assert.ok(sp.hasFolder(`${ROOT}/결과지/2026-2/TA`) && sp.hasFolder(`${ROOT}/결과지/2026-2/DBA(Oracle)`), "TA · DBA 유지");

  for (const key of [TA, DBA]) assert.equal((await deleteRound(env(sp), key, key)).ok, true, key);
  assert.ok(sp.folders.has(`${ROOT}/결과지/2026-2`), "비어도 차수 폴더는 그대로");
  assert.ok(!folderPosts(sp).includes(`${ROOT}/결과지/2026-2`));
  assert.ok(sp.hasFolder(`${ROOT}/결과지/2026-1/TA`), "다른 차수 유지");
});

test("새 구조 분야 폴더가 없는 옛 회차도 그대로 지워진다 (404는 지운 것으로 보지 않고 넘어감)", async () => {
  const sp = world();
  const outcome = await deleteRound(env(sp), KEY, KEY);
  assert.equal(outcome.ok, true);
  if (!outcome.ok) return;
  assert.equal(outcome.deleted["결과지 PDF 폴더"], 2, "옛 구조 대상자별 2개만");
  assert.ok(folderPosts(sp).includes(`${ROOT}/결과지/2027-1/분야 구분 없음`), "새 폴더도 시도는 한다");
});

test("B′ 부모 · 자식 실행: 같은 회차 키의 자식 실행 행 · 자식 RunId의 응답 행 · 실행 폴더 아래 결과 조각이 함께 지워지고, 다른 회차의 자식은 그대로다", async () => {
  const sp = world();
  const children = 40;
  const childId = (n: number) => uuid(1000 + n);
  const otherId = (n: number) => uuid(2000 + n);
  for (let n = 0; n < children; n++) {
    sp.add("CONTOSO_Runs", { Title: childId(n), BatchKey: KEY, Status: "Completed", ParentRunId: uuid(1), RunMode: "Child" });
    sp.add("CONTOSO_Runs", { Title: otherId(n), BatchKey: "2027-2", Status: "Completed", ParentRunId: uuid(2), RunMode: "Child" });
    sp.add("CONTOSO_Responses", { RunId: childId(n), EmployeeId: `E${n}`, QuestionKey: "Q1" });
    sp.add("CONTOSO_Responses", { RunId: otherId(n), EmployeeId: `E${n}`, QuestionKey: "Q1" });
  }
  // 결과 조각 파일은 부모 실행 폴더 안에 하위 폴더 없이 놓인다(자식 실행 폴더가 따로 생겨도 같은 회차 폴더 아래다)
  sp.folders.add(`${ROOT}/${KEY}/${uuid(1)}`);
  sp.folders.add(`${ROOT}/${KEY}/${childId(0)}/_transport`);
  sp.folders.add(`${ROOT}/2027-2/${otherId(0)}/_transport`);
  const runsOf = (key: string) => sp.rows("CONTOSO_Runs").filter(r => r.BatchKey === key);
  const responsesOf = (ids: string[]) => sp.rows("CONTOSO_Responses").filter(r => ids.includes(String(r.RunId)));
  const childIds = Array.from({ length: children }, (_, n) => childId(n));
  const otherIds = Array.from({ length: children }, (_, n) => otherId(n));

  const survey = await surveyRound(env(sp), KEY);
  assert.deepEqual(survey.blocks, []);
  assert.equal(survey.plan.runIds.length, 1 + children, "자식 실행도 지울 실행 목록에 든다");
  assert.equal(survey.counts.find(line => line.label === "처리 요청(실행) 행")?.count, 1 + children);
  const lookups = sp.log.filter(r => r.method === "GET" && /CONTOSO_(Responses|SkillResults)/.test(r.uri)).length;
  console.log(`B′ 회차 삭제 읽기: 자식 ${children}개 → 확인 화면 읽기 중 실행 ID별 목록 조회 ${lookups}회(실행 ${1 + children}개 × 목록 2개, 하나씩 차례로)`);

  const outcome = await deleteRound(env(sp), KEY, KEY);
  assert.equal(outcome.ok, true);
  if (outcome.ok) assert.equal(outcome.deleted.CONTOSO_Runs, 1 + children);
  assert.equal(runsOf(KEY).length, 0, "부모와 자식 실행 행이 모두 지워진다");
  assert.equal(responsesOf(childIds).length, 0, "자식 RunId의 응답 행도 지워진다");
  assert.equal(runsOf("2027-2").length, 1 + children, "다른 회차의 부모 · 자식 실행 행은 그대로");
  assert.equal(responsesOf(otherIds).length, children, "다른 회차 자식의 응답 행은 그대로");

  assert.ok(!sp.hasFolder(`${ROOT}/${KEY}`), "회차 폴더 아래 부모 · 자식 실행 폴더가 함께 사라진다");
  assert.ok(sp.hasFolder(`${ROOT}/2027-2/${otherId(0)}`), "다른 회차의 실행 폴더는 그대로");
  const recycled = sp.writes().map(r => /GetFolderByServerRelativePath\(decodedurl='(.*)'\)\/recycle\(\)/.exec(r.uri)?.[1]).filter((path): path is string => Boolean(path));
  assert.equal(recycled.filter(path => path === `${ROOT}/${KEY}`).length, 1, "회차 폴더는 한 번에 지운다");
  assert.ok(!recycled.some(path => path.startsWith(`${ROOT}/${KEY}/`)), "실행 폴더를 하나씩 지우는 요청은 없다");
});

// ───── 여러 회차 한 번에 지우기 (J87) ─────

const liveSurvey = (sp: FakeSharePoint) => (key: string, onProgress: (m: string) => void) => surveyRound(env(sp), key, { onProgress });
const liveRemove = (sp: FakeSharePoint) => (key: string, typed: string, onProgress: (m: string) => void) => deleteRound(env(sp), key, typed, { onProgress });

test("삭제 체크 목록: 실제 회차만 연도-차수로 묶고 샘플 · 시연 회차는 뺀다", () => {
  const b = (id: string, year = 2026, round = 2) => ({ id, year, round });
  const groups = roundDeleteGroups([b(TA), b("preview-2026-1", 2026, 1), b(DBA), b("2026-1-TA", 2026, 1), b("preview-2026-2"), b(TA_ON), b(TA)]);
  assert.deepEqual(groups.map((g) => [g.roundKey, g.label, g.keys]), [["2026-2", "2026년 2차", [DBA, TA, TA_ON]], ["2026-1", "2026년 1차", ["2026-1-TA"]]]);
  assert.deepEqual(roundDeleteGroups([b("preview-2026-1", 2026, 1)]), []);
});

test("확인 문구: 한 개면 회차 키, 두 개 이상이면 「N개 회차 삭제」를 정확히 (N = 실제로 지울 회차 수)", () => {
  assert.equal(confirmPrompt([TA]), TA);
  assert.equal(confirmPrompt([TA, DBA]), "2개 회차 삭제");
  assert.ok(batchConfirmMatches(TA, [TA]) && batchConfirmMatches(` ${TA} `, [TA]));
  assert.ok(!batchConfirmMatches("1개 회차 삭제", [TA]), "한 개는 키를 입력");
  assert.ok(batchConfirmMatches("2개 회차 삭제", [TA, DBA]) && batchConfirmMatches(" 2개 회차 삭제 ", [TA, DBA]));
  for (const wrong of ["3개 회차 삭제", "2개회차삭제", "2개 회차삭제", "2 개 회차 삭제", "２개 회차 삭제", TA, `${TA}, ${DBA}`, "회차 삭제", ""]) assert.ok(!batchConfirmMatches(wrong, [TA, DBA]), wrong);
  assert.ok(!batchConfirmMatches("0개 회차 삭제", []) && !batchConfirmMatches("", []));
});

test("일괄: 2026-2 TA · DBA를 한 번에 확인하고 지운다 (n/N 진행, 회차마다 순서대로, 같은 차수의 TA_온라인 · 차수 폴더는 그대로)", async () => {
  const sp = newWorld();
  const steps: string[] = [];
  const checks = await surveyRounds([TA, DBA], liveSurvey(sp), (n, total, key) => steps.push(`${n}/${total} ${key}`));
  assert.equal(sp.writes().length, 0, "확인은 읽기만");
  assert.deepEqual([...new Set(steps)], [`1/2 ${TA}`, `2/2 ${DBA}`]);
  assert.deepEqual(deletableKeys(checks), [TA, DBA]);
  assert.ok(checks.every((c) => c.survey && countTotal(c.survey.counts) > 0));

  const seen: string[] = [];
  const result = await deleteRounds(deletableKeys(checks), liveRemove(sp), { onDeleted: (key) => seen.push(key) });
  assert.deepEqual(result.deleted.map((d) => d.key), [TA, DBA]);
  assert.equal(result.failed, null);
  assert.deepEqual(result.remaining, []);
  assert.deepEqual(seen, [TA, DBA], "지운 회차마다 바로 알린다(목록에서 뺀다)");
  assert.ok(!sp.hasFolder(`${ROOT}/결과지/2026-2/TA`) && !sp.hasFolder(`${ROOT}/결과지/2026-2/DBA(Oracle)`));
  assert.ok(sp.hasFolder(`${ROOT}/결과지/2026-2/TA_온라인`) && sp.folders.has(`${ROOT}/결과지/2026-2`));
  assert.deepEqual(sp.rows("CONTOSO_Batches").map((r) => r.Title).sort(), ["2026-1-TA", TA_ON].sort());
});

test("일괄: 막힌 회차(실제 발송 · 확인 실패)가 섞이면 그 회차는 자동으로 빠지고 나머지만 지운다", async () => {
  const sp = newWorld();
  for (const r of sp.lists.get(RECIPIENT_TITLE) ?? []) if (r.NoticeCode === `CONTOSO-${TA_ON}`) Object.assign(r, { SendStatus: "발송완료", RecipientEmail: "real@corp.test" });
  const survey = liveSurvey(sp);
  const checks = await surveyRounds([TA, TA_ON, "2026-1-TA"], (key, p) => key === "2026-1-TA" ? Promise.reject(new Error("SharePoint HTTP 500")) : survey(key, p));
  assert.ok(checkBlocks(checks[1]).some((r) => /실제/.test(r)), "실제 발송이 있는 회차는 막힘");
  assert.deepEqual(checkBlocks(checks[2]), ["확인하지 못했습니다: SharePoint HTTP 500"]);
  const keys = deletableKeys(checks);
  assert.deepEqual(keys, [TA], "막힌 회차는 삭제 대상에서 빠진다");
  assert.equal(confirmPrompt(keys), TA, "실제로 지울 회차가 하나면 그 키를 입력");
  const result = await deleteRounds(keys, liveRemove(sp));
  assert.deepEqual(result.deleted.map((d) => d.key), [TA]);
  assert.ok(sp.hasFolder(`${ROOT}/결과지/2026-2/TA_온라인`) && sp.rows("CONTOSO_Batches").some((r) => r.Title === TA_ON), "막힌 회차는 그대로");
  assert.ok(sp.rows("CONTOSO_Batches").some((r) => r.Title === "2026-1-TA"));
});

test("일괄: 중간 회차에서 실패하면 거기서 멈추고 지운 회차 · 실패한 회차와 이유 · 남은 회차를 돌려준다", async () => {
  const sp = newWorld();
  sp.failWhen = (method, uri) => method === "POST" && uri.includes("결과지/2026-2/DBA(Oracle)");
  const seen: string[] = [];
  const result = await deleteRounds([TA, DBA, TA_ON], liveRemove(sp), { onDeleted: (key) => seen.push(key) });
  assert.deepEqual(result.deleted.map((d) => d.key), [TA]);
  assert.equal(result.failed?.key, DBA);
  assert.match(result.failed?.message ?? "", /결과지 PDF 폴더.*단계에서 멈췄습니다: SharePoint HTTP 403/);
  assert.deepEqual(result.remaining, [TA_ON], "실패 뒤 회차는 손대지 않는다");
  assert.deepEqual(seen, [TA]);
  assert.ok(sp.rows("CONTOSO_Batches").some((r) => r.Title === DBA) && sp.rows("CONTOSO_Batches").some((r) => r.Title === TA_ON));
  assert.ok(sp.hasFolder(`${ROOT}/결과지/2026-2/TA_온라인`) && sp.hasFolder(`${ROOT}/원천/${TA_ON}`));
  assert.ok(!sp.writes().some((w) => w.uri.includes(TA_ON) || w.uri.includes("TA_온라인")), "남은 회차에는 요청을 하나도 보내지 않는다");

  const thrown = await deleteRounds([TA_ON, "2026-1-TA"], async () => { throw new Error("지울 수 없습니다: 막는 이유"); });
  assert.deepEqual([thrown.deleted, thrown.failed, thrown.remaining], [[], { key: TA_ON, message: "지울 수 없습니다: 막는 이유" }, ["2026-1-TA"]]);
});

test("일괄 화면: 확인 문구가 맞아야 영구 삭제가 켜지고, 체크를 바꾸면 조사 결과를 버린다", () => {
  const panel = source("src/components/RoundDeletePanel.tsx");
  assert.match(panel, /batchConfirmMatches\(typed, toDelete\)/);
  assert.match(panel, /function pick[\s\S]*?setChecks\(null\)/, "체크를 바꾸면 조사 결과를 버린다");
  assert.match(panel, /deleteRounds\(keys, remove/, "회차 하나 삭제 함수를 순서대로 부른다");
  assert.match(panel, /onWorking\?\.\(true\)[\s\S]*finally \{[^}]*onWorking\?\.\(false\)/);
  assert.match(panel, /「삭제 전 확인」을 다시 눌러/);
  assert.match(panel, /차수 전체 선택/);
});

// ───── 소스 점검 ─────

import { readFileSync } from "node:fs";
const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("화면은 데이터 계층을 직접 부르지 않고(props로 받음), 삭제 코드는 해설지 목록 이름을 쓰지 않는다", () => {
  const panel = source("src/components/RoundDeletePanel.tsx");
  assert.ok(!/from "\.\.\/data\/(sharepoint|noticeLists|roundDeleteLive)"/.test(panel));
  for (const file of ["src/data/roundDelete.ts", "src/data/roundDeleteLive.ts", "src/domain/roundDelete.ts"]) {
    const code = source(file).split("\n").filter((line) => !/^\s*(\/\/|\/?\*)/.test(line)).join("\n");
    assert.ok(!/Explanation|해설지 링크|_rules/.test(code), file);
  }
});

test("회차 삭제 화면은 주소 문(?delete=1)이 아니라 관리 탭의 관리 기능(코드 활성화) 안에서만 보인다", () => {
  const app = appSource();
  assert.ok(!/DELETE_ENABLED/.test(app) && !/get\("delete"\)/.test(app), "주소 문 제거");
  assert.equal((app.match(/<AdminToolsSection>/g) ?? []).length, 1, "잠금은 관리 탭 화면(AdminScreen) 안에서 한 번만 건다");
  assert.match(source("src/screens/AdminScreen.tsx"), /<AdminToolsSection>[\s\S]*<AdminPane id="round-delete"[^>]*>[\s\S]*<RoundDeletePanel[\s\S]*<\/AdminToolsSection>/, "위험 작업 묶음 안, 잠금 안");
  assert.match(app, /batchKey=\{preview \? null : activeBatch\?\.id \?\? null\}/, "샘플 선택 시 삭제 불가");
  assert.equal((app.match(/<RoundDeletePanel/g) ?? []).length, 1, "삭제 화면 입구는 하나");
  assert.match(app, /get\("intake"\) === "1"/, "?intake=1 문은 그대로");
});
