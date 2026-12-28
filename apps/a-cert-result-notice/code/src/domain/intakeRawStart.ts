// 「처리 시작」의 원본 그대로 방식(J55): 변환을 브라우저가 아니라 처리 Agent 스킬이 한다.
// 앱은 원천 폴더의 원본을 읽어 크기 · SHA256을 기록하고, 회차(Empty) + 처리 요청(Queued)을 만든다. 원본 바이트로 전송 묶음을 만들어 실행 폴더에 올리는 것은 createRawRun이다(처리 Agent가 조각 1회 읽기로 원본을 받는다). 변환 · 확인표 검사는 스킬이 한다.
// 시험일(J60): 사람이 적지 않는다. 스킬이 결과 파일의 시작시간에서 정하고 파일 이름의 연도와 대조하며, 모호하거나 맞지 않으면 처리를 실패시킨다(회차 키 소진 없음).
// 그래서 앱은 회차의 시험일 열을 비워 둔다(요청의 examDate는 항상 빈 값).
// 메일 발송은 이 흐름에 없다. 기존 검수 · 발송 승인 단계가 그대로 이어진다.
import type { BatchRequest } from "./intake.ts";
import { buildConversionInput, conversionCommonReasons, processingCommonReasons, type ConversionFileRef } from "./intakeConvert.ts";
import type { InboxRound, InboxTable } from "./intakeInbox.ts";

/**
 * 변환을 스킬에서 하는 방식을 쓸지. 스킬 ZIP이 게시되고 앱이 배포된 뒤에 켠다. 꺼져 있으면 지금처럼 브라우저 변환(J45)을 쓴다.
 * 켜기 전 확인: 스킬이 새 변환 단계를 가진 버전으로 게시되어 있어야 한다(없으면 처리 요청이 실패한다).
 */
export const RAW_SKILL_CONVERSION_ENABLED = true;

/** 스킬이 한 번에 읽을 수 있는 원본 한 파일의 크기 상한(바이트). 스킬의 MAX_RAW_FILE_BYTES와 같아야 한다 */
export const RAW_FILE_LIMIT = 3_000_000;

export interface RawSource { name: string; path: string; size: number; sha256: string; role: ConversionFileRef["role"]; bytes: Uint8Array }

export interface RawStartDeps {
  readFile(ref: ConversionFileRef): Promise<Uint8Array>;
  sha256(bytes: Uint8Array): Promise<string>;
  existingKeys: ReadonlySet<string>;
  /** 회차를 만들고 처리 요청을 올린다. 원본은 원천 폴더에 그대로 두고, 읽은 바이트로 만든 전송 묶음만 실행 폴더에 올린다. 실패하면 던진다.
   * 앱 안 처리가 동시 처리 상한에 걸려 이 탭에서 기다리게 했으면 { queued }를 돌려준다(그때는 아직 회차도 만들지 않았다) */
  createRawRun(request: BatchRequest, sources: RawSource[], progress: (message: string) => void): Promise<void | { queued: number }>;
  progress(message: string): void;
  /**
   * 앱 안 처리(appRunner)로 시작할 때만 준다. 앱이 직접 변환하므로 기준 정보 통합파일도 읽어 넘기고(옛 스킬은 내장 사본을 썼다),
   * 공통 파일 검사도 처리용(기준 정보 통합파일 필수)을 쓰며, 한 파일 상한은 maxFileBytes를 따른다(옛 스킬 상한 RAW_FILE_LIMIT이 아니다).
   */
  app?: { maxFileBytes: number };
}

export type RawStartOutcome =
  | { status: "refused"; problems: string[] }
  | { status: "done"; created: string[]; failed: { key: string; message: string }[]; queued?: string[] };

const refused = (...problems: string[]): RawStartOutcome => ({ status: "refused", problems });
const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** 스킬이 읽지 않는 파일(기준 정보 통합파일은 스킬에 들어 있는 사본을 쓴다) */
const SKILL_SKIPS: ReadonlySet<ConversionFileRef["role"]> = new Set(["criteria"]);
const NO_SKIPS: ReadonlySet<ConversionFileRef["role"]> = new Set();

/** 순서: 입력 검사 → 원본 읽기(크기 · SHA256) → (문제 없을 때만) 회차 만들기 · 처리 요청 */
export async function startRawProcessing(
  round: InboxRound, table: InboxTable, keys: readonly string[], deps: RawStartDeps,
): Promise<RawStartOutcome> {
  const prepared = buildConversionInput(round, table, keys);
  if (!prepared.ok) return refused(...prepared.problems);
  const common = deps.app ? processingCommonReasons(table) : conversionCommonReasons(table);
  if (common.length) return refused(...common);
  const { input } = prepared;
  const skips = deps.app ? NO_SKIPS : SKILL_SKIPS;
  const fileLimit = deps.app?.maxFileBytes ?? RAW_FILE_LIMIT;

  const problems: string[] = [];
  for (const field of input.fields) {
    if (deps.existingKeys.has(field.key)) problems.push(`${field.label}: 이미 같은 회차가 있습니다.`);
  }
  if (problems.length) return refused(...problems);

  // 분야마다 그 분야 파일 + 공통 파일만 스킬에 넘긴다(같은 파일은 한 번만 읽는다)
  const cache = new Map<string, RawSource>();
  const sourcesByKey = new Map<string, RawSource[]>();
  const total = new Set(input.files.filter(ref => !skips.has(ref.role)).map(ref => ref.path ?? ref.name)).size;
  for (const field of input.fields) {
    const own = buildConversionInput(round, table, [field.key]);
    if (!own.ok) return refused(...own.problems);
    const list: RawSource[] = [];
    for (const ref of own.input.files.filter(item => !skips.has(item.role))) {
      if (!ref.path) return refused(`파일 위치를 알 수 없습니다(${ref.name}).`);
      let source = cache.get(ref.path);
      if (!source) {
        deps.progress(`원본 확인 ${cache.size + 1}/${total}: ${ref.name}`);
        let bytes: Uint8Array;
        try { bytes = await deps.readFile(ref); }
        catch (error) { return refused(`원본을 읽지 못했습니다(${ref.name}): ${reasonOf(error)}`); }
        if (!bytes.byteLength) return refused(`${ref.name}: 빈 파일입니다.`);
        if (bytes.byteLength > fileLimit) return refused(`${ref.name}: 원본이 ${fileLimit.toLocaleString("ko-KR")}바이트를 넘어 한 번에 읽을 수 없습니다. 처리를 시작하지 않았습니다.`);
        source = { name: ref.name, path: ref.path, size: bytes.byteLength, sha256: await deps.sha256(bytes), role: ref.role, bytes };
        cache.set(ref.path, source);
      }
      list.push(source);
    }
    if (new Set(list.map(item => item.name.toLowerCase())).size !== list.length) return refused(`${field.label}: 같은 이름의 원본이 둘 이상입니다. 하나만 남겨 주세요.`);
    sourcesByKey.set(field.key, list);
  }
  const created: string[] = [];
  const failed: { key: string; message: string }[] = [];
  // 앱 안 처리가 상한에 걸려 이 탭에서 기다리는 분야(created에도 들어 있다). 시작 확인만 기다리므로 분야마다 처리 끝까지 기다리지 않는다
  const queued: string[] = [];
  for (const field of input.fields) {
    deps.progress(`${field.key}: 회차 만들기 · 처리 요청`);
    const request: BatchRequest = {
      key: field.key, year: input.year, round: field.round, examDate: "",
      field: { std: field.field, online: field.online },
    };
    try {
      const made = await deps.createRawRun(request, sourcesByKey.get(field.key)!, deps.progress);
      created.push(field.key);
      if (made && typeof made === "object" && "queued" in made) queued.push(field.key);
    }
    catch (error) { failed.push({ key: field.key, message: reasonOf(error) }); }
  }
  return { status: "done", created, failed, ...(queued.length ? { queued } : {}) };
}
