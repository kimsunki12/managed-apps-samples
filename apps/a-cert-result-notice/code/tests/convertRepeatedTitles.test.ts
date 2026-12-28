// 같은 제목 문항과 쉼표만 다른 제목(결정기록 J79). 11/3 ERP(FI) Set01 15·16번은 제목이 둘 다 「SAP S/4 HANA CLOUD 문제 유형 단답형」이고,
// ERP(FI) Set02 매핑의 「시스템 전환/보안, SAP BTP …」는 Monito 열 이름(원본은 줄바꿈)에 쉼표가 없다. 제목 · 스킬 외의 값은 모두 가상 값이다.
// backend/test_convert_real_inputs.py의 같은 이름 시험과 짝이다.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  matchTitle, matchTitles, numberRepeatedTitles, parseMapping, rowsOf, scoreColumnsOf, titleKey, withoutTypeTail, type Question,
} from "../src/engine/convert/crSources.ts";
import { ConversionError } from "../src/engine/convert/errors.ts";
import type { Cell } from "../src/engine/convert/pyvalue.ts";
import { spreadsheetBytes } from "../src/engine/convert/xlsxWrite.ts";
import type { SourceFile } from "../src/engine/convert/types.ts";

const SAME = "SAP S/4 HANA CLOUD 문제 유형 단답형";

function workbook(name: string, sheets: Array<[string, Cell[][]]>, extras?: SourceFile[]): SourceFile {
  const file: SourceFile = { name, serverRelativePath: "/unit/" + name, bytes: spreadsheetBytes(sheets, "unit", 2026, "fictional-demo-only", 1, null) };
  return extras ? { ...file, extras } : file;
}

const question = (title: string): Question => ({ title, label: "문제", max: 5 });

test("matchTitles: 제목이 같은 문항은 같은 제목 안의 순서로 잇는다 (J79)", () => {
  const titles = ["회계 문항", SAME, SAME, "서술 문항"];
  assert.deepEqual(matchTitles(["SAP S/4 HANA CLOUD", "SAP S/4 HANA CLOUD"], titles), [1, 2]);
  assert.deepEqual(matchTitles(titles, titles), [0, 1, 2, 3]);
  assert.deepEqual(matchTitles(["같은 제목", "같은 제목"], ["다른 제목", "같은 제목"]), [1, 1], "후보가 모자라면 마지막 후보");
  assert.equal(matchTitle("SAP S/4 HANA CLOUD", titles), SAME);
});

test("matchTitles: 쉼표 · 공백 차이는 맞는 제목이 하나일 때만 잇는다 (J79)", () => {
  const titles = ["시스템 전환/보안, SAP BTP 문제 유형 선다형", "ERP의 목적/특징, 비즈니스 프로세스 기반 구조 문제 유형 선다형",
    "비즈니스 프로세스 기반 구조, SAP ERP AX 문제 유형 선다형"];
  assert.deepEqual(matchTitles(["시스템 전환/보안 SAP BTP", "ERP의 목적/특징 비즈니스 프로세스 기반 구조", "비즈니스 프로세스 기반 구조, SAP ERP AX"], titles), [0, 1, 2]);
  assert.deepEqual(matchTitles(["시스템 전환/보안 SAP BTP 문제 유형 선다형"], titles), [0], "Word에 쉼표가 없어도 잇는다");
  assert.equal(titleKey(" 시스템 전환/보안, SAP BTP "), "시스템전환보안SAPBTP");
  assert.deepEqual(matchTitles(["A B"], ["A, B 하나", "A/B 둘"]), [null], "구두점을 빼고 둘 이상이 맞으면 잇지 않는다");
  assert.deepEqual(matchTitles(["A B"], ["A, B", "A B"]), [1], "정확히 맞는 제목이 있으면 그것을 쓴다");
  assert.deepEqual(matchTitles([", "], ["가", "나"]), [null], "구두점만 있는 제목은 보조 비교로 잇지 않는다");
  assert.equal(matchTitle("데이터", ["데이터 반정규화", "데이터 품질 오류 조치"]), null, "앞부분 일치가 둘이면 예전처럼 잇지 않는다");
});

test("matchTitles: Word 제목은 매핑 제목에서 「문제 유형」 꼬리를 뗀 것과 같으면 잇는다 (J79)", () => {
  // 11/3 ERP(FI) Set01: Word 「지능형 ERP」의 매핑 후보는 「지능형 ERP …」로 시작하는 두 행이라 앞부분 일치로는 갈린다
  const mapping = ["지능형 ERP(RAP 이벤트 발행) 문제 유형 선다형", "지능형 ERP 문제 유형 선다형", SAME, SAME];
  assert.deepEqual(matchTitles(["지능형 ERP(RAP 이벤트 발행)", "지능형 ERP", "SAP S/4 HANA CLOUD", "SAP S/4 HANA CLOUD"], mapping), [0, 1, 2, 3]);
  assert.deepEqual(matchTitles(["지능형, ERP"], mapping), [1], "쉼표 · 공백만 다른 Word 제목도 꼬리를 뗀 제목으로 하나만 맞으면 잇는다");
  assert.equal(withoutTypeTail("지능형 ERP 문제 유형 선다형(복수정답)"), "지능형 ERP");
  assert.equal(withoutTypeTail("지능형 ERP"), "", "꼬리가 없으면 빈 글자");
  assert.deepEqual(matchTitles(["지능형 ERP"], ["지능형 ERP(RAP 이벤트 발행) 문제 유형 선다형", "지능형 ERP 운영 문제 유형 선다형"]), [null],
    "꼬리를 떼도 같은 제목이 없으면 예전처럼 앞부분 일치가 갈려 잇지 않는다");
  assert.deepEqual(matchTitles(["지능형"], ["지능형 ERP 문제 유형 선다형"]), [0], "앞부분 일치로 하나만 맞던 제목은 그대로 잇는다");
});

test("scoreColumnsOf: 같은 이름의 Monito 점수 열을 각각 다른 문항에 잇는다 (J79)", () => {
  const header = ["이메일", "상태", "[점수] - 회계 문항", "[점수] - SAP S/4 HANA CLOUD", "[점수] - SAP S/4 HANA CLOUD", "[점수] - 서술 문항"];
  const titles = ["회계 문항", SAME, SAME, "서술 문항"];
  assert.deepEqual(scoreColumnsOf(header, titles, "ERP(FI)"), [[2, 0], [3, 1], [4, 2], [5, 3]]);
  assert.throws(() => scoreColumnsOf(header, ["회계 문항", SAME, "서술 문항"], "ERP(FI)"),
    (error: unknown) => error instanceof ConversionError && error.message.includes(`겹침: ['${SAME}']`));
  assert.throws(() => scoreColumnsOf([...header.slice(0, 4), ...header.slice(5)], titles, "ERP(FI)"),
    (error: unknown) => error instanceof ConversionError && error.message.includes(`점수 열 없음: ['${SAME}']`));
});

test("numberRepeatedTitles: 같은 제목 문항에 문항 순서대로 (1) · (2)를 붙인다 (J79)", () => {
  const questions = ["가", "같은 제목", "나", "같은 제목"].map(question);
  assert.deepEqual(numberRepeatedTitles(questions, "ERP(FI)"), [["같은 제목", 2]]);
  assert.deepEqual(questions.map((item) => item.title), ["가", "같은 제목 (1)", "나", "같은 제목 (2)"]);
  assert.deepEqual(numberRepeatedTitles(["가", "나"].map(question), "ERP(FI)"), []);
  assert.throws(() => numberRepeatedTitles(["같은 제목", "같은 제목", "같은 제목 (1)"].map(question), "ERP(FI)"),
    (error: unknown) => error instanceof ConversionError && error.message.includes("겹칩니다"));
});

test("parseMapping: 제목이 같은 매핑 행을 모두 시트 순서로 남긴다 (J79)", () => {
  const mapping = workbook("mapping.xlsx", [["ERP(FI)_Set01", [
    ["문항번호", "문제제목", "표준핵심스킬"], [1, "회계 문항", "스킬 가"], [2, "같은 제목", "스킬 나"], [3, "같은 제목", "스킬 다"], ["예비 1", "예비", "스킬 라"],
  ]]]);
  assert.deepEqual(parseMapping(mapping, "ERP(FI)_Set01"), [["회계 문항", "스킬 가"], ["같은 제목", "스킬 나"], ["같은 제목", "스킬 다"]]);
});

test("rowsOf: 함께 읽는 결과 파일의 같은 이름 열은 k번째끼리 맞춘다 (J79)", () => {
  const extra = workbook("extra.xlsx", [["Sheet1", [
    ["[점수] - 같은 제목", "이메일", "[점수] - 같은 제목", "상태"],
    [11, "extra@example.com", 12, "완료"],
  ]]]);
  const main = workbook("main.xlsx", [["Sheet1", [
    ["이메일", "상태", "[점수] - 같은 제목", "[점수] - 같은 제목"],
    ["main@example.com", "완료", 1, 2],
  ]]], [extra]);
  const [header, rows] = rowsOf(main);
  assert.deepEqual(header, ["이메일", "상태", "[점수] - 같은 제목", "[점수] - 같은 제목"]);
  assert.deepEqual(rows, [["main@example.com", "완료", 1, 2], ["extra@example.com", "완료", 11, 12]]);
});
