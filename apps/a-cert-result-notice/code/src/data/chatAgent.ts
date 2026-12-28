// 대시보드 「AI 질문」을 앱에서 Agent로 바로 보내는 응답기 (J53). SharePoint 행 쓰기와 흐름 감지 대기(약 30초)를 거치지 않는다
// Agents 커넥터(agentnode)는 두 걸음이다: 시작(InvokeAgent)은 대화 번호만 돌려주고, 상태 조회(GetConversationStatus)를 되풀이해
// status가 Completed일 때만 result를 답으로 쓴다 (진행 중 result에는 보낸 질문이 그대로 들어 있다)
// 커넥터 호출(transport)과 시계는 받아서 쓴다. 앱은 data/chatAgentLive.ts가 붙이고, 테스트는 가짜를 붙인다
// 보내는 글은 buildChatPrompt(집계 JSON + 질문)뿐이다. 이름 · 이메일 · 개인 점수는 집계 JSON에 애초에 없다
import { UNKNOWN_PHRASE, ChatTimeoutError, assertChatFacts, buildChatPrompt, type ChatReply, type ChatRequest, type ChatResponder } from "../domain/dashboardChat.ts";
import { MAX_FACTS_CHARS, QueueUnavailableError } from "./chatQueue.ts";

/** 켜면 앱이 Agent를 바로 부르고 못 부를 때만 기존 행 큐로 돌아간다. 끄려면 false로 바꾼다 (J53: 시연 전 시험을 위해 켠 채로 배포) */
export const DIRECT_AGENT_ENABLED = true;
/** 질문 Agent의 스키마 이름. Contoso default 환경에 새로 만든 질문 Agent의 값이며 저장소 정의(agents/dashboard-chat)의 이름과 다르다. 게시·공유 전에는 못 부르고 큐로 돌아간다 */
export const CHAT_AGENT_ID = "contoso_DashboardQuestion";
/** 상태를 3초 간격으로 되묻는다 (Agent 한 번에 20~24초라 더 짧게 물어도 빨라지지 않는다) */
export const AGENT_POLL_MS = 3_000;
/** 이 시간이 지나도 끝나지 않으면 포기한다. 기존 큐 응답기와 같은 값 */
export const AGENT_TIMEOUT_MS = 180_000;
/** 상태 조회가 연달아 이만큼 실패하면 멈춘다 */
const MAX_STATUS_FAILURES = 5;
/** 없는 Agent · 공유 안 됨 · 권한 없음을 뜻하는 응답 */
const NOT_AVAILABLE = /\b(404|403|401)\b|not.?found|forbidden|unauthori[sz]ed|does not exist|no such|invalid.*agent|agent.*invalid/i;

export interface AgentStatus {
  /** InProgress · Completed 등. 끝났는지는 이것으로만 판단한다 */
  status?: string;
  /** 끝나기 전에는 보낸 질문이 들어 있다 */
  result?: string;
}
export interface AgentTransport {
  start(input: { agentId: string; prompt: string }): Promise<{ conversationId: string }>;
  status(conversationId: string): Promise<AgentStatus>;
}

/** Agent를 시작하지 못했을 때 던진다 (공유 안 됨 404 · 권한 · 연결 오류). 아직 아무것도 실행되지 않았으므로 큐로 돌아가도 중복이 없다 */
export class DirectUnavailableError extends Error {
  constructor(detail: string) {
    super(`Agent를 바로 부르지 못했습니다: ${detail}`);
    this.name = "DirectUnavailableError";
  }
}

/** Agent가 답을 따옴표나 JSON으로 감싸 돌려주면 본문만 꺼낸다 */
export function unwrapAnswer(text: string): string {
  const s = text.trim();
  if (!s.startsWith('"') && !s.startsWith("{")) return s;
  try {
    const value: unknown = JSON.parse(s);
    if (typeof value === "string") return value.trim();
    if (value && typeof value === "object") {
      for (const key of ["answer", "result", "text", "content", "message", "body"]) {
        const inner = (value as Record<string, unknown>)[key];
        if (typeof inner === "string" && inner.trim()) return inner.trim();
      }
    }
  } catch {
    // JSON이 아니면 원문을 그대로 쓴다
  }
  return s;
}

const brief = (error: unknown, n = 200): string => (error instanceof Error ? error.message : String(error)).slice(0, n);
const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface AgentResponderOptions {
  transport: AgentTransport;
  agentId?: string;
  label?: string;
  pollMs?: number;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export function createAgentResponder(options: AgentResponderOptions): ChatResponder {
  const { transport } = options;
  const agentId = options.agentId ?? CHAT_AGENT_ID;
  const pollMs = options.pollMs ?? AGENT_POLL_MS;
  const timeoutMs = options.timeoutMs ?? AGENT_TIMEOUT_MS;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;
  return {
    id: "agent-direct",
    label: options.label ?? "PoC · AI 응답 (집계만 전송)",
    async answer({ question, facts }: ChatRequest): Promise<ChatReply> {
      assertChatFacts(facts);
      if (JSON.stringify(facts).length > MAX_FACTS_CHARS) throw new Error("집계 JSON이 너무 커서 보내지 않습니다.");
      // 받은 prompt를 믿지 않고 집계 JSON과 질문으로 다시 만든다
      const prompt = buildChatPrompt(facts, question);
      const started = now();
      let conversationId = "";
      try {
        conversationId = (await transport.start({ agentId, prompt })).conversationId;
      } catch (error) {
        throw new DirectUnavailableError(brief(error));
      }
      if (!conversationId) throw new DirectUnavailableError("대화 번호를 받지 못했습니다.");

      let failures = 0;
      let seenStatus = false;
      for (;;) {
        await sleep(pollMs);
        let state: AgentStatus | undefined;
        try {
          state = await transport.status(conversationId);
          failures = 0;
          seenStatus = true;
        } catch (error) {
          // 잘못된 Agent 번호나 공유 안 됨은 시작은 되는데 첫 상태 확인부터 「없음」으로 돌아올 수 있다. 이때는 Agent가 돌지 않았으므로 큐로 돌아가도 중복이 없다
          if (!seenStatus && NOT_AVAILABLE.test(brief(error, 400))) throw new DirectUnavailableError(brief(error));
          // 이미 Agent가 돌고 있어 큐로 돌아가면 같은 질문이 두 번 실행된다. 읽기 실패는 일시적일 수 있어 몇 번은 더 본다
          if (++failures >= MAX_STATUS_FAILURES) throw new Error(`Agent 상태 확인 실패: ${brief(error)}`);
        }
        const status = String(state?.status ?? "").toLowerCase();
        if (/fail|error|cancel/.test(status)) throw new Error(`Agent 실패: ${state?.status}`);
        if (status === "completed") {
          const text = unwrapAnswer(String(state?.result ?? ""));
          if (!text) throw new Error("Agent 답이 비어 있습니다.");
          return { kind: text.includes(UNKNOWN_PHRASE) ? "unknown" : "answer", text };
        }
        const waited = now() - started;
        if (waited >= timeoutMs) throw new ChatTimeoutError(waited);
      }
    },
  };
}

/** 바로 부르기를 먼저 해 보고, 시작하지 못했을 때만 기존 큐 응답기로 돌아간다. 한 번 못 불렀으면 이 화면을 닫을 때까지 큐만 쓴다.
 *  큐도 쓰지 못했으면(목록 없음 404 등, J74) 큐는 다시 쓰지 않고, 다음 질문부터는 바로 부르기만 한 번씩 해 본다 */
export function createFallbackResponder(primary: ChatResponder, fallback: ChatResponder): ChatResponder {
  let unavailable = false;
  let queueMissing = false;
  return {
    id: primary.id,
    label: primary.label,
    async answer(request) {
      if (!unavailable || queueMissing) {
        try {
          return await primary.answer(request);
        } catch (error) {
          if (!(error instanceof DirectUnavailableError) || queueMissing) throw error;
          unavailable = true;
        }
      }
      try {
        return await fallback.answer(request);
      } catch (error) {
        if (error instanceof QueueUnavailableError) queueMissing = true;
        throw error;
      }
    },
  };
}

/** 앱이 쓸 응답기를 고른다. 플래그가 꺼져 있으면 큐 응답기를 그대로 돌려준다 */
export function selectChatResponder(enabled: boolean, direct: () => ChatResponder, queue: ChatResponder): ChatResponder {
  return enabled ? createFallbackResponder(direct(), queue) : queue;
}
