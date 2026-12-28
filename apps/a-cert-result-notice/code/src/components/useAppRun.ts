// 앱 내장 처리의 진행 화면이 쓰는 상태·동작 묶음. 판단은 모두 data/appRunProgress.ts(순수 함수)에 있고, 여기서는
// ① 이 탭의 처리 진행(appRunner)을 구독해 서버 기록과 합치고 ② 「이어서 처리」「현재 처리 취소」「대기에서 빼기」「확인」 동작을 부르고 ③ 처리 중·대기 중 탭 닫기 경고를 건다.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Snapshot } from "../data/sharepoint";
import { appRunModel, type AppRunModel, type ResumeProbe } from "../data/appRunProgress";
import type { AppRunner } from "../pipeline/appRunner";
import { gatedInterval, screenGate } from "../domain/pollPlan";

const NO_SUBSCRIBE = () => () => {};
const NO_LOGS: Snapshot["logs"] = [];
const PROBE_INTERVAL_MS = 10_000;

export interface AppRunControls {
  model: AppRunModel;
  resuming: boolean;
  /** 취소 확인 단계. 한 번 누르면 확인을 묻고, 확인해야 취소한다 */
  confirmingCancel: boolean;
  /** 취소를 요청했고 아직 이 Run이 끝난 것으로 보이지 않는다 */
  cancelling: boolean;
  actionError: string | null;
  resume: () => void;
  askCancel: () => void;
  keepRunning: () => void;
  confirmCancel: () => void;
  dismiss: () => void;
  /** 이 탭에서 동시 처리 차례를 기다리는 분야(회차 키 · 순서). 서버에는 아직 아무것도 없다 */
  queued: QueuedField[];
  /** 대기 중인 분야를 시작 전에 뺀다(서버 호출 없음). 키를 주지 않으면 지금 보는 회차 */
  unqueue: (batchKey?: string) => void;
}

export interface QueuedField { batchKey: string; position: number }

// 대기 목록을 문자열로 바꿔 구독 값이 매번 새 배열이 되지 않게 한다
const queuedSignature = (runner: AppRunner): string => JSON.stringify(runner.views()
  .filter(view => view.phase === "queued")
  .map(view => ({ batchKey: view.batchKey, position: view.position ?? 0 }))
  .sort((a, b) => a.position - b.position));

interface Args {
  appRunner?: AppRunner;
  snapshot: Snapshot | null;
  readError: boolean;
  /** 서버 상태를 지금 다시 읽는다(처리 시작·끝, 취소·이어하기 직후) */
  onRefresh?: () => void;
}

const message = (error: unknown): string => error instanceof Error ? error.message : String(error);

export function useAppRun({ appRunner, snapshot, readError, onRefresh }: Args): AppRunControls {
  const batchKey = snapshot?.batch.id ?? "";
  const view = useSyncExternalStore(
    appRunner ? appRunner.subscribe : NO_SUBSCRIBE,
    () => appRunner?.viewOf(batchKey),
  );
  const busy = useSyncExternalStore(appRunner ? appRunner.subscribe : NO_SUBSCRIBE, () => appRunner?.busy() ?? false);
  const queuedText = useSyncExternalStore(appRunner ? appRunner.subscribe : NO_SUBSCRIBE, () => appRunner ? queuedSignature(appRunner) : "[]");
  const queued = useMemo(() => JSON.parse(queuedText) as QueuedField[], [queuedText]);

  const run = snapshot?.run ?? null;
  const batch = snapshot?.batch ?? null;
  const logs = snapshot?.logs ?? NO_LOGS;
  const available = appRunner?.available ?? false;
  const unavailableReason = appRunner?.unavailableReason;
  const [probe, setProbe] = useState<ResumeProbe | null>(null);
  const model = useMemo(
    () => appRunModel({ batchKey, run, batch, logs, view, available, unavailableReason, readError, probe }),
    [batchKey, run, batch, logs, view, available, unavailableReason, readError, probe],
  );

  // 이 탭이 처리하지 않는 앱 처리가 서버에 열려 있으면 findResumable로 (1) 다른 탭이 지금 처리 중인지 (2) 공개만 남았는지를 물어본다.
  // 읽기만 하고, 해당 상태인 동안만 PROBE_INTERVAL_MS마다 다시 묻는다. 늦게 도착한 답은 model이 Run ID가 다르면 버린다.
  // 이 탭이 처리 중인 회차는 묻지 않는다(probeResumable이 거짓). 탭이 숨었거나 429로 멈춘 동안은 묻지 않고, 다시 열리면 1번 묻는다 (J94)
  const probing = model.probeResumable && !!appRunner;
  const probeRunId = run?.runId ?? "";
  useEffect(() => {
    if (!probing || !appRunner) { setProbe(null); return; }
    let live = true;
    const ask = () => {
      appRunner.findResumable(batchKey).then(found => {
        if (live) setProbe(found ? { runId: found.runId, lock: found.lock, publishPending: found.publishPending } : null);
      }, () => undefined);
    };
    ask();
    const stop = gatedInterval(ask, PROBE_INTERVAL_MS, screenGate);
    return () => { live = false; stop(); };
  }, [probing, appRunner, batchKey, probeRunId]);

  const [resuming, setResuming] = useState(false);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [cancelRequestedFor, setCancelRequestedFor] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // 회차를 바꾸면 앞 회차의 동작 결과는 지운다
  useEffect(() => { setConfirmingCancel(false); setCancelRequestedFor(null); setActionError(null); }, [batchKey]);
  useEffect(() => { if (!model.canCancel) setConfirmingCancel(false); }, [model.canCancel]);
  // 취소를 요청한 Run이 더 취소 대상이 아니게 되면(끝났거나 서버에 취소로 보이면) 요청 표시를 지운다
  useEffect(() => { if (cancelRequestedFor !== null && model.cancelRunId !== cancelRequestedFor) setCancelRequestedFor(null); }, [cancelRequestedFor, model.cancelRunId]);

  // onRefresh는 부모가 매번 새로 만들므로 효과의 의존값으로 두면 다시 읽기가 끝없이 반복된다 — 최신 값만 ref로 들고 있는다
  const refreshRef = useRef(onRefresh);
  useEffect(() => { refreshRef.current = onRefresh; });
  const refresh = useCallback(() => refreshRef.current?.(), []);

  // 이 탭의 처리가 시작되거나 끝날 때 1번 읽는 일은 지금 회차 조회(screens/useAppModel.tsx)가 appRunner를 구독해 직접 한다 (J94)
  // — 여기서 단계(대기 → 시작 → 처리 중 → 끝)마다 전체 새로고침을 부르면 같은 읽기가 여러 번 겹친다

  // 이 탭이 처리하는 동안 탭을 닫거나 새로고침하면 처리가 멈추므로 경고한다
  useEffect(() => {
    if (!busy) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [busy]);

  const resume = useCallback(() => {
    if (!appRunner || resuming || !batchKey) return;
    setResuming(true); setActionError(null);
    appRunner.resume(batchKey)
      .catch(error => setActionError(message(error)))
      .finally(() => { setResuming(false); refresh(); });
  }, [appRunner, resuming, batchKey, refresh]);

  const cancelRunId = model.cancelRunId;
  const confirmCancel = useCallback(() => {
    if (!appRunner || !cancelRunId || !batchKey) return;
    setConfirmingCancel(false); setCancelRequestedFor(cancelRunId); setActionError(null);
    appRunner.cancel(batchKey, cancelRunId)
      .catch(error => { setCancelRequestedFor(null); setActionError(message(error)); })
      .finally(refresh);
  }, [appRunner, batchKey, cancelRunId, refresh]);

  return {
    model, resuming, confirmingCancel,
    cancelling: cancelRequestedFor !== null && cancelRequestedFor === cancelRunId,
    actionError,
    resume,
    askCancel: () => setConfirmingCancel(true),
    keepRunning: () => setConfirmingCancel(false),
    confirmCancel,
    dismiss: () => { if (appRunner && batchKey) appRunner.dismiss(batchKey); },
    queued,
    unqueue: (key = batchKey) => { if (appRunner && key) appRunner.unqueue(key); },
  };
}
