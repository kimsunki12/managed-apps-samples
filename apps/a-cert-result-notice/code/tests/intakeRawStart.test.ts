import { appSource } from "./appSource.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { inboxRoundTable, type InboxRound } from "../src/domain/intakeInbox.ts";
import { RAW_FILE_LIMIT, RAW_SKILL_CONVERSION_ENABLED, startRawProcessing, type RawSource, type RawStartDeps } from "../src/domain/intakeRawStart.ts";
import type { SourceFileInfo } from "../src/domain/sourceBoard.ts";

const RAW = JSON.parse(readFileSync(new URL("./fixtures/intakePlanSample.json", import.meta.url), "utf8")) as {
  shared: { hr: string };
  sittings: { field: string; round: number; online: boolean; files: Record<string, string | null> }[];
};
const ROOT = "/sites/x/CONTOSO/원천/2026-1";
const T = "2026-11-02T01:00:00Z";
const CRITERIA_NAME = "2026 기술인증제 및 기준 정보 통합파일.xlsx";
const at = (name: string, folder?: string): SourceFileInfo => ({ name, modified: T, serverRelativePath: `${ROOT}/${folder ? `${folder}/` : ""}${name}`, ...(folder ? { folder } : {}) });
const sitting = (field: string) => RAW.sittings.find(row => row.field === field && row.round === 1 && !row.online)!;
const fieldFiles = (field: string) => ["quiz", "results", "links", "word"].map(role => sitting(field).files[role]).filter((name): name is string => !!name).map(name => at(name, field));
const roundWith = (extra: SourceFileInfo[] = []): InboxRound => ({ key: "2026-1", files: [at(RAW.shared.hr), ...extra, ...fieldFiles("PM")], fieldFolders: ["PM"] });
const KEY = "2026-1-PM";

function setup(options: { size?: number; readError?: Error; createError?: Error; existing?: string[] } = {}) {
  const log = { read: [] as string[], created: [] as { key: string; examDate: string; names: string[] }[], progress: [] as string[] };
  const deps: RawStartDeps = {
    existingKeys: new Set(options.existing ?? []),
    readFile: async ref => {
      log.read.push(ref.name);
      if (options.readError) throw options.readError;
      return new Uint8Array(options.size ?? 10).fill(7);
    },
    sha256: async bytes => createHash("sha256").update(bytes).digest("hex"),
    createRawRun: async (request, sources: RawSource[]) => {
      if (options.createError) throw options.createError;
      log.created.push({ key: request.key, examDate: request.examDate, names: sources.map(item => item.name) });
    },
    progress: message => log.progress.push(message),
  };
  return { log, deps };
}
const go = (round: InboxRound, deps: RawStartDeps) => startRawProcessing(round, inboxRoundTable(round)!, [KEY], deps);


test("원본 그대로: 스위치가 켜져 있고 스킬 한도는 5,000,000보다 작다", () => {
  assert.equal(RAW_SKILL_CONVERSION_ENABLED, true);
  assert.ok(RAW_FILE_LIMIT < 5_000_000);
});

test("원본 그대로: 원본을 읽어 크기 · SHA256만 적고 회차와 처리 요청을 만든다(기준 정보 통합파일은 읽지 않는다)", async () => {
  const { log, deps } = setup();
  let seen: RawSource[] = [];
  deps.createRawRun = async (request, sources) => { seen = sources; log.created.push({ key: request.key, examDate: request.examDate, names: sources.map(item => item.name) }); };
  const outcome = await go(roundWith([at(CRITERIA_NAME)]), deps);
  assert.deepEqual(outcome, { status: "done", created: [KEY], failed: [] });
  assert.equal(log.created[0].examDate, "", "시험일은 사람이 적지 않는다: 요청에는 빈 값이 가고 스킬이 원본에서 정한다");
  assert.ok(!log.read.includes(CRITERIA_NAME));
  assert.ok(log.read.includes(RAW.shared.hr));
  for (const source of seen) {
    assert.equal(source.size, 10);
    assert.equal(source.sha256, createHash("sha256").update(new Uint8Array(10).fill(7)).digest("hex"));
    assert.ok(source.path.startsWith("/sites/x/CONTOSO/원천/2026-1/"));
    assert.deepEqual(Buffer.from(source.bytes), Buffer.alloc(10, 7), "전송 묶음을 만들 수 있도록 읽은 바이트가 함께 간다");
  }
});

test("원본 그대로: 기준 정보 통합파일이 없어도 시작한다(스킬이 내장 사본을 쓴다)", async () => {
  const { log, deps } = setup();
  const outcome = await go(roundWith([]), deps);
  assert.equal(outcome.status, "done");
  assert.equal(log.created.length, 1);
});

test("원본 그대로: 시험일을 적지 않아도 시작하고, 같은 원본을 읽어 회차를 한 번만 만든다", async () => {
  const { log, deps } = setup();
  const outcome = await go(roundWith(), deps);
  assert.equal(outcome.status, "done");
  assert.equal(log.created.length, 1);
  assert.equal(log.created[0].examDate, "");
  assert.equal(log.read.length, new Set(log.read).size);
});

test("원본 그대로: 인사 Excel이 없으면 막는다", async () => {
  const { log, deps } = setup();
  const round: InboxRound = { key: "2026-1", files: fieldFiles("PM"), fieldFolders: ["PM"] };
  const outcome = await startRawProcessing(round, inboxRoundTable(round)!, [KEY], deps);
  assert.equal(outcome.status, "refused");
  assert.deepEqual(log.created, []);
});

test("원본 그대로: 이미 있는 회차 키로는 만들지 않는다", async () => {
  const { log, deps } = setup({ existing: [KEY] });
  const outcome = await go(roundWith(), deps);
  assert.equal(outcome.status, "refused");
  assert.deepEqual(log.created, []);
});

test("원본 그대로: 3,000,000바이트를 넘는 원본은 읽은 뒤 회차를 만들지 않고 이유를 보인다", async () => {
  const { log, deps } = setup({ size: RAW_FILE_LIMIT + 1 });
  const outcome = await go(roundWith(), deps);
  assert.equal(outcome.status, "refused");
  if (outcome.status === "refused") assert.match(outcome.problems.join(" "), /3,000,000/);
  assert.deepEqual(log.created, []);
});

test("원본 그대로: 원본을 읽지 못하면 회차를 만들지 않는다", async () => {
  const { log, deps } = setup({ readError: new Error("403") });
  const outcome = await go(roundWith(), deps);
  assert.equal(outcome.status, "refused");
  assert.deepEqual(log.created, []);
});

test("원본 그대로: 회차 만들기가 실패하면 실패로 적고 되풀이하지 않는다", async () => {
  const { log, deps } = setup({ createError: new Error("저장 실패") });
  const outcome = await go(roundWith(), deps);
  assert.deepEqual(outcome, { status: "done", created: [], failed: [{ key: KEY, message: "저장 실패" }] });
  assert.equal(log.read.length, new Set(log.read).size, "같은 원본을 두 번 읽지 않는다");
});

test("원본 그대로: 앱 처리가 동시 처리 상한에 걸려 기다리게 한 분야는 queued로 따로 알린다", async () => {
  const { deps } = setup();
  deps.createRawRun = async () => ({ queued: 1 });
  const outcome = await go(roundWith(), deps);
  assert.deepEqual(outcome, { status: "done", created: [KEY], failed: [], queued: [KEY] });
});

test("원본 그대로(켜짐): 스위치는 처리 시작 한 곳에서만 쓰이고, 표준 파일 처리 · 수동 업로드 · 확인 화면 경로는 그대로다", () => {
  const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const users = ["src/App.tsx", "src/components/IntakeConfirmPanel.tsx", "src/components/IntakeInboxTable.tsx", "src/domain/intakeStart.ts", "src/domain/intakeConvert.ts", "src/data/sharepoint.ts"];
  for (const path of users) assert.doesNotMatch(read(path), /RAW_SKILL_CONVERSION_ENABLED/, `${path}는 스위치를 보지 않는다`);
  const panel = read("src/components/InboxStatusPanel.tsx");
  assert.match(panel, /const rawMode = !!processing\?\.raw && \(processing\.rawEnabled \?\? RAW_SKILL_CONVERSION_ENABLED\);/);
  assert.match(panel, /rawMode\s*\? startRawProcessing\([^\n]*\)\s*: startProcessing\(/, "꺼진 방식(표준 파일 처리)은 같은 자리에 그대로 있다");
  assert.match(panel, /lockedReason: rawMode \? null : locked/, "브라우저 변환 잠금은 원본 그대로 방식에서만 건너뛴다");
  const app = appSource();
  assert.match(app, /const manualUploadCard = <details className="panel-card manual-upload">/, "「관리」 탭으로 옮겼다");
  assert.match(app, /handleUpload\(e\)/, "변환된 원본 직접 올리기는 스위치와 무관하게 남아 있다");
  assert.match(app, /<IntakeConfirmPanel/, "확인 화면(IntakeConfirmPanel)은 그대로다");
});
