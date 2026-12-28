import { useEffect, useRef, useState } from "react";
import type { AccessRequest, Dept, EventDept } from "../types";
import { myPendingRequest, requestAccess } from "../data/dept";

// 부서 배지: 콘텐츠운영 파랑, IMC 보라, 미지정 회색
export function DeptBadge({ d, small }: { d?: EventDept | "공통"; small?: boolean }) {
  const cls = d === "IMC" ? "imc" : d === "콘텐츠운영" ? "cont" : "none";
  return <span className={`dbadge ${cls}${small ? " sm" : ""}`}>{d ?? "미지정"}</span>;
}

// 상단 바 부서 배지. 두 부서 소속이면 눌러서 전환
export function DeptSwitch({ dept, depts, onChange }: { dept: Dept; depts: Dept[]; onChange: (d: Dept) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (ev: MouseEvent) => { if (!ref.current?.contains(ev.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", off);
    return () => document.removeEventListener("mousedown", off);
  }, [open]);
  const many = depts.length > 1;
  return (
    <div className="dswitch" ref={ref}>
      <button type="button" className={`dbadge top ${dept === "IMC" ? "imc" : "cont"}`} disabled={!many} onClick={() => setOpen((o) => !o)} title={many ? "부서 바꾸기" : "내 부서"}>
        {dept}{many && <i>▾</i>}
      </button>
      {open && (
        <div className="dmenu">
          <div className="dmh">보고 있는 부서</div>
          {depts.map((d) => (
            <button type="button" key={d} className={d === dept ? "on" : ""} onClick={() => { setOpen(false); if (d !== dept) onChange(d); }}>
              <DeptBadge d={d} small /> {d === dept ? "지금 부서" : "이 부서로 바꾸기"}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// 명단에 없는 사용자 안내 (설계안 2.5). 업무 데이터는 보여 주지 않음
export function NotInRoster({ user, reason, live, onRetry, checking }: {
  user: { name: string; email: string; objectId: string };
  reason: string;
  live: boolean;
  checking: boolean;
  onRetry: () => void;
}) {
  const [dept, setDept] = useState("콘텐츠운영");
  const [note, setNote] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [err, setErr] = useState("");
  const [pending, setPending] = useState<AccessRequest | undefined>();
  const [copied, setCopied] = useState(false);
  useEffect(() => { if (live) myPendingRequest(user.objectId).then(setPending); }, [live, user.objectId]);

  const send = async () => {
    setState("sending");
    setErr("");
    try {
      if (live) await requestAccess(user, dept, note);
      setState("sent");
    } catch (e) {
      setErr((e as Error).message ?? String(e));
      setState("idle");
    }
  };
  const copy = () => {
    navigator.clipboard?.writeText(`${user.name}\t${user.email}`).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1500); }).catch(() => undefined);
  };
  const sent = state === "sent" || !!pending;

  return (
    <main className="view on">
      <div className="gate">
        <h1 className="ph1">부서 구성원 명단에 없는 계정입니다</h1>
        <p className="psub">이 앱은 부서 구성원 명단에 등록된 계정만 쓸 수 있습니다.{reason !== "명단에 없음" ? ` (${reason})` : ""}</p>
        <div className="grow">
          <span className="gl">로그인 정보</span>
          <div>
            <div>이름: <b>{user.name || "확인 못 함"}</b></div>
            <div>이메일: <b>{user.email || "확인 못 함"}</b> <button type="button" className="btn s" onClick={copy}>{copied ? "복사됨" : "복사"}</button></div>
          </div>
        </div>
        <div className="grow">
          <span className="gl">등록 요청</span>
          {sent ? (
            <div className="gdone">
              <span className="tag t-ok">등록 요청을 보냈습니다</span>
              <p className="psub">명단 담당자가 기준정보 &gt; 부서 구성원에서 승인하면 쓸 수 있습니다. 승인된 뒤 "다시 확인"을 누르세요.{pending ? ` (요청 ${pending.created}, 부서 ${pending.dept})` : ""}</p>
            </div>
          ) : (
            <div className="gform">
              <div className="gradio">
                부서:
                {["콘텐츠운영", "IMC", "모름"].map((d) => (
                  <label key={d}><input type="radio" name="reqdept" checked={dept === d} onChange={() => setDept(d)} /> {d}</label>
                ))}
              </div>
              <input className="rin txt" value={note} onChange={(e) => setNote(e.target.value)} placeholder="메모 (예: IMC팀 신규 입사, 담당 업무)" />
              {err && <em className="gerr">{err}</em>}
              <div className="gbtns">
                <button type="button" className="btn s p" disabled={state === "sending"} onClick={send}>{state === "sending" ? "보내는 중…" : "등록 요청 보내기"}</button>
              </div>
            </div>
          )}
        </div>
        <div className="gbtns">
          <button type="button" className="btn s" disabled={checking} onClick={onRetry}>{checking ? "확인 중…" : "다시 확인"}</button>
        </div>
        <div className="grow"><span className="gl">문의</span><span className="psub">명단 관리 담당 (Fabrikam 확정 후 표기)</span></div>
      </div>
    </main>
  );
}

// 연결 실패 / 권한 없음. 데모 데이터로 바꾸지 않음 (설계안 2.2-7)
export function ConnectFail({ error, checking, onRetry }: { error: string; checking: boolean; onRetry: () => void }) {
  return (
    <main className="view on">
      <div className="gate">
        <h1 className="ph1">SharePoint에 연결할 수 없습니다</h1>
        <p className="psub">권한이 있는지 확인해 주세요. 잠시 뒤 자동으로 다시 시도합니다.</p>
        {error && <p className="gerr">자세한 내용: {error}</p>}
        <div className="gbtns">
          <button type="button" className="btn s p" disabled={checking} onClick={onRetry}>{checking ? "다시 시도하는 중…" : "다시 시도"}</button>
        </div>
      </div>
    </main>
  );
}
