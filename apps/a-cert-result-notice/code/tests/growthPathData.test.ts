import { test } from "node:test";
import assert from "node:assert/strict";
import growthPathsJson from "../src/data/growthPaths.json" with { type: "json" };
import {
  GROWTH_PATHS, MAX_EXAMPLES, PATH_LETTERS, TEXT_LIMITS,
  buildCatalog, catalogErrors, descriptionLead, growthPathWarning, missingGrowthPaths, provisionalGrowthPathFields, relatedPathsFor,
  type RelatedPath,
} from "../src/domain/growthPathData.ts";
import { STD_FIELD_ORDER } from "../src/domain/fields.ts";

const path = (letter: string, over: Record<string, unknown> = {}) => ({
  path: letter,
  badge: "참고 기술분야",
  title: "QA",
  subtitle: "품질 전문가",
  description: "품질을 보증하는 분야",
  examples: ["프로젝트 단계별 품질 점검"],
  reason: "산출물을 점검해 온 경험과 맞닿아 있습니다.",
  ...over,
});
const twoPaths = () => [path("A"), path("B")];
// 분야 값은 { cards } (임시 문구 분야만 provisional: true 추가)
const catalogOf = (fields: Record<string, unknown>, provisional: readonly string[] = []) =>
  buildCatalog({
    version: 3,
    fields: Object.fromEntries(Object.entries(fields).map(([name, cards]) => [name, provisional.includes(name) ? { provisional: true, cards } : { cards }])),
  });
const problemsOf = (field: string, value: unknown) => catalogOf({ [field]: value }).errors.get(field) ?? [];
const rawProblemsOf = (value: unknown) => buildCatalog({ version: 3, fields: { Cloud: value } }).errors.get("Cloud") ?? [];

const CARD_KEYS = ["badge", "badgeTone", "description", "examples", "path", "reason", "subtitle", "title"];
const MARKER = /provisional|임시|견본/i;
const group = (name: string) => name.split("(")[0];
const parts = (card: RelatedPath) => card.title.split(" · ");
const leads = (card: RelatedPath) => card.description.map((line) => descriptionLead(line).lead).filter((name): name is string => !!name);
const textOf = (card: RelatedPath) => [card.badge, card.title, card.subtitle, ...card.description, ...card.examples, card.reason].filter(Boolean).join("\n");

test("출하 데이터는 오류 없이 읽히고 27개 분야 모두 Path A/B 2장을 갖는다 (카드 문구집 v7.3)", () => {
  assert.deepEqual([...PATH_LETTERS], ["A", "B"]);
  assert.equal(MAX_EXAMPLES, 3);
  assert.deepEqual(catalogErrors(), []);
  assert.deepEqual([...GROWTH_PATHS.fields.keys()].sort(), [...STD_FIELD_ORDER].sort());
  assert.equal(STD_FIELD_ORDER.length, 27);
  for (const field of STD_FIELD_ORDER) assert.deepEqual(relatedPaths(field).map((c) => c.path), ["A", "B"], field);
  assert.deepEqual(missingGrowthPaths(STD_FIELD_ORDER), []);
});

test("27개 분야 모두 Contoso 문구(v7.3)라 임시 문구 분야가 없다", () => {
  assert.deepEqual(provisionalGrowthPathFields(), []);
  assert.equal(GROWTH_PATHS.provisional.size, 0);
});

test("출하 JSON은 version 3이고 분야 값은 { cards } 모양이며 카드에 유형 칩·제목 보조가 없다", () => {
  assert.equal(growthPathsJson.version, 3);
  assert.match(growthPathsJson.source, /카드문구집_v7\.3_전문가반영\.xlsx/);
  const fields = growthPathsJson.fields as Record<string, Record<string, unknown>>;
  assert.deepEqual(Object.keys(fields), [...STD_FIELD_ORDER]);
  for (const [field, value] of Object.entries(fields)) {
    assert.deepEqual(Object.keys(value), ["cards"], field);
    const cards = value.cards as Array<Record<string, unknown>>;
    assert.equal(cards.length, 2, field);
    for (const card of cards) assert.ok(!("chip" in card) && !("titleNote" in card), field);
  }
});

test("Security(네트워크/클라우드) 카드는 카드 문구집 v7.2 이미지(11_Security(네트워크_클라우드).png)와 같다", () => {
  const [a, b] = relatedPaths("Security(네트워크/클라우드)");
  assert.deepEqual([a.badge, a.badgeTone, a.title, a.subtitle],
    ["같은 기술분야 · 연관 영역", "same", "Security(개인정보/컴플라이언스) · Security(PC/서버/내부정보)", "관리보안 전문가 · 보안 엔지니어"]);
  assert.deepEqual(leads(a), ["Security(개인정보/컴플라이언스)", "Security(PC/서버/내부정보)"]);
  assert.deepEqual(a.examples, ["계열사 ISMS-P 인증 획득·유지", "그룹 단말 보안(EDR) 고도화"]);
  assert.deepEqual([b.badge, b.badgeTone, b.title, b.subtitle, b.examples], ["참고 기술분야", "related", "Cloud", "클라우드 엔지니어", ["계열사 시스템 클라우드 전환", "대외 고객 클라우드 MSP 운영"]]);
  assert.deepEqual(leads(b), []);
});

// J115(Contoso 12/3 15:59 「Cloud 기술분야에 Security 대신하여 제안하는 성장경로를 Infra로 수정합니다. 하단 명칭은 여타 Infra관련 설명과 동일하게」)
test("J115: Cloud Path B는 Security(네트워크/클라우드) 대신 Infra다. 부제 · 설명 · 예시는 Security(PC/서버/내부정보)의 Infra 카드와 같고 Path A(TA)는 그대로다", () => {
  const [ta, infra] = relatedPaths("Cloud");
  const [, reference] = relatedPaths("Security(PC/서버/내부정보)");
  assert.equal(reference.title, "Infra");
  assert.deepEqual([infra.path, infra.badge, infra.badgeTone, infra.title], ["B", "참고 기술분야", "related", "Infra"]);
  assert.deepEqual([infra.subtitle, infra.description, infra.examples], [reference.subtitle, reference.description, reference.examples]);
  // 맞닿은 점은 Cloud 출발 분야에 맞춘 문구(Contoso 확정 12/3 16:15)
  assert.equal(infra.reason, "클라우드 서버·네트워크를 구성하고 운영해 온 경험은 서버 용량·이중화·가용성을 관리하는 Infra 업무와도 맞닿아 있습니다.");
  assert.notEqual(infra.reason, reference.reason);
  assert.deepEqual([ta.path, ta.badge, ta.title, ta.subtitle, ta.description, ta.examples, ta.reason], ["A", "참고 기술분야", "TA", "테크니컬 아키텍트",
    ["서버·스토리지·클라우드 인프라 구조를 설계하고 용량·가용성·DR을 책임지는 분야"], ["계열사 클라우드 전환 인프라 설계", "AI 서비스용 GPU 인프라 설계"],
    "클라우드에 서비스를 구성·이관해 온 경험은 온프레미스와 클라우드를 함께 설계하는 TA 업무와도 맞닿아 있습니다."]);
  assert.ok(!JSON.stringify(growthPathsJson.fields.Cloud).includes("보안"));
  assert.deepEqual(Object.keys(growthPathsJson.fields.Cloud.cards[1]), ["path", "badge", "title", "subtitle", "description", "examples", "reason"]);
  assert.equal(growthPathsJson.source,
    "기술인증제_성장경로_카드문구집_v7.3_전문가반영.xlsx (backend/build_growth_paths.py, Contoso 12/3 요청으로 Cloud Path B를 Security(네트워크/클라우드)에서 Infra로 교체)");
});

test("Security(개인정보/컴플라이언스) 카드는 v7.2 이미지와 같다 (Path B는 「확인 필요」지만 v7.2 문구 그대로)", () => {
  const [a, b] = relatedPaths("Security(개인정보/컴플라이언스)");
  assert.deepEqual([a.badge, a.title, a.subtitle], ["참고 기술분야", "QA", "품질 전문가"]);
  assert.deepEqual(a.examples, ["차세대 프로젝트 단계별 품질 점검(Q-Gate)", "SM 서비스 품질 지표·SLA 체계 운영"]);
  assert.deepEqual([b.badge, b.title, b.subtitle], ["참고 기술분야", "SW(BA)", "비즈니스 분석가"]);
  assert.deepEqual(b.examples, ["차세대 시스템 개인정보·규제 요구사항 정의", "AI 도입 업무 재설계(AI 기반 To-Be 정의)"]);
});

// 카드 문구집 v7.2 PDF의 「확인 필요」 4장(v7.3에서도 바뀌지 않음). Contoso가 확정 문구를 주면 이 기대값과 growthPathData.ts 머리 주석을 함께 고친다
test("「확인 필요」 카드 4장은 v7.2 엑셀 문구 그대로 들어 있다", () => {
  assert.equal(relatedPaths("DA")[1].title, "AA");
  for (const field of ["ERP(FI)", "ERP(CO)", "ERP(MM)", "ERP(SD)", "ERP(PP)"]) assert.equal(relatedPaths(field)[1].title, "PM", field);
  assert.equal(relatedPaths("Security(보안진단/침투테스트)")[1].title, "QA");
  assert.equal(relatedPaths("Security(개인정보/컴플라이언스)")[1].title, "SW(BA)");
});

// Contoso 12/1 「성장경로 카드 문구 수정본(v7.3)」 (J111): 사내 전문가 검토로 ERP·N/W·AI 카드를 고치고 DS·DE의 AI 설명을 맞췄다
test("ERP 카드는 v7.3 추천 분야(FI → CO·MM, MM → PP·FI)와 모듈 이름(재무회계·관리회계·구매관리·생산관리)을 쓴다", () => {
  assert.deepEqual(["ERP(FI)", "ERP(CO)", "ERP(MM)", "ERP(SD)", "ERP(PP)"].map((field) => relatedPaths(field)[0].title),
    ["ERP(CO) · ERP(MM)", "ERP(FI) · ERP(PP)", "ERP(PP) · ERP(FI)", "ERP(MM) · ERP(FI)", "ERP(MM) · ERP(CO)"]);
  assert.equal(relatedPaths("ERP(FI)")[0].subtitle, "관리회계 컨설턴트 · 구매관리 컨설턴트");
  assert.equal(relatedPaths("ERP(MM)")[0].subtitle, "생산관리 컨설턴트 · 재무회계 컨설턴트");
  assert.deepEqual(relatedPaths("ERP(MM)")[0].examples, ["식품 제조 계열사 생산계획·실적 체계 구축", "매입·채무 결산 프로세스 고도화"]);
  // v7.3에는 SD를 추천하는 카드가 없어 「영업관리」는 카드에 나오지 않는다. v7.2의 옛 이름(MM 자재관리 · SD 판매관리 · PP 생산계획)은 남지 않는다
  const erp = ["ERP(FI)", "ERP(CO)", "ERP(MM)", "ERP(SD)", "ERP(PP)"].map((field) => textOf(relatedPaths(field)[0])).join("\n");
  for (const name of ["재무회계", "관리회계", "구매관리", "생산관리"]) assert.ok(erp.includes(name), name);
  for (const old of ["자재관리", "판매관리", "생산계획(PP)", "생산계획 컨설턴트"]) assert.ok(!erp.includes(old), old);
});

test("N/W Path B 맞닿은 점과 AI·DS·DE 카드는 v7.3 문구다", () => {
  assert.equal(relatedPaths("N/W")[1].reason, "네트워크 구조와 트래픽 흐름을 설계·운영해 온 경험은 보안 위협을 식별하고 통제 지점을 설계하는 네트워크 보안 업무와 맞닿아 있습니다.");
  assert.deepEqual([relatedPaths("AI(MLOps)")[0].title, relatedPaths("AI(MLOps)")[0].subtitle], ["AI(언어) · AI(비전)", "언어 AI 엔지니어 · 비전 AI 엔지니어"]);
  const language = "LLM 등 언어 모델로 질의응답·요약·문서 처리 서비스를 만들고, 도구를 호출해 업무를 수행하는 AI Agent까지 개발하는 분야";
  const mlops = "모델의 학습·배포·모니터링·재학습을 자동화하고, LLM·에이전트 서비스까지 안정적으로 운영하는 분야";
  // DS·DE의 AI 설명은 AI 카드의 같은 분야 설명과 글자까지 같다 (v7.3 파란 칸)
  assert.deepEqual(relatedPaths("DS")[0].description, [language]);
  assert.deepEqual(relatedPaths("DE")[0].description, [mlops]);
  assert.deepEqual(relatedPaths("AI(비전)")[0].description.map((line) => descriptionLead(line).text), [mlops, language]);
  assert.deepEqual(relatedPaths("AI(언어)")[0].description.map((line) => descriptionLead(line).text)[0], mlops);
  assert.deepEqual(relatedPaths("AI(MLOps)")[0].description.map((line) => descriptionLead(line).text)[0], language);
});

test("주요 업무 예시 3개는 v7.3의 AI(비전)·AI(MLOps) Path A 두 장뿐이고 나머지는 2개다", () => {
  const three = [...GROWTH_PATHS.fields].flatMap(([field, cards]) => cards.filter((c) => c.examples.length === 3).map((c) => `${field} ${c.path}`));
  assert.deepEqual(three, ["AI(비전) A", "AI(MLOps) A"]);
  assert.deepEqual(relatedPaths("AI(비전)")[0].examples,
    ["Edge AI 모델 배포·모니터링 자동화", "Agent OS 기반 LLM·에이전트 운영(LLMOps) 체계 구축", "이미지·문서를 함께 이해하는 멀티모달 AI Agent 개발"]);
  assert.deepEqual(relatedPaths("AI(MLOps)")[0].examples,
    ["사내 업무 자동화 AI Agent 개발(도구 연동·워크플로 설계)", "제조 현장 비전 검사 모델 개발·재학습", "이미지·문서를 함께 이해하는 멀티모달(VLM) 서비스"]);
  for (const [field, cards] of GROWTH_PATHS.fields)
    for (const c of cards) if (c.examples.length !== 3) assert.equal(c.examples.length, 2, `${field} ${c.path}`);
});

test("검증을 통과한 카드는 상한을 넘지 않고 별표가 없으며 예시는 1~3개다", () => {
  for (const cards of GROWTH_PATHS.fields.values())
    for (const c of cards) {
      assert.ok([...c.title].length <= TEXT_LIMITS.title && [...c.reason].length <= TEXT_LIMITS.reason);
      assert.ok(c.examples.length >= 1 && c.examples.length <= MAX_EXAMPLES);
      for (const text of [c.title, c.reason, c.badge, c.subtitle, ...c.examples, ...c.description]) assert.ok(!String(text ?? "").includes("**"));
    }
});

test("표준 기술분야명이 아니면 그 분야는 오류로 빠진다", () => {
  for (const name of ["클라우드", "Cloud ", "SW", "ERP", "Security"]) {
    const catalog = catalogOf({ [name]: twoPaths() });
    assert.equal(catalog.fields.size, 0, name);
    assert.deepEqual(catalog.errors.get(name), ["표준 기술분야명이 아닙니다"], name);
  }
  assert.deepEqual(catalogOf({ Cloud: twoPaths() }).errors.size, 0);
});

test("경로는 분야마다 1~2개(Path A/B 중 하나씩)이고 0개 · 3개 이상 · 같은 Path 중복 · 옛 Path C는 받지 않는다 (J114)", () => {
  assert.match(problemsOf("Cloud", [...twoPaths(), path("C")])[0], /1~2개\(Path A\/B 중 하나씩\).*현재 3개/);
  assert.match(problemsOf("Cloud", [...twoPaths(), path("B")])[0], /현재 3개/);
  assert.match(problemsOf("Cloud", [])[0], /1~2개.*현재 0개/);
  assert.match(problemsOf("Cloud", "없음")[0], /현재 0개/);
  assert.deepEqual(problemsOf("Cloud", [path("A"), path("A")]), ["Path A가 두 번 이상 있습니다"]);
  assert.deepEqual(problemsOf("Cloud", [path("B"), path("B")]), ["Path B가 두 번 이상 있습니다"]);
  assert.deepEqual(problemsOf("Cloud", [path("A"), path("C")]), ["Path C: path는 A, B 중 하나여야 합니다"]);
  assert.deepEqual(problemsOf("Cloud", [path("C")]), ["Path C: path는 A, B 중 하나여야 합니다"]);
});

test("카드가 1개인 분야(Path A만 · Path B만)도 데이터로 받는다 (J114, Contoso 12/2)", () => {
  const catalog = catalogOf({ Cloud: [path("A", { title: "DE" })], PM: [path("B", { title: "DS" })] });
  assert.equal(catalog.errors.size, 0);
  assert.deepEqual(relatedPathsFor("Cloud", catalog)?.map((c) => `${c.path}:${c.title}`), ["A:DE"]);
  assert.deepEqual(relatedPathsFor("PM", catalog)?.map((c) => `${c.path}:${c.title}`), ["B:DS"]);
  assert.equal(growthPathWarning("Cloud", catalog), null);
  assert.deepEqual(missingGrowthPaths(["Cloud", "PM"], catalog), []);
  // 카드 1개여도 칸 검사는 같다
  assert.deepEqual(problemsOf("Cloud", [path("B", { title: " " })]), ["Path B: title 없음"]);
});

test("입력 순서와 상관없이 Path A, B 순서로 돌려준다", () => {
  const catalog = catalogOf({ Cloud: [path("B", { title: "DS" }), path("A", { title: "DE" })] });
  assert.deepEqual(catalog.fields.get("Cloud")?.map((c) => `${c.path}:${c.title}`), ["A:DE", "B:DS"]);
});

test("필수 칸(목표 기술분야명·기술분야 설명·주요 업무 예시·지금의 경험과 맞닿은 점)이 비면 오류다", () => {
  for (const key of ["title", "description", "reason"]) {
    assert.deepEqual(problemsOf("Cloud", [path("A", { [key]: "  " }), path("B")]), [`Path A: ${key} 없음`], key);
    assert.equal(problemsOf("Cloud", [path("A", { [key]: undefined }), path("B")]).length, 1, key);
  }
  assert.match(problemsOf("Cloud", [path("A", { examples: [] }), path("B")])[0], /주요 업무 예시는 1~3개.*현재 0개/);
  assert.match(problemsOf("Cloud", [path("A", { examples: ["", "  "] }), path("B")])[0], /현재 0개/);
});

test("선택 칸(배지·부제)은 없어도 되고, 없으면 null이다", () => {
  const bare = { path: "A", title: "DS", description: "설명", examples: ["예시"], reason: "배경" };
  const catalog = catalogOf({ Cloud: [bare, { ...bare, path: "B" }] });
  assert.equal(catalog.errors.size, 0);
  const card = catalog.fields.get("Cloud")?.[0];
  assert.deepEqual([card?.badge, card?.badgeTone, card?.subtitle], [null, "related", null]);
  assert.deepEqual(Object.keys(card ?? {}).sort(), CARD_KEYS);
});

test("v6의 유형 칩(chip)·제목 보조(titleNote)가 남은 카드는 옛 형식이라 오류다", () => {
  assert.deepEqual(problemsOf("Cloud", [path("A", { chip: "모듈 확장형" }), path("B")]), ["Path A: chip는 v7 카드에 쓰지 않습니다"]);
  assert.deepEqual(problemsOf("Cloud", [path("A"), path("B", { titleNote: "(FI)" })]), ["Path B: titleNote는 v7 카드에 쓰지 않습니다"]);
});

test("글자 수·예시 개수 상한을 넘으면 오류다", () => {
  const over = (key: string, text: unknown) => problemsOf("Cloud", [path("A", { [key]: text }), path("B")]);
  assert.match(over("title", "가".repeat(TEXT_LIMITS.title + 1))[0], /title 51자 \(최대 50자\)/);
  assert.equal(over("title", "가".repeat(TEXT_LIMITS.title)).length, 0);
  assert.match(over("reason", "가".repeat(TEXT_LIMITS.reason + 1))[0], /reason/);
  assert.match(over("badge", "가".repeat(TEXT_LIMITS.badge + 1))[0], /badge/);
  assert.match(over("subtitle", "가".repeat(TEXT_LIMITS.subtitle + 1))[0], /subtitle/);
  assert.match(over("examples", ["가".repeat(TEXT_LIMITS.example + 1)])[0], /주요 업무 예시 51자/);
  assert.equal(over("examples", ["a", "b", "c"]).length, 0);
  assert.deepEqual(catalogOf({ Cloud: [path("A", { examples: ["a", "b", "c"] }), path("B")] }).fields.get("Cloud")?.[0].examples, ["a", "b", "c"]);
  assert.match(over("examples", ["a", "b", "c", "d"])[0], /1~3개.*현재 4개/);
  const lines = ["가".repeat(101), "나".repeat(100)].join("\n");
  assert.match(over("description", lines)[0], /description 201자 \(최대 200자\)/);
});

test("글자 수는 강조 표기(**)를 빼고 센다", () => {
  const exact = `**${"가".repeat(TEXT_LIMITS.description - 4)}:** 설명`;
  assert.ok([...exact].length > TEXT_LIMITS.description);
  assert.equal(problemsOf("Cloud", [path("A", { description: exact }), path("B")]).length, 0);
  assert.equal(problemsOf("Cloud", [path("A", { description: `${exact}!` }), path("B")]).length, 1);
});

test("한 줄 칸의 ** 와 줄바꿈은 걷어 내고, 기술분야 설명은 줄마다 나눈다", () => {
  const catalog = catalogOf({ Cloud: [path("A", { title: "**DS**\n보조", description: "DS: 설명\n\n  DE: 설명  " }), path("B")] });
  const card = catalog.fields.get("Cloud")?.[0];
  assert.equal(card?.title, "DS 보조");
  assert.deepEqual(card?.description, ["DS: 설명", "DE: 설명"]);
});

test("기술분야 설명 줄의 머리 분야명: 표준 분야명일 때만 떼어 내고 쌍점은 버린다", () => {
  assert.deepEqual(descriptionLead("SW(BA): 고객 업무를 분석하는 분야"), { lead: "SW(BA)", text: "고객 업무를 분석하는 분야" });
  assert.deepEqual(descriptionLead("Security(PC/서버/내부정보): 단말을 보호하는 분야"), { lead: "Security(PC/서버/내부정보)", text: "단말을 보호하는 분야" });
  assert.deepEqual(descriptionLead("**ERP(FI):** 재무 분야"), { lead: "ERP(FI)", text: "재무 분야" });
  for (const line of ["애플리케이션 구조(아키텍처 스타일·패턴·MSA)를 설계하는 분야", "참고: 설명", "SW(BA):", "To-Be: 정의"])
    assert.deepEqual(descriptionLead(line), { lead: null, text: line }, line);
});

test("badgeTone은 related 또는 same만 받는다", () => {
  assert.equal(catalogOf({ Cloud: [path("A", { badgeTone: "same" }), path("B")] }).fields.get("Cloud")?.[0].badgeTone, "same");
  assert.match(problemsOf("Cloud", [path("A", { badgeTone: "other" }), path("B")])[0], /badgeTone은 related 또는 same/);
});

test("틀린 분야 하나가 다른 분야를 막지 않는다", () => {
  const catalog = catalogOf({ PM: twoPaths(), Cloud: [], "DBA(Oracle)": twoPaths() });
  assert.deepEqual([...catalog.fields.keys()], ["PM", "DBA(Oracle)"]);
  assert.deepEqual([...catalog.errors.keys()], ["Cloud"]);
  assert.deepEqual(catalogErrors(catalog), ["Cloud: 경로는 1~2개(Path A/B 중 하나씩)여야 합니다 (현재 0개)"]);
});

test("엉뚱한 값이 들어와도 던지지 않고 오류로 돌려준다", () => {
  for (const raw of [null, undefined, 3, "x", [], {}, { fields: [] }, { fields: null }]) {
    const catalog = buildCatalog(raw);
    assert.equal(catalog.fields.size, 0);
    assert.deepEqual(catalog.errors.get("(파일)"), ["fields 객체가 없습니다"]);
  }
  for (const entries of [null, 3, "x", [null, 1], [{}, {}], [path("A"), { ...path("B"), examples: "예시" }]]) {
    const problems = problemsOf("Cloud", entries);
    assert.ok(problems.length > 0, JSON.stringify(entries));
  }
});

test("분야 값은 { cards } 객체여야 하고 provisional은 true일 때만 적는다", () => {
  const cards = twoPaths();
  const read = (value: unknown) => buildCatalog({ version: 3, fields: { Cloud: value } });
  assert.deepEqual(rawProblemsOf(twoPaths()), ["분야 값은 { cards: [Path A/B] } 객체여야 합니다"]);
  for (const value of [null, 3, "x"]) assert.deepEqual(rawProblemsOf(value), ["분야 값은 { cards: [Path A/B] } 객체여야 합니다"]);
  assert.deepEqual(rawProblemsOf({ cards, note: "메모" }), ["알 수 없는 키 「note」 (cards, provisional만 씁니다)"]);
  for (const flag of [false, "true", 1, null]) {
    assert.deepEqual(rawProblemsOf({ provisional: flag, cards }), ["provisional은 true일 때만 적습니다 (확정 문구면 키를 지웁니다)"], String(flag));
  }
  assert.match(rawProblemsOf({ provisional: true })[0], /1~2개.*현재 0개/);

  assert.equal(read({ cards }).errors.size, 0);
  assert.equal(read({ cards }).provisional.has("Cloud"), false);
  assert.equal(read({ provisional: true, cards }).errors.size, 0);
  assert.equal(read({ provisional: true, cards }).provisional.has("Cloud"), true);
  // 카드가 틀린 분야는 provisional이어도 데이터로 치지 않는다
  const broken = read({ provisional: true, cards: [path("A"), path("A")] });
  assert.equal(broken.fields.has("Cloud"), false);
  assert.equal(broken.provisional.has("Cloud"), false);
});

test("임시 문구 분야 목록은 표준 분야 순서이고 사용자 지정 목록에서도 같은 규칙을 쓴다", () => {
  const catalog = catalogOf({ "N/W": twoPaths(), PM: twoPaths(), Cloud: twoPaths(), "SW(WEB)": twoPaths() }, ["N/W", "Cloud"]);
  assert.deepEqual(provisionalGrowthPathFields(catalog), ["Cloud", "N/W"]);
  assert.deepEqual(provisionalGrowthPathFields(catalogOf({ PM: twoPaths() })), []);
  assert.deepEqual(provisionalGrowthPathFields(buildCatalog(null)), []);
});

test("데이터가 없는 분야 목록: 중복 없이 입력 순서대로", () => {
  const partial = catalogOf({ PM: twoPaths(), "SW(BA)": twoPaths() });
  assert.deepEqual(missingGrowthPaths(["PM", "Cloud", "SW(BA)", "Cloud", "N/W"], partial), ["Cloud", "N/W"]);
  assert.deepEqual(missingGrowthPaths([], partial), []);
  assert.deepEqual(missingGrowthPaths(["PM", "SW(BA)"], partial), []);
  assert.equal(missingGrowthPaths(STD_FIELD_ORDER, partial).length, STD_FIELD_ORDER.length - 2);
  assert.deepEqual(missingGrowthPaths(["PM", "Cloud"], catalogOf({ Cloud: twoPaths() })), ["PM"]);
  // 출하 데이터는 27개 분야가 모두 있어서 빠지는 분야가 없다
  assert.deepEqual(missingGrowthPaths(["PM", "Cloud", "N/W"]), []);
  assert.deepEqual(missingGrowthPaths(["표에 없는 분야"]), ["표에 없는 분야"]);
});

test("경고 문구: 데이터 없음 / 데이터 오류 / 정상(임시 문구 포함)이면 null", () => {
  const empty = catalogOf({});
  assert.equal(growthPathWarning("Cloud", empty), "성장경로 데이터 없음: Cloud");
  assert.equal(growthPathWarning("모르는 분야"), "성장경로 데이터 없음: 모르는 분야");
  const broken = catalogOf({ Cloud: [] });
  assert.equal(growthPathWarning("Cloud", broken), "성장경로 데이터 오류: Cloud — 경로는 1~2개(Path A/B 중 하나씩)여야 합니다 (현재 0개)");
  assert.equal(growthPathWarning("Cloud", catalogOf({ Cloud: [path("A"), path("A")] })), "성장경로 데이터 오류: Cloud — Path A가 두 번 이상 있습니다");
  assert.equal(growthPathWarning("Cloud", catalogOf({ Cloud: [path("B")] })), null);
  assert.equal(growthPathWarning("Cloud", catalogOf({ Cloud: twoPaths() })), null);
  assert.equal(growthPathWarning("Cloud", catalogOf({ Cloud: twoPaths() }, ["Cloud"])), null);
  for (const field of STD_FIELD_ORDER) assert.equal(growthPathWarning(field), null, field);
});

test("03② 카드: 데이터가 없거나 틀린 분야는 null이라 결과지에서 섹션이 숨겨진다", () => {
  assert.equal(relatedPathsFor("모르는 분야"), null);
  assert.equal(relatedPathsFor("Cloud", catalogOf({})), null);
  assert.equal(relatedPathsFor("Cloud", catalogOf({ Cloud: [path("A"), path("A")] })), null);
  assert.equal(relatedPathsFor("Cloud", catalogOf({ Cloud: [path("A")] }))?.length, 1);
  assert.equal(relatedPathsFor("Cloud", catalogOf({ Cloud: twoPaths() }, ["Cloud"]))?.length, 2);
  assert.equal(relatedPathsFor("PM")?.length, 2);
  assert.equal(relatedPathsFor("Cloud")?.length, 2);
});

test("임시 문구라는 사실은 카드·경고 어디에도 드러나지 않는다", () => {
  const custom = catalogOf({ Cloud: twoPaths(), "N/W": twoPaths() }, ["Cloud"]);
  assert.deepEqual(relatedPathsFor("Cloud", custom), relatedPathsFor("Cloud", catalogOf({ Cloud: twoPaths() })));
  assert.equal(growthPathWarning("Cloud", custom), null);
  assert.ok(!JSON.stringify(relatedPathsFor("Cloud", custom)).match(MARKER));
  for (const field of STD_FIELD_ORDER) {
    for (const card of relatedPaths(field)) assert.deepEqual(Object.keys(card).sort(), CARD_KEYS, field);
    assert.ok(!JSON.stringify(relatedPaths(field)).match(MARKER), field);
  }
  const fileCards = Object.values(growthPathsJson.fields as Record<string, { cards: unknown[] }>).flatMap((value) => value.cards);
  assert.ok(!JSON.stringify(fileCards).match(MARKER));
});

test("전체 27개 분야: 두 카드의 대상이 다르고 자기 분야를 가리키지 않으며, 분야 이름은 모두 표준 분야명이다", () => {
  for (const field of STD_FIELD_ORDER) {
    const cards = relatedPaths(field);
    assert.notEqual(cards[0].title, cards[1].title, field);
    for (const card of cards) {
      const label = `${field} Path ${card.path}`;
      assert.ok(parts(card).every((name) => STD_FIELD_ORDER.includes(name)), `${label}: 표준 분야명이 아닌 제목 ${card.title}`);
      assert.ok(!parts(card).includes(field), `${label}: 제목이 자기 분야`);
      // 묶음 카드는 설명이 대상 분야마다 한 줄이고 줄마다 그 분야명으로 시작한다
      if (parts(card).length > 1) assert.deepEqual(leads(card), parts(card), label);
      else assert.deepEqual(leads(card), [], label);
    }
  }
});

test("전체 27개 분야: 배지는 같은 기술분야(묶음 포함)면 「같은 기술분야 · 연관 영역」, 아니면 「참고 기술분야」다", () => {
  for (const field of STD_FIELD_ORDER)
    for (const card of relatedPaths(field)) {
      const same = parts(card).every((name) => group(name) === group(field));
      assert.deepEqual([card.badge, card.badgeTone], same ? ["같은 기술분야 · 연관 영역", "same"] : ["참고 기술분야", "related"], `${field} Path ${card.path}`);
    }
});

test("전체 27개 분야: 깨진 글자가 없고 맞닿은 점은 「~니다.」로 끝난다", () => {
  for (const field of STD_FIELD_ORDER)
    for (const card of relatedPaths(field)) {
      const text = textOf(card);
      assert.ok(!/[ㄱ-ㅎㅏ-ㅣ]/.test(text) && !text.includes("\uFFFD"), `${field} Path ${card.path}: 깨진 글자`);
      assert.ok(card.reason.endsWith("니다."), `${field} Path ${card.path}`);
    }
});

function relatedPaths(field: string) {
  const cards = relatedPathsFor(field);
  assert.ok(cards, `${field} 데이터`);
  return cards;
}
