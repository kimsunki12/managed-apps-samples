import { appSource } from "./appSource.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { roundLabelOf } from "../src/domain/fromCandidate.ts";
import { DEFAULT_CANDIDATES, INITIAL_BATCHES } from "../src/data/store.ts";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const BANNED = ["세션", "라이브", "로컬", "PwC", "Sunki", "CONS", "Contoso_Demo", "테넌트", "코디네이터", "FL-M", "미구현", "GUID", "해시"];

test("J60: 처리 시작 화면에는 시험일 입력칸이 없고, 안내가 시험일을 적지 않아도 된다고 말한다", () => {
  const table = read("src/components/IntakeInboxTable.tsx");
  assert.doesNotMatch(table, /YYYY-MM-DD/);
  assert.doesNotMatch(table, /onExamDate|examDates/);
  assert.match(table, /시험일은 적지 않아도 됩니다/);
  const panel = read("src/components/InboxStatusPanel.tsx");
  assert.doesNotMatch(panel, /examDates|setExamDates/);
  for (const word of BANNED) assert.ok(!/시험일은 적지 않아도 됩니다[^"]*/.exec(table)?.[0].includes(word), word);
});

test("J60: 시험일을 비워 두는 회차 만들기는 원본 그대로 방식의 처리 요청 한 곳에서만 쓴다", () => {
  const app = appSource();
  assert.match(app, /createFromIntake\(request: BatchRequest, examDateUnset = false\)/);
  assert.match(app, /createBatch\(request\.year, request\.round, request\.examDate, request\.field, \{ examDateUnset \}\)/);
  const callers = app.match(/createFromIntake\(request[^)]*\)/g) ?? [];
  assert.deepEqual(callers.filter(call => call.includes("true")).length, 1, "true를 넘기는 곳은 queueFromInbox 하나");
  assert.match(app, /async function queueFromInbox[\s\S]*?createFromIntake\(request, true\)[\s\S]*?queueRawRun/);
  assert.match(app, /async function processFromInbox[\s\S]*?createFromIntake\(request\);/, "표준 파일 처리는 시험일을 그대로 요구한다");
  const sharepoint = read("src/data/sharepoint.ts");
  assert.match(sharepoint, /const unset = !!options\.examDateUnset && !!field && !examDate;/, "분야 키이고 시험일이 정말 비었을 때만");
  assert.match(sharepoint, /throw new Error\("유효한 시험일이 필요합니다\."\)/, "수동 개설 · 표준 경로의 시험일 검사는 그대로");
  assert.match(sharepoint, /\.\.\.\(stamped \? \{ ExamDate: stamped \} : \{\}\)/);
});

test("J60: 시험일이 비어 있는 회차는 결과지 · 메일 글자에 「미설정」이 나가지 않는다", () => {
  const candidate = DEFAULT_CANDIDATES["2026-1"][0];
  const set = { ...INITIAL_BATCHES[0], round: 1 as const, examDate: "2026-10-13" };
  assert.equal(roundLabelOf(set, candidate), "1차 (2026-10-13)", "시험일이 있으면 지금과 같다");
  const unset = { ...set, examDate: "미설정" };
  assert.equal(roundLabelOf(unset, { ...candidate, examDate: "2026.10.13" }), "1차 (2026.10.13)", "응시자 줄의 시험일을 쓴다");
  assert.equal(roundLabelOf(unset, { ...candidate, examDate: "" }), "1차");
  assert.ok(!roundLabelOf(unset, { ...candidate, examDate: "" }).includes("미설정"));
});

test("J60: 스킬은 회차 키와 시험일을 요청에 없어도 정하고, 새 실패 코드가 문서에 있다", () => {
  const doc = read("agents/certification-operations/behaviors/contoso-processing/references/source-download.md");
  for (const code of ["KEY_AMBIGUOUS", "YEAR_NOT_FOUND", "YEAR_AMBIGUOUS", "BATCH_KEY_YEAR_MISMATCH", "EXAM_DATE_MISMATCH"]) assert.ok(doc.includes(code), code);
  const skill = read("agents/certification-operations/behaviors/contoso-processing/SKILL.md");
  assert.match(skill, /변환 결과의 `batchKey`를 쓴다/);
});
