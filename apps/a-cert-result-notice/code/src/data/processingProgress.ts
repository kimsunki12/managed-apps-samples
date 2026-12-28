import type { Run, Snapshot } from "./sharepoint";
import { APP_PROCESSING_LOG, pausedBy, pauseText } from "./appRunProgress.ts";

export const PROCESSING_STAGES = [
  "원본 업로드", "처리 시작", "추출·검증·채점", "AI 진단 작성", "저장·검증·공개", "담당자 검수",
] as const;

export function processingLogLabel(action: string) {
  const labels: Record<string, string> = {
    SOURCE_FILES_VERIFIED: "업로드 원본의 개수·해시 확인 완료",
    DETERMINISTIC_PROCESSING_COMPLETED: "추출·정합성 검증·점수 계산 완료",
    PREPARED_ARTIFACTS_VERIFIED: "계산 결과·AI 진단 파일 준비 완료",
    NATIVE_PERSISTED_CONTRACT_VERIFIED: "저장된 결과 독립 검증 완료",
    NATIVE_PROCESSING_FAILED: "자동 처리 중단 기록",
    PROCESSING_NOT_PREPARED: "Agent 처리 미완료 · 오류 상세 확인",
    RESULT_FILES_PUBLISHED: "검증된 결과 파일 공개 완료",
    UNMATCHED_EMPLOYEE_EMAIL: "이메일 매칭 불일치",
    USER_CANCELLED: "사용자 요청 취소 · 원본·기존 결과 보존",
    APP_PROCESSING_STARTED: "앱 처리 시작 확인",
    APP_CHUNK_SAVED: "구간 결과 저장·확인 완료",
    APP_CONNECTION_LOST: "연결이 끊겨 처리를 잠시 멈춤",
    APP_DIAGNOSIS_UNAVAILABLE: "AI 진단 응답이 없어 처리를 잠시 멈춤",
  };
  return labels[action.split(" · ")[1]] ?? action;
}

export function batchStatusLabel(status: string) {
  const labels: Record<string, string> = {
    Empty: "업로드 전", Processing: "처리 중", Review: "검수 대기", Confirmed: "검수 완료", Failed: "처리 실패", Cancelled: "요청 취소",
  };
  return labels[status] ?? status;
}

/** 한 구간이 재시도를 다 써도 부모 실행은 Running으로 남는다. 이때 RunError는 이 코드로 시작하고, 사람이 그 구간 행을 되돌려야 이어서 끝난다 */
export const CHUNK_RETRIES_EXHAUSTED_CODE = "[CHUNK_RETRIES_EXHAUSTED]";
const CHUNK_RETRIES_EXHAUSTED_FALLBACK = "일부 구간을 끝내지 못해 기다리고 있습니다. 아래 「요청 ID · 서버 기록 · 오류 상세」의 원본 오류를 확인하세요.";

/**
 * 부모 실행이 Running이고 RunError가 구간 재시도 소진 코드로 시작할 때만, 코드를 뺀 안내 문구를 그대로 돌려준다.
 * 글자 수를 자르지 않고 줄바꿈은 보존한다. 새 업로드 잠금과는 무관하다(잠금은 Status만 본다).
 */
export function chunkRetryNotice(run: Pick<Run, "status" | "error"> | null | undefined): string | null {
  if (run?.status !== "Running") return null;
  const error = run.error.trimStart();
  if (!error.startsWith(CHUNK_RETRIES_EXHAUSTED_CODE)) return null;
  const message = error.slice(CHUNK_RETRIES_EXHAUSTED_CODE.length).replace(/\r\n?/g, "\n").trim();
  return message || CHUNK_RETRIES_EXHAUSTED_FALLBACK;
}

/** 앱 처리가 켜져 있어 원천 폴더의 원본으로 「처리 시작」을 다시 누를 수 있다. 취소 뒤 안내가 「새로 업로드」가 아니라 「표에서 처리 시작」이 되는 조건의 절반이다 */
export interface ProgressOptions { restartFromInbox?: boolean }

const INBOX_FOLDER = "/원천/";
/** 실행의 원본이 원천 폴더에 있다(실행 폴더에 따로 복사한 옛 직접 업로드가 아니다). 취소해도 원본은 지우지 않으므로 그대로 남아 있다 */
const keptInInbox = (run: Run) => run.manifest.some(file => file.serverRelativePath.includes(INBOX_FOLDER));
const RESTART_FROM_TABLE = "아래 표에서 분야를 체크하고 「처리 시작」을 누르세요. 원본은 이미 저장돼 있어 다시 올리지 않아도 됩니다(표에 원본이 보이지 않을 때만 새로 업로드하세요).";

export function processingProgress(run: Run | null, logs: Snapshot["logs"], options: ProgressOptions = {}) {
  const restartFromTable = !!options.restartFromInbox && !!run && keptInInbox(run);
  const recorded = (code: string) => logs.some(log => log.action === `Info · ${code}`);
  const ready = run?.status === "AwaitingReview" || run?.status === "Completed";
  const completed = run?.status === "Completed";
  const claimed = run?.status === "Running" || run?.status === "CancelRequested" || ready || !!run?.startedAt || (run?.step ?? 0) > 0;
  const scored = recorded("DETERMINISTIC_PROCESSING_COMPLETED");
  const prepared = recorded("PREPARED_ARTIFACTS_VERIFIED");
  // 앱이 직접 처리한 회차(표식 로그)는 서버 흐름 없이 이 앱 화면이 처리를 돌리므로 안내 문구가 다르다
  const app = recorded(APP_PROCESSING_LOG) || !!run?.error.startsWith("[USER_CANCELLED] 앱 처리");
  const paused = app && run?.status === "Running" ? pausedBy(logs) : null;
  const done = [
    claimed || run?.status === "Queued" || run?.status === "Cancelled",
    claimed,
    ready || scored || prepared,
    ready || prepared,
    !!ready,
    completed,
  ];
  const index = done.findIndex(value => !value);
  const stage = index < 0 ? PROCESSING_STAGES.length - 1 : index;
  if (!run) return { title: "원본 파일을 업로드해 주세요", detail: "Word·Excel 원본을 선택하면 자동 처리를 시작합니다.",
    next: "아래 업로드 버튼에서 원본 파일을 함께 선택하세요.", tone: "neutral", stage, done };
  switch (run.status) {
    case "Uploaded":
      return { title: "원본을 저장하고 있습니다", detail: "아직 자동 처리 요청 등록은 확인되지 않았습니다.",
        next: "업로드가 끝날 때까지 기다려 주세요. 같은 파일을 다시 올리지 마세요.", tone: "working", stage, done };
    case "Queued":
      return { title: "업로드 완료 · 처리 시작 대기", detail: "원본 저장과 요청 등록이 완료됐습니다. 처리 시스템의 시작을 기다리고 있습니다.",
        next: "자동으로 시작됩니다. 같은 파일을 다시 올리지 마세요.", tone: "working", stage, done };
    case "Running":
      if (paused) {
        const text = pauseText(paused.action.split(" · ")[1] ?? "");
        return { title: "처리가 잠시 멈춰 있습니다", detail: `${text.reason} 서버에는 이 요청이 진행 중으로 남아 있습니다.`,
          next: `${text.todo} 완료 전에는 새 파일을 올리지 마세요.`, tone: "working", stage, done };
      }
      if (app) {
        return { title: prepared ? "결과 파일 검증 완료 · 공개 확인 중" : scored ? "점수 계산 완료 · AI 진단 작성 중" : "원본 읽기·변환·채점 처리 중",
          detail: prepared ? "계산 결과와 진단 파일이 준비됐습니다. 저장·검증·공개 완료는 아직 확인되지 않았습니다."
            : scored ? "점수 계산이 끝났습니다. 구간별로 AI 진단 문장을 받아 저장하고 확인하는 중입니다."
              : "앱이 원본을 읽고 점수를 계산하고 있습니다. 세부 단계는 실제 완료 이력이 들어올 때 갱신됩니다.",
          next: "처리하고 있는 화면을 닫으면 처리가 멈춥니다. 닫았다면 다시 열고 「이어서 처리」를 누르세요. 완료 전에는 새 파일을 올리지 마세요.",
          tone: "working", stage, done };
      }
      return { title: prepared ? "결과 파일 검증 완료 · 공개 확인 중" : scored ? "점수 계산 완료 · AI 진단 준비 중" : "원본 확인·추출·채점 처리 중",
        detail: prepared ? "계산 결과와 진단 파일이 준비됐습니다. 저장·검증·공개 완료는 아직 확인되지 않았습니다."
          : scored ? "코드의 점수 계산이 완료됐습니다. 진단 작성과 산출물 준비 완료를 기다립니다."
            : "자동 처리가 시작됐습니다. 세부 단계는 실제 완료 이력이 들어올 때 갱신됩니다.",
        next: chunkRetryNotice(run) !== null
          ? "위 경고의 안내에 따라 멈춘 구간을 다시 처리해야 끝납니다. 그 전에는 새 파일을 올리지 마세요."
          : "이 화면을 닫아도 서버 처리는 계속됩니다. 완료 전에는 새 파일을 올리지 마세요.", tone: "working", stage, done };
    case "AwaitingReview":
      return { title: "자동 처리 완료 · 담당자 검수 대기", detail: "저장된 결과의 검증을 통과했습니다. AI 진단은 아직 초안입니다.",
        next: "성적표에서 점수와 진단을 확인한 뒤 검수해 주세요.", tone: "success", stage, done };
    case "Completed":
      return { title: "담당자 검수 완료", detail: "이 실행의 검수가 완료됐습니다. PDF·메일 발송·GHR 등록 완료를 뜻하지는 않습니다.",
        next: "성적표와 운영 현황에서 확정된 결과를 확인하세요.", tone: "success", stage, done };
    case "CancelRequested":
      return { title: "취소 진행 중 · 결과 공개 차단", detail: "취소 요청은 저장됐지만 Workflow 중단 요청의 접수 완료는 아직 확인되지 않았습니다.",
        next: "종료 요청이 확인될 때까지 새 업로드는 차단합니다. 오류가 있으면 상세를 확인하세요.", tone: "working", stage, done };
    case "Cancelled":
      if (app) {
        return { title: "현재 요청을 취소했습니다", detail: "앱이 처리를 멈추고 이 요청을 취소로 기록했습니다. 이 요청의 결과 공개는 차단됐고 원본과 이전 정상 결과는 그대로입니다. 다른 화면에서 돌던 처리는 다음 저장 시점에 스스로 멈춥니다.",
          next: restartFromTable ? `${RESTART_FROM_TABLE} 취소된 요청은 이어서 처리할 수 없습니다.`
            : "다시 처리하려면 아래에서 원본을 새로 업로드하세요. 취소된 요청은 이어서 처리할 수 없습니다.", tone: "neutral", stage, done };
      }
      return { title: "현재 요청을 취소했습니다", detail: run.workflowRunId
        ? "Workflow 중단 요청이 접수됐고 이 요청의 결과 공개는 차단됐습니다. 이미 호출된 외부 AI·도구의 종료는 지연될 수 있습니다."
        : claimed
          ? "처리가 시작된 뒤 취소돼 이 요청의 결과 공개는 차단됐습니다. 서버 실행이 실제로 멈췄는지는 이 앱에서 확인할 수 없으니 Power Automate 실행 이력에서 확인하세요."
          : "처리 시작 전에 요청을 취소했습니다. 원본과 처리 이력은 보존했습니다.",
        next: restartFromTable ? `${RESTART_FROM_TABLE} 취소된 요청은 재개하지 않습니다.`
          : "다시 처리하려면 아래에서 원본을 새로 업로드하세요. 취소된 요청은 재개하지 않습니다.", tone: "neutral", stage, done };
    case "Failed": {
      const email = run.error.includes("UNMATCHED_EMPLOYEE_EMAIL");
      const authentication = /UserAssertionExpired|TRANSPORT_TOOL_UNAVAILABLE/.test(run.error);
      return { title: email ? "이메일 불일치로 처리가 중단됐습니다" : authentication ? "도구 연결 확인이 필요합니다" : "처리가 중단됐습니다",
        detail: email ? "문항별 성적의 이메일이 응시자·인사 정보와 일치하지 않습니다."
          : authentication ? "원본을 읽는 도구의 인증 또는 연결 문제입니다. 파일 내용 오류와는 다릅니다."
            : "요청이 실패했습니다. 아래 처리 이력과 오류 상세에서 원인을 확인하세요.",
        next: email ? "원본의 이메일을 맞춘 뒤 새로 업로드하세요. 오류 샘플을 올렸다면 예상된 거절 결과입니다."
          : authentication ? "운영자가 도구 연결을 확인한 뒤 새 요청으로 다시 진행해야 합니다."
            : "오류 원인을 해결한 뒤 새 요청으로 진행하세요. 실패한 요청은 자동 재실행하지 않습니다.",
        tone: "error", stage, done };
    }
  }
}

export function elapsedTime(from: string | undefined, to: number) {
  if (!from) return "기록 없음";
  const started = Date.parse(from);
  if (!Number.isFinite(started) || !Number.isFinite(to)) return "기록 확인 필요";
  const seconds = Math.max(0, Math.floor((to - started) / 1000));
  if (seconds < 60) return `${seconds}초`;
  return `${Math.floor(seconds / 60)}분 ${seconds % 60}초`;
}
