import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { skillOutcome } from "../src/data/reviewPolicy.ts";
import {
  ContractError, assemble, buildRequest, buildRetryRequest, defaultRefs, parseResponse, pickHighlights, prevYear, retryProblems, sameDiagnostics,
  targetState, toModelOutput, toText, type Obj,
} from "../src/pipeline/diagContract.ts";
import { textCheckResultsOf, validateDiagnostics } from "../src/engine/artifacts/index.ts";

const BASELINE = process.env.DIAG_BASELINE_RESULTS ?? "C:\\Contoso_Contoso\\이관묶음_B프라임\\_baseline\\results";
const SENTINELS = ["홍길동", "hong@example.com", "개발팀", "과장", "finalScore", "P_AAAA1111", "P_BBBB2222", "P_CCCC3333"];

/** 문장 수와 보이는 글자 수(`**` 제외)를 정확히 맞춘 시험용 글(말뜻은 보지 않는다) */
function prose(count: number, length: number, first = ""): string {
  const parts = Array.from({ length: count }, (_, i) => (i === 0 ? first : "") + "차근차근 나아가고 있습니다.");
  const pad = length - parts.join(" ").replaceAll("**", "").length;
  assert.ok(pad >= 0);
  parts[parts.length - 1] = parts[parts.length - 1].slice(0, -1) + "요".repeat(pad) + ".";
  return parts.join(" ");
}

const skill = (title: string, level: string, rate: number, earned: number, max: number, correctCount: number, totalCount: number): Obj =>
  ({ title, level, rate, earned, max, correctCount, totalCount });
const question = (key: string, correct: boolean): Obj => ({ questionKey: key, title: `문항 ${key}`, explanation: `설명 ${key}`, correct, earned: 1, max: 1 });
const candidate = (id: string, grade: string, next: string | null, target: string | null, achieved: boolean | null, trend: Obj[], skills: Obj[]): Obj => ({
  id, track: "T", finalGrade: grade, nextGradeName: next, targetGrade: target, targetAchieved: achieved, yearlyTrend: trend, skills,
  name: "홍길동", email: "hong@example.com", dept: "개발팀", rank: "과장", finalScore: 91.5,
});

function sample(): Obj {
  const a = candidate("P_AAAA1111", "Basic", "Advanced", "Advanced", false, [{ year: 2087, grade: "Basic" }, { year: 2088, grade: "Basic" }], [
    skill("S1", "강점", 100, 10, 10, 3, 3), skill("S2", "보완", 50, 5, 10, 1, 2), skill("S3", "보완", 0, 0, 10, 0, 2)]);
  const b = candidate("P_BBBB2222", "Expert", null, "Expert", true, [{ year: 2087, grade: "Advanced" }, { year: 2088, grade: "Expert" }], [
    skill("S1", "강점", 100, 10, 10, 3, 3), skill("S2", "강점", 90, 9, 10, 2, 2), skill("S3", "강점", 80, 8, 10, 2, 2)]);
  const c = candidate("P_CCCC3333", "Advanced", "Expert", null, null, [{ year: 2088, grade: "Advanced" }], [
    skill("S1", "보완", 40, 4, 10, 1, 3), skill("S2", "보완", 30, 3, 10, 1, 2), skill("S3", "보완", 20, 2, 10, 1, 2)]);
  const keys: Record<string, string[]> = { S1: ["k1", "k2", "k3"], S2: ["k4", "k5"], S3: ["k6", "k7"] };
  const diagnosticEvidence: Obj[] = [];
  for (const person of [a, b, c]) {
    for (const item of person.skills as Obj[]) {
      diagnosticEvidence.push({
        employeeId: person.id, track: "T", skill: item.title, rate: item.rate,
        questions: keys[item.title].map((key, i) => question(key, i === 0 || item.rate >= 90)),
      });
    }
  }
  const skillDefinitions = { T: { field: "T", skills: [{ name: "S1", components: [{ name: "구성", note: "", description: "설명" }] }] } };
  return { completedStep: 3, runId: "R", candidates: [a, b, c], diagnosticEvidence, skillDefinitions };
}

const IDS = ["P_AAAA1111", "P_BBBB2222", "P_CCCC3333"];

function goodResponse(refs: Map<string, string>, normalized: Obj = sample()): Obj {
  const byId = new Map<string, Obj>((normalized.candidates as Obj[]).map(item => [item.id, item]));
  const people: Record<string, string> = {
    p01: prose(3, 250, "**Basic 등급**에서 **Advanced 등급**을 향해 "),
    p02: prose(3, 250, "**Expert 등급**을 "),
    p03: prose(3, 250, "**Advanced 등급**에서 **Expert 등급**을 향해 "),
  };
  return {
    diagnostics: [...refs].map(([ref, id]) => ({
      ref, summary: people[ref],
      strengths: pickHighlights(byId.get(id)?.skills as Obj[]).strengths.map(() => prose(2, 95)),
      weaknesses: pickHighlights(byId.get(id)?.skills as Obj[]).weaknesses.map(() => prose(2, 95)),
      skills: (byId.get(id)?.skills as Obj[]).map((item, offset) => ({ s: `s${offset + 1}`, comment: prose(skillOutcome(item) === "some" ? 3 : 2, 135) })),
    })),
  };
}

const flaggedOf = (normalized: Obj, assembled: Obj[]) => {
  const byId = new Map<string, Obj>((normalized.candidates as Obj[]).map(item => [item.id, item]));
  return assembled
    .map(item => ({ employeeId: item.employeeId as string, flags: textCheckResultsOf(item, byId.get(item.employeeId)) }))
    .filter(item => item.flags.length > 0);
};

test("targetState: next / achieved / none / beyond", () => {
  const data = sample().candidates as Obj[];
  assert.equal(targetState(data[0]), "next");
  assert.equal(targetState(data[1]), "achieved");
  assert.equal(targetState(data[2]), "none");
  assert.equal(targetState({ targetGrade: "Expert", targetAchieved: false, nextGradeName: "Advanced" }), "beyond");
});

test("prevYear: 등급 순서로 비교하고 마지막 항목이 올해", () => {
  const data = sample().candidates as Obj[];
  assert.equal(prevYear(data[0]), "same");
  assert.equal(prevYear(data[1]), "up");
  assert.equal(prevYear(data[2]), null);
  assert.equal(prevYear({ yearlyTrend: [{ year: 1, grade: "Expert" }, { year: 2, grade: "Basic" }] }), "down");
  assert.equal(prevYear({ yearlyTrend: [{ year: 1, grade: "?" }, { year: 2, grade: "Basic" }] }), null);
});

test("skillOutcome 라벨", () => {
  const a = (sample().candidates as Obj[])[0].skills as Obj[];
  assert.deepEqual(a.map(item => skillOutcome(item)), ["all", "some", "none"]);
  assert.equal(skillOutcome(skill("X", "보완", 10, 1, 10, 0, 2)), "some");
  assert.equal(skillOutcome({ correctCount: 0, totalCount: 2 }), null);
});

test("pickHighlights: 잘한 점은 늘 2개(강점 → 보완 → 집중 보완), 한 스킬은 한쪽에만, 채움 표시", () => {
  const people = sample().candidates as Obj[];
  // 강점 1개: 둘째 잘한 점은 보완 스킬로 채운다(fill)
  const first = pickHighlights(people[0].skills);
  assert.deepEqual(first.strengths, [{ s: "s1", fill: false }, { s: "s2", fill: true }]);
  assert.deepEqual(first.weaknesses, [{ s: "s3", fill: false }]);
  const strong = pickHighlights(people[1].skills);
  assert.deepEqual(strong.strengths, [{ s: "s1", fill: false }, { s: "s2", fill: false }]);
  assert.deepEqual(strong.weaknesses, [{ s: "s3", fill: true }]);
  // 강점 0개: 정답률 높은 순으로 채운다
  const none = pickHighlights(people[2].skills);
  assert.deepEqual(none.strengths, [{ s: "s1", fill: true }, { s: "s2", fill: true }]);
  assert.deepEqual(none.weaknesses, [{ s: "s3", fill: false }]);
  // 사례 A(가상 숫자): 정답률 100·33·70·100·33. 보완할 점은 놓친 점수 큰 순(진단문장 가이드 v13)이라 놓친 배점이 큰 70%가 첫째다
  const web = pickHighlights([skill("A", "강점", 100, 3, 3, 3, 3), skill("B", "집중 보완", 33, 1, 3, 1, 3), skill("C", "보완", 70, 7, 10, 2, 3),
    skill("D", "강점", 100, 3, 3, 3, 3), skill("E", "집중 보완", 33, 1, 3, 1, 3)]);
  assert.deepEqual(web.strengths, [{ s: "s1", fill: false }, { s: "s4", fill: false }]);
  assert.deepEqual(web.weaknesses, [{ s: "s3", fill: false }, { s: "s2", fill: false }]);
  // 사례 B(가상 숫자): 강점 0개, 정답률 25·42·55·60. 보완(50~75%)이 집중 보완보다 먼저, 나머지가 보완할 점
  const zero = pickHighlights([skill("A", "집중 보완", 25, 1, 4, 1, 4), skill("B", "집중 보완", 42, 5, 12, 5, 12),
    skill("C", "보완", 55, 11, 20, 3, 5), skill("D", "보완", 60, 6, 10, 3, 5)]);
  assert.deepEqual(zero, { strengths: [{ s: "s4", fill: true }, { s: "s3", fill: true }], weaknesses: [{ s: "s2", fill: false }, { s: "s1", fill: false }] });
  // 사례 C(가상 숫자): 강점 1개(80%) + 보완 없음. 둘째 잘한 점은 집중 보완 가운데 정답률 높은 스킬이다
  const one = pickHighlights([skill("A", "집중 보완", 20, 2, 10, 1, 5), skill("B", "강점", 80, 8, 10, 4, 5), skill("C", "집중 보완", 40, 4, 10, 2, 5)]);
  assert.deepEqual(one, { strengths: [{ s: "s2", fill: false }, { s: "s3", fill: true }], weaknesses: [{ s: "s1", fill: false }] });
  assert.deepEqual(pickHighlights([{ title: "A", rate: null }]), { strengths: [], weaknesses: [] });
  // 같은 단계·같은 정답률이면 맞힌 문항 수 많은 순
  const ties = pickHighlights([skill("A", "보완", 50, 5, 10, 1, 4), skill("B", "보완", 50, 5, 10, 3, 4), skill("C", "집중 보완", 40, 4, 10, 2, 5)]);
  assert.deepEqual(ties.strengths.map(item => item.s), ["s2", "s1"]);
  // 보완할 점: 놓친 점수가 같으면 정답률 낮은 순, 그다음 스킬 순서
  const lost = pickHighlights([skill("A", "강점", 90, 9, 10, 4, 5), skill("B", "강점", 80, 8, 10, 4, 5),
    skill("C", "보완", 60, 6, 10, 3, 5), skill("D", "집중 보완", 40, 6, 10, 2, 5), skill("E", "보완", 60, 6, 10, 3, 5)]);
  assert.deepEqual(lost.weaknesses.map(item => item.s), ["s4", "s3"]);
});

test("요청에는 필요한 사실만 들어간다(이름·이메일·점수·소속·식별 키 없음)", () => {
  const { request, refs } = buildRequest(sample() as never, IDS, 1);
  const text = toText(request);
  assert.deepEqual([...refs], [["p01", "P_AAAA1111"], ["p02", "P_BBBB2222"], ["p03", "P_CCCC3333"]]);
  assert.equal(request.schema, "contoso-diag-request-v1");
  for (const sentinel of SENTINELS) assert.ok(!text.includes(sentinel), sentinel);
  assert.ok(!text.includes("\n"));
  assert.deepEqual(Object.keys(request), ["schema", "chunk", "attempt", "guide", "questions", "people"]);
  const first = request.people[0];
  assert.deepEqual(Object.keys(first), ["ref", "track", "grade", "next", "target", "prevYear", "highlights", "skills"]);
  assert.deepEqual([first.grade, first.next, first.target, first.prevYear], ["Basic", "Advanced", { grade: "Advanced", state: "next" }, "same"]);
  assert.equal(request.people[1].next, null);
  assert.deepEqual(request.people[2].target, { state: "none" });
  assert.deepEqual(first.skills.map((item: Obj) => item.outcome), ["all", "some", "none"]);
  assert.equal(request.people[2].skills[0].outcome, "some");
});

test("문항은 사람 사이에 공유되고 맞힘·놓침으로 나뉜다", () => {
  const { request } = buildRequest(sample() as never, IDS.slice(0, 2), 1);
  assert.equal(Object.keys(request.questions).length, 7);
  const s1 = request.people[0].skills[0];
  assert.equal(s1.right.length, 3);
  assert.deepEqual(s1.wrong, []);
  const s2 = request.people[0].skills[1];
  assert.deepEqual([s2.right.length, s2.wrong.length], [1, 1]);
  for (const ref of [...s1.right, ...s2.wrong]) assert.ok(ref in request.questions);
  assert.ok("S1" in request.guide.T);
  assert.ok(!("S2" in request.guide.T));
});

test("정본 JSON과 같은 글자: 키 순서·한 줄·한글 그대로", () => {
  const { request } = buildRequest(sample() as never, ["P_CCCC3333"], 3, 2);
  const text = toText(request);
  assert.ok(text.startsWith('{"schema":"contoso-diag-request-v1","chunk":3,"attempt":2,"guide":{"T":{"S1":'));
  assert.ok(text.includes('"target":{"state":"none"},"prevYear":null,"highlights":{"strengths":'));
  assert.ok(text.includes('"title":"문항 k1","explanation":"설명 k1"'));
});

// 정본(backend/diag_contract.py request --call-size 5)이 만든 요청과 글자까지 같다(ba11 11명 → 5·5·1명)
test("정본 요청 글과 바이트 단위로 같다(ba11, 호출당 5명)", () => {
  const normalized = JSON.parse(readFileSync(new URL("./fixtures/artifacts_parity/ba11/full.json", import.meta.url), "utf8")) as Obj;
  const ids = (normalized.candidates as Obj[]).map(item => item.id as string);
  for (let no = 1, start = 0; start < ids.length; no += 1, start += 5) {
    const golden = readFileSync(new URL(`./fixtures/diag_contract/ba11.call5.${String(no).padStart(3, "0")}.json`, import.meta.url), "utf8");
    assert.equal(toText(buildRequest(normalized as never, ids.slice(start, start + 5), no).request), golden, `호출 ${no}`);
  }
});

function assembler() {
  const normalized = sample();
  const { refs } = buildRequest(normalized as never, IDS, 1);
  const run = (response: unknown) => assemble(refs, parseResponse(JSON.stringify(response)), normalized as never);
  return { normalized, refs, run };
}

test("좋은 응답: id·제목·근거 키를 채우고 검증기를 통과한다", () => {
  const { normalized, refs, run } = assembler();
  const assembled = run(goodResponse(refs));
  assert.deepEqual(assembled.map(item => item.employeeId), IDS);
  assert.deepEqual(assembled[0].skills.map((item: Obj) => item.title), ["S1", "S2", "S3"]);
  assert.deepEqual(assembled[0].skills[0].evidenceQuestionKeys, ["k1", "k2", "k3"]);
  assert.deepEqual(Object.keys(assembled[0]), ["employeeId", "summary", "strengths", "weaknesses", "skills"]);
  assert.deepEqual(Object.keys(assembled[0].skills[0]), ["title", "comment", "evidenceQuestionKeys"]);
  validateDiagnostics(normalized, assembled);
  assert.deepEqual(retryProblems(refs, flaggedOf(normalized, assembled)), []);
});

test("응답 순서는 상관없다", () => {
  const { refs, run } = assembler();
  const response = goodResponse(refs);
  response.diagnostics.reverse();
  response.diagnostics[0].skills.reverse();
  assert.equal(run(response)[0].skills[0].title, "S1");
});

test("코드펜스 한 겹은 받고, 깨진 JSON은 RESPONSE_NOT_JSON", () => {
  const { refs } = assembler();
  const body = JSON.stringify(goodResponse(refs));
  assert.equal(((parseResponse("```json\n" + body + "\n```") as Obj).diagnostics as unknown[]).length, 3);
  for (const broken of [body.slice(0, 200), "", "죄송합니다", "```json\n" + body.slice(0, 200)]) {
    assert.throws(() => parseResponse(broken), (error: unknown) => error instanceof ContractError && error.code === "RESPONSE_NOT_JSON");
  }
});

test("모양 오류는 하드 실패(ContractError 코드)", () => {
  const { refs, run } = assembler();
  const rejected = (mutate: (response: Obj) => void, code: string) => {
    const response = goodResponse(refs);
    mutate(response);
    assert.throws(() => run(response), (error: unknown) => error instanceof ContractError && error.code === code, code);
  };
  rejected(r => r.diagnostics.pop(), "REF_MISMATCH");
  rejected(r => { r.diagnostics[0].ref = "p09"; }, "REF_MISMATCH");
  rejected(r => { r.diagnostics[1].extra = 1; }, "FIELD_SET");
  rejected(r => r.diagnostics[0].skills.pop(), "SKILL_REF_MISMATCH");
  rejected(r => { r.diagnostics[0].skills[0].s = "s9"; }, "SKILL_REF_MISMATCH");
  rejected(r => { r.diagnostics[0].skills[0].comment = null; }, "FIELD_TYPE");
  rejected(r => { r.diagnostics[0].strengths = ["가", "가", "가", "가", "가"]; }, "FIELD_TYPE");
  rejected(r => { r.diagnostics[0].summary = null; }, "FIELD_TYPE");
  rejected(r => { r.diagnostics = {}; }, "RESPONSE_SHAPE");
  rejected(r => { delete r.diagnostics; r.error = "INPUT_INVALID"; r.detail = "people 없음"; }, "AGENT_REPORTED_ERROR");
});

test("글 규칙 위반은 필드별 problems가 된다", () => {
  const { normalized, refs, run } = assembler();
  const response = goodResponse(refs);
  response.diagnostics[0].summary = "너무 짧은 글입니다.";
  response.diagnostics[0].skills[1].comment = prose(3, 135) + " 부족합니다.";
  response.diagnostics[2].strengths = [prose(2, 95)];
  const problems = retryProblems(refs, flaggedOf(normalized, run(response)));
  const found = new Set(problems.map(item => `${item.ref}|${item.field}|${item.code}`));
  assert.ok(found.has("p01|summary|LENGTH_RANGE"), [...found].join(","));
  assert.ok(found.has("p01|s2|FORBIDDEN_WORD"), [...found].join(","));
  assert.ok(found.has("p03|strengths|ITEM_COUNT"), [...found].join(","));
  assert.deepEqual([...new Set(problems.map(item => item.ref))].sort(), ["p01", "p03"]);
});

test("검수 전용 코드(HIGHLIGHT_NO_EVIDENCE)는 다시 쓸 problems에 넣지 않는다", () => {
  const refs = defaultRefs(["P_A", "P_B"]);
  const flagged = [
    { employeeId: "P_A", flags: [{ field: "strengths", code: "HIGHLIGHT_NO_EVIDENCE", message: "검수" }] },
    { employeeId: "P_B", flags: [{ field: "strengths", code: "HIGHLIGHT_NO_EVIDENCE", message: "검수" }, { field: "strengths", code: "HIGHLIGHT_OVERPRAISE", message: "과장" }] },
  ];
  assert.deepEqual(retryProblems(refs, flagged).map(item => [item.ref, item.code]), [["p02", "HIGHLIGHT_OVERPRAISE"]]);
});

test("다시 요청에는 걸린 사람과 그 사람의 이전 글만 들어간다", () => {
  const { normalized, refs, run } = assembler();
  const response = goodResponse(refs);
  response.diagnostics[2].weaknesses[0] = "취약한 영역입니다.";
  const assembled = run(response);
  const retry = buildRetryRequest(normalized as never, refs, assembled, flaggedOf(normalized, assembled), 1, 2);
  assert.ok(retry);
  assert.deepEqual([...retry.refs], [["p03", "P_CCCC3333"]]);
  assert.deepEqual(retry.request.people.map((item: Obj) => item.ref), ["p03"]);
  assert.equal(retry.request.attempt, 2);
  assert.deepEqual(retry.request.retry.previous.map((item: Obj) => item.ref), ["p03"]);
  assert.equal(retry.request.retry.previous[0].weaknesses[0], "취약한 영역입니다.");
  assert.ok(retry.request.retry.problems.every((item: Obj) => item.ref === "p03"));
  assert.ok(!JSON.stringify(retry.request).includes("evidenceQuestionKeys"));
  assert.equal(Object.keys(retry.request).at(-1), "retry");
  const clean = run(goodResponse(refs));
  assert.equal(buildRetryRequest(normalized as never, refs, clean, flaggedOf(normalized, clean), 1, 2), null);
});

test("저장 diag → 규약 출력 → 조립 왕복이 같다", () => {
  const { normalized, refs, run } = assembler();
  const assembled = run(goodResponse(refs));
  const byId = new Map<string, Obj>((normalized.candidates as Obj[]).map(item => [item.id, item]));
  const again = { diagnostics: assembled.map((item, offset) => toModelOutput(item, byId.get(item.employeeId) as Obj, `p${String(offset + 1).padStart(2, "0")}`)) };
  assert.deepEqual(run(again), assembled);
});

test("근거 키 순서는 계약이 아니다(나머지는 글자까지 같아야 한다)", () => {
  const { refs, run } = assembler();
  const assembled = run(goodResponse(refs));
  const shuffled = JSON.parse(JSON.stringify(assembled)) as Obj[];
  shuffled[0].skills[0].evidenceQuestionKeys.reverse();
  assert.ok(sameDiagnostics(assembled, shuffled));
  shuffled[0].summary += "요";
  assert.ok(!sameDiagnostics(assembled, shuffled));
});

test("defaultRefs는 p01부터 순서대로", () => {
  assert.deepEqual([...defaultRefs(["a", "b"])], [["p01", "a"], ["p02", "b"]]);
});

// 기록된 Python 결과(저장소 밖)가 있으면 그 diag를 규약 출력으로 줄였다 되돌려 같은지, 검증기를 통과하는지 본다
// 기록은 핵심 요약을 2개씩 채우고 서술형 부분 점수 스킬을 2~3문장으로 쓰던 때의 글이라, 그 뒤 바뀐 규칙의 코드는 보지 않는다
const RULES_AFTER_RECORDS = new Set(["ITEM_COUNT", "HIGHLIGHT_SKILL", "HIGHLIGHT_CONFLICT", "HIGHLIGHT_OVERPRAISE", "UNDETERMINED", "SENTENCE_COUNT"]);
test("기록된 diag 파일 왕복(기준 결과 폴더가 있을 때만)", { skip: !existsSync(BASELINE) }, () => {
  let people = 0;
  for (const folder of readdirSync(BASELINE, { withFileTypes: true }).filter(entry => entry.isDirectory())) {
    const dir = join(BASELINE, folder.name);
    const names = readdirSync(dir);
    const stems = [...new Set(names.filter(name => /\.diag\.p\d+\.json$/.test(name)).map(name => name.split(".diag")[0]))].sort();
    for (const stem of stems) {
      const read = (name: string) => JSON.parse(readFileSync(join(dir, name), "utf8")) as Obj;
      const diagFiles = names.filter(name => name.startsWith(`${stem}.diag.p`)).sort();
      const peopleFiles = names.filter(name => name.startsWith(`${stem}.people.p`)).sort();
      const stored = diagFiles.flatMap(name => read(name).diagnostics as Obj[]);
      const candidates = peopleFiles.flatMap(name => read(name).candidates as Obj[]);
      const diagnosticEvidence = peopleFiles.flatMap(name => read(name).diagnosticEvidence as Obj[]);
      const normalized = { completedStep: 3, candidates, diagnosticEvidence, runId: read(diagFiles[0]).runId };
      const byId = new Map<string, Obj>(candidates.map(item => [item.id, item]));
      const refs = defaultRefs(stored.map(item => item.employeeId));
      const response = { diagnostics: stored.map((item, offset) => toModelOutput(item, byId.get(item.employeeId) as Obj, `p${String(offset + 1).padStart(2, "0")}`)) };
      const again = assemble(refs, parseResponse(JSON.stringify(response)), normalized as never);
      assert.ok(sameDiagnostics(again, stored), `${folder.name}/${stem}: 왕복 불일치`);
      validateDiagnostics(normalized, again);
      assert.deepEqual(retryProblems(refs, flaggedOf(normalized, again)).filter(item => !RULES_AFTER_RECORDS.has(item.code)), [], `${folder.name}/${stem}: 검증 규칙 위반`);
      people += stored.length;
    }
  }
  assert.ok(people > 0);
});
