// ② 처리 현황. 고른 회차의 분야마다 한 줄(상태 · 진행 · 다음 할 일)을 보이고, 고른 분야의 진행 자세히 · 기술 정보 · 결과 자료는 아래에 둔다.
import { formatAverage, formatPercentile, formatQuestionRate } from "../domain/scoreDisplay";
import { WorkflowLegend } from "../components/WorkflowLegend";
import { PREVIEW_PROGRESS_NOTE, STEP_PROGRESS_ID, UPLOAD_STEPS } from "../domain/uploadSteps";
import { Badge, Card, MessageBar } from "../components/fluent";
import { BOARD_STEPS, boardRows, boardSummary, singleMember, type BoardMember, type BoardRow } from "../domain/statusBoard";
import { tallyOf, tallyText, type ReviewTally } from "../domain/reviewTally";
import { LogSummaryView } from "../components/LogSummaryView";
import { FailureCauses } from "../components/FailureCauses";
import { ExternalLink } from "../components/ExternalLink";
import { originOf, sourceUrl } from "../domain/failureCause";
import { SITE_URL } from "../data/environment";
import { GRADES } from "./useAppModel";
import type { ScreenProps } from "./contract";
import { useState } from "react";
import { loadSnapshot, errorMessage } from "../data/sharepoint";
import { readWorkbookFields, type WorkbookTarget } from "../data/roundWorkbookRead";
import { roundWorkbookTable, type WorkbookField } from "../domain/roundWorkbook";
import { singleSheetXlsx } from "../domain/simpleXlsx";
import "./StatusScreen.css";

/** 결과가 있어 엑셀에 사람 줄을 담는 분야 상태 */
const WORKBOOK_STATES = new Set<BoardRow["state"]>(["counting", "review", "confirm", "reviewed"]);
/** 저장된 원본 「열기」 주소의 앞부분 (Contoso · CDX 모두 environment.ts의 SITE_URL) */
const SITE_ORIGIN = originOf(SITE_URL);

function downloadBytes(bytes: Uint8Array, name: string) {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  const link = document.createElement("a"); link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}


export function StatusScreen({ m }: ScreenProps) {
  const { batchId, batches, snaps, busy, preview, snapshot, activeBatch, group, groupFailures, candidates, viewOf, questions, tracks, kpi, requestFocus, exportResults, progressPanel, setNav, setRefreshTick, lastUpdatedAt, activeLabel, statusOf, roundSummary } = m;
  const members: BoardMember[] = group?.members.map(x => ({ key: x.key, label: x.label, status: x.status })) ?? [singleMember(activeBatch, batchId, "이 회차")];
  const rows: BoardRow[] = preview ? [previewRow(tallyOf(candidates.map(statusOf)))] : boardRows({ members, snaps, failures: groupFailures, activeKey: batchId, summaries: roundSummary.summaries, summaryFailures: roundSummary.failures });
  const summary = boardSummary(rows);
  const roundTitle = activeBatch ? `${activeBatch.year}년 ${activeBatch.round}차` : "이 회차";
  const [xlsx, setXlsx] = useState<{ busy: boolean; text: string; failed?: boolean; detail?: string } | null>(null);
  const rowsLoading = !preview && rows.some(r => r.state === "loading");
  const workbookFields = rows.filter(r => WORKBOOK_STATES.has(r.state)).length;
  async function downloadWorkbook() {
    if (xlsx?.busy) return;
    const roundKey = group?.roundKey ?? batchId;
    try {
      let fields: WorkbookField[];
      if (preview) fields = [{ label: "샘플", people: candidates }];
      else {
        const targets: WorkbookTarget[] = rows.map(r => ({ key: r.key, label: r.label, ...(WORKBOOK_STATES.has(r.state) ? {} : { excluded: r.badge }) }));
        setXlsx({ busy: true, text: `분야 결과를 읽는 중 (0/${workbookFields})` });
        fields = await readWorkbookFields(roundKey, targets, { batches, cached: snaps, load: loadSnapshot },
          (done, total) => setXlsx({ busy: true, text: `분야 결과를 읽는 중 (${done}/${total})` }));
      }
      const table = roundWorkbookTable(fields);
      downloadBytes(singleSheetXlsx("응시자 결과", table.headers, table.rows), `Contoso_Contoso_${preview ? "샘플" : roundKey}_응시자결과.xlsx`);
      const people = fields.reduce((n, f) => n + (f.excluded ? 0 : f.people?.length ?? 0), 0);
      const skipped = fields.filter(f => f.excluded).length;
      setXlsx({ busy: false, text: `${people}명을 내려받았습니다.${skipped ? ` 결과가 없는 ${skipped}개 분야는 사유만 적었습니다.` : ""}` });
    } catch (error) {
      setXlsx({ busy: false, failed: true, text: "엑셀을 만들지 못했습니다. 잠시 뒤 다시 누르세요.", detail: errorMessage(error).slice(0, 200) });
    }
  }
  function act(row: BoardRow) {
    const kind = row.action?.kind;
    if (kind === "refresh") { setRefreshTick(t => t + 1); return; }
    if (kind === "upload") { setNav("upload"); return; }
    if (!preview && row.key !== batchId) requestFocus(row.key);
    if (kind === "review") setNav("review");
    else if (kind === "mail") setNav("mail");
    else setTimeout(() => document.getElementById(STEP_PROGRESS_ID)?.scrollIntoView?.({ behavior: "smooth", block: "start" }), 150);
  }
  return <main className="page-wrap pipeline-page status-page no-print">
    <div className="page-header"><div><div className="eyebrow">{roundTitle}{activeBatch?.examDate && activeBatch.examDate !== "미설정" ? ` · 시험일 ${activeBatch.examDate}` : ""}</div><h1>{roundTitle} 처리 현황</h1>
      <p>분야마다 지금 어디까지 왔는지, 다음에 무엇을 하면 되는지 보여 줍니다. 회차를 바꾸려면 위쪽 회차 선택을 쓰세요.{lastUpdatedAt ? ` · 마지막 확인 ${new Date(lastUpdatedAt).toLocaleTimeString("ko-KR")}` : ""}</p></div>
      <div className="sb-export">
        <button className="btn-secondary" disabled={!!xlsx?.busy || rowsLoading || (!preview && !workbookFields) || (preview && !candidates.length)}
          title={rowsLoading ? "분야 상태를 읽는 중입니다. 잠시 뒤 누르세요." : !preview && !workbookFields ? "처리가 끝난 분야가 없습니다." : "처리가 끝난 분야의 응시자 점수 · 등급 · 스킬별 정답률을 엑셀 한 시트로 내려받습니다."}
          onClick={() => void downloadWorkbook()}>{xlsx?.busy ? "엑셀 만드는 중…" : "엑셀 다운로드"}</button>
        {xlsx && <small className={xlsx.failed ? "sb-export-bad" : undefined} title={xlsx.detail} role="status">{xlsx.text}</small>}
      </div>
    </div>
    <div className="sb-kpis" role="group" aria-label="회차 요약">
      <div className="sb-kpi"><span>처리 끝난 분야</span><b>{summary.processed}<small> / {summary.fields}</small></b></div>
      <div className="sb-kpi"><span>검수 남은 사람</span>{summary.counting ? <b>세는 중</b> : <b>{summary.reviewLeft}<small> 명</small></b>}</div>
      <div className="sb-kpi"><span>처리 중인 분야</span><b>{summary.busy}<small> 개</small></b></div>
      <div className={`sb-kpi${summary.problems ? " sb-kpi-bad" : ""}`}><span>멈춘 · 실패한 분야</span><b>{summary.problems}<small> 개</small></b></div>
    </div>
    {summary.problems > 0 && <MessageBar intent="error" title={`${summary.problems}개 분야가 멈췄습니다. `}>아래 표에서 줄마다 이유와 할 일을 확인하세요.</MessageBar>}
    {preview && <MessageBar intent="info" title="읽기 전용 샘플입니다. ">실제 회차를 고르면 분야마다 한 줄씩 보입니다. 샘플에서는 저장 · 처리가 되지 않습니다.</MessageBar>}
    <Card className="sb-card" title="분야별 현황">
      <div className="table-wrap"><table className="status-board">
        <thead><tr><th scope="col">분야</th><th scope="col">지금 상태</th><th scope="col">진행</th><th scope="col">다음 할 일</th></tr></thead>
        <tbody>{rows.map(row => <tr key={row.key} className={`sb-row sb-${row.state}${row.active && rows.length > 1 ? " sb-active" : ""}`}>
          <th scope="row"><b>{row.label}</b><div className="sb-muted">{row.people === null ? "인원 확인 중" : `${row.people}명`}</div></th>
          <td><Badge tone={row.tone}>{row.badge}</Badge><div className="sb-detail">{row.detail}</div>
            {row.technical && <details className="sb-tech"><summary>자세히</summary><small title={row.technical}>{row.technical}</small></details>}
            {row.failure && <div className="sb-todo"><b>할 일:</b> {row.failure.todo}</div>}
            {row.failure?.causes && <FailureCauses causes={row.failure.causes} stored={row.stored} rawHint="이 분야를 고른 뒤 아래 「기술 정보 → 처리 기록 → 자세히 보기」" />}</td>
          <td><ol className="sb-steps" aria-label={`진행 단계: ${BOARD_STEPS[row.step]}${row.blocked ? "에서 멈춤" : ""}`}>
            {BOARD_STEPS.map((label, index) => <li key={label} className={index < row.step || row.done ? "sb-step-done" : index === row.step ? row.blocked ? "sb-step-bad" : "sb-step-now" : ""}>{label}</li>)}</ol></td>
          <td>{row.action && <button type="button" className={row.action.primary ? "btn-primary" : "btn-secondary"} disabled={busy && row.action.kind !== "upload"} onClick={() => act(row)}>{row.action.label}</button>}</td>
        </tr>)}</tbody>
      </table></div>
    </Card>
    <section className="panel-card step-card" id={STEP_PROGRESS_ID} aria-label="진행 자세히">
      <h2 className="step-title">진행 자세히{!preview && rows.length > 1 && activeLabel ? ` · ${activeLabel}` : ""}</h2>
      <p className="ix-help">{rows.length > 1 ? "표에서 「진행 자세히」를 누른 분야의 단계별 기록과 취소 · 이어서 처리 버튼입니다. " : ""}{UPLOAD_STEPS.progress.help}</p>
      {preview ? <p className="si-note" role="status">{PREVIEW_PROGRESS_NOTE}</p> : <>
        {progressPanel}</>}
    </section>
    <details className="panel-card status-help"><summary>직접 하는 일 · 자동으로 되는 일</summary><WorkflowLegend /></details>
    <details className="panel-card tech-details"><summary>기술 정보 (저장된 원본 파일 · 처리 기록) · 문제를 찾을 때만 엽니다</summary>
    <div className="split-grid">
      <section className="panel-card"><div className="panel-head"><div><h2>저장된 원본 파일</h2><p>파일이 저장됐다고 해서 내용 확인까지 끝난 것은 아닙니다.</p></div><span className="status-pill neutral">{snapshot?.sources.length ?? 0}개</span></div>
        {snapshot?.sources.length ? <div className="source-list">{snapshot.sources.map(s => { const url = s.path ? sourceUrl(SITE_ORIGIN, s.path) : null; return <details key={s.id} className="source-item"><summary><strong>{s.fileName}</strong><span>{s.rowCount}</span>
          <span className="source-actions"><span className="status-pill plain" title="저장 상태 표시입니다(링크 아님). 파일은 「열기」로 엽니다.">{s.status}</span>
            {url && <span className="source-open" onClick={e => e.preventDefault()}><ExternalLink href={url} className="open-link">열기</ExternalLink></span>}</span></summary>
          <dl className="source-meta"><div><dt>파일 확인값</dt><dd className="mono-cell">{s.joinKey}</dd></div><div><dt>저장 위치</dt><dd>{s.ruleNote}</dd></div></dl></details>; })}</div> :
          <div className="empty-upload-box">이 회차에 조회된 실제 원본이 없습니다. 샘플 원본은 자동 생성/업로드되지 않습니다.</div>}
      </section>
      <section className="panel-card"><div className="panel-head"><div><h2>처리 기록</h2><p>행 수 · 총점 · 응시자 · 문항 연결을 확인한 기록입니다.</p></div></div>
        {snapshot?.logs.length ? <LogSummaryView logs={snapshot.logs} stored={snapshot.run?.manifest} /> : <p>아직 처리 기록이 없습니다. 기록이 없으면 통과로 보지 않습니다.</p>}
      </section>
    </div>
    </details>
    <details className="panel-card ops-aggregate"><summary>이 회차 결과 자료 (결과 표 CSV · 직무별 현황 · 문항별 정답률)</summary>
    <div className="page-header"><div><p>개인 출력에는 타인 평균·석차·백분위를 표시하지 않습니다. 이 화면의 집계는 조회된 데이터에 한정됩니다.</p></div><button className="btn-secondary" disabled={!candidates.length} onClick={exportResults}>결과 테이블 CSV 내보내기 (업로드 입력 아님)</button></div>
    <div className="kpi-grid-4">{[["응시자", `${kpi.total}명`], ["평균 / 상위 10% 경계 (최근접 순위법)", `${kpi.average} / ${formatPercentile(candidates.map(c => viewOf(c).score.finalScore), .9)}점`], ["등급 취득", `${kpi.passed}/${kpi.total}명`], ["저장된 검수 확정", `${kpi.confirmed}/${kpi.total}명`]].map(([label, value]) => <div className="kpi-card" key={label}><div className="kpi-label">{label}</div><div className="kpi-value">{value}</div></div>)}</div>
<div className="split-grid"><section className="panel-card"><div className="panel-head"><h2>직무별 현황 · 등급 분포</h2></div><div className="table-wrap"><table className="clean-table"><thead><tr><th>직무</th><th>응시자</th><th>평균</th><th>75백분위</th><th>E / A / B / 무</th></tr></thead><tbody>
  {tracks.map(track => { const list = candidates.filter(c => c.track === track); const finals = list.map(c => viewOf(c).score.finalScore); return <tr key={track}><td>{track}</td><td>{list.length}명</td><td>{formatAverage(finals)}</td><td>{formatPercentile(finals, .75)}</td><td>{GRADES.map(g => list.filter(c => viewOf(c).score.grade === g).length).join(" / ")}</td></tr>; })}
</tbody></table></div></section><section className="panel-card"><div className="panel-head"><div><h2>문항별 실제 정답률</h2><p>저장된 QuestionBank + Responses 집계. 업로드가 없으면 데이터가 없습니다.</p></div></div><div className="table-wrap"><table className="clean-table"><thead><tr><th>직무 / 스킬</th><th>문항 제목</th><th>배점</th><th>정답률</th></tr></thead><tbody>{questions.map(q => <tr key={`${q.track}:${q.questionTitle}`}><td>{q.track} / {q.skillName}</td><td>{q.questionTitle}</td><td>{q.points}</td><td>{formatQuestionRate(q.correctRate)}</td></tr>)}</tbody></table></div></section></div>
      </details>
  </main>;
}

/** 읽기 전용 샘플: 실제 분야 대신 샘플 인물로 한 줄만 보여 준다 */
function previewRow(tally: ReviewTally): BoardRow {
  const reviewLeft = tally.left;
  return { key: "preview", label: "샘플", people: tally.total, active: true, failure: null, reviewLeft, done: false, blocked: false,
    state: reviewLeft ? "review" : "confirm", badge: reviewLeft ? `검수 대기 ${reviewLeft}명` : "회차 확정 전", tone: "warning",
    detail: `읽기 전용 샘플 인물입니다. ${tallyText(tally)}`, step: 2,
    action: { kind: "review", label: reviewLeft ? "검수하러 가기 →" : "검수 완료 처리하러 가기 →", primary: true } };
}
