import { getClient, type IOperationResult } from "@microsoft/managed-apps/data";
import { getUser } from "@microsoft/managed-apps/auth";
import dataSources from "../../generated/dataSources";
import { SharePointService } from "../../generated/services/SharePointService";
import type { SharePointHttpRequestBodyParameters } from "../../generated/models/SharePointModel";
import type { AgentLog, BatchRound, CandidateRecord, DataSourceItem, Grade, QuestionStat } from "./store";
import { rawBundleParts, sourceBundleParts } from "./sourceBundle";
import { applyFileDiagnostic, parseFileDiagnostic, parseFileResults } from "./artifactResults";
import { CHUNK_MANIFEST_NAME, createResultReader, responseJson, type ResultFileReaders } from "./resultChunks";
import { RESULT_INDEX_NAME } from "./resultIndex";
import { assertPdfBytes, PDF_TEMPLATE_VERSION, reportSourceText, type PdfSource, type SavedPdf } from "./reportPdfPolicy";
import { parseReview, reviewReasons, saveTextMessage, saveTextProblems, type ReviewReason } from "./reviewPolicy";
import { DEFAULT_RULES, RULES_FILE, describeRuleChanges, rulesFileText, nonVibeWeightProblems, rulesSaveRefusal, validateRules, vibeWeightProblems, type RulesRecord, type ScoreRules } from "./rules";
import { readXlsxHeaders } from "./xlsxHeaders";
import { PDF_OWNER_ROOT, READ_ROLE, isReservedEmailDomain, latestPdfUrls, ownerFolder, pdfFolderClash, pdfFolderClashText, pdfGrantTarget, personPdfFolder, type PdfCurrent } from "./pdfSharing";
import { APPROVER, LIBRARY_ID, NOTICE_TEST_MODE, PDF_TEST_GRANTEE, PRODUCTION_TEST_RECIPIENT, SENDER_MAILBOX, SITE_URL, TEST_MAILBOXES } from "./environment";
import {
  RECIPIENTS_FOLDER, describeRecipientChanges, effectiveRecipients, knownTestMailboxes, normalizeRecipients, parseRecipientsFile, recipientProblems,
  recipientsFileName, recipientsFileText, recipientsFileVersion, recipientsSaveRefusal,
  type EffectiveRecipients, type NoticeRecipients, type NoticeRecipientsRecord,
} from "../domain/noticeRecipients";
import { stripBin, type SourceFileInfo } from "../domain/sourceBoard";
import { sendWithRetry } from "../domain/httpRetry";
import { throttleSignal } from "../domain/throttleSignal";
import { UNSORTED_FOLDER, type InboxIndex, type InboxReading, type InboxRound } from "../domain/intakeInbox";
import { CONFIRMED_BATCH_STATUS, PREVIOUS_RESULT_FROM_YEAR, isConfirmed, withPreviousYear, type PreviousBatchResults, type PreviousResult } from "../domain/previousResult";
import { parseNotTaken, type NotTakenPerson } from "../domain/notTaken";
import { questionCorrectRate } from "../domain/scoreDisplay.ts";
import { batchKey as buildBatchKey, isBatchKey, isRoundNumber, type RoundNumber } from "../domain/intakeKeys";
import { ACTIVE_RUN_STATUSES, activeRunsOf, type ActiveRuns } from "../domain/intakeActiveRuns";
import type { ListStore } from "../engine/run/listStore.ts";
import { mixingConflicts, mixingMessage } from "../domain/batchMixing";
import { SnapshotMovedError, readStable } from "../domain/snapshotRetry";
import { rememberReviewReasons } from "./roundSummary";
import { MONITO_LINKS_CODE, applyMonitoLinks, latestMonitoLinksFile, mergeStoredLinks, parseMonitoLinksFile, type MonitoLinksFile } from "../domain/monitoLinkReplace";
import { createSharedRead } from "../domain/sharedRead";
import { noticeGateReason, type NoticeGateTarget } from "../domain/noticeGate";
import { STALE_VIBE_PDF_BLOCK, staleVibeScore } from "../domain/vibeFields";
import { MODE_READ_ERROR, missingTestGrants, modeSwitchBlockedText, modeSwitchProblems, pdfMadeInTestMode, pdfOwnerFolderOfUrl, pdfUsableIn, publishNoticeMode, type WrittenMode } from "../domain/noticeMode";
import {
  describeExceptionChanges, judgingExceptionsFileName, judgingExceptionsFileText, judgingExceptionsFileVersion, judgingSaveRefusal, judgingSettingsOf,
  parseEmployeeNoList, parseJudgingExceptionsFile, publishJudgingSettings, type JudgingExceptionsRecord,
} from "../domain/judgingExceptions";
import type { JudgingSettings } from "../domain/caseJudging";
import {
  DEFAULT_DASHBOARD_EXCLUDED_EMPLOYEE_NOS, dashboardExcludedFileName, dashboardExcludedFileText, dashboardExcludedFileVersion, dashboardExcludedSaveRefusal,
  dashboardExclusionsOf, dashboardExclusionsOnError, parseDashboardExcludedFile, publishDashboardExclusions, type DashboardExcludedRecord, type DashboardExclusions,
} from "../domain/dashboard/excludedEmployees";
import {
  DEFAULT_DASHBOARD_THRESHOLDS, dashboardThresholdsFileName, dashboardThresholdsFileText, dashboardThresholdsFileVersion, dashboardThresholdsOf,
  dashboardThresholdsOnError, dashboardThresholdsSaveRefusal, describeThresholdChanges, parseDashboardThresholdsFile, processingThresholdsOf,
  processingThresholdsOnError, publishDashboardThresholds, thresholdProblems, type DashboardThresholdValues, type DashboardThresholds,
  type DashboardThresholdsRecord, type ProcessingThresholds,
} from "../domain/dashboard/dashboardThresholds";
export const SITE = SITE_URL;
const SITE_PATH = new URL(SITE).pathname;
export const ROOT = `${SITE_PATH}/CONTOSO`;
export const CRITERIA = "DEMO-NOT-CUSTOMER-APPROVED-v1";
export const MAX_SOURCE_BYTES = 10_000_000;
const libraryId = LIBRARY_ID;
const client = getClient(dataSources);
export type Row = Record<string, unknown>;
export type RunStatus = "Uploaded" | "Queued" | "Running" | "CancelRequested" | "Cancelled" | "AwaitingReview" | "Completed" | "Failed";
export interface Run {
  id: number; runId: string; status: RunStatus; step: number; error: string; manifest: SourceFile[];
  createdAt?: string; startedAt?: string; finishedAt?: string;
  workflowRunId?: string;
  resultStorageVersion?: "files-v1";
}
export interface SourceFile {
  fileName: string; serverRelativePath: string; sha256: string; size: number; id: string;
}
interface Diagnostic {
  employeeId: string; summary: string; strengths: string[]; weaknesses: string[];
  skills: { title: string; comment: string; evidenceQuestionKeys: string[] }[];
}
export interface Snapshot {
  batch: BatchRound; run: Run | null; candidates: CandidateRecord[];
  sources: DataSourceItem[]; questions: QuestionStat[]; logs: AgentLog[];
  diagnosticVersions?: Record<string, string>;
  reviewReasons?: Record<string, ReviewReason[]>;
  rulesVersion?: number | null;
  /** 2027년 이후 회차에서 직전년도 확정 결과를 읽지 못한 사유. 있으면 `candidates`의 `yearlyTrend`에 직전년도 점수가 빠져 있을 수 있다.
   *  직전년도 확정 회차가 없거나 아직 확정 전이거나 응시자가 없는 것은 오류가 아니라서 여기에 담지 않는다 */
  previousYearWarnings?: string[];
  /** 활성 실행의 normalized.json이 넘긴 미응시자(신청 X · 신청했지만 결과 없음). 대시보드 응시율의 분모에만 쓰고 후보(candidates)에는 섞지 않는다.
   *  키가 없거나 비어 있으면 이 속성이 없다 (= 응시자만 대상) */
  notTaken?: NotTakenPerson[];
  /** notTaken에서 읽지 못한 항목이 있으면 그 사유. 조용히 빼면 응시율이 실제보다 높게 나오므로 대시보드가 경고로 보여 준다 */
  notTakenIssues?: string[];
  /** J110 「정오답 링크 파일 바꾸기」로 사람별 Monito 링크를 바꾼 기록(가장 최근 것). candidates의 monitoUrl은 이미 이 값으로 바뀌어 있다 */
  monitoLinks?: { file: string; savedAt: string; savedBy: string; count: number; sources: { name: string; sha256: string }[] };
}
export function object(value: unknown, label = "응답"): Row {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label}: 지원하지 않는 객체 형식`);
  return value as Row;
}
export function text(value: unknown, label: string): string {
  if (typeof value !== "string") throw new Error(`${label}: 문자열 누락`);
  return value;
}
function number(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${label}: 숫자 누락`);
  return value;
}
function array(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${label}: 배열 누락`);
  return value;
}
function strings(value: unknown, label: string): string[] {
  return array(value, label).map(v => text(v, label));
}
function json(value: unknown, label: string): unknown {
  try { return JSON.parse(text(value, label)); }
  catch (error) { throw new Error(`${label}: ${errorMessage(error)}`); }
}

export function errorMessage(error: unknown): string {
  // 다른 모듈(실행 영역)에서 만든 Error도 메시지만 보이게 instanceof 대신 message로 본다
  return error && typeof (error as { message?: unknown }).message === "string" ? (error as Error).message : String(error);
}
function result<T>(value: IOperationResult<T>, label: string): T {
  if (!value.success) throw new Error(`${label}: ${value.error?.message ?? "커넥터 요청 실패"}`);
  return value.data;
}
function dynamic(value: unknown): Row {
  const row = object(value);
  return row.dynamicProperties === undefined ? row : { ...row, ...object(row.dynamicProperties, "dynamicProperties") };
}
export function scopedUri(uri: string): string {
  const url = new URL(uri, `${SITE}/`);
  if (url.origin !== new URL(SITE).origin || !url.pathname.startsWith(`${new URL(SITE).pathname}/_api/`) || url.username || url.password || url.hash) {
    throw new Error("SharePoint 페이지 링크가 허용된 사이트 API 범위를 벗어났습니다.");
  }
  return `${url.pathname.slice(new URL(SITE).pathname.length + 1)}${url.search}`;
}
function body(value: unknown): Row {
  let parsed = typeof value === "string" ? json(value, "HTTP JSON") : value;
  const envelope = object(parsed, "SharePoint HTTP 응답");
  if ("statusCode" in envelope) {
    const status = number(envelope.statusCode, "HTTP statusCode");
    if (status < 200 || status >= 300) throw new Error(`SharePoint HTTP ${status}: ${JSON.stringify(envelope.body)}`);
  }
  if ("body" in envelope) parsed = typeof envelope.body === "string" ? json(envelope.body, "HTTP body") : envelope.body;
  const unwrapped = object(parsed, "SharePoint HTTP body");
  return "d" in unwrapped ? object(unwrapped.d, "OData d") : unwrapped;
}
/** 조절(429)·일시 불가(503)면 다시 보내도 되는 요청만 기다렸다 다시 보낸다 (domain/httpRetry.ts) */
async function http(parameters: SharePointHttpRequestBodyParameters): Promise<unknown> {
  const scoped = { ...parameters, uri: scopedUri(parameters.uri) };
  const response = await sendWithRetry(scoped, () => client.executeAsync<{ dataset: string; parameters: SharePointHttpRequestBodyParameters }, unknown>({
    connectorOperation: { tableName: "sharepointonline", operationName: "HttpRequest", parameters: { dataset: SITE, parameters: scoped } },
  }), { onThrottle: () => throttleSignal.report("sharepoint") });
  return result(response, "SharePoint HTTP");
}
const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;
const itemsUri = (list: string) => `_api/web/lists/getbytitle('${list}')/items`;
export async function readRows(list: string, filter = "", select?: readonly string[]): Promise<Row[]> {
  if (!/^CONTOSO_[A-Za-z]+$/.test(list)) throw new Error("허용되지 않는 목록");
  let uri = `${itemsUri(list)}?$top=1000${filter ? `&$filter=${encodeURIComponent(filter)}` : ""}${select?.length ? `&$select=${select.map(encodeURIComponent).join(",")}` : ""}`;
  const seen = new Set<string>();
  const rows: Row[] = [];
  while (uri) {
    uri = scopedUri(uri);
    if (seen.has(uri)) throw new Error("SharePoint 페이지 링크 순환");
    seen.add(uri);
    const page = body(await http({ method: "GET", uri, headers: { Accept: "application/json;odata=minimalmetadata" } }));
    rows.push(...array(page.value ?? page.results, `${list} 페이지`).map(dynamic));
    const next = page["@odata.nextLink"] ?? page["odata.nextLink"] ?? page.__next;
    uri = next === undefined || next === null ? "" : scopedUri(text(next, "다음 페이지"));
  }
  return rows;
}
function only(rows: Row[], label: string): Row {
  if (rows.length !== 1) throw new Error(`${label}: 정확히 한 행이 필요합니다 (${rows.length}건)`);
  return rows[0];
}
function id(row: Row): number { return number(row.Id ?? row.ID, "항목 ID"); }
function etag(row: Row): string {
  const tag = row["@odata.etag"] ?? row["odata.etag"] ?? (row.__metadata ? object(row.__metadata).etag : undefined);
  return text(tag, "동시성 ETag");
}
async function merge(list: string, row: Row, fields: Row) {
  const response = await http({ method: "POST", uri: `${itemsUri(list)}(${id(row)})`,
    headers: { Accept: "application/json;odata=nometadata", "Content-Type": "application/json;odata=nometadata",
      "IF-MATCH": etag(row), "X-HTTP-Method": "MERGE" }, body: JSON.stringify(fields) });
  assertWritten(response, "갱신");
}
/** 행 하나를 지운다. 읽은 뒤 바뀐 행은 지우지 않는다(IF-MATCH) */
async function removeRow(list: string, row: Row) {
  const response = await http({ method: "POST", uri: `${itemsUri(list)}(${id(row)})`,
    headers: { Accept: "application/json;odata=nometadata", "IF-MATCH": etag(row), "X-HTTP-Method": "DELETE" } });
  assertWritten(response, "삭제");
}
function assertWritten(response: unknown, label: string) {
  if (response !== undefined && response !== null && response !== "") {
    const envelope = object(typeof response === "string" ? json(response, `${label} 응답`) : response, `${label} 응답`);
    if (envelope.statusCode === undefined) throw new Error(`지원하지 않는 ${label} 응답 형식: HTTP statusCode 누락`);
    if (number(envelope.statusCode, `${label} statusCode`) < 200 || number(envelope.statusCode, `${label} statusCode`) >= 300) {
      throw new Error(`${label} 실패: ${JSON.stringify(envelope)}`);
    }
  }
}
async function post(list: string, fields: Row): Promise<Row> {
  return body(await http({ method: "POST", uri: itemsUri(list),
    headers: { Accept: "application/json;odata=minimalmetadata", "Content-Type": "application/json;odata=nometadata" },
    body: JSON.stringify(fields) }));
}
async function batchRow(key: string) { return only(await readRows("CONTOSO_Batches", `Title eq ${literal(key)}`), "회차"); }
async function runRow(runId: string) { return only(await readRows("CONTOSO_Runs", `Title eq ${literal(runId)}`), "실행"); }
function batch(row: Row): BatchRound {
  const key = text(row.Title, "BatchKey");
  const round = number(row.Round, "Round");
  if (!isRoundNumber(round)) throw new Error("지원하지 않는 회차");
  return { id: key, year: number(row.Year, "Year"), round,
    examDate: typeof row.ExamDate === "string" ? row.ExamDate.slice(0, 10) : "미설정",
    status: text(row.Status, `회차 ${key} Status`),
    totalCandidates: 0, activeRunId: typeof row.ActiveRunId === "string" ? row.ActiveRunId : "",
    pendingRunId: typeof row.PendingRunId === "string" ? row.PendingRunId : "" };
}
export async function loadBatches() { return (await readRows("CONTOSO_Batches")).map(batch); }
/** 처리 중이거나 검수를 기다리는 실행이 있는 분야(회차 키). 앱 없이 흐름이 만든 실행도 같은 목록에 있으므로 이 앱의 회차 목록이 낡았어도 알 수 있다. 읽기만 한다 */
export async function loadActiveRuns(): Promise<ActiveRuns> {
  const rows = await readRows("CONTOSO_Runs", ACTIVE_RUN_STATUSES.map(status => `Status eq ${literal(status)}`).join(" or "));
  return activeRunsOf(rows.map(row => ({ key: text(row.BatchKey, "실행의 회차 키"), status: text(row.Status, "Run Status") })));
}
// 처리 스킬(process_inputs.py)도 응시일 연도 = 시행 연도를 요구한다. 개설 창의 시험일 기본값(2030-05-15)은 연도를 바꿔도 따라오지 않아 월·일만 고치면 2030이 남는다.
export function examDateYearProblem(year: number, examDate: string): string {
  const date = new Date(examDate.replaceAll(".", "-"));
  if (!Number.isFinite(date.getTime()) || !Number.isInteger(year) || year < 2000 || year > 9999) return "";
  const examYear = date.getUTCFullYear();
  return examYear === year ? "" : `시험일의 연도(${examYear})가 시행 연도(${year})와 다릅니다.`;
}
/** field를 주면 「연도-차수-분야」 키(원본 확인 흐름), 없으면 옛 키 「연도-차수」. Year · Round 열은 키와 같은 값을 그대로 적는다.
 *  examDateUnset은 원본 그대로 방식(J60)에서만 쓴다: 시험일은 사람이 적지 않고 스킬이 원본에서 정하므로 ExamDate 열을 비워 둔다(분야 키일 때만) */
export async function createBatch(year: number, round: RoundNumber, examDate: string, field?: { std: string; online: boolean }, options: { examDateUnset?: boolean } = {}) {
  if (!Number.isInteger(year) || year < 2000 || year > 9999) throw new Error("시행 연도를 확인하세요.");
  const unset = !!options.examDateUnset && !!field && !examDate;
  let stamped: string | undefined;
  if (!unset) {
    const date = new Date(examDate.replaceAll(".", "-"));
    if (!Number.isFinite(date.getTime())) throw new Error("유효한 시험일이 필요합니다.");
    const mismatch = examDateYearProblem(year, examDate);
    if (mismatch) throw new Error(`${mismatch} 시험일을 확인하세요.`);
    stamped = date.toISOString();
  }
  const key = field ? buildBatchKey(year, round, field.std, field.online) : buildBatchKey(year, round);
  if ((await readRows("CONTOSO_Batches", `Title eq ${literal(key)}`)).length) throw new Error("이미 존재하는 회차입니다.");
  // 옛 키(2027-1)와 분야 키(2027-1-SW_WEB)가 같은 연도·차수에 섞이면 안내 코드 접두사가 겹쳐 분야 회차가 옛 회차의 분야 안내로 읽힌다.
  // 단, 실행·결과가 전혀 없는 빈 일반 회차(「+ 회차 개설」로 만들고 쓰지 않은 것)는 읽힐 안내가 없어 충돌로 보지 않는다(domain/batchMixing.ts)
  const bare = buildBatchKey(year, round);
  const conflicts = await mixingConflicts(bare, !!field, {
    bareRows: () => readRows("CONTOSO_Batches", `Title eq ${literal(bare)}`),
    fieldRows: () => readRows("CONTOSO_Batches", `startswith(Title,${literal(`${bare}-`)})`),
    runCount: async batchKey => (await readRows("CONTOSO_Runs", `BatchKey eq ${literal(batchKey)}`)).length,
  });
  if (conflicts.length) throw new Error(mixingMessage(!!field, conflicts));
  await post("CONTOSO_Batches", { Title: key, Year: year, Round: round, ...(stamped ? { ExamDate: stamped } : {}), Status: "Empty", CriteriaVersion: CRITERIA });
  return batch(await batchRow(key));
}
function manifest(value: unknown): SourceFile[] {
  if (value === "" || value == null) return [];
  return array(json(value, "SourceManifest"), "SourceManifest").map(v => {
    const file = object(v);
    const path = text(file.serverRelativePath, "serverRelativePath");
    if (!path.startsWith(`${ROOT}/`)) throw new Error("원본 경로가 CONTOSO 라이브러리 외부입니다.");
    // 시작 흐름은 지문(SHA256)을 계산할 수 없어 항목에 적지 않는다(D2). 없으면 빈 값으로 읽고, 있으면 문자열이어야 한다
    return { fileName: text(file.fileName, "fileName"), serverRelativePath: path, sha256: file.sha256 == null ? "" : text(file.sha256, "sha256"),
      size: number(file.size, "size"), id: text(file.id, "file id") };
  });
}
function run(row: Row): Run {
  const status = text(row.Status, "Run Status");
  if (!["Uploaded", "Queued", "Running", "CancelRequested", "Cancelled", "AwaitingReview", "Completed", "Failed"].includes(status)) throw new Error(`지원하지 않는 실행 상태: ${status}`);
  if (row.ResultStorageVersion && row.ResultStorageVersion !== "files-v1") throw new Error("지원하지 않는 결과 저장 버전");
  return { id: id(row), runId: text(row.Title, "RunId"), status: status as RunStatus,
    step: number(row.Step, "Step"), error: typeof row.RunError === "string" ? row.RunError : "", manifest: manifest(row.SourceManifest),
    createdAt: timestamp(row.Created, "Created"), startedAt: timestamp(row.StartedAt, "StartedAt"), finishedAt: timestamp(row.FinishedAt, "FinishedAt"),
    workflowRunId: typeof row.WorkflowRunId === "string" && row.WorkflowRunId ? row.WorkflowRunId : undefined,
    resultStorageVersion: row.ResultStorageVersion === "files-v1" ? "files-v1" : undefined };
}
function timestamp(value: unknown, label: string): string | undefined {
  if (value == null || value === "") return undefined;
  const date = text(value, label);
  if (!Number.isFinite(Date.parse(date))) throw new Error(`${label}: 유효하지 않은 서버 시각`);
  return date;
}
async function sha256(bytes: ArrayBuffer): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), b => b.toString(16).padStart(2, "0")).join("");
}
const RULES_DIR = `${ROOT}/_rules`;
interface RulesFile extends ScoreRules { savedBy: string; savedAt: string; note: string }
function parseRulesFile(value: unknown): RulesRecord {
  const row = object(value, "규칙 파일") as Row;
  const gradeCuts = object(row.gradeCuts, "gradeCuts"), weights = object(row.weights, "weights");
  const rules: ScoreRules = {
    rulesVersion: number(row.rulesVersion, "rulesVersion"),
    gradeCuts: { Expert: number(gradeCuts.Expert, "Expert"), Advanced: number(gradeCuts.Advanced, "Advanced"), Basic: number(gradeCuts.Basic, "Basic") },
    weights: Object.fromEntries(Object.entries(weights).map(([name, weight]) => [name, number(weight, `${name} 가중치`)])),
    certificateBonus: number(row.certificateBonus, "certificateBonus"), scoreCap: number(row.scoreCap, "scoreCap"),
    retentionYears: number(row.retentionYears, "retentionYears"),
  };
  if (validateRules(rules).length || !Number.isInteger(rules.rulesVersion) || rules.rulesVersion < 1) throw new Error("저장된 규칙이 유효하지 않습니다.");
  return { rules, savedBy: text(row.savedBy, "savedBy"), savedAt: text(row.savedAt, "savedAt"), note: typeof row.note === "string" ? row.note : "" };
}
async function readJsonFile(path: string, label: string): Promise<unknown> {
  // 파일 내용은 octet-stream이라 연결 도구가 base64 껍질({"$content"})로 줄 수 있다. 결과 파일과 같은 풀이를 쓴다
  return responseJson(await http({ method: "GET",
    uri: `_api/web/GetFileByServerRelativePath(decodedurl=${literal(path)})/$value`, headers: { Accept: "application/json" } }), label);
}
// Newest first. A missing folder means no rules were ever saved, so defaults apply.
export async function loadRulesHistory(): Promise<RulesRecord[]> {
  let names: string[];
  try {
    const page = body(await http({ method: "GET",
      uri: `_api/web/GetFolderByServerRelativePath(decodedurl=${literal(RULES_DIR)})/Files?$select=Name`,
      headers: { Accept: "application/json;odata=minimalmetadata" } }));
    names = array(page.value ?? page.results, "규칙 파일 목록").map(row => text(object(row).Name, "규칙 파일명"));
  } catch (error) {
    if (/404|does not exist|존재하지/i.test(errorMessage(error))) return [];
    throw error;
  }
  const versions = names.map(name => /^rules-v(\d+)\.json$/.exec(name)).filter((m): m is RegExpExecArray => !!m).map(m => Number(m[1]));
  const records = await Promise.all(versions.map(async version => {
    const record = parseRulesFile(await readJsonFile(`${RULES_DIR}/rules-v${version}.json`, `규칙 v${version}`));
    if (record.rules.rulesVersion !== version) throw new Error(`규칙 파일 v${version}의 버전 값이 일치하지 않습니다.`);
    return record;
  }));
  return records.sort((a, b) => b.rules.rulesVersion - a.rules.rulesVersion);
}
export async function saveRules(next: Omit<ScoreRules, "rulesVersion">, note: string, baseVersion: number): Promise<RulesRecord> {
  const user = await getUser();
  if (!user.objectId?.trim() || !user.tenantId?.trim()) throw new Error("실제 변경자 인증 ID를 확인할 수 없어 저장하지 않았습니다.");
  if (!note.trim()) throw new Error("변경 사유를 입력하세요.");
  const history = await loadRulesHistory();
  const latest = history[0]?.rules ?? DEFAULT_RULES;
  if (latest.rulesVersion !== baseVersion) throw new Error("다른 사용자가 먼저 규칙을 변경했습니다. 새로고침 후 다시 시도하세요.");
  const rules: ScoreRules = { ...next, rulesVersion: latest.rulesVersion + 1 };
  const errors = validateRules(rules);
  if (errors.length) throw new Error(errors[0]);
  const fullVibe = vibeWeightProblems(rules);
  if (fullVibe.length) throw new Error(`바이브 대상 직무(${fullVibe.join(", ")})의 본진단 가중치가 1(100%)입니다. 0.8로 고친 뒤 저장하세요.`);
  const reducedNonVibe = nonVibeWeightProblems(rules);
  if (reducedNonVibe.length) throw new Error(`바이브 대상이 아닌 직무(${reducedNonVibe.join(", ")})의 본진단 가중치가 1(100%)이 아닙니다. 1로 고친 뒤 저장하세요.`);
  const refusal = rulesSaveRefusal(history.length > 0, describeRuleChanges(latest, rules));
  if (refusal) throw new Error(refusal);
  const file: RulesFile = { ...rules, savedBy: `${user.tenantId}:${user.objectId}`, savedAt: new Date().toISOString(), note: note.trim() };
  if (!history.length) {
    try { result(await SharePointService.CreateNewFolder(SITE, libraryId, { path: "_rules" }), "규칙 폴더 생성"); }
    catch (error) { if (!/exist|already|존재/i.test(errorMessage(error))) throw error; }
  }
  const name = `rules-v${rules.rulesVersion}.json`;
  const upload = await client.executeAsync<{ dataset: string; folderPath: string; name: string; body: Uint8Array }, unknown>({
    connectorOperation: { tableName: "sharepointonline", operationName: "CreateFile",
      parameters: { dataset: SITE, folderPath: "/CONTOSO/_rules", name, body: new TextEncoder().encode(JSON.stringify(file)) } },
  });
  const metadata = object(result(upload, "규칙 저장"), "규칙 파일 메타데이터");
  const path = text(metadata.Path, "규칙 저장 경로");
  const serverRelativePath = path.startsWith("/sites/") ? path : `${SITE_PATH}${path.startsWith("/") ? "" : "/"}${path}`;
  if (serverRelativePath !== `${RULES_DIR}/${name}`) throw new Error("규칙 파일 저장 경로가 예상과 다릅니다.");
  const saved = parseRulesFile(await readJsonFile(serverRelativePath, "저장된 규칙"));
  if (rulesFileText(saved.rules) !== rulesFileText(rules)) throw new Error("저장 후 읽은 규칙이 입력과 다릅니다.");
  return saved;
}
// 「관리」 탭의 메일 받는 사람 · 발신 메일함 · 테스트 사서함 · 결과지 시험 열람 계정 (domain/noticeRecipients.ts). 규칙(_rules)처럼 저장마다 새 버전 파일을 남긴다
const RECIPIENTS_DIR = `${ROOT}/${RECIPIENTS_FOLDER}`;
export const DEFAULT_NOTICE_RECIPIENTS: Required<NoticeRecipients> = {
  operatorRecipient: PRODUCTION_TEST_RECIPIENT, approver: APPROVER, senderMailbox: SENDER_MAILBOX,
  testMailboxes: TEST_MAILBOXES.join(";"), pdfTestGrantee: PDF_TEST_GRANTEE, testMode: NOTICE_TEST_MODE,
};
/** 칸을 비우면 쓰는 앱 기본값 (바뀐 칸 설명에서 빈 칸과 기본값을 같은 것으로 본다) */
export const RECIPIENT_DEFAULTS = { operator: PRODUCTION_TEST_RECIPIENT, approver: APPROVER, sender: SENDER_MAILBOX, testMailboxes: DEFAULT_NOTICE_RECIPIENTS.testMailboxes, pdfTestGrantee: PDF_TEST_GRANTEE, testMode: NOTICE_TEST_MODE };
async function recipientsVersions(): Promise<number[]> {
  let names: string[];
  try {
    const page = body(await http({ method: "GET",
      uri: `_api/web/GetFolderByServerRelativePath(decodedurl=${literal(RECIPIENTS_DIR)})/Files?$select=Name`,
      headers: { Accept: "application/json;odata=minimalmetadata" } }));
    names = array(page.value ?? page.results, "메일 받는 사람 설정 파일 목록").map(row => text(object(row).Name, "메일 받는 사람 설정 파일명"));
  } catch (error) {
    if (/404|does not exist|존재하지/i.test(errorMessage(error))) return [];
    throw error;
  }
  return names.map(recipientsFileVersion).filter((v): v is number => v !== null).sort((a, b) => b - a);
}
const readRecipientsFile = async (version: number) =>
  parseRecipientsFile(await readJsonFile(`${RECIPIENTS_DIR}/${recipientsFileName(version)}`, `메일 받는 사람 설정 v${version}`), version);
/** 저장 이력. 최신이 앞. 폴더가 없으면 저장한 적이 없는 것이다 */
export async function loadNoticeRecipientsHistory(): Promise<NoticeRecipientsRecord[]> {
  return Promise.all((await recipientsVersions()).map(readRecipientsFile));
}
/** 목록 쓰기 때 쓸 값. 최신 파일만 읽는다. 최신 파일이 깨졌으면 던진다 (예전 값이나 기본값으로 조용히 바꾸지 않는다)
 *  읽을 때마다 화면의 테스트 모드 상태(domain/noticeMode.ts)도 바꾼다. 읽지 못하면 상태가 「확인 불가」가 되어 화면 위 띠가 알리고 쓰기 버튼이 멈춘다 */
export async function loadNoticeRecipients(): Promise<EffectiveRecipients> {
  try {
    const [latest] = await recipientsVersions();
    // 빌드 기본값은 부를 때 읽는다 (DEFAULT_NOTICE_RECIPIENTS는 모듈을 읽을 때 한 번 정해진다)
    const effective = effectiveRecipients(latest === undefined ? null : await readRecipientsFile(latest), { ...DEFAULT_NOTICE_RECIPIENTS, testMode: NOTICE_TEST_MODE });
    publishNoticeMode({ kind: "ready", testMode: effective.testMode, source: effective.testModeSource, version: effective.version });
    return effective;
  } catch (error) {
    publishNoticeMode({ kind: "error", message: errorMessage(error) });
    throw new Error(`${MODE_READ_ERROR} 원인: ${errorMessage(error)}`);
  }
}
/** 회차 삭제가 테스트 발송으로 볼 주소: 앱 기본값과 저장 이력의 모든 테스트 사서함. 이력 파일이 하나라도 깨졌으면 던진다 (구분이 안 되면 막는 쪽) */
export async function loadKnownTestMailboxes(): Promise<string[]> {
  return knownTestMailboxes(await loadNoticeRecipientsHistory(), DEFAULT_NOTICE_RECIPIENTS);
}
/** baseVersion: 화면이 읽은 최신 버전 (저장한 적이 없으면 0). 그 사이 다른 사람이 저장했으면 거부한다
 *  next.testMode가 없으면(undefined) 지금 저장된 값을 그대로 둔다. 모드가 바뀌면 options.modeSwitchCheck(끝나지 않은 메일 안내 확인, data/noticeLists.ts saveNoticeSettings)가
 *  비어 있어야 저장한다. 확인 함수를 넘기지 않았으면 모드를 바꾸지 않는다 */
export async function saveNoticeRecipients(next: NoticeRecipients, note: string, baseVersion: number,
  options: { modeSwitchCheck?: () => Promise<string[]> } = {}): Promise<NoticeRecipientsRecord> {
  const user = await getUser();
  if (!user.objectId?.trim() || !user.tenantId?.trim()) throw new Error("실제 변경자 인증 ID를 확인할 수 없어 저장하지 않았습니다.");
  const value = normalizeRecipients(next);
  const versions = await recipientsVersions();
  const latestVersion = versions[0] ?? 0;
  if (latestVersion !== baseVersion) throw new Error("다른 사용자가 먼저 메일 받는 사람을 바꿨습니다. 새로고침 후 다시 시도하세요.");
  const current = latestVersion ? await readRecipientsFile(latestVersion) : null;
  if (next.testMode === undefined) value.testMode = current?.testMode ?? null;
  const before = effectiveRecipients(current, DEFAULT_NOTICE_RECIPIENTS), after = effectiveRecipients({ ...value, version: 0, savedBy: "", savedAt: "", note: "" }, DEFAULT_NOTICE_RECIPIENTS);
  const refusal = recipientsSaveRefusal(!!current, describeRecipientChanges(before, value, RECIPIENT_DEFAULTS), note, [...recipientProblems(value), ...modeSwitchProblems(before.testMode, after)]);
  if (refusal) throw new Error(refusal);
  if (before.testMode !== after.testMode) {
    if (!options.modeSwitchCheck) throw new Error("테스트 모드를 바꾸려면 끝나지 않은 메일 안내가 없는지 먼저 확인해야 합니다. 바꾸지 않았습니다.");
    const blockers = await options.modeSwitchCheck();
    if (blockers.length) throw new Error(modeSwitchBlockedText(blockers));
  }
  const record: NoticeRecipientsRecord = { ...value, version: latestVersion + 1, savedBy: `${user.tenantId}:${user.objectId}`, savedAt: new Date().toISOString(), note: note.trim() };
  if (!versions.length) {
    try { result(await SharePointService.CreateNewFolder(SITE, libraryId, { path: RECIPIENTS_FOLDER }), "설정 폴더 생성"); }
    catch (error) { if (!/exist|already|존재/i.test(errorMessage(error))) throw error; }
  }
  const name = recipientsFileName(record.version);
  const upload = await client.executeAsync<{ dataset: string; folderPath: string; name: string; body: Uint8Array }, unknown>({
    connectorOperation: { tableName: "sharepointonline", operationName: "CreateFile",
      parameters: { dataset: SITE, folderPath: `/CONTOSO/${RECIPIENTS_FOLDER}`, name, body: new TextEncoder().encode(recipientsFileText(record)) } },
  });
  const metadata = object(result(upload, "메일 받는 사람 저장"), "설정 파일 메타데이터");
  const path = text(metadata.Path, "설정 저장 경로");
  const serverRelativePath = path.startsWith("/sites/") ? path : `${SITE_PATH}${path.startsWith("/") ? "" : "/"}${path}`;
  if (serverRelativePath !== `${RECIPIENTS_DIR}/${name}`) throw new Error("메일 받는 사람 설정 파일 저장 경로가 예상과 다릅니다.");
  const saved = await readRecipientsFile(record.version);
  if (recipientsFileText(saved) !== recipientsFileText(record)) throw new Error("저장 후 읽은 메일 받는 사람 설정이 입력과 다릅니다.");
  await loadNoticeRecipients();
  return saved;
}
/** _settings 폴더에서 versionOf가 읽는 이름의 파일 버전들. 최신이 앞. 폴더가 없으면 빈 목록 */
async function settingsFileVersions(versionOf: (name: string) => number | null, label: string): Promise<number[]> {
  let names: string[];
  try {
    const page = body(await http({ method: "GET",
      uri: `_api/web/GetFolderByServerRelativePath(decodedurl=${literal(RECIPIENTS_DIR)})/Files?$select=Name`,
      headers: { Accept: "application/json;odata=minimalmetadata" } }));
    names = array(page.value ?? page.results, `${label} 파일 목록`).map(row => text(object(row).Name, `${label} 파일명`));
  } catch (error) {
    if (/404|does not exist|존재하지/i.test(errorMessage(error))) return [];
    throw error;
  }
  return names.map(versionOf).filter((v): v is number => v !== null).sort((a, b) => b - a);
}
// 「관리」 탭의 판정 예외(직무변경) 사번 목록 (domain/judgingExceptions.ts). 메일 주소 설정과 같은 _settings 폴더에 저장마다 새 버전 파일을 남긴다
const judgingExceptionsVersions = () => settingsFileVersions(judgingExceptionsFileVersion, "판정 예외 설정");
const readJudgingExceptionsFile = async (version: number) =>
  parseJudgingExceptionsFile(await readJsonFile(`${RECIPIENTS_DIR}/${judgingExceptionsFileName(version)}`, `판정 예외 설정 v${version}`), version);
/** 저장 이력. 최신이 앞. 저장한 적이 없으면 빈 목록 */
export async function loadJudgingExceptionsHistory(): Promise<JudgingExceptionsRecord[]> {
  return Promise.all((await judgingExceptionsVersions()).map(readJudgingExceptionsFile));
}
/** 판정에 쓸 설정. 최신 파일만 읽고, 읽을 때마다 화면의 실행 중 값(domain/judgingExceptions.ts)을 바꾼다.
 *  읽지 못하면 상태가 error가 되고 판정은 예외 없이 하되 해당자에게 경고를 남긴다 (던진다) */
export async function loadJudgingExceptions(): Promise<JudgingSettings> {
  try {
    const [latest] = await judgingExceptionsVersions();
    const settings = judgingSettingsOf(latest === undefined ? null : await readJudgingExceptionsFile(latest));
    publishJudgingSettings({ kind: "ready", settings });
    return settings;
  } catch (error) {
    publishJudgingSettings({ kind: "error", message: errorMessage(error) });
    throw new Error(`판정 예외(직무변경) 설정을 읽지 못했습니다. 원인: ${errorMessage(error)}`);
  }
}
/** baseVersion: 화면이 읽은 최신 버전 (저장한 적이 없으면 0). 그 사이 다른 사람이 저장했으면 거부한다 */
export async function saveJudgingExceptions(input: string, note: string, baseVersion: number): Promise<JudgingExceptionsRecord> {
  const user = await getUser();
  if (!user.objectId?.trim() || !user.tenantId?.trim()) throw new Error("실제 변경자 인증 ID를 확인할 수 없어 저장하지 않았습니다.");
  const { list, problems } = parseEmployeeNoList(input);
  const versions = await judgingExceptionsVersions();
  const latestVersion = versions[0] ?? 0;
  if (latestVersion !== baseVersion) throw new Error("다른 사용자가 먼저 판정 예외를 바꿨습니다. 새로고침 후 다시 시도하세요.");
  const current = latestVersion ? await readJudgingExceptionsFile(latestVersion) : null;
  const refusal = judgingSaveRefusal(!!current, describeExceptionChanges(current?.jobChangeEmployeeNos ?? [], list), note, problems);
  if (refusal) throw new Error(refusal);
  const record: JudgingExceptionsRecord = { version: latestVersion + 1, jobChangeEmployeeNos: list, savedBy: `${user.tenantId}:${user.objectId}`, savedAt: new Date().toISOString(), note: note.trim() };
  try { result(await SharePointService.CreateNewFolder(SITE, libraryId, { path: RECIPIENTS_FOLDER }), "설정 폴더 생성"); }
  catch (error) { if (!/exist|already|존재/i.test(errorMessage(error))) throw error; }
  const name = judgingExceptionsFileName(record.version);
  const upload = await client.executeAsync<{ dataset: string; folderPath: string; name: string; body: Uint8Array }, unknown>({
    connectorOperation: { tableName: "sharepointonline", operationName: "CreateFile",
      parameters: { dataset: SITE, folderPath: `/CONTOSO/${RECIPIENTS_FOLDER}`, name, body: new TextEncoder().encode(judgingExceptionsFileText(record)) } },
  });
  const metadata = object(result(upload, "판정 예외 저장"), "설정 파일 메타데이터");
  const path = text(metadata.Path, "설정 저장 경로");
  const serverRelativePath = path.startsWith("/sites/") ? path : `${SITE_PATH}${path.startsWith("/") ? "" : "/"}${path}`;
  if (serverRelativePath !== `${RECIPIENTS_DIR}/${name}`) throw new Error("판정 예외 설정 파일 저장 경로가 예상과 다릅니다.");
  const saved = await readJudgingExceptionsFile(record.version);
  if (judgingExceptionsFileText(saved) !== judgingExceptionsFileText(record)) throw new Error("저장 후 읽은 판정 예외 설정이 입력과 다릅니다.");
  await loadJudgingExceptions();
  return saved;
}
// 「관리」 탭의 대시보드 제외(특수 직급) 사번 목록 (domain/dashboard/excludedEmployees.ts). 판정 예외와 같은 _settings 폴더 · 같은 저장 방식
const dashboardExcludedVersions = () => settingsFileVersions(dashboardExcludedFileVersion, "대시보드 제외 사번 설정");
const readDashboardExcludedFile = async (version: number) =>
  parseDashboardExcludedFile(await readJsonFile(`${RECIPIENTS_DIR}/${dashboardExcludedFileName(version)}`, `대시보드 제외 사번 설정 v${version}`), version);
/** 저장 이력. 최신이 앞. 저장한 적이 없으면 빈 목록 */
export async function loadDashboardExcludedHistory(): Promise<DashboardExcludedRecord[]> {
  return Promise.all((await dashboardExcludedVersions()).map(readDashboardExcludedFile));
}
/** 대시보드에 쓸 제외 사번. 최신 파일만 읽고 실행 중 값을 바꾼다. 읽지 못하면 코드 기본값 + 까닭(error)을 쓴다 (던지지 않는다) */
export async function loadDashboardExclusions(): Promise<DashboardExclusions> {
  let exclusions: DashboardExclusions;
  try {
    const [latest] = await dashboardExcludedVersions();
    exclusions = dashboardExclusionsOf(latest === undefined ? null : await readDashboardExcludedFile(latest));
  } catch (error) {
    exclusions = dashboardExclusionsOnError(errorMessage(error));
  }
  publishDashboardExclusions({ kind: "ready", exclusions });
  return exclusions;
}
/** baseVersion: 화면이 읽은 최신 버전 (저장한 적이 없으면 0). 그 사이 다른 사람이 저장했으면 거부한다 */
export async function saveDashboardExcluded(input: string, note: string, baseVersion: number): Promise<DashboardExcludedRecord> {
  const user = await getUser();
  if (!user.objectId?.trim() || !user.tenantId?.trim()) throw new Error("실제 변경자 인증 ID를 확인할 수 없어 저장하지 않았습니다.");
  const { list, problems } = parseEmployeeNoList(input);
  const versions = await dashboardExcludedVersions();
  const latestVersion = versions[0] ?? 0;
  if (latestVersion !== baseVersion) throw new Error("다른 사용자가 먼저 대시보드 제외 사번을 바꿨습니다. 새로고침 후 다시 시도하세요.");
  const current = latestVersion ? await readDashboardExcludedFile(latestVersion) : null;
  const refusal = dashboardExcludedSaveRefusal(!!current, describeExceptionChanges(current?.employeeNos ?? DEFAULT_DASHBOARD_EXCLUDED_EMPLOYEE_NOS, list), note, problems);
  if (refusal) throw new Error(refusal);
  const record: DashboardExcludedRecord = { version: latestVersion + 1, employeeNos: list, savedBy: `${user.tenantId}:${user.objectId}`, savedAt: new Date().toISOString(), note: note.trim() };
  try { result(await SharePointService.CreateNewFolder(SITE, libraryId, { path: RECIPIENTS_FOLDER }), "설정 폴더 생성"); }
  catch (error) { if (!/exist|already|존재/i.test(errorMessage(error))) throw error; }
  const name = dashboardExcludedFileName(record.version);
  const upload = await client.executeAsync<{ dataset: string; folderPath: string; name: string; body: Uint8Array }, unknown>({
    connectorOperation: { tableName: "sharepointonline", operationName: "CreateFile",
      parameters: { dataset: SITE, folderPath: `/CONTOSO/${RECIPIENTS_FOLDER}`, name, body: new TextEncoder().encode(dashboardExcludedFileText(record)) } },
  });
  const metadata = object(result(upload, "대시보드 제외 사번 저장"), "설정 파일 메타데이터");
  const path = text(metadata.Path, "설정 저장 경로");
  const serverRelativePath = path.startsWith("/sites/") ? path : `${SITE_PATH}${path.startsWith("/") ? "" : "/"}${path}`;
  if (serverRelativePath !== `${RECIPIENTS_DIR}/${name}`) throw new Error("대시보드 제외 사번 설정 파일 저장 경로가 예상과 다릅니다.");
  const saved = await readDashboardExcludedFile(record.version);
  if (dashboardExcludedFileText(saved) !== dashboardExcludedFileText(record)) throw new Error("저장 후 읽은 대시보드 제외 사번 설정이 입력과 다릅니다.");
  await loadDashboardExclusions();
  return saved;
}
// 「관리」 탭의 대시보드 기준값(직급 Target · 점수 분포 구간) (domain/dashboard/dashboardThresholds.ts). 같은 _settings 폴더 · 같은 저장 방식.
// 등급 하한 · 바이브 반영 비율은 여기 저장하지 않고 「점수 규칙」 최신 저장본(loadRulesHistory)을 읽어 함께 싣는다
const dashboardThresholdsVersions = () => settingsFileVersions(dashboardThresholdsFileVersion, "대시보드 기준값 설정");
const readDashboardThresholdsFile = async (version: number) =>
  parseDashboardThresholdsFile(await readJsonFile(`${RECIPIENTS_DIR}/${dashboardThresholdsFileName(version)}`, `대시보드 기준값 설정 v${version}`), version);
/** 저장 이력. 최신이 앞. 저장한 적이 없으면 빈 목록 */
export async function loadDashboardThresholdsHistory(): Promise<DashboardThresholdsRecord[]> {
  return Promise.all((await dashboardThresholdsVersions()).map(readDashboardThresholdsFile));
}
/** 대시보드에 쓸 기준값. 최신 파일과 점수 규칙을 따로 읽고 실행 중 값을 바꾼다. 어느 쪽이든 읽지 못하면 기본값 + 까닭(error)을 쓴다 (던지지 않는다) */
export async function loadDashboardThresholds(): Promise<DashboardThresholds> {
  let processing: ProcessingThresholds;
  try { processing = processingThresholdsOf((await loadRulesHistory())[0]?.rules ?? null); }
  catch (error) { processing = processingThresholdsOnError(errorMessage(error)); }
  let thresholds: DashboardThresholds;
  try {
    const [latest] = await dashboardThresholdsVersions();
    thresholds = dashboardThresholdsOf(latest === undefined ? null : await readDashboardThresholdsFile(latest), processing);
  } catch (error) {
    thresholds = dashboardThresholdsOnError(errorMessage(error), processing);
  }
  publishDashboardThresholds({ kind: "ready", thresholds });
  return thresholds;
}
/** baseVersion: 화면이 읽은 최신 버전 (저장한 적이 없으면 0). 그 사이 다른 사람이 저장했으면 거부한다 */
export async function saveDashboardThresholds(values: DashboardThresholdValues, note: string, baseVersion: number): Promise<DashboardThresholdsRecord> {
  const user = await getUser();
  if (!user.objectId?.trim() || !user.tenantId?.trim()) throw new Error("실제 변경자 인증 ID를 확인할 수 없어 저장하지 않았습니다.");
  const versions = await dashboardThresholdsVersions();
  const latestVersion = versions[0] ?? 0;
  if (latestVersion !== baseVersion) throw new Error("다른 사용자가 먼저 대시보드 기준값을 바꿨습니다. 새로고침 후 다시 시도하세요.");
  const current = latestVersion ? await readDashboardThresholdsFile(latestVersion) : null;
  const refusal = dashboardThresholdsSaveRefusal(!!current, describeThresholdChanges(current ?? DEFAULT_DASHBOARD_THRESHOLDS, values), note, thresholdProblems(values));
  if (refusal) throw new Error(refusal);
  const record: DashboardThresholdsRecord = {
    version: latestVersion + 1, tierTargets: { ...values.tierTargets }, scoreBinEdges: [...values.scoreBinEdges],
    savedBy: `${user.tenantId}:${user.objectId}`, savedAt: new Date().toISOString(), note: note.trim(),
  };
  try { result(await SharePointService.CreateNewFolder(SITE, libraryId, { path: RECIPIENTS_FOLDER }), "설정 폴더 생성"); }
  catch (error) { if (!/exist|already|존재/i.test(errorMessage(error))) throw error; }
  const name = dashboardThresholdsFileName(record.version);
  const upload = await client.executeAsync<{ dataset: string; folderPath: string; name: string; body: Uint8Array }, unknown>({
    connectorOperation: { tableName: "sharepointonline", operationName: "CreateFile",
      parameters: { dataset: SITE, folderPath: `/CONTOSO/${RECIPIENTS_FOLDER}`, name, body: new TextEncoder().encode(dashboardThresholdsFileText(record)) } },
  });
  const metadata = object(result(upload, "대시보드 기준값 저장"), "설정 파일 메타데이터");
  const path = text(metadata.Path, "설정 저장 경로");
  const serverRelativePath = path.startsWith("/sites/") ? path : `${SITE_PATH}${path.startsWith("/") ? "" : "/"}${path}`;
  if (serverRelativePath !== `${RECIPIENTS_DIR}/${name}`) throw new Error("대시보드 기준값 설정 파일 저장 경로가 예상과 다릅니다.");
  const saved = await readDashboardThresholdsFile(record.version);
  if (dashboardThresholdsFileText(saved) !== dashboardThresholdsFileText(record)) throw new Error("저장 후 읽은 대시보드 기준값 설정이 입력과 다릅니다.");
  await loadDashboardThresholds();
  return saved;
}
export async function uploadRun(key: string, files: File[], progress: (message: string) => void): Promise<string> {
  if (files.some(f => f.size >= MAX_SOURCE_BYTES)) {
    throw new Error(`현재 원본 업로드 범위는 파일당 ${MAX_SOURCE_BYTES.toLocaleString("en-US")} bytes 미만입니다. 업로드/실행을 생성하지 않았습니다.`);
  }
  if (!files.length || files.some(f => !/\.(docx|xlsx)$/i.test(f.name) || /[\\/#%:*?"<>|]/.test(f.name) || f.size === 0)) {
    throw new Error("비어 있지 않은 원본 .docx / .xlsx만 선택하세요. ZIP은 먼저 압축 해제하세요.");
  }
  if (new Set(files.map(f => f.name.toLowerCase())).size !== files.length) throw new Error("중복 파일명은 허용되지 않습니다.");
  // The version in force at upload time is pinned to this run through the rules file in its sources.
  const pinned = (await loadRulesHistory())[0];
  if (pinned) files = [...files, new File([rulesFileText(pinned.rules)], RULES_FILE, { type: "application/json" })];
  const currentBatch = await batchRow(key);
  etag(currentBatch);
  if (currentBatch.PendingRunId) {
    const pending = run(await runRow(text(currentBatch.PendingRunId, "PendingRunId")));
    if (["Uploaded", "Queued", "Running", "CancelRequested"].includes(pending.status)) throw new Error("이 회차의 진행 중인 실행이 있습니다.");
  }
  const runId = crypto.randomUUID();
  await post("CONTOSO_Runs", { Title: runId, BatchKey: key, Status: "Uploaded", Step: 0, SourceManifest: "[]", CriteriaVersion: CRITERIA });
  let queued = false;
  const entries: SourceFile[] = [];
  try {
    const persisted = await runRow(runId);
    if (persisted.Status !== "Uploaded" || persisted.BatchKey !== key) throw new Error("새 실행의 저장 상태가 예상과 다릅니다.");
    etag(persisted);
    const folder = `${key}/${runId}`;
    result(await SharePointService.CreateNewFolder(SITE, libraryId, { path: folder }), "원본 폴더 생성");
    const originals: { name: string; bytes: Uint8Array }[] = [];
    for (const [index, file] of files.entries()) {
      progress(`원본 업로드 ${index + 1}/${files.length}: ${file.name}`);
      const bytes = await file.arrayBuffer();
      // SharePoint rewrites Office metadata unless the immutable source uses a binary extension.
      const storedName = `${file.name}.bin`;
      // The SDK supports binary bodies; its generated CreateFile signature incorrectly requires string.
      const upload = await client.executeAsync<{
        dataset: string; folderPath: string; name: string; body: Uint8Array;
      }, unknown>({
        connectorOperation: { tableName: "sharepointonline", operationName: "CreateFile", parameters: {
          dataset: SITE, folderPath: `/CONTOSO/${folder}`, name: storedName, body: new Uint8Array(bytes),
        } },
      });
      const metadata = object(result(upload, "원본 업로드 실패"), "업로드 파일 메타데이터");
      const path = text(metadata.Path, "업로드 경로");
      const serverRelativePath = path.startsWith("/sites/") ? path : `${SITE_PATH}${path.startsWith("/") ? "" : "/"}${path}`;
      if (serverRelativePath !== `${ROOT}/${folder}/${storedName}`) throw new Error(`예상과 다른 업로드 경로: ${serverRelativePath}`);
      const storedSize = number(metadata.Size, "업로드 크기");
      if (storedSize !== file.size) throw new Error(`${file.name}: 서버 저장 크기 ${storedSize} bytes가 원본 ${file.size} bytes와 다릅니다. 처리 큐에 등록하지 않았습니다.`);
      entries.push({ fileName: file.name, serverRelativePath, sha256: await sha256(bytes), size: file.size, id: text(metadata.Id, "업로드 파일 ID") });
      originals.push({ name: file.name, bytes: new Uint8Array(bytes) });
    }
    const parts = sourceBundleParts(originals);
    result(await SharePointService.CreateNewFolder(SITE, libraryId, { path: `${folder}/_transport` }), "전송 묶음 폴더 생성");
    for (const [index, part] of parts.entries()) {
      progress(`원본 전송 묶음 업로드 ${index + 1}/${parts.length}`);
      const upload = await client.executeAsync<{
        dataset: string; folderPath: string; name: string; body: Uint8Array;
      }, unknown>({
        connectorOperation: { tableName: "sharepointonline", operationName: "CreateFile", parameters: {
          dataset: SITE, folderPath: `/CONTOSO/${folder}/_transport`, name: part.name, body: part.bytes,
        } },
      });
      const metadata = object(result(upload, "전송 묶음 업로드 실패"), "전송 묶음 메타데이터");
      const path = text(metadata.Path, "전송 묶음 경로");
      const serverRelativePath = path.startsWith("/sites/") ? path : `${SITE_PATH}${path.startsWith("/") ? "" : "/"}${path}`;
      if (serverRelativePath !== `${ROOT}/${folder}/_transport/${part.name}` || number(metadata.Size, "전송 묶음 크기") !== part.bytes.byteLength) {
        throw new Error("전송 묶음의 서버 경로 또는 크기가 원본과 다릅니다. 처리 큐에 등록하지 않았습니다.");
      }
    }
    await merge("CONTOSO_Runs", await runRow(runId), { SourceManifest: JSON.stringify(entries), InputHash: await sha256(new TextEncoder().encode(JSON.stringify(entries)).buffer) });
    await merge("CONTOSO_Batches", currentBatch, { PendingRunId: runId, Status: "Processing" });
    await merge("CONTOSO_Runs", await runRow(runId), { Status: "Queued" });
    queued = true;
    progress("처리 대기 중 · 처리 흐름이 시작하기를 기다립니다.");
    return runId;
  } catch (error) {
    const failures = [errorMessage(error)];
    if (!queued) {
      let failed = false;
      try {
        const persisted = await runRow(runId);
        if (persisted.Status === "Uploaded") {
          await merge("CONTOSO_Runs", persisted, { Status: "Failed", RunError: failures[0], SourceManifest: JSON.stringify(entries) });
          failed = true;
        } else {
          failures.push(`큐 쓰기 응답을 확정하지 못했습니다. 실제 저장 상태 ${String(persisted.Status)}를 유지하며 Workflow 상태를 조회하세요.`);
        }
      }
      catch (failure) { failures.push(`Failed 상태 저장도 실패: ${errorMessage(failure)}`); }
      if (failed) {
        try {
          const latest = await batchRow(key);
          if (latest.PendingRunId === runId) await merge("CONTOSO_Batches", latest, { Status: "Failed" });
        } catch (failure) { failures.push(`회차 실패 상태 저장도 실패: ${errorMessage(failure)}`); }
      }
    }
    throw new Error(failures.join("\n"));
  }
}

/**
 * 원본 그대로 처리 요청(J55). 원천 폴더의 원본은 옮기지 않고, 크기 · SHA256과 함께 SourceManifest에 적는다.
 * 실행 폴더에는 요청 때 고정한 운영 규칙(contoso-rules.json)과, 원본 + 규칙을 담은 전송 묶음(_transport, 처리 Agent가 조각당 1회 읽는다)을 올린다.
 * 변환 · 확인표 검사는 처리 Agent의 스킬이 하고,
 * 하나라도 걸리면 처리를 실패로 끝내 회차를 다시 쓸 수 있게 한다(처리 흐름은 바꾸지 않는다).
 */
export async function queueRawRun(
  key: string,
  sources: { name: string; path: string; size: number; sha256: string; bytes: Uint8Array }[],
  progress: (message: string) => void,
): Promise<string> {
  const rawPrefix = `${INBOX_ROOT}/`;
  if (!sources.length || sources.some(item => !item.path.startsWith(rawPrefix) || !/\.(docx|xlsx)$/i.test(item.name) || item.size <= 0 || item.size >= MAX_SOURCE_BYTES || item.bytes.byteLength !== item.size || !/^[0-9a-f]{64}$/.test(item.sha256))) {
    throw new Error("원천 폴더의 원본(.docx / .xlsx)과 크기 · SHA256이 모두 필요합니다. 처리 요청을 만들지 않았습니다.");
  }
  const pinned = (await loadRulesHistory())[0];
  if (!pinned) throw new Error("고정된 운영 규칙을 찾지 못했습니다. 처리 요청을 만들지 않았습니다.");
  const currentBatch = await batchRow(key);
  etag(currentBatch);
  if (currentBatch.PendingRunId) {
    const pending = run(await runRow(text(currentBatch.PendingRunId, "PendingRunId")));
    if (["Uploaded", "Queued", "Running", "CancelRequested"].includes(pending.status)) throw new Error("이 회차의 진행 중인 실행이 있습니다.");
  }
  const runId = crypto.randomUUID();
  await post("CONTOSO_Runs", { Title: runId, BatchKey: key, Status: "Uploaded", Step: 0, SourceManifest: "[]", CriteriaVersion: CRITERIA });
  let queued = false;
  const entries: SourceFile[] = [];
  try {
    const persisted = await runRow(runId);
    if (persisted.Status !== "Uploaded" || persisted.BatchKey !== key) throw new Error("새 실행의 저장 상태가 예상과 다릅니다.");
    etag(persisted);
    const folder = `${key}/${runId}`;
    result(await SharePointService.CreateNewFolder(SITE, libraryId, { path: folder }), "실행 폴더 생성");
    const rulesBytes = new TextEncoder().encode(rulesFileText(pinned.rules));
    progress("운영 규칙 고정");
    const storedName = `${RULES_FILE}.bin`;
    const upload = await client.executeAsync<{ dataset: string; folderPath: string; name: string; body: Uint8Array }, unknown>({
      connectorOperation: { tableName: "sharepointonline", operationName: "CreateFile", parameters: {
        dataset: SITE, folderPath: `/CONTOSO/${folder}`, name: storedName, body: rulesBytes,
      } },
    });
    const metadata = object(result(upload, "운영 규칙 저장 실패"), "규칙 파일 메타데이터");
    const path = text(metadata.Path, "규칙 경로");
    const serverRelativePath = path.startsWith("/sites/") ? path : `${SITE_PATH}${path.startsWith("/") ? "" : "/"}${path}`;
    if (serverRelativePath !== `${ROOT}/${folder}/${storedName}` || number(metadata.Size, "규칙 크기") !== rulesBytes.byteLength) {
      throw new Error("운영 규칙의 서버 경로 또는 크기가 다릅니다. 처리 큐에 등록하지 않았습니다.");
    }
    entries.push({ fileName: RULES_FILE, serverRelativePath, sha256: await sha256(rulesBytes.buffer as ArrayBuffer), size: rulesBytes.byteLength, id: text(metadata.Id, "규칙 파일 ID") });
    for (const source of sources) entries.push({ fileName: source.name, serverRelativePath: source.path, sha256: source.sha256, size: source.size, id: source.path });
    // 처리 Agent는 원본 파일마다 읽지 않고 이 전송 묶음 조각만 읽는다(작은 응답은 대화에 인라인으로만 와서 Agent가 멈춘 적이 있다)
    const parts = rawBundleParts([{ name: RULES_FILE, bytes: rulesBytes }, ...sources.map(source => ({ name: source.name, bytes: source.bytes }))]);
    result(await SharePointService.CreateNewFolder(SITE, libraryId, { path: `${folder}/_transport` }), "전송 묶음 폴더 생성");
    for (const [index, part] of parts.entries()) {
      progress(`원본 전송 묶음 업로드 ${index + 1}/${parts.length}`);
      const partUpload = await client.executeAsync<{ dataset: string; folderPath: string; name: string; body: Uint8Array }, unknown>({
        connectorOperation: { tableName: "sharepointonline", operationName: "CreateFile", parameters: {
          dataset: SITE, folderPath: `/CONTOSO/${folder}/_transport`, name: part.name, body: part.bytes,
        } },
      });
      const partMetadata = object(result(partUpload, "전송 묶음 업로드 실패"), "전송 묶음 메타데이터");
      const partPath = text(partMetadata.Path, "전송 묶음 경로");
      const partServerPath = partPath.startsWith("/sites/") ? partPath : `${SITE_PATH}${partPath.startsWith("/") ? "" : "/"}${partPath}`;
      if (partServerPath !== `${ROOT}/${folder}/_transport/${part.name}` || number(partMetadata.Size, "전송 묶음 크기") !== part.bytes.byteLength) {
        throw new Error("전송 묶음의 서버 경로 또는 크기가 원본과 다릅니다. 처리 큐에 등록하지 않았습니다.");
      }
    }
    await merge("CONTOSO_Runs", await runRow(runId), { SourceManifest: JSON.stringify(entries), InputHash: await sha256(new TextEncoder().encode(JSON.stringify(entries)).buffer as ArrayBuffer) });
    await merge("CONTOSO_Batches", currentBatch, { PendingRunId: runId, Status: "Processing" });
    await merge("CONTOSO_Runs", await runRow(runId), { Status: "Queued" });
    queued = true;
    progress("처리 대기 중 · 원본을 변환합니다.");
    return runId;
  } catch (error) {
    const failures = [errorMessage(error)];
    if (!queued) {
      let failed = false;
      try {
        const persisted = await runRow(runId);
        if (persisted.Status === "Uploaded") {
          await merge("CONTOSO_Runs", persisted, { Status: "Failed", RunError: failures[0], SourceManifest: JSON.stringify(entries) });
          failed = true;
        } else failures.push(`큐 쓰기 응답을 확정하지 못했습니다. 실제 저장 상태 ${String(persisted.Status)}를 유지하며 Workflow 상태를 조회하세요.`);
      } catch (failure) { failures.push(`Failed 상태 저장도 실패: ${errorMessage(failure)}`); }
      if (failed) {
        try {
          const latest = await batchRow(key);
          if (latest.PendingRunId === runId) await merge("CONTOSO_Batches", latest, { Status: "Failed" });
        } catch (failure) { failures.push(`회차 실패 상태 저장도 실패: ${errorMessage(failure)}`); }
      }
    }
    throw new Error(failures.join("\n"));
  }
}

export function parseCandidate(value: unknown): CandidateRecord {
  const c = object(value, "CandidateJSON");
  for (const key of ["id", "name", "dept", "rank", "email", "track", "examDate", "aiSummaryComment", "recommendedCourse", "monitoUrl"]) text(c[key], key);
  for (const key of ["mainExamRaw", "mainExamWeighted", "combinedScore", "certBonus", "rawTotalBeforeCap", "finalScore", "totalQuestions", "correctQuestionsCount", "correctRate"]) number(c[key], key);
  for (const key of ["vibeRaw", "vibeConverted", "pointsToNextGrade"]) if (c[key] !== null) number(c[key], key);
  // learningLoungeUrl: 변환기(process_inputs.py)가 아직 빈 문자열로 내보내지만 앱은 쓰지 않는다. 있으면 무시한다
  {
    const value = text(c.monitoUrl, "monitoUrl");
    if (value && !["https:", "http:"].includes(new URL(value).protocol)) throw new Error("monitoUrl: 지원하지 않는 링크");
  }
  if (c.retentionNote !== undefined) text(c.retentionNote, "retentionNote");
  if (c.employeeNo !== undefined) text(c.employeeNo, "employeeNo");
  if (c.nextGradeName !== null) text(c.nextGradeName, "nextGradeName");
  if (c.targetGrade !== undefined && c.targetGrade !== null && !["Basic", "Advanced"].includes(String(c.targetGrade))) throw new Error("CandidateJSON: targetGrade 형식 오류");
  if (c.targetAchieved !== undefined && c.targetAchieved !== null && typeof c.targetAchieved !== "boolean") throw new Error("CandidateJSON: targetAchieved 형식 오류");
  if (typeof c.isVibeTrack !== "boolean" || !["Expert", "Advanced", "Basic", "무등급"].includes(String(c.finalGrade)) || !["Expert", "Advanced", "Basic", "무등급"].includes(String(c.effectiveGrade)) || !["응시완료", "미진행", "해당없음", "미확인"].includes(String(c.vibeStatus))) throw new Error("CandidateJSON: 등급/응시 형식 오류");
  parseReview(c.review);
  strings(c.strengthBullets, "strengthBullets"); strings(c.weaknessBullets, "weaknessBullets");
  // 스킬 수는 분야의 핵심스킬 정의 파일을 따른다(SW(WEB) 5개, SW(APP) 4개 등). 코드는 순서대로 A, B, C … 로 매긴다
  const skillCodes = new Set<string>();
  for (const value of array(c.skills, "skills")) {
    const s = object(value);
    for (const key of ["code", "title", "level", "aiComment"]) text(s[key], key);
    if (!/^[A-Z]$/.test(String(s.code)) || skillCodes.has(String(s.code))) throw new Error(`스킬 형식 오류: code ${JSON.stringify(s.code)}`);
    skillCodes.add(String(s.code));
    if (!["강점", "집중 보완", "최우선 보완"].includes(String(s.level))) throw new Error("스킬 형식 오류");
    for (const key of ["earned", "max", "correctCount", "totalCount", "rate"]) number(s[key], key);
    strings(s.correctQuestions, "correctQuestions"); strings(s.wrongQuestions, "wrongQuestions");
    // 선택 키: 해설지가 문항 유형을 모두 알려 줄 때만 처리가 싣는다. 있으면 모양이 맞아야 하고, 없으면 결과지는 득점/배점 줄로 그린다
    if (s.breakdown !== undefined) {
      const b = object(s.breakdown, "breakdown");
      for (const key of ["objCorrect", "objTotal", "essayEarned", "essayMax"]) if (number(b[key], key) < 0) throw new Error("스킬 형식 오류: breakdown");
    }
  }
  for (const value of array(c.certificates, "certificates")) {
    const cert = object(value); text(cert.name, "certificate name"); text(cert.note, "certificate note"); number(cert.bonusPoints, "bonusPoints");
    if (typeof cert.recognized !== "boolean") throw new Error("자격증 인정 여부 오류");
  }
  for (const value of array(c.yearlyTrend, "yearlyTrend")) {
    const trend = object(value); number(trend.year, "history year"); number(trend.score, "history score");
    if (!["Expert", "Advanced", "Basic", "무등급"].includes(String(trend.grade))) throw new Error("이력 등급 오류");
  }
  if (!["초안", "검수완료"].includes(String(c.aiStatus)) || !["발송대기", "발송완료", "발송실패"].includes(String(c.emailStatus))) throw new Error("CandidateJSON 상태 오류");
  return c as unknown as CandidateRecord;
}
function diagnostic(value: unknown): Diagnostic {
  const d = object(value, "DiagnosticJSON");
  return { employeeId: text(d.employeeId, "employeeId"), summary: text(d.summary, "summary"),
    strengths: strings(d.strengths, "strengths"), weaknesses: strings(d.weaknesses, "weaknesses"),
    skills: array(d.skills, "diagnostic skills").map(value => {
      const skill = object(value); return { title: text(skill.title, "skill title"), comment: text(skill.comment, "skill comment"),
        evidenceQuestionKeys: strings(skill.evidenceQuestionKeys, "evidenceQuestionKeys") };
    }) };
}
const resultPath = (key: string, runId: string, name: string) => {
  if (!isBatchKey(key) || !/^[a-f0-9-]{36}$/.test(runId)) throw new Error("결과 파일의 실행·회차 경로가 올바르지 않습니다.");
  return `_api/web/GetFileByServerRelativePath(decodedurl='${ROOT}/${key}/${runId}/${name}')/$value`;
};
/** 실행 폴더의 JSON 파일 하나. 글자 · 바이트 · {statusCode, body} · base64 {"$content"} · BOM 어느 모양이든 푼다(responseJson) */
async function readRunJson(key: string, runId: string, name: string): Promise<unknown> {
  return responseJson(await http({ method: "GET", uri: resultPath(key, runId, name), headers: { Accept: "application/json" } }), name);
}
async function readResultFile(key: string, runId: string, name: "normalized.json" | "diagnostics.json"): Promise<unknown> {
  return createResultReader({
    json: file => readRunJson(key, runId, file),
    raw: file => http({ method: "GET", uri: resultPath(key, runId, file), headers: { Accept: "text/plain" } }),
  }, key, runId)(name);
}
const resultFileCache = new Map<string, { stamp: string; value: unknown; verified: boolean }>();
// 한 실행이 normalized.json · diagnostics.json 두 파일이다. 연 · 차수 묶음 화면(③)은 분야 회차(운영 26개)를 모두 돌아가며 읽으므로
// 분야 수보다 넉넉히 둔다(그 이상이면 오래된 것부터 버린다). 기억이 모자라면 반복 읽기마다 큰 파일을 전부 다시 받는다
const RESULT_FILE_CACHE_LIMIT = 64;
/** 실행 폴더 파일의 수정 시각·크기. 목록을 못 읽으면 빈 표(기억 없이 매번 읽는다) */
async function runFileStamps(key: string, runId: string): Promise<Map<string, string>> {
  const stamps = new Map<string, string>();
  try {
    for (const { file, size } of await listSourceFiles(runSourceFolder(key, runId)) ?? []) {
      if (file.modified && Number.isFinite(size)) stamps.set(file.name, `${file.modified}|${size}`);
    }
  } catch { /* 목록 실패는 기억만 건너뛴다 */ }
  return stamps;
}
/**
 * 현재 실행의 결과 파일 읽기. 폴링마다 큰 파일을 다시 내려받지 않도록 경로 · 수정 시각 · 크기가 같으면 읽은 값을 쓴다.
 * 명세(result-chunks.json)와 색인(result-index.json)은 기억하지 않고 매번 읽는다. 폴더 목록(수정 시각)은 단일 파일을 읽을 때만 받는다:
 * 조각·색인 방식 실행은 파일이 수백 개라 폴링마다 목록을 받는 것보다 작은 색인 하나를 읽는 편이 가볍다.
 * 기억한 값이 없는 파일은 어차피 받아야 하므로 목록을 기다리지 않고 함께 요청한다. 이때는 목록과 받은 내용의 앞뒤를 알 수 없어
 * (받은 뒤 바뀐 시각이 목록에 실릴 수 있다) 「확인 전」으로 기억하고, 다음 읽기에서 목록을 먼저 받은 뒤 한 번 더 받아 확인한다.
 */
async function currentResultReaders(key: string, runId: string): Promise<ResultFileReaders> {
  let stamps: Promise<Map<string, string>> | undefined;
  return {
    json: async file => {
      if (file === CHUNK_MANIFEST_NAME || file === RESULT_INDEX_NAME) return readRunJson(key, runId, file);
      const cacheKey = `${key}/${runId}/${file}`;
      let stamp: string | undefined;
      let value: unknown;
      // 목록을 먼저 받고 내용을 받았을 때만 「확인됨」이다
      const ordered = resultFileCache.has(cacheKey);
      if (ordered) {
        stamp = (await (stamps ??= runFileStamps(key, runId))).get(file);
        const known = stamp ? resultFileCache.get(cacheKey) : undefined;
        if (known && known.verified && known.stamp === stamp) return known.value;
        value = await readRunJson(key, runId, file);
      } else {
        const listed = stamps ??= runFileStamps(key, runId);
        value = await readRunJson(key, runId, file);
        stamp = (await listed).get(file);
      }
      if (stamp) {
        resultFileCache.delete(cacheKey);
        resultFileCache.set(cacheKey, { stamp, value, verified: ordered });
        while (resultFileCache.size > RESULT_FILE_CACHE_LIMIT) resultFileCache.delete(resultFileCache.keys().next().value as string);
      }
      return value;
    },
    raw: file => http({ method: "GET", uri: resultPath(key, runId, file), headers: { Accept: "text/plain" } }),
  };
}
type ResultFileValues = [normalized: unknown, drafts: unknown];
/** 실행 폴더의 결과 파일 두 개를 받는다(검사 · 해석은 parseResultFiles). 실행 행을 받기 전에 미리 요청해 둘 수 있게 나눴다 */
async function fetchResultFiles(key: string, runId: string): Promise<ResultFileValues> {
  const read = createResultReader(await currentResultReaders(key, runId), key, runId);
  return Promise.all([read("normalized.json"), read("diagnostics.json")]);
}
function checkFileRun(key: string, active: Row) {
  const current = run(active);
  if (active.BatchKey !== key || current.resultStorageVersion !== "files-v1") throw new Error("결과 파일의 저장 버전·회차가 일치하지 않습니다.");
  return current;
}
async function resultFiles(key: string, active: Row) {
  return parseResultFiles(key, active, await fetchResultFiles(key, checkFileRun(key, active).runId));
}
function parseResultFiles(key: string, active: Row, [normalized, drafts]: ResultFileValues) {
  const current = checkFileRun(key, active);
  const candidates = array(object(normalized, "normalized.json").candidates, "계산된 응시자").map(parseCandidate);
  const context = { runId: current.runId, batchKey: key, criteriaVersion: text(active.CriteriaVersion, "CriteriaVersion"),
    resultCount: number(active.ResultCount, "ResultCount"), manifest: current.manifest };
  const parsed = parseFileResults(normalized, drafts, context, candidates);
  return { ...parsed, draftById: new Map(parsed.drafts.map(d => [d.employeeId, d])), candidates, normalized, context };
}
const autoVersion = (runId: string) => `auto-${runId}`;
function reasonsFor(files: ReturnType<typeof parseResultFiles>, candidate: CandidateRecord): ReviewReason[] {
  return reviewReasons(candidate.review, files.draftById.get(candidate.id), candidate);
}
function reviewedFileCandidates(files: ReturnType<typeof parseResultFiles>, diagnostics: Row[]) {
  if (new Set(diagnostics.map(d => d.EmployeeId)).size !== diagnostics.length) throw new Error("검수 진단 식별 키 중복");
  const merged = [...files.drafts];
  const mergedIndex = new Map(merged.map((draft, index) => [draft.employeeId, index]));
  for (const saved of diagnostics) {
    const d = parseFileDiagnostic(json(saved.DiagnosticJSON, "검수 진단"));
    const index = mergedIndex.get(d.employeeId) ?? -1;
    if (index < 0 || saved.EmployeeId !== d.employeeId || saved.BatchKey !== files.context.batchKey ||
      saved.RunId !== files.context.runId || !["Draft", "Confirmed"].includes(String(saved.Status))) {
      throw new Error("검수 진단 실행·회차·식별 키·상태 불일치");
    }
    merged[index] = d;
  }
  const verified = parseFileResults(files.normalized, merged, files.context, files.candidates);
  const verifiedById = new Map(verified.drafts.map(d => [d.employeeId, d]));
  const savedById = new Map(diagnostics.map(d => [d.EmployeeId, d]));
  return files.candidates.map(c => applyFileDiagnostic(c, verifiedById.get(c.id)!,
    savedById.get(c.id)?.Status === "Confirmed" ||
    (!savedById.has(c.id) && !reasonsFor(files, c).length)));
}
const GRADE_NAMES: readonly string[] = ["Expert", "Advanced", "Basic", "무등급"];
// 직전년도 확정 회차에서 뽑은 (이메일·최종 점수·최종 등급). 실행 결과 파일은 실행 ID가 같으면 바뀌지 않고, normalized.json은 534명이면 8.7MB라
// 5초마다 도는 loadSnapshot이 매번 다시 받지 않도록 실행 단위로 기억한다. 성공한 읽기만 담는다 (확정 여부는 기억하지 않고 매번 행으로 다시 본다)
const previousResultCache = new Map<string, PreviousResult[]>();
function previousResultOf(value: unknown): PreviousResult {
  const c = object(value, "전년도 결과");
  const grade = String(c.finalGrade);
  if (!GRADE_NAMES.includes(grade)) throw new Error("전년도 결과: 최종 등급 오류");
  return { email: text(c.email, "전년도 email"), score: number(c.finalScore, "전년도 finalScore"), grade: grade as Grade };
}
async function previousBatchResults(prev: BatchRound, runId: string): Promise<PreviousBatchResults | null> {
  const row = await runRow(runId);
  if (row.BatchKey !== prev.id) throw new Error("회차가 다른 실행을 참조하고 있습니다.");
  const current = run(row);
  if (!isConfirmed(prev.status, current.status) || number(row.Step, "Step") !== 4) return null;
  const cacheKey = `${prev.id}:${runId}`;
  let results = previousResultCache.get(cacheKey);
  if (!results) {
    results = current.resultStorageVersion === "files-v1"
      ? array(object(await readResultFile(prev.id, runId, "normalized.json"), "normalized.json").candidates, "전년도 응시자").map(previousResultOf)
      : (await readRows("CONTOSO_Results", `RunId eq ${literal(runId)}`)).map(r => {
        if (r.BatchKey !== prev.id || r.RunId !== runId) throw new Error("결과 행의 회차/실행 불일치");
        return previousResultOf(json(r.CandidateJSON, "CandidateJSON"));
      });
    if (!results.length || results.length !== number(row.ResultCount, "ResultCount")) throw new Error("공개 결과 건수가 완전하지 않습니다.");
    previousResultCache.set(cacheKey, results);
  }
  return { year: prev.year, round: prev.round, results };
}
export interface PreviousYearResults { batches: PreviousBatchResults[]; warnings: string[] }
/** 같은 연도의 분야 회차가 동시에 읽히면 읽는 중인 전년도 회차 목록·결과를 한 번만 읽어 나눠 쓴다. 끝난 읽기는 기억하지 않는다 — 확정 여부는 조회마다 다시 봐야 하고, 이미 받은 결과 파일은 previousResultCache가 다시 받지 않게 한다 */
const PREVIOUS_YEAR_SHARE_MS = 0;
/** 직전년도(year - 1)의 확정 회차 결과를 읽는다. 「확정」 = 회차 Status Confirmed + 공개 실행 Completed + Step 4 (finalizeReview가 함께 쓰는 값).
 *  확정 회차가 없거나 아직 확정 전인 것은 오류가 아니다. 읽다가 실패하면 던지지 않고 사유를 warnings에 담는다:
 *  올해 회차의 조회·검수가 전년도 조회 때문에 멈추지는 않되, 전년도 점수가 빠진 채 결과지가 나가지 않도록 부른 쪽이 warnings를 본다 */
export const loadPreviousYearResults = createSharedRead(readPreviousYearResults, { ttlMs: PREVIOUS_YEAR_SHARE_MS });
async function readPreviousYearResults(year: number): Promise<PreviousYearResults> {
  const target = year - 1;
  let confirmed: BatchRound[];
  try {
    confirmed = (await loadBatches()).filter(b => b.year === target && b.status === CONFIRMED_BATCH_STATUS && !!b.activeRunId);
  } catch (error) {
    return { batches: [], warnings: [`전년도(${target}) 회차 목록을 읽지 못했습니다: ${errorMessage(error)}`] };
  }
  const batches: PreviousBatchResults[] = [];
  const warnings: string[] = [];
  await Promise.all(confirmed.map(async prev => {
    try {
      const found = await previousBatchResults(prev, prev.activeRunId ?? "");
      if (found) batches.push(found);
    } catch (error) {
      warnings.push(`전년도 확정 회차 ${prev.id}의 결과를 읽지 못했습니다: ${errorMessage(error)}`);
    }
  }));
  return { batches: batches.sort((a, b) => a.round - b.round), warnings: warnings.sort() };
}
/** 읽는 동안 처리 시작·공개·취소가 회차의 실행을 바꾸면 한 번의 읽기가 앞뒤가 맞지 않는다. 오류로 보이지 않게 같은 읽기를 짧게 기다렸다가 다시 한다(domain/snapshotRetry.ts) */
export function loadSnapshot(key: string): Promise<Snapshot> {
  return readStable(() => readSnapshot(key));
}
/** 결과를 SharePoint 목록(CONTOSO_Results 등)에 둔 옛 실행. 이 실행은 결과 파일을 미리 요청하지 않고 목록을 함께 읽는다 */
const listModeRuns = new Set<string>();
/** 먼저 띄워 둔 읽기가 쓰이지 않고 끝나도(앞 단계에서 던짐) 「처리되지 않은 거부」가 되지 않게 한다. 값 · 오류는 기다리는 쪽이 그대로 받는다 */
function started<T>(promise: Promise<T>): Promise<T> {
  promise.catch(() => undefined);
  return promise;
}
/**
 * 회차 행을 읽은 뒤에는 실행 행 · 검수 진단 · 처리 기록 · 결과 파일(B′ 색인 등)을 한꺼번에 요청한다(SharePoint 연결 도구는 요청 하나가 약 2초라
 * 차례로 읽으면 분야 하나가 수십 초 걸린다). 결과 파일은 실행 행을 받기 전에 회차 행의 ActiveRunId로 미리 받고, 실행 행이 결과 파일 방식(files-v1)일
 * 때만 쓴다 — 검사(저장 버전 · 회차 · 기준 버전 · 건수 · 원천 목록)는 전과 같이 실행 행으로 한다. 마지막에 회차 행을 다시 읽어 그 사이 실행이 바뀌었으면 버린다.
 */
async function readSnapshot(key: string): Promise<Snapshot> {
  const row = await batchRow(key);
  const selected = batch(row);
  const observedRunId = selected.pendingRunId || selected.activeRunId;
  const activeId = selected.activeRunId;
  const activeFilter = `RunId eq ${literal(activeId ?? "")}`;
  const listMode = !!activeId && listModeRuns.has(activeId);
  const observedRead = started(observedRunId ? runRow(observedRunId) : Promise.resolve(null));
  const activeRead = activeId && activeId !== observedRunId ? started(runRow(activeId)) : undefined;
  const diagnosticsRead = started(activeId ? readRows("CONTOSO_Diagnostics", activeFilter) : Promise.resolve([]));
  const logsRead = started(observedRunId ? readRows("CONTOSO_ValidationLogs", `RunId eq ${literal(observedRunId)}`) : Promise.resolve([]));
  const filesRead = activeId && !listMode ? started(fetchResultFiles(key, activeId)) : undefined;
  const listRead = () => started(Promise.all([
    activeId ? readRows("CONTOSO_Results", activeFilter) : [],
    activeId ? readRows("CONTOSO_QuestionBank", activeFilter) : [],
    activeId ? readRows("CONTOSO_Responses", activeFilter) : [],
  ]));
  const listEarly = listMode ? listRead() : undefined;
  const previousRead = started(selected.year >= PREVIOUS_RESULT_FROM_YEAR ? loadPreviousYearResults(selected.year) : Promise.resolve(null));
  const observedRow = await observedRead;
  const observed = observedRow ? run(observedRow) : null;
  if (observedRow && observedRow.BatchKey !== key) throw new Error("회차가 다른 실행을 참조하고 있습니다.");
  const active = activeId ? observedRow?.Title === activeId ? observedRow : await (activeRead ?? runRow(activeId)) : null;
  const fileMode = active ? run(active).resultStorageVersion === "files-v1" : false;
  if (activeId) {
    if (fileMode) listModeRuns.delete(activeId);
    else listModeRuns.add(activeId);
  }
  const [[results, questionRows, responses], diagnostics, logRows, fileValues, previous] = await Promise.all([
    fileMode ? [[], [], []] as Row[][] : listEarly ?? listRead(),
    diagnosticsRead,
    logsRead,
    fileMode && active ? filesRead ?? fetchResultFiles(key, checkFileRun(key, active).runId) : null,
    previousRead,
  ]);
  const files = fileMode && active && fileValues ? parseResultFiles(key, active, fileValues) : null;
  const linksRead = activeId ? started(storedMonitoLinks(key, activeId, observedRunId === activeId ? logRows : null)) : undefined;
  let candidates = results.map(row => {
    const c = parseCandidate(json(row.CandidateJSON, "CandidateJSON"));
    if (row.BatchKey !== key || row.EmployeeId !== c.id || row.RunId !== activeId) throw new Error("결과 행의 회차/실행/식별 키 불일치");
    const matches = diagnostics.filter(d => d.EmployeeId === c.id);
    if (matches.length !== 1) throw new Error(`${c.id}: 진단이 누락/중복되었습니다.`);
    const saved = matches[0];
    const d = diagnostic(json(saved.DiagnosticJSON, "DiagnosticJSON"));
    if (d.employeeId !== c.id || saved.BatchKey !== key || saved.RunId !== activeId || !["Draft", "Confirmed"].includes(String(saved.Status))) throw new Error("진단 실행/식별 키/상태 불일치");
    if (d.skills.length !== c.skills.length || new Set(d.skills.map(s => s.title)).size !== c.skills.length || c.skills.some(s => !d.skills.some(ds => ds.title === s.title))) throw new Error("진단과 계산된 스킬이 일치하지 않습니다.");
    return { ...c, aiSummaryComment: d.summary, strengthBullets: d.strengths, weaknessBullets: d.weaknesses,
      aiStatus: saved.Status === "Confirmed" ? "검수완료" as const : "초안" as const,
      skills: c.skills.map(s => ({ ...s, aiComment: d.skills.find(ds => ds.title === s.title)!.comment })) };
  });
  if (files) {
    candidates = reviewedFileCandidates(files, diagnostics);
  } else if (new Set(candidates.map(c => c.id)).size !== candidates.length || diagnostics.length !== candidates.length) {
    throw new Error("결과/진단 건수가 중복되거나 일치하지 않습니다.");
  }
  if (active) {
    if (active.BatchKey !== key || !["AwaitingReview", "Completed"].includes(String(active.Status)) || number(active.Step, "공개 Step") !== 4 ||
        number(active.ResultCount, "공개 ResultCount") !== candidates.length || !candidates.length) throw new Error("공개 실행의 Step/상태/결과 건수가 완전하지 않습니다.");
  }
  const storedLinks = linksRead ? await linksRead : null;
  if (storedLinks) candidates = applyMonitoLinks(candidates, storedLinks.links);
  const questionKeys = new Set(questionRows.map(q => text(q.QuestionKey, "QuestionKey")));
  if (questionKeys.size !== questionRows.length || responses.some(a => !questionKeys.has(text(a.QuestionKey, "QuestionKey")))) throw new Error("문항 중복 또는 응답의 문항 키 불일치");
  const questions = files?.questions ?? questionRows.map(q => {
    if (q.RunId !== activeId || q.BatchKey !== key) throw new Error("문항의 실행/회차 불일치");
    const answers = responses.filter(a => a.QuestionKey === q.QuestionKey);
    if (!answers.length || answers.some(a => typeof a.Correct !== "boolean" || a.RunId !== activeId || !candidates.some(c => c.id === a.EmployeeId))) throw new Error("문항 응답 누락 또는 실행/식별 키/Correct 형식 오류");
    return { track: text(q.Track, "Track"), skillName: text(q.Skill, "Skill"), questionTitle: text(q.QuestionTitle, "QuestionTitle"),
      points: number(q.MaxPoints, "MaxPoints"), correctRate: questionCorrectRate(answers.filter(a => a.Correct === true).length, answers.length) };
  });
  const latest = batch(await batchRow(key));
  if (latest.activeRunId !== selected.activeRunId || latest.pendingRunId !== selected.pendingRunId) throw new SnapshotMovedError();
  const reviewReasonMap = files ? Object.fromEntries(files.candidates.map(c => [c.id, reasonsFor(files, c)])) : undefined;
  if (reviewReasonMap && activeId) rememberReviewReasons(key, activeId, Object.keys(reviewReasonMap).filter(id => reviewReasonMap[id].length));
  const rowVersions = Object.fromEntries(diagnostics.map(row => [text(row.EmployeeId, "검수 식별 키"), etag(row)]));
  const autoVersions = files && activeId ? Object.fromEntries(candidates.filter(c => !rowVersions[c.id] && !reviewReasonMap![c.id].length)
    .map(c => [c.id, autoVersion(activeId)])) : {};
  const rulesVersion = files ? (files.normalized as Row).rulesVersion : undefined;
  // 파일 모드의 실행만 미응시자를 넘긴다 (옛 SharePoint 목록 모드에는 없음). 키가 없으면 [] — 오류가 아니다
  const notTaken = files ? parseNotTaken((files.normalized as Row).notTaken) : null;
  // 직전 등급(History)이 없는 응시자에게만, 반환하는 후보에만 직전년도 확정 결과를 보탠다. 검수 사유(reviewReasonMap)는 처리가 낸 원래 후보로 이미 만들었다
  const trended = previous ? withPreviousYear(candidates, selected.year, previous.batches) : candidates;
  return { batch: { ...selected, totalCandidates: candidates.length }, run: observed, candidates: trended, questions,
    reviewReasons: reviewReasonMap, rulesVersion: typeof rulesVersion === "number" ? rulesVersion : null,
    ...(previous?.warnings.length ? { previousYearWarnings: previous.warnings } : {}),
    ...(notTaken?.people.length ? { notTaken: notTaken.people } : {}),
    ...(notTaken?.issues.length ? { notTakenIssues: notTaken.issues } : {}),
    ...(storedLinks ? { monitoLinks: { file: storedLinks.file, savedAt: storedLinks.savedAt, savedBy: storedLinks.savedBy,
      count: Object.keys(storedLinks.links).length, sources: storedLinks.sources } } : {}),
    diagnosticVersions: { ...rowVersions, ...autoVersions },
    sources: (observed?.manifest ?? []).map((f, index) => ({ id: String(index), name: f.fileName, fileName: f.fileName,
      sourceOrg: "사용자 업로드 원본", joinKey: f.sha256 || "지문 없음(자동 접수)", rowCount: `${f.size} bytes`,
      ruleNote: `${f.serverRelativePath} · 원본 저장과 정합성 검증은 별개입니다.`, path: f.serverRelativePath,
      status: "원본 저장" })),
    logs: logsOf(logRows) };
}
function logsOf(rows: Row[]): Snapshot["logs"] {
  return [...rows].reverse().map(l => ({ time: typeof l.Created === "string" ? l.Created : "", agent: `Step ${number(l.Stage, "Stage")}`,
    action: `${text(l.Severity, "Severity")} · ${text(l.Code, "Code")}`, detail: text(l.Detail, "Detail"),
    status: l.Severity === "Error" ? "wait" as const : "done" as const }));
}
/** ② 처리 현황의 가벼운 읽기(roundSummary.ts)가 쓰는 읽기 함수들. 검수 사유는 loadSnapshot과 같은 결과 파일 읽기 · 같은 규칙(reasonsFor)으로 낸다 */
export const summaryReaders = {
  readRows,
  parseBatch: batch,
  parseRun: run,
  parseLogs: logsOf,
  readReasonIds: async (key: string, activeRow: Row): Promise<string[]> => {
    const files = await resultFiles(key, activeRow);
    return files.candidates.filter(c => reasonsFor(files, c).length).map(c => c.id);
  },
};
async function assertReviewRun(key: string, runId: string) {
  const current = await batchRow(key);
  if (current.ActiveRunId !== runId) throw new Error("새 실행이 요청되었습니다. 현재 실행을 다시 확인하세요.");
  if (current.PendingRunId && current.PendingRunId !== runId) {
    const pending = await readRows("CONTOSO_Runs", `Title eq ${literal(text(current.PendingRunId, "PendingRunId"))}`);
    if (pending.length !== 1 || pending[0].BatchKey !== key || !["Failed", "Cancelled"].includes(String(pending[0].Status)))
      throw new Error("새 실행이 요청되었습니다. 현재 실행을 다시 확인하세요.");
  }
  const currentRun = await runRow(runId);
  if (currentRun.BatchKey !== key || !["AwaitingReview", "Completed"].includes(String(currentRun.Status))) throw new Error("검수 가능한 실행 상태가 아닙니다.");
  const latest = await batchRow(key);
  if (latest.ActiveRunId !== current.ActiveRunId || latest.PendingRunId !== current.PendingRunId)
    throw new Error("새 실행이 요청되었습니다. 현재 실행을 다시 확인하세요.");
  return { current: latest, currentRun };
}
// ───────────── J110 정오답 링크 파일 바꾸기 (domain/monitoLinkReplace.ts) ─────────────
// monito-links-<uuid>.json은 한 번 쓰면 다시 쓰지 않으므로 경로로 기억한다
const monitoLinksCache = new Map<string, MonitoLinksFile>();
/** 활성 실행에 저장된 가장 최근 링크 표. 기록이 없으면 null. 기록은 있는데 파일을 못 읽으면 던진다(옛 링크로 조용히 돌아가지 않게) */
async function storedMonitoLinks(key: string, runId: string, logRows: Row[] | null): Promise<(MonitoLinksFile & { file: string }) | null> {
  const rows = logRows ?? await readRows("CONTOSO_ValidationLogs", `RunId eq ${literal(runId)} and Code eq ${literal(MONITO_LINKS_CODE)}`);
  const file = latestMonitoLinksFile(rows, runId);
  if (!file) return null;
  const path = `${key}/${runId}/${file}`;
  let saved = monitoLinksCache.get(path);
  if (!saved) {
    try { saved = parseMonitoLinksFile(await readRunJson(key, runId, file), key, runId); }
    catch (error) { throw new Error(`바꾼 정오답 링크 파일(${file})을 읽지 못했습니다: ${errorMessage(error)}`); }
    monitoLinksCache.set(path, saved);
  }
  return { ...saved, file };
}
/** 사람별 Monito 링크를 바꾼다. 점수 · 검수 · AI 진단 문장은 건드리지 않는다. 직전 표 위에 덮어(누적) 새 파일로 남기고 기록 행을 쓴다.
 *  changed: 대조에서 지금 링크와 달라 실제로 바뀌는 사람 수(기록 · 안내용) */
export async function saveMonitoLinks(key: string, runId: string, links: Record<string, string>, sources: { name: string; sha256: string }[], changed: number): Promise<{ file: string; changed: number; total: number }> {
  const user = await getUser();
  if (!user.objectId?.trim() || !user.tenantId?.trim()) throw new Error("실제 변경자 인증 ID를 확인할 수 없어 저장하지 않았습니다.");
  if (!Object.keys(links).length) throw new Error("바꿀 링크가 없습니다.");
  await assertReviewRun(key, runId);
  const previous = await storedMonitoLinks(key, runId, null);
  const merged = mergeStoredLinks(previous?.links, links);
  const savedAt = new Date().toISOString();
  const savedBy = `${user.tenantId}:${user.objectId}`;
  const file = `monito-links-${crypto.randomUUID()}.json`;
  const content: MonitoLinksFile = { batchKey: key, runId, links: merged, sources, savedAt, savedBy };
  const bytes = new TextEncoder().encode(JSON.stringify(content));
  const upload = await client.executeAsync<{ dataset: string; folderPath: string; name: string; body: Uint8Array }, unknown>({
    connectorOperation: { tableName: "sharepointonline", operationName: "CreateFile",
      parameters: { dataset: SITE, folderPath: `/CONTOSO/${key}/${runId}`, name: file, body: bytes } },
  });
  const metadata = object(result(upload, "정오답 링크 저장"), "정오답 링크 파일 메타데이터");
  const path = text(metadata.Path, "정오답 링크 저장 경로");
  const serverRelativePath = path.startsWith("/sites/") ? path : `${SITE_PATH}${path.startsWith("/") ? "" : "/"}${path}`;
  if (serverRelativePath !== `${ROOT}/${key}/${runId}/${file}`) throw new Error("정오답 링크 파일 저장 경로가 예상과 다릅니다.");
  const back = parseMonitoLinksFile(await readRunJson(key, runId, file), key, runId);
  if (JSON.stringify(back.links) !== JSON.stringify(merged)) throw new Error("저장 후 읽은 정오답 링크가 입력과 다릅니다.");
  await assertReviewRun(key, runId);
  await post("CONTOSO_ValidationLogs", { Title: `${runId}:monito-links:${crypto.randomUUID()}`, RunId: runId, BatchKey: key, Stage: 5, Severity: "Info", Code: MONITO_LINKS_CODE,
    Detail: JSON.stringify({ file, sources, changed, entries: Object.keys(links).length, total: Object.keys(merged).length, savedBy, savedAt, previous: previous?.file ?? null }) });
  monitoLinksCache.set(`${key}/${runId}/${file}`, back);
  return { file, changed, total: Object.keys(merged).length };
}
/** 편집을 시작한 뒤 다른 사람이 같은 사람의 진단을 먼저 저장했을 때 저장을 거부하는 문구의 머리 (검토 B#3) */
export const REVIEW_CONFLICT = "다른 사람이 먼저 수정함";
function conflict(candidate: CandidateRecord): Error {
  return new Error(`${REVIEW_CONFLICT}: ${candidate.name}(${candidate.id})의 진단을 편집을 시작한 뒤 다른 사람이 먼저 저장했습니다. 저장하지 않았습니다. 「편집 버리기」로 이 사람의 편집을 버리고 최신 내용으로 다시 고치세요.`);
}
/** 저장 직전 서버 진단 행의 버전이 편집을 시작할 때 본 버전과 같은지. 행이 없던 사람은 null 또는 auto-<runId>.
 *  undefined는 버전을 넘기지 않는 옛 호출(시험 등)이라 검사하지 않는다. 앱 화면은 타입상 늘 넘긴다 */
export function sameDiagnosticVersion(runId: string, current: string | null, expected: string | null | undefined): boolean {
  if (expected === undefined) return true;
  const want = expected === null || expected === autoVersion(runId) ? null : expected;
  return current === want;
}
/** 진단을 저장하고, 저장 뒤 서버의 새 버전(ETag)을 돌려준다. 다시 읽지 못하면 null(화면은 다음 조회 값을 쓴다).
 *  expectedVersion: 편집을 시작할 때 본 diagnosticVersion(행이 없던 사람은 null 또는 auto-…). 지금 값과 다르면 거부한다 */
export async function saveReview(key: string, runId: string, candidate: CandidateRecord, confirmed: boolean, expectedVersion: string | null): Promise<string | null> {
  const reviewer = await getUser();
  if (!reviewer.objectId?.trim() || !reviewer.tenantId?.trim()) throw new Error("실제 검수자 인증 ID를 확인할 수 없어 저장하지 않았습니다.");
  const { currentRun } = await assertReviewRun(key, runId);
  const rowFilter = `RunId eq ${literal(runId)} and EmployeeId eq ${literal(candidate.id)}`;
  const rows = await readRows("CONTOSO_Diagnostics", rowFilter);
  if (rows.length > 1) throw new Error("검수 진단 중복");
  const row = rows[0];
  if (!sameDiagnosticVersion(runId, row ? etag(row) : null, expectedVersion)) throw conflict(candidate);
  const files = run(currentRun).resultStorageVersion === "files-v1" ? await resultFiles(key, currentRun) : null;
  const original = files?.draftById.get(candidate.id);
  const d = row ? diagnostic(json(row.DiagnosticJSON, "DiagnosticJSON")) : original && JSON.parse(JSON.stringify(original)) as typeof original;
  if (!d || (row && (row.BatchKey !== key || row.RunId !== runId || row.EmployeeId !== candidate.id)) ||
    d.employeeId !== candidate.id) throw new Error("진단 회차/실행/식별 키 불일치·누락");
  d.summary = candidate.aiSummaryComment.trim();
  d.strengths = candidate.strengthBullets; d.weaknesses = candidate.weaknessBullets;
  if (d.strengths.length > 4 || d.weaknesses.length > 4) throw new Error("강점/보완점은 각 최대 4개입니다.");
  for (const skill of d.skills) {
    const edited = candidate.skills.find(s => s.title === skill.title);
    if (!edited) throw new Error("원본 스킬 진단 누락");
    skill.comment = edited.aiComment.trim();
  }
  const problems = saveTextProblems({ summary: d.summary, strengths: d.strengths, weaknesses: d.weaknesses,
    skills: d.skills.map(s => ({ title: s.title, comment: s.comment })) });
  const blocked = saveTextMessage(`${candidate.name}(${candidate.id})`, problems);
  if (blocked) throw new Error(blocked);
  if (d.skills.some(s => !s.evidenceQuestionKeys.length)) throw new Error("문항 근거 없는 진단은 저장할 수 없습니다.");
  if (files) {
    parseFileResults(files.normalized, files.drafts.map(draft => draft.employeeId === d.employeeId ? d : draft),
      files.context, files.candidates);
  }
  await assertReviewRun(key, runId);
  const fields = { DiagnosticJSON: JSON.stringify(d), Status: confirmed ? "Confirmed" : "Draft",
    ReviewedBy: confirmed ? `${reviewer.tenantId}:${reviewer.objectId}` : null, ReviewedAt: confirmed ? new Date().toISOString() : null };
  if (row) {
    await merge("CONTOSO_Diagnostics", row, fields);
    // 새 버전은 다시 읽어 얻는다. 못 읽어도 저장은 끝났으므로 실패로 돌리지 않는다
    try {
      const after = await readRows("CONTOSO_Diagnostics", rowFilter);
      return after.length === 1 ? etag(after[0]) : null;
    } catch { return null; }
  }
  if (!files) throw new Error("기존 저장 방식의 진단 행이 누락됐습니다.");
  let created: Row;
  try {
    created = await post("CONTOSO_Diagnostics", { Title: `${runId}:${candidate.id}`, RunId: runId, BatchKey: key,
      EmployeeId: candidate.id, ...fields });
  } catch (e) {
    // Title 고유 값이 걸린 목록에서는 동시에 들어온 두 번째 첫 저장이 서버에서 거부된다. 그사이 행이 생겼으면 같은 충돌로 알린다
    const now = await readRows("CONTOSO_Diagnostics", rowFilter).catch(() => [] as Row[]);
    if (now.length) throw conflict(candidate);
    throw e;
  }
  return settleFirstDiagnostic(candidate, rowFilter, id(created));
}
/** 첫 저장(POST) 뒤 다시 읽어, 두 사람이 동시에 첫 저장을 해 행이 둘 이상이면 가장 먼저 생긴 행(가장 작은 Id)만 남긴다 (검토 B#4).
 *  내 행이 먼저면 그대로 두고(상대가 자기 행을 지운다), 늦으면 내 행만 지우고 「다른 사람이 먼저 수정함」으로 거부한다.
 *  남의 행은 지우지 않는다 */
async function settleFirstDiagnostic(candidate: CandidateRecord, rowFilter: string, mine: number): Promise<string | null> {
  let after: Row[];
  try { after = await readRows("CONTOSO_Diagnostics", rowFilter); }
  catch (e) { throw new Error(`${candidate.name}(${candidate.id}) 진단은 저장했지만 중복 확인을 위해 다시 읽지 못했습니다. 화면을 새로 읽어 확인하세요. ${errorMessage(e)}`); }
  const own = after.find(r => id(r) === mine);
  if (!own) throw new Error(`${candidate.name}(${candidate.id}) 진단을 저장했지만 다시 읽을 때 찾지 못했습니다. 화면을 새로 읽어 확인하세요.`);
  if (after.length === 1) return etag(own);
  const first = Math.min(...after.map(id));
  if (first === mine) return etag(own);
  try { await removeRow("CONTOSO_Diagnostics", own); }
  catch (e) { throw new Error(`${REVIEW_CONFLICT}: ${candidate.name}(${candidate.id})의 진단이 동시에 두 번 처음 저장되어, 늦게 만든 내 행(Id ${mine})을 지우려 했지만 실패했습니다. 관리자에게 이 행 삭제를 요청하세요. ${errorMessage(e)}`); }
  throw conflict(candidate);
}
export async function finalizeReview(key: string, runId: string) {
  const { currentRun } = await assertReviewRun(key, runId);
  const fileMode = run(currentRun).resultStorageVersion === "files-v1";
  const [diagnostics, resultData] = await Promise.all([
    readRows("CONTOSO_Diagnostics", `RunId eq ${literal(runId)}`),
    fileMode
      ? resultFiles(key, currentRun)
      : readRows("CONTOSO_Results", `RunId eq ${literal(runId)}`),
  ]);
  const reviewed = Array.isArray(resultData) ? null : reviewedFileCandidates(resultData, diagnostics);
  const results = Array.isArray(resultData) ? resultData :
    reviewed!.map(c => ({ EmployeeId: c.id, BatchKey: key, RunId: runId }));
  const resultIds = new Set(results.map(r => text(r.EmployeeId, "EmployeeId")));
  const diagnosticIds = new Set(diagnostics.map(r => text(r.EmployeeId, "EmployeeId")));
  if (number(currentRun.Step, "검수 Step") !== 4 || number(currentRun.ResultCount, "검수 ResultCount") !== results.length ||
      resultIds.size !== results.length || diagnosticIds.size !== diagnostics.length ||
      (fileMode ? diagnostics.length > results.length : diagnostics.length !== results.length) ||
      diagnostics.some(d => !resultIds.has(text(d.EmployeeId, "EmployeeId")) || d.BatchKey !== key)) {
    throw new Error("검수 실행의 실제 결과/진단/예상 인원수가 일치하지 않아 완료 처리하지 않았습니다.");
  }
  const allConfirmed = results.length > 0 && results.every(r => r.BatchKey === key && r.RunId === runId) &&
    resultIds.size === results.length && diagnosticIds.size === diagnostics.length &&
    (reviewed ? reviewed.every(c => c.aiStatus === "검수완료") && diagnostics.every(d => d.Status === "Confirmed")
      : diagnostics.length === results.length && diagnostics.every(d => d.Status === "Confirmed")) &&
    diagnostics.every(d => d.BatchKey === key && resultIds.has(text(d.EmployeeId, "EmployeeId")));
  // 회차(Batch)보다 실행(Run)을 먼저 확정한다. 둘 사이에서 멈추면 회차가 「검수 중」으로 남아 발송 게이트(noticeGate.ts)가 막는다
  await merge("CONTOSO_Runs", currentRun, { Status: allConfirmed ? "Completed" : "AwaitingReview" });
  const { current: latest } = await assertReviewRun(key, runId);
  await merge("CONTOSO_Batches", latest, { Status: allConfirmed ? "Confirmed" : "Review" });
}

/** 발송 목록을 쓰기 직전에 SharePoint에서 회차 · 공개 실행 · 진단 상태를 다시 읽어 noticeGate로 판단한다. 막히면 던진다 (읽기만 한다).
 *  expectedRunId: 화면이 보고 있던 공개 실행. targets: 이번에 쓸 대상자(화면의 검수 상태 포함) */
export async function assertNoticeReady(key: string, expectedRunId: string, targets: readonly NoticeGateTarget[], pdfIds: ReadonlySet<string>): Promise<void> {
  const current = await batchRow(key);
  const activeRunId = typeof current.ActiveRunId === "string" ? current.ActiveRunId : "";
  const pendingRunId = typeof current.PendingRunId === "string" ? current.PendingRunId : "";
  const active = activeRunId ? await runRow(activeRunId) : null;
  if (active && active.BatchKey !== key) throw new Error("회차가 다른 실행을 참조하고 있습니다.");
  let pendingRun = false;
  if (pendingRunId && pendingRunId !== activeRunId) {
    const pending = await readRows("CONTOSO_Runs", `Title eq ${literal(pendingRunId)}`);
    pendingRun = !(pending.length === 1 && pending[0].BatchKey === key && ["Failed", "Cancelled"].includes(String(pending[0].Status)));
  }
  const diagnostics = activeRunId ? await readRows("CONTOSO_Diagnostics", `RunId eq ${literal(activeRunId)}`) : [];
  const unconfirmedIds = new Set(diagnostics.filter(d => d.Status !== "Confirmed").map(d => String(d.EmployeeId)));
  const reason = noticeGateReason({ batchStatus: String(current.Status ?? ""), activeRunId, expectedRunId,
    runStatus: active ? String(active.Status ?? "") : "", pendingRun, targets, unconfirmedIds, pdfIds });
  if (reason) throw new Error(`발송 목록을 쓰지 않았습니다. ${reason}`);
}

function assertPdfIds(key: string, runId: string, employeeId: string) {
  if (!isBatchKey(key) || !/^[a-f0-9-]{36}$/.test(runId) || !/^[A-Za-z0-9_-]{1,40}$/.test(employeeId))
    throw new Error("PDF의 실제 회차·실행·식별 키가 올바르지 않습니다.");
}
function assertPreviousYearRead(snapshot: Snapshot) {
  if (snapshot.previousYearWarnings?.length) {
    throw new Error(`전년도 확정 결과를 읽지 못해 결과지 PDF를 만들지 않았습니다. 전년도 점수·등급이 빠진 채 대상자에게 나가지 않도록 막았습니다. ${snapshot.previousYearWarnings.join(" ")} 원인을 고친 뒤 다시 시도하세요.`);
  }
}
const pdfDiagnosticFilter = (runId: string, employeeId: string) => `RunId eq ${literal(runId)} and EmployeeId eq ${literal(employeeId)}`;
export async function prepareReviewedPdf(key: string, runId: string, employeeId: string): Promise<PdfSource> {
  assertPdfIds(key, runId, employeeId);
  await assertReviewRun(key, runId);
  const snapshot = await loadSnapshot(key);
  assertPreviousYearRead(snapshot);
  const rows = await readRows("CONTOSO_Diagnostics", pdfDiagnosticFilter(runId, employeeId));
  const source = await pdfSourceFrom(snapshot, key, runId, employeeId, rows);
  await assertReviewRun(key, runId);
  return source;
}
/** 회차 스냅숏과 이 사람의 진단 행(새로 읽은 것)으로 PDF 원본을 만든다. 한 명씩·일괄 모두 이 규칙 하나를 쓴다 */
async function pdfSourceFrom(snapshot: Snapshot, key: string, runId: string, employeeId: string, rows: Row[]): Promise<PdfSource> {
  assertPreviousYearRead(snapshot);
  const candidate = snapshot.candidates.find(row => row.id === employeeId);
  // 2026년인데 바이브 가중 점수가 저장된 옛 처리 결과는 회차를 다시 처리하기 전까지 PDF를 만들지 않는다 (J83)
  if (candidate && staleVibeScore(candidate.isVibeTrack, snapshot.batch.year)) throw new Error(STALE_VIBE_PDF_BLOCK);
  if (rows.length > 1) throw new Error("PDF 검수 진단 중복");
  const saved = rows[0];
  if (!saved) {
    if (!candidate || candidate.aiStatus !== "검수완료" || !snapshot.reviewReasons || snapshot.reviewReasons[employeeId]?.length)
      throw new Error("검수 대상이거나 확정되지 않은 응시자는 PDF로 생성할 수 없습니다.");
    const finishedAt = timestamp(snapshot.run?.finishedAt, "자동 통과 기준 시각");
    if (!finishedAt) throw new Error("처리 완료 시각이 없어 자동 통과 PDF를 생성하지 않았습니다.");
    const diagnosticVersion = autoVersion(runId);
    const sourceHash = await sha256(new TextEncoder().encode(reportSourceText(snapshot.batch, candidate, runId, diagnosticVersion)).buffer);
    return { batch: snapshot.batch, candidate, runId, sourceHash, diagnosticVersion, reviewedBy: "자동 통과(검수 제외)", reviewedAt: finishedAt };
  }
  if (!candidate || candidate.aiStatus !== "검수완료" || saved.Status !== "Confirmed" ||
    saved.RunId !== runId || saved.BatchKey !== key || saved.EmployeeId !== employeeId)
    throw new Error("저장된 검수 확정본만 PDF로 생성할 수 있습니다.");
  const reviewedBy = text(saved.ReviewedBy, "PDF 검수자");
  const reviewedAt = timestamp(saved.ReviewedAt, "PDF 검수 시각");
  if (!reviewedBy.trim() || !reviewedAt) throw new Error("검수자·검수 시각이 없어 PDF를 생성하지 않았습니다.");
  const d = diagnostic(json(saved.DiagnosticJSON, "PDF 검수 진단"));
  if (d.employeeId !== employeeId || candidate.aiSummaryComment !== d.summary ||
    candidate.skills.some(skill => skill.aiComment !== d.skills.find(row => row.title === skill.title)?.comment))
    throw new Error("PDF 조회 중 검수 내용이 변경되었습니다. 다시 조회하세요.");
  const diagnosticVersion = etag(saved);
  const sourceHash = await sha256(new TextEncoder().encode(reportSourceText(snapshot.batch, candidate, runId, diagnosticVersion)).buffer);
  return { batch: snapshot.batch, candidate, runId, sourceHash, diagnosticVersion, reviewedBy, reviewedAt };
}
// mime을 주면 커넥터가 base64 봉투로 돌려줄 때 그 형식인지도 본다
async function readBinary(path: string, label: string, accept: string, mime?: string): Promise<Uint8Array> {
  let value = await http({ method: "GET",
    uri: `_api/web/GetFileByServerRelativePath(decodedurl=${literal(path)})/$value`,
    headers: { Accept: accept } });
  if (value && typeof value === "object" && !(value instanceof Uint8Array) && !(value instanceof ArrayBuffer) && "statusCode" in value) {
    const envelope = object(value, `${label} HTTP 응답`);
    const status = number(envelope.statusCode, `${label} HTTP statusCode`);
    if (status < 200 || status >= 300) throw new Error(`${label} 조회 HTTP ${status}`);
    value = envelope.body;
  }
  if (value instanceof Uint8Array) return value.slice();
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (value && typeof value === "object" && "$content" in value) {
    const envelope = object(value, `${label} 바이너리`);
    if (mime && envelope["$content-type"] !== mime) throw new Error(`${label} 바이너리 MIME 형식 불일치`);
    return Uint8Array.from(atob(text(envelope.$content, `${label} base64`)), character => character.charCodeAt(0));
  }
  throw new Error(`${label} 응답이 지원하는 바이너리 형식이 아닙니다.`);
}
async function readPdfBinary(path: string): Promise<Uint8Array> {
  const bytes = await readBinary(path, "PDF", "application/pdf", "application/pdf");
  assertPdfBytes(bytes);
  return bytes;
}
/** 원천 파일 현황판(02 C15)이 보는 회차 폴더. 담당자가 SharePoint에서 직접 올린다 */
export const sourceFolder = (batchKey: string) => `${ROOT}/원천/${batchKey}`;
/** 앱으로 올린 원본이 있는 실행 폴더. 파일은 `<원래 이름>.bin`으로 저장된다(uploadRun) */
export const runSourceFolder = (batchKey: string, runId: string) => `${ROOT}/${batchKey}/${runId}`;
/** 원천 파일 한 개의 바이트(읽기만). 「처리 시작」이 원본을 변환기에 넘길 때 쓴다 */
export async function readSourceFile(path: string, name: string): Promise<Uint8Array> {
  return readBinary(path, name, "application/octet-stream");
}
const SOURCE_HEADER_BYTES = MAX_SOURCE_BYTES;
type ListedSource = { file: SourceFileInfo; size: number };
/** 폴더 바로 아래의 파일(하위 폴더 제외). 폴더가 없으면 null */
async function listSourceFiles(folder: string): Promise<ListedSource[] | null> {
  try {
    const page = body(await http({ method: "GET",
      uri: `_api/web/GetFolderByServerRelativePath(decodedurl=${literal(folder)})/Files?$select=Name,ServerRelativeUrl,TimeLastModified,Length`,
      headers: { Accept: "application/json;odata=minimalmetadata" } }));
    return array(page.value ?? page.results, "원천 파일 목록").map(row => {
      const item = object(row, "원천 파일");
      return { size: Number(item.Length), file: { name: text(item.Name, "원천 파일명"), serverRelativePath: text(item.ServerRelativeUrl, "원천 파일 경로"),
        modified: typeof item.TimeLastModified === "string" ? item.TimeLastModified : undefined } };
    });
  } catch (error) {
    if (/404|does not exist|존재하지/i.test(errorMessage(error))) return null;
    throw error;
  }
}
/**
 * 현황판이 볼 파일: 회차의 원천 폴더 + (실행 ID를 주면) 그 실행의 앱 업로드 폴더, 그리고 Excel 첫 시트의 열 이름·시트 이름.
 * 이름 끝의 .bin은 떼어 돌려주고(경로는 그대로), 두 폴더에 같은 이름이 있으면 최근에 고친 쪽 하나만 남긴다. 두 폴더가 모두 없으면 folderMissing.
 * 앱이 만드는 실행 ID는 UUID라서, 그 모양이 아닌 값은 업로드 폴더가 없는 것으로 보고 원천 폴더만 읽는다
 */
export async function loadSourceFolder(batchKey: string, runId?: string | null): Promise<{ files: SourceFileInfo[]; folderMissing: boolean }> {
  if (!isBatchKey(batchKey)) throw new Error("회차 키 형식 오류");
  const uploadFolder = runId && /^[a-f0-9-]{36}$/.test(runId) ? runSourceFolder(batchKey, runId) : null;
  const [direct, uploaded] = await Promise.all([listSourceFiles(sourceFolder(batchKey)), uploadFolder ? listSourceFiles(uploadFolder) : null]);
  if (!direct && !uploaded) return { files: [], folderMissing: true };
  const newest = new Map<string, ListedSource>();
  const modifiedAt = ({ file }: ListedSource) => Date.parse(file.modified ?? "") || 0;
  for (const item of [...direct ?? [], ...uploaded ?? []]) {
    const key = stripBin(item.file.name).normalize("NFKC").toLowerCase();
    const known = newest.get(key);
    // 같은 시각이면 나중에 본 쪽(앱 업로드 폴더)이 이긴다
    if (!known || modifiedAt(item) >= modifiedAt(known)) newest.set(key, item);
  }
  const listed = [...newest.values()];
  const files = listed.map(({ file }) => ({ ...file, name: stripBin(file.name) }));
  await attachExcelHeaders(listed, files);
  return { files, folderMissing: false };
}
// 업로드 현황 표가 주기적으로 다시 읽으므로, 경로 · 수정 시각 · 크기가 같은 파일의 열 이름은 다시 내려받지 않고 기억한다(읽기 성공만)
const HEADER_MEMO_LIMIT = 500;
const headerMemo = new Map<string, { headers: string[]; sheets: string[] }>();
/** Excel 파일마다 첫 시트의 열 이름·시트 이름을 읽어 붙인다(읽기만). listed와 files는 같은 순서 */
async function attachExcelHeaders(listed: ListedSource[], files: SourceFileInfo[]): Promise<void> {
  // 커넥터 호출을 한꺼번에 몰지 않도록 네 개씩 읽는다
  for (let start = 0; start < files.length; start += 4) {
    await Promise.all(files.slice(start, start + 4).map(async (file, offset) => {
      if (!/\.xlsx$/i.test(file.name) || file.name.startsWith("~$")) return;
      const size = listed[start + offset].size;
      if (size >= SOURCE_HEADER_BYTES) return;
      const memoKey = file.modified ? `${file.serverRelativePath}|${file.modified}|${size}` : "";
      const known = memoKey ? headerMemo.get(memoKey) : undefined;
      if (known) { file.headers = known.headers; file.sheets = known.sheets; return; }
      try {
        const { headers, sheets } = readXlsxHeaders(await readBinary(file.serverRelativePath!, "원천 파일", "application/octet-stream"));
        file.headers = headers; file.sheets = sheets;
        if (memoKey) {
          if (headerMemo.size >= HEADER_MEMO_LIMIT) headerMemo.clear();
          headerMemo.set(memoKey, { headers, sheets });
        }
      } catch (error) { file.readError = errorMessage(error); }
    }));
  }
}
/**
 * 원본 접수 구조(사용자 결정 11-02): `CONTOSO/원천/<회차>/<분야>/…` — 회차 폴더 이름이 회차 키(예: 2027-1), 분야 폴더 이름이 분야이고,
 * 인사기본사항 Excel은 회차 폴더 바로 아래에 둔다. 파일 이름은 Contoso가 준 그대로 둔다. Contoso가 이 폴더에 올리면 앱의 「업로드 현황」 표가 읽는다.
 * 폴더 이름 규칙은 Contoso와 라이브에서 확인하기 전이라 한 곳(이 상수 · loadInboxRounds)에서만 쓴다
 */
export const INBOX_ROOT = `${ROOT}/원천`;
interface SubFolder { name: string; path: string }
async function listSubfolders(folder: string): Promise<SubFolder[]> {
  try {
    const page = body(await http({ method: "GET",
      uri: `_api/web/GetFolderByServerRelativePath(decodedurl=${literal(folder)})/Folders?$select=Name,ServerRelativeUrl`,
      headers: { Accept: "application/json;odata=minimalmetadata" } }));
    return array(page.value ?? page.results, "접수 하위 폴더 목록").map(row => {
      const item = object(row, "접수 하위 폴더");
      return { name: text(item.Name, "접수 하위 폴더 이름"), path: text(item.ServerRelativeUrl, "접수 하위 폴더 경로") };
    }).filter(({ name }) => !name.startsWith("_") && name !== "Forms");
  } catch (error) {
    if (/404|does not exist|존재하지/i.test(errorMessage(error))) return [];
    throw error;
  }
}
/**
 * 원천 폴더 아래 회차 폴더들을 읽는다. 이름이 회차 키(`2027-1`, 예전 방식 `2027-1-PM`)인 폴더만 회차 폴더로 보고,
 * 그 바로 아래 파일(인사 Excel 등)과 분야 폴더 한 단계의 파일(folder에 분야 폴더 이름)을 돌려준다. 다른 이름의 폴더(예: 업로드함)는 읽지 않고 이름만 알린다.
 * 같은 이름의 파일이 두 분야 폴더에 있어도 둘 다 돌려줘서 현황 표가 「중복」으로 보인다. 읽기만 한다. 원천 폴더가 없으면 folderMissing
 */
export async function loadInboxRounds(): Promise<InboxReading> {
  const index = await listInboxRounds();
  if (index.folderMissing) return { rounds: [], ignoredFolders: [], folderMissing: true };
  const rounds: InboxRound[] = [];
  for (const key of index.roundKeys) {
    const round = await loadInboxRound(key);
    if (round) rounds.push(round);
  }
  return { rounds, ignoredFolders: index.ignoredFolders, folderMissing: false, unsorted: index.unsorted };
}
/**
 * 원천 폴더의 회차 이름만 읽는다(J99). 원천 폴더 바로 아래 파일 · 하위 폴더 · `_미분류` 파일 — 요청 3번이고, 회차 폴더 안은 열지 않는다.
 * 「자료 올리기」 화면을 열 때는 이것만 읽고, 회차를 고르면 그 회차만 loadInboxRound로 읽는다(고객 담당자 11-19: 화면을 열 때 모든 회차를 읽어 429)
 */
export async function listInboxRounds(): Promise<InboxIndex> {
  const rootFiles = await listSourceFiles(INBOX_ROOT);
  if (!rootFiles) return { roundKeys: [], ignoredFolders: [], folderMissing: true };
  const all = await listSubfolders(INBOX_ROOT);
  const ignoredFolders = all.filter(({ name }) => !isBatchKey(name)).map(({ name }) => name);
  const roundKeys = all.filter(({ name }) => isBatchKey(name)).map(({ name }) => name).sort((a, b) => b.localeCompare(a));
  const unsortedFiles = await listSourceFiles(`${INBOX_ROOT}/${UNSORTED_FOLDER}`) ?? [];
  const unsorted = [
    ...rootFiles.map(({ file }) => ({ name: stripBin(file.name), place: "waiting" as const, modified: file.modified ?? null })),
    ...unsortedFiles.map(({ file }) => ({ name: stripBin(file.name), place: "unsorted" as const, modified: file.modified ?? null })),
  ].filter(item => !item.name.startsWith("~$"));
  return { roundKeys, ignoredFolders, folderMissing: false, unsorted };
}
/** 회차 폴더 하나(`원천/<회차>`)만 읽는다: 분야 폴더 목록 · 회차 폴더 바로 아래 파일 · 분야 폴더마다 파일 목록 · Excel 열 이름. 다른 회차 폴더는 열지 않는다. 폴더가 없으면 null */
export async function loadInboxRound(key: string): Promise<InboxRound | null> {
  if (!isBatchKey(key)) throw new Error("회차 키 형식 오류");
  const path = `${INBOX_ROOT}/${key}`;
  const fieldDirs = await listSubfolders(path);
  const direct = await listSourceFiles(path);
  if (!direct && !fieldDirs.length) return null;
  const listed: ListedSource[] = [...direct ?? []];
  for (const dir of fieldDirs) {
    for (const item of await listSourceFiles(dir.path) ?? []) listed.push({ ...item, file: { ...item.file, folder: dir.name } });
  }
  const files = listed.map(({ file }) => ({ ...file, name: stripBin(file.name) }));
  await attachExcelHeaders(listed, files);
  return { key, files, fieldFolders: fieldDirs.map(({ name }) => name) };
}
/** 이 사람 · 실행의 PDF 폴더 접두(…/pdf-<식별 키>-) 후보. 새 꼴(J84 결과지/<연도-차수>/<분야>/<사람>/<runId>/)은 저장할 때와 같은 함수로 계산하고,
 *  예전 꼴(2026-10-28부터 결과지/<이메일>/<회차 키>/<runId>/, 그 전 회차 폴더 바로 아래 <회차 키>/<runId>/)도 받는다 */
function pdfPathPrefixes(source: PdfSource): string[] {
  const own = `${source.runId}/pdf-${source.candidate.id}-`;
  const legacyTail = `${source.batch.id}/${own}`;
  const prefixes: string[] = [];
  try { prefixes.push(`${ROOT}/${personPdfFolder(source.batch.id, source.candidate)}/${own}`); } catch { /* 새 꼴로 만들 수 없는 사람·회차 키는 예전 꼴만 본다 */ }
  try { prefixes.push(`${ROOT}/${ownerFolder(source.candidate.email)}/${legacyTail}`); } catch { /* 예전 이메일 폴더로 쓸 수 없는 주소 */ }
  prefixes.push(`${ROOT}/${legacyTail}`);
  return prefixes;
}
function pdfReceipt(value: unknown, source: PdfSource): SavedPdf {
  const receipt = object(value, "PDF 저장 이력");
  const employeeId = source.candidate.id;
  const path = text(receipt.serverRelativePath, "PDF 경로");
  const prefix = pdfPathPrefixes(source).find(p => path.startsWith(p));
  if (receipt.templateVersion !== PDF_TEMPLATE_VERSION || receipt.batchKey !== source.batch.id || receipt.runId !== source.runId ||
    receipt.employeeId !== employeeId || receipt.sourceHash !== source.sourceHash || receipt.diagnosticVersion !== source.diagnosticVersion ||
    !prefix || !/^[a-f0-9-]{36}\/report\.pdf$/.test(path.slice(prefix.length)))
    throw new Error("PDF 저장 이력의 버전·회차·실행·식별 키·검수 내용·경로가 일치하지 않습니다.");
  const hash = text(receipt.sha256, "PDF SHA256"), bytes = number(receipt.bytes, "PDF 크기"), pages = number(receipt.pages, "PDF 페이지 수");
  if (!/^[a-f0-9]{64}$/.test(hash) || bytes < 100 || bytes >= 5_000_000 || !Number.isInteger(pages) || pages < 1 || pages > 20)
    throw new Error("PDF 저장 이력의 크기·해시·페이지 수가 올바르지 않습니다.");
  const createdAt = timestamp(receipt.createdAt, "PDF 저장 시각");
  if (!createdAt) throw new Error("PDF 저장 시각 누락");
  return { templateVersion: PDF_TEMPLATE_VERSION, batchKey: source.batch.id, runId: source.runId, employeeId,
    sourceHash: source.sourceHash, diagnosticVersion: source.diagnosticVersion, serverRelativePath: path, sha256: hash, bytes, pages, createdAt,
    testMode: pdfMadeInTestMode(receipt, NOTICE_TEST_MODE) };
}
const PDF_SOURCE_CHANGED = "PDF 생성 중 공개 실행 또는 검수 내용이 변경되었습니다. 저장·재사용하지 않았습니다.";
type PdfSourceCheck = (source: PdfSource) => Promise<void>;
function assertSameSource(source: PdfSource, actual: PdfSource) {
  if (actual.sourceHash !== source.sourceHash || actual.diagnosticVersion !== source.diagnosticVersion ||
    reportSourceText(source.batch, source.candidate, source.runId, source.diagnosticVersion) !==
    reportSourceText(actual.batch, actual.candidate, actual.runId, actual.diagnosticVersion))
    throw new Error(PDF_SOURCE_CHANGED);
}
async function assertPdfSource(source: PdfSource) {
  assertSameSource(source, await prepareReviewedPdf(source.batch.id, source.runId, source.candidate.id));
}
const savedPdfFilter = (runId: string) => `RunId eq ${literal(runId)} and Code eq 'REVIEWED_PDF_SAVED'`;
/** 저장 이력(REVIEWED_PDF_SAVED)에서 이 원본의 PDF를 찾아 실제 파일의 크기·SHA256까지 맞으면 돌려준다 */
/** testMode: 지금 모드. 운영 모드면 테스트 모드에서 만든 PDF(시험 열람 계정에만 권한)는 다시 쓰지 않고 새로 만든다 (domain/noticeMode.ts pdfUsableIn) */
async function savedPdfFrom(source: PdfSource, logs: Row[], check: PdfSourceCheck, testMode: boolean): Promise<SavedPdf | null> {
  for (const log of [...logs].sort((a, b) => id(b) - id(a))) {
    const value = object(json(log.Detail, "PDF 저장 이력"));
    if (value.employeeId !== source.candidate.id || value.sourceHash !== source.sourceHash) continue;
    if (!pdfUsableIn(pdfMadeInTestMode(value, NOTICE_TEST_MODE), testMode)) continue;
    if (log.BatchKey !== source.batch.id || log.RunId !== source.runId || log.Severity !== "Info")
      throw new Error("PDF 저장 로그의 회차·실행·상태 불일치");
    const receipt = pdfReceipt(value, source);
    // 파일 받기와 원본 확인은 서로 기대지 않으므로 함께 한다(둘 다 통과해야 재사용한다)
    const [bytes] = await Promise.all([readPdfBinary(receipt.serverRelativePath), check(source)]);
    if (bytes.length !== receipt.bytes || await sha256(bytes.slice().buffer) !== receipt.sha256)
      throw new Error("저장된 PDF 파일의 크기·SHA256이 저장 이력과 다릅니다.");
    return receipt;
  }
  return null;
}
export async function findReviewedPdf(source: PdfSource): Promise<SavedPdf | null> {
  await assertPdfSource(source);
  const { testMode } = await loadNoticeRecipients();
  return savedPdfFrom(source, await readRows("CONTOSO_ValidationLogs", savedPdfFilter(source.runId)), assertPdfSource, testMode);
}
/** 메일 결과지 버튼에 넣을 주소 (식별 키 → 주소). 그 실행에서 저장한 PDF 중 식별 키마다 가장 나중 것.
 *  지금 검수 버전(diagnosticVersion)·원본 지문(sourceHash)과 맞는 PDF만 쓴다(findReviewedPdf와 같은 규칙). 검수를 다시 열어 고친 사람의 옛 PDF는 「PDF 없음」이 되어
 *  발송 게이트(assertNoticeReady)에서 막힌다 (검토 B#2) */
/** testMode: 이 주소를 쓸 모드. 넘기지 않으면 설정을 읽는다(읽지 못하면 던진다). 운영 모드면 테스트 모드에서 만든 PDF는 빼서 「PDF 없음」이 된다 */
export async function loadSavedPdfUrls(batchKey: string, runId: string, testMode?: boolean): Promise<Map<string, string>> {
  const mode = testMode ?? (await loadNoticeRecipients()).testMode;
  const logs = (await readRows("CONTOSO_ValidationLogs", `RunId eq ${literal(runId)} and Code eq 'REVIEWED_PDF_SAVED'`))
    .filter(log => log.BatchKey === batchKey && log.Severity === "Info");
  if (!logs.length) return new Map();
  return latestPdfUrls(logs.map(log => ({ id: id(log), detail: object(json(log.Detail, "PDF 저장 이력")) })),
    new URL(SITE).origin, ROOT, await currentPdfSources(batchKey, runId), { testMode: mode, legacyTestMode: NOTICE_TEST_MODE });
}
/** 사람마다 지금 PDF를 만들면 받을 검수 버전·원본 지문. prepareReviewedPdf와 같은 값(같은 스냅숏 · reportSourceText). 공개 실행이 바뀌었으면 비운다 */
async function currentPdfSources(batchKey: string, runId: string): Promise<Map<string, PdfCurrent>> {
  return pdfCurrentFrom(await loadSnapshot(batchKey), runId);
}
async function pdfCurrentFrom(snapshot: Snapshot, runId: string): Promise<Map<string, PdfCurrent>> {
  const current = new Map<string, PdfCurrent>();
  if (snapshot.run?.runId !== runId) return current;
  for (const candidate of snapshot.candidates) {
    const diagnosticVersion = snapshot.diagnosticVersions?.[candidate.id];
    if (!diagnosticVersion) continue;
    const sourceHash = await sha256(new TextEncoder().encode(reportSourceText(snapshot.batch, candidate, runId, diagnosticVersion)).buffer);
    current.set(candidate.id, { diagnosticVersion, sourceHash });
  }
  return current;
}
/** 대상자 사람 폴더(결과지/<연도-차수>/<분야>/<사람>)에 대상자 읽기 권한을 더한다 (02 C13, J84). 사이트 권한은 그대로 두고 이 폴더에만 더한다. 안내 메일은 보내지 않는다 */
async function grantOwnerFolder(source: PdfSource, owner: string, settings: EffectiveRecipients): Promise<string> {
  const item = body(await http({ method: "GET",
    uri: `_api/web/GetFolderByServerRelativePath(decodedurl=${literal(`${ROOT}/${owner}`)})/ListItemAllFields?$select=Id`,
    headers: { Accept: "application/json;odata=nometadata" } }));
  // 모드와 시험 열람 계정은 「관리」 탭 설정(없으면 앱 기본값). 저장 함수가 한 번 읽어 넘긴다 (저장 기록의 모드와 권한 대상이 같은 값이다)
  const testMode = settings.testMode;
  const needsTestGrantee = testMode || isReservedEmailDomain(source.candidate.email);
  const testGrantee = needsTestGrantee ? settings.pdfTestGrantee : "";
  if (needsTestGrantee && !testGrantee) throw new Error("결과지 시험 열람 계정이 비어 있어 대상자 폴더 권한을 줄 수 없습니다. 「관리」 탭에서 정하세요.");
  const { grantee, syntheticRecipient } = pdfGrantTarget(source.candidate.id, source.candidate.email, testMode, testGrantee);
  result(await SharePointService.GrantAccess(SITE, libraryId, number(item.Id, "대상자 폴더 ID"),
    { recipients: grantee, roleValue: READ_ROLE, sendEmail: false }), "대상자 폴더 권한 부여");
  await post("CONTOSO_ValidationLogs", { Title: `${source.runId}:pdf-share:${crypto.randomUUID()}`, RunId: source.runId,
    BatchKey: source.batch.id, Stage: 4, Severity: "Info", Code: "REVIEWED_PDF_SHARED",
    Detail: JSON.stringify({ employeeId: source.candidate.id, folder: `${ROOT}/${owner}`, grantee, role: "Read", testMode, syntheticRecipient }) });
  return grantee;
}
export function saveReviewedPdf(source: PdfSource, bytes: Uint8Array, pages: number): Promise<SavedPdf> {
  return storeReviewedPdf(source, bytes, pages, assertPdfSource, loadNoticeRecipients, async () => (await loadSnapshot(source.batch.id)).candidates);
}
/** 같은 사람 폴더에 다른 사람이 모이면 서로의 결과지를 열 수 있다(J84). 올리기 전에 두 가지로 막는다.
 *  ① 이 회차 스냅숏의 다른 대상자 중 같은 폴더 이름이 되는 사람(같은 실행 · 일괄 저장 동시 진행도 잡는다)
 *  ② 이 회차의 권한 기록(REVIEWED_PDF_SHARED)에 같은 폴더 · 다른 식별 키가 있는 경우(예전 실행에서 이미 권한을 준 사람) */
async function assertOwnPdfFolder(source: PdfSource, owner: string, peers: readonly CandidateRecord[]): Promise<void> {
  const folder = `${ROOT}/${owner}`;
  const fromSnapshot = pdfFolderClash(owner, source.candidate.id, peers.flatMap(peer => {
    try { return [{ employeeId: peer.id, folder: personPdfFolder(source.batch.id, peer) }]; } catch { return []; }
  }));
  if (fromSnapshot) throw new Error(pdfFolderClashText(folder, fromSnapshot));
  const shared = (await readRows("CONTOSO_ValidationLogs", `BatchKey eq ${literal(source.batch.id)} and Code eq 'REVIEWED_PDF_SHARED'`)).flatMap(log => {
    let detail: Record<string, unknown>;
    try { detail = object(json(log.Detail, "결과지 권한 기록")); } catch { return []; }
    return typeof detail.employeeId === "string" && typeof detail.folder === "string" ? [{ employeeId: detail.employeeId, folder: detail.folder }] : [];
  });
  const fromLogs = pdfFolderClash(folder, source.candidate.id, shared);
  if (fromLogs) throw new Error(pdfFolderClashText(folder, fromLogs));
}
/** 올리기 → 실제 파일 다시 받아 크기·SHA256 확인 → 권한 부여 → 저장 완료 기록. 그 사이마다 check로 공개 실행·검수 내용이 그대로인지 본다 */
async function storeReviewedPdf(source: PdfSource, bytes: Uint8Array, pages: number, check: PdfSourceCheck,
  recipients: () => Promise<EffectiveRecipients>, peers: () => Promise<readonly CandidateRecord[]>): Promise<SavedPdf> {
  assertPdfBytes(bytes);
  if (!Number.isInteger(pages) || pages < 1 || pages > 20) throw new Error("PDF 페이지 수가 올바르지 않습니다.");
  await check(source);
  // 모드 설정을 읽지 못하면 올리지도 권한을 주지도 않는다. 이 값으로 권한을 주고 저장 기록에 모드를 남긴다
  const settings = await recipients();
  // J84: 결과지/<연도-차수>/<분야 폴더>/<성명_사번>/<runId>/pdf-<식별 키>-<uuid>. 권한은 사람 폴더에만 준다
  const owner = personPdfFolder(source.batch.id, source.candidate);
  await assertOwnPdfFolder(source, owner, await peers());
  const folder = `${owner}/${source.runId}/pdf-${source.candidate.id}-${crypto.randomUUID()}`;
  result(await SharePointService.CreateNewFolder(SITE, libraryId, { path: folder }), "PDF 폴더 생성");
  const response = await client.executeAsync<{ dataset: string; folderPath: string; name: string; body: Uint8Array }, unknown>({
    connectorOperation: { tableName: "sharepointonline", operationName: "CreateFile",
      parameters: { dataset: SITE, folderPath: `/CONTOSO/${folder}`, name: "report.pdf", body: bytes } },
  });
  const metadata = object(result(response, "PDF 저장"), "PDF 파일 메타데이터");
  const path = text(metadata.Path, "PDF 저장 경로");
  const serverRelativePath = path.startsWith("/sites/") ? path : `${SITE_PATH}${path.startsWith("/") ? "" : "/"}${path}`;
  if (serverRelativePath !== `${ROOT}/${folder}/report.pdf` || number(metadata.Size, "PDF 저장 크기") !== bytes.length)
    throw new Error("PDF 서버 저장 경로 또는 크기가 예상과 다릅니다. 저장 완료로 처리하지 않았습니다.");
  const stored = await readPdfBinary(serverRelativePath);
  const hash = await sha256(bytes.slice().buffer);
  if (stored.length !== bytes.length || await sha256(stored.slice().buffer) !== hash)
    throw new Error("PDF 저장 후 실제 파일의 크기·SHA256이 다릅니다. 저장 완료로 처리하지 않았습니다.");
  // 대상자가 열 수 있어야 저장 완료다. 메일 결과지 링크(loadSavedPdfUrls)는 REVIEWED_PDF_SAVED 이력으로 만들어지므로 권한 부여를 먼저 끝내고,
  // 실패하면 SAVED를 남기지 않는다. 올린 폴더·파일은 그대로 두고, 다시 저장하면 새 폴더가 생긴다 (Wave 3 T9, 4-7).
  // 검수 내용이 업로드 중에 바뀌었다면 그 PDF에는 권한도 주지 않는다. 권한 부여가 걸린 시간만큼 SAVED 직전에 한 번 더 본다
  await check(source);
  let sharedWith: string;
  try { sharedWith = await grantOwnerFolder(source, owner, settings); }
  catch (error) {
    throw new Error(`PDF 파일은 올렸지만 대상자 폴더 읽기 권한 부여를 끝내지 못해 저장 완료로 기록하지 않았습니다. 이 PDF는 메일 결과지 링크로 쓰이지 않습니다. 원인을 고친 뒤 PDF를 다시 만들어 저장하세요(새 폴더가 만들어집니다). 원인: ${errorMessage(error)}`);
  }
  await check(source);
  const receipt: SavedPdf = { templateVersion: PDF_TEMPLATE_VERSION, batchKey: source.batch.id, runId: source.runId,
    employeeId: source.candidate.id, sourceHash: source.sourceHash, diagnosticVersion: source.diagnosticVersion,
    serverRelativePath, sha256: hash, bytes: stored.length, pages, createdAt: new Date().toISOString(), testMode: settings.testMode };
  await post("CONTOSO_ValidationLogs", { Title: `${source.runId}:pdf:${crypto.randomUUID()}`, RunId: source.runId,
    BatchKey: source.batch.id, Stage: 4, Severity: "Info", Code: "REVIEWED_PDF_SAVED", Detail: JSON.stringify(receipt) });
  return { ...receipt, sharedWith };
}

// ── 테스트 모드 (domain/noticeMode.ts) ──
/** 테스트 모드 목록 쓰기에서 운영 모드에서 만든 결과지(대상자 폴더 권한만 있음)도 시험 열람 계정이 열 수 있게, 그 계정에 대상자 폴더 읽기 권한을 더한다.
 *  이 실행의 권한 기록(REVIEWED_PDF_SHARED · REVIEWED_PDF_TEST_GRANT)에 같은 폴더 · 같은 계정이 있으면 건너뛴다 (실제 권한 목록을 다시 조회하지는 않는다).
 *  응시자에게 준 권한은 건드리지 않는다. 더 준 권한은 REVIEWED_PDF_TEST_GRANT(revocable)로 남겨 나중에 뺄 수 있다. 안내 메일은 보내지 않는다 */
export async function ensureTestGranteeAccess(batchKey: string, runId: string, items: readonly { employeeId: string; url: string }[], testGrantee: string): Promise<{ granted: number; skipped: number }> {
  if (!items.length) return { granted: 0, skipped: 0 };
  const grantee = testGrantee.trim().toLowerCase();
  if (!grantee) throw new Error("결과지 시험 열람 계정이 비어 있어 결과지 폴더 권한을 확인할 수 없습니다. 「관리」 탭에서 정하세요.");
  const people = items.map(item => {
    const folder = pdfOwnerFolderOfUrl(item.url, ROOT, PDF_OWNER_ROOT);
    if (!folder) throw new Error(`대상자 ${item.employeeId}의 결과지 주소가 대상자 폴더(${PDF_OWNER_ROOT}/…)가 아니어서 시험 열람 권한을 확인할 수 없습니다.`);
    return { employeeId: item.employeeId, folder: `${ROOT}/${folder}` };
  });
  const logs = (await readRows("CONTOSO_ValidationLogs", `RunId eq ${literal(runId)} and (Code eq 'REVIEWED_PDF_SHARED' or Code eq 'REVIEWED_PDF_TEST_GRANT')`))
    .filter(log => log.BatchKey === batchKey && log.Severity === "Info");
  const grants = logs.flatMap(log => {
    const detail = object(json(log.Detail, "결과지 권한 기록"));
    return typeof detail.folder === "string" && typeof detail.grantee === "string" ? [{ folder: detail.folder, grantee: detail.grantee }] : [];
  });
  const missing = missingTestGrants(people, grants, grantee);
  for (const person of missing) {
    const item = body(await http({ method: "GET",
      uri: `_api/web/GetFolderByServerRelativePath(decodedurl=${literal(person.folder)})/ListItemAllFields?$select=Id`,
      headers: { Accept: "application/json;odata=nometadata" } }));
    result(await SharePointService.GrantAccess(SITE, libraryId, number(item.Id, "대상자 폴더 ID"),
      { recipients: grantee, roleValue: READ_ROLE, sendEmail: false }), "시험 열람 계정 권한 추가");
    await post("CONTOSO_ValidationLogs", { Title: `${runId}:pdf-test-grant:${crypto.randomUUID()}`, RunId: runId,
      BatchKey: batchKey, Stage: 4, Severity: "Info", Code: "REVIEWED_PDF_TEST_GRANT",
      Detail: JSON.stringify({ employeeId: person.employeeId, folder: person.folder, grantee, role: "Read", reason: "테스트 모드 목록 쓰기: 운영 결과지를 시험 열람 계정이 열도록 추가", revocable: true }) });
  }
  return { granted: missing.length, skipped: people.length - missing.length };
}
export const NOTICE_LIST_MODE_CODE = "NOTICE_LIST_MODE";
/** 이 안내 건을 어느 모드로 썼는지 남긴다. 쓰기 전에 complete:false, 다 쓴 뒤 complete:true */
export async function recordNoticeListMode(batchKey: string, runId: string, noticeCode: string, testMode: boolean, settingsVersion: number | null, complete: boolean): Promise<void> {
  if (!runId) throw new Error("공개 실행이 없어 목록 쓰기 모드를 남길 수 없습니다.");
  await post("CONTOSO_ValidationLogs", { Title: `${runId}:notice-mode:${crypto.randomUUID()}`, RunId: runId, BatchKey: batchKey, Stage: 5, Severity: "Info",
    Code: NOTICE_LIST_MODE_CODE, Detail: JSON.stringify({ noticeCode, testMode, settingsVersion, complete }) });
}
/** 이 안내 건의 마지막 모드 기록. 없으면 null. 기록이 깨졌으면 던진다 */
export async function readNoticeListMode(batchKey: string, runId: string, noticeCode: string): Promise<WrittenMode | null> {
  if (!runId) return null;
  const logs = (await readRows("CONTOSO_ValidationLogs", `RunId eq ${literal(runId)} and Code eq '${NOTICE_LIST_MODE_CODE}'`))
    .filter(log => log.BatchKey === batchKey).sort((a, b) => id(b) - id(a));
  for (const log of logs) {
    const detail = object(json(log.Detail, "목록 쓰기 모드 기록"));
    if (detail.noticeCode !== noticeCode) continue;
    if (typeof detail.testMode !== "boolean" || typeof detail.complete !== "boolean") throw new Error("목록 쓰기 모드 기록이 올바르지 않습니다.");
    return { testMode: detail.testMode, complete: detail.complete };
  }
  return null;
}
/** 같은 회차·실행에서 여러 명의 PDF를 만들 때 쓰는 묶음. 회차 스냅숏·저장 이력은 처음 한 번만 읽고, 사람마다(그리고 올리기·권한 부여·저장 완료 기록 직전마다)
 *  회차·실행 행과 그 사람의 진단 행만 새로 읽어 바뀌지 않았는지 본다. 바뀌었으면 prepare는 스냅숏을 다시 읽고, 저장·재사용은 하지 않는다 */
export interface ReviewedPdfSession {
  prepare(employeeId: string): Promise<PdfSource>;
  find(source: PdfSource): Promise<SavedPdf | null>;
  save(source: PdfSource, bytes: Uint8Array, pages: number): Promise<SavedPdf>;
  /** 처음 읽은 스냅숏·저장 이력만으로(추가 요청 없이) 지금 검수 내용과 맞는 PDF 저장 이력이 있는 사람. 순서를 정하는 힌트이고, 재사용은 find가 확인한다 */
  likelySaved(): Promise<Set<string>>;
}
interface PdfBase { snapshot: Snapshot; stamp: string; saved: Row[] }
interface PdfState { stamp: string; diagnostics: Row[] }
// 결과지 내용을 정하는 회차·실행 값. 실행 Status는 검수 완료 처리로 AwaitingReview↔Completed가 오가므로 넣지 않는다(둘 다 허용은 아래에서 본다)
const PDF_RUN_FIELDS = ["Title", "BatchKey", "Step", "ResultCount", "ResultStorageVersion", "CriteriaVersion", "SourceManifest", "InputHash", "StartedAt", "FinishedAt"];
function pdfStamp(batches: Row[], key: string, runRowValue: Row): string {
  const current = batch(only(batches.filter(row => row.Title === key), "회차"));
  // 직전년도 확정 회차가 바뀌면(확정 취소·다시 처리) 결과지의 직전년도 점수가 바뀐다
  const previous = current.year >= PREVIOUS_RESULT_FROM_YEAR
    ? batches.map(batch).filter(row => row.year === current.year - 1).map(row => [row.id, row.status, row.activeRunId]).sort()
    : [];
  return JSON.stringify({ batch: [current.id, current.year, current.round, current.examDate, current.activeRunId, current.pendingRunId],
    run: PDF_RUN_FIELDS.map(field => runRowValue[field] ?? null), previous });
}
/** assertReviewRun과 같은 확인을 회차 목록·실행 행·이 사람의 진단 행을 함께 읽어 한다(앞뒤로 회차 행을 읽어 그 사이 실행이 바뀌지 않았는지 본다) */
async function readPdfState(key: string, runId: string, employeeId?: string): Promise<PdfState> {
  const [batches, runRowValue, diagnostics] = await Promise.all([
    readRows("CONTOSO_Batches"), runRow(runId),
    employeeId ? readRows("CONTOSO_Diagnostics", pdfDiagnosticFilter(runId, employeeId)) : Promise.resolve([] as Row[]),
  ]);
  const current = only(batches.filter(row => row.Title === key), "회차");
  if (current.ActiveRunId !== runId) throw new Error("새 실행이 요청되었습니다. 현재 실행을 다시 확인하세요.");
  if (current.PendingRunId && current.PendingRunId !== runId) {
    const pending = await readRows("CONTOSO_Runs", `Title eq ${literal(text(current.PendingRunId, "PendingRunId"))}`);
    if (pending.length !== 1 || pending[0].BatchKey !== key || !["Failed", "Cancelled"].includes(String(pending[0].Status)))
      throw new Error("새 실행이 요청되었습니다. 현재 실행을 다시 확인하세요.");
  }
  if (runRowValue.BatchKey !== key || !["AwaitingReview", "Completed"].includes(String(runRowValue.Status))) throw new Error("검수 가능한 실행 상태가 아닙니다.");
  const latest = await batchRow(key);
  if (latest.ActiveRunId !== current.ActiveRunId || latest.PendingRunId !== current.PendingRunId)
    throw new Error("새 실행이 요청되었습니다. 현재 실행을 다시 확인하세요.");
  return { stamp: pdfStamp(batches, key, runRowValue), diagnostics };
}
async function loadPdfBase(key: string, runId: string): Promise<PdfBase> {
  const before = await readPdfState(key, runId);
  const [snapshot, saved] = await Promise.all([loadSnapshot(key), readRows("CONTOSO_ValidationLogs", savedPdfFilter(runId))]);
  assertPreviousYearRead(snapshot);
  const after = await readPdfState(key, runId);
  if (before.stamp !== after.stamp || snapshot.batch.activeRunId !== runId)
    throw new Error("PDF 조회 중 공개 실행이 바뀌었습니다. 화면을 확인한 뒤 다시 시도하세요.");
  return { snapshot, stamp: after.stamp, saved };
}
const pdfVersionOf = (diagnostics: Row[], runId: string) => {
  if (diagnostics.length > 1) throw new Error("PDF 검수 진단 중복");
  return diagnostics[0] ? etag(diagnostics[0]) : autoVersion(runId);
};
export function reviewedPdfSession(key: string, runId: string): ReviewedPdfSession {
  let base: Promise<PdfBase> | null = null;
  let recipients: Promise<EffectiveRecipients> | null = null;
  // 실패한 읽기는 기억하지 않는다(다음 사람이 다시 읽는다)
  const reload = () => {
    const promise = loadPdfBase(key, runId);
    base = promise;
    promise.catch(() => { if (base === promise) base = null; });
    return promise;
  };
  const current = () => base ?? reload();
  const fresh = (b: PdfBase, state: PdfState, employeeId: string) =>
    state.stamp === b.stamp && pdfVersionOf(state.diagnostics, runId) === b.snapshot.diagnosticVersions?.[employeeId];
  const check: PdfSourceCheck = async source => {
    if (source.batch.id !== key || source.runId !== runId) throw new Error(PDF_SOURCE_CHANGED);
    const [b, state] = await Promise.all([current(), readPdfState(key, runId, source.candidate.id)]);
    if (state.stamp !== b.stamp || pdfVersionOf(state.diagnostics, runId) !== source.diagnosticVersion) throw new Error(PDF_SOURCE_CHANGED);
    assertSameSource(source, await pdfSourceFrom(b.snapshot, key, runId, source.candidate.id, state.diagnostics));
  };
  const loadRecipients = () => {
    if (recipients) return recipients;
    const promise = loadNoticeRecipients();
    recipients = promise;
    promise.catch(() => { if (recipients === promise) recipients = null; });
    return promise;
  };
  return {
    async prepare(employeeId) {
      assertPdfIds(key, runId, employeeId);
      let b = await current();
      let state = await readPdfState(key, runId, employeeId);
      if (!fresh(b, state, employeeId)) {
        // 다른 사람이 검수를 고쳤거나 실행 값이 바뀌었다. 스냅숏을 한 번 다시 읽고, 그래도 실행 값이 다르면 만들지 않는다
        b = await reload();
        state = await readPdfState(key, runId, employeeId);
        if (state.stamp !== b.stamp) throw new Error("PDF 조회 중 공개 실행이 바뀌었습니다. 화면을 확인한 뒤 다시 시도하세요.");
      }
      return pdfSourceFrom(b.snapshot, key, runId, employeeId, state.diagnostics);
    },
    async find(source) {
      const [b, settings] = await Promise.all([current(), loadRecipients()]);
      return savedPdfFrom(source, b.saved, check, settings.testMode);
    },
    save: (source, bytes, pages) => storeReviewedPdf(source, bytes, pages, check, loadRecipients, async () => (await current()).snapshot.candidates),
    async likelySaved() {
      const [b, { testMode }] = await Promise.all([current(), loadRecipients()]);
      const sources = await pdfCurrentFrom(b.snapshot, runId);
      const saved = new Set<string>();
      for (const log of b.saved) {
        if (log.BatchKey !== key || log.Severity !== "Info") continue;
        let detail: Record<string, unknown>;
        try { detail = object(json(log.Detail, "PDF 저장 이력")); } catch { continue; }
        const now = sources.get(String(detail.employeeId));
        if (now && detail.templateVersion === PDF_TEMPLATE_VERSION && detail.sourceHash === now.sourceHash && detail.diagnosticVersion === now.diagnosticVersion &&
          pdfUsableIn(pdfMadeInTestMode(detail, NOTICE_TEST_MODE), testMode))
          saved.add(String(detail.employeeId));
      }
      return saved;
    },
  };
}

// 앱 내장 처리의 Run 기록 모듈(src/engine/run)이 같은 목록 읽기·쓰기 경로(readRows·post·merge)를 그대로 쓰도록 잇는다. 새 SDK 호출은 없다.
export const sharePointListStore: ListStore = {
  read: (list, where = {}) => readRows(list, Object.entries(where).map(([key, value]) => {
    if (!/^[A-Za-z]+$/.test(key)) throw new Error("허용되지 않는 열");
    return `${key} eq ${typeof value === "number" ? String(value) : literal(value)}`;
  }).join(" and ")),
  create: (list, fields) => post(list, fields),
  update: (list, row, fields) => merge(list, row, fields),
};
