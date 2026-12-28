// 해설지 폴더(CONTOSO/해설지/<연도>/ · CONTOSO/해설지/<차수 키>/)의 PDF · Word → 조직 내 보기 공유 링크 → [HR] Explanation Links (결정기록 C7)
// 읽기: 해설지 폴더 바로 아래 파일 목록(GET)만. 쓰기: 목록에 넣을 파일의 공유 링크(ShareLink, 조직 내 보기만 · explanationShareLink.ts)와 해설지 링크 목록 행
//   (저장은 explanationLinkStore.saveExplanationLink 그대로: 차수 · 분야별 한 행, ETag로 충돌을 잡는다)
//   - 공유 링크는 실제로 목록에 넣는 파일에만 만든다: 비어 있는 분야, 같은 파일의 예전 파일 주소(?web=1)가 든 분야, overwrite. 이미 있으면 SharePoint가 같은 링크를 돌려준다
//   - 연도 폴더(해설지/2026/)의 파일은 파일명의 Set 번호(또는 「n차수」)로 차수를 정하고, 차수 폴더(해설지/2026-1/)의 파일은 폴더가 차수다
//   - 해설지 맨 위(해설지/)에 바로 둔 파일은 연도를 알 수 없어 링크하지 않고 자리를 알려 준다. 폴더 권한은 바꾸지 않는다
import { explanationFolderOf, explanationRootOf, explanationYearFolderOf, fileUrlOf, isDirectlyInFolder, planFolderSync, scanExplanationFiles, yearFilesOfRound,
  type FolderFile, type FolderScan, type SyncRow } from "../domain/explanationFolder.ts";
import { normalizeExplanationUrl } from "../domain/explanationLinks.ts";
import { RESULT_ROUNDS } from "../engine/convert/standardNames.ts";
import type { Row } from "../domain/noticePlan.ts";
import type { NoticeHttp } from "./noticeWriter.ts";
import { saveExplanationLink, type ExplanationLink } from "./explanationLinkStore.ts";
import { loadLinksForRounds } from "./explanationLinkImport.ts";
import { existingOrgViewLinkOf, orgViewLinkOf } from "./explanationShareLink.ts";

const literal = (v: string) => `'${v.replaceAll("'", "''")}'`;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface FolderListing { folder: string; folderMissing: boolean; files: FolderFile[]; rejected: { name: string; reason: string; folder: string }[] }

/** 폴더 바로 아래 파일 (읽기만). 폴더가 없으면 folderMissing. 폴더 밖 경로로 돌아온 항목은 쓰지 않고 rejected에 적는다 */
async function listFolder(http: NoticeHttp, folder: string, origin: string): Promise<FolderListing> {
  let page: Row;
  try {
    page = await http({ method: "GET", uri: `_api/web/GetFolderByServerRelativePath(decodedurl=${literal(folder)})/Files?$select=Name,ServerRelativeUrl`,
      headers: { Accept: "application/json;odata=minimalmetadata" } });
  } catch (e) {
    if (/\b404\b|does not exist|존재하지/i.test(message(e))) return { folder, folderMissing: true, files: [], rejected: [] };
    throw e;
  }
  const files: FolderFile[] = [];
  const rejected: FolderListing["rejected"] = [];
  for (const raw of (page.value ?? page.results ?? []) as Row[]) {
    const name = String(raw.Name ?? "");
    const path = String(raw.ServerRelativeUrl ?? "");
    if (!name || !isDirectlyInFolder(path, folder)) { rejected.push({ name: name || "(이름 없음)", reason: "해설지 폴더 밖의 파일이라 쓰지 않았습니다", folder }); continue; }
    try { files.push({ name, serverRelativePath: path, url: normalizeExplanationUrl(fileUrlOf(origin, path)) }); }
    catch (e) { rejected.push({ name, reason: message(e), folder }); }
  }
  return { folder, folderMissing: false, files, rejected };
}

/** 차수 폴더(해설지/2027-2) 바로 아래 파일 */
export const listExplanationFolder = (http: NoticeHttp, root: string, origin: string, roundKey: string) => listFolder(http, explanationFolderOf(root, roundKey), origin);
/** 연도 폴더(해설지/2027) 바로 아래 파일. 「2027」 또는 차수 키를 받는다 */
export const listExplanationYearFolder = (http: NoticeHttp, root: string, origin: string, yearOrRoundKey: string) => listFolder(http, explanationYearFolderOf(root, yearOrRoundKey), origin);

interface RoundSources { round: FolderListing; year: FolderListing }

async function readSources(http: NoticeHttp, root: string, origin: string, roundKey: string, year?: FolderListing): Promise<RoundSources> {
  const round = await listExplanationFolder(http, root, origin, roundKey);
  return { round, year: year ?? await listExplanationYearFolder(http, root, origin, roundKey) };
}

/** 차수 폴더의 파일 전부 + 연도 폴더에서 파일명 차수가 이 차수인 파일. 연도 폴더에서 읽지 못한 파일은 unmatched에 더한다 */
function scanOf(roundKey: string, s: RoundSources): FolderScan {
  const fromYear = yearFilesOfRound(s.year.files, Number(roundKey.slice(roundKey.indexOf("-") + 1)));
  const scan = scanExplanationFiles([...s.round.files, ...fromYear.files]);
  return { ...scan, unmatched: [...scan.unmatched, ...fromYear.unmatched] };
}

export interface FolderChoices { folder: string; yearFolder: string; folderMissing: boolean; ambiguous: FolderScan["ambiguous"] }

/** 사람이 골라야 하는 분야(파일이 여럿)와 그 파일들. 파일마다 이미 있는 조직 내 보기 링크를 읽어 고른 파일을 알아보게 한다 (링크를 만들지는 않는다) */
export async function loadFolderChoices(http: NoticeHttp, root: string, origin: string, roundKey: string): Promise<FolderChoices> {
  const sources = await readSources(http, root, origin, roundKey);
  const ambiguous: FolderScan["ambiguous"] = [];
  for (const a of scanOf(roundKey, sources).ambiguous) {
    const files: FolderFile[] = [];
    for (const f of a.files) {
      const shareUrl = await existingOrgViewLinkOf(http, root, f.serverRelativePath);
      files.push(shareUrl ? { ...f, shareUrl } : f);
    }
    ambiguous.push({ field: a.field, files });
  }
  return { folder: sources.round.folder, yearFolder: sources.year.folder, folderMissing: sources.round.folderMissing && sources.year.folderMissing, ambiguous };
}

/** 사람이 고른 파일의 조직 내 보기 링크를 만들어(있으면 그 링크) 이 차수 · 분야에 저장한다. 직접 넣은 링크와 똑같이 저장되어 자동 채움이 덮지 않는다 */
export async function saveFileLink(http: NoticeHttp, root: string, roundKey: string, field: string, file: FolderFile, current?: ExplanationLink) {
  const url = await orgViewLinkOf(http, root, file.serverRelativePath);
  return saveExplanationLink(http, roundKey, field, url, current);
}

export interface FolderSyncFailure { field: string; file: string; error: string }
export interface FolderSyncResult {
  roundKey: string;
  /** 차수 폴더 (해설지/2027-2) */
  folder: string;
  /** 연도 폴더 (해설지/2027) */
  yearFolder: string;
  /** 차수 폴더도 연도 폴더도 없다 */
  folderMissing: boolean;
  scan: FolderScan;
  /** 파일이 여럿인 분야 가운데 아직 링크가 없어 사람이 골라야 하는 분야 */
  unresolved: string[];
  /** 폴더 밖이거나 주소로 만들 수 없어 거른 파일 */
  rejected: FolderListing["rejected"];
  rows: SyncRow[];
  created: number;
  updated: number;
  /** 분야 하나의 공유 링크 만들기 · 저장이 실패(다른 곳에서 먼저 바꿈 등)해도 나머지는 계속한다 */
  failed: FolderSyncFailure[];
}

/** 이 차수의 폴더 파일로 비어 있는 분야에 조직 내 보기 링크를 넣는다 (overwrite면 다른 링크도 바꾼다). 폴더를 읽지 못하면 던진다.
 *  year: 연도 폴더를 이미 읽었으면 넘긴다 (연도 전체를 한 번에 돌릴 때 한 번만 읽는다) */
export async function syncExplanationLinksFromFolder(http: NoticeHttp, opts: {
  root: string; origin: string; roundKey: string; current: ReadonlyMap<string, ExplanationLink>; overwrite?: boolean; year?: FolderListing;
}): Promise<FolderSyncResult> {
  const sources = await readSources(http, opts.root, opts.origin, opts.roundKey, opts.year);
  const scan = scanOf(opts.roundKey, sources);
  const plan = planFolderSync(scan.matched, opts.current, opts.overwrite);
  const rows = plan.rows.map((r) => ({ ...r }));
  const failed: FolderSyncFailure[] = [];
  let created = 0;
  let updated = 0;
  for (const w of plan.writes) {
    const row = rows.find((r) => r.field === w.field)!;
    const have = opts.current.get(w.field);
    try {
      const url = await orgViewLinkOf(http, opts.root, w.file.serverRelativePath);
      row.url = url;
      if (have?.url === url) { row.change = "unchanged"; continue; }
      const r = await saveExplanationLink(http, opts.roundKey, w.field, url, have);
      if (r === "created") created += 1; else if (r === "updated") updated += 1;
    } catch (e) {
      row.change = "failed";
      failed.push({ field: w.field, file: w.file.name, error: message(e) });
    }
  }
  const unresolved = scan.ambiguous.filter((a) => !opts.current.get(a.field)?.url).map((a) => a.field);
  return {
    roundKey: opts.roundKey, folder: sources.round.folder, yearFolder: sources.year.folder, folderMissing: sources.round.folderMissing && sources.year.folderMissing,
    scan, unresolved, rejected: [...sources.round.rejected, ...sources.year.rejected], rows, created, updated, failed,
  };
}

export const MISPLACED_REASON = "해설지 폴더 맨 위에 있어 연도를 알 수 없습니다. 해설지/<연도>/(Set 번호가 차수) 또는 해설지/<연도-차수>/ 폴더로 옮겨 주세요";

export interface YearSyncResult {
  year: string;
  yearFolder: string;
  rounds: FolderSyncResult[];
  /** 읽지 못한 파일 (연도 · 차수 폴더 · 해설지 맨 위). 같은 파일은 한 번만 */
  unmatched: { name: string; folder: string; reason: string }[];
  /** 연도 폴더도 차수 폴더도 하나도 없다 */
  folderMissing: boolean;
  created: number;
  updated: number;
  failed: (FolderSyncFailure & { roundKey: string })[];
}

const folderOfPath = (path: string) => path.slice(0, path.lastIndexOf("/"));

/** 한 해의 해설지 폴더 전부(연도 폴더 · 차수 폴더 1~5)로 차수마다 비어 있는 분야에 조직 내 보기 링크를 넣는다. 폴더를 읽지 못하면 던진다 */
export async function syncExplanationYearFromFolder(http: NoticeHttp, opts: { root: string; origin: string; year: string; overwrite?: boolean }): Promise<YearSyncResult> {
  if (!/^\d{4}$/.test(opts.year)) throw new Error(`해설지 연도는 네 자리 숫자여야 합니다: ${opts.year}`);
  const yearFolder = explanationYearFolderOf(opts.root, opts.year);
  const roundKeys = RESULT_ROUNDS.map((r) => `${opts.year}-${r}`);
  const current = await loadLinksForRounds(http, roundKeys);
  const year = await listFolder(http, yearFolder, opts.origin);
  const top = await listFolder(http, explanationRootOf(opts.root), opts.origin);
  const rounds: FolderSyncResult[] = [];
  for (const roundKey of roundKeys)
    rounds.push(await syncExplanationLinksFromFolder(http, { root: opts.root, origin: opts.origin, roundKey, current: current.get(roundKey) ?? new Map(), overwrite: opts.overwrite, year }));
  const seen = new Set<string>();
  const unmatched: YearSyncResult["unmatched"] = [];
  const add = (name: string, folder: string, reason: string) => {
    const key = `${folder}/${name}|${reason}`;
    if (!seen.has(key)) { seen.add(key); unmatched.push({ name, folder, reason }); }
  };
  for (const r of rounds) {
    for (const u of r.scan.unmatched) add(u.file.name, folderOfPath(u.file.serverRelativePath), u.reason);
    for (const u of r.rejected) add(u.name, u.folder, u.reason);
  }
  for (const f of top.files) if (/\.(pdf|docx)$/i.test(f.name) && !f.name.startsWith("~$")) add(f.name, top.folder, MISPLACED_REASON);
  for (const u of top.rejected) add(u.name, u.folder, u.reason);
  return {
    year: opts.year, yearFolder, rounds, unmatched, folderMissing: rounds.every((r) => r.folderMissing),
    created: rounds.reduce((n, r) => n + r.created, 0), updated: rounds.reduce((n, r) => n + r.updated, 0),
    failed: rounds.flatMap((r) => r.failed.map((f) => ({ ...f, roundKey: r.roundKey }))),
  };
}
