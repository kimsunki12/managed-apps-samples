// 앱 안 계산 엔진(변환 → 채점 → 조각 계획 → 산출물)을 ComputeEngine 하나로 묶는 어댑터.
//  - 변환 src/engine/convert (convertSourcesAsync)       : 원본 xlsx/docx + 운영 규칙 → inputs, source-manifest, 양보·단계 진행 콜백 있음
//  - 채점 src/engine/score   (scoreInputsAsync)          : inputs → normalized.full(JSON), 양보·단계 진행 콜백 있음
//  - 산출물 src/engine/artifacts                          : planChunks · selectChunk · buildChunkFiles · assembleIndex · 문장 점검
// 앱이 이 엔진으로 처리를 켜는 스위치는 appProcessing.ts의 APP_PROCESSING_LIVE_CONFIRMED(라이브 확인 전에는 꺼 둔다).
import { assembleIndex, buildChunkFiles, DiagnosticError, planChunks, reviewTargets, selectChunk, textCheckResultsOf, validateDiagnostics } from "../engine/artifacts/index.ts";
import { convertSources, convertSourcesAsync, type ManifestEntry } from "../engine/convert/index.ts";
import { scoreInputsAsync, type ScoreProgress } from "../engine/score/index.ts";
import type { AssembledIndex, BuiltChunk, ChunkRecord, ComputeEngine, ComputeProgress, DiagnosisCheck, FlaggedPerson, Obj, PlanOutput, ProducedFile } from "./ports.ts";


/** 변환이 만든 inputs 폴더 내용과 manifest를 채점에 넘기는 요청 */
export interface ScoreRequest {
  inputs: Map<string, Uint8Array>;
  sourceManifest: ManifestEntry[];
  sourceManifestJson: string;
  batchKey: string;
  /** 계획·구간 파일에 들어갈 실행 ID(= 앱이 잡은 Run). 결과의 runId가 이 값이어야 한다 */
  runId: string;
}

/** 채점 조각 모양(inputs → normalized.full.json 내용). 오류는 code를 가진 Error로 던진다. report가 있으면 단계 진행을 알린다 */
export type ScoreFn = (request: ScoreRequest, report?: (progress: ComputeProgress) => void) => unknown | Promise<unknown>;

export interface EngineParts {
  /** 기준표 버전(앱의 CRITERIA). 변환이 원본의 운영 기준과 대조한다 */
  criteriaVersion: string;
  score: ScoreFn;
  /** 시험에서 변환을 바꿔 끼울 때만 쓴다(진행 콜백이 없는 옛 모양). 기본은 src/engine/convert의 convertSourcesAsync */
  convert?: typeof convertSources;
  /** 시험에서 양보·진행 콜백이 있는 변환을 바꿔 끼울 때만 쓴다. convert보다 먼저 쓴다 */
  convertAsync?: typeof convertSourcesAsync;
  /**
   * 기준표·핵심스킬 대체본. 앱은 넘기지 않는다(설계 §1-1: 고객 자료 사본을 앱에 넣지 않는다). 옛 스킬 묶음의 대체본으로 만든 기준 결과와 대조하는 시험에서만 쓴다
   */
  fallbacks?: { criteria?: ConvertFile | null; core?: ConvertFile | null };
  /** meta의 childRunId를 정하는 규칙(기본 childRunIdOf). 자식 Run 행이 없던 옛 정본 기준 파일(childRunId null)과 대조하는 시험에서만 바꾼다 */
  childRunId?: (runId: string, chunkNo: number) => string | null;
}

type ConvertFile = Parameters<typeof convertSources>[0][number];
type ConvertOptions = Parameters<typeof convertSources>[1];

/** 화면이 그릴 틈을 준다: 변환·채점은 한 번에 수 초 걸릴 수 있어, 단계 사이에 진행 표시가 먼저 그려지게 한다 */
const yieldToUi = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

const RULES_FILE = "contoso-rules.json";

const asProduced = (file: { name: string; bytes: Uint8Array; sha256: string; size: number }): ProducedFile => ({ name: file.name, bytes: file.bytes, sha256: file.sha256, size: file.size });

function coded(code: string, detail: string): Error {
  return Object.assign(new Error(detail), { code });
}

/** 코드 포인트 순(파이썬 sorted와 같은 순서) */
function compareText(a: string, b: string): number {
  const left = Array.from(a);
  const right = Array.from(b);
  for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
    const diff = (left[index].codePointAt(0) as number) - (right[index].codePointAt(0) as number);
    if (diff !== 0) return diff;
  }
  return left.length - right.length;
}

/**
 * 구간 meta의 childRunId. 옛 흐름은 구간마다 자식 Run 행을 만들고 그 ID(부모 실행 ID 앞 24자(끝의 "-" 포함) + 열두 자리 구간 번호)를 meta에 적었다.
 * 앱은 자식 Run 행을 만들지 않지만(Run 행은 회차×분야 1개) 같은 규칙의 값을 적어 기존 결과와 파일 단위로 같게 한다. 읽는 쪽은 없다(색인은 모르는 키를 무시한다).
 */
export function childRunIdOf(runId: string, chunkNo: number): string {
  return `${runId.slice(0, 24)}${String(chunkNo).padStart(12, "0")}`;
}

export function createComputeEngine(parts: EngineParts): ComputeEngine {
  // 변환·채점 조각을 부르는 곳은 이 두 함수뿐이다. 둘 다 양보·진행 콜백이 있는 비동기 진입점(convertSourcesAsync · scoreInputsAsync)으로 연결했다
  const callConvert = async (files: ConvertFile[], options: ConvertOptions, report: (progress: ComputeProgress) => void) => {
    if (!parts.convertAsync && parts.convert) return parts.convert(files, options);
    return (parts.convertAsync ?? convertSourcesAsync)(files, {
      ...options,
      onProgress: progress => report({ phase: "convert", done: progress.done, total: progress.total, label: progress.label }),
    });
  };
  const callScore = async (request: ScoreRequest, report: (progress: ComputeProgress) => void) => parts.score(request, report);

  const flagsOf = (chunkInput: Obj, diagnostics: Obj[]): FlaggedPerson[] => {
    const candidates = new Map((chunkInput.candidates as Obj[]).map(candidate => [candidate.id as string, candidate]));
    const flagged: FlaggedPerson[] = [];
    for (const diagnostic of diagnostics) {
      const results = textCheckResultsOf(diagnostic, candidates.get(diagnostic.employeeId));
      if (results.length > 0) flagged.push({ employeeId: diagnostic.employeeId, flags: results.map(({ field, code, message }) => ({ field, code, message })) });
    }
    return flagged;
  };

  return {
    async compute(request) {
      // 같은 날짜 파일이 여럿이면 변환은 입력 순서로 고른다(정본은 폴더 열거 순서). 읽은 순서에 기대지 않도록 이름 순으로 고정한다
      const ordered = [...request.sources].sort((a, b) => compareText(a.name, b.name) || compareText(a.path, b.path));
      const files = [
        ...ordered.map(source => ({ name: source.name, serverRelativePath: source.path, bytes: source.bytes })),
        { name: RULES_FILE, serverRelativePath: RULES_FILE, bytes: request.rulesBytes },
      ];
      const report = request.onProgress ?? (() => undefined);
      report({ phase: "convert", label: "원본 변환" });
      await yieldToUi();
      const converted = await callConvert(files, {
        criteriaVersion: parts.criteriaVersion, batchKey: request.batchKey,
        ...(parts.fallbacks?.criteria ? { criteriaFallback: parts.fallbacks.criteria } : {}),
        ...(parts.fallbacks?.core ? { coreFallback: parts.fallbacks.core } : {}),
      }, report);
      report({ phase: "score", label: "채점" });
      await yieldToUi();
      const normalized = await callScore({
        inputs: converted.inputs, sourceManifest: converted.sourceManifest, sourceManifestJson: converted.sourceManifestJson,
        batchKey: request.batchKey, runId: request.runId,
      }, report);
      if (!normalized || typeof normalized !== "object" || Array.isArray(normalized)) throw coded("INVALID_NORMALIZED", "채점 결과가 올바르지 않습니다.");
      const result = normalized as Obj;
      // 계획·구간 입력이 서로 같은 실행 ID를 보게 한다(정본 process_inputs --run-id)
      return result.runId === request.runId ? result : { ...result, runId: request.runId };
    },

    plan(normalizedFull): PlanOutput {
      const planned = planChunks(normalizedFull);
      const chunkNos = (planned.plan.chunks as Obj[]).map(chunk => chunk.no as number);
      if (planned.status === "hold") {
        return { plan: planned.plan, planFile: asProduced(planned.planFile), commonFiles: [], chunkNos, hold: planned.parentRow.RunError };
      }
      return { plan: planned.plan, planFile: asProduced(planned.planFile), commonFiles: planned.files.filter(file => file !== planned.planFile).map(asProduced), chunkNos };
    },

    chunkInput: (plan, normalizedFull, chunkNo) => selectChunk(normalizedFull as Obj, plan.plan as Obj, chunkNo, plan.planFile.sha256),

    employeeIds: (chunkInput: Obj) => (chunkInput.candidates as Obj[]).map(candidate => candidate.id as string),

    diagnosisSource: (chunkInput: Obj) => ({ candidates: chunkInput.candidates, diagnosticEvidence: chunkInput.diagnosticEvidence, skillDefinitions: chunkInput.skillDefinitions ?? null }),

    textFlags: (chunkInput: Obj, diagnostics) => flagsOf(chunkInput, diagnostics),

    checkDiagnostics(_plan, chunkInput: Obj, diagnostics): DiagnosisCheck {
      try {
        validateDiagnostics(chunkInput, diagnostics);
      } catch (error) {
        if (error instanceof DiagnosticError) return { ok: false, code: "INVALID_DIAGNOSIS", detail: error.message };
        throw error;
      }
      return { ok: true, flagged: flagsOf(chunkInput, diagnostics) };
    },

    buildChunk(plan, chunkInput: Obj, diagnostics, attempt): BuiltChunk {
      const chunkNo = (chunkInput.chunk as Obj).no as number;
      const childRunId = (parts.childRunId ?? childRunIdOf)((plan.plan as Obj).runId as string, chunkNo);
      const built = buildChunkFiles(plan.planFile.bytes, chunkInput, diagnostics, attempt, { chunkNo, childRunId });
      return {
        chunkNo: built.summary.chunk,
        attempt: built.summary.attempt,
        files: built.files.filter(file => file !== built.metaFile).map(asProduced),
        meta: asProduced(built.metaFile),
        reviewTargets: reviewTargets(chunkInput, diagnostics),
      };
    },

    assemble(plan, chunks: ChunkRecord[]): AssembledIndex {
      const metas = new Map<number, Map<number, Uint8Array>>(chunks.map(record => [record.chunkNo, new Map([[record.attempt, record.meta.bytes]])]));
      const assembled = assembleIndex(plan.planFile.bytes, metas);
      if (assembled.status !== "ok") throw coded("INDEX_INCONSISTENT", assembled.detail);
      return { indexFile: asProduced(assembled.indexFile), index: assembled.index, step: assembled.Step, resultCount: assembled.ResultCount, runError: assembled.RunError };
    },
  };
}

const SCORE_STAGE_LABELS: Record<string, string> = {
  verify: "원본 확인", load: "입력 읽기", responses: "응답 채점", certificates: "자격 확인", candidates: "응시자 계산",
  "serialize-full": "결과 정리", "serialize-compact": "결과 정리", hash: "마무리",
};

/**
 * 채점 단계 진행(stage·done·total)을 화면용 한 줄(「채점 중 · 응시자 계산 40/100」, ComputeProgress)로 바꾼다.
 * 같은 단계 안에서는 minGapMs보다 잦은 알림을 건너뛰고, 단계가 바뀌거나 단계가 끝날 때(done ≥ total)는 항상 알린다.
 */
export function scoreProgressReporter(report: (progress: ComputeProgress) => void, now: () => number = Date.now, minGapMs = 150): (progress: ScoreProgress) => void {
  let lastStage = "";
  let lastAt = 0;
  return progress => {
    const at = now();
    const finished = progress.total > 0 && progress.done >= progress.total;
    if (progress.stage === lastStage && !finished && at - lastAt < minGapMs) return;
    lastStage = progress.stage;
    lastAt = at;
    report({ phase: "score", done: progress.done, total: progress.total, label: `채점 중 · ${SCORE_STAGE_LABELS[progress.stage] ?? "계산"}` });
  };
}

/**
 * 앱이 쓰는 채점: 변환이 만든 inputs를 src/engine/score의 scoreInputsAsync로 채점하고 normalized.full 내용(JSON 값)을 돌려준다.
 * 계산 중간중간 화면에 양보하고(출력은 동기 scoreInputs와 바이트까지 같다) 단계 진행을 report로 알린다. 실패는 코드를 가진 ScoreError로 거부된다
 */
export const scoreWithEngine: ScoreFn = async (request, report) => {
  const output = await scoreInputsAsync(request.inputs, {
    batchKey: request.batchKey, runId: request.runId, sourceManifest: request.sourceManifestJson,
    ...(report ? { onProgress: scoreProgressReporter(report) } : {}),
  });
  return JSON.parse(output.fullText);
};

/** 변환 → 채점 → 산출물을 잇는 실제 엔진. criteriaVersion은 앱의 기준표 버전(sharepoint.ts의 CRITERIA) */
export function createAppEngine(criteriaVersion: string): ComputeEngine {
  return createComputeEngine({ criteriaVersion, score: scoreWithEngine });
}
