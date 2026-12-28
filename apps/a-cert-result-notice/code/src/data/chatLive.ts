// 대시보드 「AI 질문」 실제 응답기에 SharePoint 커넥터를 붙인다 (큐 절차는 chatQueue.ts)
import { getClient, type IOperationResult } from "@microsoft/managed-apps/data";
import dataSources from "../../generated/dataSources";
import type { SharePointHttpRequestBodyParameters } from "../../generated/models/SharePointModel";
import { SITE_URL } from "./environment";
import { unwrapResponse } from "../domain/noticePlan";
import { createQueueResponder, type ChatHttp } from "./chatQueue";
import { DIRECT_AGENT_ENABLED, createAgentResponder, selectChatResponder } from "./chatAgent";
import { agentTransport } from "./chatAgentLive";

const client = getClient(dataSources);

const http: ChatHttp = async (parameters) => {
  const response: IOperationResult<unknown> = await client.executeAsync<{ dataset: string; parameters: SharePointHttpRequestBodyParameters }, unknown>({
    connectorOperation: { tableName: "sharepointonline", operationName: "HttpRequest", parameters: { dataset: SITE_URL, parameters } },
  });
  if (!response.success) throw new Error(`SharePoint: ${response.error?.message ?? "커넥터 요청 실패"}`);
  return unwrapResponse(response.data);
};

// DIRECT_AGENT_ENABLED(chatAgent.ts)가 꺼져 있으면 지금까지처럼 행 큐만 쓴다. 켜면 Agent를 바로 부르고, 시작하지 못할 때만 큐로 돌아간다
export const liveChatResponder = selectChatResponder(DIRECT_AGENT_ENABLED, () => createAgentResponder({ transport: agentTransport }), createQueueResponder({ http }));
