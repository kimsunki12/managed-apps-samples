// 기준 구현(U7 이전의 parseFileResults). 색인 방식 구현과 같은 결과인지 비교하는 시험에서만 쓴다. 수정하지 않는다.
import type { CandidateRecord, QuestionStat } from "../../src/data/store";
import { questionCorrectRate } from "../../src/domain/scoreDisplay.ts";

export interface FileDiagnostic {
  employeeId: string; summary: string; strengths: string[]; weaknesses: string[];
  skills: { title: string; comment: string; evidenceQuestionKeys: string[] }[];
}
export interface FileResultContext {
  runId: string; batchKey: string; criteriaVersion: string; resultCount: number;
  manifest: { fileName: string; sha256: string; size: number }[];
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
  check(manifest.length === context.manifest.length && manifest.length > 0 &&
    new Set(manifest.map(f => f.name)).size === manifest.length, "원본 명세 건수·중복");
  for (const file of context.manifest) {
    const saved = manifest.find(f => f.name === file.fileName);
    check(saved?.sha256 === file.sha256 && saved?.bytes === file.size, "원본 해시·크기 불일치");
  }
  const people = list(data.candidates).map(object);
  check(candidates.length === context.resultCount && candidates.length > 0 && people.length === candidates.length &&
    new Set(candidates.map(c => c.id)).size === candidates.length &&
    people.every((p, i) => p.id === candidates[i].id), "응시자 누락·중복·건수 불일치");
  const questions = list(data.questions).map(object);
  const questionKeys = new Set(questions.map(q => text(q.key)));
  check(questions.length && questionKeys.size === questions.length, "문항 누락·중복");
  const responses = list(data.responses).map(object);
  const responseKeys = new Set<string>();
  for (const response of responses) {
    const person = candidates.find(c => c.id === response.employeeId);
    const question = questions.find(q => q.key === response.questionKey);
    const key = JSON.stringify([response.employeeId, response.questionKey]);
    check(person && question && person.track === question.track && !responseKeys.has(key), "응답 응시자·문항·직무 매칭·중복");
    const earned = numeric(response.earned), max = numeric(question.max);
    check(max >= 0 && earned >= 0 && earned <= max && typeof response.correct === "boolean" &&
      response.correct === (earned === max), "응답 점수·정오답 불일치");
    responseKeys.add(key);
  }
  for (const person of candidates) {
    const answers = responses.filter(r => r.employeeId === person.id);
    check(answers.length === person.totalQuestions &&
      answers.length === questions.filter(q => q.track === person.track).length &&
      answers.filter(r => r.correct === true).length === person.correctQuestionsCount, "개인별 문항·정답 건수");
  }
  const drafts = list(diagnostics).map(parseFileDiagnostic);
  check(drafts.length === candidates.length && new Set(drafts.map(d => d.employeeId)).size === drafts.length &&
    drafts.every(d => candidates.some(c => c.id === d.employeeId)), "진단 응시자 누락·중복");
  const evidence = list(data.diagnosticEvidence).map(object);
  for (const person of candidates) {
    const draft = drafts.find(d => d.employeeId === person.id)!;
    check(draft.skills.length === person.skills.length &&
      person.skills.every(s => draft.skills.some(d => d.title === s.title)), "계산·진단 스킬 불일치");
    for (const skill of draft.skills) {
      const matching = evidence.filter(e => e.employeeId === person.id && e.skill === skill.title);
      check(matching.length === 1, "진단 근거 누락·중복");
      const keys = new Set(list(matching[0].questions).map(object).map(q => text(q.questionKey)));
      check(skill.evidenceQuestionKeys.length && new Set(skill.evidenceQuestionKeys).size === skill.evidenceQuestionKeys.length &&
        skill.evidenceQuestionKeys.every(key => keys.has(key) &&
          questions.some(q => q.key === key && q.track === person.track && q.skill === skill.title) &&
          responses.some(r => r.employeeId === person.id && r.questionKey === key)), "다른 사람·스킬의 진단 근거");
    }
  }
  const stats: QuestionStat[] = questions.map(q => {
    const answers = responses.filter(r => r.questionKey === q.key);
    check(answers.length, "문항 응답 누락");
    return { track: text(q.track), skillName: text(q.skill), questionTitle: text(q.title), points: numeric(q.max),
      correctRate: questionCorrectRate(answers.filter(r => r.correct === true).length, answers.length) };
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
