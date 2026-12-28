// 「자료 올리기」 · 「처리 현황」 화면의 4단계 안내 문구와 판단. 화면(App.tsx)은 이 값을 그리기만 한다.
// 용어: 화면에서는 「원본 파일」 하나로 부른다. SharePoint 폴더 이름 「원천」은 그대로이며 안내에서 한 번만 설명한다.

export const STEP_PROGRESS_ID = "step-progress";

export const UPLOAD_STEPS = {
  upload: {
    no: "①",
    title: "원본 파일 올리기",
    help: "시험 결과 파일(Monito Excel · 문항 Word)과 인사기본사항 · 문항별 핵심스킬 매핑 · 핵심스킬 정의 · 기술인증제 및 기준 정보 통합파일을 한꺼번에 끌어다 놓으세요. 앱이 파일 이름으로 회차 · 분야를 알아 SharePoint 폴더에 알아서 정리해 올립니다.",
  },
  check: {
    no: "②",
    title: "파일이 다 왔는지 확인",
    help: "회차 · 분야마다 필요한 파일이 도착했는지 보여 줍니다. 없는 파일이 있으면 ①에서 더 올리세요.",
  },
  start: {
    no: "③",
    title: "처리 시작",
    help: "처리할 분야를 체크하고 「처리 시작」을 누르면 앱이 변환 · 채점 · 진단 문장 작성을 이어서 합니다. 시작하면 ④로 이동합니다.",
  },
  progress: {
    no: "④",
    title: "진행 · 결과",
    help: "처리 중인 회차의 구간별 진행과 결과입니다. 끝나면 「검수」에서 확인하세요.",
  },
} as const;

/** 「원천」이라는 폴더 이름이 나오는 곳을 위한 한 번의 설명 */
export const FOLDER_TERM_NOTE = "화면에서는 올린 파일을 「원본 파일」이라고 부릅니다. SharePoint에는 「원천」 폴더(원천/회차/분야)에 쌓입니다.";

export const EMPTY_ROUNDS_MESSAGE = "아직 회차가 없습니다. ①에서 원본 파일을 올리면 파일 이름의 연도 · 차수 · 분야로 회차가 만들어집니다. 따로 회차를 만들 필요가 없습니다.";

/** 회차가 하나도 없을 때 「자료 올리기」 밖의 화면(처리 현황 · 검수 · 메일 · 통계)에 대신 보이는 한 줄 */
export const NO_ROUND_MESSAGE = "아직 회차가 없습니다. 「자료 올리기」 탭에서 파일을 올려 주세요.";

export const PREVIEW_PROGRESS_NOTE = "지금은 읽기 전용 샘플을 보고 있습니다. 처리를 시작하면 그 회차로 자동으로 옮겨 이 자리에 진행 상황을 보여 줍니다.";

export interface NoticeBatch { id: string; status: string }

export interface ProcessingNotice {
  count: number;
  keys: string[];
  text: string;
  /** 알림을 눌렀을 때 진행 화면으로 가져갈 회차(지금 보는 회차가 처리 중이면 그 회차, 아니면 첫 번째) */
  target: string;
}

/** 처리 중인 회차가 있으면 맨 위에 한 줄로 알린다. 없으면 null. 회차 이름 규칙이 정해지기 전이라 회차 키(예: 2220-1-PM)로 구분한다 */
export function processingNotice(batches: readonly NoticeBatch[], selectedId = ""): ProcessingNotice | null {
  const keys = batches.filter(batch => batch.status === "Processing").map(batch => batch.id);
  if (!keys.length) return null;
  const target = keys.includes(selectedId) ? selectedId : keys[0];
  return { count: keys.length, keys, target, text: `처리 중인 회차 ${keys.length}건 · ${keys.join(" · ")}` };
}

/** 지금 ④ 진행 화면에서 처리 중인 그 회차 하나만 보고 있다면 같은 내용을 한 줄로 또 알릴 필요가 없다. viewingProgressOf: ④를 보고 있는 회차(다른 화면이면 null) */
export function showProcessingAlert(notice: ProcessingNotice | null, viewingProgressOf: string | null): ProcessingNotice | null {
  if (!notice) return null;
  if (viewingProgressOf !== null && notice.count === 1 && notice.target === viewingProgressOf) return null;
  return notice;
}

/** 회차가 하나도 없고 조회 오류도 없을 때만 빈 화면 안내를 보인다(조회 오류는 따로 알린다) */
export function showEmptyRounds(roundCount: number, catalogError: string): boolean {
  return roundCount === 0 && !catalogError;
}

export interface SortLineState {
  auto: boolean;
  busy: boolean;
  preview: { rows: readonly unknown[] } | null;
  confirm: unknown;
  result: { summary: string; attention: number } | null;
  error: string | null;
  previewError: string | null;
}

/** 원본 파일 자동 정리 카드의 한 줄 상태. attention이면 「자세히」를 자동으로 펼친다 */
export function sortOneLine(state: SortLineState, disabledReason?: string | null): { text: string; attention: boolean } {
  if (disabledReason) return { text: disabledReason, attention: false };
  if (state.error || state.previewError) return { text: "정리 중 문제가 있습니다. 「자세히」에서 확인하세요.", attention: true };
  if (state.confirm) return { text: "정리를 시작할지 확인이 필요합니다. 「자세히」에서 확인하세요.", attention: true };
  if (state.busy) return { text: "정리 중입니다…", attention: false };
  if (state.result && state.result.attention > 0) return { text: `${state.result.summary} 「자세히」에서 확인하세요.`, attention: true };
  const auto = state.auto ? "자동 정리 켜짐" : "자동 정리 꺼짐";
  const waiting = state.preview?.rows.length ?? 0;
  if (waiting > 0) return { text: `정리를 기다리는 파일 ${waiting}개 · ${auto}`, attention: false };
  if (state.result) return { text: `${state.result.summary} · ${auto}`, attention: false };
  return { text: `정리할 파일이 없습니다 · ${auto}`, attention: false };
}
