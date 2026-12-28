// 연·차수 묶음 (데이터층): 분야마다 회차 행(batch)이 따로라 「2220-1-PM」 · 「2220-1-SW_BA」처럼 한 시행 회차가 여러 줄로 보이는 것을, 표시만 「2220년 1차」 한 줄로 묶는다.
// 저장 구조는 그대로다 — 회차 행 · 실행(Run) · 결과 · 진단 · 메일 · PDF는 계속 분야 batch 단위이고, 이 모듈은 읽은 값을 묶어 보여 줄 모양으로만 바꾼다.
// 그래서 합친 목록의 모든 행은 「자기 분야 batch」를 들고 있고(ownerBatchKey · ownerRunId), 저장·확정·PDF·메일은 resolveOwnerBatch로 그 batch를 되찾아 기존 batch 단위 함수를 그대로 부른다.
//
// 규칙
//   - 묶음 키는 회차 키에서 뽑은 「연도-차수」(예: 2220-1). 키와 Year · Round 열이 어긋나면 키가 이기고 경고를 남긴다.
//   - 묶음 순서는 입력(= 지금 드롭다운)에 처음 나온 순서 그대로. 묶음 안 분야 순서는 표준 기술분야 순서 → 오프라인 먼저 → 키.
//   - 「검수 완료」는 묶음의 모든 분야 batch가 Confirmed일 때만. 하나라도 아니면 그 이유(처리 중 · 실패 · 검수 대기 …)가 머리말에 나온다.
//   - 같은 사람이 두 분야에 있어도 행을 합치지 않는다(분야마다 점수 · 진단 · 메일이 따로다). 사람 id가 같으니 합친 목록의 행 키는 rowKey(분야 키:id)를 쓴다.
// SharePoint · SDK를 부르지 않는 순수 함수라 시험으로 고정한다. 읽기는 data/roundSnapshots.ts
import type { BatchRound, CandidateRecord } from "../data/store";
import type { ReviewReason } from "../data/reviewPolicy";
import { batchStatusLabel } from "../data/processingProgress.ts";
import { emailKey } from "./emailKey.ts";
import { STD_FIELD_ORDER } from "./fields.ts";
import { ONLINE_KEY_SLUG, splitBatchKey } from "./intakeKeys.ts";
import { fieldOfSuffix } from "./noticeScope.ts";

// ───────────── 회차 키 읽기 ─────────────

export interface BatchKeyInfo {
  key: string;
  /** 「연도-차수」. 형식이 아닌 키는 null */
  roundKey: string | null;
  /** 키의 분야 조각(PM · SW_BA · PM_ON). 분야가 없는 키는 null */
  slug: string | null;
  online: boolean;
  /** 표준 기술분야명. 분야 조각이 없거나 표에 없으면 null */
  field: string | null;
  /** 화면용 이름: 「PM」 · 「SW(BA)」 · 「PM 온라인」 · 「분야 구분 없음」. 표에 없는 조각은 조각 그대로 */
  label: string;
}

/** 분야 조각 → (표준 분야, 온라인 여부). 온라인 조각(_ON)은 표에 없는 값일 때만 떼어 낸다 */
function readSlug(slug: string): { field: string | null; base: string; online: boolean } {
  const direct = fieldOfSuffix(slug);
  if (direct) return { field: direct, base: slug, online: false };
  if (slug.length > ONLINE_KEY_SLUG.length && slug.endsWith(ONLINE_KEY_SLUG)) {
    const base = slug.slice(0, -ONLINE_KEY_SLUG.length);
    return { field: fieldOfSuffix(base), base, online: true };
  }
  return { field: null, base: slug, online: false };
}

export function describeBatchKey(key: string): BatchKeyInfo {
  const parts = splitBatchKey(key);
  if (!parts) return { key, roundKey: null, slug: null, online: false, field: null, label: key };
  const roundKey = `${parts.year}-${parts.round}`;
  if (parts.slug === null) return { key, roundKey, slug: null, online: false, field: null, label: "분야 구분 없음" };
  const { field, base, online } = readSlug(parts.slug);
  const name = field ?? base;
  return { key, roundKey, slug: parts.slug, online, field, label: online ? `${name} 온라인` : name };
}

/** 운영자에게 보이는 회차 이름: 「2026-1-PM」 → 「2026년 1차 PM」, 「2026-1」 → 「2026년 1차」. 형식이 아닌 키는 그대로 */
export function batchKeyLabel(key: string): string {
  const parts = splitBatchKey(key);
  if (!parts) return key;
  return `${parts.year}년 ${parts.round}차${parts.slug ? ` ${describeBatchKey(key).label}` : ""}`;
}

/** 「전체 회차」 발송 범위가 담는 사람: 분야 회차면 그 분야 이름, 분야가 없는 회차면 「이 회차」 */
export function whoseRound(key: string): string {
  const info = describeBatchKey(key);
  return info.slug ? info.label : "이 회차";
}

/** 회차의 묶음 키. 키가 형식이면 키가 이기고(연·차수 열과 다르면 mismatch), 형식이 아니면 그 batch 하나만의 묶음(키 그대로) */
export function roundKeyOfBatch(batch: Pick<BatchRound, "id" | "year" | "round">): { roundKey: string; year: number; round: number; mismatch: boolean; standalone: boolean } {
  const parts = splitBatchKey(batch.id);
  if (!parts) return { roundKey: batch.id, year: batch.year, round: batch.round, mismatch: false, standalone: true };
  return { roundKey: `${parts.year}-${parts.round}`, year: parts.year, round: parts.round, mismatch: parts.year !== batch.year || parts.round !== batch.round, standalone: false };
}

// ───────────── 상태 요약 ─────────────

/** processing 처리 중이 있음 · failed 실패가 있음 · unknown 모르는 상태 · review 검수 대기가 있음 · waiting 업로드 전/요청 취소가 남음 · confirmed 전부 검수 완료 */
export type RoundStatusKind = "processing" | "failed" | "unknown" | "review" | "waiting" | "confirmed";

export interface RoundStatusSummary {
  total: number;
  /** 회차 Status 원값별 개수 (표시 순서대로) */
  counts: Record<string, number>;
  kind: RoundStatusKind;
  /** 드롭다운 · 뱃지 문구. 하나뿐이면 batchStatusLabel 그대로 */
  label: string;
  /** 처리 중인 분야가 있다 (실행이 도는 중이라 새 처리 · 삭제 · 확정을 막아야 한다) */
  busy: boolean;
  hasFailure: boolean;
  hasUnknown: boolean;
  /** 모든 분야 batch가 Confirmed. 이때만 「검수 완료」 */
  allConfirmed: boolean;
}

const STATUS_ORDER = ["Processing", "Failed", "Review", "Confirmed", "Empty", "Cancelled"];

export function summarizeRoundStatus(statuses: readonly string[]): RoundStatusSummary {
  const tally = new Map<string, number>();
  for (const status of statuses) tally.set(status, (tally.get(status) ?? 0) + 1);
  const rank = (status: string) => { const i = STATUS_ORDER.indexOf(status); return i < 0 ? STATUS_ORDER.length : i; };
  const ordered = [...tally.entries()].sort((a, b) => rank(a[0]) - rank(b[0]) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const counts = Object.fromEntries(ordered);
  const total = statuses.length;
  const has = (status: string) => (tally.get(status) ?? 0) > 0;
  const hasUnknown = ordered.some(([status]) => !STATUS_ORDER.includes(status));
  const confirmed = tally.get("Confirmed") ?? 0;

  const kind: RoundStatusKind = has("Processing") ? "processing" : has("Failed") ? "failed" : hasUnknown ? "unknown"
    : has("Review") ? "review" : total > 0 && confirmed === total ? "confirmed" : "waiting";
  const headline: Record<RoundStatusKind, string> = {
    processing: "일부 처리 중", failed: "실패 포함", unknown: "상태 확인 필요",
    review: confirmed > 0 ? "일부 검수 완료" : "일부 검수 대기",
    waiting: confirmed > 0 ? "일부 검수 완료" : "일부 업로드 전",
    confirmed: batchStatusLabel("Confirmed"),
  };

  let label: string;
  if (total === 0) label = batchStatusLabel("Empty");
  else if (ordered.length === 1) label = total === 1 ? batchStatusLabel(ordered[0][0]) : `${batchStatusLabel(ordered[0][0])} ${total}/${total}`;
  else label = `${headline[kind]} (${ordered.map(([status, n]) => `${batchStatusLabel(status)} ${n}`).join(" · ")})`;

  return { total, counts, kind, label, busy: has("Processing"), hasFailure: has("Failed"), hasUnknown, allConfirmed: total > 0 && confirmed === total };
}

// ───────────── 묶음 ─────────────

/** 묶음의 분야 회차 하나. 화면이 분야별로 상태 · 공개 실행 · 대기 실행을 바로 꺼내 쓰도록 batch의 값을 펴 두었다 (원본은 batch) */
export interface RoundGroupMember extends BatchKeyInfo {
  batch: BatchRound;
  /** 회차 Status 원값 (Empty · Processing · Review · Confirmed · Failed · Cancelled) */
  status: string;
  /** 공개(활성) 실행 ID. 저장 · 확정 · PDF가 쓰는 실행. 없으면 null */
  activeRunId: string | null;
  /** 대기 중인 실행 ID(처리 중 · 새 업로드 · 취소 요청). 없으면 null */
  pendingRunId: string | null;
}

export type RoundGroupWarningCode =
  /** 회차 키의 연도 · 차수와 Year · Round 열이 다르다 (키를 따랐다) */
  | "KEY_COLUMN_MISMATCH"
  /** 같은 연도 · 차수에 분야 없는 키와 분야 키가 함께 있다 (옛 데이터. createBatch는 이제 새로 섞지 않는다) */
  | "MIXED_KINDS"
  /** 회차 키가 「연도-차수[-분야]」 모양이 아니다 (그 batch 하나만 따로 둔다) */
  | "UNPARSEABLE_KEY"
  /** 같은 키가 목록에 두 번 있다 (처음 것만 남겼다) */
  | "DUPLICATE_KEY";

export interface RoundGroupWarning { code: RoundGroupWarningCode; batchKey?: string; message: string }

export interface RoundGroup {
  roundKey: string;
  year: number;
  round: number;
  /** 「2220년 1차」 */
  label: string;
  members: RoundGroupMember[];
  status: RoundStatusSummary;
  warnings: RoundGroupWarning[];
}

const memberRank = (member: BatchKeyInfo) => (member.slug === null ? -1 : member.field === null ? STD_FIELD_ORDER.length : STD_FIELD_ORDER.indexOf(member.field));
function compareMembers(a: BatchKeyInfo, b: BatchKeyInfo): number {
  return memberRank(a) - memberRank(b) || Number(a.online) - Number(b.online) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}

export function groupBatchesByRound(batches: readonly BatchRound[]): RoundGroup[] {
  const groups = new Map<string, RoundGroup>();
  const seen = new Set<string>();
  const pendingWarnings: { roundKey: string; warning: RoundGroupWarning }[] = [];
  for (const batch of batches) {
    const where = roundKeyOfBatch(batch);
    if (seen.has(batch.id)) {
      pendingWarnings.push({ roundKey: where.roundKey, warning: { code: "DUPLICATE_KEY", batchKey: batch.id, message: `회차 키 ${batch.id}가 목록에 두 번 있어 처음 것만 씁니다.` } });
      continue;
    }
    seen.add(batch.id);
    let group = groups.get(where.roundKey);
    if (!group) {
      group = { roundKey: where.roundKey, year: where.year, round: where.round, label: `${where.year}년 ${where.round}차`, members: [], status: summarizeRoundStatus([]), warnings: [] };
      groups.set(where.roundKey, group);
    }
    group.members.push({ ...describeBatchKey(batch.id), batch, status: batch.status, activeRunId: batch.activeRunId ?? null, pendingRunId: batch.pendingRunId ?? null });
    if (where.standalone) group.warnings.push({ code: "UNPARSEABLE_KEY", batchKey: batch.id, message: `회차 키 ${batch.id}가 「연도-차수-분야」 모양이 아니라 따로 둡니다.` });
    if (where.mismatch) group.warnings.push({ code: "KEY_COLUMN_MISMATCH", batchKey: batch.id, message: `회차 키 ${batch.id}의 연도 · 차수가 회차 행의 ${batch.year}년 ${batch.round}차와 달라 키를 따랐습니다.` });
  }
  for (const { roundKey, warning } of pendingWarnings) groups.get(roundKey)?.warnings.push(warning);
  for (const group of groups.values()) {
    group.members.sort(compareMembers);
    group.status = summarizeRoundStatus(group.members.map(m => m.batch.status));
    if (group.members.some(m => m.slug === null) && group.members.some(m => m.slug !== null)) {
      group.warnings.push({ code: "MIXED_KINDS", message: `${group.label}에 분야 없는 회차와 분야별 회차가 함께 있습니다. 한 묶음으로 보이지만 저장은 각 회차 단위입니다.` });
    }
  }
  return [...groups.values()];
}

export const findRoundGroup = (groups: readonly RoundGroup[], roundKey: string): RoundGroup | undefined => groups.find(g => g.roundKey === roundKey);

/** 드롭다운 한 줄: 「2220년 1차 · 검수 대기 2/2」. 지금 App의 「{연}년 {차}차 · {상태}」와 같은 모양 */
export const roundOptionLabel = (group: RoundGroup): string => `${group.label} · ${group.status.label}`;

// ───────────── 합친 사람 목록 ─────────────

/** 합친 행이 자기 분야 batch로 돌아가는 데 필요한 값. 저장 구조에는 없고 읽을 때만 붙는다 */
export interface RoundPersonOwner {
  /** 합친 목록 안의 유일한 키 「분야 키:사람 id」. 사람 id는 두 분야에 같은 값이 나올 수 있어 drafts · 선택 · 진단 버전의 키로는 이것을 쓴다 */
  rowKey: string;
  ownerBatchKey: string;
  /** 표준 기술분야명. 분야 없는 batch이거나 표에 없으면 null */
  ownerField: string | null;
  /** 「PM」 · 「SW(BA)」 · 「PM 온라인」 · 「분야 구분 없음」 */
  ownerLabel: string;
  /** 그 batch의 공개(활성) 실행 ID. 저장 · 확정 · PDF는 이 실행에 쓴다. 공개 실행이 없으면 null */
  ownerRunId: string | null;
  ownerBatchStatus: string;
  /** 그 batch를 지금 검수 · 저장할 수 있다 (App의 canReview 중 batch 상태에서 정해지는 부분) */
  ownerWritable: boolean;
  /** ownerWritable이 false인 이유. 검수할 수 있으면 null */
  ownerBlockReason: ReviewBlockReason | null;
}
export interface RoundPersonExtras { diagnosticVersion?: string; reviewReasons?: ReviewReason[] }
/** CandidateRecord에 owner 값을 더한 행. id는 그대로라서 CandidateRecord를 받는 기존 계산 · 표시 함수에 바로 넘어간다 */
export type RoundPerson = CandidateRecord & RoundPersonOwner & RoundPersonExtras;

/** loadSnapshot 결과 중 합치는 데 쓰는 부분 (Snapshot이 그대로 들어간다) */
export interface RoundSnapshotInput {
  batch: BatchRound;
  run: { runId: string; status: string } | null;
  candidates: readonly CandidateRecord[];
  diagnosticVersions?: Record<string, string>;
  reviewReasons?: Record<string, ReviewReason[]>;
}

const PENDING_RUN_STATUSES = ["Uploaded", "Queued", "Running", "CancelRequested"];

/** 검수 · 저장이 막히는 이유. NOT_LOADED는 그 분야를 읽지 못했을 때(roundSnapshots.ts) */
export type ReviewBlockReason = "NOT_LOADED" | "NO_ACTIVE_RUN" | "RUN_PENDING" | "RUN_NOT_READY";
export const REVIEW_BLOCK_MESSAGE: Readonly<Record<ReviewBlockReason, string>> = {
  NOT_LOADED: "이 분야 회차를 읽지 못해 검수할 수 없습니다.",
  NO_ACTIVE_RUN: "공개된 결과가 아직 없어 검수할 수 없습니다.",
  RUN_PENDING: "처리가 진행 중이라 끝난 뒤 검수할 수 있습니다.",
  RUN_NOT_READY: "공개된 결과가 검수 가능한 상태가 아닙니다.",
};

/** App.tsx의 `pending` · `reviewableActive` · `canReview` 중 batch 상태에서 정해지는 부분과 같은 규칙으로, 막히는 이유를 돌려준다(검수할 수 있으면 null).
 *  화면의 busy · loading · 읽기 오류는 호출 쪽이 따로 본다 */
export function reviewBlockOf(snapshot: Pick<RoundSnapshotInput, "batch" | "run">): ReviewBlockReason | null {
  const { batch, run } = snapshot;
  const currentRunId = batch.activeRunId;
  if (!currentRunId) return "NO_ACTIVE_RUN";
  if (run && PENDING_RUN_STATUSES.includes(run.status)) return "RUN_PENDING";
  const ready = run?.runId === currentRunId ? ["AwaitingReview", "Completed"].includes(run?.status ?? "") : ["Failed", "Cancelled"].includes(run?.status ?? "");
  return ready ? null : "RUN_NOT_READY";
}
export const isSnapshotReviewable = (snapshot: Pick<RoundSnapshotInput, "batch" | "run">): boolean => reviewBlockOf(snapshot) === null;

/** 한 사람이 두 분야 이상에 있다. 행은 합치지 않았지만(점수 · 진단 · 메일이 분야마다 따로) 같은 사람이 안내를 두 번 받을 수 있어 알린다 */
export interface RoundDuplicate {
  id: string;
  email: string;
  name: string;
  entries: { batchKey: string; field: string | null; rowKey: string }[];
}

export interface RoundPeople {
  people: RoundPerson[];
  /** rowKey로 사람 행을 찾는다 (선택 · drafts 키가 rowKey일 때) */
  byRowKey: ReadonlyMap<string, RoundPerson>;
  /** rowKey → 진단 버전 (Snapshot.diagnosticVersions의 사람 id 키를 rowKey로 바꾼 것). 없는 사람은 키가 없다 */
  diagnosticVersions: Record<string, string>;
  /** rowKey → 검수 사유 (Snapshot.reviewReasons를 rowKey로 바꾼 것). 없는 사람은 키가 없다 */
  reviewReasons: Record<string, ReviewReason[]>;
  duplicates: RoundDuplicate[];
}

/** 진단 문구(요약 · 강점 · 보완점 · 스킬별 코멘트)를 행에서 꺼낸다. 합친 행은 자기 분야의 진단을 그대로 들고 있다 */
export function diagnosisOf(row: CandidateRecord): { summary: string; strengths: string[]; weaknesses: string[]; skills: { title: string; comment: string }[] } {
  return { summary: row.aiSummaryComment, strengths: row.strengthBullets, weaknesses: row.weaknessBullets, skills: row.skills.map(s => ({ title: s.title, comment: s.aiComment })) };
}

/** 같은 묶음의 분야 batch 읽기 결과를 한 목록으로 합친다. 순서는 넘긴 batch 순서 → batch 안 원래 순서이고 정렬은 화면이 한다. 입력은 바꾸지 않는다.
 *  다른 묶음이 섞이거나 같은 batch가 두 번 들어오거나 한 batch 안에 같은 사람 id가 두 번이면 던진다 — 조용히 합치면 저장이 엉뚱한 사람 · 회차로 갈 수 있다 */
export function mergeRoundPeople(snapshots: readonly RoundSnapshotInput[]): RoundPeople {
  const people: RoundPerson[] = [];
  const byRowKey = new Map<string, RoundPerson>();
  const diagnosticVersions: Record<string, string> = {};
  const reviewReasons: Record<string, ReviewReason[]> = {};
  const rowKeys = new Set<string>();
  const batchKeys = new Set<string>();
  let roundKey: string | null = null;
  for (const snapshot of snapshots) {
    const key = snapshot.batch.id;
    if (batchKeys.has(key)) throw new Error(`같은 회차 ${key}가 두 번 들어와 합칠 수 없습니다.`);
    batchKeys.add(key);
    const where = roundKeyOfBatch(snapshot.batch).roundKey;
    if (roundKey !== null && roundKey !== where) throw new Error(`다른 시행 회차(${roundKey} · ${where})를 한 목록으로 합칠 수 없습니다.`);
    roundKey = where;

    const info = describeBatchKey(key);
    const block = reviewBlockOf(snapshot);
    for (const candidate of snapshot.candidates) {
      const rowKey = `${key}:${candidate.id}`;
      if (rowKeys.has(rowKey)) throw new Error(`회차 ${key} 안에 같은 사람(${candidate.id})이 두 번 있어 합칠 수 없습니다.`);
      rowKeys.add(rowKey);
      const owner: RoundPersonOwner = {
        rowKey, ownerBatchKey: key, ownerField: info.field, ownerLabel: info.label,
        ownerRunId: snapshot.batch.activeRunId ?? null, ownerBatchStatus: snapshot.batch.status, ownerWritable: block === null, ownerBlockReason: block,
      };
      const extras: RoundPersonExtras = {};
      const version = snapshot.diagnosticVersions?.[candidate.id];
      if (version !== undefined) { extras.diagnosticVersion = version; diagnosticVersions[rowKey] = version; }
      const reasons = snapshot.reviewReasons?.[candidate.id];
      if (reasons !== undefined) { extras.reviewReasons = reasons; reviewReasons[rowKey] = reasons; }
      const person: RoundPerson = { ...candidate, ...owner, ...extras };
      people.push(person);
      byRowKey.set(rowKey, person);
    }
  }

  const byPerson = new Map<string, RoundDuplicate>();
  for (const person of people) {
    const personKey = emailKey(person.email) || `id:${person.id}`;
    const entry = { batchKey: person.ownerBatchKey, field: person.ownerField, rowKey: person.rowKey };
    const found = byPerson.get(personKey);
    if (found) found.entries.push(entry);
    else byPerson.set(personKey, { id: person.id, email: person.email, name: person.name, entries: [entry] });
  }
  return { people, byRowKey, diagnosticVersions, reviewReasons, duplicates: [...byPerson.values()].filter(d => d.entries.length > 1) };
}

/** rowKey 하나로 사람 · 진단 버전 · 검수 사유 · 진단 문구를 한꺼번에 찾는다. 없는 rowKey는 null */
export function lookupByRowKey(merged: Pick<RoundPeople, "byRowKey" | "diagnosticVersions" | "reviewReasons">, rowKey: string) {
  const person = merged.byRowKey.get(rowKey);
  if (!person) return null;
  return { person, diagnosticVersion: merged.diagnosticVersions[rowKey], reviewReasons: merged.reviewReasons[rowKey] ?? [], diagnosis: diagnosisOf(person) };
}

// ───────────── 자기 분야 batch로 돌아가기 ─────────────

export interface OwnerBatch { batchKey: string; runId: string | null; field: string | null; label: string }

const OWNER_KEYS = ["rowKey", "ownerBatchKey", "ownerField", "ownerLabel", "ownerRunId", "ownerBatchStatus", "ownerWritable", "ownerBlockReason", "diagnosticVersion", "reviewReasons"] as const;

export const isRoundPerson = (row: CandidateRecord): row is RoundPerson => typeof (row as Partial<RoundPersonOwner>).ownerBatchKey === "string";

/** 합친 행이 속한 분야 batch. 합친 목록의 행이 아니면(owner 값이 없으면) 던진다 — 어느 batch에 쓸지 모르는 채로 저장하지 않는다 */
export function resolveOwnerBatch(row: CandidateRecord): OwnerBatch {
  if (!isRoundPerson(row)) throw new Error(`${row.name}(${row.id})은 어느 분야 회차에서 읽은 행인지 알 수 없어 저장할 수 없습니다.`);
  return { batchKey: row.ownerBatchKey, runId: row.ownerRunId, field: row.ownerField, label: row.ownerLabel };
}

/** owner 값을 뗀 원래 CandidateRecord. saveReview · 결과지 · 메일처럼 batch 단위로 만든 기존 함수에 넘기는 값이다 (id는 그대로) */
export function stripOwner(row: RoundPerson): CandidateRecord {
  const copy: Record<string, unknown> = { ...row };
  for (const key of OWNER_KEYS) delete copy[key];
  return copy as unknown as CandidateRecord;
}

/** 합친 행 하나에 대해 기존 batch 단위 함수를 부른다: `viaOwner(row, (o, c) => saveReview(o.batchKey, o.runId, c, confirmed))`.
 *  공개 실행이 없는 분야 batch는 저장 대상이 없으므로 던진다 */
export function viaOwner<T>(row: CandidateRecord, call: (owner: OwnerBatch & { runId: string }, candidate: CandidateRecord) => T): T {
  const owner = resolveOwnerBatch(row);
  if (!owner.runId) throw new Error(`${owner.label}(${owner.batchKey})은 공개된 실행이 없어 저장할 수 없습니다.`);
  return call({ ...owner, runId: owner.runId }, stripOwner(row as RoundPerson));
}

/** 합친 행들을 분야 batch별로 나눈다(첫 등장 순서). 확정(finalizeReview) · 일괄 PDF · 메일 대상 선정처럼 batch당 한 번씩 부르는 곳에서 쓴다 */
export function groupByOwner<T extends CandidateRecord>(rows: readonly T[]): (OwnerBatch & { rows: T[] })[] {
  const out = new Map<string, OwnerBatch & { rows: T[] }>();
  for (const row of rows) {
    const owner = resolveOwnerBatch(row);
    const found = out.get(owner.batchKey);
    if (found) found.rows.push(row);
    else out.set(owner.batchKey, { ...owner, rows: [row] });
  }
  return [...out.values()];
}
