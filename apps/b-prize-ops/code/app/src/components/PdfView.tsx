import { useEffect, useRef, useState } from "react";
import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export function PdfView({ load, deps }: { load: () => Promise<Uint8Array>; deps: unknown[] }) {
  const box = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"load" | "ok" | "err">("load");
  const [msg, setMsg] = useState("");
  const [pages, setPages] = useState(0);

  useEffect(() => {
    let dead = false;
    const host = box.current;
    if (!host) return;
    host.innerHTML = "";
    setState("load");
    (async () => {
      try {
        const data = await load();
        const doc = await pdfjs.getDocument({ data }).promise;
        if (dead) return;
        setPages(doc.numPages);
        const w = host.clientWidth || 800;
        for (let i = 1; i <= doc.numPages && !dead; i++) {
          const page = await doc.getPage(i);
          const base = page.getViewport({ scale: 1 });
          const scale = w / base.width;
          const dpr = window.devicePixelRatio || 1;
          const vp = page.getViewport({ scale: scale * dpr });
          const c = document.createElement("canvas");
          c.width = vp.width;
          c.height = vp.height;
          c.style.width = `${w}px`;
          c.style.height = `${vp.height / dpr}px`;
          host.appendChild(c);
          await page.render({ canvas: c, viewport: vp }).promise;
          if (i === 1 && !dead) setState("ok");
        }
      } catch (err) {
        if (!dead) { setMsg(err instanceof Error ? err.message : String(err)); setState("err"); }
      }
    })();
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return (
    <div className="pdfv">
      {state === "load" && <div className="pdfv-st"><span className="spin" /> PDF 불러오는 중</div>}
      {state === "err" && <div className="pdfv-st">PDF를 표시하지 못했습니다 · {msg}</div>}
      {state === "ok" && pages > 1 && <div className="pdfv-pg">{pages}페이지</div>}
      <div ref={box} className="pdfv-pages" />
    </div>
  );
}
