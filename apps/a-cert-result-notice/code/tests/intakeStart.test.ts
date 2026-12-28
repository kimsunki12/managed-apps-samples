import { appSource } from "./appSource.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { inboxRoundTable, type InboxRound } from "../src/domain/intakeInbox.ts";
import { AUTO_PROCESS_ENABLED, autoProcessKeys, startProcessing, type ConvertedResult, type ProcessingConverter, type StartDeps } from "../src/domain/intakeStart.ts";
import { uploadableOutputs } from "../src/domain/intakeOutputs.ts";
import { processingCommonReasons } from "../src/domain/intakeConvert.ts";
import type { SourceFileInfo } from "../src/domain/sourceBoard.ts";

const RAW = JSON.parse(readFileSync(new URL("./fixtures/intakePlanSample.json", import.meta.url), "utf8")) as {
  year: number;
  criteriaVersion: string;
  shared: { hr: string };
  sittings: { field: string; round: number; online: boolean; files: Record<string, string | null> }[];
};
const ROOT = "/sites/x/CONTOSO/원천/2026-1";
const T = "2026-11-02T01:00:00Z";
const CRITERIA_NAME = "2026 기술인증제 및 기준 정보 통합파일.xlsx";
const at = (name: string, folder?: string): SourceFileInfo => ({ name, modified: T, serverRelativePath: `${ROOT}/${folder ? `${folder}/` : ""}${name}`, ...(folder ? { folder } : {}) });
const sitting = (field: string) => RAW.sittings.find(row => row.field === field && row.round === 1 && !row.online)!;
const fieldFiles = (field: string) => ["quiz", "results", "links", "word"].map(role => sitting(field).files[role]).filter((name): name is string => !!name).map(name => at(name, field));
const roundWith = (extra: SourceFileInfo[] = [at(CRITERIA_NAME)]): InboxRound => ({ key: "2026-1", files: [at(RAW.shared.hr), ...extra, ...fieldFiles("PM")], fieldFolders: ["PM"] });
const KEY = "2026-1-PM";

const goodOutputs = [{ key: KEY, files: [{ name: "01_응시자.xlsx", bytes: new Uint8Array([1, 2, 3]) }, { name: "03_해설지.docx", bytes: new Uint8Array([4]) }] }];

function plan(overrides: Record<string, unknown> = {}) {
  const raw = structuredClone(RAW) as Record<string, unknown> & { sittings: Record<string, unknown>[] };
  for (const row of raw.sittings) { row.examDate = "2026-11-02"; row.ready = true; }
  return { ...raw, ...overrides };
}

function setup(options: { result?: Partial<ConvertedResult>; locked?: string | null; convertError?: Error; createError?: Error; existing?: string[]; criteria?: string } = {}) {
  const log = { converted: 0, created: [] as string[], read: [] as string[], progress: [] as string[] };
  const converter: ProcessingConverter = {
    id: "offline-fake", label: "시험용",
    unavailable: async () => options.locked ?? null,
    convert: async () => {
      log.converted += 1;
      if (options.convertError) throw options.convertError;
      return { plan: plan(), outputs: goodOutputs, ...options.result };
    },
  };
  const deps: StartDeps = {
    converter, appCriteria: options.criteria ?? RAW.criteriaVersion, existingKeys: new Set(options.existing ?? []),
    readFile: async ref => { log.read.push(ref.name); return new Uint8Array([9]); },
    createRun: async (request, files) => { if (options.createError) throw options.createError; log.created.push(`${request.key}:${files.map(file => file.name).join("|")}`); },
    progress: message => log.progress.push(message),
  };
  return { log, deps };
}
const run = (round: InboxRound, deps: StartDeps) => startProcessing(round, inboxRoundTable(round)!, [KEY], deps);

test("처리 시작: 변환 → 확인표 검사 → 회차 만들기 · 처리 요청이 한 번에 이어진다", async () => {
  const { log, deps } = setup();
  const outcome = await run(roundWith(), deps);
  assert.deepEqual(outcome, { status: "done", created: [KEY], failed: [] });
  assert.deepEqual(log.created, [`${KEY}:01_응시자.xlsx|03_해설지.docx`]);
  assert.equal(log.converted, 1);
  assert.ok(log.read.includes(CRITERIA_NAME), "기준 정보 통합파일도 변환기에 넘긴다");
  assert.ok(log.read.includes(RAW.shared.hr));
});

test("기준 정보 통합파일이 없으면 변환하지 않고 이유를 말한다", async () => {
  const { log, deps } = setup();
  const round = roundWith([]);
  assert.ok(processingCommonReasons(inboxRoundTable(round)!).some(text => /기준 정보 통합파일/.test(text)));
  const outcome = await run(round, deps);
  assert.equal(outcome.status, "refused");
  assert.equal(log.converted, 0);
  assert.equal(log.read.length, 0);
});

test("변환기를 쓸 수 없으면(실행 파일이 없음) 원본도 읽지 않고 잠근다", async () => {
  const { log, deps } = setup({ locked: "변환 기능을 아직 쓸 수 없습니다." });
  const outcome = await run(roundWith(), deps);
  assert.deepEqual(outcome, { status: "refused", problems: ["변환 기능을 아직 쓸 수 없습니다."] });
  assert.equal(log.read.length, 0);
});

test("거부 사유가 하나라도 있으면 회차를 하나도 만들지 않는다(createRun 호출 없음)", async () => {
  const cases: [string, Parameters<typeof setup>[0], RegExp][] = [
    ["기준표 버전 불일치", { criteria: "다른 버전" }, /기준표 버전/],
    ["이미 있는 회차", { existing: [KEY] }, /이미/],
    ["변환 실패", { convertError: new Error("깨진 파일") }, /변환에 실패했습니다: 깨진 파일/],
    ["결과 파일 없음", { result: { outputs: [] } }, /변환 결과 파일이 없습니다/],
    ["10MB 이상 결과 파일", { result: { outputs: [{ key: KEY, files: [{ name: "01.xlsx", bytes: new Uint8Array(10_000_000) }] }] } }, /10,000,000/],
    ["빈 결과 파일", { result: { outputs: [{ key: KEY, files: [{ name: "01.xlsx", bytes: new Uint8Array(0) }] }] } }, /빈 파일/],
  ];
  for (const [label, options, pattern] of cases) {
    const { log, deps } = setup(options);
    const outcome = await run(roundWith(), deps);
    assert.equal(outcome.status, "refused", label);
    if (outcome.status === "refused") assert.match(outcome.problems.join("\n"), pattern, label);
    assert.deepEqual(log.created, [], `${label}: 회차를 만들지 않는다`);
  }
});

test("회차는 만들었는데 처리 요청이 실패하면 그 분야만 실패로 남긴다", async () => {
  const { deps } = setup({ createError: new Error("업로드 실패") });
  const outcome = await run(roundWith(), deps);
  assert.deepEqual(outcome, { status: "done", created: [], failed: [{ key: KEY, message: "업로드 실패" }] });
});

test("결과 파일 검사: Word · Excel만, 금지 문자 · 빈 파일 · 10MB 이상 · 이름 중복을 막는다", () => {
  // J97: 응시자가 많으면 02_문항별성적이 5MB를 넘으므로 원본과 같은 10,000,000바이트 미만까지 받는다
  assert.deepEqual(uploadableOutputs([{ name: "02.xlsx", bytes: new Uint8Array(9_999_999) }]).problems, []);
  assert.match(uploadableOutputs([{ name: "02.xlsx", bytes: new Uint8Array(10_000_000) }]).problems.join("\n"), /10,000,000바이트로 한도\(파일당 10,000,000바이트 미만\)/);
  const ok = uploadableOutputs([{ name: "a.xlsx", bytes: new Uint8Array([1]) }, { name: "b.docx", bytes: new Uint8Array([1]) }, { name: "변환요약.json", bytes: new Uint8Array([1]) }]);
  assert.deepEqual(ok.files.map(file => file.name), ["a.xlsx", "b.docx"], "json 등은 올리지 않는다");
  assert.deepEqual(ok.problems, []);
  assert.ok(uploadableOutputs([{ name: "a.xlsx", bytes: new Uint8Array([1]) }, { name: "a.xlsx", bytes: new Uint8Array([1]) }]).problems.length > 0);
  assert.ok(uploadableOutputs([{ name: "a#.xlsx", bytes: new Uint8Array([1]) }]).problems.length > 0);
});

test("자동 시작은 기본으로 꺼져 있고 켜도 도착이 덜 끝난 상태는 시작하지 않는다", () => {
  assert.equal(AUTO_PROCESS_ENABLED, false);
  const changes = { changed: [KEY], waiting: [], commonReasons: [] } as never;
  assert.deepEqual(autoProcessKeys(changes), []);
  assert.deepEqual(autoProcessKeys(changes, true), [KEY]);
  assert.deepEqual(autoProcessKeys({ changed: [KEY], waiting: [], commonReasons: ["x"] } as never, true), []);
});

test("처리 시작 연결: 메일 발송을 부르지 않고, 변환기 연결은 App이 넘긴다", () => {
  const source = readFileSync(new URL("../src/domain/intakeStart.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /sendMail|notice|발송 시작/i);
  const app = appSource();
  assert.match(app, /createBrowserConverter\(\)/);
  assert.match(app, /createRun: processFromInbox/);
});

test("J57: 변환이 막혔을 때 안내는 원인을 바로 말하고 직접 올리기를 가리킨다(기술 용어·금지어 없음), 가용성 확인은 그대로", () => {
  const source = readFileSync(new URL("../src/data/browserConverter.ts", import.meta.url), "utf8");
  const text = source.match(/BROWSER_CONVERT_BLOCKED = "([^"]+)"/)?.[1] ?? "";
  assert.equal(text, "이 환경에서는 브라우저 변환이 막혀 있어 자동 변환을 쓸 수 없습니다. 변환된 원본을 직접 올리는 방법(「관리」 탭의 「변환된 원본 직접 올리기」)을 사용하세요.");
  assert.doesNotMatch(text, /Pyodide|실려 있지|라이브|세션|테넌트|GUID|해시|로컬/);
  assert.doesNotMatch(source, /변환 실행 환경\(Pyodide\)이 앱에 실려/);
  assert.match(source, /const missing = BROWSER_CONVERT_BLOCKED;/);
  assert.match(source, /method: "HEAD", cache: "no-store"/, "가용성 확인 방식은 바꾸지 않는다");
  const app = appSource();
  assert.match(app, /const manualUploadCard = <details className="panel-card manual-upload">\s*<summary>변환된 원본 직접 올리기 \(보조\)<\/summary>/, "안내가 가리키는 구역은 「관리」 탭에 있다");
  assert.match(app, /<AdminPane id="manual-upload"[^>]*>\{cloneElement\(manualUploadCard/);
});
