// 「관리」 탭: 전체 구성원 결과 다운로드 관리자 계정 목록과 최근 다운로드 이력 (요청서 3번 시트 Ⅳ-1 C175)
// 판단은 domain/download/downloadAccess.ts, 읽기 · 저장은 data/downloadAccessLive.ts. 저장하면 CONTOSO/_settings에 새 버전 파일이 생긴다
import { useEffect, useState } from "react";
import { currentAccount, loadDownloadAdminsHistory, loadRecentDownloads, saveDownloadAdmins } from "../../data/downloadAccessLive";
import { errorMessage } from "../../data/sharepoint";
import {
  DOWNLOAD_ADMINS_SECTION, accountLabel, adminLine, adminListText, adminsSaveRefusal, describeAdminChanges, isDownloadAdmin, parseAdminList,
  type DownloadAdminsRecord, type DownloadLogEntry,
} from "../../domain/download/downloadAccess";
import { ConfirmDialog } from "../ConfirmDialog";

const when = (iso: string) => new Date(iso).toLocaleString("ko-KR", { hour12: false });

export function DownloadAdminsEditor({ disabled }: { disabled?: boolean }) {
  const [history, setHistory] = useState<DownloadAdminsRecord[] | null>(null);
  const [me, setMe] = useState<{ account: string | null; fullName: string } | null>(null);
  const [log, setLog] = useState<{ entries: DownloadLogEntry[]; unreadable: number } | null>(null);
  const [logError, setLogError] = useState("");
  const [draft, setDraft] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [tick, setTick] = useState(0);
  const [asking, setAsking] = useState(false);
  const latest = history?.[0] ?? null;
  const saved = latest?.admins ?? [];
  useEffect(() => {
    let cancelled = false;
    Promise.all([loadDownloadAdminsHistory(), currentAccount()]).then(([rows, who]) => {
      if (cancelled) return;
      setHistory(rows); setMe({ account: who.account, fullName: who.user.fullName ?? "" }); setDraft(adminListText(rows[0]?.admins ?? [])); setError("");
    }).catch(e => { if (!cancelled) setError(`다운로드 관리자 조회 실패: ${errorMessage(e)}`); });
    loadRecentDownloads().then(r => { if (!cancelled) { setLog(r); setLogError(""); } })
      .catch(e => { if (!cancelled) setLogError(`다운로드 이력 조회 실패: ${errorMessage(e)}`); });
    return () => { cancelled = true; };
  }, [tick]);
  const { admins, problems } = parseAdminList(draft);
  const changes = describeAdminChanges(saved, admins);
  const account = me?.account ?? null;
  const refusal = adminsSaveRefusal({ current: latest ? saved : null, next: admins, note, problems, saver: account });
  const locked = !!latest && saved.length > 0 && !isDownloadAdmin(saved, account);
  const saveLabel = latest ? "새 버전으로 저장" : "v1로 저장";
  function addMe() {
    if (!account || isDownloadAdmin(admins, account)) return;
    const line = adminLine({ account, label: (me?.fullName ?? "").trim() });
    setDraft(d => (d.trim() ? `${d.trimEnd()}\n${line}` : line));
  }
  async function save() {
    setBusy(true); setError(""); setNotice("");
    try {
      const record = await saveDownloadAdmins(draft, note, latest?.version ?? 0);
      setNote(""); setNotice(`다운로드 관리자 v${record.version}을 저장했습니다 (${record.admins.length}명). 결과 대시보드를 다시 열면 적용됩니다.`);
      setTick(t => t + 1);
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }
  return <>
    <div className="page-header"><div><div className="eyebrow">운영자 전용 · 결과 대시보드</div><h2>{DOWNLOAD_ADMINS_SECTION}</h2>
      <p>결과 대시보드 전사 요약 맨 위 [전체 구성원 결과 다운로드] 버튼을 볼 인재육성팀 관리자 계정을 적습니다. 목록에 없는 계정에는 버튼이 보이지 않고, 목록을 저장한 적이 없으면 아무에게도 보이지 않습니다. 내려받을 때마다 일시 · 계정을 이력으로 남깁니다 (요청서 3번 시트 Ⅳ-1).</p></div>
      <span className="status-pill neutral">{history === null ? "조회 중" : latest ? `저장된 설정 v${latest.version} · ${saved.length}명` : "관리자 없음 (저장 이력 없음)"}</span></div>
    {error && <p role="alert" className="runtime-error">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <div className="split-grid">
      <section className="panel-card"><div className="panel-head"><h2>관리자 계정 정하기</h2></div>
        <p className="rules-weights-help">내 계정: {account ?? "확인 불가"}{account && (isDownloadAdmin(saved, account) ? " · 관리자" : " · 관리자 아님")}</p>
        <div className="modal-form">
          <label>관리자 계정<textarea rows={8} value={draft} disabled={disabled || busy || history === null || locked}
            placeholder="한 줄에 한 명: 테넌트 ID:개체 ID 이름" onChange={e => setDraft(e.target.value)} /></label>
          <p className="rules-weights-help">앱이 받는 로그인 정보에는 이메일이 없어 계정은 「테넌트 ID:개체 ID」로 적습니다. 관리자 본인이 이 화면을 열어 「내 계정 넣기」를 누르면 줄이 채워집니다. 뒤의 이름은 알아보기 위한 것입니다. 지금 목록에 있는 관리자만 목록을 바꿀 수 있습니다.</p>
          <label>변경 사유<input value={note} disabled={locked} onChange={e => setNote(e.target.value)} placeholder="예: Contoso 인재육성팀 관리자 지정(날짜)" /></label>
        </div>
        {locked && <p className="runtime-error">지금 관리자 목록에 없는 계정이라 바꿀 수 없습니다.</p>}
        {problems.map(p => <p key={p} className="runtime-error">{p}</p>)}
        {changes.length > 0 && <ul>{changes.map(c => <li key={c}>{c}</li>)}</ul>}
        <div className="header-actions">
          <button className="btn-secondary" disabled={busy || locked || !account || isDownloadAdmin(admins, account)} onClick={addMe}>내 계정 넣기</button>
          <button className="btn-secondary" disabled={busy} onClick={() => setDraft(adminListText(saved))}>되돌리기</button>
          <button className="btn-primary" disabled={disabled || busy || history === null || !!refusal} title={refusal ?? undefined} onClick={() => setAsking(true)}>
            {busy ? "저장 중…" : saveLabel}</button></div>
        {asking && <ConfirmDialog title="다운로드 관리자를 저장할까요?" confirmLabel={saveLabel} onCancel={() => setAsking(false)}
          onConfirm={() => { setAsking(false); void save(); }}>
          <p>저장 후 관리자 {admins.length}명. 이 계정들에만 결과 대시보드의 전체 구성원 결과 다운로드 버튼이 보입니다.</p>
          {changes.length > 0 && <ul>{changes.map(c => <li key={c}>{c}</li>)}</ul>}
          <p>변경 사유: {note.trim()}</p>
        </ConfirmDialog>}
      </section>
      <section className="panel-card"><div className="panel-head"><h2>변경 이력</h2></div>
        {history?.length ? <div className="agent-log-list">{history.map((r, i) => {
          const diff = describeAdminChanges(history[i + 1]?.admins ?? [], r.admins);
          return <details key={r.version} className="agent-log-item"><summary><div className="agent-log-top"><span className="agent-badge">v{r.version}</span><span className="agent-time">{when(r.savedAt)}</span></div><div className="agent-action">{r.note || "사유 없음"}</div></summary>
            <div className="agent-detail">{diff.length ? diff.map(d => <div key={d}>{d}</div>) : "바뀐 계정 없음"}<br />변경자 {accountLabel(r.admins, r.savedBy)}</div></details>;
        })}</div> : <p>저장된 이력이 없습니다. 지금은 아무에게도 다운로드 버튼이 보이지 않습니다.</p>}
      </section>
    </div>
    <section className="panel-card"><div className="panel-head"><h2>최근 다운로드 이력</h2><button className="btn-secondary" disabled={busy} onClick={() => setTick(t => t + 1)}>새로고침</button></div>
      {logError && <p role="alert" className="runtime-error">{logError}</p>}
      {log === null && !logError ? <p>조회 중</p> : log && (log.entries.length ? <div className="table-wrap"><table>
        <thead><tr><th>일시</th><th>계정</th><th>기준 회차</th><th>범위</th><th>인원</th><th>파일</th></tr></thead>
        <tbody>{log.entries.map(e => <tr key={`${e.at}-${e.account}-${e.fileName}`}><td>{when(e.at)}</td><td>{e.fullName ? `${e.fullName} (${e.account})` : accountLabel(saved, e.account)}</td>
          <td>{e.year}년</td><td>{e.scope}</td><td>{e.rows.toLocaleString()}명</td><td>{e.fileName}</td></tr>)}</tbody></table></div> : <p>다운로드 이력이 없습니다.</p>)}
      {log && log.unreadable > 0 && <p className="runtime-error">읽지 못한 이력 파일 {log.unreadable}개를 건너뛰었습니다.</p>}
    </section>
  </>;
}
