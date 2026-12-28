// 대시보드 「AI 질문」 바로 부르기(J53): 두 걸음 호출 · 진행 중 result 무시 · 큐로 돌아가는 조건 · 큐도 없을 때(J74) · 기본 끔 · 개인정보 차단
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { defaultFilter } from "../src/domain/dashboard/contract.ts";
import { ChatTimeoutError, UNAVAILABLE_TEXT, askChat, buildChatFacts, buildChatPrompt, chatScopeOf, type ChatFacts, type ChatReply, type ChatResponder } from "../src/domain/dashboardChat.ts";
import {
  AGENT_POLL_MS, AGENT_TIMEOUT_MS, CHAT_AGENT_ID, DIRECT_AGENT_ENABLED, DirectUnavailableError, createAgentResponder, createFallbackResponder,
  selectChatResponder, unwrapAnswer, type AgentStatus, type AgentTransport,
} from "../src/data/chatAgent.ts";
import { CHAT_LIST, createQueueResponder, type ChatHttp } from "../src/data/chatQueue.ts";
import { crowdWithIdentity } from "./support/dashMember.ts";

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const people = crowdWithIdentity(120);
const facts: ChatFacts = buildChatFacts(people, chatScopeOf({ ...defaultFilter(2026), level: "std" }));
const question = "이번 회차 요약해줘";

/** 시계는 sleep이 올린다. 상태 목록을 차례로 돌려주고 마지막 것을 되풀이한다 */
function harness(states: Array<AgentStatus | Error>, startError?: Error) {
  let clock = 0;
  const calls = { start: [] as Array<{ agentId: string; prompt: string }>, status: 0, sleeps: [] as number[] };
  const transport: AgentTransport = {
    async start(input) {
      calls.start.push(input);
      if (startError) throw startError;
      return { conversationId: "conv-1" };
    },
    async status() {
      const next = states[Math.min(calls.status++, states.length - 1)];
      if (next instanceof Error) throw next;
      return next;
    },
  };
  const responder = createAgentResponder({ transport, sleep: async (ms) => { calls.sleeps.push(ms); clock += ms; }, now: () => clock });
  return { calls, responder };
}
const ask = (responder: ChatResponder) => responder.answer({ question, facts, prompt: "무시되는 글" });

test("시작 → 되묻기 → Completed일 때만 result를 답으로 쓴다 (진행 중 result는 보낸 질문)", async () => {
  const { calls, responder } = harness([
    { status: "InProgress", result: "보낸 질문 그대로" },
    { status: "InProgress", result: "보낸 질문 그대로" },
    { status: "Completed", result: "응시자는 120명입니다." },
  ]);
  const reply = await ask(responder);
  assert.deepEqual(reply, { kind: "answer", text: "응시자는 120명입니다." });
  assert.equal(calls.status, 3);
  assert.deepEqual(calls.sleeps, [AGENT_POLL_MS, AGENT_POLL_MS, AGENT_POLL_MS]);
});

test("보내는 글은 집계 JSON과 질문으로 다시 만든다 (받은 prompt는 쓰지 않는다)", async () => {
  const { calls, responder } = harness([{ status: "Completed", result: "답" }]);
  await ask(responder);
  assert.equal(calls.start.length, 1);
  assert.equal(calls.start[0].agentId, CHAT_AGENT_ID);
  assert.equal(calls.start[0].prompt, buildChatPrompt(facts, question));
  assert.ok(!calls.start[0].prompt.includes("무시되는 글"));
});

test("보내는 글에 이름 · 이메일 · 사번이 없다", async () => {
  const { calls, responder } = harness([{ status: "Completed", result: "답" }]);
  await ask(responder);
  const sent = calls.start[0].prompt;
  for (const p of people) {
    for (const value of [p.name, p.email, p.email.split("@")[0], p.empNo]) assert.ok(value && !sent.includes(value), `보낸 글에 ${value}`);
  }
  assert.ok(!/[\w.-]+@[\w.-]+\.\w+/.test(sent));
});

test("「알 수 없음」 답은 unknown으로 표시하고, 따옴표나 JSON으로 감싼 답은 본문만 꺼낸다", async () => {
  const unknown = await ask(harness([{ status: "Completed", result: "이 화면 집계로는 알 수 없음" }]).responder);
  assert.equal(unknown.kind, "unknown");
  assert.equal(unwrapAnswer('"본문입니다"'), "본문입니다");
  assert.equal(unwrapAnswer('{"answer":"본문입니다"}'), "본문입니다");
  assert.equal(unwrapAnswer("  그냥 글  "), "그냥 글");
  assert.equal(unwrapAnswer("{깨진 json"), "{깨진 json");
});

test("status가 없는 응답은 끝난 것으로 보지 않는다", async () => {
  const { calls, responder } = harness([{ result: "질문" }, { status: "Completed", result: "답" }]);
  assert.equal((await ask(responder)).text, "답");
  assert.equal(calls.status, 2);
});

test("상태 조회가 한두 번 실패해도 계속 보고, 연달아 5번 실패하면 멈춘다 (큐로 돌아가지 않음)", async () => {
  const flaky = harness([new Error("일시 오류"), { status: "Completed", result: "답" }]);
  assert.equal((await ask(flaky.responder)).text, "답");
  const dead = harness([new Error("계속 오류")]);
  await assert.rejects(() => ask(dead.responder), (e: Error) => !(e instanceof DirectUnavailableError) && /상태 확인 실패/.test(e.message));
  assert.equal(dead.calls.status, 5);
});

test("Agent가 실패하면 오류, 끝났는데 답이 비면 오류", async () => {
  await assert.rejects(() => ask(harness([{ status: "Failed" }]).responder), /Agent 실패/);
  await assert.rejects(() => ask(harness([{ status: "Completed", result: "  " }]).responder), /비어/);
});

test("시간 안에 안 끝나면 시간 초과", async () => {
  const { calls, responder } = harness([{ status: "InProgress", result: "질문" }]);
  await assert.rejects(() => ask(responder), (e: unknown) => e instanceof ChatTimeoutError && e.waitedMs >= AGENT_TIMEOUT_MS);
  assert.equal(calls.status, Math.ceil(AGENT_TIMEOUT_MS / AGENT_POLL_MS));
});

test("시작하지 못하면 DirectUnavailableError (404 · 권한 · 연결), 대화 번호가 없어도 같다", async () => {
  await assert.rejects(() => ask(harness([], new Error("404 not found")).responder), DirectUnavailableError);
  const noId = createAgentResponder({ transport: { start: async () => ({ conversationId: "" }), status: async () => ({}) } });
  await assert.rejects(() => ask(noId), DirectUnavailableError);
});

test("큐로 돌아가는 것은 시작하지 못했을 때만이고, 한 번 돌아가면 이후에는 처음부터 큐를 쓴다", async () => {
  let queued = 0;
  const queue: ChatResponder = { id: "queue", label: "큐", async answer(): Promise<ChatReply> { queued++; return { kind: "answer", text: "큐 답" }; } };
  const failing = harness([], new Error("권한 없음"));
  const both = createFallbackResponder(failing.responder, queue);
  assert.equal((await ask(both)).text, "큐 답");
  assert.equal((await ask(both)).text, "큐 답");
  assert.equal(failing.calls.start.length, 1);
  assert.equal(queued, 2);

  // 시작한 뒤의 실패 · 시간 초과는 같은 질문이 두 번 돌지 않게 큐로 돌아가지 않는다
  for (const states of [[{ status: "Failed" }], [{ status: "InProgress" }]] as AgentStatus[][]) {
    let more = 0;
    const q: ChatResponder = { id: "queue", label: "큐", async answer(): Promise<ChatReply> { more++; return { kind: "answer", text: "큐 답" }; } };
    await assert.rejects(() => ask(createFallbackResponder(harness(states).responder, q)));
    assert.equal(more, 0);
  }
});

test("바로 부르기가 되면 행 큐를 쓰지 않는다 (중복 실행 · 중복 비용 방지)", async () => {
  let queued = 0;
  const queue: ChatResponder = { id: "queue", label: "큐", async answer(): Promise<ChatReply> { queued++; return { kind: "answer", text: "큐 답" }; } };
  const reply = await ask(createFallbackResponder(harness([{ status: "Completed", result: "바로 답" }]).responder, queue));
  assert.equal(reply.text, "바로 답");
  assert.equal(queued, 0);
});

test("바로 부르기 실패 + 큐 목록 없음(404): 쉬운 한국어 한 줄로 끝나고, 큐는 한 번만 써 보며 목록을 만들거나 되풀이하지 않는다 (J74)", async () => {
  for (const [label, direct] of [
    ["시작 실패", () => harness([], new Error("Request failed with status code 404"))],
    ["첫 상태 확인 404", () => harness([new Error("404 Not Found")])],
  ] as const) {
    const sp: { method: string; uri: string; body?: string }[] = [];
    const missing: ChatHttp = async (req) => {
      sp.push({ method: req.method, uri: req.uri, body: req.body });
      throw new Error(`SharePoint: List '${CHAT_LIST}' does not exist at site with URL 'https://example.sharepoint.com/sites/x'.`);
    };
    let slept = 0;
    const queue = createQueueResponder({ http: missing, sleep: async () => { slept++; }, now: () => 0 });
    const agent = direct();
    const responder = createFallbackResponder(agent.responder, queue);

    const first = await askChat(responder, question, facts);
    assert.equal(first.kind, "error", label);
    assert.equal(first.text, UNAVAILABLE_TEXT, label);
    assert.doesNotMatch(first.text, /[A-Za-z]|404|SharePoint|Agent/, `${label}: 원문 오류가 보이면 안 된다`);
    assert.equal(sp.length, 1, `${label}: 큐에는 한 번만 써 본다`);
    assert.deepEqual({ method: sp[0].method, uri: sp[0].uri }, { method: "POST", uri: `_api/web/lists/getbytitle('${CHAT_LIST}')/items` }, `${label}: 목록 만들기(_api/web/lists POST)는 없다`);
    assert.equal(slept, 0, `${label}: 행이 없으니 읽으며 기다리지 않는다`);
    for (const p of people) for (const s of [p.name, p.email, p.empNo]) assert.ok(!sp[0].body!.includes(s), `${label}: 큐에 개인 정보`);

    // 다음 질문: 바로 부르기만 다시 한 번 해 보고, 없는 큐에는 다시 쓰지 않는다
    const second = await askChat(responder, "등급 분포 알려줘", facts);
    assert.equal(second.text, UNAVAILABLE_TEXT, label);
    assert.equal(sp.length, 1, `${label}: 두 번째 질문에서 큐를 다시 쓰지 않는다`);
    assert.equal(agent.calls.start.length, 2, `${label}: 바로 부르기는 질문마다 한 번씩만`);
  }
});

test("바로 부르기 실패 + 큐가 살아 있으면 지금처럼 큐 답을 쓴다 (예비 경로는 그대로)", async () => {
  let posts = 0;
  const ok: ChatHttp = async (req) => {
    if (req.method === "POST") { posts++; return {}; }
    return { value: [{ Status: "Answered", Answer: "큐 답" }] };
  };
  const responder = createFallbackResponder(harness([], new Error("403 Forbidden")).responder, createQueueResponder({ http: ok, sleep: async () => {}, now: () => 0 }));
  assert.equal((await askChat(responder, question, facts)).text, "큐 답");
  assert.equal(posts, 1);
});

test("집계 JSON 형식이 아니면 시작하지 않는다", async () => {
  const { calls, responder } = harness([{ status: "Completed", result: "답" }]);
  await assert.rejects(() => responder.answer({ question, facts: { ...facts, schema: "other" } as unknown as ChatFacts, prompt: "" }), /집계 JSON/);
  assert.equal(calls.start.length, 0);
});

test("잘못된 Agent 번호: 시작은 됐지만 첫 상태 확인이 「없음」이면 큐로 돌아간다. 이미 상태를 본 뒤의 같은 오류는 돌아가지 않는다", async () => {
  for (const message of ["404 Not Found", "Agent not found", "Forbidden", "403", "The agent does not exist"]) {
    await assert.rejects(() => ask(harness([new Error(message)]).responder), DirectUnavailableError, message);
  }
  let queued = 0;
  const queue: ChatResponder = { id: "queue", label: "큐", async answer(): Promise<ChatReply> { queued++; return { kind: "answer", text: "큐 답" }; } };
  const wrong = harness([new Error("404 Not Found")]);
  const both = createFallbackResponder(wrong.responder, queue);
  assert.equal((await ask(both)).text, "큐 답");
  assert.equal((await ask(both)).text, "큐 답");
  assert.equal(wrong.calls.start.length, 1);
  assert.equal(queued, 2);
  // Agent가 돌고 있다는 것을 본 뒤의 오류는 큐로 돌아가지 않는다
  const midway = harness([{ status: "InProgress" }, ...Array.from({ length: 5 }, () => new Error("404 Not Found"))]);
  await assert.rejects(() => ask(midway.responder), (e: Error) => !(e instanceof DirectUnavailableError));
});

test("바로 부르기는 켜져 있고(J53), 꺼 두면 큐 응답기를 그대로 쓴다", () => {
  assert.equal(DIRECT_AGENT_ENABLED, true);
  const queue: ChatResponder = { id: "queue", label: "큐", answer: async () => ({ kind: "answer", text: "" }) };
  let built = 0;
  const pick = (on: boolean) => selectChatResponder(on, () => { built++; return queue; }, queue);
  assert.equal(pick(false), queue);
  assert.equal(built, 0);
  assert.notEqual(pick(true), queue);
  assert.match(read("src/data/chatLive.ts"), /selectChatResponder\(DIRECT_AGENT_ENABLED,/);
});

test("커넥터 연결: 질문 글 외에는 보내지 않고 안전 장치(메일 에스컬레이션 끔)를 둔다", () => {
  const live = read("src/data/chatAgentLive.ts");
  assert.match(live, /isHitlEscalationEnabled: false/);
  assert.match(live, /body: \{ agentId, prompt, isHitlEscalationEnabled: false \}/);
  assert.match(live, /powerautomate\/agentnodes\/conversations"/);
  assert.match(live, /powerautomate\/agentnodes\/conversations\/\{conversationId\}/);
  // 지연 생성: 불러오는 것만으로 커넥터를 건드리지 않는다
  assert.match(live, /\(cached \?\?= getClient\(/);
});
