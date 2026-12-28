// 결과지 PDF 대상자별 폴더와 권한 (02 C13, 2026-10-28 김주현): 사이트 권한은 개발 계정·인재육성팀만 갖고,
// 대상자별 폴더에만 그 대상자의 읽기 권한을 더한다.
// J84부터 결과지/<연도-차수>/<분야 폴더>/<성명_사번>/<runId>/pdf-<식별 키>-<uuid>/report.pdf (원천 폴더와 같은 차수 → 분야 → 사람 순서).
// 그 전에 저장한 PDF는 결과지/<이메일>/<회차 키>/… 에 그대로 있다 (옮기지 않는다)
import { pdfMadeInTestMode, pdfUsableIn } from "../domain/noticeMode.ts";
import { resultBatchFolder } from "../domain/resultSheetFolder.ts";
export const PDF_OWNER_ROOT = "결과지";
/** SharePoint 읽기 역할 (GrantAccess roleValue) */
export const READ_ROLE = "role:1073741826";

/** SharePoint 폴더 이름에 쓸 수 없는 글자(" * : < > ? / \ | # %)와 제어 문자는 「-」로 바꾸고, 앞뒤 공백과 끝 마침표를 없앤다 */
export function safeFolderName(value: string): string {
  let name = value.normalize("NFC").replace(/["*:<>?/\\|#%]|\p{Cc}/gu, "-").trim();
  while (name.endsWith(".")) name = name.slice(0, -1).trimEnd();
  return name;
}

/** 사람 폴더 이름: 「성명_사번」. 사번이 없으면 「성명_이메일 앞부분(소문자)」, 성명이 없으면 이메일 앞부분만. 식별 키(candidate.id)는 사번이 아니라 쓰지 않는다 */
export function pdfPersonFolderName(person: { name?: string; employeeNo?: string; email: string }): string {
  const name = (person.name ?? "").normalize("NFC").trim();
  const local = person.email.trim().toLowerCase().split("@")[0] ?? "";
  const tail = (person.employeeNo ?? "").trim() || local;
  const folder = safeFolderName(name ? (tail ? `${name}_${tail}` : name) : local);
  if (!folder) throw new Error("성명 · 사번 · 이메일이 모두 비어 결과지 사람 폴더 이름을 만들 수 없습니다.");
  return folder;
}

/** 이 사람의 결과지 폴더(사이트 라이브러리 CONTOSO 기준): 결과지/<연도-차수>/<분야 폴더>/<사람>. 읽기 권한은 이 폴더에만 준다 */
export function personPdfFolder(batchKey: string, person: { name?: string; employeeNo?: string; email: string }): string {
  return `${PDF_OWNER_ROOT}/${resultBatchFolder(batchKey)}/${pdfPersonFolderName(person)}`;
}

/** SharePoint 경로는 대소문자를 가리지 않으므로 같은 폴더인지 볼 때 이 값으로 비교한다 */
export const folderKey = (folder: string): string => folder.normalize("NFC").toLowerCase();

/** 다른 사람(식별 키가 다름)이 같은 사람 폴더를 쓰는지. 있으면 그 사람의 식별 키, 없으면 null.
 *  같은 폴더에 둘이 모이면 서로의 결과지를 열 수 있으므로 권한을 주기 전에 막는다 */
export function pdfFolderClash(folder: string, employeeId: string, others: Iterable<{ employeeId: string; folder: string }>): string | null {
  const key = folderKey(folder);
  for (const other of others) if (other.employeeId !== employeeId && folderKey(other.folder) === key) return other.employeeId;
  return null;
}

export const pdfFolderClashText = (folder: string, other: string) =>
  `다른 대상자(${other})와 결과지 사람 폴더(${folder})가 겹칩니다. 서로의 결과지를 열 수 없도록 권한을 주지 않고 저장 완료로 기록하지 않았습니다. 두 사람의 사번 또는 성명을 확인하세요.`;

/** 예전 결과지 폴더 (결과지/<이메일>). 새로 저장하지는 않고, 예전 저장본 확인과 회차 삭제가 쓴다 */
export function ownerFolder(email: string): string {
  const key = email.trim().toLowerCase();
  if (!/^[^\s/\#%:*?"<>|]+@[^\s/\#%:*?"<>|]+$/.test(key)) throw new Error("결과지 폴더로 쓸 수 없는 이메일입니다.");
  return `${PDF_OWNER_ROOT}/${key}`;
}

/** 권한을 받을 주소. 테스트 사서함 목록을 주면(검증 단계) 응시자(식별 키)마다 사서함 하나로 고정한다 */
export function pdfGrantee(employeeId: string, email: string, testMailboxes: readonly string[] | null): string {
  if (!testMailboxes?.length) return email.trim().toLowerCase();
  const sum = [...employeeId].reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  return testMailboxes[sum % testMailboxes.length];
}

const RESERVED_TLDS = ["invalid", "test", "example", "localhost"];
const RESERVED_DOMAINS = ["example.com", "example.net", "example.org"];

/** RFC 2606 예약 도메인 주소인가. 가명 시험 데이터(…@masked.invalid 등)는 실제 계정이 없어 권한을 줄 수 없다 */
export function isReservedEmailDomain(email: string): boolean {
  const at = email.lastIndexOf("@");
  const domain = (at < 0 ? "" : email.slice(at + 1)).trim().toLowerCase().replace(/\.$/, "");
  if (!domain) return false;
  return RESERVED_TLDS.some(tld => domain === tld || domain.endsWith(`.${tld}`))
    || RESERVED_DOMAINS.some(name => domain === name || domain.endsWith(`.${name}`));
}

/** 대상자 폴더 읽기 권한을 줄 주소. 테스트 모드이거나 응시자 주소가 예약 도메인(가명 데이터)이면 testGrantee에게 준다.
 *  syntheticRecipient는 예약 도메인이라 대신 준 경우만 true (테스트 모드 여부와 따로 남긴다) */
export function pdfGrantTarget(employeeId: string, email: string, testMode: boolean, testGrantee: string): { grantee: string; syntheticRecipient: boolean } {
  const syntheticRecipient = isReservedEmailDomain(email);
  return { grantee: pdfGrantee(employeeId, email, testMode || syntheticRecipient ? [testGrantee] : null), syntheticRecipient };
}

/** 지금 검수 내용으로 만든 PDF인지 가리는 값. findReviewedPdf가 재사용을 판단하는 값과 같다 */
export interface PdfCurrent { diagnosticVersion: string; sourceHash: string }

/** 메일 결과지 버튼 주소 (식별 키 → 주소). 저장 이력(REVIEWED_PDF_SAVED) 중 식별 키마다 가장 나중 것을 쓴다.
 *  다시 검수해 저장하면 새 이력이 더 큰 ID로 붙는다. 결과지 폴더(새 꼴 결과지/<연도-차수>/<분야>/<사람>/… · 예전 꼴 결과지/<이메일>/…) 밖의 이전 저장본은 대상자가 열 수 없어 쓰지 않는다.
 *  current(식별 키 → 지금 검수 버전·원본 지문)와 다른 이력은 검수를 다시 열어 고치기 전의 PDF라 쓰지 않는다 (검토 B#2). 그 사람은 「PDF 없음」이 된다 */
/** mode가 있으면 지금 모드에서 쓸 수 없는 PDF(운영 중인데 테스트 모드에서 만든 PDF, domain/noticeMode.ts pdfUsableIn)는 건너뛴다. 그 사람은 운영 PDF가 없으면 「PDF 없음」이다.
 *  저장 이력에 testMode가 없으면(이 칸이 생기기 전) legacyTestMode(그때 빌드 상수)로 본다 */
export function latestPdfUrls(logs: { id: number; detail: { employeeId?: unknown; serverRelativePath?: unknown; diagnosticVersion?: unknown; sourceHash?: unknown; testMode?: unknown } }[],
  origin: string, root: string, current: ReadonlyMap<string, PdfCurrent>, mode?: { testMode: boolean; legacyTestMode: boolean }): Map<string, string> {
  const urls = new Map<string, string>();
  for (const log of [...logs].sort((a, b) => a.id - b.id)) {
    const { employeeId, serverRelativePath: path, diagnosticVersion, sourceHash } = log.detail;
    if (typeof employeeId !== "string" || typeof path !== "string") continue;
    const now = current.get(employeeId);
    if (!now || diagnosticVersion !== now.diagnosticVersion || sourceHash !== now.sourceHash) continue;
    if (mode && !pdfUsableIn(pdfMadeInTestMode(log.detail, mode.legacyTestMode), mode.testMode)) continue;
    if (!path.startsWith(`${root}/${PDF_OWNER_ROOT}/`) || !path.endsWith("/report.pdf")) { urls.delete(employeeId); continue; }
    urls.set(employeeId, new URL(path, origin).href);
  }
  return urls;
}
