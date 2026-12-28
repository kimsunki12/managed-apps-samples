// 실제 CDX 결과 파일(기준 자료)을 저장소에 넣었다 꺼내도 바이트와 sha256이 같은지 확인한다.
// 기준 자료는 저장소 밖에 있고(읽기 전용, 커밋 금지) 없으면 이 시험은 건너뛴다. 위치는 CONTOSO_BASELINE_DIR로 바꿀 수 있다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createMemoryStore } from "../src/engine/store/memory.ts";
import { saveFolder } from "../src/engine/store/resume.ts";
import { resultFolder } from "../src/engine/store/paths.ts";
import type { SaveItem } from "../src/engine/store/types.ts";
import { sha256Hex } from "../src/engine/store/util.ts";

const BASELINE = process.env.CONTOSO_BASELINE_DIR ?? "C:\\Contoso_Contoso\\이관묶음_B프라임\\_baseline";
const FINGERPRINT = join(BASELINE, "baseline_results.json");
const available = existsSync(FINGERPRINT) && existsSync(join(BASELINE, "results"));
const INDEX = "result-index.json";

interface Fingerprint { run: string; files: Record<string, { size: number; sha256: string }> }

function load(): Record<string, Fingerprint> {
  return JSON.parse(readFileSync(FINGERPRINT, "utf8").replace(/^\uFEFF/, "")) as Record<string, Fingerprint>;
}

function itemsOf(batchKey: string): SaveItem[] {
  const dir = join(BASELINE, "results", batchKey);
  return readdirSync(dir).sort().map(name => ({ name, bytes: new Uint8Array(readFileSync(join(dir, name))) }));
}

for (const batchKey of ["2099-1-PM", "2096-1-PM", "2088-1-SW_BA"]) {
  test(`기준 자료 ${batchKey}: 실제 결과 파일을 저장 · 되읽기 하면 파일 단위로 바이트와 sha256이 같고 result-index.json이 마지막이다`, { skip: !available && "기준 자료 폴더 없음" }, async () => {
    const fingerprint = load()[batchKey];
    const items = itemsOf(batchKey);
    assert.equal(items.length, Object.keys(fingerprint.files).length, "기준 지문의 파일 수와 폴더의 파일 수");
    for (const item of items) {
      assert.equal(await sha256Hex(item.bytes), fingerprint.files[item.name].sha256, `기준 자료 자체의 지문: ${item.name}`);
    }

    const folder = resultFolder(batchKey, fingerprint.run);
    const { store, memory } = createMemoryStore();
    const report = await saveFolder(store, folder, items);
    assert.equal(report.written.length, items.length);
    for (const item of items) {
      const saved = await store.getFile(`${folder}/${item.name}`, { size: fingerprint.files[item.name].size, sha256: fingerprint.files[item.name].sha256 });
      assert.deepEqual(saved, item.bytes, item.name);
    }
    const dataCreates = memory.createLog.filter(path => !path.includes("_resume.json"));
    assert.match(dataCreates[dataCreates.length - 1], new RegExp(`${INDEX}\\.tmp-`));

    const again = await saveFolder(store, folder, items);
    assert.equal(again.written.length, 0);
    assert.equal(again.kept.length, items.length);
  });
}

test("기준 자료 2099-1-PM(30명): 저장 도중 1바이트가 바뀌고 중간에 끊겨도 이어서 끝내면 기준과 같다", { skip: !available && "기준 자료 폴더 없음" }, async () => {
  const batchKey = "2099-1-PM";
  const fingerprint = load()[batchKey];
  const items = itemsOf(batchKey);
  const folder = resultFolder(batchKey, fingerprint.run);
  const { store, memory } = createMemoryStore();

  memory.corruptNextWrites(2, "people");
  memory.interruptAfterCreates(9);
  await saveFolder(store, folder, items, { concurrency: 2, stateEvery: 2 }).catch(() => undefined);
  const afterCut = memory.paths().filter(path => path.startsWith(`${folder}/`)).map(path => path.slice(folder.length + 1));
  if (afterCut.includes(INDEX)) assert.fail("끊긴 상태에서 result-index.json이 있으면 안 된다");

  memory.clearInterrupt();
  const report = await saveFolder(store, folder, items, { concurrency: 2 });
  assert.equal(report.resumed, true);
  for (const item of items) {
    const saved = memory.bytesOf(`${folder}/${item.name}`);
    assert.ok(saved, item.name);
    assert.equal(await sha256Hex(saved), fingerprint.files[item.name].sha256, item.name);
  }
  assert.equal(memory.paths().some(path => /\.tmp-/.test(path)), false);
});
