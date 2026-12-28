// 메일 발송 화면의 2단계(범위 · 방식) · 3단계(승인 요청) 패널: 회차의 결과안내·대상자 행을 발송 흐름 목록에 쓰고, 한 번 눌러 검증 요청 → 테스트승인 요청까지 이어 간다 (승인은 사람이 Approvals에서 한다)
// 쓰기 전에 담당자가 발송 범위(전체 회차가 기본 · 분야 하나 · 같은 차수 분야 회차 여러 개 묶음(J112))와 발송 방식(바로 발송 / 예약 발송)을 고른다. 방식을 고르기 전에는 쓸 수 없다.
// 범위 · 겹침 판단은 domain/noticeScope.ts, 방식 판단은 domain/sendMode.ts, 실행 요청 판단은 domain/noticeRun.ts, 쓰기는 data/noticeLists.ts · data/noticeRun.ts
import { useEffect, useMemo, useRef, useState } from "react";
import type { BatchRound, CandidateRecord } from "../data/store";
import {
  bundleCodeOf, isBundleRunActive, isNoticeRunActive, loadBundleOverlaps, loadBundleSchedule, loadNoticeSchedule, loadScopeOverlaps, noticeCodeOf, scopeTargets,
  sendBundleForApproval, sendNoticeForApproval, writeBundleNoticeLists, writeNoticeLists, type BundleMember, type NoticeListsResult, type SendForApprovalResult, type SendHooks,
} from "../data/noticeLists";
import { errorMessage, loadNoticeRecipients } from "../data/sharepoint";
import { useNoticeMode } from "../data/useNoticeMode";
import { modeName } from "../domain/noticeMode";
import { appliedRecipientLines, senderMismatchNote } from "../domain/noticeRecipients";
import { ADMIN_MAIL_SECTION } from "../domain/noticeGuards";
import { staleVibeOf, stdFieldOfCandidate } from "../domain/fromCandidate";
import { ALL_SCOPE, baseNoticeCode, bundleName, fieldChoices, fieldScope, overlapBlockReason, scopeLabel, scopeName, suffixOfField, type NoticeScope, type OverlapCheck } from "../domain/noticeScope";
import { RUN_STEP_TEXT, runOutcomeText, runStartBlockReason, showRunBlock, type RunStep } from "../domain/noticeRun";
import { panelStatus } from "../domain/noticePanelStatus";
import { noticeGateReason } from "../domain/noticeGate";
import { folderSyncText } from "../domain/explanationFolderNote";
import { roundKeyOf } from "../domain/explanationLinks";
import { whoseRound } from "../domain/roundGroups";
import { ExplanationFilePicker } from "./ExplanationFilePicker";
import { ConfirmDialog } from "./ConfirmDialog";
import { SCHEDULE_LATE_MINUTES } from "../domain/scheduledSend";
import { NO_COLUMN_REASON, choiceFromRow, describeSendChoice, kstNowLocal, outcomeText, scheduleLabel, type NoticeRowView, type SendChoice, type SendSelection } from "../domain/sendMode";
import "./noticeSendMode.css";

/** 링크가 없어 그 사람 메일에서 그 칸이 회색 「링크 준비 중」 상자로 나가는 수 */
function missingText(m?: { pdf: number; monito: number; explanation: number }): string {
  if (!m) return "";
  const parts = [m.pdf && `결과지 PDF ${m.pdf}명`, m.monito && `정오답 링크 ${m.monito}명`, m.explanation && `해설지 링크 ${m.explanation}명`].filter(Boolean);
  return parts.length ? ` · 링크 없음: ${parts.join(", ")}` : "";
}

/** 목록에서 읽어 둔 결과안내 행을 한 줄로 */
function rowText(row: NoticeRowView): string {
  if (row.kind === "loading") return "목록에서 읽는 중…";
  if (row.kind === "error") return "읽지 못했습니다";
  const status = row.found ? `결과안내 상태 「${row.status || "(비어 있음)"}」${row.runRequest ? ` · 실행 요청 「${row.runRequest}」` : ""}` : "결과안내 행 없음 (처음 씁니다)";
  return `${status} · 목록의 예약 시각: ${row.column ? scheduleLabel(row.scheduledAt) : "열 없음 (늘 바로 발송)"}`;
}


type ScopeKind = "all" | "field" | "bundle";
/** 고른 범위. 분야는 분야를 골랐고 안내 코드 접미사가 정해진 이름일 때만 정해진다 (아니면 null) */
function pickScope(kind: ScopeKind, field: string): NoticeScope | null {
  if (kind === "all") return ALL_SCOPE;
  if (kind === "bundle") return null;
  return field && suffixOfField(field) ? fieldScope(field) : null;
}

/** 「여러 분야 묶음」에서 고를 수 있는 같은 연·차수의 분야 회차 하나 (화면이 이미 읽어 둔 회차와 응시자). batch가 null이면 아직 읽지 못해 고를 수 없다 */
export interface BundleOption { key: string; label: string; batch: BatchRound | null; candidates: CandidateRecord[] }

/** 고른 범위로 정해지는 안내 건 하나. 전체 회차 · 분야는 이 회차, 묶음(J112)은 고른 분야 회차들. 읽기 · 쓰기는 같은 길로 간다 */
interface Target {
  name: string;
  code: string;
  people: CandidateRecord[];
  /** 검수 확정 게이트 이유 (없으면 빈 값). 묶음이면 회차마다 보고 막힌 회차 이름을 앞에 붙인다 */
  gate: string;
  schedule: () => ReturnType<typeof loadNoticeSchedule>;
  overlaps: (ids: string[]) => Promise<OverlapCheck>;
  labelOf: (code: string) => string;
  write: (send: SendSelection, onProgress: (done: number, total: number) => void) => Promise<NoticeListsResult>;
  sendAll: (send: SendSelection, hooks: SendHooks) => Promise<SendForApprovalResult>;
  running: boolean;
  writeLabel: string;
}

/** 검수 확정 게이트: 대상 전원 검수완료 · 회차 확정 · 옛 바이브 점수 없음 (쓰기 함수도 쓰기 직전 SharePoint에서 다시 확인한다) */
const gateOf = (batch: BatchRound, people: readonly CandidateRecord[]) => noticeGateReason({ batchStatus: batch.status, activeRunId: batch.activeRunId ?? "",
  targets: people.map((c) => ({ id: c.id, name: c.name, aiStatus: c.aiStatus, staleVibe: staleVibeOf(c, batch.year) })) });

/** 같은 회차의 다른 안내 건과 대상자가 겹치는지 읽어 둔 결과. 읽지 못하면 쓰지 않는다 */
type OverlapRead = { kind: "idle" } | { kind: "loading" } | { kind: "ready"; reason: string | null } | { kind: "error"; message: string };
/** 지금 적용될 메일 받는 사람을 읽어 둔 결과 (보여 주기만) */
type RecipientsRead = { kind: "loading" } | { kind: "ready"; lines: ReturnType<typeof appliedRecipientLines>; sender: string; senderSource: "saved" | "default"; testMailboxCount: number; testMailboxList: string[]; testMode: boolean } | { kind: "error"; message: string };

/** 메일 발송 화면 맨 위 요약 카드가 쓰는 값 (패널이 이미 정한 값을 그대로 알린다. 화면은 이 값으로 아무것도 판단하지 않는다) */
export interface NoticeChoice {
  scopeName: string;
  noticeCode: string;
  targets: number;
  mode: SendChoice["mode"] | null;
  kstLocal: string;
  canWrite: boolean;
  canRun: boolean;
  busy: boolean;
  status: { tone: string; headline: string; reason: string | null };
  /** 지금 적용될 받는 사람 · 보내는 주소. 읽는 중이면 null, 읽지 못했으면 error */
  recipients: { operator: string; approver: string; sender: string; source: string; senderMailbox: string; senderSource: "saved" | "default"; testMailboxList: string[] } | { error: string } | null;
  /** 이 안내 건 결과안내 행 (읽은 뒤에만) */
  row: { found: boolean; status: string; scheduledAt: string } | null;
}

export function NoticeListPanel({ batch, candidates, onChoice, members }: {
  batch: BatchRound; candidates: CandidateRecord[]; onChoice?: (choice: NoticeChoice) => void;
  /** 같은 연·차수 분야 회차 묶음 보기일 때 그 분야 회차들 (2개 이상이면 「여러 분야 묶음」을 고를 수 있다) */
  members?: readonly BundleOption[];
}) {
  const [state, setState] = useState<{ busy: boolean; msg: string; error: boolean }>({ busy: false, msg: "", error: false });
  // 발송 범위는 전체 회차가 기본이고, 분야는 분야를 고른 뒤에, 묶음은 분야 회차를 2개 이상 고른 뒤에 정해진다
  const [scopeKind, setScopeKind] = useState<ScopeKind>("all");
  const [fieldName, setFieldName] = useState("");
  // 묶음에 넣을 분야 회차 키. 처음에는 지금 회차만 골라 둔다
  const [picked, setPicked] = useState<readonly string[]>(() => [batch.id]);
  // 발송 방식은 고르기 전에는 비어 있다 (null). 목록의 예약 시각이 비어 있다고 바로 발송으로 보지 않는다
  const [mode, setMode] = useState<SendChoice["mode"] | null>(null);
  const [kstLocal, setKstLocal] = useState("");
  const [row, setRow] = useState<NoticeRowView>({ kind: "loading" });
  const [overlap, setOverlap] = useState<OverlapRead>({ kind: "idle" });
  const [now, setNow] = useState(() => Date.now());
  // 한 번에 진행 중일 때 지금 단계와 중지 요청. 화면을 다시 그리거나 5초 새로 읽기가 와도 이어 간다
  const [step, setStep] = useState<RunStep | null>(null);
  // 「한 번에」 단추를 누른 뒤 확인 창이 떠 있는지
  const [asking, setAsking] = useState(false);
  // 이 안내 건 결과안내 행에 이미 적힌 발신 메일함 (흐름은 이 값으로 보낸다). 지금 설정과 다르면 안내만 한다
  const [rowSender, setRowSender] = useState<{ found: boolean; status: string; senderMailbox: string } | null>(null);
  const stopRef = useRef(false);
  const seq = useRef(0);
  const overlapSeq = useRef(0);
  const base = baseNoticeCode(batch);
  const choices = useMemo(() => fieldChoices(candidates.map(stdFieldOfCandidate)), [candidates]);
  const scope = pickScope(scopeKind, fieldName);
  // 묶음: 고른 분야 회차(읽어 둔 것만). 2개 이상이고 묶음 안내 코드가 정해질 때만 정해진다 (아니면 이유를 보인다)
  const options = members ?? [];
  const canBundle = options.length >= 2;
  const chosen: BundleMember[] = scopeKind === "bundle" ? options.flatMap((o) => (o.batch && picked.includes(o.key) ? [{ batch: o.batch, candidates: o.candidates }] : [])) : [];
  let bundleCode = "";
  let bundleWhy = "";
  if (scopeKind === "bundle") {
    if (chosen.length < 2) bundleWhy = "묶을 분야 회차를 2개 이상 고르세요";
    else { try { bundleCode = bundleCodeOf(chosen); } catch (e) { bundleWhy = errorMessage(e); } }
  }
  const scopePeople = scope ? scopeTargets(candidates, scope) : [];
  const optionLabel = (id: string) => options.find((o) => o.key === id)?.label ?? id;
  const target: Target | null = scope ? {
    name: scopeName(scope), code: noticeCodeOf(batch, scope), people: scopePeople, gate: gateOf(batch, scopePeople),
    schedule: () => loadNoticeSchedule(batch, scope), overlaps: (ids) => loadScopeOverlaps(batch, ids, scope), labelOf: (code) => scopeLabel(code, base),
    write: (send, onProgress) => writeNoticeLists(batch, candidates, send, onProgress, scope),
    sendAll: (send, hooks) => sendNoticeForApproval(batch, candidates, send, hooks, scope),
    running: isNoticeRunActive(batch, scope),
    writeLabel: scope.kind === "field" ? `${scope.field} 분야 안내를 목록에만 쓰기` : "결과안내·대상자 목록에만 쓰기",
  } : bundleCode ? {
    name: bundleName(bundleCode), code: bundleCode, people: chosen.flatMap((m) => [...m.candidates]),
    gate: chosen.map((m) => { const why = gateOf(m.batch, m.candidates); return why ? `${optionLabel(m.batch.id)} 회차: ${why}` : ""; }).find(Boolean) ?? "",
    schedule: () => loadBundleSchedule(chosen), overlaps: (ids) => loadBundleOverlaps(chosen, ids), labelOf: (code) => scopeLabel(code, ""),
    write: (send, onProgress) => writeBundleNoticeLists(chosen, send, onProgress),
    sendAll: (send, hooks) => sendBundleForApproval(chosen, send, hooks),
    running: isBundleRunActive(chosen),
    writeLabel: "묶음 안내를 목록에만 쓰기",
  } : null;
  const noticeCode = target?.code ?? "";
  const targets = target?.people ?? [];
  const idsKey = targets.map((c) => c.id).join("|");
  const unassigned = candidates.length - choices.reduce((sum, c) => sum + c.count, 0);

  /** 목록의 이 안내 건 결과안내 행을 읽는다. fresh면 고른 방식도 목록의 값에 맞춰 다시 정한다 (값이 있으면 그 시각의 예약 발송, 비었으면 고르지 않은 상태) */
  async function read(fresh: boolean) {
    const mine = ++seq.current;
    if (!target) { setMode(null); setKstLocal(""); return; }
    try {
      const s = await target.schedule();
      if (mine !== seq.current) return;
      setNow(Date.now());
      setRow({ kind: "ready", found: s.found, status: s.status, scheduledAt: s.scheduledAt, column: s.column, runRequest: s.runRequest });
      setRowSender({ found: s.found, status: s.status, senderMailbox: s.senderMailbox });
      if (fresh) {
        const filled = choiceFromRow(s.scheduledAt);
        setMode(filled ? "scheduled" : null);
        setKstLocal(filled?.kstLocal ?? "");
      }
    } catch (e) {
      if (mine !== seq.current) return;
      setRow({ kind: "error", message: errorMessage(e) });
    }
  }
  /** 이 범위의 대상자가 같은 회차의 다른 안내 건에도 있는지 읽는다. 쓰기도 쓰기 직전에 같은 확인을 다시 한다 (이 확인은 미리 이유를 보이려는 것) */
  async function checkOverlap() {
    const mine = ++overlapSeq.current;
    if (!target || !targets.length) { setOverlap({ kind: "idle" }); return; }
    setOverlap({ kind: "loading" });
    const names = new Map(targets.map((c) => [c.id, c.name] as const));
    try {
      const check = await target.overlaps(targets.map((c) => c.id));
      if (mine !== overlapSeq.current) return;
      setOverlap({ kind: "ready", reason: overlapBlockReason(check, { ownLabel: target.name, people: targets.length, labelOf: target.labelOf, nameOf: (id) => names.get(id) }) });
    } catch (e) {
      if (mine !== overlapSeq.current) return;
      setOverlap({ kind: "error", message: errorMessage(e) });
    }
  }
  // 회차나 범위가 바뀌면 다시 읽는다 (App은 회차마다 이 패널을 새로 마운트한다). 읽기가 끝나기 전에는 이전 범위의 행으로 쓰지 못하게 비워 둔다
  useEffect(() => { setRow((r) => (r.kind === "loading" ? r : { kind: "loading" })); setRowSender(null); void read(true); }, [noticeCode]);
  useEffect(() => { void checkOverlap(); }, [noticeCode, idsKey]);
  // 지금 적용될 메일 받는 사람 (「관리」 탭 저장 값 또는 앱 기본값). 보여 주기만 한다. 쓰기는 쓰기 직전에 다시 읽는다
  const [recipients, setRecipients] = useState<RecipientsRead>({ kind: "loading" });
  // 실행 중 테스트 모드. 「관리」 탭에서 저장하면 바뀌고, 그때 받는 사람도 다시 읽는다
  const modeState = useNoticeMode();
  const modeKey = modeState.kind === "ready" ? `${modeState.testMode}:${modeState.version}` : modeState.kind;
  useEffect(() => {
    let cancelled = false;
    loadNoticeRecipients()
      .then((r) => { if (!cancelled) setRecipients({ kind: "ready", lines: appliedRecipientLines(r, r.testMode), sender: r.senderMailbox, senderSource: r.senderSource, testMailboxCount: r.testMailboxList.length, testMailboxList: r.testMailboxList, testMode: r.testMode }); })
      .catch((e) => { if (!cancelled) setRecipients({ kind: "error", message: errorMessage(e) }); });
    return () => { cancelled = true; };
  }, [modeKey]);
  // 모드를 확인했고, 받는 사람을 읽은 모드와 지금 모드가 같을 때만 쓴다 (쓰기 함수도 쓰기 직전 다시 읽어 확인한다)
  const modeReady = modeState.kind === "ready" && recipients.kind === "ready" && recipients.testMode === modeState.testMode;
  const testMode = modeReady && recipients.kind === "ready" && recipients.testMode;

  const senderNote = recipients.kind === "ready" && rowSender ? senderMismatchNote(rowSender, recipients.sender) : null;

  const choice: SendChoice | null = mode === "immediate" ? { mode } : mode === "scheduled" ? { mode, kstLocal } : null;
  const view = describeSendChoice({ choice, row, nowMs: now });
  // 검수 확정 게이트: 대상 전원 검수완료 · 회차 확정이 아니면 쓰지 않는다. 쓰기 함수도 쓰기 직전 SharePoint에서 다시 확인한다
  // 2026년인데 바이브 가중 점수가 저장된 옛 처리 결과가 있으면 다시 처리하기 전까지 쓰지 않는다 (J83). 묶음이면 담은 회차마다 본다 (J112)
  const reviewGate = target?.gate ?? "";
  // 범위가 정해지고, 대상자가 있고, 검수가 확정됐고, 발송 방식이 정해지고, 다른 안내 건과 겹치지 않음을 읽어 확인했을 때만 쓴다
  const canWrite = !!target && targets.length > 0 && !reviewGate && view.canWrite && overlap.kind === "ready" && overlap.reason === null && modeReady;
  // 한 번에 진행: 쓸 수 있고, 실행 요청이 걸려 있지 않고, 상태가 맞고, 이 화면에서 진행 중이 아닐 때만
  const runBlock = row.kind === "ready" ? runStartBlockReason({ found: row.found, status: row.status, runRequest: row.runRequest ?? "" }) : null;
  const running = !!target && target.running;
  const canRun = canWrite && !runBlock && !running;
  // 맨 위 한 줄 상태와 버튼 옆 이유 (표시만. 위에서 정한 값을 그대로 받는다). 묶음을 아직 못 정했으면 그 이유를 보인다
  const shownStatus = panelStatus({ hasScope: !!target, targets: targets.length, row, overlap, problems: view.problems, canWrite, canRun, running, busy: state.busy, runBlock, reviewGate });
  const status = !target && bundleWhy ? { ...shownStatus, headline: "묶을 분야 회차를 먼저 고르세요", reason: bundleWhy } : shownStatus;
  // 화면 위 요약 카드로 알린다 (표시만)
  const onChoiceRef = useRef(onChoice);
  onChoiceRef.current = onChoice;
  const choiceKey = JSON.stringify([target?.name ?? "", noticeCode, targets.length, mode, kstLocal, canWrite, canRun, state.busy, status,
    recipients.kind === "ready" ? [recipients.lines, recipients.sender, recipients.senderSource, recipients.testMailboxList] : recipients.kind === "error" ? recipients.message : null,
    row.kind === "ready" ? [row.found, row.status, row.scheduledAt] : null]);
  useEffect(() => {
    onChoiceRef.current?.({
      scopeName: target?.name ?? "", noticeCode, targets: targets.length, mode, kstLocal, canWrite, canRun, busy: state.busy,
      status: { tone: status.tone, headline: status.headline, reason: status.reason },
      recipients: recipients.kind === "ready" ? { ...recipients.lines, senderMailbox: recipients.sender, senderSource: recipients.senderSource, testMailboxList: recipients.testMailboxList } : recipients.kind === "error" ? { error: recipients.message } : null,
      row: row.kind === "ready" ? { found: row.found, status: row.status, scheduledAt: row.scheduledAt } : null,
    });
  }, [choiceKey]);

  /** 목록에 쓴 결과 한 줄 */
  const writtenText = (r: NoticeListsResult) => {
    const head = r.notice === "unchanged" ? "바뀐 것 없음 (상태 그대로)" : `결과안내 ${r.notice === "created" ? "새로 씀" : "고침 · 작성중으로 되돌림, 다시 검증 필요"}`;
    return `${target?.name ?? ""} · ${r.noticeCode}: ${head}, 대상자 새로 ${r.created} · 고침 ${r.updated} · 그대로 ${r.skipped} · 제외 ${r.excluded}`
      + (r.conflicts ? ` · 흐름이 먼저 바꿔 ${r.conflicts}명은 쓰지 않음` : "")
      + (r.notWritten ? ` · 테스트 사서함이 없어 ${r.notWritten}명은 쓰지 않음` : "")
      + (r.warning ? ` · ${r.warning}` : "")
      + missingText(r.missingLinks)
      + folderSyncText(r.explanationSync)
      + ` · ${outcomeText(r.schedule)}`;
  };

  /** 목록에만 쓴다 (검증 요청 없이) */
  const run = async () => {
    if (!target || row.kind !== "ready" || !canWrite) return;
    setState({ busy: true, msg: "쓰는 중…", error: false });
    try {
      const r = await target.write({ choice, seenScheduledAt: row.scheduledAt }, (d, t) => setState({ busy: true, msg: `대상자 ${d}/${t}`, error: false }));
      setState({ busy: false, error: !!r.warning, msg: writtenText(r) });
      // 쓴 뒤의 상태·예약 시각을 다시 읽어 둔다 (고른 방식은 그대로 둔다)
      void read(false);
    } catch (e) {
      setState({ busy: false, msg: errorMessage(e), error: true });
    }
  };
  /** 한 번 누름: 목록 쓰기 → 검증 요청 → 검증완료 확인 → 테스트승인 요청 → 승인 요청 확인. 승인은 사람이 한다 */
  const runAll = async () => {
    if (!target || row.kind !== "ready" || !canRun) return;
    stopRef.current = false;
    setState({ busy: true, msg: "", error: false });
    let writtenLine = "";
    try {
      const { outcome } = await target.sendAll({ choice, seenScheduledAt: row.scheduledAt }, {
        onProgress: (d, t) => setState({ busy: true, msg: `① 목록에 쓰는 중: 대상자 ${d}/${t}`, error: false }),
        onWritten: (r) => { writtenLine = writtenText(r); },
        onStep: (s) => { setStep(s); setState({ busy: true, msg: `${RUN_STEP_TEXT[s]}${writtenLine ? ` · ${writtenLine}` : ""}`, error: false }); void read(false); },
        isStopped: () => stopRef.current,
      });
      setStep(null);
      setState({ busy: false, error: outcome.kind !== "approval-pending", msg: `${runOutcomeText(outcome)}${writtenLine ? ` · ${writtenLine}` : ""}` });
    } catch (e) {
      setStep(null);
      setState({ busy: false, msg: `${errorMessage(e)}${writtenLine ? ` · ${writtenLine}` : ""}`, error: true });
    }
    void read(false);
  };
  const pick = (next: SendChoice["mode"]) => { setNow(Date.now()); setMode(next); };
  const noMessage = { busy: false, msg: "", error: false };
  const pickKind = (next: ScopeKind) => { setScopeKind(next); setState(noMessage); };
  const pickField = (next: string) => { setFieldName(next); setState(noMessage); };
  const togglePick = (key: string) => { setPicked((p) => (p.includes(key) ? p.filter((k) => k !== key) : [...p, key])); setState(noMessage); };
  const reread = () => { setRow({ kind: "loading" }); void read(true); void checkOverlap(); };
  const noColumn = !!target && row.kind === "ready" && !row.column;
  const noTargetText = scopeKind === "bundle" ? bundleWhy : "분야를 고르세요. 고른 분야의 사람만 그 분야 안내 건으로 씁니다.";
  return (
    <div className="nm-lists">
      <section className="nm-step" aria-label="2단계 범위 · 방식">
        <h3 className="nm-step-title"><span className="nm-step-no">2</span>보낼 범위 · 방식 고르기</h3>
        <p>{target ? <>안내 코드 <code>{noticeCode}</code> · {target.name} · 대상 {targets.length}명</> : scopeKind === "bundle" ? "묶을 분야 회차를 2개 이상 고르면 안내 코드와 대상 인원이 정해집니다" : "분야를 고르면 안내 코드와 대상 인원이 정해집니다"}</p>
        <fieldset className="nm-send nm-scope" disabled={state.busy}>
          <legend>발송 범위</legend>
          <label>
            <input type="radio" name="nm-scope" checked={scopeKind === "all"} onChange={() => pickKind("all")} />
            전체 회차 (기본) <span className="nm-hint">{whoseRound(batch.id)} 응시자 {candidates.length}명 전원을 안내 건 하나로 씁니다</span>
          </label>
          <label>
            <input type="radio" name="nm-scope" checked={scopeKind === "field"} disabled={!choices.length} onChange={() => pickKind("field")} />
            분야 선택
            <select aria-label="기술분야" value={fieldName} disabled={scopeKind !== "field"} onChange={(e) => pickField(e.target.value)}>
              <option value="">분야를 고르세요</option>
              {choices.map((c) => <option key={c.field} value={c.field} disabled={!c.suffix}>{c.field} ({c.count}명){c.suffix ? "" : " · 분야 안내 코드 없음"}</option>)}
            </select>
          </label>
          {canBundle && <>
            <label>
              <input type="radio" name="nm-scope" checked={scopeKind === "bundle"} onChange={() => pickKind("bundle")} />
              여러 분야 묶음 <span className="nm-hint">같은 차수의 분야 회차를 골라 응시자 전원을 안내 건 하나로 씁니다 (검증 · 승인 · 발송이 한 번)</span>
            </label>
            <div className="nm-bundle" role="group" aria-label="묶을 분야 회차">
              {options.map((o) => (
                <label key={o.key}>
                  <input type="checkbox" checked={picked.includes(o.key)} disabled={scopeKind !== "bundle" || !o.batch} onChange={() => togglePick(o.key)} />
                  {o.label} ({o.candidates.length}명){o.batch ? "" : " · 아직 읽지 않음"}
                </label>
              ))}
            </div>
          </>}
        </fieldset>
        {unassigned > 0 && <p className="nm-hint">기술분야가 비어 있는 {unassigned}명은 분야 안내에 담을 수 없습니다. 전체 회차 안내에만 담깁니다.</p>}
        <fieldset className="nm-send" disabled={state.busy}>
          <legend>발송 방식 (고른 뒤에 쓸 수 있습니다)</legend>
          <label>
            <input type="radio" name="nm-send-mode" checked={mode === "immediate"} onChange={() => pick("immediate")} />
            바로 발송 <span className="nm-hint">승인하면 곧바로 발송을 시작합니다</span>
          </label>
          <label>
            <input type="radio" name="nm-send-mode" checked={mode === "scheduled"} disabled={noColumn} onChange={() => pick("scheduled")} />
            예약 발송
            <input type="datetime-local" step={60} aria-label="예약 시각 (한국 시간)" value={kstLocal} min={kstNowLocal(now)} disabled={mode !== "scheduled"}
              onChange={(e) => { setNow(Date.now()); setKstLocal(e.target.value); }} />
            <span className="nm-hint">한국 시간(KST)</span>
          </label>
        </fieldset>
        <p className="nm-send-state">
          {target ? rowText(row) : scopeKind === "bundle" ? "묶을 분야 회차를 고르면 그 안내 건의 상태를 읽습니다" : "분야를 고르면 그 안내 건의 상태를 읽습니다"}
          <button type="button" className="btn-secondary" disabled={state.busy || !target || row.kind === "loading"} onClick={reread}
            title="목록에서 다시 읽으면 고른 방식도 목록의 값에 맞춰 다시 정해지고, 다른 안내 건과의 겹침도 다시 확인합니다">목록에서 다시 읽기</button>
        </p>
        <div className="nm-problems">
          {!target && <p className="nm-warn">{noTargetText}</p>}
          {target && row.kind === "error" && <p className="nm-err">목록의 현재 값을 읽지 못해 쓰지 않습니다: {row.message}</p>}
          {target && row.kind !== "error" && view.problems.map((p) => <p key={p} className={noColumn && p === NO_COLUMN_REASON ? "nm-err" : "nm-warn"}>{p}</p>)}
          {noColumn && mode !== "scheduled" && <p className="nm-warn">{NO_COLUMN_REASON}</p>}
          {target && targets.length === 0 && <p className="nm-warn">이 범위에는 쓸 대상자가 없습니다.</p>}
          {target && targets.length > 0 && overlap.kind === "loading" && <p className="nm-hint">같은 회차의 다른 안내 건과 대상자가 겹치는지 읽는 중입니다…</p>}
          {target && overlap.kind === "error" && <p className="nm-err">같은 회차의 다른 안내 건을 읽지 못해 겹침을 확인할 수 없어 쓰지 않습니다: {overlap.message}</p>}
          {target && overlap.kind === "ready" && overlap.reason && <p className="nm-err">{overlap.reason}</p>}
          {canWrite && <p className="nm-ok">승인 요청 문구의 첫 줄: 「{view.approvalWhen} · 대상 ○명」</p>}
          {canWrite && <p className="nm-hint">{view.effect}</p>}
        </div>
        <details className="nm-send-notes">
          <summary>발송 범위 · 방식 안내</summary>
          <ul>
            <li>발송 범위: 전체 회차(기본)는 응시자 전원을 안내 건 하나({base})로, 분야는 그 분야 사람만 별도 안내 건({base}-분야 접미사)으로 씁니다. 안내 건마다 발송 방식 · 예약 시각 · 검증 · 승인이 따로입니다.</li>
            <li>한 사람은 같은 회차의 안내 건 한 곳에만 둡니다. 전체 회차 안내와 분야 안내(또는 분야 두 곳)에 같은 사람이 있으면 같은 결과를 두 번 받으므로, 쓰기 전에 막고 이유를 보입니다.</li>
            {canBundle && <li>여러 분야 묶음: 고른 분야 회차들의 응시자 전원을 안내 건 하나(CONTOSO-{roundKeyOf(batch)}-MULTI-분야 접미사들)로 써서 검증 · 승인 · 발송을 한 번에 합니다. 검수 확정 · 결과지 PDF · 테스트 모드 확인은 회차마다 하고, 한 회차라도 막히면 아무것도 쓰지 않습니다. 묶은 사람은 그 분야 회차의 개별 안내나 다른 묶음에 쓸 수 없습니다. 같은 선택이면 고른 순서와 관계없이 같은 안내 건으로 다시 씁니다.</li>}
            <li>발송 방식과 예약 시각은 승인을 요청하기 전에 정합니다. 승인하는 사람은 승인 요청의 첫 줄(발송 시작 예정 …)로 확인합니다.</li>
            <li>승인을 요청한 뒤에는 바꿀 수 없습니다. 바꾸려면 승인 요청이나 예약을 취소해 「작성중」으로 돌린 뒤 다시 쓰고, 검증·승인을 다시 합니다.</li>
            <li>예약 발송은 예약 시각 이후 발송 흐름이 5분마다 확인해 시작합니다. 예약 시각이 {SCHEDULE_LATE_MINUTES}분 넘게 지나 있으면 자동으로 보내지 않고 담당자에게 알립니다.</li>
            <li>예약 시각이 승인을 요청하기 전에 지나면 「승인 직후 바로 발송」으로 처리됩니다.</li>
            <li>목록에 이미 적힌 예약 시각은 화면에 보이던 값과 같을 때만, 그리고 값이 바뀔 때만 앱이 씁니다.</li>
            <li>예약 발송은 예약 발송 흐름(7-6)과 결과안내 목록의 ScheduledAt 열이 SharePoint·Power Automate에 반영된 뒤에만 동작합니다. 앱은 흐름 버전을 확인할 수 없습니다.</li>
          </ul>
        </details>
      </section>
      <section className="nm-step" aria-label="3단계 승인 요청">
        <h3 className="nm-step-title"><span className="nm-step-no">3</span>승인 요청 보내기</h3>
        <p className={`nm-status nm-status-${status.tone}`} data-tone={status.tone}>{status.headline}</p>
        <div className="nm-main">
          <button type="button" className="btn-primary nm-main-btn" disabled={state.busy || !canRun} onClick={() => setAsking(true)}
            title="목록에 쓰고 → 검증 요청 → 검증완료 확인 → 테스트승인 요청까지 이어 갑니다. 승인은 하지 않습니다">
            {state.busy ? (step ? "진행 중…" : "쓰는 중…") : "목록 쓰기부터 승인 요청까지 한 번에"}
          </button>
          {state.busy && step && <button type="button" className="btn-secondary" onClick={() => { stopRef.current = true; }} title="다음 확인 때 멈춥니다. 이미 건 요청은 흐름이 계속 처리합니다">중지</button>}
          {!state.busy && !canRun && status.reason && !(canWrite && showRunBlock(runBlock, state.busy, running)) && <span className="nm-why">{status.reason}</span>}
        </div>
        {canWrite && showRunBlock(runBlock, state.busy, running) && <p className="nm-warn">한 번에 진행할 수 없습니다: {runBlock}</p>}
        {asking && target && <ConfirmDialog title="발송 승인 요청까지 진행할까요?" confirmLabel="진행" onCancel={() => setAsking(false)}
          onConfirm={() => { setAsking(false); void runAll(); }} confirmDisabled={!canRun}>
          <p><b>{target.name} · 대상 {targets.length}명 · {mode === "scheduled" ? `예약 발송 (${kstLocal || "시각 미정"})` : "바로 발송"}</b></p>
          <p>발송 목록에 쓰고 → 검증을 요청하고 → 샘플 메일 승인 요청까지 이어 갑니다. 메일은 승인자가 승인한 뒤에 나갑니다.</p>
          {recipients.kind === "ready" && <p>담당자 알림: {recipients.lines.operator} · 승인 요청: {recipients.lines.approver} · 발신 메일함: {recipients.lines.sender}</p>}
          {senderNote && <p className="nm-warn">{senderNote}</p>}
        </ConfirmDialog>}
        {canWrite && running && !state.busy && <p className="nm-warn">이 안내 건은 이 화면에서 이미 진행 중입니다. 끝날 때까지 기다리세요.</p>}
        {state.msg && <p role="status" className={state.error ? "nm-err" : "nm-ok"}>{state.msg}</p>}
        {!modeReady && <p className="nm-err">{modeState.kind === "error" ? modeState.message : "테스트 모드 여부를 확인하는 중이라 아직 쓰지 않습니다."}</p>}
        {modeReady && <p className="nm-hint">지금: <b>{modeName(testMode)}</b> (「관리」 탭 「{ADMIN_MAIL_SECTION}」에서 바꿉니다)</p>}
        {testMode && recipients.kind === "ready" && <p className="nm-warn">검증 단계: 수신 주소는 테스트 사서함 {recipients.testMailboxCount}개로 바꿔 씁니다. 한 사람에게 준 사서함은 그 안내 코드에서 계속 그 사람 것이라, 안내 코드마다 {recipients.testMailboxCount}명까지만 씁니다.</p>}
        <div className="nm-hint nm-recipients" aria-label="지금 적용될 메일 받는 사람">
          {recipients.kind === "loading" && <p>메일 받는 사람을 읽는 중…</p>}
          {recipients.kind === "error" && <p className="nm-err">메일 받는 사람 설정을 읽지 못했습니다. 이대로는 목록에 쓰지 않습니다: {recipients.message}</p>}
          {recipients.kind === "ready" && <>
            <p>담당자 알림(검증 요약 · 샘플 테스트 · 승인 거부 · 발송 결과): <b>{recipients.lines.operator}</b></p>
            <p>발송 승인 요청 받는 사람: <b>{recipients.lines.approver}</b></p>
            <p>발신 메일함(보내는 주소): <b>{recipients.lines.sender}</b></p>
            <p>출처: {recipients.lines.source} · 바꾸려면 「관리」 탭 「{ADMIN_MAIL_SECTION}」{!testMode && " · 비어 있으면 아무것도 쓰지 않고 멈춥니다"}</p>
            {senderNote && <p className="nm-warn">{senderNote}</p>}
          </>}
        </div>
        <ExplanationFilePicker roundKey={roundKeyOf(batch)} fields={[...new Set(targets.map(stdFieldOfCandidate))]} refresh={state.busy} />
        <button type="button" className="btn-secondary" disabled={state.busy || !canWrite} onClick={() => void run()}
          title="검증 요청 없이 목록에만 씁니다 (예: 쓴 내용을 먼저 확인하고 싶을 때)">
          {target?.writeLabel ?? "결과안내·대상자 목록에만 쓰기"}
        </button>
        <p className="nm-hint">버튼 하나로 목록 쓰기 → 검증 요청 → (검증완료 확인) → 테스트승인 요청까지 앱이 이어 갑니다. 승인 요청이 만들어지면 승인자가 받은 「[발송 승인]」 요청을 승인해야 발송이 시작됩니다 (앱은 승인하지 않습니다). 검증은 응시자 수에 따라 몇 분 걸리며, 이 화면을 연 채로 두세요. 닫으면 이미 건 요청은 흐름이 계속 처리하고, 상태를 다시 읽어 이어서 하면 됩니다.</p>
      </section>
    </div>
  );
}
