// 대시보드 제외(특수 직급) 사번. 이 사번은 대시보드 대상자 · 응시자에서 빼 YearRows.excluded(excludedReason "rank")에 둔다.
// 결과지 · Case 판정 · 발송은 바꾸지 않는다. 전체 구성원 다운로드에는 비고와 함께 남는다.
// - 기본값은 코드 상수(DEFAULT_DASHBOARD_EXCLUDED_EMPLOYEE_NOS). 「관리」 탭 「대시보드 제외(특수 직급) 사번」에서 저장하면 저장본이 이긴다.
// - 저장할 때마다 CONTOSO/_settings에 dashboard-excluded-vN.json 새 버전을 남긴다(판정 예외 judgingExceptions.ts와 같은 방식). 읽기 · 저장은 data/sharepoint.ts
// - 적용 규칙: 저장본 없음 → 코드 기본값 / 저장본 있음 → 저장본(빈 목록이면 「제외 없음」) / 읽기 실패 → 코드 기본값 + 대시보드 안내 줄
// 사번 형식 검사 · 앞자리 0 무시는 판정 예외와 같은 parseEmployeeNoList · employeeNoKey를 쓴다.
import { employeeNoKey } from "../caseJudging.ts";
import { judgingSaveRefusal, parseEmployeeNoList } from "../judgingExceptions.ts";

/** Contoso 2026-11-09 전달, 특수 직급(KGA·KGP·KGJ). 실제 사번은 이 상수 한 곳에만 둔다(시험은 가짜 사번) */
export const DEFAULT_DASHBOARD_EXCLUDED_EMPLOYEE_NOS: readonly string[] = Object.freeze([
  "835893", "836184", "836072", "836141", "836142", "835981", "836139", "835948",
]);

export const DASHBOARD_EXCLUDED_SECTION = "대시보드 제외(특수 직급) 사번";
export const dashboardExcludedFileName = (version: number) => `dashboard-excluded-v${version}.json`;
const FILE_NAME = /^dashboard-excluded-v([1-9]\d*)\.json$/;
/** 파일 이름의 버전. 이 모양이 아니면 null (같은 폴더의 다른 설정 파일은 무시한다) */
export function dashboardExcludedFileVersion(name: string): number | null {
  const m = FILE_NAME.exec(name);
  return m ? Number(m[1]) : null;
}

export interface DashboardExcludedRecord {
  version: number;
  /** 대시보드에서 뺄 사번 (정리한 값: 앞뒤 공백 없음, 중복 없음) */
  employeeNos: string[];
  savedBy: string;
  savedAt: string;
  note: string;
}

/** 저장을 막는 이유(판정 예외와 같은 규칙). 비교 대상은 지금 적용 중인 목록(저장본이 없으면 코드 기본값). 처음 저장(v1)은 같은 목록도 저장할 수 있다(기본값을 확정) */
export const dashboardExcludedSaveRefusal = judgingSaveRefusal;

const str = (value: unknown, label: string, version: number): string => {
  if (typeof value !== "string") throw new Error(`대시보드 제외 사번 설정 v${version}: ${label}이(가) 문자열이 아닙니다`);
  return value;
};

/** 저장된 파일 하나를 읽는다. 모양이 틀리거나 이름의 버전과 다르거나 사번이 형식에 맞지 않으면 던진다 */
export function parseDashboardExcludedFile(value: unknown, version: number): DashboardExcludedRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`대시보드 제외 사번 설정 v${version}: 객체가 아닙니다`);
  const row = value as Record<string, unknown>;
  if (row.version !== version) throw new Error(`대시보드 제외 사번 설정 v${version}: 파일 안의 버전 값이 이름과 다릅니다`);
  if (!Array.isArray(row.employeeNos) || row.employeeNos.some((no) => typeof no !== "string")) {
    throw new Error(`대시보드 제외 사번 설정 v${version}: employeeNos가 문자열 목록이 아닙니다`);
  }
  const parsed = parseEmployeeNoList((row.employeeNos as string[]).join("\n"));
  if (parsed.problems.length) throw new Error(`대시보드 제외 사번 설정 v${version}이(가) 유효하지 않습니다: ${parsed.problems[0]}`);
  return {
    version,
    employeeNos: parsed.list,
    savedBy: str(row.savedBy, "savedBy", version),
    savedAt: str(row.savedAt, "savedAt", version),
    note: typeof row.note === "string" ? row.note : "",
  };
}

/** 파일에 쓰는 글. 읽어 되돌린 값과 비교할 때도 쓴다 */
export function dashboardExcludedFileText(record: DashboardExcludedRecord): string {
  const { version, employeeNos, savedBy, savedAt, note } = record;
  return JSON.stringify({ version, employeeNos, savedBy, savedAt, note });
}

/** 지금 적용 중인 제외 사번. source: 코드 기본값(default) / 저장본(saved). error는 읽기 실패로 기본값을 쓴 까닭 */
export interface DashboardExclusions {
  employeeNos: readonly string[];
  source: "default" | "saved";
  version: number | null;
  error?: string;
}

/** 저장본(최신 1개)으로 적용값을 정한다. 저장본이 없으면(null) 코드 기본값, 빈 목록 저장본은 「제외 없음」 */
export function dashboardExclusionsOf(latest: DashboardExcludedRecord | null): DashboardExclusions {
  return latest
    ? { employeeNos: latest.employeeNos, source: "saved", version: latest.version }
    : { employeeNos: DEFAULT_DASHBOARD_EXCLUDED_EMPLOYEE_NOS, source: "default", version: null };
}
/** 읽기 실패: 코드 기본값을 쓰고 까닭을 남긴다 */
export function dashboardExclusionsOnError(message: string): DashboardExclusions {
  return { ...dashboardExclusionsOf(null), error: message };
}

/** 「지금 적용: 코드 기본값 n명」 / 「지금 적용: 저장본 vN n명」 */
export function dashboardExclusionsLabel(e: DashboardExclusions): string {
  return e.source === "saved" ? `지금 적용: 저장본 v${e.version} ${e.employeeNos.length}명` : `지금 적용: 코드 기본값 ${e.employeeNos.length}명`;
}
/** 대시보드 안내 줄. 읽기 실패일 때만 */
export function dashboardExclusionsNotes(e: DashboardExclusions): string[] {
  return e.error
    ? [`대시보드 제외(특수 직급) 사번 설정을 읽지 못해 코드 기본값 ${e.employeeNos.length}명을 뺐습니다. 「관리」 탭에서 확인하세요. 원인: ${e.error}`]
    : [];
}

/** 사번 → 제외 대상인가 (앞자리 0 · 공백 · 「.0」 무시) */
export function excludedEmployeeMatcher(list: readonly string[]): (empNo: string | null | undefined) => boolean {
  const keys = new Set(list.map(employeeNoKey).filter(Boolean));
  return (empNo) => {
    const key = employeeNoKey(empNo);
    return !!key && keys.has(key);
  };
}

// ── 실행 중 값 (화면이 「관리」 탭 설정을 한 번 읽어 둔다) ──
export type DashboardExclusionsState =
  | { kind: "loading" }
  | { kind: "ready"; exclusions: DashboardExclusions };

let state: DashboardExclusionsState = { kind: "loading" };
const listeners = new Set<() => void>();

export const dashboardExclusionsState = (): DashboardExclusionsState => state;
/** 지금 적용값. 읽기 전이면 코드 기본값 */
const DEFAULT_EXCLUSIONS: DashboardExclusions = Object.freeze(dashboardExclusionsOf(null));
export const currentDashboardExclusions = (): DashboardExclusions => (state.kind === "ready" ? state.exclusions : DEFAULT_EXCLUSIONS);
export function subscribeDashboardExclusions(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function publishDashboardExclusions(next: DashboardExclusionsState): void {
  const same = JSON.stringify(next) === JSON.stringify(state);
  state = next;
  if (!same) listeners.forEach((l) => l());
}
