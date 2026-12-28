import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assertOwnedBy, defaultMemberKey, diagnosticVersionOf, duplicateNotice, fieldPrefix, inField, ownerKeyOf, pickSelected, planBatchSwitch, planFocusSwitch, plainOf, reviewBlockReason, reviewReasonsOf, roundKeyOfId, rowKeyOf, safeMergeRound, shouldWarnOnLeave, summaryLines,
} from "../src/domain/roundView.ts";
import { groupBatchesByRound, mergeRoundPeople } from "../src/domain/roundGroups.ts";
import type { RoundSnapshotInput } from "../src/domain/roundGroups.ts";
import type { BatchRound, CandidateRecord } from "../src/data/store.ts";

const batch = (id: string, status = "Review", extra: Partial<BatchRound> = {}): BatchRound => {
  const [year, round] = id.split("-");
  return { id, year: Number(year), round: Number(round) as 1 | 2, examDate: "", status, totalCandidates: 0, ...extra };
};
const person = (email: string, track: string) => ({
  id: `P-${email}`, name: email.split("@")[0], email, track, dept: "Contoso", rank: "Specialist",
  aiSummaryComment: "요약", strengthBullets: ["강점"], weaknessBullets: ["보완"], skills: [{ title: "A", aiComment: "A 코멘트" }],
}) as unknown as CandidateRecord;
const snap = (key: string, candidates: CandidateRecord[], status = "Review", runStatus = "AwaitingReview", activeRunId: string | undefined = `R-${key}`): RoundSnapshotInput & { batch: BatchRound } => ({
  batch: batch(key, status, { activeRunId }), run: activeRunId ? { runId: activeRunId, status: runStatus } : null, candidates,
});
const pm = [person("a1@contoso.net", "PM"), person("a2@contoso.net", "PM")];
const ba = [person("b1@contoso.net", "SW(BA)")];
const merged = () => mergeRoundPeople([snap("2220-1-PM", pm), snap("2220-1-SW_BA", ba)]);

test("rowKey · owner · plain: 합친 행은 분야 키가 붙고, 미리보기 행은 id 그대로", () => {
  const { people } = merged();
  assert.equal(rowKeyOf(people[0]), `2220-1-PM:${pm[0].id}`);
  assert.equal(ownerKeyOf(people[0]), "2220-1-PM");
  assert.equal(ownerKeyOf(people[2]), "2220-1-SW_BA");
  assert.deepEqual(plainOf(people[0]), pm[0]);
  assert.equal(rowKeyOf(pm[0]), pm[0].id);
  assert.equal(ownerKeyOf(pm[0]), null);
  assert.equal(plainOf(pm[0]), pm[0]);
});

test("roundKeyOfId: 분야 회차 키는 묶음 키로, 옛 회차는 그대로", () => {
  assert.equal(roundKeyOfId("2220-1-PM"), "2220-1");
  assert.equal(roundKeyOfId("2220-1-PM_ON"), "2220-1");
  assert.equal(roundKeyOfId("2220-1"), "2220-1");
  assert.equal(roundKeyOfId("preview-2026-1"), roundKeyOfId("preview-2026-1"));
});

test("defaultMemberKey: 공개 결과가 있는 첫 분야, 없으면 첫 분야", () => {
  const groups = groupBatchesByRound([batch("2220-1-PM", "Processing"), batch("2220-1-SW_BA", "Review", { activeRunId: "R1" })]);
  assert.equal(defaultMemberKey(groups[0]), "2220-1-SW_BA");
  const none = groupBatchesByRound([batch("2220-1-PM", "Processing"), batch("2220-1-SW_BA", "Processing")]);
  assert.equal(defaultMemberKey(none[0]), none[0].members[0].key);
});

test("planFocusSwitch: 같은 분야 · owner 없음은 stay, 작업 중은 busy, 편집이 있으면 confirm", () => {
  const base = { activeKey: "A", draftCount: 0, busy: false };
  assert.equal(planFocusSwitch({ ...base, targetKey: null }), "stay");
  assert.equal(planFocusSwitch({ ...base, targetKey: "A" }), "stay");
  assert.equal(planFocusSwitch({ ...base, targetKey: "B" }), "switch");
  assert.equal(planFocusSwitch({ ...base, targetKey: "B", draftCount: 2 }), "confirm");
  assert.equal(planFocusSwitch({ ...base, targetKey: "B", busy: true }), "busy");
  assert.equal(planFocusSwitch({ ...base, targetKey: "B", busy: true, draftCount: 2 }), "busy");
  assert.equal(planFocusSwitch({ ...base, targetKey: "A", busy: true, draftCount: 2 }), "stay");
});

test("safeMergeRound: 정상은 합치고, 같은 회차를 두 번 주면 던지지 않고 오류 문구를 돌려준다", () => {
  const ok = safeMergeRound([snap("2220-1-PM", pm), snap("2220-1-SW_BA", ba)]);
  assert.equal(ok.error, null);
  assert.equal(ok.merged?.people.length, 3);
  const dup = safeMergeRound([snap("2220-1-PM", pm), snap("2220-1-PM", pm)]);
  assert.equal(dup.merged, null);
  assert.ok(dup.error && dup.error.length > 0);
  const mixed = safeMergeRound([snap("2220-1-PM", pm), snap("2221-1-SW_BA", ba)]);
  assert.equal(mixed.merged, null);
  assert.ok(mixed.error);
});

test("assertOwnedBy · inField: 다른 분야의 행이 끼면 던지고, 자기 분야만 거른다", () => {
  const { people } = merged();
  assert.doesNotThrow(() => assertOwnedBy(people.slice(0, 2), "2220-1-PM"));
  assert.throws(() => assertOwnedBy(people, "2220-1-PM"), /2220-1-SW_BA/);
  assert.doesNotThrow(() => assertOwnedBy(pm, "2220-1-PM"));
  assert.deepEqual(inField(people, "2220-1-PM").map(rowKeyOf), people.slice(0, 2).map(rowKeyOf));
  assert.equal(inField(people, "2220-1-SW_BA").length, 1);
  assert.equal(inField(pm, "anything").length, 2);
});

test("fieldPrefix: 분야가 둘 이상일 때만 단추 문구에 분야 이름을 붙인다", () => {
  assert.equal(fieldPrefix("PM", 2), "PM 분야 · ");
  assert.equal(fieldPrefix("PM", 1), "");
  assert.equal(fieldPrefix(null, 2), "");
  assert.equal(fieldPrefix("SW(BA)", 3), "SW(BA) 분야 · ");
});

test("summaryLines: 처리 중 · 못 읽은 · 읽는 중 · 이전 값 분야도 한 줄씩 나온다", () => {
  const group = groupBatchesByRound([batch("2220-1-PM", "Review", { activeRunId: "R1" }), batch("2220-1-SW_BA", "Processing", { activeRunId: "R2", pendingRunId: "R3" })])[0];
  const pmSnap = snap("2220-1-PM", pm);
  const baSnap = { batch: batch("2220-1-SW_BA", "Processing", { activeRunId: "R2", pendingRunId: "R3" }), run: { runId: "R2", status: "Succeeded" }, candidates: ba };
  const byKey = (list: ReturnType<typeof summaryLines>, key: string) => list.find(line => line.key === key)!;
  const lines = summaryLines({ group, snaps: { "2220-1-PM": pmSnap, "2220-1-SW_BA": baSnap }, failures: {}, activeKey: "2220-1-PM" });
  assert.equal(lines.length, 2);
  assert.equal(byKey(lines, "2220-1-PM").active, true);
  assert.match(byKey(lines, "2220-1-PM").text, /PM · 2명/);
  assert.equal(byKey(lines, "2220-1-SW_BA").tone, "busy");
  assert.match(byKey(lines, "2220-1-SW_BA").text, /SW\(BA\) · 처리 중 · 이전 결과 1명/);

  const unread = summaryLines({ group, snaps: { "2220-1-PM": pmSnap }, failures: {}, activeKey: "2220-1-PM" });
  assert.match(byKey(unread, "2220-1-SW_BA").text, /읽는 중/);
  assert.equal(byKey(unread, "2220-1-SW_BA").loaded, false);
  assert.equal(byKey(unread, "2220-1-SW_BA").people, null);
  const failed = summaryLines({ group, snaps: { "2220-1-PM": pmSnap }, failures: { "2220-1-SW_BA": "x" }, activeKey: "2220-1-PM" });
  assert.match(byKey(failed, "2220-1-SW_BA").text, /읽지 못함/);
  assert.equal(byKey(failed, "2220-1-SW_BA").tone, "error");
  const stale = summaryLines({ group, snaps: { "2220-1-PM": pmSnap, "2220-1-SW_BA": baSnap }, failures: { "2220-1-PM": "x" }, activeKey: "2220-1-SW_BA" });
  assert.match(byKey(stale, "2220-1-PM").text, /이전 값/);
  assert.equal(byKey(stale, "2220-1-PM").tone, "error");
  assert.equal(byKey(stale, "2220-1-SW_BA").active, true);
});

test("duplicateNotice: 없으면 null, 있으면 이름과 분야를 보여 준다", () => {
  assert.equal(duplicateNotice([]), null);
  const both = mergeRoundPeople([snap("2220-1-PM", [person("same@contoso.net", "PM")]), snap("2220-1-SW_BA", [person("same@contoso.net", "SW(BA)")])]);
  const text = duplicateNotice(both.duplicates);
  assert.ok(text);
  assert.match(text!, /same/);
  assert.match(text!, /PM/);
  assert.match(text!, /SW\(BA\)/);
  assert.match(text!, /분야별 안내 건으로 따로 보내세요/, "J117: 두 분야 응시자는 분야마다 메일을 받는다");
});

test("diagnosticVersionOf · reviewReasonsOf: 합친 행은 자기 분야 값, 합치지 않은 행은 지금 회차의 값에서 id로 찾는다", () => {
  const reason = [{ code: "SCORE_LOW" }] as unknown as NonNullable<Parameters<typeof reviewReasonsOf>[1]>[string];
  const withExtras = { ...snap("2220-1-PM", pm), diagnosticVersions: { [pm[0].id]: "v-pm" }, reviewReasons: { [pm[0].id]: reason } };
  const { people } = mergeRoundPeople([withExtras, snap("2220-1-SW_BA", ba)]);
  assert.equal(diagnosticVersionOf(people[0]), "v-pm");
  assert.deepEqual(reviewReasonsOf(people[0]), reason);
  assert.equal(diagnosticVersionOf(people[1]), undefined, "값이 없는 행은 없음");
  assert.equal(diagnosticVersionOf(people[0], { [pm[0].id]: "다른 값" }), "v-pm", "합친 행은 fallback보다 자기 값이 먼저다");
  assert.equal(diagnosticVersionOf(pm[1], { [pm[1].id]: "v-plain" }), "v-plain");
  assert.equal(diagnosticVersionOf(pm[1]), undefined);
  assert.deepEqual(reviewReasonsOf(pm[1], { [pm[1].id]: reason }), reason);
  assert.equal(reviewReasonsOf(pm[1]), undefined);
});

test("pickSelected: 고른 사람이 목록에서 빠지면 같은 분야 다음 사람, 다른 분야로는 넘어가지 않는다 (검토 C#1·#15)", () => {
  const { people } = merged();
  const [a1, a2, b1] = people;
  // 이름순 목록에서 BA 사람이 맨 앞인 경우: 고른 사람이 없으면 첫 줄(BA)이 아니라 지금 분야(PM) 첫 사람
  assert.equal(pickSelected([b1, a1, a2], "", "2220-1-PM").row, a1);
  // a1을 확정해 목록에서 빠짐 → 같은 자리(1)부터 PM 사람 a2
  assert.deepEqual(pickSelected([b1, a2], rowKeyOf(a1), "2220-1-PM", 1), { row: a2, at: 1 });
  // 마지막 PM 사람이 빠짐 → 앞쪽 PM 사람
  assert.deepEqual(pickSelected([a1, b1], rowKeyOf(a2), "2220-1-PM", 2), { row: a1, at: 0 });
  // PM이 모두 빠짐 → BA가 남아 있어도 선택 없음(분야를 바꾸지 않는다)
  assert.deepEqual(pickSelected([b1], rowKeyOf(a2), "2220-1-PM", 1), { row: null, at: -1 });
  // 고른 사람이 보이면 다른 분야 사람이어도 그대로(사람을 직접 누른 경우)
  assert.equal(pickSelected([a1, b1], rowKeyOf(b1), "2220-1-PM").row, b1);
  // 미리보기(owner 없음)는 분야 구분 없이 첫 사람
  assert.equal(pickSelected(pm, "", "preview").row, pm[0]);
});

test("회차 바꾸기 · 화면 닫기: 저장하지 않은 편집이 있으면 묻고, 편집 · 작업 중이면 닫기 전에 경고한다 (검토 C#6·#7)", () => {
  assert.equal(planBatchSwitch(0), "switch");
  assert.equal(planBatchSwitch(2), "confirm");
  assert.equal(shouldWarnOnLeave({ draftCount: 0, busy: false, pdfWorking: false }), false);
  assert.equal(shouldWarnOnLeave({ draftCount: 1, busy: false, pdfWorking: false }), true);
  assert.equal(shouldWarnOnLeave({ draftCount: 0, busy: true, pdfWorking: false }), true);
  assert.equal(shouldWarnOnLeave({ draftCount: 0, busy: false, pdfWorking: true }), true);
});

test("꺼진 검수 단추의 이유는 처음 걸린 하나만 고르고, 모두 통과하면 null (검토 C#3)", () => {
  const ok = { preview: false, catalogError: "", readError: "", mergeError: null, hasRun: true, pending: false, reviewable: true, busy: false, loading: false };
  assert.equal(reviewBlockReason(ok), null);
  assert.equal(reviewBlockReason({ ...ok, owned: true }), null);
  assert.equal(reviewBlockReason({ ...ok, preview: true, busy: true })?.kind, "preview");
  assert.equal(reviewBlockReason({ ...ok, readError: "x", hasRun: false })?.kind, "error");
  assert.equal(reviewBlockReason({ ...ok, mergeError: "합치기 실패" })?.kind, "error");
  assert.equal(reviewBlockReason({ ...ok, hasRun: false, pending: true })?.kind, "no-run");
  assert.equal(reviewBlockReason({ ...ok, pending: true, busy: true })?.kind, "pending");
  assert.equal(reviewBlockReason({ ...ok, reviewable: false, busy: true })?.kind, "not-reviewable");
  assert.equal(reviewBlockReason({ ...ok, busy: true, loading: true })?.kind, "busy");
  assert.equal(reviewBlockReason({ ...ok, loading: true, owned: false })?.kind, "loading");
  assert.equal(reviewBlockReason({ ...ok, owned: false })?.kind, "other-field");
  for (const r of [reviewBlockReason({ ...ok, busy: true }), reviewBlockReason({ ...ok, hasRun: false })]) assert.match(r!.text, /[.]$/);
  assert.doesNotMatch(reviewBlockReason({ ...ok, hasRun: false })!.text, /runId|SharePoint/);
});