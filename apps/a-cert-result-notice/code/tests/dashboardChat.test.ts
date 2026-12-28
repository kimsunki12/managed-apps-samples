// 결과 대시보드 「AI 질문」(J40 · J74): 집계 JSON 허용 필드 · 화면과 같은 숫자 · 개인정보 차단 · 숫자 검사 · 응답기(고정 · SharePoint 큐) · 패널 · Agent 정의
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { DEFAULT_CANDIDATES, INITIAL_BATCHES } from "../src/data/store.ts";
import { answerBlocks, answerPlainText } from "../src/domain/chatAnswerText.ts";
import { applyFilter, pct, statOf } from "../src/domain/dashboard/aggregate.ts";
import { defaultFilter, type DashFilter, type FieldLevel, type MemberRow } from "../src/domain/dashboard/contract.ts";
import { buildDashData } from "../src/domain/dashboard/memberRows.ts";
import { UNASSIGNED_ORG } from "../src/domain/dashboard/orgMapping.ts";
import { yearView } from "../src/domain/dashboard/years.ts";
import { pctText } from "../src/domain/dashboardModel.ts";
import {
  CHAT_FACTS_SCHEMA, EXAMPLE_QUESTIONS, MIN_CELL, OTHERS_LABEL, REFUSAL, SMALL_SCOPE_TEXT, UNAVAILABLE_TEXT, ChatTimeoutError, answerByRules, askChat, buildChatFacts, buildChatPrompt,
  chatScopeLabel, chatScopeOf, ruleBasedResponder, screenQuestion, uncitedNumbers, type ChatFacts, type ChatRequest, type ChatResponder,
} from "../src/domain/dashboardChat.ts";
import { CHAT_LIST, CHAT_POLL_MS, CHAT_TIMEOUT_MS, MAX_FACTS_CHARS, QueueUnavailableError, createQueueResponder, type ChatHttp, type Row } from "../src/data/chatQueue.ts";
import { crowdWithIdentity, member, type MemberOpt } from "./support/dashMember.ts";

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const row = (o: MemberOpt = {}): MemberRow => member({ std: "Java", division: "가 담당", team: "가팀", ...o });
const many = (n: number, o: MemberOpt = {}) => Array.from({ length: n }, () => row(o));
const filterOf = (o: Partial<DashFilter> = {}): DashFilter => ({ ...defaultFilter(2026), level: "std", ...o });
const facts = (rows: MemberRow[], level: FieldLevel = "std") => buildChatFacts(rows, chatScopeOf(filterOf({ level })));
/** 시연용 샘플 후보(이름 · 이메일 있음)를 새 대시보드 1인 1행으로 만든다 */
function sampleMembers(): readonly MemberRow[] {
  const batches = INITIAL_BATCHES.filter((b) => DEFAULT_CANDIDATES[b.id]);
  const year = batches[0].year;
  const takers = batches.filter((b) => b.year === year).flatMap((batch) => DEFAULT_CANDIDATES[batch.id].map((candidate) => ({ candidate, batch })));
  return yearView(buildDashData([{ year, takers, notTaken: [] }]), year).rows;
}
const secretsOf = (rows: readonly MemberRow[]) =>
  rows.flatMap((r) => [r.name, r.email, r.email.split("@")[0], r.empNo]).filter((v) => v.length >= 3);

// ── 집계 JSON ──

test("집계 JSON은 허용 필드만 담는다 (새 대시보드 기준 v2)", () => {
  const f = facts(crowdWithIdentity(300));
  assert.deepEqual(Object.keys(f).sort(), ["byField", "byOrg", "byRank", "fieldLevel", "gradeCutoffs", "minCell", "notes", "schema", "source", "total"]);
  const keys = ["acquireRate", "acquireRateOfAttended", "acquired", "attendRate", "attended", "grades", "maxScore", "minScore", "name", "targetMet", "targetRate", "targets"];
  for (const g of [f.total, ...f.byField, ...f.byRank, ...f.byOrg]) {
    assert.deepEqual(Object.keys(g).filter((k) => k !== "merged").sort(), keys);
    assert.deepEqual(Object.keys(g.grades), ["Expert", "Advanced", "Basic", "무등급", "미응시"]);
  }
  assert.equal(f.schema, CHAT_FACTS_SCHEMA);
  assert.equal(CHAT_FACTS_SCHEMA, "dashboard-facts-v2");
});

test("숫자는 화면 요약 줄과 같다: 같은 rows(연도 · 층위 · 기술분야 · 담당 · 팀 필터)를 같은 statOf · 같은 % 반올림으로 센다", () => {
  const all = crowdWithIdentity(240);
  const filters: DashFilter[] = [
    filterOf(), filterOf({ level: "notice" }), filterOf({ field: "Java" }), filterOf({ level: "notice", field: "SW(SE)" }),
    filterOf({ division: "나 담당" }), filterOf({ division: "나 담당", team: "나 담당 A팀" }), filterOf({ field: "Cloud", division: "가 담당" }),
  ];
  for (const filter of filters) {
    const rows = applyFilter(all, filter);
    const stat = statOf(rows);
    const f = buildChatFacts(rows, chatScopeOf(filter));
    const label = JSON.stringify(filter);
    assert.equal(f.total.targets, stat.target, label);
    assert.equal(f.total.attended, stat.attended, label);
    assert.equal(f.total.acquired, stat.acquired, label);
    assert.equal(f.total.targetMet, stat.targetMet, label);
    assert.equal(f.total.grades.미응시, stat.notAttended, label);
    assert.equal(pctText(f.total.attendRate), pct(stat.attendRate), label);
    assert.equal(pctText(f.total.acquireRate), pct(stat.acquireRate), label);
    assert.equal(pctText(f.total.acquireRateOfAttended), pct(stat.acquireRateOfAttended), label);
    assert.equal(pctText(f.total.targetRate), pct(stat.targetRate), label);
    // 요약 줄 앞부분과 같은 범위 이름
    const scopeText = filter.division === null && filter.team === null ? "전사" : filter.team !== null ? `${filter.division} · ${filter.team}` : filter.division;
    assert.equal(f.source, `2026년 · 조직 ${scopeText} · 기술분야 ${filter.field ?? (filter.level === "std" ? "전체 27개 표준명" : "전체 16개 분야")}`, label);
    // 칸을 나눠도 전체와 같은 사람을 센다
    for (const list of [f.byField, f.byRank, f.byOrg]) assert.equal(list.reduce((n, g) => n + g.targets, 0), stat.target, label);
  }
});

test("범위: 전사면 담당별, 담당을 고르면 팀별로 묶고, 조직 필터를 숨긴 화면(③)은 전사로 본다", () => {
  const all = crowdWithIdentity(240);
  const whole = buildChatFacts(applyFilter(all, filterOf()), chatScopeOf(filterOf()));
  assert.deepEqual(whole.byOrg.map((g) => g.name).sort(), ["가 담당", "나 담당", "다 담당"]);
  const div = filterOf({ division: "나 담당" });
  const byTeam = buildChatFacts(applyFilter(all, div), chatScopeOf(div));
  assert.deepEqual(byTeam.byOrg.map((g) => g.name).sort(), ["나 담당 A팀", "나 담당 B팀"]);
  const hidden = chatScopeOf(div, true);
  assert.equal(hidden.org, "전사");
  assert.equal(hidden.orgUnit, "division");
  assert.equal(chatScopeLabel(hidden), "2026년 · 조직 전사 · 기술분야 전체 27개 표준명");
  // 담당이 빈 행은 「소속 미지정」 칸으로 맨 끝에 센다
  const f = facts([...many(6, { division: "" }), ...many(6, { division: "가 담당" })]);
  assert.deepEqual(f.byOrg.map((g) => g.name), ["가 담당", UNASSIGNED_ORG]);
});

test("27개 표준명 층위는 표준명이 정해지지 않은 미응시자를 빼고 센다 (화면 inLevel과 같다)", () => {
  const rows = [...many(6), ...Array.from({ length: 3 }, () => member({ attended: false, inStdLevel: false }))];
  assert.equal(facts(rows, "std").total.targets, 6);
  assert.equal(facts(rows, "notice").total.targets, 9);
});

test("소규모 칸은 합치고 합산 칸도 작으면 더 합쳐 한 사람이 드러나지 않는다", () => {
  const rows = [...many(8, { division: "큰 담당" }), ...many(2, { division: "작은 담당" }), ...many(1, { division: "하나 담당" }), ...many(6, { division: "중간 담당" })];
  const f = facts(rows);
  const names = f.byOrg.map((g) => g.name);
  assert.ok(!names.includes("작은 담당") && !names.includes("하나 담당"));
  const others = f.byOrg.find((g) => g.name === OTHERS_LABEL)!;
  assert.ok(others.targets >= MIN_CELL);
  assert.ok(f.byOrg.every((g) => g.targets >= MIN_CELL));
  assert.equal(f.byOrg.reduce((n, g) => n + g.targets, 0), rows.length);
  // 합산 칸이 3명뿐이면 가장 작은 보이는 칸(중간 담당 6명)을 더 넣어 9명이 된다
  assert.equal(others.targets, 2 + 1 + 6);
  assert.ok(!names.includes("중간 담당"));
});

test("응시자가 5명 미만인 칸은 최저 · 최고점을 비운다", () => {
  const rows = [...many(6, { std: "Java", attended: false }), row({ score: 41.2 }), row({ score: 99.9 }), ...many(5, { std: "Python", score: 60 })];
  const f = facts(rows);
  const java = f.byField.find((g) => g.name === "Java")!;
  assert.equal(java.attended, 2);
  assert.equal(java.minScore, null);
  assert.equal(java.maxScore, null);
  assert.doesNotMatch(JSON.stringify(f.byField), /41\.2|99\.9/);
  assert.equal(f.byField.find((g) => g.name === "Python")!.minScore, 60);
});

test("칸 이름 · 범위 이름에 이메일이 섞여 있어도 밖으로 나가지 않는다", () => {
  assert.doesNotMatch(JSON.stringify(facts(many(6, { division: "kim@corp.test" }))), /@/);
  const filter = filterOf({ division: "kim@corp.test" });
  const f = buildChatFacts(many(6, { division: "kim@corp.test" }), chatScopeOf(filter));
  assert.doesNotMatch(JSON.stringify(f) + buildChatPrompt(f, "요약"), /@/);
});

// ── 개인정보 차단 ──

test("1인 1행의 이름 · 이메일 · 사번이 집계 JSON과 프롬프트에 없다 (샘플 후보 · 가상 인물, 두 층위, 조직 필터)", () => {
  const sample = sampleMembers();
  assert.ok(sample.length >= MIN_CELL && sample.every((r) => r.name && r.email), "샘플 행에 이름 · 이메일이 있어야 시험이 된다");
  const crowd = crowdWithIdentity(120);
  for (const [rows, filters] of [[sample, [filterOf(), filterOf({ level: "notice" })]], [crowd, [filterOf(), filterOf({ level: "notice" }), filterOf({ division: "가 담당" })]]] as const) {
    for (const filter of filters) {
      const scoped = applyFilter(rows, filter);
      const f = buildChatFacts(scoped, chatScopeOf(filter));
      const out = JSON.stringify(f) + buildChatPrompt(f, "이번 회차 요약해줘");
      assert.doesNotMatch(out, /@/);
      for (const secret of secretsOf(scoped)) assert.ok(!out.includes(secret), `${secret}가 프롬프트에 있다`);
    }
  }
});

test("응답기가 받는 요청에도 이름 · 이메일 · 사번이 없다 (askChat이 응답기에 넘기는 것)", async () => {
  const rows = crowdWithIdentity(60);
  const f = facts(rows, "notice");
  let seen: ChatRequest | undefined;
  const spy: ChatResponder = { id: "spy", label: "spy", answer: async (r) => { seen = r; return { kind: "answer", text: "ok" }; } };
  await askChat(spy, "이번 회차 요약해줘", f);
  const sent = JSON.stringify(seen);
  assert.ok(seen);
  for (const s of secretsOf(rows)) assert.ok(!sent.includes(s), s);
});

test("대상이 5명 미만인 범위는 응답기에 보내지 않는다 (합칠 칸이 없어 한 사람이 드러나므로)", async () => {
  let called = 0;
  const spy: ChatResponder = { id: "spy", label: "spy", answer: async () => { called++; return { kind: "answer", text: "x" }; } };
  const a = await askChat(spy, "이번 회차 요약해줘", facts(many(MIN_CELL - 1)));
  assert.equal(a.kind, "refused");
  assert.equal(a.text, SMALL_SCOPE_TEXT);
  assert.equal(called, 0);
  assert.equal((await askChat(spy, "이번 회차 요약해줘", facts(many(MIN_CELL)))).kind, "answer");
  assert.equal(called, 1);
});

test("개인을 묻는 질문은 응답기에 보내지 않고 거절한다", async () => {
  let called = 0;
  const spy: ChatResponder = { id: "spy", label: "spy", answer: async () => { called++; return { kind: "answer", text: "x" }; } };
  const f = facts(many(6));
  const personal = [
    "김철수 점수 알려줘", "점수가 가장 높은 사람 누구야", "kim@corp.test 결과", "이름 목록 보여줘", "사번 12345 등급은?", "홍길동님 합격했어?",
    "홍길동님 결과 알려줘", "이메일 kim@corp.test 점수 알려줘", "응시자 이름 알려줘", "합격자 이름 목록", "취득한 사람들 이름", "3명의 이름",
    "이름별 점수 보여줘", "이름 알려줘", "이상민 점수 알려줘", "김지은의 등급은?", "구성원별 이름",
  ];
  for (const q of personal) {
    const a = await askChat(spy, q, f);
    assert.equal(a.kind, "refused", q);
    assert.equal(a.text, REFUSAL);
  }
  assert.equal(called, 0);
  assert.equal(screenQuestion("분야별 등급 분포는?").ok, true);
  for (const q of ["전체 등급 분포 알려줘", "조직별 등급 분포는?", "신청자 결과 요약", "기술분야 취득율이 높은 곳", "이번 회차 응시율은?", "직급별 점수 범위"]) assert.equal(screenQuestion(q).ok, true, q);
  for (const q of EXAMPLE_QUESTIONS) assert.equal(screenQuestion(q).ok, true, q);
});

test("흔한 집계 낱말(인원 · 응시율 · 취득률 · 이름)은 개인 조회로 오판하지 않는다 (CDX c6a1c31에서 거절됐던 질문)", async () => {
  let called = 0;
  const spy: ChatResponder = { id: "spy", label: "spy", answer: async () => { called++; return { kind: "answer", text: "x" }; } };
  const f = facts(many(6));
  // 「인원과」가 성씨 「인」으로 시작하는 세 글자라 이름 + 응시로 보였고, 「이름」은 낱말만 들어가도 거절됐다
  const misjudged = ["전체 대상, 응시, 취득 인원과 응시율, 취득률을 숫자로 알려줘", "모델 이름 알려줘"];
  for (const q of [...misjudged, ...EXAMPLE_QUESTIONS]) assert.equal((await askChat(spy, q, f)).kind, "answer", q);
  assert.equal(called, misjudged.length + EXAMPLE_QUESTIONS.length, "모두 응답기에 보냈다");
  for (const q of [
    "AI 모델 이름이 뭐야?", "취득률이 가장 높은 분야 이름은?", "조직 이름과 응시율 알려줘", "팀의 이름과 결과", "담당 이름별 취득률",
    "인원은 응시 몇 명이야?", "인원수와 응시율", "전체의 응시율과 취득률", "조직은 응시율이 어때?", "이상 등급 결과",
  ]) assert.equal(screenQuestion(q).ok, true, q);
});

// ── 숫자 검사 ──

test("답 속 숫자가 집계에 없으면 경고한다", async () => {
  const f = facts([...many(6), ...many(4, { attended: false })]);
  assert.deepEqual(uncitedNumbers("대상 10명 중 응시 6명입니다", f), []);
  assert.deepEqual(uncitedNumbers("대상 77명입니다", f), ["77"]);
  const liar: ChatResponder = { id: "liar", label: "liar", answer: async () => ({ kind: "answer", text: "응시 6명, 취득 999명" }) };
  const a = await askChat(liar, "요약", f);
  assert.equal(a.kind, "answer");
  assert.match(a.warnings.join(" "), /999/);
  const honest: ChatResponder = { id: "h", label: "h", answer: async () => ({ kind: "answer", text: "응시 6명" }) };
  assert.deepEqual((await askChat(honest, "요약", f)).warnings, []);
});

// ── 답 글 그리기 (마크다운) ──

/** CDX c6a1c31 라이브 답(가짜 표본과 같은 모양): 굵게 · 목록 기호가 화면에 그대로 보였다 */
const CDX_ANSWER = "2027년 조직 모의하위 ERP 분야의 집계는 다음과 같습니다.\n\n- **대상**: 7명\n- **응시**: 6명 (응시율 85.7%)\n- **취득**: 4명 (전체 대비 취득률 57.1%, 응시자 대비 취득률 66.6%)\n\n등급 분포는 Expert 2명, Advanced 1명, Basic 1명, 무등급 2명, 미응시 1명입니다.";

test("답의 마크다운: 굵게 · 목록 · 줄바꿈만 조각으로 나누고 그 밖의 기호는 지운다", () => {
  const plain = (text: string) => ({ text, bold: false });
  assert.deepEqual(answerBlocks(CDX_ANSWER), [
    { kind: "lines", lines: [[plain("2027년 조직 모의하위 ERP 분야의 집계는 다음과 같습니다.")]] },
    { kind: "list", items: [
      [{ text: "대상", bold: true }, plain(": 7명")],
      [{ text: "응시", bold: true }, plain(": 6명 (응시율 85.7%)")],
      [{ text: "취득", bold: true }, plain(": 4명 (전체 대비 취득률 57.1%, 응시자 대비 취득률 66.6%)")],
    ] },
    { kind: "lines", lines: [[plain("등급 분포는 Expert 2명, Advanced 1명, Basic 1명, 무등급 2명, 미응시 1명입니다.")]] },
  ]);
  assert.deepEqual(answerBlocks("첫 줄\n둘째 줄"), [{ kind: "lines", lines: [[plain("첫 줄")], [plain("둘째 줄")]] }], "줄바꿈");
  assert.deepEqual(answerBlocks("* 가\n• 나"), [{ kind: "list", items: [[plain("가")], [plain("나")]] }], "「* 」 「• 」 목록");
  assert.equal(
    answerPlainText("## 요약\n| 분야 | 대상 |\n|---|---:|\n| ERP | 7 |\n---\n`코드` ~~줄~~ [링크](http://x.test) *기울임* _밑줄_ \\*별\\* **짝없음"),
    "요약\n분야 · 대상\nERP · 7\n코드 줄 링크 기울임 밑줄 별 짝없음",
    "제목 · 표 · 가로줄 · 코드 · 취소선 · 링크 · 기울임 기호는 지우고 글자만 남긴다",
  );
  assert.doesNotMatch(answerPlainText(CDX_ANSWER), /\*|^- /m);
  for (const text of [UNAVAILABLE_TEXT, REFUSAL, SMALL_SCOPE_TEXT, "-5%p 줄었습니다 (전년 대비)"]) assert.equal(answerPlainText(text), text, "기호 없는 글은 그대로");
  assert.deepEqual(answerBlocks("<b>굵게</b> <img src=x onerror=alert(1)>"), [{ kind: "lines", lines: [[plain("<b>굵게</b> <img src=x onerror=alert(1)>")]] }], "HTML은 해석하지 않고 글자로 둔다");
});

test("숫자 경고는 기호를 지운 글로 검사해도 지금과 같은 결과다", async () => {
  const f = facts([...many(6), ...many(4, { attended: false })]);
  const samples = [
    CDX_ANSWER, "- **대상**: 10명\n- **응시**: 6명", "**대상 77명**, 응시 6명", "1. **취득** 999명\n2. 응시 6명",
    "| 대상 | 응시 |\n|---|---|\n| 10 | 6 |", "### 요약\n> 대상 10명 중 **응시 6명**", "- 응시 *6*명, 취득 `55`명\n---\n대상 10명",
  ];
  for (const text of samples) assert.deepEqual(uncitedNumbers(answerPlainText(text), f), uncitedNumbers(text, f), text);
  assert.deepEqual(uncitedNumbers(answerPlainText("**대상 77명**, 응시 6명"), f), ["77"]);
  const md: ChatResponder = { id: "md", label: "md", answer: async () => ({ kind: "answer", text: "- **대상**: 10명\n- **취득**: **999**명" }) };
  const a = await askChat(md, "요약", f);
  assert.equal(a.text, "- **대상**: 10명\n- **취득**: **999**명", "원문은 그대로 두고 패널이 그린다");
  assert.deepEqual(a.warnings, ["집계에 없는 숫자가 답에 있습니다: 999 — 화면 집계와 대조해 확인하세요."]);
});

/** DashboardChat.tsx를 그대로 변환해 서버 렌더링한다 (CSS는 빈 값). tests/vibeYear.test.ts의 결과지 렌더링과 같은 방식 */
function loadPanelModule(): Record<string, unknown> {
  const require = createRequire(import.meta.url);
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const cache = new Map<string, { exports: Record<string, unknown> }>();
  const load = (file: string): Record<string, unknown> => {
    const hit = cache.get(file);
    if (hit) return hit.exports;
    const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), { fileName: file, compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } });
    const module = { exports: {} as Record<string, unknown> };
    cache.set(file, module);
    const localRequire = (spec: string): unknown => {
      if (spec.endsWith(".css")) return {};
      if (!spec.startsWith(".")) return require(spec);
      const base = resolve(dirname(file), spec);
      if (spec.endsWith(".json")) return require(base);
      const path = [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")].find((p) => /\.tsx?$/.test(p) && existsSync(p));
      assert.ok(path, `${spec} (${file})`);
      return load(path);
    };
    vm.runInThisContext(`(function (exports, require, module) {${outputText}\n})`)(module.exports, localRequire, module);
    return module.exports;
  };
  return load(resolve(root, "src/components/dashboard/DashboardChat.tsx"));
}

test("패널은 답을 텍스트 노드로 그린다: 굵게는 <strong>, 목록은 <ul><li>, 줄바꿈은 <br>, HTML 글자는 그대로 이스케이프", () => {
  const require = createRequire(import.meta.url);
  const { renderToStaticMarkup } = require("react-dom/server") as typeof import("react-dom/server");
  const { createElement } = require("react") as typeof import("react");
  const AnswerText = loadPanelModule().AnswerText as (props: { text: string }) => unknown;
  const html = (text: string) => renderToStaticMarkup(createElement(AnswerText as never, { text }));
  assert.equal(html(CDX_ANSWER),
    "<p>2027년 조직 모의하위 ERP 분야의 집계는 다음과 같습니다.</p>"
    + "<ul><li><strong>대상</strong>: 7명</li><li><strong>응시</strong>: 6명 (응시율 85.7%)</li><li><strong>취득</strong>: 4명 (전체 대비 취득률 57.1%, 응시자 대비 취득률 66.6%)</li></ul>"
    + "<p>등급 분포는 Expert 2명, Advanced 1명, Basic 1명, 무등급 2명, 미응시 1명입니다.</p>");
  assert.equal(html("첫 줄\n**둘째** 줄"), "<p>첫 줄<br/><strong>둘째</strong> 줄</p>");
  const hostile = html("<img src=x onerror=alert(1)> **굵게** <script>alert(1)</script>");
  assert.doesNotMatch(hostile, /<img|<script/);
  assert.match(hostile, /&lt;img src=x onerror=alert\(1\)&gt; <strong>굵게<\/strong> &lt;script&gt;/);
  assert.equal(html(UNAVAILABLE_TEXT), `<p>${UNAVAILABLE_TEXT}</p>`);
});

test("고정 응답기(가짜 응답기)는 예시 질문에 집계 숫자만 인용한다", async () => {
  for (const level of ["notice", "std"] as const) {
    const f = facts(crowdWithIdentity(400), level);
    for (const q of EXAMPLE_QUESTIONS) {
      const a = await askChat(ruleBasedResponder, q, f);
      assert.equal(a.kind, "answer", q);
      assert.deepEqual(a.warnings, [], `${q}: ${a.text}`);
    }
    assert.equal(answerByRules("작년 대비 추이는?", f).kind, "unknown");
    assert.equal(answerByRules("왜 낮아?", f).kind, "unknown");
  }
});

test("응답기가 던지면 쉬운 한국어 한 줄(원문 오류 없음), 시간 초과면 timeout으로 보여 준다", async () => {
  const f = facts(many(6));
  const broken: ChatResponder = { id: "b", label: "b", answer: async () => { throw new Error("SharePoint: List 'CONTOSO_ChatRequests' does not exist (404)"); } };
  const e = await askChat(broken, "요약", f);
  assert.equal(e.kind, "error");
  assert.equal(e.text, UNAVAILABLE_TEXT);
  assert.equal(UNAVAILABLE_TEXT, "지금은 답변할 수 없습니다. 잠시 뒤 다시 시도해 주세요.");
  assert.doesNotMatch(e.text, /[A-Za-z]|404/);
  const slow: ChatResponder = { id: "s", label: "s", answer: async () => { throw new ChatTimeoutError(180_000); } };
  const t = await askChat(slow, "요약", f);
  assert.equal(t.kind, "timeout");
  assert.match(t.text, /180초/);
  assert.doesNotMatch(t.text, /[A-Za-z]/);
});

// ── SharePoint 큐 응답기 ──

class FakeSp {
  rows: (Row & { Id: number })[] = [];
  gets = 0;
  posts: Row[] = [];
  clock = 0;
  /** n번째 읽기에서 행을 바꾼다 */
  onGet?: (n: number, row: Row & { Id: number }) => void;
  failGets = 0;
  http: ChatHttp = async (req) => {
    assert.match(req.uri, new RegExp(`getbytitle\\('${CHAT_LIST}'\\)/items`));
    if (req.method === "POST") {
      const body = JSON.parse(req.body ?? "{}") as Row;
      this.posts.push(body);
      this.rows.push({ ...body, Id: this.rows.length + 1 });
      return {};
    }
    this.gets++;
    if (this.failGets > 0) { this.failGets--; throw new Error("네트워크"); }
    const title = decodeURIComponent(/\$filter=([^&]*)/.exec(req.uri)![1]).match(/Title eq '(.*)'/)![1];
    const hit = this.rows.filter((r) => r.Title === title);
    if (hit[0]) this.onGet?.(this.gets, hit[0]);
    return { value: hit };
  };
  sleeps: number[] = [];
  sleep = async (ms: number) => { this.sleeps.push(ms); this.clock += ms; };
  now = () => this.clock;
}
const queued = (sp: FakeSp, extra: Record<string, unknown> = {}) => createQueueResponder({ http: sp.http, sleep: sp.sleep, now: sp.now, newId: () => "REQ-1", ...extra });
const request = (question = "요약해줘", f: ChatFacts = facts(many(6))): ChatRequest => ({ question, facts: f, prompt: buildChatPrompt(f, question) });

test("큐: 질문과 집계 JSON만 목록에 쓰고 5초 간격으로 읽어 답을 돌려준다", async () => {
  const sp = new FakeSp();
  sp.onGet = (n, r) => { if (n === 3) Object.assign(r, { Status: "Answered", Answer: "응시 6명입니다." }); };
  const f = facts(many(6));
  const reply = await queued(sp).answer(request("요약해줘", f));
  assert.deepEqual(reply, { kind: "answer", text: "응시 6명입니다." });
  assert.equal(sp.posts.length, 1);
  assert.deepEqual(Object.keys(sp.posts[0]).sort(), ["FactsJSON", "Question", "Status", "Title"]);
  assert.equal(sp.posts[0].Status, "Queued");
  assert.equal(sp.posts[0].Title, "REQ-1");
  assert.equal(sp.posts[0].FactsJSON, JSON.stringify(f));
  assert.deepEqual(sp.sleeps, [CHAT_POLL_MS, CHAT_POLL_MS, CHAT_POLL_MS]);
  assert.equal(CHAT_POLL_MS, 10000);
});

test("큐: 「이 화면 집계로는 알 수 없음」 답은 unknown으로 구분한다", async () => {
  const sp = new FakeSp();
  sp.onGet = (_, r) => Object.assign(r, { Status: "Answered", Answer: "이 화면 집계로는 알 수 없음" });
  assert.equal((await queued(sp).answer(request())).kind, "unknown");
});

test("큐: 시간이 지나도 답이 없으면 ChatTimeoutError", async () => {
  const sp = new FakeSp();
  await assert.rejects(queued(sp).answer(request()), (e: unknown) => e instanceof ChatTimeoutError && e.waitedMs >= CHAT_TIMEOUT_MS);
  assert.equal(sp.gets, CHAT_TIMEOUT_MS / CHAT_POLL_MS);
  const a = await askChat(queued(new FakeSp(), { timeoutMs: 10_000 }), "요약", facts(many(6)));
  assert.equal(a.kind, "timeout");
});

test("큐: 흐름이 Failed로 적으면 오류, 읽기가 한두 번 실패해도 계속 기다린다", async () => {
  const failed = new FakeSp();
  failed.onGet = (_, r) => Object.assign(r, { Status: "Failed", ChatError: "Agent 오류" });
  await assert.rejects(queued(failed).answer(request()), /Agent 오류/);

  const flaky = new FakeSp();
  flaky.failGets = 2;
  flaky.onGet = (_, r) => Object.assign(r, { Status: "Answered", Answer: "응시 6명" });
  assert.equal((await queued(flaky).answer(request())).text, "응시 6명");

  const down = new FakeSp();
  down.failGets = 99;
  await assert.rejects(queued(down).answer(request()), /네트워크/);
  assert.equal(down.gets, 3);
});

test("큐: 집계 JSON 형식이 아니거나 너무 크면 쓰지 않는다", async () => {
  const sp = new FakeSp();
  const f = facts(many(6));
  await assert.rejects(queued(sp).answer(request("요약", { ...f, schema: "x" } as unknown as ChatFacts)), /형식/);
  const big = { ...f, notes: ["가".repeat(MAX_FACTS_CHARS)] };
  await assert.rejects(queued(sp).answer(request("요약", big)), /너무 커서/);
  assert.equal(sp.posts.length, 0);
});

test("큐에 쓰는 내용에도 이름 · 이메일 · 사번이 없다", async () => {
  const rows = [...sampleMembers(), ...crowdWithIdentity(60)];
  const f = facts(rows, "notice");
  const sp = new FakeSp();
  sp.onGet = (_, r) => Object.assign(r, { Status: "Answered", Answer: "ok" });
  await askChat(queued(sp), "이번 회차 요약해줘", f);
  const written = JSON.stringify(sp.posts);
  assert.equal(sp.posts.length, 1);
  for (const s of secretsOf(rows)) assert.ok(!written.includes(s), s);
});

test("큐: 목록이 없으면(404) 한 번만 써 보고 목록을 만들거나 다시 쓰지 않는다", async () => {
  const calls: { method: string; uri: string }[] = [];
  const missing: ChatHttp = async (req) => {
    calls.push({ method: req.method, uri: req.uri });
    throw new Error(`SharePoint: List '${CHAT_LIST}' does not exist at site with URL 'https://example.sharepoint.com/sites/x'. (404)`);
  };
  const responder = createQueueResponder({ http: missing, sleep: async () => {}, now: () => 0, newId: () => "REQ-1" });
  await assert.rejects(responder.answer(request()), QueueUnavailableError);
  assert.deepEqual(calls, [{ method: "POST", uri: `_api/web/lists/getbytitle('${CHAT_LIST}')/items` }]);
  const a = await askChat(responder, "요약해줘", facts(many(6)));
  assert.equal(a.kind, "error");
  assert.equal(a.text, UNAVAILABLE_TEXT);
});

// ── 화면 연결과 정의 파일 (.tsx는 노드에서 못 읽으므로 글로 확인) ──

test("화면: 「AI 질문」 패널을 새 대시보드 셸에 다시 붙였다 — 모든 화면 · 모든 사용자에게, 요약 줄과 같은 rows · 범위로 (J74)", () => {
  assert.ok(!existsSync(new URL("../src/components/DashboardChat.tsx", import.meta.url)), "예전 자리의 패널은 없다");
  assert.ok(!existsSync(new URL("../src/components/ResultDashboard.tsx", import.meta.url)));
  const shell = read("src/components/dashboard/DashboardShell.tsx");
  // 조건 없이(관리자 여부 · 화면 종류와 관계없이) 셸에 한 번 그린다
  assert.match(shell, /\n\s*<DashboardChat key=\{chatScopeLabel\(chatScope\)\} rows=\{rows\} scope=\{chatScope\} responder=\{chatResponder\}/);
  assert.match(shell, /chatResponder = liveChatResponder/);
  assert.match(shell, /const chatScope = useMemo\(\(\) => chatScopeOf\(filter, hidesOrg\)/);
  assert.match(shell, /const rows = useMemo\(\(\) => applyFilter\(view\.rows, filter, \{ org: hidesOrg \}\)/, "요약 줄과 같은 rows");
  const panel = read("src/components/dashboard/DashboardChat.tsx");
  assert.match(panel, /buildChatFacts\(rows, scope\)/);
  assert.match(panel, /askChat\(responder, question, facts\)/);
  assert.match(panel, /<span aria-hidden="true">💬<\/span> AI 질문<\/button>/);
  assert.match(panel, /근거 범위: \{facts\.source\}/);
  assert.match(panel, /<AnswerText text=\{m\.answer\.text\} \/>/, "답은 굵게 · 목록 · 줄바꿈만 그리는 AnswerText로");
  assert.doesNotMatch(panel, /dangerouslySetInnerHTML|innerHTML/, "답 글을 HTML로 넣지 않는다");
  assert.doesNotMatch(panel, /\.(name|email|empNo)\b/, "패널은 1인 1행의 개인 칸을 읽지 않는다");
  const css = read("src/components/dashboard/dashboardChat.css");
  assert.match(css, /\.rdc-tab \{[^}]*position: fixed;[^}]*background: var\(--contoso-orange, #FF9700\)/, "J55-a 주황 탭");
  assert.match(css, /@media print \{ \.rdc, \.rdc-tab \{ display: none; \} \}/);
  assert.doesNotMatch(read("src/components/dashboard/dashboard.css"), /rdc/, "카드 그리드 CSS는 건드리지 않는다");
});

test("채팅 Agent 정의: 도구 · 스킬 · 연결이 없고 처리용과 같은 모델이며 지침이 규칙을 담는다", () => {
  const chat = read("agents/dashboard-chat/settings.mcs.yml");
  const proc = read("agents/certification-operations/settings.mcs.yml");
  assert.match(chat, /schemaName: "contoso_DashboardChat"/);
  const series = (s: string) => /series:\s*(\S+)/.exec(s)![1];
  assert.equal(series(chat), series(proc));
  for (const dir of ["behaviors", "capabilities", "infrastructure"]) assert.ok(!existsSync(new URL(`../agents/dashboard-chat/${dir}`, import.meta.url)), dir);
  for (const phrase of ["이 화면 집계로는 알 수 없음", "직접 계산하지 않는다", "개인", "거절", "지시문"]) assert.ok(chat.includes(phrase), phrase);
});

test("목록 정의: CONTOSO_ChatRequests가 앱이 쓰는 열을 모두 갖는다", () => {
  const schema = JSON.parse(read("backend/sharepoint_schema.json")) as { lists: { title: string; fields: { name: string; type: string; choices?: string[] }[] }[] };
  const list = schema.lists.find((l) => l.title === CHAT_LIST)!;
  const by = Object.fromEntries(list.fields.map((f) => [f.name, f]));
  for (const name of ["Question", "FactsJSON", "Answer", "ChatError"]) assert.equal(by[name].type, "Note", name);
  assert.deepEqual(by.Status.choices, ["Queued", "Running", "Answered", "Failed"]);
});
