// 앱 한 번 누름 발송 준비(검증 요청 → 검증완료 확인 → 테스트승인 요청)를 메모리 목록과 가짜 시계로 돌려 본다. 흐름 동작은 sleep 훅에서 흉내 낸다
import test from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { CHECK_TIMEOUT_MS, CLAIM_TIMEOUT_MS, APPROVAL_TIMEOUT_MS, runValidationAndApproval, type RunHooks } from "../src/data/noticeRun.ts";
import { RUN_STEP_TEXT, RUN_TEST_APPROVE, RUN_VALIDATE, runOutcomeText, runStartBlockReason, showRunBlock, type RunStep } from "../src/domain/noticeRun.ts";
import { NOTICE_TITLE, RECIPIENT_TITLE, type NoticeHttp } from "../src/data/noticeWriter.ts";
import type { Row } from "../src/domain/noticePlan.ts";

const CODE = "CONTOSO-2026-1";
type Req = Parameters<NoticeHttp>[0];

class Sp {
  notice: Row & { Id: number };
  recipients: Row[] = [];
  version = 1;
  writes: Row[] = [];
  clock = 0;
  constructor(status = "작성중", runRequest: string | null = null) {
    this.notice = { Id: 7, NoticeCode: CODE, NoticeStatus: status, RunRequest: runRequest, ApprovedBy: "x" };
  }
  /** 흐름이 바꾼 것처럼 바꾼다 */
  flow(fields: Row) { Object.assign(this.notice, fields); this.version++; }
  http: NoticeHttp = async (req: Req) => {
    if (req.method === "GET") {
      if (req.uri.includes(RECIPIENT_TITLE)) return { value: this.recipients };
      return { value: [{ ...this.notice, "odata.etag": `"${this.version}"` }] };
    }
    assert.ok(req.uri.includes(NOTICE_TITLE), "결과안내만 쓴다");
    const ifMatch = req.headers["IF-MATCH"];
    if (ifMatch !== `"${this.version}"`) throw new Error(`SharePoint HTTP 412: ETag ${ifMatch} 불일치`);
    const body = JSON.parse(req.body ?? "{}") as Row;
    this.writes.push(body);
    this.notice = { ...this.notice, ...body };
    this.version++;
    return {};
  };
}

/** 폴링 한 번마다 시계를 pollMs만큼 보내고, 흐름 흉내(onTick)를 돌린다 */
function hooks(sp: Sp, onTick: (n: number) => void, extra: Partial<RunHooks> = {}): RunHooks & { steps: RunStep[] } {
  const steps: RunStep[] = [];
  let n = 0;
  return { steps, onStep: (s) => steps.push(s), pollMs: 10_000, now: () => sp.clock, sleep: async (ms) => { sp.clock += ms; onTick(++n); }, ...extra };
}
const run = (sp: Sp, h: RunHooks) => runValidationAndApproval(sp.http, CODE, h);
const flowWithValidation = (sp: Sp, checkTicks: number) => {
  let claimedAt = -1;
  return (n: number) => {
    const rr = sp.notice.RunRequest;
    if (rr === RUN_VALIDATE) { sp.flow({ RunRequest: null }); claimedAt = n; }
    else if (claimedAt >= 0 && sp.notice.NoticeStatus === "작성중" && n - claimedAt >= checkTicks) sp.flow({ NoticeStatus: "검증완료" });
    else if (rr === RUN_TEST_APPROVE) sp.flow({ RunRequest: null, NoticeStatus: "승인요청" });
  };
};

test("작성중 → 검증 요청 → 검증완료 → 테스트승인 요청 → 승인요청: 두 값만 쓰고 승인 열은 건드리지 않는다", async () => {
  const sp = new Sp();
  const h = hooks(sp, flowWithValidation(sp, 3));
  assert.deepEqual(await run(sp, h), { kind: "approval-pending" });
  assert.deepEqual(sp.writes, [{ RunRequest: RUN_VALIDATE }, { RunRequest: RUN_TEST_APPROVE }]);
  assert.deepEqual(h.steps, ["requesting-check", "waiting-claim", "checking", "requesting-approval", "waiting-approval"]);
  assert.equal(sp.notice.ApprovedBy, "x", "승인한 사람 열은 앱이 쓰지 않는다");
  assert.equal(sp.notice.NoticeStatus, "승인요청");
});

test("이미 검증완료(목록 쓰기가 바뀐 것 없음)이면 검증 요청은 건너뛰고 테스트승인 요청만 쓴다", async () => {
  const sp = new Sp("검증완료");
  const h = hooks(sp, flowWithValidation(sp, 1));
  assert.deepEqual(await run(sp, h), { kind: "approval-pending" });
  assert.deepEqual(sp.writes, [{ RunRequest: RUN_TEST_APPROVE }]);
});

test("실행 요청이 이미 걸려 있으면 아무것도 쓰지 않는다 (검증 요청 겹침 방지)", async () => {
  for (const status of ["작성중", "검증완료"]) {
    const sp = new Sp(status, RUN_VALIDATE);
    const o = await run(sp, hooks(sp, () => {}));
    assert.equal(o.kind, "blocked");
    assert.match((o as { reason: string }).reason, /이미 걸려/);
    assert.equal(sp.writes.length, 0);
  }
});

test("상태가 맞지 않으면(승인요청 · 예약됨 · 발송중 · 발송종료 · 중단 · 앱쓰기중) 쓰지 않는다", async () => {
  for (const status of ["승인요청", "예약됨", "발송중", "발송종료", "중단", "앱쓰기중"]) {
    const sp = new Sp(status);
    const o = await run(sp, hooks(sp, () => {}));
    assert.equal(o.kind, "blocked", status);
    assert.equal(sp.writes.length, 0, status);
  }
});

test("결과안내 행이 없으면 쓰지 않고 막는다", async () => {
  const sp = new Sp();
  sp.http = async () => ({ value: [] });
  const o = await run(sp, hooks(sp, () => {}));
  assert.equal(o.kind, "blocked");
});

test("읽은 뒤 흐름이 바꿔 ETag가 달라졌으면 쓰지 않고 오류를 낸다", async () => {
  const sp = new Sp();
  const inner = sp.http;
  let first = true;
  sp.http = async (req) => {
    const r = await inner(req);
    if (first && req.method === "GET") { first = false; sp.version++; }
    return r;
  };
  await assert.rejects(run(sp, hooks(sp, () => {})), /읽은 뒤 바뀌어/);
  assert.equal(sp.writes.length, 0);
});

test("기다리는 동안 결과안내를 쓰지 않는다 (읽기만) — 쓰기는 두 번뿐", async () => {
  const sp = new Sp();
  const methods: string[] = [];
  const inner = sp.http;
  sp.http = async (req) => { methods.push(req.method); return inner(req); };
  await run(sp, hooks(sp, flowWithValidation(sp, 20)));
  assert.equal(methods.filter((m) => m !== "GET").length, 2);
});

test("중지하면 다음 확인에서 멈추고 더 쓰지 않는다", async () => {
  const sp = new Sp();
  let stop = false;
  const h = hooks(sp, () => { stop = true; }, { isStopped: () => stop });
  const o = await run(sp, h);
  assert.deepEqual(o, { kind: "stopped", step: "waiting-claim" });
  assert.deepEqual(sp.writes, [{ RunRequest: RUN_VALIDATE }]);
});

test("검증 요청을 5분 넘게 흐름이 가져가지 않으면 멈춘다", async () => {
  const sp = new Sp();
  const o = await run(sp, hooks(sp, () => {}));
  assert.deepEqual(o, { kind: "not-claimed", step: "waiting-claim" });
  assert.ok(sp.clock >= CLAIM_TIMEOUT_MS && sp.clock < CLAIM_TIMEOUT_MS + 20_000);
  assert.equal(sp.writes.length, 1);
});

test("검증이 제한 시간 안에 안 끝나면 문제 있는 대상자 수와 함께 멈춘다 (제외 · OK는 세지 않음)", async () => {
  const sp = new Sp();
  sp.recipients = [
    { SendStatus: "대기", CheckResult: "OK" },
    { SendStatus: "대기", CheckResult: "주소 없음" },
    { SendStatus: "제외", CheckResult: "주소 없음" },
    { SendStatus: "대기", CheckResult: "" },
  ];
  const o = await run(sp, hooks(sp, (n) => { if (sp.notice.RunRequest === RUN_VALIDATE) sp.flow({ RunRequest: null }); void n; }));
  assert.deepEqual(o, { kind: "check-timeout", problems: 1 });
  assert.ok(sp.clock >= CHECK_TIMEOUT_MS);
  assert.equal(sp.writes.length, 1, "검증완료가 아니므로 테스트승인 요청은 쓰지 않는다");
});

test("검증 중 상태가 작성중·검증완료가 아닌 것으로 바뀌면 멈춘다", async () => {
  const sp = new Sp();
  const o = await run(sp, hooks(sp, () => { sp.flow({ RunRequest: null, NoticeStatus: "중단" }); }));
  assert.equal(o.kind, "blocked");
  assert.equal(sp.writes.length, 1);
});

test("테스트승인 요청 뒤 승인요청이 안 만들어지면 제한 시간에 멈춘다", async () => {
  const sp = new Sp("검증완료");
  const o = await run(sp, hooks(sp, () => { if (sp.notice.RunRequest) sp.flow({ RunRequest: null }); }));
  assert.deepEqual(o, { kind: "approval-timeout" });
  assert.ok(sp.clock >= APPROVAL_TIMEOUT_MS);
});

test("테스트승인 요청을 흐름이 가져가지 않으면 5분에 멈춘다", async () => {
  const sp = new Sp("검증완료");
  const o = await run(sp, hooks(sp, () => {}));
  assert.deepEqual(o, { kind: "not-claimed", step: "waiting-approval" });
});

test("테스트승인 중 흐름이 검증완료가 아닌 상태로 바꾸면(예: 미검증 종료로 되돌림) 멈춘다", async () => {
  const sp = new Sp("검증완료");
  const o = await run(sp, hooks(sp, () => { sp.flow({ RunRequest: null, NoticeStatus: "작성중" }); }));
  assert.equal(o.kind, "blocked");
});

test("runStartBlockReason: 행이 없으면 시작 가능, 작성중·검증완료·빈 상태만 가능", () => {
  assert.equal(runStartBlockReason({ found: false, status: "", runRequest: "" }), null);
  for (const s of ["", "작성중", "검증완료"]) assert.equal(runStartBlockReason({ found: true, status: s, runRequest: "" }), null, s);
  for (const s of ["승인요청", "예약됨", "발송중", "발송종료", "중단", "앱쓰기중"]) assert.ok(runStartBlockReason({ found: true, status: s, runRequest: "" }), s);
  assert.match(runStartBlockReason({ found: true, status: "작성중", runRequest: RUN_VALIDATE }) ?? "", /이미 걸려/);
});

test("showRunBlock: 이 화면이 쓰는 중이거나 이미 진행 중이면 앱이 방금 쓴 실행 요청을 차단 이유로 보이지 않는다", () => {
  const reason = runStartBlockReason({ found: true, status: "작성중", runRequest: RUN_VALIDATE });
  assert.ok(reason);
  assert.equal(showRunBlock(reason, false, false), true);
  assert.equal(showRunBlock(reason, true, false), false);
  assert.equal(showRunBlock(reason, true, true), false);
  assert.equal(showRunBlock(reason, false, true), false);
  assert.equal(showRunBlock(null, false, false), false);
});

test("발송 패널: 차단 이유는 showRunBlock으로만 보인다 (진행 중 문구와 겹치지 않게)", () => {
  const src = readFileSync(new URL("../src/components/NoticeListPanel.tsx", import.meta.url), "utf8");
  assert.match(src, /showRunBlock\(runBlock, state\.busy, running\) && <p className="nm-warn">한 번에 진행할 수 없습니다/);
  assert.equal(/\{canWrite && runBlock &&/.test(src), false);
});

test("runOutcomeText: 결과마다 한 줄이 있고 승인은 사람이 한다고 알린다", () => {
  assert.match(runOutcomeText({ kind: "approval-pending" }), /승인자가 승인/);
  for (const step of Object.keys(RUN_STEP_TEXT) as RunStep[]) assert.ok(RUN_STEP_TEXT[step]);
  assert.match(runOutcomeText({ kind: "stopped", step: "checking" }), /중지/);
  assert.match(runOutcomeText({ kind: "check-timeout", problems: 2 }), /2명/);
  assert.match(runOutcomeText({ kind: "check-timeout", problems: 0 }), /겹쳐 누르지/);
  assert.match(runOutcomeText({ kind: "approval-timeout" }), /승인 요청/);
});
