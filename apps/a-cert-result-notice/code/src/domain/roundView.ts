// 연 · 차수 묶음 화면의 순수 판단 모음 (데이터층 roundGroups.ts 위에 얹는다. React · SharePoint를 부르지 않아 시험으로 고정한다).
//   - 합친 목록의 행은 rowKey(분야 키:사람 id)로 구분한다. 미리보기 예시 인물은 owner 값이 없어 사람 id를 그대로 쓴다.
//   - 사람을 누르면 그 사람의 분야 회차가 「지금 분야」가 된다. 저장하지 않은 편집이 있으면 다른 분야로 넘어가기 전에 확인을 받는다.
//   - 저장 · 확정 · PDF는 항상 지금 분야 하나의 회차로 간다. 다른 분야의 행이 섞여 들어오면 던져 막는다.
import type { BatchRound, CandidateRecord } from "../data/store";
import { batchStatusLabel } from "../data/processingProgress.ts";
import {
  isRoundPerson, mergeRoundPeople, reviewBlockOf, roundKeyOfBatch, stripOwner,
  type RoundDuplicate, type RoundGroup, type RoundPeople, type RoundPerson, type RoundSnapshotInput,
} from "./roundGroups.ts";

export const rowKeyOf = (c: CandidateRecord): string => (c as Partial<RoundPerson>).rowKey ?? c.id;
/** 합친 행이 속한 분야 회차 키. owner 값이 없는 행(미리보기)은 null */
export const ownerKeyOf = (c: CandidateRecord): string | null => (isRoundPerson(c) ? c.ownerBatchKey : null);
/** owner 값을 뗀 원래 응시자. 결과지 · 메일 · PDF 원문처럼 응시자 전체를 글자로 만드는 곳에는 항상 이것을 넘긴다 */
export const plainOf = (c: CandidateRecord): CandidateRecord => (isRoundPerson(c) ? stripOwner(c) : c);
/** 행의 진단 버전. 합친 행은 자기 분야 값을 들고 있고, 합치지 않은 행(한 분야 · 미리보기)은 지금 회차의 값에서 id로 찾는다 */
export const diagnosticVersionOf = (c: CandidateRecord, fallback?: Readonly<Record<string, string>>): string | undefined => (isRoundPerson(c) ? c.diagnosticVersion : fallback?.[c.id]);
/** 행의 검수 사유. 규칙은 diagnosticVersionOf와 같다 */
export const reviewReasonsOf = (c: CandidateRecord, fallback?: Readonly<Record<string, RoundPerson["reviewReasons"]>>): RoundPerson["reviewReasons"] => (isRoundPerson(c) ? c.reviewReasons : fallback?.[c.id]);
/** 회차 키 하나가 속한 묶음 키(「2220-1-PM」 → 「2220-1」). 형식이 아닌 키는 키 그대로 */
export const roundKeyOfId = (id: string): string => roundKeyOfBatch({ id, year: 1, round: 1 }).roundKey;

/** 묶음을 처음 고를 때 보여 줄 분야: 공개 결과가 있는 첫 분야, 없으면 첫 분야 */
export function defaultMemberKey(group: RoundGroup): string {
  return (group.members.find(m => !!m.activeRunId) ?? group.members[0]).key;
}

/** 아무 회차도 고르지 않은 상태(앱을 막 연 뒤 · 회차를 지운 뒤). 샘플 회차는 고를 수 없으므로 이 상태에서 시작한다 */
export const NO_ROUND = "";

/** 회차를 고르지 않은 채 회차 목록을 다 읽었으면 첫 실제 회차를 연다. 고를 회차가 없거나 이미 골랐으면 null(빈 화면 안내를 보인다) */
export function autoRoundPick(batchId: string, catalogLoaded: boolean, groups: readonly RoundGroup[]): string | null {
  if (batchId !== NO_ROUND || !catalogLoaded || !groups.length) return null;
  return defaultMemberKey(groups[0]);
}

export type FocusPlan = "stay" | "switch" | "confirm" | "busy";
/** 응시자를 눌렀을 때 지금 분야가 바뀌는지.
 *  stay 같은 분야(또는 owner 없는 미리보기) · switch 바로 넘어감 · confirm 저장하지 않은 편집이 있어 확인이 필요 · busy 저장 · PDF 같은 작업 중이라 다른 분야로는 못 넘어감 */
export function planFocusSwitch(input: { activeKey: string; targetKey: string | null; draftCount: number; busy: boolean }): FocusPlan {
  if (!input.targetKey || input.targetKey === input.activeKey) return "stay";
  if (input.busy) return "busy";
  return input.draftCount > 0 ? "confirm" : "switch";
}

/** 회차를 바꾸거나(드롭다운 · 진행 보기 · 처리 시작 · 삭제 뒤) 화면을 닫으면 편집이 사라진다. 저장하지 않은 편집이 있으면 먼저 묻는다 (검토 C#6) */
export function planBatchSwitch(draftCount: number): "confirm" | "switch" {
  return draftCount > 0 ? "confirm" : "switch";
}

/** 브라우저를 닫거나 새로고침하기 전에 경고할지: 저장하지 않은 편집, 저장 · PDF 같은 작업 중 (검토 C#7) */
export function shouldWarnOnLeave(input: { draftCount: number; busy: boolean; pdfWorking: boolean }): boolean {
  return input.draftCount > 0 || input.busy || input.pdfWorking;
}

export interface ReviewGateInput {
  preview: boolean;
  /** 회차 목록 · 회차 읽기 · 분야 합치기 오류 */
  catalogError: string; readError: string; mergeError: string | null;
  hasRun: boolean;
  /** 처리가 아직 진행 중(Uploaded · Queued · Running · CancelRequested) */
  pending: boolean;
  /** 공개 실행이 검수할 수 있는 상태 */
  reviewable: boolean;
  busy: boolean;
  /** 첫 조회 중 */
  loading: boolean;
  /** 고른 사람이 지금 분야 사람인가(사람 단위 단추만). 목록 단추는 생략 */
  owned?: boolean;
}
export type ReviewBlock = { kind: "preview" | "error" | "no-run" | "pending" | "not-reviewable" | "busy" | "loading" | "other-field"; text: string };
/** 검수 · 저장 단추가 꺼진 이유 중 처음 걸린 하나 (검토 C#3·#4). 누를 수 있으면 null */
export function reviewBlockReason(i: ReviewGateInput): ReviewBlock | null {
  if (i.preview) return { kind: "preview", text: "미리보기(샘플)는 저장하지 않습니다." };
  if (i.catalogError || i.readError) return { kind: "error", text: "서버에서 회차를 읽지 못해 저장할 수 없습니다. 위의 오류 안내를 확인하세요." };
  if (i.mergeError) return { kind: "error", text: "분야 결과를 하나로 합치지 못해 저장할 수 없습니다. 위의 오류 안내를 확인하세요." };
  if (!i.hasRun) return { kind: "no-run", text: "이 회차에는 아직 공개된 처리 결과가 없어 검수할 수 없습니다." };
  if (i.pending) return { kind: "pending", text: "처리가 진행 중입니다. 처리가 끝나면 검수할 수 있습니다." };
  if (!i.reviewable) return { kind: "not-reviewable", text: "공개된 처리 결과가 검수할 수 있는 상태가 아닙니다(처리 실패 · 취소 등)." };
  if (i.busy) return { kind: "busy", text: "저장 · PDF 같은 작업이 진행 중입니다. 끝나면 다시 누를 수 있습니다." };
  if (i.loading) return { kind: "loading", text: "서버에서 최신 상태를 읽는 중입니다. 잠시 후 누를 수 있습니다." };
  if (i.owned === false) return { kind: "other-field", text: "다른 분야 응시자입니다. 목록에서 이 응시자를 눌러 분야를 바꾸세요." };
  return null;
}

export interface SafeMerge { merged: RoundPeople | null; error: string | null }
/** mergeRoundPeople은 같은 사람이 한 회차에 두 번이거나 묶음이 섞이면 던진다. 화면이 멈추지 않게 오류 문구로 바꾸고, 그때는 목록 없이 쓰기를 막는다 */
export function safeMergeRound(snapshots: readonly RoundSnapshotInput[]): SafeMerge {
  try { return { merged: mergeRoundPeople(snapshots), error: null }; }
  catch (e) { return { merged: null, error: e instanceof Error ? e.message : String(e) }; }
}

/** 저장 · 확정 · PDF 대상이 모두 지금 분야 회차의 행인지. 하나라도 다르면 던진다(다른 분야의 공개 실행에 잘못 쓰지 않도록) */
export function assertOwnedBy(rows: readonly CandidateRecord[], key: string): void {
  const other = rows.find(row => ownerKeyOf(row) !== null && ownerKeyOf(row) !== key);
  if (other) throw new Error(`${other.name}(${other.id})은 ${ownerKeyOf(other)} 회차의 응시자라 ${key}에 저장할 수 없습니다. 분야를 바꾼 뒤 저장하세요.`);
}

/** 지금 분야의 응시자만 */
export const inField = <T extends CandidateRecord>(rows: readonly T[], key: string): T[] => rows.filter(row => ownerKeyOf(row) === null || ownerKeyOf(row) === key);

/** 목록에서 보일 선택 (검토 C#1·#15). 고른 사람이 목록에 있으면 그 사람.
 *  없으면(확정해 「검수 대상」 탭에서 빠진 경우 등) 지금 분야 사람 중 직전 자리(lastAt) 이후의 첫 사람, 없으면 그 앞의 마지막 사람, 그래도 없으면 선택 없음.
 *  다른 분야 사람으로 넘어가지 않는다: 다른 분야가 선택되면 지금 분야가 그쪽으로 바뀌어 저장 · 확정 대상이 몰래 바뀐다 */
export function pickSelected<T extends CandidateRecord>(shown: readonly T[], selectedKey: string, activeKey: string, lastAt = 0): { row: T | null; at: number } {
  const exact = shown.findIndex(c => rowKeyOf(c) === selectedKey);
  if (exact >= 0) return { row: shown[exact], at: exact };
  const mine = (c: T) => ownerKeyOf(c) === null || ownerKeyOf(c) === activeKey;
  for (let i = Math.max(0, lastAt); i < shown.length; i++) if (mine(shown[i])) return { row: shown[i], at: i };
  for (let i = Math.min(lastAt, shown.length) - 1; i >= 0; i--) if (mine(shown[i])) return { row: shown[i], at: i };
  return { row: null, at: -1 };
}

/** 분야가 둘 이상일 때만 단추 문구 앞에 분야 이름을 붙인다(42명 전체에 적용되는 것으로 오해하지 않게). 분야가 하나면 빈 문구 */
export const fieldPrefix = (label: string | null | undefined, memberCount: number): string => (memberCount > 1 && label ? `${label} 분야 · ` : "");

export interface SummaryLine {
  key: string;
  label: string;
  text: string;
  tone: "busy" | "error" | "ok" | "plain";
  active: boolean;
  /** 읽은 사람 수. 아직 못 읽었으면 null */
  people: number | null;
  loaded: boolean;
}
interface SummarySnapshot { batch: BatchRound; run: RoundSnapshotInput["run"]; candidates: readonly CandidateRecord[] }

/** 목록 위 분야별 한 줄 요약. 처리 중 · 못 읽은 분야도 빠지지 않는다 */
export function summaryLines(input: { group: RoundGroup; snaps: Readonly<Record<string, SummarySnapshot | undefined>>; failures: Readonly<Record<string, string | undefined>>; activeKey: string }): SummaryLine[] {
  return input.group.members.map(member => {
    const snap = input.snaps[member.key];
    const failure = input.failures[member.key];
    const active = member.key === input.activeKey;
    const base = { key: member.key, label: member.label, active };
    if (!snap) {
      const catalog = batchStatusLabel(member.status);
      return failure
        ? { ...base, text: `${member.label} · ${catalog} · 읽지 못함`, tone: "error" as const, people: null, loaded: false }
        : { ...base, text: `${member.label} · ${catalog} · 읽는 중…`, tone: member.status === "Processing" ? "busy" as const : "plain" as const, people: null, loaded: false };
    }
    const status = snap.batch.status;
    const people = snap.candidates.length;
    const pending = reviewBlockOf(snap) === "RUN_PENDING" || status === "Processing";
    const head = pending ? `${member.label} · 처리 중${people ? ` · 이전 결과 ${people}명` : ""}`
      : status === "Review" || status === "Confirmed" ? `${member.label} · ${people}명 · ${batchStatusLabel(status)}`
        : `${member.label} · ${batchStatusLabel(status)}`;
    const tone = failure ? "error" : pending ? "busy" : status === "Failed" ? "error" : status === "Confirmed" ? "ok" : "plain";
    return { ...base, text: failure ? `${head} · 최신 상태를 읽지 못함(이전 값)` : head, tone, people, loaded: true };
  });
}

/** 같은 사람이 두 분야에 있을 때의 안내. 행은 합치지 않아 분야마다 따로 검수 · 메일이 나간다 */
export function duplicateNotice(duplicates: readonly RoundDuplicate[]): string | null {
  if (!duplicates.length) return null;
  const names = duplicates.slice(0, 3).map(d => `${d.name}(${d.entries.map(e => e.field ?? "분야 없음").join("·")})`).join(", ");
  return `같은 사람이 두 분야 이상에 있습니다: ${names}${duplicates.length > 3 ? ` 외 ${duplicates.length - 3}명` : ""}. 분야마다 점수·검수·결과지가 따로이고 결과 메일도 분야마다 한 통씩 받습니다. 메일은 분야별 안내 건으로 따로 보내세요(이 사람이 든 두 분야를 한 묶음 안내에 넣을 수 없습니다).`;
}
