// 회차 삭제 (결정 J33): 판단만 한다. SharePoint · SDK를 부르지 않는 순수 함수라 시험으로 고정한다. 목록·폴더 읽기와 지우기는 data/roundDelete.ts
//
// 지우는 것: 이 회차 키로 묶인 처리용 목록 행 · 결과안내/대상자 행 · 라이브러리 폴더(원천 · 실행별 원본/결과 · 결과지 PDF)
//   결과지 PDF: 새 구조는 이 분야 회차 폴더 결과지/<연도-차수>/<분야 폴더> 하나(resultBatchFolder), 옛 구조는 대상자별 결과지/<이메일>/<키>를 하나씩
// 지우지 않는 것: 다른 회차의 모든 것 · 해설지 링크(분야 × 차수 기준) · 규칙 폴더(_rules) · 결과지 폴더 자체 · 차수 폴더 결과지/<연도-차수>(같은 차수의 다른 분야) · 옛 구조의 대상자 폴더 자체와 그 폴더의 읽기 권한
//
// 안전장치
//   1. 진행 상태(처리 중 · 승인 대기 · 발송 중 · 예약됨 · 앱 쓰기 중 · 실행 요청 걸림)는 막지 않고 경고만 한다 (J43. 처음에는 막았다)
//   2. 실제 발송이 있었거나 테스트 발송인지 구분되지 않으면 막는다 (아래 summarizeSent)
//   3. 키가 겹치는 다른 회차가 있으면 막는다 (옛 키 「2027-1」과 분야 키 「2027-1-SW_WEB」은 안내 코드 접두사가 겹친다)
//   4. 회차 키를 직접 입력해야 한다
//   5. 폴더는 아래 허용 모양과 정확히 같은 경로만 지운다 (assertDeletableFolder)
import { isBatchKey } from "./intakeKeys.ts";
import { APP_LOCK_STALE_MINUTES, APP_LOCK_STATE, BUSY_NOTICE_STATES, SCHEDULED_NOTICE_STATE } from "./noticePlan.ts";
import { baseNoticeCode, isRoundNoticeCode } from "./noticeScope.ts";
import { isBounceMessage } from "./operationsStatus.ts";
import { PDF_OWNER_ROOT } from "../data/pdfSharing.ts";
import { resultBatchFolder } from "./resultSheetFolder.ts";
import { batchKeyLabel, roundKeyOfBatch } from "./roundGroups.ts";
import type { BatchRound } from "../data/store.ts";

/** 처리 요청(Run)의 상태 중 아직 진행 중인 것. Completed · Failed · Cancelled · AwaitingReview는 끝난 상태 */
export const RUN_BUSY_STATUSES: readonly string[] = ["Uploaded", "Queued", "Running", "CancelRequested"];
/** 회차 행의 상태 중 처리 중인 것 */
export const BATCH_BUSY_STATUSES: readonly string[] = ["Processing"];

/** 지우는 목록. RunId만 갖는 목록(Responses · SkillResults)은 이 회차의 Run 행에서 RunId를 모아 찾는다 */
export const RUN_ID_ONLY_LISTS: readonly string[] = ["CONTOSO_Responses", "CONTOSO_SkillResults"];
export const BATCH_KEY_LISTS: readonly string[] = ["CONTOSO_Results", "CONTOSO_Diagnostics", "CONTOSO_ValidationLogs", "CONTOSO_QuestionBank", "CONTOSO_Candidates"];

/** 지우는 순서 (data/roundDelete.ts가 이 순서대로 지운다). 어느 단계에서 멈춰도 다시 시도하면 남은 것부터 이어서 지운다
 *   - 가장 실패하기 쉽고 되돌리기 어려운 라이브러리 폴더를 먼저 지운다 (권한이 없으면 목록을 건드리기 전에 멈춘다)
 *   - 폴더 위치를 알려 주는 행(Candidates · ValidationLogs)은 폴더를 지운 뒤에 지운다
 *   - 회차 행(CONTOSO_Batches)은 맨 마지막: 남은 조각이 있는 동안 회차가 목록에 보여 다시 삭제를 시도할 수 있다 */
export const DELETE_STEPS = [
  "owner-folders", "round-folders", "notice-recipients", "notice-rows", "run-children", "batch-children", "runs", "batch",
] as const;
export type DeleteStep = typeof DELETE_STEPS[number];
export const STEP_LABEL: Record<DeleteStep, string> = {
  "owner-folders": "결과지 PDF 폴더(이 분야 회차 폴더 · 옛 구조 대상자별 폴더)",
  "round-folders": "회차 폴더(원천 · 원본 · 처리 결과)",
  "notice-recipients": "발송용 대상자 행",
  "notice-rows": "발송용 결과안내 행",
  "run-children": "문항 응답 · 영역별 결과 행",
  "batch-children": "응시자 · 결과 · 검증 행",
  runs: "처리 요청(실행) 행",
  batch: "회차 행",
};

// ───── 키가 겹치는 다른 회차 ─────

/** 이 키(key)와 안내 코드 · 폴더가 겹칠 수 있는 다른 회차 키. 한쪽이 다른 쪽의 「키-」 접두사다 (예: 2027-1 과 2027-1-SW_WEB).
 *  「2027-1」과 「2027-10」처럼 글자만 앞부분이 같은 키는 겹치지 않는다 (차수는 1·2 한 자리, 분야 접미사는 「-」 뒤) */
export function overlappingKeys(key: string, allKeys: readonly string[]): string[] {
  return allKeys.filter((other) => other !== key && (other.startsWith(`${key}-`) || key.startsWith(`${other}-`)));
}

/** 이 회차의 안내 코드만 골라낸다. 겹치는 회차가 없다는 전제(overlappingKeys가 비어 있음)에서 정확히 이 키의 전체 코드 + 분야 접미사 코드 */
export function ownedNoticeCodes(key: string, codes: readonly string[]): string[] {
  const base = baseNoticeCode({ year: 0, round: 0, id: key });
  return [...new Set(codes.filter((code) => isRoundNoticeCode(code, base)))];
}

// ───── 발송 이력: 테스트인가 실제인가 ─────
// 대상자 행에는 「테스트 발송」 표시 열이 없다. 테스트 모드(「관리」 탭 설정, 없으면 빌드 상수 NOTICE_TEST_MODE)는 행에 남지 않는다.
// 다만 테스트 모드에서는 앱이 수신 주소(RecipientEmail)를 테스트 사서함(TEST_MAILBOXES)으로 바꿔 쓴다. 그래서
//   보낸 것으로 볼 수 있는 행의 주소가 모두 테스트 사서함 목록에 있으면 테스트 발송, 하나라도 아니거나(실제 주소) 비었거나 읽지 못했으면 실제 발송일 수 있다고 본다.
// 구분이 안 되면 안전한 쪽(막기)이다. 이 판단은 주소를 보고 추정하는 것이다

/** 메일이 나갔거나 나갔을 수 있는 상태. 대기 · 제외 · 반송이 아닌 오류(보내기 전에 실패)는 나가지 않았다 */
export function maySentRow(r: { status: string; errorMessage?: string }): boolean {
  const status = r.status.trim();
  if (status === "" || status === "대기" || status === "제외") return false;
  if (status === "오류") return isBounceMessage(r.errorMessage);
  return true; // 발송완료 · 발송중 · 확인필요 · 처음 보는 낱말은 모두 나간 것으로 본다
}

export interface SentRowInput { status: string; email: string; errorMessage?: string }
export interface SentSummary {
  /** 읽은 대상자 행 수 */
  rows: number;
  /** 보낸 것으로 볼 수 있는 행 */
  sent: number;
  /** 그중 수신 주소가 테스트 사서함인 행 */
  test: number;
  /** 그중 테스트 사서함이 아니거나 주소가 빈 행 (실제 발송일 수 있음) */
  other: number;
  /** 대상자 행을 끝까지 읽지 못했다 */
  truncated: boolean;
}

export function summarizeSent(rows: readonly SentRowInput[], testMailboxes: readonly string[], truncated: boolean): SentSummary {
  const tests = new Set(testMailboxes.map((m) => m.trim().toLowerCase()).filter(Boolean));
  let sent = 0, test = 0;
  for (const r of rows) {
    if (!maySentRow(r)) continue;
    sent++;
    if (tests.has(r.email.trim().toLowerCase())) test++;
  }
  return { rows: rows.length, sent, test, other: sent - test, truncated };
}

// ───── 막는 이유 ─────

export interface DeleteFacts {
  key: string;
  /** 회차 행(CONTOSO_Batches)을 찾았는가 */
  batchFound: boolean;
  batchStatus: string;
  pendingRunId: string;
  /** 지금 목록에 있는 모든 회차 키 (이 키 포함) */
  allKeys: readonly string[];
  runs: readonly { runId: string; status: string }[];
  /** 이 회차의 안내 건 (ownedNoticeCodes로 걸러낸 것) */
  notices: readonly { code: string; status: string; runRequest: string; appLockId: string; modifiedMs: number }[];
  /** 결과안내 목록을 끝까지 읽지 못했다 */
  noticesTruncated: boolean;
  sent: SentSummary;
  nowMs: number;
}

/** 예전에는 막았지만 지금은 허용하는 진행 상태(J43). 삭제 전 확인 화면에 경고로만 보인다. 막는 이유와 달리 비어 있지 않아도 지울 수 있다 */
export function statusWarnings(f: DeleteFacts): string[] {
  const warnings: string[] = [];
  const busyRuns = f.runs.filter((r) => RUN_BUSY_STATUSES.includes(r.status));
  if (BATCH_BUSY_STATUSES.includes(f.batchStatus)) warnings.push("회차가 처리 중 상태이지만 삭제를 허용합니다.");
  if (f.pendingRunId) warnings.push("처리 요청이 대기 중으로 남아 있지만 삭제를 허용합니다.");
  if (busyRuns.length) warnings.push(`처리 요청 ${busyRuns.length}건이 진행 중 상태이지만 삭제를 허용합니다.`);
  for (const n of f.notices) {
    const where = `안내 건 ${n.code}`;
    if (n.status === "승인요청") warnings.push(`승인 대기 상태이지만 삭제를 허용합니다(${where}).`);
    else if (n.status === SCHEDULED_NOTICE_STATE) warnings.push(`발송이 예약된 상태이지만 삭제를 허용합니다(${where}).`);
    else if (n.status === "발송중") warnings.push(`발송 중 상태이지만 삭제를 허용합니다(${where}).`);
    else if (BUSY_NOTICE_STATES.includes(n.status)) warnings.push(`안내 상태가 「${n.status}」이지만 삭제를 허용합니다(${where}).`);
    if (n.status === APP_LOCK_STATE && !((f.nowMs - n.modifiedMs) / 60000 >= APP_LOCK_STALE_MINUTES)) {
      warnings.push(`다른 곳에서 발송용 목록에 쓰는 중이지만 삭제를 허용합니다(${where}).`);
    }
    if (n.runRequest) warnings.push(`발송 흐름 실행 요청이 걸려 있지만 삭제를 허용합니다(${where}).`);
  }
  return warnings;
}

/** 삭제를 막는 이유 전부(화면에 그대로 보인다). 비어 있으면 지울 수 있다. 처리 · 안내의 진행 상태는 막지 않는다(statusWarnings) */
export function blockReasons(f: DeleteFacts): string[] {
  const reasons: string[] = [];
  if (!isBatchKey(f.key)) return ["회차 키 형식이 올바르지 않습니다."];
  if (!f.batchFound) return ["이 회차 행을 찾지 못했습니다. 이미 지워졌거나 새로고침이 필요합니다."];

  const overlap = overlappingKeys(f.key, f.allKeys);
  if (overlap.length) {
    reasons.push(`키가 겹치는 다른 회차(${overlap.join(", ")})가 있어 지우지 않습니다. 옛 키와 분야 키는 안내 코드가 같은 글자로 시작해 한쪽을 지우면 다른 쪽 자료를 건드릴 수 있습니다.`);
  }

  // 처리 · 안내의 진행 상태는 막지 않는다(J43). 알리기만 한다: statusWarnings
  if (f.noticesTruncated) reasons.push("발송용 결과안내 목록을 끝까지 읽지 못해 발송 이력을 모두 확인할 수 없습니다.");

  if (f.sent.truncated) {
    reasons.push("발송용 대상자 목록을 끝까지 읽지 못해 실제 발송이 있었는지 확인할 수 없습니다. 안전을 위해 막았습니다.");
  } else if (f.sent.other > 0) {
    reasons.push(`실제 발송이 있었을 수 있어 막았습니다. 발송 기록 ${f.sent.sent}건 중 ${f.sent.other}건은 테스트 사서함이 아닌 주소(또는 빈 주소)입니다. 실제 발송이 있었던 회차는 지우지 않습니다.`);
  }
  return reasons;
}

/** 직접 입력한 키가 회차 키와 정확히 같은가 (앞뒤 공백만 무시. 대소문자 · 부분 일치는 허용하지 않는다) */
export const typedKeyMatches = (typed: string, key: string): boolean => key !== "" && typed.trim() === key;

// ───── 폴더 경로 ─────

/** 이 회차에서 지울 수 있는 폴더 모양. 이 모양과 정확히 같은 경로만 지운다.
 *   {root}/원천/{key} · {root}/{key}
 *   {root}/결과지/{연도-차수}/{분야 폴더} (새 구조, resultBatchFolder(key). 분야 회차 하나 ↔ 폴더 하나)
 *   {root}/결과지/{이메일}/{key} (옛 구조, 이 변경 전 저장분)
 *  결과지 폴더({root}/결과지) · 차수 폴더({root}/결과지/{연도-차수}, 같은 차수의 다른 분야가 들어 있다. 비어도 지우지 않는다) ·
 *  대상자 폴더({root}/결과지/{이메일}) · 규칙 폴더({root}/_rules)는 어떤 경우에도 지우지 않는다.
 *  이메일 폴더 이름에는 항상 @가 있고 회차 키 · 연도-차수에는 없어서(isBatchKey) 새 구조 폴더와 대상자 폴더는 겹치지 않는다 */
export function roundFolders(root: string, key: string): string[] {
  return [`${root}/원천/${key}`, `${root}/${key}`];
}

/** 새 구조의 이 분야 회차 결과지 폴더 {root}/결과지/{연도-차수}/{분야 폴더}. 그 아래 사람 폴더는 모두 이 분야 회차 것이라 폴더째 지운다 */
export function resultRoundFolder(root: string, key: string): string {
  const rel = resultBatchFolder(key);
  if (rel.split("/").length !== 2 || rel.split("/").some((s) => !s || s === "." || s === "..")) throw new Error(`결과지 폴더 모양이 아닙니다: ${rel}`);
  return `${root}/${PDF_OWNER_ROOT}/${rel}`;
}

/** 옛 구조(결과지/<이메일>/<키>/…)의 대상자별 이 회차 폴더. ownerFolderName은 pdfSharing.ownerFolder(이메일) */
export function ownerRoundFolder(root: string, ownerFolderName: string, key: string): string {
  return `${root}/${ownerFolderName}/${key}`;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** 옛 구조의 대상자(이메일) 폴더 이름 한 단계. @가 있어야 한다 (연도-차수 · 회차 키와 구분) */
const OWNER_SEGMENT = "[^/@]+@[^/]+";

/** 지우려는 폴더 경로가 이 회차 폴더 모양이 맞는지 확인한다. 아니면 던진다 (다른 회차 · 결과지 · 차수 폴더 · 대상자 폴더 · 규칙 폴더를 지우는 일을 막는다) */
export function assertDeletableFolder(path: string, root: string, key: string): void {
  if (!isBatchKey(key)) throw new Error("회차 키 형식 오류");
  const r = escapeRe(root), k = escapeRe(key), owner = escapeRe(PDF_OWNER_ROOT);
  const allowed = [
    new RegExp(`^${r}/원천/${k}$`), new RegExp(`^${r}/${k}$`),
    new RegExp(`^${escapeRe(resultRoundFolder(root, key))}$`), new RegExp(`^${r}/${owner}/${OWNER_SEGMENT}/${k}$`),
  ];
  if (path.includes("..") || !allowed.some((re) => re.test(path))) throw new Error(`이 회차의 폴더가 아니라서 지우지 않습니다: ${path}`);
}

/** REVIEWED_PDF_SAVED 이력의 저장 경로에서 지울 이 회차 결과지 폴더를 뽑는다.
 *  새 경로(결과지/<연도-차수>/<분야 폴더>/…)면 이 분야 회차 결과지 폴더, 옛 경로(결과지/<이메일>/<키>/…)면 대상자별 이 회차 폴더. 이 회차 것이 아니면 null */
export function ownerRoundFolderOfPath(path: string, root: string, key: string): string | null {
  const r = escapeRe(root), k = escapeRe(key), owner = escapeRe(PDF_OWNER_ROOT);
  const m = new RegExp(`^(${escapeRe(resultRoundFolder(root, key))})/`).exec(path) ?? new RegExp(`^(${r}/${owner}/${OWNER_SEGMENT}/${k})/`).exec(path);
  return m ? m[1] : null;
}

/** 지운 결과의 결과지 PDF 폴더 이름표 (DeleteOutcome.deleted의 열쇠. 새 구조 분야 폴더와 옛 구조 대상자별 폴더를 합쳐 센다) */
export const DELETED_RESULT_FOLDERS = "결과지 PDF 폴더";
/** 지운 결과를 한 줄로: 전체 항목 수 · 결과지 PDF 폴더 수 */
export function deletedSummary(deleted: Record<string, number>): string {
  const total = Object.values(deleted).reduce((a, b) => a + b, 0);
  return deleted[DELETED_RESULT_FOLDERS] ? `${total}개 항목 · ${DELETED_RESULT_FOLDERS} ${deleted[DELETED_RESULT_FOLDERS]}개` : `${total}개 항목`;
}
// ───── 확인 화면 · 결과 ─────

export interface CountLine { label: string; count: number | null; note?: string }

/** 삭제를 마친 뒤 · 멈춘 뒤의 결과 */
export type DeleteOutcome =
  | { ok: true; deleted: Record<string, number> }
  | { ok: false; failedStep: DeleteStep; message: string; deleted: Record<string, number>; remainingSteps: DeleteStep[] };

/** 중간에 멈춘 결과를 담당자에게 알리는 문구. 다시 시도해도 안전하다 */
export function failureMessage(o: Extract<DeleteOutcome, { ok: false }>): string {
  const left = o.remainingSteps.map((s) => STEP_LABEL[s]).join(" → ");
  return `「${STEP_LABEL[o.failedStep]}」 단계에서 멈췄습니다: ${o.message} · 남은 단계: ${left}. 회차 행은 마지막에 지우므로 아직 목록에 남아 있습니다. 원인을 고친 뒤 같은 화면에서 다시 시도하면 남은 것부터 이어서 지웁니다(이미 지운 것은 다시 지우지 않습니다).`;
}

// ───── 여러 회차 한 번에 지우기 (J87) ─────
// 회차 하나를 지우는 절차(data/roundDelete.ts deleteRound)는 그대로 두고, 고른 회차마다 순서대로 부른다.
// 조사도 회차마다 하나씩 한다. 막는 이유가 있는 회차는 자동으로 빠지고, 지우다 하나라도 실패하면 거기서 멈춘다.

export interface RoundDeleteGroup { roundKey: string; label: string; keys: string[] }

/** 삭제 체크 목록: 실제 회차만(형식이 아닌 키 = 읽기 전용 샘플 · 시연 회차는 뺀다) 연도-차수로 묶는다. 묶음은 들어온 순서, 묶음 안은 키 순서 */
export function roundDeleteGroups(batches: readonly Pick<BatchRound, "id" | "year" | "round">[]): RoundDeleteGroup[] {
  const groups = new Map<string, string[]>();
  for (const b of batches) {
    if (!isBatchKey(b.id)) continue;
    const { roundKey } = roundKeyOfBatch(b);
    const keys = groups.get(roundKey) ?? [];
    if (!keys.includes(b.id)) keys.push(b.id);
    groups.set(roundKey, keys);
  }
  return [...groups].map(([roundKey, keys]) => ({ roundKey, label: batchKeyLabel(roundKey), keys: [...keys].sort() }));
}

/** 두 개 이상 지울 때 입력할 문구 (N = 실제로 지울 회차 수) */
export const batchConfirmPhrase = (n: number): string => `${n}개 회차 삭제`;
/** 확인 칸에 그대로 입력할 값: 한 개면 회차 키, 두 개 이상이면 「N개 회차 삭제」 */
export const confirmPrompt = (keys: readonly string[]): string => (keys.length === 1 ? keys[0] : batchConfirmPhrase(keys.length));
export function batchConfirmMatches(typed: string, keys: readonly string[]): boolean {
  if (!keys.length) return false;
  if (keys.length === 1) return typedKeyMatches(typed, keys[0]);
  return typed.trim() === batchConfirmPhrase(keys.length);
}

/** 회차 하나의 조사 결과. 조사가 실패하면 error (그 회차는 막힌 것으로 본다) */
export type RoundCheck<S> = { key: string; survey: S; error?: undefined } | { key: string; survey?: undefined; error: string };
interface SurveyShape { blocks: string[]; counts: CountLine[] }

/** 고른 회차를 하나씩 순서대로 조사한다. onStep(n, N, key, 진행 문구) */
export async function surveyRounds<S>(keys: readonly string[], survey: (key: string, onProgress: (message: string) => void) => Promise<S>,
  onStep: (done: number, total: number, key: string, message: string) => void = () => {}): Promise<RoundCheck<S>[]> {
  const out: RoundCheck<S>[] = [];
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    onStep(i + 1, keys.length, key, "");
    try { out.push({ key, survey: await survey(key, (message) => onStep(i + 1, keys.length, key, message)) }); }
    catch (e) { out.push({ key, error: e instanceof Error ? e.message : String(e) }); }
  }
  return out;
}

/** 이 회차를 막는 이유 (조사 실패도 막는 이유) */
export const checkBlocks = (check: RoundCheck<SurveyShape>): string[] => (check.error !== undefined ? [`확인하지 못했습니다: ${check.error}`] : check.survey.blocks);
/** 실제로 지울 회차: 조사를 마쳤고 막는 이유가 없는 회차만 (막힌 회차는 자동으로 빠진다) */
export const deletableKeys = (checks: readonly RoundCheck<SurveyShape>[]): string[] => checks.filter((c) => !checkBlocks(c).length).map((c) => c.key);
/** 지울 항목 합계 (건수를 모르는 줄은 0으로) */
export const countTotal = (counts: readonly CountLine[]): number => counts.reduce((a, c) => a + (c.count ?? 0), 0);

export interface BatchDeleteResult {
  deleted: { key: string; deleted: Record<string, number> }[];
  failed: { key: string; message: string } | null;
  /** 실패한 회차 뒤에 남아 아직 손대지 않은 회차 */
  remaining: string[];
}

/** 고른 회차를 하나씩 순서대로 지운다. 하나라도 실패하면 거기서 멈춘다.
 *  확인 입력(batchConfirmMatches)은 화면에서 이미 받았으므로, 회차 하나 삭제 함수의 키 확인 칸에는 그 회차 키를 넘긴다 */
export async function deleteRounds(keys: readonly string[], remove: (key: string, typedKey: string, onProgress: (message: string) => void) => Promise<DeleteOutcome>,
  hooks: { onStep?: (done: number, total: number, key: string, message: string) => void; onDeleted?: (key: string, deleted: Record<string, number>) => void } = {}): Promise<BatchDeleteResult> {
  const result: BatchDeleteResult = { deleted: [], failed: null, remaining: [] };
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const step = (message: string) => hooks.onStep?.(i + 1, keys.length, key, message);
    step("");
    let failure: string | null = null;
    try {
      const outcome = await remove(key, key, step);
      if (outcome.ok) { result.deleted.push({ key, deleted: outcome.deleted }); hooks.onDeleted?.(key, outcome.deleted); }
      else failure = failureMessage(outcome);
    } catch (e) { failure = e instanceof Error ? e.message : String(e); }
    if (failure !== null) { result.failed = { key, message: failure }; result.remaining = keys.slice(i + 1); break; }
  }
  return result;
}
