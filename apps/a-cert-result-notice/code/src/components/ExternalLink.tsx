// 앱 밖 주소(SharePoint 저장 PDF·폴더) 링크. 클릭하면 새 탭 열기를 시도하고, 막혔으면 「주소 복사」와 「새 탭에 붙여 넣어 여세요」 안내를 보여 준다.
// 열렸다고 나와도 sandbox 새 창은 빈 화면일 수 있어, 작은 안내와 주소 복사는 계속 남긴다
import { useRef, useState, type MouseEvent, type ReactNode } from "react";
import { copyToClipboard, openInNewTab, type WindowOpener } from "../domain/openLink";
import "./externalLink.css";

type Props = { href: string; className?: string; align?: "left" | "right"; children: ReactNode };

export function ExternalLink({ href, className, align = "right", children }: Props) {
  const [help, setHelp] = useState<null | "opened" | "blocked">(null);
  const [copied, setCopied] = useState<"" | "ok" | "fail">("");
  const field = useRef<HTMLInputElement>(null);

  function open(e: MouseEvent) {
    e.preventDefault();
    setCopied("");
    setHelp(openInNewTab(href, window.open.bind(window) as unknown as WindowOpener) ? "opened" : "blocked");
  }

  async function copy() {
    if (await copyToClipboard(href, navigator.clipboard)) { setCopied("ok"); return; }
    // 클립보드 API가 막힌 경우: 주소 칸을 골라 예전 방식 복사를 시도한다
    const input = field.current;
    input?.focus(); input?.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch { ok = false; }
    setCopied(ok ? "ok" : "fail");
  }

  return (
    <span className="xl">
      <a className={className} href={href} target="_blank" rel="noopener noreferrer" onClick={open}>{children}</a>
      {help && <span className={`xl-pop xl-${align}`} role={help === "blocked" ? "alert" : "status"} onKeyDown={(e) => { if (e.key === "Escape") setHelp(null); }}>
        <span className="xl-msg">{help === "blocked"
          ? <><b>앱 안에서는 새 탭이 열리지 않았습니다.</b> 주소를 복사해 새 탭에 붙여 넣어 여세요.</>
          : <>새 탭에서 열었습니다. 안 보이거나 빈 화면이면 주소를 복사해 새 탭에 붙여 넣어 여세요.</>}</span>
        <span className="xl-row">
          <input ref={field} className="xl-url" readOnly value={href} aria-label="열 주소" onFocus={(e) => e.currentTarget.select()} />
          <button type="button" className="btn-secondary xl-copy" onClick={() => void copy()}>{copied === "ok" ? "복사됨 ✓" : "주소 복사"}</button>
        </span>
        {copied === "fail" && <span className="xl-msg">복사가 막혀 있습니다. 위 주소 칸을 누르고 Ctrl+C로 복사하세요.</span>}
        <button type="button" className="xl-close" aria-label="안내 닫기" onClick={() => setHelp(null)}>×</button>
      </span>}
    </span>
  );
}
