// convert_real_inputs.py 864–1300줄: build_track · write_question_doc · sitting_key · make_reproducible · write_track.
// 파일 쓰기(openpyxl/python-docx + make_reproducible)는 xlsxWrite.ts · docxWrite.ts가 바이트로 돌려주고, 여기서는 OutputTree에 넣는다.
import { ConversionError, MissingFileError, MissingSheetError, cross, single, withFault } from "./errors.ts";
import { cmpPy, numericValue, PyFloat } from "./pyvalue.ts";
import type { Cell, PyDate } from "./pyvalue.ts";
import { state } from "./types.ts";
import { vibeEnabled } from "./processInputs.ts";
import type { OutputTree, SourceFile } from "./types.ts";
import { progress, runSync } from "./yielding.ts";
import type { Job } from "./yielding.ts";
import {
  APPLIED, APP_CRITERIA_VERSION, CLASSIFICATION, HISTORY_VALID_YEARS, HR_BONUS_CERT, JUDGING_COLUMNS, NOT_APPLIED, NOT_APPLIED_COLUMNS, NOT_APPLIED_SHEET, PROFILE,
  RANK_CODES, UNCONFIRMED,
} from "./crConstants.ts";
import {
  emailOf, emailShaped, mappingSheet, matchTitles, numberRepeatedTitles, parseMapping, parseQuestionDoc, plain, records, resolveWordSkills,
  scoreColumnsOf, shown, sheetRows, sittingFor, text, warmRows, warmWord,
} from "./crSources.ts";
import type { Question } from "./crSources.ts";
import {
  applyCoreDefinitions, examDay, fieldMismatchHint, hasVibeValue, historyExpiry, number, subjectParticle, testAddress,
  safeApplicationRound, trackRoster, vibeEntry,
} from "./crPeople.ts";
import { ALL_SITTINGS_OF_FIELD, NOTICE_OF, TARGET_FIELDS, sittingBatchKey } from "./standardNames.ts";
import type { Sitting } from "./standardNames.ts";
import { linkProblem } from "./linkRule.ts";
import { FLAT_COLUMNS, skillsForStandardField, toFlatRows, usesMappingSkills } from "./coreSkillDefinitions.ts";
import type { Catalog } from "./coreSkillDefinitions.ts";
import { makeReproducible, spreadsheetBytesJob } from "./xlsxWrite.ts";
import { questionDocBytes, questionDocBytesJob } from "./docxWrite.ts";

export { makeReproducible };

// ── 반환·인자 모양 ──
// 키가 고정 문자열인 레코드는 객체, 데이터에서 온 키(이메일·열 이름)를 가진 것은 Map이다. 값을 꺼낼 때는 getKey가 둘 다 읽는다.
export type TrackFiles = Record<string, SourceFile | null | undefined> | Map<string, SourceFile | null | undefined>;
export interface Report {
  warnings: string[];
  /** 고칠 것은 없고 처리 방식만 알리는 줄 ([안내]로 찍는다) */
  notices: string[];
  assumptions: string[];
  [key: string]: unknown;
}
export type { Question };
// 파일 이름 → [source_type, {시트 이름 → 행들}]. 삽입 순서가 파일·시트 순서다.
export type BuiltSheets = Map<string, [string, Map<string, Cell[][]>]>;
export interface Built {
  sheets: BuiltSheets;
  questions: Question[];
  report: Report;
}

export type CoreCatalog = Catalog;

type Dict = Map<string, unknown> | Record<string, unknown>;

// convert_real_inputs.py word_gaps_message — 정답·해설이 빈 Word 문항을 한 번에 모아 알린다(「서술형/주관식」 칸 이름을 요구하는 것으로 읽히지 않게)
export function wordGapsMessage(track: string, gaps: readonly string[]): string {
  return (
    `${track}: Word 문항 ${gaps.length}개에 정답이나 해설이 비어 있습니다 - ${gaps.join(", ")}. ` +
    "문항 표마다 왼쪽 칸 이름에 「정답」이 들어간 줄(정답, 주관식 정답, 단답식 정답 등)과 「해설」 줄의 오른쪽 칸을 채워 주세요. 정답 칸은 그림만 있어도 됩니다."
  );
}

// convert_real_inputs.py word_skipped_tables_warning
export function wordSkippedTablesWarning(track: string, skipped: readonly string[]): string {
  return `${track}: Word에서 「문제제목」 줄이 없는 문항 표 ${skipped.length}개(${skipped.join(", ")})를 건너뛰었다. 문항이 빠졌다면 그 표에 「문제제목」 줄을 넣어야 한다`;
}

// 딕셔너리 값 읽기: 없으면 null (Python의 .get(key)과 같다)
function getKey(container: Dict | null | undefined, key: string): any {
  if (container === null || container === undefined) return null;
  const value = container instanceof Map ? container.get(key) : (container as Record<string, unknown>)[key];
  return value === undefined ? null : value;
}

function entriesOf<V>(container: Map<string, V> | Record<string, V>): Array<[string, V]> {
  return container instanceof Map ? [...container.entries()] : Object.entries(container);
}

// Python 참/거짓
function truthy(value: unknown): boolean {
  if (value === null || value === undefined || value === false || value === "" || value === 0) return false;
  if (value instanceof PyFloat) return value.value !== 0;
  if (Array.isArray(value)) return value.length > 0;
  if (value instanceof Map || value instanceof Set) return value.size > 0;
  return true;
}

function bump<K>(counter: Map<K, number>, key: K): void {
  counter.set(key, (counter.get(key) ?? 0) + 1);
}

function countOf<K>(counter: Map<K, number>, key: K): number {
  return counter.get(key) ?? 0;
}

// float(...) 결과는 정수값이어도 float다
function toFloat(value: number | PyFloat): PyFloat {
  return value instanceof PyFloat ? value : new PyFloat(value);
}

function sortedStrings(items: Iterable<string>): string[] {
  return [...items].sort(cmpPy);
}

function intersect(a: ReadonlySet<string>, b: ReadonlySet<string>): Set<string> {
  return new Set([...a].filter((item) => b.has(item)));
}

function difference(a: Iterable<string>, b: ReadonlySet<string>): Set<string> {
  return new Set([...a].filter((item) => !b.has(item)));
}

// repr(str): Python은 따옴표를 ' 로 쓰되 글자 안에 '만 있으면 " 를 쓴다
function pyReprStr(value: string): string {
  const quote = value.includes("'") && !value.includes('"') ? '"' : "'";
  let out = quote;
  for (const char of value) {
    const code = char.codePointAt(0) as number;
    if (char === quote || char === "\\") out += "\\" + char;
    else if (char === "\n") out += "\\n";
    else if (char === "\r") out += "\\r";
    else if (char === "\t") out += "\\t";
    else if (char !== " " && /[\p{C}\p{Z}]/u.test(char)) {
      out += code < 0x100 ? `\\x${code.toString(16).padStart(2, "0")}` : code < 0x10000 ? `\\u${code.toString(16).padStart(4, "0")}` : `\\U${code.toString(16).padStart(8, "0")}`;
    } else out += char;
  }
  return out + quote;
}

function pyReprList(items: readonly string[]): string {
  return "[" + items.map(pyReprStr).join(", ") + "]";
}

function pyReprCounter(counter: Map<string, number>): string {
  return "{" + [...counter.entries()].map(([key, count]) => `${pyReprStr(key)}: ${count}`).join(", ") + "}";
}

function fileOf(files: TrackFiles, key: string): SourceFile | null {
  return getKey(files as Dict, key);
}

function needFile(files: TrackFiles, key: string): SourceFile {
  const file = fileOf(files, key);
  if (file === null) throw new TypeError(`KeyError: ${JSON.stringify(key)}`);
  return file;
}

// ISO 날짜 문자열은 사전순 = 날짜순이라 날짜를 키로 쓰는 Counter를 문자열 키 Map으로 바꿔 센다
interface DayCount {
  day: PyDate;
  count: number;
}

// convert_real_inputs.py:864
export function buildTrack(...args: Parameters<typeof buildTrackJob>): Built {
  return runSync(buildTrackJob(...args));
}

// buildTrack의 본체. 같은 계산을 하되 큰 읽기(Word · 엑셀 시트) 앞에서 양보하며 미리 풀어 둔다(결과는 buildTrack과 같다)
export function* buildTrackJob(
  track: string,
  files: TrackFiles,
  hr: any,
  historyDate: PyDate | null = null,
  recipients: string[] | null = null,
  vibeTracks: ReadonlySet<string> = new Set(),
  coreCatalog: CoreCatalog | null = null,
  historyAssumed = false,
  completedElsewhere: ReadonlySet<string> = new Set(),
  includeNonTakers = true,
  criteriaVersion: string = APP_CRITERIA_VERSION,
  strictApplication = false,
  takenElsewhere: ReadonlySet<string> = new Set(),
  // 다른 묶음에서 결과를 받는 신청 X 응시자. NotApplied 시트에만 쓴다 (crRun.notAppliedResultsJob · J76)
  resultsElsewhere: ReadonlySet<string> = new Set(),
): Job<Built> {
  const sitting = sittingFor(track);
  const field = sitting.field;
  const roundNumber = sitting.round;
  const vibeOn = vibeEnabled(state.year);
  // 바이브를 반영하지 않는 연도(결정기록 J73)에는 넘겨받은 바이브 분야가 있어도 바이브 대상으로 보지 않는다
  const isVibe = vibeOn && vibeTracks.has(field);
  const employeeNote = hr.hasEmployeeNo
    ? "사번은 인사 파일의 사번 열 값을 선택 속성으로만 싣는다 (식별에는 쓰지 않는다)"
    : "인사 파일에 사번 열이 없어 사번은 비워 둔다 (식별에는 쓰지 않는다)";
  const reportFiles: Record<string, string> = {};
  for (const [key, path] of entriesOf(files as Record<string, SourceFile | null | undefined>)) {
    if (path !== null && path !== undefined) reportFiles[key] = path.name;
  }
  const report: Report = {
    track,
    sitting: { field, round: roundNumber, online: sitting.online, base: sitting.base, slug: sitting.slug },
    files: reportFiles,
    warnings: [...hr.warnings],
    notices: [],
    assumptions: [
      "문항 배점은 Word에 없어 기준 정보 통합파일(선다·단답 5점, 서술형 20점)로 정했다",
      `사람은 인사 파일의 이메일(전달 주소)로 식별하고 앱 내부 식별 키는 앱이 이메일에서 만든다. ${employeeNote}`,
      "스킬 구간 강점 75 이상·보완 50 이상은 앱 certRules.skillLevel 값을 따랐다",
      vibeOn
        ? "바이브코딩은 인사 파일의 20점 만점 값을 환산 없이 쓴다 (앱의 바이브 대상 직무만)"
        : `${state.year}년은 바이브코딩을 반영하지 않아(Contoso 결정) 인사 파일의 바이브코딩 값을 어느 분야에도 넣지 않았다`,
      `Monito 응시를 마친 사람은 인사 파일의 「신청차수」와 관계없이 결과 파일 이름의 차수(${roundNumber}차수)로 처리했다. ` +
        `응시하지 않은 신청자는 「신청차수」가 ${roundNumber}인 사람만 이 차수에 넣었다 (비어 있으면 ${state.round}차수). ` +
        "「26년 신청 분야」는 표준 분야 이름(대소문자·띄어쓰기는 가리지 않는다)이거나 별칭표에 적힌 표기일 때만 그 분야로 봤다. " +
        "비슷한 이름으로 분야를 짐작하지 않는다",
      "「26년 신청여부」는 O(○·Y)를 신청, X(×·N)를 미신청으로 읽었다 (Contoso 10/26 고객 담당자: 응시 여부 = 26년 신청여부. ○·Y와 ×·N은 같은 뜻으로 받는 가정). " +
        "빈 칸이거나 O·X로 읽을 수 없는 값은 신청자로 두고 「신청여부 미확인」으로 알린다. 미신청은 신청 정보(Data)와 인사 시트에 넣지 않고 " +
        `신청정보 파일의 ${NOT_APPLIED_SHEET} 시트에만 넣는다 (신청 차수는 보지 않는다. Monito 응시를 마친 사람은 실제 결과를 따라 신청자로 둔다)`,
    ],
  };
  report.fieldNames = hr.fieldNames instanceof Map ? new Map(hr.fieldNames) : { ...hr.fieldNames };
  if (historyAssumed && historyDate) {
    report.assumptions.push(
      `2025년 결과의 응시일은 받은 자료에 없어 --history-date 미지정 기본값 ${historyDate.isoformat()}을 썼다 (가정값). ` +
        `유효만료일은 응시일 +${HISTORY_VALID_YEARS}년으로 가정했다`,
    );
  }

  const wordFile = needFile(files, "word");
  yield* warmWord(wordFile);
  const skippedTables: string[] = [];
  const [questions, spares] = parseQuestionDoc(wordFile, skippedTables);
  if (skippedTables.length) report.warnings.push(wordSkippedTablesWarning(track, skippedTables));
  report.spareQuestionsExcluded = spares.length;
  report.spareQuestionTitles = [...spares];
  let mapping: Array<[string, string]> = [];
  let fromArea = { byName: 0, byDetail: 0 };
  const standardField = coreCatalog !== null && coreCatalog.standardFields.some((entry) => entry.standard === field);
  // J113(Contoso 12/2 메일 1번): 매핑 판정 분야의 2026년 회차는 Word의 출제영역 · 핵심스킬 줄을 보지 않고 매핑 파일로만 정한다
  //   (정의 파일이 없어도 Word 줄은 보지 않는다. 구성요소 표시명을 스킬 이름으로 받는 것은 정의 파일이 있을 때만이다)
  const mappingMode = usesMappingSkills(field, state.year);
  if (mappingMode) {
    for (const question of questions) delete question.skill;
  } else if (standardField) {
    fromArea = resolveWordSkills(questions, skillsForStandardField(coreCatalog!, field));
  }
  const fromWord = questions.filter((question) => truthy(question.skill)).length;
  if (fromWord < questions.length) {
    const mappingFile = fileOf(files, "mapping");
    if (mappingFile === null) {
      const reason = mappingMode
        ? `${state.year}년 ${field}는 핵심스킬을 매핑 파일로 정하므로(J113)`
        : "Word의 출제영역으로 핵심스킬을 정할 수 없어(출제영역 행이 없거나 핵심스킬 이름과 맞지 않음)";
      throw new MissingFileError(
        `${track}: 문항 ${questions.length - fromWord}개는 ${reason} 문항별 핵심스킬 매핑 파일이 필요합니다. ` +
          "입력 폴더에 이름에 「핵심스킬매핑」이 든 파일을 넣거나 --mapping-file로 지정해 주세요.",
        cross("mapping", { role: "word" }, { role: "mapping" }),
      );
    }
    const sheetName = mappingSheet(mappingFile, needFile(files, "word"), sitting);
    yield* warmRows(mappingFile, sheetName);
    try {
      mapping = parseMapping(mappingFile, sheetName);
    } catch (error) {
      // 이 Word Set의 시트가 매핑표에 없다 = 매핑표와 Word Set이 서로 맞지 않는다
      if (error instanceof MissingSheetError) error.fault = cross("mapping", { role: "word" }, { role: "mapping", name: mappingFile.name });
      throw error;
    }
  }
  report.skillsFromWord = fromWord;
  report.skillsFromWordArea = fromArea;
  if (fromArea.byDetail) {
    report.warnings.push(`${track}: 문항 ${fromArea.byDetail}개는 Word 출제영역의 세부 항목이 핵심스킬 정의의 구성요소와 겹쳐 스킬을 짐작했다(Contoso 확인 필요)`);
  }
  const unmapped: string[] = [];
  const gaps: string[] = [];
  // 같은 제목의 문항도 매핑 행과 순서로 맞도록 Word 문항 전체를 한꺼번에 잇는다
  const mappedAt = matchTitles(questions.map((question) => question.title), mapping.map(([title]) => title));
  questions.forEach((question, index) => {
    if (!truthy(question.skill)) {
      const at = mappedAt[index];
      question.skill = at === null ? undefined : mapping[at][1];
      if (!truthy(question.skill)) unmapped.push(question.title);
    }
    const empty = ([["answer", "정답"], ["explanation", "해설"]] as const).filter(([name]) => !truthy(question[name])).map(([, label]) => label);
    if (empty.length) gaps.push(`「${question.title}」(${empty.join("·")})`);
  });
  if (gaps.length) throw new ConversionError(wordGapsMessage(track, gaps), single("value", { role: "word" }));
  report.questionCount = questions.length;
  report.questionPointsTotal = questions.reduce((sum, q) => sum + q.max, 0);
  report.unmappedQuestions = unmapped;
  if (unmapped.length) {
    throw new ConversionError(`${track}: 매핑 안 된 문항 ${unmapped.length}건: ${pyReprList(unmapped)}`, cross("mapping", { role: "word" }, { role: "mapping" }));
  }
  const coreSummary = coreCatalog !== null ? applyCoreDefinitions(field, questions as Array<Question & { skill: string }>, coreCatalog, track, mappingMode) : null;
  report.coreSkills = { file: coreCatalog !== null ? coreCatalog.source : null, applied: coreSummary !== null, ...(coreSummary ?? {}) };
  if (coreSummary && coreSummary.renamedQuestions) {
    report.warnings.push(`${track}: 문항 ${coreSummary.renamedQuestions}개의 핵심스킬명이 정의와 표기만 달라 정의의 표기로 바꿨다`);
  }
  if (coreSummary && coreSummary.withoutQuestions.length) {
    report.warnings.push(
      `${track}: 핵심스킬 정의에는 있으나 문항이 없는 스킬 ${coreSummary.withoutQuestions.length}개` +
        `(${coreSummary.withoutQuestions.join(", ")})는 후보 스킬에서 빠진다. 출제하지 않은 영역인지 Contoso 확인이 필요하다`,
    );
  }
  const totalPoints = questions.reduce((sum, q) => sum + q.max, 0);
  if (totalPoints !== 100) {
    throw new ConversionError(
      `${track}: 문항 배점 합계가 ${totalPoints}점입니다.${skippedTables.length ? ` 「문제제목」 줄이 없어 건너뛴 Word 표가 있습니다: ${skippedTables.join(", ")}.` : ""}`,
      single("value", { role: "word" }),
    );
  }

  const quizFile = needFile(files, "quiz");
  yield* warmRows(quizFile);
  const [quizHeader, quiz, quizCells] = sheetRows(quizFile, ["이메일", "상태"]) as [string[], Dict[], Cell[][]];
  if (!quizHeader.some((column) => column.startsWith("[점수]"))) {
    throw new ConversionError(
      `${track}: ${quizFile.name}에 「[점수] - 문항제목」 열이 없습니다. Monito 문항별 결과(quiz_and_essay_results) 파일이 맞는지 확인해 주세요.`,
      single("shape", { role: "quiz", name: quizFile.name }),
    );
  }
  const results = new Map<string, Dict>();
  const resultsFile = needFile(files, "results");
  yield* warmRows(resultsFile);
  for (const r of records(resultsFile, undefined, ["이메일", "시작시간", "총점", "원점수"]) as Dict[]) results.set(emailOf(getKey(r, "이메일")), r);
  const links = new Map<string, string>();
  const linkConflicts = new Set<string>();
  const linksFile = needFile(files, "links");
  yield* warmRows(linksFile);
  for (const r of records(linksFile, undefined, ["이메일", "URL"]) as Dict[]) {
    const email = emailOf(getKey(r, "이메일"));
    const url = text(getKey(r, "URL"));
    if (url && links.get(email) && links.get(email) !== url) linkConflicts.add(email);
    if (url || !links.has(email)) links.set(email, url);
  }
  const statuses = new Map<string, number>();
  for (const r of quiz) bump(statuses, text(getKey(r, "상태")));
  report.monitoStatuses = new Map(statuses);
  const done = quiz.filter((r) => text(getKey(r, "상태")) === "완료");
  // 점수는 열 이름이 같은 열(같은 제목의 문항)도 따로 읽도록 원래 행에서 열 위치로 읽는다
  const doneCells = quizCells.filter((_, index) => text(getKey(quiz[index], "상태")) === "완료");

  // 이 차수(결과 파일 이름의 N차수) Monito 응시를 마친 사람은 신청차수와 관계없이 이번 변환 대상이다 (고객 담당자 11/11 · J91).
  // 응시하지 않은 신청자만 신청차수가 N인 사람을 이 차수의 미응시자로 넣는다.
  // 신청여부는 차수보다 먼저 가른다: 신청 X는 신청차수가 비어 있어도 「차수가 달라 건너뜀」 속으로 사라지지 않고 NotApplied 시트로 간다.
  // 신청 X여도 Monito 응시를 마친 사람은 실제 결과를 따라 신청자로 남긴다.
  const groups: Map<string, any[]> = hr.groups;
  const status: Map<string, string> = hr.status;
  const doneEmails = new Set(done.map((r) => emailOf(getKey(r, "이메일"))));
  const roster = trackRoster(hr, field, roundNumber, doneEmails, strictApplication);
  const notApplied: Set<string> = new Set(roster.notApplied);
  const barred: Set<string> = new Set(roster.barred);
  const scoped: Map<string, any[]> = roster.scoped;
  const trackPeople: Map<string, any> = roster.trackPeople;
  const otherRound: Set<string> = new Set(roster.otherRound);
  if (otherRound.size) {
    report.warnings.push(
      `${track}: 신청차수가 ${roundNumber}${subjectParticle(roundNumber)} 아닌 ${otherRound.size}명은 ${roundNumber}차수 변환 대상이 아니어서 건너뛰었다 ` +
        "(이 차수 Monito 응시를 마치지 않은 사람만 센다)",
    );
  }
  const knownRounds = [...new Set(((ALL_SITTINGS_OF_FIELD.get(field) ?? []) as readonly Sitting[]).map((sibling) => sibling.round))].sort((a, b) => a - b);
  const strayRounds = new Map<number, number>();
  for (const email of otherRound) {
    const round = safeApplicationRound(getKey((scoped.get(email) as any[])[0], "신청차수"));
    if (round >= 0) bump(strayRounds, round);
  }
  for (const key of [...strayRounds.keys()]) if (knownRounds.includes(key)) strayRounds.delete(key);
  if (strayRounds.size) {
    const listed = [...strayRounds.entries()].sort((a, b) => a[0] - b[0]).map(([number_, count]) => `${number_}차수 ${count}명`).join(", ");
    report.warnings.push(
      `${field}: 신청차수가 표준 결과 파일 이름에 없는 사람이 있다 (${listed}). 이 분야의 표준 이름에 있는 차수는 ` +
        `${knownRounds.map((r) => r + "차수").join(", ")}뿐이라 변환하지 않았다`,
    );
  }

  const titles = questions.map((q) => q.title);
  const scoreColumns = scoreColumnsOf(quizHeader, titles, track);
  const repeated = numberRepeatedTitles(questions, track);
  if (repeated.length) {
    report.warnings.push(
      `${track}: Word에 제목이 같은 문항이 있어(${repeated.map(([title, count]) => `「${title}」 ${count}개`).join(", ")}) ` +
        "결과에서 따로 보이도록 제목 뒤에 문항 순서대로 (1)·(2)를 붙였다. Monito 점수 열과 핵심스킬 매핑 행은 같은 제목 안의 순서로 맞췄다",
    );
  }

  if (roster.byResultRound.size) {
    report.notices.push(
      `${track}: 인사 파일의 신청차수가 ${roundNumber}${subjectParticle(roundNumber)} 아닌 Monito 응시 완료자 ${roster.byResultRound.size}명은 ` +
        `Monito 결과 차수(${roundNumber}차수)로 처리했다`,
    );
  }
  let skipped = new Set<string>();
  const barredDone = intersect(doneEmails, barred);
  if (barredDone.size) {
    report.warnings.push(
      `${track}: 신청여부가 O가 아닌(X · 빈 칸 · 읽을 수 없는 값) Monito 완료자 ${barredDone.size}명은 제외했다. ` + "신청여부가 맞는지 인사 파일을 확인한다",
    );
    skipped = new Set([...skipped, ...barredDone]);
  }
  const twice = intersect(doneEmails, completedElsewhere);
  // 신청 분야가 이 분야가 아닌(표준 분야이거나 빈 칸) 응시 완료자는 응시한 분야(이 차수)로 결과를 만든다 (Contoso 11/9 회신 · J72). Case는 판정 규칙이 정한다
  const crossTakers = new Map<string, any>();
  for (const email of doneEmails) {
    const rows = groups.get(email) as any[] | undefined;
    if (skipped.has(email) || !rows || barred.has(email)) continue;
    const applied = text(getKey(rows[0], "신청분야"));
    if (applied !== field && (applied === "" || NOTICE_OF.has(applied))) crossTakers.set(email, rows[0]);
  }
  if (crossTakers.size) {
    report.warnings.push(
      `${track}: 인사 파일의 신청 분야가 ${field}가 아닌 Monito 응시 완료자 ${crossTakers.size}명은 응시한 분야(${field})로 결과를 만들었다 (Contoso 11/9 회신). ` +
        "Case는 주 기술분야·응시 분야로 판정한다",
    );
  }
  // 인사 파일에 없거나 신청 분야 표기를 읽을 수 없는 응시 완료자는 변환을 멈추지 않고 빼서 알린다(검토 대상)
  const outsiders = new Set([...doneEmails].filter((email) => !skipped.has(email) && !crossTakers.has(email) && (!groups.has(email) || text(getKey((groups.get(email) as any[])[0], "신청분야")) !== field)));
  // 인사 파일에 없는 완료자는 사번·부서·직급이 없어 결과 차수 규칙(J91)으로도 처리하지 않는다. 0명 오류에서 따로 센다
  const absent = [...outsiders].filter((email) => !groups.has(email)).length;
  if (outsiders.size) {
    report.warnings.push(
      `${track}: Monito 응시 완료자 중 인사 파일에 없는 ${absent}명 · 신청 분야 표기를 읽을 수 없는 ${outsiders.size - absent}명은 결과를 만들지 않고 제외했다. ` +
        "인사 파일과 Monito 결과를 검토한다",
    );
    skipped = new Set([...skipped, ...outsiders]);
  }
  if (twice.size) {
    report.warnings.push(
      `${track}: 같은 분야·차수의 다른 결과 파일에서도 응시를 마친 사람 ${twice.size}명은 두 묶음에 모두 들어간다. ` + "한 사람이 두 번 응시한 것이 맞는지 확인한다",
    );
  }
  const members = includeNonTakers ? difference(difference(trackPeople.keys(), completedElsewhere), takenElsewhere) : new Set<string>();
  const people = sortedStrings(new Set([...difference(doneEmails, skipped), ...members]));
  // NotApplied 시트에는 신청 X 가운데 분야가 이 묶음의 분야인 사람과, 분야가 비었거나 변환 대상 분야가 아니어서 어느 묶음에도 속하지 않는 사람
  // (모든 묶음에 같은 목록)을 넣는다. 어느 결과 파일에서든 응시를 마친 사람은 실제 결과가 있어 넣지 않는다 (같은 분야 다른 차수에서 결과를 받은 사람 포함 · J76)
  let sheetEmails = sortedStrings(
    [...difference(difference(notApplied, strictApplication ? new Set<string>() : new Set([...doneEmails, ...takenElsewhere, ...resultsElsewhere])), completedElsewhere)].filter(
      (email) => text(getKey((groups.get(email) as any[])[0], "신청분야")) === field || !TARGET_FIELDS.includes(text(getKey((groups.get(email) as any[])[0], "신청분야"))),
    ),
  );
  const unaddressable = sheetEmails.filter((email) => !emailShaped(email));
  if (unaddressable.length) {
    sheetEmails = sheetEmails.filter((email) => emailShaped(email));
    report.warnings.push(
      `${track}: 신청여부가 X인 사람 중 이메일이 이메일 형식이 아닌 ${unaddressable.length}명은 ${NOT_APPLIED_SHEET} 시트에 넣지 않았다. ` + "인사 파일의 이메일을 확인한다",
    );
  }
  const address = new Map<string, string>();
  [...people, ...sheetEmails].forEach((email, i) => {
    address.set(email, recipients && recipients.length ? testAddress(email, i, recipients) : email);
  });
  if (new Set(address.values()).size !== address.size) {
    throw new ConversionError(`${track}: 서로 다른 사람의 전달 주소가 같아집니다. 테스트 사서함 주소를 확인하세요.`);
  }
  const bundle = new Map<string, any>();
  for (const [email, person] of trackPeople) if (address.has(email)) bundle.set(email, person);
  for (const [email, person] of crossTakers) bundle.set(email, person);
  for (const email of bundle.keys()) {
    if (!emailShaped(email)) throw new ConversionError(`${shown(email)}: 이메일 형식이 아닙니다.`, single("value", { role: "hr" }));
  }
  let merged = 0;
  for (const [email, rows] of scoped) if (bundle.has(email)) merged += rows.length - 1;
  for (const email of crossTakers.keys()) merged += (groups.get(email) as any[]).length - 1;
  report.hrRowsMerged = merged;
  // 신청 상태별 인원. 신청정보(Data)에 넣은 사람 = 신청 O + 신청여부 미확인 + 신청 X인데 응시를 마친 사람
  const stateCounts = new Map<string, number>();
  for (const email of bundle.keys()) bump(stateCounts, status.get(email) as string);
  let unconfirmedBlank = 0;
  for (const email of bundle.keys()) if (status.get(email) === UNCONFIRMED && (hr.statusBlank as Set<string>).has(email)) unconfirmedBlank += 1;
  if (countOf(stateCounts, UNCONFIRMED)) {
    report.warnings.push(
      `${track}: 신청여부 미확인 ${countOf(stateCounts, UNCONFIRMED)}명 - 「26년 신청여부」가 비었거나(빈 칸 ${unconfirmedBlank}명) O·X로 읽을 수 없어` +
        `(그 밖의 값 ${countOf(stateCounts, UNCONFIRMED) - unconfirmedBlank}명) 신청 여부를 알 수 없다. 신청자로 두고 변환했다. 인사 파일의 값을 확인한다`,
    );
  }
  if (countOf(stateCounts, NOT_APPLIED)) {
    report.warnings.push(
      `${track}: 신청여부가 X인데 Monito 응시를 마친 ${countOf(stateCounts, NOT_APPLIED)}명은 실제 결과를 따라 신청자·응시자로 넣었다 ` +
        `(${NOT_APPLIED_SHEET} 시트에는 넣지 않는다). 신청여부가 맞는지 인사 파일을 확인한다`,
    );
  }

  const dates = new Map<string, DayCount>();
  const linkCounts = new Map<string, number>();
  const participants: Cell[][] = [["이메일", "응시일", "본진단총점", "Monito개인링크"]];
  const responses: Cell[][] = [["이메일", "문항제목", "획득점수", "정오답"]];
  const comparison: Cell[][] = [["이메일", "본진단총점"]];
  let doneIndex = 0;
  let noResult = 0;
  for (const [rowIndex, row] of done.entries()) {
    if (doneIndex++ % 64 === 0) yield "응시자 행";
    const email = emailOf(getKey(row, "이메일"));
    if (skipped.has(email)) continue;
    if (!bundle.has(email)) {
      throw new ConversionError(
        `${track}: 응시자 ${shown(email)}의 인사 정보 또는 신청 분야가 맞지 않습니다.` + fieldMismatchHint(groups.get(email) ?? null, field, hr.aliases),
        cross("roster", { role: "quiz" }, { role: "hr" }),
      );
    }
    const result = results.get(email);
    if (!result) {
      // 결과(results)가 없는 응시자는 응시자 목록에 넣지 않는다. 신청자이면 채점에서 「결과 없음」 미응시로 나온다
      noResult += 1;
      continue;
    }
    let day: PyDate;
    let total: PyFloat;
    let rawTotal: PyFloat;
    try {
      day = examDay(getKey(result, "시작시간"));
      total = toFloat(number(getKey(result, "총점"), "총점"));
      rawTotal = toFloat(number(getKey(result, "원점수"), "원점수"));
    } catch (error) {
      if (error instanceof ConversionError) throw new ConversionError(`${track}: 응시자 ${shown(email)}의 results 값 - ${error.message}`, single("value", { role: "results" }));
      throw error;
    }
    const dayKey = day.isoformat();
    const seen = dates.get(dayKey);
    if (seen) seen.count += 1;
    else dates.set(dayKey, { day, count: 1 });
    const link = links.get(email) ?? "";
    bump(linkCounts, !link ? "missing" : truthy(linkProblem(link)) ? "invalid" : "valid");
    if (linkConflicts.has(email)) bump(linkCounts, "conflicting");
    participants.push([address.get(email) as string, dayKey, total, link]);
    comparison.push([address.get(email) as string, rawTotal]);
    const cells = doneCells[rowIndex];
    for (const [column, at] of scoreColumns) {
      const question = questions[at];
      const value = column < cells.length && cells[column] !== undefined ? cells[column] : null;
      if (value === null) {
        throw new ConversionError(`${track}: ${shown(email)} 「${question.title}」 점수가 비었습니다.`, single("value", { role: "quiz" }));
      }
      const score = toFloat(withFault(single("value", { role: "quiz" }), () => number(value, `${track}: ${shown(email)} 「${question.title}」 점수`)));
      responses.push([address.get(email) as string, question.title, score, numericValue(score) === question.max ? "정답" : "오답"]);
    }
  }
  if (noResult) {
    report.warnings.push(
      `${track}: 응시를 마쳤지만 최종 점수(results) 파일에 없는 ${noResult}명은 응시자로 넣지 않았다(신청자이면 「결과 없음」 미응시로 나온다). results 파일을 검토한다`,
    );
  }
  if (!dates.size) {
    // 제외 까닭별 인원을 따로 센다(J92). 신청차수가 다른 완료자는 결과 차수로 처리하므로(J91) 까닭에 없다.
    // Python은 results 없는 응시자에서 먼저 멈추므로 그 인원은 0이 아닐 때만 붙는다
    throw new ConversionError(
      `${track}: 변환할 응시자가 없습니다 (Monito 상태별 인원 ${pyReprCounter(statuses)}, 인사 정보가 맞지 않아 제외한 완료자 ${skipped.size}명 - ` +
        `인사 파일에 없는 완료자 ${absent}명 / 신청 분야를 읽을 수 없는 완료자 ${outsiders.size - absent}명 / ` +
        `신청여부가 O가 아닌 완료자 ${barredDone.size}명` +
        (noResult ? `, 최종 점수(results) 파일에 없는 완료자 ${noResult}명` : "") +
        "). " +
        "파일이 이 분야·차수의 것이 맞는지, Monito 응시 완료자가 인사 파일에 있고 신청 분야·신청여부가 맞는지 확인해 주세요. " +
        (absent ? "인사 파일에 없는 완료자가 있으면 올린 인사 파일이 최신인지, 그 사람들이 들어 있는지 확인해 주세요. " : "") +
        "응시를 마친 사람은 인사 파일의 신청차수와 관계없이 결과 파일 이름의 차수로 처리한다.",
      cross("roster", { role: "quiz" }, { role: "hr" }),
    );
  }
  if (dates.size !== 1) {
    const days = [...dates.entries()].sort((a, b) => cmpPy(a[0], b[0])).map(([iso, item]) => `${iso} ${item.count}명`).join(", ");
    throw new ConversionError(
      `${track}: 응시일이 여러 날입니다 (${days}). 받은 채점 스크립트는 회차 묶음 하나에 응시일 하나만 받습니다. ` +
        "Monito results의 시작시간이 맞는지 확인하고, 실제로 응시일이 나뉜 회차라면 응시일별로 나눈 자료를 따로 변환해 주세요.",
      single("value", { role: "results" }),
    );
  }
  const examDate: PyDate = (dates.values().next().value as DayCount).day;
  report.monitoLinks = {
    participants: participants.length - 1,
    valid: countOf(linkCounts, "valid"),
    missing: countOf(linkCounts, "missing"),
    invalid: countOf(linkCounts, "invalid"),
    conflicting: countOf(linkCounts, "conflicting"),
  };
  if (countOf(linkCounts, "missing")) {
    report.warnings.push(
      `${track}: Monito 개인 링크(invitation_links · result_links)가 없는 응시자 ${countOf(linkCounts, "missing")}명. 그 사람의 결과 메일에서는 정오답 확인 칸이 회색 「링크 준비 중」 상자로 나간다. ` +
        "링크 파일(invitation_links 또는 result_links)에 그 이메일과 URL이 있는지 확인한다",
    );
  }
  if (countOf(linkCounts, "invalid")) {
    report.warnings.push(
      `${track}: Monito 개인 링크가 앱이 받지 않는 주소인 응시자 ${countOf(linkCounts, "invalid")}명. 그 사람의 메일에서는 정오답 확인 칸이 회색 「링크 준비 중」 상자로 나간다. ` +
        "https://호스트.도메인/… 꼴(공백·역슬래시 없음)로 고친다",
    );
  }
  if (countOf(linkCounts, "conflicting")) {
    report.warnings.push(
      `${track}: 링크 파일에 같은 이메일이 서로 다른 주소로 여러 번 있는 응시자 ${countOf(linkCounts, "conflicting")}명. 마지막 줄의 주소를 썼다`,
    );
  }

  // J98(Contoso 고객 담당자 11-18): 자격증 가점은 인사 파일 「자격증 가점 여부」(O)와 「가점 반영 자격증」으로만 정한다. 기준 정보 통합파일의 가점표 · 자격명 · 취득일로는 판정하지 않는다
  needFile(files, "criteria");
  const profileKeys = Object.keys(PROFILE);
  // 결과지 01-④ 음영용 열은 인사 파일에 있을 때만 싣는다(예전 파일의 출력은 그대로)
  const hatchKeys = ["26년평가대상자", "26년기술인증제평가대상자"].filter((key) => hr.optional?.has(key));
  // Case 판정 재료(Contoso 11/9 요청서 1-1)는 「주 직무 신청여부」 열이 있는 인사 파일에서만 싣는다. 경력경로는 그 열이 있을 때만(없으면 리더여부로 판정)
  const judgingKeys = hr.optional?.has("주직무신청여부") ? JUDGING_COLUMNS.filter((key) => key !== "경력경로" || hr.optional?.has(key)) : [];
  // 응시분야: 신청 분야와 다른 분야에 응시한 사람(crossTakers)은 응시한 이 차수의 분야, 그 밖에는 인사 파일의 신청 분야 원문
  const judgingValues = (email: string, person: any): Cell[] => judgingKeys.map((key) => {
    if (key === "응시분야") return crossTakers.has(email) ? field : text(getKey(person, "신청분야원문"));
    if (key.startsWith("25년")) return text(getKey(person, key));
    return text(getKey(person, "extra")?.[key] ?? "");
  });
  const hrSheet: Cell[][] = [["이메일", "성명", "부서", "직급", "사번", "비식별이메일", "리더여부", ...profileKeys, ...hatchKeys, ...judgingKeys]];
  const applications: Cell[][] = [["이메일", "직무분야", "신청연도", "회차"]];
  const history: Cell[][] = [["이메일", "직무분야", "응시일", "점수", "등급", "유효만료일"]];
  const certificates: Cell[][] = [["이메일", "자격증명", "취득일"]];
  const vibe: Cell[][] = [["이메일", "바이브점수", "진행상태"]];
  const recognizedSet = new Set<string>();
  let historyCandidates = 0;
  let historyElsewhere = 0;
  const rankCodes = new Map<string, number>();
  const vibeCounts = new Map<string, number>();
  let personIndex = 0;
  for (const [email, person] of [...bundle.entries()].sort((a, b) => cmpPy(a[0], b[0]))) {
    if (personIndex++ % 64 === 0) yield "인사 시트 행";
    let rank = text(getKey(person, "직급"));
    if (Object.hasOwn(RANK_CODES, rank)) {
      bump(rankCodes, rank);
      rank = RANK_CODES[rank];
    }
    hrSheet.push([
      address.get(email) as string, text(getKey(person, "성명")), text(getKey(person, "부서")), rank, plain(getKey(person, "사번")), email,
      text(getKey(person, "리더여부")), ...profileKeys.map((key) => getKey(getKey(person, "profile"), key) as Cell),
      ...hatchKeys.map((key) => (getKey(person, "extra")?.[key] ?? "") as Cell), ...judgingValues(email, person),
    ]);
    applications.push([address.get(email) as string, field, state.year, roundNumber]);
    if (text(getKey(person, "25년응시")) === "O") {
      const area = text(getKey(person, "25년기술분야"));
      const detail = text(getKey(person, "25년세부분야"));
      if (sitting.history.some(([a, b]) => a === area && b === detail)) {
        historyCandidates += 1;
        if (historyDate && getKey(person, "25년점수") !== null && text(getKey(person, "25년등급"))) {
          const expires = historyExpiry(historyDate);
          history.push([
            address.get(email) as string, field, historyDate.isoformat(), toFloat(number(getKey(person, "25년점수"), `${shown(email)}의 25년 점수`)),
            text(getKey(person, "25년등급")), expires.isoformat(),
          ]);
        }
      } else {
        historyElsewhere += 1;
      }
    }
    // 가점 대상(O)인 사람만 자격증 행을 넣는다: 「가점 반영 자격증」 이름마다 한 행(적힌 순서), 이름이 비면 HR_BONUS_CERT 한 행. 채점은 가점표의 이름이면 +5점(개수 무관)
    const bonus = hr.bonus.get(email);
    if (bonus?.bonus) {
      for (const name of bonus.names.length ? bonus.names : [HR_BONUS_CERT]) {
        certificates.push([address.get(email) as string, name, null]);
        recognizedSet.add(name);
      }
    }
    // 바이브코딩: 인사 파일의 20점 만점 값을 환산 없이 옮기고, 앱의 바이브 대상 직무가 아니면 넣지 않는다
    if (isVibe) {
      const entry = vibeEntry(person, email);
      if (entry) {
        vibe.push([address.get(email) as string, entry[1] as Cell, entry[0]]);
        bump(vibeCounts, entry[0]);
      } else {
        bump(vibeCounts, "blank");
      }
    } else if (hasVibeValue(person)) {
      bump(vibeCounts, "notTarget");
    }
  }
  if (countOf(vibeCounts, "notTarget") && !vibeOn) {
    report.warnings.push(
      `${track}: 인사 파일에 바이브코딩 값이 있는 ${countOf(vibeCounts, "notTarget")}명은 ${state.year}년에 바이브코딩을 반영하지 않아(Contoso 결정) vibe 시트에 넣지 않았다`,
    );
  } else if (countOf(vibeCounts, "notTarget")) {
    // 이 실행에서 바이브를 넣는 분야는 기본값(채점 스크립트)과 --vibe-tracks를 합친 vibe_tracks다. 기본값만 적으면 --vibe-tracks로 켠 분야가 빠져 헷갈린다
    const turnedOn = sortedStrings(vibeTracks).join(", ") || "없음";
    report.warnings.push(
      `${track}: 인사 파일에 바이브코딩 값이 있는 ${countOf(vibeCounts, "notTarget")}명은 이번 실행의 바이브 대상 직무(${turnedOn})가 아니어서 vibe 시트에 넣지 않았다. ` +
        `대상으로 확정되면 --vibe-tracks "${sortedStrings(new Set([...vibeTracks, field])).join(",")}"로 켠다`,
    );
  }
  if (countOf(vibeCounts, "blank")) {
    report.warnings.push(
      `${track}: 바이브 대상 직무인데 인사 파일의 바이브코딩 값이 빈 ${countOf(vibeCounts, "blank")}명은 ` + "vibe 시트에 넣지 않았다 (앱이 MISSING_VIBE_STATUS 검토 사유로 처리한다)",
    );
  }
  if (historyElsewhere) {
    const pairs = sortedStrings(sitting.history.map(([area, detail]) => (detail ? `${area}/${detail}` : area))).join(" 또는 ");
    report.warnings.push(
      `${track}: 인사 파일에 2025년 응시(O)로 적혀 있으나 25년 기술분야·세부분야가 이 차수의 표기(${pairs})와 달라 ` +
        `과거 성적(History)에 넣지 않은 ${historyElsewhere}명. 표기가 다른 것이 아니라 다른 분야 응시라면 정상이다`,
    );
  }
  if (history.length > 1 && historyDate && historyDate.toordinal() >= examDate.toordinal()) {
    throw new ConversionError(
      `${track}: --history-date(${historyDate.isoformat()})가 이번 응시일(${examDate.isoformat()})과 같거나 늦습니다. ` +
        "2025년 결과의 응시일은 이번 응시일보다 앞선 날짜로 지정해 주세요.",
    );
  }
  // 신청 X인 사람은 이름·부서·직급·리더 여부만 NotApplied 시트로 넘긴다. 직급은 인사 시트와 같은 코드로 맞추고, 직무분야는 별칭표로 표준 이름에
  // 맞춘 값(맞출 수 없으면 인사 파일의 값 그대로, 비었으면 빈 칸)이다. 응시 결과·점수는 없다.
  // Case 판정 재료가 있는 인사 파일이면 사번 · 평가 대상 여부 · 판정 재료 열을 뒤에 붙인다(판정 D1 · D2)
  const notAppliedExtra = judgingKeys.length ? ["사번", ...hatchKeys, ...judgingKeys] : [];
  const notAppliedRows: Cell[][] = [[...NOT_APPLIED_COLUMNS, ...notAppliedExtra]];
  for (const email of sheetEmails) {
    const person = (groups.get(email) as any[])[0];
    const rank = text(getKey(person, "직급"));
    const leader = text(getKey(person, "리더여부")).toUpperCase();
    notAppliedRows.push([
      address.get(email) as string, text(getKey(person, "성명")), text(getKey(person, "부서")), Object.hasOwn(RANK_CODES, rank) ? RANK_CODES[rank] : rank,
      text(getKey(person, "신청분야")), leader === "Y" || leader === "O" ? "Y" : leader === "N" || leader === "X" ? "N" : "",
      ...(notAppliedExtra.length ? [plain(getKey(person, "사번")), ...hatchKeys.map((key) => (getKey(person, "extra")?.[key] ?? "") as Cell), ...judgingValues(email, person)] : []),
    ]);
  }
  report.criteriaVersion = criteriaVersion;
  report.historyDate = historyDate ? historyDate.isoformat() : null;
  report.historyDateAssumed = Boolean(historyAssumed && historyDate);
  report.examDate = examDate.isoformat();
  report.participants = participants.length - 1;
  report.applicants = applications.length - 1;
  report.notTaken = applications.length - participants.length;
  report.responses = responses.length - 1;
  report.applicationStatus = {
    applied: countOf(stateCounts, APPLIED),
    unconfirmed: countOf(stateCounts, UNCONFIRMED),
    notAppliedButTook: countOf(stateCounts, NOT_APPLIED),
    notApplied: notAppliedRows.length - 1,
    notAppliedFieldUndetermined: sheetEmails.filter((email) => !TARGET_FIELDS.includes(text(getKey((groups.get(email) as any[])[0], "신청분야")))).length,
  };
  report.certificates = certificates.length - 1;
  // 가점표 대신 06 시트에 넣은 이름(가점 대상인 사람의 「가점 반영 자격증」)을 인정 자격증으로 싣는다. 예전 보고서와 같은 모양이 되게 옛 키는 빈 목록으로 둔다
  const recognizedNames = sortedStrings(recognizedSet);
  report.recognizedCertificates = recognizedNames;
  report.certificateNamesNormalized = [];
  report.certificateNamesByAlias = [];
  report.certificatePatternNames = [];
  report.rankCodesNormalized = new Map(rankCodes);
  report.history = history.length - 1;
  report.historyCandidates = historyCandidates;
  report.historyOtherFieldPair = historyElsewhere;
  report.testRecipients = Boolean(recipients && recipients.length);
  report.vibe = {
    isTarget: isVibe, included: vibe.length - 1, taken: countOf(vibeCounts, "응시완료"), notTaken: countOf(vibeCounts, "미진행"),
    blankSkipped: countOf(vibeCounts, "blank"), notTargetWithValues: countOf(vibeCounts, "notTarget"),
  };
  if (historyCandidates && !historyDate) {
    report.warnings.push(`2025년 결과 ${historyCandidates}건은 응시일이 없어 History에 넣지 않았다 (--history-date로 지정)`);
  }

  const settings: Cell[][] = [
    ["key", "value"],
    ["criteria_version", criteriaVersion],
    ["demo_only", false],
    ["year", state.year], ["round", roundNumber], ["exam_date", examDate.isoformat()],
    ["missing_vibe_contribution", 0], ["rounding", "ROUND_HALF_UP"], ["decimal_places", 2],
    ["certificate_bonus", 5], ["score_cap", 100], ["skill_strength_min", 75], ["skill_focus_min", 50],
    ["vibe_tracks", isVibe ? field : ""],
    ...(coreSummary && coreCatalog ? [["core_skills_file", coreCatalog.source] as Cell[], ["core_skills_schema", coreCatalog.schemaVersion as Cell] as Cell[]] : []),
    ["warning", "원본 변환본. 배점·스킬 구간은 변환기 가정값이다."],
  ];
  const applicationSheets = new Map<string, Cell[][]>([["Data", applications], ["History", history]]);
  // 신청 X가 없으면 시트를 만들지 않아 ExpectedRows에도 오르지 않고 출력이 이전과 같다
  if (notAppliedRows.length > 1) applicationSheets.set(NOT_APPLIED_SHEET, notAppliedRows);
  const sheets: BuiltSheets = new Map([
    ["01_응시자.xlsx", ["participants", new Map([["Data", participants]])]],
    ["02_문항별성적.xlsx", ["responses", new Map([["Data", responses]])]],
    ["04_GHR인사.xlsx", ["hr", new Map([["Data", hrSheet]])]],
    ["05_신청정보_과거성적.xlsx", ["applications", applicationSheets]],
    ["06_GHR자격증.xlsx", ["certificates", new Map([["Data", certificates]])]],
    ["07_바이브코딩.xlsx", ["vibe", new Map([["Data", vibe]])]],
    ["09_results_대조전용.xlsx", ["comparison", new Map([["Data", comparison]])]],
  ] as Array<[string, [string, Map<string, Cell[][]>]]>);
  const expected: Cell[][] = [["source_type", "sheet", "row_count"]];
  for (const [sourceType, data] of sheets.values()) {
    for (const [sheet, rows] of data) expected.push([sourceType, sheet, rows.length - 1]);
  }
  const criteriaSheets = new Map<string, Cell[][]>([
    ["Settings", settings],
    ["Tracks", [["직무분야", "본진단가중치", "바이브대상"], [field, isVibe ? 0.8 : 1, isVibe]]],
    ["Grades", [["최소점수", "등급"], [90, "Expert"], [75, "Advanced"], [60, "Basic"], [0, "무등급"]]],
    // 가점 대상인 사람의 「가점 반영 자격증」 이름(이름이 없으면 HR_BONUS_CERT)을 그대로 인정 자격증으로 실어 채점 스크립트가 +5점을 붙이게 한다
    ["RecognizedCertificates", [
      ["직무분야", "자격증명"],
      ...recognizedNames.map((name): Cell[] => [field, name]),
    ]],
  ]);
  if (coreSummary && coreCatalog) {
    // 로더가 읽은 정의 전체(16개 분야)를 평탄 행으로 싣는다. 채점 스크립트가 같은 구조로 복원해 표준 분야 트랙에 적용한다
    const flat = toFlatRows(coreCatalog) as Dict[];
    criteriaSheets.set("CoreSkills", [[...FLAT_COLUMNS], ...flat.map((row) => FLAT_COLUMNS.map((column) => getKey(row, column) as Cell))]);
    expected.push(["criteria", "CoreSkills", flat.length]);
  }
  criteriaSheets.set("ExpectedRows", expected);
  sheets.set("08_운영기준표.xlsx", ["criteria", criteriaSheets]);
  return { sheets, questions, report };
}

// convert_real_inputs.py:1239 — 쓰기는 docxWrite.questionDocBytes가 한다. path 대신 OutputTree와 키를 받는다.
export function writeQuestionDoc(output: OutputTree, path: string, track: string, questions: Question[], field: string | null = null, batchKey: string | null = null): void {
  output.set(path, questionDocBytes(track, questions as unknown as ReadonlyArray<Record<string, unknown>>, field, batchKey || `${state.year}-${state.round}`));
}

// convert_real_inputs.py:1260 — 이 차수 묶음의 회차 키. keyed가 참이면 「연도-차수-분야」(원본 확인 흐름), 아니면 옛 키 「연도-차수」.
export function sittingKey(sitting: Sitting, keyed = false): string {
  return keyed ? sittingBatchKey(sitting, state.year) : `${state.year}-${sitting.round}`;
}

// convert_real_inputs.py:1267 — 파일 시각 고정에 쓰는 값. 실제 적용은 xlsxWrite.makeReproducible(spreadsheetBytes·questionDocBytes 안에서 이미 적용)이 한다.
export const PACKAGE_TIME = [2000, 1, 1, 0, 0, 0] as const;
export const CORE_TIME = /(<dcterms:(?:created|modified)\b[^>]*>)[^<]*(<\/dcterms:(?:created|modified)>)/g;

// convert_real_inputs.py:1287 — output(OutputTree)에 "<slug>/<파일명>"으로 넣고 폴더 이름(slug)을 돌려준다
export function writeTrack(output: OutputTree, track: string, built: Built, keyed = false): string {
  return runSync(writeTrackJob(output, track, built, keyed));
}

// writeTrack의 본체: 파일 하나를 만들 때마다 진행 보고와 양보 자리를 낸다(넣는 순서는 같다)
export function* writeTrackJob(output: OutputTree, track: string, built: Built, keyed = false): Job<string> {
  const sitting = sittingFor(track);
  const key = sittingKey(sitting, keyed);
  const directory = sitting.slug;
  const total = built.sheets.size + 1;
  let done = 0;
  for (const [name, [sourceType, sheets]] of built.sheets) {
    yield progress("write", `${sitting.label} ${name} 만드는 중`, done, total);
    output.set(`${directory}/${name}`, yield* spreadsheetBytesJob(sheets, sourceType, state.year, CLASSIFICATION, sitting.round, key));
    done += 1;
  }
  yield progress("write", `${sitting.label} 해설지 만드는 중`, done, total);
  output.set(`${directory}/03_해설지_${sitting.slug}.docx`,
    yield* questionDocBytesJob(track, built.questions as unknown as ReadonlyArray<Record<string, unknown>>, sitting.field, key || `${state.year}-${state.round}`));
  return directory;
}
