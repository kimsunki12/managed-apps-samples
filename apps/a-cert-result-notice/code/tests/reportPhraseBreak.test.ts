// 구(phrase) 단위 줄바꿈 (결정기록 J100, Contoso 고객 담당자 2026-11-20 Teams).
//   · 01-④ 「등급별 반영 기준」 머리말의 「주 기술분야(…)」가 「주」 / 「기술분야(…)」로 갈라지지 않는다
//   · 문장이 아닌 한 줄 글은 「 · 」 뒤 · 「 → 」 앞에서만 덩어리째 줄을 바꾸고, 글자는 원문 그대로다
// 분야명 · 문구는 결과지 규칙의 모양만 쓴 가상 값이다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";
import { phraseChunks, type PhrasePiece } from "../src/domain/reportLayout.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);
const read = (...p: string[]) => readFileSync(join(root, "src", ...p), "utf8");
const JR = "Jr.Specialist · Specialist";
const join2 = (chunks: PhrasePiece[][]) => chunks.map((c) => c.map((p) => p.text).join("")).join(" ");
const shape = (chunks: PhrasePiece[][]) => chunks.map((c) => c.map((p) => (p.field ? `[${p.text}]` : p.text)).join(""));

test("머리말: 직급 이름 안은 나누지 않고 「… 기준 ·」 / 「주 기술분야(분야)」 두 덩어리다", () => {
  for (const main of ["DS(Data Analyst)", "ERP(SD)", "Security(네트워크/클라우드)", "Security(보안진단/침투테스트)"]) {
    const text = `${JR} 기준 · 주 기술분야(${main})`;
    const chunks = phraseChunks(text, { keep: [JR], fields: [main, "AI(언어)"] });
    assert.deepEqual(shape(chunks), [`${JR} 기준 ·`, `주 기술분야[(${main})]`], main);
    assert.equal(join2(chunks), text);
  }
  // 직급 이름을 지키지 않으면 그 안의 「 · 」에서도 나뉜다
  assert.equal(phraseChunks(`${JR} 기준 · 주 기술분야(PM)`).length, 3);
  for (const group of ["Professional", "리더(팀장·담당)"]) {
    const text = `${group} 기준 · 주 기술분야(DS(Data Analyst))`;
    assert.deepEqual(shape(phraseChunks(text, { keep: [group], fields: ["DS(Data Analyst)"] })), [`${group} 기준 ·`, "주 기술분야[(DS(Data Analyst))]"]);
  }
});

test("안내 상자 줄: 「멀티스킬 가점 ·」 / 「분야 등급 취득」, 「가점 없음」 / 「→ n점 (척도)」", () => {
  const fields = ["DS(Data Analyst)", "ERP(SD)"];
  assert.deepEqual(shape(phraseChunks("멀티스킬 가점 · ERP(SD) Advanced 취득", { fields })), ["멀티스킬 가점 ·", "[ERP(SD)] Advanced 취득"]);
  assert.deepEqual(shape(phraseChunks("멀티스킬 · Security(보안진단/침투테스트) 무등급", { fields: ["Security(보안진단/침투테스트)"] })),
    ["멀티스킬 ·", "[Security(보안진단/침투테스트)] 무등급"]);
  assert.deepEqual(shape(phraseChunks("Advanced 미만으로 가점 없음 → 3점 (양호)", { fields })), ["Advanced 미만으로 가점 없음", "→ 3점 (양호)"]);
  // 경계가 없는 글은 한 덩어리 · 짧은 이름(「-」)은 분야로 잡지 않는다
  assert.deepEqual(shape(phraseChunks("3점 (양호)", { fields: ["-"] })), ["3점 (양호)"]);
  assert.deepEqual(shape(phraseChunks(`${JR} 기준 · 주 기술분야(-)`, { keep: [JR], fields: ["-", ""] })), [`${JR} 기준 ·`, "주 기술분야(-)"]);
});

/** ReportCaseParts.tsx를 그대로 변환해 서버 렌더링한다 */
function loadParts(): Record<string, unknown> {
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
      const exists = (p: string) => { try { readFileSync(p); return true; } catch { return false; } };
      const path = [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")].find((p) => /\.tsx?$/.test(p) && exists(p));
      assert.ok(path, `${spec} (${file})`);
      return load(path);
    };
    vm.runInThisContext(`(function (exports, require, module) {${outputText}\n})`)(module.exports, localRequire, module);
    return module.exports;
  };
  return load(resolve(root, "src/components/ReportCaseParts.tsx"));
}

test("화면: 덩어리마다 .rr-phrase, 분야명은 그 안의 덩어리 · 문장 줄과 강조 줄은 낱말 · 구 단위(J101) · 글자는 원문", () => {
  const { renderToStaticMarkup } = require("react-dom/server") as typeof import("react-dom/server");
  const { createElement } = require("react") as typeof import("react");
  const parts = loadParts();
  const html = (type: unknown, props: object) => renderToStaticMarkup(createElement(type as never, props as never));
  const text = (h: string) => h.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&");

  const caption = `${JR} 기준 · 주 기술분야(DS(Data Analyst))`;
  const cap = html(parts.PhraseText, { text: caption, keep: [JR], fields: ["DS(Data Analyst)"] });
  assert.equal(text(cap), caption);
  assert.ok(cap.startsWith(`<span class="rr-phrase"><span class="rr-nowrap">${JR} 기준 ·</span></span> <span class="rr-phrase"><span class="rr-nowrap">주 기술분야</span><wbr/><span class="rr-phrase">`), cap);

  const note = html(parts.RuleNoteBox, { fields: ["ERP(SD)"], note: { tone: "multiskill", lines: [
    { text: "멀티스킬 가점 · ERP(SD) Basic 취득" }, { text: "3점 (양호) ", emph: "+1 → 4점 (우수)" },
  ] } });
  assert.equal(text(note), "멀티스킬 가점 · ERP(SD) Basic 취득3점 (양호) +1 → 4점 (우수)");
  assert.match(note, /<span class="rr-nowrap">멀티스킬 가점 ·<\/span><\/span> <span class="rr-phrase"><span class="rr-phrase">.*ERP.*<\/span> <span class="rr-nowrap">Basic 취득<\/span>/);
  // J101: 강조 줄도 구 단위다. 「3점 (양호)」 · 「→ 4점 (우수)」는 덩어리, 강조(strong)는 글자 그대로 남는다
  assert.ok(note.includes('<span class="rr-phrase">3점 <span class="rr-nowrap">(양호)</span></span>'), note);
  assert.match(note, /<span class="rr-phrase"><span class="rr-nowrap"><strong>→<\/strong><\/span><strong> <\/strong><strong>4점<\/strong>/);

  const sentence = "주 기술분야 Target 등급(Advanced) 달성 후 응시한 타 기술분야만 멀티스킬로 인정됩니다. 이번 ERP(SD) 결과는 역량평가에 반영되지 않습니다.";
  const rejected = html(parts.RuleNoteBox, { fields: ["ERP(SD)"], note: { tone: "excluded", lines: [{ text: sentence }] } });
  // J101: 문장은 낱말 사이에서 줄을 바꾸되, 문장 안의 구(주 기술분야 · Target 등급(…) · 타 기술분야 · 분야명)는 덩어리다
  assert.equal(text(rejected), sentence);
  for (const unit of ["주 기술분야", "타 기술분야만"]) assert.ok(rejected.includes(`<span class="rr-phrase">${unit}</span>`), unit);
  assert.match(rejected, /<span class="rr-phrase">Target <span class="rr-fb"><span>등급<\/span><\/span><wbr\/><span class="rr-fb"><span>\(Advanced\)<\/span>/);
  assert.ok(rejected.includes(" 달성 후 응시한 "), "구가 아닌 낱말은 그대로 둔다");
});

test("마크업 · CSS: 머리말 · 안내 상자 · 제목 · 가중치 칸이 구 단위로 줄을 바꾼다", () => {
  const report = read("components", "ResultReport.tsx");
  const css = read("components", "resultReport.css");
  assert.ok(report.includes("<small><PhraseText text={cv.ruleCaption} keep={[m.groupLabel]} fields={phraseFields} /></small>"));
  assert.ok(report.includes("<RuleNoteBox note={cv.ruleNote} fields={phraseFields} />"));
  assert.ok(report.includes("const phraseFields = [m.judgment?.mainField ?? \"\", m.stdField];"));
  // 03-② 제목 조각 사이는 진짜 빈칸이라 그 자리에서 줄을 바꿀 수 있다 (nowrap 안의 ::before 빈칸은 못 바꾼다)
  assert.ok(report.includes('{titleParts(p.title).map((part, i) => <Fragment key={i}>{i > 0 && " "}<span>{part}</span></Fragment>)}'));
  assert.doesNotMatch(css, /\.rr-rel-title h4 span \+ span::before/);
  assert.match(css, /\.rr-phrase\s*\{[^}]*display:\s*inline-block[^}]*max-width:\s*100%/);
  assert.match(css, /\.rr-nowrap\s*\{[^}]*white-space:\s*nowrap/);
  // 안내 상자 줄(>span)만 블록이고, 그 안의 덩어리 span은 블록이 아니다
  assert.match(css, /\.rr-comp-note > span\s*\{\s*display:\s*block/);
  assert.doesNotMatch(css, /\.rr-comp-note span\s*\{/);
  assert.match(css, /\.rr-comp-table td small\s*\{[^}]*white-space:\s*nowrap/);
});
