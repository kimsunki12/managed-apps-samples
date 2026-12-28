// 원본 직접 업로드의 「확인 화면」 규칙. 입구(앱 업로드 · SharePoint 업로드)가 무엇이든 이 규칙은 같다.
// 입구는 IntakeSource가 「분야별 확인표(plan)」 하나만 돌려주면 되고, 그 뒤(체크 · 확정 · 회차 만들기)는 이 파일이 맡는다.
// 확인표는 backend/intake_plan.py(스킬 · 로컬 변환기)가 만든 JSON이다. 사람 이름 · 이메일은 들어 있지 않다.
// 원칙: 「확정」을 누르기 전에는 회차 키를 하나도 만들지 않는다. 확정은 체크한 분야만, 문제가 하나도 없을 때만 키를 만든다.
import { batchKey, isRoundNumber, MAX_ROUND, type RoundNumber } from "./intakeKeys.ts";

export const INTAKE_SCHEMA = "intake-plan-v1";
export const INTAKE_ROLES = ["quiz", "results", "links", "word", "mapping", "hr", "criteria"] as const;
export type IntakeRole = (typeof INTAKE_ROLES)[number];

// 확인표의 제외 인원. J76(11/9 요청서)부터 신청여부를 읽을 수 없는 사람은 신청자, 응시를 마친 사람은 응시자이므로
// 실제로는 notApplied(응시하지 않은 신청 X)만 남고 blank · unreadable · took는 0이다. 옛 확인표도 읽도록 열쇠는 남긴다
export interface IntakeExcluded {
  notApplied: number; // 26년 신청여부 X이고 응시하지 않은 사람 (NotApplied 시트)
  blank: number; // 26년 신청여부 빈 칸 (J76부터 0)
  unreadable: number; // 읽을 수 없는 값 (J76부터 0)
  took: number; // 위 사람 가운데 Monito 응시를 마친 사람 (J76부터 0: 응시자로 넣는다)
}

export interface IntakeRow {
  key: string;
  label: string;
  field: string;
  round: RoundNumber;
  online: boolean;
  missing: IntakeRole[];
  mappingNeeded: boolean;
  applicants: number;
  participants: number;
  headcount: number;
  excluded: IntakeExcluded;
  examDate: string | null;
  examDates: Record<string, number>;
  criteriaVersion: string | null;
  issues: string[];
  notes: string[];
  ready: boolean;
}

export interface IntakePlan {
  year: number;
  criteriaVersion: string;
  roleLabels: Record<string, string>;
  rows: IntakeRow[];
}

/** 입구 하나. 확인표만 돌려주면 된다 — 지금은 앱 업로드, 다음은 SharePoint 문서함 읽기. */
export interface IntakeSource {
  id: "app-upload" | "sharepoint-library" | "offline-file";
  label: string;
  readPlan(): Promise<IntakePlan>;
}

export interface IntakeSelection {
  checked: readonly string[];
  examDates: Readonly<Record<string, string>>;
}

export interface IntakeFilter {
  query: string;
  readyOnly: boolean;
}

export interface BatchRequest {
  key: string;
  year: number;
  round: RoundNumber;
  examDate: string;
  field: { std: string; online: boolean };
}

export type ConfirmOutcome =
  | { status: "refused"; problems: string[] }
  | { status: "done"; created: string[]; failed: { key: string; message: string }[] };

const EMPTY_SELECTION: IntakeSelection = { checked: [], examDates: {} };

export function emptySelection(): IntakeSelection {
  return EMPTY_SELECTION;
}

function fail(message: string): never {
  throw new Error(`확인표 형식 오류: ${message}`);
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail(`${label}이(가) 객체가 아닙니다`);
  return value as Record<string, unknown>;
}

function str(value: unknown, label: string): string {
  if (typeof value !== "string") fail(`${label}이(가) 글자가 아닙니다`);
  return value;
}

function count(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) fail(`${label}이(가) 0 이상의 정수가 아닙니다`);
  return value;
}

function strings(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) fail(`${label}이(가) 목록이 아닙니다`);
  return value.map((item, index) => str(item, `${label}[${index}]`));
}

function parseRow(value: unknown, index: number): IntakeRow {
  const label = `분야 ${index + 1}번째 줄`;
  const raw = record(value, label);
  const round = raw.round;
  if (!isRoundNumber(round)) fail(`${label}: 차수가 1~${MAX_ROUND} 중 하나가 아닙니다`);
  if (typeof raw.online !== "boolean") fail(`${label}: 온라인 여부가 참/거짓이 아닙니다`);
  if (typeof raw.ready !== "boolean") fail(`${label}: 처리 가능 여부가 참/거짓이 아닙니다`);
  if (typeof raw.mappingNeeded !== "boolean") fail(`${label}: 매핑 필요 여부가 참/거짓이 아닙니다`);
  const missing = strings(raw.missing, `${label}: 누락 파일`).map(role => {
    if (!(INTAKE_ROLES as readonly string[]).includes(role)) fail(`${label}: 알 수 없는 파일 종류 ${role}`);
    return role as IntakeRole;
  });
  const excluded = record(raw.excluded, `${label}: 제외 인원`);
  const dates = record(raw.examDates, `${label}: 시험일 목록`);
  const examDate = raw.examDate;
  if (examDate !== null && typeof examDate !== "string") fail(`${label}: 시험일이 글자도 빈 값도 아닙니다`);
  const criteriaVersion = raw.criteriaVersion;
  if (criteriaVersion !== null && typeof criteriaVersion !== "string") fail(`${label}: 기준표 버전이 글자도 빈 값도 아닙니다`);
  return {
    key: str(raw.key, `${label}: 키`), label: str(raw.label, `${label}: 이름`), field: str(raw.field, `${label}: 분야`),
    round, online: raw.online, missing, mappingNeeded: raw.mappingNeeded,
    applicants: count(raw.applicants, `${label}: 신청 인원`), participants: count(raw.participants, `${label}: 응시 인원`),
    headcount: count(raw.headcount, `${label}: 대상 인원`),
    excluded: {
      notApplied: count(excluded.notApplied, `${label}: 신청 X`), blank: count(excluded.blank, `${label}: 신청 빈 칸`),
      unreadable: count(excluded.unreadable, `${label}: 읽을 수 없음`), took: count(excluded.took, `${label}: 신청 X인데 응시`),
    },
    examDate, examDates: Object.fromEntries(Object.entries(dates).map(([date, people]) => [date, count(people, `${label}: 시험일 ${date} 인원`)])),
    criteriaVersion, issues: strings(raw.issues, `${label}: 막는 문제`), notes: strings(raw.notes, `${label}: 참고`), ready: raw.ready,
  };
}

/** intake_plan.py가 만든 JSON(글자 또는 이미 읽은 값) → 확인표. 모양이 다르면 한국어 오류로 멈춘다 */
export function parseIntakePlan(input: unknown): IntakePlan {
  let value: unknown = input;
  if (typeof input === "string") {
    try { value = JSON.parse(input); } catch { fail("JSON으로 읽을 수 없습니다"); }
  }
  const raw = record(value, "확인표");
  if (raw.schema !== INTAKE_SCHEMA) fail(`지원하지 않는 확인표 버전입니다 (${String(raw.schema)})`);
  const year = raw.year;
  if (typeof year !== "number" || !Number.isInteger(year) || year < 2000 || year > 9999) fail("시행 연도가 올바르지 않습니다");
  if (!Array.isArray(raw.sittings)) fail("분야 목록이 없습니다");
  const labels = record(raw.roleLabels, "파일 종류 이름");
  const rows = raw.sittings.map(parseRow);
  const keys = new Set<string>();
  for (const row of rows) {
    if (keys.has(row.key)) fail(`같은 키가 두 번 나옵니다: ${row.key}`);
    keys.add(row.key);
  }
  return {
    year, criteriaVersion: str(raw.criteriaVersion, "기준표 버전"),
    roleLabels: Object.fromEntries(Object.entries(labels).map(([role, name]) => [role, str(name, `파일 종류 이름 ${role}`)])),
    rows,
  };
}

/** 앱이 같은 규칙으로 만든 키. 분야 이름을 알 수 없으면 null */
export function expectedKey(year: number, row: Pick<IntakeRow, "round" | "field" | "online">): string | null {
  try {
    return batchKey(year, row.round, row.field, row.online);
  } catch {
    return null;
  }
}

export function excludedTotal(row: IntakeRow): number {
  return row.excluded.notApplied + row.excluded.blank + row.excluded.unreadable;
}

function dedupe(items: readonly string[]): string[] {
  return [...new Set(items)];
}

/** 이 분야를 체크할 수 없는 이유. 비어 있으면 체크할 수 있다. 파일 누락은 항상 막는다 */
export function blockReasons(plan: IntakePlan, row: IntakeRow, existingKeys: ReadonlySet<string> = new Set()): string[] {
  const reasons: string[] = [];
  if (row.missing.length) {
    reasons.push(`파일이 없습니다: ${row.missing.map(role => plan.roleLabels[role] ?? role).join(" · ")}`);
  }
  reasons.push(...row.issues);
  const expected = expectedKey(plan.year, row);
  if (expected === null) reasons.push(`회차 키를 만들 수 없는 분야입니다: ${row.field}`);
  else if (expected !== row.key) reasons.push("확인표의 키가 앱이 만드는 키와 다릅니다");
  if (existingKeys.has(row.key)) reasons.push("같은 키의 회차가 이미 있습니다");
  if (!reasons.length && !row.ready) reasons.push("처리 준비가 끝나지 않은 분야입니다");
  return dedupe(reasons);
}

export function isSelectable(plan: IntakePlan, row: IntakeRow, existingKeys: ReadonlySet<string> = new Set()): boolean {
  return blockReasons(plan, row, existingKeys).length === 0;
}

/** 검색(이름 · 분야 · 키, 대소문자 무시, 공백으로 나눈 낱말이 모두 들어 있으면 일치) + 「처리 가능만 보기」 */
export function visibleRows(plan: IntakePlan, filter: IntakeFilter, existingKeys: ReadonlySet<string> = new Set()): IntakeRow[] {
  const words = filter.query.toLowerCase().split(/\s+/).filter(Boolean);
  return plan.rows.filter(row => {
    if (filter.readyOnly && !isSelectable(plan, row, existingKeys)) return false;
    const haystack = [row.label, row.field, row.key].join(" ").toLowerCase();
    return words.every(word => haystack.includes(word));
  });
}

export function toggleRow(plan: IntakePlan, selection: IntakeSelection, key: string, existingKeys: ReadonlySet<string> = new Set()): IntakeSelection {
  if (selection.checked.includes(key)) return { ...selection, checked: selection.checked.filter(item => item !== key) };
  const row = plan.rows.find(item => item.key === key);
  if (!row || !isSelectable(plan, row, existingKeys)) return selection;
  return { ...selection, checked: [...selection.checked, key] };
}

/** 보이는 분야 가운데 체크할 수 있는 것만 모두 체크한다. 막힌 분야는 건드리지 않는다 */
export function checkAllVisible(plan: IntakePlan, selection: IntakeSelection, visible: readonly IntakeRow[], existingKeys: ReadonlySet<string> = new Set()): IntakeSelection {
  const add = visible.filter(row => isSelectable(plan, row, existingKeys)).map(row => row.key);
  return { ...selection, checked: dedupe([...selection.checked, ...add]) };
}

export function uncheckAll(selection: IntakeSelection): IntakeSelection {
  return { ...selection, checked: [] };
}

export function setExamDate(selection: IntakeSelection, key: string, date: string): IntakeSelection {
  return { ...selection, examDates: { ...selection.examDates, [key]: date } };
}

/** 담당자가 고친 시험일이 있으면 그것, 없으면 파일에서 읽은 날짜 */
export function effectiveExamDate(row: IntakeRow, selection: IntakeSelection): string {
  return selection.examDates[row.key] ?? row.examDate ?? "";
}

/** 시험일이 쓸 수 있는지. 문제 없으면 빈 글자. 연도는 확인표의 시행 연도와 같아야 한다 */
export function examDateProblem(year: number, date: string): string {
  if (!date) return "시험일을 정해 주세요.";
  const found = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!found) return "시험일은 YYYY-MM-DD 모양이어야 합니다.";
  const parsed = new Date(`${date}T00:00:00Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) return "존재하지 않는 날짜입니다.";
  return Number(found[1]) === year ? "" : `시험일의 연도(${found[1]})가 시행 연도(${year})와 다릅니다.`;
}

export interface IntakeSummary {
  checked: number;
  headcount: number;
  excluded: number;
  excludedTook: number;
}

export function summarize(plan: IntakePlan, selection: IntakeSelection): IntakeSummary {
  const rows = plan.rows.filter(row => selection.checked.includes(row.key));
  return {
    checked: rows.length,
    headcount: rows.reduce((sum, row) => sum + row.headcount, 0),
    excluded: rows.reduce((sum, row) => sum + excludedTotal(row), 0),
    excludedTook: rows.reduce((sum, row) => sum + row.excluded.took, 0),
  };
}

/** 확인표의 기준표 버전이 앱의 버전과 같은지. 다르면 처리 결과를 앱이 받지 않으므로 확정을 막는다. 문제 없으면 빈 목록 */
export function criteriaProblems(plan: IntakePlan, appCriteria: string): string[] {
  const problems: string[] = [];
  if (plan.criteriaVersion !== appCriteria) problems.push(`기준표 버전(${plan.criteriaVersion})이 앱의 버전(${appCriteria})과 다릅니다.`);
  for (const row of plan.rows) {
    if (row.criteriaVersion !== null && row.criteriaVersion !== appCriteria) problems.push(`${row.label}: 기준표 버전(${row.criteriaVersion})이 앱의 버전과 다릅니다.`);
  }
  return problems;
}

/** 확정을 누르기 전에 막아야 할 문제. 비어 있어야 확정할 수 있다 */
export function confirmProblems(plan: IntakePlan, selection: IntakeSelection, existingKeys: ReadonlySet<string> = new Set()): string[] {
  if (!selection.checked.length) return ["처리할 분야를 하나 이상 체크하세요."];
  const problems: string[] = [];
  for (const key of dedupe(selection.checked)) {
    const row = plan.rows.find(item => item.key === key);
    if (!row) {
      problems.push(`${key}: 확인표에 없는 분야입니다.`);
      continue;
    }
    for (const reason of blockReasons(plan, row, existingKeys)) problems.push(`${row.label}: ${reason}`);
    const dateProblem = examDateProblem(plan.year, effectiveExamDate(row, selection));
    if (dateProblem) problems.push(`${row.label}: ${dateProblem}`);
  }
  return problems;
}

/**
 * 확정. 문제가 하나라도 있으면 아무 키도 만들지 않고 돌려보낸다(create를 부르지 않는다).
 * 문제가 없으면 체크한 분야만, 확인표 순서대로 하나씩 만든다. 한 분야가 실패해도 나머지는 계속하고 결과에 따로 적는다.
 */
export async function confirmIntake(
  plan: IntakePlan, selection: IntakeSelection, existingKeys: ReadonlySet<string>, create: (request: BatchRequest) => Promise<unknown>,
): Promise<ConfirmOutcome> {
  const problems = confirmProblems(plan, selection, existingKeys);
  if (problems.length) return { status: "refused", problems };
  const chosen = new Set(selection.checked);
  const created: string[] = [];
  const failed: { key: string; message: string }[] = [];
  for (const row of plan.rows.filter(item => chosen.has(item.key))) {
    try {
      await create({ key: row.key, year: plan.year, round: row.round, examDate: effectiveExamDate(row, selection), field: { std: row.field, online: row.online } });
      created.push(row.key);
    } catch (error) {
      failed.push({ key: row.key, message: error instanceof Error ? error.message : String(error) });
    }
  }
  return { status: "done", created, failed };
}

/** 미리 만들어 둔 확인표 파일을 입구로 쓴다 (오프라인 시험 · 화면 확인용) */
export function fixedPlanSource(raw: unknown, label = "확인표 파일"): IntakeSource {
  return { id: "offline-file", label, readPlan: async () => parseIntakePlan(raw) };
}
