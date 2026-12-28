// 회차 삭제의 실제 연결: 커넥터 HttpRequest를 data/roundDelete.ts에 끼운다. 화면은 이 두 함수만 쓴다
import { getClient, type IOperationResult } from "@microsoft/managed-apps/data";
import dataSources from "../../generated/dataSources";
import type { SharePointHttpRequestBodyParameters } from "../../generated/models/SharePointModel";
import { SITE_URL } from "./environment";
import { ROOT, loadKnownTestMailboxes, scopedUri } from "./sharepoint";
import { unwrapResponse, type Row } from "../domain/noticePlan";
import { deleteRound, surveyRound, type RoundDeleteEnv, type RoundSurvey } from "./roundDelete";
import type { DeleteOutcome } from "../domain/roundDelete";

const client = getClient(dataSources);

async function http(parameters: SharePointHttpRequestBodyParameters): Promise<Row> {
  const response: IOperationResult<unknown> = await client.executeAsync<{ dataset: string; parameters: SharePointHttpRequestBodyParameters }, unknown>({
    connectorOperation: { tableName: "sharepointonline", operationName: "HttpRequest", parameters: { dataset: SITE_URL, parameters: { ...parameters, uri: scopedUri(parameters.uri) } } },
  });
  if (!response.success) throw new Error(`SharePoint: ${response.error?.message ?? "커넥터 요청 실패"}`);
  return unwrapResponse(response.data);
}

// 테스트 발송 구분에는 앱 기본값과 「관리」 탭 저장 이력의 모든 테스트 사서함을 쓴다 (설정을 바꾼 뒤에도 예전 테스트 사서함 발송을 실제 발송으로 보지 않게). 이력을 못 읽으면 조사 · 삭제를 시작하지 않는다
const env = async (): Promise<RoundDeleteEnv> => ({ http, root: ROOT, testMailboxes: await loadKnownTestMailboxes() });

export const surveyRoundLive = async (key: string, onProgress?: (message: string) => void): Promise<RoundSurvey> => surveyRound(await env(), key, { checkFolders: true, onProgress });
export const deleteRoundLive = async (key: string, typedKey: string, onProgress?: (message: string) => void): Promise<DeleteOutcome> => deleteRound(await env(), key, typedKey, { onProgress });
