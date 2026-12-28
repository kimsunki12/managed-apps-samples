// 같은 키의 읽기를 하나로 합친다: 읽는 중이면 그 읽기를 함께 기다리고, 끝난 결과는 keep이 참일 때만 ttlMs 동안 다시 쓴다.
// 연 · 차수 묶음 화면은 분야 회차마다 loadSnapshot을 부르는데, 그때마다 같은 전년도 결과를 따로 읽으면 분야 수만큼 읽기가 늘어난다(429 위험). 실패한 읽기는 기억하지 않는다
export function createSharedRead<K, V>(read: (key: K) => Promise<V>, options: { ttlMs: number; now?: () => number; keep?: (value: V) => boolean }): (key: K) => Promise<V> {
  const clock = options.now ?? Date.now;
  const entries = new Map<K, { promise: Promise<V>; settled: boolean; keep: boolean; at: number }>();
  return key => {
    const found = entries.get(key);
    if (found && (!found.settled || (found.keep && clock() - found.at < options.ttlMs))) return found.promise;
    const entry = { promise: undefined as unknown as Promise<V>, settled: false, keep: false, at: 0 };
    entry.promise = read(key).then(
      value => { entry.settled = true; entry.keep = options.keep ? options.keep(value) : true; entry.at = clock(); return value; },
      error => { if (entries.get(key) === entry) entries.delete(key); throw error; },
    );
    entries.set(key, entry);
    return entry.promise;
  };
}
