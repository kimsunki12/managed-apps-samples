import { appSource, screenSource } from "./appSource.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  EMPTY_ROUNDS_MESSAGE, FOLDER_TERM_NOTE, STEP_PROGRESS_ID, UPLOAD_STEPS, processingNotice, showEmptyRounds, showProcessingAlert, sortOneLine,
  type SortLineState,
} from "../src/domain/uploadSteps.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("4단계 안내: ① 원본 파일 올리기 → ② 파일이 다 왔는지 확인 → ③ 처리 시작 → ④ 진행 · 결과, 화면 글자는 「원본 파일」로 통일한다", () => {
  assert.deepEqual(Object.values(UPLOAD_STEPS).map(step => `${step.no} ${step.title}`), ["① 원본 파일 올리기", "② 파일이 다 왔는지 확인", "③ 처리 시작", "④ 진행 · 결과"]);
  assert.match(UPLOAD_STEPS.upload.help, /끌어다 놓/);
  assert.match(UPLOAD_STEPS.start.help, /④로 이동/);
  const shown = Object.values(UPLOAD_STEPS).flatMap(step => [step.title, step.help]).join(" ");
  assert.doesNotMatch(shown, /원천|변환된 원본/, "단계 안내에는 폴더 이름 「원천」이 나오지 않는다");
  assert.match(FOLDER_TERM_NOTE, /「원본 파일」/);
  assert.match(FOLDER_TERM_NOTE, /「원천」 폴더/);
  assert.doesNotMatch(EMPTY_ROUNDS_MESSAGE, /개설/);
  assert.match(EMPTY_ROUNDS_MESSAGE, /따로 회차를 만들 필요가 없습니다/);
});

test("맨 위 알림: 처리 중인 회차가 있을 때만 한 줄로 알리고, 지금 보는 회차가 처리 중이면 그 회차를 가리킨다", () => {
  assert.equal(processingNotice([]), null);
  assert.equal(processingNotice([{ id: "2220-1-PM", status: "ReviewPending" }, { id: "2220-1-SW_BA", status: "Empty" }]), null);
  const one = processingNotice([{ id: "2220-1-PM", status: "Processing" }, { id: "2220-1-SW_BA", status: "ReviewPending" }])!;
  assert.deepEqual([one.count, one.keys, one.target], [1, ["2220-1-PM"], "2220-1-PM"]);
  assert.match(one.text, /처리 중인 회차 1건 · 2220-1-PM/);
  const two = processingNotice([{ id: "2220-1-PM", status: "Processing" }, { id: "2220-1-SW_BA", status: "Processing" }], "2220-1-SW_BA")!;
  assert.deepEqual([two.count, two.target], [2, "2220-1-SW_BA"]);
  assert.match(two.text, /처리 중인 회차 2건 · 2220-1-PM · 2220-1-SW_BA/);
  assert.equal(processingNotice([{ id: "a", status: "Processing" }, { id: "b", status: "Processing" }], "c")!.target, "a", "선택한 회차가 처리 중이 아니면 첫 번째로 간다");
});

test("맨 위 알림: ④ 진행 화면에서 처리 중인 그 회차 하나만 보고 있으면 같은 내용을 또 알리지 않는다", () => {
  const one = processingNotice([{ id: "2220-1-PM", status: "Processing" }], "2220-1-PM");
  assert.equal(showProcessingAlert(null, null), null);
  assert.equal(showProcessingAlert(one, null), one, "다른 화면에서는 알린다");
  assert.equal(showProcessingAlert(one, "2220-1-SW_BA"), one, "다른 회차를 보고 있으면 알린다");
  assert.equal(showProcessingAlert(one, "2220-1-PM"), null);
  const two = processingNotice([{ id: "2220-1-PM", status: "Processing" }, { id: "2220-1-SW_BA", status: "Processing" }], "2220-1-PM");
  assert.equal(showProcessingAlert(two, "2220-1-PM"), two, "두 건이면 한 건만 보고 있어도 나머지가 있으므로 알린다");
});

test("빈 화면 안내: 회차가 0개이고 조회 오류가 없을 때만 보인다", () => {
  assert.equal(showEmptyRounds(0, ""), true);
  assert.equal(showEmptyRounds(0, "조회 실패"), false);
  assert.equal(showEmptyRounds(1, ""), false);
});

test("원본 파일 자동 정리 한 줄 상태: 문제 · 확인 필요일 때만 「자세히」를 자동으로 펼친다", () => {
  const base: SortLineState = { auto: true, busy: false, preview: null, confirm: null, result: null, error: null, previewError: null };
  assert.deepEqual(sortOneLine(base), { text: "정리할 파일이 없습니다 · 자동 정리 켜짐", attention: false });
  assert.deepEqual(sortOneLine({ ...base, auto: false }), { text: "정리할 파일이 없습니다 · 자동 정리 꺼짐", attention: false });
  assert.equal(sortOneLine(base, "읽기 전용입니다").text, "읽기 전용입니다");
  assert.equal(sortOneLine({ ...base, busy: true }).text, "정리 중입니다…");
  const waiting = sortOneLine({ ...base, preview: { rows: [1, 2, 3] } });
  assert.deepEqual(waiting, { text: "정리를 기다리는 파일 3개 · 자동 정리 켜짐", attention: false });
  assert.equal(sortOneLine({ ...base, error: "실패" }).attention, true);
  assert.equal(sortOneLine({ ...base, previewError: "목록 실패" }).attention, true);
  assert.equal(sortOneLine({ ...base, confirm: { rows: 1 } }).attention, true);
  const done = sortOneLine({ ...base, result: { summary: "2개 옮겼습니다.", attention: 0 } });
  assert.deepEqual(done, { text: "2개 옮겼습니다. · 자동 정리 켜짐", attention: false });
  const needs = sortOneLine({ ...base, result: { summary: "2개 옮겼고 1개는 옮기지 못했습니다.", attention: 1 } });
  assert.equal(needs.attention, true);
  assert.match(needs.text, /「자세히」에서 확인하세요/);
});

test("App 구조: 「자료 올리기」에 ① → ②③, 「처리 현황」에 ④를 그리고, 회차 개설 버튼 · 모달 · 처리 함수는 없으며, 옛 직접 올리기는 「관리」 탭 슬롯으로 간다", () => {
  const app = appSource();
  assert.doesNotMatch(app, /\+ 회차 개설|handleCreateBatch|new-round|newRound/);
  const uploadScreen = screenSource("UploadScreen");
  const upload = uploadScreen.indexOf("<UploadDrop");
  const check = uploadScreen.indexOf("<RoundCards");
  assert.ok(upload > 0 && check > upload, "① 올리기 → ②③ 확인·시작 순서");
  assert.ok(uploadScreen.indexOf("<InboxStatusPanel") > check, "자세한 도착 현황은 회차별 카드 아래 「고급」에 있다");
  assert.match(screenSource("StatusScreen"), /id=\{STEP_PROGRESS_ID\}/, "④ 진행은 「처리 현황」 화면에 있다");
  assert.equal(STEP_PROGRESS_ID, "step-progress");
  assert.match(app, /scrollIntoView/, "처리를 시작하면 ④로 자동 이동한다");
  assert.match(app, /<AdminPane id="manual-upload"[^>]*>\{cloneElement\(manualUploadCard/);
  assert.match(app, /const manualUploadCard = <details className="panel-card manual-upload">/);
  assert.doesNotMatch(uploadScreen + screenSource("StatusScreen"), /manual-upload/, "옛 직접 올리기는 올리기 · 현황 화면에 두지 않는다");
  assert.match(app, /<select id="batch-select"/, "회차 선택 목록은 그대로다");
  assert.match(app, /\{processingAlert && <button type="button" className="processing-alert/, "처리 중 한 줄 알림");
  assert.match(app, /showEmptyRounds\(batches\.length, catalogError\)/);
});

test("App 구조: ①②③은 읽기 전용 샘플 화면에서도 가려지지 않고, ④만 샘플 안내로 바뀐다", () => {
  const page = screenSource("UploadScreen");
  assert.doesNotMatch(page, /\{!preview && <(SourceIntakePanel|UploadDrop|RoundCards)/);
  assert.doesNotMatch(page, /\{!preview && !INTAKE_ENABLED && <InboxStatusPanel/);
  assert.match(screenSource("StatusScreen"), /\{preview \? <p className="si-note" role="status">\{PREVIEW_PROGRESS_NOTE\}<\/p> : <>[\s\S]*?\{progressPanel\}<\/>\}/);
  assert.match(screenSource("App"), /nav !== "upload" && nav !== "status" && pinnedProgressPanel/, "다른 화면에서는 진행 표시가 기존 자리에 그대로 나온다(접을 수 있는 같은 카드, J86)");
});

test("용어: 화면 글자에서 「원천 파일 올리기」 · 「변환된 원본」을 새 단계 화면에서 쓰지 않는다(폴더 이름 설명 한 곳 제외)", () => {
  const upload = read("../src/components/UploadPanel.tsx");
  assert.doesNotMatch(upload, /원천 파일 올리기|회차별로 나눠 올려/);
  const sort = read("../src/components/SortInboxPanel.tsx");
  assert.doesNotMatch(sort, /원천 폴더 자동 정리/);
  assert.match(sort, /sortOneLine/);
  assert.match(read("../src/screens/admin/adminSections.ts"), /group: "tools", label: "변환된 원본 직접 올리기"/, "보조 도구 묶음에 둔다");
});
