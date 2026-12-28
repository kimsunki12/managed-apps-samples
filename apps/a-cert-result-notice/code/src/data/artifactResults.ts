import type { CandidateRecord, QuestionStat } from "./store";
import { questionCorrectRate } from "../domain/scoreDisplay.ts";

export interface FileDiagnostic {
  employeeId: string; summary: string; strengths: string[]; weaknesses: string[];
  skills: { title: string; comment: string; evidenceQuestionKeys: string[] }[];
}
export interface FileResultContext {
  runId: string; batchKey: string; criteriaVersion: string; resultCount: number;
  manifest: { fileName: string; sha256: string; size: number; serverRelativePath?: string }[];
}
/**
 * 원본 그대로 요청(J55)인가: 처리 스킬(SKILL.md 「원본 그대로 요청」)과 같은 기준으로, SourceManifest 경로에 `/CONTOSO/원천/`이 있으면 그렇다.
 * 경로가 없으면(옛 변환 방식 · 경로를 안 넘긴 호출) 아니라고 보고 기존 엄격 검사를 그대로 한다.
 */
export function isRawSourceRun(manifest: FileResultContext["manifest"]): boolean {
  return manifest.some(file => typeof file.serverRelativePath === "string" && file.serverRelativePath.includes("/CONTOSO/원천/"));
}
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`결과 파일 검증 실패: ${message}`);
}
function object(value: unknown): Record<string, unknown> {
  check(value && typeof value === "object" && !Array.isArray(value), "객체 형식");
  return value as Record<string, unknown>;
}
function list(value: unknown): unknown[] { check(Array.isArray(value), "배열 형식"); return value; }
function text(value: unknown): string { check(typeof value === "string" && value.trim(), "문자열 누락"); return value; }
function strings(value: unknown): string[] { return list(value).map(text); }
function numeric(value: unknown): number { check(typeof value === "number" && Number.isFinite(value), "숫자 형식"); return value; }

export function parseFileDiagnostic(value: unknown): FileDiagnostic {
  const row = object(value);
  const skills = list(row.skills).map(value => {
    const skill = object(value);
    return { title: text(skill.title), comment: text(skill.comment), evidenceQuestionKeys: strings(skill.evidenceQuestionKeys) };
  });
  check(skills.length && new Set(skills.map(s => s.title)).size === skills.length, "스킬 누락·중복");
  return { employeeId: text(row.employeeId), summary: text(row.summary), strengths: strings(row.strengths),
    weaknesses: strings(row.weaknesses), skills };
}

export function parseFileResults(normalized: unknown, diagnostics: unknown, context: FileResultContext, candidates: CandidateRecord[]) {
  const data = object(normalized);
  check(data.schemaVersion === "contoso-processing-v1" && data.completedStep === 3, "미지원 계산 결과");
  check(data.runId === context.runId && data.batchKey === context.batchKey && data.criteriaVersion === context.criteriaVersion, "실행·회차·기준 불일치");
  const validation = object(data.validation);
  check(validation.employeeUnmatched === 0 && validation.questionUnmatched === 0 &&
    typeof validation.totalsMatch === "boolean" && validation.rowCountsMatch === true, "원본 정합성 검증 미통과");
  const manifest = list(data.manifest).map(object);
  // 원본 그대로 요청의 결과 manifest는 스킬이 변환한 묶음이라 요청의 원본 목록과 이름 · 건수 · 해시가 다르다.
  // 원본의 크기 · SHA256은 변환 스크립트(convert_sources.py)가 처리 때 이미 대조하므로 여기서는 결과 manifest의 형태(비어 있지 않음 · 이름 중복 없음)만 본다
  const rawSource = isRawSourceRun(context.manifest);
  check(manifest.length > 0 && (rawSource || manifest.length === context.manifest.length) &&
    (!rawSource || manifest.every(f => typeof f.name === "string" && f.name.trim())) &&
    new Set(manifest.map(f => f.name)).size === manifest.length, "원본 명세 건수·중복");
  if (!rawSource) {
    const manifestByName = new Map(manifest.map(f => [f.name, f]));
    for (const file of context.manifest) {
      const saved = manifestByName.get(file.fileName);
      check(saved?.sha256 === file.sha256 && saved?.bytes === file.size, "원본 해시·크기 불일치");
    }
  }
  const people = list(data.candidates).map(object);
  check(candidates.length === context.resultCount && candidates.length > 0 && people.length === candidates.length &&
    new Set(candidates.map(c => c.id)).size === candidates.length &&
    people.every((p, i) => p.id === candidates[i].id), "응시자 누락·중복·건수 불일치");
  const questions = list(data.questions).map(object);
  const questionKeys = new Set(questions.map(q => text(q.key)));
  check(questions.length && questionKeys.size === questions.length, "문항 누락·중복");
  // 수백 명이면 응답이 수만 건이라, 사람·문항·응답은 한 번 훑어 색인(Map)으로 찾는다
  const responses = list(data.responses).map(object);
  const candidateById = new Map(candidates.map(c => [c.id, c]));
  const questionByKey = new Map(questions.map(q => [q.key, q]));
  const questionsPerTrack = new Map<unknown, number>();
  for (const q of questions) questionsPerTrack.set(q.track, (questionsPerTrack.get(q.track) ?? 0) + 1);
  const responseKeys = new Set<string>();
  const answersPerPerson = new Map<unknown, { count: number; correct: number }>();
  const answersPerQuestion = new Map<unknown, { count: number; correct: number }>();
  const tally = (map: Map<unknown, { count: number; correct: number }>, key: unknown, correct: boolean) => {
    const known = map.get(key) ?? { count: 0, correct: 0 };
    known.count++;
    if (correct) known.correct++;
    map.set(key, known);
  };
  for (const response of responses) {
    const person = candidateById.get(response.employeeId as string);
    const question = questionByKey.get(response.questionKey as string);
    const key = JSON.stringify([response.employeeId, response.questionKey]);
    check(person && question && person.track === question.track && !responseKeys.has(key), "응답 응시자·문항·직무 매칭·중복");
    const earned = numeric(response.earned), max = numeric(question.max);
    check(max >= 0 && earned >= 0 && earned <= max && typeof response.correct === "boolean" &&
      response.correct === (earned === max), "응답 점수·정오답 불일치");
    responseKeys.add(key);
    tally(answersPerPerson, response.employeeId, response.correct === true);
    tally(answersPerQuestion, response.questionKey, response.correct === true);
  }
  for (const person of candidates) {
    const answers = answersPerPerson.get(person.id) ?? { count: 0, correct: 0 };
    check(answers.count === person.totalQuestions &&
      answers.count === (questionsPerTrack.get(person.track) ?? 0) &&
      answers.correct === person.correctQuestionsCount, "개인별 문항·정답 건수");
  }
  const drafts = list(diagnostics).map(parseFileDiagnostic);
  check(drafts.length === candidates.length && new Set(drafts.map(d => d.employeeId)).size === drafts.length &&
    drafts.every(d => candidateById.has(d.employeeId)), "진단 응시자 누락·중복");
  const draftById = new Map(drafts.map(d => [d.employeeId, d]));
  const evidence = list(data.diagnosticEvidence).map(object);
  const evidenceByPersonSkill = new Map<string, Map<string, Record<string, unknown>[]>>();
  for (const e of evidence) {
    if (typeof e.employeeId !== "string" || typeof e.skill !== "string") continue;
    const skills = evidenceByPersonSkill.get(e.employeeId) ?? new Map<string, Record<string, unknown>[]>();
    skills.set(e.skill, [...skills.get(e.skill) ?? [], e]);
    evidenceByPersonSkill.set(e.employeeId, skills);
  }
  for (const person of candidates) {
    const draft = draftById.get(person.id)!;
    check(draft.skills.length === person.skills.length &&
      person.skills.every(s => draft.skills.some(d => d.title === s.title)), "계산·진단 스킬 불일치");
    for (const skill of draft.skills) {
      const matching = evidenceByPersonSkill.get(person.id)?.get(skill.title) ?? [];
      check(matching.length === 1, "진단 근거 누락·중복");
      const keys = new Set(list(matching[0].questions).map(object).map(q => text(q.questionKey)));
      check(skill.evidenceQuestionKeys.length && new Set(skill.evidenceQuestionKeys).size === skill.evidenceQuestionKeys.length &&
        skill.evidenceQuestionKeys.every(key => {
          const question = questionByKey.get(key);
          return keys.has(key) && question !== undefined && question.track === person.track && question.skill === skill.title &&
            responseKeys.has(JSON.stringify([person.id, key]));
        }), "다른 사람·스킬의 진단 근거");
    }
  }
  const stats: QuestionStat[] = questions.map(q => {
    const answers = answersPerQuestion.get(q.key) ?? { count: 0, correct: 0 };
    check(answers.count, "문항 응답 누락");
    return { track: text(q.track), skillName: text(q.skill), questionTitle: text(q.title), points: numeric(q.max),
      correctRate: questionCorrectRate(answers.correct, answers.count) };
  });
  return { drafts, evidence, questions: stats };
}

export function applyFileDiagnostic(candidate: CandidateRecord, draft: FileDiagnostic, confirmed: boolean): CandidateRecord {
  check(draft.employeeId === candidate.id && draft.skills.length === candidate.skills.length &&
    candidate.skills.every(s => draft.skills.some(d => d.title === s.title)), "검수 진단 응시자·스킬 불일치");
  return { ...candidate, aiSummaryComment: draft.summary, strengthBullets: draft.strengths, weaknessBullets: draft.weaknesses,
    aiStatus: confirmed ? "검수완료" : "초안", skills: candidate.skills.map(skill => ({
      ...skill, aiComment: draft.skills.find(d => d.title === skill.title)!.comment,
    })) };
}
