// 전체 구성원 결과 다운로드의 권한 · 이력 (요청서 3번 시트 Ⅳ-1 C175: 인재육성팀 관리자 계정에만 노출, 다운로드 이력(일시 · 계정) 기록)
// 관리자 목록은 「관리」 탭 「결과 다운로드 관리자」에서 정하고, 판정 예외 · 메일 주소 설정과 같은 CONTOSO/_settings에 저장마다 새 버전 파일
// (download-admins-vN.json)을 남긴다. 계정은 로그인 ID(테넌트 ID:개체 ID)로 비교한다 (앱이 받을 수 있는 로그인 정보에 이메일이 없다).
// 다운로드 이력은 내려받을 때마다 CONTOSO/_download_log에 파일 하나를 남긴다. 읽기 · 저장은 data/downloadAccessLive.ts
// 버튼을 숨기는 것은 화면 쪽 권한이다. 결과 자료 자체의 접근은 SharePoint 사이트 권한이 정한다
export const DOWNLOAD_ADMINS_SECTION = "결과 다운로드 관리자";
export const downloadAdminsFileName = (version: number) => `download-admins-v${version}.json`;
const FILE_NAME = /^download-admins-v([1-9]\d*)\.json$/;
/** 파일 이름의 버전. 이 모양이 아니면 null (같은 폴더의 다른 설정 파일은 무시한다) */
export function downloadAdminsFileVersion(name: string): number | null {
  const m = FILE_NAME.exec(name);
  return m ? Number(m[1]) : null;
}

/** 로그인 정보 (@microsoft/managed-apps/auth getUser) */
export interface AccountIdentity {
  tenantId: string;
  objectId: string;
  fullName?: string;
}

const ACCOUNT = /^[0-9a-z-]{1,64}:[0-9a-z-]{1,64}$/u;
/** 「테넌트 ID:개체 ID」를 비교용 글자로(소문자). 모양이 아니면 null */
export function normalizeAccount(value: string): string | null {
  const key = value.normalize("NFKC").trim().toLowerCase();
  return ACCOUNT.test(key) ? key : null;
}
/** 로그인 정보의 계정 키. ID가 비었으면 null */
export function accountKey(user: Pick<AccountIdentity, "tenantId" | "objectId"> | null | undefined): string | null {
  if (!user?.tenantId?.trim() || !user.objectId?.trim()) return null;
  return normalizeAccount(`${user.tenantId}:${user.objectId}`);
}

export interface DownloadAdmin {
  /** 테넌트 ID:개체 ID (소문자) */
  account: string;
  /** 알아보기 위한 이름 (선택) */
  label: string;
}

export interface DownloadAdminsRecord {
  version: number;
  admins: DownloadAdmin[];
  savedBy: string;
  savedAt: string;
  note: string;
}

export const MAX_DOWNLOAD_ADMINS = 50;
const MAX_LABEL = 60;

/** 입력 칸 글 → 관리자 목록. 한 줄에 한 명: 「테넌트 ID:개체 ID 이름」(이름은 선택). 빈 줄 · #로 시작하는 줄은 건너뛰고, 같은 계정은 한 번만 남긴다 */
export function parseAdminList(input: string): { admins: DownloadAdmin[]; problems: string[] } {
  const admins: DownloadAdmin[] = [];
  const seen = new Set<string>();
  const bad: string[] = [];
  for (const raw of input.normalize("NFKC").split(/\r?\n/u)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const [first, ...rest] = line.split(/\s+/u);
    const account = normalizeAccount(first);
    if (!account) { bad.push(first.slice(0, 20)); continue; }
    if (seen.has(account)) continue;
    seen.add(account);
    admins.push({ account, label: rest.join(" ").slice(0, MAX_LABEL) });
  }
  const problems: string[] = [];
  if (bad.length) problems.push(`계정으로 읽지 못한 줄이 ${bad.length}개 있습니다 (「테넌트 ID:개체 ID 이름」 모양): ${bad.slice(0, 3).join(", ")}${bad.length > 3 ? " 등" : ""}`);
  if (admins.length > MAX_DOWNLOAD_ADMINS) problems.push(`관리자는 ${MAX_DOWNLOAD_ADMINS}명까지 적습니다.`);
  return { admins, problems };
}
export const adminLine = (admin: DownloadAdmin) => (admin.label ? `${admin.account} ${admin.label}` : admin.account);
export const adminListText = (admins: readonly DownloadAdmin[]) => admins.map(adminLine).join("\n");

export function isDownloadAdmin(admins: readonly DownloadAdmin[] | null | undefined, account: string | null): boolean {
  return !!account && !!admins?.some((a) => a.account === account);
}

/** 이력 · 화면에 보일 계정 이름: 목록의 이름이 있으면 「이름 (계정)」 */
export function accountLabel(admins: readonly DownloadAdmin[] | null | undefined, account: string): string {
  const label = admins?.find((a) => a.account === account)?.label;
  return label ? `${label} (${account})` : account;
}

/** 바뀐 점 설명. 비어 있으면 바뀐 것이 없다 */
export function describeAdminChanges(before: readonly DownloadAdmin[], after: readonly DownloadAdmin[]): string[] {
  const name = (a: DownloadAdmin) => a.label || a.account;
  const was = new Map(before.map((a) => [a.account, a]));
  const now = new Map(after.map((a) => [a.account, a]));
  const added = after.filter((a) => !was.has(a.account));
  const removed = before.filter((a) => !now.has(a.account));
  const renamed = after.filter((a) => was.has(a.account) && was.get(a.account)!.label !== a.label);
  return [
    ...(added.length ? [`추가 ${added.length}명: ${added.map(name).join(", ")}`] : []),
    ...(removed.length ? [`삭제 ${removed.length}명: ${removed.map(name).join(", ")}`] : []),
    ...(renamed.length ? [`이름 변경 ${renamed.length}명: ${renamed.map(name).join(", ")}`] : []),
  ];
}

/** 저장을 막는 이유. null이면 저장해도 된다.
 *  - 이미 관리자가 있으면 그 목록에 있는 계정만 바꿀 수 있다 (목록 밖 사람이 자기를 넣지 못하게. 모두 잃으면 사이트 소유자가 설정 파일을 고친다)
 *  - 처음 지정할 때는 저장하는 사람 자신이 목록에 있어야 한다. 빈 목록은 저장하지 않는다 */
export function adminsSaveRefusal(input: {
  current: readonly DownloadAdmin[] | null;
  next: readonly DownloadAdmin[];
  note: string;
  problems: readonly string[];
  saver: string | null;
}): string | null {
  const { current, next, note, problems, saver } = input;
  if (problems.length) return problems[0];
  if (!saver) return "로그인 계정 ID를 확인할 수 없어 저장하지 않습니다.";
  if (current?.length && !isDownloadAdmin(current, saver)) return "지금 관리자 목록에 있는 계정만 목록을 바꿀 수 있습니다.";
  if (!next.length) return "관리자를 한 명 이상 남겨 주세요.";
  if (!current?.length && !isDownloadAdmin(next, saver)) return "처음 지정할 때는 내 계정을 목록에 넣어 주세요 (「내 계정 넣기」).";
  if (current && !describeAdminChanges(current, next).length) return "바뀐 계정이 없습니다.";
  if (!note.trim()) return "변경 사유를 적어 주세요.";
  return null;
}

const str = (value: unknown, label: string, what: string): string => {
  if (typeof value !== "string") throw new Error(`${what}: ${label}이(가) 문자열이 아닙니다`);
  return value;
};

/** 저장된 관리자 파일 하나를 읽는다. 모양이 틀리거나 이름의 버전과 다르면 던진다 (틀린 값을 조용히 쓰지 않는다) */
export function parseDownloadAdminsFile(value: unknown, version: number): DownloadAdminsRecord {
  const what = `다운로드 관리자 설정 v${version}`;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${what}: 객체가 아닙니다`);
  const row = value as Record<string, unknown>;
  if (row.version !== version) throw new Error(`${what}: 파일 안의 버전 값이 이름과 다릅니다`);
  if (!Array.isArray(row.admins)) throw new Error(`${what}: admins가 목록이 아닙니다`);
  const lines = row.admins.map((a, i) => {
    if (!a || typeof a !== "object") throw new Error(`${what}: admins[${i}]가 객체가 아닙니다`);
    const item = a as Record<string, unknown>;
    return adminLine({ account: str(item.account, `admins[${i}].account`, what), label: typeof item.label === "string" ? item.label : "" });
  });
  const parsed = parseAdminList(lines.join("\n"));
  if (parsed.problems.length || parsed.admins.length !== lines.length) throw new Error(`${what}이(가) 유효하지 않습니다: ${parsed.problems[0] ?? "같은 계정이 두 번 있습니다"}`);
  return {
    version,
    admins: parsed.admins,
    savedBy: str(row.savedBy, "savedBy", what),
    savedAt: str(row.savedAt, "savedAt", what),
    note: typeof row.note === "string" ? row.note : "",
  };
}

/** 파일에 쓰는 글. 읽어 되돌린 값과 비교할 때도 쓴다 */
export function downloadAdminsFileText(record: DownloadAdminsRecord): string {
  const { version, admins, savedBy, savedAt, note } = record;
  return JSON.stringify({ version, admins: admins.map(({ account, label }) => ({ account, label })), savedBy, savedAt, note });
}

// ── 다운로드 이력 ──
export const DOWNLOAD_LOG_FOLDER = "_download_log";

export interface DownloadLogEntry {
  /** 내려받은 일시 (ISO) */
  at: string;
  /** 테넌트 ID:개체 ID */
  account: string;
  /** 로그인 이름 */
  fullName: string;
  /** 기준 회차 연도 */
  year: number;
  /** 「전체」 또는 「현재 범위: …」 */
  scope: string;
  /** 파일의 행 수 (사람 수) */
  rows: number;
  fileName: string;
}

export const FULL_SCOPE = "전체";
/** 범위: 「현재 범위만」은 「현재 범위: …」, 담당 · 팀 단위 전 구성원은 unitLabel(「담당: …」 · 「팀: …」, J89), 전사 전체는 「전체」 */
export function downloadLogEntry(input: { at: Date; user: AccountIdentity; year: number; scoped: boolean; scopeLabel: string; unitLabel?: string | null; rows: number; fileName: string }): DownloadLogEntry {
  const account = accountKey(input.user);
  if (!account) throw new Error("로그인 계정 ID를 확인할 수 없어 다운로드 이력을 남길 수 없습니다.");
  return {
    at: input.at.toISOString(),
    account,
    fullName: input.user.fullName?.trim() ?? "",
    year: input.year,
    scope: input.scoped ? `현재 범위: ${input.scopeLabel}` : input.unitLabel || FULL_SCOPE,
    rows: input.rows,
    fileName: input.fileName,
  };
}

const LOG_NAME = /^download-(\d{8}T\d{9}Z)-[0-9a-z]{1,16}\.json$/u;
/** 이력 파일 이름. 일시가 앞에 있어 이름 순서 = 시간 순서다. 같은 시각 두 건이 겹치지 않게 뒤에 임의 글자를 붙인다 */
export function downloadLogFileName(entry: Pick<DownloadLogEntry, "at">, nonce: string): string {
  const stamp = new Date(entry.at).toISOString().replace(/[-:.]/gu, "");
  const tail = nonce.toLowerCase().replace(/[^0-9a-z]/gu, "").slice(0, 16) || "0";
  return `download-${stamp}-${tail}.json`;
}
export const isDownloadLogFileName = (name: string): boolean => LOG_NAME.test(name);
/** 최근 이력 파일 이름 limit개 (최신이 앞) */
export function newestLogNames(names: readonly string[], limit: number): string[] {
  return names.filter(isDownloadLogFileName).sort().reverse().slice(0, Math.max(0, limit));
}

export function downloadLogText(entry: DownloadLogEntry): string {
  const { at, account, fullName, year, scope, rows, fileName } = entry;
  return JSON.stringify({ at, account, fullName, year, scope, rows, fileName });
}

export function parseDownloadLogEntry(value: unknown): DownloadLogEntry {
  const what = "다운로드 이력";
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${what}: 객체가 아닙니다`);
  const row = value as Record<string, unknown>;
  const num = (v: unknown, label: string) => {
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0) throw new Error(`${what}: ${label}이(가) 0 이상의 정수가 아닙니다`);
    return v;
  };
  const at = str(row.at, "at", what);
  if (Number.isNaN(Date.parse(at))) throw new Error(`${what}: at이(가) 일시가 아닙니다`);
  return {
    at,
    account: str(row.account, "account", what),
    fullName: typeof row.fullName === "string" ? row.fullName : "",
    year: num(row.year, "year"),
    scope: str(row.scope, "scope", what),
    rows: num(row.rows, "rows"),
    fileName: str(row.fileName, "fileName", what),
  };
}
