// convert_real_inputs.py MAPPING_CODE_ALIASES · pick_mapping_sheet · align_skill_names: 문항별 핵심스킬 매핑 통합문서의 시트 · 스킬 이름 맞추기.
// 매핑 파일은 옛 「기술인증제 문항별_핵심스킬매핑_261022_최종」(29시트)과 새 「전체문항_핵심스킬매핑_261103_최종」(47시트)이
// 같은 모양(시트 「{코드}_Set{번호}」, 열 문항번호 · 문제제목 · 표준핵심스킬)이고 Security 코드만 바뀌었다(SEC(PC서버) → SEC(PC서버내부정보)).
import * as core from "./coreSkillDefinitions.ts";
import { casefold } from "./pyvalue.ts";
import * as std from "./standardNames.ts";

// 분야 → 매핑 시트 코드로 쓰였거나 쓰이는 이름(문항 Word 코드표와 따로 둔다. 옛 · 새 매핑 파일 어느 쪽이든, Word 이름이 옛 코드든 새 코드든 같은 분야 시트를 찾는다)
export const MAPPING_CODE_ALIASES: ReadonlyMap<string, readonly string[]> = new Map([
  ["Security(PC/서버/내부정보)", ["SEC(PC서버내부정보)", "SEC(PC서버)"]],
  ["Security(네트워크/클라우드)", ["SEC(네트워크클라우드)"]],
  ["Security(보안진단/침투테스트)", ["SEC(보안진단침투테스트)"]],
  ["AA", ["AA"]],
]);

const SHEET_NAME = /^(.+)_Set(\p{Nd}+)$/u;

function codeKey(code: string): string {
  return casefold(std.norm(code));
}

function setKey(number: string): string {
  return std.norm(number).replace(/^0+/, "");
}

// 시트 코드가 가리키는 분야: 문항 Word 코드표(classifyWord)가 아는 코드면 그 분야, 아니면 위 별칭표
function fieldOfCode(code: string): string | null {
  const known = std.classifyWord(std.wordFileName(code, 1));
  if (known) return known[0];
  for (const [field, codes] of MAPPING_CODE_ALIASES) {
    if (codes.some((alias) => codeKey(alias) === codeKey(code))) return field;
  }
  return null;
}

// convert_real_inputs.py pick_mapping_sheet — 시트 이름 목록에서 이 Word의 시트. ① 「{코드}_Set{번호}」(대소문자 무시)
// ② 없으면 같은 분야 · 같은 Set 번호인 다른 코드의 시트(옛 SEC(PC서버) ↔ 새 SEC(PC서버내부정보)). 둘 다 없으면 ①의 이름을 돌려 parseMapping이 알리게 한다.
export function pickMappingSheet(names: readonly string[], wordName: string, sitting: { field: string; wordCode: string }): string {
  const parts = std.classifyWord(wordName);
  const number = parts ? parts[2] : (std.wordParts(wordName)?.[1] ?? "01");
  const wanted = parts ? `${parts[1]}_Set${number}` : `${sitting.wordCode}_Set${number}`;
  const exact = names.find((name) => codeKey(name) === codeKey(wanted));
  if (exact !== undefined) return exact;
  const field = parts ? parts[0] : sitting.field;
  const preferred = [sitting.wordCode, ...(MAPPING_CODE_ALIASES.get(field) ?? [])].filter(Boolean).map(codeKey);
  const candidates: Array<[number, string]> = [];
  for (const name of names) {
    const found = SHEET_NAME.exec(std.norm(name));
    if (!found || setKey(found[2]) !== setKey(number) || fieldOfCode(found[1]) !== field) continue;
    const rank = preferred.indexOf(codeKey(found[1]));
    candidates.push([rank < 0 ? preferred.length : rank, name]);
  }
  candidates.sort((a, b) => a[0] - b[0]);
  return candidates.length ? candidates[0][1] : wanted;
}

function bareKey(name: string): string {
  return core.nameKey(core.chartLabel(name));
}

// convert_real_inputs.py align_skill_names — 매핑의 스킬명이 정의의 스킬명과 괄호 설명만 다를 때(「SAP ERP 공통사항」 ↔
// 「SAP ERP 공통사항 (전략, 아키텍처, …)」, 「AX 역량 (SE 및 BA 공통)」 ↔ 「AX 역량」) 정의의 표기로 바꾼다.
// 공백 · 대소문자만 다른 이름은 그대로 두고(뒤에서 맞춘다), 후보가 둘 이상이면 바꾸지 않는다. 바꾼 문항 수를 돌려준다.
export function alignSkillNames(questions: Array<{ skill: string }>, definedNames: readonly string[]): number {
  const exact = new Set(definedNames.map((name) => core.nameKey(name)));
  let renamed = 0;
  for (const question of questions) {
    const key = core.nameKey(question.skill);
    if (exact.has(key)) continue;
    const bare = bareKey(question.skill);
    const hits = definedNames.filter(
      (name) => (bareKey(name) === key && core.nameKey(name) !== key) || (core.nameKey(name) === bare && bare !== key),
    );
    if (hits.length === 1) {
      question.skill = hits[0];
      renamed += 1;
    }
  }
  return renamed;
}
