// ① 회차 카드가 어느 회차를 읽을지 정한다(그리기 없음 · 시험 가능, J99).
// 화면을 열 때는 회차 이름만 읽고(SharePoint 요청 3번), 사람이 고른 회차 · 방금 올린 회차 · 이 탭이 처리를 시작하는 회차만 그 안의 파일과 분야 상태를 읽는다.
// 고객 담당자(Contoso, 2026-11-19): 「화면오픈 시 전체회차 데이터를 읽어서 … 리퀘스트가 많아서 429 … 회차 단위로 조회를 끊어서」
import { SOURCE_ROOT } from "../../engine/store/paths.ts";
import { isBatchKey } from "../../domain/intakeKeys.ts";

/** 자동으로 다시 읽을 회차: 펼친 회차와 이 탭이 처리를 시작하는 중인 회차뿐이다. 지금 회차 목록에 없는 키는 읽지 않는다 */
export function roundsToPoll(listed: readonly string[], open: string | null, busy: string | null): string[] {
  return [...new Set([open, busy])].filter((key): key is string => !!key && listed.includes(key));
}

/** 화면을 열 때 펼칠 회차. 이 페이지에서 마지막으로 펼쳤던 회차가 목록에 아직 있으면 그것, 아니면 아무것도 펼치지 않는다(사용자가 고른다) */
export function initialRound(listed: readonly string[], remembered: string | null): string | null {
  return remembered && listed.includes(remembered) ? remembered : null;
}

/** 올리기 결과에서 파일이 실제로 들어간 회차(최근 회차가 앞). 원천 바로 아래(회차를 모름) · 실패 · 거부는 뺀다 */
export function uploadedRounds(items: readonly { folder: string; outcome: string }[]): string[] {
  const keys = new Set<string>();
  for (const item of items) {
    if (item.outcome !== "written" && item.outcome !== "reused") continue;
    const [root, round] = item.folder.split("/");
    if (root === SOURCE_ROOT && round && isBatchKey(round)) keys.add(round);
  }
  return [...keys].sort((a, b) => b.localeCompare(a));
}

/** 올린 뒤 펼칠 회차: 방금 올린 회차 가운데 가장 최근 것. 올린 회차가 없으면(정리 · 회차를 모름) 펼친 회차를 그대로 둔다 */
export function focusRound(rounds: readonly string[] | undefined, open: string | null): string | null {
  return rounds?.[0] ?? open;
}
