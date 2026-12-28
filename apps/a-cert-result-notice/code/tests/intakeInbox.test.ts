import { appSource } from "./appSource.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  INBOX_ROLES, buildInboxTable, duplicateMessage, fixedInboxSource, formatUploadedAt, inboxRoundInfo, inboxRoundTable, inboxSummary, visibleInboxRows, type InboxTable,
} from "../src/domain/intakeInbox.ts";
import { parseIntakePlan } from "../src/domain/intake.ts";
import { fieldFolderMatches, type SourceFileInfo } from "../src/domain/sourceBoard.ts";

// 확인표 시험과 같은 모의 원본에서 파일 이름을 그대로 가져온다: backend/intake_plan.py가 읽은 실제 이름 규칙(비식별 · (1) 꼬리 포함)
const RAW = JSON.parse(readFileSync(new URL("./fixtures/intakePlanSample.json", import.meta.url), "utf8")) as {
  shared: { hr: string; mapping: string };
  sittings: { field: string; round: number; online: boolean; files: Record<string, string | null> }[];
};
const plan = () => parseIntakePlan(structuredClone(RAW));
const T1 = "2026-11-02T01:00:00Z"; // 한국 시간 10:00
const T2 = "2026-11-02T06:30:00Z"; // 한국 시간 15:30
const file = (name: string, modified = T1, extra: Partial<SourceFileInfo> = {}): SourceFileInfo => ({ name, modified, ...extra });
const sitting = (field: string, round = 1, online = false) => RAW.sittings.find(row => row.field === field && row.round === round && row.online === online)!;
const filesOf = (row: ReturnType<typeof sitting>, roles = ["quiz", "results", "links", "word"], modified = T1) =>
  roles.map(role => row.files[role]).filter((name): name is string => !!name).map(name => file(name, modified));
const rowOf = (table: InboxTable, field: string, round = 1, online = false) => table.rows.find(row => row.field === field && row.round === round && row.online === online)!;

test("파일이 하나도 없으면 모든 분야·차수가 미도착이고 요약은 안내 문구다", () => {
  const table = buildInboxTable([], 2026);
  assert.ok(table.rows.length >= 24);
  assert.ok(table.rows.every(row => row.status === "미도착" && INBOX_ROLES.filter(role => role !== "mapping").every(role => row.cells[role].state === "누락")));
  assert.equal(table.common.hr.state, "누락");
  assert.equal(table.lastUploadedAt, null);
  assert.equal(inboxSummary(table), "아직 올라온 파일이 없습니다.");
});

test("한 분야·차수의 Monito 3종과 Word가 모두 오면 모두 도착이고, 칸마다 올린 시각이 들어간다", () => {
  const pm = sitting("PM");
  const files = [file(pm.files.quiz!, T1), file(pm.files.results!, T2), file(pm.files.links!, T1), file(pm.files.word!, T1)];
  const table = buildInboxTable(files, 2026);
  const row = rowOf(table, "PM");
  assert.equal(row.status, "모두 도착");
  assert.equal(row.key, "2026-1-PM");
  assert.deepEqual(INBOX_ROLES.filter(role => row.cells[role].state === "도착"), ["quiz", "results", "links", "word"]);
  assert.equal(row.cells.results.uploadedAt, T2);
  assert.equal(row.cells.mapping.state, "필요 시", "확인표가 없으면 매핑 Excel은 필요한지 알 수 없다");
  assert.equal(rowOf(table, "PM", 1, true).status, "미도착", "같은 분야의 온라인 차수는 따로 본다");
  assert.equal(table.counts["모두 도착"], 1);
  assert.equal(table.lastUploadedAt, T2);
});

test("일부만 도착하면 일부 도착이고 빠진 칸은 누락이다", () => {
  const pm = sitting("PM");
  const table = buildInboxTable(filesOf(pm, ["quiz", "results"]), 2026);
  const row = rowOf(table, "PM");
  assert.equal(row.status, "일부 도착");
  assert.deepEqual(INBOX_ROLES.filter(role => row.cells[role].state === "누락"), ["links", "word"]);
});

test("Word는 분야 단위라 그 분야의 모든 차수 줄에 도착으로 보이지만, Word만으로는 차수가 도착한 것으로 세지 않고 따로 알린다", () => {
  const web = sitting("SW(WEB)");
  const table = buildInboxTable([file(web.files.word!, T2)], 2026);
  for (const round of [1, 2]) {
    const row = rowOf(table, "SW(WEB)", round);
    assert.equal(row.cells.word.state, "도착");
    assert.equal(row.cells.word.uploadedAt, T2);
    assert.equal(row.status, "미도착");
  }
  assert.deepEqual(table.wordOnly.map(item => item.field), ["SW(WEB)"]);
  const withMonito = buildInboxTable([file(web.files.word!, T2), file(web.files.quiz!, T1)], 2026);
  assert.equal(rowOf(withMonito, "SW(WEB)", 1).status, "일부 도착");
  assert.equal(rowOf(withMonito, "SW(WEB)", 2).status, "미도착", "2차수 Monito 파일은 아직 없다");
  assert.deepEqual(withMonito.wordOnly, [], "Monito 파일이 하나라도 오면 Word만 온 분야가 아니다");
});

test("같은 종류 파일이 둘이면 중복, 열이 모자란 Excel이면 오류이고 둘 다 확인 필요로 센다", () => {
  const pm = sitting("PM");
  const dup = buildInboxTable([...filesOf(pm), file(pm.files.results!.replace("(1)", "(2)"), T2)], 2026);
  assert.equal(rowOf(dup, "PM").cells.results.state, "중복");
  assert.equal(rowOf(dup, "PM").status, "확인 필요");
  assert.match(rowOf(dup, "PM").cells.results.problems[0], /하나만 남기/);
  const broken = buildInboxTable([file(pm.files.quiz!, T1, { readError: "열리지 않습니다" }), ...filesOf(pm, ["results", "links", "word"])], 2026);
  assert.equal(rowOf(broken, "PM").cells.quiz.state, "오류");
  assert.equal(rowOf(broken, "PM").status, "확인 필요");
  assert.equal(broken.counts["확인 필요"], 1);
});

test("인사 · 매핑 Excel은 공통 칸에 도착 시각과 함께 보이고, 종류를 알 수 없는 파일은 이유와 함께 따로 나온다", () => {
  const table = buildInboxTable([file(RAW.shared.hr, T2), file(RAW.shared.mapping, T1), file("메모.txt", T1), file("2026 기술인증제 없는분야_1차수_results.xlsx", T1)], 2026);
  assert.equal(table.common.hr.state, "도착");
  assert.equal(table.common.hr.uploadedAt, T2);
  assert.equal(table.common.mapping.state, "도착");
  assert.equal(rowOf(table, "PM").cells.mapping.state, "도착");
  assert.deepEqual(table.unclassified.map(item => item.name).sort(), ["2026 기술인증제 없는분야_1차수_results.xlsx", "메모.txt"]);
  assert.ok(table.unclassified.every(item => item.reason.length > 0));
  assert.equal(table.fileCount, 4);
});

test("확인표를 함께 주면 매핑 Excel이 필요한 분야만 누락으로 보고, 필요 없으면 필요 없음이며, 인원과 처리 가능 여부가 붙는다", () => {
  const p = plan();
  const noMapping = buildInboxTable(filesOf(sitting("PM")), 2026, p);
  const row = rowOf(noMapping, "PM");
  assert.equal(row.plan?.key, "2026-1-PM");
  assert.equal(row.cells.mapping.state, "누락");
  assert.equal(row.status, "일부 도착", "매핑이 필요한 분야는 매핑까지 와야 모두 도착");
  const withMapping = buildInboxTable([...filesOf(sitting("PM")), file(RAW.shared.mapping, T2)], 2026, p);
  assert.equal(rowOf(withMapping, "PM").status, "모두 도착");
  const planRow = p.rows.find(item => item.key === "2026-1-PM")!;
  const noNeed = { ...p, rows: p.rows.map(item => item.key === planRow.key ? { ...item, mappingNeeded: false } : item) };
  const unneeded = buildInboxTable(filesOf(sitting("PM")), 2026, noNeed);
  assert.equal(rowOf(unneeded, "PM").cells.mapping.state, "필요 없음");
  assert.equal(rowOf(unneeded, "PM").status, "모두 도착");
  assert.equal(rowOf(buildInboxTable([], 2026, p), "PM").plan?.headcount, planRow.headcount);
});

test("파일 이름이 아직 정해지지 않은 분야는 Word만 따로 나온다", () => {
  const table = buildInboxTable([file("CONTOSO_QA_Set01_V3.0.docx")], 2026);
  assert.deepEqual(table.wordOnly.map(item => [item.field, item.cell.state]), [["QA", "도착"]]);
  assert.equal(buildInboxTable([], 2026).wordOnly.length, 0, "아무것도 안 왔으면 나열하지 않는다");
});

test("연도가 다른 Monito 파일은 그 연도 표에서 종류를 알 수 없는 파일로 나온다", () => {
  const pm = sitting("PM");
  const table = buildInboxTable(filesOf(pm, ["quiz"]), 2027);
  assert.equal(rowOf(table, "PM").status, "미도착");
  assert.equal(table.unclassified.length, 1);
});

test("보이는 줄: 기본은 도착한 줄만, 검색은 낱말이 분야 · 이름 · 키에 모두 들어 있어야 한다", () => {
  const table = buildInboxTable([...filesOf(sitting("PM")), ...filesOf(sitting("DS"))], 2026);
  assert.deepEqual(visibleInboxRows(table, { query: "", arrivedOnly: true }).map(row => row.label).sort(), ["DS", "PM"]);
  assert.ok(visibleInboxRows(table, { query: "", arrivedOnly: false }).length >= 24);
  assert.deepEqual(visibleInboxRows(table, { query: "2026-1-pm", arrivedOnly: false }).map(row => row.key), ["2026-1-PM", "2026-1-PM_ON"]);
  assert.deepEqual(visibleInboxRows(table, { query: "pm 온라인", arrivedOnly: false }).map(row => row.label), ["PM 온라인", "PM 2차수 온라인"]);
  assert.deepEqual(visibleInboxRows(table, { query: "없는분야", arrivedOnly: false }), []);
});

test("올린 시각은 한국 시간 「MM-DD HH:mm」로 보이고 모르면 「-」다", () => {
  assert.equal(formatUploadedAt(T1), "11-02 10:00");
  assert.equal(formatUploadedAt("2026-12-31T16:05:00Z"), "01-01 01:05", "한국 시간 기준으로 날짜가 넘어간다");
  assert.equal(formatUploadedAt(null), "-");
  assert.equal(formatUploadedAt("어제"), "-");
});

test("요약 문구와 미리 만든 회차 폴더 목록 입구", async () => {
  const table = buildInboxTable([...filesOf(sitting("PM")), ...filesOf(sitting("DS"), ["quiz"])], 2026);
  assert.equal(inboxSummary(table), "파일이 도착한 분야·차수 2곳 (모두 도착 1 · 일부 도착 1)");
  const round = { key: "2026-1", files: [file("a.xlsx")], fieldFolders: [] };
  const source = fixedInboxSource([round], "시험", "원천", ["업로드함"]);
  assert.equal(source.id, "offline-list");
  assert.deepEqual(await source.read(), { rounds: [round], ignoredFolders: ["업로드함"], folderMissing: false });
});

// ───── 원천/<회차>/<분야> 구조 (사용자 결정 11-02) ─────
const inField = (folder: string, files: SourceFileInfo[]) => files.map(item => ({ ...item, folder }));

test("회차 폴더 이름이 연도 · 차수를 정하고, 분야 폴더 안의 파일은 분야 줄에 도착으로 나온다", () => {
  assert.deepEqual(inboxRoundInfo("2026-1"), { year: 2026, round: 1 });
  assert.deepEqual(inboxRoundInfo("2026-2-PM"), { year: 2026, round: 2 }, "예전 방식 폴더도 읽는다");
  assert.equal(inboxRoundInfo("업로드함"), null);
  const round = { key: "2026-1", fieldFolders: ["PM"], files: [file(RAW.shared.hr, T2), ...inField("PM", filesOf(sitting("PM")))] };
  const table = inboxRoundTable(round)!;
  assert.equal(rowOf(table, "PM").status, "모두 도착");
  assert.equal(rowOf(table, "PM").key, "2026-1-PM");
  assert.equal(table.common.hr.state, "도착", "인사 Excel은 회차 폴더 바로 아래에서 찾는다");
  assert.deepEqual(table.notes, []);
  assert.deepEqual(rowOf(table, "PM").notes, []);
  assert.equal(inboxRoundTable({ key: "업로드함", files: [], fieldFolders: [] }), null);
});

test("분야 폴더와 파일 이름의 분야가 다르면 그 파일의 칸이 오류다 (폴더 이름은 기호 · 대소문자 차이를 무시하고 Word 코드도 인정)", () => {
  const web = sitting("SW(WEB)");
  const wrong = inboxRoundTable({ key: "2026-1", fieldFolders: ["DS"], files: inField("DS", filesOf(web)) })!;
  const row = rowOf(wrong, "SW(WEB)");
  assert.equal(row.status, "확인 필요");
  assert.equal(row.cells.quiz.state, "오류");
  assert.match(row.cells.quiz.problems.join(" "), /분야 폴더\(DS\)와 파일 이름의 분야\(SW\(WEB\)\)가 다릅니다/);
  for (const folder of ["SW(WEB)", "sw_web", "SWE(WEB)"]) {
    const ok = inboxRoundTable({ key: "2026-1", fieldFolders: [folder], files: inField(folder, filesOf(web)) })!;
    assert.equal(rowOf(ok, "SW(WEB)").status, "모두 도착", folder);
  }
  assert.equal(fieldFolderMatches("SW(BA)", "BA"), true);
  assert.equal(fieldFolderMatches("SW(BA)", "PM"), false);
  assert.equal(fieldFolderMatches("PM", ""), false);
});

test("알 수 없는 분야 폴더 · 비어 있는 분야 폴더 · 분야 폴더에 둔 인사 Excel은 알림으로 나온다", () => {
  const pm = sitting("PM");
  const round = { key: "2026-1", fieldFolders: ["PM", "QA", "기타자료"], files: [...inField("PM", [...filesOf(pm), file(RAW.shared.hr)])] };
  const table = inboxRoundTable(round)!;
  assert.ok(table.notes.some(note => /분야를 알 수 없는 폴더: 기타자료/.test(note)));
  assert.ok(table.notes.some(note => /파일이 아직 없는 분야 폴더: QA/.test(note)));
  assert.ok(table.notes.some(note => note.includes(RAW.shared.hr) && /회차 폴더 바로 아래/.test(note)));
  assert.equal(table.common.hr.state, "도착", "자리가 틀려도 도착은 센다");
});

test("회차 폴더의 차수와 파일 이름의 차수가 다르면 그 줄에 알린다 (미도착 줄에는 알리지 않는다)", () => {
  const web2 = sitting("SW(WEB)", 2);
  const table = inboxRoundTable({ key: "2026-1", fieldFolders: ["SW(WEB)"], files: inField("SW(WEB)", filesOf(web2)) })!;
  assert.match(rowOf(table, "SW(WEB)", 2).notes.join(" "), /회차 폴더의 차수\(1\)와 파일 이름의 차수\(2\)가 다릅니다/);
  assert.deepEqual(rowOf(table, "SW(WEB)", 1).notes, []);
  const same = inboxRoundTable({ key: "2026-2", fieldFolders: ["SW(WEB)"], files: inField("SW(WEB)", filesOf(web2)) })!;
  assert.deepEqual(rowOf(same, "SW(WEB)", 2).notes, []);
});

test("연도는 회차 폴더에서 정하고, 확인표는 같은 연도일 때만 붙는다", () => {
  const pm = sitting("PM");
  const round = { key: "2026-1", fieldFolders: ["PM"], files: inField("PM", filesOf(pm)) };
  assert.ok(rowOf(inboxRoundTable(round, plan())!, "PM").plan, "확인표 연도(2026)와 같으면 붙는다");
  const other = { ...round, key: "2027-1" };
  const table = inboxRoundTable(other, plan())!;
  assert.equal(rowOf(table, "PM").plan, null);
  assert.equal(rowOf(table, "PM").status, "미도착", "2027 회차 폴더에서는 2026 파일 이름을 알아보지 못한다");
});

test("연결: 화면은 SharePoint를 직접 부르지 않고(입구로만 읽음), 원천 폴더 입구는 App이 붙이며 ?intake=1 문 안에 있다", () => {
  const panel = readFileSync(new URL("../src/components/IntakeInboxTable.tsx", import.meta.url), "utf8");
  assert.ok(!/data\/sharepoint/.test(panel));
  assert.ok(!/\b(fetch|POST|MERGE|DELETE|upload|create)\w*\(/i.test(panel), "읽기 화면이다");
  const confirm = readFileSync(new URL("../src/components/IntakeConfirmPanel.tsx", import.meta.url), "utf8");
  assert.match(confirm, /inbox && <IntakeInboxTable/);
  const app = appSource();
  assert.match(app, /read: loadInboxRounds/);
  assert.match(app, /\{INTAKE_ENABLED && <IntakeConfirmPanel[\s\S]{0,200}inbox=\{preview \? undefined : SHAREPOINT_INBOX\}/);
});

test("기본 화면: 현황 표는 ?intake=1 없이 보이고(읽기 전용), 수동 업로드는 「관리」 탭의 접힌 보조로 남으며(J57), 문 안의 확인 화면 줄은 그대로다", () => {
  const app = appSource();
  assert.match(app, /const processing: ProcessWiring \| undefined = catalogError \? undefined : \{/);
  assert.match(app, /\{!INTAKE_ENABLED && inboxPanelShown && <InboxStatusPanel source=\{SHAREPOINT_INBOX\} processing=\{processing\}/, "고급을 펼쳤거나 자동 처리가 켜졌을 때만 그린다(J99)");
  assert.match(app, /\{!INTAKE_ENABLED && <RoundCards source=\{SHAREPOINT_INBOX\} processing=\{processing\}/, "회차별 카드도 같은 시작 규칙을 쓴다");
  assert.match(app, /const manualUploadCard = <details className="panel-card manual-upload">/);
  assert.match(app, /handleUpload\(e\)/, "수동 업로드는 지우지 않고 남겨 둔다");
  const panel = readFileSync(new URL("../src/components/InboxStatusPanel.tsx", import.meta.url), "utf8");
  assert.match(panel, /plan=\{null\}/);
  assert.match(panel, /autoRefreshSeconds=\{INBOX_REFRESH_SECONDS\}/);
  assert.match(panel, /startProcessing/);
  assert.match(panel, /mode: "process"/);
  assert.doesNotMatch(panel, /from "\.\.\/data\/sharepoint"/, "화면 부품은 SharePoint를 직접 부르지 않는다(App이 넘겨 준다)");
});

test("자동 새로고침: 화면이 보일 때만(429 멈춤이 아닐 때만) 주기적으로 읽고, 겹쳐 읽지 않으며, 조용히 읽다 실패해도 이전 표를 지우지 않는다", () => {
  const panel = readFileSync(new URL("../src/components/IntakeInboxTable.tsx", import.meta.url), "utf8");
  assert.match(panel, /autoRefreshSeconds/);
  assert.match(panel, /gatedInterval\(\(\) => void read\(true\), autoRefreshSeconds \* 1000, screenGate\)/, "탭 숨김 · 429 멈춤 동안 건너뛰고 다시 열리면 1번 읽는다(J94)");
  assert.doesNotMatch(panel, /setInterval/);
  assert.match(panel, /inFlight/);
  const sp = readFileSync(new URL("../src/data/sharepoint.ts", import.meta.url), "utf8");
  assert.match(sp, /headerMemo/, "바뀌지 않은 Excel은 다시 내려받지 않는다");
});

test("합성 파일 인식: 올바른 이름은 모두 도착, 다른 분야 폴더 · 중복 · 빠짐은 이유와 함께 걸러진다", () => {
  const pm = sitting("PM");
  const ok = inboxRoundTable({ key: "2026-1", fieldFolders: ["PM"], files: inField("PM", filesOf(pm)) })!;
  assert.equal(rowOf(ok, "PM").status, "모두 도착");
  const missing = inboxRoundTable({ key: "2026-1", fieldFolders: ["PM"], files: inField("PM", filesOf(pm, ["quiz", "results", "links"])) })!;
  assert.equal(rowOf(missing, "PM").status, "일부 도착");
  const dup = inboxRoundTable({ key: "2026-1", fieldFolders: ["PM"], files: inField("PM", [...filesOf(pm), file(pm.files.quiz!, T2)]) })!;
  assert.equal(rowOf(dup, "PM").cells.quiz.state, "중복");
  const wrong = inboxRoundTable({ key: "2026-1", fieldFolders: ["PM"], files: inField("PM", filesOf(sitting("SW(WEB)"))) })!;
  assert.notEqual(rowOf(wrong, "PM").status, "모두 도착");
});

test("중복 안내: 겹치는 파일의 이름과 수정 시각(한국 시간)을 보여 주고 하나만 남기게 한다(쓰지 않기 버튼은 아직 없다)", () => {
  const pm = sitting("PM");
  const second = pm.files.results!.replace("(1)", "(2)");
  const dup = buildInboxTable([...filesOf(pm), file(second, T2)], 2026);
  const message = rowOf(dup, "PM").cells.results.problems.join(" ");
  assert.match(message, /같은 종류의 파일이 둘 이상 있습니다: /);
  assert.ok(message.includes(`${pm.files.results}(수정 11-02 10:00)`), message);
  assert.ok(message.includes(`${second}(수정 11-02 15:30)`), message);
  assert.match(message, /어느 파일을 쓸지 정해 하나만 남기세요\./);
  assert.ok(!rowOf(dup, "PM").cells.quiz.problems.length, "겹치지 않는 칸에는 안내가 붙지 않는다");
  assert.equal(duplicateMessage([{ name: "a.xlsx" }, { name: "b.xlsx", modified: "읽을 수 없음" }]), "같은 종류의 파일이 둘 이상 있습니다: a.xlsx(수정 -), b.xlsx(수정 -). 어느 파일을 쓸지 정해 하나만 남기세요.");
  const app = readFileSync(new URL("../src/components/IntakeInboxTable.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(app, /쓰지 않기|직전 회차에서 가져오기/);
});

test("J110: 같은 분야·차수에 invitation_links와 result_links가 함께 오면 중복이 아니고, invitation_links를 쓴다고 알린다", () => {
  const pm = sitting("PM");
  const invitation = pm.files.links!.replace("_result_links", "_invitation_links");
  assert.notEqual(invitation, pm.files.links);
  const row = rowOf(buildInboxTable([...filesOf(pm), file(invitation)], 2026), "PM");
  assert.equal(row.status, "모두 도착");
  assert.equal(row.cells.links.state, "도착");
  assert.ok(row.notes.some(note => note.includes(`「${invitation}」(invitation_links)을 씁니다`) && note.includes(`「${pm.files.links}」(result_links)은 쓰지 않습니다`)), row.notes.join(" / "));
  const onlyInvitation = rowOf(buildInboxTable([...filesOf(pm, ["quiz", "results", "word"]), file(invitation)], 2026), "PM");
  assert.equal(onlyInvitation.status, "모두 도착");
  assert.deepEqual(onlyInvitation.notes, []);
});
