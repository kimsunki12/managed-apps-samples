// 인사 파일의 신청차수와 다른 차수를 응시한 사람(결정기록 J91). Contoso 고객 담당자 11/11: 「인사기본사항 내 신청차수 열이 아닌, monito 결과 파일을 따라가도록」.
// Contoso 2026-2 DBA(Oracle) 2차 증상: Monito 응시 완료 20명 전원의 신청차수가 2가 아니어서 「응시자 0명」으로 실패했다.
// tests/support/result_round_j91_cases.py가 표준 모의 원본(가상 인물)을 만들고 다음처럼 고친 뒤 Python 변환기 · 처리 계획 결과를 적는다.
//   · inputs        : DBA(Oracle) 2차수 응시 완료자 전원의 신청차수를 1로 바꾼다 (증상 재현)
//   · inputs-absent : 그 완료자 전원을 인사 파일에서 지운다 (11/11 실제 원인: 앱이 쓴 인사 파일에 완료자가 없었다)
//   · inputs-one-absent : 그중 한 명만 지운다
// 같은 입력을 앱 안 변환기 · 처리 계획(src/engine/convert)에 넣어
//   · 응시 완료자는 결과 파일의 차수(2차수)로 처리되고, 결과가 Python과 같다
//   · 미응시자 수는 고치기 전 원본과 같다 (여러 차수를 한 번에 처리하면 2차수 응시자를 1차수 미응시자로 세지 않는다)
//   · 인사 파일에 없는 완료자는 억지로 처리하지 않고 빼며, 0명이 되면 까닭별 인원과 원인 파일을 Python과 같은 글로 알린다
// 를 본다. 사람은 모두 가상 인물이다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { convertSourcesSync, ConvertSourcesError } from "../src/engine/convert/index.ts";
import { APP_CRITERIA_VERSION, NOT_APPLIED_SHEET } from "../src/engine/convert/crConstants.ts";
import { defaultArgs, runConverter } from "../src/engine/convert/crRun.ts";
import { buildPlan } from "../src/engine/convert/intakePlan.ts";
import { RunLog, type OutputTree, type SourceFile } from "../src/engine/convert/types.ts";
import { loadWorkbook } from "../src/engine/score/xlsx.ts";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const root = here("..");

interface SittingResult {
  participants: number; applicants: number; notTaken: number; notices: string[]; applicationStatus: Record<string, number>; warnings: string[];
  takers: string[]; data: string[]; notApplied: string[];
}
interface PythonRun { sittings: Record<string, SittingResult>; notices: string[] }
interface Sitting { slug: string; base: string; key: string }
interface PlanRow { key: string; field: string; round: number; online: boolean; participants: number; headcount: number; applicants: number;
  excluded: Record<string, number>; ready: boolean; issues: string[]; j91: string[] }
interface Cases {
  field: string; vibeTracks: string; moved: string[]; first: Sitting; second: Sitting;
  base: PythonRun; python: PythonRun; absent: { code: number; failures: string[]; causes: string[] }; plan: PlanRow[];
}

const J91_MARK = "Monito 결과 차수";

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

function sheetEmails(bytes: Uint8Array | undefined, sheet: string): string[] {
  assert.ok(bytes, `${sheet} 파일이 없습니다`);
  const book = loadWorkbook(bytes);
  if (!book.sheetnames.includes(sheet)) return [];
  return book.sheet(sheet).iterRows().slice(1).map((row) => row[0]).filter((value) => value !== null && value !== undefined && value !== "")
    .map((value) => String(value).toLowerCase());
}

// 변환 대상이 아닌 분야를 알리는 경고와 인사 파일에 없는 사람 경고는 앱 변환기만 적는다(realDataCompat.test.ts). 이 경고만 빼고 견준다.
const comparable = (warnings: string[]) =>
  warnings.filter((w) => !/^분야 미확인 |변환 대상 분야가 아니어서 건너뛰었다|인사 파일에 없는 \d+명/.test(w));

const decoder = new TextDecoder("utf-8");
const json = (bytes: Uint8Array | undefined) => JSON.parse(decoder.decode(bytes)) as Record<string, unknown>;

// 앱 변환기를 여러 차수 한 번에(스킬 · 명령줄과 같은 기본 규칙) 돌린 결과
function runApp(files: SourceFile[], cases: Cases): { log: string; reports: Map<string, SittingResult> } {
  const args = defaultArgs();
  args.track = [cases.field];
  args.vibeTracks = cases.vibeTracks;
  const log = new RunLog();
  const output: OutputTree = new Map();
  assert.equal(runConverter(args, log, files, output), 0, log.text.slice(-2000));
  const reports = new Map<string, SittingResult>();
  for (const { slug } of (json(output.get("변환요약.json")) as { sittings: { slug: string }[] }).sittings) {
    const report = json(output.get(`${slug}_변환보고.json`)) as unknown as SittingResult;
    const book = output.get(`${slug}/05_신청정보_과거성적.xlsx`);
    reports.set(slug, {
      participants: report.participants, applicants: report.applicants, notTaken: report.notTaken, notices: report.notices,
      applicationStatus: report.applicationStatus, warnings: report.warnings, takers: sheetEmails(output.get(`${slug}/01_응시자.xlsx`), "Data"),
      data: sheetEmails(book, "Data"), notApplied: sheetEmails(book, NOT_APPLIED_SHEET),
    });
  }
  return { log: log.text, reports };
}

// 앱은 원천/<연-차수> 폴더를 회차마다 따로 처리한다. 그 폴더에는 그 차수의 Monito 결과만 있다
const withoutMonito = (files: SourceFile[], base: string) =>
  files.filter((file) => !(file.serverRelativePath.includes("/03_Monito/") && file.name.normalize("NFC").includes(base)));

test("J91: Monito 응시를 마친 사람은 인사 파일 신청차수와 관계없이 결과 파일의 차수로 처리한다. 미응시자는 신청차수로 센다. 인사 파일에 없는 완료자는 뺀다 (앱 변환기 = Python)",
  { timeout: 600_000 }, (t) => {
    const python = findPython();
    if (!python) {
      const reason = "Python 또는 openpyxl · python-docx가 없어 J91 사례를 확인하지 못했습니다. 설치한 뒤 다시 실행하세요.";
      console.warn(`⚠ ${reason}`);
      t.skip(reason);
      return;
    }
    const out = mkdtempSync(join(tmpdir(), "result-round-j91-"));
    try {
      const env = { ...process.env, PYTHONUTF8: "1", PYTHONDONTWRITEBYTECODE: "1" };
      const run = spawnSync(python, [here("./support/result_round_j91_cases.py"), "--out", out], { cwd: root, env, encoding: "utf8", timeout: 300_000 });
      assert.equal(run.error, undefined, String(run.error));
      assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
      const cases = JSON.parse(readFileSync(join(out, "cases.json"), "utf8")) as Cases;
      const { first, second, moved } = cases;
      const files = sourceFiles(join(out, "inputs"));

      // ── Python: 신청차수가 1인 2차수 응시 완료자도 2차수 응시자다. 미응시자 수는 고치기 전과 같다 ──
      const py = cases.python.sittings;
      const base = cases.base.sittings;
      assert.equal(moved.length, 6);
      assert.equal(py[second.slug].participants, base[second.slug].participants, "2차수 응시자 수는 고치기 전과 같다 (전에는 0명 실패)");
      assert.deepEqual(py[second.slug].takers, base[second.slug].takers);
      for (const email of moved) assert.ok(py[second.slug].takers.includes(email), "신청차수가 1이어도 2차수 응시 완료자는 2차수 응시자다");
      for (const sitting of [first, second]) {
        assert.equal(py[sitting.slug].notTaken, base[sitting.slug].notTaken, `${sitting.slug}: 미응시자 수는 고치기 전과 같다`);
        for (const email of moved) {
          assert.ok(!py[first.slug].data.includes(email) && !py[first.slug].notApplied.includes(email), "2차수 응시자를 1차수 미응시자로 넣지 않는다");
        }
      }
      assert.deepEqual(comparable(py[second.slug].warnings), comparable(base[second.slug].warnings), "2차수에 새 경고가 없다 (제외 경고 대신 안내)");
      const notice = `DBA(Oracle) 2차수: 인사 파일의 신청차수가 2가 아닌 Monito 응시 완료자 6명은 Monito 결과 차수(2차수)로 처리했다`;
      assert.deepEqual(py[second.slug].notices, [notice]);
      assert.deepEqual(py[first.slug].notices, []);
      assert.deepEqual(cases.python.notices, [`[안내] ${notice}`]);

      // ── 앱 변환기(여러 차수 한 번에): 결과가 Python과 같다 ──
      const app = runApp(files, cases);
      assert.deepEqual([...app.reports.keys()].sort(), Object.keys(py).sort(), "변환한 차수가 Python과 같다");
      for (const [slug, expected] of Object.entries(py)) {
        const actual = app.reports.get(slug)!;
        assert.deepEqual({ ...actual, warnings: comparable(actual.warnings) }, { ...expected, warnings: comparable(expected.warnings) },
          `${slug}: 앱 변환기와 Python 변환기의 결과가 다르다`);
      }
      assert.deepEqual(app.log.split(/\r?\n/).filter((line) => line.startsWith("[안내]") && line.includes(J91_MARK)), cases.python.notices);

      // ── 처리 계획: 2차수가 처리 준비 상태이고 안내가 있다. Python과 같다 ──
      const plan = buildPlan(files) as unknown as { sittings: (PlanRow & { notes: string[] })[] };
      const rows = plan.sittings.filter((row) => row.field === cases.field).map((row) => ({
        key: row.key, field: row.field, round: row.round, online: row.online, participants: row.participants, headcount: row.headcount,
        applicants: row.applicants, excluded: row.excluded, ready: row.ready, issues: row.issues, j91: row.notes.filter((note) => note.includes(J91_MARK)),
      }));
      assert.deepEqual(rows, cases.plan, "앱 처리 계획과 Python 처리 계획이 다르다");
      const planned = rows.find((row) => row.key === second.key)!;
      assert.ok(planned.ready && planned.participants === 6, "2차수는 응시자 6명으로 처리할 수 있다");
      assert.deepEqual(planned.j91, ["인사 파일의 신청차수가 다른 응시 완료자 6명은 Monito 결과 차수(2차수)로 처리한다"]);

      // ── 앱 경로(회차 하나씩 · convertSourcesSync): 원천/2026-2 처럼 2차수 Monito 결과만 있어도 6명을 처리한다 ──
      for (const set of [files, withoutMonito(files, first.base)]) {
        const result = convertSourcesSync(set, { criteriaVersion: APP_CRITERIA_VERSION, batchKey: second.key });
        assert.equal(result.report.participants, 6, `${second.key}: 응시자 수`);
        assert.deepEqual(sheetEmails(result.inputs.get("01_응시자.xlsx"), "Data"), py[second.slug].takers);
      }
      // 알려진 한계: 1차수만 따로 처리하면 2차수 응시를 알 수 없어, 신청차수 1인 2차수 응시자는 1차수 미응시자로 남는다 (J91 전과 같다).
      // 연간 대시보드(src/domain/notTaken.ts countableNotTaken)가 한 해의 응시자와 겹치는 미응시자를 뺀다
      const alone = convertSourcesSync(withoutMonito(files, second.base), { criteriaVersion: APP_CRITERIA_VERSION, batchKey: first.key });
      const aloneData = sheetEmails(alone.inputs.get("05_신청정보_과거성적.xlsx"), "Data");
      assert.equal(alone.report.participants, py[first.slug].participants);
      for (const email of moved) assert.ok(aloneData.includes(email), "1차수만 처리하면 신청차수 1인 사람은 1차수 신청자로 남는다");

      // ── 인사 파일에 없는 완료자: 처리하지 않고 빼며 까닭별 인원으로 알린다 (11/11 실제 원인 · J92) ──
      const absent = sourceFiles(join(out, "inputs-absent"));
      assert.throws(() => convertSourcesSync(absent, { criteriaVersion: APP_CRITERIA_VERSION, batchKey: second.key }), (error: unknown) => {
        assert.ok(error instanceof ConvertSourcesError);
        assert.equal(error.code, "CONVERSION_FAILED");
        assert.match(error.detail, /변환할 응시자가 없습니다 \(Monito 상태별 인원 \{[^}]*\}, 인사 정보가 맞지 않아 제외한 완료자 6명 - 인사 파일에 없는 완료자 6명 \/ /);
        assert.match(error.detail, /Monito 응시 완료자가 인사 파일에 있고/);
        assert.doesNotMatch(error.detail, /신청차수가 달라/);
        return true;
      });
      assert.equal(cases.absent.code, 1, "Python도 인사 파일에 없는 완료자가 있는 차수를 변환하지 않는다");
      // 여러 차수를 한 번에 돌린 0명 [실패] 줄과 [원인] 줄이 Python과 글자까지 같다
      const absentArgs = defaultArgs();
      absentArgs.track = [cases.field];
      absentArgs.vibeTracks = cases.vibeTracks;
      const absentLog = new RunLog();
      assert.equal(runConverter(absentArgs, absentLog, absent, new Map()), 1);
      const lines = absentLog.text.split(/\r?\n/);
      const zero = (failures: string[]) => failures.filter((line) => line.startsWith("[실패]") && line.includes("변환할 응시자가 없습니다"));
      assert.equal(zero(cases.absent.failures).length, 1, cases.absent.failures.join("\n"));
      assert.deepEqual(zero(lines), zero(cases.absent.failures));
      assert.deepEqual(lines.filter((line) => line.startsWith("[원인]")), cases.absent.causes);
      const oneAbsent = sourceFiles(join(out, "inputs-one-absent"));
      const partial = runApp(oneAbsent, cases).reports.get(second.slug)!;
      assert.equal(partial.participants, 5, "인사 파일에 있는 완료자만 처리한다");
      assert.ok(!partial.takers.includes(moved[0]) && !partial.data.includes(moved[0]) && !partial.notApplied.includes(moved[0]));
      assert.ok(partial.warnings.some((w) => w.includes("인사 파일에 없는 1명")), "인사 파일에 없는 사람을 경고로 알린다");
      assert.equal(convertSourcesSync(oneAbsent, { criteriaVersion: APP_CRITERIA_VERSION, batchKey: second.key }).report.participants, 5);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
