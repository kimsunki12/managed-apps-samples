import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  fieldFlags, reviewReasons, sentenceCount, skillOutcome, textCheckFlags, textCheckResults, textLength,
  type DiagnosticCandidate, type DraftText, type SkillOutcome, type TextCheckKind,
} from "../src/data/reviewPolicy.ts";

// backend/test_diagnosis_text.py도 같은 픽스처를 읽어 Python 검증기와 이 거울이 같은 결과를 내는지 본다.
type Build = string | null | { base: string; replace: [string, string][] } | { parts: (string | { repeat: [string, number] })[] };
interface Context { grade?: string | null; nextGrade?: string | null; outcome?: SkillOutcome | null; targetGrade?: string | null; targetAchieved?: boolean | null }
interface Fixture {
  texts: Record<string, string>;
  candidates: Record<string, DiagnosticCandidate>;
  outcomeCases: { id: string; skill: { correctCount?: number; totalCount?: number; rate?: number }; expect: SkillOutcome | null }[];
  countCases: { id: string; text: string; length: number; sentences: number }[];
  fieldCases: { id: string; kind: TextCheckKind; text: Build; context?: Context; expect: string[]; length?: number; sentences?: number; messages?: string[] }[];
  diagnosticCases: {
    id: string; candidate: string | null; expect: { field: string; code: string; label?: string; message?: string }[];
    diagnostic: { summary: Build; strengths: Build[]; weaknesses: Build[]; skills: { title: string; comment: Build }[] };
  }[];
}
const data = JSON.parse(readFileSync(fileURLToPath(new URL("./fixtures/diagnosisTextCases.json", import.meta.url)), "utf8")) as Fixture;
const ALL_CODES = ["EMPTY", "ITEM_COUNT", "SENTENCE_COUNT", "LENGTH_RANGE", "FORBIDDEN_WORD", "FORBIDDEN_NUMBER",
  "GRADE_MARKUP", "BEYOND_EXPERT", "COMPARISON", "INTERPRETATION", "FORBIDDEN_CONTENT", "TARGET_MISMATCH",
  "UNDETERMINED", "HIGHLIGHT_SKILL", "HIGHLIGHT_CONFLICT", "HIGHLIGHT_OVERPRAISE", "HIGHLIGHT_NO_EVIDENCE"];

/** 픽스처의 문장 값(문자열·@참조·base+replace·parts)을 실제 문장으로 푼다. backend/test_diagnosis_text.py와 같은 규칙. */
function build(value: Build): string | null {
  if (value === null) return null;
  if (typeof value === "string") return value.startsWith("@") ? data.texts[value.slice(1)]! : value;
  if ("parts" in value) return value.parts.map(part => typeof part === "string" ? part : part.repeat[0].repeat(part.repeat[1])).join("");
  let text = data.texts[value.base]!;
  for (const [before, after] of value.replace) {
    assert.ok(text.includes(before), `치환 대상이 없습니다: ${before}`);
    text = text.replace(before, () => after);
  }
  return text;
}
const draftOf = (raw: Fixture["diagnosticCases"][number]["diagnostic"]): DraftText => ({
  summary: build(raw.summary) as string,
  strengths: raw.strengths.map(item => build(item) as string),
  weaknesses: raw.weaknesses.map(item => build(item) as string),
  skills: raw.skills.map(skill => ({ title: skill.title, comment: build(skill.comment) as string })),
});
const clean = data.diagnosticCases.find(item => item.id === "diagnostic_clean_advanced")!.diagnostic;
const advanced = data.candidates.advanced!;

test("fixture case ids are unique and every flag code has a case", () => {
  const ids = [...data.countCases, ...data.fieldCases, ...data.diagnosticCases, ...data.outcomeCases].map(item => item.id);
  assert.equal(new Set(ids).size, ids.length);
  const used = new Set([...data.fieldCases.flatMap(item => item.expect), ...data.diagnosticCases.flatMap(item => item.expect.map(entry => entry.code))]);
  assert.deepEqual([...used].sort(), [...ALL_CODES].sort());
});
test("counting cases: code-point length without ** and sentence breaks", () => {
  for (const item of data.countCases) {
    assert.equal(textLength(item.text), item.length, item.id);
    assert.equal(sentenceCount(item.text), item.sentences, item.id);
  }
});
test("field cases give the same flag codes, messages and counts as the Python validator", () => {
  for (const item of data.fieldCases) {
    const text = build(item.text);
    const flags = fieldFlags(item.kind, text, item.context ?? {});
    assert.deepEqual(flags.map(flag => flag.code), item.expect, item.id);
    if (item.messages) assert.deepEqual(flags.map(flag => flag.message), item.messages, item.id);
    if (typeof text !== "string") continue;
    if (item.length !== undefined) assert.equal(textLength(text), item.length, item.id);
    if (item.sentences !== undefined) assert.equal(sentenceCount(text), item.sentences, item.id);
  }
});
test("diagnostic cases give the same fields, codes and labels as the Python validator", () => {
  for (const item of data.diagnosticCases) {
    const candidate = item.candidate ? data.candidates[item.candidate] : undefined;
    const results = textCheckResults(draftOf(item.diagnostic), candidate);
    assert.deepEqual(results.map(result => [result.field, result.code]), item.expect.map(entry => [entry.field, entry.code]), item.id);
    item.expect.forEach((entry, index) => {
      if (entry.label !== undefined) assert.equal(results[index]!.label, entry.label, item.id);
      if (entry.message !== undefined) assert.equal(results[index]!.message, entry.message, item.id);
    });
  }
});
test("the guide examples pass the rules", () => {
  assert.deepEqual(fieldFlags("highlight", data.texts["highlight.strong1"]), []);
  assert.deepEqual(fieldFlags("skill", data.texts["skill.all"], { outcome: "all" }), []);
  assert.deepEqual(fieldFlags("skill", data.texts["skill.mixed"], { outcome: "some" }), []);
  assert.deepEqual(fieldFlags("skill", data.texts["skill.none"], { outcome: "none" }), []);
});
test("skill outcome cases: all correct, all missed, some correct, unknown", () => {
  for (const item of data.outcomeCases) assert.equal(skillOutcome(item.skill), item.expect, item.id);
});
test("flag strings keep the label and message format", () => {
  const draft = draftOf(clean);
  draft.summary = draft.summary.replace("**Advanced 등급**", () => "Advanced 등급");
  const flags = textCheckFlags(draft, advanced);
  assert.deepEqual(flags, textCheckResults(draft, advanced).map(result => `${result.label}: ${result.message}`));
  assert.ok(flags[0]!.startsWith("성장 가이드: "));
});
test("review reasons use the candidate's grades and per-skill outcome", () => {
  const plain = { isVibeTrack: false, certBonus: 0 };
  assert.deepEqual(reviewReasons(undefined, draftOf(clean), { ...advanced, ...plain }), []);
  const otherGrade = reviewReasons(undefined, draftOf(clean), { ...advanced, finalGrade: "Basic", nextGradeName: "Advanced", ...plain });
  assert.deepEqual(otherGrade.map(reason => reason.kind), ["진단 문장 점검 실패"]);
  assert.match(otherGrade[0]!.detail, /^성장 가이드: /);
  const skills = advanced.skills!.map(skill => skill.title === "SQL 활용" ? { ...skill, correctCount: 3 } : skill);
  const allCorrect = reviewReasons(undefined, draftOf(clean), { ...advanced, skills, ...plain });
  assert.equal(allCorrect.length, 1);
  assert.match(allCorrect[0]!.detail, /^SQL 활용: 문장 수가 2문장이어야 합니다/);
  const missedSkills = advanced.skills!.map(skill => skill.title === "SQL 활용" ? { ...skill, correctCount: 0, rate: 0 } : skill);
  const allMissed = reviewReasons(undefined, draftOf(clean), { ...advanced, skills: missedSkills, ...plain });
  assert.equal(allMissed.length, 1);
  assert.match(allMissed[0]!.detail, /^SQL 활용: 문장 수가 2문장이어야 합니다/);
  const partialSkills = advanced.skills!.map(skill => skill.title === "SQL 활용" ? { ...skill, correctCount: 0, rate: 40 } : skill);
  assert.deepEqual(reviewReasons(undefined, draftOf(clean), { ...advanced, skills: partialSkills, ...plain }), []);
  const undetermined = draftOf(clean);
  undetermined.skills[1]!.comment = data.texts["skill.undetermined"]!;
  const partialUndetermined = reviewReasons(undefined, undetermined, { ...advanced, skills: partialSkills, ...plain });
  assert.deepEqual(partialUndetermined.map(reason => reason.kind), ["진단 문장 점검 실패"]);
  assert.match(partialUndetermined[0]!.detail, /^SQL 활용: 문항 결과\(서술형 부분 점수 포함\)가 있는데/);
});
test("a draft without candidate info is checked loosely but still flagged for plain violations", () => {
  assert.deepEqual(textCheckResults(draftOf(clean)), []);
  const draft = draftOf(clean);
  draft.weaknesses = [];
  assert.deepEqual(textCheckResults(draft).map(result => result.code), ["ITEM_COUNT"]);
});
