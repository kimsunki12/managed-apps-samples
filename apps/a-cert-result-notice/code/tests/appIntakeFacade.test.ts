import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryStore } from "../src/engine/store/memory.ts";
import { createAppIntake } from "../src/pipeline/intakeFacade.ts";
import { START_MAX_SOURCE_BYTES, StartRequestError, toStartRequest } from "../src/pipeline/startRequest.ts";
import type { SourceInput } from "../src/pipeline/ports.ts";

const P = "2026 기술인증제 ";
const PM = [`${P}PM_1차수_quiz_and_essay_results.xlsx`, `${P}PM_1차수_results.xlsx`, `${P}PM_1차수_result_links.xlsx`];
const bytesOf = (name: string) => new TextEncoder().encode(`내용:${name}`);

test("원천 기능 묶음: 구조 읽기 → 판정 → 올리기 → 정리가 한 흐름으로 돈다", async () => {
  const { store, memory } = createMemoryStore();
  const intake = createAppIntake(store);
  assert.deepEqual(await intake.inspect(), { waitingFiles: 0, rounds: [] });

  const verdicts = await intake.plan(PM.map(name => ({ name, size: bytesOf(name).byteLength })));
  assert.ok(verdicts.every(verdict => verdict.status === "save" && verdict.folder === "원천/2026-1/PM"));
  const report = await intake.upload(verdicts, async name => bytesOf(name));
  assert.equal(report.written, 3);
  assert.equal(report.verified, 3);
  assert.deepEqual((await intake.inspect()).rounds, [{ key: "2026-1", fields: ["PM"] }]);

  // 같은 이름을 다시 올리면 같은 내용은 다시 쓰지 않는다
  const again = await intake.upload(verdicts, async name => bytesOf(name));
  assert.equal(again.reused, 3);
  assert.equal(memory.paths().length, 3);
});

test("원천 바로 아래에 직접 올라온 파일은 정리가 회차 · 분야 폴더로 옮기고, 덮어쓰지 않는다", async () => {
  const { store, memory } = createMemoryStore();
  for (const name of PM) memory.seed(`원천/${name}`, bytesOf(name));
  const intake = createAppIntake(store);
  assert.equal((await intake.inspect()).waitingFiles, 3);
  const report = await intake.sort({ quietMs: 0 });
  assert.equal(report.moved, 3);
  assert.equal((await intake.inspect()).waitingFiles, 0);
  assert.ok(memory.bytesOf(`원천/2026-1/PM/${PM[0]}`));

  // 같은 이름이 도착 폴더에 이미 있으면 옮기지 않고 거부한다(양쪽 다 그대로)
  memory.seed(`원천/${PM[0]}`, new TextEncoder().encode("다른 내용"));
  const second = await intake.sort({ quietMs: 0 });
  assert.equal(second.refused, 1);
  assert.equal(new TextDecoder().decode(memory.bytesOf(`원천/${PM[0]}`)!), "다른 내용");
  assert.equal(new TextDecoder().decode(memory.bytesOf(`원천/2026-1/PM/${PM[0]}`)!), `내용:${PM[0]}`);
});

test("정리 반복은 intakeFacade가 만든 루프로 돌고, stop 뒤에는 돌지 않는다", async () => {
  const { store, memory } = createMemoryStore();
  memory.seed(`원천/${PM[0]}`, bytesOf(PM[0]));
  const intake = createAppIntake(store);
  let tick: () => void = () => undefined;
  const loop = intake.startSortLoop({ timers: { every: callback => { tick = callback; return () => undefined; } } });
  const report = await loop.trigger({ quietMs: 0 });
  assert.equal(report?.moved, 1);
  loop.stop();
  tick();
  assert.equal(await loop.trigger(), null);
});

const source = (name: string, path: string, size = 10): SourceInput => ({ name, path, size, sha256: "a".repeat(64), bytes: new Uint8Array(size), role: "result" });
const PREFIX = "/sites/x/CONTOSO/원천";

test("처리 시작 입력: 규칙 글을 바이트로 바꾸고 원본을 그대로 담는다", () => {
  const sources = [source("a.xlsx", `${PREFIX}/2026-1/PM/a.xlsx`), source("b.docx", `${PREFIX}/2026-1/PM/b.docx`)];
  const request = toStartRequest("2026-1-PM", '{"rules":1}', sources, PREFIX);
  assert.equal(request.batchKey, "2026-1-PM");
  assert.equal(new TextDecoder().decode(request.rulesBytes), '{"rules":1}');
  assert.deepEqual(request.sources.map(item => item.name), ["a.xlsx", "b.docx"]);
});

test("처리 시작 입력: 원천 밖 경로 · 형식 · 크기 · sha256이 틀리면 요청을 만들지 않는다", () => {
  const ok = source("a.xlsx", `${PREFIX}/2026-1/PM/a.xlsx`);
  const bad: SourceInput[] = [
    source("a.xlsx", "/sites/x/CONTOSO/다른폴더/a.xlsx"),
    source("a.pdf", `${PREFIX}/a.pdf`),
    { ...ok, size: 0, bytes: new Uint8Array(0) },
    { ...ok, size: START_MAX_SOURCE_BYTES, bytes: new Uint8Array(START_MAX_SOURCE_BYTES) },
    { ...ok, size: 11 },
    { ...ok, sha256: "XYZ" },
  ];
  for (const item of bad) assert.throws(() => toStartRequest("2026-1-PM", "{}", [item], PREFIX), StartRequestError, item.name);
  assert.throws(() => toStartRequest("2026-1-PM", "{}", [], PREFIX), StartRequestError);
  assert.throws(() => toStartRequest("2026-1-PM", "  ", [ok], PREFIX), /운영 규칙/);
  assert.throws(() => toStartRequest("", "{}", [ok], PREFIX), /회차 키/);
});
