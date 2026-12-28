// 「자동 처리」 켬 · 끔 스위치(J52). 코드 상수 AUTO_PROCESS_ENABLED(꺼짐)는 기본값이고, 화면에서 바꾼 값은 이 브라우저의 저장소(localStorage)에만 둔다.
// 서버의 목록 · 흐름 · Agent에는 아무것도 쓰지 않으므로 다른 브라우저 · 다른 PC와 공유되지 않는다. 켜는 것은 「관리」 탭의 코드 입력 뒤에서만 할 수 있다(화면 규칙, 판단은 이 파일이 아니다).
// 켠 시각(since)을 함께 남긴다. 그 시각 이전에 이미 도착해 있던 원본은 자동 시작 대상이 아니다(켜자마자 묵은 원본이 한꺼번에 시작되는 일을 막는다).
import { AUTO_PROCESS_ENABLED } from "./intakeStart.ts";

export const AUTO_PROCESS_SWITCH_KEY = "contoso.autoProcess.switch";

export interface AutoSwitchState {
  enabled: boolean;
  /** 켠 시각(밀리초). 꺼짐이면 null */
  since: number | null;
}

export type SwitchStorage = Pick<Storage, "getItem" | "setItem">;

export const AUTO_SWITCH_DEFAULT: AutoSwitchState = { enabled: AUTO_PROCESS_ENABLED, since: null };

/** 켜기 전에 보여 주는 확인 문구 */
export const AUTO_ON_CONFIRM = "켜면 새 원본이 감지될 때 사람의 확인 없이 처리가 시작됩니다. 메일 발송은 켜도 자동으로 보내지 않고 기존처럼 승인 뒤에 보냅니다. 켜시겠습니까?";
/** 켜져 있는 동안 화면에 한 줄로 보이는 한계 안내 */
export const AUTO_LIMIT_NOTE = "자동 처리는 이 앱을 열어 두고 이 탭이 보이는 동안에만 새 원본을 확인합니다. 앱이 닫혀 있는 동안에는 돌지 않습니다.";

export function autoSwitchLabel(state: AutoSwitchState): string {
  return state.enabled ? "자동 처리 켜짐" : "자동 처리 꺼짐";
}

/** 저장된 글자를 읽는다. 켜짐이어도 켠 시각이 올바르지 않으면 꺼짐으로 본다 */
export function parseSwitch(raw: string | null | undefined): AutoSwitchState {
  if (!raw) return AUTO_SWITCH_DEFAULT;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object") return AUTO_SWITCH_DEFAULT;
    const { enabled, since } = value as { enabled?: unknown; since?: unknown };
    if (enabled === true && typeof since === "number" && Number.isFinite(since) && since > 0) return { enabled: true, since };
    if (enabled === false) return { enabled: false, since: null };
    return AUTO_SWITCH_DEFAULT;
  } catch { return AUTO_SWITCH_DEFAULT; }
}

export function readSwitch(storage: Pick<Storage, "getItem"> | null | undefined): AutoSwitchState {
  try { return parseSwitch(storage?.getItem(AUTO_PROCESS_SWITCH_KEY)); } catch { return AUTO_SWITCH_DEFAULT; }
}

/** 저장소를 못 써도 이 화면 안에서는 값이 바뀌도록 새 상태를 돌려준다 */
export function writeSwitch(storage: SwitchStorage | null | undefined, enabled: boolean, nowMs: number): AutoSwitchState {
  const state: AutoSwitchState = enabled ? { enabled: true, since: nowMs } : { enabled: false, since: null };
  try { storage?.setItem(AUTO_PROCESS_SWITCH_KEY, JSON.stringify(state)); } catch { /* 저장이 막혀도 이 화면 안에서는 바뀐다 */ }
  return state;
}
