import { test } from "node:test";
import assert from "node:assert/strict";
import { createMemoryStore } from "../src/engine/store/memory.ts";
import { readFileSync } from "node:fs";
import { APP_OFF_NOTICE, describeUpload, planUpload, UPLOAD_MAX_BYTES, uploadFiles } from "../src/pipeline/intakeUpload.ts";

const P = "2026 기술인증제 ";
const PM = [`${P}PM_1차수_quiz_and_essay_results.xlsx`, `${P}PM_1차수_results.xlsx`, `${P}PM_1차수_result_links.xlsx`];
const WORD = "CONTOSO_PM_Set01.docx";
const HR = "2026 인사기본사항.xlsx";
const file = (name: string, size = 1000) => ({ name, size });
const content = (name: string) => new TextEncoder().encode(`내용:${name}`);

test("상한은 처리 쪽 원본 한도(sharepoint.ts MAX_SOURCE_BYTES)와 같다", () => {
  // sharepoint.ts는 플랫폼 SDK를 불러와 node 시험에서 가져올 수 없어 소스에서 값을 읽는다
  const source = readFileSync(new URL("../src/data/sharepoint.ts", import.meta.url), "utf8");
  const limit = Number(/export const MAX_SOURCE_BYTES = ([\d_]+)/.exec(source)![1].replace(/_/g, ""));
  assert.equal(UPLOAD_MAX_BYTES, limit);
});

test("크기 한도는 10,000,000바이트 미만이다(J97: 5MB를 조금 넘는 원본도 올린다)", () => {
  const name = `${P}PM_1차수_results.xlsx`;
  const [overOld, justUnder, atLimit] = [5_100_000, 9_999_999, 10_000_000].map(size => planUpload([file(name, size)])[0]);
  assert.equal(overOld.status, "save");
  assert.equal(justUnder.status, "save");
  assert.equal(atLimit.status, "rejected");
  assert.match(atLimit.reason, /10,000,000바이트 미만만/);
});

test("결과 파일 · Word · 공통 파일을 이름으로 회차/분야 폴더에 배치한다", () => {
  const verdicts = planUpload([...PM, WORD, HR].map(name => file(name)));
  assert.deepEqual(verdicts.map(v => [v.status, v.folder]), [
    ["save", "원천/2026-1/PM"], ["save", "원천/2026-1/PM"], ["save", "원천/2026-1/PM"], ["save", "원천/2026-1/PM"], ["save", "원천/2026-1"],
  ]);
});

test("회차를 모르는 파일은 wait로 원천 바로 아래에 둔다", () => {
  const [verdict] = planUpload([file(WORD)]);
  assert.equal(verdict.status, "wait");
  assert.equal(verdict.folder, "원천");
  assert.match(verdict.reason, /회차를 정할 수 없습니다/);
});

test("규칙에 어긋난 파일은 이유와 함께 올리지 않고, 나머지는 영향받지 않는다", () => {
  const big = file(`${P}PM_1차수_results (1).xlsx`, UPLOAD_MAX_BYTES);
  const verdicts = planUpload([
    file("메모.txt"), file("~$인사기본사항.xlsx"), file("빈파일.xlsx", 0), big, file("보고서#1.xlsx"), file("이름.xlsx."), file(`${P}PM_1차수_results.xlsx`),
    file(`${P}PM_1차수_results.xlsx`), file("전혀모르는이름.xlsx"),
  ]);
  assert.deepEqual(verdicts.map(v => v.status), ["rejected", "rejected", "rejected", "rejected", "rejected", "rejected", "save", "rejected", "rejected"]);
  assert.match(verdicts[0].reason, /\.xlsx\) 또는 Word/);
  assert.match(verdicts[1].reason, /임시 파일/);
  assert.match(verdicts[2].reason, /빈 파일/);
  assert.match(verdicts[3].reason, /미만만/);
  assert.match(verdicts[4].reason, /쓸 수 없는 문자/);
  assert.match(verdicts[5].reason, /마침표/);
  assert.match(verdicts[7].reason, /이미 선택/);
  assert.match(verdicts[8].reason, /알아보지 못했습니다/);
  assert.equal(verdicts[6].folder, "원천/2026-1/PM");
});

test("같이 고른 결과 파일로 Word의 회차가 정해지고, 거부된 파일은 회차 판정에 쓰이지 않는다", () => {
  const withRejected = planUpload([file(`${P}PM_1차수_results.xlsx`, 0), file(WORD)]);
  assert.equal(withRejected[1].status, "wait");
  const together = planUpload([file("2027 기술인증제 PM_1차수_results.xlsx"), file(WORD)]);
  assert.equal(together[1].folder, "원천/2027-1/PM");
});

test("이미 만들어진 회차 트리를 참고한다", () => {
  const [verdict] = planUpload([file(WORD)], { rounds: [{ key: "2026-1", fields: ["PM"] }] });
  assert.deepEqual([verdict.status, verdict.folder], ["save", "원천/2026-1/PM"]);
});

test("올리면 되읽어 확인하고 폴더를 자동으로 만든다", async () => {
  const { store, memory } = createMemoryStore();
  const verdicts = planUpload([...PM, WORD, HR].map(name => file(name, content(name).byteLength)));
  const report = await uploadFiles(store, verdicts, async name => content(name));
  assert.equal(report.written, 5);
  assert.equal(report.verified, 5);
  assert.equal(report.failed + report.refused, 0);
  assert.equal(new TextDecoder().decode(memory.bytesOf(`원천/2026-1/PM/${PM[1]}`)!), `내용:${PM[1]}`);
  assert.ok(memory.bytesOf(`원천/2026-1/${HR}`));
  assert.match(describeUpload(report), /5개를 올리고 확인/);
});

test("같은 이름에 다른 내용이 있으면 덮어쓰지 않고 거부하고, 같은 내용이면 다시 쓰지 않는다", async () => {
  const { store, memory } = createMemoryStore();
  memory.seed(`원천/2026-1/PM/${PM[0]}`, new TextEncoder().encode("옛 내용"));
  memory.seed(`원천/2026-1/PM/${PM[1]}`, content(PM[1]));
  const verdicts = planUpload(PM.slice(0, 3).map(name => file(name, content(name).byteLength)));
  const report = await uploadFiles(store, verdicts, async name => content(name));
  assert.deepEqual(report.items.map(item => item.outcome), ["refused", "reused", "written"]);
  assert.equal(new TextDecoder().decode(memory.bytesOf(`원천/2026-1/PM/${PM[0]}`)!), "옛 내용");
  assert.equal(report.verified, 2);
});

test("저장이 한 번 어긋나도 다시 올려 맞추고, 계속 어긋나면 그 파일만 실패로 둔다", async () => {
  const { store, memory } = createMemoryStore();
  memory.corruptNextWrites(1, PM[0]);
  memory.failNext("createFile", 3, PM[1], "연결 오류");
  const verdicts = planUpload(PM.map(name => file(name, content(name).byteLength)));
  const report = await uploadFiles(store, verdicts, async name => content(name), { concurrency: 1 });
  const byName = new Map(report.items.map(item => [item.name, item]));
  assert.equal(byName.get(PM[0])!.outcome, "written");
  assert.equal(byName.get(PM[1])!.outcome, "failed");
  assert.equal(byName.get(PM[2])!.outcome, "written");
  assert.equal(new TextDecoder().decode(memory.bytesOf(`원천/2026-1/PM/${PM[0]}`)!), `내용:${PM[0]}`);
  assert.equal(memory.bytesOf(`원천/2026-1/PM/${PM[1]}`), undefined);
});

test("고른 뒤 파일 크기가 바뀌었으면 그 파일은 올리지 않는다", async () => {
  const { store, memory } = createMemoryStore();
  const verdicts = planUpload([file(PM[0], 5), file(PM[1], content(PM[1]).byteLength)]);
  const report = await uploadFiles(store, verdicts, async name => content(name));
  assert.equal(report.items.find(item => item.name === PM[0])!.outcome, "failed");
  assert.equal(memory.bytesOf(`원천/2026-1/PM/${PM[0]}`), undefined);
  assert.ok(memory.bytesOf(`원천/2026-1/PM/${PM[1]}`));
});

test("거부된 파일은 읽지도 올리지도 않는다", async () => {
  const { store, memory } = createMemoryStore();
  let reads = 0;
  const report = await uploadFiles(store, planUpload([file("메모.txt"), file(PM[0], content(PM[0]).byteLength)]), async name => { reads += 1; return content(name); });
  assert.equal(reads, 1);
  assert.equal(memory.paths().length, 1);
  assert.equal(report.written, 1);
});

test("앱이 꺼져 있는 동안 올린 파일은 앱을 열 때 정리된다는 안내가 있다", () => {
  assert.match(APP_OFF_NOTICE, /앱이 꺼져 있는 동안/);
  assert.match(APP_OFF_NOTICE, /앱을 열 때/);
});

const SW2 = `${P}SW(WEB)_2차수_results.xlsx`;
const CRITERIA = "2026 기술인증제 및 기준 정보 통합파일.xlsx";

test("공용 파일: 결과 파일이 두 회차에 걸쳐 올라오면 회차 폴더마다 한 부씩, 한 회차뿐이면 그 회차에만 올린다", () => {
  const two = planUpload([PM[1], SW2, CRITERIA, HR].map(name => file(name)));
  const byName = new Map(two.map(verdict => [verdict.name, verdict]));
  assert.deepEqual(byName.get(CRITERIA)!.fanout, ["원천/2026-1", "원천/2026-2"]);
  assert.deepEqual(byName.get(HR)!.fanout, ["원천/2026-1", "원천/2026-2"]);
  assert.equal(byName.get(CRITERIA)!.status, "save");
  assert.match(byName.get(CRITERIA)!.reason, /한 부씩/);
  assert.equal(byName.get(PM[1])!.fanout, undefined, "결과 파일은 자기 분야 폴더 하나로만 간다");
  assert.equal(byName.get(PM[1])!.folder, "원천/2026-1/PM");
  assert.equal(byName.get(SW2)!.folder, "원천/2026-2/SW(WEB)");
  const one = planUpload([PM[1], CRITERIA].map(name => file(name)));
  assert.equal(one[1].fanout, undefined);
  assert.equal(one[1].folder, "원천/2026-1");
  const none = planUpload([file(CRITERIA)]);
  assert.equal(none[0].status, "wait", "결과 파일이 하나도 없으면 회차를 모르므로 기다린다");
});

test("공용 파일 올리기: 회차마다 한 부씩 쓰고 둘 다 되읽어 확인하며, 읽기는 파일당 한 번이다", async () => {
  const { store, memory } = createMemoryStore();
  let reads = 0;
  const verdicts = planUpload([PM[1], SW2, CRITERIA].map(name => file(name, content(name).byteLength)));
  const report = await uploadFiles(store, verdicts, async name => { reads += 1; return content(name); });
  assert.equal(reads, 3);
  assert.equal(report.written, 4);
  assert.equal(report.verified, 4);
  assert.equal(new TextDecoder().decode(memory.bytesOf(`원천/2026-1/${CRITERIA}`)!), `내용:${CRITERIA}`);
  assert.equal(new TextDecoder().decode(memory.bytesOf(`원천/2026-2/${CRITERIA}`)!), `내용:${CRITERIA}`);
  assert.deepEqual(report.items.filter(item => item.name === CRITERIA).map(item => item.folder).sort(), ["원천/2026-1", "원천/2026-2"]);
});

test("공용 파일 올리기: 한 회차 폴더에 같은 이름의 다른 파일이 있으면 그 회차만 덮어쓰지 않고, 나머지는 올린다", async () => {
  const { store, memory } = createMemoryStore();
  memory.seed(`원천/2026-1/${CRITERIA}`, new TextEncoder().encode("옛 내용"));
  const verdicts = planUpload([PM[1], SW2, CRITERIA].map(name => file(name, content(name).byteLength)));
  const report = await uploadFiles(store, verdicts, async name => content(name));
  const criteria = report.items.filter(item => item.name === CRITERIA);
  assert.deepEqual(criteria.map(item => [item.folder, item.outcome]).sort(), [["원천/2026-1", "refused"], ["원천/2026-2", "written"]]);
  assert.equal(new TextDecoder().decode(memory.bytesOf(`원천/2026-1/${CRITERIA}`)!), "옛 내용");
});
