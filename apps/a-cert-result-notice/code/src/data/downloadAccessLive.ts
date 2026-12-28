// 전체 구성원 결과 다운로드의 관리자 목록 · 다운로드 이력 읽기 · 저장 (판단은 domain/download/downloadAccess.ts)
// 관리자 목록: 판정 예외 · 메일 주소 설정과 같은 CONTOSO/_settings 폴더에 저장마다 새 버전 파일(download-admins-vN.json)
// 다운로드 이력: CONTOSO/_download_log 폴더에 내려받을 때마다 파일 하나 (이름 = 일시 + 임의 글자라 겹치지 않고, 이름 순서가 시간 순서)
import { getClient, type IOperationResult } from "@microsoft/managed-apps/data";
import { getUser } from "@microsoft/managed-apps/auth";
import dataSources from "../../generated/dataSources";
import { SharePointService } from "../../generated/services/SharePointService";
import type { SharePointHttpRequestBodyParameters } from "../../generated/models/SharePointModel";
import { LIBRARY_ID } from "./environment";
import { ROOT, SITE, errorMessage, object, scopedUri, text } from "./sharepoint";
import { responseJson } from "./resultChunks";
import { unwrapResponse } from "../domain/noticePlan";
import { RECIPIENTS_FOLDER } from "../domain/noticeRecipients";
import {
  DOWNLOAD_LOG_FOLDER, accountKey, adminsSaveRefusal, downloadAdminsFileName, downloadAdminsFileText, downloadAdminsFileVersion, downloadLogFileName,
  downloadLogText, isDownloadAdmin, newestLogNames, parseAdminList, parseDownloadAdminsFile, parseDownloadLogEntry,
  type AccountIdentity, type DownloadAdminsRecord, type DownloadLogEntry,
} from "../domain/download/downloadAccess";

const client = getClient(dataSources);
const SITE_PATH = new URL(SITE).pathname;
const SETTINGS_DIR = `${ROOT}/${RECIPIENTS_FOLDER}`;
const LOG_DIR = `${ROOT}/${DOWNLOAD_LOG_FOLDER}`;
const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;
const MISSING = /404|does not exist|존재하지/i;
const EXISTS = /exist|already|존재/i;

async function http(parameters: SharePointHttpRequestBodyParameters): Promise<unknown> {
  const response: IOperationResult<unknown> = await client.executeAsync<{ dataset: string; parameters: SharePointHttpRequestBodyParameters }, unknown>({
    connectorOperation: { tableName: "sharepointonline", operationName: "HttpRequest", parameters: { dataset: SITE, parameters: { ...parameters, uri: scopedUri(parameters.uri) } } },
  });
  if (!response.success) throw new Error(`SharePoint: ${response.error?.message ?? "커넥터 요청 실패"}`);
  return response.data;
}

/** 폴더의 파일 이름. 폴더가 없으면 빈 목록 */
async function fileNames(dir: string, label: string): Promise<string[]> {
  try {
    const page = unwrapResponse(await http({ method: "GET",
      uri: `_api/web/GetFolderByServerRelativePath(decodedurl=${literal(dir)})/Files?$select=Name`,
      headers: { Accept: "application/json;odata=minimalmetadata" } }));
    const rows = page.value ?? page.results;
    if (!Array.isArray(rows)) throw new Error(`${label}: 배열 누락`);
    return rows.map(row => text(object(row).Name, `${label} 파일명`));
  } catch (error) {
    if (MISSING.test(errorMessage(error))) return [];
    throw error;
  }
}

async function readJson(path: string, label: string): Promise<unknown> {
  return responseJson(await http({ method: "GET",
    uri: `_api/web/GetFileByServerRelativePath(decodedurl=${literal(path)})/$value`, headers: { Accept: "application/json" } }), label);
}

async function ensureFolder(path: string, label: string): Promise<void> {
  try {
    const made = await SharePointService.CreateNewFolder(SITE, LIBRARY_ID, { path });
    if (!made.success) throw new Error(`${label}: ${made.error?.message ?? "커넥터 요청 실패"}`);
  } catch (error) { if (!EXISTS.test(errorMessage(error))) throw error; }
}

async function writeFile(folder: string, name: string, body: string, label: string): Promise<void> {
  const upload = await client.executeAsync<{ dataset: string; folderPath: string; name: string; body: Uint8Array }, unknown>({
    connectorOperation: { tableName: "sharepointonline", operationName: "CreateFile",
      parameters: { dataset: SITE, folderPath: `/CONTOSO/${folder}`, name, body: new TextEncoder().encode(body) } },
  });
  if (!upload.success) throw new Error(`${label}: ${upload.error?.message ?? "커넥터 요청 실패"}`);
  const path = text(object(upload.data, `${label} 메타데이터`).Path, `${label} 경로`);
  const serverRelativePath = path.startsWith("/sites/") ? path : `${SITE_PATH}${path.startsWith("/") ? "" : "/"}${path}`;
  if (serverRelativePath !== `${ROOT}/${folder}/${name}`) throw new Error(`${label}: 저장 경로가 예상과 다릅니다.`);
}

/** 지금 로그인한 계정. ID가 비었으면 account가 null */
export async function currentAccount(): Promise<{ user: AccountIdentity; account: string | null }> {
  const user = await getUser();
  const identity: AccountIdentity = { tenantId: user.tenantId ?? "", objectId: user.objectId ?? "", fullName: user.fullName ?? "" };
  return { user: identity, account: accountKey(identity) };
}

async function adminVersions(): Promise<number[]> {
  return (await fileNames(SETTINGS_DIR, "다운로드 관리자 설정 파일 목록"))
    .map(downloadAdminsFileVersion).filter((v): v is number => v !== null).sort((a, b) => b - a);
}
const readAdminsFile = async (version: number) =>
  parseDownloadAdminsFile(await readJson(`${SETTINGS_DIR}/${downloadAdminsFileName(version)}`, `다운로드 관리자 설정 v${version}`), version);

/** 저장 이력. 최신이 앞. 저장한 적이 없으면 빈 목록 (그때는 누구에게도 다운로드 버튼이 보이지 않는다) */
export async function loadDownloadAdminsHistory(): Promise<DownloadAdminsRecord[]> {
  return Promise.all((await adminVersions()).map(readAdminsFile));
}

export interface DownloadAccess {
  account: string | null;
  user: AccountIdentity;
  /** 최신 관리자 목록. 저장한 적이 없으면 null */
  latest: DownloadAdminsRecord | null;
  isAdmin: boolean;
}
/** 다운로드 바가 쓸 값: 로그인 계정과 최신 관리자 목록만 읽는다. 최신 파일이 깨졌으면 던진다 (버튼을 보이지 않는 쪽) */
export async function loadDownloadAccess(): Promise<DownloadAccess> {
  const [{ user, account }, versions] = await Promise.all([currentAccount(), adminVersions()]);
  const latest = versions.length ? await readAdminsFile(versions[0]) : null;
  return { user, account, latest, isAdmin: isDownloadAdmin(latest?.admins, account) };
}

/** baseVersion: 화면이 읽은 최신 버전 (저장한 적이 없으면 0). 그 사이 다른 사람이 저장했으면 거부한다 */
export async function saveDownloadAdmins(input: string, note: string, baseVersion: number): Promise<DownloadAdminsRecord> {
  const { account } = await currentAccount();
  if (!account) throw new Error("실제 변경자 인증 ID를 확인할 수 없어 저장하지 않았습니다.");
  const { admins, problems } = parseAdminList(input);
  const versions = await adminVersions();
  const latestVersion = versions[0] ?? 0;
  if (latestVersion !== baseVersion) throw new Error("다른 사용자가 먼저 다운로드 관리자를 바꿨습니다. 새로고침 후 다시 시도하세요.");
  const current = latestVersion ? await readAdminsFile(latestVersion) : null;
  const refusal = adminsSaveRefusal({ current: current?.admins ?? null, next: admins, note, problems, saver: account });
  if (refusal) throw new Error(refusal);
  const record: DownloadAdminsRecord = { version: latestVersion + 1, admins, savedBy: account, savedAt: new Date().toISOString(), note: note.trim() };
  await ensureFolder(RECIPIENTS_FOLDER, "설정 폴더 생성");
  await writeFile(RECIPIENTS_FOLDER, downloadAdminsFileName(record.version), downloadAdminsFileText(record), "다운로드 관리자 저장");
  const saved = await readAdminsFile(record.version);
  if (downloadAdminsFileText(saved) !== downloadAdminsFileText(record)) throw new Error("저장 후 읽은 다운로드 관리자 설정이 입력과 다릅니다.");
  return saved;
}

const nonce = () => {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
};
/** 다운로드 이력 한 건을 남긴다. 남기지 못하면 던진다 (화면은 파일을 내려주지 않는다) */
export async function recordDownload(entry: DownloadLogEntry): Promise<void> {
  await ensureFolder(DOWNLOAD_LOG_FOLDER, "다운로드 이력 폴더 생성");
  await writeFile(DOWNLOAD_LOG_FOLDER, downloadLogFileName(entry, nonce()), downloadLogText(entry), "다운로드 이력 저장");
}

/** 최근 다운로드 이력 (최신이 앞). 읽지 못한 파일은 건너뛰고 개수를 알린다 */
export async function loadRecentDownloads(limit = 30): Promise<{ entries: DownloadLogEntry[]; unreadable: number }> {
  const names = newestLogNames(await fileNames(LOG_DIR, "다운로드 이력 목록"), limit);
  const read = await Promise.all(names.map(async name => {
    try { return parseDownloadLogEntry(await readJson(`${LOG_DIR}/${name}`, `다운로드 이력 ${name}`)); }
    catch { return null; }
  }));
  const entries = read.filter((e): e is DownloadLogEntry => e !== null);
  return { entries, unreadable: read.length - entries.length };
}
