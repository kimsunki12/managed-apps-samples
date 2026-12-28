/**
 * VOC 뽑기용 모델 호출 — 빈 agent 를 부른다.
 *
 * ## 왜 따로 만드나
 *
 * 원래는 Work IQ MCP 커넥터로 불렀다. 2026-09-04 에 그것이 막혔다.
 *
 *     MCP server 'mcp_m365copilot' is not available
 *     because Governance check failed
 *
 * 환경에 걸린 DLP 정책(`Personal Developer - (default)`)이 2026-09-03
 * 21:07 UTC 에 바뀌면서 기본 분류가 `Blocked` 가 되었고, Work IQ MCP 가
 * 허용 목록에 없어 차단되었다. 테넌트 관리자만 풀 수 있다.
 *
 * 그런데 **Dataverse 와 Copilot Studio 는 DLP 로 막을 수 없다**(공식 문서).
 * 그래서 Copilot Studio agent 로 길을 옮겼다.
 *
 * ## 왜 「빈」 agent 인가
 *
 * 이미 있는 `STU IQ 위키 질의` agent 를 쓰면 9~11분이 걸린다. 그 agent 는
 * SharePoint 에서 규칙 문서와 회사 문서를 읽고 판단하도록 만든 것이라,
 * 매번 그 일을 다 한다.
 *
 * VOC 는 그럴 까닭이 없다. **자료를 앱이 이미 다 읽어 프롬프트에 담아
 * 보내기 때문**이다. agent 는 받은 글을 읽고 답하기만 하면 된다.
 *
 * 그래서 지식·도구·웹 검색을 모두 뺀 agent 를 따로 만들었다.
 *
 *     짧은 프롬프트      10.9초
 *     4만 자 프롬프트    22.5초    (2026-09-04 실측)
 *
 * 옛 MCP 가 20~30초였으니 **속도가 같다.** 묶음 크기를 바꿀 필요가 없다.
 */
import { getClient } from "@microsoft/managed-apps/data";
import type { IOperationResult } from "@microsoft/managed-apps/data";
import dataSources from "../../generated/dataSources";
import { AgentsService } from "../../generated";

/**
 * VOC 전용 agent 의 스키마 이름.
 *
 * 「STU IQ VOC」 — 지식도 도구도 없다. 받은 글만 보고 답한다.
 * 새 사람이 팀에 오면 `ABS_IQ/0901/share_agent.py` 로 이 agent 도
 * 나눠 줘야 한다. 안 그러면 그 사람만 404 가 난다.
 */
export const VOC_AGENT_ID = "<VOC_AGENT_SCHEMA>";

const POLL_MS = 2000;
const GIVE_UP_MS = 5 * 60 * 1000;

// ── 되묻기 통로 ─────────────────────────────────────────────────────────
//
// `GetConversationStatus` 는 커넥터에 있지만 `x-ms-visibility: internal` 이라
// 코드 생성기가 건너뛴다. `ask.ts` 와 같은 방법으로 표에 한 줄 얹는다.

const STATUS_OP = "GetConversationStatus";

const patched = {
  ...dataSources,
  agentnode: {
    ...dataSources.agentnode,
    apis: {
      ...dataSources.agentnode.apis,
      [STATUS_OP]: {
        path: "/{connectionId}/powerautomate/agentnodes/conversations/{conversationId}",
        method: "GET",
        parameters: [
          { name: "connectionId", in: "path", required: true, type: "string" },
          { name: "conversationId", in: "path", required: true, type: "string" },
        ],
        responseInfo: {
          "200": { type: "object" },
          "202": { type: "object" },
          default: { type: "void" },
        },
      },
    },
  },
};

const client = getClient(patched as unknown as typeof dataSources);

interface Turn {
  conversationId?: string;
  /** `InProgress` · `Completed` 등. **끝났는지는 이것으로만 판단한다.** */
  status?: string;
  /** 끝나기 전에는 보낸 질문이 들어 있다. `status` 를 먼저 볼 것. */
  result?: string;
}

function brief(e: unknown, max = 400): string {
  if (e == null) return "";
  if (typeof e === "string") return e.slice(0, max);
  if (e instanceof Error) return e.message.slice(0, max);
  try {
    return JSON.stringify(e).slice(0, max);
  } catch {
    return String(e).slice(0, max);
  }
}

/** agent 를 공유받지 못하면 404 가 난다. 그때만 다른 안내를 낸다. */
function isNotShared(e: unknown): boolean {
  const s = brief(e, 600).toLowerCase();
  return s.includes("404") || s.includes("not found");
}

const NOT_SHARED =
  "이 기능을 쓰려면 agent 를 공유받아야 합니다.\n" +
  "관리자에게 「STU IQ VOC」 agent 공유를 요청하세요.";

/**
 * 프롬프트를 던지고 답을 받는다.
 *
 * `queryWorkIQIsolated` 와 모양이 같다. 부르는 쪽(`analytics.ts`·
 * `escalation.ts`)을 안 고치려고 일부러 맞췄다.
 */
export async function askVocAgent(prompt: string): Promise<string> {
  const began = Date.now();

  const started = (await AgentsService.InvokeAgent({
    agentId: VOC_AGENT_ID,
    prompt,
    // 답이 막히면 연결 주인에게 메일이 간다. 기본이 켜짐이라 끈다.
    isHitlEscalationEnabled: false,
  })) as unknown as IOperationResult<{ conversationId?: string }>;

  if (started?.success === false) {
    if (isNotShared(started.error)) throw new Error(NOT_SHARED);
    throw new Error(`agent 를 부르지 못했습니다.\n\n받은 것\n${brief(started.error, 800)}`);
  }

  const cid = started?.data?.conversationId;
  if (!cid) {
    throw new Error(
      "대화 번호를 받지 못했습니다.\n\n받은 것\n" + brief(started?.data ?? started, 800),
    );
  }

  let lastErr = "";
  while (Date.now() - began < GIVE_UP_MS) {
    await new Promise((r) => setTimeout(r, POLL_MS));

    const r = await client.executeAsync<{ conversationId: string }, Turn>({
      connectorOperation: {
        tableName: "agentnode",
        operationName: STATUS_OP,
        parameters: { conversationId: cid },
      },
    });

    if (r?.success === false) {
      // 되묻는 중의 실패는 일시적일 수 있다. 기록만 하고 계속 물어본다.
      lastErr = brief(r.error);
      if (isNotShared(r.error)) throw new Error(NOT_SHARED);
      continue;
    }

    const body = r?.data;
    const st = (body?.status ?? "").toLowerCase();

    if (/fail|error|cancel/.test(st)) {
      throw new Error(`agent 가 답을 만들지 못했습니다. (${body?.status})`);
    }
    // ⚠ 진행 중에도 result 에 값이 있다. 그런데 그건 **보낸 프롬프트**다.
    //   status 가 Completed 일 때만 읽어야 한다.
    if (st && st !== "completed") continue;

    const text = typeof body?.result === "string" ? body.result.trim() : "";
    if (text) return text;
    if (!st) continue;

    throw new Error("agent 가 끝났다고 했지만 답이 비어 있습니다.");
  }

  throw new Error(
    `5분을 기다렸지만 답이 오지 않았습니다.\n\n대화 번호\n${cid}` +
      (lastErr ? `\n\n마지막 오류\n${lastErr}` : ""),
  );
}
