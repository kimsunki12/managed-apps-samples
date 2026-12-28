// 화면이 쓰는 테스트 모드 (실행 중 값). 처음 쓰일 때 「관리」 탭 설정을 읽고, 저장 · 목록 쓰기 등 설정을 다시 읽을 때마다 바뀐다 (data/sharepoint.ts loadNoticeRecipients)
import { useEffect, useSyncExternalStore } from "react";
import { noticeModeState, subscribeNoticeMode, type NoticeModeState } from "../domain/noticeMode";
import { loadNoticeRecipients } from "./sharepoint";

let started: Promise<unknown> | null = null;
/** 설정을 다시 읽어 상태를 바꾼다. 읽지 못하면 상태가 error가 된다 (던지지 않는다) */
export function refreshNoticeMode(): Promise<unknown> {
  started = loadNoticeRecipients().catch(() => undefined);
  return started;
}

export function useNoticeMode(): NoticeModeState {
  const state = useSyncExternalStore(subscribeNoticeMode, noticeModeState, noticeModeState);
  useEffect(() => { if (!started) void refreshNoticeMode(); }, []);
  return state;
}
