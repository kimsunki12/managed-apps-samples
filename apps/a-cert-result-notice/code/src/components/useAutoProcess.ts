// 자동 처리 스위치의 현재 값을 화면 어디서든 같게 읽는 작은 저장소(J52). 판단과 저장 모양은 domain/autoProcessSwitch.ts
import { useSyncExternalStore } from "react";
import { AUTO_PROCESS_SWITCH_KEY, AUTO_SWITCH_DEFAULT, readSwitch, writeSwitch, type AutoSwitchState } from "../domain/autoProcessSwitch";

function browserStorage(): Storage | null {
  try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; }
}

let current: AutoSwitchState | null = null;
const listeners = new Set<() => void>();

function snapshot(): AutoSwitchState {
  if (!current) current = readSwitch(browserStorage());
  return current;
}

export function setAutoProcess(enabled: boolean): void {
  current = writeSwitch(browserStorage(), enabled, Date.now());
  listeners.forEach(listener => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // 같은 브라우저의 다른 탭에서 바꾼 값도 따라간다
  const onStorage = (event: StorageEvent) => {
    if (event.key !== AUTO_PROCESS_SWITCH_KEY) return;
    current = readSwitch(browserStorage());
    listener();
  };
  if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}

export function useAutoProcess(): AutoSwitchState {
  return useSyncExternalStore(subscribe, snapshot, () => AUTO_SWITCH_DEFAULT);
}
