// 판정 예외(직무변경) 설정. 「관리」 탭 「판정 예외(직무변경)」에서 사번 목록을 정하면 Case 판정 ③-0(caseJudging.ts)이 그 사번을 Case E로 본다
// 사번은 코드 · 시험에 적지 않고 이 설정으로만 둔다 (Contoso 11/9 요청서 1-1 A5, 사용자 임시 기준 2026-11-09)
// 저장할 때마다 CONTOSO/_settings에 judging-exceptions-vN.json 새 버전을 남긴다 (메일 주소 설정 noticeRecipients.ts와 같은 방식). 읽기 · 저장은 data/sharepoint.ts
// 화면이 쓰는 지금 값은 이 파일의 상태(publish · subscribe)에 둔다. 읽기 전 · 읽기 실패면 currentJudgingSettings()가 예외 없는 설정(loaded false)을 돌려주고,
// 판정은 예외 없이 하되 해당자에게 「예외 목록을 읽지 못함」 경고를 남긴다
import { employeeNoKey, NO_JUDGING_SETTINGS, type JudgingSettings } from "./caseJudging.ts";

export const JUDGING_SECTION = "판정 예외(직무변경)";
export const judgingExceptionsFileName = (version: number) => `judging-exceptions-v${version}.json`;
const FILE_NAME = /^judging-exceptions-v([1-9]\d*)\.json$/;
/** 파일 이름의 버전. 이 모양이 아니면 null (같은 폴더의 다른 설정 파일은 무시한다) */
export function judgingExceptionsFileVersion(name: string): number | null {
  const m = FILE_NAME.exec(name);
  return m ? Number(m[1]) : null;
}

export interface JudgingExceptionsRecord {
  version: number;
  /** 직무변경 예외 사번 (정리한 값: 앞뒤 공백 없음, 중복 없음) */
  jobChangeEmployeeNos: string[];
  savedBy: string;
  savedAt: string;
  note: string;
}

/** 사번 한 개에 허용하는 글자: 영문 · 숫자 · 하이픈 */
const EMPLOYEE_NO = /^[A-Za-z0-9-]{1,20}$/u;
export const MAX_JOB_CHANGE_EXCEPTIONS = 200;

/** 입력 칸 글을 사번 목록으로. 줄바꿈 · 쉼표 · 세미콜론 · 공백으로 나누고, 같은 사번(앞의 0 무시)은 한 번만 남긴다 */
export function parseEmployeeNoList(input: string): { list: string[]; problems: string[] } {
  const parts = input.normalize("NFKC").split(/[\s,;]+/u).map((part) => part.trim()).filter(Boolean);
  const list: string[] = [];
  const seen = new Set<string>();
  const bad: string[] = [];
  for (const part of parts) {
    if (!EMPLOYEE_NO.test(part)) { bad.push(part); continue; }
    const key = employeeNoKey(part);
    if (seen.has(key)) continue;
    seen.add(key);
    list.push(part);
  }
  const problems: string[] = [];
  if (bad.length) problems.push(`사번으로 읽지 못한 값이 ${bad.length}개 있습니다 (영문 · 숫자 · 하이픈만, 20자까지): ${bad.slice(0, 3).join(", ")}${bad.length > 3 ? " 등" : ""}`);
  if (list.length > MAX_JOB_CHANGE_EXCEPTIONS) problems.push(`예외 사번은 ${MAX_JOB_CHANGE_EXCEPTIONS}개까지 적습니다.`);
  return { list, problems };
}
export const employeeNoListText = (list: readonly string[]) => list.join("\n");

/** 바뀐 점 설명. 비어 있으면 바뀐 것이 없다 */
export function describeExceptionChanges(before: readonly string[], after: readonly string[]): string[] {
  const a = new Set(before.map(employeeNoKey));
  const b = new Set(after.map(employeeNoKey));
  const added = after.filter((no) => !a.has(employeeNoKey(no)));
  const removed = before.filter((no) => !b.has(employeeNoKey(no)));
  return [
    ...(added.length ? [`추가 ${added.length}명: ${added.join(", ")}`] : []),
    ...(removed.length ? [`삭제 ${removed.length}명: ${removed.join(", ")}`] : []),
  ];
}

/** 저장을 막는 이유. null이면 저장해도 된다. 처음 저장(v1)은 빈 목록도 저장할 수 있다(「예외 없음」을 확정) */
export function judgingSaveRefusal(hasLatest: boolean, changes: readonly string[], note: string, problems: readonly string[]): string | null {
  if (problems.length) return problems[0];
  if (hasLatest && !changes.length) return "바뀐 사번이 없습니다.";
  if (!note.trim()) return "변경 사유를 적어 주세요.";
  return null;
}

const str = (value: unknown, label: string, version: number): string => {
  if (typeof value !== "string") throw new Error(`판정 예외 설정 v${version}: ${label}이(가) 문자열이 아닙니다`);
  return value;
};

/** 저장된 파일 하나를 읽는다. 모양이 틀리거나 이름의 버전과 다르거나 사번이 형식에 맞지 않으면 던진다 (틀린 값을 조용히 쓰지 않는다) */
export function parseJudgingExceptionsFile(value: unknown, version: number): JudgingExceptionsRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`판정 예외 설정 v${version}: 객체가 아닙니다`);
  const row = value as Record<string, unknown>;
  if (row.version !== version) throw new Error(`판정 예외 설정 v${version}: 파일 안의 버전 값이 이름과 다릅니다`);
  if (!Array.isArray(row.jobChangeEmployeeNos) || row.jobChangeEmployeeNos.some((no) => typeof no !== "string")) {
    throw new Error(`판정 예외 설정 v${version}: jobChangeEmployeeNos가 문자열 목록이 아닙니다`);
  }
  const parsed = parseEmployeeNoList((row.jobChangeEmployeeNos as string[]).join("\n"));
  if (parsed.problems.length) throw new Error(`판정 예외 설정 v${version}이(가) 유효하지 않습니다: ${parsed.problems[0]}`);
  return {
    version,
    jobChangeEmployeeNos: parsed.list,
    savedBy: str(row.savedBy, "savedBy", version),
    savedAt: str(row.savedAt, "savedAt", version),
    note: typeof row.note === "string" ? row.note : "",
  };
}

/** 파일에 쓰는 글. 읽어 되돌린 값과 비교할 때도 쓴다 */
export function judgingExceptionsFileText(record: JudgingExceptionsRecord): string {
  const { version, jobChangeEmployeeNos, savedBy, savedAt, note } = record;
  return JSON.stringify({ version, jobChangeEmployeeNos, savedBy, savedAt, note });
}

/** 판정에 넘길 설정. 저장한 적이 없으면(null) 예외 없음으로 확정된 것(loaded true)이다 */
export function judgingSettingsOf(latest: JudgingExceptionsRecord | null): JudgingSettings {
  return { jobChangeEmployeeNos: latest?.jobChangeEmployeeNos ?? [], version: latest?.version ?? null, loaded: true };
}

// ── 실행 중 값 ──
export type JudgingSettingsState =
  | { kind: "loading" }
  | { kind: "ready"; settings: JudgingSettings }
  | { kind: "error"; message: string };

let state: JudgingSettingsState = { kind: "loading" };
const listeners = new Set<() => void>();

export const judgingSettingsState = (): JudgingSettingsState => state;
/** 판정에 쓸 지금 설정. 읽기 전 · 읽기 실패면 예외 없는 설정(loaded false) */
export const currentJudgingSettings = (): JudgingSettings => (state.kind === "ready" ? state.settings : NO_JUDGING_SETTINGS);
export function subscribeJudgingSettings(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function publishJudgingSettings(next: JudgingSettingsState): void {
  const same = JSON.stringify(next) === JSON.stringify(state);
  state = next;
  if (!same) listeners.forEach((l) => l());
}
