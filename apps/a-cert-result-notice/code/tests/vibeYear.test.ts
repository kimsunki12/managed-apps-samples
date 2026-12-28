// 연도별 바이브코딩 켜고 끄기 (결정기록 J73). Contoso 11/9: 「바이브코딩 대상자는 금년도에만 내부 사정으로 비대상자와 동일하게 취급해서 레포트 제작.
// 내년에는 이전에 설계했던 것과 동일한 로직」. 공용 사례 tests/fixtures/vibeYearCases.json을 Python(backend/test_vibe_year.py)과 함께 읽는다.
//   · 연도 스위치: 앱(src/domain/vibeFields.ts)과 처리 원본(process_inputs.py)의 VIBE_OFF_YEARS가 같다
//   · 점수: 2026년은 SW(WEB) · SW(APP) · AA도 본진단 100%, 바이브 점수 없음. 2027년은 예전처럼 80% + 바이브
//   · 처리: 같은 목업 입력(가상 10명)을 앱 안 채점(src/engine/score)과 Python 처리에 넣어 결과 글자가 바이트까지 같다
//   · 결과지 · 메일: 2026년 SW(WEB) Case A 응시자는 일반 양식이라 「바이브」 글자가 없다
// 사람은 모두 가상 인물이다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";
import { computeScore, type Grade } from "../src/domain/certRules.ts";
import { VIBE_OFF_YEARS, VIBE_FIELDS, isVibeFieldInYear, vibeEnabledInYear, vibeFieldsForYear } from "../src/domain/vibeFields.ts";
import { VIBE_OFF_YEARS as CONVERTER_OFF_YEARS, vibeEnabled } from "../src/engine/convert/processInputs.ts";
import { tryScoreInputs } from "../src/engine/score/index.ts";
import { reportInputFromCandidate } from "../src/domain/fromCandidate.ts";
import { buildReportModel, type ReportModel } from "../src/domain/reportModel.ts";
import { personalBodyHtml } from "../src/domain/noticeBody.ts";
import { noticeBodyHtml, noticeValues } from "../src/domain/noticeMail.ts";
import type { JudgingSettings } from "../src/domain/caseJudging.ts";
import type { BatchRound, CandidateRecord } from "../src/data/store.ts";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const root = here("..");

interface PersonExpect { isVibeTrack: boolean; mainExamWeighted: number; vibeStatus: string; finalScore: number; finalGrade: Grade }
interface ProcessingCase {
  id: string; description: string; year: number; rules: unknown;
  expect: { ok: true; vibeTracks: string[]; warnings: Record<string, number>; people: Record<string, PersonExpect> } | { ok: false; code: string };
}
const fixture = JSON.parse(readFileSync(here("./fixtures/vibeYearCases.json"), "utf8")) as {
  offYears: number[];
  years: { year: number; vibeEnabled: boolean }[];
  fields: { field: string; year: number; isVibe: boolean }[];
  scores: { id: string; field: string; year: number; mainRaw: number; vibe: number | null; bonusCert: boolean; isVibe: boolean;
    mainWeighted: number; vibePoints: number; finalScore: number; grade: Grade }[];
  processing: ProcessingCase[];
};

test("연도 스위치: 앱 · 변환기 · 처리 원본이 같은 연도(2026)에 바이브를 끈다", () => {
  assert.deepEqual([...VIBE_OFF_YEARS], fixture.offYears);
  assert.equal(CONVERTER_OFF_YEARS, VIBE_OFF_YEARS, "변환기는 앱의 목록을 그대로 다시 내보낸다");
  for (const { year, vibeEnabled: on } of fixture.years) {
    assert.equal(vibeEnabledInYear(year), on, String(year));
    assert.equal(vibeEnabled(year), on, String(year));
    assert.deepEqual(vibeFieldsForYear(year), on ? VIBE_FIELDS : [], String(year));
  }
  const python = readFileSync(resolve(root, "agents/certification-operations/behaviors/contoso-processing/scripts/process_inputs.py"), "utf8");
  const listed = python.match(/^VIBE_OFF_YEARS = \(([^)]*)\)/m);
  assert.ok(listed, "process_inputs.py에 VIBE_OFF_YEARS가 없습니다");
  assert.deepEqual(listed[1].split(",").map((s) => s.trim()).filter(Boolean).map(Number), fixture.offYears, "처리 원본의 VIBE_OFF_YEARS가 앱과 다릅니다");
});

test("분야 × 연도: 2026년은 어느 분야도 바이브 대상이 아니고, 2027년은 SW(WEB) · SW(APP) · AA(· 직무명 SW개발 · SW(SE))만 대상", () => {
  for (const { field, year, isVibe } of fixture.fields) assert.equal(isVibeFieldInYear(field, year), isVibe, `${field} ${year}`);
  assert.equal(isVibeFieldInYear("SW(SE)", 2026), false);
  assert.equal(isVibeFieldInYear("SW(SE)", 2027), true);
});

test("점수: 2026년 바이브 대상 분야는 본진단 100% · 바이브 0점, 2027년은 80% + 바이브 (앱 점수 규칙 · 결과지 모델)", () => {
  for (const c of fixture.scores) {
    const isVibe = isVibeFieldInYear(c.field, c.year);
    assert.equal(isVibe, c.isVibe, c.id);
    const s = computeScore({ stdField: c.field, mainRaw: c.mainRaw, vibeConverted: c.vibe, hasBonusCert: c.bonusCert, isVibe });
    assert.deepEqual([s.isVibe, s.mainWeighted, s.vibe, s.finalScore, s.grade], [c.isVibe, c.mainWeighted, c.vibePoints, c.finalScore, c.grade], c.id);
    // 처리 값 없이 결과지 모델이 스스로 계산할 때도 연도를 따른다
    const m = buildReportModel({
      name: "가상인물", rank: "Specialist", isLeader: false, stdField: c.field, roundLabel: "1차", year: c.year, lastYear: null,
      mainRaw: c.mainRaw, vibeConverted: c.vibe, bonusCerts: c.bonusCert ? [{ name: "인정 자격증", points: 5 }] : [],
      skills: [], overallComment: "", strengths: [], improvements: [],
    });
    assert.deepEqual([m.isVibe, m.grade], [c.isVibe, c.grade], `${c.id} 결과지 모델`);
  }
});

// ── 처리: 앱 안 채점(TS)과 Python 처리가 같은 입력에서 같은 결과 ──
function findPython(): string | undefined {
  const env = { ...process.env, PYTHONUTF8: "1", PYTHONDONTWRITEBYTECODE: "1" };
  return (process.platform === "win32" ? ["python", "py"] : ["python3", "python"])
    .find((command) => spawnSync(command, ["-c", "import openpyxl, docx"], { env, timeout: 60_000 }).status === 0);
}

const serialOf = (email: string) => email.split("@")[0].split(".").at(-1) as string;

function checkExpect(c: ProcessingCase, outcome: { ok: true; full: string } | { ok: false; code: string }, who: string) {
  assert.equal(outcome.ok, c.expect.ok, `${who} ${c.id}`);
  if (!c.expect.ok || !outcome.ok) {
    assert.equal((outcome as { code: string }).code, (c.expect as { code: string }).code, `${who} ${c.id}`);
    return;
  }
  const result = JSON.parse(outcome.full) as { candidates: (PersonExpect & { email: string; track: string; mainExamRaw: number; vibeConverted: number | null })[];
    warnings?: { code: string; count?: number }[] };
  const expect = c.expect;
  assert.deepEqual([...new Set(result.candidates.filter((p) => p.isVibeTrack).map((p) => p.track))].sort(), expect.vibeTracks, `${who} ${c.id} 바이브 대상`);
  const warnings = Object.fromEntries((result.warnings ?? []).map((w) => [w.code, w.count]));
  for (const code of ["VIBE_OFF_YEAR", "VIBE_ROW_IGNORED"]) assert.equal(warnings[code], expect.warnings[code], `${who} ${c.id} ${code}`);
  const bySerial = new Map(result.candidates.map((p) => [serialOf(p.email), p]));
  for (const [serial, values] of Object.entries(expect.people)) {
    const p = bySerial.get(serial);
    assert.ok(p, `${who} ${c.id} 가상 번호 ${serial}`);
    for (const [key, value] of Object.entries(values)) assert.equal(p[key as keyof PersonExpect], value, `${who} ${c.id} ${serial} ${key}`);
  }
  if (fixture.offYears.includes(c.year)) {
    for (const p of result.candidates) {
      assert.equal(p.isVibeTrack, false, `${who} ${c.id}`);
      assert.equal(p.mainExamWeighted, p.mainExamRaw, `${who} ${c.id} 본진단 100%`);
      assert.equal(p.vibeConverted, null, `${who} ${c.id} 바이브 점수 없음`);
    }
  }
}

test("처리: 같은 목업 입력에서 앱 안 채점과 Python 처리의 결과 글자가 같고, 공용 사례의 기대값과 맞다 (2026 꺼짐 · 저장 규칙 0.8 무시, 2027 켜짐 · 정지)", { timeout: 300_000 }, (t) => {
  const python = findPython();
  if (!python) {
    const reason = "Python 또는 openpyxl · python-docx가 없어 처리 사례를 확인하지 못했습니다. 설치한 뒤 다시 실행하세요.";
    console.warn(`⚠ ${reason}`);
    t.skip(reason);
    return;
  }
  const out = mkdtempSync(join(tmpdir(), "vibe-year-"));
  try {
    const env = { ...process.env, PYTHONUTF8: "1", PYTHONDONTWRITEBYTECODE: "1" };
    const run = spawnSync(python, [here("./support/vibe_year_cases.py"), "--out", out], { cwd: root, env, encoding: "utf8", timeout: 240_000 });
    assert.equal(run.error, undefined, String(run.error));
    assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
    for (const c of fixture.processing) {
      const pythonOutcome = JSON.parse(readFileSync(join(out, c.id, "python.json"), "utf8")) as { ok: true; full: string } | { ok: false; code: string };
      checkExpect(c, pythonOutcome, "Python");
      const files = new Map<string, Uint8Array>();
      for (const file of readdirSync(join(out, c.id, "inputs"))) files.set(file, new Uint8Array(readFileSync(join(out, c.id, "inputs", file))));
      const scored = tryScoreInputs(files, { batchKey: `${c.year}-1`, runId: "vibe-year-run" });
      const appOutcome = scored.ok ? { ok: true as const, full: scored.output.fullText } : { ok: false as const, code: scored.failure.code };
      checkExpect(c, appOutcome, "앱");
      if (pythonOutcome.ok && appOutcome.ok) assert.equal(appOutcome.full === pythonOutcome.full, true, `${c.id}: 앱 안 채점과 Python 처리의 결과 글자가 다릅니다`);
    }
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

// ── 결과지 · 메일: 2026년 SW(SE)(WEB) Case A 가상 응시자 ──
const batch2026 = { year: 2026, round: 1, examDate: "2026.10.17" } as BatchRound;
const settings: JudgingSettings = { jobChangeEmployeeNos: [], version: null, loaded: true };
/** 2026년 처리가 내보낸 SW(WEB) 응시자: 주 기술분야 SW(SE)(25년 SW · WEB Basic)로 응시해 Advanced, 바이브 대상 아님(isVibeTrack false) */
const webCaseA = (over: Partial<CandidateRecord> = {}) => ({
  id: "P-vibe-year-web", name: "가상인물", dept: "가상 담당 · 가상 팀", rank: "Specialist", email: "demo.web@example.com", employeeNo: "900901",
  track: "SW(WEB)", isVibeTrack: false, examDate: "2026.10.17",
  mainExamRaw: 80, mainExamWeighted: 80, vibeRaw: null, vibeConverted: null, vibeStatus: "해당없음", combinedScore: 80,
  certBonus: 0, rawTotalBeforeCap: 80, finalScore: 80, finalGrade: "Advanced", effectiveGrade: "Advanced", nextGradeName: "Expert", pointsToNextGrade: 10,
  certificates: [], yearlyTrend: [{ year: 2025, score: 70, grade: "Basic" }],
  aiSummaryComment: "본진단에서 웹 개발 핵심 역량을 고르게 보여 주셨습니다.", strengthBullets: ["화면 설계 문항 정답률이 높습니다."], weaknessBullets: ["성능 최적화 문항을 보완하시기 바랍니다."],
  skills: [
    { code: "A", title: "프론트엔드 구현", earned: 20, max: 25, correctCount: 4, totalCount: 5, rate: 80, aiComment: "구현 문항을 잘 푸셨습니다." },
    { code: "B", title: "백엔드 연동", earned: 15, max: 25, correctCount: 3, totalCount: 5, rate: 60, aiComment: "연동 문항을 보완하시기 바랍니다." },
  ],
  profile: {
    경력경로: "", 리더여부: "N", "26년평가대상자": "Y", "26년기술인증제평가대상자": "Y", 주기술분야: "SW(SE)", 주직무신청여부: "YES",
    "25년기술분야": "SW", "25년세부분야": "WEB", "25년등급": "Basic", "25년점수": "70", 응시분야: "SW(SE)(Web 개발)",
  },
  ...over,
}) as unknown as CandidateRecord;

const strings = (value: unknown): string[] =>
  typeof value === "string" ? [value] : Array.isArray(value) ? value.flatMap(strings)
    : value && typeof value === "object" ? Object.values(value).flatMap(strings) : [];

/** ResultReport.tsx를 그대로 변환해 서버 렌더링한다 (CSS · 이미지는 빈 값) */
function loadResultReport(): (props: { m: ReportModel }) => unknown {
  const require = createRequire(import.meta.url);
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
  return load(resolve(root, "src/components/ResultReport.tsx")).ResultReport as (props: { m: ReportModel }) => unknown;
}

test("결과지 · 메일: 2026년 SW(SE)(WEB) Case A 응시자는 일반 양식이라 「바이브」 글자가 하나도 없다 (부제 · 등급 범위 줄 · 산식 바이브 행 없음)", () => {
  const m = buildReportModel(reportInputFromCandidate(webCaseA(), batch2026, settings));
  assert.equal(m.judgment?.caseCode, "A");
  assert.deepEqual([m.isVibe, m.mainWeightedText, m.finalScoreText, m.grade, m.weightPct], [false, "80", "80", "Advanced", 16]);
  assert.deepEqual(strings(m).filter((s) => s.includes("바이브")), [], "결과지 모델");

  const require = createRequire(import.meta.url);
  const { renderToStaticMarkup } = require("react-dom/server") as typeof import("react-dom/server");
  const { createElement } = require("react") as typeof import("react");
  const ResultReport = loadResultReport();
  const html = renderToStaticMarkup(createElement(ResultReport as never, { m }));
  assert.ok(html.includes("가상인물") && html.includes(">80<"), "결과지가 그려졌다");
  assert.equal((html.match(/바이브/g) ?? []).length, 0, "결과지 화면");
  assert.doesNotMatch(html, /class="rr-sub"/, "부제가 없다");
  assert.equal(html.includes(`class="rr-card-sub">${m.gradeRangeText}<`), false, "등급 범위 줄이 없다");

  const mail = personalBodyHtml(m, {});
  assert.equal((mail.match(/바이브/g) ?? []).length, 0, "안내 메일 본문");
  assert.equal(noticeBodyHtml(2026).includes("바이브"), false, "공통 안내 메일");
  assert.ok(noticeValues(m).every((v) => !v.includes("바이브")));

  // 같은 사람이 바이브를 반영하는 연도(2027)라면 처리가 isVibeTrack true로 내보내고, 결과지는 예전처럼 통합 양식이다
  const on = buildReportModel(reportInputFromCandidate(webCaseA({
    isVibeTrack: true, vibeConverted: 15, vibeStatus: "응시완료", mainExamWeighted: 64, combinedScore: 79, rawTotalBeforeCap: 79, finalScore: 79,
    pointsToNextGrade: 11, examDate: "2027.10.17",
  } as Partial<CandidateRecord>), { ...batch2026, year: 2027, examDate: "2027.10.17" } as BatchRound, settings));
  assert.deepEqual([on.isVibe, on.mainWeightedText, on.vibeText, on.finalScoreText], [true, "64", "15", "79"]);
  assert.ok((renderToStaticMarkup(createElement(ResultReport as never, { m: on })).match(/바이브/g) ?? []).length > 0, "2027년은 바이브 양식");
});
