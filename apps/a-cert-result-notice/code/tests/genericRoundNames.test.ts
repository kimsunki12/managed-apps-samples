// 「분야 코드_N차수」 결과 파일 이름: 고정 목록(Contoso 11/03 파일 세트)에 1차수만 있던 분야도 2~5차수를 알아본다.
// 목록에 있는 이름은 지금과 똑같이 동작하고, 목록이 이미 덮는 (차수, 온라인) 짝은 목록 철자만 받는다
import { test } from "node:test";
import assert from "node:assert/strict";
import * as std from "../src/engine/convert/standardNames.ts";
import { planUpload } from "../src/pipeline/intakeUpload.ts";
import { buildSourceBoard, classify } from "../src/domain/sourceBoard.ts";

const YEAR = 2026;
const quiz = (base: string) => std.monitoFileName(base, "quiz", YEAR);
const keyOf = (base: string) => {
  const sitting = std.SITTING_OF_BASE.get(base);
  return sitting ? std.sittingBatchKey(sitting, YEAR) : null;
};

const NEW_NAMES: readonly (readonly [base: string, field: string, key: string])[] = [
  ["DA_2차수", "DA", "2026-2-DA"],
  ["AI(비전)_2차수", "AI(비전)", "2026-2-AI_VISION"],
  ["SW(APP)_3차수", "SW(APP)", "2026-3-SW_APP"],
  ["PM_2차수_온라인", "PM", "2026-2-PM_ON"],
  ["DA_2차수_온라인", "DA", "2026-2-DA_ON"],
  ["DA_2차수 온라인", "DA", "2026-2-DA_ON"],
  ["SECU(개인정보컴플라이언스)_4차수", "Security(개인정보/컴플라이언스)", "2026-4-SEC_PRIVACY"],
  ["QA_5차수 온라인", "QA", "2026-5-QA_ON"],
];

test("새 차수 이름: 결과 파일 3종을 그 분야로 알아보고 묶음 키에 차수가 들어간다", () => {
  for (const [base, field, key] of NEW_NAMES) {
    for (const kind of std.MONITO_KINDS) {
      const found = std.classifyMonito(std.monitoFileName(base, kind, YEAR), YEAR);
      assert.ok(found, `${base} ${kind}`);
      assert.deepEqual([found[0], found[1]], [kind, field], base);
    }
    assert.equal(keyOf(std.classifyMonito(quiz(base), YEAR)![2]), key, base);
  }
});

test("띄어쓴 온라인 이름과 밑줄 온라인 이름은 같은 차수가 된다", () => {
  const space = std.classifyMonito(quiz("AI(언어)_3차수 온라인"), YEAR)!;
  const underscore = std.classifyMonito(quiz("AI(언어)_3차수_온라인"), YEAR)!;
  assert.equal(std.SITTING_OF_BASE.get(space[2]), std.SITTING_OF_BASE.get(underscore[2]));
  assert.equal(keyOf(space[2]), "2026-3-AI_LANGUAGE_ON");
});

test("지금 알아보는 이름은 그대로: 차수 없는 AA·DS_온라인은 1차수, AI 마침표, Cloud 별도응시 합치기, 긴 이름 먼저", () => {
  const cases: readonly (readonly [base: string, field: string, resolved: string, key: string])[] = [
    ["AA", "AA", "AA", "2026-1-AA"],
    ["DS_온라인", "DS", "DS_온라인", "2026-1-DS_ON"],
    ["AI(언어)_1차수.", "AI(언어)", "AI(언어)_1차수.", "2026-1-AI_LANGUAGE"],
    ["Cloud_2차수_온라인_별도응시", "Cloud", "Cloud_2차수_온라인_별도응시", "2026-2-CLOUD_ON"],
    ["PM_1차수_온라인", "PM", "PM_1차수_온라인", "2026-1-PM_ON"],
    ["PM_1차수", "PM", "PM_1차수", "2026-1-PM"],
    ["SW(BA)_1차수 온라인", "SW(BA)", "SW(BA)_1차수 온라인", "2026-1-SW_BA_ON"],
  ];
  for (const [base, field, resolved, key] of cases) {
    const found = std.classifyMonito(quiz(base), YEAR);
    assert.deepEqual(found, ["quiz", field, resolved], base);
    assert.equal(keyOf(resolved), key, base);
  }
  assert.equal(std.SITTINGS.size, 54);
  assert.ok([...std.SITTINGS.values()].every((sitting) => sitting.listed));
});

test("목록이 덮는 차수의 다른 철자 · 범위 밖 차수 · 틀린 코드는 여전히 못 알아본다", () => {
  for (const base of [
    "AA_1차수", "DS_1차수_온라인", "AI(언어)_1차수", "PM_1차수 온라인", "SW(BA)_1차수_온라인",
    "SW(WEB)_6차수", "QA_0차수", "ERP(PP)_6차수", "pm_1차수", "Security(PC서버내부정보)_1차수", "ZZ_2차수",
  ]) {
    assert.equal(std.classifyMonito(quiz(base), YEAR), null, base);
  }
});

test("--track: 분야 이름은 1~5차수 전부, 「코드_N차수」 · 「분야 N차수」도 받는다", () => {
  assert.deepEqual(std.resolveTrack("DA").map((sitting) => sitting.label), [1, 2, 3, 4, 5].flatMap((n) => {
    const label = n === 1 ? "DA" : `DA ${n}차수`;
    return [label, `${label} 온라인`];
  }));
  assert.deepEqual(std.resolveTrack("DA_2차수").map((sitting) => sitting.label), ["DA 2차수"]);
  assert.deepEqual(std.resolveTrack("SW(APP) 3차수").map((sitting) => sitting.label), ["SW(APP) 3차수"]);
  assert.deepEqual(std.resolveTrack("DA_6차수"), []);
});

test("업로드: 새 차수 결과 파일은 그 차수 원천 폴더로 간다", () => {
  const names = ["DA_2차수", "AI(비전)_2차수", "SW(APP)_3차수"].flatMap((base) => std.MONITO_KINDS.map((kind) => std.monitoFileName(base, kind, YEAR)));
  const verdicts = planUpload(names.map((name) => ({ name, size: 1000 })));
  const folders = new Map(verdicts.map((verdict) => [verdict.name, [verdict.status, verdict.folder]]));
  for (const name of names) {
    const round = name.includes("_3차수") ? 3 : 2;
    const [status, folder] = folders.get(name) ?? [];
    assert.equal(status, "save", name);
    assert.ok(String(folder).startsWith(`원천/${YEAR}-${round}/`), `${name} → ${folder}`);
  }
});

test("업로드 현황: 새 차수 결과 파일에 칸 3개가 생기고 모두 채워진다", () => {
  const names = std.MONITO_KINDS.map((kind) => std.monitoFileName("SW(APP)_3차수", kind, YEAR));
  for (const name of names) assert.deepEqual(classify(name, YEAR)?.label, "SW(APP)_3차수", name);
  const board = buildSourceBoard(names.map((name) => ({ name, path: `원천/${YEAR}-3/${name}`, size: 1000, modified: "2026-11-05T00:00:00Z" })), YEAR);
  const unclassified = (board as unknown as { unclassified?: unknown[] }).unclassified ?? [];
  assert.equal(unclassified.length, 0);
  const text = JSON.stringify(board);
  assert.ok(text.includes("SW(APP)_3차수"), text.slice(0, 400));
});
