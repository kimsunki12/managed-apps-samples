import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { comparisonMatch, saveTextMessage, saveTextProblems, textCheckResults, type DraftText } from "../src/data/reviewPolicy.ts";

const draft = (patch: Partial<DraftText> = {}): DraftText => ({
  summary: "다음 단계로 가기 위해 핵심 스킬을 꾸준히 보완해 보세요.",
  strengths: ["문제를 구조화해 설명하는 힘이 좋습니다.", "근거를 들어 의견을 전달합니다."],
  weaknesses: ["세부 지표를 읽는 연습이 더 필요합니다.", "자료 정리 속도를 높여 보세요."],
  skills: [{ title: "데이터 분석", comment: "기본 개념은 이해하고 있어 응용 연습을 권합니다." }],
  ...patch,
});

test("검수 저장: 「우선순위」는 순위 비교가 아니므로 통과한다", () => {
  assert.deepEqual(saveTextProblems(draft({
    summary: "일의 우선순위를 함께 정리하면 더 빠르게 성장할 수 있습니다.",
    strengths: ["우선순위를 나누어 일정을 지켰습니다.", "업무 우선순위에 맞춰 근거를 설명합니다."],
    skills: [{ title: "데이터 분석", comment: "업무 우선순위에 맞춰 분석 범위를 정하는 힘이 있습니다." }],
  })), []);
});

test("검수 저장: 「순위」 단독 비교 · 상위/하위 숫자 · 평균 대비 · 외부 링크는 걸린 문장 이름과 글자를 알려 준다", () => {
  const cases: [Partial<DraftText>, string, string][] = [
    [{ summary: "같은 직급에서 순위가 높은 편입니다." }, "성장 가이드", "순위"],
    [{ strengths: ["전체 평균보다 높게 이해합니다.", "근거를 들어 의견을 전달합니다."] }, "잘한 점 1", "전체 평균"],
    [{ weaknesses: ["세부 지표를 읽는 연습이 필요합니다.", "상위 10% 수준을 목표로 하세요."] }, "보완할 점 2", "상위 1"],
    [{ skills: [{ title: "데이터 분석", comment: "평균 대비 낮아 연습이 필요합니다." }] }, "스킬 데이터 분석", "평균 대비"],
    [{ skills: [{ title: "데이터 분석", comment: "자세한 내용은 https://example.com 을 보세요." }] }, "스킬 데이터 분석", "https://"],
  ];
  for (const [patch, label, hit] of cases) {
    const problems = saveTextProblems(draft(patch));
    assert.equal(problems.length, 1, label);
    assert.equal(problems[0].label, label);
    assert.ok(problems[0].message.includes(`「${hit}」`), `${label}: ${problems[0].message}`);
  }
});

test("검수 저장: 글자 수 범위(5~1000자)는 느슨한 저장 한도로 그대로 막는다", () => {
  const short = saveTextProblems(draft({ summary: "좋음" }));
  assert.equal(short.length, 1);
  assert.match(short[0].message, /5~1000자[\s\S]*현재 2자/);
  const long = saveTextProblems(draft({ strengths: ["가".repeat(1001), "근거를 들어 의견을 전달합니다."] }));
  assert.equal(long.length, 1);
  assert.equal(long[0].label, "잘한 점 1");
  assert.deepEqual(saveTextProblems(draft({ summary: "가".repeat(1000) })), []);
});

test("검수 저장 문구: 사람 이름과 걸린 문장을 앞에 두고 3곳까지만 보여 준다", () => {
  assert.equal(saveTextMessage("김하나(P1)", []), null);
  const message = saveTextMessage("김하나(P1)", saveTextProblems(draft({
    summary: "순위가 높습니다.", strengths: ["상위 3명에 듭니다.", "하위 5% 입니다."], weaknesses: ["평균보다 낮습니다.", "백분위가 낮습니다."],
  })));
  assert.ok(message?.startsWith("김하나(P1)의 진단 문장을 저장하지 않았습니다."), message ?? "");
  assert.ok(message?.includes("성장 가이드") && message.includes("잘한 점 1") && message.includes("잘한 점 2"));
  assert.ok(message?.includes("외 2곳"));
  assert.ok(message?.endsWith("고친 뒤 다시 저장하세요."));
});

test("저장 검사와 문장 점검(fieldFlags)은 같은 비교 규칙 하나를 쓴다", () => {
  const sentences = [
    "일의 우선순위를 정리해 보세요.", "순위가 높습니다.", "전체 평균보다 높습니다.", "평균 대비 낮습니다.", "평균 이하입니다.",
    "상대 평가에서 앞섭니다.", "상위권입니다.", "하위권입니다.", "등수가 올랐습니다.", "백분위 90입니다.", "다른 응시자보다 낫습니다.",
    "https://example.com", "차근차근 쌓아 가고 있습니다.", "근거를 들어 설명하는 힘이 있습니다.",
  ];
  for (const sentence of sentences) {
    const flagged = textCheckResults(draft({ summary: sentence })).some(item => item.field === "summary" && item.code === "COMPARISON");
    assert.equal(comparisonMatch(sentence) !== null, flagged, sentence);
    const blocked = saveTextProblems(draft({ summary: sentence })).some(p => p.label === "성장 가이드" && p.message.includes("비교·순위·외부 링크"));
    assert.equal(blocked, flagged, sentence);
  }
});

test("saveReview에는 자체 금지어 식을 두지 않고 reviewPolicy 검사만 쓴다", () => {
  const source = readFileSync(new URL("../src/data/sharepoint.ts", import.meta.url), "utf8");
  assert.match(source, /import \{[^}]*saveTextMessage[^}]*saveTextProblems[^}]*\} from "\.\/reviewPolicy"/);
  assert.doesNotMatch(source, /평균보다\|순위\|등수/);
  assert.doesNotMatch(source, /value\.length < 5/);
  const save = source.slice(source.indexOf("export async function saveReview"), source.indexOf("export async function finalizeReview"));
  assert.match(save, /saveTextProblems\(/);
  assert.match(save, /saveTextMessage\(`\$\{candidate\.name\}\(\$\{candidate\.id\}\)`/);
});
