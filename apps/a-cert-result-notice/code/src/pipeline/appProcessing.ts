// 앱이 쓰는 처리 구성의 단일 지점: 엔진이 있으면 실제 연결(live.ts)로 처리기를 만들고, 없으면 사용할 수 없는 처리기를 만든다.
// SDK를 부르는 live.ts를 거치므로 node --test에서는 불러올 수 없다(시험은 appRunner.ts · intakeFacade.ts를 모의 저장소로 직접 만든다).
// 화면이 쓰는 것: appRunner(처리 · 진행 · 취소 · 이어하기), appIntake()(업로드 · 원천 정리), 처리 시작 입력은 startRequest.ts의 toStartRequest.
import { CRITERIA } from "../data/sharepoint";
import { throttleSignal } from "../domain/throttleSignal.ts";
import { createAppRunner, type AppRunner } from "./appRunner.ts";
import { createConcurrencyLimit, readLimitOverride } from "./concurrency.ts";
import { createAppEngine } from "./engine.ts";
import { createAppIntake, type AppIntake } from "./intakeFacade.ts";
import { liveDeps, liveLedger, liveStore } from "./live";

/**
 * 앱 안 처리를 켜는 스위치. 변환 · 채점 · 산출물 엔진은 모두 들어와 있지만, 저장소(CreateFile 덮어쓰기 · 이름 바꾸기 · 쓰기 크기 한도)와
 * 진단 에이전트는 라이브에서 확인하기 전이라 꺼 둔다. CDX 첫 시험에서 설계 §6의 확인 항목을 통과한 뒤에만 true로 바꾼다.
 * 꺼져 있는 동안 화면의 「처리 시작」은 기존 처리 요청 경로를 쓴다.
 */
export const APP_PROCESSING_LIVE_CONFIRMED = false;

export const APP_PROCESSING_NOT_CONFIRMED = "앱 안 처리는 준비됐지만 실제 환경(저장소 쓰기 · 진단 에이전트) 확인 전이라 꺼져 있습니다. 지금은 기존 처리 흐름으로 요청합니다.";

/** 원천 파일 올리기 · 자동 정리(SharePoint 쓰기: CreateFile · 이름 바꾸기)도 같은 스위치로 잠근다. 잠겨 있는 동안 화면은 아무것도 쓰지 않는다 */
export const APP_INTAKE_LOCKED_REASON: string | null = APP_PROCESSING_LIVE_CONFIRMED
  ? null
  : "원천 파일 올리기와 자동 정리는 실제 환경(SharePoint 쓰기) 확인 전이라 꺼져 있습니다. 지금은 SharePoint 원천 폴더에 직접 올리면 기존 정리 흐름이 폴더를 정리합니다.";

const engine = createAppEngine(CRITERIA);

// 동시 처리 상한: 측정용 저장값(1~4)이 있으면 그 값, 없으면 4. SharePoint · AI 429 신호를 받아 줄였다가 3분 동안 없으면 되돌린다
const limiter = createConcurrencyLimit({
  max: readLimitOverride(typeof window === "undefined" ? null : window.localStorage),
  signal: throttleSignal,
});

export const appRunner: AppRunner = createAppRunner({
  build: () => (APP_PROCESSING_LIVE_CONFIRMED ? liveDeps(engine) : null),
  unavailableReason: APP_PROCESSING_LIVE_CONFIRMED ? undefined : APP_PROCESSING_NOT_CONFIRMED,
  ledger: {
    cancel: (runId, actor) => liveLedger().cancel(runId, actor),
    findResumable: batchKey => liveLedger().findResumable(batchKey),
  },
  limiter,
  throttle: throttleSignal,
  log: line => console.info(line),
});

let intake: AppIntake | undefined;
/** 처음 부를 때 한 번 만든다(실제 저장소 연결은 이때 만들어진다) */
export const appIntake = (): AppIntake => (intake ??= createAppIntake(liveStore()));
