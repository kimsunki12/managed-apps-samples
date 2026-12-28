import { test } from "node:test";
import assert from "node:assert/strict";
import definitions from "../src/data/coreSkillDefinitions.json" with { type: "json" };
import { CORE_SKILLS, CORE_SKILL_SOURCE, SKILL_DISPLAY_ORDER, checkCoreSkillDefinitions, coreSkillSet } from "../src/domain/coreSkills.ts";
import type { CoreSkillDefinitions } from "../src/domain/coreSkills.ts";
import { STD_FIELD_ORDER } from "../src/domain/fields.ts";

const real = definitions as CoreSkillDefinitions;
const nameKey = (name: string) => name.replace(/\s+/g, "").toLowerCase();

// 정의 파일 「개요」 시트의 응시 분야별 핵심스킬 개수(공통 + 택1 옵션 1개). 정의 파일이 바뀌어 JSON을 다시 만들면 여기도 갱신한다
const EXPECTED_COUNTS: Record<string, number> = {
  "SW(WEB)": 5, "SW(APP)": 5, "SW(BA)": 5, PM: 4,
  "ERP(FI)": 3, "ERP(CO)": 3, "ERP(MM)": 3, "ERP(SD)": 3, "ERP(PP)": 3,
  "Security(네트워크/클라우드)": 7, "Security(보안진단/침투테스트)": 7, "Security(PC/서버/내부정보)": 7, "Security(개인정보/컴플라이언스)": 7,
  QA: 7, TA: 6, AA: 4, "DBA(Oracle)": 5, "DBA(MSSQL)": 5, DA: 4,
  "AI(언어)": 5, "AI(비전)": 5, "AI(MLOps)": 5, DS: 4, DE: 4, Infra: 6, Cloud: 5, "N/W": 5,
};

// 택1(선택형) 분야: 정의 분야 → 그 옵션을 하나씩 고르는 응시 분야(표준명)
const CHOICE_GROUPS: { field: string; std: string[]; kind: "skill" | "row"; group: string | null; common: number }[] = [
  { field: "SW(SE)", std: ["SW(WEB)", "SW(APP)"], kind: "row", group: "개발자", common: 4 },
  { field: "Security", std: ["Security(네트워크/클라우드)", "Security(보안진단/침투테스트)", "Security(PC/서버/내부정보)", "Security(개인정보/컴플라이언스)"], kind: "skill", group: null, common: 6 },
  { field: "AI", std: ["AI(언어)", "AI(비전)", "AI(MLOps)"], kind: "row", group: "언어, 비전, MLOps", common: 4 },
  { field: "ERP", std: ["ERP(FI)", "ERP(CO)", "ERP(MM)", "ERP(SD)", "ERP(PP)"], kind: "skill", group: null, common: 2 },
  { field: "DB", std: ["DBA(Oracle)", "DBA(MSSQL)"], kind: "row", group: "운영관리", common: 4 },
];

function problemsAfter(mutate: (data: CoreSkillDefinitions) => void): string[] {
  const data = structuredClone(real);
  mutate(data);
  return checkCoreSkillDefinitions(data, STD_FIELD_ORDER);
}

test("표준 분야명 27개가 모두 있고 앱의 표준 순서와 같다", () => {
  assert.equal(STD_FIELD_ORDER.length, 27);
  assert.deepEqual(Object.keys(CORE_SKILLS), STD_FIELD_ORDER);
});

test("핵심스킬명은 비어 있지 않고 앞뒤 공백이 없으며 분야 안에서 중복이 없다", () => {
  for (const [std, skills] of Object.entries(CORE_SKILLS)) {
    assert.ok(skills.length > 0, `${std}의 핵심스킬이 비어 있다`);
    for (const name of skills) {
      assert.equal(typeof name, "string");
      assert.notEqual(name.trim(), "", `${std}에 이름이 빈 핵심스킬이 있다`);
      assert.equal(name, name.trim(), `${std}의 「${name}」에 앞뒤 공백이 있다`);
    }
    assert.equal(new Set(skills.map(nameKey)).size, skills.length, `${std}에 중복된 핵심스킬이 있다`);
  }
});

test("PM은 4개, SW(BA)는 5개다(정의 파일 개요 시트 기준)", () => {
  assert.equal(CORE_SKILLS["PM"].length, 4);
  assert.equal(CORE_SKILLS["SW(BA)"].length, 5);
  assert.equal(real.definitionFields["PM"].declaredTotal, 4);
  assert.equal(real.definitionFields["SW(BA)"].declaredTotal, 5);
  assert.deepEqual(CORE_SKILLS["PM"], ["프로젝트 관리 영역", "최신 프로젝트 수행방법론", "제안 역량", "AX 역량"]);
  assert.equal(CORE_SKILLS["SW(BA)"][0], "업무 컨설팅 및 사업화 전략 수립");
});

test("분야별 핵심스킬 개수가 정의 파일 개요 시트와 같다", () => {
  assert.deepEqual(Object.keys(EXPECTED_COUNTS), STD_FIELD_ORDER);
  for (const std of STD_FIELD_ORDER) {
    assert.equal(CORE_SKILLS[std].length, EXPECTED_COUNTS[std], `${std} 핵심스킬 개수`);
  }
});

test("택1 분야는 공통 스킬 + 선택 옵션 1개 구조이고 옵션은 응시 분야마다 하나씩 대응한다", () => {
  for (const group of CHOICE_GROUPS) {
    const sets = group.std.map((std) => {
      const set = coreSkillSet(std);
      assert.ok(set, `${std}의 핵심스킬 구조가 없다`);
      return set;
    });
    const choice = real.definitionFields[group.field].choice;
    assert.ok(choice, `${group.field}에 택1 정보가 없다`);
    assert.equal(choice.kind, group.kind, `${group.field} 택1 단위`);
    assert.equal(choice.group, group.kind === "row" ? group.group : null, `${group.field} 택1 묶음 이름`);
    assert.equal(choice.options.length, group.std.length, `${group.field} 옵션 수`);

    const picked: string[] = [];
    for (const set of sets) {
      assert.equal(set.definitionField, group.field);
      assert.deepEqual(set.choice, choice);
      assert.ok(set.option !== null && choice.options.includes(set.option), `${set.stdField}의 옵션`);
      assert.equal(set.commonSkills.length, group.common, `${set.stdField} 공통 스킬 수`);
      assert.deepEqual(set.commonSkills, sets[0].commonSkills, `${set.stdField}의 공통 스킬이 같은 분야의 다른 응시 분야와 다르다`);
      assert.equal(set.skills.length, group.common + 1, `${set.stdField} 전체 스킬 수`);
      assert.deepEqual(set.skills.filter((name) => name !== set.option), set.commonSkills, `${set.stdField}는 공통 스킬 + 옵션 1개여야 한다`);
      assert.ok(set.skills.includes(set.option as string));
      assert.ok(
        choice.options.filter((option) => option !== set.option).every((option) => !set.skills.includes(option)),
        `${set.stdField}에 다른 옵션이 섞여 있다`,
      );
      picked.push(set.option as string);
    }
    assert.deepEqual([...picked].sort(), [...choice.options].sort(), `${group.field} 옵션이 응시 분야에 하나씩 대응하지 않는다`);
  }
});

test("택1 분야는 5개, 옵션은 모두 16가지다", () => {
  const choices = Object.entries(real.definitionFields).filter(([, def]) => def.choice !== null);
  assert.deepEqual(choices.map(([field]) => field), CHOICE_GROUPS.map((group) => group.field));
  assert.equal(choices.reduce((sum, [, def]) => sum + (def.choice?.options.length ?? 0), 0), 16);
});

test("택1이 없는 분야는 옵션·택1 정보가 없고 모든 스킬이 공통이다", () => {
  const choiceStd = new Set(CHOICE_GROUPS.flatMap((group) => group.std));
  const plain = STD_FIELD_ORDER.filter((std) => !choiceStd.has(std));
  assert.equal(plain.length, 27 - 16);
  for (const std of plain) {
    const set = coreSkillSet(std);
    assert.ok(set);
    assert.equal(set.option, null, std);
    assert.equal(set.choice, null, std);
    assert.deepEqual(set.skills, set.commonSkills, std);
  }
});

test("coreSkillSet은 복사본을 돌려주고 모르는 이름은 undefined다", () => {
  const first = coreSkillSet("PM");
  assert.ok(first);
  first.skills.push("끼워 넣은 스킬");
  first.commonSkills.length = 0;
  assert.deepEqual(coreSkillSet("PM")?.skills, CORE_SKILLS["PM"]);
  assert.equal(coreSkillSet("PM")?.commonSkills.length, 4);

  const ai = coreSkillSet("AI(언어)");
  assert.ok(ai?.choice);
  ai.choice.options.length = 0;
  assert.equal(coreSkillSet("AI(언어)")?.choice?.options.length, 3);

  assert.equal(coreSkillSet("없는 분야"), undefined);
  assert.equal(coreSkillSet("SW"), undefined);
});

test("현재 정의 JSON은 점검을 통과한다", () => {
  assert.deepEqual(checkCoreSkillDefinitions(real, STD_FIELD_ORDER), []);
});

test("정의 JSON이 어긋나면 점검이 한국어로 알려 준다", () => {
  const missing = problemsAfter((data) => { delete data.standardFields["PM"]; });
  assert.ok(missing.some((p) => p.includes("표준 분야 「PM」가 없습니다")), missing.join("\n"));

  const extra = problemsAfter((data) => { data.standardFields["SW"] = structuredClone(data.standardFields["PM"]); });
  assert.ok(extra.some((p) => p.includes("표준 분야명이 아닌 「SW」")), extra.join("\n"));

  const blank = problemsAfter((data) => { data.standardFields["PM"].skills[1] = "  "; });
  assert.ok(blank.some((p) => p.includes("이름이 빈 핵심스킬")), blank.join("\n"));

  const duplicated = problemsAfter((data) => { data.standardFields["PM"].skills[1] = `${data.standardFields["PM"].skills[0]} `; });
  assert.ok(duplicated.some((p) => p.includes("두 번 들어 있습니다")), duplicated.join("\n"));

  const emptyList = problemsAfter((data) => { data.standardFields["PM"].skills = []; });
  assert.ok(emptyList.some((p) => p.includes("「PM」의 핵심스킬이 비어 있습니다")), emptyList.join("\n"));

  const total = problemsAfter((data) => { data.definitionFields["PM"].declaredTotal = 5; });
  assert.ok(total.some((p) => p.includes("개요 시트의 개수는 5개")), total.join("\n"));

  const unknownField = problemsAfter((data) => { data.standardFields["PM"].field = "PM2"; });
  assert.ok(unknownField.some((p) => p.includes("정의 분야 「PM2」가 없습니다")), unknownField.join("\n"));

  const optionOnPlain = problemsAfter((data) => { data.standardFields["PM"].option = "옵션"; });
  assert.ok(optionOnPlain.some((p) => p.includes("택1이 없는 분야인데 옵션")), optionOnPlain.join("\n"));
});

test("택1 옵션이 어긋나면 점검이 알려 준다", () => {
  const unknownOption = problemsAfter((data) => { data.standardFields["AI(언어)"].option = "없는 옵션"; });
  assert.ok(unknownOption.some((p) => p.includes("택1 옵션 「없는 옵션」")), unknownOption.join("\n"));

  const sameOption = problemsAfter((data) => {
    data.standardFields["AI(비전)"].option = data.standardFields["AI(언어)"].option;
    data.standardFields["AI(비전)"].skills = [...data.standardFields["AI(언어)"].skills];
  });
  assert.ok(sameOption.some((p) => p.includes("하나씩 대응하지 않습니다")), sameOption.join("\n"));

  const mixed = problemsAfter((data) => {
    const entry = data.standardFields["ERP(FI)"];
    entry.skills = [...entry.skills.slice(0, 2), data.standardFields["ERP(CO)"].option as string];
  });
  assert.ok(mixed.some((p) => p.includes("공통 스킬 + 선택 옵션 1개")), mixed.join("\n"));
});

test("JSON에는 이메일 주소와 내 PC 경로가 없고 출처는 파일 이름만이다", () => {
  const text = JSON.stringify(definitions);
  assert.doesNotMatch(text, /@/);
  assert.doesNotMatch(text, /[A-Za-z]:\\/);
  assert.doesNotMatch(text, /\/Users\/|\/home\//);
  assert.ok(CORE_SKILL_SOURCE.endsWith(".xlsx"));
  assert.doesNotMatch(CORE_SKILL_SOURCE, /[\\/]/);
});

test("ERP 모듈명은 12/2 정의 파일의 새 이름이다 (J113, Contoso 12/2 메일 2번)", () => {
  assert.deepEqual(real.definitionFields["ERP"].choice?.options, ["FI (재무회계)", "CO (관리회계)", "MM (구매관리)", "SD (영업관리)", "PP (생산관리)"]);
  assert.equal(coreSkillSet("ERP(MM)")?.option, "MM (구매관리)");
  assert.doesNotMatch(JSON.stringify(definitions), /Materials Management|자재관리/);
});

// J113 (Contoso 12/2 메일 1번): 매핑 판정 분야는 대시보드 축 순서에 매핑 C열 표시명까지 정의 파일 행 순서로 둔다
const MAPPING_FIELDS = ["SW(BA)", "PM", "ERP(FI)", "ERP(CO)", "ERP(MM)", "ERP(SD)", "ERP(PP)", "DA"];

test("매핑 판정 분야만 mappingSkills가 있고 핵심스킬명을 모두 담는다", () => {
  assert.ok(real.mappingSource?.endsWith(".xlsx"));
  assert.doesNotMatch(real.mappingSource ?? "", /[\\/]/);
  assert.deepEqual(STD_FIELD_ORDER.filter((std) => real.standardFields[std].mappingSkills), MAPPING_FIELDS);
  for (const std of STD_FIELD_ORDER) {
    const order = SKILL_DISPLAY_ORDER[std];
    if (!MAPPING_FIELDS.includes(std)) {
      assert.deepEqual(order, CORE_SKILLS[std], std);
      continue;
    }
    assert.ok(CORE_SKILLS[std].every((name) => order.includes(name)), `${std}의 표시 순서에 핵심스킬명이 빠졌다`);
    assert.ok(order.length > CORE_SKILLS[std].length, `${std}의 표시 순서에 매핑 표시명이 없다`);
  }
  assert.deepEqual(SKILL_DISPLAY_ORDER["PM"], [
    "프로젝트 관리 영역", "프로젝트 관리 방법", "프로젝트 법제도", "최신 프로젝트 수행방법론", "애자일 방법론", "제안 역량", "AX 역량", "생성형 AI 기본 이해",
  ]);
  assert.deepEqual(SKILL_DISPLAY_ORDER["DA"], [
    "데이터베이스", "DBMS", "데이터아키텍처", "데이터표준화", "논리데이터 모델링", "물리데이터 모델링", "AI,빅데이터", "AX 역량",
  ]);
  assert.equal(SKILL_DISPLAY_ORDER["ERP(SD)"].length, 10);
  assert.equal(SKILL_DISPLAY_ORDER["ERP(SD)"][6], "SD (영업관리)");
  assert.ok(!SKILL_DISPLAY_ORDER["ERP(SD)"].includes("FI (재무회계)"));
});

test("mappingSkills가 어긋나면 점검이 알려 준다", () => {
  const blank = problemsAfter((data) => { (data.standardFields["PM"].mappingSkills as string[])[1] = " "; });
  assert.ok(blank.some((p) => p.includes("「PM」의 매핑 스킬 순서에 이름이 빈 항목")), blank.join("\n"));

  const duplicated = problemsAfter((data) => { (data.standardFields["DA"].mappingSkills as string[]).push("DBMS"); });
  assert.ok(duplicated.some((p) => p.includes("「DA」의 매핑 스킬 순서에 「DBMS」이 두 번")), duplicated.join("\n"));

  const absent = problemsAfter((data) => {
    data.standardFields["PM"].mappingSkills = (data.standardFields["PM"].mappingSkills as string[]).filter((name) => name !== "제안 역량");
  });
  assert.ok(absent.some((p) => p.includes("「PM」의 매핑 스킬 순서에 핵심스킬 「제안 역량」")), absent.join("\n"));

  assert.deepEqual(problemsAfter((data) => { delete data.standardFields["PM"].mappingSkills; }), []);
});

test("경고 요약의 건수는 경고 목록과 같고 10자 초과 경고는 이름의 글자 수와 맞는다", () => {
  const counts: Record<string, number> = {};
  for (const warning of real.warnings.messages) counts[warning.code] = (counts[warning.code] ?? 0) + 1;
  assert.deepEqual(real.warnings.counts, counts);

  assert.equal(real.labelMaxChars, 10);
  const tooLong = new Set<string>();
  for (const entry of Object.values(real.standardFields)) {
    for (const name of entry.skills) {
      if ([...name.replace(/\s+/g, "")].length > real.labelMaxChars) tooLong.add(`${entry.field}|${name}`);
    }
  }
  assert.equal(tooLong.size, real.warnings.counts["LABEL_TOO_LONG"] ?? 0);
});
