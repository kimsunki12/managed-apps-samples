import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { inboxRoundTable } from "../src/domain/intakeInbox.ts";
import { parseIntakePlan } from "../src/domain/intake.ts";
import { fieldFolderMatches, type SourceFileInfo } from "../src/domain/sourceBoard.ts";
import { batchKey, isBatchKey } from "../src/domain/intakeKeys.ts";
import { UNSORTED_FOLDER } from "../src/domain/intakeInbox.ts";

// 운영 중인 「원천 폴더 자동 정리」 흐름이 만드는 폴더 이름(SW(BA) 등)과 앱 · 스킬의 키(2026-1-SW_BA)가 어긋나지 않는지 고정한다 (J60)
const RAW = JSON.parse(readFileSync(new URL("./fixtures/intakePlanSample.json", import.meta.url), "utf8")) as {
  shared: { hr: string };
  sittings: { field: string; round: number; online: boolean; files: Record<string, string | null> }[];
};
parseIntakePlan(structuredClone(RAW));
const T1 = "2026-11-02T01:00:00Z";
const sittingOf = (field: string) => RAW.sittings.find(row => row.field === field && row.round === 1 && !row.online)!;
const inField = (folder: string, names: (string | null)[]): SourceFileInfo[] =>
  names.filter((name): name is string => !!name).map(name => ({ name, modified: T1, folder }));

const FLOW_FOLDERS: Record<string, string> = {
  PM: "2026-1-PM", "SW(WEB)": "2026-1-SW_WEB", "SW(APP)": "2026-1-SW_APP", "SW(BA)": "2026-1-SW_BA",
  "ERP(FI)": "2026-1-ERP_FI", "ERP(CO)": "2026-1-ERP_CO", "ERP(MM)": "2026-1-ERP_MM", "ERP(SD)": "2026-1-ERP_SD", "ERP(PP)": "2026-1-ERP_PP",
  DA: "2026-1-DA", DS: "2026-1-DS", DE: "2026-1-DE",
};

test("정리 흐름의 분야 폴더 이름이 앱의 분야 · 회차 키와 한 대 한으로 이어진다", () => {
  for (const [folder, key] of Object.entries(FLOW_FOLDERS)) {
    assert.equal(fieldFolderMatches(folder, folder), true, folder);
    assert.equal(batchKey(2026, 1, folder), key, folder);
    assert.equal(isBatchKey(key), true, key);
  }
});

test("폴더 SW(BA)에 올라온 SW(BA) 파일은 도착으로 세어지고 키는 2026-1-SW_BA다", () => {
  const ba = sittingOf("SW(BA)");
  const table = inboxRoundTable({ key: "2026-1", fieldFolders: ["SW(BA)"], files: [...inField("SW(BA)", ["quiz", "results", "links", "word"].map(role => ba.files[role])), { name: RAW.shared.hr, modified: T1 }] })!;
  const row = table.rows.find(item => item.field === "SW(BA)" && item.round === 1 && !item.online)!;
  assert.equal(row.status, "모두 도착");
  assert.equal(row.key, "2026-1-SW_BA");
  assert.equal(table.common.hr.state, "도착");
  assert.deepEqual(table.notes, []);
});

test("정리 흐름의 Security · DBA · AI 폴더는 앱의 세부 분야와 이어지지 않아 그 줄이 확인 필요로 남는다 (흐름 표 정정 전까지)", () => {
  for (const [folder, field] of [["Security", "Security(PC/서버/내부정보)"], ["DBA", "DBA(Oracle)"], ["AI", "AI(언어)"]] as const) {
    assert.equal(fieldFolderMatches(field, folder), false, folder);
    const row = sittingOf(field);
    const table = inboxRoundTable({ key: "2026-1", fieldFolders: [folder], files: inField(folder, ["quiz", "results", "links", "word"].map(role => row.files[role])) })!;
    const found = table.rows.find(item => item.field === field && item.round === 1 && !item.online)!;
    assert.equal(found.status, "확인 필요", folder);
    assert.match(found.cells.quiz.problems.join(" "), /분야 폴더\(.+\)와 파일 이름의 분야\(.+\)가 다릅니다/, folder);
  }
});

test("_미분류 폴더는 회차 키가 아니라서 회차로 읽히지 않는다", () => {
  assert.equal(UNSORTED_FOLDER.startsWith("_"), true);
  assert.equal(isBatchKey(UNSORTED_FOLDER), false);
  assert.equal(inboxRoundTable({ key: UNSORTED_FOLDER, files: [], fieldFolders: [] }), null);
});
