// 화면이 쓰는 원천 쪽 기능을 한곳에 모은다: 지금 원천 구조 읽기 → 올릴 파일 판정 → 올리기 → 원천 루트 정리(한 번 · 주기 반복).
// 저장소는 ResultStore 모양(list · ensureFolder · exists · stat · move · putMany)만 받는다 — SDK를 직접 부르지 않으므로 시험에서는 메모리 저장소를 넣는다.
// 실제 연결은 appProcessing.ts의 appIntake(liveStore를 넣음).
import { createSortLoop, type SortLoop, type SortLoopOptions, type SortLoopTimers } from "./sortLoop.ts";
import { readInbox, sortInbox, type SortOptions, type SortPort, type SortReport } from "./intakeMove.ts";
import { planUpload, uploadFiles, type UploadCandidate, type UploadReport, type UploadStorePort, type UploadVerdict } from "./intakeUpload.ts";

export type IntakeStore = SortPort & UploadStorePort;

export interface InboxSnapshot {
  /** 원천 바로 아래에 있는 파일(아직 정리되지 않은 것) 수 */
  waitingFiles: number;
  rounds: { key: string; fields: string[] }[];
}

export interface AppIntake {
  /** 화면(SourceIntakePanel)이 업로드 · 정리 두뇌를 만들 때 넘기는 저장소. 읽기 전용 참조이며 SortPort · UploadStorePort 밖의 기능(지우기 등)은 이 타입에 없다 */
  readonly store: IntakeStore;
  /** 원천 구조를 읽는다(읽기만) */
  inspect(): Promise<InboxSnapshot>;
  /** 고른 파일이 어디로 가는지 · 올릴 수 있는지 판정한다(읽기만). 같은 이름이 이미 있는지는 올릴 때 저장소가 다시 확인한다 */
  plan(files: readonly UploadCandidate[], now?: Date): Promise<UploadVerdict[]>;
  /** 판정이 `rejected`가 아닌 파일만 올린다(덮어쓰기 없음 · 올린 뒤 되읽어 크기 · 내용 확인) */
  upload(
    verdicts: readonly UploadVerdict[],
    read: (name: string) => Promise<Uint8Array>,
    options?: { concurrency?: number; signal?: AbortSignal; onProgress?(done: number, total: number, name: string): void },
  ): Promise<UploadReport>;
  /** 원천 바로 아래 파일을 회차 · 분야 폴더로 정리한다(지우기 · 덮어쓰기 없음). quietMs: 0이면 조용해지길 기다리지 않는다 */
  sort(options?: SortOptions): Promise<SortReport>;
  /** 정리를 60초마다 되풀이한다(화면이 열려 있는 동안). 같은 탭 안에서 겹쳐 돌지 않는다. 화면을 닫을 때 stop() */
  startSortLoop(handlers?: Pick<SortLoopOptions, "onReport" | "onError" | "onBusy" | "intervalMs" | "canAutoRun"> & { timers?: SortLoopTimers; now?: () => Date }): SortLoop;
}

export function createAppIntake(store: IntakeStore): AppIntake {
  const inspect = async (): Promise<InboxSnapshot> => {
    const { files, rounds } = await readInbox(store);
    return { waitingFiles: files.length, rounds };
  };
  return {
    store,
    inspect,
    async plan(files, now) {
      const { rounds } = await inspect();
      return planUpload(files, { rounds }, now);
    },
    upload: (verdicts, read, options) => uploadFiles(store, verdicts, read, options),
    sort: options => sortInbox(store, options),
    startSortLoop: handlers => createSortLoop({ ...handlers, sort: options => sortInbox(store, options) }),
  };
}
