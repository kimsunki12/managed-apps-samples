// 연·차수 묶음 읽기: 「2220-1」 한 묶음에 속한 분야 회차(2220-1-PM · 2220-1-SW_BA …)를 각각 loadSnapshot으로 읽어 한 목록(합친 사람 · 묶음 상태)으로 돌려준다.
// SharePoint를 직접 부르지 않는다 — 회차 목록 읽기와 회차 하나 읽기를 deps로 받아서 시험에서는 가짜를 끼운다(roundDelete.ts · roundDeleteLive.ts와 같은 모양). 실제 연결은 roundSnapshotsLive.ts
//
// 읽기 규칙
//   - 분야 회차를 한꺼번에 무제한으로 읽지 않는다: 동시에 CONCURRENCY개까지만(분야가 최대 27개고 App은 5초마다 다시 읽는다 — 429 위험).
//     SharePoint 연결 도구는 요청 하나가 약 2초라 4개면 26개 분야 첫 읽기가 1분을 넘는다. 429 · 503은 sendWithRetry가 Retry-After를 지켜 다시 보낸다.
//   - 한 분야가 실패해도 나머지는 그대로 보여 준다: failures에 분야 · 사유를 남기고 partial(일부만 불러옴)로 알린다. 실패한 분야의 사람은 목록에 없으니 화면은 「N명 중 일부」임을 보여야 한다.
//   - SnapshotMovedError(읽는 동안 실행이 바뀜)는 loadSnapshot이 이미 재시도한 뒤의 결과라 moved로만 구분해 알린다 — 다음 읽기에서 풀린다.
//   - 회차 목록(listBatches) 읽기 실패 · 묶음이 목록에 없음은 던진다: 보여 줄 것이 없다.
import { SnapshotMovedError } from "../domain/snapshotRetry.ts";
import {
  REVIEW_BLOCK_MESSAGE, findRoundGroup, groupBatchesByRound, mergeRoundPeople, reviewBlockOf, summarizeRoundStatus,
  type ReviewBlockReason, type RoundDuplicate, type RoundGroup, type RoundGroupMember, type RoundPerson, type RoundSnapshotInput, type RoundStatusSummary,
} from "../domain/roundGroups.ts";
import type { ReviewReason } from "./reviewPolicy";
import type { BatchRound } from "./store";

export const ROUND_LOAD_CONCURRENCY = 6;

export interface RoundSnapshotDeps<S extends RoundSnapshotInput = RoundSnapshotInput> {
  /** 회차 목록(CONTOSO_Batches). 이미 읽어 둔 목록이 있으면 `async () => batches`로 넘겨 다시 읽지 않는다 */
  listBatches: () => Promise<readonly BatchRound[]>;
  /** 회차 하나의 상태 읽기 (sharepoint.ts loadSnapshot) */
  loadSnapshot: (batchKey: string) => Promise<S>;
}

export interface RoundLoadOptions<S = unknown> {
  /** 동시에 읽는 분야 회차 수. 기본 4 */
  concurrency?: number;
  /** 읽는 순서(작을수록 먼저). 돌려주는 목록은 이 순서와 무관하게 묶음 안 분야 순서다 */
  order?: (member: RoundGroupMember) => number;
  /** 분야 하나를 읽을 때마다 바로 알린다(전부 끝나기를 기다리지 않고 화면에 넣을 수 있게) */
  onSettled?: (member: RoundGroupMember, outcome: { snapshot: S } | { failure: RoundSnapshotFailure }) => void;
}

export interface RoundMemberSnapshot<S> { member: RoundGroupMember; snapshot: S }

/** 묶음의 분야 회차 하나의 지금 상태. 읽은 회차는 방금 읽은 값, 읽지 못한 회차는 목록(catalog)의 값이다.
 *  화면은 이것으로 분야마다 검수 가능 · 막힘(blockReason)을 판단한다 — 합친 행에도 같은 값이 ownerWritable · ownerBlockReason으로 붙어 있다 */
export interface RoundMemberState {
  batchKey: string;
  field: string | null;
  label: string;
  online: boolean;
  status: string;
  activeRunId: string | null;
  pendingRunId: string | null;
  loaded: boolean;
  /** 읽은 회차이고 검수 · 저장할 수 있다 */
  reviewable: boolean;
  blockReason: ReviewBlockReason | null;
  blockMessage: string | null;
  /** 읽은 사람 수 (읽지 못했으면 0) */
  people: number;
}

export interface RoundSnapshotFailure {
  batchKey: string;
  field: string | null;
  label: string;
  message: string;
  /** 읽는 동안 실행이 바뀌어 끝내 맞추지 못한 경우. 오류가 아니라 일시 불일치라서 다음 읽기에서 풀린다 */
  moved: boolean;
  error: unknown;
}

/** 직전년도 결과를 읽지 못한 사유(Snapshot.previousYearWarnings). 분야 회차마다 같은 문구가 나오므로 같은 문구는 한 줄로 묶고 어느 회차에서 나왔는지 단다 */
export interface RoundLoadWarning { message: string; batchKeys: string[] }

export interface RoundSnapshotLoad<S extends RoundSnapshotInput = RoundSnapshotInput> {
  roundKey: string;
  group: RoundGroup;
  /** 방금 읽은 회차 상태로 다시 센 묶음 상태. 읽지 못한 분야는 목록(catalog)에 있던 상태를 쓴다 */
  status: RoundStatusSummary;
  /** 읽은 분야 회차 (묶음 안 분야 순서. 읽기가 끝난 순서와 무관하다) */
  snapshots: RoundMemberSnapshot<S>[];
  /** 묶음의 모든 분야 회차 상태 (읽은 것 · 못 읽은 것 모두, 묶음 안 분야 순서) */
  members: RoundMemberState[];
  failures: RoundSnapshotFailure[];
  /** 모든 분야 회차를 읽었다 */
  complete: boolean;
  /** 일부만 읽었다 (읽은 것 ≥ 1, 못 읽은 것 ≥ 1) */
  partial: boolean;
  /** 하나도 읽지 못했다 */
  failedAll: boolean;
  /** 읽은 분야 회차의 사람을 합친 목록(RoundPerson). 읽지 못한 분야의 사람은 없다 */
  people: RoundPerson[];
  /** rowKey → 사람 행 · 진단 버전 · 검수 사유 (domain/roundGroups.ts RoundPeople와 같다) */
  byRowKey: ReadonlyMap<string, RoundPerson>;
  diagnosticVersions: Record<string, string>;
  reviewReasons: Record<string, ReviewReason[]>;
  duplicates: RoundDuplicate[];
  warnings: RoundLoadWarning[];
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function limitOf(concurrency: number | undefined): number {
  return typeof concurrency === "number" && Number.isFinite(concurrency) && concurrency >= 1 ? Math.floor(concurrency) : ROUND_LOAD_CONCURRENCY;
}

/** items를 limit개씩 동시에 처리하고, 결과는 items 순서로 돌려준다 (하나가 실패해도 나머지는 계속). queue는 처리할 순서(인덱스) */
async function settleLimited<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>, queue: readonly number[], onSettled?: (index: number, result: PromiseSettledResult<R>) => void): Promise<PromiseSettledResult<R>[]> {
  const results = new Array<PromiseSettledResult<R>>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < queue.length) {
      const index = queue[next++];
      try { results[index] = { status: "fulfilled", value: await work(items[index]) }; }
      catch (reason) { results[index] = { status: "rejected", reason }; }
      onSettled?.(index, results[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export async function loadRoundSnapshots<S extends RoundSnapshotInput = RoundSnapshotInput>(
  roundKey: string, deps: RoundSnapshotDeps<S>, options: RoundLoadOptions<S> = {},
): Promise<RoundSnapshotLoad<S>> {
  const group = findRoundGroup(groupBatchesByRound(await deps.listBatches()), roundKey);
  if (!group) throw new Error(`시행 회차 ${roundKey}에 해당하는 회차가 목록에 없습니다.`);

  const failureOf = (member: RoundGroupMember, reason: unknown): RoundSnapshotFailure =>
    ({ batchKey: member.key, field: member.field, label: member.label, message: messageOf(reason), moved: reason instanceof SnapshotMovedError, error: reason });
  const indexes = group.members.map((_, index) => index);
  const order = options.order;
  const queue = order ? indexes.map(i => [order(group.members[i]), i] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(([, i]) => i) : indexes;
  const onSettled = options.onSettled;
  const settled = await settleLimited(group.members, limitOf(options.concurrency), async member => {
    const snapshot = await deps.loadSnapshot(member.key);
    if (snapshot.batch.id !== member.key) throw new Error(`회차 ${member.key}를 읽었는데 다른 회차(${snapshot.batch.id})가 돌아왔습니다.`);
    return snapshot;
  }, queue, onSettled && ((index, result) => {
    const member = group.members[index];
    onSettled(member, result.status === "fulfilled" ? { snapshot: result.value } : { failure: failureOf(member, result.reason) });
  }));

  const snapshots: RoundMemberSnapshot<S>[] = [];
  const failures: RoundSnapshotFailure[] = [];
  group.members.forEach((member, index) => {
    const result = settled[index];
    if (result.status === "fulfilled") snapshots.push({ member, snapshot: result.value });
    else failures.push(failureOf(member, result.reason));
  });

  const merged = mergeRoundPeople(snapshots.map(s => s.snapshot));
  const loaded = new Map(snapshots.map(s => [s.member.key, s.snapshot] as const));
  const status = summarizeRoundStatus(group.members.map(m => loaded.get(m.key)?.batch.status ?? m.status));
  const members: RoundMemberState[] = group.members.map(member => {
    const snapshot = loaded.get(member.key);
    const block: ReviewBlockReason | null = snapshot ? reviewBlockOf(snapshot) : "NOT_LOADED";
    return {
      batchKey: member.key, field: member.field, label: member.label, online: member.online,
      status: snapshot?.batch.status ?? member.status,
      activeRunId: snapshot ? snapshot.batch.activeRunId ?? null : member.activeRunId,
      pendingRunId: snapshot ? snapshot.batch.pendingRunId ?? null : member.pendingRunId,
      loaded: !!snapshot, reviewable: block === null, blockReason: block, blockMessage: block ? REVIEW_BLOCK_MESSAGE[block] : null,
      people: snapshot?.candidates.length ?? 0,
    };
  });

  const byMessage = new Map<string, string[]>();
  for (const { member, snapshot } of snapshots) {
    for (const message of (snapshot as { previousYearWarnings?: string[] }).previousYearWarnings ?? []) {
      const keys = byMessage.get(message);
      if (keys) keys.push(member.key); else byMessage.set(message, [member.key]);
    }
  }

  return {
    roundKey, group, status, snapshots, members, failures,
    complete: failures.length === 0, partial: snapshots.length > 0 && failures.length > 0, failedAll: snapshots.length === 0,
    people: merged.people, byRowKey: merged.byRowKey, diagnosticVersions: merged.diagnosticVersions, reviewReasons: merged.reviewReasons, duplicates: merged.duplicates,
    warnings: [...byMessage.entries()].map(([message, batchKeys]) => ({ message, batchKeys })),
  };
}
