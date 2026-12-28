// ④ 메일 발송. 맨 위 모드 띠와 「이 메일은 이렇게 나갑니다」 카드, 그 아래 4단계: 1 점검 → 2 범위 · 방식 → 3 승인 요청 → 4 결과.
// 목록 쓰기 · 승인 요청 · 다시 보내기 준비는 기존 패널(NoticeListPanel · OperationsStatusPanel)이 그대로 한다. 이 화면은 보여 주기와 위치만 정한다
import { useEffect, useMemo, useState } from "react";
import { SITE } from "../data/sharepoint";
import { REVIEW_LIMIT } from "../data/reviewPolicy";
import { TEST_MAILBOXES } from "../data/noticeLists";
import { useNoticeMode } from "../data/useNoticeMode";
import { STD_FIELD_ORDER } from "../domain/fields";
import { buildReportModel } from "../domain/reportModel";
import { reportInputFromCandidate } from "../domain/fromCandidate";
import { emptyStageMessage } from "../domain/mailFilterDefault";
import { linkValueOrEmpty, noticeSubject } from "../domain/noticeMail";
import { baseNoticeCode, scopeLabel } from "../domain/noticeScope";
import { inField, plainOf, rowKeyOf } from "../domain/roundView";
import { NOTICE_PHASES, isReviewState, linkReadiness, reviewProgress, reviewerChecklist, scheduleText, sendSummary, summarizeChecklist, type OpsPerson } from "../domain/operationsStatus";
import { isRoundConfirmed } from "../domain/reviewTally";
import { NoticeMailPreview } from "../components/NoticeMailPreview";
import { ExternalLink } from "../components/ExternalLink";
import { NoticeListPanel, type BundleOption, type NoticeChoice } from "../components/NoticeListPanel";
import { OperationsStatusPanel, type OpsRead } from "../components/OperationsStatusPanel";
import { ExplanationLinksEditor } from "../components/ExplanationLinksEditor";
import { MonitoLinksReplacer } from "../components/MonitoLinksReplacer";
import { GroupSummary } from "../components/GroupSummary";
import type { ScreenProps } from "./contract";
import { addressCheckText, precheckAddresses } from "./mail/addressCheck";
import { AFTER_WRITE_IDS, PRE_IDS, checkCell, indexRows, isFailed, isProblem, isRequested, linkFlag, modeBand, unknownModeBand, passes, sendCell, stepStates, type FixTarget, type PersonFilter } from "./mail/mailView";
import { CheckList, ModeBandView, RecipientTable, SendSummaryCard, Stepper, fixOf, type PersonRow } from "./mail/MailParts";
import "./mail/mail.css";

const scrollToEl = (el: Element | null) => requestAnimationFrame(() => el?.scrollIntoView({ behavior: "smooth", block: "start" }));

export function MailScreen({ m }: ScreenProps) {
  const { batchId, setNav, notice, loading, pdfProgress, pdfElapsed, drafts, preview, activeBatch, candidates, activePeople, activePlain, activeLabel, run, statusOf, shown, held, selected, selectedKey, ownedActive, canReviewRow, selectedLabel, visiblePdf, handlePdf,
    grouped, group, snaps, groupFailures, requestFocus, busy, chooseRow, mailTabEntry, setStatusFilter, setTrackFilter, setGradeFilter, setSearch } = m;
  const [choice, setChoice] = useState<NoticeChoice | null>(null);
  const [ops, setOps] = useState<OpsRead | null>(null);
  const [filter, setFilter] = useState<PersonFilter>("all");
  const [previewKey, setPreviewKey] = useState("");
  const [explOpen, setExplOpen] = useState(false);
  // 실행 중 테스트 모드 (「관리」 탭 설정). 확인 전 · 읽기 실패면 시험 모드로 보지 않고(testMode false) 띠로 알린다. 쓰기는 NoticeListPanel이 막는다
  const modeState = useNoticeMode();
  const testMode = modeState.kind === "ready" && modeState.testMode;
  useEffect(() => { setChoice(null); setOps(null); setPreviewKey(""); setFilter("all"); }, [batchId]);

  const runInfo = preview ? undefined : run ? { status: run.status, error: run.error } : null;
  // 같은 차수 분야 회차 묶음 보기일 때 「여러 분야 묶음」에서 고를 분야 회차들 (J112). 화면이 이미 읽어 둔 회차 · 응시자를 그대로 쓴다 (「모든 분야」 PDF와 같은 묶음)
  const bundleOptions = useMemo<BundleOption[]>(() => (grouped && group && !preview
    ? group.members.map((g) => ({ key: g.key, label: g.label, batch: snaps[g.key]?.batch ?? null, candidates: inField(candidates, g.key).map(plainOf) }))
    : []), [grouped, group, preview, snaps, candidates]);
  const addr = useMemo(() => precheckAddresses(activePeople.map((c) => ({ id: rowKeyOf(c), email: c.email }))), [activePeople]);
  const fieldOf = useMemo(() => new Map(activePeople.map((c) => [rowKeyOf(c), activeBatch ? reportInputFromCandidate(c, activeBatch).stdField : ""] as const)), [activePeople, activeBatch]);

  // 운영 현황과 같은 계산으로 점검 항목을 만든다 (읽기는 아래 4단계 패널이 한 번만 한다)
  const opsPeople: OpsPerson[] = activePeople.map((c) => {
    const state = statusOf(c);
    return { id: c.id, field: fieldOf.get(rowKeyOf(c)) ?? "", dept: c.dept, hasMonitoLink: !!linkValueOrEmpty(c.monitoUrl), reviewState: isReviewState(state) ? state : "검수대상" };
  });
  const recipientRows = ops?.recipients?.rows ?? null;
  const review = reviewProgress(opsPeople, REVIEW_LIMIT, held);
  const links = linkReadiness(opsPeople, { pdfKeys: ops?.pdfKeys ?? null, explanationFields: ops?.explanationFields ?? null }, STD_FIELD_ORDER);
  const send = recipientRows ? sendSummary(opsPeople, recipientRows) : null;
  const base = activeBatch ? baseNoticeCode(activeBatch) : "";
  const items = reviewerChecklist({ review, links, send, notices: ops?.notices, labelOf: (code) => scopeLabel(code, base), run: runInfo, roundConfirmed: preview || !activeBatch ? undefined : isRoundConfirmed(activeBatch.status) });
  const addressItem = { id: "address", label: "받는 주소에 빈 칸 · 형식 오류 · 중복이 없다", state: addr.problems.size ? "todo" as const : "ok" as const,
    detail: `${addressCheckText(addr)}${addr.problems.size ? " · 아래 표에서 「문제 있는 사람만」을 눌러 누구인지 봅니다. 주소는 원본 자료를 고쳐 다시 올립니다" : ""}`, fix: { to: "people" as const, label: "누구인지 보기" } };
  const preItems = [...items.filter((i) => PRE_IDS.includes(i.id)).map((i) => ({ ...i, fix: fixOf(i.id) })), addressItem];
  const afterItems = items.filter((i) => AFTER_WRITE_IDS.includes(i.id)).map((i) => ({ ...i, fix: fixOf(i.id) }));
  const sendItem = items.find((i) => i.id === "send");
  const preTally = summarizeChecklist(preItems.map((i) => ({ ...i, id: "run" as const })));

  const rows = indexRows(recipientRows);
  const loaded = !!ops?.recipients;
  const people: PersonRow[] = activePeople.map((c) => {
    const key = rowKeyOf(c);
    const row = rows.get(c.id);
    const field = fieldOf.get(key) ?? "";
    return { key, name: c.name, email: c.email, field, view: {
      address: addr.problems.get(key) ?? null, check: checkCell(row, loaded), send: sendCell(row, loaded),
      pdf: linkFlag(row?.hasPdfLink, ops?.pdfKeys ? ops.pdfKeys.has(c.id) : null),
      explanation: linkFlag(row?.hasExplanationLink, ops?.explanationFields ? ops.explanationFields.has(field) : null),
    } };
  });
  const counts = { all: people.length, problem: people.filter((p) => isProblem(p.view)).length, failed: people.filter((p) => isFailed(p.view)).length };
  const checkCounts = { loaded, ok: people.filter((p) => p.view.check.tone === "ok").length, err: people.filter((p) => p.view.check.tone === "err").length,
    pending: people.filter((p) => p.view.check.tone !== "ok" && p.view.check.tone !== "err").length };

  const noticeStatus = choice?.row?.found ? choice.row.status : null;
  const steps = stepStates({
    preOk: preTally.todo === 0 && preTally.unknown === 0,
    chosen: !!choice?.scopeName && !!choice.mode,
    requested: isRequested(noticeStatus ?? undefined),
    sent: noticeStatus === "발송종료" || (send?.counts.발송완료 ?? 0) > 0,
  });

  const selectedInField = selected && activePeople.some((c) => rowKeyOf(c) === rowKeyOf(selected)) ? rowKeyOf(selected) : "";
  const shownKey = previewKey || selectedInField || (people[0]?.key ?? "");
  const shownIndex = activePeople.findIndex((c) => rowKeyOf(c) === shownKey);
  const shownPerson = shownIndex >= 0 ? activePeople[shownIndex] : null;
  const shownPlain = shownIndex >= 0 ? activePlain[shownIndex] : null;
  const toolbarFor = !!selected && !!shownPerson && rowKeyOf(selected) === shownKey;

  /** 표에서 사람을 고른다. 목록 필터에 걸려 있으면 필터를 풀고 고른다 (메일 탭에서 분야 단추를 누를 때와 같은 방식) */
  const pickPerson = (key: string) => {
    setPreviewKey(key);
    const c = activePeople.find((p) => rowKeyOf(p) === key);
    if (!c) return;
    if (!shown.some((s) => rowKeyOf(s) === key)) {
      mailTabEntry.current.picked = true;
      setStatusFilter("ALL"); setTrackFilter("ALL"); setGradeFilter("ALL"); setSearch("");
    }
    chooseRow(c);
  };
  const goStep = (n: number) => scrollToEl(n === 3 ? document.querySelector('[aria-label="3단계 승인 요청"]') : document.getElementById(`mail-step-${n}`));
  const fix = (to: FixTarget | "people") => {
    if (to === "explanation") { setExplOpen(true); scrollToEl(document.getElementById("mail-explanation")); return; }
    if (to === "people") { setFilter("problem"); scrollToEl(document.getElementById("mail-people")); return; }
    if (to === "step3") return goStep(3);
    if (to === "step4") return goStep(4);
    setNav(to);
  };

  if (!activeBatch || !candidates.length) return <section className="page-wrap">
    <div className="page-header"><div><div className="eyebrow">④ 메일 발송</div><h1>메일 발송</h1></div></div>
    <div className="empty-stage"><p>{emptyStageMessage(loading, candidates.length)}</p>{!candidates.length && <button className="btn-primary" onClick={() => setNav("status")}>처리 현황 보기</button>}</div>
  </section>;

  // 관리 탭에 저장한 테스트 사서함을 읽었으면 그 목록, 아직 못 읽었으면 앱 기본값
  const testMailboxes = choice?.recipients && "testMailboxList" in choice.recipients ? choice.recipients.testMailboxList : TEST_MAILBOXES;
  const band = modeState.kind === "ready" ? modeBand(modeState.testMode, testMailboxes, choice?.targets ?? activePeople.length)
    : unknownModeBand(modeState.kind === "error" ? modeState.message : null);
  const subject = noticeSubject(activeBatch.year, activeBatch.round, true).replace("{{Name}}", "받는 사람 이름");
  return <section className="page-wrap mail-page">
    <div className="page-header no-print"><div><div className="eyebrow">④ 메일 발송</div>
      <h1>메일 발송 · {activeBatch.year}년 {activeBatch.round}차{activeLabel ? ` · ${activeLabel}` : ""}{preview ? " (샘플)" : ""}</h1>
      <p>누구에게, 어떤 주소로, 어떤 메일이 나가는지 확인하고 승인을 요청합니다. 승인자가 승인하기 전에는 아무에게도 나가지 않습니다. 읽지 못한 항목은 추정하지 않고 「확인 전」 · 「확인 불가」로 표시합니다.</p></div></div>
    {grouped && group && <GroupSummary group={group} snaps={snaps} failures={groupFailures} activeKey={batchId} onSelect={requestFocus} disabled={busy} />}

    <ModeBandView band={band} />
    <SendSummaryCard choice={choice} people={activePeople.length} addressText={addressCheckText(addr)} addressBad={addr.problems.size > 0} checkCounts={checkCounts}
      subject={subject} testMode={testMode} testMailboxes={testMailboxes} scheduleFallback={choice?.row?.found ? scheduleText(choice.row.scheduledAt) : null}
      noticeStatus={noticeStatus ? `결과안내 「${noticeStatus}」 · ${Object.hasOwn(NOTICE_PHASES, noticeStatus) ? NOTICE_PHASES[noticeStatus as keyof typeof NOTICE_PHASES].text : "알 수 없는 상태입니다"}` : null} onAdmin={() => setNav("admin")} />
    <Stepper states={steps} onGo={goStep} />

    <section id="mail-step-1" className="panel-card mail-step" aria-label="1단계 점검">
      <div className="mail-step-head"><h2><span className="mail-step-badge">1</span>보내기 전 점검</h2>
        <p role="status"><b>할 일 {preTally.todo}</b> · 통과 {preTally.ok} · 모름 {preTally.unknown} <span className="mail-muted">(모름 = 아직 읽지 못해 확인할 수 없는 항목. 통과로 세지 않습니다)</span></p></div>
      <p className="mail-muted">모두 「통과」여야 안전하게 승인을 요청할 수 있습니다. 「할 일」 옆 단추를 누르면 바로 고치러 갑니다. 승인 요청 단추가 눌리는 조건(검수 확정 · 방식 선택 · 겹침 확인 등)은 3단계에서 그대로 지킵니다.</p>
      <CheckList items={preItems} onFix={fix} />
      <details id="mail-explanation" className="mail-more" open={explOpen} onToggle={(e) => setExplOpen((e.target as HTMLDetailsElement).open)}>
        <summary>해설지 링크 넣기 · 고치기 (기술분야별)</summary>
        <ExplanationLinksEditor batch={activeBatch} fields={[...new Set([...STD_FIELD_ORDER, ...activePlain.map(c => reportInputFromCandidate(c, activeBatch).stdField)])]} />
      </details>
      {!preview && <details className="mail-more">
        <summary>정오답 링크 파일 바꾸기 (invitation_links)</summary>
        <MonitoLinksReplacer key={`${activeBatch.year}-${activeBatch.round}`} year={activeBatch.year} round={activeBatch.round} disabled={busy} onSaved={() => m.setRefreshTick((t) => t + 1)}
          targets={(group?.members.length ? group.members.map((g) => ({ key: g.key, label: g.label, snap: snaps[g.key], runId: g.activeRunId }))
            : m.snapshot ? [{ key: batchId, label: activeLabel ?? batchId, snap: m.snapshot, runId: m.snapshot.batch.activeRunId }] : [])
            .map(({ key, label, snap, runId }) => ({ key, label, runId: (snap ? snap.batch.activeRunId : runId) ?? null, people: snap ? snap.candidates : null }))} />
      </details>}

      <div id="mail-people" className="mail-people-block">
        <h3>받는 사람 · 받을 메일</h3>
        <p className="mail-muted">표에서 한 사람을 누르면 그 사람이 받을 실제 메일이 아래에 보입니다. 주소 확인 결과는 목록을 쓰고 검증을 요청한 뒤에 채워집니다.</p>
        <RecipientTable rows={people.filter((p) => passes(filter, p.view))} filter={filter} setFilter={setFilter} counts={counts} chosen={shownKey} onPick={pickPerson} />
        {shownPerson && shownPlain && <div className="mail-real">
          <div className="mail-real-head">
            <b>{shownPerson.name} 님이 받을 메일</b>
            <span className="mail-muted">결과지 · 정오답 · 해설지는 첨부 파일이 아니라 본문의 링크 단추로 나갑니다.</span>
            {testMode && <span className="mail-test">시험 모드: 이 메일은 {shownPerson.name} 님 주소가 아니라 시험 사서함으로 갑니다.</span>}
          </div>
          {toolbarFor && selected && <>
            <div className="stage-toolbar no-print"><div className="stage-context"><span className="batch-pill">{activeBatch.year}년 {activeBatch.round}차{selectedLabel ? ` · ${selectedLabel}` : ""} {preview ? "샘플" : ""}</span><strong>{selected.name} · {selected.track}</strong>{drafts[selectedKey] && <span>미저장 편집</span>}</div>
              <div className="stage-actions"><button className="btn-secondary" onClick={() => setNav("review")}>A4 미리보기</button>
                <button className="btn-secondary" disabled={!canReviewRow || selected.aiStatus !== "검수완료" || !!drafts[selectedKey]} onClick={() => void handlePdf()} aria-busy={!!pdfProgress}
                  title="저장된 검수 확정본을 고해상도 이미지 기반 PDF로 생성·저장합니다. 글자 검색·선택은 지원하지 않습니다.">{pdfProgress ? <><span className="spinner" aria-hidden="true" />PDF 생성 중… {pdfElapsed}초</> : "PDF 생성·저장"}</button>
                {visiblePdf && <ExternalLink className="btn-secondary" href={new URL(visiblePdf.serverRelativePath, SITE).href}>저장 PDF 열기</ExternalLink>}
              </div></div>
            {!ownedActive && selectedLabel && <p className="group-owner-hint no-print" role="status">{selectedLabel} 분야 응시자입니다 · 저장하려면 목록에서 이 응시자를 눌러 분야를 바꾸세요. (지금 분야: {activeLabel})</p>}
            {(pdfProgress || visiblePdf) && <p role="status" className="pdf-inline-status no-print">{pdfProgress ? <><span className="spinner" aria-hidden="true" />{pdfProgress} · {pdfElapsed}초 경과 · 창을 닫지 마세요. 보통 10~30초 걸립니다.</> : `✔ ${notice || "검수 확정 PDF가 저장되었습니다."} 오른쪽 "저장 PDF 열기"를 누르세요.`}</p>}
          </>}
          <NoticeMailPreview m={buildReportModel(reportInputFromCandidate(shownPlain, activeBatch))} employeeId={shownPerson.id} email={shownPerson.email} monitoUrl={shownPerson.monitoUrl} batch={activeBatch} onOpenReport={() => { pickPerson(shownKey); setNav("review"); }} />
        </div>}
      </div>
    </section>

    <div id="mail-step-2" className="panel-card mail-step mail-steps23">
      <NoticeListPanel key={batchId} batch={activeBatch} candidates={activePlain} onChoice={setChoice} members={bundleOptions} />
      <div className="mail-after-write">
        <h3>목록을 쓴 뒤 확인할 것</h3>
        <p className="mail-muted">승인 요청 단추를 누르면 목록을 쓰고 검증을 요청합니다. 그 뒤 아래 항목이 채워집니다. 「모름」은 아직 쓰지 않았거나 읽지 못한 것입니다.</p>
        <CheckList items={afterItems} onFix={fix} />
      </div>
    </div>

    <section id="mail-step-4" className="mail-step" aria-label="4단계 결과">
      <div className="mail-step-head"><h2><span className="mail-step-badge">4</span>발송 결과</h2>
        {sendItem && <p role="status">{sendItem.state === "ok" ? "✓ " : ""}{sendItem.detail}</p>}</div>
      <OperationsStatusPanel batch={activeBatch} candidates={activePeople} statusOf={statusOf} held={held} preview={preview} run={runInfo} onRead={setOps} layout="mail" />
    </section>
  </section>;
}
