// Human review is exception-based. Scores, grades, bonus and retention are deterministic rules.
// 검수 대상은 처리(process_inputs.py의 review 사유 + validate_diagnostics.py review_targets)와 같은 기준이다 (Wave 2 D1):
// 데이터 이상 · 판정 불가 · 진단 문장 점검 실패. 서버의 보류 상한(REVIEW_LIMIT)도 같은 건수를 센다.
// 바이브코딩 대상·자격증 가점 보유(02 C14 제안)는 처리의 검수 사유가 아니므로 「확인 권장」 안내(scoreAdvisories)로만 보여 주고 검수 대상에도 상한에도 세지 않는다.
// 진단 문장 점검은 backend validate_diagnostics.py(text_check_results)의 거울이다. 규칙·코드·문구를 항상 함께 고치고
// tests/fixtures/diagnosisTextCases.json으로 두 언어의 결과를 맞춰 본다(docs/진단문장_규칙.md).
import { skillLevel, skillLevelOf } from "../domain/certRules.ts";

export const REVIEW_LIMIT = 100;

export interface ReviewReason { kind: "데이터 이상" | "진단 문장 점검 실패" | "판정 불가"; detail: string }

/** 검수 대상은 아니지만 담당자가 알아 두면 좋은 안내. 검수 건수·보류 상한에 세지 않는다 */
export interface ScoreAdvisory { kind: "확인 권장"; detail: string }

/** 점수가 본진단 하나로 끝나지 않는 사람: 바이브코딩 대상 직무 또는 자격증 가점 보유. 처리의 검수 사유가 아니라 안내일 뿐이다 */
export function scoreAdvisories(c: { isVibeTrack: boolean; certBonus: number }): ScoreAdvisory[] {
  const notes: ScoreAdvisory[] = [];
  if (c.isVibeTrack) notes.push({ kind: "확인 권장", detail: "바이브코딩 응시 대상 직무라 본진단 점수와 바이브코딩 환산점수가 합산됩니다." });
  if (c.certBonus > 0) notes.push({ kind: "확인 권장", detail: `자격증 가점 ${c.certBonus}점이 합산됩니다.` });
  return notes;
}
export interface DraftText {
  summary: string; strengths: string[]; weaknesses: string[]; skills: { title: string; comment: string }[];
}
/** 문장 점검에 쓰는 후보 정보. finalGrade는 결과지 03 ①의 현재 등급, nextGradeName은 다음 목표 등급(Expert는 null)이다.
 *  targetGrade·targetAchieved는 처리가 계산한 직급 Target 등급과 달성 여부이며 옛 결과에는 없다(없으면 Target 문장 점검을 건너뛴다). */
export interface DiagnosticCandidate {
  finalGrade?: string | null; nextGradeName?: string | null; targetGrade?: string | null; targetAchieved?: boolean | null;
  skills?: { title: string; correctCount?: number; totalCount?: number; rate?: number; earned?: number; max?: number }[];
}
export type TextCheckKind = "growth" | "highlight" | "skill";
/** 스킬의 문항 결과: all(전부 맞힘) · none(전부 놓침) · some(일부만 맞힘) */
export type SkillOutcome = "all" | "none" | "some";
/** grade가 없으면 등급 표기를, outcome이 없으면 스킬 문장 수(2~3문장)를 후보 정보 없이 느슨하게 본다.
 *  targetGrade·targetAchieved는 성장 가이드의 직급 Target 문장 점검에만 쓰며 없으면 그 점검을 건너뛴다. */
export interface TextCheckContext {
  grade?: string | null; nextGrade?: string | null; outcome?: SkillOutcome | null;
  targetGrade?: string | null; targetAchieved?: boolean | null;
}
export interface TextCheck { code: string; message: string }
export interface TextCheckResult extends TextCheck { field: string; label: string }

// 글자 수는 `**`를 뺀 뒤 앞뒤 공백을 자르고 코드포인트로 센다. 문장은 종결 부호 뒤 공백 또는 끝에서 끊는다(4.4는 문장 끝이 아니다).
// 문장당 글자 한도는 강제하지 않는다. 숫자는 \d 대신 범위를 적어 Python과 같게 맞춘다.
const SENTENCE_END = /[.!?…．！？。]+[)\]"'”’」』]*(?![^ \t\r\n\u00a0\u3000])/gu;
const SPAN = /\*\*([^*]+)\*\*/gu;
const DIGIT = /[0-9０-９]/u;
const SKILL_NUMBER = /[%％]|퍼센트|[0-9０-９]+\s*\/\s*[0-9０-９]+|[0-9０-９]+(?:\.[0-9０-９]+)?점/u;
const GRADE_LABEL = /^(?:무등급|(?:Basic|Advanced|Expert) 등급)$/u;
const BEYOND_EXPERT = /Tech\s*Master|테크\s*마스터|전문\s*위원|(?:Master|마스터)\s*등급/iu;
const COMPARISON = /상위\s*[0-9０-９]|하위\s*[0-9０-９]|백분위|다른\s*응시자|전체\s*평균|평균보다|평균\s*(?:대비|이상|이하)|(?<!우선)순위|등수|상대\s*평가|상위권(?!한)|하위권(?!한)|https?:\/\//u;
// 금지어가 다른 낱말의 일부로만 맞는 전문 용어는 뺀다: 자격증명(credential)·자가점검/추가점검·추가산출/부가산출·연산식·상위권한/하위권한.
// Python validate_diagnostics.py와 같은 식이다(docs/진단문장_규칙.md).
const INTERPRETATION = /바이브|vibe\s*coding|자격증(?!명)|가점(?!검)|(?<![추부])가산|실무\s*역량[^\n\r\u2028\u2029]{0,8}확인/iu;
const FORBIDDEN_CONTENT = /난이도|교육\s*과정|강좌|\[예비\]|예비\s*문항|(?<!연)산식/u;
// 직급 Target 문장 점검. 같은 절(쉼표·종결 부호 앞) 안에서 「Target」을 말하며 달성·미달·눈앞이라고 분명히 쓴 경우만 본다(Python과 같다).
const TARGET_ACHIEVED_CLAIM = /(?:Target|타겟|타깃)[^.!?,，\n]{0,20}?(?:(?:달성|충족)(?:하셨|하였|했|하고\s*계|하여\s*계|되었|되셨|된\s*상태)|넘어서(?:셨|었|고\s*계)|넘으셨)/iu;
const TARGET_MISSED_CLAIM = /(?:Target|타겟|타깃)[^.!?,，\n]{0,20}?(?:미달성|(?:달성|충족)하지\s*(?:못|않))/iu;
const TARGET_NEAR_CLAIM = /(?:Target|타겟|타깃)[^.!?,，\n]{0,25}?(?:눈앞|앞두)/iu;
// 달성한 응시자: 「눈앞」·「앞두」가 Target 표현(Target 등급 · Target 등급인 ○○ · Target 등급 달성)에 바로 붙은 경우만 어긋남으로 본다(Python과 같다).
// 달성하지 못한 응시자용 TARGET_NEAR_CLAIM(25자 안)을 그대로 쓰면 「Target 등급을 이미 달성하셨고 Expert 등급을 눈앞에」 같은 멀쩡한 문장도 걸린다.
const TARGET_NEAR_AFTER_ACHIEVED = /(?:Target|타겟|타깃)(?:\s{0,3}등급(?:\s{0,3}(?:인|은|이)\s{0,3}(?:무등급|(?:Basic|Advanced|Expert)(?![A-Za-z])(?:\s{0,3}등급)?))?)?(?:\s{0,3}달성)?\s{0,3}(?:을|를|은|는|이|가)?\s{0,3}(?:눈앞|앞두)/iu;
// 「Target 등급인·은·이 ○○」에 적은 등급 이름. 후보의 targetGrade와 다르면 달성 여부와 상관없이 어긋남이다(Python과 같다).
const TARGET_NAMED_GRADE = /(?:Target|타겟|타깃)\s{0,3}등급\s{0,3}(?:인|은|이)\s{0,3}(무등급|Basic|Advanced|Expert)(?![A-Za-z])/giu;
const GRADE_NAMES = ["무등급", "basic", "advanced", "expert"];
const FORBIDDEN_WORDS = ["미흡", "부족", "취약", "못함", "실패"];
const EXPERT_LABEL = "Expert 등급";
const SENTENCES: Record<TextCheckKind, number[]> = { growth: [3], highlight: [2], skill: [2, 3] };
// 스킬 코멘트: 전부 맞히거나 전부 놓쳤으면 2문장, 일부만 맞혔으면 3문장. 결과를 모르면 2~3문장을 모두 허용한다.
const OUTCOME_SENTENCES: Record<SkillOutcome, number[]> = { all: [2], none: [2], some: [3] };
const LENGTHS: Record<TextCheckKind, [number, number]> = { growth: [220, 300], highlight: [80, 115], skill: [110, 180] };
// 문항 결과가 있는 스킬에 「이해 수준을 알 수 없다」고 쓴 코멘트(서술형 부분 점수를 결과가 없는 것처럼 쓴 경우). Python UNDETERMINED와 같다.
const UNDETERMINED = /(?:결과만으로|이해\s*(?:수준|정도))[^.!?\n]{0,25}?(?:(?:확정|판단|파악|가늠|단정)하기\s*어렵|알\s*수\s*없|알기\s*어렵)/u;
const HIGHLIGHT_ITEMS = 2;
const NAME_SPLIT = /[,，、/·]/u;
// 강점이 아닌 스킬로 채운 잘한 점(fill)에 쓰면 안 되는 강점 표현(Contoso 11/9 요청 2_결과지 6번 3항). Python OVERPRAISE와 같다
const OVERPRAISE = /탄탄|빈틈|뛰어[나난]|훌륭|탁월|능숙|완벽|강점|비교적 안정|안정적인 수준/u;
/** 검수에서 사람이 볼 뿐 모델에게 다시 쓰게 하지 않는 점검 코드. Python REVIEW_ONLY_CODES와 같다 */
export const REVIEW_ONLY_CODES: ReadonlySet<string> = new Set(["HIGHLIGHT_NO_EVIDENCE"]);

function trim(value: string): string {
  return value.replace(/^[ \t\r\n\u00a0\u3000]+|[ \t\r\n\u00a0\u3000]+$/gu, "");
}

/** 비교·순위·외부 링크 표현에 걸린 글자, 없으면 null. 처리의 문장 점검(fieldFlags)과 검수 저장(saveTextProblems)이 이 규칙 하나만 쓴다 */
export function comparisonMatch(value: string): string | null {
  return COMPARISON.exec(value)?.[0] ?? null;
}

export function textLength(value: string): number {
  return [...trim(value.split("**").join(""))].length;
}

export function sentenceCount(value: string): number {
  const body = trim(value.split("**").join(""));
  if (!body) return 0;
  const matches = [...body.matchAll(SENTENCE_END)];
  const tail = matches.at(-1);
  const last = tail ? (tail.index ?? 0) + tail[0].length : 0;
  return matches.length + (trim(body.slice(last)) ? 1 : 0);
}

function gradeLabel(grade: string): string {
  return grade === "무등급" ? grade : `${grade} 등급`;
}

/** 성장 가이드의 `**…**`: 현재 등급·목표 등급을 한 번씩 감싼다. 목표가 Basic·Advanced면 마지막 Expert 등급도 감쌀 수 있다. */
function markupOk(value: string, grade: string | null | undefined, nextGrade: string | null | undefined): boolean {
  const spans = [...value.matchAll(SPAN)].map(match => match[1] ?? "");
  if (value.replace(SPAN, "").includes("*")) return false;
  if (grade == null) return spans.length >= 1 && spans.length <= 3 && spans.every(span => GRADE_LABEL.test(span));
  const rest = [...spans];
  for (const label of nextGrade ? [gradeLabel(grade), gradeLabel(nextGrade)] : [gradeLabel(grade)]) {
    const at = rest.indexOf(label);
    if (at < 0) return false;
    rest.splice(at, 1);
  }
  const expert = rest.indexOf(EXPERT_LABEL);
  if ((nextGrade === "Basic" || nextGrade === "Advanced") && expert >= 0) rest.splice(expert, 1);
  return rest.length === 0;
}

/**
 * 후보 스킬의 문항 결과. 문항 수가 없거나 0이면 some, 정답 수가 0이면 득점률이 0일 때만 none이다.
 * 맞힌 문항이 없어도 득점률이 0보다 크면(서술형 부분 점수) some, 득점률이 없으면 알 수 없어 null이다.
 * backend validate_diagnostics.py의 skill_outcome과 같은 기준이다.
 */
export function skillOutcome(skill: { correctCount?: number | null; totalCount?: number | null; rate?: number | null }): SkillOutcome | null {
  const total = skill.totalCount ?? 0;
  if (total > 0 && skill.correctCount === total) return "all";
  if (total > 0 && skill.correctCount === 0) {
    if (skill.rate === 0) return "none";
    return isNumber(skill.rate) && skill.rate > 0 ? "some" : null;
  }
  return "some";
}

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

export interface HighlightSkill {
  title?: string; rate?: number | null; earned?: number | null; max?: number | null; correctCount?: number | null; totalCount?: number | null;
}
/** index는 스킬 순서(0부터). fill은 그쪽 기준 밖의 스킬로 채웠다는 표시다: 잘한 점이면 강점이 아닌 스킬(보완·집중 보완),
 *  보완할 점이면 보완·집중 보완 스킬이 모자라 채운 강점 스킬이다 */
export interface HighlightPick { index: number; fill: boolean }
export interface HighlightPicks { strengths: HighlightPick[]; weaknesses: HighlightPick[] }

/** 스킬 수준 단계: 0 강점 · 1 보완 · 2 집중 보완. 결과지 배지와 같은 기준(득점·배점이 있으면 정확한 값, 없으면 정답률). Python skill_tier와 같다 */
function skillTier(skill: HighlightSkill): 0 | 1 | 2 {
  const level = isNumber(skill.earned) && isNumber(skill.max) && skill.max > 0
    ? skillLevelOf(skill.earned, skill.max)
    : isNumber(skill.rate) ? skillLevel(skill.rate) : null;
  return level === "강점" ? 0 : level === "보완" ? 1 : 2;
}

/** 결과지 「강점」 배지와 같은 기준: 득점·배점이 있으면 득점/배점 75% 이상(정확한 값), 없으면 정답률 75 이상. Python is_strength와 같다 */
export function isStrengthSkill(skill: HighlightSkill): boolean {
  return skillTier(skill) === 0;
}

/**
 * 핵심 요약에 쓸 스킬. 모든 스킬에 정답률이 없으면 null. backend validate_diagnostics.py의 highlight_picks와 같다.
 * 진단문장 가이드(v13, 10/29 수령본)에 Contoso 11/9 요청(2_결과지 6번)을 더한 규칙이다.
 * 잘한 점: 늘 2개(스킬이 2개보다 적으면 그 수). 강점 → 보완 → 집중 보완 순으로 채우고, 같은 단계에서는 정답률 높은 순,
 *   같으면 맞힌 문항 수 많은 순, 그다음 문항 수 많은 순이다. 강점이 아닌 스킬로 채운 항목은 fill이다(맞힌 범위만 근거로 쓰고 강점 표현은 쓰지 않는다).
 * 보완할 점: 잘한 점에 쓰지 않은 스킬에서 고른다. 보완·집중 보완 스킬을 놓친 점수(배점−득점) 큰 순(같으면 정답률 낮은 순)으로 최대 2개,
 *   모자라면 남은 강점 스킬을 정답률 낮은 순으로 채운다(fill, 「강점이지만 더 다지면 좋을 영역」). 한 스킬은 한쪽에만 나오고, 끝 동률은 스킬 순서를 따른다.
 */
export function highlightPicks(skills: readonly HighlightSkill[] | null | undefined): HighlightPicks | null {
  if (!skills?.length || !skills.every(skill => isNumber(skill.rate))) return null;
  const rate = (index: number) => skills[index]!.rate as number;
  const lost = (index: number) => {
    const { earned, max } = skills[index]!;
    return isNumber(earned) && isNumber(max) ? max - earned : 0;
  };
  const count = (index: number, key: "correctCount" | "totalCount") => {
    const value = skills[index]![key];
    return isNumber(value) ? value : 0;
  };
  const order = skills.map((_, index) => index);
  const tier = order.map(index => skillTier(skills[index]!));
  const ranked = [...order].sort((a, b) => tier[a]! - tier[b]! || rate(b) - rate(a)
    || count(b, "correctCount") - count(a, "correctCount") || count(b, "totalCount") - count(a, "totalCount") || a - b);
  const strengths = ranked.slice(0, HIGHLIGHT_ITEMS);
  const rest = order.filter(index => !strengths.includes(index));
  const weak = rest.filter(index => tier[index]! > 0).sort((a, b) => lost(b) - lost(a) || rate(a) - rate(b) || a - b);
  const fill = rest.filter(index => tier[index] === 0).sort((a, b) => rate(a) - rate(b) || a - b);
  return {
    strengths: strengths.map(index => ({ index, fill: tier[index] !== 0 })),
    weaknesses: [
      ...weak.slice(0, HIGHLIGHT_ITEMS).map(index => ({ index, fill: false })),
      ...fill.slice(0, Math.max(0, HIGHLIGHT_ITEMS - weak.length)).map(index => ({ index, fill: true })),
    ],
  };
}

const nameLetters = (value: string): string => value.toLowerCase().replace(/[^\p{L}]/gu, "");

/** 스킬 이름을 글에서 찾을 때 쓰는 모양: 전체 이름, 괄호 앞, 괄호 안을 쉼표 등으로 나눈 조각. 글자(문자)만 남기고 두 글자 이상만 쓴다 */
function nameVariants(title: string): string[] {
  const variants = [nameLetters(title)];
  const open = /[(（]/u.exec(title);
  if (open && open.index > 0) {
    variants.push(nameLetters(title.slice(0, open.index)));
    const inner = title.slice(open.index + open[0].length).split(/[)）]/u)[0] ?? "";
    variants.push(...inner.split(NAME_SPLIT).map(nameLetters));
  }
  return [...new Set(variants)].filter(variant => [...variant].length >= 2);
}

/** 스킬마다 글에서 찾을 이름 모양. 다른 스킬과 똑같은 모양(예: 숫자만 다른 「영역 1」·「영역 2」)은 구별할 수 없어 뺀다 */
function skillNames(skills: readonly HighlightSkill[]): string[][] {
  const variants = skills.map(skill => nameVariants(skill.title ?? ""));
  const shared = new Set(variants.flatMap((own, i) => own.filter(v => variants.some((other, j) => j !== i && other.includes(v)))));
  return variants.map(own => own.filter(v => !shared.has(v)));
}

function firstSentence(value: string): string {
  const body = trim(value.split("**").join(""));
  const found = new RegExp(SENTENCE_END.source, "u").exec(body);
  return found ? body.slice(0, found.index + found[0].length) : body;
}

/** 핵심 요약 항목의 첫 문장이 가리키는 스킬 번호들. 더 긴 다른 스킬 이름 안에 든 짧은 이름(예: 「데이터베이스 설계」 안의 「데이터베이스」)은 세지 않는다 */
export function mentionedSkills(value: string, skills: readonly HighlightSkill[]): number[] {
  const text = nameLetters(firstSentence(value));
  const spans: [number, number, number][] = [];
  skillNames(skills).forEach((names, index) => {
    for (const variant of names) {
      for (let start = text.indexOf(variant); start >= 0; start = text.indexOf(variant, start + 1)) spans.push([start, start + variant.length, index]);
    }
  });
  const found = new Set<number>();
  for (const [start, end, index] of spans) {
    if (!spans.some(([oStart, oEnd, other]) => other !== index && oStart <= start && end <= oEnd && oEnd - oStart > end - start)) found.add(index);
  }
  return [...found].sort((a, b) => a - b);
}

/** 핵심 요약 항목이 정해진 스킬을 쓰는지, 강점·보완을 섞지 않는지, 강점이 아닌 스킬을 강점처럼 칭찬하지 않는지.
 *  정해진 스킬과 순서는 highlightPicks를 따른다. Python highlight_skill_flags와 같다 */
function highlightSkillFlags(key: "strengths" | "weaknesses", index: number, value: unknown, skills: readonly HighlightSkill[], picks: HighlightPicks): TextCheck[] {
  if (typeof value !== "string") return [];
  const mentioned = mentionedSkills(value, skills);
  const flags: TextCheck[] = [];
  const expected = picks[key][index];
  // 글에서 찾을 이름이 없으면(글자가 두 자 미만이거나 다른 스킬과 구별되지 않음) 언급 여부는 보지 않는다
  if (expected && skillNames(skills)[expected.index]!.length && !mentioned.includes(expected.index)) {
    flags.push({ code: "HIGHLIGHT_SKILL", message: `「${skills[expected.index]!.title}」 영역을 써야 합니다(잘한 점은 정답률 높은 순, 보완할 점은 놓친 점수 큰 순을 따릅니다).` });
  }
  const praised = new Set(picks.strengths.map(pick => pick.index));
  const wrong = key === "strengths" ? mentioned.filter(i => !praised.has(i)) : mentioned.filter(i => praised.has(i));
  if (wrong.length) {
    const names = `${wrong.map(i => `「${skills[i]!.title}」`).join("·")} 영역`;
    flags.push({ code: "HIGHLIGHT_CONFLICT", message: key === "strengths" ? `잘한 점으로 정해지지 않은 ${names}을 잘한 점에 썼습니다.` : `잘한 점에 쓴 ${names}을 보완할 점에도 썼습니다.` });
  }
  if (key === "strengths" && expected) {
    const skill = skills[expected.index]!;
    if (expected.fill && OVERPRAISE.test(value.split(skill.title ?? "").join(""))) {
      flags.push({ code: "HIGHLIGHT_OVERPRAISE", message: `강점 기준에 못 미치는 「${skill.title}」 영역에 강점 표현(탄탄 등)을 썼습니다. 맞힌 범위만 근거로 「~은 갖추고 계십니다」처럼 써야 합니다.` });
    }
    // 맞힌 문항이 없는 스킬(서술형 부분 점수도 없음)이 잘한 점에 들어간 경우의 문구는 Contoso 인재육성팀과 협의 중이다(11/9 요청 6번 5항). 정해질 때까지 검수에서 사람이 본다
    if (skill.correctCount === 0 && skillOutcome(skill) !== "some") {
      flags.push({ code: "HIGHLIGHT_NO_EVIDENCE", message: `맞힌 문항이 없는 「${skill.title}」 영역이 잘한 점에 들어갔습니다. 이 경우의 문구는 인재육성팀과 협의 중이라 검수에서 확인합니다.` });
    }
  }
  return flags;
}

/** 「Target 등급인·은·이 ○○」에 적힌 등급 이름 가운데 targetGrade와 다른 첫 이름, 없으면 null. targetGrade가 등급 이름이 아니면 점검하지 않는다. backend validate_diagnostics.py의 other_target_name과 같다. */
function otherTargetName(text: string, targetGrade: string): string | null {
  const wanted = targetGrade.toLowerCase();
  if (!GRADE_NAMES.includes(wanted)) return null;
  for (const found of text.matchAll(TARGET_NAMED_GRADE)) {
    const written = found[1] ?? "";
    if (written.toLowerCase() !== wanted) return written;
  }
  return null;
}

/**
 * 성장 가이드가 직급 Target 문장을 candidate의 값과 다르게 쓰면 그 사유, 아니면 null. targetAchieved가 boolean이 아니거나 targetGrade가 없으면(옛 결과) 점검하지 않는다.
 * 달성하지 못한 응시자의 Target이 다음 목표 등급보다 높으면 「눈앞」도 어긋남으로 본다(Target이 바로 다음 등급일 때만 눈앞이다).
 * 달성한 응시자에게 Target을 「눈앞」·「앞두」라고 쓴 것, 그리고 달성 여부와 상관없이 「Target 등급인 ○○」의 ○○이 targetGrade와 다른 것도 어긋남이다. backend validate_diagnostics.py의 target_flag와 같은 기준이다.
 */
function targetFlag(value: string, targetGrade: string | null | undefined, targetAchieved: boolean | null | undefined, nextGrade: string | null | undefined): string | null {
  if (typeof targetAchieved !== "boolean" || typeof targetGrade !== "string" || !targetGrade) return null;
  const text = value.split("**").join("");
  const other = otherTargetName(text, targetGrade);
  const otherName = other ? `직급 Target 등급(${targetGrade})과 다른 등급(${other})을 Target 등급이라고 썼습니다.` : null;
  if (targetAchieved) {
    if (TARGET_MISSED_CLAIM.test(text)) return `직급 Target 등급(${targetGrade})을 이미 달성했는데 달성하지 못했다고 썼습니다.`;
    if (otherName) return otherName;
    return TARGET_NEAR_AFTER_ACHIEVED.test(text) ? `직급 Target 등급(${targetGrade})을 이미 달성했는데 「눈앞」이라고 썼습니다.` : null;
  }
  if (TARGET_ACHIEVED_CLAIM.test(text)) return `직급 Target 등급(${targetGrade})을 아직 달성하지 못했는데 달성했다고 썼습니다.`;
  if (nextGrade !== targetGrade && TARGET_NEAR_CLAIM.test(text)) return `직급 Target 등급(${targetGrade})이 다음 목표 등급보다 높은데 「눈앞」이라고 썼습니다.`;
  return otherName;
}

/** 한 문장 항목의 점검 결과. kind: growth(성장 가이드) / highlight(핵심 요약 한 줄) / skill(스킬 코멘트) */
export function fieldFlags(kind: TextCheckKind, value: unknown, context: TextCheckContext = {}): TextCheck[] {
  if (typeof value !== "string" || !trim(value)) return [{ code: "EMPTY", message: "비어 있는 진단입니다." }];
  const flags: TextCheck[] = [];
  const add = (code: string, message: string) => flags.push({ code, message });
  const counts = (kind === "skill" && context.outcome ? OUTCOME_SENTENCES[context.outcome] : undefined) ?? SENTENCES[kind];
  const sentences = sentenceCount(value);
  if (!counts.includes(sentences)) {
    const wanted = counts.length === 1 ? `${counts[0]}문장` : `${counts[0]}~${counts[counts.length - 1]}문장`;
    add("SENTENCE_COUNT", `문장 수가 ${wanted}이어야 합니다 (현재 ${sentences}문장).`);
  }
  const [low, high] = LENGTHS[kind];
  const length = textLength(value);
  if (length < low || length > high) add("LENGTH_RANGE", `글자 수가 ${low}~${high}자 범위를 벗어났습니다 (현재 ${length}자).`);
  if (FORBIDDEN_WORDS.some(word => value.includes(word))) add("FORBIDDEN_WORD", "금지 표현(미흡·부족·취약·못함·실패)이 있습니다.");
  if ((kind === "skill" ? SKILL_NUMBER : DIGIT).test(value)) {
    add("FORBIDDEN_NUMBER", kind === "skill" ? "정답률·분수·점수 숫자는 쓸 수 없습니다." : "점수·문항 수 등 숫자는 쓸 수 없습니다.");
  }
  if (kind === "growth") {
    if (!markupOk(value, context.grade, context.nextGrade)) add("GRADE_MARKUP", "현재 등급과 목표 등급을 `**…**`로 한 번씩 감싸야 하며, 다른 `**` 표기는 쓸 수 없습니다.");
  } else if (value.includes("**") || (kind === "skill" && value.includes("등급"))) {
    add("GRADE_MARKUP", "등급 표현과 `**` 강조는 성장 가이드에서만 쓸 수 있습니다.");
  }
  if (BEYOND_EXPERT.test(value)) add("BEYOND_EXPERT", "Expert 이후(Tech Master·전문위원 등)의 경로는 언급할 수 없습니다.");
  if (comparisonMatch(value) !== null) add("COMPARISON", "비교·순위·외부 링크 표현이 있습니다.");
  if (INTERPRETATION.test(value)) add("INTERPRETATION", "문항 근거 밖의 점수 구성 해석이나 실무 역량 단정이 있습니다.");
  if (FORBIDDEN_CONTENT.test(value)) add("FORBIDDEN_CONTENT", "난이도·교육과정·예비 문항 등 진단에 쓸 수 없는 내용이 있습니다.");
  if (kind === "skill" && context.outcome && UNDETERMINED.test(value)) add("UNDETERMINED", "문항 결과(서술형 부분 점수 포함)가 있는데 이해 수준을 알 수 없다고 썼습니다.");
  if (kind === "growth") {
    const mismatch = targetFlag(value, context.targetGrade, context.targetAchieved, context.nextGrade);
    if (mismatch) add("TARGET_MISMATCH", mismatch);
  }
  return flags;
}

/** candidate가 없으면 등급·스킬 결과에 기대는 점검은 느슨하게 본다. */
export function textCheckResults(draft: DraftText, candidate?: DiagnosticCandidate): TextCheckResult[] {
  const outcomes = new Map((candidate?.skills ?? []).map(skill => [skill.title, skillOutcome(skill)]));
  const results: TextCheckResult[] = [];
  const add = (field: string, label: string, kind: TextCheckKind, value: string, context: TextCheckContext = {}) => {
    for (const { code, message } of fieldFlags(kind, value, context)) results.push({ field, label, code, message });
  };
  add("summary", "성장 가이드", "growth", draft.summary, {
    grade: candidate?.finalGrade ?? null, nextGrade: candidate?.nextGradeName ?? null,
    targetGrade: candidate?.targetGrade ?? null, targetAchieved: candidate?.targetAchieved ?? null,
  });
  const skills = candidate?.skills;
  const picks = Array.isArray(skills) ? highlightPicks(skills) : null;
  for (const [key, label, items] of [["strengths", "잘한 점", draft.strengths], ["weaknesses", "보완할 점", draft.weaknesses]] as const) {
    const wanted = picks ? picks[key].length : HIGHLIGHT_ITEMS;
    if (items.length !== wanted) results.push({ field: key, label, code: "ITEM_COUNT", message: `핵심 요약의 ${label}은 ${wanted}개여야 합니다 (현재 ${items.length}개).` });
    items.forEach((item, index) => {
      add(`${key}[${index}]`, `${label} ${index + 1}`, "highlight", item);
      if (picks && skills) {
        for (const { code, message } of highlightSkillFlags(key, index, item, skills, picks)) results.push({ field: `${key}[${index}]`, label: `${label} ${index + 1}`, code, message });
      }
    });
  }
  draft.skills.forEach((skill, index) => add(`skills[${index}]`, skill.title, "skill", skill.comment, { outcome: outcomes.get(skill.title) ?? null }));
  return results;
}

/** 검수 저장(초안 저장·검수 확정)이 막는 글자 수 범위. 처리의 문장 점검(LENGTHS)보다 훨씬 느슨하다: 점검에 걸린 문장은 검수 사유일 뿐 저장을 막지 않고, 저장은 빈 문장·과도하게 긴 문장만 막는다 */
export const SAVE_TEXT_LENGTH = { min: 5, max: 1000 } as const;
export interface SaveTextProblem { label: string; message: string }
/** 검수 저장 때 막는 문장들(글자 수 범위 밖 · 비교·순위·외부 링크). 문장 이름은 화면의 이름(성장 가이드 · 잘한 점 · 보완할 점 · 스킬)을 따른다 */
export function saveTextProblems(draft: DraftText): SaveTextProblem[] {
  const fields: [string, string][] = [["성장 가이드", draft.summary]];
  draft.strengths.forEach((value, index) => fields.push([`잘한 점 ${index + 1}`, value]));
  draft.weaknesses.forEach((value, index) => fields.push([`보완할 점 ${index + 1}`, value]));
  for (const skill of draft.skills) fields.push([`스킬 ${skill.title}`, skill.comment]);
  const problems: SaveTextProblem[] = [];
  for (const [label, value] of fields) {
    if (value.length < SAVE_TEXT_LENGTH.min || value.length > SAVE_TEXT_LENGTH.max) {
      problems.push({ label, message: `글자 수가 ${SAVE_TEXT_LENGTH.min}~${SAVE_TEXT_LENGTH.max}자 범위를 벗어났습니다 (현재 ${value.length}자).` });
      continue;
    }
    const hit = comparisonMatch(value);
    if (hit !== null) problems.push({ label, message: `비교·순위·외부 링크 표현(「${hit}」)이 있습니다.` });
  }
  return problems;
}
/** 저장을 막을 때 화면에 띄우는 문구: 어느 사람의 어느 문장이 왜 걸렸는지. 문제가 없으면 null */
export function saveTextMessage(who: string, problems: readonly SaveTextProblem[]): string | null {
  if (!problems.length) return null;
  const shown = problems.slice(0, 3).map(problem => `${problem.label}: ${problem.message}`).join(" / ");
  const more = problems.length > 3 ? ` 외 ${problems.length - 3}곳` : "";
  return `${who}의 진단 문장을 저장하지 않았습니다. ${shown}${more} 해당 문장을 고친 뒤 다시 저장하세요.`;
}

export function textCheckFlags(draft: DraftText, candidate?: DiagnosticCandidate): string[] {
  return textCheckResults(draft, candidate).map(item => `${item.label}: ${item.message}`);
}

export function parseReview(value: unknown): { required: boolean; reasons: { code: string; kind: string; detail: string }[] } | undefined {
  if (value === undefined) return undefined;
  const row = value as { required?: unknown; reasons?: unknown };
  if (!row || typeof row !== "object" || typeof row.required !== "boolean" || !Array.isArray(row.reasons)) throw new Error("review 형식 오류");
  const reasons = row.reasons.map(item => {
    const reason = item as Record<string, unknown>;
    if (!reason || typeof reason.code !== "string" || typeof reason.kind !== "string" || typeof reason.detail !== "string") throw new Error("review 사유 형식 오류");
    return { code: reason.code, kind: reason.kind, detail: reason.detail };
  });
  if (row.required !== reasons.length > 0) throw new Error("review 필요 여부와 사유가 일치하지 않습니다.");
  return { required: row.required, reasons };
}

/** 검수 사유 = 처리가 붙인 사유(데이터 이상·판정 불가) + 진단 문장 점검 실패. 처리의 review_targets와 같은 기준이다.
 *  scoring은 문장 점검이 쓰는 후보 정보(등급·스킬 결과)이며, 점수 합산 여부는 사유가 되지 않는다 */
export function reviewReasons(
  review: { reasons: { kind: string; detail: string }[] } | undefined, original: DraftText | undefined,
  scoring?: DiagnosticCandidate,
): ReviewReason[] {
  const reasons: ReviewReason[] = (review?.reasons ?? []).map(reason => ({
    kind: reason.kind === "판정 불가" ? "판정 불가" : "데이터 이상", detail: reason.detail }));
  for (const detail of original ? textCheckFlags(original, scoring) : []) reasons.push({ kind: "진단 문장 점검 실패", detail });
  return reasons;
}

export const REVIEW_CRITERIA = [
  "데이터 이상: 문항 합계와 응시자 총점 불일치, 대조 결과 불일치, 자격증명 표기 불일치",
  "판정 불가: 필수 기록(예: 바이브 응시 여부)이 없어 값을 확정할 수 없음",
  "진단 문장 점검 실패: 성장 가이드·핵심 요약·스킬 코멘트의 문장 수·글자 수, 등급 `**` 표기, 금지 표현·숫자, Expert 이후 언급, 비교·순위·외부 링크, 점수 구성 해석, 직급 Target 달성 여부와 어긋난 성장 가이드 표현",
  "확인 권장(검수 대상 아님): 바이브코딩 응시 대상 직무이거나 자격증 가점이 있어 점수가 여러 항목의 합산임. 안내만 하며 검수 건수·보류 상한에 세지 않음",
];
