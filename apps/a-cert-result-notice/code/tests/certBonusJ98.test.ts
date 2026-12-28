// 자격증 가점 반영 방식 (결정기록 J98, Contoso 고객 담당자 11-18 「자격증 가점 반영 방식 안내」).
//   · 가점은 인사 「자격증 가점 여부」가 O(앞뒤 공백 · 대소문자 무시)일 때만 +5, 이름은 「가점 반영 자격증」을 ;로 나눠 적힌 순서대로 보인다
//   · 두 열 중 하나라도 없으면 변환 오류 · 업로드 거부, 두 열이 맞지 않는 행(E · F · G)은 경고만 한다
//   · 결과지 01-② 자격증 표: 1개 1행, 「+5」는 한 번만(병합 칸), 가점 0이면 「해당 없음 | 0」, 이름 없이 O면 「가점 자격증 보유」, 100점에서 잘리면 「(최대 100점)」
//   · 01-① 등급 · 01-④ · 메일은 가점 포함 최종점수, 02 기술전문성 진단은 본진단 점수 그대로
// 사람 · 자격증 값은 모두 가상이다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";
import { strToU8, zipSync } from "fflate";
import { loadHr } from "../src/engine/convert/crPeople.ts";
import { HR_BONUS_CERT } from "../src/engine/convert/crConstants.ts";
import { BONUS_HOLDER_LABEL, bonusCertRows, buildReportModel, type ReportInput, type ReportModel } from "../src/domain/reportModel.ts";
import { personalBodyHtml } from "../src/domain/noticeBody.ts";
import { bonusIssueNotes, checkHrBonusRows } from "../src/domain/hrBonusCheck.ts";
import { readXlsxRows } from "../src/data/xlsxHeaders.ts";
import { createMemoryStore } from "../src/engine/store/memory.ts";
import { createUploadScreen, type UploadSource } from "../src/domain/uploadScreen.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);

// ───────── 가상 xlsx ─────────
const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const RNS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG = "http://schemas.openxmlformats.org/package/2006/relationships";
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const esc = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const colName = (index: number) => { let name = ""; for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name; return name; };
function xlsx(rows: (string | number)[][]): Uint8Array {
  const body = rows.map((row, r) => `<row r="${r + 1}">${row.map((value, c) => {
    const ref = `${colName(c)}${r + 1}`;
    return typeof value === "number" ? `<c r="${ref}"><v>${value}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(value)}</t></is></c>`;
  }).join("")}</row>`).join("");
  return zipSync({
    "xl/worksheets/sheet1.xml": strToU8(`${HEAD}<worksheet xmlns="${MAIN}" xmlns:r="${RNS}"><sheetData>${body}</sheetData></worksheet>`),
    "xl/workbook.xml": strToU8(`${HEAD}<workbook xmlns="${MAIN}" xmlns:r="${RNS}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    "xl/_rels/workbook.xml.rels": strToU8(`${HEAD}<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${RNS}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`),
    "_rels/.rels": strToU8(`${HEAD}<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${RNS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    "[Content_Types].xml": strToU8(`${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'),
  });
}

// 가점 두 열은 일부러 표 가운데 · 뒤쪽에 둔다(열 위치는 상관없다). 「자격증 가점 여부 」 끝 공백은 Contoso 파일과 같다
const HR_HEADER = ["성명", "전자 메일 주소", "자격증 가점 여부 ", "부서", "직급", "26년 신청 분야", "신청차수", "26년 신청여부", "경력경로", "가점 반영 자격증"];
const person = (name: string, email: string, mark: string, certs: string) => [name, email, mark, "가상팀", "Professional", "PM", 1, "O", "Professional", certs];
const HR_ROWS = [
  ["(가상) 인사기본사항"], ["안내"],
  HR_HEADER,
  person("가가", "a@example.com", "O", "가상자격 Alpha"),
  person("나나", "b@example.com", " o ", " 가상자격 Beta ;; 가상자격 Gamma - Very Long Professional Certificate Name ; 가상자격 Beta "),
  person("다다", "c@example.com", "", ""),
  person("라라", "d@example.com", "X", ""),
  person("마마", "e@example.com", "O", ""),
  person("바바", "f@example.com", "", "가상자격 Delta"),
  person("사사", "g@example.com", "○", "가상자격 Alpha"),
  person("아아", "h@example.com", "0", ""),
];
const hrFile = (rows: (string | number)[][]) => ({ name: "(가상) 인사기본사항_20261118.xlsx", serverRelativePath: "/가상/인사.xlsx", bytes: xlsx(rows) });
const without = (column: string) => HR_ROWS.map((row, i) => i < 2 ? row : row.filter((_, c) => HR_HEADER[c].trim() !== column));

// ───────── 변환기 ─────────

test("변환: O만 +5, 이름은 ;로 나눠 trim · 빈 항목 버림 · 적힌 순서(같은 이름은 한 번), X · 빈칸 · ○ · 0은 가점 없음", () => {
  const hr = loadHr(hrFile(HR_ROWS));
  const bonus = (email: string) => hr.bonus.get(email);
  assert.deepEqual(bonus("a@example.com"), { bonus: true, names: ["가상자격 Alpha"] });
  assert.deepEqual(bonus("b@example.com"), { bonus: true, names: ["가상자격 Beta", "가상자격 Gamma - Very Long Professional Certificate Name"] });
  assert.deepEqual(bonus("e@example.com"), { bonus: true, names: [] }, "E: O인데 이름 없음도 +5");
  for (const email of ["c@example.com", "d@example.com", "g@example.com", "h@example.com"]) assert.equal(bonus(email)!.bonus, false, email);
  assert.deepEqual(bonus("f@example.com"), { bonus: false, names: ["가상자격 Delta"] }, "F: 이름만 있으면 0점");
});

test("변환: 두 열이 맞지 않는 사람을 E · F · G로 한 줄에 알리고, X는 알리지 않는다(Contoso 11-19 확인)", () => {
  const warning = loadHr(hrFile(HR_ROWS)).warnings.find((w) => w.includes("자격증 가점 두 열"));
  assert.ok(warning, "경고가 있다");
  assert.match(warning, /서로 맞지 않는 4명/);
  assert.match(warning, /⚠ 자격증명 누락 1명\(가점 여부 O인데 가점 반영 자격증이 빈칸 → \+5점, 결과지에는 「가점 자격증 보유」\)/);
  assert.match(warning, /⚠ O 표시 없음 \(자격증명만 있음\) 1명/);
  assert.match(warning, /⚠ 가점 여부 값 확인 \(O·빈칸 외 값\) 2명\(값: 0 1명, ○ 1명 → 가점 0점\)/);
  assert.doesNotMatch(warning, /라라|d@example/, "개인 이름 · 메일은 싣지 않는다");
});

test("변환: 가점 두 열 중 하나라도 없으면 대체 판정 없이 오류이고, 없는 열을 알려 준다", () => {
  for (const column of ["자격증 가점 여부", "가점 반영 자격증"]) {
    assert.throws(() => loadHr(hrFile(without(column))), (error: Error) => {
      assert.match(error.message, new RegExp(`필수 열을 찾지 못했습니다: ${column}`));
      assert.match(error.message, /두 열로만 정하므로 두 열이 모두 있어야 합니다/);
      return true;
    }, column);
  }
  // 예전 자격명 · 취득일만 있는 파일도 오류다
  const old = without("가점 반영 자격증").map((row, i) => i === 2 ? [...row, "자격명", "취득일"] : i < 2 ? row : [...row, "가상자격 Alpha", "2026-01-01"]);
  assert.throws(() => loadHr(hrFile(old)), /가점 반영 자격증/);
});

// ───────── 업로드 화면 ─────────

test("업로드 점검: Excel 행 번호와 이름으로 E · F · G 행을 알리고, 종류마다 10행까지만 이름을 보인다", () => {
  const check = checkHrBonusRows(readXlsxRows(xlsx(HR_ROWS)).rows);
  assert.deepEqual(check.missing, []);
  assert.deepEqual(check.issues.map((i) => [i.row, i.name, i.kind, i.value]), [[8, "마마", "E", ""], [9, "바바", "F", ""], [10, "사사", "G", "○"], [11, "아아", "G", "0"]]);
  assert.deepEqual(bonusIssueNotes(check.issues), [
    "⚠ 자격증명 누락 1행(가점 여부 O인데 가점 반영 자격증이 빈칸 → +5점, 결과지에는 「가점 자격증 보유」): 8행 마마. 올리기는 합니다. 인사 파일을 확인해 주세요.",
    "⚠ O 표시 없음 (자격증명만 있음) 1행(가점 반영 자격증만 있고 가점 여부가 O가 아님 → 가점 0점, 결과지에는 「해당 없음」): 9행 바바. 올리기는 합니다. 인사 파일을 확인해 주세요.",
    "⚠ 가점 여부 값 확인 (O·빈칸 외 값) 2행(가점 여부가 O · 빈칸 · X 외의 값 → 가점 0점): 10행 사사(값: ○), 11행 아아(값: 0). 올리기는 합니다. 인사 파일을 확인해 주세요.",
  ]);
  const many = Array.from({ length: 12 }, (_, i) => ({ row: i + 4, name: `가상${i}`, kind: "E" as const, value: "" }));
  assert.match(bonusIssueNotes(many)[0], /12행\(.*13행 가상9 외 2행\./);
});

const enc = new TextEncoder();
const source = (name: string, bytes: Uint8Array): UploadSource => ({ name, size: bytes.byteLength, read: async () => bytes.slice() });
function uploadScreen() {
  const now = () => new Date("2026-11-18T09:00:00.000Z");
  const { store, memory } = createMemoryStore({ now, retryDelayMs: 0, latencyMs: 0 });
  for (const name of ["2026 기술인증제 및 기준 정보 통합파일.xlsx", "(Contoso)(공유)기술분야별 핵심스킬 정의_261026.xlsx"]) memory.seed(`원천/2026-1/${name}`, enc.encode(name));
  return createUploadScreen({ store, now });
}

test("업로드 화면: 가점 열이 없는 인사 파일은 올리지 않고 없는 열을 알리며, 열이 다 있으면 올리되 맞지 않는 행을 알린다", async () => {
  const HR = "2026 인사기본사항.xlsx";
  let screen = uploadScreen();
  await screen.add([source(HR, xlsx(without("가점 반영 자격증")))]);
  let row = screen.getState().rows[0];
  assert.equal(row.state, "rejected");
  assert.equal(row.reason, "인사 파일에서 자격증 가점 열을 찾지 못해 올리지 않습니다: 「가점 반영 자격증」. 자격증 가점은 「자격증 가점 여부」(O면 +5점)와 「가점 반영 자격증」(결과지에 보일 자격증 이름, 여러 개면 ;로 구분) 두 열로만 정하므로 두 열이 모두 있어야 합니다(열 위치는 상관없고 열 이름이 같아야 합니다). 열 이름을 고쳐 저장한 뒤 다시 올려 주세요.");

  screen = uploadScreen();
  await screen.add([source(HR, xlsx(HR_ROWS))]);
  row = screen.getState().rows[0];
  assert.notEqual(row.state, "rejected");
  assert.equal(row.notes.filter((n) => n.startsWith("⚠")).length, 3);
});

// ───────── 결과지 · 메일 ─────────

const input = (mainRaw: number, bonusCerts: ReportInput["bonusCerts"]): ReportInput => ({
  name: "가상인물", rank: "Professional", isLeader: false, stdField: "PM", roundLabel: "1차수", mainRaw, vibeConverted: null, bonusCerts,
  lastYear: null, year: 2026, overallComment: "가상 총평입니다.", strengths: ["가상 강점"], improvements: ["가상 보완점"],
  skills: [{ id: "A", name: "가상 스킬", earned: 20, max: 25, comment: "가상 코멘트입니다." }],
});
const cert = (name: string) => ({ name, points: 5 });

test("01-② 자격증 행: 0이면 빈 목록(해당 없음), 이름 순서대로 한 번씩, 이름 없거나 옛 HR_BONUS_CERT면 「가점 자격증 보유」", () => {
  assert.deepEqual(bonusCertRows(0, [cert("가상자격 Alpha")]), [], "가점 0이면 이름이 있어도 해당 없음");
  assert.deepEqual(bonusCertRows(5, [cert("가상자격 B"), cert("가상자격 A"), cert("가상자격 B")]), ["가상자격 B", "가상자격 A"]);
  assert.deepEqual(bonusCertRows(5, []), [BONUS_HOLDER_LABEL]);
  assert.deepEqual(bonusCertRows(5, [cert(HR_BONUS_CERT)]), [BONUS_HOLDER_LABEL], "J98 전 처리 결과도 다시 처리 없이 어색한 문구가 없다");
});

test("Case A · C · D · E: 결과지 모델의 가점 · 최종점수 · (최대 100점), 등급 · 01-④는 최종점수, 02는 본진단 점수", () => {
  const a = buildReportModel(input(80, []));
  assert.deepEqual([a.certBonusText, a.finalScoreText, a.scoreCapped, a.certRows], ["0", "80", false, []]);

  const c = buildReportModel(input(87, [cert("가상자격 Alpha"), cert("가상자격 Beta"), cert("가상자격 Gamma - Very Long Professional Certificate Name")]));
  assert.deepEqual([c.certBonusText, c.finalScoreText, c.scoreCapped, c.certRows.length], ["5", "92", false, 3]);
  assert.equal(c.grade, "Expert", "등급은 가점 포함 92점");
  assert.equal(c.mainRawText, "87", "02 본진단 점수는 그대로");
  assert.equal(c.competency.level, buildReportModel(input(92, [])).competency.level, "01-④는 가점 포함 최종점수 기준");
  assert.notEqual(c.competency.level, buildReportModel(input(87, [])).competency.level);

  const d = buildReportModel(input(98, [cert("가상자격 Alpha")]));
  assert.deepEqual([d.certBonusText, d.finalScoreText, d.scoreCapped, d.mainRawText], ["5", "100", true, "98"]);
  assert.equal(buildReportModel(input(95, [cert("가상자격 Alpha")])).scoreCapped, false, "딱 100이면 잘린 것이 아니다");

  const e = buildReportModel(input(70, [cert(HR_BONUS_CERT)]));
  assert.deepEqual([e.finalScoreText, e.certRows], ["75", [BONUS_HOLDER_LABEL]]);

  const mail = personalBodyHtml(c, {});
  assert.ok(mail.includes(">92<"), "메일은 최종점수");
  assert.ok(!personalBodyHtml(e, {}).includes(HR_BONUS_CERT));
});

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
const certTable = (html: string) => { const at = html.indexOf("<table", html.indexOf('class="rr-cert"')); return html.slice(at, html.indexOf("</table>", at)); };
const section02 = (html: string) => html.slice(html.indexOf("<span>02</span>"), html.indexOf("<span>03</span>"));

test("결과지 화면: Case C는 3행에 「+5」 한 번(병합 칸), Case A는 「해당 없음 | 0」, Case D는 「(최대 100점)」, Case E는 「가점 자격증 보유」", () => {
  const c = renderReport(buildReportModel(input(87, [cert("가상자격 Alpha"), cert("가상자격 Beta"), cert("가상자격 Gamma")])));
  const table = certTable(c);
  assert.equal((table.match(/<tr>/g) ?? []).length, 4, "머리 1 + 자격증 3행");
  assert.equal((table.match(/\+5/g) ?? []).length, 1, "+5는 한 번");
  assert.match(table, /rowSpan="3"|rowspan="3"/);
  assert.doesNotMatch(table, />-</, "나머지 행에 「-」가 없다");
  assert.match(c.replace(/<[^>]+>/g, ""), /※ 분야별 가점 자격증 보유 시 \+5점 \(개수 무관, 최대 5점\)/);
  assert.match(c, /\(5점 만점\)/);
  assert.doesNotMatch(c, /최대 100점\)/);
  assert.doesNotMatch(section02(c), /가점/, "02 기술전문성 진단에는 가점 문구가 없다");
  assert.match(section02(c), /본 진단 원점수 <b>87<\/b>점/);

  assert.match(certTable(renderReport(buildReportModel(input(80, [])))), /<td>해당 없음<\/td><td class="rr-cert-pts">0<\/td>/);
  assert.match(renderReport(buildReportModel(input(98, [cert("가상자격 Alpha")]))), /<b>100<\/b><small>\(최대 100점\)<\/small>/);
  const e = renderReport(buildReportModel(input(70, [cert(HR_BONUS_CERT)])));
  assert.match(certTable(e), /<td>가점 자격증 보유<\/td>/);
  assert.ok(!e.includes(HR_BONUS_CERT), "「자격증 가점 대상(인사 정보)」은 결과지에 나오지 않는다");
});
