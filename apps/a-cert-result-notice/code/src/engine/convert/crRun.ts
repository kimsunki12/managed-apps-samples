// convert_real_inputs.py 1301–1737줄 (verify · verify_sitting · configure_console · inside_git_work_tree · output_problem 제외)
// 입력 폴더 → files 배열, 출력 폴더 → OutputTree, argparse → ConverterArgs, 종료 코드 → runConverter의 반환값.
import {
  APP_CRITERIA_VERSION, CORE_SKILLS_EXCLUDE, CORE_SKILLS_PATTERN, CRITERIA_PATTERN, DEFAULT_HISTORY_DATE, HISTORY_VALID_YEARS, HR_PATTERN, LISTED_LIMIT, MAPPING_PATTERN,
  MASKED_EMAIL, NOT_APPLIED, NOT_APPLIED_SHEET, SITTING_ORDER, SUMMARY_NAME, UNRELATED_LISTED,
} from "./crConstants.ts";
import { ConversionError, CoreSkillDefinitionError, MissingFileError, cross, single, withFault } from "./errors.ts";
import type { FaultFile, FaultHint, FaultRole } from "./errors.ts";
import { jsonDumps } from "./pyjson.ts";
import { PyDate, PyDateTime, PyFloat, PyTime, PyTimedelta, casefold, cmpPy, pyStrip } from "./pyvalue.ts";
import { state, type OutputTree, type RunLog, type SourceFile } from "./types.ts";
import { emailOf, findFile, matchesPattern, monitoKey, pickLatest, records, scanInputs, text, trackFilesJob, warmAllSheets, warmRows } from "./crSources.ts";
import type { Inventory, TrackFiles } from "./crSources.ts";
import { criteriaVersionArg, historyDateArg, loadAliases, loadHr } from "./crPeople.ts";
import { buildTrackJob, writeTrackJob } from "./crBuild.ts";
import { progress, runSync } from "./yielding.ts";
import type { Job } from "./yielding.ts";
import { loadCoreSkillDefinitions } from "./coreSkillDefinitions.ts";
import type { Catalog } from "./coreSkillDefinitions.ts";
import { DEFAULT_VIBE_TRACKS, vibeEnabled } from "./processInputs.ts";
import * as std from "./standardNames.ts";

// ── 인자 (argparse 대체) ──

// parse_arguments의 옵션 전부. --input-dir은 run의 files 배열, --output은 outputLabel(출력 폴더를 화면에 적는 글자)과 OutputTree로 대신한다.
export interface ConverterArgs {
  hrFile: SourceFile | null; // --hr-file
  mappingFile: SourceFile | null; // --mapping-file
  criteriaFile: SourceFile | null; // --criteria-file
  coreSkillsFile: SourceFile | null; // --core-skills-file
  nameAliases: SourceFile | null; // --name-aliases (null이면 내장 기본 별칭표)
  track: string[] | null; // --track (여러 번 지정)
  vibeTracks: string | null; // --vibe-tracks (쉼표로 나눈 글자)
  historyDate: PyDate | string | null; // --history-date (YYYY-MM-DD 글자 또는 이미 읽은 날짜)
  criteriaVersion: string; // --criteria-version
  testRecipients: string | null; // --test-recipients
  keyedBatches: boolean; // --keyed-batches
  strictApplication: boolean; // --strict-application (옛 엄격 규칙 J32 ③. 앱은 J76부터 쓰지 않는다)
  verify: boolean; // --verify (채점 스크립트는 옮기지 않았으므로 true면 실패로 알린다)
  debug: boolean; // --debug
  // 아래는 파이썬에서 폴더/경로였던 것의 대체 값
  inputFolders: number; // len(args.input_dir): 변환요약.json의 inputFolders
  outputLabel: string; // 로그에 적는 출력 폴더 경로(args.output)
  jsonNewline: "\n" | "\r\n"; // Path.write_text의 줄바꿈 변환. Windows의 파이썬 결과와 바이트까지 맞추려면 "\r\n"
}

export function defaultArgs(): ConverterArgs {
  return {
    hrFile: null,
    mappingFile: null,
    criteriaFile: null,
    coreSkillsFile: null,
    nameAliases: null,
    track: null,
    vibeTracks: null,
    historyDate: null,
    criteriaVersion: APP_CRITERIA_VERSION,
    testRecipients: null,
    keyedBatches: false,
    strictApplication: false,
    verify: false,
    debug: false,
    inputFolders: 1,
    outputLabel: "",
    jsonNewline: "\n",
  };
}

// --track 값 하나를 읽은 결과: [값, 차수 목록, 분야 이름으로 지정해 결과 파일이 있는 차수만 변환하는지]
export type RequestedTrack = [string, std.Sitting[], boolean];

// parse_arguments가 args에 덧붙이던 것(extra_vibe, requested)과 읽은 값(history_date, criteria_version)
export interface ParsedArgs extends ConverterArgs {
  historyDate: PyDate | null;
  extraVibe: Set<string>;
  requested: RequestedTrack[] | null;
}

// parser.error(...) (종료 코드 2)
export class ArgumentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArgumentError";
  }
}

// convert_real_inputs.py:1348
export function requestedSittings(value: string): [std.Sitting[], boolean] {
  const found = std.resolveTrack(value);
  if (found.length) return [found, found.length > 1];
  const key = casefold(std.norm(value));
  const pending = [...std.PENDING_FIELDS.keys()].find((field) => casefold(field) === key);
  if (pending !== undefined) {
    throw new ConversionError(`--track 「${pending}」: ${std.PENDING_FIELDS.get(pending)}. 이 분야는 Monito 결과 파일 이름이 정해지지 않아 변환하지 않습니다 `
      + `(변환할 수 있는 분야: ${std.TARGET_FIELDS.join(", ")})`);
  }
  const labels = [...std.SITTINGS.keys()].filter((label) => !std.SITTINGS_OF_FIELD.has(label));
  throw new ConversionError(`--track 「${value}」은(는) 표준 분야·차수 이름이 아닙니다. 분야: ${std.TARGET_FIELDS.join(", ")}. `
    + `차수(분야 이름과 다른 것): ${labels.join(", ")}. 표준 결과 파일 이름(예: PM_1차수)도 됩니다. `
    + "목록에 없는 차수도 「분야 N차수」(예: DA 2차수 · PM 3차수 온라인, N은 1~5)나 「코드_N차수」 파일 이름으로 지정할 수 있습니다");
}

// convert_real_inputs.py:1364 parse_arguments 중 폴더·파일 존재 검사를 뺀 값 검사. 틀리면 ArgumentError
export function parseArguments(args: ConverterArgs): ParsedArgs {
  let historyDate: PyDate | null = null;
  if (typeof args.historyDate === "string") {
    try {
      historyDate = historyDateArg(args.historyDate);
    } catch (error) {
      throw new ArgumentError(`argument --history-date: ${(error as Error).message}`);
    }
  } else {
    historyDate = args.historyDate;
  }
  let criteriaVersion: string;
  try {
    criteriaVersion = criteriaVersionArg(args.criteriaVersion);
  } catch (error) {
    throw new ArgumentError(`argument --criteria-version: ${(error as Error).message}`);
  }
  const extraVibe = new Set<string>();
  for (const part of (args.vibeTracks || "").split(",")) {
    const name = pyStrip(part);
    if (name) extraVibe.add(name);
  }
  const unknown = [...extraVibe].filter((name) => !std.TARGET_FIELDS.includes(name));
  if (unknown.length) {
    throw new ArgumentError(`--vibe-tracks에 변환 대상이 아닌 직무분야가 있습니다: ${unknown.sort(cmpPy).join(", ")} `
      + `(변환 대상 분야: ${std.TARGET_FIELDS.join(", ")}). 분야 이름은 표준 이름과 글자까지 같아야 합니다`);
  }
  let requested: RequestedTrack[] | null = null;
  if (args.track && args.track.length) {
    requested = [];
    for (const value of args.track) {
      try {
        const [sittings, optional] = requestedSittings(value);
        requested.push([value, sittings, optional]);
      } catch (error) {
        if (error instanceof ConversionError) throw new ArgumentError(error.message);
        throw error;
      }
    }
  }
  return { ...args, historyDate, criteriaVersion, extraVibe, requested };
}

// ── 실행 ──

// convert_real_inputs.py:1425 main. 종료 코드를 돌려주고, 실패 문구는 log에 적는다
export function runConverter(args: ConverterArgs, log: RunLog, files: readonly SourceFile[], output: OutputTree): number {
  return runSync(runConverterJob(args, log, files, output));
}

// runConverter의 본체: 같은 일을 하되 파일 하나 · 차수 하나를 마칠 때마다 양보 자리와 진행 보고를 낸다
export function* runConverterJob(args: ConverterArgs, log: RunLog, files: readonly SourceFile[], output: OutputTree): Job<number> {
  let parsed: ParsedArgs;
  try {
    parsed = parseArguments(args);
  } catch (error) {
    if (error instanceof ArgumentError) {
      log.print(`convert_real_inputs.py: error: ${error.message}`);
      return 2;
    }
    throw error;
  }
  const known: KnownFiles = new Map();
  try {
    return yield* runJob(parsed, log, files, output, known);
  } catch (error) {
    if (error instanceof ConversionError) {
      log.print(`[실패] ${error.message}`);
      const line = faultLine("", error.fault, known);
      if (line) log.print(line);
      return 1;
    }
    if (args.debug && error instanceof Error) log.print(error.stack ?? String(error));
    // 예외 문구에는 셀 값(고객 자료)이 들어갈 수 있어 --debug 없이는 종류만 알린다
    const kind = error instanceof Error ? error.constructor.name || error.name : typeof error;
    log.print(`[실패] 예상하지 못한 오류가 났습니다 (${kind}). 입력 파일의 모양이 안내와 다른지 확인해 주세요. `
      + (args.debug ? "" : "원인을 자세히 보려면 --debug를 붙여 다시 실행하세요."));
    return 1;
  }
}

// convert_real_inputs.py:1445 failure_line
export function failureLine(label: string, error: string | Error): string {
  const message = typeof error === "string" ? error : error.message;
  return `[실패] ${message.startsWith(`${label}:`) ? message : `${label}: ${message}`}`;
}

// 결정기록 J92: 실패 원인 파일. 역할 → 이 실행에서 쓴(쓰려던) 파일 이름. 공통 파일(hr · alias · mapping · criteria · core) 다음에 차수 파일(word · quiz · results · links)
export type KnownFiles = Map<FaultRole, string[]>;
export interface FaultFileLine { role: FaultRole | null; name: string | null }

// 이름만 아는 원인 파일의 역할. scanInputs · findFile과 같은 이름 규칙 (Python role_of_name)
export function roleOfName(name: string): FaultRole | null {
  const monito = std.classifyMonito(name, state.year);
  if (monito) return monito[0];
  if (std.classifyWord(name)) return "word";
  if (matchesPattern(name, HR_PATTERN)) return "hr";
  if (matchesPattern(name, MAPPING_PATTERN)) return "mapping";
  if (matchesPattern(name, CRITERIA_PATTERN)) return "criteria";
  if (matchesPattern(name, CORE_SKILLS_PATTERN, CORE_SKILLS_EXCLUDE)) return "core";
  return null;
}

// 실패 지점이 역할만 알면 그 역할의 파일 이름을, 이름만 알면 역할을 채운다. 그 역할의 파일이 없으면 이름은 null(올린 파일 중에 없음)
export function faultFiles(fault: FaultHint, known: KnownFiles): FaultFileLine[] {
  const out: FaultFileLine[] = [];
  for (const item of fault.files) {
    const name = item.name ?? null;
    let role: FaultRole | null = item.role ?? null;
    if (name !== null && role === null) role = [...known.entries()].find(([, names]) => names.includes(name))?.[0] ?? roleOfName(name);
    const names: Array<string | null> = role !== null && name === null ? (known.get(role)?.length ? (known.get(role) as string[]) : [null]) : [name];
    for (const each of names) if (!out.some((file) => file.role === role && file.name === each)) out.push({ role, name: each });
  }
  return out;
}

// [실패] 줄 바로 뒤에 적는 원인 줄. 원인을 모르면 적지 않는다(화면은 「원인 파일을 특정하지 못했습니다」)
export function faultLine(track: string, fault: FaultHint | undefined, known: KnownFiles): string | null {
  return fault ? `[원인] ${JSON.stringify({ track, kind: fault.kind, topic: fault.topic, files: faultFiles(fault, known) })}` : null;
}

// 결과 파일 이름이 고른 분야와 맞지 않을 때의 원인 파일: 이름 규칙에 맞지 않아 쓰지 않은 파일이 있으면 그것, 없으면 Monito 결과 세 종류
function strayMonitoFiles(inventory: Inventory): FaultFile[] {
  return inventory.outOfRule.length ? inventory.outOfRule.map(([name]) => ({ name })) : std.MONITO_KINDS.map((role) => ({ role }));
}

// 폴더 훑기 결과(scan_inputs). monito는 (표준 이름, 종류) → 파일 목록 (crSources.ts의 모양)
export type { Inventory };

type Pairs = Array<[string, string]>;

// inventory["monito"].get((base, kind))
export function monitoFiles(inventory: Inventory, base: string, kind: string): SourceFile[] | undefined {
  return inventory.monito.get(monitoKey(base, kind));
}

// convert_real_inputs.py:1451
export function hasMonitoFiles(sitting: std.Sitting, inventory: Inventory): boolean {
  return std.MONITO_KINDS.some((kind) => monitoFiles(inventory, sitting.base, kind) !== undefined);
}

// convert_real_inputs.py:1455
export function planSittings(requested: RequestedTrack[] | null, inventory: Inventory): [std.Sitting[], string[], Array<[string, string]>] {
  let considered: std.Sitting[];
  let picked: std.Sitting[];
  if (requested === null) {
    considered = [...std.ALL_SITTINGS.values()].filter((sitting) => sitting.listed || hasMonitoFiles(sitting, inventory));
    picked = considered.filter((sitting) => hasMonitoFiles(sitting, inventory));
  } else {
    considered = [];
    picked = [];
    for (const [, sittings, byField] of requested) {
      // 「코드_N차수」 꼴로 만든 차수는 파일이 있을 때만 센다(목록 밖 차수를 「건너뛴 표준 이름」으로 늘어놓지 않는다)
      considered.push(...sittings.filter((sitting) => !byField || sitting.listed || hasMonitoFiles(sitting, inventory)));
      picked.push(...sittings.filter((sitting) => !byField || hasMonitoFiles(sitting, inventory)));
    }
  }
  const planned = [...new Map(picked.map((sitting) => [sitting.label, sitting] as [string, std.Sitting])).values()];
  const chosen = new Set(planned.map((sitting) => sitting.label));
  const unmatched: Array<[string, string]> = [];
  for (const [value, sittings, byField] of requested ?? []) {
    if (byField && !sittings.some((sitting) => chosen.has(sitting.label))) {
      const listed = sittings.filter((sitting) => sitting.listed);
      unmatched.push([value, `입력 폴더에서 이 분야의 Monito 결과 파일을 찾지 못했습니다 (표준 이름 ${listed.map((s) => s.base).join(", ")}; `
        + `파일 ${inventory.scanned}개를 확인했습니다). 파일 이름은 「${std.monitoFileName(listed[0].base, "quiz", state.year)}」 꼴이어야 합니다`
        + "(뒤에 _비식별 (1) 같은 꼬리는 있어도 됩니다). 이름의 대소문자·띄어쓰기·마침표와 --input-dir 경로를 확인해 주세요."]);
    }
  }
  const skipped = [...new Set(considered.map((sitting) => sitting.label))].filter((label) => !chosen.has(label));
  return [planned, skipped, unmatched];
}

// convert_real_inputs.py:1481 이 차수 Monito 문항별 결과에서 상태가 「완료」인 이메일
export function completers(sitting: std.Sitting, inventory: Inventory): Set<string> {
  return runSync(completersJob(sitting, inventory));
}

export function* completersJob(sitting: std.Sitting, inventory: Inventory): Job<Set<string>> {
  const found = monitoFiles(inventory, sitting.base, "quiz");
  if (!found || !found.length) return new Set();
  try {
    const path = pickLatest(found, std.KIND_LABEL.quiz);
    yield* warmRows(path);
    const done = new Set<string>();
    for (const row of records(path, null, ["이메일", "상태"])) {
      if (text(row.get("상태")) === "완료") done.add(emailOf(row.get("이메일")));
    }
    return done;
  } catch (error) {
    if (error instanceof ConversionError) return new Set();
    throw error;
  }
}

// convert_real_inputs.py:1493 → [{차수 이름: 다른 묶음에서 응시를 마친 이메일 집합}, 응시하지 않은 신청자를 넣을 차수 이름 집합]
export function bundleRoles(planned: std.Sitting[], inventory: Inventory): [Map<string, Set<string>>, Set<string>] {
  return runSync(bundleRolesJob(planned, inventory));
}

export function* bundleRolesJob(planned: std.Sitting[], inventory: Inventory): Job<[Map<string, Set<string>>, Set<string>]> {
  const groups = new Map<string, std.Sitting[]>();
  for (const sitting of planned) {
    const key = `${sitting.field}\u0000${sitting.round}`;
    const members = groups.get(key);
    if (members) members.push(sitting);
    else groups.set(key, [sitting]);
  }
  const elsewhere = new Map<string, Set<string>>();
  const holders = new Set<string>();
  for (const members of groups.values()) {
    holders.add(members.reduce((first, member) => (SITTING_ORDER.get(member.label)! < SITTING_ORDER.get(first.label)! ? member : first)).label);
    if (members.length > 1) {
      const done = new Map<string, Set<string>>();
      for (const member of members) done.set(member.label, yield* completersJob(member, inventory));
      for (const member of members) {
        const others = new Set<string>();
        for (const other of members) {
          if (other !== member) for (const email of done.get(other.label)!) others.add(email);
        }
        elsewhere.set(member.label, others);
      }
    }
  }
  return [elsewhere, holders];
}

// convert_real_inputs.py field_completers  분야별 Monito 응시 완료자. 분야가 하나뿐이면 다른 분야 응시를 알 수 없어 읽지 않는다
export function* fieldCompletersJob(sittings: std.Sitting[], inventory: Inventory): Job<Map<string, Set<string>>> {
  const byField = new Map<string, Set<string>>();
  if (new Set(sittings.map((sitting) => sitting.field)).size < 2) return byField;
  for (const sitting of sittings) {
    const done = yield* completersJob(sitting, inventory);
    const found = byField.get(sitting.field);
    if (found) for (const email of done) found.add(email);
    else byField.set(sitting.field, done);
  }
  return byField;
}

// 이 분야가 아닌 분야에서 응시를 마친 이메일 (J72: 그 사람은 응시한 분야로 결과를 받으니 신청 분야 묶음의 미응시자로 넣지 않는다)
export function completedOtherFields(byField: ReadonlyMap<string, ReadonlySet<string>>, field: string): Set<string> {
  const others = new Set<string>();
  for (const [other, emails] of byField) if (other !== field) for (const email of emails) others.add(email);
  return others;
}

// convert_real_inputs.py not_applied_results  신청 X인데 Monito 응시를 마쳐 그 차수 결과를 받는 사람 {차수 이름: 이메일 집합} (J76).
// NotApplied 시트는 신청 X를 분야 단위(분야가 비었으면 모든 묶음)로 싣으므로, 같은 분야 다른 차수에서 결과를 받은 사람도 다른 묶음의 시트에서 뺀다.
// 결과를 받는 사람은 buildTrackJob과 같다: 신청 분야가 그 분야면 신청차수와 관계없이(J91), 아니면 빈 칸이거나 표준 분야일 때(J72)
export function* notAppliedResultsJob(
  planned: std.Sitting[], inventory: Inventory, hr: { groups: Map<string, any[]>; status: Map<string, string> },
): Job<Map<string, Set<string>>> {
  const found = new Map<string, Set<string>>();
  if (planned.length < 2) return found;
  for (const sitting of planned) {
    const emails = new Set<string>();
    for (const email of yield* completersJob(sitting, inventory)) {
      if (hr.status.get(email) !== NOT_APPLIED) continue;
      const person = (hr.groups.get(email) as any[])[0];
      const applied = text(person["신청분야"]);
      const takes = applied === sitting.field || applied === "" || std.NOTICE_OF.has(applied);
      if (takes) emails.add(email);
    }
    found.set(sitting.label, emails);
  }
  return found;
}

// convert_real_inputs.py other_round_completers  {차수 이름: 같은 분야 다른 차수에서 Monito 응시를 마친 이메일} (J91).
// 응시를 마친 사람은 응시한 차수로 결과를 받으니, 신청차수가 이 차수여도 이 차수의 미응시자로 넣지 않는다.
// 같은 실행에 같은 분야의 다른 차수가 없으면 알 수 없어 읽지 않는다 (앱은 차수 하나씩 처리하므로 연간 대시보드가 겹침을 뺀다)
export function* otherRoundCompletersJob(planned: std.Sitting[], inventory: Inventory): Job<Map<string, Set<string>>> {
  const found = new Map<string, Set<string>>();
  const roundsOf = new Map<string, Set<number>>();
  for (const sitting of planned) {
    const rounds = roundsOf.get(sitting.field);
    if (rounds) rounds.add(sitting.round);
    else roundsOf.set(sitting.field, new Set([sitting.round]));
  }
  const done = new Map<string, Set<string>>();
  for (const sitting of planned) {
    if (roundsOf.get(sitting.field)!.size > 1) done.set(sitting.label, yield* completersJob(sitting, inventory));
  }
  for (const sitting of planned) {
    if (!done.has(sitting.label)) continue;
    const others = new Set<string>();
    for (const other of planned) {
      if (other.field === sitting.field && other.round !== sitting.round) for (const email of done.get(other.label)!) others.add(email);
    }
    found.set(sitting.label, others);
  }
  return found;
}

// 다른 묶음에서 결과를 받는 신청 X 응시자 (notAppliedResultsJob 참고)
export function resultsElsewhere(results: ReadonlyMap<string, ReadonlySet<string>>, label: string): Set<string> {
  const others = new Set<string>();
  for (const [other, emails] of results) if (other !== label) for (const email of emails) others.add(email);
  return others;
}

// convert_real_inputs.py:1512 [(파일 이름, 이유)] → 콘솔에 보일 줄들. LISTED_LIMIT건을 넘기면 나머지는 개수만 적는다
export function listLines(pairs: Pairs): string[] {
  const lines = pairs.slice(0, LISTED_LIMIT).map(([name, reason]) => `  - ${name}: ${reason}`);
  if (pairs.length > LISTED_LIMIT) lines.push(`  … 외 ${pairs.length - LISTED_LIMIT}건 (${SUMMARY_NAME}에 전체 목록이 있다)`);
  return lines;
}

// convert_real_inputs.py:1520 같은 종류가 여럿이어서 날짜가 더 오래돼 쓰지 않은 파일. 겹치는 항목은 하나로 합친다
export function supersededFiles(inventory: Inventory): Pairs {
  const seen = new Set<string>();
  const unique: Pairs = [];
  for (const pair of inventory.superseded) {
    const key = `${pair[0]}\u0000${pair[1]}`;
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(pair);
    }
  }
  return unique;
}

// convert_real_inputs.py:1525
export function announceFiles(inventory: Inventory, skipped: string[], log: RunLog): void {
  if (inventory.outOfRule.length) {
    log.print(`[경고] 표준 이름에 맞지 않아 쓰지 않은 엑셀·Word 파일 ${inventory.outOfRule.length}개 (이름을 표준에 맞게 고치면 변환 대상이 된다):`);
    log.print(listLines(inventory.outOfRule).join("\n"));
  }
  if (inventory.unused.length) {
    log.print(`[안내] 변환 대상이 아니어서 쓰지 않은 파일 ${inventory.unused.length}개:`);
    log.print(listLines(inventory.unused).join("\n"));
  }
  if (inventory.temp) {
    log.print(`[안내] 엑셀·Word 임시 파일(~$로 시작) ${inventory.temp}개는 무시했다. 파일이 열려 있는 채로 복사됐다면 닫은 뒤 다시 받는다`);
  }
  if (skipped.length) {
    const names = skipped.length <= 5 ? ` (${skipped.join(", ")})` : "";
    log.print(`[안내] 입력 폴더에 결과 파일이 없는 표준 이름 ${skipped.length}개는 건너뛰었다${names} (전체 목록은 ${SUMMARY_NAME})`);
  }
}

// convert_real_inputs.py:1540 문항별 핵심스킬 매핑 파일. 못 찾으면 null
export function optionalMapping(args: ConverterArgs, files: readonly SourceFile[], passedOver: Pairs | null = null): SourceFile | null {
  if (args.mappingFile) return args.mappingFile;
  try {
    return findFile(files, MAPPING_PATTERN, "문항별 핵심스킬 매핑", [], "--mapping-file", passedOver, args.inputFolders);
  } catch (error) {
    if (error instanceof MissingFileError) return null;
    throw error;
  }
}

// convert_real_inputs.py:1550 핵심스킬 정의 → [파일, 정의, 경고]. 정의 파일을 못 찾으면 경고만 하고 정의 없이 변환한다
export function loadCore(args: ConverterArgs, files: readonly SourceFile[], passedOver: Pairs | null = null): [SourceFile | null, Catalog | null, string] {
  return runSync(loadCoreJob(args, files, passedOver));
}

export function* loadCoreJob(args: ConverterArgs, files: readonly SourceFile[], passedOver: Pairs | null = null): Job<[SourceFile | null, Catalog | null, string]> {
  let path: SourceFile;
  try {
    path = args.coreSkillsFile ?? findFile(files, CORE_SKILLS_PATTERN, "기술분야별 핵심스킬 정의", CORE_SKILLS_EXCLUDE, null, passedOver, args.inputFolders);
  } catch (error) {
    if (error instanceof MissingFileError) {
      return [null, null, `${error.message} 핵심스킬 정의 없이 변환한다(운영 기준표에 CoreSkills 시트 없음, 스킬명 검증·정의 순서 적용 안 함). `
        + "--core-skills-file로 지정할 수 있다"];
    }
    throw error;
  }
  yield progress("core", "핵심스킬 정의 읽는 중", 0, 1);
  yield* warmAllSheets(path, false);
  try {
    return [path, loadCoreSkillDefinitions(path), ""];
  } catch (error) {
    if (error instanceof CoreSkillDefinitionError) throw new ConversionError(`핵심스킬 정의 ${path.name}: ${error.message}`, single("shape", { role: "core", name: path.name }));
    throw error;
  }
}

// OSError 모양(파일 입출력 오류는 메모리 출력에서는 나지 않지만 문구 규칙은 그대로 둔다)
export interface OutputOSError {
  filename?: string | null;
  strerror?: string | null;
  name?: string;
}

// convert_real_inputs.py:1564 출력 파일을 쓰다 난 OSError를 고칠 방법을 적은 ConversionError로 바꾼다
export function outputFailure(label: string, error: OutputOSError): ConversionError {
  const where = error.filename ? `: ${error.filename.split(/[\\/]/).pop()}` : "";
  return new ConversionError(`${label}: 출력 파일을 쓰지 못했습니다 (${error.strerror || error.name || "OSError"}${where}). 엑셀·Word에서 열려 있는 출력 파일이 있으면 `
    + "닫고, 출력 폴더의 쓰기 권한과 남은 디스크 공간을 확인한 뒤 다시 실행해 주세요.");
}

// dict 모양이 Map이든 일반 객체든 [키, 값] 쌍으로
function pairsOf<V>(value: Map<string, V> | Record<string, V> | null | undefined): Array<[string, V]> {
  if (!value) return [];
  return value instanceof Map ? [...value.entries()] : Object.entries(value);
}

// 별칭표 모양(name_aliases.Aliases): fields {표준 분야: [별칭…]}, groups [[표기…]…], patterns [{분야, 단어}…], labels {공지 분야: [표기…]}, source
interface AliasesLike {
  fields: Map<string, string[]> | Record<string, string[]>;
  groups: string[][];
  patterns: Array<Map<string, unknown> | Record<string, unknown>>;
  labels: Map<string, string[]> | Record<string, string[]>;
  source: string;
}

// convert_real_inputs.py:1582 자격증 가점 규칙을 가정 한 줄로 적는다(J98 이후 별칭표의 자격증 절은 쓰지 않는다)
export function certAssumption(_aliases?: AliasesLike): string {
  return "자격증 가점은 인사 파일 「자격증 가점 여부」가 O(앞뒤 공백·대소문자 무시)인 사람만 +5점이고, 결과지의 자격증 이름은 「가점 반영 자격증」 열(;로 구분, 적힌 순서)을 "
    + "그대로 쓴다. 기준 정보 통합파일의 가점표나 자격명·취득일로는 판정하지 않는다 (Contoso 고객 담당자 11-18). X는 빈칸과 같이 0점으로 본다 (Contoso 고객 담당자 11-19 확인)";
}

// convert_real_inputs.py:1599
export function runAssumptions(historyDate: PyDate, historyAssumed: boolean, aliases: AliasesLike | null = null): string[] {
  const notes = [
    `Monito 결과 파일 이름은 「${state.year} 기술인증제 {분야}_{차수}_quiz_and_essay_results·_results·_invitation_links(또는 _result_links)」 규칙을 따른다고 가정했다 (Contoso 확인 전)`,
    "표준 이름 24개는 앱(sourceBoard)과 대소문자·띄어쓰기·마침표까지 같게만 받는다. 비슷한 이름으로 분야를 짐작하지 않는다",
    "Monito 응시를 마친 사람은 결과 파일 이름의 차수로, 응시하지 않은 신청자는 인사 파일의 「신청차수」로 차수를 나눈다 (비어 있으면 1차수)",
    "같은 분야·차수에 결과 파일이 둘(오프라인·온라인)이면 응시하지 않은 신청자는 표준 이름 순서로 앞선 묶음에만 넣는다",
    "인사 파일의 「26년 신청여부」가 X(×·N)인 사람은 신청 정보(Data)에 넣지 않고 그 분야 묶음의 신청정보 파일 "
    + `${NOT_APPLIED_SHEET} 시트에만 넣는다. 신청 분야가 비었거나 변환 대상 분야가 아니면 모든 묶음에 같은 목록을 넣는다. `
    + "빈 칸·O·X가 아닌 값은 신청자로 두고 알린다 (Contoso 확인 전의 기본값)",
  ];
  if (aliases !== null) {
    const rules = pairsOf(aliases.fields).flatMap(([standard, names]) => names.map((name) => `${name} → ${standard}`)).join(", ");
    notes.push(`인사 파일의 「26년 신청 분야」는 표준 분야 이름이거나 별칭표(${aliases.source})에 적힌 표기`
      + (rules ? `(${rules})` : "") + "일 때만 그 분야로 본다. 별칭은 우리가 정한 규칙이며 Contoso 확인 전이다. "
      + "그 밖의 표기(예: SW(SE))는 짐작하지 않고 건너뛰며 개수와 값을 보고한다");
    notes.push(certAssumption(aliases));
  }
  if (historyAssumed) notes.push(`--history-date 미지정이라 2025년 결과의 응시일을 ${historyDate.isoformat()}(가정값)으로 썼다`);
  return notes;
}

// 변환 보고(build_track의 report) 중 run이 읽는 키. 나머지 키는 그대로 JSON에 실린다
interface TrackReport {
  warnings: string[];
  notices: string[];
  participants: number;
  questionCount: number;
  applicants: number;
  notTaken: number;
  examDate: string | null;
}

// json.dumps(..., default=str): JSON이 모르는 날짜·시각 값은 str()로 바꿔 싣는다
function withStrDefault(value: unknown): unknown {
  if (value === null || typeof value !== "object" || value instanceof PyFloat) return value;
  if (value instanceof PyDate || value instanceof PyDateTime || value instanceof PyTime || value instanceof PyTimedelta) return String(value);
  if (Array.isArray(value)) return value.map(withStrDefault);
  if (value instanceof Map) return new Map([...value].map(([key, item]) => [key, withStrDefault(item)] as [unknown, unknown]));
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withStrDefault(item)]));
}

const encoder = new TextEncoder();

// Path.write_text(json.dumps(..., ensure_ascii=False, indent=2), encoding="utf-8")
function jsonFileBytes(value: unknown, newline: "\n" | "\r\n"): Uint8Array {
  const body = jsonDumps(value, { indent: 2 });
  return encoder.encode(newline === "\n" ? body : body.replace(/\n/g, newline));
}

// args.output / name (Path의 OS 구분자를 출력 폴더 글자의 모양에서 따른다)
function outputPath(label: string, name: string): string {
  if (!label) return name;
  if (label.endsWith("/") || label.endsWith("\\")) return label + name;
  return label + (label.includes("\\") && !label.includes("/") ? "\\" : "/") + name;
}

// 이 변환기가 아는 것만 담는 shared 모양: build_track의 files 인자에 track_files 결과가 더해진다
export interface SharedFiles {
  hr: SourceFile;
  mapping: SourceFile | null;
  criteria: SourceFile;
}

// convert_real_inputs.py:1620
export function run(args: ParsedArgs, log: RunLog, files: readonly SourceFile[], output: OutputTree): number {
  return runSync(runJob(args, log, files, output));
}

export function* runJob(args: ParsedArgs, log: RunLog, files: readonly SourceFile[], output: OutputTree, known: KnownFiles = new Map()): Job<number> {
  if (args.verify) throw new ConversionError("--verify는 이 변환기에서 지원하지 않습니다. 채점은 변환 뒤 채점 단계에서 합니다.");
  // 결정기록 J73: 바이브코딩을 반영하지 않는 연도(2026)에는 어느 분야에도 바이브를 넣지 않는다. --vibe-tracks도 쓰지 않고 경고로 알린다
  const vibeOn = vibeEnabled(state.year);
  const vibeTracks = new Set<string>(vibeOn ? [...DEFAULT_VIBE_TRACKS.filter((name) => std.TARGET_FIELDS.includes(name)), ...args.extraVibe] : []);
  const vibeOffWarning = !vibeOn && args.extraVibe.size
    ? `${state.year}년은 바이브코딩을 반영하지 않아(Contoso 결정) --vibe-tracks로 지정한 분야(${[...args.extraVibe].sort(cmpPy).join(", ")})에도 바이브를 넣지 않았다`
    : null;
  const recipients = args.testRecipients ? args.testRecipients.split(",").map(pyStrip) : null;
  const older: Pairs = [];
  const hrPath = args.hrFile ?? withFault(single("missing", { role: "hr" }), () => findFile(files, HR_PATTERN, "인사기본사항", [], "--hr-file", older, args.inputFolders));
  known.set("hr", [hrPath.name]);
  yield progress("hr", "인사 파일 읽는 중", 0, 1);
  yield* warmRows(hrPath);
  if (args.nameAliases) known.set("alias", [args.nameAliases.name]);
  const aliases = loadAliases(args.nameAliases);
  const hr = withFault(single("value", { role: "hr", name: hrPath.name }), () => loadHr(hrPath, aliases));
  const mapping = optionalMapping(args, files, older);
  if (mapping) known.set("mapping", [mapping.name]);
  const criteria = args.criteriaFile ?? withFault(single("missing", { role: "criteria" }),
    () => findFile(files, CRITERIA_PATTERN, "기술인증제 및 기준 정보 통합파일", [],     "--criteria-file", older, args.inputFolders));
  known.set("criteria", [criteria.name]);
  const shared: SharedFiles = { hr: hrPath, mapping, criteria };
  const [corePath, coreCatalog, coreWarning] = yield* loadCoreJob(args, files, older);
  if (corePath) known.set("core", [corePath.name]);

  yield progress("scan", "파일 목록 정리 중", 0, 1);
  const inventory = scanInputs(files, [shared.hr, shared.mapping, shared.criteria, corePath]) as Inventory;
  inventory.superseded.splice(0, 0, ...older);
  const [planned, skipped, unmatched] = planSittings(args.requested, inventory);
  const plannedFields = new Set(planned.map((sitting) => sitting.field));
  const wanted = [...vibeTracks].filter((name) => plannedFields.has(name));
  if (wanted.length && !hr.hasVibe) {
    throw new ConversionError(`인사 파일에서 바이브코딩 열(응시 여부·점수)을 찾지 못해 ${wanted.sort(cmpPy).join(", ")}에 바이브를 넣을 수 없습니다.`, single("shape", { role: "hr" }));
  }
  const historyAssumed = args.historyDate === null;
  const historyDate = args.historyDate ?? DEFAULT_HISTORY_DATE;
  if (historyAssumed) {
    log.print(`[가정] --history-date 미지정 → 2025년 결과의 응시일을 ${historyDate.isoformat()}로 가정한다 (가정값 사용). `
      + `유효만료일은 응시일 +${HISTORY_VALID_YEARS}년으로 가정한다. 실제 날짜를 알면 --history-date로 지정한다`);
  }
  let criteriaWarning: string | null = null;
  if (args.criteriaVersion !== APP_CRITERIA_VERSION) {
    criteriaWarning = `--criteria-version으로 지정한 기준 버전이 이 변환기가 아는 앱의 값(${APP_CRITERIA_VERSION})과 다르다. `
      + "앱이 실행 행에 적는 값과 다르면 앱이 결과를 「실행·회차·기준 불일치」로 막는다. 앱의 값을 바꿨을 때만 지정한다";
  }
  announceFiles(inventory, skipped, log);

  const failures: Array<[string, string]> = [];
  for (const [value, message] of unmatched) {
    log.print(failureLine(value, message));
    log.print(faultLine(value, cross("name", ...strayMonitoFiles(inventory)), known) as string);
    failures.push([value, message]);
  }
  if (!planned.length && !unmatched.length) {
    const message = `변환할 Monito 결과 파일이 없습니다. 표준 이름(「${std.monitoFileName("PM_1차수", "quiz", state.year)}」 꼴)인 파일을 입력 폴더에서 하나도 찾지 못했습니다 `
      + `(파일 ${inventory.scanned}개를 확인했고 이름 규칙에 맞지 않아 쓰지 않은 엑셀·Word는 ${inventory.outOfRule.length}개입니다). `
      + "위 목록의 이름이 표준 이름과 같은지, --input-dir 경로가 맞는지 확인해 주세요.";
    log.print(`[실패] ${message}`);
    log.print(faultLine("", single("missing", ...strayMonitoFiles(inventory)), known) as string);
    failures.push(["", message]);
  }

  const [elsewhere, holders] = yield* bundleRolesJob(planned, inventory);
  const byField = yield* fieldCompletersJob(planned, inventory);
  const otherRounds = yield* otherRoundCompletersJob(planned, inventory);
  const results = args.strictApplication ? new Map<string, Set<string>>() : yield* notAppliedResultsJob(planned, inventory, hr);
  const converted: Array<[std.Sitting, TrackReport]> = [];
  const printed = new Set<string>();
  let position = 0;
  for (const sitting of planned) {
    const label = sitting.label;
    yield progress("sitting", `${label} 변환 중`, position, planned.length);
    position += 1;
    let report: TrackReport;
    let directory: string;
    let trackFiles: TrackFiles | null = null;
    try {
      trackFiles = yield* trackFilesJob(label, files, inventory);
      const built = yield* buildTrackJob(label, { ...shared, ...trackFiles }, hr, historyDate, recipients, vibeTracks, coreCatalog,
        historyAssumed, new Set(elsewhere.get(label) ?? []), holders.has(label), args.criteriaVersion, args.strictApplication,
        new Set([...completedOtherFields(byField, sitting.field), ...(otherRounds.get(label) ?? [])]), resultsElsewhere(results, label));
      report = built.report as unknown as TrackReport;
      if (coreWarning) report.warnings.push(coreWarning);
      if (criteriaWarning) report.warnings.push(criteriaWarning);
      if (vibeOffWarning) report.warnings.push(vibeOffWarning);
      yield* writeTrackJob(output, label, built, args.keyedBatches);
      directory = outputPath(args.outputLabel, sitting.slug);
      output.set(`${sitting.slug}_변환보고.json`, jsonFileBytes(withStrDefault(report), args.jsonNewline));
    } catch (error) {
      if (!(error instanceof ConversionError)) throw error;
      log.print(failureLine(label, error));
      const trackKnown: KnownFiles = new Map(known);
      if (trackFiles) for (const role of ["word", ...std.MONITO_KINDS] as const) trackKnown.set(role, [trackFiles[role].name]);
      const line = faultLine(label, error.fault, trackKnown);
      if (line) log.print(line);
      failures.push([label, error.message]);
      continue;
    }
    converted.push([sitting, report]);
    for (const warning of report.warnings) {
      if (!printed.has(warning)) {
        printed.add(warning);
        log.print(`[경고] ${warning}`);
      }
    }
    for (const notice of report.notices) log.print(`[안내] ${notice}`);
    log.print(`[완료] ${label}: 응시자 ${report.participants}명, 문항 ${report.questionCount}개 → ${directory}`);
  }

  const superseded = supersededFiles(inventory);
  if (superseded.length) {
    log.print(`[안내] 같은 종류의 파일이 여러 개여서 날짜가 더 오래된 쪽은 쓰지 않았다 ${superseded.length}개 (이름 끝 날짜가 가장 최신인 파일만 쓴다):`);
    log.print(listLines(superseded).join("\n"));
  }
  if (planned.length > 1 && failures.length) {
    log.print(`[실패] 변환하지 못한 차수 ${failures.length}개(${failures.map(([label]) => label || "입력 없음").join(", ")}). `
      + `나머지 ${converted.length}개는 변환했다`);
  }
  yield progress("summary", "변환 요약 만드는 중", planned.length, planned.length);
  writeSummary(args, hrPath, hr, shared, corePath, inventory, historyDate, historyAssumed, converted, failures, skipped, output);
  log.print(`[요약] 변환 ${converted.length}개, 실패 ${failures.length}개, 결과 파일이 없어 건너뛴 표준 이름 ${skipped.length}개 → ${outputPath(args.outputLabel, SUMMARY_NAME)}`);
  return failures.length ? 1 : 0;
}

// convert_real_inputs.py:1707 변환요약.json: 한눈에 볼 결과. 응시자 이메일·이름은 싣지 않는다.
// 파이썬의 roots는 files 배열로 바뀌어 폴더 수는 args.inputFolders로 받고, 쓰는 곳은 output(OutputTree)이다
export function writeSummary(
  args: ConverterArgs,
  hrPath: SourceFile,
  hr: any,
  shared: SharedFiles,
  corePath: SourceFile | null,
  inventory: Inventory,
  historyDate: PyDate,
  historyAssumed: boolean,
  converted: Array<[std.Sitting, TrackReport]>,
  failures: Array<[string, string]>,
  skipped: string[],
  output: OutputTree,
): void {
  const groups = hr.groups;
  const summary = {
    year: state.year, criteriaVersion: args.criteriaVersion, historyDate: historyDate.isoformat(), historyDateAssumed: historyAssumed,
    inputFolders: args.inputFolders, scannedFiles: inventory.scanned,
    hr: { file: hrPath.name, people: groups instanceof Map ? groups.size : Object.keys(groups).length, rows: hr.rows },
    hrFieldNames: hr.fieldNames,
    hrApplication: hr.application,
    sharedFiles: { mapping: shared.mapping ? shared.mapping.name : null, criteria: shared.criteria.name, coreSkills: corePath ? corePath.name : null },
    sittings: converted.map(([sitting, report]) => ({
      label: sitting.label, slug: sitting.slug, field: sitting.field, round: sitting.round, online: sitting.online,
      participants: report.participants, applicants: report.applicants, notTaken: report.notTaken,
      examDate: report.examDate, warnings: report.warnings.length, report: `${sitting.slug}_변환보고.json`,
    })),
    failures: failures.map(([label, message]) => ({ label, message: message.replace(MASKED_EMAIL, "(이메일)") })),
    withoutFiles: skipped,
    outOfRuleFiles: inventory.outOfRule.map(([name, reason]) => ({ file: name, reason })),
    unusedFiles: inventory.unused.map(([name, reason]) => ({ file: name, reason })),
    supersededFiles: supersededFiles(inventory).map(([name, reason]) => ({ file: name, reason })),
    unrelatedFiles: { count: inventory.unrelated.length, names: inventory.unrelated.slice(0, UNRELATED_LISTED) },
    temporaryFiles: inventory.temp,
    assumptions: runAssumptions(historyDate, historyAssumed, hr.aliases),
  };
  output.set(SUMMARY_NAME, jsonFileBytes(summary, args.jsonNewline));
}
