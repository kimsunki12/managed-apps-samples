// 「② 파일이 다 왔는지 확인」과 「③ 처리 시작」: 올라온 원본 파일을 앱이 스스로 읽어 분야·차수별 도착 현황을 보여 준다(담당자가 SharePoint에 직접 올린 파일 포함).
// 처리 시작(J45)이 연결되어 있으면 담당자가 표를 확인하고 「처리 시작」 한 번으로 변환 → 확인표 검사 → 회차 만들기 → 처리 요청까지 잇는다.
// 연결이 없으면 읽기만 한다. 메일 발송은 여기서 시작하지 않는다.
import { useEffect, useState } from "react";
import "./intakeConfirm.css";
import { IntakeInboxTable, type ConvertControl, type ProcessStatus } from "./IntakeInboxTable";
import type { InboxSource } from "../domain/intakeInbox";
import { startProcessing, type StartDeps } from "../domain/intakeStart";
import { AUTO_LIMIT_NOTE } from "../domain/autoProcessSwitch";
import { useAutoProcess } from "./useAutoProcess";
import { RAW_SKILL_CONVERSION_ENABLED, startRawProcessing, type RawStartDeps } from "../domain/intakeRawStart";
import { activeRunProblems, type ActiveRuns } from "../domain/intakeActiveRuns";
import { UPLOAD_STEPS } from "../domain/uploadSteps";

/** 화면이 열려 있고 탭이 보이는 동안 폴더를 다시 읽는 간격(초). 429를 줄이려고 30초에서 늘렸다(J94) */
export const INBOX_REFRESH_SECONDS = 60;

export type ProcessWiring = Omit<StartDeps, "progress" | "existingKeys"> & {
  existingKeys(): ReadonlySet<string>;
  /** 처리 중이거나 검수를 기다리는 실행이 있는 분야. 표 표시와 시작 직전 확인에 쓴다. 읽기만 한다 */
  activeRuns?(): Promise<ActiveRuns>;
  onDone?(created: string[]): void;
  /** 원본 그대로 방식(J55)의 회차 만들기 · 처리 요청. RAW_SKILL_CONVERSION_ENABLED가 켜져 있을 때만 쓴다 */
  raw?: Pick<RawStartDeps, "sha256" | "createRawRun" | "app">;
  /** 시험에서 상수를 거치지 않고 방식을 정한다 */
  rawEnabled?: boolean;
};

export function InboxStatusPanel({ source, processing, reloadSignal }: { source: InboxSource; processing?: ProcessWiring; reloadSignal?: number }) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<ProcessStatus | null>(null);
  const [locked, setLocked] = useState<string | null>(null);
  const autoSwitch = useAutoProcess();
  const rawMode = !!processing?.raw && (processing.rawEnabled ?? RAW_SKILL_CONVERSION_ENABLED);
  const converter = processing?.converter;
  useEffect(() => {
    if (!converter || rawMode) return;
    let alive = true;
    void converter.unavailable().then(reason => { if (alive) setLocked(reason); }, () => { if (alive) setLocked("변환 기능을 확인하지 못했습니다."); });
    return () => { alive = false; };
  }, [converter, rawMode]);

  const convert: ConvertControl | undefined = processing ? {
    runner: null, busy, mode: "process", lockedReason: rawMode ? null : locked, status, existingKeys: processing.existingKeys, activeRuns: processing.activeRuns,
    raw: rawMode ? true : undefined,
    app: rawMode && processing.raw?.app ? true : undefined,
    start() {},
    process(round, table, keys) {
      if (busy) return;
      setBusy(true);
      setStatus({ message: "준비 중입니다.", problems: [], created: [], failed: [] });
      const progress = (message: string) => setStatus({ message, problems: [], created: [], failed: [] });
      const labelOf = (key: string) => table.rows.find(row => row.key === key)?.label ?? key;
      // 시작 직전에 실행 상태를 새로 읽어, 앱 없이 흐름이 먼저 만든 실행과 같은 회차가 겹치지 않게 한다. 읽지 못하면 막지 않는다(기존 같은 회차 검사는 그대로 남는다)
      const guard = async (): Promise<string[]> => {
        if (!processing.activeRuns) return [];
        try { return activeRunProblems(keys, await processing.activeRuns(), labelOf); } catch { return []; }
      };
      const begin = () => rawMode
        ? startRawProcessing(round, table, keys, { ...processing, ...processing.raw!, existingKeys: processing.existingKeys(), progress })
        : startProcessing(round, table, keys, { ...processing, existingKeys: processing.existingKeys(), progress });
      const run = guard().then(problems => (problems.length ? { status: "refused" as const, problems } : begin()));
      void run
        .then(outcome => {
          if (outcome.status === "refused") {
            const lock = outcome.problems.length === 1 && outcome.problems[0].startsWith("변환 기능");
            if (lock) setLocked(outcome.problems[0]);
            setStatus({ message: "처리를 시작하지 않았습니다. 회차는 만들지 않았습니다.", problems: outcome.problems, created: [], failed: [] });
          } else {
            setStatus({ message: outcome.failed.length ? "일부 분야는 처리를 요청하지 못했습니다." : "", problems: [], created: outcome.created, failed: outcome.failed });
            if (outcome.created.length) processing.onDone?.(outcome.created);
          }
        })
        .catch(error => setStatus({ message: "처리를 시작하지 못했습니다.", problems: [error instanceof Error ? error.message : String(error)], created: [], failed: [] }))
        .finally(() => setBusy(false));
    },
  } : undefined;

  return (
    <section className="panel-card ix-wrap" aria-label="파일이 다 왔는지 확인">
      <div className="ix-head">
        <div>
          <h2>{UPLOAD_STEPS.check.no} {UPLOAD_STEPS.check.title}</h2>
          <p className="ix-help">{UPLOAD_STEPS.check.help} 담당자가 SharePoint에 직접 올린 파일도 같은 표에 나타납니다.</p>
        </div>
      </div>
      {processing && autoSwitch.enabled && <p className="ix-note ix-warn auto-on-note" role="status"><b>자동 처리 켜짐</b> · 새 원본이 도착을 마치면 사람의 확인 없이 처리가 시작됩니다. {AUTO_LIMIT_NOTE}</p>}
      <IntakeInboxTable source={source} plan={null} autoRefreshSeconds={INBOX_REFRESH_SECONDS} convert={convert} reloadSignal={reloadSignal} />
    </section>
  );
}
