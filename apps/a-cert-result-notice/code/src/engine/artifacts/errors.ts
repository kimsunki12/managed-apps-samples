// 정본 chunk_format.ChunkError·check와 같다. code는 흐름·화면이 그대로 쓰는 오류 코드(PLAN_ORDER_MISMATCH, INDEX_INCONSISTENT 등)다.

export class ChunkError extends Error {
  code: string;
  /** CHUNKS_INCOMPLETE일 때 아직 meta가 없는 구간 번호 */
  missing?: number[];

  constructor(code: string, detail: string, missing?: number[]) {
    super(detail);
    this.name = "ChunkError";
    this.code = code;
    if (missing) this.missing = missing;
  }
}

export function check(condition: unknown, code: string, detail: string): asserts condition {
  if (!condition) throw new ChunkError(code, detail);
}
