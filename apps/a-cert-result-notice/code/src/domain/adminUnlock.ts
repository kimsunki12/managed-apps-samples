// 「관리」 탭의 「관리 기능」 잠금 (J44, J49). 이 코드는 화면에서 실수로 회차를 지우지 않게 하는 용도이지 보안 장치가 아니다
// (코드는 화면 코드에 그대로 들어 있어 누구나 볼 수 있다). 코드 값은 이 파일의 상수 한 곳에만 둔다.
// 활성 상태는 브라우저 탭 세션(sessionStorage) 동안만 유지하고 영구 저장하지 않는다.

export const ADMIN_CODE = "cjcj";
export const ADMIN_UNLOCK_KEY = "contoso.adminTools.unlocked";
export const WRONG_CODE_MESSAGE = "코드가 맞지 않습니다. 다시 입력해 주세요.";

export type AdminStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function codeMatches(input: string): boolean {
  return input === ADMIN_CODE;
}

/** 이 탭에서 이미 활성화했는지. 저장소를 못 읽으면 잠긴 것으로 본다 */
export function readUnlocked(storage: AdminStorage | null | undefined): boolean {
  try { return storage?.getItem(ADMIN_UNLOCK_KEY) === "1"; } catch { return false; }
}

/** 코드가 맞으면 활성화하고(저장소를 못 써도 이 화면 안에서는 활성) 아니면 잠금 그대로 둔다 */
export function tryUnlock(input: string, storage: AdminStorage | null | undefined): { unlocked: boolean; message: string } {
  if (!codeMatches(input)) return { unlocked: false, message: WRONG_CODE_MESSAGE };
  try { storage?.setItem(ADMIN_UNLOCK_KEY, "1"); } catch { /* 저장이 막혀도 이 화면에서는 활성 */ }
  return { unlocked: true, message: "" };
}

export function lock(storage: AdminStorage | null | undefined): void {
  try { storage?.removeItem(ADMIN_UNLOCK_KEY); } catch { /* 저장소를 못 써도 화면은 잠근다 */ }
}

export function tabStorage(): AdminStorage | null {
  try { return typeof window === "undefined" ? null : window.sessionStorage; } catch { return null; }
}
