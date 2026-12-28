// 기준정보 업로드 저장·읽기 (기준정보_업로드_설계안 6장). 새 리스트는 모델 재생성 없이 SharePointService 범용 함수로 다룸
import { SharePointService } from "../../generated/services/SharePointService";
import { TheatersService } from "../../generated/services/TheatersService";
import { ActivityLogService } from "../../generated/services/ActivityLogService";
import type { TheatersWrite } from "../../generated/models/TheatersModel";
import type { ActivityLogWrite } from "../../generated/models/ActivityLogModel";
import { logFields } from "./dept";
import { SITE_URL, currentUser, listSalesFiles, loadSpFile, type SalesFileInfo } from "./sp";
import { parseCsvObjects } from "../lib/upload/csv";
import { addDays, isoWeek, splitAliases, weekRange, type SiteRef } from "../lib/upload/normalize";
import { buildMovieIndex, type MovieIndex } from "../lib/upload/plan";
import type { Diff, HallItem, QtyItem } from "../lib/upload/formats";
import { salesFreshness } from "../lib/freshness";

type Props = Record<string, unknown>;
const props = (it: unknown): Props => (((it as { dynamicProperties?: Props })?.dynamicProperties ?? it) ?? {}) as Props;
const str = (v: unknown): string => {
  if (v == null) return "";
  if (typeof v !== "object") return String(v);
  const o = v as { Value?: unknown; DisplayName?: unknown };
  return String(o.Value ?? o.DisplayName ?? "");
};
const numOr = (v: unknown): number | null => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const choice = (v: string | null | undefined): any => (v ? { Value: v } : null);
const pad = (x: number) => String(x).padStart(2, "0");
const stamp = (iso: string) => {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

function ok<T>(r: { success: boolean; data?: T; error?: unknown }, what: string): T {
  if (!r.success) throw new Error(`${what}: ${(r.error as Error | undefined)?.message ?? "실패"}`);
  return r.data as T;
}

async function getRows(table: string, orderby?: string, top = 5000, filter?: string): Promise<Props[]> {
  const r = ok(await SharePointService.GetItems(SITE_URL, table, filter, orderby, top), `${table} 읽기`);
  return (r?.value ?? []).map(props);
}
const postRow = async (table: string, item: Props) => props(ok(await SharePointService.PostItem(SITE_URL, table, item), `${table} 저장`));
const patchRow = async (table: string, id: number, item: Props) => ok(await SharePointService.PatchItem(SITE_URL, table, id, item), `${table} 수정`);

export const LIST = { uploads: "MasterUploads", halls: "TheaterFormats", qty: "IMCFixedQty" } as const;
export const UPLOAD_LOG = "기준정보 업로드";

export type DataKind = "극장기준정보" | "특별관보유" | "운영계획" | "실적" | "IMC고정수량" | "부서구성원";
export type Dept = "공통" | "콘텐츠운영" | "IMC";
export const KIND_DEPT: Record<DataKind, Dept> = { 극장기준정보: "공통", 운영계획: "공통", 실적: "공통", 특별관보유: "IMC", IMC고정수량: "IMC", 부서구성원: "공통" };
export type UploadStatus = "반영" | "경고포함반영" | "취소";

// ActivityLog: 로그인 사용자 이름·이메일과 부서(특별관·고정 수량은 IMC, 나머지는 공통)
async function writeLog(dept: Dept, title: string, detail: string) {
  return ActivityLogService.create({ Title: title.slice(0, 250), ...(await logFields(dept)), Detail: detail } as ActivityLogWrite);
}

// ---------- 업로드 기록 (MasterUploads) ----------
export interface UploadRec {
  id: number;
  file: string;
  kind: string;
  dept: string;
  stored: string;
  rows: number | null;
  warns: number | null;
  start: string;
  end: string;
  yearWeek: string;
  status: string;
  source: string;
  hash: string;
  who: string;
  at: string;
  atIso: string;
  columnMap: string;
  checkResult: string;
}

const day = (v: unknown) => {
  const s = str(v);
  if (!s) return "";
  if (!s.includes("T")) return s.slice(0, 10);
  const d = new Date(s);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

function toUpload(x: Props): UploadRec {
  const created = str(x.Created);
  return {
    id: Number(x.ID ?? x.Id ?? 0),
    file: str(x.Title),
    kind: str(x.DataKind),
    dept: str(x.Department),
    stored: str(x.StoredFile),
    rows: numOr(x.RowCount),
    warns: numOr(x.WarnCount),
    start: day(x.DataStart),
    end: day(x.DataEnd),
    yearWeek: str(x.YearWeek),
    status: str(x.UploadStatus),
    source: str(x.Source) || "엑셀",
    hash: str(x.SourceHash),
    who: str(x.UploaderName) || str(x.Author),
    at: stamp(created),
    atIso: created,
    columnMap: str(x.ColumnMap),
    checkResult: str(x.CheckResult),
  };
}

export async function loadUploads(): Promise<UploadRec[]> {
  return (await getRows(LIST.uploads, "ID desc", 500)).map(toUpload).sort((a, b) => b.id - a.id);
}

/** 미리보기를 시작한 뒤 같은 종류를 다른 사람이 올렸는지 (6.5 1번) */
export async function newerUpload(kind: DataKind, sinceId: number): Promise<UploadRec | null> {
  const all = await loadUploads();
  return all.find((u) => u.kind === kind && u.status !== "취소" && u.id > sinceId) ?? null;
}

// ---------- 극장 (별칭 포함) ----------
export interface TheaterRef extends SiteRef { id: number; aliasText: string; fabrikamNo: string; seats: number | null }

export async function loadTheaterRefs(): Promise<TheaterRef[]> {
  const list = ok(await TheatersService.getAll({ top: 1000 }), "Theaters 읽기") ?? [];
  return list.map((t) => ({
    id: t.ID ?? 0,
    code: t.SiteCode ?? "",
    name: t.Title,
    op: t.EventOp?.Value ?? "",
    aliases: splitAliases(t.NameAliases),
    aliasText: t.NameAliases ?? "",
    fabrikamNo: t.FabrikamSiteNo ?? "",
    seats: t.Seats ?? null,
  }));
}

/** 새 극장 임시 코드 NEW-001, NEW-002 … (이미 쓰는 번호 다음부터) */
export function nextNewCodes(theaters: { code: string }[], n: number, prefix: string): string[] {
  const used = theaters.map((t) => (t.code.startsWith(prefix) ? Number(t.code.slice(prefix.length)) : 0)).filter(Number.isFinite);
  const start = Math.max(0, ...used) + 1;
  return Array.from({ length: n }, (_, i) => `${prefix}${String(start + i).padStart(3, "0")}`);
}

/** 별칭이 이미 다른 극장 이름·별칭이면 그 극장 (저장을 막음) */
export function aliasOwner(theaters: TheaterRef[], alias: string, exceptId?: number): TheaterRef | null {
  const k = alias.trim();
  return theaters.find((t) => t.id !== exceptId && (t.name === k || (t.aliases ?? []).includes(k))) ?? null;
}

/** 엑셀 이름 → 앱 극장 처리 (5.1 확인 화면) */
export type SiteFix = { how: "new" } | { how: "link"; id: number; remember: boolean } | { how: "skip" };
/** 새 극장 이름 = 엑셀 이름에서 앞의 'Fabrikam' 를 뗀 것 */
export const newSiteName = (raw: string) => raw.replace(/^\s*Fabrikam\s*/i, "").trim() || raw.trim();
const aliasJoin = (prev: string, alias: string) => [...splitAliases(prev), alias.trim()].filter((v, i, xs) => xs.indexOf(v) === i).join("\n");

/** 별칭만 저장 (특별관·고정 수량 업로드의 '별칭으로 기억'). 실패한 극장 이름을 돌려줌 */
export async function saveAliases(aliases: AliasAdd[]): Promise<string[]> {
  const fails: string[] = [];
  for (const a of aliases) {
    const r = await TheatersService.update(String(a.id), { NameAliases: aliasJoin(a.prev, a.alias) }).catch((e: Error) => ({ success: false, error: e }));
    if (!r.success) fails.push(a.site);
  }
  return fails;
}

// ---------- 특별관 보유 · IMC 고정 수량 ----------
const yes = (v: unknown) => v !== false && str(v) !== "false" && str(v) !== "No";

export async function loadHalls(): Promise<HallItem[]> {
  return (await getRows(LIST.halls, "ID asc")).map((x) => ({
    id: numOr(x.ID) ?? undefined,
    title: str(x.Title),
    code: str(x.SiteCode),
    format: str(x.Format),
    screens: numOr(x.ScreenCount),
    seats: numOr(x.FormatSeats),
    active: yes(x.IsActive),
    note: str(x.FormatNote),
  }));
}

export async function loadQty(): Promise<QtyItem[]> {
  return (await getRows(LIST.qty, "ID asc")).map((x) => ({
    id: numOr(x.ID) ?? undefined,
    title: str(x.Title),
    code: str(x.SiteCode),
    format: str(x.Format),
    qty: numOr(x.FixedQty) ?? 0,
    active: yes(x.IsActive),
    note: str(x.QtyNote),
  }));
}

export interface RowJob { label: string; run: () => Promise<unknown> }
export interface JobFail { label: string; error: string; job: RowJob }

/** 행 단위 저장. 진행률을 알리고 실패한 행만 모아 돌려줌 (다시 시도는 실패 행만) */
export async function runJobs(jobs: RowJob[], onProgress: (done: number, total: number) => void, parallel = 4): Promise<JobFail[]> {
  const fails: JobFail[] = [];
  let next = 0, done = 0;
  onProgress(0, jobs.length);
  const worker = async () => {
    while (next < jobs.length) {
      const job = jobs[next++];
      try { await job.run(); } catch (e) { fails.push({ label: job.label, error: (e as Error).message, job }); }
      onProgress(++done, jobs.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(parallel, jobs.length) }, worker));
  return fails;
}

export function hallJobs(d: Diff<HallItem>, nameOf: (code: string) => string): RowJob[] {
  const body = (h: HallItem): Props => ({
    Title: `${nameOf(h.code)} ${h.format}`, SiteCode: h.code, Format: choice(h.format),
    ScreenCount: h.screens, FormatSeats: h.seats, IsActive: h.active !== false, FormatNote: h.note ?? "",
  });
  return [
    ...d.add.map((h) => ({ label: `${nameOf(h.code)} ${h.format} 추가`, run: () => postRow(LIST.halls, body(h)) })),
    ...d.change.map(({ before, after }) => ({ label: `${nameOf(after.code)} ${after.format} 변경`, run: () => patchRow(LIST.halls, before.id!, body(after)) })),
    ...d.off.map((h) => ({ label: `${nameOf(h.code)} ${h.format} 끔`, run: () => patchRow(LIST.halls, h.id!, { IsActive: false }) })),
  ];
}

export function qtyJobs(d: Diff<QtyItem>, nameOf: (code: string) => string, uploadId?: number): RowJob[] {
  const body = (q: QtyItem): Props => ({
    Title: `${nameOf(q.code)} ${q.format}`, SiteCode: q.code, Format: choice(q.format),
    FixedQty: q.qty, IsActive: q.active !== false, QtyNote: q.note ?? "", ...(uploadId ? { LastUploadId: uploadId } : {}),
  });
  return [
    ...d.add.map((q) => ({ label: `${nameOf(q.code)} ${q.format} 추가`, run: () => postRow(LIST.qty, body(q)) })),
    ...d.change.map(({ before, after }) => ({ label: `${nameOf(after.code)} ${after.format} 변경`, run: () => patchRow(LIST.qty, before.id!, body(after)) })),
    ...d.off.map((q) => ({ label: `${nameOf(q.code)} ${q.format} 끔`, run: () => patchRow(LIST.qty, q.id!, { IsActive: false, ...(uploadId ? { LastUploadId: uploadId } : {}) }) })),
  ];
}

// ---------- 파일 ----------
export const fileUrl = (path: string) => (path ? `${SITE_URL}/${path.replace(/^\/+/, "")}` : "");
/** SharePoint 파일 받기 링크 (앱 CSP 가 blob:/data: 를 막아서 SharePoint 에서 직접 받음) */
export function downloadUrl(path: string) {
  if (!path) return "";
  const u = new URL(SITE_URL);
  return `${SITE_URL}/_layouts/15/download.aspx?SourceUrl=${encodeURIComponent(`${u.pathname.replace(/\/$/, "")}/${path.replace(/^\/+/, "")}`)}`;
}

const utf8 = (text: string) => new TextEncoder().encode(text);

/** 같은 이름이 있으면 _2, _3 … (덮어쓰지 않음) */
export function uniqueName(name: string, taken: Set<string>) {
  if (!taken.has(name)) return name;
  const dot = name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  for (let i = 2; ; i++) if (!taken.has(`${stem}_${i}${ext}`)) return `${stem}_${i}${ext}`;
}

async function createFile(folder: string, name: string, bytes: Uint8Array) {
  // 바이너리 본문은 커넥터가 base64 로 실어 보냄 (생성된 타입은 string 으로 되어 있음)
  const r = ok(await SharePointService.CreateFile(SITE_URL, folder, name, bytes as unknown as string), `${name} 저장`);
  return { itemId: r?.ItemId, path: "/" + String(r?.Path ?? `${folder}/${name}`).replace(/^\/+/, ""), name: r?.Name ?? name };
}

async function setFileType(library: string, itemId: number, dataType: string, yearWeek?: string) {
  ok(await SharePointService.PatchFileItem(SITE_URL, library, itemId, { DataType: choice(dataType), ...(yearWeek ? { YearWeek: yearWeek } : {}) }), "파일 분류 저장");
}

async function findFileItem(library: string, path: string): Promise<number | null> {
  const { files } = await listSalesFiles();
  const want = "/" + path.replace(/^\/+/, "");
  const f = files.find((x) => x.path === want);
  if (f?.id) return f.id;
  const name = want.split("/").pop() ?? "";
  const r = await SharePointService.GetFileItems(SITE_URL, library, undefined, "Modified desc", 500, undefined, "RecursiveAll").catch(() => null);
  for (const it of (r?.success ? r.data?.value : undefined) ?? []) {
    const x = props(it);
    if (str(x["{FilenameWithExtension}"] ?? x.FileLeafRef ?? x["{Name}"]) === name) return numOr(x.ID);
  }
  return null;
}

// ---------- 최근 정리 파일 읽기 ----------
const cancelledPaths = (uploads: UploadRec[]) => new Set(uploads.filter((u) => u.status === "취소").map((u) => "/" + u.stored.replace(/^\/+/, "")));

async function latestCsv(uploads: UploadRec[], test: (f: SalesFileInfo) => boolean) {
  const off = cancelledPaths(uploads);
  const { files } = await listSalesFiles();
  const f = files.find((x) => /\.csv$/i.test(x.name) && !/\/원본\//.test(x.path) && !off.has(x.path) && test(x));
  if (!f) return null;
  return { name: f.name, rows: parseCsvObjects(new TextDecoder("utf-8").decode(await loadSpFile(SITE_URL + f.path))) };
}
/** 가장 최근 운영계획 정리 파일 (DataType 상영스케줄, 분류를 못 읽으면 이름 screen_plan_) */
export const latestPlanCsv = (uploads: UploadRec[]) =>
  latestCsv(uploads, (f) => f.dataType === "상영스케줄" || (!f.dataType && /^screen_plan_/i.test(f.name)));
/** 가장 최근 일자별 실적 파일 */
export const latestDailyCsv = (uploads: UploadRec[]) => latestCsv(uploads, (f) => /^sales_daily_/i.test(f.name));

/** 앱 밖에서 올린 정리 CSV 에 업로드 기록만 만듦 (Source = 앱밖, 검사 안 함, 7.6) */
export async function recordOutside(kind: "운영계획" | "실적", f: SalesFileInfo): Promise<number | undefined> {
  const who = await currentUser();
  const rows = parseCsvObjects(new TextDecoder("utf-8").decode(await loadSpFile(SITE_URL + f.path)));
  let yw = f.yearWeek, start = "", end = "";
  if (kind === "실적") {
    start = rows[0]?.PeriodStart ?? "";
    end = rows[0]?.PeriodEnd ?? "";
  } else {
    yw ||= rows.find((r) => r.YearWeek)?.YearWeek ?? "";
    const wr = yw ? weekRange(yw) : null;
    if (wr) [start, end] = wr;
  }
  const saved = await postRow(LIST.uploads, {
    Title: f.name, DataKind: choice(kind), Department: choice(KIND_DEPT[kind]), StoredFile: f.path.replace(/^\/+/, ""),
    RowCount: rows.length, WarnCount: 0, ...(start ? { DataStart: start } : {}), ...(end ? { DataEnd: end } : {}), YearWeek: yw,
    ColumnMap: "", CheckResult: JSON.stringify({ v: 1, note: "앱 밖에서 올린 정리 파일이라 검사하지 않았습니다", stats: { rows: rows.length } }),
    UploadStatus: choice("반영"), Source: choice("앱밖"), SourceHash: "", UploaderName: `앱 밖 업로드 (확인 불가, 기록 ${who})`,
  });
  await writeLog(KIND_DEPT[kind], `${UPLOAD_LOG} ${kind} 앱 밖 파일 기록 ${f.name}`, `${f.path} (${f.modified}) 에 업로드 기록을 만들었습니다`).catch(() => undefined);
  return Number(saved.ID ?? saved.Id) || undefined;
}

// ---------- 영화 맞추기용 실적 ----------
let sessionIndex: MovieIndex | null = null;
/** 같은 화면에서 방금 올린 실적을 운영계획 영화 맞추기에 바로 씀 */
export const rememberSalesIndex = (idx: MovieIndex) => (sessionIndex = idx);

/** 가장 최근 일자별 실적(없으면 합산 실적) → 영화 맞추기 색인 */
export async function loadMovieIndex(uploads: UploadRec[]): Promise<MovieIndex | null> {
  if (sessionIndex) return sessionIndex;
  const off = cancelledPaths(uploads);
  const { files } = await listSalesFiles();
  const pick = (re: RegExp) => files.find((f) => re.test(f.name) && !off.has(f.path) && !/\/원본\//.test(f.path));
  const daily = pick(/^sales_daily_.*\.csv$/i);
  const target = daily ?? files.find((f) => /\.csv$/i.test(f.name) && f.dataType === "예매실적" && !off.has(f.path));
  if (!target) return null;
  const rows = parseCsvObjects(new TextDecoder("utf-8").decode(await loadSpFile(SITE_URL + target.path)));
  return buildMovieIndex(
    rows.map((r) => ({ product: r.Product ?? "", movie: r.Movie ?? "", tickets: Number(r.Tickets) || 0 })).filter((r) => r.movie),
    target.name,
  );
}

// ---------- 저장 (6.5) ----------
export type StepKey = "file" | "type" | "record" | "theaters" | "log" | "extras";
export const STEP_TEXT: Record<StepKey, string> = {
  file: "정리 파일 저장",
  type: "파일 분류 표시 (DataType)",
  record: "업로드 기록 (MasterUploads)",
  theaters: "극장 이름 반영 (별칭·새 극장)",
  log: "활동 기록",
  extras: "일자별 실적·원본 보관",
};
export const STEPS: StepKey[] = ["file", "type", "record", "theaters", "log", "extras"];

export interface ExtraFile { name: string; folder: string; bytes: Uint8Array; dataType: string; label: string }
export interface AliasAdd { id: number; site: string; alias: string; prev: string }
export interface NewSite { name: string; code: string; raw: string }

export interface UploadJob {
  kind: DataKind;
  sourceName: string;
  hash: string;
  library: string;
  csvName: string;
  csvText: string;
  dataType: "상영스케줄" | "예매실적";
  yearWeek?: string;
  rows: number;
  warns: number;
  start?: string;
  end?: string;
  columnMap: string;
  checkResult: string;
  status: UploadStatus;
  aliases: AliasAdd[];
  newSites: NewSite[];
  extras: ExtraFile[];
  logDetail: string;
}

export interface SaveState {
  done: StepKey[];
  failed?: { step: StepKey; msg: string };
  stored?: { itemId?: number; path: string; name: string };
  recordId?: number;
  aliasDone: number[];
  siteDone: string[];
  extraDone: string[];
}
export const freshState = (): SaveState => ({ done: [], aliasDone: [], siteDone: [], extraDone: [] });

/** 실패한 단계부터 다시 이어서 저장. 1번(파일) 실패 = 아무것도 저장 안 됨 */
export async function runUpload(job: UploadJob, state: SaveState, onStep: (s: SaveState) => void): Promise<SaveState> {
  const st: SaveState = { ...state, failed: undefined, done: [...state.done], aliasDone: [...state.aliasDone], siteDone: [...state.siteDone], extraDone: [...state.extraDone] };
  const lib = "/" + job.library;
  const who = await currentUser();
  const steps: Record<StepKey, () => Promise<void>> = {
    file: async () => {
      const { files } = await listSalesFiles();
      const name = uniqueName(job.csvName, new Set(files.filter((f) => !/\/원본\//.test(f.path)).map((f) => f.name)));
      st.stored = await createFile(lib, name, utf8(job.csvText));
    },
    type: async () => {
      const id = st.stored?.itemId ?? (await findFileItem(job.library, st.stored!.path));
      if (!id) throw new Error("저장한 파일의 항목 번호를 찾지 못했습니다");
      st.stored = { ...st.stored!, itemId: id };
      await setFileType(job.library, id, job.dataType, job.yearWeek);
    },
    record: async () => {
      const saved = await postRow(LIST.uploads, {
        Title: job.sourceName,
        DataKind: choice(job.kind),
        Department: choice(KIND_DEPT[job.kind]),
        StoredFile: st.stored!.path.replace(/^\/+/, ""),
        RowCount: job.rows,
        WarnCount: job.warns,
        ...(job.start ? { DataStart: job.start } : {}),
        ...(job.end ? { DataEnd: job.end } : {}),
        YearWeek: job.yearWeek ?? "",
        ColumnMap: job.columnMap,
        CheckResult: job.checkResult,
        UploadStatus: choice(job.status),
        Source: choice("엑셀"),
        SourceHash: job.hash,
        UploaderName: who,
      });
      st.recordId = Number(saved.ID ?? saved.Id) || undefined;
    },
    theaters: async () => {
      for (const a of job.aliases) {
        if (st.aliasDone.includes(a.id)) continue;
        ok(await TheatersService.update(String(a.id), { NameAliases: aliasJoin(a.prev, a.alias) }), `${a.site} 별칭 저장`);
        st.aliasDone.push(a.id);
      }
      for (const n of job.newSites) {
        if (st.siteDone.includes(n.code)) continue;
        const rec = {
          Title: n.name, SiteCode: n.code, EventOp: choice("X"),
          TheaterNote: `기준정보 업로드에서 추가 (${job.kind} '${n.raw}', ${job.sourceName})`,
        } as unknown as Omit<TheatersWrite, "ID">;
        ok(await TheatersService.create(rec), `${n.name} 극장 추가`);
        st.siteDone.push(n.code);
      }
    },
    log: async () => {
      ok(await writeLog(KIND_DEPT[job.kind], `${UPLOAD_LOG} ${job.kind} ${job.sourceName}`, job.logDetail), "활동 기록");
    },
    extras: async () => {
      for (const x of job.extras) {
        if (st.extraDone.includes(x.label)) continue;
        const folder = x.folder ? `${lib}/${x.folder}` : lib;
        let name = x.name;
        if (!x.folder) {
          const { files } = await listSalesFiles();
          name = uniqueName(x.name, new Set(files.map((f) => f.name)));
        }
        const f = await createFile(folder, name, x.bytes);
        const id = f.itemId ?? (await findFileItem(job.library, f.path));
        if (id) await setFileType(job.library, id, x.dataType);
        st.extraDone.push(x.label);
      }
    },
  };
  for (const k of STEPS) {
    if (st.done.includes(k)) continue;
    try {
      await steps[k]();
      st.done.push(k);
      onStep({ ...st });
    } catch (e) {
      st.failed = { step: k, msg: (e as Error).message };
      onStep({ ...st });
      return st;
    }
  }
  return st;
}

/** 특별관·고정 수량 업로드 기록 (원본 보관 + MasterUploads) */
export async function recordListUpload(kind: "특별관보유" | "IMC고정수량", p: {
  sourceName: string; hash: string; bytes?: Uint8Array; library: string; rows: number; warns: number; columnMap: string; checkResult: string; status: UploadStatus; detail: string;
}): Promise<{ id?: number; stored: string }> {
  const who = await currentUser();
  let stored = "";
  if (p.bytes) {
    const ts = new Date();
    const name = `${ts.getFullYear()}${pad(ts.getMonth() + 1)}${pad(ts.getDate())}_${pad(ts.getHours())}${pad(ts.getMinutes())}${pad(ts.getSeconds())}_${p.sourceName}`;
    const f = await createFile(`/${p.library}/원본`, name, p.bytes);
    stored = f.path.replace(/^\/+/, "");
    const id = f.itemId ?? (await findFileItem(p.library, f.path));
    if (id) await setFileType(p.library, id, "기타").catch(() => undefined);
  }
  const saved = await postRow(LIST.uploads, {
    Title: p.sourceName, DataKind: choice(kind), Department: choice(KIND_DEPT[kind]), StoredFile: stored,
    RowCount: p.rows, WarnCount: p.warns, ColumnMap: p.columnMap, CheckResult: p.checkResult,
    UploadStatus: choice(p.status), Source: choice("엑셀"), SourceHash: p.hash, UploaderName: who,
  });
  await writeLog(KIND_DEPT[kind], `${UPLOAD_LOG} ${kind} ${p.sourceName}`, p.detail).catch(() => undefined);
  return { id: Number(saved.ID ?? saved.Id) || undefined, stored };
}

/** 화면에서 직접 고친 특별관·고정 수량 활동 기록 */
export async function logListEdit(kind: "특별관보유" | "IMC고정수량", detail: string) {
  await writeLog(KIND_DEPT[kind], `${UPLOAD_LOG} ${kind} 화면 수정`, detail).catch(() => undefined);
}

// ---------- 취소 (6.6) ----------
export async function cancelUpload(u: UploadRec, library: string, reason: string): Promise<string[]> {
  const warn: string[] = [];
  ok(await SharePointService.PatchItem(SITE_URL, LIST.uploads, u.id, { UploadStatus: choice("취소") }), "업로드 기록 취소");
  if (u.stored) {
    const id = await findFileItem(library, u.stored).catch(() => null);
    if (id) await setFileType(library, id, "기타");
    else warn.push(`정리 파일(${u.stored})을 찾지 못해 분류를 바꾸지 못했습니다`);
  }
  await writeLog(KIND_DEPT[u.kind as DataKind] ?? "공통", `${UPLOAD_LOG} 취소 ${u.kind} ${u.file}`,
    `${u.kind} 업로드 취소 (${u.at} ${u.who}): ${reason || "사유 없음"}. 별칭·새 극장은 되돌리지 않았습니다.`,
  ).catch(() => warn.push("활동 기록 실패"));
  return warn;
}

// ---------- 카드 상태 (7.1) ----------
export type CardState = "없음" | "최신" | "오래됨" | "앱 밖 업로드";

export function cardState(kind: "운영계획" | "실적", uploads: UploadRec[], files: SalesFileInfo[], today: string, staleDays: number): { state: CardState; last: UploadRec | null; outside: SalesFileInfo | null } {
  const last = uploads.find((u) => u.kind === kind && u.status !== "취소") ?? null;
  const type = kind === "운영계획" ? "상영스케줄" : "예매실적";
  const mine = new Set(uploads.map((u) => "/" + u.stored.replace(/^\/+/, "")));
  const outside = files.find((f) => f.dataType === type && /\.csv$/i.test(f.name) && !mine.has(f.path) && (!last || f.modifiedIso > last.atIso)) ?? null;
  if (outside) return { state: "앱 밖 업로드", last, outside };
  if (!last) return { state: "없음", last, outside };
  if (kind === "운영계획") return { state: last.end && last.end < today ? "오래됨" : "최신", last, outside };
  const lag = last.end ? salesFreshness(last.end, today).lag : null;
  return { state: lag != null && lag > staleDays ? "오래됨" : "최신", last, outside };
}

/** 데모 모드 예시 업로드 기록: 실적 D-1 경고와 운영계획 알림 안내가 화면에 보이도록 지난 날짜로 만든다 */
export function demoUploads(today: string): UploadRec[] {
  const lastWeek = isoWeek(addDays(today, -7));
  const [ws, we] = weekRange(lastWeek) ?? ["", ""];
  const planDay = addDays(ws, -3);
  const salesEnd = addDays(today, -3);
  const base = { dept: "콘텐츠운영", status: "반영", source: "예시", hash: "", who: "담당자F (예시)", columnMap: "", stored: "" };
  return [
    {
      ...base, id: -2, kind: "실적", file: `종합실적_${salesEnd.replace(/-/g, "")}.xlsx`, rows: 4120, warns: 0, start: addDays(salesEnd, -27), end: salesEnd,
      yearWeek: isoWeek(salesEnd), at: `${salesEnd} 09:10`, atIso: `${salesEnd}T09:10:00`,
      checkResult: JSON.stringify({ stats: { sites: 168, movies: 41, summaryRows: 4120 } }),
    },
    {
      ...base, id: -1, kind: "운영계획", file: `스크린운영계획(본사)_${planDay.replace(/-/g, "")}.xlsx`, rows: 5980, warns: 2, start: ws, end: we,
      yearWeek: lastWeek, at: `${planDay} 15:20`, atIso: `${planDay}T15:20:00`,
      checkResult: JSON.stringify({ stats: { theaters: 179, confirmed: 166, blocks: 35, fresh: 3 } }),
    },
  ];
}
