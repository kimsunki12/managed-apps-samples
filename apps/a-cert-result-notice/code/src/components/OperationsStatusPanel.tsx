// 담당자 검토 · 메일 발송 · PDF 현황 (운영 현황 탭). 읽기가 기본이고, 앱이 쓰는 것은 「재발송 준비」(고른 오류 행을 대기로) 하나뿐이다
// 검수 진행과 Monito 링크는 화면에 있는 데이터로 바로 계산하고, 결과지 PDF · 해설지 링크 · 대상자 목록 · 결과안내는
// 「불러오기」를 눌렀을 때만 SharePoint에서 읽는다. 읽지 못한 쪽은 이유를 보이고 나머지는 그대로 보인다
// 한 회차의 안내 건이 여럿이면(전체 회차 안내 + 분야별 안내) 안내 건마다 상태를 보이고, 사람 기준 건수는 합쳐서 낸다
// 계산은 domain/operationsStatus.ts, 목록 읽기는 data/noticeStatusReader.ts, 재발송 준비는 domain/resendPlan.ts · data/noticeResend.ts
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { BatchRound, CandidateRecord } from "../data/store";
import { REVIEW_LIMIT } from "../data/reviewPolicy";
import { errorMessage } from "../data/sharepoint";
import { throttleSignal } from "../domain/throttleSignal";
import { loadExplanationLinks, loadPdfUrls, loadRoundNotices, loadRoundRecipientRows, prepareRecipientResend, type ResendOutcome, type ResendPick } from "../data/noticeLists";
import { isExplanationListMissing } from "../data/explanationLinkStore";
import type { RecipientRows, RoundNotice } from "../data/noticeStatusReader";
import { roundKeyOf } from "../domain/explanationLinks";
import { STD_FIELD_ORDER } from "../domain/fields";
import { reportInputFromCandidate } from "../domain/fromCandidate";
import { linkValueOrEmpty } from "../domain/noticeMail";
import { baseNoticeCode, ownBundleRows, scopeLabel } from "../domain/noticeScope";
import { ROUND_CONFIRM_TODO, isRoundConfirmed } from "../domain/reviewTally";
import {
  BOUNCE_PREFIX, NOTICE_PHASES, clipText, groupOverview, reviewCountsText, isReviewState, kstOrRaw, linkReadiness, reviewProgress, reviewerChecklist, scheduleText, sendSummary, summarizeChecklist, totalOfGroups,
  type CheckState, type GroupViewInput, type OpsGroupRow, type OpsPerson, type RunInfo, type SendBucket, type SendProblem,
} from "../domain/operationsStatus";
import { RESEND_NEXT_STEPS, isResendable, resendBlockReason } from "../domain/resendPlan";
import { OPS_REFRESH_SECONDS, canAutoRead, keepPreviousOnFailure } from "../domain/operationsAutoRead";
import "./operationsStatus.css";
import { ConfirmDialog } from "./ConfirmDialog";

type Source = "pdf" | "explanation" | "recipients" | "notice";
const SOURCE_NAME: Record<Source, string> = { pdf: "저장된 결과지 PDF", explanation: "해설지 링크 목록", recipients: "대상자 목록", notice: "결과안내 목록" };

export interface OpsRead {
  at: string;
  pdfKeys: ReadonlySet<string> | null;
  explanationFields: ReadonlySet<string> | null;
  recipients: RecipientRows | null;
  /** 이 회차의 결과안내 행 전부 (전체 회차 안내 · 분야별 안내). undefined: 읽지 못함 · 빈 배열: 읽었는데 행이 없음 */
  notices: RoundNotice[] | undefined;
  /** 결과안내 행을 한 번에 읽는 상한을 넘겨 일부만 읽었다 */
  noticesTruncated: boolean;
  errors: Partial<Record<Source, string>>;
  /** 자동으로 읽다 실패해 직전에 읽은 값을 그대로 보이는 쪽 */
  stale?: Source[];
}

// 색만으로 구분하지 않도록 상태는 글자로도 적는다
const CHECK_BADGE: Record<CheckState, { text: string; tone: string }> = {
  ok: { text: "확인됨", tone: "ok" }, todo: { text: "할 일", tone: "warn" }, unknown: { text: "모름", tone: "none" },
};
const SEND_TONE: Record<SendBucket, string> = { 발송완료: "ok", 대기: "none", 발송중: "warn", 반송: "err", 오류: "err", 확인필요: "err", 제외: "none", 목록없음: "warn", 기타: "warn" };
const SEND_ORDER: SendBucket[] = ["발송완료", "대기", "발송중", "반송", "오류", "확인필요", "제외", "목록없음", "기타"];
/** 확인할 사람 표에 한 번에 보이는 줄 수. 재발송 준비로 줄이면 다시 불러올 때 나머지가 이어서 보인다 */
const PROBLEM_ROWS = 200;
/** 읽지 못했거나 아직 읽기 전이라 알 수 없는 칸. 0이나 빈칸으로 적으면 「없음」으로 읽히므로 이 말로 적는다 */
const CANNOT_CHECK = "확인 불가";

function Badge({ tone, children }: { tone: string; children: string }) {
  return <span className={`ops-badge ${tone}`}>{children}</span>;
}

function LinkCard({ title, figure, lines }: { title: string; figure: string; lines: string[] }) {
  return <div className="ops-card"><div className="ops-card-title">{title}</div><div className="ops-card-figure">{figure}</div>
    {lines.map((line) => <div key={line} className="ops-muted">{line}</div>)}</div>;
}

type GroupKind = "send" | "links";
/** 기술분야별 · 조직별 표. send: 메일 발송 성공 · 반송 · 실패 / links: 결과지 PDF · 링크 생성. 읽지 못한 칸(null)은 「확인 불가」 */
function GroupTable({ title, head, kind, groups }: { title: string; head: string; kind: GroupKind; groups: OpsGroupRow[] }) {
  const cell = (n: number | null, total: number) => (n === null ? CANNOT_CHECK : `${n}/${total}`);
  const rows = [...groups, totalOfGroups(groups)];
  return <div className="ops-block"><h3>{title}</h3>
    <div className="table-wrap"><table className="ops-table">
      <thead>{kind === "send"
        ? <tr><th>{head}</th><th>인원</th><th>발송 성공</th><th>반송</th><th>실패·확인필요</th><th>아직 안 나감</th><th>목록 없음·제외</th></tr>
        : <tr><th>{head}</th><th>인원</th><th>결과지 PDF 저장</th><th>정오답 링크</th><th>해설지 링크</th><th>메일 링크 칸 3개 채움</th></tr>}</thead>
      <tbody>{rows.map((g, i) => <tr key={g.group} className={i === rows.length - 1 ? "ops-total" : undefined}><td>{g.group}</td><td>{g.total}</td>
        {kind === "send"
          ? <><td>{g.sent}</td><td className={g.bounce ? "ops-bad" : undefined}>{g.bounce}</td><td className={g.failed ? "ops-bad" : undefined}>{g.failed}</td><td>{g.pending}</td><td>{g.notSent}</td></>
          : <><td>{cell(g.pdfSaved, g.total)}</td><td>{cell(g.monito, g.total)}</td><td>{cell(g.explanation, g.total)}</td><td>{cell(g.mailLinks, g.total)}</td></>}</tr>)}</tbody>
    </table></div></div>;
}

/** 메일 발송 화면 배치: 체크리스트는 화면이 따로 보이고, 링크 · PDF · 분야별 표 · 검수 진행은 「자세히」 안에 접는다 (내용 · 동작은 같다) */
function MailDetails({ mail, children }: { mail: boolean; children: ReactNode }) {
  if (!mail) return <>{children}</>;
  return <details className="ops-more"><summary>자세히 · 링크 · 결과지 PDF 현황, 기술분야별 · 조직별 표, 검수 진행</summary>{children}</details>;
}

export function OperationsStatusPanel({ batch, candidates, statusOf, held, preview, run, onRead, layout }: {
  batch: BatchRound;
  candidates: CandidateRecord[];
  /** 화면의 검수 상태(자동통과 · 검수완료 · 검수대상 · 미저장). App.tsx의 statusOf */
  statusOf: (c: CandidateRecord) => string;
  /** 검수 대상 상한을 넘겨 처리가 보류된 회차인가 */
  held: boolean;
  /** 시연용 회차. SharePoint를 읽지 않는다 */
  preview: boolean;
  /** 공개된 처리 실행의 상태 (이 앱이 이미 읽어 둔 값). 없으면 null, 시연용이면 undefined */
  run?: RunInfo | null;
  /** 읽은 값이 바뀔 때마다 알린다 (메일 발송 화면이 같은 값으로 받는 사람 표를 그린다. 읽기를 두 번 하지 않게) */
  onRead?: (read: OpsRead | null) => void;
  layout?: "mail";
}) {
  const [read, setRead] = useState<OpsRead | null>(null);
  const onReadRef = useRef(onRead);
  onReadRef.current = onRead;
  useEffect(() => { onReadRef.current?.(read); }, [read]);
  const [loading, setLoading] = useState(false);
  // 재발송 준비 진행(처리한 사람 / 고른 사람)과 마지막 결과. 결과는 다시 불러와도 남겨 담당자가 읽을 수 있게 한다
  const [resendBusy, setResendBusy] = useState<{ done: number; total: number } | null>(null);
  const [outcomes, setOutcomes] = useState<ResendOutcome[] | null>(null);
  const seq = useRef(0);
  const inFlight = useRef(false);
  const lastAt = useRef(0);
  const resendSeq = useRef(0);
  // 회차가 바뀌면 읽은 값을 버린다. 그 사이 늦게 도착한 이전 회차의 응답은 seq로 거른다
  useEffect(() => { seq.current++; resendSeq.current++; inFlight.current = false; setRead(null); setLoading(false); setOutcomes(null); setResendBusy(null); }, [batch.id, batch.activeRunId]);

  /** 고른 사람을 「대기」로 되돌린 뒤 다시 불러와 줄어든 목록을 보인다. 안내 건마다 막히거나 실패한 것은 outcomes에 이유가 담긴다 */
  async function resend(picks: ResendPick[]) {
    const mine = ++resendSeq.current;
    setOutcomes(null);
    setResendBusy({ done: 0, total: picks.length });
    let result: ResendOutcome[];
    try { result = await prepareRecipientResend(batch, picks, (done, total) => { if (mine === resendSeq.current) setResendBusy({ done, total }); }); }
    catch (e) { result = [{ noticeCode: baseNoticeCode(batch), error: clipText(errorMessage(e), 300) }]; }
    if (mine !== resendSeq.current) return;
    setOutcomes(result);
    setResendBusy(null);
    await load();
  }

  /** quiet: 자동으로 읽을 때. 단추를 「읽는 중」으로 바꾸지 않고, 읽지 못한 쪽은 직전에 읽은 값을 그대로 둔다 */
  async function load(quiet = false) {
    const mine = ++seq.current;
    inFlight.current = true;
    if (!quiet) setLoading(true);
    // 대상자 행은 이 회차의 안내 건(전체 + 분야별 + 이 회차를 담은 묶음) 코드를 알아야 읽을 수 있다. 결과안내 목록을 못 읽으면 대상자 행도 읽지 못한 것으로 둔다 (일부만 읽고 모자라게 보이지 않게)
    // 묶음 안내(J112)의 행은 이 회차 사람 것만 센다. 다른 회차 사람은 그 회차의 운영 현황에서 보인다
    const noticesRead = loadRoundNotices(batch);
    const ids = new Set(candidates.map((c) => c.id));
    const recipientsRead = noticesRead.then((r) => loadRoundRecipientRows(batch, r.notices).then((read) => ({ ...read, rows: ownBundleRows(read.rows, ids) })), (e: unknown) => {
      throw new Error(`이 회차의 결과안내 목록을 읽지 못해 대상자 행이 어느 안내 건의 것인지 알 수 없습니다. ${errorMessage(e)}`);
    });
    const [pdf, explanation, recipients, notices] = await Promise.allSettled([
      loadPdfUrls(batch), loadExplanationLinks(roundKeyOf(batch)), recipientsRead, noticesRead,
    ]);
    if (mine !== seq.current) return;
    const errors: OpsRead["errors"] = {};
    const failed = (source: Source, r: PromiseSettledResult<unknown>) => { if (r.status === "rejected") errors[source] = clipText(errorMessage(r.reason), 200); };
    failed("pdf", pdf); failed("explanation", explanation); failed("recipients", recipients); failed("notice", notices);
    // 메일 버튼으로 쓸 수 있는 주소만 「있음」으로 센다 (안내 목록 쓰기와 같은 기준)
    const usable = (entries: Iterable<[string, string]>) => new Set([...entries].filter(([, url]) => linkValueOrEmpty(url)).map(([key]) => key));
    // 해설지 링크 목록 자체가 없으면 넣은 링크는 하나도 없는 것이다(할 일). 오류 안내는 그대로 보인다. 그 밖의 읽기 실패만 「모름」으로 둔다
    const explanationFields = explanation.status === "fulfilled"
      ? usable([...explanation.value].map(([field, link]): [string, string] => [field, link.url]))
      : isExplanationListMissing(explanation.reason) ? new Set<string>() : null;
    const fresh: OpsRead = {
      at: new Date().toLocaleTimeString("ko-KR"),
      pdfKeys: pdf.status === "fulfilled" ? usable(pdf.value) : null,
      explanationFields,
      recipients: recipients.status === "fulfilled" ? recipients.value : null,
      notices: notices.status === "fulfilled" ? notices.value.notices : undefined,
      noticesTruncated: notices.status === "fulfilled" && notices.value.truncated,
      errors,
    };
    inFlight.current = false;
    lastAt.current = Date.now();
    setRead((prev) => (quiet ? keepPreviousOnFailure(prev, fresh) : fresh));
    setLoading(false);
  }

  // 화면이 열려 있고 탭이 보이는 동안 읽는다 (열 때 한 번 + 간격마다). 읽기만 하며, 읽는 중이면 겹쳐 읽지 않는다
  const loadRef = useRef(load);
  loadRef.current = load;
  const readRef = useRef<OpsRead | null>(null);
  readRef.current = read;
  const guardRef = useRef({ loading, resendBusy, preview, hasPeople: candidates.length > 0 });
  guardRef.current = { loading, resendBusy, preview, hasPeople: candidates.length > 0 };
  const hasPeople = candidates.length > 0;
  useEffect(() => {
    const tick = () => {
      const g = guardRef.current;
      // 429로 멈춘 동안(J94)도 숨김처럼 건너뛴다. 멈춤이 끝나면 아래 onResume이 1번 읽는다
      const visible = (typeof document === "undefined" || document.visibilityState === "visible") && !throttleSignal.paused();
      if (!canAutoRead({ visible, loading: g.loading || inFlight.current, resendBusy: !!g.resendBusy, preview: g.preview, hasPeople: g.hasPeople })) return;
      // 아직 읽은 값이 없는 첫 읽기는 평소처럼 「읽는 중」을 보인다
      void loadRef.current(!!readRef.current);
    };
    tick();
    const timer = setInterval(tick, OPS_REFRESH_SECONDS * 1000);
    const onShow = () => { if (document.visibilityState === "visible" && Date.now() - lastAt.current >= OPS_REFRESH_SECONDS * 1000) tick(); };
    document.addEventListener("visibilitychange", onShow);
    const offResume = throttleSignal.onResume(onShow);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", onShow); offResume(); };
  }, [batch.id, batch.activeRunId, hasPeople]);

  const people: OpsPerson[] = candidates.map((c) => {
    const state = statusOf(c);
    return { id: c.id, field: reportInputFromCandidate(c, batch).stdField, dept: c.dept, hasMonitoLink: !!linkValueOrEmpty(c.monitoUrl),
      reviewState: isReviewState(state) ? state : "검수대상" };
  });
  const names = new Map(candidates.map((c) => [c.id, c.name] as const));
  return <OperationsStatusView people={people} names={names} baseCode={baseNoticeCode(batch)} hasRun={!!batch.activeRunId} held={held} preview={preview} run={run} loading={loading} read={read} onLoad={() => void load()}
    resend={{ busy: resendBusy, outcomes, onResend: (picks) => void resend(picks) }} layout={layout} roundConfirmed={preview ? undefined : isRoundConfirmed(batch.status)} />;
}

/** 재발송 준비를 부르는 쪽이 화면에 넘기는 것. 화면은 이것이 없으면 읽기 전용으로 그려진다 */
export interface ResendControl {
  /** 되돌리는 중이면 진행(처리한 사람 / 고른 사람) */
  busy: { done: number; total: number } | null;
  /** 마지막 재발송 준비의 안내 건별 결과 */
  outcomes: readonly ResendOutcome[] | null;
  onResend: (picks: ResendPick[]) => void;
}

/** 화면 그리기만 한다 (불러오기 · 재발송 준비 상태는 받아서 쓴다). 읽은 값만 바꿔 가며 화면을 확인할 수 있게 따로 뒀다 */
export function OperationsStatusView({ people, names, baseCode, hasRun, held, preview, run, loading, read, onLoad, resend, layout, roundConfirmed }: {
  people: readonly OpsPerson[];
  /** 응시자 id → 이름 */
  names: ReadonlyMap<string, string>;
  /** 이 회차의 전체 회차 안내 코드. 분야 안내 코드를 화면 이름으로 바꾸는 기준 */
  baseCode: string;
  /** 이 회차에 공개된 실행이 있는가 (없으면 저장된 PDF도 없다) */
  hasRun: boolean;
  held: boolean;
  preview: boolean;
  /** 공개된 처리 실행의 상태. undefined이면 처리 실행 항목을 보이지 않는다 */
  run?: RunInfo | null;
  loading: boolean;
  read: OpsRead | null;
  onLoad: () => void;
  /** 없으면 재발송 준비 없이 읽기만 보인다 */
  resend?: ResendControl;
  layout?: "mail";
  /** 회차(Batch)가 확정(Confirmed)인가. 모르면(시연용 등) 생략 */
  roundConfirmed?: boolean;
}) {
  const mail = layout === "mail";
  const rows = read?.recipients?.rows ?? null;
  const review = reviewProgress(people, REVIEW_LIMIT, held);
  const links = linkReadiness(people, { pdfKeys: read?.pdfKeys ?? null, explanationFields: read?.explanationFields ?? null }, STD_FIELD_ORDER);
  const send = rows ? sendSummary(people, rows) : null;
  const labelOf = (code: string) => scopeLabel(code, baseCode);
  const items = reviewerChecklist({ review, links, send, notices: read?.notices, labelOf, run, roundConfirmed });
  const tally = summarizeChecklist(items);
  const groupInput: GroupViewInput = { people, recipients: rows, pdfKeys: read?.pdfKeys ?? null, explanationFields: read?.explanationFields ?? null };
  const groupsBy = (by: "field" | "dept") => groupOverview(groupInput, by, by === "field" ? STD_FIELD_ORDER : []);
  const mailLinkTotal = totalOfGroups(groupsBy("field")).mailLinks;
  const fieldOf = new Map(people.map((p) => [p.id, p.field] as const));
  const unread = (source: Source) => (!read ? "불러오기 전입니다" : read.errors[source] ? "읽지 못했습니다" : "");
  const notices = read?.notices;
  const phaseText = (status: string) => (Object.hasOwn(NOTICE_PHASES, status) ? NOTICE_PHASES[status].text : "");
  const countsText = (code: string) => {
    const counts = send?.byCode.find((g) => g.code === code)?.counts;
    return counts ? SEND_ORDER.filter((b) => counts[b]).map((b) => `${b} ${counts[b]}`).join(" · ") : "";
  };

  // 재발송 준비: 고른 행은 새로 불러오면 사라진다 (되돌린 행은 더 이상 오류가 아니므로)
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [askResend, setAskResend] = useState<ResendPick[] | null>(null);
  useEffect(() => { setPicked(new Set()); }, [read]);
  const pickKey = (p: SendProblem) => `${p.noticeCode}|${p.id}`;
  /** 그 안내 건에서 재발송 준비를 할 수 없는 이유 (결과안내 상태로만 본다. 쓰기 직전에 앱이 다시 확인한다). 할 수 있으면 null */
  const blockOf = (code: string | undefined): string | null => {
    if (!code) return "이 행이 어느 안내 건의 것인지 알 수 없습니다";
    const notice = notices?.find((n) => n.code === code);
    return notice ? resendBlockReason({ status: notice.status }) : "이 안내 건의 결과안내 행을 읽지 못했습니다";
  };
  const shown = send ? send.problems.slice(0, PROBLEM_ROWS) : [];
  const selectable = resend ? shown.filter((p) => isResendable(p) && !blockOf(p.noticeCode)) : [];
  const chosen = selectable.filter((p) => picked.has(pickKey(p)));
  const allChosen = selectable.length > 0 && chosen.length === selectable.length;
  const blockedNotes = [...new Map((send?.problems ?? []).filter((p) => isResendable(p) && blockOf(p.noticeCode)).map((p) => [p.noticeCode as string, blockOf(p.noticeCode) as string] as const))];
  const resendable = (send?.problems ?? []).some(isResendable);
  const resetTotal = (resend?.outcomes ?? []).reduce((sum, o) => sum + ("result" in o ? o.result.reset.length : 0), 0);
  const toggle = (p: SendProblem) => setPicked((now) => { const next = new Set(now); const key = pickKey(p); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  const toggleAll = () => setPicked(allChosen ? new Set() : new Set(selectable.map(pickKey)));

  return (
    <section className="panel-card ops-wrap" aria-label="담당자 검토 · 메일 발송 · PDF 현황">
      <div className="panel-head"><div><h2>{mail ? "발송 결과 · 다시 보내기 준비" : "담당자 검토 · 메일 발송 · PDF 현황"}</h2>
        {mail ? <p>사람별로 발송완료 · 반송 · 실패를 봅니다. 화면이 보이는 동안 {OPS_REFRESH_SECONDS}초마다 다시 읽습니다. 실패한 사람은 아래 「확인할 사람」 표에서 골라 「재발송 준비」(다시 보내기 준비)를 누르면 「대기」로 돌아가고, 검증 · 승인을 다시 거친 뒤에 나갑니다.</p>
        : <p>검수 진행과 Monito 링크는 화면의 데이터로 바로 계산합니다. 결과지 PDF · 해설지 링크 · 대상자 검증 · 발송 상태는 이 화면을 열 때 SharePoint에서 읽고, 화면이 보이는 동안 {OPS_REFRESH_SECONDS}초마다 다시 읽습니다. 바로 확인하려면 「불러오기」를 누르세요. 불러오기는 읽기만 합니다. 이 화면이 바꾸는 것은 「재발송 준비」(고른 오류 행을 「대기」로) 하나뿐입니다.</p>}</div>
        <button className="btn-secondary" disabled={preview || loading || !people.length || !!resend?.busy} onClick={onLoad}>{loading ? "읽는 중…" : read ? "다시 불러오기" : "링크·발송 현황 불러오기"}</button></div>
      {preview && <p className="ops-muted">시연용 회차는 SharePoint를 읽지 않습니다. 검수 진행과 Monito 링크만 계산합니다.</p>}
      {read && <p className="ops-muted" role="status">불러온 시각 {read.at}</p>}
      {read && (Object.keys(read.errors) as Source[]).map((source) => <p key={source} role="alert" className="runtime-error">{SOURCE_NAME[source]}을(를) 읽지 못했습니다. {read.errors[source]}{read.stale?.includes(source) && " 직전에 읽은 값을 그대로 보이는 중입니다."}</p>)}
      {!people.length ? <p className="ops-muted">응시자 데이터가 없어 점검할 것이 없습니다.</p> : <>
        {!mail && <div className="ops-block"><h3>담당자 검토 체크리스트</h3>
          <p role="status"><b>할 일 {tally.todo}</b> · 확인됨 {tally.ok} · 모름 {tally.unknown} <span className="ops-muted">(모름 = 아직 불러오지 않았거나 읽지 못해 확인할 수 없는 항목. 통과로 세지 않습니다)</span></p>
          <ul className="ops-checks">{items.map((item) => <li key={item.id}><Badge tone={CHECK_BADGE[item.state].tone}>{CHECK_BADGE[item.state].text}</Badge>
            <span>{item.label}</span><span className="ops-detail">{item.detail}</span></li>)}</ul></div>}

        <div className="ops-block"><h3>메일 발송 현황 (성공 · 반송 · 실패)</h3>
          {!read ? <p className="ops-muted">{CANNOT_CHECK}: 「링크·발송 현황 불러오기」를 누르면 결과안내 목록과 대상자 목록을 읽습니다.</p> : <>
          {notices === undefined ? <p>결과안내 상태를 읽지 못했습니다 ({CANNOT_CHECK}).</p>
            : !notices.length ? <p>결과안내 행이 없습니다.</p>
            : <ul className="ops-notices">{notices.map((n) => <li key={n.code}>
              <b>{labelOf(n.code)}</b> <span className="ops-muted">{n.code}</span> · 결과안내 상태 <b>{n.status}</b>{phaseText(n.status) && ` · ${phaseText(n.status)}`} · {scheduleText(n.scheduledAt)}
              {notices.length > 1 && countsText(n.code) && <span className="ops-muted"> · 대상자 {countsText(n.code)}</span>}</li>)}</ul>}
          {read.noticesTruncated && <p role="alert" className="runtime-error">결과안내 행이 한 번에 읽는 상한을 넘어 일부만 읽었습니다. 안내 건이 모자랄 수 있습니다.</p>}
          {send ? <>
            <div className="ops-pills">{SEND_ORDER.map((b) => <span key={b} className={`ops-badge ${send.counts[b] ? SEND_TONE[b] : "none"}`}>{b} {send.counts[b]}</span>)}</div>
            <p>반송 <b>{send.counts.반송}</b>명 · 그 밖의 발송 오류 <b>{send.counts.오류}</b>명 · 확인필요 <b>{send.counts.확인필요}</b>명</p>
            <p className="ops-muted">반송은 반송 처리 흐름(FL-M05)이 행을 「오류」로 바꾸고 사유를 「{BOUNCE_PREFIX}」으로 시작해 적은 것입니다. 그 밖의 발송 오류는 메일이 나가지 못한 것이 확실한 행이고, 확인필요는 나갔는지 불확실한 행입니다.</p>
            <p className="ops-muted">마지막 발송 시각 {send.lastSentAt ? kstOrRaw(send.lastSentAt) : "없음"} · 읽은 대상자 행 {send.rowCount}개
              {send.outsideRoster > 0 && ` · 응시자 명단에 없는 사람 ${send.outsideRoster}명 (이전 실행에서 남은 행일 수 있습니다)`}
              {send.duplicateRows > 0 && ` · 같은 안내 건에서 같은 사람의 행이 겹침 ${send.duplicateRows}개 (대상자 목록의 고유 키가 깨졌습니다)`}</p>
            {send.crossNotice.length > 0 && <p role="alert" className="runtime-error">{send.crossNotice.length}명이 안내 건 두 곳 이상에 올라 있어 같은 결과를 두 번 받을 수 있습니다:{" "}
              {send.crossNotice.slice(0, 5).map((c) => `${names.get(c.id) ?? c.id}(${c.codes.map(labelOf).join(" · ")})`).join(", ")}{send.crossNotice.length > 5 && ` 외 ${send.crossNotice.length - 5}명`}.
              아직 보내지 않은 쪽 행을 SharePoint 대상자 목록에서 SendStatus 「제외」로 바꾸세요. 이미 「발송완료」인 행은 되돌릴 수 없습니다.</p>}
            {read.recipients?.truncated && <p role="alert" className="runtime-error">대상자 행이 한 번에 읽는 상한을 넘어 일부만 읽었습니다. 위 건수가 모자랄 수 있습니다.</p>}
            <p className="ops-muted">「발송완료」는 메일 서버가 받아 간 것까지입니다. 받은 사람의 수신함에 닿았는지는 이 화면이 알지 못합니다. 나중에 되돌아온 반송 메일은 반송 처리 흐름(FL-M05)이 그 사람의 행을 바꾼 뒤에야 위 「반송」으로 세므로, 그 흐름이 켜져 있지 않으면 반송은 0으로 보입니다.</p>
          </> : <p className="ops-muted">대상자 목록을 읽지 못해 발송 건수를 알 수 없습니다 ({CANNOT_CHECK}).</p>}</>}</div>

        <MailDetails mail={mail}>
        {send && rows ? <>
          <GroupTable title="기술분야별 메일 발송" head="기술분야" kind="send" groups={groupsBy("field")} />
          <GroupTable title="조직별 메일 발송" head="조직 (원천 「부서」)" kind="send" groups={groupsBy("dept")} />
        </> : read && <p className="ops-muted">기술분야별 · 조직별 메일 발송 결과: {CANNOT_CHECK} (대상자 목록을 읽지 못했습니다)</p>}

        <div className="ops-block"><h3>링크 · 결과지 PDF 생성 현황</h3>
          <div className="ops-cards">
            <LinkCard title="결과지 PDF 저장" figure={links.pdf ? `${links.pdf.have}/${links.total}명` : unread("pdf") ? `${CANNOT_CHECK} (${unread("pdf")})` : "—"}
              lines={[...(links.pdf?.missing ? [`저장 전 ${links.pdf.missing}명`] : []), ...(!hasRun ? ["공개된 실행이 없어 저장된 PDF가 없습니다"] : [])]} />
            <LinkCard title="정오답(Monito) 링크" figure={`${links.monito.have}/${links.total}명`} lines={links.monito.missing ? [`링크 없음 ${links.monito.missing}명`] : []} />
            <LinkCard title="해설지 링크 (기술분야 단위)" figure={links.explanation ? `${links.explanation.have}/${links.total}명` : unread("explanation") ? `${CANNOT_CHECK} (${unread("explanation")})` : "—"}
              lines={links.explanation?.missingFields.length ? [`없는 분야 ${links.explanation.missingFields.length}개: ${links.explanation.missingFields.join(", ")}`] : []} />
            <LinkCard title="대상자 목록의 메일 링크 칸 3개 채움" figure={mailLinkTotal !== null ? `${mailLinkTotal}/${links.total}명` : read ? CANNOT_CHECK : "—"}
              lines={send?.detail ? [`결과지 칸 비어 있음 ${send.detail.missingPdf}명 · 정오답 ${send.detail.missingMonito}명 · 해설지 ${send.detail.missingExplanation}명`] : []} /></div>
          <p className="ops-muted">결과지 PDF 저장은 「저장 성공」을 남긴 기록으로만 셉니다. 저장에 실패하면 기록이 남지 않아 「저장 전」으로 보이고, 실패 이유는 이 화면이 알지 못합니다 (전체 PDF 일괄 생성 결과 또는 「검수」 화면에서 확인). 링크가 없는 사람의 메일에서는 그 칸이 버튼 대신 회색 「링크 준비 중」 상자로 나갑니다.</p></div>
        <GroupTable title="기술분야별 링크 · PDF" head="기술분야" kind="links" groups={groupsBy("field")} />
        <GroupTable title="조직별 링크 · PDF" head="조직 (원천 「부서」)" kind="links" groups={groupsBy("dept")} />

        <div className="ops-block"><h3>검수 진행</h3>
          <div className="ops-bar" role="progressbar" aria-label="검수 진행 (자동 통과 포함)" aria-valuemin={0} aria-valuemax={review.total} aria-valuenow={review.done}>
            <span style={{ width: `${(review.done / review.total) * 100}%` }} /></div>
          <p>{reviewCountsText(review)}{roundConfirmed === undefined ? "" : roundConfirmed ? " · 회차 확정됨" : " · 회차 확정 전"}</p>
          {!review.remaining && roundConfirmed === false && <p className="ops-muted">{ROUND_CONFIRM_TODO}</p>}
          <p className="ops-muted">서버가 처리를 보류하는 검수 대상 상한은 {review.limit}명입니다. 처리 시점에 데이터 이상·판정 불가·진단 문장 점검 실패로 센 사람 수라, 검수를 마친 사람이 빠지는 위 「검수대상」과 다를 수 있습니다. 바이브코딩 대상·자격증 가점은 「확인 권장」 안내일 뿐 세지 않습니다.</p></div>
        </MailDetails>

        {send && rows && <>
          {send.problems.length > 0 && <div className="ops-block"><h3>확인할 사람 {send.problems.length}명</h3>
            <div className="table-wrap"><table className="ops-table ops-left"><thead><tr>
              {resend && <th className="ops-check"><input type="checkbox" aria-label="재발송 준비할 수 있는 사람 모두 선택" checked={allChosen} disabled={!selectable.length || !!resend.busy || loading} onChange={toggleAll} /></th>}
              <th>이름</th><th>기술분야</th>{(notices?.length ?? 0) > 1 && <th>안내 건</th>}<th>상태</th><th>사유</th></tr></thead>
              <tbody>{shown.map((p) => {
                const why = isResendable(p) ? blockOf(p.noticeCode) : "확인필요는 나갔는지 불확실한 행이라 재발송 준비 대상이 아닙니다";
                const key = pickKey(p);
                return <tr key={key}>
                  {resend && <td className="ops-check">{isResendable(p) ? <input type="checkbox" aria-label={`${names.get(p.id) ?? p.id} 재발송 준비 선택`} checked={picked.has(key)}
                    disabled={!!why || !!resend.busy || loading} title={why ?? undefined} onChange={() => toggle(p)} /> : null}</td>}
                  <td>{names.get(p.id) ?? p.id}</td><td>{fieldOf.get(p.id) ?? ""}</td>{(notices?.length ?? 0) > 1 && <td>{p.noticeCode ? labelOf(p.noticeCode) : ""}</td>}
                  <td><Badge tone="err">{p.status}</Badge></td><td>{p.errorMessage ? clipText(p.errorMessage) : "사유가 적혀 있지 않습니다"}</td></tr>;
              })}</tbody></table></div>
            {send.problems.length > PROBLEM_ROWS && <p className="ops-muted">외 {send.problems.length - PROBLEM_ROWS}명은 이 표에 나오지 않았습니다. 앞쪽을 처리하고 다시 불러오면 이어서 보입니다. SharePoint 대상자 목록에서도 볼 수 있습니다.</p>}
            {resend && send.problems.some((p) => p.status === "확인필요") && <p className="ops-muted">확인필요는 나갔는지 불확실한 행이라 재발송 준비 대상이 아닙니다. 보낸 편지함에서 나갔는지 확인한 뒤 SharePoint에서 직접 정하세요.</p>}
            {resend && blockedNotes.map(([code, why]) => <p key={code} className="ops-muted">{labelOf(code)} 안내 건은 재발송 준비를 할 수 없습니다: {why}</p>)}
            {resend && resendable && <div className="ops-actions">
              <button type="button" className="btn-secondary" disabled={!chosen.length || !!resend.busy || loading || preview} onClick={() => setAskResend(chosen.map((p) => ({ noticeCode: p.noticeCode as string, employeeId: p.id })))}>
                {resend.busy ? `되돌리는 중… ${resend.busy.done}/${resend.busy.total}` : `선택한 ${chosen.length}명 재발송 준비`}</button>
              <span className="ops-muted">고른 사람의 발송 상태를 「대기」로 바꾸고 사유를 지웁니다. 메일은 나가지 않으며 「발송완료」인 사람은 고를 수 없습니다.</span></div>}
            {resend && askResend && <ConfirmDialog title="재발송 준비를 할까요?" confirmLabel={`${askResend.length}명 재발송 준비`} onCancel={() => setAskResend(null)}
              onConfirm={() => { const picks = askResend; setAskResend(null); resend.onResend(picks); }}>
              <p><b>{askResend.length}명의 발송 상태를 「대기」로 되돌립니다.</b> 메일은 지금 나가지 않습니다. 다시 보내려면 그 뒤 데이터 검증 → 테스트 발송·승인 → 발송을 다시 거칩니다.</p>
              <p>{askResend.slice(0, 10).map((p) => names.get(p.employeeId) ?? p.employeeId).join(", ")}{askResend.length > 10 ? ` 외 ${askResend.length - 10}명` : ""}</p>
            </ConfirmDialog>}
          </div>}
          {resend?.outcomes && <div className="ops-block ops-resend-result" role="status"><h3>재발송 준비 결과</h3>
            {resend.outcomes.map((o) => "error" in o
              ? <p key={o.noticeCode} role="alert" className="runtime-error">{labelOf(o.noticeCode)}: {o.error}</p>
              : <div key={o.noticeCode}>
                <p>{labelOf(o.noticeCode)}: <b>{o.result.reset.length}명</b>을 「대기」로 되돌리고 사유를 지웠습니다
                  {o.result.conflicts.length > 0 && ` · ${o.result.conflicts.length}명은 읽은 뒤 행이 바뀌어 건너뜀 (다시 불러온 화면에서 확인)`}
                  {o.result.skipped.length > 0 && ` · ${o.result.skipped.length}명은 건너뜀`}</p>
                {o.result.skipped.length > 0 && <ul className="ops-muted">{o.result.skipped.map((s) => <li key={s.employeeId}>{names.get(s.employeeId) ?? s.employeeId}: {s.reason}</li>)}</ul>}
                {o.result.warning && <p role="alert" className="runtime-error">{o.result.warning}</p>}</div>)}
          </div>}
          {resend && (resendable || resetTotal > 0) && <div className="ops-block ops-steps"><h3>재발송 순서</h3>
            <ol>{RESEND_NEXT_STEPS.map((step) => <li key={step}>{step}</li>)}</ol></div>}
        </>}
      </>}
    </section>
  );
}
