// 정본 validate_diagnostics.py의 구조 검사(validate)·검수 대상(review_targets)·문장 점검 요약(text_check_summary).
// 문장 규칙(글자 수·문장 수·금지 표현 등) 자체는 앱이 이미 쓰는 src/data/reviewPolicy.ts(정본의 쌍둥이)를 그대로 쓴다.
// 문장 규칙 위반은 배치를 멈추지 않고 해당 응시자만 검수 대상으로 올린다. 구조 위반(건수·필드·문항 근거 키)만 DiagnosticError다.

import { textCheckResults as policyTextCheckResults } from "../../data/reviewPolicy.ts";
import type { TextCheckResult } from "../../data/reviewPolicy.ts";
import { compareCodePoints, isObj, sortedStrings, truthy, type Obj } from "./pyutil.ts";

export class DiagnosticError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DiagnosticError";
  }
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new DiagnosticError(message);
}

/** 한 사람의 진단 문장 점검 결과(정본 text_check_results). candidate가 없으면 등급·스킬 결과에 기대는 점검은 느슨하게 본다. */
export function textCheckResultsOf(diagnostic: Obj, candidate?: Obj): TextCheckResult[] {
  const results = policyTextCheckResults(diagnostic as never, isObj(candidate) ? (candidate as never) : undefined);
  return ignoredCodes.size ? results.filter(result => !ignoredCodes.has(result.code)) : results;
}

let ignoredCodes: ReadonlySet<string> = new Set();

/**
 * 과거 기록 재생(기준 대조) 전용: run이 끝날 때까지 주어진 점검 코드를 뺀다. 기록을 만든 뒤에 생긴 규칙으로 옛 AI 문장을 다시 거르지 않게 한다
 * (정본 쪽 diag_contract.check_records의 ignore_codes와 같은 역할). 실제 처리는 이 함수를 쓰지 않는다.
 */
export async function withTextCheckIgnored<T>(codes: Iterable<string>, run: () => Promise<T>): Promise<T> {
  const previous = ignoredCodes;
  ignoredCodes = new Set(codes);
  try {
    return await run();
  } finally {
    ignoredCodes = previous;
  }
}

function candidatesById(normalized: Obj): Map<string, Obj> {
  return new Map((normalized.candidates as Obj[]).map(candidate => [candidate.id as string, candidate]));
}

/** 사람이 봐야 하는 응시자 식별 키: 처리가 붙인 검수 사유가 있거나 진단 문장 점검에 걸린 사람(정본 review_targets). */
export function reviewTargets(normalized: Obj, diagnostics: Obj[]): string[] {
  const candidates = candidatesById(normalized);
  const flagged = new Set(diagnostics
    .filter(draft => textCheckResultsOf(draft, candidates.get(draft.employeeId)).length > 0)
    .map(draft => draft.employeeId as string));
  return sortedStrings((normalized.candidates as Obj[])
    .filter(candidate => truthy(isObj(candidate.review) ? candidate.review.required : undefined) || flagged.has(candidate.id))
    .map(candidate => candidate.id as string));
}

/** 문장 점검에 걸린 응시자의 식별 키·항목·사유 코드. 진단 문장 본문은 담지 않는다(정본 text_check_summary). */
export function textCheckSummary(normalized: Obj, diagnostics: Obj[], listed = 50) {
  const candidates = candidatesById(normalized);
  const targets: { employeeId: string; flags: { field: string; code: string; message: string }[] }[] = [];
  for (const diagnostic of diagnostics) {
    const results = textCheckResultsOf(diagnostic, candidates.get(diagnostic.employeeId));
    if (results.length) {
      targets.push({ employeeId: diagnostic.employeeId, flags: results.map(({ field, code, message }) => ({ field, code, message })) });
    }
  }
  targets.sort((a, b) => compareCodePoints(a.employeeId, b.employeeId));
  return { count: targets.length, omitted: Math.max(0, targets.length - listed), targets: targets.slice(0, listed) };
}

const DIAGNOSTIC_KEYS = ["employeeId", "summary", "strengths", "weaknesses", "skills"];
const SKILL_KEYS = ["comment", "evidenceQuestionKeys", "title"];
const sameKeys = (value: Obj, wanted: string[]) => {
  const keys = Object.keys(value).sort();
  return keys.length === wanted.length && [...wanted].sort().every((key, offset) => key === keys[offset]);
};
const isStringList = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === "string");

/** 구조 검사(정본 validate): 건수 · 허용 필드 · 응시자 · 스킬 · 문항 근거 키. 위반하면 DiagnosticError. */
export function validate(normalized: Obj, diagnostics: unknown): void {
  check(normalized.completedStep === 3, "실제 점수 계산이 완료된 입력이 필요합니다.");
  check(Array.isArray(diagnostics), "진단 결과는 배열이어야 합니다.");
  const candidates = candidatesById(normalized);
  check(diagnostics.length === candidates.size, "응시자와 진단 초안의 건수가 다릅니다.");
  const allowed = new Map<string, Set<string>>();
  for (const evidence of normalized.diagnosticEvidence as Obj[]) {
    allowed.set(`${evidence.employeeId}\u0000${evidence.skill}`, new Set((evidence.questions as Obj[]).map(question => question.questionKey as string)));
  }
  const seen = new Set<string>();
  for (const diagnostic of diagnostics) {
    check(isObj(diagnostic) && sameKeys(diagnostic, DIAGNOSTIC_KEYS), "진단에는 허용된 필드만 있어야 하며 점수·등급 필드는 넣을 수 없습니다.");
    const employeeId = diagnostic.employeeId;
    check(typeof employeeId === "string" && candidates.has(employeeId) && !seen.has(employeeId), "진단의 응시자 식별 키(employeeId)가 누락·중복되거나 다른 응시자입니다.");
    seen.add(employeeId);
    check(typeof diagnostic.summary === "string", "성장 가이드(summary)는 문자열이어야 합니다.");
    for (const key of ["strengths", "weaknesses"]) {
      check(Array.isArray(diagnostic[key]) && diagnostic[key].length <= 4, `${key}: 최대 4개 항목이 필요합니다.`);
      check(isStringList(diagnostic[key]), `${key}: 문자열 항목이 필요합니다.`);
    }
    const sourceSkills = new Set(((candidates.get(employeeId) as Obj).skills as Obj[]).map(skill => skill.title as string));
    check(Array.isArray(diagnostic.skills) && diagnostic.skills.length === sourceSkills.size, "스킬 진단 건수가 다릅니다.");
    const seenSkills = new Set<string>();
    for (const skill of diagnostic.skills as unknown[]) {
      check(isObj(skill) && sameKeys(skill, SKILL_KEYS), "스킬 진단 필드가 잘못되었습니다.");
      const title = skill.title;
      check(typeof title === "string" && sourceSkills.has(title) && !seenSkills.has(title), "중복되거나 다른 직무의 스킬 진단입니다.");
      seenSkills.add(title);
      check(typeof skill.comment === "string", "스킬 진단은 문자열이어야 합니다.");
      const keys = skill.evidenceQuestionKeys;
      check(isStringList(keys), "문항 근거 키는 문자열 배열이어야 합니다.");
      const known = allowed.get(`${employeeId}\u0000${title}`);
      check(keys.length > 0 && keys.length === new Set(keys).size && known !== undefined && keys.every(key => known.has(key)), "해당 응시자·스킬에 없는 문항 근거입니다.");
    }
  }
}

/** 구간 입력의 표지와 진단 대상이 같은 사람들인지 본다(정본 validate_chunk의 계획과 무관한 부분). */
export function validateChunkShape(normalized: Obj, diagnostics: unknown): { marker: Obj } {
  const marker = normalized.chunk;
  check(isObj(marker), "구간 입력(normalized.chunk.json)이 아닙니다. process_inputs.py --plan/--chunk로 만든 파일이 필요합니다.");
  const keys = marker.personKeys;
  check(isStringList(keys) && (normalized.candidates as Obj[]).length === keys.length && (normalized.candidates as Obj[]).every((candidate, offset) => candidate.id === keys[offset]),
    "구간 입력의 후보가 구간 표지의 인원 목록과 다릅니다.");
  const drafted = Array.isArray(diagnostics) ? sortedStrings(diagnostics.filter(isObj).map(item => item.employeeId as string)) : null;
  const wanted = sortedStrings(keys);
  check(drafted !== null && drafted.length === wanted.length && drafted.every((key, offset) => key === wanted[offset]),
    "진단의 응시자가 이 구간의 인원과 다릅니다(구간 밖 사람이 있거나 빠졌습니다).");
  return { marker };
}
