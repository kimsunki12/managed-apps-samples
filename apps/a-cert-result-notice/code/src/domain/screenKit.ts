// 업로드 · 정리 화면이 함께 쓰는 작은 도구. 화면 상태를 담는 저장소(React의 useSyncExternalStore가 그대로 읽는다)와 표시용 글자 만들기.
// 상태는 바꿀 때마다 새 객체로 교체해 「바뀌지 않았으면 같은 객체」라는 useSyncExternalStore의 조건을 지킨다.

export interface ScreenStore<T> {
  get(): T;
  set(patch: Partial<T>): void;
  subscribe(listener: () => void): () => void;
}

export function createScreenStore<T extends object>(initial: T): ScreenStore<T> {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set(patch) {
      state = { ...state, ...patch };
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

/** 파일 크기를 사람이 읽는 글자로(올리기 한도가 10,000,000바이트라 1000 단위를 쓴다) */
export function formatBytes(size: number): string {
  if (size < 1_000) return `${size}B`;
  if (size < 1_000_000) return `${(size / 1_000).toFixed(size < 10_000 ? 1 : 0)}KB`;
  return `${(size / 1_000_000).toFixed(1)}MB`;
}

export const formatSeconds = (ms: number): string => `${Math.max(1, Math.ceil(ms / 1000))}초`;

export const errorMessage = (error: unknown): string => error instanceof Error ? error.message : String(error);
