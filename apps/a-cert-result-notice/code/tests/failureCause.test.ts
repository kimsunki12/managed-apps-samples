// 처리 실패의 원인 파일 (결정기록 J92): [원인] 줄 읽기, 처리기록 요약의 내부 줄 빼기, SharePoint 「열기」 주소, 화면 연결
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  CAUSE_KIND_LABEL, NO_CAUSE_FILE, ROLE_LABEL, causeFix, causeViews, originOf, parseCauses, sourceUrl, storedFileUrl, stripInternalLogText,
  type FailureCause, type StoredFile,
} from "../src/domain/failureCause.ts";
import { explainFailure } from "../src/domain/failureReason.ts";
import { PROBLEM_TEXT_EMPTY, problemView } from "../src/domain/logSummary.ts";
import { boardRow } from "../src/domain/statusBoard.ts";
import { failureFirstLog } from "../src/engine/convert/convertSources.ts";
import type { FaultTopic } from "../src/engine/convert/errors.ts";

const source = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const causeLine = (cause: FailureCause) => `[원인] ${JSON.stringify(cause)}`;

// 가상 자료. 실제 사람 · 실제 파일 이름이 아니다
const SITE = "https://contoso.sharepoint.com/sites/가상사이트";
const ORIGIN = "https://contoso.sharepoint.com";
const HR = "인사기본사항_가상(2099) 최종.xlsx";
const RESULTS = "2099_DBA(가상)_2차_results.xlsx";
const WORD = "DBA_가상 Set [A].docx";
const STORED: StoredFile[] = [
  { fileName: HR, serverRelativePath: `/sites/가상사이트/CONTOSO/원천/${HR}` },
  { fileName: RESULTS, serverRelativePath: `/sites/가상사이트/CONTOSO/원천/2099-2/${RESULTS}` },
  { fileName: WORD, serverRelativePath: `/sites/가상사이트/CONTOSO/원천/2099-2/${WORD}` },
];
const ROSTER: FailureCause = { track: "DBA(Oracle) 2차", kind: "cross", topic: "roster", files: [{ role: "results", name: RESULTS }, { role: "hr", name: HR }] };
const LOCKED: FailureCause = { track: "DBA(Oracle) 2차", kind: "single", topic: "open", files: [{ role: "word", name: WORD }] };
const CAPTURE_LOG = [
  "[가정] --history-date 미지정 → 2025년 결과의 응시일을 2099-01-01로 가정한다 (가정값 사용). 실제 기준일이 다르면 --history-date로 지정한다",
  "[안내] 입력 폴더에 결과 파일이 없는 표준 이름 1개는 건너뛰었다: DBA(Oracle) 1차 (전체 목록은 변환요약.json)",
  "[실패] DBA(Oracle) 2차: 변환할 응시자가 없습니다 (Monito 상태별 인원 {'완료': 3}, 인사 정보가 맞지 않아 제외한 완료자 3명 - 인사 파일에 없는 완료자 3명 / 신청 분야를 읽을 수 없는 완료자 0명 / 신청여부가 O가 아닌 완료자 0명). 파일이 이 분야·차수의 것이 맞는지 확인해 주세요.",
  causeLine(ROSTER),
  "[요약] 변환 0개, 실패 1개, 결과 파일이 없어 건너뛴 표준 이름 1개 → 변환요약.json",
].join("\n");
const DETAIL = `변환기가 실패했습니다. ${failureFirstLog(CAPTURE_LOG)}`;

test("[원인] 줄: 줄바꿈이 있든 빈칸으로 합쳐졌든 읽고, 같은 원인은 한 번만 처음 순서대로", () => {
  assert.deepEqual(parseCauses([DETAIL]), [ROSTER]);
  const collapsed = DETAIL.replace(/\s+/g, " ");
  assert.deepEqual(parseCauses([`[CONVERSION_FAILED] ${collapsed}`, DETAIL, null, undefined, ""]), [ROSTER]);
  assert.deepEqual(parseCauses([`${causeLine(LOCKED)}\n${causeLine(ROSTER)}`, causeLine(ROSTER)]), [LOCKED, ROSTER]);
});

test("[원인] 줄: 파일 이름 안의 괄호 · 따옴표 · [원인] 글자도 그대로 읽는다", () => {
  const odd: FailureCause = { track: "", kind: "single", topic: "value", files: [{ role: "mapping", name: "매핑표 {v2} [원인] \"최종\" (2099).xlsx" }] };
  assert.deepEqual(parseCauses([`앞 글 ${causeLine(odd)} [요약] 뒤 글`]), [odd]);
});

test("[원인] 줄: 저장 길이에서 잘렸거나 모양이 다르면 버린다(지어내지 않는다)", () => {
  const whole = causeLine(ROSTER);
  assert.deepEqual(parseCauses([whole.slice(0, whole.length - 10) + "…"]), []);
  assert.deepEqual(parseCauses(['[원인] {"track":"A","kind":"both","topic":"roster","files":[]}']), []);
  assert.deepEqual(parseCauses(['[원인] {"track":"A","kind":"single","topic":"weather","files":[]}']), []);
  assert.deepEqual(parseCauses(["[원인] 파일 없음"]), []);
  // 모르는 역할은 null로, 역할도 이름도 없는 파일은 뺀다
  assert.deepEqual(parseCauses(['[원인] {"track":"A","kind":"single","topic":"shape","files":[{"role":"pdf","name":"x.xlsx"},{"role":null,"name":null},{"role":"hr","name":null}]}']),
    [{ track: "A", kind: "single", topic: "shape", files: [{ role: null, name: "x.xlsx" }, { role: "hr", name: null }] }]);
});

test("처리기록 요약: [가정] · [안내] · [요약] · [원인] 줄을 빼고 [실패] · [경고] · [완료]와 앞 문장은 남긴다", () => {
  const cleaned = stripInternalLogText(DETAIL);
  assert.match(cleaned, /^변환기가 실패했습니다\. \[실패\] DBA\(Oracle\) 2차: 변환할 응시자가 없습니다/);
  for (const tag of ["[가정]", "[안내]", "[요약]", "[원인]", "--history-date", "변환요약.json", "{\"track\""]) assert.ok(!cleaned.includes(tag), `${tag}: ${cleaned}`);
  // 줄바꿈이 빈칸으로 합쳐진 서버 기록에서도 같다
  const collapsed = stripInternalLogText(DETAIL.replace(/\s+/g, " "));
  assert.equal(collapsed.replace(/\s+/g, " "), cleaned.replace(/\s+/g, " "));
  // 여러 줄로 이어진 [안내](쓰지 않은 파일 목록)도 통째로 빠진다. [경고] · [완료]는 남는다
  const mixed = "[안내] 변환 대상이 아니어서 쓰지 않은 파일 2개:\n  - 메모.txt\n  - 사진.png\n[경고] 인사 파일에 없는 응시자 1명은 건너뛰었다\n[완료] SW(BA) 1차: 12명\n[요약] 변환 1개";
  assert.equal(stripInternalLogText(mixed), "[경고] 인사 파일에 없는 응시자 1명은 건너뛰었다\n[완료] SW(BA) 1차: 12명");
  // 잘린 [원인] 줄은 다음 기록 표시까지 뺀다
  assert.equal(stripInternalLogText(`[실패] A: 멈춤 ${causeLine(ROSTER).slice(0, 40)}… [경고] 남는 줄`), "[실패] A: 멈춤 [경고] 남는 줄");
  // 기록 표시가 없는 글은 그대로
  const plain = "SharePoint 응답이 늦어  다시 시도했습니다.";
  assert.equal(stripInternalLogText(plain), plain);
  assert.equal(stripInternalLogText(""), "");
});

test("「열기」 주소: 서버 상대 경로를 조각마다 인코딩(한글 · 괄호 · 공백 · 대괄호 · # · %)하고 ?web=1", () => {
  const url = sourceUrl(ORIGIN, "/sites/가상사이트/CONTOSO/원천/2099-2/기준 정보 통합파일 (최종) [v2] #1 100%.xlsx");
  assert.equal(url, `${ORIGIN}/sites/${encodeURIComponent("가상사이트")}/CONTOSO/${encodeURIComponent("원천")}/2099-2/` +
    "%EA%B8%B0%EC%A4%80%20%EC%A0%95%EB%B3%B4%20%ED%86%B5%ED%95%A9%ED%8C%8C%EC%9D%BC%20(%EC%B5%9C%EC%A2%85)%20%5Bv2%5D%20%231%20100%25.xlsx?web=1");
  assert.equal(new URL(url!).hash, "");
  assert.equal(decodeURIComponent(new URL(url!).pathname), "/sites/가상사이트/CONTOSO/원천/2099-2/기준 정보 통합파일 (최종) [v2] #1 100%.xlsx");
  for (const bad of ["", "sites/a/b.xlsx", "//evil.example.com/a.xlsx", "/sites/a/../b.xlsx", "/sites/a/./b.xlsx", "/sites//b.xlsx"]) assert.equal(sourceUrl(ORIGIN, bad), null, bad);
  assert.equal(sourceUrl("", "/sites/a/b.xlsx"), null);
  assert.equal(originOf(SITE), ORIGIN);
  assert.equal(originOf("https://contoso.sharepoint.com/sites/Contoso_Contoso"), "https://contoso.sharepoint.com");
  assert.equal(originOf("사이트"), "");
});

test("원인 파일 → 저장된 원본: 다른 폴더에 있는 공통 파일도 실제 경로로, 이름은 NFC · 대소문자 무시, 없으면 링크 없음", () => {
  assert.equal(storedFileUrl(HR, STORED, ORIGIN), sourceUrl(ORIGIN, STORED[0].serverRelativePath));
  assert.ok(storedFileUrl(HR, STORED, ORIGIN)!.includes(`/${encodeURIComponent("원천")}/${encodeURIComponent(HR)}?web=1`));
  assert.equal(storedFileUrl(RESULTS.normalize("NFD").toUpperCase(), STORED, ORIGIN), sourceUrl(ORIGIN, STORED[1].serverRelativePath));
  // 기록의 파일 이름이 경로 끝 이름과만 같아도 찾는다
  const renamed: StoredFile[] = [{ fileName: "다른 표시 이름.xlsx", serverRelativePath: `/sites/가상사이트/CONTOSO/원천/${HR}` }];
  assert.equal(storedFileUrl(HR, renamed, ORIGIN), sourceUrl(ORIGIN, renamed[0].serverRelativePath));
  assert.equal(storedFileUrl("없는 파일.xlsx", STORED, ORIGIN), null);
  assert.equal(storedFileUrl(HR, [], ORIGIN), null);
});

test("화면 값: 원인 종류 이름 · 역할 이름 · 고칠 곳, 올리지 않은 파일은 이름 없이", () => {
  const missing: FailureCause = { track: "", kind: "single", topic: "missing", files: [{ role: "mapping", name: null }] };
  const [roster, locked, absent] = causeViews([ROSTER, LOCKED, missing], STORED, ORIGIN);
  assert.equal(roster.kindLabel, "파일 간 맞춤 문제");
  assert.match(roster.kindNote, /서로 맞지 않습니다/);
  assert.deepEqual(roster.files.map(file => [file.role, file.name, !!file.url]), [[ROLE_LABEL.results, RESULTS, true], [ROLE_LABEL.hr, HR, true]]);
  assert.match(roster.fix, /인사 파일/);
  assert.equal(locked.kindLabel, "파일 하나의 문제");
  assert.match(locked.kindNote, /이 파일만 고치면/);
  assert.match(locked.fix, /암호/);
  assert.deepEqual(absent.files, [{ role: ROLE_LABEL.mapping, name: null, url: null }]);
  assert.match(absent.fix, /빠진 파일을 올리세요/);
  assert.deepEqual(CAUSE_KIND_LABEL, { single: "파일 하나의 문제", cross: "파일 간 맞춤 문제" });
  const topics: FaultTopic[] = ["open", "shape", "value", "missing", "duplicate", "roster", "set", "questions", "mapping", "skills", "name"];
  for (const topic of topics) assert.ok(causeFix({ topic }).length > 10, topic);
  assert.equal(NO_CAUSE_FILE, "원인 파일을 특정하지 못했습니다");
});

test("실패 사유: 변환 실패에만 원인 칸(없으면 [] = 특정 못 함), [실패] 사유 글에는 [원인] JSON이 섞이지 않는다", () => {
  const failed = (error: string, detail?: string) => explainFailure("Failed", {
    error, logs: detail === undefined ? [] : [{ time: "2099-01-01T00:00:00Z", action: "Error · CONVERSION_FAILED", detail }],
  })!;
  const withCause = failed(`[CONVERSION_FAILED] ${DETAIL.slice(0, 100)}`, DETAIL);
  assert.deepEqual(withCause.causes, [ROSTER]);
  const raw = failed("[CONVERSION_FAILED] 변환기가 실패했습니다.", `변환기가 실패했습니다. [실패] 새로운 문구로 멈췄습니다 ${causeLine(LOCKED)}`);
  assert.deepEqual(raw.causes, [LOCKED]);
  assert.ok(!raw.reason.includes("{") && !raw.reason.includes("[원인]"), raw.reason);
  assert.deepEqual(failed("[CONVERSION_FAILED] 변환기가 실패했습니다. [실패] 옛 기록").causes, []);
  assert.equal(failed("[WRONG_WORKSPACE] 다른 회차").causes, null);
  assert.equal(failed("[SOURCE_HASH_MISMATCH] 지문이 다릅니다").causes, null);
});

test("처리기록의 경고 · 오류 한 건: 내부 줄은 빼고 변환 실패면 원인을 함께, 비면 원본 안내", () => {
  const error = problemView({ action: "Error · CONVERSION_FAILED", detail: DETAIL });
  assert.deepEqual(error.causes, [ROSTER]);
  assert.ok(!error.text.includes("[가정]") && !error.text.includes("[원인]"), error.text);
  const warning = problemView({ action: "Warning · PEOPLE_SKIPPED", detail: `[경고] 1명 건너뜀 ${causeLine(ROSTER)}` });
  assert.equal(warning.causes, null);
  assert.equal(warning.text, "[경고] 1명 건너뜀");
  assert.equal(problemView({ action: "Error · CONVERSION_FAILED", detail: "[요약] 변환 0개" }).text, PROBLEM_TEXT_EMPTY);
  assert.deepEqual(problemView({ action: "Error · CONVERSION_FAILED", detail: "[요약] 변환 0개" }).causes, []);
});

test("변환기 기록 줄이기: [원인] 줄은 자르지 않고 싣고, 너무 길면 싣지 않는다", () => {
  assert.ok(failureFirstLog(CAPTURE_LOG).includes(causeLine(ROSTER)));
  const long: FailureCause = { ...ROSTER, files: Array.from({ length: 40 }, (_, index) => ({ role: "word" as const, name: `가상 문항 Word 파일 이름 ${index}.docx` })) };
  const kept = failureFirstLog(`[실패] A: 멈춤\n${causeLine(long)}`);
  assert.ok(!kept.includes("[원인]"), kept);
  assert.deepEqual(parseCauses([kept]), []);
});

test("현황판 실패 줄은 그 실행의 저장 원본을 들고 있다(원인 파일 「열기」용)", () => {
  const member = { key: "2099-2-DBA", label: "DBA(Oracle) 2차", status: "Failed" };
  const batch = { id: member.key, year: 2099, round: 2, examDate: "2099.01.01", status: "Failed", totalCandidates: 0, activeRunId: "", pendingRunId: "R9" };
  const run = { id: 9, runId: "R9", status: "Failed" as const, step: 1, error: `[CONVERSION_FAILED] ${DETAIL.slice(0, 100)}`, manifest: STORED.map((file, index) => ({ ...file, sha256: "", size: 1, id: String(index) })) };
  const row = boardRow(member, { batch: batch as never, run, candidates: [], logs: [{ time: "2099-01-01T00:00:00Z", agent: "Step 1", action: "Error · CONVERSION_FAILED", detail: DETAIL, status: "wait" }] }, undefined, member.key);
  assert.equal(row.state, "failed");
  assert.deepEqual(row.failure?.causes, [ROSTER]);
  assert.deepEqual(row.stored?.map(file => file.fileName), [HR, RESULTS, WORD]);
});

test("화면 연결: 현황판 줄 · 처리 기록 · 처리 카드에 원인 칸, 저장된 원본마다 「열기」, 「원본 저장」은 옅은 상태 표시", () => {
  const screen = source("screens/StatusScreen.tsx");
  assert.match(screen, /row\.failure\?\.causes && <FailureCauses causes=\{row\.failure\.causes\} stored=\{row\.stored\}/);
  assert.match(screen, /<LogSummaryView logs=\{snapshot\.logs\} stored=\{snapshot\.run\?\.manifest\} \/>/);
  assert.match(screen, /className="status-pill plain"[^>]*>\{s\.status\}/);
  assert.doesNotMatch(screen, /status-pill neutral">\{s\.status\}/);
  assert.match(screen, /sourceUrl\(SITE_ORIGIN, s\.path\)/);
  assert.match(screen, /onClick=\{e => e\.preventDefault\(\)\}><ExternalLink href=\{url\} className="open-link">열기<\/ExternalLink>/);
  assert.match(source("data/sharepoint.ts"), /path: f\.serverRelativePath,\n\s+status: "원본 저장"/);
  assert.match(source("components/LogSummaryView.tsx"), /problemView\(l\)/);
  assert.match(source("components/LogSummaryView.tsx"), /\{l\.action\}<br \/>\{l\.detail\}/, "자세히 보기는 원본 그대로");
  assert.match(source("components/FailureReason.tsx"), /failure\.causes && <FailureCauses/);
  assert.match(source("components/ProcessingStatus.tsx"), /<FailureReason failure=\{failure\} stored=\{run\?\.manifest\} \/>/);
  const css = source("styles.css");
  assert.match(css, /\.status-pill\.plain \{[^}]*background: #F1F5F9;[^}]*cursor: default;/);
  assert.match(css, /\.open-link \{[^}]*text-decoration: none;/);
});
