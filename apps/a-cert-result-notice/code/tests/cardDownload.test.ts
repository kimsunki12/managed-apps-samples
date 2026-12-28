// 카드 [데이터 다운로드] 시험 (v2 Ⅲ-1 A60). 이름 · 사번 · 이메일 없는 가상 행만 쓴다
import { test } from "node:test";
import assert from "node:assert/strict";
import { groupedCount, segmentGroups } from "../src/domain/dashboard/cardDownload.ts";
import { attendParts, summaryGradeParts } from "../src/domain/dashboard/companySummary.ts";
import { cardDownloadCsv, cardMemberColumns } from "../src/domain/dashboard/csv.ts";
import { absent, member } from "./support/dashMember.ts";

const rows = () => [member({ grade: "Expert", score: 95 }), member({ grade: "Basic" }), member({ grade: "무등급", score: 40 }), absent(), absent()];
const lines = (csv: string) => csv.replace(/^\uFEFF/, "").split("\r\n").filter(Boolean).map((l) => l.split(","));

test("그래프 카드: 머리 = 구분 + 카드 명단 열, 조각마다 그 명단 행을 차례로 (인원 = 화면 조각 인원)", () => {
  const year = rows()[0].year;
  const t = lines(cardDownloadCsv({ fileName: "응시_현황", groups: segmentGroups(attendParts(rows())), year }));
  assert.deepEqual(t[0], ["구분", ...cardMemberColumns(year).map((c) => c.label)]);
  assert.equal(t.length, 1 + 5);
  assert.deepEqual(t.slice(1).map((r) => r[0]), ["응시", "응시", "응시", "미응시", "미응시"]);
  const status = t[0].indexOf("26년 응시 상태");
  assert.ok(status > 0);
  assert.deepEqual(t.slice(1).map((r) => r[status]), ["응시", "응시", "응시", "미응시", "미응시"]);
});

test("구분 앞말: 「직급 · 조각」, 합 = 조각 인원 합(빈 조각은 줄 없음)", () => {
  const g = segmentGroups(summaryGradeParts(rows()), "Specialist");
  assert.deepEqual(g.map((x) => [x.label, x.rows.length]), [
    ["Specialist · Expert", 1],
    ["Specialist · Advanced", 0],
    ["Specialist · Basic", 1],
    ["Specialist · 무등급(응시)", 1],
    ["Specialist · 무등급(미응시)", 2],
  ]);
  assert.equal(groupedCount(g), 5);
  assert.equal(lines(cardDownloadCsv({ fileName: "x", groups: g })).length, 1 + 5);
});

test("표 카드: 화면 표 그대로, BOM · CRLF · 수식 방지", () => {
  const csv = cardDownloadCsv({ fileName: "x", table: () => [["구분", "점수"], ["=합계", 70]] });
  assert.ok(csv.startsWith("\uFEFF구분,점수\r\n"));
  assert.ok(csv.includes("'=합계,70"));
});