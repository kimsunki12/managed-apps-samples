// 「관리」 탭: 테스트 모드 켜기 · 끄기, 메일 받는 사람 2가지(담당자 알림 · 발송 승인 요청), 발신 메일함, 테스트 사서함, 결과지 시험 열람 계정을 재배포 없이 정한다. 판단은 domain/noticeRecipients.ts, 읽기 · 저장은 data/sharepoint.ts
// 저장하면 CONTOSO/_settings에 새 버전 파일이 생기고 모든 사용자에게 같은 값이 보인다. 다음 「목록 쓰기」부터 결과안내 TestRecipient · ApproverEmails · SenderMailbox에 들어간다
import { useEffect, useState } from "react";
import { DEFAULT_NOTICE_RECIPIENTS, RECIPIENT_DEFAULTS, errorMessage, loadNoticeRecipientsHistory } from "../data/sharepoint";
import { saveNoticeSettings } from "../data/noticeLists";
import { PRODUCTION_CONFIRM_TEXT, modeName, modeSwitchProblems } from "../domain/noticeMode";
import { ADMIN_MAIL_SECTION } from "../domain/noticeGuards";
import {
  APPROVER_LABEL, MAX_TEST_MAILBOXES, TEST_MODE_LABEL, OPERATOR_LABEL, PDF_TEST_GRANTEE_LABEL, SENDER_LABEL, SENDER_PERMISSION_NOTE, TEST_MAILBOXES_LABEL,
  describeRecipientChanges, effectiveRecipients, resolvePdfTestGrantee, resolveSender, resolveTestMailboxes, recipientProblems, recipientsSaveRefusal,
  type NoticeRecipients, type NoticeRecipientsRecord,
} from "../domain/noticeRecipients";
import { ConfirmDialog } from "./ConfirmDialog";

export function NoticeRecipientsEditor({ disabled }: { disabled?: boolean }) {
  const [history, setHistory] = useState<NoticeRecipientsRecord[] | null>(null);
  const [draft, setDraft] = useState<NoticeRecipients>({ operatorRecipient: "", approver: "", senderMailbox: "", testMailboxes: "", pdfTestGrantee: "", testMode: DEFAULT_NOTICE_RECIPIENTS.testMode });
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [tick, setTick] = useState(0);
  const [asking, setAsking] = useState(false);
  const [askingProduction, setAskingProduction] = useState(false);
  const latest = history?.[0] ?? null;
  const current = effectiveRecipients(latest, DEFAULT_NOTICE_RECIPIENTS);
  const defaultOperator = RECIPIENT_DEFAULTS.operator.trim();
  const defaultApprover = RECIPIENT_DEFAULTS.approver.trim();
  const defaultSender = RECIPIENT_DEFAULTS.sender;
  const defaultMailboxes = resolveTestMailboxes({ operatorRecipient: "", approver: "" }, RECIPIENT_DEFAULTS.testMailboxes);
  const defaultGrantee = RECIPIENT_DEFAULTS.pdfTestGrantee;
  const draftMailboxes = resolveTestMailboxes(draft, RECIPIENT_DEFAULTS.testMailboxes);
  const draftOperator = draft.operatorRecipient.trim() || defaultOperator;
  const draftApprover = draft.approver.trim() || defaultApprover;
  // 지금 저장된 모드와 고른 모드. 저장할 때는 늘 true/false를 적는다 (빈 값으로 두지 않는다)
  const currentMode = current.testMode;
  const draftMode = typeof draft.testMode === "boolean" ? draft.testMode : currentMode;
  const toProduction = currentMode && !draftMode;
  // 입력 칸 값은 저장 값만 넣고, 비어 있으면(앱 기본값) 빈 칸으로 둔다. 저장 이력이 없어도 그대로 저장할 수 있다
  const formOf = (r: NoticeRecipientsRecord | null): NoticeRecipients => ({
    operatorRecipient: r?.operatorRecipient ?? "", approver: r?.approver ?? "", senderMailbox: r?.senderMailbox ?? "",
    testMailboxes: r?.testMailboxes ?? "", pdfTestGrantee: r?.pdfTestGrantee ?? "",
    testMode: effectiveRecipients(r, DEFAULT_NOTICE_RECIPIENTS).testMode,
  });
  useEffect(() => {
    let cancelled = false;
    loadNoticeRecipientsHistory().then(rows => {
      if (cancelled) return;
      setHistory(rows); setDraft(formOf(rows[0] ?? null)); setError("");
    }).catch(e => { if (!cancelled) setError(`메일 받는 사람 조회 실패: ${errorMessage(e)}`); });
    return () => { cancelled = true; };
  }, [tick]);
  const problems = [...recipientProblems(draft), ...modeSwitchProblems(currentMode, {
    testMode: draftMode, testMailboxList: draftMailboxes, pdfTestGrantee: resolvePdfTestGrantee(draft, defaultGrantee), operatorRecipient: draftOperator })];
  const changes = describeRecipientChanges(current, draft, RECIPIENT_DEFAULTS);
  const refusal = recipientsSaveRefusal(!!latest, changes, note, problems);
  const saveLabel = latest ? "새 버전으로 저장" : "v1로 저장";
  async function save() {
    setBusy(true); setError(""); setNotice("");
    try {
      const saved = await saveNoticeSettings({ ...draft, testMode: draftMode }, note, latest?.version ?? 0);
      const modeNote = draftMode !== currentMode ? ` 지금부터 ${modeName(draftMode)}입니다 (화면 맨 위 띠를 확인하세요).` : "";
      setNote(""); setNotice(`메일 주소 설정 v${saved.version}을 저장했습니다.${modeNote} 다음 「목록 쓰기」부터 적용됩니다. 이미 쓴 결과안내 행은 바뀌지 않습니다.`);
      setTick(t => t + 1);
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }
  return <>
    <div className="page-header"><div><div className="eyebrow">운영자 전용 · 결과 안내 메일</div><h2>{ADMIN_MAIL_SECTION}</h2>
      <p>테스트 모드 켜기 · 끄기와 담당자 알림 메일과 발송 승인 요청을 받을 주소, 메일을 보내는 공유 메일함, 테스트 모드에서 쓰는 테스트 사서함과 결과지 시험 열람 계정을 정합니다. 저장하면 모든 사용자에게 같은 값이 적용되고, 다음 「목록 쓰기」부터 결과안내 목록에 들어갑니다. 저장한 적이 없으면 앱 기본값을 씁니다.</p></div>
      <span className="status-pill neutral">{history === null ? "조회 중" : latest ? `저장된 설정 v${latest.version}` : "앱 기본값 (저장 이력 없음)"}</span></div>
    {error && <p role="alert" className="runtime-error">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <div className="split-grid">
      <section className="panel-card"><div className="panel-head"><h2>주소 정하기</h2></div>
        <div className="modal-form">
          <fieldset className="test-mode-switch" disabled={disabled || busy || history === null}>
            <legend>{TEST_MODE_LABEL} <span className={`status-pill ${currentMode ? "warn" : "neutral"}`}>지금: {modeName(currentMode)}{current.testModeSource === "default" ? " (앱 기본값)" : ""}</span></legend>
            <label><input type="radio" name="notice-test-mode" checked={draftMode} onChange={() => setDraft(d => ({ ...d, testMode: true }))} /> 켜기 — 메일은 테스트 사서함으로, 결과지 열람 권한은 시험 열람 계정에만 갑니다</label>
            <label><input type="radio" name="notice-test-mode" checked={!draftMode} onChange={() => setDraft(d => ({ ...d, testMode: false }))} /> 끄기(운영) — 실제 응시자에게 메일과 결과지 열람 권한이 갑니다</label>
          </fieldset>
          <p className="rules-weights-help">다시 배포하지 않고 저장하자마자 적용됩니다. 승인 대기 · 예약 · 발송 중인 안내 건이 있으면 바꿀 수 없습니다. 테스트 모드에서 만든 결과지는 운영 발송에 쓰지 않으니 운영으로 바꾸면 결과지를 다시 만드세요. 운영에서 만든 결과지는 테스트 모드 목록 쓰기 때 시험 열람 계정에 읽기 권한을 더 주고 그대로 씁니다.
            모드를 바꾼 뒤에는 「목록 쓰기」를 다시 해야 검증 · 승인 요청을 할 수 있습니다.</p>
          {toProduction && <p className="nm-warn">운영으로 바꾸면 {PRODUCTION_CONFIRM_TEXT}. 변경 사유를 꼭 적으세요.</p>}
          <label>{OPERATOR_LABEL}<input type="email" value={draft.operatorRecipient} placeholder={defaultOperator ? `비워 두면 앱 기본값 ${defaultOperator}` : "비워 두면 앱 기본값(비어 있음)"}
            onChange={e => setDraft(d => ({ ...d, operatorRecipient: e.target.value }))} /></label>
          <p className="rules-weights-help">검증 요약 · 샘플 테스트 · 승인 거부 · 발송 결과 메일을 받습니다 (결과안내 TestRecipient). 1개만 적고, 비워 두면 앱 기본값({defaultOperator || "없음"})을 씁니다.
            {draftMode && " 테스트 모드에서는 이 메일은 테스트 사서함으로 가고, 이 값은 테스트 모드를 끈 운영에서 쓰입니다."}</p>
          {!draftMode && !draftOperator && <p className="nm-warn">적용될 주소가 없습니다. 이대로면 「목록 쓰기」가 멈춥니다. 담당자 본인 주소를 적어 주세요.</p>}
          <label>{APPROVER_LABEL}<input value={draft.approver} placeholder={defaultApprover ? `비워 두면 앱 기본값 ${defaultApprover}` : "name@example.com; other@example.com"}
            onChange={e => setDraft(d => ({ ...d, approver: e.target.value }))} /></label>
          <p className="rules-weights-help">Approvals 「[발송 승인]」 요청을 받습니다 (결과안내 ApproverEmails). 여러 명이면 세미콜론(;)으로 구분하고, 비워 두면 앱 기본값({defaultApprover || "없음"})을 씁니다.</p>
          {!draftApprover && <p className="nm-warn">적용될 승인자가 없습니다. 이대로면 「목록 쓰기」가 멈춥니다. 승인할 담당자 주소를 적어 주세요.</p>}
          <label>{SENDER_LABEL}<input type="email" value={draft.senderMailbox ?? ""} placeholder={defaultSender ? `비워 두면 앱 기본값 ${defaultSender}` : "name@example.com"}
            onChange={e => setDraft(d => ({ ...d, senderMailbox: e.target.value }))} /></label>
          <p className="rules-weights-help">결과 안내 · 테스트 메일을 이 공유 메일함에서 보냅니다 (결과안내 SenderMailbox). 1개만 적고, 비워 두면 앱 기본값({defaultSender || "없음"})을 씁니다.</p>
          <p className="nm-warn">{SENDER_PERMISSION_NOTE} 반송 메일 확인도 이 메일함을 보도록 Contoso 환경 설정(반송 확인 흐름의 발신 메일함 값)을 함께 바꿔야 합니다.</p>
          <label>{TEST_MAILBOXES_LABEL}<input value={draft.testMailboxes ?? ""} placeholder={`비워 두면 앱 기본값 ${defaultMailboxes.length}개`}
            onChange={e => setDraft(d => ({ ...d, testMailboxes: e.target.value }))} /></label>
          <p className="rules-weights-help">테스트 모드에서 대상자 실제 주소 대신 이 사서함으로 보냅니다 (대상자 RecipientEmail). 첫 번째 주소는 담당자 알림도 받습니다. 세미콜론(;)으로 구분해 {MAX_TEST_MAILBOXES}개까지 적고, 비워 두면 앱 기본값 {defaultMailboxes.length}개를 씁니다.
            대상자는 모두 쓰고, 사서함({draftMailboxes.length}개)이 사람보다 적으면 돌아가며 같은 사서함으로 보냅니다(사서함 1개면 모든 메일이 그 사서함으로 갑니다).{draftMode ? "" : " 운영에서는 쓰이지 않습니다."}</p>
          <p className="nm-warn">실제 응시자 주소를 넣지 마세요. 바꾼 뒤 「목록 쓰기」를 다시 하면 이미 쓴 안내 건도 새 사서함으로 다시 배정되어 검증 · 승인부터 다시 합니다. 승인요청 · 예약됨 · 발송중인 안내 건은 바뀌지 않습니다.</p>
          <label>{PDF_TEST_GRANTEE_LABEL}<input type="email" value={draft.pdfTestGrantee ?? ""} placeholder={defaultGrantee ? `비워 두면 앱 기본값 ${defaultGrantee}` : "name@example.com"}
            onChange={e => setDraft(d => ({ ...d, pdfTestGrantee: e.target.value }))} /></label>
          <p className="rules-weights-help">테스트 모드이거나 가짜 주소 응시자일 때, 검수한 결과지 폴더의 읽기 권한을 대상자 대신 이 계정에 줍니다. 실제 사내 계정 1개만 적고, 비워 두면 앱 기본값({defaultGrantee || "없음"})을 씁니다.
            다음 결과지 저장부터 쓰이고, 이미 준 폴더 권한은 그대로 남습니다.</p>
          <label>변경 사유<input value={note} onChange={e => setNote(e.target.value)} placeholder="예: 담당자 변경" /></label>
        </div>
        {problems.map(p => <p key={p} className="runtime-error">{p}</p>)}
        {changes.length > 0 && <ul>{changes.map(c => <li key={c}>{c}</li>)}</ul>}
        <div className="header-actions"><button className="btn-secondary" disabled={busy} onClick={() => setDraft(formOf(latest))}>되돌리기</button>
          <button className="btn-primary" disabled={disabled || busy || history === null || !!refusal} title={refusal ?? undefined} onClick={() => setAsking(true)}>
            {busy ? "저장 중…" : saveLabel}</button></div>
        {asking && <ConfirmDialog title="메일 주소 설정을 저장할까요?" confirmLabel={saveLabel} onCancel={() => setAsking(false)}
          onConfirm={() => { setAsking(false); if (toProduction) setAskingProduction(true); else void save(); }}>
          {draftMode !== currentMode && <p><strong>{TEST_MODE_LABEL}: {modeName(currentMode)} → {modeName(draftMode)}</strong></p>}
          <p>다음 「목록 쓰기」부터 이 주소로 담당자 알림과 발송 승인 요청이 가고, 이 발신 메일함에서 보냅니다. 이미 쓴 결과안내 행은 바뀌지 않습니다.</p>
          <p>담당자 알림 주소: {draftOperator || "(비어 있음)"}{draft.operatorRecipient.trim() ? "" : " (앱 기본값)"} · 승인자: {draftApprover ? draftApprover.split(";").join(", ") : "(비어 있음)"}{draft.approver.trim() ? "" : " (앱 기본값)"}</p>
          <p>발신 메일함: {resolveSender(draft, defaultSender)}{(draft.senderMailbox ?? "").trim() ? "" : " (앱 기본값)"}. {SENDER_PERMISSION_NOTE}</p>
          <p>테스트 사서함: {draftMailboxes.length}개{(draft.testMailboxes ?? "").trim() ? "" : " (앱 기본값)"} · 결과지 시험 열람 계정: {resolvePdfTestGrantee(draft, defaultGrantee) || "(비어 있음)"}{(draft.pdfTestGrantee ?? "").trim() ? "" : " (앱 기본값)"}</p>
          {changes.length ? <ul>{changes.map(c => <li key={c}>{c}</li>)}</ul> : <p>앱 기본값 그대로 v1로 저장합니다.</p>}
          <p>변경 사유: {note.trim()}</p>
        </ConfirmDialog>}
        {askingProduction && <ConfirmDialog title="운영으로 바꿀까요?" confirmLabel="운영으로 바꾸기" onCancel={() => setAskingProduction(false)}
          onConfirm={() => { setAskingProduction(false); void save(); }}>
          <p><strong>{PRODUCTION_CONFIRM_TEXT}.</strong></p>
          <p>다음 「목록 쓰기」부터 대상자 실제 주소로 쓰고, 결과지는 운영에서 새로 만든 것만 씁니다. 변경 사유: {note.trim()}</p>
        </ConfirmDialog>}
      </section>
      <section className="panel-card"><div className="panel-head"><h2>변경 이력</h2></div>
        {history?.length ? <div className="agent-log-list">{history.map((r, i) => {
          const before = effectiveRecipients(history[i + 1] ?? null, DEFAULT_NOTICE_RECIPIENTS);
          const diff = describeRecipientChanges(before, r, RECIPIENT_DEFAULTS);
          return <details key={r.version} className="agent-log-item"><summary><div className="agent-log-top"><span className="agent-badge">v{r.version}</span><span className="agent-time">{r.savedAt}</span></div><div className="agent-action">{r.note || "사유 없음"}</div></summary>
            <div className="agent-detail">{diff.length ? diff.map(d => <div key={d}>{d}</div>) : "앱 기본값 그대로 저장"}<br />변경자 {r.savedBy}</div></details>;
        })}</div> : <p>저장된 이력이 없습니다. 지금은 앱 기본값을 씁니다.</p>}
      </section>
    </div>
  </>;
}
