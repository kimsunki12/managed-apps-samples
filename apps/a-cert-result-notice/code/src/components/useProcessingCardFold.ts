// 위에 붙는 처리 상태 카드의 접힘 값을 탭을 옮기거나 새로고침해도 같게 읽는 작은 저장소(J86). 판단과 저장 모양은 domain/processingCardFold.ts
import { useSyncExternalStore } from "react";
import { PROCESSING_CARD_FOLD_KEY, readFold, writeFold } from "../domain/processingCardFold";

function browserStorage(): Storage | null {
  try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; }
}

let current: boolean | null = null;
const listeners = new Set<() => void>();

function snapshot(): boolean {
  if (current === null) current = readFold(browserStorage());
  return current;
}

export function setProcessingCardFolded(folded: boolean): void {
  current = writeFold(browserStorage(), folded);
  listeners.forEach(listener => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // 같은 브라우저의 다른 탭에서 바꾼 값도 따라간다
  const onStorage = (event: StorageEvent) => {
    if (event.key !== PROCESSING_CARD_FOLD_KEY) return;
    current = readFold(browserStorage());
    listener();
  };
  if (typeof window !== "undefined" && window.addEventListener) window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    if (typeof window !== "undefined" && window.removeEventListener) window.removeEventListener("storage", onStorage);
  };
}

/** 접힘이면 참. 브라우저 앱이라 서버 렌더링 값도 저장소에서 읽는다 */
export function useProcessingCardFolded(): boolean {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
