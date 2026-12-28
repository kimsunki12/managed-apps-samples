import { useEffect, useRef, useState } from "react";
import { loadSpImage } from "../data/sp";

export function SpImage({ url, className }: { url: string; className?: string }) {
  const cv = useRef<HTMLCanvasElement>(null);
  const [st, setSt] = useState<"load" | "ok" | "err">("load");
  useEffect(() => {
    let dead = false;
    setSt("load");
    loadSpImage(url).then((bmp) => {
      const c = cv.current;
      if (dead || !c) return;
      const w = c.clientWidth || 120, h = c.clientHeight || 120, dpr = window.devicePixelRatio || 1;
      c.width = w * dpr; c.height = h * dpr;
      const s = Math.max(c.width / bmp.width, c.height / bmp.height);
      const dw = bmp.width * s, dh = bmp.height * s;
      c.getContext("2d")!.drawImage(bmp, (c.width - dw) / 2, (c.height - dh) / 2, dw, dh);
      setSt("ok");
    }).catch(() => { if (!dead) setSt("err"); });
    return () => { dead = true; };
  }, [url]);
  return (
    <div className={className} style={{ position: "relative", overflow: "hidden", padding: 0 }}>
      <canvas ref={cv} style={{ width: "100%", height: "100%", display: "block", opacity: st === "ok" ? 1 : 0 }} />
      {st !== "ok" && <div style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", color: "var(--mute)", fontSize: 12 }}>{st === "err" ? "불러오기 실패" : <span className="spin" />}</div>}
    </div>
  );
}
