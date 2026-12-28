// 해설지 폴더(CONTOSO/해설지/<연도>/ 또는 CONTOSO/해설지/<차수 키>/)에 올린 PDF · Word를 차수 · 표준 기술분야에 맞춘다. SharePoint를 부르지 않는 순수 함수라 시험으로 고정한다
// 근거: 결정기록 C7 (「해설지를 업로드해놓기만 하면 자동으로 각 파일별 링크를 생성, 첨부」 고객 담당자). 파일명 규칙은 해설지 링크 목록 가져오기(explanationLinkList.ts)와 같다
//   - 파일명: CONTOSO_{코드}_Set{번호}….pdf 또는 .docx. 앞에 「최종」이 붙어도, Set 번호 대신 「2차수」여도 읽는다. 코드는 앱 표준명 · Word 코드 · 결과 파일 코드 · PDF 별칭(DBA(SQL Server) 등)
//   - Set 번호 = 응시차수 (Set01 → 1차수). 연도 폴더(해설지/2026/)에 모아 두면 차수는 이 번호로 정한다. 차수 폴더(해설지/2026-1/)에 두면 폴더가 차수다
//   - 규칙에 맞지 않거나 코드가 표에 없으면 「매칭 안 됨」으로 보여 주고 추측하지 않는다. 파일명 꼬리(_V3.0, 「 (1)」)는 따지지 않는다
//   - 한 분야에 파일이 둘 이상(예: BA_Set01 · Set02, 같은 파일의 복사본)이면 어느 파일의 링크를 쓸지 정할 수 없어 채우지 않고 사람이 고르게 한다
//   - 해설지 폴더(연도 · 차수 폴더) 바로 아래 파일만 본다. 다른 폴더(원천 · 결과지 · 2027-x 회차 폴더 · 다른 라이브러리)의 파일은 링크로 쓰지도, 공유 링크를 만들지도 않는다
import { RESULT_ROUNDS } from "../engine/convert/standardNames.ts";
import { fieldOfListName, fileNameParts } from "./explanationLinkList.ts";

export interface FolderFile {
  name: string;
  /** SharePoint 서버 상대 경로 (/sites/…/CONTOSO/해설지/2027-2/파일.docx) */
  serverRelativePath: string;
  /** 파일 주소(?web=1). 라이브러리 권한이 있어야 열린다. 메일에는 이것 대신 조직 내 보기 공유 링크를 넣는다 */
  url: string;
  /** 이미 있는 조직 내 보기 공유 링크. 여러 개인 분야에서 사람이 고른 파일을 알아보는 데만 쓴다. 모르면 없음 */
  shareUrl?: string;
}

export interface FolderMatch { field: string; file: FolderFile }
export interface FolderScan {
  /** 분야마다 파일이 하나뿐이라 링크로 쓸 수 있는 것 */
  matched: FolderMatch[];
  /** 한 분야에 파일이 둘 이상이라 채우지 않은 것 */
  ambiguous: { field: string; files: FolderFile[] }[];
  /** 파일명 규칙에 맞지 않거나 코드가 표에 없는 파일 */
  unmatched: { file: FolderFile; reason: string }[];
}

const ROUND_RANGE = `${RESULT_ROUNDS[0]}~${RESULT_ROUNDS[RESULT_ROUNDS.length - 1]}`;
const TEMP_REASON = "Office가 열려 있는 동안 생기는 임시 파일입니다";

/** 파일 하나의 분야와 파일명의 차수(Set 번호 · 「n차수」). 맞지 않으면 이유 */
export function explanationFileParts(name: string): { field: string; round: number } | { reason: string } {
  const s = name.normalize("NFKC").trim();
  if (s.startsWith("~$")) return { reason: TEMP_REASON };
  if (!/\.(pdf|docx)$/i.test(s)) return { reason: "PDF나 Word(.docx) 파일이 아닙니다" };
  const parts = fileNameParts(s);
  if (!parts) return { reason: "파일명이 CONTOSO_<코드>_Set01… 형식이 아닙니다" };
  const field = fieldOfListName(parts.code);
  return "field" in field ? { field: field.field, round: parts.round } : field;
}

/** 파일 하나의 분야. 맞지 않으면 이유 (차수 폴더에서는 파일명의 차수를 보지 않는다) */
export function fieldOfExplanationFile(name: string): { field: string } | { reason: string } {
  const r = explanationFileParts(name);
  return "field" in r ? { field: r.field } : r;
}

/** 연도 폴더의 파일 가운데 이 차수 것. 파일명을 읽지 못하거나 차수가 범위 밖이면 unmatched (다른 차수 파일은 조용히 뺀다) */
export function yearFilesOfRound(yearFiles: readonly FolderFile[], round: number): { files: FolderFile[]; unmatched: FolderScan["unmatched"] } {
  const files: FolderFile[] = [];
  const unmatched: FolderScan["unmatched"] = [];
  for (const file of yearFiles) {
    const r = explanationFileParts(file.name);
    if ("reason" in r) { if (r.reason !== TEMP_REASON) unmatched.push({ file, reason: r.reason }); }
    else if (!RESULT_ROUNDS.includes(r.round)) unmatched.push({ file, reason: `파일명의 차수 ${r.round}: 차수는 ${ROUND_RANGE}만 받습니다` });
    else if (r.round === round) files.push(file);
  }
  return { files, unmatched };
}

export function scanExplanationFiles(files: readonly FolderFile[]): FolderScan {
  const byField = new Map<string, FolderFile[]>();
  const unmatched: FolderScan["unmatched"] = [];
  for (const file of files) {
    const r = fieldOfExplanationFile(file.name);
    if ("field" in r) byField.set(r.field, [...(byField.get(r.field) ?? []), file]);
    else if (r.reason !== TEMP_REASON) unmatched.push({ file, reason: r.reason });
  }
  const matched: FolderMatch[] = [];
  const ambiguous: FolderScan["ambiguous"] = [];
  for (const [field, list] of byField) {
    if (list.length === 1) matched.push({ field, file: list[0] });
    else ambiguous.push({ field, files: [...list].sort((a, b) => a.name.localeCompare(b.name, "ko", { numeric: true })) });
  }
  return { matched, ambiguous, unmatched };
}

/** 여러 파일 중 지금 링크가 가리키는 파일 (사람이 고른 파일. 공유 링크이거나 예전 파일 주소). 없으면 undefined (아직 안 골랐거나 직접 넣은 다른 링크) */
export function chosenFileOf(files: readonly FolderFile[], currentUrl: string): FolderFile | undefined {
  return currentUrl ? files.find((f) => f.url === currentUrl || f.shareUrl === currentUrl) : undefined;
}

/** 해설지 폴더 경로. 차수 키가 「2027-2」 모양이 아니면 던진다 (경로를 다른 폴더로 돌릴 수 없게 한다) */
export function explanationFolderOf(root: string, roundKey: string): string {
  if (!/^\d{4}-\d{1,2}$/.test(roundKey)) throw new Error(`해설지 폴더를 찾을 수 없는 차수 키입니다: ${roundKey}`);
  return `${root}/해설지/${roundKey}`;
}

/** 해설지 연도 폴더 경로 (해설지/2026). 「2026」 또는 차수 키 「2026-1」을 받는다. 그 밖이면 던진다 */
export function explanationYearFolderOf(root: string, yearOrRoundKey: string): string {
  const m = /^(\d{4})(?:-\d{1,2})?$/.exec(yearOrRoundKey);
  if (!m) throw new Error(`해설지 연도 폴더를 찾을 수 없는 값입니다: ${yearOrRoundKey}`);
  return `${root}/해설지/${m[1]}`;
}

/** 해설지 폴더 맨 위 (해설지/). 여기 바로 둔 파일은 연도를 알 수 없어 읽지 않고 자리를 알려 주기만 한다 */
export const explanationRootOf = (root: string) => `${root}/해설지`;

/** 공유 링크를 만들어도 되는 경로인가: 해설지/<연도> 또는 해설지/<연도-차수> 바로 아래 PDF · Word만. 원천 · 결과지 · 다른 라이브러리 · 하위 폴더 · 「..」는 아니다 */
export function isExplanationFilePath(root: string, serverRelativePath: string): boolean {
  const base = `${explanationRootOf(root)}/`;
  if (!serverRelativePath.toLowerCase().startsWith(base.toLowerCase())) return false;
  const parts = serverRelativePath.slice(base.length).split("/");
  if (parts.length !== 2) return false;
  const [folder, name] = parts;
  return /^\d{4}(?:-\d{1,2})?$/.test(folder) && name !== "" && !name.startsWith(".") && /\.(pdf|docx)$/i.test(name);
}
/** 이 경로가 해설지 폴더 바로 아래 파일인가. 원천 · 회차 폴더 · 하위 폴더 · 상위 경로 표기(..)는 모두 아니다 */
export function isDirectlyInFolder(serverRelativePath: string, folder: string): boolean {
  if (!serverRelativePath.toLowerCase().startsWith(`${folder.toLowerCase()}/`)) return false;
  const rest = serverRelativePath.slice(folder.length + 1);
  return rest !== "" && !rest.includes("/") && rest !== ".." && rest !== ".";
}

/** 서버 상대 경로 → 파일 주소 (LinkingUrl이 없을 때). 경로 조각마다 주소 인코딩하고 Office 웹으로 열리게 ?web=1을 붙인다 */
export function fileUrlOf(origin: string, serverRelativePath: string): string {
  return `${origin}${serverRelativePath.split("/").map(encodeURIComponent).join("/")}?web=1`;
}

export type SyncChange = "created" | "updated" | "relinked" | "unchanged" | "kept" | "failed";
export interface SyncRow { field: string; file: string; url: string; change: SyncChange }
export interface SyncWrite { field: string; file: FolderFile; change: "created" | "updated" | "relinked" }
export interface SyncPlan {
  /** 목록에 넣을 것: 링크가 없던 분야, 같은 파일의 예전 파일 주소(?web=1)가 든 분야. overwrite면 다른 링크가 있던 분야도. 공유 링크는 쓸 때 만든다 */
  writes: SyncWrite[];
  rows: SyncRow[];
}

/** 파일 → 링크 계획. 기본은 비어 있는 분야만 채우고, 직접 넣은 다른 링크는 그대로 둔다(kept).
 *  지금 값이 이 파일의 예전 파일 주소면 응시자가 열 수 없는 주소라 공유 링크로 바꾼다(relinked) */
export function planFolderSync(matched: readonly FolderMatch[], current: ReadonlyMap<string, { url: string }>, overwrite = false): SyncPlan {
  const writes: SyncWrite[] = [];
  const rows: SyncRow[] = [];
  for (const { field, file } of matched) {
    const have = current.get(field)?.url ?? "";
    let change: SyncChange;
    if (!have) change = "created";
    else if (file.shareUrl && have === file.shareUrl) change = "unchanged";
    else if (have === file.url) change = "relinked";
    else change = overwrite ? "updated" : "kept";
    if (change === "created" || change === "updated" || change === "relinked") writes.push({ field, file, change });
    rows.push({ field, file: file.name, url: change === "kept" || change === "unchanged" ? have : file.shareUrl ?? "", change });
  }
  return { writes, rows };
}
