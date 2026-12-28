// 신청여부가 O가 아닌 응시 완료자(결정기록 J76)와 두 분야 응시자(J11). Contoso 11/9 요청서 v2 D209 · M2: 「Monito 결과 파일 3종 기준 (이메일이 있으면 응시)」.
// tests/support/application_j76_cases.py가 표준 모의 원본(가상 인물)을 만들고 다음처럼 고친 뒤 Python 변환기 · 처리 계획 결과를 적는다.
//   · DE 1차수 응시 완료자 한 명: 신청여부 X · 신청 분야 빈 칸   · PM 1차수 응시 완료자 한 명: 신청여부 빈 칸
//   · SW(BA) 1차수 응시 완료자 한 명: 신청여부 「보류」(읽을 수 없는 값)   · AI(언어) 1차수 응시 완료자 한 명이 SW(BA) 1차수도 응시를 마침
// 같은 입력을 앱 안 변환기 · 처리 계획(src/engine/convert)에 넣어
//   · 네 사람 모두 응시한 분야의 응시자(01_응시자)이고 어느 묶음의 NotApplied(미응시) 시트에도 없다
//   · 두 분야 응시자는 AI(언어) · SW(BA) 두 묶음 모두에서 응시자다
//   · 변환 결과 · 처리 계획의 수가 Python과 같다
// 를 본다. 사람은 모두 가상 인물이다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { convertSourcesSync } from "../src/engine/convert/index.ts";
import { APP_CRITERIA_VERSION, NOT_APPLIED_SHEET } from "../src/engine/convert/crConstants.ts";
import { defaultArgs, runConverter } from "../src/engine/convert/crRun.ts";
import { buildPlan } from "../src/engine/convert/intakePlan.ts";
import { RunLog, type OutputTree, type SourceFile } from "../src/engine/convert/types.ts";
import { loadWorkbook } from "../src/engine/score/xlsx.ts";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const root = here("..");

type Person = "crossed" | "blank" | "unreadable" | "both" | "replaced";
interface SittingResult {
  label: string; participants: number; applicants: number; notTaken: number; applicationStatus: Record<string, number>; warnings: string[];
  takers: string[]; data: string[]; notApplied: string[];
}
interface PlanRow { key: string; field: string; round: number; online: boolean; participants: number; headcount: number; applicants: number;
  excluded: Record<string, number>; ready: boolean; j76: boolean }
interface Cases {
  tracks: string[]; vibeTracks: string; j76Note: string; people: Record<Person, string>;
  python: Record<string, SittingResult>; plan: { rows: PlanRow[]; hr: { notApplied: number; unconfirmed: number } };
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

function sheetEmails(bytes: Uint8Array | undefined, sheet: string): string[] {
  assert.ok(bytes, `${sheet} 파일이 없습니다`);
  const book = loadWorkbook(bytes);
  if (!book.sheetnames.includes(sheet)) return [];
  return book.sheet(sheet).iterRows().slice(1).map((row) => row[0]).filter((value) => value !== null && value !== undefined && value !== "")
    .map((value) => String(value).toLowerCase());
}

// 변환 대상이 아닌 분야를 알리는 경고는 앱 변환기만 「분야 미확인」으로 다르게 적는다(11fd789, realDataCompat.test.ts). 이 경고만 빼고 견준다.
const comparable = (warnings: string[]) => warnings.filter((w) => !/^분야 미확인 |변환 대상 분야가 아니어서 건너뛰었다/.test(w));

const decoder = new TextDecoder("utf-8");
const json = (bytes: Uint8Array | undefined) => JSON.parse(decoder.decode(bytes)) as Record<string, unknown>;

test("J76 · J11: 신청여부가 O가 아니어도 응시를 마친 사람은 응시한 분야의 응시자이고 미응시 시트에 없다. 두 분야 응시자는 두 분야 모두 결과가 있다 (앱 변환기 = Python)",
  { timeout: 600_000 }, (t) => {
    const python = findPython();
    if (!python) {
      const reason = "Python 또는 openpyxl · python-docx가 없어 J76 · J11 사례를 확인하지 못했습니다. 설치한 뒤 다시 실행하세요.";
      console.warn(`⚠ ${reason}`);
      t.skip(reason);
      return;
    }
    const out = mkdtempSync(join(tmpdir(), "application-j76-"));
    try {
      const env = { ...process.env, PYTHONUTF8: "1", PYTHONDONTWRITEBYTECODE: "1" };
      const run = spawnSync(python, [here("./support/application_j76_cases.py"), "--out", out], { cwd: root, env, encoding: "utf8", timeout: 300_000 });
      assert.equal(run.error, undefined, String(run.error));
      assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
      const cases = JSON.parse(readFileSync(join(out, "cases.json"), "utf8")) as Cases;
      const { crossed, blank, unreadable, both } = cases.people;
      const files = sourceFiles(join(out, "inputs"));

      // ── 여러 차수를 한 번에 변환(스킬 · 명령줄과 같은 기본 규칙): 결과가 Python과 같다 ──
      const args = defaultArgs();
      args.track = cases.tracks;
      args.vibeTracks = cases.vibeTracks;
      const log = new RunLog();
      const output: OutputTree = new Map();
      assert.equal(runConverter(args, log, files, output), 0, log.text.slice(-2000));
      const summary = json(output.get("변환요약.json")) as { sittings: { slug: string }[] };
      assert.deepEqual(summary.sittings.map((s) => s.slug).sort(), Object.keys(cases.python).sort(), "변환한 차수가 Python과 같다");
      for (const [slug, expected] of Object.entries(cases.python)) {
        const report = json(output.get(`${slug}_변환보고.json`)) as unknown as SittingResult;
        const book = output.get(`${slug}/05_신청정보_과거성적.xlsx`);
        const actual = {
          participants: report.participants, applicants: report.applicants, notTaken: report.notTaken, applicationStatus: report.applicationStatus,
          warnings: comparable(report.warnings), takers: sheetEmails(output.get(`${slug}/01_응시자.xlsx`), "Data"),
          data: sheetEmails(book, "Data"), notApplied: sheetEmails(book, NOT_APPLIED_SHEET),
        };
        const { label: _label, ...rest } = expected;
        const want = { ...rest, warnings: comparable(rest.warnings) };
        assert.deepEqual(actual, want, `${slug}: 앱 변환기와 Python 변환기의 결과가 다르다`);
        for (const email of [crossed, blank, unreadable, both]) assert.ok(!actual.notApplied.includes(email), `${slug}: 응시를 마친 사람이 미응시 시트에 있다`);
      }
      const takersOf = (slug: string) => cases.python[slug].takers;
      assert.ok(takersOf("DE").includes(crossed), "신청 X · 신청 분야 빈 칸인 DE 응시 완료자는 DE 응시자다");
      assert.ok(takersOf("PM").includes(blank), "신청여부 빈 칸인 PM 응시 완료자는 PM 응시자다");
      assert.ok(takersOf("SW_BA").includes(unreadable), "신청여부를 읽을 수 없는 SW(BA) 응시 완료자는 SW(BA) 응시자다");
      assert.ok(takersOf("AI_언어").includes(both) && takersOf("SW_BA").includes(both), "J11: 두 분야 응시자는 AI(언어) · SW(BA) 모두 응시자다");
      const de = cases.python.DE;
      assert.equal(de.applicationStatus.notAppliedButTook, 1);
      assert.ok(de.warnings.some((w) => w.includes("신청여부가 X인데 Monito 응시를 마친 1명")), "신청 X 응시자는 경고로 알린다");
      assert.ok(de.warnings.some((w) => w.includes("신청 분야가 DE가 아닌 Monito 응시 완료자 1명")), "신청 분야가 빈 칸이면 J72처럼 알린다");
      assert.ok(cases.python.SW_BA.warnings.some((w) => w.includes("신청 분야가 SW(BA)가 아닌 Monito 응시 완료자 1명")), "J11: 다른 분야 신청자는 J72처럼 알린다");
      assert.ok(cases.python.PM.warnings.some((w) => w.includes("신청여부 미확인 1명")), "신청여부 빈 칸은 미확인으로 알린다");

      // ── 처리 계획: 응시자 · 결과지 대상 · 제외 인원이 Python과 같고, 신청여부가 O가 아닌 응시자를 알린다 ──
      const plan = buildPlan(files) as unknown as { hr: Record<string, number>; sittings: (PlanRow & { notes: string[] })[] };
      const rows = plan.sittings.filter((row) => cases.tracks.includes(row.field)).map((row) => ({
        key: row.key, field: row.field, round: row.round, online: row.online, participants: row.participants, headcount: row.headcount,
        applicants: row.applicants, excluded: row.excluded, ready: row.ready, j76: row.notes.includes(cases.j76Note),
      }));
      assert.deepEqual(rows, cases.plan.rows, "앱 처리 계획과 Python 처리 계획이 다르다");
      assert.deepEqual({ notApplied: plan.hr.notApplied, unconfirmed: plan.hr.unconfirmed }, cases.plan.hr);
      for (const key of ["2026-1-DE", "2026-1-PM", "2026-1-SW_BA"]) {
        const row = rows.find((item) => item.key === key);
        assert.ok(row?.j76 && row.ready, `${key}: J76 안내가 있고 처리할 수 있다`);
        const { blank: blankCount, unreadable: unreadableCount, took } = row.excluded as Record<string, number>;
        assert.deepEqual({ blankCount, unreadableCount, took }, { blankCount: 0, unreadableCount: 0, took: 0 },
          `${key}: 신청여부가 비었거나 읽을 수 없거나 X인 응시 완료자를 제외 인원으로 세지 않는다`);
      }

      // ── 앱 경로(회차 하나씩 변환 · convertSourcesSync): 응시자가 같고, 자기 회차의 미응시 시트에 없다 ──
      const appCases: Array<[string, string, string[]]> = [
        ["2026-1-DE", "DE", [crossed]], ["2026-1-PM", "PM", [blank]], ["2026-1-SW_BA", "SW_BA", [unreadable, both]], ["2026-1-AI_LANGUAGE", "AI_언어", [both]],
      ];
      for (const [batchKey, slug, people] of appCases) {
        const result = convertSourcesSync(files, { criteriaVersion: APP_CRITERIA_VERSION, batchKey });
        const takers = sheetEmails(result.inputs.get("01_응시자.xlsx"), "Data");
        const notApplied = sheetEmails(result.inputs.get("05_신청정보_과거성적.xlsx"), NOT_APPLIED_SHEET);
        assert.equal(result.report.participants, cases.python[slug].participants, `${batchKey}: 응시자 수`);
        assert.deepEqual(takers, cases.python[slug].takers, `${batchKey}: 응시자`);
        for (const email of people) {
          assert.ok(takers.includes(email), `${batchKey}: 응시한 분야의 응시자다`);
          assert.ok(!notApplied.includes(email), `${batchKey}: 미응시 시트에 없다`);
        }
      }
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
