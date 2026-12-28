// SharePoint(Power Apps 커넥터) 위의 StoreTransport. 커넥터 호출 세 가지를 밖에서 받아 쓰므로(SharePointCalls) SDK 없이 시험할 수 있다.
// 실제 연결은 live.ts. 앱 CSP(connect-src 'self')가 직접 fetch를 막으므로 모든 요청은 커넥터를 지난다.
//   쓰기  CreateFile(바이트 그대로)            — 기존 sharepoint.ts의 원본 · 규칙 · PDF 업로드와 같은 호출
//   읽기  HttpRequest GET …/$value             — 기존 sharepoint.ts readBinary와 같은 응답 모양들을 받는다
//   정보  HttpRequest GET …?$select / Files / Folders
//   이름 바꾸기 · 지우기  HttpRequest POST …/moveto(...) · …/recycle()
// 라이브에서 아직 확인하지 못한 가정은 docs/앱_저장_모듈_설계.md '라이브 변경 목록'에 있다.
import { StoreError, type StoreEntry, type StorePath, type StoreTransport } from "./types.ts";
import { errorText, nameKey } from "./util.ts";

export interface SharePointRequest {
  method: "GET" | "POST";
  /** 사이트 기준 `_api/...` (live.ts가 scopedUri로 한 번 더 검사한다) */
  uri: string;
  headers: Record<string, string>;
  body?: string;
}

export interface SharePointCalls {
  /** 커넥터 HttpRequest. 원래 응답(문자열 · 봉투 · 바이트)을 그대로 돌려준다. 실패하면 던진다 */
  http(request: SharePointRequest): Promise<unknown>;
  /** 커넥터 CreateNewFolder. `path`는 라이브러리 안 경로(예: `2099-1/<실행ID>`). 실패하면 던진다 */
  createFolder(path: string): Promise<unknown>;
  /** 커넥터 CreateFile. `folderPath`는 `/<라이브러리>/<폴더>`, body는 바이트 그대로. 응답은 Id · Path · Size를 담은 메타데이터 */
  createFile(folderPath: string, name: string, body: Uint8Array): Promise<unknown>;
}

export interface SharePointTransportConfig {
  /** 라이브러리 루트의 서버 상대 경로. 예: `/sites/Contoso_Contoso/CONTOSO` (data/sharepoint.ts ROOT) */
  root: string;
}

const H_READ = { Accept: "application/json;odata=minimalmetadata" };
const H_WRITE = { Accept: "application/json;odata=nometadata", "Content-Type": "application/json;odata=nometadata" };
const H_BINARY = { Accept: "application/octet-stream" };
const LIST_LIMIT = 5000;
const lit = (value: string) => `'${value.replaceAll("'", "''")}'`;
export const isMissing = (error: unknown): boolean => /\b404\b|does not exist|not found|존재하지|찾을 수 없|FileNotFound/i.test(errorText(error));

type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row => !!value && typeof value === "object" && !Array.isArray(value);

/** HTTP 봉투({statusCode, body})면 상태를 확인하고 body를 돌려준다. 봉투가 아니면 그대로 */
function unenvelope(raw: unknown, label: string): unknown {
  if (isRow(raw) && !(raw instanceof Uint8Array) && !(raw instanceof ArrayBuffer) && "statusCode" in raw) {
    const status = raw.statusCode;
    if (typeof status !== "number" || status < 200 || status >= 300) throw new Error(`${label}: SharePoint HTTP ${String(status)}`);
    return raw.body;
  }
  return raw;
}

function jsonRow(raw: unknown, label: string): Row {
  let value = unenvelope(raw, label);
  if (typeof value === "string") { try { value = JSON.parse(value); } catch (error) { throw new Error(`${label}: JSON이 아닙니다(${errorText(error)})`); } }
  if (value === undefined || value === null || value === "") return {};
  if (!isRow(value)) throw new Error(`${label}: 지원하지 않는 응답 형식`);
  return isRow(value.d) ? value.d : value;
}

function fromBase64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), character => character.charCodeAt(0));
}

/** 읽기 응답을 바이트로. 글자(string)로 오면 UTF-8로 되돌리는데, 그러면 UTF-8이 아닌 파일은 깨지므로 store의 sha256 비교가 잡아낸다 */
function toBytes(raw: unknown, label: string): Uint8Array {
  const value = unenvelope(raw, label);
  if (value instanceof Uint8Array) return value.slice();
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (isRow(value) && typeof value.$content === "string") return fromBase64(value.$content);
  if (typeof value === "string") return new TextEncoder().encode(value);
  throw new Error(`${label}: 응답이 지원하는 파일 내용 형식이 아닙니다.`);
}

export function createSharePointTransport(calls: SharePointCalls, config: SharePointTransportConfig): StoreTransport {
  const root = config.root.replace(/\/+$/, "");
  const at = root.lastIndexOf("/");
  if (at <= 0 || !root.startsWith("/") || !root.slice(at + 1)) throw new Error(`라이브러리 루트 경로가 올바르지 않습니다(예: /sites/<사이트>/CONTOSO): ${config.root}`);
  const sitePath = root.slice(0, at);
  const library = root.slice(at + 1);
  const server = (path: StorePath) => `${root}/${path}`;
  const fileUri = (path: StorePath) => `_api/web/GetFileByServerRelativePath(decodedurl=${lit(server(path))})`;
  const folderUri = (path: StorePath) => `_api/web/GetFolderByServerRelativePath(decodedurl=${lit(server(path))})`;
  const serverRelative = (path: string) => path.startsWith(`${sitePath}/`) ? path : `${sitePath}${path.startsWith("/") ? "" : "/"}${path}`;
  const entry = (path: StorePath, row: Row, folder: boolean): StoreEntry => {
    const size = folder ? 0 : Number(row.Length);
    if (!Number.isFinite(size)) throw new Error(`${path}: 응답에 파일 크기가 없습니다.`);
    return { path, name: path.slice(path.lastIndexOf("/") + 1), isFolder: folder, size, modified: typeof row.TimeLastModified === "string" ? row.TimeLastModified : undefined };
  };

  async function info(path: StorePath, folder: boolean): Promise<StoreEntry | null> {
    try {
      const select = folder ? "Name,Exists,ItemCount" : "Name,Exists,Length,TimeLastModified";
      const row = jsonRow(await calls.http({ method: "GET", uri: `${folder ? folderUri(path) : fileUri(path)}?$select=${select}`, headers: H_READ }), path);
      return row.Exists === false ? null : entry(path, row, folder);
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  async function children(path: StorePath, kind: "Files" | "Folders"): Promise<Row[]> {
    const select = kind === "Files" ? "Name,Length,TimeLastModified" : "Name";
    const row = jsonRow(await calls.http({ method: "GET", uri: `${folderUri(path)}/${kind}?$select=${select}&$top=${LIST_LIMIT}`, headers: H_READ }), path);
    const value = row.value ?? row.results;
    if (!Array.isArray(value)) throw new Error(`${path}: ${kind} 목록 응답에 value가 없습니다.`);
    if (value.length >= LIST_LIMIT) throw new Error(`${path}: ${kind}가 ${LIST_LIMIT}개 이상이라 한 번에 읽을 수 없습니다.`);
    return value.map(item => { if (!isRow(item) || typeof item.Name !== "string") throw new Error(`${path}: 목록 항목에 이름이 없습니다.`); return item; });
  }

  return {
    async createFolder(path) {
      try { await calls.createFolder(path); }
      catch (error) {
        // 이미 있어서 난 오류(동시에 만든 경우 포함)는 괜찮다. 메시지 말고 실제로 있는지로 판단한다
        const present = await info(path, true).then(found => found !== null, () => false);
        if (!present) throw error;
      }
    },

    async createFile(folder, name, bytes) {
      const metadata = await calls.createFile(`/${library}/${folder}`, name, bytes);
      if (!isRow(metadata)) throw new Error(`${folder}/${name}: 저장 응답이 올바르지 않습니다.`);
      if (typeof metadata.Path !== "string") throw new Error(`${folder}/${name}: 저장 응답에 경로가 없습니다.`);
      if (nameKey(serverRelative(metadata.Path)) !== nameKey(server(`${folder}/${name}`))) {
        throw new Error(`예상과 다른 저장 경로: ${serverRelative(metadata.Path)} (기대 ${server(`${folder}/${name}`)})`);
      }
      const size = Number(metadata.Size);
      if (!Number.isFinite(size)) throw new Error(`${folder}/${name}: 저장 응답에 크기가 없습니다.`);
      return { size };
    },

    async readFile(path) {
      try { return toBytes(await calls.http({ method: "GET", uri: `${fileUri(path)}/$value`, headers: H_BINARY }), path); }
      catch (error) {
        if (error instanceof StoreError) throw error;
        if (isMissing(error)) throw new StoreError("NOT_FOUND", `${path}: 파일이 없습니다.`, path, 0, error);
        throw error;
      }
    },

    statFile: path => info(path, false),
    statFolder: path => info(path, true),

    async list(folder) {
      try {
        const [files, folders] = await Promise.all([children(folder, "Files"), children(folder, "Folders")]);
        return [
          ...files.map(row => entry(`${folder}/${row.Name as string}`, row, false)),
          ...folders.map(row => entry(`${folder}/${row.Name as string}`, row, true)),
        ];
      } catch (error) {
        if (isMissing(error)) return [];
        throw error;
      }
    },

    async move(from, to, overwrite) {
      unenvelope(await calls.http({ method: "POST", uri: `${fileUri(from)}/moveto(newurl=${lit(server(to))},flags=${overwrite ? 1 : 0})`, headers: H_WRITE }), `${from} → ${to}`);
    },

    async remove(path) {
      try {
        unenvelope(await calls.http({ method: "POST", uri: `${fileUri(path)}/recycle()`, headers: { ...H_WRITE, "IF-MATCH": "*" } }), path);
        return true;
      } catch (error) {
        if (isMissing(error)) return false;
        throw error;
      }
    },
  };
}
