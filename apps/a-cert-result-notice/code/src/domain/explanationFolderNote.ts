// 해설지 폴더에서 링크(조직 내 보기 공유 링크)를 채운 결과를 화면에 보일 한 줄로 요약한다 (순수 함수)
export interface FolderSyncNote {
  /** 이번에 넣거나 바꾼 링크 수 */
  filled: number;
  /** 이미 링크가 있어 그대로 둔 분야 수 (예전에 채운 같은 파일의 공유 링크일 수도 있어 한 줄 문구에는 넣지 않는다) */
  kept: number;
  /** 파일명 규칙에 맞지 않아 「매칭 안 됨」인 파일 수 (폴더 밖이라 거른 것 포함) */
  unmatched: number;
  /** 한 분야에 파일이 여럿인데 아직 사람이 고르지 않아 링크가 없는 분야 수 */
  ambiguous: number;
  ambiguousFields: string[];
  failed: number;
  folderMissing: boolean;
  /** 폴더를 읽지 못한 이유. 있으면 나머지는 모두 0이다 */
  error?: string;
}

interface SyncLike {
  created: number; updated: number; folderMissing: boolean;
  rows: readonly { change: string }[];
  scan: { unmatched: readonly unknown[] };
  unresolved: readonly string[];
  rejected: readonly unknown[];
  failed: readonly unknown[];
}

export function summarizeFolderSync(result: SyncLike | null, error?: string): FolderSyncNote {
  if (!result) return { filled: 0, kept: 0, unmatched: 0, ambiguous: 0, ambiguousFields: [], failed: 0, folderMissing: false, error: error ?? "해설지 폴더를 읽지 못했습니다" };
  return {
    filled: result.created + result.updated,
    kept: result.rows.filter((r) => r.change === "kept").length,
    unmatched: result.scan.unmatched.length + result.rejected.length,
    ambiguous: result.unresolved.length,
    ambiguousFields: [...result.unresolved],
    failed: result.failed.length,
    folderMissing: result.folderMissing,
  };
}

/** 한 줄 문구. 알릴 것이 없으면 빈 문자열 (폴더에 파일이 없고 폴더 자체도 있는 정상 상태) */
export function folderSyncText(n: FolderSyncNote): string {
  if (n.error) return ` · 해설지 폴더를 읽지 못해 있는 링크로 썼습니다 (${n.error})`;
  if (n.folderMissing) return " · 해설지 폴더가 없어 링크를 채우지 않았습니다";
  const parts: string[] = [];
  if (n.filled) parts.push(`폴더에서 링크 ${n.filled}건 채움`);
  if (n.ambiguous) parts.push(`파일이 여러 개라 채우지 않음: ${n.ambiguousFields.join(", ")} (파일을 고르면 그 파일의 공유 링크가 다음 쓰기부터 들어갑니다)`);
  if (n.unmatched) parts.push(`매칭 안 됨 ${n.unmatched}개`);
  if (n.failed) parts.push(`저장 실패 ${n.failed}건`);
  return parts.length ? ` · 해설지 ${parts.join(" · ")}` : "";
}
