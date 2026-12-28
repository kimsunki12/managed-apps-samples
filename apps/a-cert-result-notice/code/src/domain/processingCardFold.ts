// 다른 탭(검수 · 메일 발송 · 결과 대시보드 · 관리) 맨 위에 붙는 처리 상태 카드의 접기 · 펼치기(J86, Contoso 11/10 「토글처럼 열었다 닫았다」).
// 「처리 현황」 탭 안의 카드는 접지 않는다. 기본은 접힘이고, 사용자가 고른 값은 이 브라우저의 저장소(localStorage)에만 둔다.
// 조치가 필요한 상태(foldBlocker)면 저장된 값과 관계없이 펼쳐 보이고 접기 단추를 두지 않는다. 그동안 저장된 값은 바꾸지 않는다.
import type { AppRunTone } from "../data/appRunProgress.ts";

export const PROCESSING_CARD_FOLD_KEY = "contoso.processingCard.folded";
export const PROCESSING_CARD_FOLD_DEFAULT = true;

export type FoldStorage = Pick<Storage, "getItem" | "setItem">;

/** 저장된 글자 "1"은 접힘, "0"은 펼침. 그 밖(없음 · 깨짐)은 기본값(접힘) */
export function parseFold(raw: string | null | undefined): boolean {
  if (raw === "0") return false;
  if (raw === "1") return true;
  return PROCESSING_CARD_FOLD_DEFAULT;
}

export function readFold(storage: Pick<Storage, "getItem"> | null | undefined): boolean {
  try { return parseFold(storage?.getItem(PROCESSING_CARD_FOLD_KEY)); } catch { return PROCESSING_CARD_FOLD_DEFAULT; }
}

/** 저장소를 못 써도 이 화면 안에서는 바뀌도록 새 값을 돌려준다 */
export function writeFold(storage: FoldStorage | null | undefined, folded: boolean): boolean {
  try { storage?.setItem(PROCESSING_CARD_FOLD_KEY, folded ? "1" : "0"); } catch { /* 저장이 막혀도 이 화면 안에서는 바뀐다 */ }
  return folded;
}

/** 앱 처리 패널(AppRunPanel)에서 사람이 봐야 하는 것 */
export interface AppRunAttention {
  visible: boolean;
  canResume: boolean;
  canCancel: boolean;
  noticeTone: AppRunTone | null;
  actionError: boolean;
  confirmingCancel: boolean;
}

export interface FoldSignals {
  uploading: boolean;
  readError: boolean;
  /** 카드 색. error면 처리 실패 */
  tone: string;
  /** 실패 안내 카드(FailureReason)가 보인다 */
  failure: boolean;
  /** 구간 멈춤 알림이 보인다 */
  chunkWait: boolean;
  appRun: AppRunAttention;
}

/** 이어서 처리 · 취소 단추, 취소 확인 창, 동작 오류, 경고 · 오류 안내 중 하나라도 보이면 참 */
export function appRunNeedsHuman(a: AppRunAttention): boolean {
  if (!a.visible) return false;
  return a.canResume || a.canCancel || a.confirmingCancel || a.actionError || a.noticeTone === "error" || a.noticeTone === "warn";
}

/** 접어 두면 안 되는 까닭(카드에 그대로 보인다). null이면 사용자가 고른 대로 접는다 */
export function foldBlocker(s: FoldSignals): string | null {
  if (s.uploading) return "파일 업로드 중";
  if (s.readError) return "조회 오류";
  if (s.chunkWait) return "구간 멈춤";
  if (s.failure || s.tone === "error") return "처리 실패";
  if (appRunNeedsHuman(s.appRun)) return "앱 처리 확인 필요";
  return null;
}
