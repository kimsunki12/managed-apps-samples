// 앱 전체의 상태와 저장 · 조회 동작. 화면(src/screens/*Screen.tsx)은 이 값(AppModel)을 받아 그리기만 한다.
// 처음에는 App.tsx 안에 있던 코드를 그대로 옮겼다(동작 변경 없음). 계약은 contract.ts를 본다.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { DEFAULT_CANDIDATES, DEFAULT_QUESTIONS, INITIAL_BATCHES, type BatchRound, type CandidateRecord, type Grade } from "../data/store";
import { INBOX_ROOT, createBatch, errorMessage, finalizeReview, listInboxRounds, loadBatches, loadInboxRound, loadInboxRounds, loadRulesHistory, loadSnapshot, reviewedPdfSession, saveReview, queueRawRun, uploadRun, type Snapshot } from "../data/sharepoint";
import { rulesFileText } from "../data/rules";
import { createBrowserConverter } from "../data/browserConverter";
import { reportSourceText, type SavedPdf } from "../data/reportPdfPolicy";
import { BULK_PDF_SAVE_CONCURRENCY, bulkPdfEndMessage, bulkPdfSummary, createPdfLock, planBulkPdf, runBulkPdf, type BulkPdfPerson, type BulkPdfState } from "../data/bulkPdf";
import { bulkDoneHeadline, fieldResultOf, planBulkPdfAll, runBulkPdfAll, type BulkAllFieldInput, type BulkAllState } from "../data/bulkPdfAll";
import { createDoneChime, notifyIfAllowed } from "../data/doneChime";
import type { BulkPdfView } from "../components/BulkPdfPanel";
import type { BulkPdfDone } from "../components/BulkPdfDoneDialog";
import { scoreViewOf, staleVibeOf, type ScoreView } from "../domain/fromCandidate";
import { elapsedSeconds, monotonicNow, startElapsedJob, type ElapsedJob } from "../domain/elapsedClock";
import { formatAverage } from "../domain/scoreDisplay";
import { mailEntryFilter, reportReturnFilter, sharesRosterFilter, type MailTabEntry } from "../domain/mailFilterDefault";
import { ProcessingStatus } from "../components/ProcessingStatus";
import { appRunner } from "../pipeline/appProcessing";
import { startAppRun } from "../pipeline/startFromInbox";
import { SnapshotMovedError } from "../domain/snapshotRetry";
import { STEP_PROGRESS_ID, processingNotice, showProcessingAlert } from "../domain/uploadSteps";
import { buildResultTable } from "../domain/resultTable";
import { useGroupSnapshots } from "../data/useGroupSnapshots";
import { batchKeyLabel, groupBatchesByRound, isRoundPerson, viaOwner } from "../domain/roundGroups";
import { NO_ROUND, autoRoundPick, assertOwnedBy, diagnosticVersionOf, fieldPrefix, inField, ownerKeyOf, pickSelected, planBatchSwitch, planFocusSwitch, plainOf, reviewBlockReason, reviewReasonsOf, rowKeyOf, roundKeyOfId, safeMergeRound, shouldWarnOnLeave } from "../domain/roundView";
import type { BatchRequest } from "../domain/intake";
import type { RawSource } from "../domain/intakeRawStart";
import type { InboxSource } from "../domain/intakeInbox";
import { type NavKey, FIRST_TAB } from "./contract";
import { useRoundSummaries } from "../data/useRoundSummaries";
import { BATCH_LIST_POLL_MS, gatedInterval, gatedTimers, ownRunOf, pollInterval, readOnOwnChange, screenGate } from "../domain/pollPlan";

export type SaveKind = "save" | "confirm" | "reopen" | "bulk";
export const PREVIEW_ID = "preview-2026-1";
// 원본 업로드 현황(InboxStatusPanel)은 기본 화면에 항상 보인다(읽기만). 변환 · 확정이 붙는 확인 화면은 개발 중이라 주소 끝에 ?intake=1을 붙여야만 보이고, 그때는 그 안의 현황 표가 이 표를 대신한다
export const INTAKE_ENABLED = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("intake") === "1";
// 회차 삭제(J33) · 규칙 편집 · 변경 이력은 「관리」 탭의 「관리 기능」 영역에서 코드로 활성화해야만 보인다 (J44 · J49, 주소 끝 ?delete=1 문은 없앴다)
export const ROSTER_PAGE = 50;
// 읽는 순간의 일시 불일치(SnapshotMovedError)는 이 횟수까지 오류로 띄우지 않고 이 간격으로 다시 읽는다
export const MOVED_QUIET_POLLS = 3;
export const MOVED_REPOLL_MS = 1500;
// 처리 중인 회차가 있을 때 회차 목록을 다시 읽는 간격 (J94: 15초 → 30초, 탭이 숨었거나 429로 멈춘 동안은 읽지 않는다)
export const BATCH_LIST_REFRESH_MS = BATCH_LIST_POLL_MS;
// 「문서함」 입구: SharePoint 원천 폴더(`원천/<회차>/<분야>`)를 읽는다. 컴포넌트 밖에 두어 렌더링마다 새로 읽지 않는다.
// J99: 화면은 회차 이름(listRounds, 요청 3번)만 먼저 읽고, 고른 회차만 readRound로 읽는다. read(모든 회차)는 폴더 정리 등 전체가 필요한 곳만 쓴다
export const SHAREPOINT_INBOX: InboxSource = {
  id: "sharepoint-folder", label: "SharePoint 원천 폴더", location: INBOX_ROOT.replace(/^\/sites\/[^/]+\//, ""), read: loadInboxRounds,
  listRounds: listInboxRounds, readRound: loadInboxRound,
};
// 「처리 시작」의 변환기(J45): 브라우저 안에서 파이썬 변환기를 그대로 돌린다. 실행 파일이 앱에 실려 있지 않으면 단추가 잠기고 이유를 보인다
export const BROWSER_CONVERTER = createBrowserConverter();
export const PREVIEW_BATCH: BatchRound = { ...INITIAL_BATCHES[0], id: PREVIEW_ID, status: "읽기 전용 샘플" };
/** 시연용 2차: 1차 예시 인물을 그대로 2차로 둔다. 차수별 해설지 링크와 발송 목록(CONTOSO-2026-2)이 1차와 따로 가는 것을 보여 주려고 넣었다 (10-28 화면 리뷰) */
export const DEMO_ROUND2_ID = "preview-2026-2";
export const PREVIEW_BATCHES: BatchRound[] = [PREVIEW_BATCH, { ...PREVIEW_BATCH, id: DEMO_ROUND2_ID, round: 2, examDate: "시연용" }];
export const PREVIEW_CANDIDATES = DEFAULT_CANDIDATES["2026-1"].map(c => ({ ...c, emailStatus: "발송대기" as const, emailSentAt: undefined, emailError: undefined }));
export const GRADES: Grade[] = ["Expert", "Advanced", "Basic", "무등급"];

export function useAppModel() {
  const [batches, setBatches] = useState<BatchRound[]>([]);
  // 샘플 회차는 화면에서 고를 수 없다. 회차 없이 시작해 목록을 읽으면 첫 실제 회차를 연다(autoRoundPick)
  const [batchId, setBatchId] = useState(NO_ROUND);
  const [snaps, setSnaps] = useState<Record<string, Snapshot>>({});
  // 오래 도는 일괄 생성이 다른 분야의 처리 결과가 바뀌었는지 볼 때 쓴다
  const snapsRef = useRef(snaps);
  snapsRef.current = snaps;
  const [nav, setNav] = useState<NavKey>(FIRST_TAB);
  const [error, setError] = useState("");
  const [readError, setReadError] = useState("");
  const [catalogError, setCatalogError] = useState("");
  const [catalogLoaded, setCatalogLoaded] = useState(false);
  const [notice, setNotice] = useState("");
  // 저장 단추 가까이에 보이는 결과(성공 · 실패). 맨 위 안내줄과 같은 문구를 따로 한 번 더 보여 준다
  const [saveResult, setSaveResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // 지금 하는 검수 저장의 종류. 단추 글자를 「저장 중…」 「확정 중…」으로 바꾼다 (검토 C#3)
  const [saving, setSaving] = useState<SaveKind | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [loading, setLoading] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);
  const [uploadProgress, setUploadProgress] = useState<string | null>(null);
  const [pdfProgress, setPdfProgress] = useState("");
  const [savedPdf, setSavedPdf] = useState<{ receipt: SavedPdf; sourceText: string } | null>(null);
  // 한 명씩 만드는 버튼과 전체 일괄 생성이 함께 쓴다. 동시에 하나의 PDF 작업만 돈다
  const pdfLock = useRef(createPdfLock());
  // 「N초 경과」(J90): 작업(handlePdf)마다 새 시작 시각을 단조 시계로 잡는다. 벽시계가 뛰어도, 진행 글자가 이어져도 이전 작업 시각을 쓰지 않는다
  const [pdfJob, setPdfJob] = useState<ElapsedJob | null>(null);
  const [pdfElapsed, setPdfElapsed] = useState(0);
  useEffect(() => {
    setPdfElapsed(0);
    if (!pdfJob) return;
    const timer = window.setInterval(() => setPdfElapsed(elapsedSeconds(pdfJob.startedAt, monotonicNow())), 1000);
    return () => window.clearInterval(timer);
  }, [pdfJob]);
  // 일괄 생성 상태는 App에 둬서 메뉴 이동이나 5초 새로고침에도 끊기지 않는다
  const [bulk, setBulk] = useState<BulkPdfView | null>(null);
  const [bulkStopping, setBulkStopping] = useState(false);
  const [bulkClock, setBulkClock] = useState(0);
  const bulkStop = useRef(false);
  // 「모든 분야 PDF 일괄 생성」(J108) 진행 상태와, 일괄 생성이 끝나면 한 번 뜨는 완료 창
  const [bulkAll, setBulkAll] = useState<BulkAllState | null>(null);
  const [bulkDone, setBulkDone] = useState<BulkPdfDone | null>(null);
  const chime = useRef(createDoneChime());
  const bulkRunning = !!bulk?.running || !!bulkAll?.running;
  useEffect(() => {
    if (!bulkRunning) return;
    const timer = window.setInterval(() => setBulkClock(monotonicNow()), 1000);
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => { window.clearInterval(timer); window.removeEventListener("beforeunload", warn); };
  }, [bulkRunning]);
  // 화면이 닫히면 지금 만드는 사람까지만 끝내고 멈춘다
  useEffect(() => () => { bulkStop.current = true; }, []);
  const [refreshTick, setRefreshTick] = useState(0);
  // 업로드 · 정리 화면이 파일을 올리거나 옮기면 원본 업로드 현황 표를 다시 읽게 한다
  const [inboxTick, setInboxTick] = useState(0);
  const reloadInbox = useCallback(() => setInboxTick(t => t + 1), []);
  const [selectedId, setSelectedId] = useState("");
  const [search, setSearch] = useState("");
  const [trackFilter, setTrackFilter] = useState("ALL");
  const [gradeFilter, setGradeFilter] = useState("ALL");
  const [statusFilter, setStatusFilter] = useState("검수대상");
  const mailTabEntry = useRef<MailTabEntry>({ picked: false, defaulted: false });
  const mailEntryHandled = useRef(false);
  const [sortKey, setSortKey] = useState("name");
  const [page, setPage] = useState(0);
  const [editing, setEditing] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, CandidateRecord>>({});
  // 저장하지 않은 편집이 있을 때 다른 분야(batch이면 다른 회차)로 넘어가려 하면 묻는다. rowKey가 있으면 그 사람을 고르려던 것, then은 회차를 바꾼 뒤 할 일
  const [focusAsk, setFocusAsk] = useState<{ key: string; rowKey: string | null; page?: number; batch?: boolean; then?: () => void } | null>(null);
  // 비동기 작업(처리 시작 · 삭제)이 끝난 뒤에도 지금 편집 수를 읽도록 render마다 갱신한다
  const draftCount = useRef(0);
  draftCount.current = Object.keys(drafts).length;
  const leaveRisk = shouldWarnOnLeave({ draftCount: draftCount.current, busy, pdfWorking: !!pdfProgress });
  useEffect(() => {
    if (!leaveRisk) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [leaveRisk]);
  // 직전에 선택했던 목록 자리. 선택한 사람이 목록에서 빠지면 이 자리부터 같은 분야의 다음 사람을 고른다
  const selectedAt = useRef(0);
  // 되돌리기 어려운 작업(일괄 확정 · 검수 재개) 전에 묻는 확인 창 하나
  const [ask, setAsk] = useState<{ title: string; body: React.ReactNode; confirmLabel: string; run: () => void } | null>(null);
  // 이 화면에서 한 번이라도 열어 본 사람(rowKey). 일괄 확정 확인 창이 「열어 보지 않은 사람」 수를 센다
  const opened = useRef(new Set<string>());
  const selection = useRef({ key: NO_ROUND, revision: 0 });
  const loadedRun = useRef("");
  // 동시 편집 검사(검토 B#3): 편집을 시작할 때 본 진단 버전(rowKey → 버전, 행이 없던 사람은 null)
  const draftBase = useRef<Record<string, string | null>>({});
  // 내가 방금 저장해 얻은 새 버전. 저장이 끝난 뒤 시작한 조회가 들어오기 전까지만 화면 값 대신 쓴다
  const ownSaved = useRef<Record<string, { batch: string; version: string; at: number }>>({});
  // 회차별로 지금 화면 값을 읽기 시작한 시각
  const snapStartedAt = useRef<Record<string, number>>({});
  const fileInput = useRef<HTMLInputElement>(null);
  const previewBatch = PREVIEW_BATCHES.find(b => b.id === batchId);
  const preview = !!previewBatch;
  const noRound = batchId === NO_ROUND;
  const snapshot: Snapshot | null = snaps[batchId] ?? null;
  const activeBatch = previewBatch ?? snapshot?.batch ?? batches.find(b => b.id === batchId);
  // 같은 연도 · 차수의 분야 회차들은 한 묶음이다. 저장 구조는 그대로이고 읽을 때만 묶는다(분야 회차가 둘 이상일 때만 합친 목록).
  const groups = useMemo(() => groupBatchesByRound(batches), [batches]);
  const activeRoundKey = preview || noRound ? null : roundKeyOfId(batchId);
  const group = activeRoundKey ? groups.find(g => g.roundKey === activeRoundKey) ?? null : null;
  const grouped = !!group && group.members.length > 1;
  const memberSnaps = useMemo(() => (grouped && group ? group.members.map(m => snaps[m.key]).filter((s): s is Snapshot => !!s) : []), [grouped, group, snaps]);
  const mergeResult = useMemo(() => (memberSnaps.length ? safeMergeRound(memberSnaps) : { merged: null, error: null }), [memberSnaps]);
  const merged = grouped ? mergeResult.merged : null;
  const mergeError = grouped ? mergeResult.error : null;
  const groupFailures = useGroupSnapshots({
    roundKey: grouped ? activeRoundKey : null, activeKey: batchId, batches, loaded: snaps, refreshTick,
    onLoaded: (key, value) => { setSnaps(m => ({ ...m, [key]: value })); setBatches(rows => rows.map(b => b.id === key ? value.batch : b)); },
    isOwn: key => ownRunOf(appRunner.viewOf(key)).active,
    // ② 처리 현황에서는 분야마다 전체를 읽지 않고 아래 가벼운 읽기(roundSummary)를 쓴다. ⑤ 결과 대시보드는 연도 단위로 따로 읽는다(data/useYearSnapshots.ts)
    // ① 자료 올리기도 회차 카드가 묶음 단위 가벼운 읽기를 하므로 분야마다 전체를 읽지 않는다(J94: 429 줄이기)
    enabled: nav !== "status" && nav !== "dashboard" && nav !== "upload",
  });
  // 이 탭이 지금 처리 중인(대기 포함) 회차 키. 그 회차는 주기적으로 읽지 않는다 (J94)
  const ownOf = () => batches.filter(b => ownRunOf(appRunner.viewOf(b.id)).active).map(b => b.id).sort().join("|");
  const ownSignature = useSyncExternalStore(appRunner.subscribe, ownOf, ownOf);
  const ownKeys = useMemo(() => (ownSignature ? ownSignature.split("|") : []), [ownSignature]);
  const roundSummary = useRoundSummaries({
    roundKey: grouped && nav === "status" ? activeRoundKey : null, keys: group?.members.map(x => x.key) ?? [], refreshTick,
    onBatches: next => setBatches(rows => rows.map(b => next.find(x => x.id === b.id) ?? b)),
    ownKeys,
  });
  const baseCandidates: CandidateRecord[] = preview ? PREVIEW_CANDIDATES : grouped ? merged?.people ?? [] : snapshot?.candidates ?? [];
  const candidates = useMemo(() => baseCandidates.map(c => drafts[rowKeyOf(c)] ?? c), [baseCandidates, drafts]);
  // 지금 분야(활성 회차)의 사람만. 확정 · 일괄 PDF · 메일 · 운영 현황은 항상 지금 분야 하나로 간다
  const activePeople = useMemo(() => inField(candidates, batchId), [candidates, batchId]);
  const activePlain = useMemo(() => activePeople.map(plainOf), [activePeople]);
  const draftsOfActive = Object.fromEntries(activePeople.filter(c => drafts[rowKeyOf(c)]).map(c => [c.id, drafts[rowKeyOf(c)]]));
  const activeLabel = group?.members.find(m => m.key === batchId)?.label ?? null;
  const fieldTag = fieldPrefix(activeLabel, group?.members.length ?? 1);
  // 합친 목록이면 분야마다 읽은 결과를, 아니면 지금 회차의 결과 하나를 쓴다(질문 · 직전년도 경고 · 미응시자 합치기용)
  const shownSnaps: Snapshot[] = preview ? [] : grouped ? memberSnaps : snapshot ? [snapshot] : [];
  const previousWarnings = Array.from(new Set(shownSnaps.flatMap(s => s.previousYearWarnings ?? [])));
  // 목록 · 통계 · 결과지 · 메일 미리보기는 점수를 모두 여기서(scoreViewOf) 가져간다. 같은 사람은 어디서나 같은 값이다
  // 회차 연도를 넘겨 2026년(바이브 미반영)에 남은 옛 바이브 가중 점수는 본진단 100%로 다시 계산해 보인다 (J83)
  const activeYear = activeBatch?.year;
  const scoreViews = useMemo(() => new Map<CandidateRecord, ScoreView>(candidates.map(c => [c, scoreViewOf(c, activeYear)])), [candidates, activeYear]);
  const viewOf = (c: CandidateRecord) => scoreViews.get(c) ?? scoreViewOf(c, activeYear);
  // 2026년인데 바이브 가중 점수가 저장된 옛 처리 결과(J73 이전 빌드) 인원. 다시 처리하기 전까지 PDF · 발송 목록 쓰기를 막는다 (J83)
  const staleVibeCount = useMemo(() => (activeYear === undefined ? 0 : candidates.filter(c => staleVibeOf(c, activeYear)).length), [candidates, activeYear]);
  const questions = preview ? DEFAULT_QUESTIONS["2026-1"] : grouped ? shownSnaps.flatMap(s => s.questions) : snapshot?.questions ?? [];
  const run = preview ? null : snapshot?.run;
  const pending = run && ["Uploaded", "Queued", "Running", "CancelRequested"].includes(run.status);
  const currentRunId = snapshot?.batch.activeRunId;
  const reviewableActive = run?.runId === currentRunId
    ? ["AwaitingReview", "Completed"].includes(run?.status ?? "")
    : ["Failed", "Cancelled"].includes(run?.status ?? "");
  const reviewReady = !preview && !busy && !readError && !catalogError && !mergeError && !!currentRunId && !pending && reviewableActive;
  const canReview = reviewReady && !loading;
  // 단추가 꺼진 이유(처음 걸린 하나). 목록 단추용이고, 사람 단위 단추는 아래 rowBlock(분야 확인 포함)을 쓴다
  const gateInput = { preview, catalogError, readError, mergeError, hasRun: !!currentRunId, pending: !!pending, reviewable: reviewableActive, busy, loading };
  const listBlock = reviewBlockReason(gateInput);
  const mailTab = nav === "mail";
  // 메일 미리보기는 지금 분야 사람만(42명 전체 발송으로 오해되지 않게). 성적표 · 검수는 묶음 전체
  const rosterBase = mailTab ? activePeople : candidates;
  const tracks = Array.from(new Set(rosterBase.map(c => c.track)));
  const passesFilters = (c: CandidateRecord) => (trackFilter === "ALL" || c.track === trackFilter) &&
    (gradeFilter === "ALL" || viewOf(c).score.grade === gradeFilter) &&
    (!search.trim() || `${c.name} ${c.email} ${c.employeeNo ?? ""} ${c.dept} ${c.track}`.toLowerCase().includes(search.trim().toLowerCase()));
  // 저장하지 않은 편집이 있는 사람은 검색 · 기술분야 · 등급 · 상태 필터와 상관없이 목록에 남긴다(검토 C#2). 빠지면 편집이 보이지 않은 채 분야 전환 · 새로고침으로 사라진다
  const hasDraft = (c: CandidateRecord) => !!drafts[rowKeyOf(c)];
  const filtered = rosterBase.filter(c => passesFilters(c) || hasDraft(c));
  const isAuto = (c: CandidateRecord) => !!diagnosticVersionOf(c, snapshot?.diagnosticVersions)?.startsWith("auto-");
  const statusOf = (c: CandidateRecord) => drafts[rowKeyOf(c)] ? "미저장" : isAuto(c) ? "자동통과" : c.aiStatus === "검수완료" ? "검수완료" : "검수대상";
  const byRoster = (a: CandidateRecord, b: CandidateRecord) => sortKey === "scoreDesc" ? viewOf(b).score.finalScore - viewOf(a).score.finalScore : sortKey === "scoreAsc" ? viewOf(a).score.finalScore - viewOf(b).score.finalScore
    : a.name.localeCompare(b.name, "ko") || a.id.localeCompare(b.id) || rowKeyOf(a).localeCompare(rowKeyOf(b));
  // 편집 중인 사람은 상태가 「미저장」으로 바뀌어도 지금 목록에 남긴다. 빠지면 선택이 다음 사람으로 넘어가 입력이 그쪽에 들어간다
  const shown = filtered.filter(c => statusFilter === "ALL" || statusOf(c) === statusFilter || hasDraft(c) || (editing && rowKeyOf(c) === selectedId)).sort(byRoster);
  const statusCounts = { 검수대상: 0, 검수완료: 0, 자동통과: 0, 미저장: 0 };
  for (const c of filtered) statusCounts[statusOf(c) as keyof typeof statusCounts]++;
  const reviewTargets = activePeople.filter(c => ["검수대상", "미저장"].includes(statusOf(c)));
  // 응시자 목록 화면(성적표 · 검수 / 메일 미리보기)에 들어올 때만 기본 상태 탭을 정한다. 사용자가 직접 고른 탭은 덮어쓰지 않고, 이 두 화면을 떠나면 우리가 바꾼 기본값만 원래대로 돌려놓는다
  const hasCandidates = candidates.length > 0;
  const autoPassedCount = rosterBase.filter(c => statusOf(c) === "자동통과").length;
  const rosterTargetCount = rosterBase.filter(c => ["검수대상", "미저장"].includes(statusOf(c))).length;
  const rosterScreen = sharesRosterFilter(nav);
  useEffect(() => {
    const entry = mailTabEntry.current;
    if (rosterScreen) {
      if (mailEntryHandled.current || !hasCandidates) return;
      mailEntryHandled.current = true;
      const next = mailEntryFilter(statusFilter, entry, rosterTargetCount, autoPassedCount);
      if (next !== statusFilter) { entry.defaulted = true; setStatusFilter(next); setPage(0); }
      return;
    }
    mailEntryHandled.current = false;
    if (entry.defaulted) {
      const back = reportReturnFilter(statusFilter, entry);
      entry.defaulted = false;
      if (back !== statusFilter) setStatusFilter(back);
    }
  }, [rosterScreen, hasCandidates]);
  const bulkPlan = planBulkPdf(activePeople, draftsOfActive);
  // 「모든 분야」: 묶음의 분야마다 분야별 버튼과 같은 규칙으로 계획한다. 분야별 읽기 오류 · 처리 상태는 그 분야 스냅숏에서 본다
  const bulkAllFields: BulkAllFieldInput[] = grouped && group && !preview ? group.members.map(member => {
    const snap = snaps[member.key];
    const people = inField(candidates, member.key);
    return {
      key: member.key, label: member.label, loaded: !!snap,
      readError: (member.key === batchId ? readError : groupFailures[member.key]) || null,
      activeRunId: snap?.batch.activeRunId ?? null, run: snap?.run ?? null, candidates: people,
      drafts: Object.fromEntries(people.filter(c => drafts[rowKeyOf(c)]).map(c => [c.id, drafts[rowKeyOf(c)]])),
    };
  }) : [];
  const bulkAllPlan = planBulkPdfAll(bulkAllFields);
  const bulkAllTargets = bulkAllPlan.flatMap(item => (item.kind === "run" ? [item] : []));
  const canBulkAll = grouped && !preview && !busy && !catalogError && !mergeError && !loading && bulkAllTargets.length > 0;
  const held = !preview && !!run?.error.startsWith("[REVIEW_LIMIT_EXCEEDED]");
  const pageCount = Math.max(1, Math.ceil(shown.length / ROSTER_PAGE));
  const safePage = Math.min(page, pageCount - 1);
  const pageItems = shown.slice(safePage * ROSTER_PAGE, (safePage + 1) * ROSTER_PAGE);
  // 고른 사람이 목록에서 빠지면(확정해 「검수 대상」 탭에서 사라짐 등) 같은 분야의 다음 사람, 없으면 선택 없음. 다른 분야로는 넘어가지 않는다
  const picked = pickSelected(shown, selectedId, batchId, selectedAt.current);
  useEffect(() => { if (picked.at >= 0) selectedAt.current = picked.at; });
  const selected = picked.row;
  const selectedKey = selected ? rowKeyOf(selected) : "";
  const selectedOwner = selected ? ownerKeyOf(selected) : null;
  // 선택한 사람이 지금 분야의 사람일 때만 저장 · PDF가 가능하다(다른 분야 사람은 그 분야로 넘어간 뒤에)
  const ownedActive = !selectedOwner || selectedOwner === batchId;
  const canReviewRow = canReview && ownedActive;
  const rowBlock = reviewBlockReason({ ...gateInput, owned: ownedActive });
  // 첫 조회 중에만 저장 단추가 꺼진 것이면 이유를 한 줄로 알린다. 다른 이유는 아래 rowBlock 줄 · 분야 안내가 알린다.
  // 편집 중에는 자리를 늘 잡아 두고 조회 때만 글자를 보인다(줄이 생겼다 사라져 입력란이 밀리지 않게)
  const saveHintSlot = reviewReady && ownedActive;
  const savePausedByLoading = saveHintSlot && loading;
  const saveHintShown = nav === "review" && saveHintSlot && (editing || !!drafts[selectedKey]);
  // 분야 안내(group-owner-hint)와 조회 중 안내(save-hint)가 이미 말하는 이유는 겹쳐 보이지 않는다
  const rowBlockShown = rowBlock && rowBlock.kind !== "other-field" && !(rowBlock.kind === "loading" && saveHintShown) ? rowBlock : null;
  useEffect(() => { setSaveResult(null); }, [selectedKey]);
  useEffect(() => { if (selectedKey && nav === "review") opened.current.add(selectedKey); }, [selectedKey, nav]);
  const selectedPlain = selected ? plainOf(selected) : null;
  const selectedBatch = (selectedOwner && snaps[selectedOwner]?.batch) || activeBatch;
  const selectedLabel = selected && isRoundPerson(selected) && grouped ? selected.ownerLabel : null;
  const reasonsOfSelected = (selected && reviewReasonsOf(selected, snapshot?.reviewReasons)) || [];
  // 검수 사유가 없는데 진단 행이 있으면 자동 통과였던 사람을 담당자가 다시 연 것이다 (검토 C#9)
  const reopenedManually = !!selected && !reasonsOfSelected.length && !isAuto(selected) && !!diagnosticVersionOf(selected, snapshot?.diagnosticVersions);
  function moveSelection(step: number) {
    if (!shown.length) return;
    const at = Math.max(0, shown.findIndex(c => rowKeyOf(c) === selectedKey));
    const next = Math.min(shown.length - 1, Math.max(0, at + step));
    chooseRow(shown[next], Math.floor(next / ROSTER_PAGE));
  }
  const visiblePdf = savedPdf && selected && selectedPlain && activeBatch && currentRunId && ownedActive &&
    selected.aiStatus === "검수완료" && !drafts[selectedKey] && savedPdf.receipt.employeeId === selected.id &&
    savedPdf.receipt.runId === currentRunId && savedPdf.receipt.batchKey === batchId &&
    snapshot?.diagnosticVersions?.[selected.id] === savedPdf.receipt.diagnosticVersion &&
    savedPdf.sourceText === reportSourceText(activeBatch, selectedPlain, currentRunId, savedPdf.receipt.diagnosticVersion)
      ? savedPdf.receipt : null;
  const kpi = {
    total: candidates.length,
    average: formatAverage(candidates.map(c => viewOf(c).score.finalScore)),
    passed: candidates.filter(c => viewOf(c).score.grade !== "무등급").length,
    confirmed: candidates.filter(c => c.aiStatus === "검수완료" && !drafts[rowKeyOf(c)]).length,
  };
  // 지금 분야만 바꾼다(같은 묶음의 다른 분야 읽기 결과 · 필터 · 검색은 그대로). 편집 · 읽기 오류 · 취소 대상은 분야마다 다르므로 비운다.
  // 완료 · 오류 안내는 남긴다(확정 결과를 읽기 전에 사라지지 않게)
  function focusMember(key: string) {
    selection.current = { key, revision: selection.current.revision + 1 };
    loadedRun.current = snaps[key]?.batch.activeRunId ?? "";
    setBatchId(key); setLastUpdatedAt(null); setDrafts({}); setEditing(false); setReadError("");
    setSavedPdf(null);
  }
  // 목록에서 사람을 고른다(클릭 · ↑↓). 다른 분야 사람이면 그 분야가 지금 분야가 된다. 저장하지 않은 편집이 있으면 묻고, 작업 중이면 막는다. 고르면 true
  function chooseRow(c: CandidateRecord, nextPage?: number): boolean {
    const target = ownerKeyOf(c);
    const plan = planFocusSwitch({ activeKey: batchId, targetKey: target, draftCount: Object.keys(drafts).length, busy });
    if (plan === "busy") { setNotice("저장 · PDF 같은 작업 중에는 다른 분야 사람을 고를 수 없습니다. 끝난 뒤 다시 누르세요."); return false; }
    if (plan === "confirm" && target) { setFocusAsk({ key: target, rowKey: rowKeyOf(c), page: nextPage }); return false; }
    if (plan === "switch" && target) focusMember(target);
    setSelectedId(rowKeyOf(c)); setEditing(false);
    if (nextPage !== undefined) setPage(nextPage);
    return true;
  }
  // 분야 단추(요약 줄 · 메일 탭)로 그 분야를 지금 분야로 만든다. 보이는 사람이 없으면 필터를 풀어 그 분야 첫 사람을 고른다
  function moveFocus(key: string, rowKey: string | null, nextPage?: number) {
    focusMember(key);
    if (rowKey) { setSelectedId(rowKey); if (nextPage !== undefined) setPage(nextPage); return; }
    const inKey = candidates.filter(c => ownerKeyOf(c) === key);
    const visible = inKey.filter(c => passesFilters(c) && (statusFilter === "ALL" || statusOf(c) === statusFilter)).sort(byRoster)[0];
    const first = visible ?? [...inKey].sort(byRoster)[0];
    if (!visible && first) {
      mailTabEntry.current.picked = true;
      setStatusFilter("ALL"); setTrackFilter("ALL"); setGradeFilter("ALL"); setSearch("");
    }
    setSelectedId(first ? rowKeyOf(first) : ""); setPage(0);
  }
  function requestFocus(key: string) {
    if (key === batchId) return;
    const plan = planFocusSwitch({ activeKey: batchId, targetKey: key, draftCount: Object.keys(drafts).length, busy });
    if (plan === "busy") { setNotice("저장 · PDF 같은 작업 중에는 다른 분야로 넘어갈 수 없습니다. 끝난 뒤 다시 누르세요."); return; }
    if (plan === "confirm") { setFocusAsk({ key, rowKey: null }); return; }
    moveFocus(key, null);
  }
  function confirmFocus() {
    const ask = focusAsk;
    setFocusAsk(null);
    if (ask?.batch) { selectBatch(ask.key); ask.then?.(); }
    else if (ask) moveFocus(ask.key, ask.rowKey, ask.page);
  }
  // 회차를 바꾸는 모든 길(드롭다운 · 진행 보기 · 처리 시작 · 삭제 뒤)은 여기를 지난다. 저장하지 않은 편집이 있으면 먼저 묻는다
  function openBatch(key: string, then?: () => void) {
    if (planBatchSwitch(draftCount.current) === "confirm") { setFocusAsk({ key, rowKey: null, batch: true, then }); return; }
    selectBatch(key); then?.();
  }
  // 한 회차를 새로 고른다(다른 묶음이면 읽어 둔 분야 결과도 비운다). 같은 묶음 안에서도 고른 회차는 다시 읽는다
  function selectBatch(key: string) {
    selection.current = { key, revision: selection.current.revision + 1 };
    loadedRun.current = "";
    const sameRound = !PREVIEW_BATCHES.some(b => b.id === key) && !preview && roundKeyOfId(key) === roundKeyOfId(batchId);
    setBatchId(key); setSnaps(m => { if (!sameRound) return {}; const rest = { ...m }; delete rest[key]; return rest; });
    setLastUpdatedAt(null); setDrafts({}); setEditing(false); setError(""); setReadError(""); setNotice(""); setSelectedId(""); setFocusAsk(null);
    setTrackFilter("ALL"); setGradeFilter("ALL"); setStatusFilter("검수대상"); setSortKey("name"); setPage(0); setSearch("");
    mailTabEntry.current = { picked: false, defaulted: false }; mailEntryHandled.current = false;
    setSavedPdf(null);
  }
  function stillSelected(key: string, revision: number) {
    return selection.current.key === key && selection.current.revision === revision;
  }
  useEffect(() => {
    let cancelled = false;
    loadBatches().then(rows => { if (!cancelled) { setBatches(rows); setCatalogError(""); setCatalogLoaded(true); } })
      .catch(e => { if (!cancelled) setCatalogError(errorMessage(e)); });
    return () => { cancelled = true; };
  }, [refreshTick]);
  // 회차를 고르지 않은 채(처음 열 때 · 회차를 지운 뒤) 목록이 오면 첫 실제 회차를 연다. 회차가 없으면 빈 화면 안내만 보인다
  const autoPick = autoRoundPick(batchId, catalogLoaded, groups);
  useEffect(() => { if (autoPick) openBatch(autoPick); }, [autoPick]); // eslint-disable-line react-hooks/exhaustive-deps
  // 처리 중인 회차가 있으면 목록을 가끔 다시 읽어 맨 위 알림이 끝난 회차를 계속 「처리 중」으로 두지 않게 한다(지금 보는 회차는 아래 조회가 따로 갱신한다)
  const anyProcessing = batches.some(b => b.status === "Processing");
  useEffect(() => {
    if (!anyProcessing) return;
    let cancelled = false;
    const stop = gatedInterval(() => { loadBatches().then(rows => { if (!cancelled) setBatches(rows); }).catch(() => undefined); }, BATCH_LIST_REFRESH_MS, screenGate);
    return () => { cancelled = true; stop(); };
  }, [anyProcessing]);
  useEffect(() => {
    if (preview || noRound || deleting) return;
    let cancelled = false;
    // 탭이 숨었거나 429로 멈춘 동안 울린 조회는 미뤄 두었다가 다시 열릴 때 1번 읽는다
    const timers = gatedTimers(screenGate);
    let timer: unknown;
    const key = batchId;
    const revision = selection.current.revision;
    let moved = 0;
    // 회차를 고른 뒤 첫 조회만 「조회 중」으로 단추를 잠근다. 뒤쪽 조회는 단추를 깜빡이지 않게 그대로 둔다 (검토 C#4)
    let first = true;
    let reading = false;
    let again = false;
    let elsewhere = false;
    // 이 탭이 처리 중인 회차는 주기적으로 읽지 않는다(진행은 이 탭 상태로 보인다). 처리가 시작되거나 끝나면 1번 읽는다 (J94)
    let own = ownRunOf(appRunner.viewOf(key));
    async function poll() {
      reading = true;
      if (first) setLoading(true);
      let soon = false;
      const startedAt = Date.now();
      try {
        const value = await loadSnapshot(key);
        if (!cancelled && stillSelected(key, revision)) {
          if (loadedRun.current && loadedRun.current !== value.batch.activeRunId) {
            setDrafts({}); setEditing(false); setNotice("공개 실행이 변경되어 이전 실행의 미저장 편집을 폐기했습니다.");
          }
          loadedRun.current = value.batch.activeRunId ?? "";
          moved = 0;
          snapStartedAt.current[key] = startedAt;
          setSnaps(m => ({ ...m, [key]: value })); setLastUpdatedAt(Date.now()); setReadError("");
          setBatches(rows => rows.map(b => b.id === key ? value.batch : b));
          elsewhere = value.batch.status === "Processing";
        }
      } catch (e) {
        if (!cancelled && stillSelected(key, revision)) {
          // 처리 시작·공개 직후의 일시 불일치는 읽기를 다시 하면 풀린다. 몇 번 연속일 때까지는 오류로 띄우지 않고 이전 표시를 유지한다
          if (e instanceof SnapshotMovedError && ++moved <= MOVED_QUIET_POLLS) soon = true;
          else setReadError(errorMessage(e));
        }
      } finally {
        reading = false;
        if (!cancelled && stillSelected(key, revision)) {
          if (first) setLoading(false); first = false;
          const next = soon || again ? (again ? 0 : MOVED_REPOLL_MS) : pollInterval({ ownProcessing: own.active, processingElsewhere: elsewhere });
          again = false;
          if (next !== null) timer = timers.schedule(poll, next);
        }
      }
    }
    const offRunner = appRunner.subscribe(() => {
      const next = ownRunOf(appRunner.viewOf(key));
      const changed = readOnOwnChange(own, next);
      own = next;
      if (!changed || cancelled) return;
      if (reading) { again = true; return; }
      timers.cancel(timer);
      timer = timers.schedule(poll, 0);
    });
    void poll();
    return () => { cancelled = true; offRunner(); timers.cancel(timer); setLoading(false); };
  }, [batchId, preview, noRound, refreshTick, deleting]);

  // 분야는 사람을 직접 누르거나(chooseRow) 분야 단추를 누를 때만 바뀐다. 선택이 저절로 다른 분야 사람이 되는 길은 pickSelected가 막는다
  // (예전에는 선택을 따라 분야를 바꾸는 effect가 있어, 확정 뒤 첫 줄의 다른 분야 사람으로 넘어가며 확정 안내가 지워졌다)

  async function createFromIntake(request: BatchRequest, examDateUnset = false) {
    const created = await createBatch(request.year, request.round, request.examDate, request.field, { examDateUnset });
    setBatches(rows => [created, ...rows.filter(b => b.id !== created.id)]);
    return created;
  }
  async function processFromInbox(request: BatchRequest, files: { name: string; bytes: Uint8Array }[], progress: (message: string) => void) {
    const created = await createFromIntake(request);
    try { await uploadRun(created.id, files.map(file => new File([file.bytes as BlobPart], file.name)), progress); }
    catch (e) { throw new Error(`회차는 만들었지만 처리 요청(원본 올리기)에 실패했습니다. 목록의 빈 회차에서 다시 올려 주세요. ${errorMessage(e)}`); }
  }
  async function queueFromInbox(request: BatchRequest, sources: RawSource[], progress: (message: string) => void) {
    const created = await createFromIntake(request, true);
    try { await queueRawRun(created.id, sources, progress); }
    catch (e) { throw new Error(`회차는 만들었지만 처리 요청에 실패했습니다. 목록의 빈 회차를 확인해 주세요. ${errorMessage(e)}`); }
  }
  // 앱 안 처리: 처리 요청(Queued)을 만들지 않고 이 탭이 직접 처리한다. 시작에 성공하면 그 회차를 골라 진행 화면을 보여 준다.
  // 동시 처리 상한에 걸려 이 탭에서 기다리면 회차가 아직 없으므로 화면을 옮기지 않는다(차례가 오면 저절로 시작한다)
  async function startInApp(request: BatchRequest, sources: RawSource[], progress: (message: string) => void): Promise<void | { queued: number }> {
    let result: Awaited<ReturnType<typeof startAppRun>>;
    try {
      result = await startAppRun(request, sources, {
        runner: appRunner,
        loadRulesText: async () => { const pinned = (await loadRulesHistory())[0]; return pinned ? rulesFileText(pinned.rules) : null; },
        sourcePrefix: INBOX_ROOT,
        readBatch: async key => (await loadBatches()).find(item => item.id === key),
        createBatch: async batch => {
          const created = await createFromIntake(batch, true);
          if (created.id !== batch.key) throw new Error(`만들어진 회차(${created.id})가 요청한 회차(${batch.key})와 다릅니다.`);
        },
        progress,
      });
    } finally { setRefreshTick(t => t + 1); }
    if (result.kind === "queued") return { queued: result.position };
    openBatch(request.key, () => { setNav("status"); scrollToProgress(); });
  }
  // 처리 시작 · 알림 클릭 뒤 ④ 진행 · 결과로 화면을 옮긴다(회차를 고르고 화면이 다시 그려진 뒤에 움직인다)
  function scrollToProgress() {
    setTimeout(() => document.getElementById(STEP_PROGRESS_ID)?.scrollIntoView?.({ behavior: "smooth", block: "start" }), 150);
  }
  function showProgressOf(key: string) {
    const go = () => { setNav("status"); scrollToProgress(); };
    if (key !== batchId) openBatch(key, go); else go();
  }
  async function handleUpload(event: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (preview || !files.length || busy) return;
    const { key, revision } = selection.current;
    setBusy(true); setError(""); setNotice(""); setUploadProgress("원본 파일 확인 및 업로드 준비 중");
    try {
      await uploadRun(key, files, message => { if (stillSelected(key, revision)) setUploadProgress(message); });
      if (stillSelected(key, revision)) {
        setNotice("원본 업로드가 끝났습니다. 새 요청의 서버 상태를 조회합니다.");
        setRefreshTick(t => t + 1);
      }
    } catch (e) {
      if (stillSelected(key, revision)) { setError(errorMessage(e)); setNotice(""); setRefreshTick(t => t + 1); }
    } finally { setBusy(false); setUploadProgress(null); }
  }
  // 미리보기 예시 인물은 화면 시연용으로 메모리에서만 고친다. 저장(persistReview)은 canReview로 계속 막힌다
  // 실제 회차는 5초마다 다시 조회하며 잠깐 loading이 된다. 편집 중이면 그동안 입력란을 걷지 않는다
  const canEdit = canReviewRow || preview || (editing && loading && ownedActive);
  function editCandidate(update: (candidate: CandidateRecord) => CandidateRecord) {
    if (!canEdit || !selected) return;
    setSelectedId(selectedKey);
    if (!drafts[selectedKey]) draftBase.current[selectedKey] = versionNow(selected);
    setDrafts(previous => ({ ...previous, [selectedKey]: update(previous[selectedKey] ?? selected) }));
  }
  /** 서버에 저장된 이 사람 진단의 지금 버전(편집 전 행 기준). 내가 방금 저장했고 그 뒤 조회가 아직 없으면 저장으로 얻은 버전 */
  function versionNow(c: CandidateRecord): string | null {
    const own = ownSaved.current[rowKeyOf(c)];
    if (own && own.batch === batchId && (snapStartedAt.current[own.batch] ?? 0) < own.at) return own.version;
    return diagnosticVersionOf(c, snapshot?.diagnosticVersions) ?? null;
  }
  /** 저장할 때 서버에 넘길 「편집을 시작할 때 본 버전」. 편집하지 않은 사람은 지금 보고 있는 버전 */
  function expectedVersionOf(c: CandidateRecord): string | null {
    const k = rowKeyOf(c);
    return drafts[k] && k in draftBase.current ? draftBase.current[k] : versionNow(c);
  }
  function askDiscard(c: CandidateRecord) {
    const k = rowKeyOf(c);
    setAsk({ title: "이 사람의 편집을 버릴까요?", confirmLabel: "편집 버리기",
      body: <p>{c.name}({c.id})의 저장하지 않은 편집을 버리고, 서버에 저장된 최신 내용으로 돌아갑니다.</p>,
      run: () => { setDrafts(d => { const next = { ...d }; delete next[k]; return next; }); delete draftBase.current[k]; setEditing(false); setRefreshTick(t => t + 1); } });
  }
  // 저장은 항상 그 사람의 분야 회차 · 공개 실행으로 간다. 합친 목록의 행은 viaOwner로, 합치지 않은 행(한 분야)은 지금 회차로 보낸다
  function saveOne(key: string, runId: string, candidate: CandidateRecord, confirmed: boolean, expected: string | null) {
    if (!isRoundPerson(candidate)) return saveReview(key, runId, candidate, confirmed, expected);
    return viaOwner(candidate, (owner, plain) => {
      if (owner.batchKey !== key || owner.runId !== runId) throw new Error(`${candidate.name}(${candidate.id})의 분야 회차(${batchKeyLabel(owner.batchKey)})가 지금 분야(${batchKeyLabel(key)})와 달라 저장하지 않았습니다.`);
      return saveReview(owner.batchKey, owner.runId, plain, confirmed, expected);
    });
  }
  async function persistReview(targets: CandidateRecord[], confirmed: boolean, confirmAll = false, kind: SaveKind = confirmAll ? "bulk" : confirmed ? "confirm" : "save") {
    if (!canReview || !currentRunId) return;
    const { key, revision } = selection.current;
    try { assertOwnedBy(targets, key); } catch (e) { const text = errorMessage(e); setError(text); setSaveResult({ ok: false, text }); return; }
    setBusy(true); setSaving(kind); setError(""); setNotice(""); setSaveResult(null);
    const saved: string[] = [];
    // 누른 순간의 버전으로 고정한다(저장 도중 조회가 들어와도 바뀌지 않게). 일괄 확정도 같은 규칙
    const expected = targets.map(expectedVersionOf);
    try {
      for (const [index, candidate] of targets.entries()) {
        const version = await saveOne(key, currentRunId, candidate, confirmed, expected[index]);
        saved.push(candidate.id);
        const saveKey = rowKeyOf(candidate);
        delete draftBase.current[saveKey];
        if (version) ownSaved.current[saveKey] = { batch: key, version, at: Date.now() };
        else delete ownSaved.current[saveKey];
        if (stillSelected(key, revision)) setDrafts(d => Object.fromEntries(Object.entries(d).filter(([rowKey]) => rowKey !== saveKey)));
      }
      await finalizeReview(key, currentRunId);
      if (stillSelected(key, revision)) {
        const text = `${saved.length}명 진단 저장 및 ${confirmed ? "검수 확정" : "초안 저장"} 완료.`;
        setNotice(text); setSaveResult({ ok: true, text });
        setEditing(false);
      }
    } catch (e) {
      if (stillSelected(key, revision)) {
        const text = `${confirmAll ? `일괄 처리: ${saved.length}/${targets.length}명 저장됨. ` : saved.length ? "진단 저장 후 회차/실행 상태 갱신 실패. " : ""}${errorMessage(e)}`;
        setError(text); setSaveResult({ ok: false, text });
      }
    } finally {
      setBusy(false); setSaving(null);
      if (stillSelected(key, revision)) setRefreshTick(t => t + 1);
    }
  }
  async function handlePdf() {
    if (!canReviewRow || !currentRunId || !selected || selected.aiStatus !== "검수완료" || drafts[selectedKey] || pdfLock.current.held) return;
    const { key, revision } = selection.current;
    const employeeId = selected.id, runId = currentRunId;
    pdfLock.current.tryAcquire();
    setPdfJob(startElapsedJob());
    setBusy(true); setError(""); setNotice(""); setSavedPdf(null); setPdfProgress("저장된 검수 확정본 확인 중");
    try {
      // 한 명이어도 일괄과 같은 묶음을 쓴다: 회차 스냅숏은 한 번만 읽고, 저장 단계마다 회차·실행·이 사람의 진단만 다시 본다
      const pdf = reviewedPdfSession(key, runId);
      const source = await pdf.prepare(employeeId);
      const previous = await pdf.find(source);
      let receipt = previous;
      if (!receipt) {
        const { renderReportPdf } = await import("../data/renderReportPdf");
        const generated = await renderReportPdf(source, message => {
          if (stillSelected(key, revision)) setPdfProgress(message);
        });
        if (stillSelected(key, revision)) setPdfProgress("SharePoint 저장 후 실제 PDF 파일 검증 중");
        receipt = await pdf.save(source, generated.bytes, generated.pages);
      }
      if (stillSelected(key, revision)) {
        setSavedPdf({ receipt, sourceText: reportSourceText(source.batch, source.candidate, runId, source.diagnosticVersion) });
        setNotice(`${previous ? "기존 검수 확정 PDF를 재조회했습니다" : "검수 확정 PDF를 SharePoint에 저장했습니다"} · ${receipt.pages}페이지 · ${Math.ceil(receipt.bytes / 1024)} KB · 저장된 파일 내용 확인${receipt.sharedWith ? ` · 대상자 폴더 읽기 권한: ${receipt.sharedWith}` : ""}.`);
      }
    } catch (e) {
      if (stillSelected(key, revision)) setError(`PDF 생성·저장 실패: ${errorMessage(e)}`);
    } finally {
      pdfLock.current.release();
      setBusy(false); setPdfProgress(""); setPdfJob(null);
      if (stillSelected(key, revision)) setRefreshTick(t => t + 1);
    }
  }
  // 분야 하나의 처리 결과(run)가 바뀌었는지. 지금 분야는 방금 읽은 run, 다른 분야는 그 분야 스냅숏으로 본다
  function fieldRunChanged(key: string, runId: string) {
    return key === selection.current.key ? loadedRun.current !== runId : (snapsRef.current[key]?.batch.activeRunId ?? runId) !== runId;
  }
  // 한 명씩 만드는 버튼과 같은 길(준비 → 저장본 재사용 → 생성 → 저장)을 명단 순서대로 한 명씩 돈다. 분야별 버튼과 「모든 분야」가 함께 쓴다.
  // 5초 새로고침이 canReview를 잠깐 끄므로 사람마다 다시 보지 않고, 회차·실행이 그대로인지만 본다. home은 누른 순간 화면이 고른 회차 · 분야
  function runFieldPdf(key: string, runId: string, targets: BulkPdfPerson[], skipped: number, home: { key: string; revision: number }, onState?: (state: BulkPdfState) => void) {
    // 회차 스냅숏·저장 이력은 한 번만 읽고 사람마다 바뀌었는지만 본다. 저장(올리기·권한 부여)은 다음 사람 그리기와 겹쳐 둔다
    const pdf = reviewedPdfSession(key, runId);
    return runBulkPdf(targets, {
      prepare: person => pdf.prepare(person.id),
      find: source => pdf.find(source),
      generate: async (source, progress) => {
        const { renderReportPdf } = await import("../data/renderReportPdf");
        return renderReportPdf(source, progress);
      },
      save: (source, bytes, pages) => pdf.save(source, bytes, pages),
      likelySaved: () => pdf.likelySaved(),
      shouldAbort: () => !stillSelected(home.key, home.revision) ? "round-changed" : fieldRunChanged(key, runId) ? "run-changed" : null,
      isStopRequested: () => bulkStop.current,
      now: monotonicNow,
      onUpdate: state => { setBulk({ ...state, batchKey: key, runId, skipped }); onState?.(state); },
    }, pdfLock.current, { saveConcurrency: BULK_PDF_SAVE_CONCURRENCY });
  }
  // 끝나면 완료 창 · 알림음 · (다른 창을 보고 있고 이미 허락된 경우만) 브라우저 알림
  function announceDone(done: BulkPdfDone) {
    setBulkDone(done);
    const head = bulkDoneHeadline(done.end, done.fields, done.all);
    chime.current.play(head.tone);
    notifyIfAllowed(head.title, head.text);
  }
  async function handleBulkPdf(retryFailed = false) {
    if (!canReview || !currentRunId || pdfLock.current.held) return;
    const { key, revision } = selection.current;
    const runId = currentRunId;
    const label = activeLabel ?? "이 회차";
    const { targets, skipped } = planBulkPdf(activePeople, draftsOfActive, retryFailed && bulk ? new Set(bulk.failed.map(item => item.id)) : undefined);
    if (!targets.length) { setNotice(retryFailed ? "다시 시도할 사람이 없습니다." : "PDF를 만들 검수완료 인원이 없습니다."); return; }
    // 알림음은 누른 이 순간에 깨워 둬야 끝날 때 소리가 난다(브라우저 자동 재생 제한)
    chime.current.prime();
    bulkStop.current = false;
    setBulkStopping(false); setEditing(false); setBulkAll(null); setBulkDone(null);
    setBusy(true); setError(""); setNotice(""); setSavedPdf(null);
    const startedAt = monotonicNow();
    let final: BulkPdfState | null = null;
    try {
      final = await runFieldPdf(key, runId, targets, skipped, { key, revision });
      if (final.end !== "locked") setNotice(`PDF 일괄 생성 · ${bulkPdfSummary(final, skipped)} · ${bulkPdfEndMessage(final)}`);
    } catch (e) {
      setError(`PDF 일괄 생성 중 예기치 않은 오류: ${errorMessage(e)}`);
    } finally {
      setBulkStopping(false);
      if (final?.end !== "locked") {
        setBusy(false);
        announceDone({
          all: false, end: final?.end ?? "error", elapsedMs: monotonicNow() - startedAt,
          fields: [final ? fieldResultOf({ key, label, skipped }, final) : { key, label, outcome: "stopped", reason: "예기치 않은 오류로 멈췄습니다", failed: 0, skippedPeople: skipped }],
        });
      }
      if (stillSelected(key, revision)) setRefreshTick(t => t + 1);
    }
  }
  // 「모든 분야 PDF 일괄 생성」(J108): 검수가 끝난 분야를 묶음 순서대로 하나씩 분야별 일괄 생성으로 돈다(동시에 두 분야를 돌리지 않는다 · SharePoint 요청 제한).
  // 지금 분야 화면은 그대로 두고, 끝나면 완료 창과 알림음을 한 번만 낸다
  async function handleBulkPdfAll() {
    if (!canBulkAll || pdfLock.current.held) return;
    const home = { ...selection.current };
    const plan = bulkAllPlan;
    chime.current.prime();
    bulkStop.current = false;
    setBulkStopping(false); setEditing(false); setBulk(null); setBulkDone(null);
    setBusy(true); setError(""); setNotice(""); setSavedPdf(null);
    let final: BulkAllState | null = null;
    try {
      final = await runBulkPdfAll(plan, {
        runField: (item, onField) => runFieldPdf(item.key, item.runId, item.targets, item.skipped, home, onField),
        isStopRequested: () => bulkStop.current,
        roundChanged: () => !stillSelected(home.key, home.revision),
        now: monotonicNow,
        onUpdate: setBulkAll,
      });
      if (final.end !== "locked") setNotice(`모든 분야 PDF 일괄 생성 · ${bulkDoneHeadline(final.end ?? "error", final.fields, true).title} · 분야별 결과는 완료 창에 있습니다.`);
    } catch (e) {
      setError(`모든 분야 PDF 일괄 생성 중 예기치 않은 오류: ${errorMessage(e)}`);
    } finally {
      setBulkStopping(false);
      setBulkAll(state => (state?.running ? { ...state, running: false, end: "error" } : state));
      if (final?.end !== "locked") {
        setBusy(false);
        announceDone({ all: true, end: final?.end ?? "error", fields: final?.fields ?? [], elapsedMs: final ? (final.endedAt ?? monotonicNow()) - final.startedAt : 0 });
      }
      if (stillSelected(home.key, home.revision)) setRefreshTick(t => t + 1);
    }
  }
  function stopBulkPdf() {
    bulkStop.current = true;
    setBulkStopping(true);
  }
  function exportResults() {
    if (!activePeople.length || !activeBatch) return;
    const cell = (value: string | number) => `"${String(value).replace(/^[=+\-@\t\r]/, "'$&").replaceAll('"', '""')}"`;
    const table = buildResultTable(candidates);
    const rows = [table.headers, ...table.rows];
    const url = URL.createObjectURL(new Blob(["\uFEFF" + rows.map(row => row.map(cell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a"); link.href = url; link.download = grouped && group ? `Contoso_Contoso_${group.roundKey}_결과테이블_원본입력아님.csv` : `Contoso_Contoso_${activeBatch.id}_결과테이블_원본입력아님.csv`; link.click(); URL.revokeObjectURL(url);
  }
  // 검수 재개는 확정을 풀어 회차를 다시 검수 중으로 돌린다(발송 목록 쓰기가 막힌다). 한 번 묻는다
  function askResume(c: CandidateRecord) {
    setAsk({
      title: "검수를 다시 열까요?", confirmLabel: "검수 재개",
      body: <p>{c.name}의 검수 확정을 풀어 「검수 대상」으로 되돌립니다. {activeLabel ? `${activeLabel} 분야` : "이"} 회차는 다시 검수 중이 되어, 모두 다시 확정할 때까지 발송 목록을 쓸 수 없습니다.</p>,
      run: () => void persistReview([c], false, false, "reopen"),
    });
  }
  // 일괄 확정: 몇 명을 어느 분야로 확정하는지, 그중 이 화면에서 열어 보지 않은 사람이 몇 명인지 보여 주고 묻는다
  function askConfirmAll() {
    const targets = reviewTargets;
    const unopened = targets.filter(c => !opened.current.has(rowKeyOf(c))).length;
    const field = activeLabel ?? "이 회차";
    setAsk(targets.length ? {
      title: "검수 대상을 한꺼번에 확정할까요?", confirmLabel: `${targets.length}명 확정`,
      body: <><p><b>{targets.length}명({field})을 확정합니다. 열어 보지 않은 사람 {unopened}명</b></p>
        <p>확정하면 진단 문장이 지금 화면에 보이는 그대로 저장되고, 결과지 PDF와 발송 목록에 쓰입니다.{unopened ? " 열어 보지 않은 사람의 문장도 그대로 확정됩니다." : ""}</p></>,
      run: () => void persistReview(targets, true, true),
    } : {
      title: "검수 완료로 처리할까요?", confirmLabel: "검수 완료 처리",
      body: <p>{field}에 남은 검수 대상이 없습니다. 이 분야 회차를 검수 완료로 처리합니다.</p>,
      run: () => void persistReview(targets, true, true),
    });
  }
  const progressProps = {
    snapshot, uploadProgress, lastUpdatedAt, refreshing: loading, readError: !!readError || !!catalogError,
    onResults: () => setNav("review"), onProcessing: () => setNav("status"), appRunner, onRefresh: () => setRefreshTick(t => t + 1),
  };
  const progressPanel = !preview && !noRound && <ProcessingStatus {...progressProps} />;
  // 검수 · 메일 발송 · 결과 대시보드 · 관리 탭 맨 위에 붙는 같은 카드. 접고 펼 수 있다(J86)
  const pinnedProgressPanel = !preview && !noRound && <ProcessingStatus {...progressProps} foldable />;
  const processingAlert = showProcessingAlert(processingNotice(batches, batchId), nav === "status" && !preview ? batchId : null);
  // 탭 옆 숫자: 남은 일 수. 검수는 이 회차(묶음 전체)의 검수 대상 · 미저장 인원
  const navBadges: Partial<Record<NavKey, number>> = { review: candidates.filter(c => ["검수대상", "미저장"].includes(statusOf(c))).length };
  return {
    batches,
    setBatches,
    batchId,
    setBatchId,
    snaps,
    setSnaps,
    nav,
    setNav,
    error,
    setError,
    readError,
    setReadError,
    catalogError,
    setCatalogError,
    catalogLoaded,
    setCatalogLoaded,
    notice,
    setNotice,
    saveResult,
    setSaveResult,
    busy,
    setBusy,
    saving,
    setSaving,
    deleting,
    setDeleting,
    loading,
    setLoading,
    lastUpdatedAt,
    setLastUpdatedAt,
    uploadProgress,
    setUploadProgress,
    pdfProgress,
    setPdfProgress,
    savedPdf,
    setSavedPdf,
    pdfLock,
    pdfElapsed,
    bulk,
    setBulk,
    bulkStopping,
    setBulkStopping,
    bulkClock,
    setBulkClock,
    bulkStop,
    bulkRunning,
    refreshTick,
    setRefreshTick,
    inboxTick,
    setInboxTick,
    reloadInbox,
    selectedId,
    setSelectedId,
    search,
    setSearch,
    trackFilter,
    setTrackFilter,
    gradeFilter,
    setGradeFilter,
    statusFilter,
    setStatusFilter,
    mailTabEntry,
    mailEntryHandled,
    sortKey,
    setSortKey,
    page,
    setPage,
    editing,
    setEditing,
    drafts,
    setDrafts,
    focusAsk,
    setFocusAsk,
    draftCount,
    leaveRisk,
    selectedAt,
    ask,
    setAsk,
    opened,
    selection,
    loadedRun,
    draftBase,
    ownSaved,
    snapStartedAt,
    fileInput,
    previewBatch,
    preview,
    noRound,
    snapshot,
    activeBatch,
    groups,
    activeRoundKey,
    group,
    grouped,
    memberSnaps,
    mergeResult,
    merged,
    mergeError,
    groupFailures,
    baseCandidates,
    candidates,
    activePeople,
    activePlain,
    draftsOfActive,
    activeLabel,
    fieldTag,
    shownSnaps,
    previousWarnings,
    staleVibeCount,
    scoreViews,
    viewOf,
    questions,
    run,
    pending,
    currentRunId,
    reviewableActive,
    reviewReady,
    canReview,
    gateInput,
    listBlock,
    mailTab,
    rosterBase,
    tracks,
    passesFilters,
    hasDraft,
    filtered,
    isAuto,
    statusOf,
    byRoster,
    shown,
    statusCounts,
    reviewTargets,
    hasCandidates,
    autoPassedCount,
    rosterTargetCount,
    rosterScreen,
    bulkPlan,
    held,
    pageCount,
    safePage,
    pageItems,
    picked,
    selected,
    selectedKey,
    selectedOwner,
    ownedActive,
    canReviewRow,
    rowBlock,
    saveHintSlot,
    savePausedByLoading,
    saveHintShown,
    rowBlockShown,
    selectedPlain,
    selectedBatch,
    selectedLabel,
    reasonsOfSelected,
    reopenedManually,
    moveSelection,
    visiblePdf,
    kpi,
    focusMember,
    chooseRow,
    moveFocus,
    requestFocus,
    confirmFocus,
    openBatch,
    selectBatch,
    stillSelected,
    anyProcessing,
    createFromIntake,
    processFromInbox,
    queueFromInbox,
    startInApp,
    scrollToProgress,
    showProgressOf,
    handleUpload,
    canEdit,
    editCandidate,
    versionNow,
    expectedVersionOf,
    askDiscard,
    saveOne,
    persistReview,
    handlePdf,
    handleBulkPdf,
    handleBulkPdfAll,
    bulkAll,
    bulkAllPlan,
    bulkAllTargets,
    canBulkAll,
    bulkDone,
    setBulkDone,
    stopBulkPdf,
    exportResults,
    askResume,
    askConfirmAll,
    progressPanel,
    pinnedProgressPanel,
    processingAlert,
    navBadges,
    roundSummary,
  };
}

export type AppModel = ReturnType<typeof useAppModel>;
