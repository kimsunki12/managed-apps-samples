// 기술분야별 핵심스킬 (방사형 축 이름)
// 출처: 「기술분야별 핵심스킬 정의」 xlsx(Contoso 제공). 직접 고치지 않고 아래 JSON을 다시 만든다
//   python backend/export_core_skill_definitions.py "<정의 xlsx 경로>" --mapping "<문항_핵심스킬매핑 xlsx 경로>"   →   src/data/coreSkillDefinitions.json
// 특화영역이 있는 분야(SW(SE)·Security·AI·ERP·DB)는 공통 스킬 + 택1 옵션 1개다. 표준명 27개 단위로 펼쳐져 있고 순서는 정의 파일의 「개요」 시트 순서다
// 결과지·대시보드에 들어가는 실제 축은 문항 매핑으로 정한다. 문항이 없는 스킬은 축에서 뺀다(10-22 확정)
import definitions from "../data/coreSkillDefinitions.json" with { type: "json" };
import { STD_FIELD_ORDER } from "./fields.ts";

/** 정의 파일의 택1(선택형) 구조. kind "skill": 옵션이 핵심스킬 하나(Security·ERP), "row": 한 핵심스킬 안의 선택 행(SW(SE)·AI·DB) */
export interface CoreSkillChoice {
  kind: "skill" | "row";
  group: string | null;
  options: string[];
}

interface StandardFieldEntry {
  field: string;
  option: string | null;
  skills: string[];
  /** J113 매핑 판정 분야만: 정의 파일 행 순서의 핵심스킬명 전부 + 매핑 C열에 쓰인 구성요소 표시명 (대시보드 축 표시 순서) */
  mappingSkills?: string[];
}

interface DefinitionFieldEntry {
  declaredTotal: number;
  commonSkills: string[];
  choice: CoreSkillChoice | null;
}

export interface CoreSkillDefinitions {
  schemaVersion: string;
  source: string;
  /** mappingSkills를 만든 문항-핵심스킬 매핑 파일 이름 */
  mappingSource?: string;
  labelMaxChars: number;
  standardFields: Record<string, StandardFieldEntry>;
  definitionFields: Record<string, DefinitionFieldEntry>;
  warnings: { counts: Record<string, number>; messages: { code: string; message: string }[] };
}

/** 응시 분야(표준명) 하나가 실제로 보는 핵심스킬 */
export interface CoreSkillSet {
  stdField: string;
  /** 정의 파일의 분야명(예: ERP(FI)의 ERP, DBA(Oracle)의 DB) */
  definitionField: string;
  /** 공통 스킬 + 고른 옵션 1개 (방사형 축 후보 전체) */
  skills: string[];
  commonSkills: string[];
  /** 택1 분야에서 이 응시 분야가 고른 옵션 스킬명. 택1이 없는 분야는 null */
  option: string | null;
  choice: CoreSkillChoice | null;
}

const DEFINITIONS = definitions as CoreSkillDefinitions;

/** 공백만 다른 이름을 같은 이름으로 본다 */
function nameKey(name: string): string {
  return name.replace(/\s+/g, "").toLowerCase();
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

/** 정의 JSON의 내부 모순을 찾아 한국어 문장 목록으로 돌려준다(없으면 빈 배열). 읽는 시점에 한 번, 테스트에서도 쓴다 */
export function checkCoreSkillDefinitions(data: CoreSkillDefinitions, expectedFields: readonly string[]): string[] {
  const problems: string[] = [];
  const standard = data.standardFields ?? {};
  const definition = data.definitionFields ?? {};

  for (const std of expectedFields) {
    if (!(std in standard)) problems.push(`표준 분야 「${std}」가 없습니다.`);
  }
  for (const std of Object.keys(standard)) {
    if (!expectedFields.includes(std)) problems.push(`앱의 표준 분야명이 아닌 「${std}」가 있습니다.`);
  }

  const chosen = new Map<string, string[]>();
  for (const [std, entry] of Object.entries(standard)) {
    const skills = entry.skills ?? [];
    if (skills.length === 0) problems.push(`「${std}」의 핵심스킬이 비어 있습니다.`);
    const seen = new Set<string>();
    for (const name of skills) {
      if (typeof name !== "string" || name.trim() === "") {
        problems.push(`「${std}」에 이름이 빈 핵심스킬이 있습니다.`);
        continue;
      }
      if (seen.has(nameKey(name))) problems.push(`「${std}」에 같은 핵심스킬 「${name}」이 두 번 들어 있습니다.`);
      seen.add(nameKey(name));
    }
    if (entry.mappingSkills !== undefined) {
      const ordered = new Set<string>();
      for (const name of entry.mappingSkills) {
        if (typeof name !== "string" || name.trim() === "") {
          problems.push(`「${std}」의 매핑 스킬 순서에 이름이 빈 항목이 있습니다.`);
          continue;
        }
        if (ordered.has(nameKey(name))) problems.push(`「${std}」의 매핑 스킬 순서에 「${name}」이 두 번 들어 있습니다.`);
        ordered.add(nameKey(name));
      }
      const absent = skills.filter((name) => typeof name === "string" && !ordered.has(nameKey(name)));
      if (absent.length > 0) problems.push(`「${std}」의 매핑 스킬 순서에 핵심스킬 ${absent.map((name) => `「${name}」`).join(", ")}이(가) 없습니다.`);
    }

    const def = definition[entry.field];
    if (!def) {
      problems.push(`「${std}」가 가리키는 정의 분야 「${entry.field}」가 없습니다.`);
      continue;
    }
    if (skills.length !== def.declaredTotal) {
      problems.push(`「${std}」의 핵심스킬은 ${skills.length}개인데 정의 파일 개요 시트의 개수는 ${def.declaredTotal}개입니다.`);
    }
    const option = entry.option ?? null;
    if (!def.choice) {
      if (option !== null) problems.push(`「${std}」는 택1이 없는 분야인데 옵션 「${option}」이 지정돼 있습니다.`);
      if (!sameList(skills, def.commonSkills)) problems.push(`「${std}」의 핵심스킬이 정의 분야 「${entry.field}」의 공통 스킬과 다릅니다.`);
      continue;
    }
    if (option === null || !def.choice.options.includes(option)) {
      problems.push(`「${std}」의 택1 옵션 「${option ?? ""}」이 정의 분야 「${entry.field}」의 옵션(${def.choice.options.join(", ")})에 없습니다.`);
      continue;
    }
    if (!sameList(skills.filter((name) => name !== option), def.commonSkills) || !skills.includes(option)) {
      problems.push(`「${std}」의 핵심스킬이 공통 스킬 + 선택 옵션 1개(「${option}」) 구조가 아닙니다.`);
    }
    chosen.set(entry.field, [...(chosen.get(entry.field) ?? []), option]);
  }

  for (const [field, def] of Object.entries(definition)) {
    if (!def.choice) continue;
    const picks = chosen.get(field) ?? [];
    if (!sameList([...picks].sort(), [...def.choice.options].sort())) {
      problems.push(`정의 분야 「${field}」의 택1 옵션(${def.choice.options.join(", ")})이 표준 분야에 하나씩 대응하지 않습니다(대응: ${picks.join(", ") || "없음"}).`);
    }
  }
  return problems;
}

const problems = checkCoreSkillDefinitions(DEFINITIONS, STD_FIELD_ORDER);
if (problems.length > 0) {
  throw new Error(`핵심스킬 정의(src/data/coreSkillDefinitions.json)가 올바르지 않습니다. ${problems.join(" / ")}`);
}

/** 표준 분야명 → 핵심스킬명(방사형 축 후보). 순서는 정의 파일 개요 시트의 공통 스킬 → 택1 옵션 순서 */
export const CORE_SKILLS: Record<string, string[]> = Object.fromEntries(
  STD_FIELD_ORDER.map((std) => [std, [...DEFINITIONS.standardFields[std].skills]]),
);

/** 대시보드 축 표시 순서. J113 매핑 판정 분야(PM · SW(BA) · DA · ERP 모듈)는 정의 파일 행 순서의 핵심스킬명 + 매핑 C열 표시명, 나머지는 CORE_SKILLS */
export const SKILL_DISPLAY_ORDER: Record<string, string[]> = Object.fromEntries(
  STD_FIELD_ORDER.map((std) => [std, [...(DEFINITIONS.standardFields[std].mappingSkills ?? DEFINITIONS.standardFields[std].skills)]]),
);

/** 정의 파일 이름. 화면·보고에 출처를 적을 때 쓴다 */
export const CORE_SKILL_SOURCE: string = DEFINITIONS.source;

/** 표준 분야명 하나의 공통 스킬·택1 옵션 구조. 표준 분야명이 아니면 undefined */
export function coreSkillSet(stdField: string): CoreSkillSet | undefined {
  const entry = DEFINITIONS.standardFields[stdField];
  if (!entry) return undefined;
  const def = DEFINITIONS.definitionFields[entry.field];
  return {
    stdField,
    definitionField: entry.field,
    skills: [...entry.skills],
    commonSkills: [...def.commonSkills],
    option: entry.option ?? null,
    choice: def.choice ? { kind: def.choice.kind, group: def.choice.group, options: [...def.choice.options] } : null,
  };
}
