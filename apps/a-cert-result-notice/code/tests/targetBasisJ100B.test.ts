// 01-① Target 카드 아래 줄 「{직급} 기준 · Target 등급: {등급}」의 줄바꿈 (J100-B, Contoso 고객 담당자 11-19 「Professional 직급의 Target 등급 표시 시 줄바꿈」).
//   · 문구는 그대로. 「{직급} 기준」과 「Target 등급: {등급}」은 각각 한 덩어리(nowrap)이고, 그 사이 「·」만 줄 모양에 따라 보이거나 숨는다
//   · 카드에 한 줄로 들어가면 「A · B」 한 줄(.one), 넘치면 「·」 없이 두 구 사이에서만 두 줄 — 모든 직급 · 달성/미달성 · 바이브 양식이 같은 구조
//   · 화면은 TargetBasis의 layout effect, PDF는 renderReportPdf가 글꼴을 읽은 뒤 · 쪽 나눔 전에 fitTargetBasis로 잰다
// 사람 · 점수는 모두 가상이다. 실제 줄 모양(794 · 1040px) 캡처는 세션 files/cap/after에 있다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";
import { buildReportModel, type ReportInput, type ReportModel } from "../src/domain/reportModel.ts";
import { RANK_GROUP_LABEL } from "../src/domain/certRules.ts";
import { BASIS_ONE_LINE, fitBasisBox, fitTargetBasis, type BasisBox } from "../src/components/targetBasisFit.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);
const read = (path: string) => readFileSync(resolve(root, path), "utf8");

/** ResultReport.tsx를 그대로 변환해 서버 렌더링한다 (CSS · 이미지는 빈 값). PDF도 같은 정적 마크업에서 시작한다 */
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

const input = (over: Partial<ReportInput>): ReportInput => ({
  name: "가상인물", rank: "Professional", isLeader: false, stdField: "PM", roundLabel: "1차수", mainRaw: 80, vibeConverted: null, bonusCerts: [],
  lastYear: null, year: 2026, overallComment: "가상 총평입니다.", strengths: ["가상 강점"], improvements: ["가상 보완점"],
  skills: [{ id: "A", name: "가상 스킬", earned: 20, max: 25, comment: "가상 코멘트입니다." }], ...over,
});

const CASES: { label: string; over: Partial<ReportInput>; group: string; target: string; ok: boolean; vibe?: boolean }[] = [
  { label: "Jr.Specialist 달성", over: { rank: "Jr.Specialist", mainRaw: 70 }, group: RANK_GROUP_LABEL.junior, target: "Basic", ok: true },
  { label: "Specialist 미달성", over: { rank: "Specialist", mainRaw: 40 }, group: RANK_GROUP_LABEL.junior, target: "Basic", ok: false },
  { label: "Professional 달성", over: { rank: "Professional", mainRaw: 85 }, group: RANK_GROUP_LABEL.professional, target: "Advanced", ok: true },
  { label: "Professional 미달성", over: { rank: "Professional", mainRaw: 70 }, group: RANK_GROUP_LABEL.professional, target: "Advanced", ok: false },
  { label: "리더 달성", over: { rank: "Professional", isLeader: true, mainRaw: 95 }, group: RANK_GROUP_LABEL.leader, target: "Advanced", ok: true },
  { label: "리더 미달성", over: { rank: "Professional", isLeader: true, mainRaw: 50 }, group: RANK_GROUP_LABEL.leader, target: "Advanced", ok: false },
  { label: "바이브 양식(2027) Professional 미달성", over: { rank: "Professional", stdField: "SW(WEB)", year: 2027, mainRaw: 70, vibeConverted: 10 },
    group: RANK_GROUP_LABEL.professional, target: "Advanced", ok: false, vibe: true },
];

test("01-① Target 카드: 모든 직급 · 달성/미달성 · 바이브 양식이 같은 구조 — 두 구는 각각 한 덩어리, 문구는 「{직급} 기준 · Target 등급: {등급}」 그대로, 재기 전은 두 줄", () => {
  for (const c of CASES) {
    const m = buildReportModel(input(c.over));
    assert.deepEqual([m.groupLabel, m.target, m.targetOk, m.isVibe], [c.group, c.target, c.ok, c.vibe ?? false], c.label);
    const html = renderReport(m);
    const at = html.indexOf(`<div class="rr-card ${c.ok ? "ok" : "bad"}">`);
    assert.ok(at >= 0, `${c.label}: Target 카드`);
    const card = html.slice(at, html.indexOf("</div></div>", at) + "</div></div>".length);
    assert.equal((html.match(/rr-card-basis"/g) ?? []).length, 1, `${c.label}: 아래 줄은 Target 카드 하나뿐`);
    assert.ok(card.includes(
      `<div class="rr-card-sub rr-card-basis"><span class="rr-card-basis-line">`
      + `<span class="rr-card-basis-part">${c.group} 기준</span><span class="rr-card-basis-sep"> · </span>`
      + `<span class="rr-card-basis-part">Target 등급: ${c.target}</span></span></div>`), `${c.label}: ${card}`);
    const sub = card.slice(card.indexOf('<div class="rr-card-sub'));
    assert.equal(sub.replace(/<[^>]+>/g, ""), `${c.group} 기준 · Target 등급: ${c.target}`, `${c.label}: 문구 불변`);
    assert.ok(!new RegExp(`\\b${BASIS_ONE_LINE}\\b`).test(sub.slice(0, sub.indexOf(">"))), `${c.label}: 정적 마크업(PDF 시작점)은 두 줄 모양`);
  }
});

/** 가짜 상자: 카드 폭은 줄 모양과 상관없고, 줄 폭은 .one(한 줄)일 때 두 구 + 「·」 합, 아니면 긴 구 하나 */
function fakeBox(room: number, oneLine: number, twoLine: number, initial: string[] = []) {
  const classes = new Set(initial);
  const box: BasisBox = {
    getBoundingClientRect: () => ({ width: room }),
    classList: { add: (...t: string[]) => t.forEach((x) => classes.add(x)), remove: (...t: string[]) => t.forEach((x) => classes.delete(x)) },
    querySelector: (s) => (s === ".rr-card-basis-line" ? { getBoundingClientRect: () => ({ width: classes.has(BASIS_ONE_LINE) ? oneLine : twoLine }) } : null),
  };
  return { box, classes };
}

test("fitBasisBox: 한 줄 모양에서 잰 글 폭이 카드 폭 안이면 .one(「A · B」), 넘치면 .one을 떼어 「·」 없는 두 줄, 상자가 안 보이면(폭 0) 그대로", () => {
  const fits = fakeBox(200, 180, 110);
  assert.equal(fitBasisBox(fits.box), true);
  assert.deepEqual([...fits.classes], [BASIS_ONE_LINE]);

  const edge = fakeBox(200, 200, 110);
  assert.equal(fitBasisBox(edge.box), true, "딱 맞으면 한 줄");

  const over = fakeBox(200, 230, 140, [BASIS_ONE_LINE]);
  assert.equal(fitBasisBox(over.box), false, "전에 한 줄이었어도 지금 폭에 넘치면 두 줄");
  assert.deepEqual([...over.classes], []);

  const hidden = fakeBox(0, 230, 140, [BASIS_ONE_LINE]);
  assert.equal(fitBasisBox(hidden.box), null);
  assert.deepEqual([...hidden.classes], [BASIS_ONE_LINE], "숨은 상자는 건드리지 않는다");

  const seen: BasisBox[] = [];
  const a = fakeBox(200, 180, 110), b = fakeBox(120, 180, 110);
  fitTargetBasis({ querySelectorAll: (s: string) => { assert.equal(s, ".rr-card-basis"); seen.push(a.box, b.box); return [a.box, b.box]; } } as unknown as ParentNode);
  assert.deepEqual([[...a.classes], [...b.classes], seen.length], [[BASIS_ONE_LINE], [], 2], "결과지 안의 상자마다 따로 잰다");
});

test("CSS: 두 구는 늘 nowrap, 「·」는 .one일 때만 보인다, 카드는 글 폭에 밀려 넓어지지 않는다(min-width:0) — 화면 · PDF가 같은 규칙", () => {
  const css = read("src/components/resultReport.css");
  const rule = (selector: string) => {
    const at = css.indexOf(`\n${selector} {`);
    assert.ok(at >= 0, selector);
    return css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at)).replace(/\s+/g, "");
  };
  assert.match(rule(".rr-card-basis-part"), /display:block;white-space:nowrap/);
  assert.match(rule(".rr-card-basis-sep"), /display:none/);
  assert.match(rule(".rr-card-basis.one .rr-card-basis-line"), /display:inline;white-space:nowrap/);
  assert.match(rule(".rr-card-basis.one .rr-card-basis-part, .rr-card-basis.one .rr-card-basis-sep"), /display:inline/);
  assert.match(rule(".rr-cards > .rr-card"), /min-width:0/);
});

test("PDF: 글꼴 확인 뒤 · 높이 재기(쪽 나눔) 전에 PDF 폭에서 fitTargetBasis(report)를 부른다 — 계산된 스타일을 옮기기 전이라 그 모양 그대로 찍힌다", () => {
  const pdf = read("src/data/renderReportPdf.tsx");
  assert.match(pdf, /import \{ fitTargetBasis \} from "\.\.\/components\/targetBasisFit";/);
  const width = pdf.indexOf("report.style.width = `${PDF_WIDTH}px`;");
  const font = pdf.indexOf('stage("fontLoad");');
  const fit = pdf.indexOf("fitTargetBasis(report);");
  const bounds = pdf.indexOf("const bounds = report.getBoundingClientRect();");
  const inline = pdf.indexOf("copyComputedStyles(report);");
  assert.ok(width > 0 && width < font && font < fit && fit < bounds && bounds < inline, JSON.stringify({ width, font, fit, bounds, inline }));
});
