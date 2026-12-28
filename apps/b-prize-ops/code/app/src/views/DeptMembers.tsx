import { Fragment, useMemo, useState } from "react";
import type { AccessRequest, Dept, LogEntry, Member } from "../types";
import { DEPTS, isDept, sameMail } from "../lib/deptKey";
import { memberDiff } from "../data/dept";
import { DeptBadge } from "../components/DeptGate";
import { COS_SHARED_EMP_ID } from "../lib/upload/config";

const blank = (): Member => ({ name: "", email: "", depts: [], fabrikamEmpId: "", type: "구성원", active: true, source: "수동", note: "" });

function MemberEditor({ init, before, all, approve, busy, onCancel, onSave }: {
  init: Member;
  before: Member | null;
  all: Member[];
  approve?: boolean;
  busy: boolean;
  onCancel: () => void;
  onSave: (m: Member) => void;
}) {
  const [d, setD] = useState<Member>(init);
  const set = <K extends keyof Member>(k: K, v: Member[K]) => setD((x) => ({ ...x, [k]: v }));
  const toggleDept = (x: Dept) => setD((m) => {
    const depts = m.depts.includes(x) ? m.depts.filter((y) => y !== x) : DEPTS.filter((y) => y === x || m.depts.includes(y));
    return { ...m, depts, defaultDept: depts.length > 1 ? (m.defaultDept && depts.includes(m.defaultDept) ? m.defaultDept : depts[0]) : depts[0] };
  });
  const dup = all.find((m) => m.id !== before?.id && m.active && sameMail(m.email, d.email));
  const err = !d.name.trim() ? "이름을 넣어 주세요"
    : !/^[^@\s]+@[^@\s]+$/.test(d.email.trim()) ? "회사 이메일을 넣어 주세요"
    : !d.depts.length ? "부서를 하나 이상 골라 주세요"
    : dup ? `같은 이메일이 이미 있습니다 (${dup.name})`
    : d.fabrikamEmpId && !/^[0-9A-Za-z-]+$/.test(d.fabrikamEmpId.trim()) ? "Fabrikam 월드ID는 영문·숫자만 넣어 주세요" : "";
  const diff = memberDiff(before, d);
  const changed = !before || diff.length > 0;
  return (
    <div className="ted" onKeyDown={(e) => { if (e.key === "Escape") onCancel(); }}>
      <div className="ted-g">
        <label><span>이름</span><input className="rin txt" value={d.name} onChange={(e) => set("name", e.target.value)} autoFocus={!before} /></label>
        <label><span>회사 이메일</span><input className="rin txt" value={d.email} onChange={(e) => set("email", e.target.value)} placeholder="name@b-customer.example" /></label>
        <label><span>부서 (둘 다 가능)</span>
          <div className="seg">{DEPTS.map((x) => <button key={x} type="button" className={d.depts.includes(x) ? "on" : ""} onClick={() => toggleDept(x)}>{x}</button>)}</div>
        </label>
        {d.depts.length > 1 && (
          <label><span>처음 열 때 부서</span>
            <div className="seg">{d.depts.map((x) => <button key={x} type="button" className={d.defaultDept === x ? "on" : ""} onClick={() => set("defaultDept", x)}>{x}</button>)}</div>
          </label>
        )}
        <label><span>Fabrikam 월드ID (COS 담당자 ID){d.type === "구성원" && !d.fabrikamEmpId?.trim() && <b style={{ color: "#9aa3b2", marginLeft: 6 }}>비우면 공용 ID {COS_SHARED_EMP_ID}로 등록</b>}</span><input className="rin txt" value={d.fabrikamEmpId ?? ""} onChange={(e) => set("fabrikamEmpId", e.target.value)} placeholder="Fabrikam에서 받은 월드ID" /></label>
        <label><span>구분</span>
          <div className="seg">{(["구성원", "공용메일함"] as const).map((x) => <button key={x} type="button" className={d.type === x ? "on" : ""} onClick={() => set("type", x)}>{x}</button>)}</div>
        </label>
        <label><span>사용</span>
          <div className="seg">{[true, false].map((x) => <button key={String(x)} type="button" className={d.active === x ? "on" : ""} onClick={() => set("active", x)}>{x ? "사용" : "사용 안 함"}</button>)}</div>
        </label>
        <label className="wide"><span>메모</span><input className="rin txt" value={d.note ?? ""} onChange={(e) => set("note", e.target.value)} placeholder="예: 2026-11 입사, IMC 4DX 담당" /></label>
      </div>
      <div className="r-act">
        {err ? <em>{err}</em> : changed ? <em className="ok">{before ? `바뀐 항목 · ${diff.join(" · ")}` : diff[0]}</em> : <em className="mute">바뀐 항목 없음</em>}
        <button type="button" className="btn s" onClick={onCancel} disabled={busy}>취소</button>
        <button type="button" className="btn s p" onClick={() => onSave({ ...d, name: d.name.trim(), email: d.email.trim().toLowerCase(), fabrikamEmpId: (d.fabrikamEmpId ?? "").trim() })} disabled={busy || !!err || !changed}>
          {busy ? "저장 중…" : approve ? "승인하고 등록" : "저장"}
        </button>
      </div>
    </div>
  );
}

export function DeptMembers({ members, requests, history, live, loading, error, onSave, onApprove, onReject, onReload, embedded = false }: {
  embedded?: boolean;
  members: Member[];
  requests: AccessRequest[];
  history: LogEntry[];
  live: boolean;
  loading: boolean;
  error?: string;
  onSave: (before: Member | null, after: Member) => Promise<boolean>;
  onApprove: (req: AccessRequest, m: Member) => Promise<boolean>;
  onReject: (req: AccessRequest, reason: string) => Promise<boolean>;
  onReload: () => void;
}) {
  const [q, setQ] = useState("");
  const [fDept, setFDept] = useState<"" | Dept>("");
  const [onlyNoEmp, setOnlyNoEmp] = useState(false);
  const [editing, setEditing] = useState<number | "new" | null>(null);
  const [approving, setApproving] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = requests.filter((r) => r.status === "대기");
  const people = members.filter((m) => m.type === "구성원" && m.active);
  const noEmp = people.filter((m) => !m.fabrikamEmpId);
  const rows = useMemo(() => {
    const k = q.trim().toLowerCase();
    return members.filter((m) => (!fDept || m.depts.includes(fDept)) && (!onlyNoEmp || (m.type === "구성원" && m.active && !m.fabrikamEmpId))
      && (!k || `${m.name} ${m.email} ${m.fabrikamEmpId ?? ""}`.toLowerCase().includes(k)));
  }, [members, q, fDept, onlyNoEmp]);

  const run = async (p: Promise<boolean>, after: () => void) => {
    setBusy(true);
    try { if (await p) after(); } finally { setBusy(false); }
  };
  // 반려 사유는 행 아래에서 입력 (앱이 iframe 안이라 window.prompt 를 쓰지 않음)
  const [rejecting, setRejecting] = useState<number | null>(null);
  const [why, setWhy] = useState("");
  const reject = (r: AccessRequest) => run(onReject(r, why.trim()), () => { setRejecting(null); setWhy(""); });

  // 기준정보 화면의 탭 안에 들어갈 때는 바깥 main·제목 없이 내용만
  const Shell = embedded ? Fragment : "main";
  return (
    <Shell {...(embedded ? {} : { className: "view on" })}>
      {!embedded && <>
        <div className="eyebrow">공통 · 부서 판단</div>
        <h1 className="ph1">부서 구성원</h1>
      </>}
      <p className="psub" style={{ marginBottom: 4 }}>로그인한 계정을 이 명단과 맞춰 부서를 정합니다 · 행을 눌러 바로 수정</p>
      <p className="psub">저장하면 SharePoint 부서 구성원 목록(DeptMembers)에 바로 반영되고 아래 변경 이력에 남습니다 · 지우지 않고 "사용 안 함"으로 바꿉니다{live ? "" : " · 지금은 미리보기(저장 안 됨)"}</p>
      <div className="dcards">
        <div className="dc"><div className="l">사용 중인 구성원</div><div className="v">{people.length}명</div><div className="m">전체 행 {members.length} · 공용메일함 {members.filter((m) => m.type === "공용메일함").length}</div></div>
        {DEPTS.map((d) => (
          <div className="dc" key={d}><div className="l"><DeptBadge d={d} small /></div><div className="v">{people.filter((m) => m.depts.includes(d)).length}명</div><div className="m">두 부서 소속 {people.filter((m) => m.depts.length > 1 && m.depts.includes(d)).length}명</div></div>
        ))}
        <div className="dc" style={noEmp.length ? { cursor: "pointer" } : undefined} onClick={() => noEmp.length && setOnlyNoEmp((v) => !v)} title={noEmp.length ? "눌러서 월드ID 없는 사람만 보기" : undefined}>
          <div className="l">Fabrikam 월드ID 없음 {noEmp.length ? <span className="tag t-gray">공용 ID로 등록</span> : <span className="tag t-ok">모두 있음</span>}</div>
          <div className="v">{noEmp.length}명</div>
          <div className="m">{noEmp.slice(0, 4).map((m) => m.name).join(", ") || "—"}{noEmp.length > 4 ? ` 외 ${noEmp.length - 4}명` : ""}</div>
        </div>
      </div>
      {noEmp.length > 0 && (
        <div className="box" style={{ padding: "10px 14px" }}>
          <span className="tag t-gray">공용 ID {COS_SHARED_EMP_ID}</span>{" "}
          <span className="psub" style={{ margin: 0 }}>월드ID가 없는 {noEmp.length}명은 COS 등록 때 공용 ID로 등록합니다. 실제로 처리한 사람 이름은 건 처리 기록에 남습니다. 월드ID를 넣으면 그 ID로 등록합니다.</span>{" "}
          <a className="lnk" onClick={() => setOnlyNoEmp((v) => !v)}>{onlyNoEmp ? "전체 보기" : "이 사람들만 보기"}</a>
        </div>
      )}

      {error && <div className="box"><span className="tag t-red">불러오지 못했습니다</span> <span className="psub">{error}</span> <button type="button" className="btn s" onClick={onReload}>다시 불러오기</button></div>}

      {pending.length > 0 && (
        <div className="box">
          <h4>등록 요청 <span className="tag t-amb">{pending.length}건</span></h4>
          <table className="mt">
            <thead><tr><th>요청일</th><th>이름</th><th>이메일</th><th>원하는 부서</th><th>메모</th><th /></tr></thead>
            <tbody>
              {pending.map((r) => [
                <tr key={r.id}>
                  <td>{r.created}</td><td><b>{r.name}</b></td><td>{r.email || "—"}</td><td>{isDept(r.dept) ? <DeptBadge d={r.dept} small /> : r.dept}</td><td>{r.note || "—"}</td>
                  <td>
                    <button type="button" className="btn s p" disabled={busy} onClick={() => { setApproving(r.id); setEditing(null); setRejecting(null); }}>승인</button>{" "}
                    <button type="button" className="btn s" disabled={busy} onClick={() => { setRejecting(rejecting === r.id ? null : r.id); setApproving(null); setWhy(""); }}>반려</button>
                  </td>
                </tr>,
                rejecting === r.id && (
                  <tr key={`${r.id}-rj`} className="ted-row"><td colSpan={6}>
                    <div className="tbar" style={{ margin: 0, padding: "10px 16px" }}>
                      <span className="psub" style={{ margin: 0, whiteSpace: "nowrap" }}>{r.name}님의 등록 요청을 반려합니다</span>
                      <input className="rin txt" style={{ flex: 1, width: "auto", textAlign: "left" }} value={why} autoFocus placeholder="반려 사유 (선택)" onChange={(x) => setWhy(x.target.value)}
                        onKeyDown={(x) => { if (x.key === "Enter") reject(r); if (x.key === "Escape") setRejecting(null); }} />
                      <button type="button" className="btn s" disabled={busy} onClick={() => setRejecting(null)}>취소</button>
                      <button type="button" className="btn s p" disabled={busy} onClick={() => reject(r)}>반려</button>
                    </div>
                  </td></tr>
                ),
                approving === r.id && (
                  <tr key={`${r.id}-ed`} className="ted-row"><td colSpan={6}>
                    <MemberEditor
                      approve
                      before={null}
                      all={members}
                      busy={busy}
                      init={{ ...blank(), name: r.name, email: r.email, depts: isDept(r.dept) ? [r.dept] : [], objectId: r.objectId || undefined, note: r.note }}
                      onCancel={() => setApproving(null)}
                      onSave={(m) => run(onApprove(r, m), () => setApproving(null))}
                    />
                  </td></tr>
                ),
              ])}
            </tbody>
          </table>
        </div>
      )}

      <div className="box">
        <h4>구성원 명단 <span className="tag t-gray">{rows.length}명</span></h4>
        <div className="tbar">
          <input className="rin txt" value={q} onChange={(e) => setQ(e.target.value)} placeholder="이름, 이메일, 월드ID 검색" />
          <div className="seg">{(["", ...DEPTS] as const).map((d) => <button key={d || "all"} type="button" className={fDept === d ? "on" : ""} onClick={() => setFDept(d)}>{d || "전체"}</button>)}</div>
          {onlyNoEmp && <button type="button" className="btn s" onClick={() => setOnlyNoEmp(false)}>월드ID 없음만 보는 중 ✕</button>}
          <span style={{ flex: 1 }} />
          <button type="button" className="btn s p" disabled={busy || editing === "new"} onClick={() => { setEditing("new"); setApproving(null); }}>+ 구성원 추가</button>
        </div>
        {loading && <div className="loading" style={{ height: 80 }}><span className="spin" />명단 불러오는 중</div>}
        <table className="mt">
          <thead><tr><th>이름</th><th>이메일</th><th>부서</th><th>처음 열 때 부서</th><th>Fabrikam 월드ID</th><th>계정 연결</th><th>구분</th><th>사용</th></tr></thead>
          <tbody>
            {editing === "new" && (
              <tr className="ted-row"><td colSpan={8}>
                <MemberEditor init={blank()} before={null} all={members} busy={busy} onCancel={() => setEditing(null)} onSave={(m) => run(onSave(null, m), () => setEditing(null))} />
              </td></tr>
            )}
            {rows.map((m) => {
              const k = m.id ?? -1;
              const on = editing === k;
              const shared = m.type === "구성원" && m.active && !m.fabrikamEmpId;
              return [
                <tr key={k} className={`trow${on ? " editing" : ""}`} style={!m.active ? { opacity: 0.5 } : undefined} onClick={() => setEditing(on ? null : k)}>
                  <td><b>{m.name}</b></td>
                  <td>{m.email}</td>
                  <td>{m.depts.map((d) => <DeptBadge key={d} d={d} small />)}</td>
                  <td>{m.depts.length > 1 ? m.defaultDept ?? m.depts[0] : "—"}</td>
                  <td>{m.fabrikamEmpId ? m.fabrikamEmpId : shared ? <span className="tag t-gray">공용 ID {COS_SHARED_EMP_ID}</span> : m.type === "구성원" ? <span className="tag t-gray">없음</span> : "—"}</td>
                  <td>{m.type === "공용메일함" ? "—" : m.objectId ? <span className="tag t-ok">연결됨</span> : <span className="tag t-gray">첫 로그인 전</span>}</td>
                  <td>{m.type}</td>
                  <td>{m.active ? "사용" : "사용 안 함"}<span className="pen">✎</span></td>
                </tr>,
                on && (
                  <tr key={`${k}-ed`} className="ted-row"><td colSpan={8}>
                    <MemberEditor init={m} before={m} all={members} busy={busy} onCancel={() => setEditing(null)} onSave={(x) => run(onSave(m, x), () => setEditing(null))} />
                  </td></tr>
                ),
              ];
            })}
            {!rows.length && !loading && <tr><td colSpan={8} className="empty">명단이 비어 있습니다. "+ 구성원 추가"로 등록하세요.</td></tr>}
          </tbody>
        </table>
      </div>

      <div className="box">
        <h4>변경 이력 <span className="tag t-gray">{history.length}건</span></h4>
        {history.length ? <ul className="rlog">{history.slice(0, 30).map((h, i) => <li key={i}><span>{h.text}</span><small>{h.meta}</small></li>)}</ul> : <p className="psub">아직 변경 이력이 없습니다.</p>}
      </div>
    </Shell>
  );
}
