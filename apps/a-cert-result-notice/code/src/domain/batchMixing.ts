// 같은 연도·차수에 옛 일반 회차(2201-1)와 분야 회차(2201-1-PM)가 섞이는 것을 막는 판단. 읽기는 호출하는 쪽(data/sharepoint.ts createBatch)이 하고, 여기는 순수 판단만 둔다.
// 섞이면 안내 코드 접두사가 겹쳐 분야 회차가 옛 회차의 분야 안내로 읽힌다. 실행·결과가 전혀 없는 빈 일반 회차는 읽힐 안내가 없어 충돌이 아니다.

export interface BatchRowLike {
  Title?: unknown; Status?: unknown; ActiveRunId?: unknown; PendingRunId?: unknown;
}

export interface MixingReads {
  /** Title이 일반 키(2201-1)와 같은 회차 행 */
  bareRows: () => Promise<BatchRowLike[]>;
  /** Title이 「일반 키-」로 시작하는 회차 행(분야 회차) */
  fieldRows: () => Promise<BatchRowLike[]>;
  /** 그 회차(BatchKey)의 Run 행 수 */
  runCount: (batchKey: string) => Promise<number>;
}

const title = (row: BatchRowLike): string => typeof row.Title === "string" ? row.Title : "";
const filled = (value: unknown): boolean => typeof value === "string" && value !== "";

/** 행만 보고 알 수 있는 부분: 상태가 Empty이고 공개·대기 실행이 없다. Run 행이 없는지는 runCount로 따로 확인한다 */
export function looksUnused(row: BatchRowLike): boolean {
  return row.Status === "Empty" && !filled(row.ActiveRunId) && !filled(row.PendingRunId);
}

/**
 * 새 회차를 만들 때 섞임으로 막아야 하는 기존 회차의 키 목록(빈 배열이면 만들어도 된다).
 * - 분야 회차를 만들 때: 같은 일반 회차가 있어도 Empty이고 Run·공개 결과가 전혀 없으면 무시한다. 하나라도 있으면 막는다.
 * - 일반 회차를 만들 때: 같은 연도·차수의 분야 회차가 하나라도 있으면 막는다(분야 회차는 앱이 처리를 시작하며 만들므로 비어 있어도 그대로 막는다).
 */
export async function mixingConflicts(bare: string, forField: boolean, reads: MixingReads): Promise<string[]> {
  if (!forField) return (await reads.fieldRows()).map(title).filter(key => key.startsWith(`${bare}-`));
  const blocking: string[] = [];
  for (const row of await reads.bareRows()) {
    const key = title(row);
    if (looksUnused(row) && await reads.runCount(key) === 0) continue;
    blocking.push(key);
  }
  return blocking;
}

export function mixingMessage(forField: boolean, conflicts: string[]): string {
  const list = conflicts.join(", ");
  return forField
    ? `같은 연도·차수에 옛 방식 회차와 분야별 회차를 섞어 만들 수 없습니다. 실행이나 결과가 있는 회차(${list})가 이미 있습니다.`
    : `같은 연도·차수에 옛 방식 회차와 분야별 회차를 섞어 만들 수 없습니다. 분야별 회차(${list})가 이미 있습니다.`;
}
