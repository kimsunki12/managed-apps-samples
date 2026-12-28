// ① 자료 올리기. 회차와 분야는 올린 파일 이름(Monito 파일의 「N차수」)으로 정해지므로 이 화면은 위쪽 회차 선택이나 회차 머리표시를 쓰지 않는다(App.tsx가 이 탭에서 숨긴다).
// 위에서부터: 끌어다 놓는 칸 하나(UploadDrop) → 올라온 파일을 회차별 카드로(RoundCards, 볼 회차를 고르면 그 회차만 읽고, 준비된 분야만 확인 후 시작) → 「고급」 접힘(자세한 도착 현황 · 자동 처리).
// 파일 검사 · 회차 인식 · 처리 시작 보호 · 같은 회차 중복 막기는 예전과 같은 domain 함수를 그대로 쓴다. 위치와 모양만 바꿨다.
import { useState } from "react";
import { CRITERIA, loadActiveRuns, readSourceFile, summaryReaders } from "../data/sharepoint";
import { readRoundSummary } from "../data/roundSummary";
import { needsTally } from "../domain/statusBoard";
import { InputChecklist } from "../components/InputChecklist";
import { APP_INTAKE_LOCKED_REASON, appIntake, appRunner } from "../pipeline/appProcessing";
import { START_MAX_SOURCE_BYTES } from "../pipeline/startRequest";
import { EMPTY_ROUNDS_MESSAGE, showEmptyRounds } from "../domain/uploadSteps";
import { ownRunOf } from "../domain/pollPlan";
import { IntakeConfirmPanel } from "../components/IntakeConfirmPanel";
import { InboxStatusPanel, type ProcessWiring } from "../components/InboxStatusPanel";
import { useAutoProcess } from "../components/useAutoProcess";
import { UploadDrop } from "./upload/UploadDrop";
import { RoundCards } from "./upload/RoundCards";
import { INTAKE_ENABLED, SHAREPOINT_INBOX, BROWSER_CONVERTER } from "./useAppModel";
import type { ScreenProps } from "./contract";
import "./upload/upload.css";

// 회차 카드의 분야 상태: 묶음마다 목록 질의 몇 번으로 읽는다(분야마다 전체 조회하지 않음, 결과 파일은 읽지 않음, J94)
const loadRoundStatus = (roundKey: string, keys: readonly string[]) => readRoundSummary(roundKey, keys, { ...summaryReaders, needsTally });

export function UploadScreen({ m }: ScreenProps) {
  const { batches, catalogError, catalogLoaded, setNotice, setRefreshTick, inboxTick, reloadInbox, preview, createFromIntake, processFromInbox, queueFromInbox, startInApp, showProgressOf, snaps, groupFailures } = m;
  // 방금 올린 회차. 회차 카드가 그 회차를 펼쳐 읽는다(J99)
  const [focus, setFocus] = useState<{ rounds: string[] } | null>(null);
  // 「고급」의 자세한 도착 현황은 한 번 펼쳤거나 자동 처리가 켜져 있을 때만 그린다. 접어 둔 채로는 따로 회차를 읽지 않는다(J99)
  const [advancedUsed, setAdvancedUsed] = useState(false);
  const autoSwitch = useAutoProcess();
  const inboxPanelShown = advancedUsed || autoSwitch.enabled;
  // 회차별 카드와 「고급」의 자세한 도착 현황이 같은 시작 규칙을 쓰도록 한 번만 만든다
  const processing: ProcessWiring | undefined = catalogError ? undefined : {
    converter: BROWSER_CONVERTER, readFile: ref => ref.path ? readSourceFile(ref.path, ref.name) : Promise.reject(new Error(`파일 위치를 알 수 없습니다(${ref.name}).`)), appCriteria: CRITERIA,
    existingKeys: () => new Set(appRunner.available ? batches.filter(b => b.activeRunId).map(b => b.id) : batches.map(b => b.id)),
    createRun: processFromInbox, activeRuns: loadActiveRuns,
    raw: {
      sha256: async bytes => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource)), b => b.toString(16).padStart(2, "0")).join(""),
      createRawRun: appRunner.available ? startInApp : queueFromInbox,
      app: appRunner.available ? { maxFileBytes: START_MAX_SOURCE_BYTES - 1 } : undefined,
    },
    onDone: () => setRefreshTick(t => t + 1),
  };
  return <main className="page-wrap pipeline-page upload-page up-page no-print">
    <div className="page-header"><div><div className="eyebrow">① 자료 올리기</div><h1>자료 올리기</h1>
      <p>받은 파일을 그대로 끌어다 놓으세요. 회차와 분야는 파일 이름으로 알아서 나눕니다. 지금 보고 있는 회차와 상관없습니다. 처리를 시작하면 그 회차의 「처리 현황」으로 넘어갑니다.</p></div>
    </div>
    {catalogLoaded && showEmptyRounds(batches.length, catalogError) && <p className="empty-rounds" role="status">{EMPTY_ROUNDS_MESSAGE}</p>}
    <UploadDrop store={appIntake().store} readOnlyReason={APP_INTAKE_LOCKED_REASON} onChanged={rounds => { if (rounds?.length) setFocus({ rounds }); reloadInbox(); }} />
    {/* 회차 카드는 올린 파일 이름으로 회차를 정하므로, 위 회차 선택이 읽기 전용 샘플이어도(실제 회차가 하나도 없을 때도) 시작과 상태 읽기를 막지 않는다 */}
    {!INTAKE_ENABLED && <RoundCards source={SHAREPOINT_INBOX} processing={processing} reloadSignal={inboxTick} focus={focus}
      onStarted={keys => { if (keys[0]) showProgressOf(keys[0]); }}
      batches={batches} loadStatus={loadRoundStatus} known={preview ? undefined : snaps} knownFailures={preview ? undefined : groupFailures}
      ownProcessing={key => ownRunOf(appRunner.viewOf(key)).active} />}
    <details className="up-advanced" onToggle={event => { if (event.currentTarget.open) setAdvancedUsed(true); }}>
      <summary>고급 · 자세한 도착 현황과 자동 처리</summary>
      <p className="up-muted">파일마다 도착 상태를 자세히 보거나, 분야를 하나씩 골라 시작하거나, 파일이 다 오면 저절로 시작하는 자동 처리를 켜고 끌 때 엽니다. 테스트 파일 올리기 · 직접 올리기는 「관리」에 있습니다.</p>
      {!INTAKE_ENABLED && inboxPanelShown && <InboxStatusPanel source={SHAREPOINT_INBOX} processing={processing} reloadSignal={inboxTick} />}
      {INTAKE_ENABLED && <IntakeConfirmPanel appCriteria={CRITERIA} existingKeys={new Set(batches.map(b => b.id))}
        inbox={preview ? undefined : SHAREPOINT_INBOX}
        converter={preview ? undefined : null}
        create={preview || !!catalogError ? null : createFromIntake}
        writeBlockedReason={preview ? "읽기 전용 샘플에서는 회차를 만들 수 없습니다. 실제 회차 화면에서 여세요." : "서버 조회 오류를 해결한 뒤 확정할 수 있습니다."}
        onCreated={keys => setNotice(`원본 확인에서 회차 ${keys.length}개를 만들었습니다. 회차 목록에서 골라 원본을 처리하세요.`)} />}
    </details>
    <details className="up-advanced up-help">
      <summary>어떤 파일을 올리나요?</summary>
      <InputChecklist />
    </details>
  </main>;
}
