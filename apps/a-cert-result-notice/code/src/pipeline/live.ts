// 앱 번들에서만 불러오는 실제 연결: 저장소(ResultStore) · Run 기록(RunLedger) · 에이전트 호출을 처음 쓸 때 한 번 만든다.
// SDK(@microsoft/managed-apps · generated/)를 부르므로 node --test에서는 읽을 수 없다. 시험은 tests/support/pipelineFakes.ts의 모의를 쓴다.
import { agentTransport } from "../data/chatAgentLive";
import { ROOT, readSourceFile } from "../data/sharepoint";
import { createSharePointRunLedger } from "../engine/run/sharepointLedger";
import type { RunLedger } from "../engine/run/types";
import { createLiveStore } from "../engine/store/live";
import type { ResultStore } from "../engine/store/types";
import { createAgentCaller, type AgentCaller } from "./diagnosis.ts";
import { sha256Hex } from "./hash.ts";
import type { BaseDeps } from "./appRunner.ts";
import type { ComputeEngine } from "./ports.ts";

/**
 * 진단 전용으로 전환할 기존 「Contoso 인증제 처리」 에이전트의 스키마 이름(설계 §6 라이브 변경 목록).
 * 흐름 정의에 적힌 이름이라 후보이며, 라이브 스키마 이름은 Studio에서 확인해야 한다 [확인 못 함].
 * 확인 전에는 `APP_PROCESSING_LIVE_CONFIRMED=false`라 이 값으로 부르지 않는다. 에이전트가 없거나 이름이 다르면 `unavailable`로 끝나고
 * 처리는 「일시 중단」으로 멈춰 이어서 할 수 있다.
 */
export const DIAGNOSIS_AGENT_ID = "contoso_CertificationOperations";

let store: ResultStore | undefined;
let ledger: RunLedger | undefined;
let caller: AgentCaller | undefined;

export const liveStore = (): ResultStore => (store ??= createLiveStore());
export const liveLedger = (): RunLedger => (ledger ??= createSharePointRunLedger());
export const liveCaller = (): AgentCaller => (caller ??= createAgentCaller({ transport: agentTransport, agentId: DIAGNOSIS_AGENT_ID }));

/** 라이브에 연결된 처리 구성요소. 계산 엔진만 밖에서 받는다 */
export function liveDeps(engine: ComputeEngine): BaseDeps {
  return {
    store: liveStore(),
    ledger: liveLedger(),
    engine,
    caller: liveCaller(),
    sha256: sha256Hex,
    serverRoot: ROOT,
    readSource: path => readSourceFile(path, path.slice(path.lastIndexOf("/") + 1)),
  };
}
