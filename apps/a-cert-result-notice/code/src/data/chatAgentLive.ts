// 대시보드 「AI 질문」 바로 부르기에 Agents 커넥터(agentnode)를 붙인다 (절차는 chatAgent.ts)
// 상태 조회(GetConversationStatus)는 커넥터가 내부 동작으로 숨겨 코드 생성기가 만들지 않는다. 그래서 데이터 원본 표를 여기서 직접 적는다
// 생성물(generated/)은 데이터 원본을 다시 붙일 때 덮어써지므로 건드리지 않고, 같은 이름이 생성되어도 이 표가 우선한다
import { getClient, type IOperationResult } from "@microsoft/managed-apps/data";
import dataSources from "../../generated/dataSources";
import type { AgentStatus, AgentTransport } from "./chatAgent";

const AGENTNODE = {
  tableId: "",
  version: "",
  primaryKey: "",
  dataSourceType: "Connector",
  apis: {
    InvokeAgent: {
      path: "/{connectionId}/powerautomate/agentnodes/conversations",
      method: "POST",
      parameters: [
        { name: "connectionId", in: "path", required: true, type: "string" },
        { name: "body", in: "body", required: true, type: "object" },
      ],
      responseInfo: { "201": { type: "object" }, default: { type: "void" } },
    },
    GetConversationStatus: {
      path: "/{connectionId}/powerautomate/agentnodes/conversations/{conversationId}",
      method: "GET",
      parameters: [
        { name: "connectionId", in: "path", required: true, type: "string" },
        { name: "conversationId", in: "path", required: true, type: "string" },
      ],
      responseInfo: { "200": { type: "object" }, "202": { type: "object" }, default: { type: "void" } },
    },
  },
};

let cached: ReturnType<typeof getClient> | undefined;
// 처음 부를 때 만든다: 바로 부르기를 끈 채로는 이 파일이 아무것도 하지 않는다
const client = () => (cached ??= getClient({ ...dataSources, agentnode: AGENTNODE } as unknown as typeof dataSources));

function fail(what: string, result: IOperationResult<unknown>): never {
  throw new Error(`${what}: ${result.error?.message ?? "커넥터 요청 실패"}`);
}

export const agentTransport: AgentTransport = {
  async start({ agentId, prompt }) {
    const result: IOperationResult<{ conversationId?: string }> = await client().executeAsync<{ body: Record<string, unknown> }, { conversationId?: string }>({
      // 답이 막히면 연결 주인에게 메일을 보내는 기능은 끈다. 질문 한 번에 메일이 나가면 안 된다
      connectorOperation: { tableName: "agentnode", operationName: "InvokeAgent", parameters: { body: { agentId, prompt, isHitlEscalationEnabled: false } } },
    });
    if (!result.success) fail("Agent 시작", result);
    return { conversationId: String(result.data?.conversationId ?? "") };
  },
  async status(conversationId) {
    const result: IOperationResult<AgentStatus> = await client().executeAsync<{ conversationId: string }, AgentStatus>({
      connectorOperation: { tableName: "agentnode", operationName: "GetConversationStatus", parameters: { conversationId } },
    });
    if (!result.success) fail("Agent 상태 확인", result);
    return result.data ?? {};
  },
};
