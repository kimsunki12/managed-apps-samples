// 회차 엑셀(roundWorkbook.ts)에 넣을 분야별 응시자 읽기. 분야 하나는 기존 회차 읽기(loadSnapshot)를 그대로 쓰고,
// 여러 분야는 roundSnapshots.ts로 동시에 4개까지만 읽는다(429 보호 · 회차가 바뀌어 돌아온 결과 막기 · 분야 하나가 실패해도 계속).
// 이미 읽어 둔 분야 결과는 회차 목록의 공개 실행 · 상태와 같을 때만 다시 쓰고, 아니면 새로 읽는다.
// SharePoint를 직접 부르지 않는다: 읽기 함수를 deps로 받아 시험에서는 가짜를 끼운다.
import { loadRoundSnapshots } from "./roundSnapshots.ts";
import type { RoundSnapshotInput } from "../domain/roundGroups";
import type { WorkbookField } from "../domain/roundWorkbook";
import type { BatchRound } from "./store";

export interface WorkbookTarget {
  key: string;
  label: string;
  /** 결과를 담지 않는 이유(처리 중 · 실패 등). 있으면 읽지 않는다 */
  excluded?: string;
}

export interface WorkbookReadDeps<S extends RoundSnapshotInput> {
  batches: readonly BatchRound[];
  /** 이미 읽어 둔 분야 결과(회차 키 → 결과) */
  cached: Readonly<Record<string, S | undefined>>;
  load: (key: string) => Promise<S>;
}

export const WORKBOOK_READ_FAILED = "읽지 못함 · 잠시 뒤 다시 내려받으세요";

export async function readWorkbookFields<S extends RoundSnapshotInput>(
  roundKey: string, targets: readonly WorkbookTarget[], deps: WorkbookReadDeps<S>, onProgress?: (done: number, total: number) => void,
): Promise<WorkbookField[]> {
  const readable = targets.filter(t => !t.excluded);
  const keys = new Set(readable.map(t => t.key));
  const fields = new Map<string, WorkbookField>();
  if (readable.length) {
    const fresh = (key: string): S | undefined => {
      const hit = deps.cached[key];
      const row = deps.batches.find(b => b.id === key);
      return hit && row && hit.batch.activeRunId === row.activeRunId && hit.batch.status === row.status ? hit : undefined;
    };
    let done = 0;
    const label = (key: string) => readable.find(t => t.key === key)?.label ?? key;
    const load = await loadRoundSnapshots<S>(roundKey, {
      listBatches: async () => deps.batches.filter(b => keys.has(b.id)),
      loadSnapshot: key => { const hit = fresh(key); return hit ? Promise.resolve(hit) : deps.load(key); },
    }, { onSettled: () => onProgress?.(++done, readable.length) });
    for (const { member, snapshot } of load.snapshots) {
      fields.set(member.key, { label: label(member.key), people: snapshot.candidates, diagnosticVersions: snapshot.diagnosticVersions });
    }
  }
  return targets.map(t => t.excluded ? { label: t.label, excluded: t.excluded } : fields.get(t.key) ?? { label: t.label, excluded: WORKBOOK_READ_FAILED });
}
