// convert_real_inputs.py 578–863줄: 신청 차수·바이브 값·인사기본사항·차수 명단·날짜/숫자 읽기·핵심스킬 정의 적용.
import { ConversionError, CoreSkillDefinitionError, cross, single } from "./errors.ts";
import {
  APPLIED,
  APPLIED_MARKS,
  EMPTY_FIELD,
  HISTORY_VALID_YEARS,
  EXCEL_ERROR,
  BONUS_COLUMNS,
  BONUS_ZERO_MARKS,
  HR_COLUMNS,
  HR_OPTIONAL,
  HR_PERSON_COLUMNS,
  HR_REQUIRED,
  NOT_APPLIED,
  NOT_APPLIED_MARKS,
  NOT_APPLIED_SHEET,
  PROFILE,
  UNCONFIRMED,
  APP_CRITERIA_VERSION,
  DEFAULT_HISTORY_DATE,
} from "./crConstants.ts";
import { casefold, cmpKeys, cmpPy, dateFromOrdinal, daysInMonth, isLeap, PyDate, PyDateTime, PyFloat, pyFloat, pyStrip } from "./pyvalue.ts";
import type { Cell } from "./pyvalue.ts";
import { state } from "./types.ts";
import type { SourceFile } from "./types.ts";
import { columnLabel, emailOf, emailShaped, findHeader, plain, rowsOf, shown, text } from "./crSources.ts";
import * as std from "./standardNames.ts";
import * as nameAliases from "./nameAliases.ts";
import type { Aliases } from "./nameAliases.ts";
import * as core from "./coreSkillDefinitions.ts";
import { alignSkillNames } from "./mappingNames.ts";
import * as processing from "./processInputs.ts";

// argparse.ArgumentTypeError (history_date_arg · criteria_version_arg가 던진다)
export class ArgumentTypeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArgumentTypeError";
  }
}

// 인사 파일의 열 키(HR_COLUMNS의 키). 사람 한 명의 한 행은 이 키들의 셀 값 + profile + 신청분야원문
export type HrKey =
  | "이메일" | "성명" | "부서" | "직급" | "신청분야" | "신청차수" | "25년응시" | "25년기술분야" | "25년세부분야" | "25년점수"
  | "25년등급" | "리더여부" | "사번" | "바이브응시" | "바이브점수" | "자격증 가점 여부" | "가점 반영 자격증";
// extra: HR_OPTIONAL 열 가운데 파일에 있는 것의 값(경력경로 · 26년평가대상자 · 26년기술인증제평가대상자 등)
export type Person = Record<HrKey, Cell> & { profile: Record<string, string>; 신청분야원문: string; extra?: Record<string, string> };

export interface FieldNameSummary {
  converted: Array<{ value: string; standard: string; people: number }>;
  unknown: Array<{ value: string; people: number }>;
  pending: Array<{ value: string; people: number }>;
}

export interface ApplicationCounts {
  applied: number;
  notApplied: number;
  unconfirmed: number;
  notAppliedFieldUndetermined: number;
}

export interface HrResult {
  groups: Map<string, Person[]>;
  rows: number;
  warnings: string[];
  hasEmployeeNo: boolean;
  hasVibe: boolean;
  aliases: Aliases;
  fieldNames: FieldNameSummary & { aliasFile: string };
  status: Map<string, string>;
  statusBlank: Set<string>;
  application: ApplicationCounts;
  /** HR_OPTIONAL 열 가운데 파일에서 찾은 키 */
  optional?: Set<string>;
  /** 이메일마다 자격증 가점(「자격증 가점 여부」 O)과 결과지에 보일 「가점 반영 자격증」 이름(적힌 순서) */
  bonus: Map<string, BonusInfo>;
}

export interface BonusInfo {
  bonus: boolean;
  names: string[];
}

/** 인사 파일의 자격증 가점 두 열이 서로 맞지 않는 종류의 표시(업로드 화면 · 변환 경고가 같은 글을 쓴다) */
export const BONUS_WARNING = {
  E: "⚠ 자격증명 누락",
  F: "⚠ O 표시 없음 (자격증명만 있음)",
  G: "⚠ 가점 여부 값 확인 (O·빈칸 외 값)",
} as const;

/** 「가점 반영 자격증」 칸: ;로 나눠 앞뒤 공백을 빼고, 빈 항목은 버리고, 적힌 순서대로(같은 이름은 처음 것만) */
export function bonusNames(value: Cell): string[] {
  const names: string[] = [];
  for (const part of text(value).split(";")) {
    const name = text(part);
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

/** 「자격증 가점 여부」 칸의 표시(앞뒤 공백 · 대소문자 무시). Excel 오류값은 빈칸 */
function bonusMark(value: Cell): string {
  const raw = text(value);
  return EXCEL_ERROR.test(raw) ? "" : raw;
}

/** 사람(같은 이메일의 행들)의 가점 정보와 두 열이 맞지 않는 종류: E(O인데 이름 없음) · F(이름만 있음) · G(O · 빈칸 · X 외의 값) */
export function bonusOf(people: Person[]): BonusInfo & { mismatch: "" | "E" | "F" | "G"; odd: string } {
  const marks = people.map((person) => bonusMark(person["자격증 가점 여부"]));
  const names: string[] = [];
  for (const person of people) for (const name of bonusNames(person["가점 반영 자격증"])) if (!names.includes(name)) names.push(name);
  const bonus = marks.some((mark) => mark.toUpperCase() === "O");
  const odd = marks.find((mark) => mark !== "" && mark.toUpperCase() !== "O" && !BONUS_ZERO_MARKS.includes(mark.toUpperCase())) ?? "";
  const mismatch = odd ? "G" : !bonus && names.length ? "F" : bonus && !names.length ? "E" : "";
  return { bonus, names, mismatch, odd };
}

export interface Roster {
  notApplied: Set<string>;
  barred: Set<string>;
  scoped: Map<string, Person[]>;
  trackPeople: Map<string, Person>;
  otherRound: Set<string>;
  /** 이 차수 Monito 응시 완료자 가운데 인사 파일의 신청차수가 이 차수가 아닌 사람 (그래도 이 차수로 처리한다 · J91) */
  byResultRound: Set<string>;
}

// repr(str) — {x!r} 문구용
function pyRepr(value: string): string {
  const quote = value.includes("'") && !value.includes('"') ? '"' : "'";
  let out = quote;
  for (const ch of value) {
    const code = ch.codePointAt(0) as number;
    if (ch === quote || ch === "\\") out += "\\" + ch;
    else if (ch === "\t") out += "\\t";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (code < 0x20 || code === 0x7f) out += "\\x" + code.toString(16).padStart(2, "0");
    else if (code < 0x7f || (ch !== " " && !/[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Zs}]/u.test(ch))) out += ch;
    else if (code <= 0xff) out += "\\x" + code.toString(16).padStart(2, "0");
    else if (code <= 0xffff) out += "\\u" + code.toString(16).padStart(4, "0");
    else out += "\\U" + code.toString(16).padStart(8, "0");
  }
  return out + quote;
}

// float(value): 문자열은 Python처럼 유니코드 십진 숫자(예: 아랍 인도 숫자)도 받는다. 못 바꾸면 null
function floatOf(value: unknown): number | null {
  if (typeof value !== "string") return pyFloat(value);
  return pyFloat(value.replace(/\p{Nd}/gu, (ch) => String(decimalValue(ch.codePointAt(0) as number))));
}

function decimalValue(code: number): number {
  let start = code;
  while (start > 0 && /\p{Nd}/u.test(String.fromCodePoint(start - 1))) start -= 1;
  return (code - start) % 10;
}

function bump(counter: Map<string, number>, key: string): void {
  counter.set(key, (counter.get(key) ?? 0) + 1);
}

function sortedCounts(counter: Map<string, number>): Array<[string, number]> {
  return [...counter.entries()].sort((a, b) => cmpPy(a[0], b[0]));
}

// convert_real_inputs.py:578
export function applicationRound(value: unknown): number {
  const raw = text(value);
  if (!raw) return state.round;
  const parsed = floatOf(raw);
  if (parsed === null || !Number.isFinite(parsed)) throw new ConversionError(`신청차수를 숫자로 읽을 수 없습니다: ${pyRepr(raw)}`, single("value", { role: "hr" }));
  const whole = Math.trunc(parsed);
  return whole === 0 ? 0 : whole;
}

// convert_real_inputs.py:585  숫자 뒤에 붙는 주격 조사(1→이, 2→가)
export function subjectParticle(number: number): string {
  return number === 2 || number === 4 || number === 5 || number === 9 ? "가" : "이";
}

// convert_real_inputs.py:590
export function hasVibeValue(person: Person): boolean {
  return text(person["바이브응시"]).toUpperCase() === "O" || text(person["바이브점수"]) !== "";
}

// convert_real_inputs.py:594  → [진행상태, 점수] 또는 null. 점수는 정수면 number, 소수면 PyFloat
export function vibeEntry(person: Pick<Person, "바이브응시" | "바이브점수">, email: string): [string, number | PyFloat | null] | null {
  const limit = processing.VIBE_MAX;
  const answer = text(person["바이브응시"]).toUpperCase();
  const raw = text(person["바이브점수"]);
  if (answer !== "" && answer !== "O" && answer !== "X") {
    throw new ConversionError(`${shown(email)}: 바이브코딩진단 응시 여부는 O 또는 X여야 합니다.`, single("value", { role: "hr" }));
  }
  let score: number | null = null;
  if (raw) {
    const parsed = floatOf(raw);
    if (parsed === null) throw new ConversionError(`${shown(email)}: 바이브코딩 점수를 숫자로 읽을 수 없습니다.`, single("value", { role: "hr" }));
    if (!(parsed >= 0 && parsed <= limit)) {
      throw new ConversionError(`${shown(email)}: 바이브코딩 점수는 0~${limit}점(20점 만점 값)이어야 합니다.`, single("value", { role: "hr" }));
    }
    score = parsed;
  }
  const shownScore = (): number | PyFloat | null => {
    if (score === null) return null;
    return Number.isInteger(score) ? (score === 0 ? 0 : score) : new PyFloat(score);
  };
  if (answer === "O") {
    if (score === null) throw new ConversionError(`${shown(email)}: 바이브 응시(O)인데 점수가 비어 있습니다.`, single("value", { role: "hr" }));
    return ["응시완료", shownScore()];
  }
  if (answer === "X") {
    if (score !== null && score !== 0) throw new ConversionError(`${shown(email)}: 바이브 미응시(X)인데 점수가 있습니다.`, single("value", { role: "hr" }));
    return ["미진행", null];
  }
  if (score !== null) throw new ConversionError(`${shown(email)}: 바이브 응시 여부가 비어 있는데 점수가 있습니다.`, single("value", { role: "hr" }));
  return null;
}

// convert_real_inputs.py:622  별칭표를 읽는다. 디스크 대신 호출자가 넘긴 SourceFile(없으면 내장 기본 별칭표)을 쓴다
export function loadAliases(path: SourceFile | null = null): Aliases {
  try {
    return nameAliases.load(path);
  } catch (error) {
    if (error instanceof nameAliases.AliasFileError) throw new ConversionError(error.message, single("value", { role: "alias" }));
    throw error;
  }
}

// convert_real_inputs.py:630  → [상태, 값이 모두 빈 칸인가]
export function applicationState(rows: ReadonlyArray<{ profile: Record<string, string> }>): [string, boolean] {
  const marks = new Set<string>();
  for (const row of rows) marks.add(text(row.profile["26년신청여부"]).toUpperCase());
  marks.delete("");
  if (marks.size === 0) return [UNCONFIRMED, true];
  if ([...marks].every((mark) => APPLIED_MARKS.has(mark))) return [APPLIED, false];
  if ([...marks].every((mark) => NOT_APPLIED_MARKS.has(mark))) return [NOT_APPLIED, false];
  return [UNCONFIRMED, false];
}

// 신청차수를 읽지 못하거나 정수가 아니면(loadHr가 경고로 알린다) 어느 차수에도 맞지 않는 값(-1)으로 본다
export function safeApplicationRound(value: unknown): number {
  try {
    const raw = text(value);
    if (raw && !Number.isInteger(floatOf(raw))) return -1;
    return applicationRound(value);
  } catch (error) {
    if (error instanceof ConversionError) return -1;
    throw error;
  }
}

// 신청차수로 받는 값: 1~5의 정수(모든 분야 같음). 빈 칸은 기본 차수로 본다
export const APPLICATION_ROUNDS: readonly number[] = [1, 2, 3, 4, 5];

// 신청 분야 · 신청차수 칸의 「값 없음」 표시: Excel 오류값(#N/A 등), 0, 1900-01-00(Excel의 0 날짜)
export function isPlaceholder(value: Cell): boolean {
  if (value === null) return false;
  if (value instanceof PyDate || value instanceof PyDateTime) return value.year < 1901;
  if (typeof value === "number") return value === 0;
  if (value instanceof PyFloat) return value.value === 0;
  const raw = text(value);
  return EXCEL_ERROR.test(raw) || raw === "0" || /^1900-01-00/.test(raw) || /^1899-12-3[01]/.test(raw);
}

// convert_real_inputs.py:646  차수 하나의 대상 명단. 집합은 scoped의 삽입 순서로 만든다.
// 이 차수 Monito 응시를 마친 사람은 신청차수와 관계없이 결과 파일의 차수로 넣고, 응시하지 않은 사람만 신청차수로 가른다 (고객 담당자 11/11 · J91)
export function trackRoster(
  hr: { groups: Map<string, Person[]>; status: Map<string, string> },
  field: string,
  roundNumber: number,
  doneEmails: { has(email: string): boolean },
  strictApplication = false,
): Roster {
  const { groups, status } = hr;
  const notApplied = new Set<string>();
  for (const [email, value] of status) if (value === NOT_APPLIED) notApplied.add(email);
  const barred = new Set<string>();
  if (strictApplication) for (const [email, value] of status) if (value !== APPLIED) barred.add(email);
  const scoped = new Map<string, Person[]>();
  for (const [email, rows] of groups) {
    if (text(rows[0]["신청분야"]) === field && !barred.has(email) && (!notApplied.has(email) || doneEmails.has(email))) scoped.set(email, rows);
  }
  const trackPeople = new Map<string, Person>();
  const byResultRound = new Set<string>();
  for (const [email, rows] of scoped) {
    const applied = safeApplicationRound(rows[0]["신청차수"]) === roundNumber;
    if (applied || doneEmails.has(email)) trackPeople.set(email, rows[0]);
    if (!applied && doneEmails.has(email)) byResultRound.add(email);
  }
  const otherRound = new Set<string>();
  for (const email of scoped.keys()) if (!trackPeople.has(email)) otherRound.add(email);
  return { notApplied, barred, scoped, trackPeople, otherRound, byResultRound };
}

// convert_real_inputs.py:663
export function summarizeFieldNames(groups: Map<string, Person[]>, status: Map<string, string>): FieldNameSummary {
  const converted = new Map<string, { raw: string; field: string; count: number }>();
  const unknown = new Map<string, number>();
  const pending = new Map<string, number>();
  for (const [email, people] of groups) {
    const raw = people[0]["신청분야원문"];
    const field = text(people[0]["신청분야"]);
    if (!std.NOTICE_OF.has(field)) {
      if (raw || status.get(email) !== NOT_APPLIED) bump(unknown, raw || EMPTY_FIELD);
      continue;
    }
    if (raw !== field) {
      const key = JSON.stringify([raw, field]);
      const found = converted.get(key);
      if (found) found.count += 1;
      else converted.set(key, { raw, field, count: 1 });
    }
    if (std.PENDING_FIELDS.has(field)) bump(pending, field);
  }
  return {
    converted: [...converted.values()]
      .sort((a, b) => cmpKeys([a.raw, a.field], [b.raw, b.field]))
      .map((item) => ({ value: item.raw, standard: item.field, people: item.count })),
    unknown: sortedCounts(unknown).map(([value, count]) => ({ value, people: count })),
    pending: sortedCounts(pending).map(([value, count]) => ({ value, people: count })),
  };
}

// convert_real_inputs.py:685  인사 파일에 없는 사람이면(rows가 비면) 빈 문자열
export function fieldMismatchHint(rows: Person[] | null | undefined, field: string, aliases: { source: string }): string {
  if (!rows || rows.length === 0) return "";
  const raw = rows[0]["신청분야원문"];
  const mapped = text(rows[0]["신청분야"]);
  if (std.NOTICE_OF.has(mapped)) {
    const shownAs = raw === mapped ? mapped : `${raw}(${mapped})`;
    return ` 인사 파일의 「26년 신청 분야」는 「${shownAs}」로 이 차수의 분야(${field})와 다릅니다.`;
  }
  return (
    ` 인사 파일의 「26년 신청 분야」 값 「${raw || EMPTY_FIELD}」이(가) 표준 분야 이름도 별칭표(${aliases.source})에 적힌 표기도 아니어서 ` +
    `${field}로 보지 못했습니다. 인사 파일을 고치거나 별칭표에 더합니다(docs/변환기_사용법.md의 「별칭표」 절).`
  );
}

// convert_real_inputs.py:697  인사기본사항(보유 자격증마다 한 행)을 이메일로 묶는다
export function loadHr(path: SourceFile, aliases: Aliases | null = null): HrResult {
  const useAliases = aliases ?? loadAliases();
  const [header, lines] = rowsOf(path);
  const headers = header.filter((name) => name);
  const columns: Record<string, string | null> = {};
  for (const [key, names] of Object.entries(HR_COLUMNS)) columns[key] = findHeader(headers, names);
  const missing = HR_REQUIRED.filter((key) => !columns[key]);
  if (missing.length) {
    const bonusHint = missing.some((key) => BONUS_COLUMNS.includes(key))
      ? " 자격증 가점은 「자격증 가점 여부」(O면 +5점)와 「가점 반영 자격증」(결과지에 보일 자격증 이름, 여러 개면 ;로 구분) 두 열로만 정하므로 두 열이 모두 있어야 합니다(열 위치는 상관없고 열 이름이 같아야 합니다)."
      : "";
    throw new ConversionError(
      "인사 파일에서 필수 열을 찾지 못했습니다: " + missing.map((key) => columnLabel(key, HR_COLUMNS[key])).join(", ") + ". 첫 행의 열 이름이 안내와 같은지 확인해 주세요." + bonusHint,
      single("shape", { role: "hr", name: path.name }),
    );
  }
  const profile: Record<string, string | null> = {};
  for (const [key, names] of Object.entries(PROFILE)) profile[key] = findHeader(headers, names);
  const optional: Record<string, string | null> = {};
  for (const [key, names] of Object.entries(HR_OPTIONAL)) optional[key] = findHeader(headers, names);
  const found = new Set(Object.keys(optional).filter((key) => optional[key]));
  // 리더: 11/9 요청서 양식(「주 직무 신청여부」 열이 있음)이면 경력경로(Manager) 열로만 정한다(1-1: 리더 = 경력경로 Manager).
  // 그 전 양식은 예전대로 리더 해당여부 열이 없을 때만 경력경로로 정한다
  const leaderFromPath = found.has("경력경로") && (!columns["리더여부"] || found.has("주직무신청여부"));
  const derived = new Set<string>(leaderFromPath ? ["리더여부"] : []);
  const warnings: string[] = [];
  let lacking = Object.entries(columns).filter(([key, name]) => !name && key !== "사번" && !derived.has(key)).map(([key]) => columnLabel(key, HR_COLUMNS[key]));
  if (lacking.length) warnings.push(`인사 파일에서 열을 찾지 못해 빈 값으로 두었다: ${lacking.join(", ")}`);
  lacking = Object.entries(profile).filter(([, name]) => !name).map(([key]) => columnLabel(key, PROFILE[key]));
  if (lacking.length) warnings.push(`인사 파일에서 결과 테이블용 열을 찾지 못해 빈 값으로 두었다: ${lacking.join(", ")}`);

  const groups = new Map<string, Person[]>();
  const placeheld = new Set<string>();
  let withoutEmail = 0;
  let summaryRows = 0;
  for (const values of lines) {
    const row = new Map<string, Cell>();
    const width = Math.min(header.length, values.length);
    for (let index = 0; index < width; index++) row.set(header[index], values[index]);
    const cell = (name: string | null): Cell => (name ? row.get(name) ?? null : null);
    const email = emailOf(cell(columns["이메일"]));
    // 표 아래의 비율 · 합계 행(예: 89.4%)은 성명이 없고 이메일 자리가 이메일 꼴이 아니다
    if (!text(cell(columns["성명"])) && !emailShaped(email)) {
      if (values.some((value) => text(value))) summaryRows += 1;
      continue;
    }
    if (!email) {
      withoutEmail += 1;
      continue;
    }
    const person: Record<string, unknown> = {};
    let placeholder = false;
    for (const [key, name] of Object.entries(columns)) {
      let value = cell(name);
      if ((key === "신청분야" || key === "신청차수") && isPlaceholder(value)) {
        placeholder = true;
        value = null;
      } else if (typeof value === "string" && EXCEL_ERROR.test(text(value))) {
        value = null;
      }
      person[key] = value;
    }
    if (placeholder) placeheld.add(email);
    const profileOf: Record<string, string> = {};
    for (const [key, name] of Object.entries(profile)) profileOf[key] = name ? text(row.get(name)) : "";
    person["profile"] = profileOf;
    const extra: Record<string, string> = {};
    for (const key of found) {
      const value = text(cell(optional[key]));
      extra[key] = EXCEL_ERROR.test(value) ? "" : value;
    }
    if (found.size) person["extra"] = extra;
    if (leaderFromPath) person["리더여부"] = casefold(extra["경력경로"]) === "manager" ? "Y" : "N";
    person["신청분야원문"] = text(person["신청분야"]);
    person["신청분야"] = useAliases.fieldName(person["신청분야원문"] as string) || person["신청분야"];
    const same = groups.get(email);
    if (same) same.push(person as Person);
    else groups.set(email, [person as Person]);
  }
  const target = new Set(std.TARGET_FIELDS);
  const states = new Map<string, [string, boolean]>();
  for (const [email, people] of groups) states.set(email, applicationState(people));
  const status = new Map<string, string>();
  const blankStatus = new Set<string>();
  for (const [email, [state_, blank]] of states) {
    // 신청여부가 비었고 신청 분야 · 차수가 #N/A · 0 · 1900-01-00이면 미신청으로 본다
    const value = state_ === UNCONFIRMED && blank && placeheld.has(email) ? NOT_APPLIED : state_;
    status.set(email, value);
    if (blank && value !== NOT_APPLIED) blankStatus.add(email);
  }
  for (const [email, people] of groups) {
    for (const key of HR_PERSON_COLUMNS) {
      if (new Set(people.map((person) => plain(person[key as HrKey]))).size > 1) {
        throw new ConversionError(`${shown(email)}: 같은 사람의 행끼리 「${key}」 값이 다릅니다.`, single("value", { role: "hr", name: path.name }));
      }
    }
    // 신청 X인 사람은 이메일이 이메일 꼴이 아니어도 변환을 멈추지 않는다(신청자가 아니어서 메일을 받지 않는다). 그 사람은 build_track이 건너뛰고 알린다
    if (target.has(text(people[0]["신청분야"])) && status.get(email) !== NOT_APPLIED && !emailShaped(email)) {
      throw new ConversionError(`${shown(email)}: 이메일 형식이 아닙니다.`, single("value", { role: "hr", name: path.name }));
    }
  }

  const fieldNames = { aliasFile: useAliases.source, ...summarizeFieldNames(groups, status) };
  // 신청차수는 1~5만 받는다. 그 밖의 값은 응시하지 않은 그 사람을 어느 차수에도 넣지 않고 알린다(변환은 멈추지 않는다. 응시를 마친 사람은 결과 파일의 차수로 넣는다 · J91)
  const badRounds = new Map<string, number>();
  for (const [email, people] of groups) {
    if (status.get(email) === NOT_APPLIED || !target.has(text(people[0]["신청분야"]))) continue;
    const raw = people[0]["신청차수"];
    if (!text(raw)) continue;
    if (!APPLICATION_ROUNDS.includes(safeApplicationRound(raw))) bump(badRounds, text(raw));
  }
  if (badRounds.size) {
    const detail = sortedCounts(badRounds).map(([value, count]) => `${value} ${count}명`).join(", ");
    const total = [...badRounds.values()].reduce((sum, count) => sum + count, 0);
    warnings.push(`신청차수 오류 ${total}명(${detail}): 신청차수는 1~5여야 합니다. 이 사람들은 Monito 응시를 마친 차수가 아니면 어느 차수에도 넣지 않았다. 인사 파일의 신청차수를 확인한다`);
  }
  if (summaryRows) warnings.push(`성명과 이메일이 없는 인사 행 ${summaryRows}건(표 아래 합계 · 비율 행 등)은 사람 행이 아니어서 읽지 않았다`);
  if (fieldNames.converted.length) {
    const detail = fieldNames.converted.map((item) => `${item.value} → ${item.standard} ${item.people}명`).join(", ");
    const total = fieldNames.converted.reduce((sum, item) => sum + item.people, 0);
    warnings.push(
      `인사 파일 ${groups.size}명 중 ${total}명(${detail})의 「26년 신청 분야」를 ` +
        `별칭표(${useAliases.source})의 규칙으로 표준 분야 이름에 맞춰 변환했다. 별칭표의 규칙은 Contoso 회신(2026-11-03 「1_인사기본사항」 분야 표기 변환표)을 따른다`,
    );
  }
  // 신청여부 X인 사람은 분야와 상관없이 NotApplied 시트로 가므로 아래 「건너뛰었다」 목록에 세지 않는다
  const withField = new Map<string, number>();
  for (const [email, people] of groups) {
    const field = text(people[0]["신청분야"]);
    if (status.get(email) === NOT_APPLIED && field) bump(withField, field);
  }
  if (withField.size) {
    const detail = sortedCounts(withField).map(([name, count]) => `${name} ${count}명`).join(", ");
    const total = [...withField.values()].reduce((sum, count) => sum + count, 0);
    warnings.push(
      `인사 파일 ${groups.size}명 중 신청여부가 X인데 「26년 신청 분야」가 적힌 ${total}명(${detail})은 신청여부를 따라 ` +
        `신청 정보(Data)에 넣지 않고 ${NOT_APPLIED_SHEET} 시트에만 넣는다 (변환 대상 분야 이름이면 그 분야 묶음에만, 아니면 모든 묶음에 넣는다. ` +
        "Monito 응시를 마친 사람은 실제 결과를 따른다). 신청여부와 신청 분야가 서로 맞는지 인사 파일을 확인한다",
    );
  }
  const outside = new Map<string, Person>();
  for (const [email, people] of groups) {
    if (!target.has(text(people[0]["신청분야"])) && status.get(email) !== NOT_APPLIED) outside.set(email, people[0]);
  }
  if (outside.size) {
    // 결과 파일 이름이 아직 없는 표준 분야(QA·TA·AA 등)와 표준 분야 이름이 아닌 값(오타·옛 이름·빈 칸)은 고칠 곳이 달라 따로 알린다
    const pending: Person[] = [];
    const unknown: Person[] = [];
    for (const person of outside.values()) (std.PENDING_FIELDS.has(text(person["신청분야"])) ? pending : unknown).push(person);
    if (unknown.length) {
      const fields = new Map<string, number>();
      for (const person of unknown) bump(fields, text(person["신청분야"]) || EMPTY_FIELD);
      const detail = sortedCounts(fields).map(([name, count]) => `${name} ${count}명`).join(", ");
      warnings.push(
        `분야 미확인 ${unknown.length}명(인사 파일 ${groups.size}명 중, ${detail}): 「26년 신청 분야」가 표준 분야 이름도 별칭표(${useAliases.source})의 표기도 아니어서 ` +
          "어느 분야 묶음에도 넣지 않았다. 검토 · 승인 전에 인사 파일의 분야 값을 확인한다 " +
          "(표준 이름은 docs/변환기_사용법.md의 표, 별칭 추가 방법은 같은 문서의 「별칭표」 절 참고)",
      );
    }
    if (pending.length) {
      const fields = new Map<string, number>();
      for (const person of pending) bump(fields, text(person["신청분야"]));
      const detail = sortedCounts(fields).map(([name, count]) => `${name} ${count}명`).join(", ");
      warnings.push(`인사 파일 ${groups.size}명 중 ${pending.length}명(${detail})은 Monito 결과 파일 이름이 아직 정해지지 않은 분야라 변환하지 않았다`);
    }
    let withVibe = 0;
    for (const person of outside.values()) if (hasVibeValue(person)) withVibe += 1;
    if (withVibe) warnings.push(`건너뛴 사람 중 ${withVibe}명은 인사 파일에 바이브코딩 값이 있으나 변환 대상 분야가 아니라 vibe 시트에 넣지 않았다`);
  }
  if (withoutEmail) warnings.push(`이메일이 비어 있는 인사 행 ${withoutEmail}건은 사람을 식별할 수 없어 건너뛰었다`);
  const bonus = new Map<string, BonusInfo>();
  const mismatches = { E: 0, F: 0, G: 0 };
  const oddValues = new Map<string, number>();
  for (const [email, people] of groups) {
    const info = bonusOf(people);
    bonus.set(email, { bonus: info.bonus, names: info.names });
    if (info.mismatch) mismatches[info.mismatch] += 1;
    if (info.mismatch === "G") bump(oddValues, info.odd);
  }
  const mismatchTotal = mismatches.E + mismatches.F + mismatches.G;
  if (mismatchTotal) {
    const parts: string[] = [];
    if (mismatches.E) parts.push(`${BONUS_WARNING.E} ${mismatches.E}명(가점 여부 O인데 가점 반영 자격증이 빈칸 → +5점, 결과지에는 「가점 자격증 보유」)`);
    if (mismatches.F) parts.push(`${BONUS_WARNING.F} ${mismatches.F}명(가점 0점, 결과지에는 「해당 없음」)`);
    if (mismatches.G) {
      const values = sortedCounts(oddValues).map(([value, count]) => `${value} ${count}명`).join(", ");
      parts.push(`${BONUS_WARNING.G} ${mismatches.G}명(값: ${values} → 가점 0점)`);
    }
    warnings.push(
      `인사 파일의 자격증 가점 두 열(「자격증 가점 여부」·「가점 반영 자격증」)이 서로 맞지 않는 ${mismatchTotal}명: ${parts.join(", ")}. ` +
        "인사 파일을 확인한다 (X는 빈칸과 같이 0점으로 보고 알리지 않는다 · Contoso 확인 11-19)",
    );
  }
  const counts = new Map<string, number>();
  for (const value of status.values()) bump(counts, value);
  let undetermined = 0;
  for (const [email, value] of status) if (value === NOT_APPLIED && !target.has(text(groups.get(email)![0]["신청분야"]))) undetermined += 1;
  const application: ApplicationCounts = {
    applied: counts.get(APPLIED) ?? 0,
    notApplied: counts.get(NOT_APPLIED) ?? 0,
    unconfirmed: counts.get(UNCONFIRMED) ?? 0,
    notAppliedFieldUndetermined: undetermined,
  };
  return {
    groups,
    rows: lines.length,
    warnings,
    hasEmployeeNo: Boolean(columns["사번"]),
    hasVibe: Boolean(columns["바이브응시"] && columns["바이브점수"]),
    aliases: useAliases,
    fieldNames,
    status,
    statusBlank: blankStatus,
    application,
    optional: found,
    bonus,
  };
}

// convert_real_inputs.py:787
export function testAddress(original: string, index: number, recipients: string[]): string {
  if (recipients.length === 0) throw new Error("integer modulo by zero");
  const base = recipients[((index % recipients.length) + recipients.length) % recipients.length];
  const at = base.indexOf("@");
  const local = at < 0 ? base : base.slice(0, at);
  const domain = at < 0 ? "" : base.slice(at + 1);
  const tag = original.split("@")[0].toLowerCase().replace(/[^a-z0-9-]/g, "");
  return emailOf(`${local}+${tag}@${domain}`);
}

// CPython 3.12 date.fromisoformat(C 구현)을 그대로 옮긴다. 문자열의 UTF-8 바이트 길이가 7·8·10이어야 하고,
// 구분자 없는 날짜(20261105xx)는 뒤 글자를 읽지 않으며, ISO 주 날짜가 9999년을 넘으면 틀린 값이다
function isoDate(value: string): PyDate | null {
  const bytes = new TextEncoder().encode(value);
  const len = bytes.length;
  if (len !== 7 && len !== 8 && len !== 10) return null;
  let at = 0;
  const digits = (count: number): number | null => {
    let n = 0;
    for (let i = 0; i < count; i++) {
      const b = bytes[at + i];
      if (b === undefined || b < 0x30 || b > 0x39) return null;
      n = n * 10 + (b - 0x30);
    }
    at += count;
    return n;
  };
  const year = digits(4);
  if (year === null) return null;
  const separated = bytes[at] === 0x2d;
  if (separated) at += 1;
  if (bytes[at] === 0x57) {
    at += 1;
    const week = digits(2);
    if (week === null) return null;
    let weekday = 1;
    if (at < len) {
      if (separated) {
        const dash = bytes[at];
        at += 1;
        if (dash !== 0x2d) return null;
      }
      const parsed = digits(1);
      if (parsed === null) return null;
      weekday = parsed;
    }
    if (year < 1 || year > 9999) return null;
    if (week <= 0 || week >= 53) {
      let ok = false;
      if (week === 53) {
        const jan1 = (new PyDate(year, 1, 1).toordinal() + 6) % 7;
        ok = jan1 === 3 || (jan1 === 2 && isLeap(year));
      }
      if (!ok) return null;
    }
    if (weekday <= 0 || weekday >= 8) return null;
    const first = new PyDate(year, 1, 1).toordinal();
    const firstWeekday = (first + 6) % 7;
    const monday = first - firstWeekday + (firstWeekday > 3 ? 7 : 0);
    const result = dateFromOrdinal(monday + (week - 1) * 7 + weekday - 1);
    return result.year > 9999 ? null : result;
  }
  const month = digits(2);
  if (month === null) return null;
  if (separated) {
    const dash = bytes[at];
    at += 1;
    if (dash !== 0x2d) return null;
  }
  const day = digits(2);
  if (day === null) return null;
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  return new PyDate(year, month, day);
}

// convert_real_inputs.py:794
export function examDay(value: unknown): PyDate {
  if (value instanceof PyDateTime) return value.date();
  const head = Array.from(text(value)).slice(0, 10).join("");
  const day = isoDate(head);
  if (day === null) {
    throw new ConversionError(`시작시간을 날짜로 읽을 수 없습니다 (${text(value) || "비어 있음"}). YYYY-MM-DD로 시작하는 값이어야 합니다.`);
  }
  return day;
}

// convert_real_inputs.py:803  셀 값을 숫자로(Python float). 호출한 쪽이 셀·JSON에 담을 때 필요하면 PyFloat로 감싼다
export function number(value: unknown, what: string): number {
  const result = floatOf(value);
  if (result === null) throw new ConversionError(`${what} 값을 숫자로 읽을 수 없습니다 (${text(value) || "비어 있음"}).`);
  return result;
}

// convert_real_inputs.py:811  --history-date 값
export function historyDateArg(value: string): PyDate {
  const day = isoDate(value);
  if (day === null) {
    throw new ArgumentTypeError(`날짜는 YYYY-MM-DD 형식으로 적습니다 (예: ${DEFAULT_HISTORY_DATE.isoformat()}). 받은 값: ${pyRepr(value)}`);
  }
  return day;
}

// convert_real_inputs.py:819  --criteria-version 값
export function criteriaVersionArg(value: string): string {
  const cleaned = pyStrip(value.normalize("NFKC"));
  if (!cleaned) {
    throw new ArgumentTypeError(
      `기준 버전이 비었습니다. 앱이 실행 행에 적는 값(기본값 ${APP_CRITERIA_VERSION})을 적습니다. 받은 값: ${pyRepr(value)}`,
    );
  }
  return cleaned;
}

// convert_real_inputs.py:827  2025년 결과의 유효만료일: 응시일 +2년. 2월 29일은 2월 28일로 맞춘다
export function historyExpiry(day: PyDate): PyDate {
  const year = day.year + HISTORY_VALID_YEARS;
  if (year > 9999) throw new Error(`year ${year} is out of range`);
  if (day.month === 2 && day.day === 29 && !isLeap(year)) return new PyDate(year, 2, 28);
  return new PyDate(year, day.month, day.day);
}

type Catalog = Parameters<typeof core.standardEntry>[0];

// convert_real_inputs.py:835  문항의 핵심스킬명을 정의의 표기로 맞춘다(questions를 제자리에서 고친다). 표준 분야명이 아니면 null
// mappingMode(J113, usesMappingSkills)면 정의의 구성요소 표시명도 스킬 이름으로 받는다(mappingSkillsForStandardField)
export function applyCoreDefinitions(track: string, questions: Array<{ skill: string }>, catalog: Catalog, label: string | null = null, mappingMode = false) {
  const shownLabel = label || track;
  let entry: ReturnType<typeof core.standardEntry>;
  try {
    entry = core.standardEntry(catalog, track);
  } catch (error) {
    if (error instanceof CoreSkillDefinitionError) return null;
    throw error;
  }
  const skills: Array<{ name: string }> = mappingMode ? core.mappingSkillsForStandardField(catalog, track) : core.skillsForStandardField(catalog, track);
  let renamed = alignSkillNames(questions, skills.map((skill) => skill.name));
  const compared = (mappingMode ? core.compareMappingSkillNames : core.compareSkillNames)(catalog, track, questions.map((question) => question.skill));
  if (compared.notInDefinition.length) {
    const unknown = compared.notInDefinition.map((name: string) => "「" + name + "」").join(", ");
    const defined = skills.map((skill: { name: string }) => "「" + skill.name + "」").join(", ");
    const kind = mappingMode ? "스킬(핵심스킬명 · 구성요소 표시명)" : "스킬";
    throw new ConversionError(
      `${shownLabel}: 문항별 핵심스킬 매핑의 스킬명이 핵심스킬 정의에 없습니다 - ${unknown}. ` +
        `정의의 ${track} ${kind}: ${defined}. 매핑 파일의 스킬명을 정의와 맞춰 주세요.`,
      cross("skills", { role: "mapping" }, { role: "core" }),
    );
  }
  const names = new Map<string, string>();
  for (const skill of skills) names.set(core.nameKey(skill.name), skill.name);
  for (const question of questions) {
    const fixed = names.get(core.nameKey(question.skill)) as string;
    if (fixed !== question.skill) renamed += 1;
    question.skill = fixed;
  }
  return { field: entry.field, matched: compared.matched, withoutQuestions: compared.withoutQuestions, renamedQuestions: renamed, mappingSkills: mappingMode };
}
