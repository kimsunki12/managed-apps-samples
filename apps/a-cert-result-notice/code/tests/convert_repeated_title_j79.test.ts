// 같은 제목 문항과 쉼표만 다른 제목(결정기록 J79). 11/3 ERP(FI) 자료의 모양:
//   · 1차수(Set01): 15 · 16번 문항 제목이 둘 다 「SAP S/4 HANA CLOUD 문제 유형 단답형」이고 Monito 점수 열 이름도 둘 다 「[점수] - SAP S/4 HANA CLOUD」
//   · 2차수(Set02): 매핑 제목에는 쉼표가 있고 Monito 열 이름은 그 자리가 줄바꿈이다
// tests/support/repeated_title_j79_cases.py가 표준 모의 원본(가상 인물)을 이 모양으로 고치고(11/3 Set02 Word가 없어 Word 제목은 Monito 제목과
// 매핑으로 지은 가짜 제목) Python 변환 · 처리 계획 · 채점 처리 결과를 적는다. 같은 입력을 앱 안 변환기(src/engine/convert) · 채점(src/engine/score)에
// 넣어 두 문항이 따로 점수 · 핵심스킬 · 결과(맞힌 · 틀린 문항)에 보이고 결과가 Python과 같은지 본다. 사람은 모두 가상 인물이다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { convertSourcesSync } from "../src/engine/convert/index.ts";
import { APP_CRITERIA_VERSION } from "../src/engine/convert/crConstants.ts";
import { defaultArgs, runConverter } from "../src/engine/convert/crRun.ts";
import { rowsOf } from "../src/engine/convert/crSources.ts";
import { readDocxTables } from "../src/engine/convert/docxRead.ts";
import { buildPlan } from "../src/engine/convert/intakePlan.ts";
import { PyFloat, type Cell } from "../src/engine/convert/pyvalue.ts";
import { RunLog, type OutputTree, type SourceFile } from "../src/engine/convert/types.ts";
import { tryScoreInputs } from "../src/engine/score/index.ts";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const root = here("..");

type Skills = Array<[string, string[], string[]]>;
interface Processed { questions: Array<[string, string]>; candidates: Record<string, Skills> }
interface SittingResult { participants: number; warnings: string[]; responses: unknown[][]; doc: Array<[string, string]>; processed: Processed }
interface PlanRow { key: string; field: string; round: number; participants: number; headcount: number; issues: string[]; ready: boolean }
interface Cases {
  field: string; vibeTracks: string; same: string; runId: string; repeatedSkills: [string, string]; repeatedTakers: number; prefix: Array<[string, string]>;
  commaMapping: string[]; commaSkills: string[]; sittings: Record<string, string>; python: Record<string, SittingResult>; plan: PlanRow[];
}

function findPython(): string | undefined {
  const env = { ...process.env, PYTHONUTF8: "1", PYTHONDONTWRITEBYTECODE: "1" };
  return (process.platform === "win32" ? ["python", "py"] : ["python3", "python"])
    .find((command) => spawnSync(command, ["-c", "import openpyxl, docx"], { env, timeout: 60_000 }).status === 0);
}

function sourceFiles(folder: string): SourceFile[] {
  const files: SourceFile[] = [];
  const walk = (directory: string) => {
    for (const name of readdirSync(directory).sort()) {
      const path = join(directory, name);
      if (statSync(path).isDirectory()) walk(path);
      else files.push({ name, serverRelativePath: `/${relative(folder, path).split("\\").join("/")}`, bytes: new Uint8Array(readFileSync(path)) });
    }
  };
  walk(folder);
  return files;
}

const plainCell = (cell: Cell): unknown => (cell instanceof PyFloat ? cell.value : cell);

function sheetValues(bytes: Uint8Array | undefined, name: string): unknown[][] {
  assert.ok(bytes, `${name} 파일이 없습니다`);
  const [header, rows] = rowsOf({ name, serverRelativePath: "/" + name, bytes });
  return [header, ...rows].map((row) => row.map(plainCell));
}

function docQuestions(bytes: Uint8Array | undefined, name: string): Array<[string, string]> {
  assert.ok(bytes, `${name} 파일이 없습니다`);
  return readDocxTables(bytes).map((table) => {
    const cells = new Map(table.rows.map((row) => [row.cellTexts[0], row.cellTexts[1]]));
    return [cells.get("문항 제목") ?? "", cells.get("핵심스킬") ?? ""];
  });
}

function processed(inputs: Map<string, Uint8Array>, batchKey: string, runId: string): Processed {
  const scored = tryScoreInputs(inputs, { batchKey, runId });
  assert.ok(scored.ok, `${batchKey}: 채점 처리가 실패했습니다 ${scored.ok ? "" : JSON.stringify(scored.failure)}`);
  const tree = JSON.parse(scored.output.fullText) as {
    questions: Array<{ title: string; skill: string }>;
    candidates: Array<{ email: string; skills: Array<{ title: string; correctQuestions: string[]; wrongQuestions: string[] }> }>;
  };
  return {
    questions: tree.questions.map((question) => [question.title, question.skill]),
    candidates: Object.fromEntries(tree.candidates.map((candidate) => [
      candidate.email, candidate.skills.map((skill): [string, string[], string[]] => [skill.title, skill.correctQuestions, skill.wrongQuestions]),
    ])),
  };
}

// 변환 대상이 아닌 분야를 알리는 경고는 앱 변환기만 「분야 미확인」으로 다르게 적는다(11fd789, realDataCompat.test.ts). 이 경고만 빼고 견준다.
const comparable = (warnings: string[]) => warnings.filter((w) => !/^분야 미확인 |변환 대상 분야가 아니어서 건너뛰었다/.test(w));

const decoder = new TextDecoder("utf-8");
const json = (bytes: Uint8Array | undefined) => JSON.parse(decoder.decode(bytes)) as Record<string, unknown>;

test("J79: 같은 제목 두 문항은 순서로 따로 잇고 쉼표만 다른 제목은 하나로 맞을 때 잇는다 (앱 변환기 · 채점 = Python)", { timeout: 600_000 }, (t) => {
  const python = findPython();
  if (!python) {
    const reason = "Python 또는 openpyxl · python-docx가 없어 J79 사례를 확인하지 못했습니다. 설치한 뒤 다시 실행하세요.";
    console.warn(`⚠ ${reason}`);
    t.skip(reason);
    return;
  }
  const out = mkdtempSync(join(tmpdir(), "repeated-title-j79-"));
  try {
    const env = { ...process.env, PYTHONUTF8: "1", PYTHONDONTWRITEBYTECODE: "1" };
    const run = spawnSync(python, [here("./support/repeated_title_j79_cases.py"), "--out", out], { cwd: root, env, encoding: "utf8", timeout: 300_000 });
    assert.equal(run.error, undefined, String(run.error));
    assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
    const cases = JSON.parse(readFileSync(join(out, "cases.json"), "utf8")) as Cases;
    const files = sourceFiles(join(out, "inputs"));
    const [first, second] = Object.keys(cases.sittings);
    const same = [`${cases.same} (1)`, `${cases.same} (2)`];

    // ── Python 쪽 기대: 같은 제목 두 문항은 (1) · (2)로 따로 있고 매핑 행 순서대로 핵심스킬이 붙는다. 쉼표만 다른 제목은 매핑의 핵심스킬을 받는다 ──
    const one = cases.python[first];
    assert.deepEqual(one.doc.slice(14, 16), [[same[0], cases.repeatedSkills[0]], [same[1], cases.repeatedSkills[1]]]);
    assert.notEqual(cases.repeatedSkills[0], cases.repeatedSkills[1], "두 문항의 핵심스킬이 달라야 순서로 이었는지 보인다");
    assert.ok(one.warnings.some((w) => w.includes("제목이 같은 문항이 있어") && w.includes("(1)·(2)")), "같은 제목 문항은 경고로 알린다");
    assert.deepEqual(one.doc.slice(7, 9), cases.prefix, "「지능형 ERP」는 「문제 유형」 꼬리를 뗀 매핑 제목과 맞아 그 행의 핵심스킬을 받는다");
    assert.notEqual(cases.prefix[0][1], cases.prefix[1][1], "두 문항의 핵심스킬이 달라야 바르게 이었는지 보인다");
    const rightOf = (label: string) => Object.values(one.processed.candidates).filter((skills) => skills.some(([, right]) => right.includes(label))).length;
    assert.equal(Object.keys(one.processed.candidates).length, cases.repeatedTakers);
    assert.deepEqual([rightOf(same[0]), rightOf(same[1])], [Math.ceil(cases.repeatedTakers / 2), Math.floor(cases.repeatedTakers / 2)],
      "두 점수 열을 따로 읽어 사람마다 (1) · (2) 중 한쪽만 맞았다");
    const two = cases.python[second];
    assert.deepEqual(two.doc.slice(0, 3).map(([, skill]) => skill), cases.commaSkills, "쉼표만 다른 제목도 매핑의 핵심스킬을 받는다");
    assert.ok(cases.plan.length === 2 && cases.plan.every((row) => row.ready && row.issues.length === 0), "처리 계획에서 두 차수 모두 처리할 수 있다");

    // ── 여러 차수를 한 번에 변환(스킬 · 명령줄과 같은 기본 규칙): 결과가 Python과 같다 ──
    const args = defaultArgs();
    args.track = [cases.field];
    args.vibeTracks = cases.vibeTracks;
    const log = new RunLog();
    const output: OutputTree = new Map();
    assert.equal(runConverter(args, log, files, output), 0, log.text.slice(-2000));
    const summary = json(output.get("변환요약.json")) as { sittings: { slug: string }[] };
    assert.deepEqual(summary.sittings.map((s) => s.slug).sort(), Object.keys(cases.python).sort(), "변환한 차수가 Python과 같다");
    for (const [slug, expected] of Object.entries(cases.python)) {
      const report = json(output.get(`${slug}_변환보고.json`)) as { participants: number; warnings: string[] };
      assert.equal(report.participants, expected.participants, `${slug}: 응시자 수`);
      assert.deepEqual(comparable(report.warnings), comparable(expected.warnings), `${slug}: 경고`);
      assert.deepEqual(sheetValues(output.get(`${slug}/02_문항별성적.xlsx`), "02_문항별성적.xlsx"), expected.responses, `${slug}: 문항별 성적`);
      assert.deepEqual(docQuestions(output.get(`${slug}/03_해설지_${slug}.docx`), "03_해설지"), expected.doc, `${slug}: 해설지 문항`);
    }

    // ── 처리 계획: 두 차수 모두 처리할 수 있고 Python과 같다 ──
    const plan = buildPlan(files) as unknown as { sittings: PlanRow[] };
    const rows = plan.sittings.filter((row) => row.field === cases.field).map(({ key, field, round, participants, headcount, issues, ready }) =>
      ({ key, field, round, participants, headcount, issues, ready }));
    assert.deepEqual(rows, cases.plan, "앱 처리 계획과 Python 처리 계획이 다르다");

    // ── 앱 경로(회차 하나씩 변환 · convertSourcesSync)와 앱 안 채점: 해설지 · 결과(맞힌 · 틀린 문항)가 Python과 같다 ──
    for (const [slug, batchKey] of Object.entries(cases.sittings)) {
      const result = convertSourcesSync(files, { criteriaVersion: APP_CRITERIA_VERSION, batchKey });
      assert.equal(result.report.participants, cases.python[slug].participants, `${batchKey}: 응시자 수`);
      const docName = [...result.inputs.keys()].find((name) => name.startsWith("03_해설지"));
      assert.ok(docName, `${batchKey}: 해설지가 없습니다`);
      assert.deepEqual(docQuestions(result.inputs.get(docName), docName), cases.python[slug].doc, `${batchKey}: 해설지 문항`);
      assert.deepEqual(processed(result.inputs, batchKey, cases.runId), cases.python[slug].processed, `${batchKey}: 채점 결과(맞힌 · 틀린 문항)`);
    }
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
