// 결과지 PDF 폴더 규칙(J84): 결과지/<연도-차수>/<분야 폴더>/<사람>/<runId>/… 에서 「<연도-차수>/<분야 폴더>」를 만든다.
// 분야 회차(batch) 하나 ↔ 폴더 하나. PDF 저장과 회차 삭제가 이 함수 하나만 쓴다.
import { describeBatchKey } from "./roundGroups.ts";
import { isBatchKey, ONLINE_KEY_SLUG } from "./intakeKeys.ts";
import { fieldFolderName } from "./intakeSort.ts";

export const RESULT_ONLINE_SUFFIX = "_온라인";
export const RESULT_NO_FIELD_FOLDER = "분야 구분 없음";

/** 「2026-2-TA」 → 「2026-2/TA」 · 「2026-2-TA_ON」 → 「2026-2/TA_온라인」 · 「2026-2」 → 「2026-2/분야 구분 없음」. 형식이 아닌 키는 오류 */
export function resultBatchFolder(batchKey: string): string {
  const info = describeBatchKey(batchKey);
  if (!isBatchKey(batchKey) || !info.roundKey) throw new Error(`회차 키 형식이 아닙니다: ${batchKey}`);
  if (!info.slug) return `${info.roundKey}/${RESULT_NO_FIELD_FOLDER}`;
  const base = info.field ? fieldFolderName(info.field) : info.online ? info.slug.slice(0, -ONLINE_KEY_SLUG.length) : info.slug;
  return `${info.roundKey}/${base}${info.online ? RESULT_ONLINE_SUFFIX : ""}`;
}
