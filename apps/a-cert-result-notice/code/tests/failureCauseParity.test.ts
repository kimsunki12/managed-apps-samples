// 처리 실패 원인 줄(결정기록 J92)이 앱 변환기(TS)와 Python 변환기에서 같은지 본다.
// tests/support/failure_cause_cases.py가 표준 모의 원본(가상 인물)을 사례마다 한 곳씩 고장 내고 Python 결과를 cases.json에 적는다.
// 같은 inputs 폴더를 앱 변환기에 넣어 종료 코드 · [원인] 줄(JSON 그대로) · 0명 [실패] 줄이 같은지 견준다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultArgs, runConverter } from "../src/engine/convert/crRun.ts";
import { RunLog, type OutputTree, type SourceFile } from "../src/engine/convert/types.ts";
import { parseCauses } from "../src/domain/failureCause.ts";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const root = here("..");

interface CaseRecord { inputs: string; code: number; causes: unknown[]; failures: string[] }
interface Cases { field: string; vibeTracks: string; cases: Record<string, CaseRecord> }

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

const CAUSE = "[원인] ";
const lines = (text: string) => text.split(/\r?\n/);

test("J92: 같은 고장에 앱 변환기와 Python이 같은 [원인] 줄 · 같은 0명 [실패] 줄을 낸다 (파일 하나 · 파일 간 · 인사 파일에 없는 완료자 · 정답·해설 빈 Word 문항)", { timeout: 900_000 }, (t) => {
  const python = findPython();
  if (!python) {
    const reason = "Python 또는 openpyxl · python-docx가 없어 J92 원인 사례를 확인하지 못했습니다. 설치한 뒤 다시 실행하세요.";
    console.warn(`⚠ ${reason}`);
    t.skip(reason);
    return;
  }
  const out = mkdtempSync(join(tmpdir(), "failure-cause-j92-"));
  try {
    const env = { ...process.env, PYTHONUTF8: "1", PYTHONDONTWRITEBYTECODE: "1" };
    const run = spawnSync(python, [here("./support/failure_cause_cases.py"), "--out", out], { cwd: root, env, encoding: "utf8", timeout: 600_000 });
    assert.equal(run.error, undefined, String(run.error));
    assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
    const cases = JSON.parse(readFileSync(join(out, "cases.json"), "utf8")) as Cases;
    const kinds = new Set<string>();
    for (const [name, expected] of Object.entries(cases.cases)) {
      const args = defaultArgs();
      args.track = [cases.field];
      args.vibeTracks = cases.vibeTracks;
      const log = new RunLog();
      const output: OutputTree = new Map();
      const code = runConverter(args, log, sourceFiles(join(out, expected.inputs)), output);
      const all = lines(log.text);
      const causes = all.filter((line) => line.startsWith(CAUSE)).map((line) => JSON.parse(line.slice(CAUSE.length)));
      assert.equal(code, expected.code, `${name}: 종료 코드\n${log.text.slice(-2000)}`);
      assert.deepEqual(causes, expected.causes, `${name}: [원인] 줄이 Python과 다릅니다\n${log.text.slice(-2000)}`);
      // [원인] 줄은 늘 [실패] 줄 바로 뒤
      all.forEach((line, index) => { if (line.startsWith(CAUSE)) assert.ok(all[index - 1]?.startsWith("[실패]"), `${name}: ${all[index - 1]}`); });
      // 화면이 읽는 값도 같다(서버 기록처럼 줄바꿈이 빈칸으로 합쳐져도)
      assert.deepEqual(parseCauses([log.text.replace(/\s+/g, " ")]).length, new Set(causes.map((cause) => JSON.stringify(cause))).size, name);
      for (const cause of causes as Array<{ kind: string }>) kinds.add(cause.kind);
      if (name === "zero_people" || name === "hr_absent_completers") {
        const zero = (failures: string[]) => failures.filter((line) => line.includes("변환할 응시자가 없습니다"));
        assert.deepEqual(zero(all.filter((line) => line.startsWith("[실패]"))), zero(expected.failures), `${name}: 0명 [실패] 줄이 Python과 다릅니다`);
        assert.equal(zero(expected.failures).length, 1, name);
      }
      if (name === "word_gaps") {
        // 정답·해설이 빈 문항을 첫 문항에서 멈추지 않고 한 줄에 모두 알린다
        const gaps = (failures: string[]) => failures.filter((line) => line.includes("정답이나 해설이 비어 있습니다"));
        assert.deepEqual(gaps(all.filter((line) => line.startsWith("[실패]"))), gaps(expected.failures), `${name}: [실패] 줄이 Python과 다릅니다`);
        assert.match(gaps(expected.failures)[0] ?? "", /Word 문항 2개에 정답이나 해설이 비어 있습니다 - 「[^」]+」\(정답\), 「[^」]+」\(해설\)\./);
      }
    }
    assert.deepEqual([...kinds].sort(), ["cross", "single"], "파일 하나 · 파일 간 사례가 모두 있다");
    const absent = cases.cases.hr_absent_completers.failures.find((line) => line.includes("변환할 응시자가 없습니다")) ?? "";
    assert.match(absent, /인사 정보가 맞지 않아 제외한 완료자 (\d+)명 - 인사 파일에 없는 완료자 \1명 \/ 신청 분야를 읽을 수 없는 완료자 0명 \/ 신청여부가 O가 아닌 완료자 0명\)/);
    assert.match(absent, /올린 인사 파일이 최신인지, 그 사람들이 들어 있는지 확인해 주세요/);
    assert.doesNotMatch(absent, /신청차수가 달라 제외|신청차수가 다른 완료자/);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
