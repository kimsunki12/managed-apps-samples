import { test } from "node:test";
import assert from "node:assert/strict";
import { STD_FIELD_ORDER } from "../src/domain/fields.ts";
import {
  REVIEW_BLOCK_MESSAGE, describeBatchKey, diagnosisOf, groupBatchesByRound, groupByOwner, isRoundPerson, lookupByRowKey, mergeRoundPeople,
  resolveOwnerBatch, reviewBlockOf, roundKeyOfBatch, roundOptionLabel, stripOwner, summarizeRoundStatus, viaOwner,
} from "../src/domain/roundGroups.ts";
import type { RoundSnapshotInput } from "../src/domain/roundGroups.ts";
import type { BatchRound, CandidateRecord } from "../src/data/store.ts";

const batch = (id: string, status = "Review", extra: Partial<BatchRound> = {}): BatchRound => {
  const [year, round] = id.split("-");
  return { id, year: Number(year), round: Number(round) as 1 | 2, examDate: "", status, totalCandidates: 0, ...extra };
};
const person = (email: string, track: string, extra: Record<string, unknown> = {}) => ({
  id: `P-${email}`, name: email.split("@")[0], email, track, dept: "Contoso", rank: "Specialist",
  aiSummaryComment: `요약 ${email}`, strengthBullets: ["강점"], weaknessBullets: ["보완"], skills: [{ title: "A", aiComment: `A 코멘트 ${email}` }], ...extra,
}) as unknown as CandidateRecord;
const people = (count: number, prefix: string, track: string) => Array.from({ length: count }, (_, i) => person(`${prefix}${i + 1}@contoso.net`, track));
const snap = (key: string, candidates: CandidateRecord[], status = "Review", runStatus = "AwaitingReview", extra: Partial<RoundSnapshotInput> = {}): RoundSnapshotInput => ({
  batch: batch(key, status, { activeRunId: `R-${key}` }), run: { runId: `R-${key}`, status: runStatus }, candidates, ...extra,
});
const keys = (g: { members: { key: string }[] }) => g.members.map(m => m.key);

test("회차 키 해석: 분야 조각 → 표준 분야명 · 온라인 · 분야 없음 · 형식 아님", () => {
  assert.deepEqual(describeBatchKey("2220-1-PM"), { key: "2220-1-PM", roundKey: "2220-1", slug: "PM", online: false, field: "PM", label: "PM" });
  assert.deepEqual(describeBatchKey("2220-1-SW_BA"), { key: "2220-1-SW_BA", roundKey: "2220-1", slug: "SW_BA", online: false, field: "SW(BA)", label: "SW(BA)" });
  assert.deepEqual(describeBatchKey("2220-1-PM_ON"), { key: "2220-1-PM_ON", roundKey: "2220-1", slug: "PM_ON", online: true, field: "PM", label: "PM 온라인" });
  assert.deepEqual(describeBatchKey("2220-1"), { key: "2220-1", roundKey: "2220-1", slug: null, online: false, field: null, label: "분야 구분 없음" });
  assert.deepEqual(describeBatchKey("2220-1-NEWFIELD"), { key: "2220-1-NEWFIELD", roundKey: "2220-1", slug: "NEWFIELD", online: false, field: null, label: "NEWFIELD" });
  assert.deepEqual(describeBatchKey("2220-1-NEWFIELD_ON"), { key: "2220-1-NEWFIELD_ON", roundKey: "2220-1", slug: "NEWFIELD_ON", online: true, field: null, label: "NEWFIELD 온라인" });
  assert.deepEqual(describeBatchKey("legacy"), { key: "legacy", roundKey: null, slug: null, online: false, field: null, label: "legacy" });
});

test("2220-1-PM 31명 + 2220-1-SW_BA 11명은 「2220년 1차」 한 묶음이 된다 (다른 회차는 그대로 따로)", () => {
  const input = [batch("2219-2-PM"), batch("2220-1-PM"), batch("2220-2-QA"), batch("2220-1-SW_BA")];
  const groups = groupBatchesByRound(input);
  assert.deepEqual(groups.map(g => g.roundKey), ["2219-2", "2220-1", "2220-2"], "처음 나온 순서");
  const g = groups[1];
  assert.equal(g.label, "2220년 1차");
  assert.equal(g.year, 2220);
  assert.equal(g.round, 1);
  assert.deepEqual(keys(g).sort(), ["2220-1-PM", "2220-1-SW_BA"]);
  assert.deepEqual(keys(groups[0]), ["2219-2-PM"]);
  assert.deepEqual(keys(groups[2]), ["2220-2-QA"]);
  assert.equal(groups.reduce((sum, x) => sum + x.members.length, 0), input.length, "batch를 잃거나 늘리지 않는다");
});

test("묶음 안 순서: 표준 기술분야 순서 → 오프라인 먼저 → 표에 없는 분야 → 키. 분야 없는 batch가 맨 앞", () => {
  const [g] = groupBatchesByRound(["2220-1-PM_ON", "2220-1-ZZZ", "2220-1-PM", "2220-1-SW_BA", "2220-1-AAA", "2220-1-SW_WEB"].map(k => batch(k)));
  const rank = (field: string) => STD_FIELD_ORDER.indexOf(field);
  assert.ok(rank("SW(WEB)") < rank("SW(BA)") && rank("SW(BA)") < rank("PM"), "시험의 전제: 표준 순서");
  assert.deepEqual(keys(g), ["2220-1-SW_WEB", "2220-1-SW_BA", "2220-1-PM", "2220-1-PM_ON", "2220-1-AAA", "2220-1-ZZZ"]);
  const mixed = groupBatchesByRound([batch("2220-1-PM"), batch("2220-1")])[0];
  assert.deepEqual(keys(mixed), ["2220-1", "2220-1-PM"]);
});

test("묶음 순서는 입력(지금 드롭다운) 순서를 바꾸지 않는다: 같은 묶음의 늦은 member도 첫 member 자리에 들어간다", () => {
  const groups = groupBatchesByRound([batch("2220-2-QA"), batch("2220-1-PM"), batch("2220-2-TA"), batch("2220-1-SW_BA")]);
  assert.deepEqual(groups.map(g => g.roundKey), ["2220-2", "2220-1"]);
});

test("member마다 상태 · 공개 실행 · 대기 실행을 그대로 꺼낼 수 있다 (batch 원본도 같이)", () => {
  const pm = batch("2220-1-PM", "Review", { activeRunId: "R-a" });
  const ba = batch("2220-1-SW_BA", "Processing", { activeRunId: "R-b", pendingRunId: "R-c" });
  const none = batch("2220-1-QA", "Empty");
  const [g] = groupBatchesByRound([pm, ba, none]);
  const by = Object.fromEntries(g.members.map(m => [m.key, m]));
  assert.deepEqual([by["2220-1-PM"].status, by["2220-1-PM"].activeRunId, by["2220-1-PM"].pendingRunId], ["Review", "R-a", null]);
  assert.deepEqual([by["2220-1-SW_BA"].status, by["2220-1-SW_BA"].activeRunId, by["2220-1-SW_BA"].pendingRunId], ["Processing", "R-b", "R-c"]);
  assert.deepEqual([by["2220-1-QA"].status, by["2220-1-QA"].activeRunId, by["2220-1-QA"].pendingRunId], ["Empty", null, null]);
  assert.equal(by["2220-1-PM"].batch, pm);
});

test("분야 없는 batch는 혼자 한 묶음. 같은 연·차수에 섞여 있으면 한 묶음으로 두고 경고한다 (옛 데이터)", () => {
  const [alone] = groupBatchesByRound([batch("2220-1")]);
  assert.equal(alone.label, "2220년 1차");
  assert.deepEqual(alone.warnings, []);
  const [mixed] = groupBatchesByRound([batch("2220-1"), batch("2220-1-PM")]);
  assert.deepEqual(mixed.warnings.map(w => w.code), ["MIXED_KINDS"]);
  assert.equal(mixed.members.length, 2);
});

test("키와 Year·Round 열이 다르면 키가 이기고 경고한다. 형식이 아닌 키는 그 batch만 따로 둔다. 같은 키가 두 번이면 처음 것만", () => {
  const wrong = batch("2220-1-PM", "Review", { year: 2221, round: 2 });
  assert.deepEqual(roundKeyOfBatch(wrong), { roundKey: "2220-1", year: 2220, round: 1, mismatch: true, standalone: false });
  const [g] = groupBatchesByRound([wrong]);
  assert.equal(g.roundKey, "2220-1");
  assert.equal(g.label, "2220년 1차");
  assert.deepEqual(g.warnings.map(w => [w.code, w.batchKey]), [["KEY_COLUMN_MISMATCH", "2220-1-PM"]]);

  const groups = groupBatchesByRound([batch("2220-1-PM"), { ...batch("legacy"), year: 2220, round: 1 }, batch("2220-1-PM", "Failed")]);
  assert.deepEqual(groups.map(x => x.roundKey), ["2220-1", "legacy"]);
  assert.deepEqual(groups[1].warnings.map(w => w.code), ["UNPARSEABLE_KEY"]);
  assert.deepEqual(groups[0].warnings.map(w => w.code), ["DUPLICATE_KEY"]);
  assert.equal(groups[0].members.length, 1);
  assert.equal(groups[0].members[0].status, "Review", "처음 것을 남긴다");
});

test("묶음 상태: 우선순위 처리 중 > 실패 > 모르는 상태 > 검수 대기 > 업로드 전/요청 취소 > 검수 완료 (전부 Confirmed일 때만 「검수 완료」)", () => {
  const table: [string[], string, string][] = [
    [["Review"], "review", "검수 대기"],
    [["Confirmed"], "confirmed", "검수 완료"],
    [["Empty"], "waiting", "업로드 전"],
    [["Cancelled"], "waiting", "요청 취소"],
    [["Failed"], "failed", "처리 실패"],
    [["Processing"], "processing", "처리 중"],
    [["Review", "Review"], "review", "검수 대기 2/2"],
    [["Confirmed", "Confirmed"], "confirmed", "검수 완료 2/2"],
    [["Review", "Confirmed"], "review", "일부 검수 완료 (검수 대기 1 · 검수 완료 1)"],
    [["Confirmed", "Review"], "review", "일부 검수 완료 (검수 대기 1 · 검수 완료 1)"],
    [["Review", "Empty"], "review", "일부 검수 대기 (검수 대기 1 · 업로드 전 1)"],
    [["Confirmed", "Empty"], "waiting", "일부 검수 완료 (검수 완료 1 · 업로드 전 1)"],
    [["Confirmed", "Cancelled"], "waiting", "일부 검수 완료 (검수 완료 1 · 요청 취소 1)"],
    [["Empty", "Cancelled"], "waiting", "일부 업로드 전 (업로드 전 1 · 요청 취소 1)"],
    [["Processing", "Review"], "processing", "일부 처리 중 (처리 중 1 · 검수 대기 1)"],
    [["Review", "Processing", "Confirmed"], "processing", "일부 처리 중 (처리 중 1 · 검수 대기 1 · 검수 완료 1)"],
    [["Failed", "Review"], "failed", "실패 포함 (처리 실패 1 · 검수 대기 1)"],
    [["Processing", "Failed"], "processing", "일부 처리 중 (처리 중 1 · 처리 실패 1)"],
    [["Mystery"], "unknown", "Mystery"],
    [["Mystery", "Review"], "unknown", "상태 확인 필요 (검수 대기 1 · Mystery 1)"],
    [["Review", "Review", "Confirmed"], "review", "일부 검수 완료 (검수 대기 2 · 검수 완료 1)"],
  ];
  for (const [statuses, kind, label] of table) {
    const s = summarizeRoundStatus(statuses);
    assert.equal(s.kind, kind, statuses.join(","));
    assert.equal(s.label, label, statuses.join(","));
    assert.equal(s.total, statuses.length);
  }
});

test("묶음 상태 플래그: 검수 완료는 전부 Confirmed일 때만, 처리 중이면 busy", () => {
  assert.equal(summarizeRoundStatus(["Confirmed", "Confirmed"]).allConfirmed, true);
  assert.equal(summarizeRoundStatus(["Confirmed", "Review"]).allConfirmed, false);
  assert.equal(summarizeRoundStatus(["Confirmed", "Empty"]).allConfirmed, false);
  assert.equal(summarizeRoundStatus([]).allConfirmed, false);
  assert.equal(summarizeRoundStatus(["Review", "Processing"]).busy, true);
  assert.equal(summarizeRoundStatus(["Review", "Confirmed"]).busy, false);
  assert.equal(summarizeRoundStatus(["Review", "Failed"]).hasFailure, true);
  assert.equal(summarizeRoundStatus(["Review", "Mystery"]).hasUnknown, true);
  assert.deepEqual(summarizeRoundStatus(["Confirmed", "Review", "Review"]).counts, { Review: 2, Confirmed: 1 });
  assert.equal(summarizeRoundStatus([]).label, "업로드 전");
});

test("묶음의 상태는 member 상태에서 나오고, 드롭다운 문구는 「{연}년 {차}차 · {상태}」", () => {
  const [g] = groupBatchesByRound([batch("2220-1-PM", "Confirmed"), batch("2220-1-SW_BA", "Review")]);
  assert.equal(g.status.allConfirmed, false);
  assert.equal(roundOptionLabel(g), "2220년 1차 · 일부 검수 완료 (검수 대기 1 · 검수 완료 1)");
  const [single] = groupBatchesByRound([batch("2219-2", "Confirmed")]);
  assert.equal(roundOptionLabel(single), "2219년 2차 · 검수 완료", "하나뿐이면 지금 문구와 같다");
});

test("검수 막힘 이유: 공개 실행 없음 · 처리 진행 중 · 검수 가능한 상태 아님 (App의 canReview와 같은 규칙)", () => {
  const b = (activeRunId?: string) => batch("2220-1-PM", "Review", activeRunId ? { activeRunId } : {});
  assert.equal(reviewBlockOf({ batch: b(), run: null }), "NO_ACTIVE_RUN");
  assert.equal(reviewBlockOf({ batch: b("R1"), run: { runId: "R1", status: "AwaitingReview" } }), null);
  assert.equal(reviewBlockOf({ batch: b("R1"), run: { runId: "R1", status: "Completed" } }), null);
  assert.equal(reviewBlockOf({ batch: b("R1"), run: { runId: "R2", status: "Failed" } }), null, "새 실행이 실패해도 공개 결과는 검수할 수 있다");
  assert.equal(reviewBlockOf({ batch: b("R1"), run: { runId: "R2", status: "Cancelled" } }), null);
  for (const status of ["Uploaded", "Queued", "Running", "CancelRequested"]) {
    assert.equal(reviewBlockOf({ batch: b("R1"), run: { runId: "R2", status } }), "RUN_PENDING", status);
    assert.equal(reviewBlockOf({ batch: b("R1"), run: { runId: "R1", status } }), "RUN_PENDING", status);
  }
  assert.equal(reviewBlockOf({ batch: b("R1"), run: { runId: "R2", status: "Completed" } }), "RUN_NOT_READY");
  assert.equal(reviewBlockOf({ batch: b("R1"), run: { runId: "R1", status: "Failed" } }), "RUN_NOT_READY");
  assert.equal(reviewBlockOf({ batch: b("R1"), run: null }), "RUN_NOT_READY");
  for (const message of Object.values(REVIEW_BLOCK_MESSAGE)) assert.ok(message.endsWith("."), message);
});

const PM = "PM (프로젝트 매니저)";
const BA = "SW (비즈니스 분석)";
const merged = () => mergeRoundPeople([
  snap("2220-1-PM", people(31, "pm", PM), "Review", "AwaitingReview", { diagnosticVersions: { "P-pm1@contoso.net": "v-pm1" }, reviewReasons: { "P-pm2@contoso.net": [{ kind: "데이터 이상", detail: "점수 범위" }] } }),
  snap("2220-1-SW_BA", people(11, "ba", BA), "Confirmed", "Completed", { diagnosticVersions: { "P-ba1@contoso.net": "v-ba1" } }),
]);

test("분야 batch 31명 + 11명을 42명 한 목록으로 합치고, 모든 행이 자기 분야 batch를 들고 있다", () => {
  const { people: rows } = merged();
  assert.equal(rows.length, 42);
  assert.equal(rows.filter(r => r.ownerBatchKey === "2220-1-PM").length, 31);
  assert.equal(rows.filter(r => r.ownerBatchKey === "2220-1-SW_BA").length, 11);
  assert.deepEqual(rows.slice(0, 2).map(r => r.id), ["P-pm1@contoso.net", "P-pm2@contoso.net"], "batch 순서 → batch 안 원래 순서");
  assert.equal(new Set(rows.map(r => r.rowKey)).size, 42, "rowKey는 유일하다");
  const first = rows[0], last = rows[41];
  assert.deepEqual([first.rowKey, first.ownerBatchKey, first.ownerField, first.ownerLabel, first.ownerRunId, first.ownerBatchStatus, first.ownerWritable, first.ownerBlockReason],
    ["2220-1-PM:P-pm1@contoso.net", "2220-1-PM", "PM", "PM", "R-2220-1-PM", "Review", true, null]);
  assert.deepEqual([last.rowKey, last.ownerBatchKey, last.ownerField, last.ownerRunId, last.ownerBatchStatus],
    ["2220-1-SW_BA:P-ba11@contoso.net", "2220-1-SW_BA", "SW(BA)", "R-2220-1-SW_BA", "Confirmed"]);
  assert.equal(first.id, "P-pm1@contoso.net", "id는 그대로");
  assert.equal(first.track, PM, "기존 필드(track · dept …)는 그대로라 기존 필터가 그대로 돈다");
});

test("합친 목록에 직무(track) 필터를 걸면 분야별 31명 / 11명이 나온다", () => {
  const { people: rows } = merged();
  assert.equal(rows.filter(r => r.track === PM).length, 31);
  assert.equal(rows.filter(r => r.track === BA).length, 11);
  assert.deepEqual(Array.from(new Set(rows.map(r => r.track))), [PM, BA]);
});

test("진단 버전 · 검수 사유 · 진단 문구를 rowKey로 찾는다 (사람 id가 아니라)", () => {
  const m = merged();
  assert.deepEqual(m.diagnosticVersions, { "2220-1-PM:P-pm1@contoso.net": "v-pm1", "2220-1-SW_BA:P-ba1@contoso.net": "v-ba1" });
  assert.deepEqual(m.reviewReasons, { "2220-1-PM:P-pm2@contoso.net": [{ kind: "데이터 이상", detail: "점수 범위" }] });
  assert.equal(m.people[0].diagnosticVersion, "v-pm1");
  assert.equal(m.people[1].diagnosticVersion, undefined);
  assert.deepEqual(m.people[1].reviewReasons, [{ kind: "데이터 이상", detail: "점수 범위" }]);
  const found = lookupByRowKey(m, "2220-1-SW_BA:P-ba1@contoso.net");
  assert.ok(found);
  assert.equal(found.person.ownerBatchKey, "2220-1-SW_BA");
  assert.equal(found.diagnosticVersion, "v-ba1");
  assert.deepEqual(found.reviewReasons, []);
  assert.deepEqual(found.diagnosis, { summary: "요약 ba1@contoso.net", strengths: ["강점"], weaknesses: ["보완"], skills: [{ title: "A", comment: "A 코멘트 ba1@contoso.net" }] });
  assert.deepEqual(diagnosisOf(found.person), found.diagnosis);
  assert.equal(lookupByRowKey(m, "P-pm1@contoso.net"), null, "사람 id만으로는 찾지 않는다");
  assert.equal(m.byRowKey.get("2220-1-PM:P-pm2@contoso.net"), m.people[1]);
});

test("같은 사람이 두 분야에 있으면 행은 합치지 않고(2행, 각자 자기 분야 · 진단) duplicates로 알린다", () => {
  const both = person("kim@contoso.net", PM, { aiSummaryComment: "PM 쪽 진단" });
  const both2 = person("Kim@Contoso.net ", BA, { aiSummaryComment: "BA 쪽 진단", id: both.id });
  const m = mergeRoundPeople([snap("2220-1-PM", [both, person("a@contoso.net", PM)]), snap("2220-1-SW_BA", [both2])]);
  assert.equal(m.people.length, 3);
  const kims = m.people.filter(r => r.id === both.id);
  assert.deepEqual(kims.map(r => [r.ownerBatchKey, r.aiSummaryComment]), [["2220-1-PM", "PM 쪽 진단"], ["2220-1-SW_BA", "BA 쪽 진단"]]);
  assert.notEqual(kims[0].rowKey, kims[1].rowKey, "id는 같아도 rowKey는 다르다");
  assert.equal(m.duplicates.length, 1);
  assert.deepEqual(m.duplicates[0].entries, [
    { batchKey: "2220-1-PM", field: "PM", rowKey: "2220-1-PM:" + both.id },
    { batchKey: "2220-1-SW_BA", field: "SW(BA)", rowKey: "2220-1-SW_BA:" + both.id },
  ]);
  assert.equal(m.duplicates[0].email, "kim@contoso.net");
  assert.deepEqual(merged().duplicates, []);
});

test("분야 batch마다 검수 가능 여부가 행에 붙는다: 처리 중인 분야 · 공개 실행 없는 분야는 막힘", () => {
  const m = mergeRoundPeople([
    snap("2220-1-PM", [person("a@contoso.net", PM)], "Review", "AwaitingReview"),
    snap("2220-1-SW_BA", [person("b@contoso.net", BA)], "Processing", "Running"),
    { batch: batch("2220-1-QA", "Empty"), run: null, candidates: [person("c@contoso.net", "QA")] },
  ]);
  assert.deepEqual(m.people.map(r => [r.ownerBatchKey, r.ownerWritable, r.ownerBlockReason, r.ownerRunId]), [
    ["2220-1-PM", true, null, "R-2220-1-PM"],
    ["2220-1-SW_BA", false, "RUN_PENDING", "R-2220-1-SW_BA"],
    ["2220-1-QA", false, "NO_ACTIVE_RUN", null],
  ]);
});

test("합치기는 입력을 바꾸지 않는다 (candidate 객체 · snapshot 그대로)", () => {
  const original = person("a@contoso.net", PM);
  const before = JSON.stringify(original);
  const input = [snap("2220-1-PM", [original])];
  const m = mergeRoundPeople(input);
  assert.equal(JSON.stringify(original), before);
  assert.notEqual(m.people[0], original);
  assert.equal(isRoundPerson(original), false);
  assert.equal(isRoundPerson(m.people[0]), true);
  assert.equal(input[0].candidates[0], original);
});

test("엉뚱한 입력은 조용히 합치지 않고 던진다: 다른 묶음 · 같은 batch 두 번 · batch 안 같은 사람 두 번", () => {
  assert.throws(() => mergeRoundPeople([snap("2220-1-PM", []), snap("2220-2-PM", [])]), /다른 시행 회차/);
  assert.throws(() => mergeRoundPeople([snap("2220-1-PM", []), snap("2220-1-PM", [])]), /두 번 들어와/);
  assert.throws(() => mergeRoundPeople([snap("2220-1-PM", [person("a@contoso.net", PM), person("a@contoso.net", PM)])]), /같은 사람/);
  assert.deepEqual(mergeRoundPeople([]).people, []);
});

test("자기 분야 batch로 돌아가기: resolveOwnerBatch · stripOwner · viaOwner (가짜 saveReview로 분야별 호출 확인)", () => {
  const { people: rows } = merged();
  const pm = rows[0], ba = rows[41];
  assert.deepEqual(resolveOwnerBatch(pm), { batchKey: "2220-1-PM", runId: "R-2220-1-PM", field: "PM", label: "PM" });
  assert.deepEqual(resolveOwnerBatch(ba), { batchKey: "2220-1-SW_BA", runId: "R-2220-1-SW_BA", field: "SW(BA)", label: "SW(BA)" });

  const stripped = stripOwner(pm);
  assert.deepEqual(Object.keys(stripped).sort(), Object.keys(person("pm1@contoso.net", PM)).sort(), "owner · 진단 버전 · 검수 사유가 모두 떨어진다");
  assert.deepEqual(stripped, person("pm1@contoso.net", PM));

  const calls: unknown[][] = [];
  const saveReview = (key: string, runId: string, candidate: CandidateRecord, confirmed: boolean) => { calls.push([key, runId, candidate.id, confirmed]); return "saved"; };
  assert.equal(viaOwner(pm, (o, c) => saveReview(o.batchKey, o.runId, c, true)), "saved");
  viaOwner(ba, (o, c) => saveReview(o.batchKey, o.runId, c, false));
  assert.deepEqual(calls, [["2220-1-PM", "R-2220-1-PM", "P-pm1@contoso.net", true], ["2220-1-SW_BA", "R-2220-1-SW_BA", "P-ba11@contoso.net", false]]);
});

test("owner를 모르는 행 · 공개 실행이 없는 분야는 저장하지 않는다 (어느 batch에 쓸지 모르는 채로 쓰지 않는다)", () => {
  assert.throws(() => resolveOwnerBatch(person("a@contoso.net", PM)), /어느 분야 회차/);
  assert.throws(() => groupByOwner([person("a@contoso.net", PM)]), /어느 분야 회차/);
  const [noRun] = mergeRoundPeople([{ batch: batch("2220-1-QA", "Empty"), run: null, candidates: [person("c@contoso.net", "QA")] }]).people;
  assert.deepEqual(resolveOwnerBatch(noRun), { batchKey: "2220-1-QA", runId: null, field: "QA", label: "QA" });
  assert.throws(() => viaOwner(noRun, () => "x"), /공개된 실행이 없어/);
});

test("groupByOwner: 합친 행을 분야 batch별로 나눈다 (확정 · 일괄 PDF · 메일을 batch당 한 번씩 부르는 곳)", () => {
  const { people: rows } = merged();
  const groups = groupByOwner(rows);
  assert.deepEqual(groups.map(g => [g.batchKey, g.runId, g.rows.length]), [["2220-1-PM", "R-2220-1-PM", 31], ["2220-1-SW_BA", "R-2220-1-SW_BA", 11]]);
  const interleaved = groupByOwner([rows[41], rows[0], rows[40], rows[1]]);
  assert.deepEqual(interleaved.map(g => [g.batchKey, g.rows.map(r => r.id)]), [
    ["2220-1-SW_BA", ["P-ba11@contoso.net", "P-ba10@contoso.net"]], ["2220-1-PM", ["P-pm1@contoso.net", "P-pm2@contoso.net"]],
  ]);
});

test("사람 id를 키로 쓰면 두 분야의 같은 사람이 충돌하지만 rowKey는 충돌하지 않는다 (App의 drafts · selectedId가 rowKey를 써야 하는 이유)", () => {
  const shared = person("kim@contoso.net", PM);
  const m = mergeRoundPeople([snap("2220-1-PM", [shared]), snap("2220-1-SW_BA", [{ ...shared, track: BA }])]);
  const byId = new Map(m.people.map(r => [r.id, r]));
  const byRow = new Map(m.people.map(r => [r.rowKey, r]));
  assert.equal(byId.size, 1);
  assert.equal(byRow.size, 2);
});
