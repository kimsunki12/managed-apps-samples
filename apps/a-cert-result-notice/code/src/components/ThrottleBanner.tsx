// 429 안내 띠 (J94): 「요청이 많아 잠시 멈췄습니다」. 멈춤이 끝나면 저절로 사라지고, 화면 조회가 1번 다시 읽는다.
// 처리 요청은 이 멈춤과 상관없이 sendWithRetry가 전처럼 다시 보낸다.
import { useEffect, useState } from "react";
import { THROTTLE_TITLE, canManualRefresh, throttleDetail } from "../domain/pollPlan";
import { throttleSignal } from "../domain/throttleSignal";

export function ThrottleBanner({ onRefresh }: { onRefresh: () => void }) {
  const [until, setUntil] = useState(() => throttleSignal.pausedUntil());
  const [now, setNow] = useState(() => Date.now());
  const [clickedAt, setClickedAt] = useState<number | null>(null);
  useEffect(() => throttleSignal.subscribe(event => { setNow(Date.now()); setUntil(event.pausedUntil); }), []);
  useEffect(() => {
    if (!until) return;
    const timer = setInterval(() => {
      const at = Date.now();
      setNow(at);
      if (at >= until) setUntil(0);
    }, 1000);
    return () => clearInterval(timer);
  }, [until]);
  if (!until || now >= until) return null;
  const allowed = canManualRefresh({ loading: false, lastClickAt: clickedAt, now });
  return <p role="status" className="runtime-throttle"><b>{THROTTLE_TITLE}</b> · {throttleDetail(until - now)}{" "}
    <button type="button" className="btn-ghost-sm" disabled={!allowed} onClick={() => { setClickedAt(Date.now()); onRefresh(); }}>새로고침</button></p>;
}
