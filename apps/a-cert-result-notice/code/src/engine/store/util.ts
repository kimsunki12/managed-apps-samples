// 저장 모듈 공용 도우미: sha256, 동시 실행 상한, 이름 비교 키
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}

/** SharePoint는 이름의 대소문자를 구분하지 않고, macOS에서 온 한글은 NFD일 수 있어 비교는 이 키로 한다 */
export const nameKey = (value: string): string => value.normalize("NFC").toLowerCase();

/** 한 번에 `limit`개까지만 동시에 실행하고, 결과는 입력 순서대로 돌려준다. 하나가 던지면 새 항목을 시작하지 않고 그 오류를 던진다 */
export async function mapLimit<T, R>(items: readonly T[], limit: number, run: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failure: { error: unknown } | null = null;
  const worker = async () => {
    while (!failure) {
      const index = next++;
      if (index >= items.length) return;
      try { results[index] = await run(items[index], index); }
      catch (error) { failure ??= { error }; return; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failure) throw (failure as { error: unknown }).error;
  return results;
}

/** 동시에 `limit`개까지만 일을 시키고 나머지는 들어온 순서대로 기다리게 한다(자리를 비운 쪽이 바로 다음 대기자에게 넘김) */
export function createGate(limit: number): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async task => {
    if (active >= limit) await new Promise<void>(resolve => waiting.push(resolve));
    else active++;
    try { return await task(); }
    finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

export const defaultSleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

export const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error);
