import { useEffect, useRef, useState } from "react";
import { startGroupPoll } from "./groupPoll";
import { loadSnapshot, type Snapshot } from "./sharepoint";
import { roundKeyOfId } from "../domain/roundView";
import { gatedTimers, screenGate } from "../domain/pollPlan";
import type { BatchRound } from "./store";

interface Args {
  /** 보고 있는 묶음 키. 미리보기 · 묶음이 아닌 화면이면 null */
  roundKey: string | null;
  /** 지금 분야 회차 키(App의 지금 회차 조회가 읽는다). 이 분야는 여기서 읽지 않는다 */
  activeKey: string;
  batches: readonly BatchRound[];
  /** 이미 읽어 둔 분야(키 → 값). 모두 있으면 첫 읽기를 잠깐 미룬다 */
  loaded: Readonly<Record<string, unknown>>;
  refreshTick: number;
  onLoaded: (batchKey: string, snapshot: Snapshot) => void;
  /** false면 읽지 않는다(② 처리 현황은 가벼운 읽기 useRoundSummaries를 쓴다). 기본은 읽는다 */
  enabled?: boolean;
  /** 이 탭이 처리 중인 분야인가. 그 분야는 주기적으로 읽지 않고 끝난 뒤 1번 읽는다 */
  isOwn?: (batchKey: string) => boolean;
}

/** 같은 묶음의 다른 분야 회차를 주기적으로 읽는다. 돌려주는 값은 읽기가 실패한 분야(키 → 사유).
 *  탭이 숨었거나 429로 멈춘 동안은 읽지 않고, 다시 열리면 1번 읽는다 (J94) */
export function useGroupSnapshots({ roundKey, activeKey, batches, loaded, refreshTick, onLoaded, enabled = true, isOwn }: Args): Record<string, string> {
  const [failures, setFailures] = useState<Record<string, string>>({});
  const latest = useRef({ batches, loaded, onLoaded, activeKey, isOwn });
  latest.current = { batches, loaded, onLoaded, activeKey, isOwn };
  const othersOf = (all: readonly BatchRound[]) => (roundKey ? all.filter(b => roundKeyOfId(b.id) === roundKey && b.id !== latest.current.activeKey) : []);
  const signature = othersOf(batches).map(b => b.id).sort().join("|");
  useEffect(() => {
    if (!roundKey || !signature || !enabled) { setFailures(previous => (Object.keys(previous).length ? {} : previous)); return; }
    const timers = gatedTimers(screenGate);
    return startGroupPoll<Snapshot>({
      roundKey,
      getOthers: () => othersOf(latest.current.batches),
      load: loadSnapshot,
      // 방금 지금 분야가 된 회차의 오래된 읽기 결과가 지금 분야 조회의 새 값을 덮어쓰지 않게 한다
      onLoaded: (key, snapshot) => { if (key !== latest.current.activeKey) latest.current.onLoaded(key, snapshot); },
      onFailures: next => setFailures(previous => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next)),
      isLoaded: key => !!latest.current.loaded[key],
      isOwn: key => !!latest.current.isOwn?.(key),
      initialDelayMs: othersOf(latest.current.batches).every(b => latest.current.loaded[b.id]) ? 3000 : 0,
      schedule: timers.schedule,
      cancel: timers.cancel,
    });
  }, [roundKey, activeKey, signature, refreshTick, enabled]);
  return failures;
}
