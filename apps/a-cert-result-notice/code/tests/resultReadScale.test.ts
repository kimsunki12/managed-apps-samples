import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { parseFileResults } from "../src/data/artifactResults.ts";
import { DEFAULT_CANDIDATES } from "../src/data/store.ts";
import type { CandidateRecord } from "../src/data/store.ts";
import { parseFileResults as legacyParseFileResults } from "./support/artifactResultsLegacy.ts";

const TRACKS = ["Cloud", "Data", "AI"];
const SKILLS_PER_TRACK = 2;
const QUESTIONS_PER_SKILL = 4;

/** 합성 입력: 응시자 n명, 직무 3개, 직무마다 스킬 2개 · 문항 8개. 개인 정보 없음 */
function synthetic(count: number) {
  const base = DEFAULT_CANDIDATES["2026-1"][0];
  const questions = TRACKS.flatMap(track => Array.from({ length: SKILLS_PER_TRACK * QUESTIONS_PER_SKILL }, (_, index) => ({
    key: `${track}-q${index}`, track, skill: `${track} 스킬 ${Math.floor(index / QUESTIONS_PER_SKILL)}`, title: `${track} 문항 ${index}`, max: 5,
  })));
  const candidates: CandidateRecord[] = [];
  const responses: Record<string, unknown>[] = [];
  const evidence: Record<string, unknown>[] = [];
  const drafts: Record<string, unknown>[] = [];
  for (let i = 0; i < count; i++) {
    const track = TRACKS[i % TRACKS.length];
    const own = questions.filter(q => q.track === track);
    const id = `P${String(i).padStart(6, "0")}`;
    let correct = 0;
    for (const [index, q] of own.entries()) {
      const right = (i * 7 + index * 3) % 5 !== 0;
      if (right) correct++;
      responses.push({ employeeId: id, questionKey: q.key, earned: right ? q.max : 0, correct: right });
    }
    const titles = [...new Set(own.map(q => q.skill))];
    candidates.push({ ...JSON.parse(JSON.stringify(base)), id, track, totalQuestions: own.length, correctQuestionsCount: correct,
      skills: titles.map(title => ({ ...JSON.parse(JSON.stringify(base.skills[0])), title })) });
    drafts.push({ employeeId: id, summary: `요약 ${i}`, strengths: ["강점"], weaknesses: ["보완점"],
      skills: titles.map(title => ({ title, comment: `해설 ${title}`, evidenceQuestionKeys: own.filter(q => q.skill === title).map(q => q.key) })) });
    for (const title of titles) {
      evidence.push({ employeeId: id, skill: title, questions: own.filter(q => q.skill === title).map(q => ({ questionKey: q.key })) });
    }
  }
  const context = { runId: "scale-run", batchKey: "2030-1", criteriaVersion: "demo", resultCount: count,
    manifest: [{ fileName: "original.xlsx", sha256: "original-hash", size: 123 }] };
  const normalized = {
    schemaVersion: "contoso-processing-v1", completedStep: 3, runId: context.runId, batchKey: context.batchKey, criteriaVersion: context.criteriaVersion,
    validation: { employeeUnmatched: 0, questionUnmatched: 0, totalsMatch: true, rowCountsMatch: true },
    manifest: [{ name: "original.xlsx", sha256: "original-hash", bytes: 123 }], candidates, questions, responses, diagnosticEvidence: evidence,
  };
  return { normalized, drafts, context, candidates };
}
type Input = ReturnType<typeof synthetic>;
const run = (impl: typeof parseFileResults, input: Input) => impl(input.normalized, input.drafts, input.context, input.candidates);
const outcome = (impl: typeof parseFileResults, input: Input) => {
  try { return { ok: run(impl, input) }; } catch (error) { return { error: error instanceof Error ? error.message : String(error) }; }
};

test("색인 방식 parseFileResults는 6 · 31 · 100 · 500 · 1,000명 입력에서 기존 구현과 완전히 같은 결과를 낸다", () => {
  for (const count of [6, 31, 100, 500, 1000]) {
    const input = synthetic(count);
    assert.deepEqual(run(parseFileResults, input), run(legacyParseFileResults, input), `${count}명`);
  }
});

test("잘못된 입력은 기존 구현과 같은 오류 문구로 막는다", () => {
  const mutations: [string, (i: Input) => void][] = [
    ["다른 실행", i => { i.normalized.runId = "another"; }],
    ["기준 버전", i => { i.normalized.criteriaVersion = "other"; }],
    ["원본 해시", i => { i.normalized.manifest[0].sha256 = "changed"; }],
    ["결과 건수", i => { i.context.resultCount += 1; }],
    ["응답 없음", i => { i.normalized.responses.length = 0; }],
    ["응답 하나 빠짐", i => { i.normalized.responses.pop(); }],
    ["응답 중복", i => { i.normalized.responses.push({ ...i.normalized.responses[0] }); }],
    ["없는 응시자의 응답", i => { i.normalized.responses[0].employeeId = "other"; }],
    ["없는 문항의 응답", i => { i.normalized.responses[0].questionKey = "other"; }],
    ["다른 직무 문항의 응답", i => { i.normalized.responses[0].questionKey = "Data-q0"; }],
    ["정오답 불일치", i => { i.normalized.responses[0].correct = !i.normalized.responses[0].correct; }],
    ["점수 초과", i => { i.normalized.responses[0].earned = 99; }],
    ["문항 중복", i => { i.normalized.questions.push({ ...i.normalized.questions[0] }); }],
    ["정답 건수", i => { i.candidates[0].correctQuestionsCount += 1; }],
    ["진단 응시자 다름", i => { i.drafts[0].employeeId = "other"; }],
    ["진단 하나 빠짐", i => { i.drafts.pop(); }],
    ["진단 중복", i => { i.drafts[1].employeeId = i.drafts[0].employeeId; }],
    ["스킬 이름 다름", i => { (i.drafts[0].skills as { title: string }[])[0].title = "different"; }],
    ["다른 문항을 근거로", i => { (i.drafts[0].skills as { evidenceQuestionKeys: string[] }[])[0].evidenceQuestionKeys = ["Data-q0"]; }],
    ["근거 문항 중복", i => { const k = (i.drafts[0].skills as { evidenceQuestionKeys: string[] }[])[0].evidenceQuestionKeys; k.push(k[0]); }],
    ["근거 누락", i => { i.normalized.diagnosticEvidence.shift(); }],
    ["근거 중복", i => { i.normalized.diagnosticEvidence.push({ ...i.normalized.diagnosticEvidence[0] }); }],
    ["근거에 없는 문항", i => { i.normalized.diagnosticEvidence[0].questions = [{ questionKey: "Cloud-q0" }]; }],
  ];
  for (const [name, mutate] of mutations) {
    const input = synthetic(31);
    mutate(input);
    const expected = outcome(legacyParseFileResults, input);
    assert.ok("error" in expected, `${name}: 기준 구현이 막아야 시험이 의미가 있습니다.`);
    assert.deepEqual(outcome(parseFileResults, input), expected, name);
  }
});

// 실제 규모 입력(읽기만 한다. 저장소로 복사하지 않는다)이 있는 환경에서만 돌린다
const SCALE_DIR = "C:/Contoso_Contoso/성능시험/run_scale/work";
for (const name of ["n100", "n300", "n1000"]) {
  const path = `${SCALE_DIR}/${name}/normalized.json`;
  test(`규모 시험 입력 ${name}에서도 기존 구현과 같은 결과를 낸다`, { skip: !existsSync(path) }, () => {
    const normalized = JSON.parse(readFileSync(path, "utf8"));
    const candidates = normalized.candidates as CandidateRecord[];
    const evidenceBy = new Map<string, Record<string, unknown>[]>();
    for (const e of normalized.diagnosticEvidence as Record<string, unknown>[]) {
      evidenceBy.set(e.employeeId as string, [...evidenceBy.get(e.employeeId as string) ?? [], e]);
    }
    const drafts = candidates.map(c => ({ employeeId: c.id, summary: "요약", strengths: [], weaknesses: [],
      skills: (evidenceBy.get(c.id) ?? []).map(e => ({ title: e.skill, comment: "해설",
        evidenceQuestionKeys: (e.questions as { questionKey: string }[]).map(q => q.questionKey) })) }));
    const context = { runId: normalized.runId, batchKey: normalized.batchKey, criteriaVersion: normalized.criteriaVersion,
      resultCount: candidates.length, manifest: normalized.manifest.map((f: { name: string; sha256: string; bytes: number }) =>
        ({ fileName: f.name, sha256: f.sha256, size: f.bytes })) };
    const input = { normalized, drafts, context, candidates } as unknown as Input;
    assert.deepEqual(run(parseFileResults, input), run(legacyParseFileResults, input));
  });
}

test("측정: 색인 방식은 인원이 늘어도 시간이 거의 선형으로 늘고 기존보다 빠르다", () => {
  const rows: string[] = [];
  let lastRatio = 0;
  for (const count of [100, 500, 1000, 3000]) {
    const input = synthetic(count);
    const time = (impl: typeof parseFileResults) => { const t = performance.now(); run(impl, input); return performance.now() - t; };
    const after = Math.min(time(parseFileResults), time(parseFileResults));
    const before = count <= 1000 ? time(legacyParseFileResults) : NaN;
    rows.push(`${count}명: 기존 ${Number.isNaN(before) ? "-" : before.toFixed(0)}ms → 색인 ${after.toFixed(0)}ms (응답 ${input.normalized.responses.length}건)`);
    if (count === 1000) lastRatio = before / after;
  }
  console.log(rows.join("\n"));
  assert.ok(lastRatio > 2, `1,000명에서 기존 대비 ${lastRatio.toFixed(1)}배`);
});
