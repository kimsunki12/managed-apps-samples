// ③ 검수 화면 개편: 진행 막대 · 「확정하고 다음 사람」 · 왜 검수 대상인가 · 되돌리기 토스트 · 내부 번호 접기
import { test } from "node:test";
import assert from "node:assert/strict";
import { isRemaining, nextReviewTarget, reviewProgress, statusBadge } from "../src/screens/review/reviewFlow.ts";
import { screenSource } from "./appSource.mjs";

type Row = { key: string; status: string; field: string };
const rows = (spec: string): Row[] => spec.split(" ").map((s, i) => ({ key: `r${i}`, status: s.split("@")[0], field: s.split("@")[1] ?? "A" }));
const keyOf = (r: Row) => r.key;
const remaining = (r: Row) => isRemaining(r.status);
const inA = (r: Row) => r.field === "A";

test("진행: 확정 · 자동 통과는 끝, 검수 대상 · 미저장은 남음. 인원이 몇 명이든 그대로 센다", () => {
  assert.deepEqual(reviewProgress(rows("검수대상 검수완료 자동통과 미저장 검수완료"), r => r.status), { total: 5, done: 3, remaining: 2, percent: 60 });
  assert.deepEqual(reviewProgress([], (r: Row) => r.status), { total: 0, done: 0, remaining: 0, percent: 0 });
  const twelve = rows(Array.from({ length: 12 }, (_, i) => (i < 8 ? "검수완료" : "검수대상")).join(" "));
  assert.equal(reviewProgress(twelve, r => r.status).remaining, 4);
});

test("다음 사람: 지금 사람 다음부터, 없으면 앞에서. 같은 분야 · 남은 사람만, 자기 자신은 아님", () => {
  const list = rows("검수대상 검수완료 검수대상@B 검수대상 미저장");
  assert.equal(nextReviewTarget(list, "r0", keyOf, remaining, inA)?.row.key, "r3", "다른 분야(B)와 끝난 사람은 건너뛴다");
  assert.equal(nextReviewTarget(list, "r3", keyOf, remaining, inA)?.row.key, "r4");
  assert.equal(nextReviewTarget(list, "r4", keyOf, remaining, inA)?.row.key, "r0", "끝까지 없으면 처음으로 돈다");
  assert.equal(nextReviewTarget(list, "r4", keyOf, remaining, inA)?.index, 0);
  assert.equal(nextReviewTarget(rows("검수대상 검수완료"), "r0", keyOf, remaining, inA), null, "남은 사람이 자기뿐이면 없음");
  assert.equal(nextReviewTarget(list, "없음", keyOf, remaining, inA)?.row.key, "r0", "지금 사람이 목록에 없으면 처음부터");
});

test("상태 표시는 쉬운 말", () => {
  assert.deepEqual(statusBadge("검수대상"), { tone: "warning", text: "검수 대상" });
  assert.deepEqual(statusBadge("검수완료"), { tone: "success", text: "확정됨" });
  assert.deepEqual(statusBadge("자동통과"), { tone: "info", text: "자동 통과" });
  assert.equal(statusBadge("미저장").tone, "warning");
});

test("화면: 진행 막대, 큰 주 버튼 하나, 나머지는 보조 버튼", () => {
  const src = screenSource("ReviewScreen");
  assert.match(src, /role="progressbar"/);
  assert.match(src, /<p>\{tallyText\(tally\)\}\{roundConfirmed \? " · 회차 확정됨" : ""\}<\/p>/);
  assert.doesNotMatch(src, /검수를 모두 마쳤습니다|명 끝 · /, "자동 통과를 「끝」으로 말하지 않는다");
  assert.equal((src.match(/btn-primary rv-main/g) ?? []).length, 2, "확정 또는 「다음 검수 대상」 중 하나만 큰 버튼");
  assert.match(src, /"확정하고 다음 사람 →"/);
  assert.match(src, /<div className="stage-actions rv-sub">/, "문장 고치기 · 초안 저장 · 메일 · PDF는 보조 줄");
  assert.match(src, /확정하면 진단 문장이 지금 화면 그대로 저장되고, 결과지 PDF를 만들 수 있으며 메일 발송 대상에 들어갑니다/);
});

test("화면: 확정은 기존 persistReview 그대로, 성공을 본 뒤에만 토스트 · 다음 사람. 되돌리기는 기존 「검수 재개」(askResume)", () => {
  const src = screenSource("ReviewScreen");
  assert.match(src, /void persistReview\(\[selected\], true\);/);
  assert.match(src, /if \(saving === "confirm"\) \{ p\.started = true; return; \}/);
  assert.match(src, /if \(!saveResult\?\.ok\) return;/);
  assert.match(src, /askResume\(undoRow\)/);
  assert.match(src, /<Toast onDismiss=/);
  assert.doesNotMatch(src, /saveReview\(|finalizeReview\(/, "저장 동작을 화면에서 다시 만들지 않는다");
});

test("화면: 「왜 검수 대상인가요?」는 결과지 바로 위, 내부 번호는 「자세히」 안에만", () => {
  const src = screenSource("ReviewScreen");
  const why = src.indexOf('title="왜 검수 대상인가요?"');
  const report = src.indexOf("<ResultReport ");
  assert.ok(why > 0 && report > why, "결과지 위");
  assert.match(src, /reasonsOfSelected\.map\(\(r, i\) => <li key=\{i\}><b>\{r\.kind\}<\/b> · \{r\.detail\}<\/li>\)/);
  const more = src.indexOf('<details className="rv-more"><summary>자세히</summary>');
  assert.ok(more > 0);
  assert.equal((src.match(/\{selected\.id\}/g) ?? []).length, 1, "식별 번호는 「자세히」 한 곳");
  assert.ok(src.indexOf("{selected.id}") > more);
});

test("왼쪽 목록: 검수 화면에서는 내부 번호를 숨기고, 메일 화면은 왼쪽 목록을 쓰지 않는다", () => {
  const roster = screenSource("RosterSidebar");
  assert.match(roster, /export function RosterSidebar\(\{ m, variant \}: ScreenProps & \{ variant\?: "review" \}\)/);
  assert.match(roster, /<em>\{!review && <>\{c\.id\} · <\/>\}\{c\.track\} · \{c\.dept\}<\/em>/);
  assert.match(screenSource("ReviewScreen"), /<RosterSidebar m=\{m\} variant="review" \/>/);
  // ④ 메일 발송 화면 개편(82eacb8)으로 메일 탭은 자체 대상자 표를 쓴다. variant 없는 호출은 예전과 같은 표시
  assert.doesNotMatch(screenSource("MailScreen"), /RosterSidebar/);
});

test("왼쪽 목록: 분야 필터 · 검색 안내의 이름은 「기술분야」(값은 신청정보 「직무분야」 = c.track, Contoso 2026-11-10)", () => {
  const roster = screenSource("RosterSidebar");
  assert.match(roster, /<option value="ALL">기술분야: 전체<\/option>\{tracks\.map\(t => <option key=\{t\}>\{t\}<\/option>\)\}/);
  assert.match(roster, /placeholder="성명, 이메일, 소속, 기술분야 검색"/);
  assert.doesNotMatch(roster, /직무/);
});
