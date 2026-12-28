// 화면이 쓰는 판정 예외(직무변경) 설정 (실행 중 값). 처음 쓰일 때 「관리」 탭 설정을 읽고, 저장할 때마다 다시 읽는다 (data/sharepoint.ts loadJudgingExceptions)
// 결과지 PDF처럼 화면 밖에서 판정할 때는 ensureJudgingSettings()를 기다린 뒤 만든다
import { useEffect, useSyncExternalStore } from "react";
import { judgingSettingsState, subscribeJudgingSettings, type JudgingSettingsState } from "../domain/judgingExceptions";
import { loadJudgingExceptions } from "./sharepoint";

let started: Promise<unknown> | null = null;
/** 설정을 다시 읽어 상태를 바꾼다. 읽지 못하면 상태가 error가 된다 (던지지 않는다) */
export function refreshJudgingSettings(): Promise<unknown> {
  started = loadJudgingExceptions().catch(() => undefined);
  return started;
}
/** 아직 읽지 않았으면 읽고, 읽는 중이면 끝날 때까지 기다린다. 이미 읽었으면 바로 끝난다 */
export function ensureJudgingSettings(): Promise<unknown> {
  return started ?? refreshJudgingSettings();
}

export function useJudgingSettings(): JudgingSettingsState {
  const state = useSyncExternalStore(subscribeJudgingSettings, judgingSettingsState, judgingSettingsState);
  useEffect(() => { if (!started) void refreshJudgingSettings(); }, []);
  return state;
}
