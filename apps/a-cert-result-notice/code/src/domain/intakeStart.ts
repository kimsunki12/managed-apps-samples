// 「처리 시작」: 업로드 현황 표에서 체크한 분야를 변환 → 확인표 검사 → 회차 만들기 → 처리 요청(원본 올리기)까지 한 번에 잇는다(J45).
// 사람이 표를 보고 단추를 한 번 누르는 것이 「확정」이다. 검사에서 하나라도 걸리면 회차 키를 하나도 만들지 않고 이유만 돌려준다.
// 변환이 어디서 도는지(브라우저 · 시험용 가짜)는 ProcessingConverter 하나로 가리고, SharePoint · 화면은 부르지 않는 순수 규칙이다.
// 발송(메일)은 이 흐름에 없다. 처리 요청이 끝나면 기존 검수 · 발송 승인 단계가 그대로 이어진다.
import { confirmIntake, confirmProblems, criteriaProblems, emptySelection, parseIntakePlan, type BatchRequest, type IntakePlan } from "./intake.ts";
import {
  buildConversionInput, convertedPlanProblems, processingCommonReasons,
  type ConversionFileRef, type ConversionInput,
} from "./intakeConvert.ts";
import type { InboxRound, InboxTable } from "./intakeInbox.ts";
import { uploadableOutputs } from "./intakeOutputs.ts";
import type { AutoChanges } from "./intakeAutoStart.ts";

/**
 * 「폴더가 정리되고 표가 뜨면 처리가 자동으로 시작된다」가 최종 목표다. 이 값은 자동 처리의 **기본값(꺼짐)**이고,
 * 화면 스위치(「관리」 탭, 코드 입력 뒤)로 켜면 domain/autoProcessSwitch.ts의 저장 값이 이 값을 대신한다(J52).
 * 켜면 켠 뒤 도착이 끝났고 마지막 처리 뒤 파일이 바뀐 분야만(J42 지문) 시작한다. 메일 발송은 켜도 자동으로 하지 않는다.
 */
export const AUTO_PROCESS_ENABLED = false;

export interface LoadedFile { ref: ConversionFileRef; bytes: Uint8Array }
export interface ConvertedFile { name: string; bytes: Uint8Array }
export interface ConvertedOutput { key: string; files: ConvertedFile[] }
export interface ConvertedResult { plan: unknown; outputs: ConvertedOutput[] }

/** 변환 실행기. 원본 파일을 받아 확인표(intake-plan-v1)와 분야별 변환 결과 파일을 돌려준다. SharePoint에는 쓰지 않는다 */
export interface ProcessingConverter {
  id: "browser-pyodide" | "offline-fake";
  label: string;
  /** 지금 쓸 수 없으면 이유, 쓸 수 있으면 null (예: 변환 실행 파일이 앱에 실려 있지 않음) */
  unavailable(): Promise<string | null>;
  convert(input: ConversionInput, files: readonly LoadedFile[], progress: (message: string) => void): Promise<ConvertedResult>;
}

export interface StartDeps {
  converter: ProcessingConverter;
  readFile(ref: ConversionFileRef): Promise<Uint8Array>;
  /** 이미 있는 회차 키(같은 키로 만들지 않는다) */
  existingKeys: ReadonlySet<string>;
  /** 앱의 기준표 버전 */
  appCriteria: string;
  /** 회차를 만들고 변환 결과 파일로 처리를 요청한다. 실패하면 던진다 */
  createRun(request: BatchRequest, files: ConvertedFile[], progress: (message: string) => void): Promise<void>;
  progress(message: string): void;
}

export type StartOutcome =
  | { status: "refused"; problems: string[] }
  | { status: "done"; created: string[]; failed: { key: string; message: string }[] };

function refused(...problems: string[]): StartOutcome {
  return { status: "refused", problems };
}

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** 체크한 분야를 처리한다. 순서: 입력 검사 → 원본 읽기 → 변환 → 확인표 검사 → 파일 크기 검사 → (여기까지 문제 없을 때만) 회차 만들기 · 처리 요청 */
export async function startProcessing(round: InboxRound, table: InboxTable, keys: readonly string[], deps: StartDeps): Promise<StartOutcome> {
  const prepared = buildConversionInput(round, table, keys);
  if (!prepared.ok) return refused(...prepared.problems);
  const common = processingCommonReasons(table);
  if (common.length) return refused(...common);
  const { input } = prepared;
  const locked = await deps.converter.unavailable();
  if (locked) return refused(locked);

  const loaded: LoadedFile[] = [];
  for (const [index, ref] of input.files.entries()) {
    deps.progress(`원본 읽기 ${index + 1}/${input.files.length}: ${ref.name}`);
    try { loaded.push({ ref, bytes: await deps.readFile(ref) }); }
    catch (error) { return refused(`원본을 읽지 못했습니다(${ref.name}): ${reasonOf(error)}`); }
  }

  deps.progress("변환 중입니다. 파일이 크면 몇 분 걸릴 수 있습니다.");
  let result: ConvertedResult;
  try { result = await deps.converter.convert(input, loaded, deps.progress); }
  catch (error) { return refused(`변환에 실패했습니다: ${reasonOf(error)}`); }

  let plan: IntakePlan;
  try { plan = parseIntakePlan(result.plan); }
  catch (error) { return refused(`변환 결과(확인표)를 읽지 못했습니다: ${reasonOf(error)}`); }
  const wanted = new Set(input.fields.map(field => field.key));
  plan = { ...plan, rows: plan.rows.filter(row => wanted.has(row.key)) };
  const problems = [
    ...convertedPlanProblems(plan, input),
    ...criteriaProblems(plan, deps.appCriteria),
    ...confirmProblems(plan, { checked: [...wanted], examDates: {} }, deps.existingKeys),
  ];
  const filesByKey = new Map<string, ConvertedFile[]>();
  for (const key of wanted) {
    const output = result.outputs.find(item => item.key === key);
    const label = input.fields.find(field => field.key === key)!.label;
    if (!output) { problems.push(`${label}: 변환 결과 파일이 없습니다.`); continue; }
    const check = uploadableOutputs(output.files);
    if (check.problems.length) problems.push(...check.problems.map(item => `${label}: ${item}`));
    else filesByKey.set(key, check.files);
  }
  if (problems.length) return refused(...new Set(problems));

  deps.progress("확인표 검사를 통과했습니다. 회차를 만들고 처리를 요청합니다.");
  const outcome = await confirmIntake(plan, { ...emptySelection(), checked: [...wanted] }, deps.existingKeys, async request => {
    deps.progress(`${request.key}: 회차 만들기 · 처리 요청`);
    await deps.createRun(request, filesByKey.get(request.key)!, deps.progress);
  });
  if (outcome.status === "refused") return refused(...outcome.problems);
  return { status: "done", created: outcome.created, failed: outcome.failed };
}

/** 자동 시작 대상. 꺼져 있으면(기본) 아무것도 고르지 않는다 */
export function autoProcessKeys(changes: AutoChanges | null, enabled: boolean = AUTO_PROCESS_ENABLED): string[] {
  return enabled && changes && !changes.commonReasons.length ? [...changes.changed] : [];
}

