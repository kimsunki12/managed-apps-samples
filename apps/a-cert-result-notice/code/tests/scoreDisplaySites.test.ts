// 점수를 화면 글자로 바꾸는 곳은 src/domain/scoreDisplay.ts 하나다 (Wave 3 T12 · T13, 점수 규칙 명세 S-10 · S-11).
// 화면 코드가 후보자의 점수 필드를 그대로 찍거나, 점수를 다시 반올림 · 버림 · 올림하거나, 스킬 수준 이름을 따로 만들지 않는지 소스를 훑어 지킨다.
// (.tsx는 node 시험에서 불러올 수 없어 소스 글자로 검사한다. 값 쪽은 tests/scoreParity.test.ts가 고정 입력으로 확인한다)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../src/", import.meta.url));
const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]));
const rel = (file: string): string => relative(root, file).replaceAll("\\", "/");
const sources = new Map(walk(root).filter((file) => /\.tsx?$/.test(file)).map((file) => [rel(file), readFileSync(file, "utf8")]));
const text = (name: string): string => {
  const source = sources.get(name);
  assert.ok(source !== undefined, `${name}이 없습니다`);
  return source;
};

/** App.tsx와 탭 화면(screens/)을 이어 붙인 앱 본체 */
const appText = (): string => [...sources].filter(([name]) => name === "App.tsx" || name.startsWith("screens/")).map(([, source]) => source).join("\n");

/** 점수를 사람에게 보여 주는 코드: 화면 컴포넌트 · 앱 본체(탭 화면 포함) · 결과지 모델 · 안내 메일 · 운영 현황 행 */
const SCREEN = [...sources.keys()].filter((name) => name.startsWith("components/") || name.startsWith("screens/") || name === "App.tsx" ||
  ["domain/reportModel.ts", "domain/noticeBody.ts", "domain/noticeMail.ts", "domain/dashboardRows.ts", "domain/fromCandidate.ts"].includes(name));

const offenders = (names: string[], pattern: RegExp): string[] =>
  names.flatMap((name) => text(name).split(/\r?\n/).flatMap((line, index) => (pattern.test(line) ? [`${name}:${index + 1} ${line.trim().slice(0, 100)}`] : [])));

test("화면 코드는 후보자의 점수 필드(처리가 내보낸 값)를 그대로 찍지 않는다 — scoreViewOf를 거친다", () => {
  const raw = /\b(?:c|cand|candidate|selected)\.(?:mainExamWeighted|combinedScore|certBonus|rawTotalBeforeCap|finalScore|pointsToNextGrade|vibeConverted)\b/;
  // fromCandidate.ts는 이 필드를 읽어 점수 한 벌(ScoreResult)로 만드는 곳이라 제외한다
  assert.deepEqual(offenders(SCREEN.filter((name) => name !== "domain/fromCandidate.ts"), raw), []);
});

test("점수를 다시 반올림 · 버림 · 올림하는 코드가 화면 쪽에 없다 (소수 자리를 줄이는 곳은 표시 함수 하나)", () => {
  const rounding = /\.toFixed\(|Math\.(?:round|floor|ceil|trunc)\([^;]*\*\s*10\)\s*\/\s*10|truncate1/;
  // dashboardRows.ts의 sampleRows는 예시 점수를 만드는 곳이라 제외한다
  assert.deepEqual(offenders(SCREEN.filter((name) => name !== "domain/dashboardRows.ts"), rounding), []);
  assert.deepEqual(offenders([...sources.keys()], /\btruncate1\b|\bSCORE_DECIMAL_PLACES\b/), []);
});

test("버림 · 올림 도구(truncateAt · ceilAt)는 표시 함수와 처리 값 비교에서만 쓴다", () => {
  const users = [...sources].filter(([name, source]) => /\b(?:truncateAt|ceilAt)\b/.test(source)).map(([name]) => name).sort();
  assert.deepEqual(users, ["domain/exactDecimal.ts", "domain/fromCandidate.ts", "domain/scoreDisplay.ts"]);
});

test("A4 · 메일 미리보기 · 앱 목록은 같은 점수 묶음(scoreViewOf)과 표시 함수를 쓴다", () => {
  assert.match(appText(), /\bscoreViewOf\(/, "App.tsx · screens");
  assert.match(appText(), /\bformatAverage\(/);
  assert.match(appText(), /\bformatPercentile\(/);
  // 결과지(PDF)와 메일 문구는 결과지 모델의 글자를 그대로 쓴다. 모델이 표시 함수 하나에서 만든다
  assert.match(text("domain/reportModel.ts"), /\bscoreDisplayOf\(/);
  assert.doesNotMatch(text("components/ResultReport.tsx"), /\bcomputeScore\b/);
});

test("스킬 수준 이름(강점 · 보완 · 집중 보완)은 skillLevelOf 하나에서 나오고 처리의 level 문구는 화면에 쓰지 않는다 (T13, D7)", () => {
  assert.match(text("domain/reportModel.ts"), /\bskillLevelOf\(/);
  // 처리 쪽 이름 「최우선 보완」은 자료형(store.ts) · 읽기 검사(sharepoint.ts) · 앱 안 채점이 처리값을 만드는 곳(engine/score/process.ts)에만 있고 화면 코드에는 없다
  const withRawName = [...sources].filter(([, source]) => source.includes("최우선 보완")).map(([name]) => name).sort();
  assert.deepEqual(withRawName, ["data/sharepoint.ts", "data/store.ts", "domain/certRules.ts", "engine/score/process.ts"]);
  // 수준 구간은 같은 경계 상수에서 나온다 (75 · 50). 4축 고정이던 옛 RadarChart는 쓰이지 않아 지웠고, 결과지는 스킬 수만큼 축을 그리는 SkillRadar를 쓴다
  assert.deepEqual(offenders(["components/SkillRadar.tsx", "domain/reportModel.ts"], /rate\s*>=\s*(?:75|50|40|80)\b/), []);
});

test("문항별 정답률은 한 함수(questionCorrectRate)로 만들고 반올림하지 않는다 — 결과 파일 경로와 목록 경로가 같은 값을 낸다", () => {
  assert.match(text("data/artifactResults.ts"), /\bquestionCorrectRate\(/);
  assert.match(text("data/sharepoint.ts"), /\bquestionCorrectRate\(/);
  assert.deepEqual(offenders(["data/artifactResults.ts", "data/sharepoint.ts"], /Math\.round\([^;]*\*\s*1000\)\s*\/\s*10/), []);
  assert.match(appText(), /\bformatQuestionRate\(/);
  assert.doesNotMatch(appText(), /\{q\.correctRate\}/);
});

test("다음 등급까지 남은 점수는 결과지(PDF) · 메일 제목과 본문 · 목록이 모두 결과지 모델의 같은 글자(pointsToNextText)를 쓴다", () => {
  for (const name of ["domain/noticeMail.ts", "domain/noticeBody.ts"]) assert.match(text(name), /\bpointsToNextText\b/, name);
  assert.match(text("domain/reportModel.ts"), /pointsToNextText:\s*shown\.pointsToNext/);
  assert.deepEqual(offenders(SCREEN, /\bpointsToNextGrade\b/).filter(line => !line.startsWith("domain/fromCandidate.ts")), []);
});
