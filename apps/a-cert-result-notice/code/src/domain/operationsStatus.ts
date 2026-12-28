// 운영 현황 계산 (화면·SharePoint 없이 숫자만). 검수 진행 · 링크 준비 · 발송 현황 · 검토 체크리스트
// 입력은 이 파일이 정한 최소 타입만 받는다. 안내 목록 코드(noticeLists·noticePlan)를 부르지 않아 목록 쓰기가 바뀌어도 이 계산은 그대로다
// 발송 상태 낱말은 대상자 목록 SendStatus 열 · 결과안내 NoticeStatus 열의 선택지와 같아야 한다.
//   tests/operationsStatus.test.ts가 backend/notice_lists_schema.json과 맞춰 본다
// 반송: 반송 처리 흐름(FL-M05)이 대상자 행을 SendStatus 「오류」 + ErrorMessage 「반송: …」으로 바꾼다 (새 열·선택지 없음).
//   그 규칙으로 세어 그 밖의 발송 오류와 나눈다 (isBounceRow). 반송 행을 다시 보내기 위한 준비는 domain/resendPlan.ts
// 만들지 않은 것
//   - 비율(%): 반올림·내림은 사용자 결정 대기(docs/결정기록.md F 절)라 건수와 N/M만 낸다
import { kstText } from "./scheduledSend.ts";
import { ROUND_CONFIRM_TODO, tallyText } from "./reviewTally.ts";

/** 화면의 검수 상태. App.tsx의 statusOf와 같은 네 가지 */
export const REVIEW_STATES = ["자동통과", "검수완료", "검수대상", "미저장"] as const;
export type ReviewState = (typeof REVIEW_STATES)[number];
export const isReviewState = (value: string): value is ReviewState => (REVIEW_STATES as readonly string[]).includes(value);

/** 대상자 목록 SendStatus 선택지. 뜻은 docs/발송흐름_설계서.md 3장 발송 상태표
 *  확인필요는 나갔는지 불확실(재시도 안 함), 오류는 안 나간 것이 확실, 제외는 담당자가 뺌, 발송중은 흐름이 끝난 뒤에도 남아 있으면 수동 확인 */
export const SEND_STATES = ["대기", "발송중", "발송완료", "오류", "확인필요", "제외"] as const;
export type SendState = (typeof SEND_STATES)[number];
/** 반송: 오류 행 중 ErrorMessage가 「반송:」으로 시작하는 것 (SendState가 아니라 오류를 나눈 것이라 이 위 목록에는 없다).
 *  기타: 위 여섯 가지가 아닌 값(비었거나 새로 생긴 값). 목록없음: 대상자 목록에 그 사람 행이 아직 없음 */
export type SendBucket = SendState | "반송" | "기타" | "목록없음";
export type SendCounts = Record<SendBucket, number>;

/** 결과안내 NoticeStatus 선택지와 그 상태가 운영자에게 뜻하는 것. ok는 검토 체크리스트에서 문제 없음으로 본다 */
export const NOTICE_PHASES: Record<string, { text: string; ok: boolean }> = {
  작성중: { text: "작성 중입니다. 데이터 검증 전입니다", ok: false },
  검증완료: { text: "검증을 마쳤습니다. 테스트 발송·승인 전입니다", ok: true },
  승인요청: { text: "승인을 요청했습니다. 승인자의 응답을 기다립니다", ok: true },
  예약됨: { text: "예약 시각이 되면 발송이 시작됩니다", ok: true },
  발송중: { text: "발송 중입니다", ok: true },
  발송종료: { text: "발송이 끝났습니다", ok: true },
  중단: { text: "중단됐습니다. 원인을 확인한 뒤 다시 보냅니다", ok: false },
  앱쓰기중: { text: "앱이 목록에 쓰는 중입니다. 오래 이 상태면 쓰다 멈춘 것입니다", ok: false },
};

/** UTC로 저장된 시각을 한국 시간 문구로. 읽을 수 없는 값은 원문을 그대로 돌려 보인다 */
export function kstOrRaw(utc: string): string {
  try { return kstText(utc); } catch { return utc; }
}

/** 결과안내 ScheduledAt을 화면 문구로. 비어 있으면 승인 직후 바로 발송하는 건이다 */
export function scheduleText(scheduledAt: string | undefined): string {
  if (!scheduledAt) return "예약 시각 없음 (승인 직후 바로 발송)";
  const shown = kstOrRaw(scheduledAt);
  return shown === scheduledAt ? `예약 시각 ${scheduledAt} (읽을 수 없는 값)` : `예약 시각 ${shown}`;
}

/** 한 사람에 대해 운영 현황이 아는 것. id는 서로 달라야 한다 */
export interface OpsPerson {
  /** 식별 키. 대상자 목록 EmployeeId 열과 같다 */
  id: string;
  /** 표준 기술분야명. 해설지 링크를 넣는 단위와 같다 */
  field: string;
  dept: string;
  reviewState: ReviewState;
  /** Monito 정오답 링크가 메일 버튼으로 쓸 수 있는 값인가 (비었거나 받지 않는 주소면 false) */
  hasMonitoLink: boolean;
}

/** 대상자 목록 한 행에서 운영 현황이 읽는 열 */
export interface OpsRecipient {
  /** EmployeeId */
  key: string;
  /** SendStatus 그대로. 목록에 없던 낱말도 지우지 않는다 */
  status: string;
  sentAt?: string;
  errorMessage?: string;
  /** NoticeCode. 한 회차의 안내 건이 여러 개일 때(분야별 발송) 어느 안내 건의 행인지. 모르면 undefined */
  noticeCode?: string;
  /** CheckResult 원문 (검증 흐름 FL-M01이 쓴다. 「OK」 또는 오류 내용, 아직 검증 전이면 빈 문자열). 읽지 않았으면 undefined */
  check?: string;
  /** 대상자 행의 링크 칸 세 개가 채워져 있는가 (값은 읽어도 화면에 내지 않는다). 읽지 않았으면 undefined */
  hasPdfLink?: boolean;
  hasMonitoLink?: boolean;
  hasExplanationLink?: boolean;
}

/** 결과안내 한 행에서 읽는 열 */
export interface OpsNotice {
  /** NoticeCode. 한 회차의 안내 건이 여러 개일 때 구분한다. 모르면 undefined */
  code?: string;
  status: string;
  scheduledAt?: string;
}

const MISSING_NAME = "(미기재)";
const groupName = (value: string) => value.trim() || MISSING_NAME;

/** order에 있는 이름을 그 순서대로 먼저, 나머지는 가나다순 */
export function orderNames(names: Iterable<string>, order: readonly string[] = []): string[] {
  const rank = (name: string) => { const i = order.indexOf(name); return i < 0 ? order.length : i; };
  return [...new Set(names)].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b, "ko"));
}

// ───── 검수 진행 ─────

export interface ReviewProgress {
  total: number;
  counts: Record<ReviewState, number>;
  /** 사람이 아직 확인해야 하는 인원 (검수대상 + 미저장). App.tsx의 reviewTargets와 같다 */
  remaining: number;
  /** 확정된 인원 (자동통과 + 검수완료) */
  done: number;
  /** 서버(Agent)의 검수 대상 상한 */
  limit: number;
  /** 상한을 넘겨 처리가 보류된 회차인가. 서버가 처리 시점에 센 값이라, 검수를 마친 사람이 빠지고 미저장이 더해지는 화면의 remaining과 다를 수 있다 */
  held: boolean;
}

export function reviewProgress(people: readonly OpsPerson[], limit: number, held: boolean): ReviewProgress {
  const counts: Record<ReviewState, number> = { 자동통과: 0, 검수완료: 0, 검수대상: 0, 미저장: 0 };
  for (const p of people) counts[p.reviewState]++;
  return { total: people.length, counts, remaining: counts.검수대상 + counts.미저장, done: counts.자동통과 + counts.검수완료, limit, held };
}
/** 처리 현황 · 검수와 같은 글자: 「자동 통과 N명 · 검수 확정 N명 · 남은 검수 N명」 */
export const reviewCountsText = (review: ReviewProgress): string =>
  tallyText({ total: review.total, auto: review.counts.자동통과, confirmed: review.counts.검수완료, left: review.remaining, unsaved: review.counts.미저장 });

// ───── 링크·PDF ─────

export interface LinkInputs {
  /** 결과지 PDF를 저장한 사람의 식별 키. 아직 읽지 않았으면 null */
  pdfKeys: ReadonlySet<string> | null;
  /** 해설지 링크를 넣은 표준 기술분야명. 읽지 못했으면(목록이 없는 경우 포함) null */
  explanationFields: ReadonlySet<string> | null;
}

export interface LinkCount { have: number; missing: number }
export interface LinkReadiness {
  total: number;
  monito: LinkCount;
  /** null: 저장된 PDF를 아직 읽지 않았다 */
  pdf: LinkCount | null;
  /** have·missing은 사람 수. missingFields는 링크가 없는 기술분야(사람이 있는 분야만) */
  explanation: (LinkCount & { fieldsTotal: number; missingFields: string[] }) | null;
}

export function linkReadiness(people: readonly OpsPerson[], inputs: LinkInputs, order: readonly string[] = []): LinkReadiness {
  const monitoHave = people.filter((p) => p.hasMonitoLink).length;
  const { pdfKeys, explanationFields } = inputs;
  let pdf: LinkCount | null = null;
  if (pdfKeys) { const have = people.filter((p) => pdfKeys.has(p.id)).length; pdf = { have, missing: people.length - have }; }
  let explanation: LinkReadiness["explanation"] = null;
  if (explanationFields) {
    const have = people.filter((p) => explanationFields.has(p.field)).length;
    const fields = new Set(people.map((p) => p.field));
    explanation = { have, missing: people.length - have, fieldsTotal: fields.size,
      missingFields: orderNames([...fields].filter((f) => !explanationFields.has(f)), order) };
  }
  return { total: people.length, monito: { have: monitoHave, missing: people.length - monitoHave }, pdf, explanation };
}

// ───── 발송 ─────

export function emptySendCounts(): SendCounts {
  return { 대기: 0, 발송중: 0, 발송완료: 0, 오류: 0, 반송: 0, 확인필요: 0, 제외: 0, 기타: 0, 목록없음: 0 };
}

/** 반송 처리 흐름이 오류 행의 ErrorMessage 맨 앞에 적는 표지 (지시서 약속 A). 앞 공백·콜론 앞 공백·전각 콜론은 눈감는다 */
export const BOUNCE_PREFIX = "반송:";
export const isBounceMessage = (message: string | undefined): boolean => /^\s*반송\s*[:：]/.test(message ?? "");
/** 반송으로 확인된 행: SendStatus 「오류」이면서 사유가 반송 표지로 시작 */
export const isBounceRow = (r: Pick<OpsRecipient, "status" | "errorMessage">): boolean => r.status === "오류" && isBounceMessage(r.errorMessage);

const isSendState = (value: string): value is SendState => (SEND_STATES as readonly string[]).includes(value);
const bucketOf = (r: OpsRecipient | undefined): SendBucket => (!r ? "목록없음" : isBounceRow(r) ? "반송" : isSendState(r.status) ? r.status : "기타");

/** 같은 안내 건(noticeCode)에서 키마다 한 행만 본다. 대상자 목록의 RecipientKey(안내코드|키)는 고유라 겹치면 이상한 데이터이며, 먼저 나온 행을 쓰고 겹친 수를 알린다.
 *  한 사람이 안내 건 여러 곳(전체 안내와 분야 안내)에 행이 있으면 「제외」가 아닌 첫 행을 그 사람의 행으로 본다. 모두 제외면 첫 행.
 *  codesByKey: 「제외」가 아닌 행이 있는 안내 건의 코드 (코드를 아는 행만). 두 곳 이상이면 같은 결과를 두 번 받을 수 있다 */
function indexRecipients(recipients: readonly OpsRecipient[]) {
  const seen = new Map<string | undefined, Set<string>>();
  const byKey = new Map<string, OpsRecipient>();
  const codesByKey = new Map<string, Set<string>>();
  let duplicates = 0;
  for (const r of recipients) {
    const keys = seen.get(r.noticeCode) ?? new Set<string>();
    seen.set(r.noticeCode, keys);
    if (keys.has(r.key)) { duplicates++; continue; }
    keys.add(r.key);
    const current = byKey.get(r.key);
    if (!current || (current.status === "제외" && r.status !== "제외")) byKey.set(r.key, r);
    if (r.noticeCode !== undefined && r.status !== "제외") codesByKey.set(r.key, (codesByKey.get(r.key) ?? new Set<string>()).add(r.noticeCode));
  }
  return { byKey, codesByKey, duplicates };
}

export interface SendProblem {
  id: string;
  status: "반송" | "오류" | "확인필요";
  errorMessage: string;
  /** 이 사람의 행이 속한 안내 건. 재발송 준비를 안내 건 단위로 하려고 담는다 (읽은 행에 코드가 없으면 undefined) */
  noticeCode?: string;
}
/** 확인할 사람을 보이는 순서: 반송 → 그 밖의 오류 → 확인필요 (같은 상태끼리는 명단 순서) */
const PROBLEM_ORDER: Record<SendProblem["status"], number> = { 반송: 0, 오류: 1, 확인필요: 2 };
/** 한 안내 건의 사람 기준 건수. 그 사람의 행으로 본 행이 이 안내 건의 것인 사람만 센다 (목록없음은 0) */
export interface SendByCode { code: string | undefined; counts: SendCounts }
/** 같은 회차의 안내 건 두 곳 이상에 「제외」가 아닌 행이 있는 사람 */
export interface CrossNotice { id: string; codes: string[] }
/** 대상자 행의 검증 결과(CheckResult)와 링크 칸. 「제외」가 아닌 대표 행만 센다. 검증 · 링크 칸 열을 읽은 행이 하나도 없으면 SendSummary.detail이 null이다 */
export interface RowDetail {
  /** 세어 본 사람 수 (대상자 행이 있고 대표 행이 「제외」가 아닌 사람) */
  rows: number;
  /** CheckResult가 OK인 사람 */
  checkOk: number;
  /** CheckResult가 비어 있는 사람 (검증 전, 또는 값이 바뀌어 다시 검증해야 하는 사람) */
  checkPending: number;
  /** CheckResult에 오류 내용이 적힌 사람 (먼저 나온 사유 몇 개는 reasons에) */
  checkProblem: number;
  reasons: string[];
  /** 링크 칸이 빈 사람 수 */
  missingPdf: number;
  missingMonito: number;
  missingExplanation: number;
}
const CHECK_REASONS = 3;

function rowDetail(people: readonly OpsPerson[], byKey: ReadonlyMap<string, OpsRecipient>): RowDetail {
  const d: RowDetail = { rows: 0, checkOk: 0, checkPending: 0, checkProblem: 0, reasons: [], missingPdf: 0, missingMonito: 0, missingExplanation: 0 };
  for (const p of people) {
    const r = byKey.get(p.id);
    if (!r || r.status === "제외") continue;
    d.rows++;
    const check = (r.check ?? "").trim();
    if (!check) d.checkPending++;
    else if (check === "OK") d.checkOk++;
    else { d.checkProblem++; if (d.reasons.length < CHECK_REASONS && !d.reasons.includes(check)) d.reasons.push(check); }
    if (!r.hasPdfLink) d.missingPdf++;
    if (!r.hasMonitoLink) d.missingMonito++;
    if (!r.hasExplanationLink) d.missingExplanation++;
  }
  return d;
}

export interface SendSummary {
  /** 사람 기준 건수. 목록에 행이 없는 사람은 목록없음 */
  counts: SendCounts;
  /** 검증 결과와 링크 칸 현황. 이 열들을 읽지 않은 행뿐이면 null */
  detail: RowDetail | null;
  /** 안내 건(NoticeCode)별 사람 기준 건수. 읽은 행에 안내 코드가 없으면 code가 undefined인 한 줄 */
  byCode: SendByCode[];
  /** 읽은 행 수 */
  rowCount: number;
  /** 응시자 명단에 없는 사람 수 (이전 실행의 남은 행 등). 한 사람이 안내 건 여러 곳에 있어도 한 명으로 센다 */
  outsideRoster: number;
  duplicateRows: number;
  /** 명단의 사람 중 안내 건 두 곳 이상에 있는 사람 (명단 순서) */
  crossNotice: CrossNotice[];
  /** 가장 늦은 SentAt 원문. 시각으로 읽히는 값이 없으면 null */
  lastSentAt: string | null;
  /** 반송 먼저, 그 밖의 오류, 확인필요 순. 같은 상태끼리는 명단 순서 */
  problems: SendProblem[];
}

export function sendSummary(people: readonly OpsPerson[], recipients: readonly OpsRecipient[]): SendSummary {
  const { byKey, codesByKey, duplicates } = indexRecipients(recipients);
  const ids = new Set(people.map((p) => p.id));
  const counts = emptySendCounts();
  const byCode = new Map<string | undefined, SendCounts>();
  const crossNotice: CrossNotice[] = [];
  const problems: SendProblem[] = [];
  let last: { at: number; text: string } | null = null;
  for (const p of people) {
    const r = byKey.get(p.id);
    const bucket = bucketOf(r);
    counts[bucket]++;
    if (r) { const own = byCode.get(r.noticeCode) ?? emptySendCounts(); own[bucket]++; byCode.set(r.noticeCode, own); }
    const codes = codesByKey.get(p.id);
    if (codes && codes.size > 1) crossNotice.push({ id: p.id, codes: [...codes] });
    if (r && (bucket === "반송" || bucket === "오류" || bucket === "확인필요")) problems.push({ id: p.id, status: bucket, errorMessage: r.errorMessage ?? "", noticeCode: r.noticeCode });
    const sentAt = r?.sentAt;
    const at = sentAt ? Date.parse(sentAt) : NaN;
    if (sentAt && Number.isFinite(at) && (!last || at > last.at)) last = { at, text: sentAt };
  }
  problems.sort((a, b) => PROBLEM_ORDER[a.status] - PROBLEM_ORDER[b.status]);
  return {
    counts, detail: recipients.some((r) => r.check !== undefined) ? rowDetail(people, byKey) : null,
    byCode: [...byCode].map(([code, c]) => ({ code, counts: c })), rowCount: recipients.length,
    outsideRoster: [...byKey.keys()].filter((k) => !ids.has(k)).length, duplicateRows: duplicates, crossNotice,
    lastSentAt: last ? last.text : null, problems,
  };
}

export interface GroupSend { group: string; total: number; counts: SendCounts }

/** 기술분야별(field) 또는 조직별(dept) 발송 건수. order는 먼저 보일 이름의 순서 (기술분야는 표준 순서) */
export function sendByGroup(people: readonly OpsPerson[], recipients: readonly OpsRecipient[], by: "field" | "dept", order: readonly string[] = []): GroupSend[] {
  const { byKey } = indexRecipients(recipients);
  const groups = new Map<string, GroupSend>();
  for (const p of people) {
    const name = groupName(by === "field" ? p.field : p.dept);
    let g = groups.get(name);
    if (!g) { g = { group: name, total: 0, counts: emptySendCounts() }; groups.set(name, g); }
    g.total++;
    g.counts[bucketOf(byKey.get(p.id))]++;
  }
  return orderNames(groups.keys(), order).map((name) => groups.get(name)!);
}

/** 기술분야 · 조직 한 묶음의 발송 결과와 링크 · PDF 생성 현황. 읽지 못한 항목은 null (0으로 적지 않는다) */
export interface OpsGroupRow {
  group: string;
  total: number;
  /** 발송완료 */
  sent: number;
  /** 반송으로 확인된 사람 */
  bounce: number;
  /** 반송이 아닌 오류 + 확인필요 + 상태를 알 수 없음 */
  failed: number;
  /** 아직 나가지 않음: 대기 + 발송중 */
  pending: number;
  /** 대상자 목록에 행이 없거나 「제외」인 사람 */
  notSent: number;
  /** 결과지 PDF를 저장한 사람. 저장 기록을 읽지 못했으면 null */
  pdfSaved: number | null;
  /** 정오답(Monito) 링크가 있는 사람 */
  monito: number;
  /** 해설지 링크가 있는 분야의 사람. 읽지 못했으면 null */
  explanation: number | null;
  /** 대상자 목록의 링크 칸 세 개가 모두 채워진 사람 (메일에 버튼으로 나가는 사람). 링크 칸을 읽지 못했으면 null */
  mailLinks: number | null;
}

export interface GroupViewInput {
  people: readonly OpsPerson[];
  /** 대상자 목록의 행. 읽지 못했거나 아직 읽기 전이면 null (행이 없어서 빈 배열인 것과 다르다) */
  recipients: readonly OpsRecipient[] | null;
  pdfKeys: ReadonlySet<string> | null;
  explanationFields: ReadonlySet<string> | null;
}

/** 기술분야별(field) 또는 조직별(dept) 발송 성공 · 반송 · 실패와 링크 · PDF 현황. 읽지 못한 항목은 null */
export function groupOverview({ people, recipients, pdfKeys, explanationFields }: GroupViewInput, by: "field" | "dept", order: readonly string[] = []): OpsGroupRow[] {
  const rows = recipients ?? [];
  const { byKey } = indexRecipients(rows);
  const linksRead = recipients !== null && (!recipients.length || recipients.some((r) => r.hasPdfLink !== undefined && r.hasMonitoLink !== undefined && r.hasExplanationLink !== undefined));
  const groups = new Map<string, OpsGroupRow>();
  for (const p of people) {
    const name = groupName(by === "field" ? p.field : p.dept);
    let g = groups.get(name);
    if (!g) {
      g = { group: name, total: 0, sent: 0, bounce: 0, failed: 0, pending: 0, notSent: 0,
        pdfSaved: pdfKeys ? 0 : null, monito: 0, explanation: explanationFields ? 0 : null, mailLinks: linksRead ? 0 : null };
      groups.set(name, g);
    }
    g.total++;
    const r = byKey.get(p.id);
    const bucket = bucketOf(r);
    if (bucket === "발송완료") g.sent++;
    else if (bucket === "반송") g.bounce++;
    else if (bucket === "오류" || bucket === "확인필요" || bucket === "기타") g.failed++;
    else if (bucket === "대기" || bucket === "발송중") g.pending++;
    else g.notSent++;
    if (g.pdfSaved !== null && pdfKeys!.has(p.id)) g.pdfSaved++;
    if (p.hasMonitoLink) g.monito++;
    if (g.explanation !== null && explanationFields!.has(p.field)) g.explanation++;
    if (g.mailLinks !== null && r && r.status !== "제외" && r.hasPdfLink && r.hasMonitoLink && r.hasExplanationLink) g.mailLinks++;
  }
  return orderNames(groups.keys(), order).map((name) => groups.get(name)!);
}

/** 묶음 표 맨 아래 합계 줄. null인 칸은 합계도 null */
export function totalOfGroups(rows: readonly OpsGroupRow[]): OpsGroupRow {
  const sum = (pick: (r: OpsGroupRow) => number | null): number | null => (rows.some((r) => pick(r) === null) || !rows.length ? null : rows.reduce((a, r) => a + (pick(r) ?? 0), 0));
  return {
    group: "합계", total: rows.reduce((a, r) => a + r.total, 0), sent: rows.reduce((a, r) => a + r.sent, 0), bounce: rows.reduce((a, r) => a + r.bounce, 0),
    failed: rows.reduce((a, r) => a + r.failed, 0), pending: rows.reduce((a, r) => a + r.pending, 0), notSent: rows.reduce((a, r) => a + r.notSent, 0),
    pdfSaved: sum((r) => r.pdfSaved), monito: rows.reduce((a, r) => a + r.monito, 0), explanation: sum((r) => r.explanation), mailLinks: sum((r) => r.mailLinks),
  };
}

// ───── 검토 체크리스트 ─────

/** ok: 문제 없음 · todo: 할 일이 남음 · unknown: 아직 읽지 않아 모름 */
export type CheckState = "ok" | "todo" | "unknown";
export interface CheckItem {
  id: "run" | "review" | "hold" | "pdf" | "monito" | "explanation" | "recipients" | "check" | "mailLinks" | "overlap" | "notice" | "send";
  label: string;
  state: CheckState;
  detail: string;
}

export interface ChecklistInput {
  review: ReviewProgress;
  links: LinkReadiness;
  /** 대상자 목록을 읽었으면 그 요약. 아직이면 null */
  send: SendSummary | null;
  /** 이 회차의 결과안내 행 전부 (전체 안내 · 분야 안내). 읽지 않았으면 undefined, 읽었는데 행이 없으면 빈 배열 */
  notices: readonly OpsNotice[] | undefined;
  /** 안내 코드 → 화면 이름 (분야 안내가 여럿일 때 구분용). 없으면 코드를 그대로 보인다 */
  labelOf?: (code: string) => string;
  /** 회차(Batch)가 확정(Confirmed)인가. 발송 조건(noticeGate)과 같게, false면 남은 검수가 0명이어도 「검수」 항목을 할 일로 둔다. 모르면 생략 */
  roundConfirmed?: boolean;
}

const list = (names: string[], max = 5) => (names.length > max ? `${names.slice(0, max).join(", ")} 외 ${names.length - max}개` : names.join(", "));
/** 아직 불러오지 않았는지 불러왔다가 실패했는지는 여기서 구분하지 않는다. 실패 이유는 화면이 따로 보인다 */
const UNREAD = "(불러오기 전이거나 읽지 못했습니다)";
/** 링크가 없는 사람의 대상자별 메일은 그 칸을 버튼 대신 회색 상자로 내보낸다. 상자의 글자는 noticeBody.ts의 linkButton과 같아야 한다
 *  (tests/noticeBody.test.ts가 맞춰 본다). 공통 본문(noticeMail.ts)은 빈 링크의 버튼을 아예 빼지만 이 앱은 항상 대상자별 본문을 쓴다 */
const GRAY_BOX_TEXT = "링크 준비 중";
const phaseOf = (status: string) => (Object.hasOwn(NOTICE_PHASES, status) ? NOTICE_PHASES[status] : null);
/** 흐름이 끝난 상태. 이 뒤에도 대기·발송중으로 남은 행은 안 나갔거나 수동 확인이 필요한 행이다 */
const isFlowFinished = (status: string) => status === "발송종료" || status === "중단";

/** 발송 전에 사람이 확인할 것. 읽지 않은 항목은 통과로 치지 않고 unknown으로 둔다. 응시자가 없으면 빈 목록 */
export function checklist({ review, links, send, notices, labelOf, roundConfirmed }: ChecklistInput): CheckItem[] {
  if (!review.total) return [];
  const items: CheckItem[] = [];
  const add = (id: CheckItem["id"], label: string, state: CheckState, detail: string) => items.push({ id, label, state, detail });

  add("review", "검수를 마치고 회차를 확정했다", review.remaining || roundConfirmed === false ? "todo" : "ok",
    review.remaining ? `${review.remaining}명이 확정 전입니다 (검수대상 ${review.counts.검수대상} · 미저장 ${review.counts.미저장})`
      : roundConfirmed === false ? `${reviewCountsText(review)} · ${ROUND_CONFIRM_TODO}` : reviewCountsText(review));
  add("hold", "검수 대상 상한으로 처리가 보류되지 않았다", review.held ? "todo" : "ok",
    review.held ? `검수 대상이 상한 ${review.limit}명을 넘어 처리가 보류됐습니다` : "보류 없음");

  if (links.pdf) add("pdf", "결과지 PDF를 모두 저장했다", links.pdf.missing ? "todo" : "ok",
    links.pdf.missing ? `${links.pdf.missing}명은 저장 전입니다. 그 분의 메일에서는 결과지 칸이 회색 「${GRAY_BOX_TEXT}」 상자로 나갑니다` : `${links.total}명 모두 저장됨`);
  else add("pdf", "결과지 PDF를 모두 저장했다", "unknown", `저장된 PDF 현황을 알 수 없습니다 ${UNREAD}`);

  add("monito", "정오답(Monito) 링크가 모두 있다", links.monito.missing ? "todo" : "ok",
    links.monito.missing ? `${links.monito.missing}명은 링크가 없습니다. 그 분의 메일에서는 정오답 칸이 회색 「${GRAY_BOX_TEXT}」 상자로 나갑니다` : `${links.total}명 모두 있음`);

  const ex = links.explanation;
  if (ex) add("explanation", "해설지 링크를 모든 기술분야에 넣었다", ex.missingFields.length ? "todo" : "ok",
    ex.missingFields.length ? `없는 분야 ${ex.missingFields.length}개: ${list(ex.missingFields)}. ${ex.missing}명의 메일에서는 해설지 칸이 회색 「${GRAY_BOX_TEXT}」 상자로 나갑니다` : `${ex.fieldsTotal}개 분야 모두 있음`);
  else add("explanation", "해설지 링크를 모든 기술분야에 넣었다", "unknown", `해설지 링크 목록의 현황을 알 수 없습니다 ${UNREAD}`);

  if (send) add("recipients", "대상자 목록에 전원이 올라가 있다", send.counts.목록없음 ? "todo" : "ok",
    send.counts.목록없음 ? `${send.counts.목록없음}명이 대상자 목록에 없습니다. 안내 목록 쓰기가 필요합니다` : `${review.total}명 모두 있음`);
  else add("recipients", "대상자 목록에 전원이 올라가 있다", "unknown", `대상자 목록의 현황을 알 수 없습니다 ${UNREAD}`);

  // 분야별 발송: 안내 건이 둘 이상이거나 겹친 사람이 있을 때만 보인다. 한 사람이 두 안내 건에 있으면 같은 결과를 두 번 받는다
  if ((notices?.length ?? 0) > 1 || send?.crossNotice.length) {
    const label = "한 사람이 안내 건 한 곳에만 있다";
    if (!send) add("overlap", label, "unknown", `대상자 목록을 읽지 못해 겹침을 알 수 없습니다 ${UNREAD}`);
    else if (send.crossNotice.length) add("overlap", label, "todo",
      `${send.crossNotice.length}명이 안내 건 두 곳 이상에 있어 같은 결과를 두 번 받을 수 있습니다: ${list(send.crossNotice.map((c) => c.id))}. 한쪽 행을 대상자 목록에서 「제외」로 바꿉니다`);
    else add("overlap", label, "ok", `겹치는 사람 없음 (안내 건 ${notices?.length ?? 0}개)`);
  }

  const noticeLabel = "결과안내가 발송 단계에 맞는 상태다";
  if (notices === undefined) add("notice", noticeLabel, "unknown", `결과안내 상태를 알 수 없습니다 ${UNREAD}`);
  else if (!notices.length) add("notice", noticeLabel, "todo", "결과안내 행이 없습니다. 안내 목록 쓰기가 필요합니다");
  else if (notices.length === 1) {
    const notice = notices[0];
    const phase = phaseOf(notice.status);
    add("notice", noticeLabel, phase?.ok ? "ok" : "todo", `「${notice.status}」 ${phase ? phase.text : "알 수 없는 상태입니다"}`);
  } else {
    const name = (n: OpsNotice) => (n.code ? (labelOf ? labelOf(n.code) : n.code) : "(안내 코드 없음)");
    const notOk = notices.filter((n) => !phaseOf(n.status)?.ok);
    add("notice", noticeLabel, notOk.length ? "todo" : "ok",
      `안내 건 ${notices.length}개: ${notices.map((n) => `${name(n)} 「${n.status}」`).join(" · ")}`
      + (notOk.length ? ` — ${notOk.map((n) => `${name(n)}: ${phaseOf(n.status)?.text ?? "알 수 없는 상태입니다"}`).join(" / ")}` : ""));
  }

  const sendLabel = "발송 결과에 반송·오류·확인필요가 없다";
  if (!send) add("send", sendLabel, "unknown", `발송 결과를 알 수 없습니다 ${UNREAD}`);
  else {
    const c = send.counts;
    // 대기·발송중으로 남은 행은 그 행이 속한 안내 건의 흐름이 끝났을 때(발송종료·중단)만 문제로 본다. 안내 건마다 따로 센다
    const finished = new Set((notices ?? []).filter((n) => isFlowFinished(n.status)).map((n) => n.code));
    let leftWaiting = 0;
    let leftSending = 0;
    for (const g of send.byCode) if (finished.has(g.code)) { leftWaiting += g.counts.대기; leftSending += g.counts.발송중; }
    const trouble: string[] = [];
    if (c.반송) trouble.push(`반송 ${c.반송}`);
    if (c.오류) trouble.push(`오류 ${c.오류}`);
    if (c.확인필요) trouble.push(`확인필요 ${c.확인필요}`);
    if (c.기타) trouble.push(`상태를 알 수 없음 ${c.기타}`);
    if (leftWaiting) trouble.push(`대기로 남음 ${leftWaiting}`);
    if (leftSending) trouble.push(`발송중으로 남음 ${leftSending}`);
    add("send", sendLabel, trouble.length ? "todo" : "ok",
      trouble.length ? trouble.join(" · ") : `발송완료 ${c.발송완료}/${review.total}명`);
  }
  return items;
}

/** 표에 넣을 긴 문구를 한 줄로 줄인다 (줄바꿈·연속 공백은 한 칸) */
export function clipText(text: string, max = 120): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

// ───── 담당자 검토 체크리스트 (운영 현황 탭 맨 위) ─────

/** 공개된 처리 실행의 상태 (Run 행의 Status와 Error). 이 앱이 이미 읽어 둔 값이라 따로 읽지 않는다 */
export interface RunInfo { status: string; error: string }

const RUN_PHASES: Record<string, { text: string; ok: boolean }> = {
  Uploaded: { text: "업로드는 끝났고 자동 처리가 시작되기를 기다립니다", ok: false },
  Queued: { text: "처리 대기 중입니다", ok: false },
  Running: { text: "처리 중입니다 (추출 · 채점 · AI 진단 문장 작성)", ok: false },
  CancelRequested: { text: "취소를 요청했고 멈추는 중입니다", ok: false },
  AwaitingReview: { text: "처리가 끝나 담당자 검수를 기다립니다", ok: true },
  Completed: { text: "처리가 끝났고 검수도 끝났습니다", ok: true },
  Failed: { text: "처리가 실패했습니다", ok: false },
  Cancelled: { text: "처리가 취소됐습니다", ok: false },
};
const RUN_ERROR_MAX = 120;

export interface ReviewerChecklistInput extends ChecklistInput {
  /** 이 회차의 공개된 실행. undefined이면 처리 실행 항목을 넣지 않는다 (시연용 회차) */
  run?: RunInfo | null;
}

/** 담당자가 발송 전에 훑어볼 항목 전부. checklist()의 항목에 처리 실행 · 검증 결과 · 메일 링크 칸 항목을 더해 일이 일어나는 순서로 놓는다.
 *  읽지 못한 항목은 통과로 치지 않고 unknown(모름)으로 둔다 */
export function reviewerChecklist(input: ReviewerChecklistInput): CheckItem[] {
  const base = checklist(input);
  if (!base.length) return base;
  const { run, send } = input;
  const extra = (id: CheckItem["id"], label: string, state: CheckState, detail: string): CheckItem => ({ id, label, state, detail });

  let runItem: CheckItem | null = null;
  if (run !== undefined) {
    const label = "처리 실행이 정상으로 끝났다";
    if (!run) runItem = extra("run", label, "unknown", "공개된 처리 실행을 알 수 없습니다");
    else {
      const phase = Object.hasOwn(RUN_PHASES, run.status) ? RUN_PHASES[run.status] : null;
      const why = run.error.trim() ? ` · 오류: ${clipText(run.error, RUN_ERROR_MAX)}` : "";
      runItem = extra("run", label, phase ? (phase.ok ? "ok" : "todo") : "unknown", `「${run.status}」 ${phase ? phase.text : "알 수 없는 상태입니다"}${phase?.ok ? "" : why}`);
    }
  }

  const d = send?.detail ?? null;
  const checkLabel = "대상자 검증(FL-M01)에서 문제가 나오지 않았다";
  const linksLabel = "대상자 목록의 메일 링크 칸(결과지 · 정오답 · 해설지)이 채워져 있다";
  let checkItem: CheckItem;
  let linksItem: CheckItem;
  if (!send || !d || !d.rows) {
    const why = !send ? `대상자 목록을 읽지 못했습니다 ${UNREAD}` : !d ? "검증 결과 열을 읽지 못했습니다" : "대상자 목록에 검증할 행이 없습니다. 안내 목록 쓰기가 먼저입니다";
    checkItem = extra("check", checkLabel, "unknown", why);
    linksItem = extra("mailLinks", linksLabel, "unknown", why);
  } else {
    const parts: string[] = [];
    if (d.checkProblem) parts.push(`${d.checkProblem}명에 검증 오류가 적혀 있습니다 (${d.reasons.map((r) => clipText(r, 60)).join(" / ")})`);
    if (d.checkPending) parts.push(`${d.checkPending}명은 아직 검증 전입니다 (검증 요청이 필요합니다)`);
    checkItem = extra("check", checkLabel, parts.length ? "todo" : "ok", parts.length ? parts.join(" · ") : `${d.checkOk}/${d.rows}명 모두 OK`);
    const empty: string[] = [];
    if (d.missingPdf) empty.push(`결과지 ${d.missingPdf}명`);
    if (d.missingMonito) empty.push(`정오답 ${d.missingMonito}명`);
    if (d.missingExplanation) empty.push(`해설지 ${d.missingExplanation}명`);
    linksItem = extra("mailLinks", linksLabel, empty.length ? "todo" : "ok",
      empty.length ? `비어 있음: ${empty.join(" · ")}. 그 분의 메일에서는 해당 칸이 회색 「${GRAY_BOX_TEXT}」 상자로 나갑니다` : `${d.rows}명 모두 채워짐`);
  }

  const out = [...base];
  const at = out.findIndex((i) => i.id === "recipients") + 1;
  out.splice(at, 0, checkItem, linksItem);
  return runItem ? [runItem, ...out] : out;
}

export interface ChecklistSummary { todo: number; ok: number; unknown: number }
export function summarizeChecklist(items: readonly CheckItem[]): ChecklistSummary {
  const s: ChecklistSummary = { todo: 0, ok: 0, unknown: 0 };
  for (const i of items) s[i.state]++;
  return s;
}
