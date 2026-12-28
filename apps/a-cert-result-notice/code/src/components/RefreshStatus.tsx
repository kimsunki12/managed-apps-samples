// 「마지막 확인 n초 전」과 [새로고침] (J94). 자동 조회를 줄인 대신 사람이 바로 다시 읽을 수 있게 한다.
// 429로 자동 조회가 멈춘 동안에도 누르면 1번 읽는다. 읽는 중이거나 방금 눌렀으면(MANUAL_REFRESH_COOLDOWN_MS) 잠시 막는다.
import { useEffect, useState } from "react";
import { agoText, canManualRefresh } from "../domain/pollPlan";
import { throttleSignal } from "../domain/throttleSignal";

interface Props {
  /** 마지막으로 잘 읽은 시각. 아직 못 읽었으면 null */
  at: number | null;
  refreshing?: boolean;
  /** 지금 보이는 값이 이전 조회 내용이다(조회 오류) */
  stale?: boolean;
  onRefresh?: () => void;
  /** 부모가 이미 1초 시계를 돌리면 넘긴다. 없으면 여기서 돈다 */
  now?: number;
}

export function RefreshStatus({ at, refreshing = false, stale = false, onRefresh, now }: Props) {
  const [own, setOwn] = useState(() => Date.now());
  const [clickedAt, setClickedAt] = useState<number | null>(null);
  useEffect(() => {
    if (now !== undefined) return;
    const timer = setInterval(() => setOwn(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [now]);
  const current = now ?? own;
  const allowed = canManualRefresh({ loading: refreshing, lastClickAt: clickedAt, now: current });
  const state = stale ? " · 이전 조회 내용" : refreshing ? " · 확인 중" : throttleSignal.paused(current) ? " · 자동 확인 멈춤" : "";
  return <span className="refresh-state">{at ? `마지막 확인 ${agoText(current - at)}` : "첫 확인 대기"}{state}
    {onRefresh && <> <button type="button" className="btn-ghost-sm refresh-now" disabled={!allowed}
      onClick={() => { setClickedAt(Date.now()); onRefresh(); }}>{refreshing ? "확인 중…" : "새로고침"}</button></>}</span>;
}
