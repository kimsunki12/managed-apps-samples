// 연·차수 묶음 읽기의 실제 연결: 회차 목록(loadBatches)과 회차 하나 읽기(loadSnapshot)를 data/roundSnapshots.ts에 끼운다. 화면 연결 전까지는 아무도 부르지 않는다
import { loadBatches, loadSnapshot, type Snapshot } from "./sharepoint";
import { loadRoundSnapshots, type RoundLoadOptions, type RoundSnapshotLoad } from "./roundSnapshots";
import type { BatchRound } from "./store";

/** `batches`에 이미 읽어 둔 회차 목록을 넘기면 목록을 다시 읽지 않는다 (App의 batches 상태) */
export const loadRoundSnapshotsLive = (roundKey: string, batches?: readonly BatchRound[], options?: RoundLoadOptions): Promise<RoundSnapshotLoad<Snapshot>> =>
  loadRoundSnapshots<Snapshot>(roundKey, { listBatches: batches ? async () => batches : loadBatches, loadSnapshot }, options);
