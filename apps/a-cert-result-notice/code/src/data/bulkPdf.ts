import type { PdfSource, SavedPdf } from "./reportPdfPolicy.ts";

/** 연속으로 이만큼 실패하면 권한·네트워크 같은 공통 원인으로 보고 멈춘다. 한 명이 실패한 것만으로는 멈추지 않는다 */
export const BULK_PDF_FAILURE_STREAK_LIMIT = 3;
/** 앱의 일괄 생성이 그리기와 겹쳐 둘 저장 수. SharePoint 요청이 한꺼번에 몰리지 않게(요청 제한 429) 2명까지만 둔다 */
export const BULK_PDF_SAVE_CONCURRENCY = 2;
const MAX_REASON_LENGTH = 160;
const MAX_SUMMARY_FAILURES = 5;

export interface BulkPdfPerson { id: string; name: string }
export interface BulkPdfFailure extends BulkPdfPerson { reason: string }
/** 회차·실행이 바뀌어 하던 일을 이어갈 수 없는 경우 */
export type BulkPdfAbort = "round-changed" | "run-changed";
export type BulkPdfEnd = "done" | "stopped" | "failure-streak" | "locked" | BulkPdfAbort;

export interface BulkPdfState {
  running: boolean;
  /** 실행 중이면 null. 예기치 않은 오류로 끝났을 때도 null */
  end: BulkPdfEnd | null;
  total: number;
  /** 저장·이미 있음·실패로 처리가 끝난 사람 수 */
  done: number;
  saved: number;
  existing: number;
  failed: BulkPdfFailure[];
  current: BulkPdfPerson | null;
  stage: string;
  startedAt: number;
  endedAt: number | null;
}

/** 한 명씩 만드는 버튼과 일괄 생성이 함께 쓰는 자물쇠. 동시에 하나의 PDF 작업만 돌게 한다 */
export interface PdfLock {
  readonly held: boolean;
  tryAcquire(): boolean;
  release(): void;
}
export function createPdfLock(): PdfLock {
  let held = false;
  return {
    get held() { return held; },
    tryAcquire() {
      if (held) return false;
      held = true;
      return true;
    },
    release() { held = false; },
  };
}

export interface BulkPdfDeps {
  prepare(person: BulkPdfPerson): Promise<PdfSource>;
  find(source: PdfSource): Promise<SavedPdf | null>;
  generate(source: PdfSource, progress: (message: string) => void): Promise<{ bytes: Uint8Array; pages: number }>;
  save(source: PdfSource, bytes: Uint8Array, pages: number): Promise<SavedPdf>;
  /** 저장 이력이 지금 검수 내용과 맞아 이미 만든 것으로 보이는 사람. 그 사람들은 남은 사람 뒤로 미뤄 이어서 만들기가 바로 남은 사람부터 시작되게 한다.
   *  순서만 정하는 힌트다. 실제 재사용 여부는 그 사람 차례에 find가 다시 확인한다 */
  likelySaved?(): Promise<ReadonlySet<string>>;
  /** 회차나 실행이 시작할 때와 달라졌으면 이유를 돌려준다. 던지지 않는다 */
  shouldAbort(): BulkPdfAbort | null;
  /** 중지 버튼. 지금 만드는 사람까지 끝낸 뒤 멈춘다 */
  isStopRequested(): boolean;
  now(): number;
  onUpdate(state: BulkPdfState): void;
  describeError?(error: unknown): string;
}

export interface BulkPdfCandidate { id: string; name: string; aiStatus: string }

/** 한 명씩 만드는 버튼이 허용하는 사람: 검수완료(자동 통과 포함)이고 저장 안 한 수정이 없는 사람 */
export function isPdfEligible(candidate: BulkPdfCandidate, drafts: Readonly<Record<string, unknown>>): boolean {
  return candidate.aiStatus === "검수완료" && !drafts[candidate.id];
}

/** targets는 화면 명단 순서. skipped는 검수 대상·미저장 수정이 있어 건너뛰는 사람 수(only로 좁혀도 전체 기준) */
export function planBulkPdf(
  candidates: readonly BulkPdfCandidate[],
  drafts: Readonly<Record<string, unknown>>,
  only?: ReadonlySet<string>,
): { targets: BulkPdfPerson[]; skipped: number } {
  const targets: BulkPdfPerson[] = [];
  let skipped = 0;
  for (const candidate of candidates) {
    if (!isPdfEligible(candidate, drafts)) skipped += 1;
    else if (!only || only.has(candidate.id)) targets.push({ id: candidate.id, name: candidate.name });
  }
  return { targets, skipped };
}

const defaultDescribeError = (error: unknown) => error instanceof Error ? error.message : String(error);
function reasonOf(error: unknown, describe: (error: unknown) => string): string {
  const flat = describe(error).replace(/\s+/g, " ").trim() || "알 수 없는 오류";
  return flat.length > MAX_REASON_LENGTH ? `${flat.slice(0, MAX_REASON_LENGTH)}…` : flat;
}

type PersonResult =
  | { kind: "saved" | "existing" }
  | { kind: "aborted"; reason: BulkPdfAbort }
  | { kind: "failed"; reason: string };
type Rendered = { kind: "ready"; source: PdfSource; bytes: Uint8Array; pages: number };

const abortResult = (deps: BulkPdfDeps): PersonResult | null => {
  const reason = deps.shouldAbort();
  return reason ? { kind: "aborted", reason } : null;
};

// 한 명 처리는 한 명씩 만드는 버튼과 같다: 준비 → 저장본 재사용 → 생성 → 저장. 각 단계 사이에서 회차·실행 변경을 다시 본다
async function renderPerson(person: BulkPdfPerson, deps: BulkPdfDeps, setStage: (stage: string) => void): Promise<PersonResult | Rendered> {
  const describe = deps.describeError ?? defaultDescribeError;
  try {
    setStage("저장된 PDF 확인 중");
    const source = await deps.prepare(person);
    let aborted = abortResult(deps);
    if (aborted) return aborted;
    if (await deps.find(source)) return { kind: "existing" };
    aborted = abortResult(deps);
    if (aborted) return aborted;
    setStage("성적표 PDF 만드는 중");
    const { bytes, pages } = await deps.generate(source, setStage);
    return abortResult(deps) ?? { kind: "ready", source, bytes, pages };
  } catch (error) {
    // 회차·실행이 바뀐 뒤의 오류는 그 변경의 결과이므로 사람의 실패로 세지 않는다
    return abortResult(deps) ?? { kind: "failed", reason: reasonOf(error, describe) };
  }
}
async function savePerson(rendered: Rendered, deps: BulkPdfDeps): Promise<PersonResult> {
  try {
    await deps.save(rendered.source, rendered.bytes, rendered.pages);
    return { kind: "saved" };
  } catch (error) {
    return abortResult(deps) ?? { kind: "failed", reason: reasonOf(error, deps.describeError ?? defaultDescribeError) };
  }
}

export interface BulkPdfOptions {
  /** 저장(올리기·확인·권한 부여)을 다음 사람의 준비·그리기와 겹쳐 둘 수 있는 사람 수. 1이면 한 명씩 차례로 끝낸다 */
  saveConcurrency?: number;
}

/**
 * people을 화면 순서대로 한 명씩 준비·그린다(likelySaved가 있으면 이미 만든 것으로 보이는 사람은 맨 뒤로 미룬다). 자물쇠를 못 잡으면 아무것도 하지 않고 end "locked"를 돌려준다.
 * saveConcurrency가 2 이상이면 그린 PDF의 저장은 뒤에서 하고 다음 사람을 그리기 시작한다(동시에 저장 중인 사람은 그 수 이하).
 * 한 명이 실패해도 계속하고, 끝난 순서로 연속 BULK_PDF_FAILURE_STREAK_LIMIT명이 실패하면 새 사람을 시작하지 않는다.
 * 회차·실행이 바뀌면 그때 하던 사람은 저장·실패로 세지 않고 멈춘다. 멈출 때도 이미 저장 중인 사람은 끝까지 기다린다
 */
export async function runBulkPdf(people: readonly BulkPdfPerson[], deps: BulkPdfDeps, lock: PdfLock, options: BulkPdfOptions = {}): Promise<BulkPdfState> {
  const state: BulkPdfState = {
    running: true, end: null, total: people.length, done: 0, saved: 0, existing: 0, failed: [],
    current: null, stage: "", startedAt: deps.now(), endedAt: null,
  };
  if (!lock.tryAcquire()) return { ...state, running: false, end: "locked", endedAt: state.startedAt };
  const limit = Math.max(1, Math.floor(options.saveConcurrency ?? 1) || 1);
  const emit = () => {
    try { deps.onUpdate({ ...state, failed: [...state.failed] }); }
    catch { /* 화면 갱신 오류로 일괄 생성을 멈추지 않는다 */ }
  };
  const saving = new Set<Promise<void>>();
  let halt: BulkPdfEnd | null = null;
  let streak = 0;
  const settle = (person: BulkPdfPerson, result: PersonResult) => {
    if (result.kind === "aborted") { halt ??= result.reason; return; }
    state.done += 1;
    if (result.kind === "failed") {
      state.failed.push({ ...person, reason: result.reason });
      streak += 1;
    } else {
      state[result.kind] += 1;
      streak = 0;
    }
    emit();
    if (streak >= BULK_PDF_FAILURE_STREAK_LIMIT) halt ??= "failure-streak";
  };
  try {
    emit();
    let order = people;
    if (deps.likelySaved) {
      state.stage = "이미 만든 PDF 확인 중";
      emit();
      try {
        const saved = await deps.likelySaved();
        order = [...people.filter(person => !saved.has(person.id)), ...people.filter(person => saved.has(person.id))];
      } catch { /* 순서 힌트를 못 읽으면 화면 순서대로 한다(사람마다 find가 확인한다) */ }
      state.stage = "";
    }
    for (const person of order) {
      if (halt) break;
      const aborted = deps.shouldAbort();
      if (aborted) { halt = aborted; break; }
      if (deps.isStopRequested()) { halt = "stopped"; break; }
      state.current = person;
      state.stage = "";
      emit();
      const setStage = (stage: string) => { if (state.current === person) { state.stage = stage; emit(); } };
      const rendered = await renderPerson(person, deps, setStage);
      if (rendered.kind !== "ready") { settle(person, rendered); continue; }
      if (limit === 1) {
        setStage("SharePoint에 저장 중");
        settle(person, await savePerson(rendered, deps));
        continue;
      }
      if (saving.size >= limit) setStage("앞사람 저장을 기다리는 중");
      while (saving.size >= limit) await Promise.race(saving);
      // 기다리는 동안 앞사람 저장이 연속 실패·회차 변경으로 멈춤을 정했으면 이 사람은 올리지 않는다(남은 사람으로 둔다)
      if (halt) break;
      const task: Promise<void> = savePerson(rendered, deps)
        .then(result => settle(person, result))
        .finally(() => { saving.delete(task); });
      saving.add(task);
    }
    if (saving.size) {
      state.current = null;
      state.stage = "SharePoint에 저장 마무리 중";
      emit();
    }
    await Promise.allSettled([...saving]);
    state.end = halt ?? "done";
  } finally {
    await Promise.allSettled([...saving]);
    state.running = false;
    state.current = null;
    state.stage = "";
    state.endedAt = deps.now();
    lock.release();
    emit();
  }
  return { ...state, failed: [...state.failed] };
}

export const bulkPdfRemaining = (state: BulkPdfState) => Math.max(0, state.total - state.done);

/** 「N명 중 a명 저장 · b명 이미 있음 · c명 실패」 */
export function bulkPdfCounts(state: BulkPdfState): string {
  return `${state.total}명 중 ${state.saved}명 저장 · ${state.existing}명 이미 있음 · ${state.failed.length}명 실패`;
}

/** 한 줄 요약. 실패는 「(이름 · 이유, …)」로 붙이되 길어지지 않게 앞쪽 몇 명만 보이고(전체는 진행 패널 목록), 건너뛴 검수 대상 수와 처리하지 못한 남은 수를 덧붙인다 */
export function bulkPdfSummary(state: BulkPdfState, skipped = 0): string {
  const named = state.failed.slice(0, MAX_SUMMARY_FAILURES).map(item => `${item.name} · ${item.reason}`);
  if (state.failed.length > named.length) named.push(`외 ${state.failed.length - named.length}명`);
  const failures = named.length ? `(${named.join(", ")})` : "";
  const parts = [`${bulkPdfCounts(state)}${failures}`];
  const remaining = bulkPdfRemaining(state);
  if (state.end && state.end !== "done" && remaining) parts.push(`${remaining}명은 처리하지 못함`);
  if (skipped) parts.push(`검수 대상 ${skipped}명은 건너뜀`);
  return parts.join(" · ");
}

export function bulkPdfEndMessage(state: BulkPdfState): string {
  const remaining = bulkPdfRemaining(state);
  switch (state.end) {
    case "done": return state.failed.length ? "끝났습니다. 실패한 사람만 다시 시도할 수 있습니다." : "모두 끝났습니다.";
    case "stopped": return `중지했습니다. 남은 ${remaining}명은 만들지 않았습니다. 다시 누르면 이어서 만듭니다.`;
    case "round-changed": return `회차가 바뀌어 중지했습니다. 남은 ${remaining}명은 만들지 않았습니다.`;
    case "run-changed": return `처리 결과가 새로 바뀌어 중지했습니다. 남은 ${remaining}명은 만들지 않았습니다. 화면을 확인한 뒤 다시 시작하세요.`;
    case "failure-streak": return `연속 ${BULK_PDF_FAILURE_STREAK_LIMIT}명이 실패해 중지했습니다. 권한·네트워크 같은 공통 원인일 수 있습니다. 확인한 뒤 다시 누르면 이어서 만듭니다.`;
    case "locked": return "다른 PDF 작업이 끝난 뒤 다시 누르세요.";
    default: return "예기치 않은 오류로 중지했습니다. 다시 누르면 이어서 만듭니다.";
  }
}

/** 경과 시간 mm:ss (한 시간이 넘으면 분이 60 이상으로 늘어난다) */
export function formatElapsed(milliseconds: number): string {
  const seconds = Number.isFinite(milliseconds) && milliseconds > 0 ? Math.floor(milliseconds / 1000) : 0;
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(Math.floor(seconds / 60))}:${pad(seconds % 60)}`;
}
