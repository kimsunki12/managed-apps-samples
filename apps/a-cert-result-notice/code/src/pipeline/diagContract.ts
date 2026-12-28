// 진단 호출 규약(docs/진단_호출_규약.md, 정본 구현 backend/diag_contract.py)의 순수 TS 포팅. 모델·네트워크·저장소는 쓰지 않는다.
//   buildRequest   → 에이전트에 보낼 JSON(이름·이메일·점수·employeeId는 담지 않는다)
//   parseResponse  → 답 글자를 JSON으로(코드펜스 한 겹만 벗김)
//   assemble       → {ref, summary, strengths, weaknesses, skills[{s, comment}]}를 저장 diag 모양으로(employeeId·title·evidenceQuestionKeys는 앱이 채움)
//   retryProblems / buildRetryRequest → 문장 점검에 걸린 사람만 다시 요청
// 주의: 입력 값은 정본과 같은 JSON 모양이어야 한다(키 이름·순서는 정본과 같다). 요청 글은 JSON.stringify 한 줄이며 규칙 글을 덧붙이지 않는다.
import { REVIEW_ONLY_CODES, highlightPicks, skillOutcome, type HighlightPick } from "../data/reviewPolicy.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Obj = Record<string, any>;

export const REQUEST_SCHEMA = "contoso-diag-request-v1";
export const GRADES = ["무등급", "Basic", "Advanced", "Expert"] as const;
const PERSON_KEYS = ["ref", "summary", "strengths", "weaknesses", "skills"];
/** validate_diagnostics가 strengths·weaknesses에 허용하는 최대 항목 수 */
export const MAX_ITEMS = 4;

/** 응답이 규약의 모양을 어겼다. 같은 요청을 다시 보내야 하는 실패다(문장 규칙 위반과 다르다) */
export class ContractError extends Error {
  readonly code: string;
  constructor(code: string, detail: string) {
    super(`${code}: ${detail}`);
    this.name = "ContractError";
    this.code = code;
  }
}

/** 요청을 만들 수 없는 입력(앱·계산 쪽 문제). 같은 요청을 다시 보내도 소용없다 */
export class RequestSourceError extends Error {
  constructor(detail: string) {
    super(detail);
    this.name = "RequestSourceError";
  }
}

/** 요청·조립에 필요한 normalized 부분(정본 normalized.chunk.json의 같은 이름 필드) */
export interface DiagSource { candidates: Obj[]; diagnosticEvidence: Obj[]; skillDefinitions?: Obj | null }
/** ref(p01…) → 식별 키. 삽입 순서가 요청·조립 순서다 */
export type Refs = Map<string, string>;
export interface RetryPayload { problems: RetryProblem[]; previous: Obj[] }
export interface RetryProblem { ref: string; field: string; code: string; message: string }
export interface FlaggedPerson { employeeId: string; flags: { field: string; code: string; message: string }[] }

const isDict = (value: unknown): value is Obj => !!value && typeof value === "object" && !Array.isArray(value);
const isStringList = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === "string");
const pad2 = (n: number): string => String(n).padStart(2, "0");
const brief = (text: string, n = 120): string => text.slice(0, n);

export const defaultRefs = (ids: readonly string[]): Refs => new Map(ids.map((id, offset) => [`p${pad2(offset + 1)}`, id]));

export function targetState(candidate: Obj): "none" | "achieved" | "next" | "beyond" {
  const achieved = candidate.targetAchieved;
  const target = candidate.targetGrade;
  if (typeof achieved !== "boolean" || !target) return "none";
  if (achieved) return "achieved";
  return target === candidate.nextGradeName ? "next" : "beyond";
}

export function prevYear(candidate: Obj): "up" | "same" | "down" | null {
  const trend: Obj[] = Array.isArray(candidate.yearlyTrend) ? candidate.yearlyTrend : [];
  if (trend.length < 2) return null;
  const now = GRADES.indexOf(trend[trend.length - 1]?.grade);
  const before = GRADES.indexOf(trend[trend.length - 2]?.grade);
  if (now < 0 || before < 0) return null;
  return now > before ? "up" : now < before ? "down" : "same";
}

/**
 * 잘한 점·보완할 점으로 쓸 스킬(각 0~2개, 스킬이 2개 이상이면 잘한 점은 늘 2개). 규칙은 reviewPolicy.highlightPicks(문장 점검과 같은 기준):
 * 잘한 점은 강점 → 보완 → 집중 보완 순으로 채우고, 보완할 점은 나머지에서 놓친 점수 큰 순, 한 스킬은 한쪽에만.
 * fill은 잘한 점이면 강점이 아닌 스킬로 채운 것, 보완할 점이면 강점 스킬로 채운 것이다
 */
export function pickHighlights(skills: Obj[]): { strengths: { s: string; fill: boolean }[]; weaknesses: { s: string; fill: boolean }[] } {
  const picks = highlightPicks(skills);
  const refs = (list: HighlightPick[] | undefined) => (list ?? []).map(({ index, fill }) => ({ s: `s${index + 1}`, fill }));
  return { strengths: refs(picks?.strengths), weaknesses: refs(picks?.weaknesses) };
}

const evidenceKey = (employeeId: string, skill: string): string => `${employeeId}\u0000${skill}`;

function indexSource(source: DiagSource) {
  const candidates = new Map<string, Obj>(source.candidates.map(candidate => [candidate.id as string, candidate]));
  const evidence = new Map<string, Obj>(source.diagnosticEvidence.map(item => [evidenceKey(item.employeeId, item.skill), item]));
  const evidenceOf = (employeeId: string, skill: string): Obj => {
    const found = evidence.get(evidenceKey(employeeId, skill));
    if (!found) throw new RequestSourceError(`진단 근거가 없습니다: ${skill}`);
    return found;
  };
  const candidateOf = (employeeId: string): Obj => {
    const found = candidates.get(employeeId);
    if (!found) throw new RequestSourceError("진단 대상 응시자를 찾지 못했습니다.");
    return found;
  };
  return { candidateOf, evidenceOf };
}

/** 요청과 ref 표. 이름·이메일·점수·소속·자격증·바이브 결과는 담지 않는다 */
export function buildRequest(
  source: DiagSource, ids: readonly string[], chunkNo: number, attempt = 1, refs?: Refs, retry?: RetryPayload,
): { request: Obj; refs: Refs } {
  const { candidateOf, evidenceOf } = indexSource(source);
  const definitions: Obj = source.skillDefinitions ?? {};
  const useRefs = refs ?? defaultRefs(ids);
  const questionRefs = new Map<string, string>();
  const questions: Obj = {};
  const guide: Obj = {};
  const people: Obj[] = [];
  for (const [ref, employeeId] of useRefs) {
    const candidate = candidateOf(employeeId);
    const track = candidate.track;
    const byName = new Map<string, unknown>(((definitions[track]?.skills ?? []) as Obj[]).map(skill => [skill.name, skill.components]));
    const skills: Obj[] = [];
    (candidate.skills as Obj[]).forEach((skill, offset) => {
      const right: string[] = [];
      const wrong: string[] = [];
      for (const question of evidenceOf(employeeId, skill.title).questions as Obj[]) {
        let questionRef = questionRefs.get(question.questionKey);
        if (!questionRef) {
          questionRef = `q${pad2(questionRefs.size + 1)}`;
          questionRefs.set(question.questionKey, questionRef);
        }
        if (!(questionRef in questions)) questions[questionRef] = { title: question.title ?? "", explanation: question.explanation ?? "" };
        (question.correct ? right : wrong).push(questionRef);
      }
      skills.push({ s: `s${offset + 1}`, title: skill.title, outcome: skillOutcome(skill) ?? "unknown", right, wrong });
      if (byName.has(skill.title)) (guide[track] ??= {})[skill.title] = byName.get(skill.title);
    });
    const state = targetState(candidate);
    const target = state === "none" ? { state } : { grade: candidate.targetGrade, state };
    people.push({
      ref, track, grade: candidate.finalGrade, next: candidate.nextGradeName ?? null, target, prevYear: prevYear(candidate),
      highlights: pickHighlights(candidate.skills as Obj[]), skills,
    });
  }
  const request: Obj = { schema: REQUEST_SCHEMA, chunk: chunkNo, attempt, guide, questions, people };
  if (retry) request.retry = retry;
  return { request, refs: useRefs };
}

export const toText = (request: Obj): string => JSON.stringify(request);

/** 모델 답 글자를 JSON으로 읽는다. 코드펜스 한 겹은 벗긴다. 잘렸거나 깨졌으면 ContractError(RESPONSE_NOT_JSON) */
export function parseResponse(text: string): unknown {
  let body = text.trim();
  if (body.startsWith("```")) {
    const newline = body.indexOf("\n");
    body = newline >= 0 ? body.slice(newline + 1) : "";
    const trimmedEnd = body.trimEnd();
    body = trimmedEnd.endsWith("```") ? body.slice(0, trimmedEnd.lastIndexOf("```")) : body;
  }
  try {
    return JSON.parse(body);
  } catch (error) {
    throw new ContractError("RESPONSE_NOT_JSON", brief(error instanceof Error ? error.message : String(error)));
  }
}

/** 모델 출력을 저장 diag 모양({employeeId, summary, strengths, weaknesses, skills[{title, comment, evidenceQuestionKeys}]})으로 바꾼다. 모양이 어긋나면 ContractError */
export function assemble(refs: Refs, response: unknown, source: DiagSource): Obj[] {
  const items = isDict(response) ? response.diagnostics : undefined;
  if (isDict(response) && "error" in response && !("diagnostics" in response)) {
    throw new ContractError("AGENT_REPORTED_ERROR", brief(String(response.detail || response.error)));
  }
  if (!Array.isArray(items)) throw new ContractError("RESPONSE_SHAPE", "diagnostics 배열이 없습니다.");
  const given = items.map(item => String(isDict(item) ? item.ref ?? null : null)).sort();
  const wantedRefs = [...refs.keys()].sort();
  if (given.length !== wantedRefs.length || given.some((ref, offset) => ref !== wantedRefs[offset])) {
    throw new ContractError("REF_MISMATCH", `요청한 ref [${wantedRefs.join(", ")}] 와 받은 ref [${given.join(", ")}] 가 다릅니다.`);
  }
  const { candidateOf, evidenceOf } = indexSource(source);
  const byRef = new Map<string, Obj>((items as Obj[]).map(item => [item.ref as string, item]));
  const result: Obj[] = [];
  for (const [ref, employeeId] of refs) {
    const item = byRef.get(ref) as Obj;
    const keys = Object.keys(item).sort();
    if (keys.length !== PERSON_KEYS.length || [...PERSON_KEYS].sort().some((key, offset) => key !== keys[offset])) {
      throw new ContractError("FIELD_SET", `${ref}: 필드가 [${[...PERSON_KEYS].sort().join(", ")}] 와 다릅니다.`);
    }
    if (typeof item.summary !== "string") throw new ContractError("FIELD_TYPE", `${ref}: summary가 문자열이 아닙니다.`);
    for (const key of ["strengths", "weaknesses"]) {
      if (!isStringList(item[key]) || item[key].length > MAX_ITEMS) {
        throw new ContractError("FIELD_TYPE", `${ref}: ${key}는 문자열 ${MAX_ITEMS}개 이하의 배열이어야 합니다.`);
      }
    }
    const sourceSkills = candidateOf(employeeId).skills as Obj[];
    const wanted = sourceSkills.map((_, offset) => `s${offset + 1}`);
    const skills = item.skills;
    if (!Array.isArray(skills) || !skills.every(skill => isDict(skill) && Object.keys(skill).length === 2 && "s" in skill && "comment" in skill
      && typeof skill.s === "string" && typeof skill.comment === "string")) {
      throw new ContractError("FIELD_TYPE", `${ref}: skills 항목은 {s, comment}여야 합니다.`);
    }
    const givenSkills = (skills as Obj[]).map(skill => skill.s as string).sort();
    if (givenSkills.length !== wanted.length || givenSkills.some((value, offset) => value !== [...wanted].sort()[offset])) {
      throw new ContractError("SKILL_REF_MISMATCH", `${ref}: 요청한 스킬 번호 [${wanted.join(", ")}] 와 다릅니다.`);
    }
    const comments = new Map<string, string>((skills as Obj[]).map(skill => [skill.s, skill.comment]));
    result.push({
      employeeId, summary: item.summary, strengths: item.strengths, weaknesses: item.weaknesses,
      skills: sourceSkills.map((skill, offset) => ({
        title: skill.title, comment: comments.get(`s${offset + 1}`),
        evidenceQuestionKeys: (evidenceOf(employeeId, skill.title).questions as Obj[]).map(question => question.questionKey),
      })),
    });
  }
  return result;
}

/** 저장 diag 한 사람을 규약 출력(모델이 돌려줄 모양)으로 줄인다 */
export function toModelOutput(diagnostic: Obj, candidate: Obj, ref: string): Obj {
  const numbers = new Map<string, string>((candidate.skills as Obj[]).map((skill, offset) => [skill.title, `s${offset + 1}`]));
  return {
    ref, summary: diagnostic.summary, strengths: diagnostic.strengths, weaknesses: diagnostic.weaknesses,
    skills: (diagnostic.skills as Obj[]).map(skill => ({ s: numbers.get(skill.title), comment: skill.comment })),
  };
}

/** 문장 점검에 걸린 필드 목록(요청에서 쓰는 ref·s번호로 바꾼다). 검수에서 사람이 볼 코드(REVIEW_ONLY_CODES)는 다시 쓰게 하지 않으므로 뺀다 */
export function retryProblems(refs: Refs, flagged: readonly FlaggedPerson[]): RetryProblem[] {
  const refOf = new Map([...refs].map(([ref, employeeId]) => [employeeId, ref]));
  const problems: RetryProblem[] = [];
  for (const person of flagged) {
    for (const flag of person.flags) {
      if (REVIEW_ONLY_CODES.has(flag.code)) continue;
      const skill = /^skills\[(\d+)\]$/.exec(flag.field);
      problems.push({
        ref: refOf.get(person.employeeId) as string, field: skill ? `s${Number(skill[1]) + 1}` : flag.field, code: flag.code, message: flag.message,
      });
    }
  }
  return problems;
}

/** 걸린 사람만 다시 요청한다. 걸린 사람이 없으면 null */
export function buildRetryRequest(
  source: DiagSource, refs: Refs, assembled: readonly Obj[], flagged: readonly FlaggedPerson[], chunkNo: number, attempt: number,
): { request: Obj; refs: Refs } | null {
  const problems = retryProblems(refs, flagged);
  const flaggedRefs = [...new Set(problems.map(problem => problem.ref))].sort();
  if (flaggedRefs.length === 0) return null;
  const { candidateOf } = indexSource(source);
  const subset: Refs = new Map(flaggedRefs.map(ref => [ref, refs.get(ref) as string]));
  const ids = new Set(subset.values());
  const refOf = new Map([...refs].map(([ref, employeeId]) => [employeeId, ref]));
  const previous = assembled.filter(item => ids.has(item.employeeId))
    .map(item => toModelOutput(item, candidateOf(item.employeeId), refOf.get(item.employeeId) as string));
  return buildRequest(source, [...ids], chunkNo, attempt, subset, { problems, previous });
}

/** evidenceQuestionKeys의 순서는 계약이 아니다(검증기는 중복 없음과 부분집합만 본다). 나머지는 글자까지 같아야 한다 */
export function sameDiagnostics(left: readonly Obj[], right: readonly Obj[]): boolean {
  const canon = (items: readonly Obj[]) => JSON.stringify(items.map(item => ({
    ...item, skills: (item.skills as Obj[]).map(skill => ({ ...skill, evidenceQuestionKeys: [...skill.evidenceQuestionKeys].sort() })),
  })));
  return canon(left) === canon(right);
}
