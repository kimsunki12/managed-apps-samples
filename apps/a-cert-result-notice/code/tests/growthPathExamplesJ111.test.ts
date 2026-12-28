// 03 ② 카드의 주요 업무 예시 3개 (결정기록 J111, Contoso 고객 담당자 2026-12-01 「성장경로 카드 문구 수정본(v7.3) 전달드립니다」).
//   · v7.3에서 새 열 「주요 업무 예시 3」이 생겼고 AI(비전)·AI(MLOps) Path A만 값이 있다. 결과지는 예시를 자르지 않고 모두 그린다
//   · 카드 배치(두 카드가 부모 격자 줄을 나눠 같은 칸이 같은 높이)는 그대로다
// 사람 · 점수는 가상이고 카드 문구는 출하 데이터(src/data/growthPaths.json)다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";
import { buildReportModel, type ReportInput, type ReportModel } from "../src/domain/reportModel.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);

/** ResultReport.tsx를 그대로 변환해 서버 렌더링한다 (CSS · 이미지는 빈 값) */
function renderReport(m: ReportModel): string {
  const cache = new Map<string, { exports: Record<string, unknown> }>();
  const exists = (path: string) => { try { readFileSync(path); return true; } catch { return false; } };
  const load = (file: string): Record<string, unknown> => {
    const hit = cache.get(file);
    if (hit) return hit.exports;
    const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), { fileName: file, compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } });
    const module = { exports: {} as Record<string, unknown> };
    cache.set(file, module);
    const localRequire = (spec: string): unknown => {
      if (spec.endsWith(".css")) return {};
      if (spec.includes("?")) return { default: "" };
      if (!spec.startsWith(".")) return require(spec);
      const base = resolve(dirname(file), spec);
      if (spec.endsWith(".json")) return require(base);
      const path = [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")].find((p) => /\.tsx?$/.test(p) && exists(p));
      assert.ok(path, `${spec} (${file})`);
      return load(path);
    };
    vm.runInThisContext(`(function (exports, require, module) {${outputText}\n})`)(module.exports, localRequire, module);
    return module.exports;
  };
  const { renderToStaticMarkup } = require("react-dom/server") as typeof import("react-dom/server");
  const { createElement } = require("react") as typeof import("react");
  const ResultReport = load(resolve(root, "src/components/ResultReport.tsx")).ResultReport;
  return renderToStaticMarkup(createElement(ResultReport as never, { m }));
}

const input = (stdField: string): ReportInput => ({
  name: "가상인물", rank: "Professional", isLeader: false, stdField, roundLabel: "1차수", mainRaw: 80, vibeConverted: null, bonusCerts: [],
  lastYear: null, year: 2026, overallComment: "가상 총평입니다.", strengths: ["가상 강점"], improvements: ["가상 보완점"],
  skills: [{ id: "A", name: "가상 스킬", earned: 20, max: 25, comment: "가상 코멘트입니다." }],
});

/** 결과지 03 ② 카드마다 「주요 업무 예시」 목록의 글자 */
const cardExamples = (html: string): string[][] =>
  html.split('<article class="rr-rel">').slice(1).map((card) => {
    const list = card.split("<h5>주요 업무 예시</h5>")[1].split("</ul>")[0];
    return [...list.matchAll(/<li>(.*?)<\/li>/g)].map(([, li]) => li.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&"));
  });

test("03 ②: 예시가 3개인 카드(AI(비전)·AI(MLOps) Path A)는 결과지에 3개 모두 그리고, 옆 카드는 2개 그대로다 (J111)", () => {
  for (const field of ["AI(비전)", "AI(MLOps)"]) {
    const m = buildReportModel(input(field));
    assert.ok(m.relatedPaths, field);
    const drawn = cardExamples(renderReport(m));
    assert.deepEqual(drawn, m.relatedPaths.map((p) => p.examples), field);
    assert.deepEqual(drawn.map((list) => list.length), [3, 2], field);
  }
});

test("03 ②: 예시가 2개인 분야(AI(언어)·ERP·N/W·DS·DE)는 두 카드 모두 2개다", () => {
  for (const field of ["AI(언어)", "ERP(FI)", "ERP(CO)", "ERP(MM)", "ERP(SD)", "ERP(PP)", "N/W", "DS", "DE"]) {
    const drawn = cardExamples(renderReport(buildReportModel(input(field))));
    assert.deepEqual(drawn.map((list) => list.length), [2, 2], field);
  }
});

test("03 ② 카드 배치는 그대로다: 두 카드가 부모 격자 줄 5개(머리·제목·설명·예시·맞닿은 점)를 나눠 쓴다", () => {
  const css = readFileSync(resolve(root, "src/components/resultReport.css"), "utf8");
  assert.match(css, /\.rr-related\s*\{[^}]*grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(css, /\.rr-rel\s*\{[^}]*grid-row:\s*span 5;\s*grid-template-rows:\s*subgrid/);
  const report = readFileSync(resolve(root, "src/components/ResultReport.tsx"), "utf8");
  assert.ok(report.includes("<ul>{p.examples.map((e, i) => <li key={i}>"), "예시를 자르지 않고 모두 그린다");
});

// J114(Contoso 12/2 「성장경로 카드문구중 하나를 없애도 하나만 떠있는 상태에서 레포트가 정상 출력이 될지」): 카드가 1장인 분야도 03 ②를 그린다.
// 2열 격자(위 시험) 그대로라 그 1장은 카드 2장일 때와 같은 폭으로 왼쪽 칸에 놓인다
test("03 ②: 카드가 1장(Path A만 · Path B만)이어도 섹션 · PDF 묶음(growth)과 그 카드 1장을 그린다 (J114)", () => {
  const m = buildReportModel(input("Cloud"));
  assert.ok(m.relatedPaths);
  const articles = (html: string) => html.split('<article class="rr-rel">').slice(1).map((part) => part.split("</article>")[0]);
  const full = renderReport(m);
  assert.equal(articles(full).length, 2);
  m.relatedPaths.forEach((only, i) => {
    const html = renderReport({ ...m, relatedPaths: [only] });
    const box = html.split('data-pdf-group="growth"').at(-1) ?? "";
    assert.ok(box.includes("유관 기술분야로도 이렇게 넓혀 갈 수 있습니다"), only.path);
    assert.ok(box.includes('class="rr-rel-note"'), only.path);
    assert.equal(articles(box).length, 1, only.path);
    assert.deepEqual(cardExamples(html), [only.examples], only.path);
    // 카드 2장 결과지의 그 카드와 마크업이 같다(크기 · 모양 규칙이 같다)
    assert.equal(articles(html)[0], articles(full)[i], only.path);
  });
});

// J115(Contoso 12/3 15:59 「Cloud 기술분야에 Security 대신하여 제안하는 성장경로를 Infra로 수정합니다」): Cloud 03 ②는 TA · Infra 2장
test("03 ②: Cloud 응시자 결과지는 TA · Infra 카드 2장을 그리고 Infra 카드는 Security(PC/서버/내부정보)의 Infra 카드와 부제 · 설명 · 예시가 같다 (J115)", () => {
  const articles = (html: string) => html.split('<article class="rr-rel">').slice(1).map((part) => part.split("</article>")[0]);
  const plain = (html: string) => html.replace(/<[^>]+>/g, "");
  const box = renderReport(buildReportModel(input("Cloud"))).split('data-pdf-group="growth"').at(-1) ?? "";
  const [ta, infra] = articles(box);
  assert.equal(articles(box).length, 2);
  assert.ok(plain(ta).includes("TA") && plain(ta).includes("테크니컬 아키텍트"));
  assert.ok(plain(infra).includes("Infra") && plain(infra).includes("인프라 엔지니어"));
  assert.ok(!plain(box).includes("보안 엔지니어") && !plain(box).includes("Security(네트워크/클라우드)"));
  const reference = articles(renderReport(buildReportModel(input("Security(PC/서버/내부정보)"))))[1];
  const below = (html: string) => html.slice(html.indexOf('class="rr-rel-sub"'), html.indexOf("지금의 경험과 맞닿은 점"));
  assert.ok(below(infra).length > 0 && below(infra).includes("주요 업무 예시"));
  assert.equal(below(infra), below(reference));
  assert.deepEqual(cardExamples(box)[1], ["계열사 데이터센터 서버 운영(SM)", "쿠버네티스 기반 운영 환경 전환"]);
});
