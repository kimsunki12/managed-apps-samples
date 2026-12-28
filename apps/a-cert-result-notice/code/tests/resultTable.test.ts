import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_CANDIDATES as BY_BATCH, type CandidateRecord } from "../src/data/store.ts";
const DEFAULT_CANDIDATES = BY_BATCH["2026-1"];
import { buildResultTable } from "../src/domain/resultTable.ts";

const REQUIRED = ["성명", "회사", "인사영역명", "하위영역명", "부서", "직급", "포지션", "기술분야", "직군", "기술인증제 대상 여부",
  "26년 신청 여부", "전자메일주소", "자격명", "취득일", "바이브코딩 진단 응시 여부", "바이브코딩 점수",
  "총점", "기술인증제 본 진단점수", "가점 자격증 점수"];

test("result table carries every column of 01_요구사항 4절 plus per-skill rates", () => {
  const { headers, rows } = buildResultTable(DEFAULT_CANDIDATES);
  for (const name of REQUIRED) assert.ok(headers.includes(name), name);
  assert.ok(headers.some(h => h.startsWith("핵심스킬 ")));
  assert.equal(rows.length, DEFAULT_CANDIDATES.length);
  assert.ok(rows.every(row => row.length === headers.length));
});

test("profile, certificate dates and skills land in the right cells; missing ones stay empty", () => {
  const base = structuredClone(DEFAULT_CANDIDATES[0]);
  const withProfile: CandidateRecord = { ...base, id: "Pa1b2c3d4e5f60718", track: "PM", certBonus: 5, finalScore: 94.5,
    profile: { 회사: "Contoso", 인사영역명: "DX사업본부", 포지션: "PM Professional", 기술인증제대상여부: "O" },
    certificates: [{ name: "PMP", recognized: true, bonusPoints: 5, note: "", acquiredDate: "2025-03-25" }, { name: "SAP", recognized: false, bonusPoints: 0, note: "" }],
    skills: [{ ...base.skills[0], title: "프로젝트 관리 영역", rate: 90 }] };
  const plain: CandidateRecord = { ...structuredClone(DEFAULT_CANDIDATES[1]), skills: [{ ...base.skills[0], title: "AX 역량", rate: 60 }] };
  const { headers, rows } = buildResultTable([withProfile, plain]);
  const at = (row: number, name: string) => rows[row][headers.indexOf(name)];
  assert.equal(at(0, "회사"), "Contoso");
  assert.equal(at(0, "포지션"), "PM Professional");
  assert.equal(at(0, "직군"), "");
  assert.equal(at(0, "자격명"), "PMP; SAP");
  assert.equal(at(0, "취득일"), "2025-03-25; ");
  assert.equal(at(0, "가점 자격증 점수"), 5);
  assert.equal(at(0, "총점"), 94.5);
  assert.equal(at(0, "핵심스킬 프로젝트 관리 영역 정답률(%)"), 90);
  assert.equal(at(0, "핵심스킬 AX 역량 정답률(%)"), "");
  assert.equal(at(1, "회사"), "");
  assert.equal(at(1, "핵심스킬 AX 역량 정답률(%)"), 60);
});

test("D4: 리더 여부 열과 가정 열", () => {
  const base = structuredClone(DEFAULT_CANDIDATES[0]);
  const leader: CandidateRecord = { ...base, rank: "KGP", profile: { 리더여부: "Y" } };
  const unknown: CandidateRecord = { ...base, rank: "Professional", profile: {} };
  const { headers, rows } = buildResultTable([leader, unknown]);
  const at = (row: number, name: string) => rows[row][headers.indexOf(name)];
  assert.equal(at(0, "리더 여부"), "Y");
  assert.equal(at(0, "가정"), "");
  assert.equal(at(1, "가정"), "리더 여부 자료 없음 → 리더 아님으로 봄");
});

test("응시자는 전자메일주소로 구분하고 사번 열은 사번이 들어온 때만 첫 열로 둔다", () => {
  const plain = buildResultTable(DEFAULT_CANDIDATES);
  assert.equal(plain.headers[0], "성명");
  assert.ok(!plain.headers.includes("사번"));
  assert.deepEqual(plain.rows.map(row => row[plain.headers.indexOf("전자메일주소")]), DEFAULT_CANDIDATES.map(c => c.email));
  const withNumber = buildResultTable([{ ...DEFAULT_CANDIDATES[0], employeeNo: "E0001" }, DEFAULT_CANDIDATES[1]]);
  assert.deepEqual([withNumber.headers[0], withNumber.rows[0][0], withNumber.rows[1][0]], ["사번", "E0001", ""]);
  assert.ok(withNumber.rows.every(row => row.length === withNumber.headers.length));
});

test("1-7: 바이브코딩 점수 열은 인사파일 20점 값을 그대로 보이고 원점수·환산 열은 없다", () => {
  const taker: CandidateRecord = { ...DEFAULT_CANDIDATES[1], isVibeTrack: true, vibeRaw: null, vibeConverted: 15, vibeStatus: "응시완료" };
  const other: CandidateRecord = { ...DEFAULT_CANDIDATES[0], isVibeTrack: false, vibeRaw: null, vibeConverted: null, vibeStatus: "해당없음" };
  const absent: CandidateRecord = { ...DEFAULT_CANDIDATES[1], isVibeTrack: true, vibeRaw: null, vibeConverted: 0, vibeStatus: "미진행" };
  const { headers, rows } = buildResultTable([taker, other, absent]);
  assert.ok(!headers.some(h => h.includes("원점수")) && !headers.includes("바이브코딩 환산 점수"));
  const column = (name: string) => rows.map(row => row[headers.indexOf(name)]);
  assert.deepEqual(column("바이브코딩 점수"), [15, "", 0]);
  assert.deepEqual(column("바이브코딩 진단 응시 여부"), ["응시완료", "해당없음", "미진행"]);
});
