import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { explainFailure, knownFailureCodes, NO_PARTICIPANTS_MARK } from "../src/domain/failureReason.ts";
import { ENCRYPTED_OFFICE_MESSAGE } from "../src/domain/encryptedOffice.ts";
import { FAILURE_LOG_LIMIT, failureFirstLog } from "../src/engine/convert/convertSources.ts";

const crBuild = readFileSync(new URL("../src/engine/convert/crBuild.ts", import.meta.url), "utf8");
const crSources = readFileSync(new URL("../src/engine/convert/crSources.ts", import.meta.url), "utf8");

// CDX 2026-1-SW_BA_ON(run 2a5e3026)의 실제 기록 모양. 서버 기록은 저장 길이에서 잘렸다
const CDX_DETAIL = "변환기가 실패했습니다. [가정] --history-date 미지정: 응시일을 이력 기준일로 쓴다 [안내] 입력 폴더에 결과 파일이 없는 표준 이름 3개는 건너뛰었다 " +
  "[실패] SW(BA) 온라인: 변환할 응시자가 없습니다 (Monito 상태별 인원 {'완료': 1}, 신청차수가 달라 제외한 완";
const FULL = "[실패] SW(BA) 온라인: 변환할 응시자가 없습니다 (Monito 상태별 인원 {'미응시': 4, '완료': 12, '응시중': 1}, 신청차수가 달라 제외한 완료자 12명). " +
  "파일이 이 분야·차수의 것이 맞는지, 인사 파일의 신청차수가 1인지 확인해 주세요. 결과 파일 이름의 차수와 인사 파일의 신청차수를 같은 것으로 보므로 두 값의 규칙이 다르지 않은지도 확인한다.";
const failed = (error: string, detail?: string) => explainFailure("Failed", {
  error,
  logs: detail === undefined ? [] : [{ time: "2026-11-05T07:14:00Z", action: "Error · CONVERSION_FAILED", detail }],
})!;
const all = (result: { title: string; reason: string; todo: string }) => [result.title, result.reason, result.todo].join("\n");

test("CDX에서 잘린 응시자 0명 기록은 쉬운 안내와 확인된 숫자만 보여 준다", () => {
  const result = failed(`[CONVERSION_FAILED] ${CDX_DETAIL.slice(0, 120)}`, CDX_DETAIL);
  assert.equal(result.code, "CONVERSION_FAILED");
  assert.equal(result.known, true);
  assert.equal(result.title, "이 분야는 처리할 응시자가 없습니다");
  assert.match(result.reason, /앱 고장이 아니라/);
  assert.match(result.reason, /응시 완료 1명/);
  // 제외 인원 숫자는 잘려서 알 수 없으므로 지어내지 않는다
  assert.doesNotMatch(result.reason, /제외한 완료자/);
  assert.match(result.todo, /회차·분야/);
  assert.match(result.todo, /올린 인사 파일이 최신인지, 응시 완료자들이 인사 파일에 들어 있는지/);
  // 예전 기록이면 지금 규칙(J91)으로 다시 처리하면 까닭별 인원이 나온다고 알린다
  assert.match(result.todo, /신청차수와 관계없이 결과 파일의 차수로 처리/);
  assert.match(result.todo, /넘어가도 됩니다\.$/);
  assert.doesNotMatch(all(result), /사유가 정리돼 있지 않습니다/);
});

test("잘리지 않은 예전 기록이면 완료 인원·합친 제외 인원을 보여 주고 까닭별 인원은 지어내지 않는다", () => {
  const result = failed(`[CONVERSION_FAILED] 변환기가 실패했습니다. ${FULL}`);
  assert.equal(result.title, "이 분야는 처리할 응시자가 없습니다");
  assert.match(result.reason, /응시 완료 12명, 제외한 완료자 12명 \(예전 기록이라 까닭별 인원이 나뉘어 있지 않습니다\)\./);
  // 예전 문구는 인사 파일에 없는 사람까지 「신청차수가 달라」로 합쳐 셌다(11/11 DBA(Oracle) 2차). 그 말을 화면에 옮기지 않는다
  assert.doesNotMatch(all(result), /신청차수가 (?:이 회차와 )?달라/);
  assert.equal(result.todo, "선택한 회차·분야와 올린 Monito 결과 파일이 맞는지, 올린 인사 파일이 최신인지, 응시 완료자들이 인사 파일에 들어 있는지 확인하세요. " +
    "지금은 응시를 마친 사람을 인사 파일의 신청차수와 관계없이 결과 파일의 차수로 처리하므로, 다시 처리하면 남은 제외 인원이 까닭별로 나옵니다. " +
    "이 분야에 응시자가 없는 것이 맞다면 이 분야는 넘어가도 됩니다.");
  assert.doesNotMatch(result.todo, /이 회차\(\d차\)와 같은지/);
});

// J91 · J92를 합친 문구: 신청차수가 다른 완료자는 결과 차수로 처리하므로 빼지 않고, 남은 제외 인원을 까닭별로 따로 센다
const zeroLine = (track: string, statuses: string, counts: [number, number, number]) => {
  const [absent, unreadable, barred] = counts;
  return `[실패] ${track}: ${NO_PARTICIPANTS_MARK} (Monito 상태별 인원 {${statuses}}, 인사 정보가 맞지 않아 제외한 완료자 ${absent + unreadable + barred}명 - ` +
    `인사 파일에 없는 완료자 ${absent}명 / 신청 분야를 읽을 수 없는 완료자 ${unreadable}명 / 신청여부가 O가 아닌 완료자 ${barred}명). ` +
    "파일이 이 분야·차수의 것이 맞는지, Monito 응시 완료자가 인사 파일에 있고 신청 분야·신청여부가 맞는지 확인해 주세요. " +
    (absent ? "인사 파일에 없는 완료자가 있으면 올린 인사 파일이 최신인지, 그 사람들이 들어 있는지 확인해 주세요. " : "") +
    "응시를 마친 사람은 인사 파일의 신청차수와 관계없이 결과 파일 이름의 차수로 처리한다.";
};

test("인사 파일에 없는 완료자만 있으면 그 인원을 따로 보이고 인사 파일을 확인하라고 한다 (11/11 DBA(Oracle) 2차 모양)", () => {
  const result = failed(`[CONVERSION_FAILED] 변환기가 실패했습니다. ${zeroLine("DBA(Oracle) 2차수", "'완료': 20, '미응시': 3", [20, 0, 0])}`);
  assert.equal(result.title, "이 분야는 처리할 응시자가 없습니다");
  assert.equal(result.reason, "DBA(Oracle) 2차수: 처리 대상 응시자가 0명이라 변환을 멈췄습니다. 앱 고장이 아니라 올린 자료의 문제입니다. " +
    "확인된 인원: Monito 결과의 응시 완료 20명, 제외한 완료자 20명 (인사 파일에 없는 완료자 20명 / " +
    "신청 분야를 읽을 수 없는 완료자 0명 / 신청여부가 O가 아닌 완료자 0명).");
  assert.equal(result.todo, "올린 인사 파일이 최신인지, 그 응시자들이 인사 파일에 들어 있는지 확인하세요. 이 분야에 응시자가 없는 것이 맞다면 이 분야는 넘어가도 됩니다.");
  assert.doesNotMatch(all(result), /기록이 잘려|신청차수/);
});

test("제외 까닭이 여럿이면 0이 아닌 까닭마다 확인할 곳을 적는다", () => {
  const result = failed(`[CONVERSION_FAILED] ${zeroLine("SW(BA) 온라인", "'완료': 6", [0, 4, 2])}`);
  assert.match(result.reason, /제외한 완료자 6명 \(인사 파일에 없는 완료자 0명 \/ 신청 분야를 읽을 수 없는 완료자 4명 \/ 신청여부가 O가 아닌 완료자 2명\)\./);
  assert.equal(result.todo, "인사 파일의 신청 분야가 표준 분야 이름으로 적혀 있는지, " +
    "인사 파일의 신청여부(O·X)가 맞는지 확인하세요. 이 분야에 응시자가 없는 것이 맞다면 이 분야는 넘어가도 됩니다.");
  assert.doesNotMatch(result.todo, /최신인지/);
  const none = failed(`[CONVERSION_FAILED] ${zeroLine("PM", "'미응시': 5", [0, 0, 0])}`);
  assert.match(none.reason, /응시 완료 0명, 제외한 완료자 0명 \(/);
  assert.equal(none.todo, "선택한 회차·분야와 올린 Monito 결과 파일이 맞는지 확인하세요. 이 분야에 응시자가 없는 것이 맞다면 이 분야는 넘어가도 됩니다.");
  const noResult = failed(`[CONVERSION_FAILED] ${zeroLine("PM", "'완료': 2", [0, 0, 0]).replace("0명). 파일", "0명, 최종 점수(results) 파일에 없는 완료자 2명). 파일")}`);
  assert.match(noResult.reason, /신청여부가 O가 아닌 완료자 0명 \/ 최종 점수\(results\) 파일에 없는 완료자 2명\)\./);
  assert.match(noResult.todo, /^Monito 최종 점수\(results\) 파일에 그 응시자들이 들어 있는지 확인하세요\./);
});

test("까닭별 인원이 잘렸으면 확인된 인원만 보이고 「일부만 보입니다」를 붙인다", () => {
  const line = zeroLine("DBA(Oracle) 2차수", "'완료': 20", [20, 0, 0]);
  const cut = line.slice(0, line.indexOf("신청 분야를 읽을") + 4);
  const result = failed(`[CONVERSION_FAILED] ${cut}`);
  assert.match(result.reason, /제외한 완료자 20명 \(인사 파일에 없는 완료자 20명\)\. \(기록이 잘려 일부만 보입니다\.\)$/);
  assert.match(result.todo, /^올린 인사 파일이 최신인지/);
});

test("RunError와 서버 기록 중 덜 잘린 쪽의 숫자를 쓴다", () => {
  const result = failed(`[CONVERSION_FAILED] 변환기가 실패했습니다. [실패] SW(BA) 온라인: ${NO_PARTICIPANTS_MARK} (Monito 상태별`, `변환기가 실패했습니다. ${FULL}`);
  assert.match(result.reason, /응시 완료 12명/);
  assert.match(result.reason, /제외한 완료자 12명/);
});

test("숫자가 잘린 중간이면 쓰지 않는다", () => {
  const result = failed(`[CONVERSION_FAILED] [실패] X: ${NO_PARTICIPANTS_MARK} (Monito 상태별 인원 {'완료': 1`);
  assert.equal(result.title, "이 분야는 처리할 응시자가 없습니다");
  assert.match(result.reason, /아래 「오류 상세」/);
  assert.doesNotMatch(result.reason, /완료 \d+명|완료자 \d+명/);
  // 상태 목록이 닫혔는데 완료가 없으면 0명이다
  assert.match(failed(`[CONVERSION_FAILED] ${NO_PARTICIPANTS_MARK} (Monito 상태별 인원 {'미응시': 3}, 신청`).reason, /응시 완료 0명/);
});

test("화면 문구에는 이름·이메일·분야 원문 등 서버 기록의 글을 옮기지 않는다", () => {
  const detail = `[실패] 홍길동@no-such-domain.invalid 김철수: ${NO_PARTICIPANTS_MARK} (Monito 상태별 인원 {'완료': 2, '김영희': 1}, 신청차수가 달라 제외한 완료자 2명). 인사 파일의 신청차수가 3인지 확인해 주세요.`;
  const text = all(failed(`[CONVERSION_FAILED] ${detail}`));
  assert.doesNotMatch(text, /@|홍길동|김철수|김영희|SW\(BA\)/);
  assert.match(text, /응시 완료 2명/);
});

test("변환기 문구가 바뀌어 유형을 모르면 그 [실패] 줄의 원문 요약을 보여 준다", () => {
  const result = failed("[CONVERSION_FAILED] 변환기가 실패했습니다. [실패] SW(BA) 온라인: 대상자가 0명입니다 (Monito 완료 1명)");
  assert.equal(result.code, "CONVERSION_FAILED");
  assert.equal(result.known, true);
  assert.equal(result.title, "원본을 처리용 자료로 바꾸지 못했습니다");
  assert.equal(result.reason, "SW(BA) 온라인: 변환기 기록: 대상자가 0명입니다 (Monito 완료 1명).");
  assert.match(result.todo, /오류 상세/);
  assert.doesNotMatch(all(result), /사유가 정리돼 있지 않습니다/);
});

test("[실패] 줄이 없으면 CONVERSION_FAILED 일반 안내로 넘어간다", () => {
  const result = failed("[CONVERSION_FAILED] 변환기가 실패했습니다. [요약] 변환 0개");
  assert.equal(result.title, "원본을 처리용 자료로 바꾸지 못했습니다");
  assert.match(result.todo, /\[실패\] 줄/);
});

test("DRM이 걸린 엑셀은 파일 이름과 함께 전용 안내를 보여 준다", () => {
  const drm = "[CONVERSION_FAILED] 변환기가 실패했습니다. [실패] PM: a.xlsx: 엑셀 파일을 열 수 없습니다. 손상됐거나 암호·문서보안(DRM)이 걸려 있을 수 있습니다. 암호를 풀어 .xlsx로 다시 저장한 파일을 넣어 주세요.";
  const result = failed(drm);
  assert.equal(result.title, "원본 파일을 열 수 없습니다 (암호·문서보안 확인)");
  assert.equal(result.reason, "PM: 「a.xlsx」 파일을 열 수 없습니다. 암호·문서보안(DRM)이 걸려 있거나 손상됐을 수 있습니다.");
  assert.match(result.todo, /DRM/);
  assert.ok(knownFailureCodes().includes("CONVERSION_FAILED"));
  const label = failed(`[CONVERSION_FAILED] [실패] 인사.xlsx: ${ENCRYPTED_OFFICE_MESSAGE}`);
  assert.match(label.reason, /^「인사\.xlsx」 파일을 열 수 없습니다\. 보안\(민감도\) 레이블/);
});

test("응시자 0명 안내는 CONVERSION_FAILED에서만 쓰고 다른 코드는 그대로다", () => {
  const other = explainFailure("Failed", { error: `[NO_PARTICIPANTS] ${NO_PARTICIPANTS_MARK}` })!;
  assert.equal(other.title, "원본 데이터 값을 확인해 주세요");
  const unknown = explainFailure("Failed", { error: `[SOMETHING_NEW] ${NO_PARTICIPANTS_MARK}` })!;
  assert.equal(unknown.known, false);
  assert.equal(unknown.title, "처리가 중단됐습니다");
});

test("변환기의 응시자 0명 문구가 앱의 알아보기 문구와 맞다", () => {
  const start = crBuild.indexOf(NO_PARTICIPANTS_MARK);
  assert.ok(start > 0, "crBuild.ts의 응시자 0명 문구가 바뀌었습니다. failureReason.ts의 NO_PARTICIPANTS_MARK와 숫자 찾기를 함께 고치세요");
  const message = crBuild.slice(start, start + 900);
  // J91 · J92: 신청차수가 다른 응시 완료자는 결과 차수로 처리하므로 빼지 않는다. 남은 제외 인원은 까닭별로 따로 센다
  assert.match(message, /\(Monito 상태별 인원 \$\{pyReprCounter\(statuses\)\}, 인사 정보가 맞지 않아 제외한 완료자 \$\{skipped\.size\}명 - /);
  assert.match(message, /인사 파일에 없는 완료자 \$\{absent\}명 \/ 신청 분야를 읽을 수 없는 완료자 \$\{outsiders\.size - absent\}명 \/ /);
  assert.match(message, /신청여부가 O가 아닌 완료자 \$\{barredDone\.size\}명/);
  assert.match(message, /최종 점수\(results\) 파일에 없는 완료자 \$\{noResult\}명/);
  assert.match(message, /Monito 응시 완료자가 인사 파일에 있고 신청 분야·신청여부가 맞는지/);
  assert.doesNotMatch(message, /신청차수가 \$\{roundNumber\}인지|신청차수가 다른 완료자|신청차수가 달라 제외한/);
});

// CDX 실데이터 시험(2026-1-ERP_FI, 2026-1-ERP_SD)의 실제 기록 모양: 앞쪽에 긴 [가정]·[안내] 줄, 그 뒤 [실패], 끝에 [요약]
const PREAMBLE = "[가정] --history-date 미지정: 응시일을 이력 기준일로 쓴다\n" +
  `[안내] 입력 폴더에 결과 파일이 없는 표준 이름 ${"ERP(CO), ERP(MM), ".repeat(30)}는 건너뛰었다\n` +
  `[안내] 문항표의 열 이름을 표준 이름으로 맞췄다: ${"「문항 제목」→「문항명」, ".repeat(20)}`;
const ERP_FI = "[실패] ERP(FI): 문항 Word: Monito 문항 제목과 맞는 Set이 없습니다 (2개 Set을 비교) - Set01: Monito 열 「[점수] - 지능형 E…";
const ERP_SD = "[실패] ERP(SD): 매핑 안 된 문항 1건: ['액세스 시퀀스 배타적(Exclusive) 제어를 통한 중복 할인 차단']";
const SUMMARY = "[요약] 변환 0개, 실패 1개";
const realLog = (failure: string) => `${PREAMBLE}\n${failure}\n${SUMMARY}`;

test("CDX ERP_FI: 문항 Word Set 불일치가 제목·이유에 바로 보인다", () => {
  const detail = `변환기가 실패했습니다. ${realLog(ERP_FI)}`;
  const result = failed(`[CONVERSION_FAILED] ${detail}`, detail);
  assert.equal(result.title, "문항 Word의 문항 제목이 Monito 결과와 맞지 않습니다");
  assert.equal(result.reason, "ERP(FI): 문항 Word의 문항 제목이 Monito 결과와 맞지 않습니다 (올린 문항 Word 2개 Set을 모두 비교).");
  assert.match(result.todo, /이 회차·분야에 맞는 문항 Word를 올렸는지/);
});

test("CDX ERP_SD: 매핑 안 된 문항의 개수와 제목이 이유에 바로 보인다", () => {
  const detail = `변환기가 실패했습니다. ${realLog(ERP_SD)}`;
  const result = failed(`[CONVERSION_FAILED] ${detail}`, detail);
  assert.equal(result.title, "문항표에 없는 문항이 있습니다");
  assert.equal(result.reason, "ERP(SD): Monito 결과에 있는 문항 1개가 문항표에 없습니다: 「액세스 시퀀스 배타적(Exclusive) 제어를 통한 중복 할인 차단」.");
  assert.match(result.todo, /문항표.*문항 Word에 해당 문항을 추가/);
});

test("[실패] 줄이 여럿이면 분야별로 한 줄씩 모두 보여 주고 차수 묶음 줄은 뺀다", () => {
  const detail = `변환기가 실패했습니다. ${PREAMBLE}\n${ERP_FI}\n${ERP_SD}\n[실패] 변환하지 못한 차수 2개(ERP(FI), ERP(SD))\n${SUMMARY}`;
  const result = failed(`[CONVERSION_FAILED] ${detail}`);
  assert.equal(result.title, "원본을 처리용 자료로 바꾸지 못했습니다 (원인 2건)");
  const lines = result.reason.split("\n");
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^· ERP\(FI\): 문항 Word의 문항 제목이/);
  assert.match(lines[1], /^· ERP\(SD\): Monito 결과에 있는 문항 1개가/);
  assert.match(result.todo, /문항 Word를 올렸는지.*문항표/);
  const twoUnmapped = failed(`[CONVERSION_FAILED] ${ERP_SD}\n[실패] ERP(FI): 매핑 안 된 문항 2건: ['가', '나']\n${SUMMARY}`);
  assert.equal(twoUnmapped.title, "문항표에 없는 문항이 있습니다");
});

test("매핑 목록이 저장 길이에서 잘렸으면 「일부만 보입니다」를 붙이고, 많으면 5개만 보여 준다", () => {
  const cut = failed("[CONVERSION_FAILED] [실패] ERP(SD): 매핑 안 된 문항 3건: ['가 문항', '나 문항', '다 문");
  assert.equal(cut.reason, "ERP(SD): Monito 결과에 있는 문항 3개가 문항표에 없습니다: 「가 문항」, 「나 문항」 외 1개. (기록이 잘려 일부만 보입니다.)");
  const many = failed(`[CONVERSION_FAILED] [실패] ERP(SD): 매핑 안 된 문항 7건: [${["1", "2", "3", "4", "5", "6", "7"].map(n => `'문항${n}'`).join(", ")}]`);
  assert.match(many.reason, /「문항5」 외 2개\.$/);
  assert.doesNotMatch(many.reason, /문항6|일부만/);
  const rawCut = failed("[CONVERSION_FAILED] [실패] ERP(SD): 처음 보는 문제가 있어 중간에서 잘린 기");
  assert.match(rawCut.reason, /변환기 기록: 처음 보는 문제가 있어 중간에서 잘린 기\. \(기록이 잘려 일부만 보입니다\.\)$/);
});

test("모르는 [실패] 줄의 원문 요약에서 메일 주소와 이름은 가리고 파일명은 둔다", () => {
  const result = failed("[CONVERSION_FAILED] [실패] PM: 인사.xlsx 12행 hong.gd@no-such-domain.invalid 이름: 홍길동 의 응시일이 비었습니다. 가***@no-such-domain.invalid 도 확인하세요.");
  assert.doesNotMatch(all(result), /@|홍길동/);
  assert.match(result.reason, /^PM: 변환기 기록: 인사\.xlsx 12행 \(메일 주소\) 이름: \(가림\) 의 응시일이 비었습니다\. \(메일 주소\) 도 확인하세요\.$/);
});

test("변환기의 Set 불일치·매핑 안 된 문항 문구가 앱의 알아보기 문구와 맞다", () => {
  assert.ok(crSources.includes("Monito 문항 제목과 맞는 Set이 없습니다 ("), "crSources.ts의 Set 불일치 문구가 바뀌었습니다. failureReason.ts causeOf를 함께 고치세요");
  assert.ok(crSources.includes("개 Set을 비교)"));
  assert.match(crBuild, /매핑 안 된 문항 \$\{[^}]+\}건: \$\{/);
});

test("failureFirstLog: 앞쪽 [가정]·[안내] 줄이 길어도 [실패] 줄을 먼저 온전히 남긴다", () => {
  const log = `${PREAMBLE}\n${"[안내] 긴 줄 ".repeat(200)}\n${ERP_SD}\n${SUMMARY}`;
  const kept = failureFirstLog(log);
  assert.ok(kept.startsWith(ERP_SD), kept.slice(0, 80));
  assert.ok(kept.endsWith(SUMMARY));
  assert.ok(Array.from(kept).length <= FAILURE_LOG_LIMIT);
  // 옛 방식(끝 900자)은 [실패] 줄이 남지 않던 모양이다
  const preambleOnly = `${PREAMBLE}\n${ERP_SD}\n${"[안내] 뒤에 붙은 긴 줄 ".repeat(100)}`;
  assert.ok(!preambleOnly.slice(-900).includes("[실패]"));
  assert.ok(failureFirstLog(preambleOnly).startsWith(ERP_SD));
});

test("failureFirstLog: 너무 긴 [실패] 줄은 줄마다 600자에서 「…」로 자르고 전체 한도를 지킨다", () => {
  const long = `[실패] ERP(SD): 매핑 안 된 문항 400건: [${Array.from({ length: 400 }, (_, i) => `'문항${i}'`).join(", ")}]`;
  const kept = failureFirstLog(`${PREAMBLE}\n${long}\n${long.replace("ERP(SD)", "ERP(FI)")}\n${long.replace("ERP(SD)", "ERP(MM)")}\n${long.replace("ERP(SD)", "ERP(CO)")}`);
  const lines = kept.split("\n");
  assert.ok(lines.slice(0, 2).every(line => line.startsWith("[실패]") && line.endsWith("…") && Array.from(line).length === 600));
  assert.ok(Array.from(kept).length <= FAILURE_LOG_LIMIT);
  assert.ok(kept.endsWith("…"));
  const shown = failed(`[CONVERSION_FAILED] ${failureFirstLog(`${PREAMBLE}\n${long}`)}`);
  assert.match(shown.reason, /문항 400개가 문항표에 없습니다: 「문항0」.*「문항4」 외 395개\. \(기록이 잘려 일부만 보입니다\.\)$/);
});

test("failureFirstLog: [실패] 줄이 없으면 예전처럼 끝 900자를 쓴다", () => {
  const log = `${PREAMBLE}\n${SUMMARY}`;
  assert.ok(failureFirstLog(log).endsWith(SUMMARY));
  assert.ok(Array.from(failureFirstLog(log)).length <= 900);
});
