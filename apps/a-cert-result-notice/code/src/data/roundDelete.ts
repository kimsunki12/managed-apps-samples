// 회차 삭제 (결정 J33): 목록 · 폴더 읽기와 지우기. 커넥터 호출(http)을 받아서 쓰므로 시험에서는 메모리 가짜 SharePoint를 끼운다.
// 실제 연결은 data/roundDeleteLive.ts. 판단(막는 이유 · 순서 · 폴더 모양)은 domain/roundDelete.ts
//
// 두 번에 나눠 한다
//   surveyRound  읽기만 한다. 항목별 건수 · 막는 이유 · 발송 이력 분류를 돌려준다 (확인 화면)
//   deleteRound  회차 키를 직접 입력했는지 확인하고, 다시 읽어 막는 이유가 없을 때만 DELETE_STEPS 순서대로 지운다
// 지우기는 항목마다 SharePoint 휴지통으로 보낸다(recycle()). 앱에서는 되돌릴 수 없지만 관리자가 휴지통에서 살릴 수 있고, 같은 키로 다시 만들 수 있다
// 이미 없는 항목(404)은 지운 것으로 본다. 그래서 중간에 멈춘 뒤 다시 시도해도 안전하다
import { ownerFolder } from "./pdfSharing.ts";
import { NOTICE_TITLE, RECIPIENT_TITLE, type NoticeHttp } from "./noticeWriter.ts";
import type { Row } from "../domain/noticePlan.ts";
import { isBatchKey } from "../domain/intakeKeys.ts";
import { baseNoticeCode, isRoundNoticeCode } from "../domain/noticeScope.ts";
import {
  BATCH_KEY_LISTS, DELETED_RESULT_FOLDERS, DELETE_STEPS, RUN_ID_ONLY_LISTS, assertDeletableFolder, blockReasons, ownedNoticeCodes, overlappingKeys, ownerRoundFolder,
  ownerRoundFolderOfPath, resultRoundFolder, roundFolders, statusWarnings, summarizeSent, typedKeyMatches, type CountLine, type DeleteFacts, type DeleteOutcome, type DeleteStep, type SentSummary,
} from "../domain/roundDelete.ts";

export interface RoundDeleteEnv {
  http: NoticeHttp;
  /** 라이브러리 루트 (예: /sites/…/CONTOSO) */
  root: string;
  testMailboxes: readonly string[];
  now?: () => number;
}

const H_READ = { Accept: "application/json;odata=minimalmetadata" };
const H_WRITE = { Accept: "application/json;odata=nometadata", "Content-Type": "application/json;odata=nometadata" };
const lit = (v: string) => `'${v.replaceAll("'", "''")}'`;
const listUri = (title: string) => `_api/web/lists/getbytitle('${title}')/items`;
const folderUri = (path: string) => `_api/web/GetFolderByServerRelativePath(decodedurl=${lit(path)})`;
const text = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));
const isGone = (e: unknown) => /\b404\b|does not exist|not found|존재하지|찾을 수 없/i.test(e instanceof Error ? e.message : String(e));

const PAGE = 1000;
/** 한 목록 한 조건에서 읽는 최대 쪽 수. 넘으면 capped (대상자 행은 막고, 건수는 「이상」으로 본다) */
const MAX_PAGES = 30;
const CONCURRENCY = 4;
const MAX_DELETE_ROUNDS = 200;

/** Id 순으로 쪽을 넘기며 읽는다 (nextLink를 따라가지 않으므로 주소를 다시 만들 필요가 없다). filter가 빈 문자열이면 전체 */
async function readAll(http: NoticeHttp, title: string, filter: string, select: string, maxPages = MAX_PAGES): Promise<{ rows: Row[]; capped: boolean }> {
  const rows: Row[] = [];
  let last = 0;
  for (let page = 0; page < maxPages; page++) {
    const where = filter ? `(${filter}) and Id gt ${last}` : `Id gt ${last}`;
    const got = (await http({ method: "GET", uri: `${listUri(title)}?$select=${select}&$orderby=Id&$top=${PAGE}&$filter=${encodeURIComponent(where)}`, headers: H_READ })).value as Row[] | undefined;
    const chunk = got ?? [];
    rows.push(...chunk);
    if (chunk.length < PAGE) return { rows, capped: false };
    last = Math.max(...chunk.map((r) => Number(r.Id)));
  }
  return { rows, capped: true };
}

async function mapLimit<T, R>(items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += CONCURRENCY) out.push(...await Promise.all(items.slice(i, i + CONCURRENCY).map(work)));
  return out;
}

// ───── 읽기: 확인 화면 ─────

export interface RoundPlan {
  key: string;
  runIds: string[];
  noticeCodes: string[];
  /** 새 구조의 이 분야 회차 결과지 폴더 <root>/결과지/<연도-차수>/<분야 폴더> (resultBatchFolder). 있든 없든 늘 지우기를 시도한다(없으면 404로 넘어감). 차수 폴더는 건드리지 않는다 */
  resultFolder: string;
  /** 옛 구조의 대상자별 결과지 폴더 후보 <root>/결과지/<이메일>/<키> (Candidates 이메일 + PDF 저장 이력 경로) */
  ownerFolders: string[];
}

export interface RoundSurvey {
  key: string;
  plan: RoundPlan;
  facts: DeleteFacts;
  sent: SentSummary;
  /** 비어 있으면 지울 수 있다 */
  blocks: string[];
  /** 진행 상태 때문에 예전에는 막았지만 지금은 허용하는 것(경고만) */
  warnings: string[];
  /** 항목별 건수 (확인 화면) */
  counts: CountLine[];
}

export interface SurveyOptions {
  /** 폴더가 실제로 있는지 하나씩 읽는다(확인 화면용). 지우기 직전의 다시 읽기는 끈다 (없는 폴더는 지울 때 404로 넘어간다) */
  checkFolders?: boolean;
  onProgress?: (message: string) => void;
}

async function folderInfo(http: NoticeHttp, path: string): Promise<{ exists: boolean; items: number }> {
  try {
    const row = await http({ method: "GET", uri: `${folderUri(path)}?$select=Exists,ItemCount`, headers: H_READ });
    if (row.Exists === false) return { exists: false, items: 0 };
    return { exists: true, items: Number(row.ItemCount ?? 0) || 0 };
  } catch (e) {
    if (isGone(e)) return { exists: false, items: 0 };
    throw e;
  }
}

export async function surveyRound(env: RoundDeleteEnv, key: string, options: SurveyOptions = {}): Promise<RoundSurvey> {
  if (!isBatchKey(key)) throw new Error("회차 키 형식 오류");
  const { http, root } = env;
  const say = options.onProgress ?? (() => {});
  const filterKey = `BatchKey eq ${lit(key)}`;

  say("회차 · 처리 요청을 읽는 중");
  const batches = await readAll(http, "CONTOSO_Batches", "", "Id,Title,Status,PendingRunId");
  const allKeys = batches.rows.map((r) => text(r.Title));
  const batchRow = batches.rows.find((r) => text(r.Title) === key);
  const runs = (await readAll(http, "CONTOSO_Runs", filterKey, "Id,Title,Status")).rows.map((r) => ({ runId: text(r.Title), status: text(r.Status) }));

  say("발송용 안내 · 대상자를 읽는 중");
  const base = baseNoticeCode({ year: 0, round: 0, id: key });
  const noticeRead = await readAll(http, NOTICE_TITLE, `NoticeCode eq ${lit(base)} or startswith(NoticeCode,${lit(`${base}-`)})`, "Id,NoticeCode,NoticeStatus,RunRequest,AppLockId,Modified");
  const owned = new Set(ownedNoticeCodes(key, noticeRead.rows.map((r) => text(r.NoticeCode))));
  const notices = noticeRead.rows.filter((r) => owned.has(text(r.NoticeCode))).map((r) => ({
    code: text(r.NoticeCode), status: text(r.NoticeStatus), runRequest: text(r.RunRequest), appLockId: text(r.AppLockId), modifiedMs: Date.parse(text(r.Modified)) || 0,
  }));
  const noticeCodes = [...owned];

  const recipients: Row[] = [];
  let recipientsCapped = false;
  for (const code of noticeCodes) {
    const got = await readAll(http, RECIPIENT_TITLE, `NoticeCode eq ${lit(code)}`, "Id,SendStatus,ErrorMessage,RecipientEmail");
    recipients.push(...got.rows);
    recipientsCapped ||= got.capped;
  }
  const sent = summarizeSent(recipients.map((r) => ({ status: text(r.SendStatus), email: text(r.RecipientEmail), errorMessage: text(r.ErrorMessage) })), env.testMailboxes, recipientsCapped);

  say("처리용 목록의 행 수를 세는 중");
  const counts = new Map<string, number>();
  const cappedLists: string[] = [];
  const note = (title: string, n: number, capped: boolean) => { counts.set(title, (counts.get(title) ?? 0) + n); if (capped) cappedLists.push(title); };
  const runIds = runs.map((r) => r.runId);
  for (const title of BATCH_KEY_LISTS) {
    const got = await readAll(http, title, filterKey, "Id");
    note(title, got.rows.length, got.capped);
  }
  for (const title of RUN_ID_ONLY_LISTS) {
    for (const id of runIds) { const got = await readAll(http, title, `RunId eq ${lit(id)}`, "Id"); note(title, got.rows.length, got.capped); }
  }

  // 결과지 PDF 폴더: 새 구조는 이 분야 회차 폴더 하나(결과지/<연도-차수>/<분야 폴더>). 옛 구조(이 변경 전 저장분)는 대상자별 폴더라
  // 응시자 이메일에서 짐작한 폴더 + PDF 저장 이력이 적어 둔 경로를 합쳐 빠뜨리지 않는다
  const resultFolder = resultRoundFolder(root, key);
  const owners = new Set<string>();
  const candidates = await readAll(http, "CONTOSO_Candidates", filterKey, "Id,Email");
  for (const r of candidates.rows) {
    try { owners.add(ownerRoundFolder(root, ownerFolder(text(r.Email)), key)); } catch { /* 폴더 이름으로 쓸 수 없는 이메일이면 그 폴더도 만들어진 적이 없다 */ }
  }
  const receipts = await readAll(http, "CONTOSO_ValidationLogs", `${filterKey} and Code eq 'REVIEWED_PDF_SAVED'`, "Id,Detail");
  for (const r of receipts.rows) {
    try {
      const path = (JSON.parse(text(r.Detail)) as { serverRelativePath?: unknown }).serverRelativePath;
      const folder = typeof path === "string" ? ownerRoundFolderOfPath(path, root, key) : null;
      if (folder && folder !== resultFolder) owners.add(folder);
    } catch { /* 이력 형식이 다르면 이메일 쪽 후보만 쓴다 */ }
  }
  const plan: RoundPlan = { key, runIds, noticeCodes, resultFolder, ownerFolders: [...owners] };

  const facts: DeleteFacts = {
    key, batchFound: Boolean(batchRow), batchStatus: text(batchRow?.Status), pendingRunId: text(batchRow?.PendingRunId),
    allKeys, runs, notices, noticesTruncated: noticeRead.capped, sent, nowMs: (env.now ?? Date.now)(),
  };
  const blocks = blockReasons(facts);
  const warnings = statusWarnings(facts);
  const lines: CountLine[] = [];
  const cnt = (title: string) => counts.get(title) ?? 0;
  const approx = (title: string) => (cappedLists.includes(title) ? "읽는 상한 이상" : undefined);
  lines.push({ label: "회차 행", count: batchRow ? 1 : 0 });
  lines.push({ label: "처리 요청(실행) 행", count: runs.length });
  lines.push({ label: "응시자 행", count: cnt("CONTOSO_Candidates"), note: approx("CONTOSO_Candidates") });
  lines.push({ label: "결과 행", count: cnt("CONTOSO_Results"), note: approx("CONTOSO_Results") });
  lines.push({ label: "진단 · 검수 행", count: cnt("CONTOSO_Diagnostics"), note: approx("CONTOSO_Diagnostics") });
  lines.push({ label: "검증 · 처리 기록", count: cnt("CONTOSO_ValidationLogs"), note: approx("CONTOSO_ValidationLogs") });
  lines.push({ label: "문항 행", count: cnt("CONTOSO_QuestionBank"), note: approx("CONTOSO_QuestionBank") });
  lines.push({ label: "문항 응답 행", count: cnt("CONTOSO_Responses"), note: approx("CONTOSO_Responses") });
  lines.push({ label: "영역별 결과 행", count: cnt("CONTOSO_SkillResults"), note: approx("CONTOSO_SkillResults") });
  lines.push({ label: "발송용 결과안내 행", count: notices.length });
  lines.push({ label: "발송용 대상자 행", count: recipients.length, note: recipientsCapped ? "읽는 상한 이상" : undefined });

  if (options.checkFolders !== false) {
    say("라이브러리 폴더를 확인하는 중");
    const [source, run, result] = await Promise.all([...roundFolders(root, key), plan.resultFolder].map((p) => folderInfo(http, p)));
    lines.push({ label: "원천 폴더(SharePoint에서 직접 올린 원본)", count: source.exists ? source.items : 0, note: source.exists ? "바로 아래 파일 · 분야 폴더 수. 분야 폴더 안의 파일도 폴더째 함께 지워짐" : "없음" });
    lines.push({ label: "실행 폴더(앱으로 올린 원본 · 처리 결과)", count: run.exists ? run.items : 0, note: run.exists ? "항목 수" : "없음" });
    const found = (await mapLimit(plan.ownerFolders, (p) => folderInfo(http, p))).filter((f) => f.exists).length;
    const fieldFolder = plan.resultFolder.slice(root.length + 1);
    const parts = [result.exists ? `${fieldFolder} 1개(사람 폴더 ${result.items}개 · PDF가 폴더째 함께 지워짐)` : `${fieldFolder} 없음`, `옛 구조 결과지/<이메일>/<키> ${found}개`];
    lines.push({ label: "결과지 PDF 폴더", count: (result.exists ? 1 : 0) + found, note: `${parts.join(" · ")}. 같은 차수의 다른 분야 폴더 · 차수 폴더 · 대상자 폴더와 읽기 권한은 그대로` });
  }
  return { key, plan, facts, sent, blocks, warnings, counts: lines };
}

// ───── 지우기 ─────

async function recycle(http: NoticeHttp, uri: string): Promise<boolean> {
  try { await http({ method: "POST", uri: `${uri}/recycle()`, headers: { ...H_WRITE, "IF-MATCH": "*" } }); return true; }
  catch (e) { if (isGone(e)) return false; throw e; }
}

/** 조건에 맞는 행을 모두 휴지통으로. 한 쪽을 지우고 다시 읽어 빌 때까지 반복한다 (지운 행이 다시 보이면 반영 안 된 것이라 멈춘다) */
async function recycleRows(http: NoticeHttp, title: string, filter: string): Promise<number> {
  let total = 0;
  let previous = "";
  for (let round = 0; round < MAX_DELETE_ROUNDS; round++) {
    const { rows } = await readAll(http, title, filter, "Id", 1);
    if (!rows.length) return total;
    const ids = rows.map((r) => Number(r.Id));
    const signature = ids.join(",");
    if (signature === previous) throw new Error(`「${title}」 행이 지워지지 않았습니다(삭제 요청이 반영되지 않음).`);
    previous = signature;
    await mapLimit(ids, (id) => recycle(http, `${listUri(title)}(${id})`));
    total += ids.length;
  }
  throw new Error(`「${title}」 행이 너무 많아 한 번에 끝내지 못했습니다. 다시 시도하면 이어서 지웁니다.`);
}

async function recycleFolder(env: RoundDeleteEnv, key: string, path: string): Promise<boolean> {
  assertDeletableFolder(path, env.root, key);
  return recycle(env.http, folderUri(path));
}

export interface DeleteOptions { onProgress?: (message: string) => void }

/** 회차를 지운다. 키 입력이 다르면 아무 요청도 보내지 않는다. 다시 읽어 막는 이유가 있으면 던진다 (아무것도 지우지 않음) */
export async function deleteRound(env: RoundDeleteEnv, key: string, typedKey: string, options: DeleteOptions = {}): Promise<DeleteOutcome> {
  if (!isBatchKey(key)) throw new Error("회차 키 형식 오류");
  if (!typedKeyMatches(typedKey, key)) throw new Error("입력한 회차 키가 지울 회차와 다릅니다. 아무것도 지우지 않았습니다.");
  const say = options.onProgress ?? (() => {});
  const survey = await surveyRound(env, key, { checkFolders: false, onProgress: say });
  if (survey.blocks.length) throw new Error(`지울 수 없습니다: ${survey.blocks.join(" / ")}`);
  const { plan } = survey;
  // 다른 회차의 안내 코드를 지우지 않도록 한 번 더 확인
  const base = baseNoticeCode({ year: 0, round: 0, id: key });
  if (overlappingKeys(key, survey.facts.allKeys).length || plan.noticeCodes.some((c) => !isRoundNoticeCode(c, base))) throw new Error("회차 키가 겹쳐 지울 수 없습니다.");

  const deleted: Record<string, number> = {};
  const add = (label: string, n: number) => { deleted[label] = (deleted[label] ?? 0) + n; };
  const run: Record<DeleteStep, () => Promise<void>> = {
    "owner-folders": async () => {
      say("결과지 분야 회차 폴더 지우는 중");
      if (await recycleFolder(env, key, plan.resultFolder)) add(DELETED_RESULT_FOLDERS, 1);
      for (const path of plan.ownerFolders) { say("옛 구조 대상자별 결과지 폴더 지우는 중"); if (await recycleFolder(env, key, path)) add(DELETED_RESULT_FOLDERS, 1); }
    },
    "round-folders": async () => {
      for (const path of roundFolders(env.root, key)) { say("회차 폴더 지우는 중"); if (await recycleFolder(env, key, path)) add("회차 폴더", 1); }
    },
    "notice-recipients": async () => {
      for (const code of plan.noticeCodes) { say("발송용 대상자 행 지우는 중"); add("발송용 대상자 행", await recycleRows(env.http, RECIPIENT_TITLE, `NoticeCode eq ${lit(code)}`)); }
    },
    "notice-rows": async () => {
      for (const code of plan.noticeCodes) { say("발송용 결과안내 행 지우는 중"); add("발송용 결과안내 행", await recycleRows(env.http, NOTICE_TITLE, `NoticeCode eq ${lit(code)}`)); }
    },
    "run-children": async () => {
      for (const title of RUN_ID_ONLY_LISTS) for (const id of plan.runIds) { say("문항 응답 · 영역별 결과 지우는 중"); add(title, await recycleRows(env.http, title, `RunId eq ${lit(id)}`)); }
    },
    "batch-children": async () => {
      for (const title of BATCH_KEY_LISTS) { say(`${title} 지우는 중`); add(title, await recycleRows(env.http, title, `BatchKey eq ${lit(key)}`)); }
    },
    runs: async () => { say("처리 요청 행 지우는 중"); add("CONTOSO_Runs", await recycleRows(env.http, "CONTOSO_Runs", `BatchKey eq ${lit(key)}`)); },
    batch: async () => { say("회차 행 지우는 중"); add("CONTOSO_Batches", await recycleRows(env.http, "CONTOSO_Batches", `Title eq ${lit(key)}`)); },
  };

  for (let i = 0; i < DELETE_STEPS.length; i++) {
    const step = DELETE_STEPS[i];
    try { await run[step](); }
    catch (e) {
      return { ok: false, failedStep: step, message: e instanceof Error ? e.message : String(e), deleted, remainingSteps: DELETE_STEPS.slice(i) as DeleteStep[] };
    }
  }
  return { ok: true, deleted };
}
