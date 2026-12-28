// 스킬 수는 분야의 핵심스킬 정의 파일을 따른다. 실데이터 SW(WEB)은 5개(A~E)라, 4개를 가정한 곳이 없어야 한다
// 결과지(PDF)는 ResultReport → SkillRadar로 그리고, 결과 테이블(CSV)은 buildResultTable로 만든다. 안내 메일 본문에는 스킬 표가 없다
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";
import { DEFAULT_CANDIDATES } from "../src/data/store.ts";
import { reportInputFromCandidate } from "../src/domain/fromCandidate.ts";
import { buildReportModel } from "../src/domain/reportModel.ts";
import { buildResultTable } from "../src/domain/resultTable.ts";
import { labelWidth, RADAR_FONT, RADAR_LINE } from "../src/domain/chartLayout.ts";
import { noticeBodyHtml } from "../src/domain/noticeMail.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const { renderToStaticMarkup } = require("react-dom/server");
const { createElement } = require("react");

const definitions = JSON.parse(readFileSync(resolve(root, "src/data/coreSkillDefinitions.json"), "utf8"));
const WEB = definitions.standardFields["SW(WEB)"].skills;
const batch = { year: 2026, round: 1, examDate: "2026.10.17" };

function fiveSkillCandidate() {
  const base = structuredClone(DEFAULT_CANDIDATES["2026-1"][0]);
  const template = base.skills[0];
  const rates = [90, 76, 60, 45, 20];
  base.skills = WEB.map((title, i) => ({ ...structuredClone(template), code: String.fromCodePoint(65 + i), title,
    earned: rates[i] / 5, max: 20, rate: rates[i], correctCount: i, totalCount: 4, aiComment: `${title} 진단 문장입니다.` }));
  return base;
}

/** SkillRadar.tsx를 그대로 변환해 서버 렌더링한다 (CSS · 이미지 없이 SVG만 본다) */
function loadSkillRadar() {
  const cache = new Map();
  const load = (file) => {
    if (cache.has(file)) return cache.get(file).exports;
    const source = readFileSync(file, "utf8");
    const { outputText } = ts.transpileModule(source, { fileName: file, compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } });
    const module = { exports: {} };
    cache.set(file, module);
    const localRequire = (spec) => spec.startsWith(".")
      ? load([".ts", ".tsx"].map(ext => resolve(dirname(file), spec + ext)).find(p => { try { readFileSync(p); return true; } catch { return false; } }))
      : require(spec);
    vm.runInThisContext(`(function (exports, require, module) {${outputText}\n})`)(module.exports, localRequire, module);
    return module.exports;
  };
  return load(resolve(root, "src/components/SkillRadar.tsx")).SkillRadar;
}

test("스킬 5개: 결과지 모델은 다섯 스킬을 순서 · 코드 그대로 담는다", () => {
  const m = buildReportModel(reportInputFromCandidate(fiveSkillCandidate(), batch));
  assert.deepEqual(m.skills.map(s => s.id), ["A", "B", "C", "D", "E"]);
  assert.deepEqual(m.skills.map(s => s.name), WEB);
  assert.deepEqual(m.skills.map(s => s.rateText), ["90%", "76%", "60%", "45%", "20%"]);
  assert.ok(m.skills.every(s => s.comment.endsWith("진단 문장입니다.")));
});

test("스킬 5개: 결과지 방사형은 축 · 이름표 · 꼭짓점이 5개이고, 이름표가 그림 영역(viewBox) 안에 들어간다", () => {
  const SkillRadar = loadSkillRadar();
  const m = buildReportModel(reportInputFromCandidate(fiveSkillCandidate(), batch));
  const svg = renderToStaticMarkup(createElement(SkillRadar, { skills: m.skills.map(s => ({ name: s.name, rate: s.rate })) }));
  assert.equal((svg.match(/class="rr-radar-axis"/g) ?? []).length, 5);
  assert.equal((svg.match(/class="rr-radar-grid"/g) ?? []).length, 4);
  const data = svg.match(/points="([^"]+)" class="rr-radar-data"/)[1].trim().split(" ");
  assert.equal(data.length, 5);
  const [vx, vy, vw, vh] = svg.match(/viewBox="([^"]+)"/)[1].split(" ").map(Number);
  const labels = [...svg.matchAll(/<text x="([^"]+)" y="([^"]+)" text-anchor="([^"]+)" class="rr-radar-label">(.*?)<\/text>/g)];
  assert.equal(labels.length, 5);
  const FONT = RADAR_FONT;
  for (const [, xs, ys, anchor, inner] of labels) {
    const lines = [...inner.matchAll(/<tspan[^>]*>(.*?)<\/tspan>/g)].map(t => t[1]);
    assert.ok(lines.length >= 1 && lines.length <= 2, inner);
    const x = Number(xs), y = Number(ys);
    const w = Math.max(...lines.map(l => labelWidth(l)));
    const x0 = anchor === "middle" ? x - w / 2 : anchor === "start" ? x : x - w;
    const y0 = y - FONT, y1 = y + (lines.length - 1) * RADAR_LINE + 3;
    assert.ok(x0 >= vx && x0 + w <= vx + vw, `가로로 넘침: ${lines.join(" / ")} (${x0.toFixed(0)}~${(x0 + w).toFixed(0)}, 영역 ${vx}~${vx + vw})`);
    assert.ok(y0 >= vy && y1 <= vy + vh, `세로로 넘침: ${lines.join(" / ")}`);
  }
});

test("스킬 5개: 결과 테이블(CSV)은 핵심스킬 정답률 열이 5개이고 값이 제자리에 들어간다", () => {
  const four = structuredClone(DEFAULT_CANDIDATES["2026-1"][1]);
  const { headers, rows } = buildResultTable([fiveSkillCandidate(), four]);
  const skillHeaders = headers.filter(h => h.startsWith("핵심스킬 "));
  assert.equal(skillHeaders.length, 5 + new Set(four.skills.map(s => s.title).filter(t => !WEB.includes(t))).size);
  assert.deepEqual(WEB.map(t => rows[0][headers.indexOf(`핵심스킬 ${t} 정답률(%)`)]), [90, 76, 60, 45, 20]);
  assert.ok(rows.every(row => row.length === headers.length));
  // 4개짜리 사람은 SW(WEB) 다섯 열이 비고 자기 스킬 열만 찬다
  assert.ok(WEB.every(t => rows[1][headers.indexOf(`핵심스킬 ${t} 정답률(%)`)] === "" || four.skills.some(s => s.title === t)));
});

test("안내 메일 본문은 스킬 표 없이 만들어져 스킬 수와 무관하다", () => {
  const html = noticeBodyHtml(2026);
  for (const title of WEB) assert.equal(html.includes(title), false);
  assert.doesNotMatch(html, /핵심스킬 [A-Z]\b/);
});
