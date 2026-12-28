// backend/intake_plan.py: 원본 확인표. 원본 파일 목록(SourceFile[])을 읽어 분야(차수)마다 처리할 수 있는지 한눈에 보이는 표를 만든다.
// 변환하지 않는다. 결과 객체는 Python이 plan.json으로 쓴 뒤 다시 읽은 것과 같은 모양이다 (정수는 number, 날짜는 문자열, Map·Set 없음).
// 이메일 · 이름은 싣지 않는다(인원 수 · 파일 이름 · 날짜만).
import { APP_CRITERIA_VERSION, CORE_SKILLS_EXCLUDE, CORE_SKILLS_PATTERN, CRITERIA_PATTERN, HR_PATTERN, MAPPING_PATTERN, MASKED_EMAIL, APPLIED, NOT_APPLIED } from "./crConstants.ts";
import type { Catalog } from "./coreSkillDefinitions.ts";
import { loadCoreSkillDefinitions, skillsForStandardField, usesMappingSkills } from "./coreSkillDefinitions.ts";
import { examDay, loadAliases, loadHr, safeApplicationRound, trackRoster } from "./crPeople.ts";
import type { HrResult, Person } from "./crPeople.ts";
import { bundleRolesJob, completedOtherFields, fieldCompletersJob, hasMonitoFiles, otherRoundCompletersJob } from "./crRun.ts";
import { chooseWordJob, emailOf, findFile, mappingSheet, matchTitles, monitoKey, parseMapping, parseQuestionDoc, pickLatest, records, resolveWordSkills, rowsOf, scanInputs, scoreColumnsOf, text, warmAllSheets, warmRows, warmWord } from "./crSources.ts";
import type { Inventory } from "./crSources.ts";
import { ConversionError, CoreSkillDefinitionError } from "./errors.ts";
import { casefold } from "./pyvalue.ts";
import * as std from "./standardNames.ts";
import { state } from "./types.ts";
import type { RunLog, SourceFile } from "./types.ts";
import { progress, runSync } from "./yielding.ts";
import type { Job } from "./yielding.ts";

export const SCHEMA = "intake-plan-v1";
export const ROLE_LABELS: Readonly<Record<string, string>> = {
  quiz: std.KIND_LABEL.quiz,
  results: std.KIND_LABEL.results,
  links: std.KIND_LABEL.links,
  word: "문항 Word",
  mapping: "핵심스킬 매핑 Excel",
  hr: "인사기본사항 Excel",
  criteria: "기술인증제 및 기준 정보 통합파일",
};

export interface PlanExcluded {
  notApplied: number;
  blank: number;
  unreadable: number;
  took: number;
}

export interface PlanSitting {
  key: string;
  label: string;
  field: string;
  round: number;
  online: boolean;
  files: { quiz: string | null; results: string | null; links: string | null; word: string | null; mapping: string | null };
  missing: string[];
  mappingNeeded: boolean | null;
  applicants: number;
  participants: number | null;
  headcount: number;
  excluded: PlanExcluded;
  examDate: string | null;
  examDates: Record<string, number>;
  criteriaVersion: string;
  issues: string[];
  notes: string[];
  ready: boolean;
}

export interface PlanHr {
  file: string;
  people: number;
  rows: number;
  applied: number;
  notApplied: number;
  unconfirmed: number;
  roundUnreadable: number;
}

export interface Plan {
  schema: string;
  year: number;
  keyed: boolean;
  criteriaVersion: string;
  roleLabels: Record<string, string>;
  shared: {
    hr: string | null;
    mapping: string | null;
    criteria: string | null;
    coreSkills: string | null;
    problems: Record<string, string>;
  };
  hr: PlanHr | null;
  sittings: PlanSitting[];
  ready: string[];
  unused: Array<{ name: string; reason: string }>;
  scannedFiles: number;
  filteredFields?: string[];
}

// buildPlan 옵션: Python build_plan의 인자 중 roots 밖의 것. 파일 인자는 SourceFile(없으면 이름 규칙으로 files에서 찾는다)
export interface PlanOptions {
  hrFile?: SourceFile | null; // --hr-file
  mappingFile?: SourceFile | null; // --mapping-file
  criteriaFile?: SourceFile | null; // --criteria-file
  coreSkillsFile?: SourceFile | null; // --core-skills-file
  nameAliases?: SourceFile | null; // --name-aliases (null이면 내장 기본 별칭표)
  criteriaVersion?: string;
  fields?: readonly string[] | null; // 이 분야의 줄만 만든다
  inputFolders?: number; // 입력 폴더 수 (찾지 못했을 때 문구의 「N곳」에만 쓴다)
}

// mainPlan 인자: intake_plan의 명령줄 옵션 (--input-dir은 files 배열, --output은 outputLabel로 대신한다)
export interface PlanArgs extends PlanOptions {
  field?: readonly string[] | null; // --field (여러 번)
  outputLabel?: string; // [완료] 줄에 적는 확인표 경로 (기본 plan.json)
}

// 오류 문구 속 마스킹된 이메일까지 지운다(이 JSON에는 사람 정보를 싣지 않는다)
function clean(message: unknown): string {
  return String(message).replace(MASKED_EMAIL, "(이메일)");
}

function messageOf(error: ConversionError): string {
  return clean(error.message);
}

// 공용 파일 하나 → [파일, 문제]. 못 찾거나 최신 후보가 여럿이면 파일 없이 문제를 돌려준다
function lookup(
  explicit: SourceFile | null | undefined,
  roots: readonly SourceFile[],
  pattern: string,
  label: string,
  option: string,
  older: Array<[string, string]>,
  exclude: readonly string[] = [],
  rootCount = 1,
): [SourceFile | null, string | null] {
  if (explicit) return [explicit, null];
  try {
    return [findFile(roots, pattern, label, exclude, option, older, rootCount), null];
  } catch (error) {
    if (error instanceof ConversionError) return [null, messageOf(error)];
    throw error;
  }
}

function roundOf(person: Person): number | null {
  const round = safeApplicationRound(person["신청차수"]);
  return round < 0 ? null : round;
}

function hrSummary(hr: HrResult, path: SourceFile): PlanHr {
  let unreadable = 0;
  for (const rows of hr.groups.values()) {
    if (std.TARGET_FIELDS.includes(text(rows[0]["신청분야"])) && roundOf(rows[0]) === null) unreadable += 1;
  }
  const application = hr.application;
  return {
    file: path.name,
    people: hr.groups.size,
    rows: hr.rows,
    applied: application.applied,
    notApplied: application.notApplied,
    unconfirmed: application.unconfirmed,
    roundUnreadable: unreadable,
  };
}

// 파일이 없는 분야·차수의 신청자 수: 신청 X가 아닌 사람(신청 O · 신청여부 미확인). 응시 기록이 없으므로 sittingRow의 applicants와 같다
function applicantCount(hr: HrResult, sitting: std.Sitting): number {
  let count = 0;
  for (const [email, rows] of hr.groups) {
    if (text(rows[0]["신청분야"]) === sitting.field && hr.status.get(email) !== NOT_APPLIED && roundOf(rows[0]) === sitting.round) count += 1;
  }
  return count;
}

// 이 분야·차수 신청자 가운데 대상(applied)에 들지 않아 NotApplied 시트로 가는 사람 수. 신청여부가 비었거나 읽을 수 없는 사람은 신청자로 두고
// 신청 X여도 응시를 마친 사람은 응시자로 넣으므로(11/9 요청서 · J76) 실제로는 응시하지 않은 신청 X만 남고 blank · unreadable · took는 0이다.
// 다른 분야에서 응시를 마친 사람(takenElsewhere)은 그 분야 결과로 가므로 변환기처럼 여기서 세지 않는다 (J72)
function excludedCounts(
  hr: HrResult,
  sitting: std.Sitting,
  done: ReadonlySet<string>,
  applied: ReadonlySet<string>,
  takenElsewhere: ReadonlySet<string>,
): PlanExcluded {
  const counts: PlanExcluded = { notApplied: 0, blank: 0, unreadable: 0, took: 0 };
  for (const [email, rows] of hr.groups) {
    const status = hr.status.get(email);
    if (status === APPLIED || applied.has(email) || takenElsewhere.has(email)) continue;
    if (text(rows[0]["신청분야"]) !== sitting.field || roundOf(rows[0]) !== sitting.round) continue;
    counts[status === NOT_APPLIED ? "notApplied" : hr.statusBlank.has(email) ? "blank" : "unreadable"] += 1;
    if (done.has(email)) counts.took += 1;
  }
  return counts;
}

// Monito 문항별 결과의 응시 완료자 → [이메일 집합 또는 null(파일 없음), 문제]
function* readDone(sitting: std.Sitting, inventory: Inventory): Job<[Set<string> | null, string | null]> {
  const found = inventory.monito.get(monitoKey(sitting.base, "quiz"));
  if (!found || found.length === 0) return [null, null];
  try {
    const path = pickLatest(found, std.KIND_LABEL.quiz);
    yield* warmRows(path);
    const rows = records(path, null, ["이메일", "상태"]);
    const done = new Set<string>();
    for (const row of rows) if (text(row.get("상태")) === "완료") done.add(emailOf(row.get("이메일")));
    return [done, null];
  } catch (error) {
    if (error instanceof ConversionError) return [null, messageOf(error)];
    throw error;
  }
}

// Monito results에서 people의 시작시간 → [{날짜: 인원}, 결과 파일에 없는 사람 수, 문제]. 날짜는 오름차순으로 적는다(Python은 집합 순서라 실행마다 다르다)
function* readExamDays(sitting: std.Sitting, inventory: Inventory, people: ReadonlySet<string>): Job<[Record<string, number>, number, string | null]> {
  const found = inventory.monito.get(monitoKey(sitting.base, "results"));
  if (!found || found.length === 0) return [{}, 0, null];
  let rows: Map<string, Map<string, unknown>>;
  const days = new Map<string, number>();
  try {
    const path = pickLatest(found, std.KIND_LABEL.results);
    yield* warmRows(path);
    rows = new Map();
    for (const row of records(path, null, ["이메일", "시작시간"])) rows.set(emailOf(row.get("이메일")), row);
    for (const email of people) {
      const row = rows.get(email);
      if (row === undefined) continue;
      const day = examDay(row.get("시작시간")).isoformat();
      days.set(day, (days.get(day) ?? 0) + 1);
    }
  } catch (error) {
    if (error instanceof ConversionError) return [{}, 0, messageOf(error)];
    throw error;
  }
  let missing = 0;
  for (const email of people) if (!rows.has(email)) missing += 1;
  const sorted: Record<string, number> = {};
  for (const day of [...days.keys()].sort()) sorted[day] = days.get(day) as number;
  return [sorted, missing, null];
}

// 문항 Word를 읽어 → [고른 Word 이름, 핵심스킬 매핑이 필요한가]. Word와 Monito 열이 맞는지, 매핑이 문항을 덮는지도 본다.
// Word의 출제영역으로 스킬을 정할 수 있는 문항은 매핑이 필요 없다(정의 파일 catalog가 있을 때).
function* checkWord(
  sitting: std.Sitting,
  inventory: Inventory,
  quizPath: SourceFile | null,
  mappingPath: SourceFile | null,
  issues: string[],
  notes: string[] | null = null,
  catalog: Catalog | null = null,
): Job<[string | null, boolean | null]> {
  const sets = inventory.word.get(sitting.field);
  if (!sets || sets.size === 0) return [null, null];
  if (sets.size > 1 && quizPath === null) {
    issues.push("문항 Word의 Set이 여럿이라 Monito 문항별 결과가 있어야 어느 Set인지 고를 수 있다");
    return [null, null];
  }
  let word: SourceFile;
  let questions: ReturnType<typeof parseQuestionDoc>[0];
  try {
    word = yield* chooseWordJob(sitting, inventory, quizPath as SourceFile);
    yield* warmWord(word);
    questions = parseQuestionDoc(word)[0];
  } catch (error) {
    if (error instanceof ConversionError) {
      issues.push(messageOf(error));
      return [null, null];
    }
    throw error;
  }
  if (usesMappingSkills(sitting.field, state.year)) {
    // J113: 매핑 판정 분야의 2026년 회차는 Word를 보지 않고 매핑 파일로만 스킬을 정한다 (crBuild.buildTrack과 같다)
    for (const question of questions) delete question.skill;
  } else if (catalog !== null && catalog.standardFields.some((entry) => entry.standard === sitting.field)) {
    const resolved = resolveWordSkills(questions, skillsForStandardField(catalog, sitting.field));
    if (resolved.byDetail && notes !== null) notes.push(`Word 출제영역의 세부 항목으로 핵심스킬을 짐작한 문항이 ${resolved.byDetail}개 있다 (Contoso 확인 필요)`);
  }
  const needed = questions.some((question) => !question.skill);
  const total = questions.reduce((sum, question) => sum + question.max, 0);
  if (total !== 100) issues.push(`문항 배점 합계가 ${total}점이다 (100점이어야 한다)`);
  if (quizPath !== null) {
    yield* warmRows(quizPath);
    try {
      scoreColumnsOf(rowsOf(quizPath)[0], questions.map((question) => question.title), sitting.label);
    } catch (error) {
      if (!(error instanceof ConversionError)) throw error;
      issues.push(messageOf(error));
    }
  }
  if (needed && mappingPath !== null) {
    let mapping: Array<[string, string]> | null = null;
    try {
      const sheetName = mappingSheet(mappingPath, word, sitting);
      yield* warmRows(mappingPath, sheetName);
      mapping = parseMapping(mappingPath, sheetName);
    } catch (error) {
      if (!(error instanceof ConversionError)) throw error;
      issues.push(messageOf(error));
    }
    if (mapping !== null) {
      const found = matchTitles(questions.map((question) => question.title), mapping.map(([title]) => title));
      const unmapped = questions.filter((question, index) => !question.skill && found[index] === null).length;
      if (unmapped) issues.push(`핵심스킬 매핑에 없는 문항이 ${unmapped}개 있다`);
    }
  }
  return [word.name, needed];
}

interface Shared {
  mapping: SourceFile | null;
  criteria: SourceFile | null;
  catalog: Catalog | null;
}

function* sittingRow(
  sitting: std.Sitting,
  year: number,
  hr: HrResult | null,
  inventory: Inventory,
  shared: Shared,
  criteriaVersion: string,
  elsewhere: ReadonlySet<string>,
  holder: boolean,
  takenElsewhere: ReadonlySet<string> = new Set(),
): Job<PlanSitting> {
  const issues: string[] = [];
  const notes: string[] = [];
  const found = {} as Record<std.MonitoKind, SourceFile[] | undefined>;
  const names = {} as Record<std.MonitoKind, string | null>;
  for (const kind of std.MONITO_KINDS) {
    const paths = inventory.monito.get(monitoKey(sitting.base, kind));
    found[kind] = paths;
    try {
      names[kind] = paths && paths.length ? pickLatest(paths, std.KIND_LABEL[kind]).name : null;
    } catch (error) {
      if (!(error instanceof ConversionError)) throw error;
      names[kind] = null;
      issues.push(messageOf(error));
    }
  }
  const quizFound = found.quiz;
  let quizPath: SourceFile | null = null;
  if (quizFound && quizFound.length) {
    try {
      quizPath = pickLatest(quizFound, std.KIND_LABEL.quiz);
    } catch (error) {
      if (!(error instanceof ConversionError)) throw error;
      quizPath = null;
    }
  }
  const [done, doneProblem] = yield* readDone(sitting, inventory);
  if (doneProblem) issues.push(doneProblem);
  const mappingPath = shared.mapping;
  const [wordName, mappingNeeded] = yield* checkWord(sitting, inventory, quizPath, mappingPath, issues, notes, shared.catalog);

  const missing: string[] = std.MONITO_KINDS.filter((kind) => !found[kind] || found[kind]!.length === 0);
  if (!inventory.word.get(sitting.field)?.size) missing.push("word");
  if (mappingNeeded && mappingPath === null) missing.push("mapping");
  if (hr === null) missing.push("hr");
  if (shared.criteria === null) missing.push("criteria");

  let applicants = 0;
  let participants = 0;
  let headcount = 0;
  let excluded: PlanExcluded = { notApplied: 0, blank: 0, unreadable: 0, took: 0 };
  let examDate: string | null = null;
  let examDates: Record<string, number> = {};
  if (hr !== null) {
    const doneSet: ReadonlySet<string> = done ?? new Set<string>();
    // 변환기와 같은 기본 규칙: 신청여부가 O가 아니어도 Monito 응시를 마친 사람은 응시자다 (11/9 요청서 · J76, 옛 엄격 규칙 J32 ③을 대신함)
    const roster = trackRoster(hr, sitting.field, sitting.round, doneSet);
    const applied = new Set(roster.trackPeople.keys());
    applicants = applied.size;
    excluded = excludedCounts(hr, sitting, doneSet, applied, takenElsewhere);
    // 신청 분야가 이 분야가 아닌(표준 분야이거나 빈 칸) 응시 완료자도 응시한 이 분야로 결과를 만든다 (Contoso 11/9 회신 · J72)
    const cross = new Set([...doneSet].filter((email) => {
      const rows = hr.groups.get(email);
      if (!rows) return false;
      const appliedField = text(rows[0]["신청분야"]);
      return appliedField !== sitting.field && (appliedField === "" || std.NOTICE_OF.has(appliedField));
    }));
    const taken = new Set([...doneSet].filter((email) => applied.has(email) || cross.has(email)));
    participants = taken.size;
    const members = holder ? new Set([...applied].filter((email) => !elsewhere.has(email) && !takenElsewhere.has(email))) : new Set<string>();
    headcount = new Set([...taken, ...members]).size;
    const byResult = [...doneSet].filter((email) => roster.byResultRound.has(email)).length;
    if (byResult) notes.push(`인사 파일의 신청차수가 다른 응시 완료자 ${byResult}명은 Monito 결과 차수(${sitting.round}차수)로 처리한다`);
    if (cross.size) notes.push(`신청 분야가 이 분야가 아닌 응시 완료자 ${cross.size}명은 응시한 이 분야로 결과를 만든다 (Contoso 11/9 회신)`);
    const stray = [...doneSet].filter((email) => {
      const rows = hr.groups.get(email);
      return rows === undefined || (text(rows[0]["신청분야"]) !== sitting.field && !cross.has(email));
    });
    // 인사 파일에 없거나 신청 분야 표기를 읽을 수 없는 다른 분야 응시 완료자 · results에 없는 응시자는 처리를 막지 않는다. 그 사람만 빼고 검토 대상으로 알린다
    if (stray.length) notes.push(`Monito 응시 완료자 중 ${stray.length}명은 인사 파일에 없거나 신청 분야 표기를 읽을 수 없어 결과를 만들지 않는다 (검토 필요)`);
    const notO = [...taken].filter((email) => hr.status.get(email) !== APPLIED).length;
    if (notO) notes.push(`신청여부가 O가 아닌데 응시를 마친 ${notO}명은 응시한 이 분야로 결과를 만든다 (11/9 요청서 · J76)`);
    if (done !== null) {
      if (taken.size === 0) issues.push("대상에 들어가는 응시 완료자가 없다");
      const [days, noResult, problem] = yield* readExamDays(sitting, inventory, taken);
      examDates = days;
      if (problem) issues.push(problem);
      if (noResult) notes.push(`최종 점수(results) 파일에 없는 응시자 ${noResult}명은 결과 없음(미응시)으로 처리한다 (검토 필요)`);
      const dayList = Object.keys(examDates);
      if (dayList.length === 1) {
        examDate = dayList[0];
      } else if (dayList.length > 1) {
        const listed = dayList.map((day) => `${day} ${examDates[day]}명`).join(", ");
        issues.push(`응시일이 여러 날이다 (${listed}). 회차 하나에는 시험일 하나만 쓸 수 있다`);
      }
    }
  }
  return {
    key: std.sittingBatchKey(sitting, year),
    label: sitting.label,
    field: sitting.field,
    round: sitting.round,
    online: sitting.online,
    files: {
      quiz: names.quiz,
      results: names.results,
      links: names.links,
      word: wordName,
      mapping: mappingNeeded && shared.mapping ? shared.mapping.name : null,
    },
    missing,
    mappingNeeded,
    applicants,
    participants: done !== null ? participants : null,
    headcount,
    excluded,
    examDate,
    examDates,
    criteriaVersion,
    issues,
    notes,
    ready: missing.length === 0 && issues.length === 0,
  };
}

// 파일 목록을 읽어 확인표(객체)를 만든다. 아무것도 쓰지 않는다.
// options.fields: 분야 이름 모음. 주면 그 분야의 줄만 만든다(줄 내용은 전체를 만들 때와 같다: 같은 분야 안에서만 오프라인·온라인을 나누므로).
export function buildPlan(roots: readonly SourceFile[], options: PlanOptions = {}): Plan {
  return runSync(buildPlanJob(roots, options));
}

// buildPlan의 본체: 같은 확인표를 만들되 큰 읽기(인사 · 핵심스킬 정의 · 차수별 파일) 앞에서 양보한다
export function* buildPlanJob(roots: readonly SourceFile[], options: PlanOptions = {}): Job<Plan> {
  const criteriaVersion = options.criteriaVersion ?? APP_CRITERIA_VERSION;
  const rootCount = options.inputFolders ?? 1;
  const wanted = options.fields && options.fields.length ? new Set(options.fields) : null;
  const older: Array<[string, string]> = [];
  const problems = new Map<string, string | null>();
  const [hrPath, hrProblem] = lookup(options.hrFile, roots, HR_PATTERN, "인사기본사항", "--hr-file", older, [], rootCount);
  problems.set("hr", hrProblem);
  const [mappingPath, mappingProblem] = lookup(options.mappingFile, roots, MAPPING_PATTERN, "문항별 핵심스킬 매핑", "--mapping-file", older, [], rootCount);
  problems.set("mapping", mappingProblem);
  const [criteriaPath, criteriaProblem] = lookup(options.criteriaFile, roots, CRITERIA_PATTERN, "기술인증제 및 기준 정보 통합파일", "--criteria-file", older, [], rootCount);
  problems.set("criteria", criteriaProblem);
  const [corePath] = lookup(options.coreSkillsFile, roots, CORE_SKILLS_PATTERN, "기술분야별 핵심스킬 정의", "--core-skills-file", older, CORE_SKILLS_EXCLUDE, rootCount);
  let hr: HrResult | null = null;
  let hrInfo: PlanHr | null = null;
  if (hrPath !== null) {
    yield progress("plan", "인사 파일 읽는 중", 0, 1);
    yield* warmRows(hrPath);
    try {
      hr = loadHr(hrPath, loadAliases(options.nameAliases ?? null));
      hrInfo = hrSummary(hr, hrPath);
    } catch (error) {
      if (!(error instanceof ConversionError)) throw error;
      problems.set("hr", messageOf(error));
    }
  }
  yield progress("plan", "원본 파일 훑는 중", 0, 1);
  const inventory = scanInputs(roots, [hrPath, mappingPath, criteriaPath, corePath]);
  let catalog: Catalog | null = null;
  if (corePath !== null) {
    yield progress("plan", "핵심스킬 정의 읽는 중", 0, 1);
    yield* warmAllSheets(corePath, false);
    try {
      catalog = loadCoreSkillDefinitions(corePath);
    } catch (error) {
      if (!(error instanceof ConversionError || error instanceof CoreSkillDefinitionError)) throw error;
      catalog = null;
    }
  }
  const shared: Shared = { mapping: mappingPath, criteria: criteriaPath, catalog };

  const withFiles = [...std.ALL_SITTINGS.values()].filter((sitting) => (wanted === null || wanted.has(sitting.field)) && hasMonitoFiles(sitting, inventory));
  const covered = new Set(withFiles.map((sitting) => `${sitting.field}\u0000${sitting.round}`));
  const [elsewhere, holders] = yield* bundleRolesJob(withFiles, inventory);
  const byField = yield* fieldCompletersJob(withFiles, inventory);
  const otherRounds = yield* otherRoundCompletersJob(withFiles, inventory);
  const rows: PlanSitting[] = [];
  for (const [index, sitting] of withFiles.entries()) {
    yield progress("plan", `${sitting.label} 확인 중`, index, withFiles.length);
    rows.push(yield* sittingRow(sitting, state.year, hr, inventory, shared, criteriaVersion, elsewhere.get(sitting.label) ?? new Set<string>(), holders.has(sitting.label),
      new Set([...completedOtherFields(byField, sitting.field), ...(otherRounds.get(sitting.label) ?? [])])));
  }
  // 파일은 없는데 인사 파일에 신청자가 있는 분야·차수도 빨간 줄로 보여 준다(온라인 응시는 신청자를 따로 알 수 없어 파일이 있을 때만)
  if (hr !== null) {
    for (const sitting of std.ALL_SITTINGS.values()) {
      if (wanted !== null && !wanted.has(sitting.field)) continue;
      if (!sitting.online && !covered.has(`${sitting.field}\u0000${sitting.round}`) && applicantCount(hr, sitting)) {
        rows.push(yield* sittingRow(sitting, state.year, hr, inventory, shared, criteriaVersion, new Set<string>(), true, completedOtherFields(byField, sitting.field)));
      }
    }
  }
  const order = new Map([...std.ALL_SITTINGS.keys()].map((label, index) => [label, index] as [string, number]));
  rows.sort((a, b) => (order.get(a.label) as number) - (order.get(b.label) as number));
  const sharedProblems: Record<string, string> = {};
  for (const [role, problem] of problems) if (problem && role !== "mapping") sharedProblems[role] = problem;
  const plan: Plan = {
    schema: SCHEMA,
    year: state.year,
    keyed: true,
    criteriaVersion,
    roleLabels: { ...ROLE_LABELS },
    shared: {
      hr: hrPath ? hrPath.name : null,
      mapping: mappingPath ? mappingPath.name : null,
      criteria: criteriaPath ? criteriaPath.name : null,
      coreSkills: corePath ? corePath.name : null,
      problems: sharedProblems,
    },
    hr: hrInfo,
    sittings: rows,
    ready: rows.filter((row) => row.ready).map((row) => row.key),
    unused: [...inventory.outOfRule, ...inventory.unused].map(([name, reason]) => ({ name, reason: clean(reason) })),
    scannedFiles: inventory.scanned,
  };
  if (wanted !== null) plan.filteredFields = [...wanted].sort();
  return plan;
}

// --field 값 → 표준 분야 이름(대소문자 무관). 모르면 null
export function knownField(value: string): string | null {
  const key = casefold(std.norm(value));
  for (const field of std.SITTINGS_OF_FIELD.keys()) if (casefold(field) === key) return field;
  return null;
}

// intake_plan.main: 확인표 객체를 돌려준다. 실패하면 「[실패] …」 줄을 log에 적고 ConversionError를 던진다
// (Python은 같은 줄을 stderr에 적고 종료 코드 1을 돌려준다). 성공하면 「[완료] …」 줄을 log에 적는다.
export function mainPlan(args: PlanArgs, log: RunLog, files: readonly SourceFile[]): Plan {
  return runSync(mainPlanJob(args, log, files));
}

// mainPlan의 본체
export function* mainPlanJob(args: PlanArgs, log: RunLog, files: readonly SourceFile[]): Job<Plan> {
  const requested = args.field ?? [];
  const fields = requested.map(knownField);
  const unknown = requested.filter((_, index) => fields[index] === null);
  if (unknown.length) {
    const message = `--field 「${unknown.join(", ")}」은(는) 표준 분야 이름이 아닙니다 (분야: ${[...std.SITTINGS_OF_FIELD.keys()].join(", ")})`;
    log.print(`[실패] ${message}`);
    throw new ConversionError(message);
  }
  const plan = yield* buildPlanJob(files, {
    hrFile: args.hrFile,
    mappingFile: args.mappingFile,
    criteriaFile: args.criteriaFile,
    coreSkillsFile: args.coreSkillsFile,
    nameAliases: args.nameAliases,
    criteriaVersion: args.criteriaVersion,
    inputFolders: args.inputFolders,
    fields: fields as string[],
  });
  log.print(`[완료] 분야 ${plan.sittings.length}개 중 처리 가능 ${plan.ready.length}개 → ${args.outputLabel ?? "plan.json"}`);
  return plan;
}
