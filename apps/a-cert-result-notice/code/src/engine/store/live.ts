// 앱의 실제 SharePoint 연결: 커넥터 호출 세 가지를 sharepointTransport.ts에 끼우고 store를 만든다.
// SDK(@microsoft/managed-apps · generated/)를 부르므로 node --test에서는 읽을 수 없다. 시험은 sharepointTransport.ts의 SharePointCalls로 한다.
// 라이브 변경이 없는 읽기·쓰기 호출만 쓴다(기존 data/sharepoint.ts · roundDeleteLive.ts와 같은 호출).
import { getClient, type IOperationResult } from "@microsoft/managed-apps/data";
import dataSources from "../../../generated/dataSources";
import { SharePointService } from "../../../generated/services/SharePointService";
import type { SharePointHttpRequestBodyParameters } from "../../../generated/models/SharePointModel";
import { LIBRARY_ID, SITE_URL } from "../../data/environment";
import { ROOT, scopedUri } from "../../data/sharepoint";
import { sendWithRetry } from "../../domain/httpRetry";
import { throttleSignal } from "../../domain/throttleSignal";
import { createSharePointTransport, type SharePointCalls } from "./sharepointTransport";
import { createStore } from "./store";
import type { ResultStore, StoreOptions } from "./types";

const client = getClient(dataSources);
const reportThrottle = () => throttleSignal.report("sharepoint");
/** 파일·폴더 만들기는 429일 때만 기다렸다 다시 보낸다. 429는 커넥터가 요청을 넘기지 않고 돌려보낸 것이라 두 번 만들어지지 않는다.
 *  503 등 처리됐는지 모르는 실패는 다시 보내지 않는다. 옛 빌드는 여기서 429 한 번에 실행이 실패했다(CDX run 130 「폴더 생성 … 429」) */
const create429 = <T>(send: () => Promise<IOperationResult<T>>) => sendWithRetry({}, send, { kind: "create", onThrottle: reportThrottle });

function unwrap<T>(response: IOperationResult<T>, label: string): T {
  if (!response.success) throw new Error(`${label}: ${response.error?.message ?? "커넥터 요청 실패"}`);
  return response.data;
}

export const liveCalls: SharePointCalls = {
  /** 조절(429)·일시 불가(503)면 다시 보내도 되는 요청만 기다렸다 다시 보낸다 (domain/httpRetry.ts, data/sharepoint.ts http와 같은 규칙) */
  async http(request) {
    const parameters: SharePointHttpRequestBodyParameters = { method: request.method, uri: scopedUri(request.uri), headers: request.headers, ...(request.body === undefined ? {} : { body: request.body }) };
    const response = await sendWithRetry(parameters, () => client.executeAsync<{ dataset: string; parameters: SharePointHttpRequestBodyParameters }, unknown>({
      connectorOperation: { tableName: "sharepointonline", operationName: "HttpRequest", parameters: { dataset: SITE_URL, parameters } },
    }), { onThrottle: reportThrottle });
    return unwrap(response, `SharePoint ${request.method}`);
  },

  async createFolder(path) {
    return unwrap(await create429(() => SharePointService.CreateNewFolder(SITE_URL, LIBRARY_ID, { path })), `폴더 생성(${path})`);
  },

  async createFile(folderPath, name, body) {
    // 생성된 CreateFile 타입은 body를 string으로 적지만 SDK는 바이트를 그대로 받는다(data/sharepoint.ts의 원본 업로드와 같은 호출)
    const response = await create429(() => client.executeAsync<{ dataset: string; folderPath: string; name: string; body: Uint8Array }, unknown>({
      connectorOperation: { tableName: "sharepointonline", operationName: "CreateFile", parameters: { dataset: SITE_URL, folderPath, name, body } },
    }));
    return unwrap(response, `파일 저장(${name})`);
  },
};

/** 앱이 쓰는 SharePoint 결과 저장소. `/sites/.../CONTOSO` 아래 상대 경로(예: `2099-1/<실행ID>/result-index.json`)로 다룬다 */
export function createLiveStore(options: StoreOptions = {}): ResultStore {
  return createStore(createSharePointTransport(liveCalls, { root: ROOT }), options);
}
