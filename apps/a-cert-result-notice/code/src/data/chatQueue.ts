// 대시보드 「AI 질문」의 예비 응답기: 질문 + 집계 JSON을 SharePoint 목록(CONTOSO_ChatRequests)에 쓰고, 채팅 전용 Agent가 답을 적을 때까지 읽어 본다
// 주 경로는 Agent 바로 부르기(data/chatAgent.ts, J53)이고 이 큐는 바로 부르기를 시작하지 못했을 때만 쓴다
// 흐름(docs/라이브_반영_절차.md 16절)이 Status Queued 행을 받아 질문 Agent를 부르고 Answer · Status를 쓴다
// SharePoint 호출(http)과 시계는 받아서 쓴다. 앱은 data/chatLive.ts가 커넥터를 붙이고, 테스트는 메모리 목록을 붙인다
// 이름 · 이메일은 이 목록에 쓰지 않는다: 쓰는 것은 질문 글과 buildChatFacts가 만든 집계 JSON뿐이다
// 목록이 없거나(404) 쓰기가 막히면 목록을 만들거나 다시 쓰지 않고 QueueUnavailableError를 던진다(J74)
import { UNKNOWN_PHRASE, ChatTimeoutError, assertChatFacts, type ChatReply, type ChatResponder } from "../domain/dashboardChat.ts";
import { gatedClock, screenGate } from "../domain/pollPlan.ts";

export type Row = Record<string, unknown>;
export type ChatHttp = (p: { method: "GET" | "POST"; uri: string; headers: Record<string, string>; body?: string }) => Promise<Row>;

export const CHAT_LIST = "CONTOSO_ChatRequests";
/** 10초 간격으로 읽는다. 흐름이 목록 변경을 알아채는 데 최대 1분쯤 걸리므로 더 짧게 읽어도 빨라지지 않는다(429를 줄이려고 5초에서 늘림, J94) */
export const CHAT_POLL_MS = 10_000;
/** 이 시간이 지나도 답이 없으면 포기한다 (흐름 감지 1분 + Agent 응답 시간을 넉넉히 둔 값. 라이브에서 재서 조정한다) */
export const CHAT_TIMEOUT_MS = 180_000;
/** 읽기가 연달아 이만큼 실패하면 더 기다리지 않고 멈춘다 */
const MAX_READ_FAILURES = 3;
/** 집계 JSON이 이보다 길면 쓰지 않는다. 한 칸이 너무 많은 조직 단위일 때 Agent 입력이 잘리는 것을 막는다 */
export const MAX_FACTS_CHARS = 60_000;

const items = `_api/web/lists/getbytitle('${CHAT_LIST}')/items`;
const H_READ = { Accept: "application/json;odata=nometadata" };
const H_WRITE = { Accept: "application/json;odata=nometadata", "Content-Type": "application/json;odata=nometadata" };

export interface QueueResponderOptions {
  http: ChatHttp;
  /** 응답기를 화면에 보이는 이름 */
  label?: string;
  pollMs?: number;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  newId?: () => string;
}

const defaultId = () => globalThis.crypto.randomUUID();

export function replyFromAnswer(answer: string): ChatReply {
  const text = answer.trim();
  return { kind: text.includes(UNKNOWN_PHRASE) ? "unknown" : "answer", text };
}

/** 큐 행을 쓰지 못했을 때 던진다 (목록 없음 404 · 권한 · 연결 오류). 행이 생기지 않았으므로 읽어 볼 것도 없다 */
export class QueueUnavailableError extends Error {
  constructor(detail: string) {
    super(`질문 큐에 쓰지 못했습니다: ${detail}`);
    this.name = "QueueUnavailableError";
  }
}

export function createQueueResponder(options: QueueResponderOptions): ChatResponder {
  const { http } = options;
  const pollMs = options.pollMs ?? CHAT_POLL_MS;
  const timeoutMs = options.timeoutMs ?? CHAT_TIMEOUT_MS;
  // 기본 시계: 탭이 안 보이거나 429로 멈춘 동안은 다음 읽기를 미루고(질문은 그대로 기다린다), 그 시간은 제한 시간에 넣지 않는다(J94)
  const clock = gatedClock(screenGate);
  const sleep = options.sleep ?? clock.sleep;
  const now = options.now ?? clock.now;
  const newId = options.newId ?? defaultId;
  return {
    id: "agent-queue",
    label: options.label ?? "PoC · AI 응답 (집계만 전송)",
    async answer({ question, facts }) {
      assertChatFacts(facts);
      const factsJson = JSON.stringify(facts);
      if (factsJson.length > MAX_FACTS_CHARS) throw new Error("집계 JSON이 너무 커서 보내지 않습니다.");
      const requestId = newId();
      const started = now();
      try {
        await http({ method: "POST", uri: items, headers: H_WRITE,
          body: JSON.stringify({ Title: requestId, Question: question.trim(), FactsJSON: factsJson, Status: "Queued" }) });
      } catch (error) {
        throw new QueueUnavailableError(error instanceof Error ? error.message.slice(0, 200) : String(error).slice(0, 200));
      }
      const query = `${items}?$select=Id,Status,Answer,ChatError&$top=1&$filter=${encodeURIComponent(`Title eq '${requestId}'`)}`;
      let failures = 0;
      for (;;) {
        await sleep(pollMs);
        let row: Row | undefined;
        try {
          row = (((await http({ method: "GET", uri: query, headers: H_READ })).value ?? []) as Row[])[0];
          failures = 0;
        } catch (error) {
          if (++failures >= MAX_READ_FAILURES) throw error;
        }
        const status = String(row?.Status ?? "");
        if (status === "Answered") {
          const answer = String(row?.Answer ?? "").trim();
          if (!answer) throw new Error("Agent 답이 비어 있습니다.");
          return replyFromAnswer(answer);
        }
        if (status === "Failed") throw new Error(`Agent 실패: ${String(row?.ChatError ?? "").slice(0, 200)}`);
        const waited = now() - started;
        if (waited >= timeoutMs) throw new ChatTimeoutError(waited);
      }
    },
  };
}
