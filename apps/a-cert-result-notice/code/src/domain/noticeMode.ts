// 테스트 모드 (실행 중 값). 「관리」 탭 「메일 수신자 설정」 파일의 testMode 칸으로 재배포 없이 켜고 끈다. 저장 값이 없으면 빌드 기본값(environment.ts NOTICE_TEST_MODE)
// 판단만 한다. 읽기 · 쓰기는 data/sharepoint.ts(loadNoticeRecipients가 읽을 때마다 여기 상태를 바꾼다) · data/noticeLists.ts
// 안전장치
//   1. 설정을 읽지 못하거나 파일이 깨졌으면 상태가 error다. 목록 쓰기 · 발송 · 결과지 권한 부여는 쓰기 직전에 설정을 다시 읽어 실패하면 멈춘다 (다른 값으로 바꾸지 않는다)
//   2. 테스트 모드에서 만든 결과지 PDF는 운영에서 「PDF 없음」이다 (pdfUsableIn). 운영 PDF는 테스트 모드에서 쓰되 시험 열람 계정에 읽기 권한을 더 준다
//   3. 승인 대기 · 예약 · 발송 중 · 실행 요청 · 쓰는 중인 안내 건이 있으면 모드를 바꾸지 않는다 (modeSwitchBlockers). 목록에 쓴 모드와 지금 모드가 다르면 실행 요청을 쓰지 않는다 (writtenModeBlockReason)
//   4. 운영으로 바꿀 때는 담당자 알림 주소가, 테스트 모드로 바꿀 때는 테스트 사서함 · 시험 열람 계정이 있어야 저장한다 (modeSwitchProblems)
//   5. 화면 위 띠는 이 상태를 따른다 (components/TestModeBanner.tsx)
import { APP_LOCK_STALE_MINUTES, APP_LOCK_STATE, BUSY_NOTICE_STATES } from "./noticePlan.ts";

export type NoticeModeState =
  | { kind: "loading" }
  | { kind: "ready"; testMode: boolean; source: "saved" | "default"; version: number | null }
  | { kind: "error"; message: string };

let state: NoticeModeState = { kind: "loading" };
const listeners = new Set<() => void>();

/** 지금 화면이 알고 있는 모드 */
export const noticeModeState = (): NoticeModeState => state;
export function subscribeNoticeMode(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function publishNoticeMode(next: NoticeModeState): void {
  const same = JSON.stringify(next) === JSON.stringify(state);
  state = next;
  if (!same) listeners.forEach((l) => l());
}

export const modeName = (testMode: boolean) => (testMode ? "테스트 모드" : "운영 모드");
/** 운영으로 바꿀 때 두 번째 확인 창 문구 */
export const PRODUCTION_CONFIRM_TEXT = "실제 응시자에게 메일과 열람 권한이 갑니다";
export const MODE_LABEL = "테스트 모드";
export const MODE_READ_ERROR = "테스트 모드 설정을 읽지 못했습니다. 메일 목록 쓰기 · 발송 · 결과지 권한 부여를 막습니다.";

/** 쓰기 직전에 다시 읽은 모드가 화면에 보이던 모드와 다르면(다른 사람이 바꿨거나 아직 확인 전) 멈추는 이유 */
export function shownModeMismatch(shown: NoticeModeState, freshTestMode: boolean): string | null {
  if (shown.kind !== "ready") return `화면이 아직 ${MODE_LABEL} 여부를 확인하지 못한 채 눌렀습니다. 지금 설정은 「${modeName(freshTestMode)}」입니다. 화면 맨 위를 확인하고 다시 누르세요. 아무것도 쓰지 않았습니다`;
  if (shown.testMode !== freshTestMode) return `${MODE_LABEL} 설정이 다른 곳에서 바뀌었습니다 (화면: ${modeName(shown.testMode)} → 지금: ${modeName(freshTestMode)}). 화면 맨 위를 확인하고 다시 누르세요. 아무것도 쓰지 않았습니다`;
  return null;
}

// ── 결과지 PDF ──
/** 이 PDF를 만들 때의 모드. 저장 기록에 testMode가 없으면(이 기능 전 기록) 그때 빌드 상수가 곧 모드였으므로 legacyTestMode(빌드 기본값)다 */
export function pdfMadeInTestMode(detail: { testMode?: unknown }, legacyTestMode: boolean): boolean {
  return typeof detail.testMode === "boolean" ? detail.testMode : legacyTestMode;
}
/** 지금 모드에서 이 PDF를 메일 결과지로 쓸 수 있는가. 테스트 모드 PDF는 시험 열람 계정에만 권한이 있어 운영에서는 쓰지 않는다.
 *  운영 PDF는 테스트 모드에서 쓴다 (목록 쓰기 때 시험 열람 계정 읽기 권한을 더 준다, missingTestGrants) */
export const pdfUsableIn = (pdfTestMode: boolean, currentTestMode: boolean): boolean => currentTestMode || !pdfTestMode;

/** 결과지 주소(https://…/sites/…/CONTOSO/결과지/…/report.pdf)에서 읽기 권한을 주는 폴더.
 *  새 꼴(J84 결과지/<연도-차수>/<분야>/<사람>/<runId>/…)이면 사람 폴더 「결과지/<연도-차수>/<분야>/<사람>」,
 *  예전 꼴(결과지/<이메일>/…, 둘째 마디에 @)이면 「결과지/<이메일>」. 그 모양이 아니면 null */
export function pdfOwnerFolderOfUrl(url: string, root: string, ownerRoot: string): string | null {
  let path: string;
  try { path = decodeURIComponent(new URL(url).pathname); } catch { return null; }
  const head = `${root}/${ownerRoot}/`;
  if (!path.startsWith(head)) return null;
  const parts = path.slice(head.length).split("/");
  if (!parts[0]) return null;
  if (parts[0].includes("@")) return `${ownerRoot}/${parts[0]}`;
  if (parts.length < 5 || parts.slice(0, 4).some(part => !part)) return null;
  return `${ownerRoot}/${parts[0]}/${parts[1]}/${parts[2]}`;
}

/** 테스트 모드 목록 쓰기에서 시험 열람 계정이 아직 열 수 없는 대상자 폴더. grants는 이 실행에서 남긴 권한 기록(REVIEWED_PDF_SHARED · REVIEWED_PDF_TEST_GRANT)의 폴더 · 받은 계정 */
export function missingTestGrants(people: readonly { employeeId: string; folder: string }[], grants: readonly { folder: string; grantee: string }[], grantee: string): { employeeId: string; folder: string }[] {
  const key = (folder: string, who: string) => `${folder.toLowerCase()}|${who.trim().toLowerCase()}`;
  const have = new Set(grants.map((g) => key(g.folder, g.grantee)));
  const seen = new Set<string>();
  return people.filter((p) => {
    const k = key(p.folder, grantee);
    if (have.has(k) || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// ── 목록에 쓴 모드 ──
export interface WrittenMode { testMode: boolean; complete: boolean }
/** 실행 요청(검증 · 승인)을 쓰기 직전: 이 안내 건을 마지막으로 다 쓴 모드가 지금 모드와 같아야 한다 */
export function writtenModeBlockReason(written: WrittenMode | null, currentTestMode: boolean): string | null {
  if (!written) return `이 안내 건을 어느 모드로 썼는지 기록이 없습니다. 지금 모드(${modeName(currentTestMode)})로 목록을 다시 쓴 뒤 하세요`;
  if (!written.complete) return `이 안내 건의 마지막 목록 쓰기(${modeName(written.testMode)})가 끝나지 않았습니다. 목록을 다시 쓴 뒤 하세요`;
  if (written.testMode !== currentTestMode) return `이 안내 건은 ${modeName(written.testMode)}로 썼는데 지금은 ${modeName(currentTestMode)}입니다. 지금 모드로 목록을 다시 쓴 뒤 하세요`;
  return null;
}

// ── 모드 바꾸기 ──
export interface NoticeRowState { code: string; status: string; runRequest: string; modified: string }
/** 모드를 바꾸면 안 되는 이유들. 비어 있으면 바꿔도 된다.
 *  승인요청 · 예약됨 · 발송중 · 실행 요청이 걸린 안내 건, 아직 오래되지 않은 앱쓰기중 안내 건, 이 화면에서 진행 중인 안내 건이 있으면 막는다.
 *  결과안내를 다 읽지 못했으면(truncated) 모르는 채로 바꾸지 않는다 */
export function modeSwitchBlockers(rows: readonly NoticeRowState[], activeLocal: readonly string[], nowMs: number, truncated = false): string[] {
  const out: string[] = [];
  if (truncated) out.push("결과안내 목록을 다 읽지 못해 진행 중인 안내 건이 없는지 확인할 수 없습니다");
  for (const code of activeLocal) out.push(`${code}: 이 화면에서 목록 쓰기 · 승인 요청을 진행 중입니다`);
  for (const r of rows) {
    if (BUSY_NOTICE_STATES.includes(r.status)) out.push(`${r.code}: 결과안내 「${r.status}」 (승인 대기 · 예약 · 발송이 끝나지 않음)`);
    else if (r.runRequest.trim()) out.push(`${r.code}: 실행 요청 「${r.runRequest}」이(가) 걸려 있음`);
    else if (r.status === APP_LOCK_STATE && !((nowMs - Date.parse(r.modified)) / 60000 >= APP_LOCK_STALE_MINUTES)) out.push(`${r.code}: 다른 곳에서 목록에 쓰는 중`);
  }
  return out;
}
export const modeSwitchBlockedText = (blockers: readonly string[]) =>
  `끝나지 않은 메일 안내가 있어 ${MODE_LABEL}를 바꾸지 않았습니다. 발송이 끝나거나 승인 요청 · 예약을 취소한 뒤 다시 하세요: ${blockers.slice(0, 5).join(" · ")}${blockers.length > 5 ? ` 외 ${blockers.length - 5}건` : ""}`;

/** 모드를 바꿀 때만 보는 저장 조건. 테스트 모드로: 테스트 사서함 · 시험 열람 계정이 있어야 한다. 운영으로: 담당자 알림 주소가 있어야 한다 (빈 칸이면 앱 기본값까지 본 값) */
export function modeSwitchProblems(beforeTestMode: boolean, after: { testMode: boolean; testMailboxList: readonly string[]; pdfTestGrantee: string; operatorRecipient: string }): string[] {
  if (beforeTestMode === after.testMode) return [];
  const out: string[] = [];
  if (after.testMode) {
    if (!after.testMailboxList.length) out.push(`${MODE_LABEL}를 켜려면 테스트 사서함이 있어야 합니다.`);
    if (!after.pdfTestGrantee.trim()) out.push(`${MODE_LABEL}를 켜려면 결과지 시험 열람 계정이 있어야 합니다.`);
  } else if (!after.operatorRecipient.trim()) out.push("운영으로 바꾸려면 담당자 알림 주소(검증 요약 · 샘플 테스트 메일 받는 주소)가 있어야 합니다.");
  return out;
}
