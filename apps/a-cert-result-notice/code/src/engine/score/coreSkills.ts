// core_skill_definitions.py 중 채점이 쓰는 부분의 포팅: 운영 기준표 CoreSkills 시트(평탄 행) → 카탈로그 →
// 표준 분야별 스킬 조회·비교. 원본 xlsx를 직접 읽는 개요·상세 시트 해석은 채점 경로에 없어 옮기지 않는다.

import { ScoreError } from "./errors.ts";
import { casefold, nfkc, PY_SPACE_CLASS, PyFloat, pyStrip, type Cell } from "./pyText.ts";

export const SCHEMA_VERSION = "contoso-core-skills-v1";
export const FIELD_COUNT = 16;

const FIELD_ALIASES: readonly (readonly [string, readonly string[]])[] = [
  ["DS", ["Data Science"]],
  ["DE", ["Data Engineer"]],
  ["SW(SE)", ["SW-SE"]],
  ["SW(BA)", ["SW-BA"]],
  ["QA", []],
  ["TA", []],
  ["AA", []],
  ["PM", []],
  ["Infra", []],
  ["Security", []],
  ["AI", []],
  ["Cloud", []],
  ["ERP", []],
  ["N/W", ["Network"]],
  ["DB", ["DB Architect"]],
  ["DA", ["Data Architect"]],
];

const STANDARD_FIELDS: readonly (readonly [string, string, string | null])[] = [
  ["SW(WEB)", "SW(SE)", "웹 기반 개발자(SQL)"],
  ["SW(APP)", "SW(SE)", "앱기반 개발자"],
  ["SW(BA)", "SW(BA)", null],
  ["PM", "PM", null],
  ["ERP(FI)", "ERP", "FI"],
  ["ERP(CO)", "ERP", "CO"],
  ["ERP(MM)", "ERP", "MM"],
  ["ERP(SD)", "ERP", "SD"],
  ["ERP(PP)", "ERP", "PP"],
  ["Security(네트워크/클라우드)", "Security", "네트워크 / 클라우드"],
  ["Security(보안진단/침투테스트)", "Security", "보안진단 / 침투테스트"],
  ["Security(PC/서버/내부정보)", "Security", "PC / 서버 / 내부정보"],
  ["Security(개인정보/컴플라이언스)", "Security", "개인정보 / 컴플라이언스"],
  ["QA", "QA", null],
  ["TA", "TA", null],
  ["AA", "AA", null],
  ["DBA(Oracle)", "DB", "DBㆍ오라클"],
  ["DBA(MSSQL)", "DB", "DBㆍMSSQL"],
  ["DA", "DA", null],
  ["AI(언어)", "AI", "언어 AI엔지니어링"],
  ["AI(비전)", "AI", "비전 AI엔지니어링"],
  ["AI(MLOps)", "AI", "MLOps 엔지니어링"],
  ["DS", "DS", null],
  ["DE", "DE", null],
  ["Infra", "Infra", null],
  ["Cloud", "Cloud", null],
  ["N/W", "N/W", null],
];

const COMPONENT_SOURCES = ["bullet", "plain", "subtitle", "skill", "option"];
// 구성요소표시명은 J113에 더한 열이다. 예전 운영 기준표(열 없음)는 표시명 없이 읽는다
const FLAT_COLUMNS = ["기술분야", "핵심스킬", "선택구분", "선택묶음", "구성요소", "구성요소부연", "세부설명", "구성요소출처", "원본행", "구성요소표시명"];
const FLAT_OPTIONAL_COLUMNS = ["구성요소표시명"];
// J113(Contoso 12/2 메일 1번): 이 분야들의 그 연도는 매핑 C열의 구성요소 표시명도 핵심스킬로 받는다 (core_skill_definitions.py와 같다)
const MAPPING_SKILL_FIELDS = ["PM", "SW(BA)", "DA", "ERP(FI)", "ERP(CO)", "ERP(MM)", "ERP(SD)", "ERP(PP)"];
const MAPPING_SKILL_YEARS = [2026];
const FLAT_TO_KIND = new Map<string, Kind>([
  ["", null],
  ["스킬", "skill"],
  ["행", "row"],
]);

type Kind = null | "skill" | "row";

/** read_sheet가 돌려주는 행(열 이름 → 셀 값, dict) */
export type Row = Map<string, Cell>;

export class CoreSkillDefinitionError extends Error {
  code: string;
  constructor(code: string, detail: string) {
    super(detail);
    this.name = "CoreSkillDefinitionError";
    this.code = code;
  }
  get detail(): string {
    return this.message;
  }
}

function fail(code: string, detail: string): never {
  throw new CoreSkillDefinitionError(code, detail);
}

// ── 정규화 ──

const ZERO_WIDTH = /[\u200b\u200c\u200d\u2060\ufeff]/g;
const SPACES = new RegExp(`[${PY_SPACE_CLASS}]+`, "g");
const NUMBER_PREFIX = new RegExp(
  `^(?:[\\u2460-\\u249b\\u24eb-\\u24f4\\u2776-\\u2793\\u3251-\\u325f\\u32b1-\\u32bf]|\\p{Nd}{1,2}[.)](?!\\p{Nd}))[${PY_SPACE_CLASS}]*`,
  "u",
);
const MIDDLE_DOTS = /[ㆍ·・•‧∙\u119e]/g;

/** core_skill_definitions._text: None은 빈 문자열, 정수값 실수는 정수 글자 */
function coreText(value: Cell | string | undefined): string {
  if (value === null || value === undefined) return "";
  if (value instanceof PyFloat && Number.isInteger(value.value)) return BigInt(value.value).toString();
  if (typeof value === "boolean") return value ? "True" : "False";
  return String(value);
}

function collapse(value: string): string {
  return pyStrip(value.replace(ZERO_WIDTH, "").replace(SPACES, " "));
}

function squash(value: string): string {
  return value.replace(ZERO_WIDTH, "").replace(SPACES, "");
}

function toHalfwidth(value: string): string {
  let out = "";
  for (const ch of value) {
    const code = ch.codePointAt(0)!;
    if (code === 0x3000) out += " ";
    else if (code >= 0xff01 && code <= 0xff5e) out += String.fromCodePoint(code - 0xfee0);
    else out += ch;
  }
  return out;
}

export function cleanName(value: Cell | string | undefined): string {
  const text = collapse(toHalfwidth(coreText(value)));
  return pyStrip(text.replace(NUMBER_PREFIX, ""));
}

export function nameKey(value: Cell | string | undefined): string {
  return casefold(squash(nfkc(cleanName(value))));
}

function optionKey(value: string): string {
  return nameKey(value).replace(MIDDLE_DOTS, "");
}

// ── 카탈로그 ──

export interface Component {
  name: string;
  note: string;
  description: string;
  source: string;
  row: number | null;
  /** 구성요소(C열) 칸의 표시명(J113). 열이 없거나 '-' · 택1 옵션 행이면 "" */
  label: string;
}

export interface Skill {
  name: string;
  optional: boolean;
  group: string | null;
  components: Component[];
  kind: Kind;
}

interface Choice {
  kind: Kind;
  group: string | null;
  options: string[];
}

export interface DefinitionField {
  field: string;
  skills: Skill[];
  choice: Choice | null;
}

export interface StandardEntry {
  standard: string;
  field: string;
  option: string | null;
}

export interface Catalog {
  fields: DefinitionField[];
  standardFields: StandardEntry[];
}

const FIELD_BY_KEY = new Map<string, string>();
for (const [field, aliases] of FIELD_ALIASES) {
  for (const alias of [field, ...aliases]) FIELD_BY_KEY.set(nameKey(alias), field);
}

function canonicalField(value: string): string | undefined {
  return FIELD_BY_KEY.get(nameKey(value));
}

function flatValue(row: Row, column: string, where: string): string {
  if (!row.has(column)) {
    if (FLAT_OPTIONAL_COLUMNS.includes(column)) return "";
    fail("FLAT_ROW", `${where}: '${column}' 열이 없습니다. 열: ${FLAT_COLUMNS.join(", ")}`);
  }
  const value = row.get(column)!;
  return value === null ? "" : coreText(value);
}

function setsEqual<T>(a: Set<T>, b: Set<T>): boolean {
  return a.size === b.size && [...a].every((item) => b.has(item));
}

function optionMatches(alias: string, optionName: string): boolean {
  const wanted = optionKey(alias);
  const cleaned = cleanName(optionName);
  return wanted === optionKey(cleaned) || wanted === optionKey(cleaned.split(" (")[0]!);
}

function resolveStandardFields(fields: DefinitionField[]): StandardEntry[] {
  const byName = new Map(fields.map((field) => [field.field, field]));
  const entries: StandardEntry[] = [];
  const used = new Map<string, string>();
  for (const [standard, fieldName, alias] of STANDARD_FIELDS) {
    const field = byName.get(fieldName);
    if (field === undefined) fail("STANDARD_UNRESOLVED", `표준 분야명 「${standard}」: 정의 파일에 분야 「${fieldName}」이(가) 없습니다.`);
    const choice = field.choice;
    if (alias === null) {
      if (choice !== null) {
        fail("STANDARD_UNRESOLVED", `표준 분야명 「${standard}」: 정의 분야 「${fieldName}」는 택1 분야인데 STANDARD_FIELDS에 옵션이 지정돼 있지 않습니다.`);
      }
      entries.push({ standard, field: fieldName, option: null });
      continue;
    }
    if (choice === null) {
      fail("STANDARD_UNRESOLVED", `표준 분야명 「${standard}」: 정의 분야 「${fieldName}」에 택1 옵션이 없는데 옵션 「${alias}」가 지정돼 있습니다.`);
    }
    const matches = choice.options.filter((option) => optionMatches(alias, option));
    if (matches.length !== 1) {
      fail(
        "STANDARD_UNRESOLVED",
        `표준 분야명 「${standard}」: 정의 분야 「${fieldName}」의 택1 옵션 중 「${alias}」에 해당하는 것을 ` +
          `${matches.length === 0 ? "찾지 못했습니다" : "하나로 정하지 못했습니다"}. 파일의 옵션: ${choice.options.join(", ")}`,
      );
    }
    const option = matches[0]!;
    const usedKey = JSON.stringify([fieldName, option]);
    if (used.has(usedKey)) fail("STANDARD_UNRESOLVED", `표준 분야명 「${standard}」와 「${used.get(usedKey)}」가 같은 옵션 「${option}」에 대응합니다.`);
    used.set(usedKey, standard);
    entries.push({ standard, field: fieldName, option });
  }
  for (const field of fields) {
    for (const option of field.choice ? field.choice.options : []) {
      if (!used.has(JSON.stringify([field.field, option]))) {
        fail(
          "STANDARD_UNRESOLVED",
          `정의 분야 「${field.field}」의 택1 옵션 「${option}」에 대응하는 표준 분야명이 없습니다. STANDARD_FIELDS 표를 갱신하세요.`,
        );
      }
    }
  }
  return entries;
}

/** to_flat_rows의 역변환. 표준 분야명 27개 완전성까지 검증한다. */
export function fromFlatRows(rows: Row[]): Catalog {
  const fields: DefinitionField[] = [];
  const fieldByName = new Map<string, DefinitionField>();
  let lastField: string | null = null;
  let lastSkill: string | null = null;
  let number = 0;
  for (const row of rows) {
    number++;
    const where = `평탄 행 ${number}번째`;
    const rawField = flatValue(row, "기술분야", where);
    const fieldName = canonicalField(rawField);
    if (fieldName === undefined) fail("FLAT_ROW", `${where}: 알 수 없는 기술분야 「${rawField}」입니다.`);
    const skillName = flatValue(row, "핵심스킬", where);
    const componentName = flatValue(row, "구성요소", where);
    if (!skillName || !componentName) fail("FLAT_ROW", `${where}: 핵심스킬과 구성요소는 비어 있을 수 없습니다.`);
    const kindText = flatValue(row, "선택구분", where);
    if (!FLAT_TO_KIND.has(kindText)) fail("FLAT_ROW", `${where}: 선택구분 「${kindText}」은 비움·스킬·행 중 하나여야 합니다.`);
    const kind = FLAT_TO_KIND.get(kindText)!;
    const group = flatValue(row, "선택묶음", where) || null;
    const sourceKind = flatValue(row, "구성요소출처", where);
    if (!COMPONENT_SOURCES.includes(sourceKind)) {
      fail("FLAT_ROW", `${where}: 구성요소출처 「${sourceKind}」은 ${COMPONENT_SOURCES.join(", ")} 중 하나여야 합니다.`);
    }
    const rowText = flatValue(row, "원본행", where);
    if (rowText && !/^\p{Nd}+$/u.test(rowText)) fail("FLAT_ROW", `${where}: 원본행 「${rowText}」은 숫자여야 합니다.`);

    if (fieldName !== lastField) {
      if (fieldByName.has(fieldName)) {
        fail("FLAT_ROW", `${where}: 기술분야 「${fieldName}」의 행이 떨어져 있습니다. 분야별로 연속해서 두세요.`);
      }
      const created: DefinitionField = { field: fieldName, skills: [], choice: null };
      fieldByName.set(fieldName, created);
      fields.push(created);
      lastField = fieldName;
      lastSkill = null;
    }
    const field = fieldByName.get(fieldName)!;
    if (skillName !== lastSkill) {
      if (field.skills.some((skill) => skill.name === skillName)) {
        fail("FLAT_ROW", `${where}: 핵심스킬 「${skillName}」의 행이 떨어져 있습니다. 스킬별로 연속해서 두세요.`);
      }
      field.skills.push({ name: skillName, optional: kind !== null, group, components: [], kind });
      lastSkill = skillName;
    }
    const skill = field.skills[field.skills.length - 1]!;
    if (skill.kind !== kind || skill.group !== group) {
      fail("FLAT_ROW", `${where}: 핵심스킬 「${skillName}」의 선택구분·선택묶음이 같은 스킬의 다른 행과 다릅니다.`);
    }
    skill.components.push({
      name: componentName,
      note: flatValue(row, "구성요소부연", where),
      description: flatValue(row, "세부설명", where),
      source: sourceKind,
      row: rowText ? Number(asciiRowNumber(rowText)) : null,
      label: flatValue(row, "구성요소표시명", where),
    });
  }

  if (fields.length !== FIELD_COUNT) fail("FLAT_ROW", `평탄 행에 기술분야가 ${fields.length}개 있습니다(${FIELD_COUNT}개여야 합니다).`);
  for (const field of fields) {
    const options = field.skills.filter((skill) => skill.optional);
    const kinds = new Set(options.map((skill) => skill.kind));
    if (options.length > 0) {
      if (kinds.size !== 1 || options.length < 2) {
        fail("FLAT_ROW", `기술분야 「${field.field}」의 택1 옵션은 같은 선택구분의 스킬 2개 이상이어야 합니다.`);
      }
      const kind = [...kinds][0]!;
      const group = new Set(options.map((skill) => skill.group));
      if (kind === "row") {
        if (group.size !== 1 || group.has(null)) {
          fail("FLAT_ROW", `기술분야 「${field.field}」의 행 단위 택1 옵션은 같은 선택묶음 이름이 필요합니다.`);
        }
        if (options.some((skill) => skill.components.length !== 1)) {
          fail("FLAT_ROW", `기술분야 「${field.field}」의 행 단위 택1 옵션은 구성요소가 1개여야 합니다.`);
        }
      } else if (!setsEqual(group, new Set<string | null>([null]))) {
        fail("FLAT_ROW", `기술분야 「${field.field}」의 스킬 단위 택1 옵션에는 선택묶음이 없어야 합니다.`);
      }
      field.choice = { kind, group: kind === "row" ? [...group][0]! : null, options: options.map((skill) => skill.name) };
    }
  }
  return { fields, standardFields: resolveStandardFields(fields) };
}

/** 원본행의 십진 숫자(유니코드 Nd 포함)를 ASCII 숫자열로 바꾼다. int()와 같다. */
function asciiRowNumber(text: string): string {
  let out = "";
  for (const ch of text) {
    const own = ch.codePointAt(0)!;
    let start = own;
    while (/\p{Nd}/u.test(String.fromCodePoint(start - 1))) start--;
    out += String((own - start) % 10);
  }
  return out;
}

// ── 조회 ──

export function standardEntry(catalog: Catalog, standardField: string): StandardEntry {
  for (const entry of catalog.standardFields) {
    if (entry.standard === standardField) return entry;
  }
  const wanted = nameKey(standardField);
  for (const entry of catalog.standardFields) {
    if (nameKey(entry.standard) === wanted) return entry;
  }
  return fail(
    "STANDARD_FIELD_UNKNOWN",
    `표준 분야명 「${standardField}」을(를) 알 수 없습니다. 표준 분야명: ${catalog.standardFields.map((entry) => entry.standard).join(", ")}`,
  );
}

function definitionField(catalog: Catalog, field: string): DefinitionField {
  for (const item of catalog.fields) {
    if (item.field === field) return item;
  }
  return fail("FIELD_UNKNOWN", `정의 분야 「${field}」을(를) 알 수 없습니다.`);
}

/** 표준 분야명 하나 → 그 응시자가 실제로 보는 스킬(공통 스킬 + 선택한 옵션 1개, 정의 파일 시트 순서) */
export function skillsForStandardField(catalog: Catalog, standardField: string): Skill[] {
  const entry = standardEntry(catalog, standardField);
  const field = definitionField(catalog, entry.field);
  return field.skills.filter((skill) => !skill.optional || skill.name === entry.option);
}

export interface SkillComparison {
  matched: string[];
  notInDefinition: string[];
  withoutQuestions: string[];
}

export function compareSkillNames(catalog: Catalog, standardField: string, names: string[]): SkillComparison {
  const definition = skillsForStandardField(catalog, standardField).map((skill) => skill.name);
  const given = new Map<string, string>();
  for (const name of names) {
    const key = nameKey(name);
    if (!given.has(key)) given.set(key, name);
  }
  const keys = new Set(definition.map((name) => nameKey(name)));
  return {
    matched: definition.filter((name) => given.has(nameKey(name))),
    notInDefinition: [...given].filter(([key]) => !keys.has(key)).map(([, name]) => name),
    withoutQuestions: definition.filter((name) => !given.has(nameKey(name))),
  };
}

export interface SkillDefinitionSummary {
  field: string;
  skills: { name: string; components: { name: string; note: string; description: string }[] }[];
  withoutQuestions: string[];
}

/** J113: 이 응시 분야 · 연도는 매핑 C열(구성요소 표시명 또는 핵심스킬명)로 핵심스킬을 정하는가 (core_skill_definitions.uses_mapping_skills) */
export function usesMappingSkills(standardField: string, year: unknown): boolean {
  const y = typeof year === "number" ? Math.trunc(year) : typeof year === "string" && /^\s*[+-]?\d+\s*$/u.test(year) ? Number(year) : NaN;
  if (!Number.isInteger(y)) return false;
  return MAPPING_SKILL_YEARS.includes(y) && MAPPING_SKILL_FIELDS.some((name) => nameKey(name) === nameKey(standardField));
}

interface MappingSkill {
  name: string;
  components: Component[];
  skill: string;
  kind: "skill" | "component";
  row: number | null;
}

/** core_skill_definitions.mapping_skills_for_standard_field: 핵심스킬명(②)과 구성요소 표시명(①) 후보, 정의 파일 행 순서 */
export function mappingSkillsForStandardField(catalog: Catalog, standardField: string): MappingSkill[] {
  const entries: MappingSkill[] = [];
  for (const skill of skillsForStandardField(catalog, standardField)) {
    const rows = skill.components.map((component) => component.row).filter((row): row is number => row !== null);
    entries.push({ name: skill.name, components: skill.components, skill: skill.name, kind: "skill", row: rows.length ? Math.min(...rows) : null });
    const byRow = new Map<string, { row: number | null; label: string; components: Component[] }>();
    for (const component of skill.components) {
      if (!component.label || (component.source !== "bullet" && component.source !== "plain")) continue;
      const key = JSON.stringify([component.row, component.label]);
      if (!byRow.has(key)) byRow.set(key, { row: component.row, label: component.label, components: [] });
      byRow.get(key)!.components.push(component);
    }
    for (const { row, label, components } of byRow.values()) {
      entries.push({ name: label, components, skill: skill.name, kind: "component", row });
    }
  }
  const order = new Map(entries.map((entry, index) => [entry, index] as const));
  entries.sort((a, b) =>
    Number(a.row === null) - Number(b.row === null) || (a.row ?? 0) - (b.row ?? 0) ||
    Number(a.kind !== "skill") - Number(b.kind !== "skill") || order.get(a)! - order.get(b)!);
  const skillKeys = new Set(entries.filter((entry) => entry.kind === "skill").map((entry) => nameKey(entry.name)));
  const result: MappingSkill[] = [];
  const byKey = new Map<string, MappingSkill>();
  for (const entry of entries) {
    const key = nameKey(entry.name);
    if (entry.kind === "component" && skillKeys.has(key)) continue;
    const seen = byKey.get(key);
    if (seen) {
      seen.components = [...seen.components, ...entry.components];
      continue;
    }
    const copy = { ...entry };
    byKey.set(key, copy);
    result.push(copy);
  }
  return structuredClone(result);
}

/** core_skill_definitions.compare_mapping_skill_names */
export function compareMappingSkillNames(catalog: Catalog, standardField: string, names: string[]): SkillComparison {
  const candidates = mappingSkillsForStandardField(catalog, standardField);
  const given = new Map<string, string>();
  for (const name of names) {
    const key = nameKey(name);
    if (!given.has(key)) given.set(key, name);
  }
  const keys = new Set(candidates.map((entry) => nameKey(entry.name)));
  const usedSkills = new Set(candidates.filter((entry) => given.has(nameKey(entry.name))).map((entry) => entry.skill));
  return {
    matched: candidates.filter((entry) => given.has(nameKey(entry.name))).map((entry) => entry.name),
    notInDefinition: [...given].filter(([key]) => !keys.has(key)).map(([, name]) => name),
    withoutQuestions: skillsForStandardField(catalog, standardField).map((skill) => skill.name).filter((name) => !usedSkills.has(name)),
  };
}

/**
 * process_inputs.apply_core_skills: CoreSkills 시트를 문항의 핵심스킬에 적용한다. 문항의 skill을 정의의 표기로 고치고
 * ({트랙: {스킬명: 정의 순서}}, {트랙: 정의 요약})을 돌려준다. 표준 분야명이 아닌 트랙은 건드리지 않는다.
 * J113: 매핑 판정 분야의 그 연도(usesMappingSkills)는 구성요소 표시명도 스킬로 받고, 표시명 스킬의 진단 설명은 그 행의 구성요소만 쓴다.
 */
export function applyCoreSkills(
  rows: Row[] | null,
  byTrack: Map<string, { skill: string }[]>,
  year: unknown = null,
): { order: Map<string, Map<string, number>>; definitions: Map<string, SkillDefinitionSummary> } {
  const order = new Map<string, Map<string, number>>();
  const definitions = new Map<string, SkillDefinitionSummary>();
  if (rows === null) return { order, definitions };
  let catalog: Catalog;
  try {
    catalog = fromFlatRows(rows);
  } catch (error) {
    if (error instanceof CoreSkillDefinitionError) throw new ScoreError("INVALID_CORE_SKILLS", `criteria/CoreSkills: ${error.detail}`);
    throw error;
  }
  for (const [track, trackQuestions] of byTrack) {
    let entry: StandardEntry;
    try {
      entry = standardEntry(catalog, track);
    } catch (error) {
      if (error instanceof CoreSkillDefinitionError) continue;
      throw error;
    }
    const mappingMode = usesMappingSkills(track, year);
    const skills: { name: string; components: Component[] }[] = mappingMode
      ? mappingSkillsForStandardField(catalog, track)
      : skillsForStandardField(catalog, track);
    const compared = (mappingMode ? compareMappingSkillNames : compareSkillNames)(catalog, track, trackQuestions.map((question) => question.skill));
    if (compared.notInDefinition.length > 0) {
      const counts = new Map<string, number>();
      for (const question of trackQuestions) {
        const key = nameKey(question.skill);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      const unknown = compared.notInDefinition.map((name) => `「${name}」(문항 ${counts.get(nameKey(name)) ?? 0}개)`).join(", ");
      const defined = skills.map((skill) => `「${skill.name}」`).join(", ");
      throw new ScoreError(
        "SKILL_NOT_IN_DEFINITION",
        `${track}: 핵심스킬 정의에 없는 스킬명이 있습니다 - ${unknown}. 정의의 ${track} 스킬: ${defined}. ` +
          "Word 해설지(문항별 핵심스킬 매핑)의 스킬명을 정의와 맞춰 주세요.",
      );
    }
    const names = new Map(skills.map((skill) => [nameKey(skill.name), skill.name] as const));
    for (const question of trackQuestions) question.skill = names.get(nameKey(question.skill))!;
    const matched = new Set(compared.matched);
    order.set(track, new Map(skills.map((skill, index) => [skill.name, index] as const)));
    definitions.set(track, {
      field: entry.field,
      skills: skills
        .filter((skill) => matched.has(skill.name))
        .map((skill) => ({
          name: skill.name,
          components: skill.components.map((component) => ({ name: component.name, note: component.note, description: component.description })),
        })),
      withoutQuestions: compared.withoutQuestions,
    });
  }
  return { order, definitions };
}
