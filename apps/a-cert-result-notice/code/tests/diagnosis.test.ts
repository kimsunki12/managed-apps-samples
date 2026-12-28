import assert from "node:assert/strict";
import test from "node:test";
import type { AgentTransport } from "../src/data/chatAgent.ts";
import {
  createAgentCaller, createDiagnosisGate, DIAG_CALL_SIZE, DIAG_CONCURRENCY, DIAG_TIMEOUT_MS, DiagnosisError, DiagnosisExhaustedError,
  obtainDiagnostics, THROTTLE_WAITS_MS, type AgentCaller, type DiagnosisContext, type DiagnosisEvent,
} from "../src/pipeline/diagnosis.ts";
import type { DiagnosisCheck } from "../src/pipeline/ports.ts";
import { fakeDiagSource, goodAnswer } from "./support/pipelineFakes.ts";

const clock = () => {
  let t = 0;
  return { now: () => t, sleep: async (ms: number) => { t += ms; } };
};

// ───────────── 에이전트 호출(J53) ─────────────

test("상수: 규약 제안값(5명·동시 3·180초, 429 대기 10/20/40초)", () => {
  assert.equal(DIAG_CALL_SIZE, 5);
  assert.equal(DIAG_CONCURRENCY, 3);
  assert.equal(DIAG_TIMEOUT_MS, 180_000);
  assert.deepEqual([...THROTTLE_WAITS_MS], [10_000, 20_000, 40_000]);
});

test("에이전트 호출: 시작 → 상태 폴링 → Completed의 result만 답으로 쓴다", async () => {
  const c = clock();
  const seen: { agentId: string; prompt: string }[] = [];
  const statuses = ["InProgress", "InProgress", "Completed"];
  const transport: AgentTransport = {
    async start(input) { seen.push({ agentId: input.agentId, prompt: input.prompt }); return { conversationId: "c1" }; },
    async status() { const status = statuses.shift()!; return { status, result: status === "Completed" ? "답" : "보낸 질문" }; },
  };
  const caller = createAgentCaller({ transport, agentId: "diag-agent", ...c, pollMs: 3000 });
  assert.equal(await caller("질문"), "답");
  assert.deepEqual(seen, [{ agentId: "diag-agent", prompt: "질문" }]);
});

test("에이전트 호출: 기본 제한 시간은 DIAG_TIMEOUT_MS(180초)", async () => {
  const c = clock();
  const slow: AgentTransport = { async start() { return { conversationId: "c" }; }, async status() { return { status: "InProgress" }; } };
  await assert.rejects(createAgentCaller({ transport: slow, agentId: "a", ...c, pollMs: 3000 })("q"), (error: DiagnosisError) => error.kind === "timeout");
  assert.ok(c.now() >= DIAG_TIMEOUT_MS && c.now() < DIAG_TIMEOUT_MS + 3000 + 1);
});

test("에이전트 호출: 시간 초과·실패 상태·빈 답·시작 실패를 구분해 던진다", async () => {
  const c = clock();
  const slow: AgentTransport = { async start() { return { conversationId: "c" }; }, async status() { return { status: "InProgress" }; } };
  await assert.rejects(createAgentCaller({ transport: slow, agentId: "a", ...c, pollMs: 3000, timeoutMs: 9000 })("q"), (error: DiagnosisError) => error.kind === "timeout");
  const failed: AgentTransport = { async start() { return { conversationId: "c" }; }, async status() { return { status: "Failed" }; } };
  await assert.rejects(createAgentCaller({ transport: failed, agentId: "a", ...clock() })("q"), (error: DiagnosisError) => error.kind === "agent-failed");
  const empty: AgentTransport = { async start() { return { conversationId: "c" }; }, async status() { return { status: "Completed", result: "  " }; } };
  await assert.rejects(createAgentCaller({ transport: empty, agentId: "a", ...clock() })("q"), (error: DiagnosisError) => error.kind === "unparseable");
  const notShared: AgentTransport = { async start() { throw new Error("404 not found"); }, async status() { return {}; } };
  await assert.rejects(createAgentCaller({ transport: notShared, agentId: "a", ...clock() })("q"), (error: DiagnosisError) => error.kind === "unavailable");
  const noId: AgentTransport = { async start() { return { conversationId: "" }; }, async status() { return {}; } };
  await assert.rejects(createAgentCaller({ transport: noId, agentId: "a", ...clock() })("q"), (error: DiagnosisError) => error.kind === "unavailable");
});

test("에이전트 호출: 429류 거절은 throttled, 첫 상태 조회의 접근 불가 문구는 unavailable", async () => {
  const startLimited: AgentTransport = { async start() { throw new Error("HTTP 429 Too Many Requests"); }, async status() { return {}; } };
  await assert.rejects(createAgentCaller({ transport: startLimited, agentId: "a", ...clock() })("q"), (error: DiagnosisError) => error.kind === "throttled");
  const statusLimited: AgentTransport = { async start() { return { conversationId: "c" }; }, async status() { throw new Error("rate limit exceeded"); } };
  await assert.rejects(createAgentCaller({ transport: statusLimited, agentId: "a", ...clock() })("q"), (error: DiagnosisError) => error.kind === "throttled");
  const forbidden: AgentTransport = { async start() { return { conversationId: "c" }; }, async status() { throw new Error("403 Forbidden"); } };
  await assert.rejects(createAgentCaller({ transport: forbidden, agentId: "a", ...clock() })("q"), (error: DiagnosisError) => error.kind === "unavailable");
});

test("에이전트 호출: 상태 조회가 연달아 실패하면 접고, 취소 신호는 바로 멈춘다", async () => {
  let polls = 0;
  const counting: AgentTransport = { async start() { return { conversationId: "c" }; }, async status() { polls += 1; throw new Error("network"); } };
  await assert.rejects(createAgentCaller({ transport: counting, agentId: "a", ...clock() })("q"), (error: DiagnosisError) => error.kind === "agent-failed");
  assert.equal(polls, 5);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(createAgentCaller({ transport: counting, agentId: "a", ...clock() })("q", controller.signal), (error: DiagnosisError) => error.kind === "aborted");
  // 폴링 도중 취소
  const later = new AbortController();
  const waiting: AgentTransport = { async start() { return { conversationId: "c" }; }, async status() { return { status: "InProgress" }; } };
  const sleep = async () => { later.abort(); };
  await assert.rejects(createAgentCaller({ transport: waiting, agentId: "a", now: () => 0, sleep })("q", later.signal), (error: DiagnosisError) => error.kind === "aborted");
});

// ───────────── 동시 호출 문(gate) ─────────────

const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const throttled = () => new DiagnosisError("throttled", "429");

test("문: 동시에 진행하는 호출 수가 한도를 넘지 않는다", async () => {
  const gate = createDiagnosisGate({ limit: 2 });
  let active = 0;
  let peak = 0;
  const release: (() => void)[] = [];
  const work = () => new Promise<string>(resolve => {
    active += 1;
    peak = Math.max(peak, active);
    release.push(() => { active -= 1; resolve("ok"); });
  });
  const all = Promise.all([1, 2, 3, 4, 5].map(() => gate.run(work)));
  await tick();
  assert.equal(active, 2);
  while (release.length > 0) { release.shift()!(); await tick(); }
  assert.deepEqual(await all, ["ok", "ok", "ok", "ok", "ok"]);
  assert.equal(peak, 2);
});

test("문: 429류는 자리를 놓고 10→20초 기다렸다 같은 호출을 다시 보내며 한도를 줄인다", async () => {
  const waits: number[] = [];
  const gate = createDiagnosisGate({ limit: 4, sleep: async ms => { waits.push(ms); } });
  const events: { waitMs: number; limit: number }[] = [];
  let attempts = 0;
  const result = await gate.run(async () => {
    attempts += 1;
    if (attempts <= 2) throw throttled();
    return "성공";
  }, undefined, info => events.push(info));
  assert.equal(result, "성공");
  assert.equal(attempts, 3);
  assert.deepEqual(waits, [10_000, 20_000]);
  assert.deepEqual(events, [{ waitMs: 10_000, limit: 2 }, { waitMs: 20_000, limit: 1 }]);
  assert.equal(gate.limit(), 1);
});

test("문: 3번 기다린 뒤에도 거절되면 그 오류를 그대로 던진다(호출 4번)", async () => {
  const waits: number[] = [];
  const gate = createDiagnosisGate({ limit: 3, sleep: async ms => { waits.push(ms); } });
  let attempts = 0;
  await assert.rejects(gate.run(async () => { attempts += 1; throw throttled(); }), (error: DiagnosisError) => error.kind === "throttled");
  assert.equal(attempts, 4);
  assert.deepEqual(waits, [10_000, 20_000, 40_000]);
});

test("문: 같은 한도에서 시작한 호출들이 한꺼번에 거절돼도 한도는 한 번만 줄어든다", async () => {
  const gate = createDiagnosisGate({ limit: 4, sleep: async () => undefined });
  const failedOnce = new Set<number>();
  await Promise.all([1, 2, 3, 4].map(id => gate.run(async () => {
    if (!failedOnce.has(id)) { failedOnce.add(id); await tick(); throw throttled(); }
    return id;
  })));
  assert.equal(gate.limit(), 2);
});

test("문: 거절이 아닌 오류는 바로 던지고 자리를 돌려준다", async () => {
  const gate = createDiagnosisGate({ limit: 1 });
  await assert.rejects(gate.run(async () => { throw new DiagnosisError("timeout", "t"); }), (error: DiagnosisError) => error.kind === "timeout");
  assert.equal(await gate.run(async () => "다음 호출"), "다음 호출");
  assert.equal(gate.limit(), 1);
});

test("문: 기다리는 도중 취소하면 대기에서 빠지고 진행 중 호출은 영향받지 않는다", async () => {
  const gate = createDiagnosisGate({ limit: 1 });
  let finish: () => void = () => undefined;
  const first = gate.run(() => new Promise<string>(resolve => { finish = () => resolve("끝"); }));
  const controller = new AbortController();
  let ran = false;
  const queued = gate.run(async () => { ran = true; return "x"; }, controller.signal);
  controller.abort();
  await assert.rejects(queued, (error: DiagnosisError) => error.kind === "aborted");
  finish();
  assert.equal(await first, "끝");
  assert.equal(ran, false);
});

test("문: 429 대기 도중 취소하면 다시 보내지 않는다", async () => {
  const controller = new AbortController();
  const gate = createDiagnosisGate({ limit: 2, sleep: async () => { controller.abort(); } });
  let attempts = 0;
  await assert.rejects(gate.run(async () => { attempts += 1; throw throttled(); }, controller.signal), (error: DiagnosisError) => error.kind === "aborted");
  assert.equal(attempts, 1);
});

// ───────────── 구간 진단 얻기 ─────────────

const idsOf = (count: number) => Array.from({ length: count }, (_, index) => `P${String(index + 1).padStart(4, "0")}`);

function makeContext(ids: readonly string[], flagWhen: (item: any) => boolean = () => false, chunkNo = 1, code = "FORBIDDEN_WORD"): DiagnosisContext & { checks: number } {
  const textFlags = (diagnostics: any[]) => diagnostics.filter(flagWhen).map(item => ({
    employeeId: item.employeeId as string, flags: [{ field: "summary", code, message: "금지 표현" }],
  }));
  const context = {
    chunkNo, employeeIds: ids, source: fakeDiagSource(ids), textFlags, checks: 0,
    check(diagnostics: any[]): DiagnosisCheck { context.checks += 1; return { ok: true, flagged: textFlags(diagnostics) }; },
  };
  return context;
}

/** 요청(한 줄 JSON)을 읽어 정상 답을 만들되, 호출 번호별로 다른 답·오류를 줄 수 있다 */
function scripted(script: (call: { n: number; request: any; prompt: string }) => string | Error | Promise<string>) {
  const calls: { n: number; request: any; prompt: string }[] = [];
  const caller: AgentCaller = async prompt => {
    const call = { n: calls.length + 1, request: JSON.parse(prompt), prompt };
    calls.push(call);
    const answer = await script(call);
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { caller, calls };
}
const summaryFlagged = (id: string) => `${id} 미흡합니다`;
const flagMiheup = (item: any) => String(item.summary).includes("미흡");

test("구간 진단: 사람을 5명씩 나눠 보내고 입력 순서대로 합친다(ref는 단위마다 p01부터)", async () => {
  const ids = idsOf(12);
  const agent = scripted(call => goodAnswer(call.request));
  const result = await obtainDiagnostics(makeContext(ids, undefined, 7), { caller: agent.caller });
  assert.equal(agent.calls.length, 3);
  assert.deepEqual(agent.calls.map(call => call.request.people.length), [5, 5, 2]);
  assert.deepEqual(agent.calls.map(call => call.request.people.map((person: any) => person.ref)), [
    ["p01", "p02", "p03", "p04", "p05"], ["p01", "p02", "p03", "p04", "p05"], ["p01", "p02"],
  ]);
  assert.ok(agent.calls.every(call => call.request.schema === "contoso-diag-request-v1" && call.request.chunk === 7 && call.request.attempt === 1));
  assert.ok(agent.calls.every(call => !call.prompt.includes("\n")), "요청은 한 줄 JSON이다");
  assert.deepEqual(result.diagnostics.map(item => item.employeeId), ids);
  assert.deepEqual(Object.keys(result.diagnostics[0]), ["employeeId", "summary", "strengths", "weaknesses", "skills"]);
  assert.deepEqual(Object.keys(result.diagnostics[0].skills[0]), ["title", "comment", "evidenceQuestionKeys"]);
  assert.deepEqual(result.stillFlagged, []);
  assert.equal(result.calls, 3);
});

test("구간 진단: callSize로 호출 단위를 바꾼다(10명 한 번)", async () => {
  const agent = scripted(call => goodAnswer(call.request));
  await obtainDiagnostics(makeContext(idsOf(10)), { caller: agent.caller, callSize: 10 });
  assert.equal(agent.calls.length, 1);
  assert.equal(agent.calls[0].request.people.length, 10);
});

test("구간 진단: 단위들은 실행 전체의 문(gate) 한도 안에서 동시에 나간다", async () => {
  const gate = createDiagnosisGate({ limit: 2 });
  let active = 0;
  let peak = 0;
  const agent = scripted(async call => {
    active += 1;
    peak = Math.max(peak, active);
    await tick();
    active -= 1;
    return goodAnswer(call.request);
  });
  await obtainDiagnostics(makeContext(idsOf(20)), { caller: agent.caller, gate });
  assert.equal(agent.calls.length, 4);
  assert.equal(peak, 2);
});

test("하드 실패(JSON 아님)는 같은 요청을 attempt만 올려 다시 보낸다", async () => {
  const events: DiagnosisEvent[] = [];
  const agent = scripted(call => (call.n === 1 ? "죄송합니다. JSON이 아닙니다" : goodAnswer(call.request)));
  const result = await obtainDiagnostics(makeContext(idsOf(3)), { caller: agent.caller, onEvent: event => events.push(event) });
  assert.equal(result.calls, 2);
  const [first, second] = agent.calls.map(call => call.request);
  assert.equal(first.attempt, 1);
  assert.equal(second.attempt, 2);
  assert.deepEqual({ ...second, attempt: 1 }, first);
  assert.deepEqual(events.filter(event => event.type === "retry").map(event => (event as any).kind), ["unparseable"]);
});

test("하드 실패가 3번이면 구간 실패(DIAG_CHUNK_FAILED)이고 재시도 대상이 아니다", async () => {
  const agent = scripted(() => "계속 JSON이 아닌 답");
  await assert.rejects(obtainDiagnostics(makeContext(idsOf(3)), { caller: agent.caller }), (error: DiagnosisExhaustedError) => {
    assert.equal(error.kind, "unparseable");
    assert.equal(error.attempts, 3);
    assert.equal(error.retryable, false);
    assert.equal(error.code, "DIAG_CHUNK_FAILED");
    return true;
  });
  assert.equal(agent.calls.length, 3);
});

test("ref가 어긋난 답·모양이 틀린 답도 하드 실패로 같은 요청을 다시 보내고, 끝내 틀리면 DIAG_CHUNK_FAILED", async () => {
  const wrongRef = JSON.stringify({ diagnostics: [{ ref: "p99", summary: "문장", strengths: ["a", "b"], weaknesses: ["c", "d"], skills: [] }] });
  const agent = scripted(call => (call.n === 1 ? wrongRef : call.n === 2 ? JSON.stringify({ diagnostics: "x" }) : goodAnswer(call.request)));
  const result = await obtainDiagnostics(makeContext(idsOf(1)), { caller: agent.caller });
  assert.equal(result.calls, 3);

  const never = scripted(() => wrongRef);
  await assert.rejects(obtainDiagnostics(makeContext(idsOf(1)), { caller: never.caller }), (error: DiagnosisExhaustedError) => error.kind === "invalid" && error.code === "DIAG_CHUNK_FAILED");
  assert.equal(never.calls.length, 3);
});

test("에이전트 쪽 실패(시간 초과 등)가 3번이면 retryable(APP_DIAGNOSIS_UNAVAILABLE)로 던진다", async () => {
  const agent = scripted(() => new DiagnosisError("timeout", "180초 안에 답하지 않았습니다."));
  await assert.rejects(obtainDiagnostics(makeContext(idsOf(3)), { caller: agent.caller }), (error: DiagnosisExhaustedError) => {
    assert.equal(error.kind, "timeout");
    assert.equal(error.retryable, true);
    assert.equal(error.code, "APP_DIAGNOSIS_UNAVAILABLE");
    return true;
  });
  assert.equal(agent.calls.length, 3);
  // 마지막 실패 종류로 판단한다: 답 내용 문제 두 번 뒤 시간 초과
  const mixed = scripted(call => (call.n < 3 ? "깨진 답" : new DiagnosisError("timeout", "t")));
  await assert.rejects(obtainDiagnostics(makeContext(idsOf(3)), { caller: mixed.caller }), (error: DiagnosisExhaustedError) => error.retryable === true);
});

test("에이전트를 아예 못 부르면(unavailable) 다시 보내지 않고 바로 멈춘다", async () => {
  const agent = scripted(() => new DiagnosisError("unavailable", "404 not found"));
  await assert.rejects(obtainDiagnostics(makeContext(idsOf(3)), { caller: agent.caller }), (error: DiagnosisExhaustedError) => error.kind === "unavailable" && error.retryable);
  assert.equal(agent.calls.length, 1);
});

test("문장 점검에 걸린 사람만 problems·previous를 담아 다시 묻고, 고쳐지면 그 사람 것만 바뀐다", async () => {
  const ids = idsOf(5);
  const events: DiagnosisEvent[] = [];
  const agent = scripted(call => goodAnswer(call.request, id => (id === ids[2] && !call.request.retry ? summaryFlagged(id) : `${id} 고운 문장`)));
  const result = await obtainDiagnostics(makeContext(ids, flagMiheup), { caller: agent.caller, onEvent: event => events.push(event) });
  assert.equal(agent.calls.length, 2);
  const retry = agent.calls[1].request;
  assert.deepEqual(retry.people.map((person: any) => person.ref), ["p03"]);
  assert.equal(retry.attempt, 2);
  assert.deepEqual(retry.retry.problems, [{ ref: "p03", field: "summary", code: "FORBIDDEN_WORD", message: "금지 표현" }]);
  assert.deepEqual(retry.retry.previous.map((item: any) => [item.ref, item.summary]), [["p03", summaryFlagged(ids[2])]]);
  assert.deepEqual(result.stillFlagged, []);
  assert.deepEqual(result.diagnostics.map(item => item.summary), ids.map(id => `${id} 고운 문장`).map((text, index) => (index === 2 ? `${ids[2]} 고운 문장` : text)));
  assert.deepEqual(events.filter(event => event.type === "reask").map(event => (event as any).employeeIds), [[ids[2]]]);
});

test("문장 점검이 끝내 안 풀리면 다시 쓰기 2번까지만 하고 그 사람을 검수 대상으로 남긴다", async () => {
  const ids = idsOf(5);
  const agent = scripted(call => goodAnswer(call.request, id => (id === ids[0] ? summaryFlagged(id) : `${id} 문장`)));
  const result = await obtainDiagnostics(makeContext(ids, flagMiheup), { caller: agent.caller });
  assert.equal(agent.calls.length, 3);
  assert.deepEqual(result.stillFlagged, [ids[0]]);
  assert.equal(result.diagnostics.length, 5);
  assert.equal(result.diagnostics[0].summary, summaryFlagged(ids[0]));
});

test("검수 전용 코드(HIGHLIGHT_NO_EVIDENCE)만 걸리면 다시 묻지 않고 그 사람을 검수 대상으로 남긴다", async () => {
  const ids = idsOf(3);
  const events: DiagnosisEvent[] = [];
  const agent = scripted(call => goodAnswer(call.request, id => (id === ids[1] ? summaryFlagged(id) : `${id} 문장`)));
  const result = await obtainDiagnostics(makeContext(ids, flagMiheup, 1, "HIGHLIGHT_NO_EVIDENCE"), { caller: agent.caller, onEvent: event => events.push(event) });
  assert.equal(agent.calls.length, 1);
  assert.deepEqual(events.filter(event => event.type === "reask"), []);
  assert.deepEqual(result.stillFlagged, [ids[1]]);
});

test("다시 쓰기 중 하드 실패가 나도 이미 받은 진단은 버리지 않는다(걸린 사람은 검수 대상)", async () => {
  const ids = idsOf(5);
  const agent = scripted(call => (call.n === 1 ? goodAnswer(call.request, id => (id === ids[1] ? summaryFlagged(id) : `${id} 문장`)) : "깨진 답"));
  const result = await obtainDiagnostics(makeContext(ids, flagMiheup), { caller: agent.caller });
  assert.equal(agent.calls.length, 4);
  assert.deepEqual(result.stillFlagged, [ids[1]]);
  assert.equal(result.diagnostics.length, 5);
});

test("한 호출 단위의 총 호출은 5번을 넘지 않는다(하드와 소프트가 섞여도)", async () => {
  const ids = idsOf(5);
  const agent = scripted(call => (call.n === 2 || call.n === 4 ? "깨진 답" : goodAnswer(call.request, id => (id === ids[0] ? summaryFlagged(id) : `${id} 문장`))));
  const result = await obtainDiagnostics(makeContext(ids, flagMiheup), { caller: agent.caller });
  assert.equal(agent.calls.length, 5);
  assert.deepEqual(result.stillFlagged, [ids[0]]);
});

test("조립한 구간 전체가 구조 검사를 통과하지 못하면 앱 버그로 보고 구간 실패로 끝낸다(다시 부르지 않음)", async () => {
  const ids = idsOf(5);
  const context = makeContext(ids);
  context.check = () => ({ ok: false, code: "INVALID_DIAGNOSIS", detail: "구조 오류" });
  const agent = scripted(call => goodAnswer(call.request));
  await assert.rejects(obtainDiagnostics(context, { caller: agent.caller }), (error: DiagnosisExhaustedError) => {
    assert.equal(error.kind, "invalid");
    assert.equal(error.retryable, false);
    assert.equal(error.code, "DIAG_CHUNK_FAILED");
    assert.match(error.message, /INVALID_DIAGNOSIS/);
    return true;
  });
  assert.equal(agent.calls.length, 1);
});

test("429류 거절은 시도 횟수에 넣지 않고 기다렸다 같은 요청을 다시 보낸다", async () => {
  const waits: number[] = [];
  const gate = createDiagnosisGate({ limit: 3, sleep: async ms => { waits.push(ms); } });
  const events: DiagnosisEvent[] = [];
  let invoked = 0;
  const agent = scripted(call => {
    invoked += 1;
    return invoked === 1 ? throttled() : goodAnswer(call.request);
  });
  const result = await obtainDiagnostics(makeContext(idsOf(3)), { caller: agent.caller, gate, onEvent: event => events.push(event) });
  assert.equal(invoked, 2);
  assert.equal(result.calls, 1);
  assert.deepEqual(waits, [10_000]);
  assert.deepEqual(events.filter(event => event.type === "throttled"), [{ type: "throttled", unit: 1, waitMs: 10_000, limit: 1 }]);
  // 두 번 보낸 요청은 같은 글이다
  assert.equal(agent.calls[0].prompt, agent.calls[1].prompt);
});

test("429가 끝내 풀리지 않으면 retryable로 던진다", async () => {
  const gate = createDiagnosisGate({ limit: 3, sleep: async () => undefined });
  const agent = scripted(() => throttled());
  await assert.rejects(obtainDiagnostics(makeContext(idsOf(3)), { caller: agent.caller, gate }), (error: DiagnosisExhaustedError) => error.kind === "throttled" && error.retryable);
});

test("취소: 이미 취소됐으면 부르지 않고, 한 단위가 끝내 실패하면 나머지 호출을 접는다", async () => {
  const controller = new AbortController();
  controller.abort();
  const never = scripted(call => goodAnswer(call.request));
  await assert.rejects(obtainDiagnostics(makeContext(idsOf(5)), { caller: never.caller, signal: controller.signal }), (error: DiagnosisError) => error.kind === "aborted");
  assert.equal(never.calls.length, 0);

  const ids = idsOf(10);
  let sawAbort = false;
  const calls: string[] = [];
  const caller: AgentCaller = (prompt, signal) => {
    const request = JSON.parse(prompt);
    const first = request.people[0].track === ids[0];
    calls.push(first ? "first" : "second");
    if (first) return Promise.resolve("깨진 답");
    return new Promise<string>((_, reject) => {
      signal?.addEventListener("abort", () => { sawAbort = true; reject(new DiagnosisError("aborted", "접었습니다")); }, { once: true });
    });
  };
  await assert.rejects(obtainDiagnostics(makeContext(ids), { caller }), (error: DiagnosisExhaustedError) => error instanceof DiagnosisExhaustedError && error.kind === "unparseable");
  assert.ok(sawAbort);
  assert.equal(calls.filter(name => name === "first").length, 3);
});
