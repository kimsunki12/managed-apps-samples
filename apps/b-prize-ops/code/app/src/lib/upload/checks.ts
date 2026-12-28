// 검사 결과 공통 형식. 오류 = 저장 막음, 확인 필요 = 고르면 풀림, 경고 = 저장 가능
export type Level = "error" | "confirm" | "warn";

export interface Check {
  code: string;
  level: Level;
  msg: string;
  count: number;
  examples: string[];
  /** 걸린 항목 전체 (화면 [모두 보기]용, CheckResult 에는 안 남김) */
  items?: string[];
  fix?: string;
}

export const check = (code: string, level: Level, msg: string, items: string[] = [], fix?: string): Check => ({
  code, level, msg, count: Math.max(items.length, 1), examples: items.slice(0, 5), items, fix,
});

/** 형식이 예상과 달라 더 읽을 수 없음 */
export class FormatError extends Error {
  code: string;
  constructor(code: string, msg: string) {
    super(msg);
    this.code = code;
  }
}

export const LEVEL_LABEL: Record<Level, string> = { error: "오류", confirm: "확인 필요", warn: "경고" };
export const FIX_FILE = "원본 파일을 고쳐 다시 올려 주세요";

/** MasterUploads.CheckResult 에 남기는 요약 */
export function checkResult(checks: Check[], stats: Record<string, unknown>, confirms: { code: string; items?: unknown[]; value?: string }[] = []) {
  return JSON.stringify({
    v: 1,
    errors: checks.filter((c) => c.level === "error").map((c) => ({ code: c.code, msg: c.msg, count: c.count, examples: c.examples })),
    confirms,
    warnings: checks.filter((c) => c.level === "warn").map((c) => ({ code: c.code, count: c.count, examples: c.examples })),
    stats,
  });
}
