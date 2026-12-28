// 결과 안내 발송 목록 쓰기. 메일 흐름 담당자 HRResultNotice 흐름이 읽는 SharePoint 목록 2개에 앱이 쓴다
//   결과안내 HRAssessmentNotice (안내 건 1개 = 1행, NoticeCode 고유. 한 회차에 전체 회차 안내 1개, 필요하면 분야 안내를 더 쓴다)
//   대상자 HRAssessmentRecipient (1명 = 1행, RecipientKey = NoticeCode|EmployeeId 고유)
// 여기서는 커넥터와 회차 데이터를 붙인다. 쓰기 절차(선점·해제)는 noticeWriter.ts, 판단은 domain/noticePlan.ts
// 운영 현황의 재발송 준비(고른 오류 행을 대기로)도 여기서 커넥터를 붙여 부른다 (절차는 noticeResend.ts, 판단은 domain/resendPlan.ts)
// 흐름 실행(RunRequest)은 목록 쓰기(writeNoticeLists)가 아니라 sendNoticeForApproval(→ noticeRun.ts)만 쓴다. 쓰는 값은 「검증 요청」 「테스트승인 요청」 둘뿐이다
// 테스트 모드면 수신 주소는 테스트 사서함으로 바꿔 쓴다. 대상자는 모두 쓰고, 사서함이 사람보다 적으면 돌아가며 같은 사서함을 준다. 모드는 「관리」 탭 설정(없으면 NOTICE_TEST_MODE)을 쓰기 직전에 다시 읽는다 (domain/noticeMode.ts)
// 사이트 같은 환경 값은 environment.ts에서, 담당자 알림 주소·승인자·발신 메일함·테스트 사서함은 「관리」 탭 저장 값(없으면 environment.ts)에서 가져온다. 값이 모자라거나 본문에 치환 안 된 자리가 있으면 쓰기 전에 멈춘다
import { getClient, type IOperationResult } from "@microsoft/managed-apps/data";
import dataSources from "../../generated/dataSources";
import type { SharePointHttpRequestBodyParameters } from "../../generated/models/SharePointModel";
import { NOTICE_TEST_MODE, SITE_URL, TEST_MAILBOXES } from "./environment";
import type { BatchRound, CandidateRecord } from "./store";
import { buildReportModel } from "../domain/reportModel";
import { reportInputFromCandidate, staleVibeOf, stdFieldOfCandidate } from "../domain/fromCandidate";
import { NOTICE_LABELS, EXPLANATION_URL, escapeHtml, explanationValue, linkValueOrEmpty, noticeBodyHtml, noticeSubject, noticeValues, type NoticeHrefs } from "../domain/noticeMail";
import { personalBodyHtml } from "../domain/noticeBody";
import { staleVibeReason } from "../domain/noticeGate";
import { FLOW_BODY_PLACEHOLDERS, FLOW_SUBJECT_PLACEHOLDERS, assertNoUnresolvedPlaceholders, resolveNoticeAddresses } from "../domain/noticeGuards";
import { roundKeyOf } from "../domain/explanationLinks";
import { ROOT, assertNoticeReady, ensureTestGranteeAccess, errorMessage, loadNoticeRecipients, loadSavedPdfUrls, readNoticeListMode, recordNoticeListMode, saveNoticeRecipients } from "./sharepoint";
import { modeSwitchBlockers, noticeModeState, shownModeMismatch, writtenModeBlockReason, type NoticeRowState } from "../domain/noticeMode";
import type { NoticeRecipients } from "../domain/noticeRecipients";
import { NOTICE_TITLE } from "./noticeWriter";
import { listExplanationLinks, listExplanationLinksForWrite, saveExplanationLink, type ExplanationLink } from "./explanationLinkStore";
import { applyExplanationImport, loadLinksForRounds } from "./explanationLinkImport";
import type { ImportRow } from "../domain/explanationLinkList";
import { loadFolderChoices, saveFileLink, syncExplanationLinksFromFolder, syncExplanationYearFromFolder, type FolderChoices, type FolderSyncResult, type YearSyncResult } from "./explanationFolderSync";
import type { FolderFile } from "../domain/explanationFolder";
import { summarizeFolderSync, type FolderSyncNote } from "../domain/explanationFolderNote";
import { assignTestMailboxes, planRecipients, unwrapResponse, type ExistingRecipient, type Row } from "../domain/noticePlan";
import { writeNotice, type NoticeWriteResult } from "./noticeWriter";
import { readBundleNotices, readNoticeSchedule, readRoundKeyCodes, readRoundNotices, readRoundRecipientRows, type RoundNotices } from "./noticeStatusReader";
import { roundKeyOfBatch } from "../domain/roundGroups";
import { sendWithRetry } from "../domain/httpRetry";
import { throttleSignal } from "../domain/throttleSignal";
import { runValidationAndApproval, type RunHooks } from "./noticeRun";
import type { RunOutcome } from "../domain/noticeRun";
import { prepareResend, type ResendResult } from "./noticeResend";
import { decideScheduleWrite, outcomeOf, resolveSendChoice, type ScheduleOutcome, type SendPlan, type SendSelection } from "../domain/sendMode";
import {
  ALL_SCOPE, baseNoticeCode, bundleIncludes, bundleName, bundleNoticeCode, bundleTitle, findOverlaps, isRoundNoticeCode, noticeCodeFor, noticeTitle,
  overlapBlockReason, parseBundleCode, roundCodes, scopeLabel, scopeName, slugLabel, splitMemberKey, type NoticeScope, type OverlapCheck,
} from "../domain/noticeScope";

export const NOTICE_SITE = SITE_URL;
export { NOTICE_TEST_MODE, TEST_MAILBOXES };

const client = getClient(dataSources);

/** 조절(429)·일시 불가(503)면 다시 보내도 되는 요청만 기다렸다 다시 보낸다 (domain/httpRetry.ts) */
async function http(parameters: SharePointHttpRequestBodyParameters): Promise<Row> {
  const response: IOperationResult<unknown> = await sendWithRetry(parameters, () => client.executeAsync<{ dataset: string; parameters: SharePointHttpRequestBodyParameters }, unknown>({
    connectorOperation: { tableName: "sharepointonline", operationName: "HttpRequest", parameters: { dataset: NOTICE_SITE, parameters } },
  }), { onThrottle: () => throttleSignal.report("sharepoint") });
  if (!response.success) throw new Error(`SharePoint: ${response.error?.message ?? "커넥터 요청 실패"}`);
  return unwrapResponse(response.data);
}

/** 범위(전체 회차 · 분야)의 안내 코드. 안내 코드 규칙은 domain/noticeScope.ts. 분야 접미사가 없는 이름이면 던진다 */
export const noticeCodeOf = (batch: BatchRound, scope: NoticeScope = ALL_SCOPE) => noticeCodeFor(batch, scope);

/** 흐름(FL-M02·FL-M03 본문_만들기)이 대상자 행 PersonalBodyHtml을 본문으로 보내는가 (15 R1).
 *  보내기 전에는 결과안내 공통 BodyHtml이 나간다(해설지 버튼만 공통 링크). PersonalBodyHtml과 링크 열은 그와 관계없이 쓴다 */
export const FLOW_USES_PERSONAL_BODY = true;
/** 공통 BodyHtml의 버튼. 사람마다 다른 결과지·정오답 버튼은 넣지 않는다 */
export const CURRENT_HREFS: NoticeHrefs = { ResultPdfUrl: "", MonitoUrl: "", ExplanationUrl: EXPLANATION_URL };

/** 이 회차 공개 실행에서 저장한 결과지 PDF 주소 (식별 키 → 주소). 공개 실행이 없으면 빈 값. testMode를 넘기지 않으면 설정을 읽어 지금 모드에서 쓸 수 있는 PDF만 */
export const loadPdfUrls = (batch: BatchRound, testMode?: boolean): Promise<Map<string, string>> => (batch.activeRunId ? loadSavedPdfUrls(batch.id, batch.activeRunId, testMode) : Promise.resolve(new Map<string, string>()));

export const loadExplanationLinks = (roundKey: string) => listExplanationLinks(http, roundKey);
export const putExplanationLink = (roundKey: string, stdField: string, url: string, current?: ExplanationLink) =>
  saveExplanationLink(http, roundKey, stdField, url, current);
/** 해설지 링크 목록 일괄 등록: 여러 차수의 지금 링크 읽기 · 계획한 줄 저장 (explanationLinkImport.ts) */
export const loadExplanationLinksForRounds = (roundKeys: readonly string[]) => loadLinksForRounds(http, roundKeys);
export const importExplanationLinks = (rows: readonly ImportRow[], current: ReadonlyMap<string, ReadonlyMap<string, ExplanationLink>>) =>
  applyExplanationImport(http, rows, current);

/** 해설지 폴더(CONTOSO/해설지/<연도>/ · CONTOSO/해설지/<차수 키>/)의 PDF · Word로 이 차수의 링크를 채운다. 비어 있는 분야에 파일마다 조직 내 보기 공유 링크를 만들어 넣고
 *  직접 넣은 링크는 그대로 둔다 (overwrite면 바꾼다). 결과 화면용으로 전체 결과를 돌려준다. 폴더를 읽지 못하면 던진다 (결정기록 C7) */
export const syncExplanationLinks = (roundKey: string, current: ReadonlyMap<string, ExplanationLink>, overwrite = false): Promise<FolderSyncResult> =>
  syncExplanationLinksFromFolder(http, { root: ROOT, origin: new URL(SITE_URL).origin, roundKey, current, overwrite });

/** 한 해의 해설지 폴더 전부(연도 폴더 · 차수 폴더 1~5)로 차수마다 비어 있는 분야에 조직 내 보기 공유 링크를 넣는다 (규칙 관리 「폴더의 해설지로 링크 만들기」) */
export const syncExplanationYear = (year: number | string, overwrite = false): Promise<YearSyncResult> =>
  syncExplanationYearFromFolder(http, { root: ROOT, origin: new URL(SITE_URL).origin, year: String(year), overwrite });

/** 해설지 폴더에서 한 분야에 파일이 여럿이라 사람이 골라야 하는 분야와 그 파일들. 링크는 만들지 않고 이미 있는 공유 링크만 읽는다 */
export const loadExplanationFolderChoices = (roundKey: string): Promise<FolderChoices> =>
  loadFolderChoices(http, ROOT, new URL(SITE_URL).origin, roundKey);

/** 사람이 고른 해설지 파일의 조직 내 보기 공유 링크를 만들어(있으면 그 링크) 이 차수 · 분야에 저장한다 */
export const putExplanationFileLink = (roundKey: string, stdField: string, file: FolderFile, current?: ExplanationLink) =>
  saveFileLink(http, ROOT, roundKey, stdField, file, current);

/** 운영 현황용 읽기 전용. 이 회차 결과안내 행 전부 (전체 회차 안내 + 분야별 안내)와 각 상태 · 예약 시각.
 *  분야 회차(id 「2027-1-PM」)면 이 회차를 담은 묶음 안내(J112)도 뒤에 붙인다. 묶음 안내의 대상자 행에는 다른 회차 사람도 있다 */
export async function loadRoundNotices(batch: BatchRound): Promise<RoundNotices> {
  const own = await readRoundNotices(http, baseNoticeCode(batch));
  const member = splitMemberKey(batch.id);
  if (!member) return own;
  const bundles = await readBundleNotices(http, member.roundKey, batch.id);
  return { notices: [...own.notices, ...bundles.notices], column: own.column && bundles.column, truncated: own.truncated || bundles.truncated };
}
/** 운영 현황용 읽기 전용. 이 회차 안내 건들의 대상자 행의 발송 상태 (읽은 안내 건 + 전체 회차 안내 코드, 읽기만 한다) */
export const loadRoundRecipientRows = (batch: BatchRound, notices: readonly { code?: string }[]) => readRoundRecipientRows(http, roundCodes(baseNoticeCode(batch), notices));
/** 발송 방식을 고르는 화면용 읽기 전용. 이 안내 건의 결과안내 행 상태 · 예약 시각 · ScheduledAt 열이 있는지 */
export const loadNoticeSchedule = (batch: BatchRound, scope: NoticeScope = ALL_SCOPE) => readNoticeSchedule(http, noticeCodeOf(batch, scope));

/** 이 범위로 쓰면 대상자(targetIds)가 같은 회차의 다른 안내 건에도 올라 있는지 읽어 확인한다 (읽기만 한다). 대상자 행의 고유 키가 「안내코드|EmployeeId」라
 *  안내 코드가 다르면 SharePoint가 겹침을 막지 못하므로 앱이 쓰기 전에 막는다. 하나라도 읽지 못하면 던진다 (모르는 채로 통과시키지 않는다).
 *  분야 회차(id 「2027-1-PM」)면 이 회차를 담은 묶음 안내(J112)도 함께 본다. 같은 연·차수의 다른 분야 회차(「2027-1-SW_BA」)의 안내 건은 보지 않는다 (J117):
 *  두 분야 응시자는 분야마다 결과지가 따로라 분야 회차마다 메일을 한 통씩 받아야 한다. 그 사람의 다른 분야 메일은 중복이 아니다 */
export async function loadScopeOverlaps(batch: BatchRound, targetIds: readonly string[], scope: NoticeScope = ALL_SCOPE): Promise<OverlapCheck> {
  const own = noticeCodeOf(batch, scope);
  const base = baseNoticeCode(batch);
  const round = await readRoundNotices(http, base);
  const { roundKey, standalone } = roundKeyOfBatch(batch);
  const bundles = standalone ? { notices: [], truncated: false } : await readBundleNotices(http, roundKey, batch.id);
  const others = [...roundCodes(base, round.notices), ...bundles.notices.map((n) => n.code)].filter((code) => code !== own);
  const recipients = await readRoundRecipientRows(http, others);
  return { overlaps: findOverlaps(targetIds, own, recipients.rows), incomplete: round.truncated || bundles.truncated || recipients.truncated };
}

/** 운영 현황에서 고른 재발송 준비 대상 한 명: 어느 안내 건의 어느 사람인가 */
export interface ResendPick { noticeCode: string; employeeId: string }
/** 안내 건 하나의 재발송 준비 결과. 막히거나 실패한 안내 건은 error에 이유가 있고, 그 안내 건에서는 하나도 쓰지 않았거나 쓰다 멈췄다 (이유에 적힌다) */
export type ResendOutcome = { noticeCode: string; result: ResendResult } | { noticeCode: string; error: string };

/** 고른 「오류」 행(반송 포함)을 「대기」로 되돌리고 ErrorMessage를 비운다. 메일은 보내지 않고 결과안내 상태도 바꾸지 않는다 (data/noticeResend.ts).
 *  안내 건마다 따로 하나씩 처리하며, 한 안내 건이 막히거나 실패해도 다른 안내 건은 계속한다. 이 회차의 안내 건(이 회차를 담은 묶음 안내 포함)이 아닌 코드는 건너뛴다 */
export async function prepareRecipientResend(batch: BatchRound, picks: readonly ResendPick[], onProgress?: (done: number, total: number) => void): Promise<ResendOutcome[]> {
  const baseCode = baseNoticeCode(batch);
  const byCode = new Map<string, string[]>();
  for (const p of picks) byCode.set(p.noticeCode, [...(byCode.get(p.noticeCode) ?? []), p.employeeId]);
  const outcomes: ResendOutcome[] = [];
  let before = 0;
  for (const [noticeCode, employeeIds] of byCode) {
    if (!isRoundNoticeCode(noticeCode, baseCode) && !bundleIncludes(noticeCode, batch.id)) outcomes.push({ noticeCode, error: "이 회차의 안내 건이 아니라 되돌리지 않았습니다" });
    else {
      try {
        // 이 안내 건을 쓴 모드와 지금 모드가 다르면 되돌리지 않는다. 기록이 없으면 이 기능 전에 쓴 것이라 그때 빌드 상수(NOTICE_TEST_MODE)로 본다
        const { testMode } = await loadNoticeRecipients();
        const written = await readNoticeListMode(batch.id, batch.activeRunId ?? "", noticeCode) ?? { testMode: NOTICE_TEST_MODE, complete: true };
        const refused = writtenModeBlockReason(written, testMode);
        if (refused) throw new Error(refused);
        outcomes.push({ noticeCode, result: await prepareResend(http, { noticeCode, baseCode, employeeIds, onProgress: (done) => onProgress?.(before + done,         picks.length) }) });
      } catch (e) { outcomes.push({ noticeCode, error: e instanceof Error ? e.message : String(e) }); }
    }
    before += employeeIds.length;
    onProgress?.(before, picks.length);
  }
  return outcomes;
}

/** 이 범위의 대상자. 전체 회차는 응시자 전원, 분야는 그 분야 사람만 */
export const scopeTargets = (candidates: readonly CandidateRecord[], scope: NoticeScope): CandidateRecord[] =>
  scope.kind === "all" ? [...candidates] : candidates.filter((c) => stdFieldOfCandidate(c) === scope.field);

/** 목록에 쓴 결과 + 발송 방식(예약 시각)을 어떻게 했는지 + 쓰기 직전 해설지 폴더에서 링크를 채운 결과 */
export type NoticeListsResult = NoticeWriteResult & { schedule: ScheduleOutcome; explanationSync: FolderSyncNote };

/** send: 담당자가 고른 발송 방식과 고를 때 화면에 보이던 목록의 예약 시각. 고르지 않았으면 요청을 하나도 보내기 전에 멈춘다 (비어 있다고 바로 발송으로 보지 않는다)
 *  scope: 전체 회차(기본) 또는 분야 하나. 분야는 그 분야 사람만 그 분야 안내 코드(CONTOSO-{year}-{round}-{접미사})로 쓴다. 같은 회차의 다른 안내 건과 대상자가 겹치면 쓰기 직전에 멈춘다 */
export async function writeNoticeLists(batch: BatchRound, candidates: CandidateRecord[], send: SendSelection, onProgress?: (done: number, total: number) => void, scope: NoticeScope = ALL_SCOPE): Promise<NoticeListsResult> {
  const picked = resolveSendChoice(send?.choice, Date.now(), send?.seenScheduledAt);
  if (!picked.ok) throw new Error(picked.reason);
  const noticeCode = noticeCodeOf(batch, scope);
  const targets = scopeTargets(candidates, scope);
  if (scope.kind === "field" && !targets.length) throw new Error(`${scopeName(scope)}: 이 회차에 ${scope.field} 분야 응시자가 없어 쓸 대상자가 없습니다. 아무것도 쓰지 않았습니다`);
  const baseCode = baseNoticeCode(batch);
  return writeMembers(picked.plan, send, {
    noticeCode, title: noticeTitle(batch, scope), ownLabel: scopeName(scope), members: [{ batch, targets }],
    overlaps: (ids) => loadScopeOverlaps(batch, ids, scope), labelOf: (code) => scopeLabel(code, baseCode),
  }, onProgress);
}

/** 안내 건 하나에 담는 회차 하나와 그 회차의 대상자. 전체 회차 · 분야 안내는 회차 하나, 묶음 안내는 같은 연·차수 분야 회차 여럿 (J112) */
interface WriteMember { batch: BatchRound; targets: CandidateRecord[] }
interface WriteSpec {
  noticeCode: string;
  /** 결과안내 행의 안내명(Title) */
  title: string;
  /** 겹침 이유에 쓰는 이 안내 건의 이름 */
  ownLabel: string;
  members: readonly WriteMember[];
  /** 대상자가 같은 회차(묶음이면 같은 연·차수)의 다른 안내 건에도 있는지 읽는다 */
  overlaps: (targetIds: string[]) => Promise<OverlapCheck>;
  /** 다른 안내 건의 코드 → 화면 이름 */
  labelOf: (code: string) => string;
}

/** 묶음이면 회차마다 막힌 이유 앞에 그 회차 이름을 붙인다. 회차 하나면 지금 문구 그대로 */
const memberLabel = (batch: BatchRound): string => { const part = splitMemberKey(batch.id); return part ? slugLabel(part.slug) : batch.id; };

/** 안내 건 하나(결과안내 1행 + 대상자 행)를 쓴다. 회차마다 지키는 것(옛 바이브 점수 · 결과지 PDF · 검수 확정 게이트 · 모드 기록 · 시험 열람 권한)은 회차마다 따로 본다.
 *  회차 하나(전체 회차 · 분야 안내)면 요청 순서와 문구가 J112 전과 같다 */
async function writeMembers(plan: SendPlan, send: SendSelection, spec: WriteSpec, onProgress?: (done: number, total: number) => void): Promise<NoticeListsResult> {
  const { noticeCode, members } = spec;
  const bundled = members.length > 1;
  const named = (batch: BatchRound, reason: string) => (bundled ? `${memberLabel(batch)} 회차: ${reason}` : reason);
  const batch = members[0].batch;
  const targets = members.flatMap((m) => m.targets);
  const memberOf = new Map(members.flatMap((m) => m.targets.map((c) => [c.id, m.batch] as const)));
  // 2026년인데 바이브 가중 점수가 저장된 옛 처리 결과가 섞여 있으면 어떤 요청(해설지 링크 채우기 포함)도 보내기 전에 멈춘다. 쓰기 직전 assertNoticeReady도 같은 이유로 막는다 (J83)
  const gateTargetsOf = (m: WriteMember) => m.targets.map((c) => ({ id: c.id, name: c.name, aiStatus: c.aiStatus, staleVibe: staleVibeOf(c, m.batch.year) }));
  for (const m of members) {
    const stale = staleVibeReason(gateTargetsOf(m));
    if (stale) throw new Error(`발송 목록을 쓰지 않았습니다. ${named(m.batch, stale)}`);
  }
  // 주소 설정이 모자라거나 제목·공통 본문에 치환 안 된 자리·확정 전 문구가 있으면 요청을 보내기 전에 멈춘다 (개발용 사서함으로 대신 보내지 않는다)
  // 담당자 알림 주소 · 승인자 · 발신 메일함 · 테스트 사서함은 「관리」 탭에서 저장한 값(없으면 environment.ts)을 쓴다. 저장 파일을 읽지 못하면 던진다 (쓰기 전)
  // 테스트 사서함이 바뀌면 TestRecipient · 대상자 RecipientEmail이 바뀌어 작성중으로 되돌려 검증 · 승인부터 다시 한다. 예전 사서함을 받은 대상자 행은 새 사서함으로 다시 배정된다
  // 발신 메일함이 지금 행과 다르면 결과안내가 바뀐 것이라 작성중으로 되돌려 검증 · 승인부터 다시 한다 (noticeWriter). 승인요청 · 예약됨 · 발송중이면 쓰지 않는다
  // 테스트 모드도 여기서 다시 읽는다. 읽지 못하면 던지고, 화면에 보이던 모드와 다르면 멈춘다 (domain/noticeMode.ts)
  const shown = noticeModeState();
  const recipients = await loadNoticeRecipients();
  const testMode = recipients.testMode;
  const mismatch = shownModeMismatch(shown, testMode);
  if (mismatch) throw new Error(mismatch);
  const addresses = resolveNoticeAddresses({
    testMode, testMailboxes: recipients.testMailboxList, productionTestRecipient: recipients.operatorRecipient, senderMailbox: recipients.senderMailbox, approver: recipients.approver,
  });
  const mailSubject = noticeSubject(batch.year, batch.round, FLOW_USES_PERSONAL_BODY);
  const bodyHtml = noticeBodyHtml(batch.year, CURRENT_HREFS);
  assertNoUnresolvedPlaceholders("메일 제목(MailSubject)", mailSubject, FLOW_SUBJECT_PLACEHOLDERS);
  assertNoUnresolvedPlaceholders("공통 본문(BodyHtml)", bodyHtml, FLOW_BODY_PLACEHOLDERS);
  const labels: Row = {};
  NOTICE_LABELS.forEach((l, i) => { labels[`Label${i + 1}`] = l.label; labels[`Format${i + 1}`] = l.format; });
  // 안내명(Title)에는 분야 이름이 들어가 담당자 알림 메일에서 안내 건을 구분한다. 응시자가 받는 메일 제목(MailSubject)은 범위와 관계없이 같다
  const noticeFields: Row = {
    Title: spec.title, NoticeCode: noticeCode,
    MailSubject: mailSubject, BodyHtml: bodyHtml, ...labels, ...addresses,
  };
  // 테스트 모드면 주소를 행마다 고정해 배정하고, 남는 주소가 없으면 쓰지 않는다
  // 차수·기술분야별 해설지 링크 (관리 화면에서 넣은 것). 분야에 링크가 없으면 빈 값.
  // 링크 목록 자체가 SharePoint에 없으면 아무것도 쓰기 전에 멈춘다 (링크 없이 쓰면 전원 메일의 해설지 칸이 회색 「링크 준비 중」 상자로 나간다)
  let links = await listExplanationLinksForWrite(http, roundKeyOf(batch));
  // 해설지 폴더에 올린 PDF · Word가 있으면 비어 있는 분야에 조직 내 보기 공유 링크를 만들어 먼저 채운다 (올리면 자동). 폴더를 읽지 못해도 쓰기는 멈추지 않고 있는 링크로 쓴다 (이유는 결과에 남는다)
  let explanationSync: FolderSyncNote;
  try {
    const synced = await syncExplanationLinks(roundKeyOf(batch), links);
    explanationSync = summarizeFolderSync(synced);
    if (synced.created || synced.updated) links = await listExplanationLinksForWrite(http, roundKeyOf(batch));
  } catch (e) {
    explanationSync = summarizeFolderSync(null, e instanceof Error ? e.message : String(e));
  }
  // 결과지 PDF(대상자 폴더, 02 C13)와 Monito 정오답 링크. 없는 사람은 그 칸이 회색 「링크 준비 중」 상자로 나가므로 수를 알린다. 결과지는 회차(공개 실행)마다 따로 읽는다
  const pdfByMember = new Map<string, Map<string, string>>();
  for (const m of members) pdfByMember.set(m.batch.id, await loadPdfUrls(m.batch, testMode));
  const pdfUrls = new Map(members.flatMap((m) => [...pdfByMember.get(m.batch.id)!].filter(([id]) => memberOf.get(id) === m.batch)));
  // 예약 시각은 쓰기 직전(writeNotice 바로 앞)에 목록에서 다시 읽는다. 화면에 보이던 값과 다르면(담당자가 목록에 직접 적었거나 다른 곳에서 바뀜) 덮지 않고 멈춘다.
  // 앱이 ScheduledAt을 쓰는 때는 값이 바뀔 때뿐이다 (바로 발송이고 이미 비어 있으면 열을 건드리지 않는다. 열이 없는 목록에서도 바로 발송은 그대로 쓸 수 있다).
  // 이 읽기와 writeNotice의 읽기 사이의 짧은 틈에 바뀐 값은 알 수 없다. 승인 요청 문구(발송 시작 예정 …)가 승인자의 마지막 확인이다
  const current = await readNoticeSchedule(http, noticeCode);
  const decision = decideScheduleWrite(plan, { column: current.column, scheduledAt: current.scheduledAt }, send.seenScheduledAt);
  if (decision.kind === "stale" || decision.kind === "no-column") throw new Error(decision.reason);
  if (decision.kind === "set") noticeFields.ScheduledAt = decision.value;
  else if (decision.kind === "clear") noticeFields.ScheduledAt = null;
  let missing = { pdf: 0, monito: 0, explanation: 0 };
  let plannedIds: string[] = [];
  const planFor = (existing: ExistingRecipient[]) => {
    const mail = testMode
      ? assignTestMailboxes(existing.map((e) => ({ employeeId: e.employeeId, email: String(e.fields.RecipientEmail ?? "") })), targets.map((c) => c.id), recipients.testMailboxList)
      : null;
    const writable = mail ? targets.filter((c) => mail.assigned.has(c.id)) : targets;
    const next = writable.map((c) => {
      const input = reportInputFromCandidate(c, memberOf.get(c.id) ?? batch);
      const link = links.get(input.stdField)?.url;
      const model = buildReportModel(input);
      const rowLinks = { ResultPdfUrl: linkValueOrEmpty(pdfUrls.get(c.id)), MonitoUrl: linkValueOrEmpty(c.monitoUrl), ExplanationUrl: link ? explanationValue(link) : "" };
      const personalBody = personalBodyHtml(model, rowLinks);
      // 흐름은 PersonalBodyHtml을 그대로 보내므로 남은 자리는 응시자에게 그대로 나간다. 쓰기 전(첫 계획)에 막는다
      assertNoUnresolvedPlaceholders(`대상자 ${c.id}의 개인별 본문(PersonalBodyHtml)`, personalBody, []);
      const fields: Row = { Title: escapeHtml(c.name), RecipientEmail: mail ? mail.assigned.get(c.id) : c.email, ...rowLinks, PersonalBodyHtml: personalBody };
      noticeValues(model).forEach((v, k) => { fields[`Value${k + 1}`] = v; });
      return { employeeId: c.id, fields };
    });
    plannedIds = next.map((n) => n.employeeId);
    missing = { pdf: next.filter((n) => !n.fields.ResultPdfUrl).length, monito: next.filter((n) => !n.fields.MonitoUrl).length,
      explanation: next.filter((n) => !n.fields.ExplanationUrl).length };
    return { next, actions: planRecipients(noticeCode, existing, next), notWritten: targets.length - writable.length };
  };
  // 같은 회차의 다른 안내 건(전체 안내 ↔ 분야 안내, 분야 ↔ 분야, 분야 회차 ↔ 묶음)에 이 범위의 대상자가 이미 올라 있으면 쓰지 않는다. 한 사람이 같은 결과를 두 번 받는다.
  // 읽기만 하는 확인이라 위의 읽기 뒤, 목록에 쓰는 writeNotice 바로 앞에서 한다. 다른 안내 건을 읽지 못하거나 다 읽지 못해도 멈춘다
  const nameById = new Map(targets.map((c) => [c.id, c.name] as const));
  const blocked = overlapBlockReason(await spec.overlaps(targets.map((c) => c.id)), {
    ownLabel: spec.ownLabel, people: targets.length, labelOf: spec.labelOf, nameOf: (id) => nameById.get(id),
  });
  if (blocked) throw new Error(blocked);
  // 검수 확정 게이트 (검토 B#1·#7): 대상 전원 검수완료 · 공개 실행 확정 · 회차 확정을 SharePoint에서 다시 읽어 확인한다. 화면 값만 믿지 않는다
  // 결과지 PDF도 지금 검수 내용과 맞아야 한다(검토 B#2). 없거나 옛 PDF면 「링크 준비 중」으로 나가지 않게 여기서 멈춘다. 묶음이면 회차마다 보고, 한 회차라도 막히면 아무것도 쓰지 않는다
  for (const m of members) {
    try { await assertNoticeReady(m.batch.id, m.batch.activeRunId ?? "", gateTargetsOf(m), new Set(pdfByMember.get(m.batch.id)!.keys())); }
    catch (e) { if (!bundled) throw e; throw new Error(named(m.batch, errorMessage(e))); }
  }
  // 실제로 쓰기 시작하기 전에 어느 모드로 쓰는지 남기고(끝나지 않음), 다 쓰고 시험 열람 권한까지 끝나면 다시 남긴다(끝남). 실행 요청 · 재발송 준비는 끝난 기록의 모드가 지금 모드와 같아야 한다.
  // 기록은 회차(공개 실행)마다 이 안내 코드로 남긴다
  const runIdOf = (m: WriteMember) => m.batch.activeRunId ?? "";
  writing.add(noticeCode);
  try {
    let wrote = false;
    const beforeWrite = async () => {
      wrote = true;
      for (const m of members) await recordNoticeListMode(m.batch.id, runIdOf(m), noticeCode, testMode, recipients.version, false);
    };
    const result = await writeNotice(http, { noticeCode, noticeFields, planFor, onProgress, beforeWrite });
    // 테스트 모드: 목록에 쓴 결과지 중 시험 열람 계정이 아직 열 수 없는 폴더(운영 모드에서 만든 결과지)에 그 계정 읽기 권한을 더한다. 응시자 권한은 그대로
    if (testMode) {
      for (const m of members) {
        const items = plannedIds.flatMap((employeeId) => { const url = memberOf.get(employeeId) === m.batch ? pdfUrls.get(employeeId) : undefined; return url ? [{ employeeId, url }] : []; });
        try { await ensureTestGranteeAccess(m.batch.id, runIdOf(m), items, recipients.pdfTestGrantee); }
        catch (e) { throw new Error(`목록은 썼지만 ${bundled ? `${memberLabel(m.batch)} 회차의 ` : ""}시험 열람 계정에 결과지 권한을 더하지 못했습니다. 검증 · 승인 요청은 막힙니다. 원인을 고친 뒤 목록을 다시 쓰세요. 원인: ${e instanceof Error ? e.message : String(e)}`); }
      }
    }
    // 바뀐 것이 없고 마지막 기록이 같은 모드로 끝나 있으면 기록을 다시 남기지 않는다 (같은 선택을 다시 눌러도 목록이 바뀌지 않는다)
    for (const m of members) {
      const last = wrote ? null : await readNoticeListMode(m.batch.id, runIdOf(m), noticeCode);
      if (!(last?.complete && last.testMode === testMode)) await recordNoticeListMode(m.batch.id, runIdOf(m), noticeCode, testMode, recipients.version, true);
    }
    return { ...result, missingLinks: missing, schedule: outcomeOf(plan, decision), explanationSync };
  } finally {
    writing.delete(noticeCode);
  }
}

/** 지금 이 화면(브라우저)에서 한 번에 진행 중인 안내 건. 같은 안내 건에서 겹쳐 시작하지 않는다 (화면을 다시 그려도 남는다) */
const activeRuns = new Set<string>();
/** 지금 이 화면에서 목록을 쓰는 중인 안내 건 (모드 바꾸기를 막는다) */
const writing = new Set<string>();
export const isNoticeRunActive = (batch: BatchRound, scope: NoticeScope = ALL_SCOPE): boolean => activeRuns.has(noticeCodeOf(batch, scope));

export type SendForApprovalResult = { written: NoticeListsResult; outcome: RunOutcome };

/** 한 번 누름: 목록 쓰기 → 실행 요청 「검증 요청」 → 검증완료 확인 → 실행 요청 「테스트승인 요청」 → 승인 요청 확인.
 *  승인은 하지 않는다 (승인자가 Approvals에서 한다). 시작 전에 실행 요청이 이미 걸려 있거나 상태가 맞지 않으면 목록도 쓰지 않는다 (writeNotice가 막는다).
 *  목록 쓰기가 경고(쓰는 도중 흐름이 상태를 바꿈 등)와 함께 끝나면 실행 요청을 쓰지 않고 멈춘다 */
export async function sendNoticeForApproval(batch: BatchRound, candidates: CandidateRecord[], send: SendSelection,
  hooks: SendHooks = {}, scope: NoticeScope = ALL_SCOPE): Promise<SendForApprovalResult> {
  return sendFor(noticeCodeOf(batch, scope), [batch], () => writeNoticeLists(batch, candidates, send, hooks.onProgress, scope), hooks);
}

export type SendHooks = RunHooks & { onWritten?: (r: NoticeListsResult) => void; onProgress?: (done: number, total: number) => void };

/** 목록 쓰기(write) → 검증 요청 → 테스트승인 요청. batches는 이 안내 건을 쓴 모드 기록이 있는 회차들 (묶음이면 담은 회차 전부) */
async function sendFor(noticeCode: string, batches: readonly BatchRound[], write: () => Promise<NoticeListsResult>, hooks: SendHooks): Promise<SendForApprovalResult> {
  if (activeRuns.has(noticeCode)) throw new Error("이 안내 건은 이 화면에서 이미 진행 중입니다");
  activeRuns.add(noticeCode);
  try {
    hooks.onStep?.("writing");
    const written = await write();
    hooks.onWritten?.(written);
    if (written.conflicts) return { written, outcome: { kind: "blocked", reason: `흐름이 먼저 바꿔 대상자 ${written.conflicts}명을 쓰지 못해 검증 요청을 쓰지 않았습니다. 상태를 다시 읽고 다시 하세요` } };
    if (written.warning) return { written, outcome: { kind: "blocked", reason: `목록 쓰기에 경고가 있어 검증 요청을 쓰지 않았습니다: ${written.warning}` } };
    // 실행 요청을 쓸 때마다: 설정을 다시 읽어(못 읽으면 멈춤) 이 안내 건을 다 쓴 모드와 지금 모드가 같은지 본다. 묶음이면 담은 회차마다 본다
    const beforeRequest = async () => {
      const { testMode } = await loadNoticeRecipients();
      for (const b of batches) {
        const refused = writtenModeBlockReason(await readNoticeListMode(b.id, b.activeRunId ?? "", noticeCode), testMode);
        if (refused) return batches.length > 1 ? `${memberLabel(b)} 회차: ${refused}` : refused;
      }
      return null;
    };
    return { written, outcome: await runValidationAndApproval(http, noticeCode, { ...hooks, beforeRequest }) };
  } finally {
    activeRuns.delete(noticeCode);
  }
}

// ───── 여러 분야 묶음 안내 (J112) ─────
// 같은 연·차수의 분야 회차 여러 개(화면이 이미 읽어 둔 회차와 응시자)를 결과안내 1행 + 대상자 행으로 쓴다. 흐름은 안내 코드 하나로 돌므로 바꾸지 않는다.
// 회차마다 지키는 것은 writeMembers가 회차마다 본다. 한 회차라도 막히면 아무것도 쓰지 않는다

/** 묶음에 넣는 분야 회차 하나와 그 회차 응시자 전원 */
export interface BundleMember { batch: BatchRound; candidates: readonly CandidateRecord[] }

/** 묶음 안내 코드 (domain/noticeScope.ts bundleNoticeCode). 같은 회차들이면 고른 순서와 관계없이 같다. 묶을 수 없으면 던진다 */
export const bundleCodeOf = (members: readonly { batch: BatchRound }[]): string => bundleNoticeCode(members.map((m) => m.batch.id));

/** 발송 방식을 고르는 화면용 읽기 전용. 묶음 안내 건의 결과안내 행 상태 · 예약 시각 */
export const loadBundleSchedule = (members: readonly { batch: BatchRound }[]) => readNoticeSchedule(http, bundleCodeOf(members));

/** 묶음 대상자(targetIds)가 자기 분야 회차를 다루는 다른 안내 건(그 회차의 전체 · 분야 안내, 그 회차를 담은 다른 묶음 안내)에 이미 올라 있는지 읽는다 (읽기만 한다).
 *  사람마다 그 사람이 속한 담은 회차 기준으로만 본다. 다른 분야 회차의 안내 건에 같은 사람이 있는 것은 두 분야 응시자의 다른 분야 메일이라 겹침이 아니다 (J117).
 *  담은 회차의 전체 안내 코드는 결과안내 행이 없어도 본다. 하나라도 읽지 못하면 던진다 */
export async function loadBundleOverlaps(members: readonly BundleMember[], targetIds: readonly string[]): Promise<OverlapCheck> {
  const own = bundleCodeOf(members);
  const roundKey = parseBundleCode(own)!.roundKey;
  const round = await readRoundKeyCodes(http, roundKey);
  const codes = [...new Set([...members.map((m) => baseNoticeCode(m.batch)), ...round.codes])].filter((code) => code !== own);
  const recipients = await readRoundRecipientRows(http, codes);
  const targets = new Set(targetIds);
  const overlaps = members.flatMap((m) => {
    const base = baseNoticeCode(m.batch);
    const covers = new Set(codes.filter((code) => isRoundNoticeCode(code, base) || bundleIncludes(code, m.batch.id)));
    const ids = m.candidates.map((c) => c.id).filter((id) => targets.has(id));
    return findOverlaps(ids, own, recipients.rows.filter((r) => r.noticeCode !== undefined && covers.has(r.noticeCode)));
  });
  return { overlaps, incomplete: round.truncated || recipients.truncated };
}

/** 묶음 겹침 이유에서 다른 안내 건 코드 → 화면 이름: 「묶음: PM · QA」 · 「SW(BA) 분야 회차」 */
const roundKeyLabel = (code: string): string => scopeLabel(code, "");
/** 대상자 행 RecipientKey(한 줄 텍스트, backend/provision_notice_lists.js MaxLength 255) 최대 길이 */
const RECIPIENT_KEY_MAX = 255;

/** 요청을 하나도 보내기 전에 묶을 수 있는지 본다: 같은 회차 두 번 · 연도·차수가 키와 다른 회차 · 응시자 없는 회차 · 두 회차에 함께 있는 사람 · 대상자 행 키 길이 */
function bundleSpec(members: readonly BundleMember[]): WriteSpec {
  if (new Set(members.map((m) => m.batch.id)).size !== members.length) throw new Error("같은 분야 회차를 묶음에 두 번 넣었습니다. 아무것도 쓰지 않았습니다");
  const noticeCode = bundleCodeOf(members);
  for (const m of members) {
    const key = roundKeyOfBatch(m.batch);
    if (key.standalone || key.mismatch) throw new Error(`${memberLabel(m.batch)} 회차(${m.batch.id})의 연도·차수가 회차 키와 맞지 않아 묶을 수 없습니다. 아무것도 쓰지 않았습니다`);
    if (!m.candidates.length) throw new Error(`${memberLabel(m.batch)} 회차에 응시자가 없어(또는 아직 읽지 않아) 묶을 수 없습니다. 아무것도 쓰지 않았습니다`);
  }
  const owner = new Map<string, BatchRound>();
  const twice: string[] = [];
  for (const m of members) for (const c of m.candidates) {
    const first = owner.get(c.id);
    if (first && first !== m.batch) twice.push(`${c.name || c.id}(${memberLabel(first)} · ${memberLabel(m.batch)})`);
    else owner.set(c.id, m.batch);
  }
  if (twice.length) throw new Error(`묶은 회차 두 곳에 함께 있는 사람 ${twice.length}명(${twice.slice(0, 5).join(", ")}${twice.length > 5 ? ` 외 ${twice.length - 5}명` : ""})이 있어 아무것도 쓰지 않았습니다. 한 안내 건에 같은 사람을 두 번 쓸 수 없습니다. 두 분야 응시자는 분야마다 결과 메일을 따로 받아야 하니, 겹치는 회차 중 하나를 빼고 묶은 뒤 뺀 회차는 따로 보내세요 (분야별로 한 통씩)`);
  const longest = Math.max(...members.flatMap((m) => m.candidates.map((c) => c.id.length)));
  if (noticeCode.length + 1 + longest > RECIPIENT_KEY_MAX) throw new Error(`묶음 안내 코드가 길어 대상자 행 키(안내코드|사번)가 ${RECIPIENT_KEY_MAX}자를 넘습니다. 묶는 회차 수를 줄여 나눠서 묶으세요`);
  return {
    noticeCode, title: bundleTitle(noticeCode), ownLabel: bundleName(noticeCode),
    members: members.map((m) => ({ batch: m.batch, targets: [...m.candidates] })),
    overlaps: (ids) => loadBundleOverlaps(members, ids), labelOf: roundKeyLabel,
  };
}

/** 묶음 안내 목록 쓰기. 담은 회차 응시자 전원을 묶음 안내 코드 하나로 쓴다. send는 writeNoticeLists와 같다 */
export async function writeBundleNoticeLists(members: readonly BundleMember[], send: SendSelection, onProgress?: (done: number, total: number) => void): Promise<NoticeListsResult> {
  const picked = resolveSendChoice(send?.choice, Date.now(), send?.seenScheduledAt);
  if (!picked.ok) throw new Error(picked.reason);
  return writeMembers(picked.plan, send, bundleSpec(members), onProgress);
}

/** 묶음 안내 한 번 누름: 목록 쓰기 → 검증 요청 → 테스트승인 요청 (sendNoticeForApproval과 같다) */
export async function sendBundleForApproval(members: readonly BundleMember[], send: SendSelection, hooks: SendHooks = {}): Promise<SendForApprovalResult> {
  return sendFor(bundleCodeOf(members), members.map((m) => m.batch), () => writeBundleNoticeLists(members, send, hooks.onProgress), hooks);
}

/** 이 묶음 안내 건이 이 화면에서 진행 중인가. 묶을 수 없는 선택이면 false */
export const isBundleRunActive = (members: readonly { batch: BatchRound }[]): boolean => {
  try { return activeRuns.has(bundleCodeOf(members)); } catch { return false; }
};

/** 모드를 바꿔도 되는지 읽어 확인한다: 이 화면에서 진행 중인 안내 건 + 결과안내 전체의 상태 · 실행 요청. 다 읽지 못하면 막는 이유로 넣는다 */
export async function loadModeSwitchBlockers(): Promise<string[]> {
  const page = await http({ method: "GET", uri: `_api/web/lists/getbytitle('${NOTICE_TITLE}')/items?$select=NoticeCode,NoticeStatus,RunRequest,Modified&$top=5000`,
    headers: { Accept: "application/json;odata=minimalmetadata" } });
  const text = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));
  const rows: NoticeRowState[] = ((page.value ?? []) as Row[]).map((r) => ({ code: text(r.NoticeCode), status: text(r.NoticeStatus), runRequest: text(r.RunRequest), modified: text(r.Modified) }));
  return modeSwitchBlockers(rows, [...new Set([...activeRuns, ...writing])], Date.now(), Boolean(page["odata.nextLink"] ?? page["@odata.nextLink"]));
}

/** 「관리」 탭 메일 수신자 설정 저장. 테스트 모드를 바꾸면 끝나지 않은 메일 안내가 없는지 저장 직전에 확인한다 (data/sharepoint.ts saveNoticeRecipients) */
export const saveNoticeSettings = (next: NoticeRecipients, note: string, baseVersion: number) =>
  saveNoticeRecipients(next, note, baseVersion, { modeSwitchCheck: loadModeSwitchBlockers });
