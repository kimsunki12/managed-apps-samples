// 앱 안에서 SharePoint에 파일을 저장 · 되읽어 검증 · 이어서 하는 모듈의 약속(인터페이스).
// 처리 통합 쪽은 이 파일의 ResultStore만 보고 쓴다. 실제 구현(live.ts)과 메모리 모의(memory.ts)는 같은 약속을 지킨다.
// 설계와 한계: docs/앱_저장_모듈_설계.md

/**
 * 경로는 모두 라이브러리(CONTOSO) 기준 상대 경로다. 앞에 `/`도 사이트 경로(/sites/...)도 붙이지 않는다.
 * 결과 폴더 `<회차키>/<실행ID>`, 원천 폴더 `원천/<연도>-<회차>/<분야>` (규칙은 paths.ts가 기존 코드에서 가져온다)
 */
export type StorePath = string;

export type StoreErrorCode =
  | "PATH_INVALID"          // 경로 모양이 허용되지 않음
  | "INVALID_ARGUMENT"      // 인자가 잘못됨(중복 경로, 해시 불일치 입력 등)
  | "NOT_FOUND"             // 읽을 파일이 없음
  | "EXISTS"                // 덮어쓰기를 허락하지 않았는데 다른 내용의 파일이 이미 있음
  | "WRITE_FAILED"          // 저장 요청이 실패(재시도 횟수를 다 씀)
  | "VERIFY_MISMATCH"       // 저장 직후 되읽은 크기 · sha256이 보낸 것과 다름(Office 파일은 내용 항목이 달라짐 · 온전한 zip이 아님). 재시도 횟수를 다 씀
  | "READ_FAILED"           // 되읽기 · 읽기 요청이 실패
  | "ABORTED"               // 호출자가 중단함(AbortSignal)
  | "RESUME_STATE_INVALID"; // 진행 상태 파일을 읽을 수 없음

export class StoreError extends Error {
  readonly code: StoreErrorCode;
  readonly path: string;
  /** 이 파일에 쓴 시도 횟수(저장 계열 오류만, 아니면 0) */
  readonly attempts: number;
  constructor(code: StoreErrorCode, message: string, path = "", attempts = 0, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "StoreError";
    this.code = code;
    this.path = path;
    this.attempts = attempts;
  }
}

export interface StoreEntry {
  /** 라이브러리 기준 상대 경로 */
  path: StorePath;
  name: string;
  isFolder: boolean;
  /** 파일 크기(byte). 폴더는 0 */
  size: number;
  modified?: string;
}

export interface FileDigest { size: number; sha256: string }

export interface PutOptions {
  /** 같은 이름에 다른 내용이 이미 있을 때 덮어쓸지. 기본 false(EXISTS 오류). 같은 내용이면 어느 쪽이든 다시 쓰지 않고 reused로 돌려준다 */
  overwrite?: boolean;
  /**
   * true면 임시 이름으로 쓰고 되읽어 맞는 것을 확인한 뒤 제 이름으로 바꾼다. 제 이름에는 검증된 내용만 놓인다.
   * 기본은 false(새 파일은 바로 쓰고 되읽는다). 덮어쓰기와 `commitLast` 파일은 항상 true로 쓴다
   */
  atomic?: boolean;
  /** 되읽기 불일치 · 요청 실패 때 다시 시도하는 횟수(처음 시도 제외). 기본은 store 설정(2) */
  retries?: number;
  /** 호출자가 넘긴 sha256. 있으면 bytes에서 계산한 값과 같아야 한다(다르면 INVALID_ARGUMENT) */
  sha256?: string;
  signal?: AbortSignal;
}

/** Office 파일을 라이브러리가 다시 써서 저장본이 보낸 바이트와 달라졌을 때의 기록(내용 항목은 같고, 관계 · 속성 항목이 바뀌거나 항목이 덧붙음) */
export interface PutRewrite {
  sentSize: number;
  sentSha256: string;
  /** 저장본에만 있는 항목 이름 */
  added: string[];
  /** 저장본에서 내용이 달라진 관계 · 속성 · customXml · 레이블 항목 이름 */
  changed: string[];
}

export interface PutResult extends FileDigest {
  path: StorePath;
  /** 쓴 횟수(처음 시도 포함). 이미 같은 내용이 있어 쓰지 않았으면 0 */
  attempts: number;
  /** 이미 있던 다른 내용을 덮어썼는지 */
  replaced: boolean;
  /** 이미 같은 내용이 있어 쓰지 않았는지 */
  reused: boolean;
  ms: number;
  /** 저장된 바이트가 보낸 바이트와 달랐을 때만(Office 파일). size · sha256은 저장된 바이트의 값이다 */
  rewritten?: PutRewrite;
}

export interface PutItem {
  path: StorePath;
  bytes: Uint8Array;
  sha256?: string;
  overwrite?: boolean;
  atomic?: boolean;
}

export interface StoreProgress {
  /** 끝낸 항목 수 / 전체 */
  done: number;
  total: number;
  path: StorePath;
  /** written: 새로 씀, reused: 이미 같은 내용, failed: 실패 */
  outcome: "written" | "reused" | "failed";
}

export interface PutManyOptions {
  /** 이번 호출에서 동시에 올리는 파일 수. 기본은 store 설정(4). store 설정을 넘기면 store 설정으로 줄어든다(저장소 전체의 createFile 동시 수가 그 값을 넘지 않는다) */
  concurrency?: number;
  /** 하나라도 실패하면 새 파일을 시작하지 않는다(이미 올라가는 중인 것은 끝까지 기다림). 기본 true */
  failFast?: boolean;
  retries?: number;
  overwrite?: boolean;
  onProgress?: (progress: StoreProgress) => void;
  signal?: AbortSignal;
}

export interface PutManyOutcome {
  ok: boolean;
  written: PutResult[];
  failed: { path: StorePath; error: StoreError }[];
  /** failFast · 중단 때문에 시작하지 않은 경로 */
  skipped: StorePath[];
}

export const RESUME_SCHEMA = "contoso-store-resume-v1";
export const RESUME_FILE_NAME = "_resume.json";

export interface ResumeFileRecord extends FileDigest { savedAt: string }

/**
 * 결과 폴더의 진행 상태 파일(_resume.json). 참고용이다 — 이어하기의 근거는 늘 저장소를 다시 읽은 결과이고,
 * 이 파일이 있다는 이유로 파일을 믿지 않는다. result-index.json에는 들어가지 않으므로 앱의 결과 읽기는 이 파일을 무시한다.
 */
export interface ResumeState {
  schema: typeof RESUME_SCHEMA;
  /** 저장하려는 파일 목록(이름 · 크기 · sha256)의 지문. 목록이 바뀐 채 이어 하는지 알아본다 */
  planSha256: string;
  expectedCount: number;
  status: "running" | "complete";
  startedAt: string;
  updatedAt: string;
  files: Record<string, ResumeFileRecord>;
  meta?: Record<string, string | number | boolean | null>;
}

export interface ResultStore {
  /** 폴더가 없으면 만든다(상위 폴더 포함, 이미 있으면 그대로). 같은 폴더를 동시에 불러도 한 번만 만든다 */
  ensureFolder(path: StorePath): Promise<void>;
  /**
   * 파일 하나를 저장한다. 저장 직후 되읽어 크기 · sha256이 보낸 것과 같은지 확인하고,
   * 다르거나 실패하면 `retries`번까지 다시 쓴 뒤 StoreError(VERIFY_MISMATCH · WRITE_FAILED)를 던진다. 폴더는 자동으로 만든다.
   * 예외: 이름이 Office 형식(xlsx · docx …)이고 보낸 내용이 zip이면 라이브러리가 올리며 다시 쓰므로(바이트 · 크기가 달라짐)
   * 「보낸 zip의 내용 항목이 저장본에 그대로 있고 저장본이 온전한 zip」인지로 확인한다(ooxml.ts). 이때 돌려주는 size · sha256은 저장된 바이트의 값이고
   * 보낸 값과 다르면 `rewritten`에 보낸 값을 담는다. 그 밖의 파일은 늘 엄격하게(바이트 · sha256 동일) 확인한다.
   */
  putFile(path: StorePath, bytes: Uint8Array, options?: PutOptions): Promise<PutResult>;
  /** 파일 내용. `expect`를 주면 크기 · sha256을 확인한다(다르면 VERIFY_MISMATCH). 없으면 NOT_FOUND */
  getFile(path: StorePath, expect?: Partial<FileDigest>): Promise<Uint8Array>;
  /** 폴더 바로 아래 항목. 폴더가 없으면 빈 배열 */
  list(path: StorePath): Promise<StoreEntry[]>;
  /** 파일이나 폴더가 있는지 */
  exists(path: StorePath): Promise<boolean>;
  /** 파일 · 폴더 정보. 없으면 null */
  stat(path: StorePath): Promise<StoreEntry | null>;
  /** 이름 바꾸기(같은 라이브러리 안). 도착 이름에 파일이 있으면 overwrite가 true일 때만 바꾼다 */
  move(from: StorePath, to: StorePath, options?: { overwrite?: boolean }): Promise<void>;
  /** 파일 지우기(SharePoint 휴지통). 이미 없으면 false */
  remove(path: StorePath): Promise<boolean>;
  /** 여러 파일을 동시 업로드 수를 지켜 올린다. 어떤 파일이 실패해도 던지지 않고 결과(ok · failed · skipped)로 돌려준다 */
  putMany(items: readonly PutItem[], options?: PutManyOptions): Promise<PutManyOutcome>;
  /** 폴더의 진행 상태 파일. 없으면 null, 읽을 수 없으면 RESUME_STATE_INVALID */
  readResumeState(folder: StorePath): Promise<ResumeState | null>;
  /** 진행 상태 파일을 임시 이름으로 쓰고 확정한다(저장 도중 끊겨도 옛 파일이나 새 파일 하나만 보인다) */
  writeResumeState(folder: StorePath, state: ResumeState): Promise<void>;
}

/**
 * 한 번에 한 가지만 하는 낮은 층. SharePoint(커넥터)와 메모리 모의가 이것만 구현하고,
 * 재시도 · 되읽기 검증 · 덮어쓰기 · 이어하기는 store.ts가 이 위에서 한 번만 구현한다.
 * 경로는 모두 StorePath(라이브러리 기준 상대).
 */
export interface StoreTransport {
  /** 폴더 한 단계를 만든다. 이미 있어도 오류가 아니다(상위 폴더는 이미 있다고 본다) */
  createFolder(path: StorePath): Promise<void>;
  /**
   * 파일을 만들고 서버가 알려 주는 크기를 돌려준다. store는 이미 있는 이름에 호출하지 않는다
   * (같은 이름이 있을 때 덮어쓰는지 오류인지는 확인되지 않아 기대지 않는다).
   */
  createFile(folder: StorePath, name: string, bytes: Uint8Array): Promise<{ size: number }>;
  /** 파일 바이트 그대로(UTF-8 글자로 바꾸지 않음). 없으면 StoreError(NOT_FOUND) */
  readFile(path: StorePath): Promise<Uint8Array>;
  statFile(path: StorePath): Promise<StoreEntry | null>;
  statFolder(path: StorePath): Promise<StoreEntry | null>;
  /** 폴더 바로 아래 파일 · 폴더. 폴더가 없으면 빈 배열 */
  list(folder: StorePath): Promise<StoreEntry[]>;
  /** 파일 이름 바꾸기. overwrite가 false인데 도착 이름이 있으면 오류 */
  move(from: StorePath, to: StorePath, overwrite: boolean): Promise<void>;
  /** 파일 지우기. 이미 없으면 false */
  remove(path: StorePath): Promise<boolean>;
}

export interface StoreOptions {
  /** 저장 재시도 횟수(처음 제외). 기본 2 */
  retries?: number;
  /** 재시도 사이 기다림(ms). 기본 400. 시험은 0 */
  retryDelayMs?: number;
  /** 저장소 전체의 동시 업로드(createFile) 수 상한. 파일 저장 · 진행 상태 파일 쓰기가 이 수를 나눠 쓴다. 기본 4(근거 없는 추정값 — docs/앱_저장_모듈_설계.md §4) */
  concurrency?: number;
  /** 시험용 주입 */
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  /** 임시 파일 이름에 붙일 짧은 토큰 */
  token?: () => string;
}

// ───── 이어하기 ─────

export interface ExpectedFile extends FileDigest { name: string }
/** 저장소에서 본 파일. sha256이 있으면 되읽어 확인한 값이다 */
export interface ObservedFile { name: string; size: number; sha256?: string }

export interface ResumePlan {
  /** 이미 맞게 있음(되읽어 확인) — 건너뜀 */
  keep: string[];
  /** 없음 — 새로 씀 */
  write: string[];
  /** 있지만 크기 · sha256이 다름 — 덮어씀 */
  rewrite: string[];
  /** 크기는 같지만 아직 되읽지 않음 — 되읽어서 다시 판정해야 함 */
  verify: string[];
  /** 앞서 끊긴 저장이 남긴 임시 파일 — 지움 */
  cleanup: string[];
  /** 기대 목록에 없는 파일 — 알리기만 하고 건드리지 않음 */
  extra: string[];
  /** 끝난 것으로 확정할 파일을 맨 마지막에 쓰기 위해, 쓸 파일 순서(나머지 → commitLast) */
  order: string[];
  /** 확정 파일(commitLast)이 다른 내용으로 남아 있어, 다른 파일을 쓰기 전에 지워야 하는 것(옛 확정 파일이 새 파일과 섞여 보이지 않게) */
  invalidate: string[];
  /** write · rewrite · verify가 모두 비었음 */
  complete: boolean;
}

export interface SaveItem {
  name: string;
  bytes: Uint8Array;
  /** 산출물 모듈이 준 값. 있으면 bytes에서 계산한 값과 같아야 한다 */
  sha256?: string;
  size?: number;
}

export interface SaveFolderOptions {
  concurrency?: number;
  retries?: number;
  /** 이 이름의 파일은 다른 파일이 모두 저장 · 확인된 뒤 마지막에 쓴다(결과 폴더의 result-index.json). 기본 ["result-index.json"] */
  commitLast?: readonly string[];
  /** readback(기본): 있는 파일은 되읽어 sha256까지 확인. listing: 크기만 보고 진행 상태 파일의 기록을 믿음(빠르지만 덜 안전) */
  verifyExisting?: "readback" | "listing";
  /** 진행 상태 파일을 몇 파일마다 갱신할지. 기본 8. 시작과 끝에는 항상 쓴다 */
  stateEvery?: number;
  meta?: ResumeState["meta"];
  onProgress?: (progress: SaveFolderProgress) => void;
  signal?: AbortSignal;
}

export interface SaveFolderProgress {
  phase: "inspect" | "write" | "commit" | "done";
  done: number;
  total: number;
  name?: string;
  outcome?: StoreProgress["outcome"];
}

export interface SaveFolderReport {
  folder: StorePath;
  planSha256: string;
  written: string[];
  rewritten: string[];
  kept: string[];
  cleaned: string[];
  extra: string[];
  /** 이전에 끊긴 저장이 남긴 진행 상태가 있었는지(이어서 한 것인지) */
  resumed: boolean;
  /** 이전 진행 상태의 목록 지문이 지금과 달랐는지 */
  planChanged: boolean;
  files: Record<string, ResumeFileRecord>;
  attempts: number;
  /** 저장 결과에는 영향이 없지만 알아 둘 일(진행 상태 파일을 쓰지 못함, 읽을 수 없는 옛 상태 파일 등) */
  warnings: string[];
  ms: number;
}
