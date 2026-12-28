// 업로드 화면의 두뇌. 화면(UploadPanel.tsx)은 이 상태를 그리기만 하고, 판정 · 같은 이름 확인 · 올리기 · 안내 문구는 모두 여기서 정해 시험한다.
// 규칙은 새로 만들지 않는다: 이름 · 종류 · 크기 · 폴더 판정은 pipeline/intakeUpload.planUpload, 저장은 uploadFiles(ResultStore.putMany: 저장 뒤 되읽어 크기 · sha256 확인).
// 이 화면이 더하는 것은 네 가지뿐이다.
//  1) 올리기 전에 도착 폴더를 읽어 「같은 이름」을 미리 알린다(Office 파일은 SharePoint가 다시 써서 크기가 달라지므로 크기로 막지 않고, 올릴 때 내용 항목을 비교한다). 읽지 못해도 올릴 때 저장 모듈이 덮어쓰기를 거부한다.
//  2) 라이브에서 확인하지 못한 한도(커넥터 업로드 크기)에 대비한 큰 파일 경고와 실패 안내.
//  3) 한꺼번에 많이 올려도 메모리가 불어나지 않도록 묶음(배치)으로 읽어 올리고, 중단 · 실패한 파일만 다시 올리는 길.
//  4) 공통 파일 점검: 결과 파일을 올리는 회차에 「기술인증제 및 기준 정보 통합파일」(없으면 변환이 멈춤)과 「핵심스킬 정의」(PM은 필수)가 있는지 올리기 전에 보고, 빠지면 올리지 않고 풀어서 알린다.
//     파일을 알아보는 규칙은 변환기가 쓰는 것(engine/convert: CRITERIA_PATTERN · CORE_SKILLS_PATTERN · matchesPattern)을 그대로 가져다 쓴다.
import { describeUpload, lockedOfficeProblem, planUpload, uploadFiles, UPLOAD_MAX_BYTES, type UploadItemResult, type UploadReport, type UploadStorePort, type UploadVerdict } from "../pipeline/intakeUpload.ts";
import { encryptedOfficeProblem, ENCRYPTED_OFFICE_MESSAGE, OLE_OFFICE_MESSAGE, OLE_SIGNATURE } from "./encryptedOffice.ts";
import { readInbox, type SortPort } from "../pipeline/intakeMove.ts";
import { CORE_SKILLS_EXCLUDE, CORE_SKILLS_PATTERN, CRITERIA_PATTERN, HR_PATTERN, MAPPING_PATTERN } from "../engine/convert/crConstants.ts";
import { matchesPattern } from "../engine/convert/crSources.ts";
import { SOURCE_ROOT } from "../engine/store/paths.ts";
import { isOoxmlName } from "../engine/store/ooxml.ts";
import { nameKey } from "../engine/store/util.ts";
import type { StoreEntry } from "../engine/store/types.ts";
import { createScreenStore, errorMessage, formatBytes, type ScreenStore } from "./screenKit.ts";
import { bonusIssueNotes, bonusMissingReason, checkHrBonusRows, type HrBonusCheck } from "./hrBonusCheck.ts";
import { readXlsxRows } from "../data/xlsxHeaders.ts";

/** ResultStore가 그대로 맞는다(올리기 + 목록 읽기) */
export type UploadScreenStore = UploadStorePort & SortPort;

/** 화면이 고른 파일 하나. 내용은 올리는 순간에만 읽는다(브라우저 File이면 `read: async () => new Uint8Array(await file.arrayBuffer())`) */
export interface UploadSource {
  name: string; size: number; read(): Promise<Uint8Array>;
  /** 앞 n바이트만 읽기(브라우저 File이면 `file.slice(0, n).arrayBuffer()`). 있으면 올리기 전에 암호화 · 예전 형식 Office 파일을 알아본다(J88). 없으면 올릴 때 uploadFiles가 막는다 */
  head?(bytes: number): Promise<Uint8Array>;
}

/** 이 크기 이상이면 올리기 전에 경고한다. 커넥터의 한 번 올리기 한도는 문서상 약 4MB지만 라이브에서 확인하지 못했다 [추정] */
export const LARGE_FILE_WARN_BYTES = 4_000_000;
/** 올리기가 실패했을 때 「파일이 커서일 수 있다」고 덧붙이는 기준 [추정] */
export const LARGE_FAIL_HINT_BYTES = 1_000_000;
/** 한 묶음에서 한꺼번에 메모리에 읽는 한도 */
export const BATCH_MAX_FILES = 25;
export const BATCH_MAX_BYTES = 40_000_000;

export type UploadRowState =
  | "save"       // 회차 · 분야 폴더에 올린다
  | "wait"       // 회차를 몰라 원천 바로 아래에 올린다(나중에 정리)
  | "blocked"    // 같은 이름의 다른 파일이 이미 있어 올리지 않는다
  | "rejected";  // 이름 · 종류 · 크기 문제로 올리지 않는다

export interface UploadRow {
  /** 선택 목록에서의 순서(같은 이름이 두 번 골라졌을 때도 구별) */
  index: number;
  name: string;
  size: number;
  state: UploadRowState;
  /** 올릴 폴더(원천 기준 전체 경로). 올리지 않으면 빈 글자 */
  folder: string;
  /** 올릴 곳 설명 또는 올리지 않는 이유 */
  reason: string;
  /** 올려도 되지만 알아 둘 것 */
  notes: string[];
  /** 암호화(보안 레이블) · 예전 형식이라 올리기 전에 막은 Office 파일(J88). 올리기를 누르면 SharePoint를 건드리지 않고 실패 줄로 보인다 */
  locked?: true;
}

export interface UploadResultRow extends UploadItemResult {
  size: number;
  /** 결과에 덧붙이는 다음 행동 안내. 없으면 빈 글자 */
  guidance: string;
}

export type CommonKey = "criteria" | "coreSkills";
/** 올리는 시점에는 막지 않고 알리기만 하는 공통 파일(인사기본사항은 ② 확인 단계에서, 매핑은 분야에 따라 그 단계에서 막힌다) */
export type LaterKey = "hr" | "mapping";
/** selected: 이번에 올림 / existing: 회차 폴더에 이미 있음 / missing: 없음 / unknown: 폴더를 읽지 못해 모름 */
export type CommonStatus = "selected" | "existing" | "missing" | "unknown";

export interface CommonItem {
  key: CommonKey | LaterKey;
  label: string;
  /** required: 없으면 올리지 않는다 / optional: 없어도 처리는 되지만 알린다 */
  need: "required" | "optional";
  /** 표의 「필수 · 있으면 좋음」 자리에 쓸 한 줄. 없으면 need로 정한다 */
  note?: string;
  status: CommonStatus;
  file: string | null;
  message: string;
}

/** 결과 파일을 올리는 회차 하나의 공통 파일 점검 */
export interface CommonCheck {
  /** 회차 폴더 이름(예: 2026-1) */
  round: string;
  /** 이번에 이 회차에 올리는 분야 폴더 */
  tracks: string[];
  items: CommonItem[];
  /** 올리기를 막지 않는 알림용 공통 파일(인사기본사항 · 문항별 핵심스킬 매핑). 회차 폴더나 분야 폴더에 있으면 있는 것으로 본다 */
  later: CommonItem[];
}

export interface UploadScreenState {
  phase: "idle" | "reviewing" | "ready" | "uploading" | "done";
  rows: UploadRow[];
  /** 화면 전체에 대한 알림(일부 폴더를 읽지 못함 등). 올리기를 막지는 않는다 */
  warnings: string[];
  /** 올리기를 막는 문제(원천 폴더를 읽지 못함). 「다시 확인」으로 푼다 */
  error: string | null;
  /** 공통 파일 점검 결과(회차별). 결과 파일을 올리는 회차가 없으면 빈 배열 */
  common: CommonCheck[];
  /** 필수 공통 파일이 빠져 올리지 않는 이유(풀어 쓴 문장). 비어 있어야 올릴 수 있다 */
  blockers: string[];
  progress: { done: number; total: number; name: string } | null;
  stopping: boolean;
  uploadable: number;
  excluded: number;
  /** 올리기가 끝난 뒤에도 남겨 두는 「올리지 않은 파일」(같은 이름 · 이름 · 크기 문제) */
  left: UploadRow[];
  summary: string | null;
  results: UploadResultRow[] | null;
  report: UploadReport | null;
}

const EMPTY: UploadScreenState = {
  phase: "idle", rows: [], warnings: [], error: null, common: [], blockers: [], progress: null, stopping: false,
  uploadable: 0, excluded: 0, left: [], summary: null, results: null, report: null,
};

export interface UploadScreenOptions {
  store: UploadScreenStore;
  now?: () => Date;
  /** 이 화면이 동시에 올리는 파일 수. 기본 4(저장 모듈이 자기 상한으로 한 번 더 줄인다) */
  concurrency?: number;
  /** 올리기가 끝났을 때. rootCount는 원천 바로 아래에 놓인(앞으로 정리가 필요한) 파일 수 */
  onUploaded?(report: UploadReport, info: { rootCount: number }): void | Promise<void>;
}

export interface UploadScreen {
  getState(): UploadScreenState;
  subscribe(listener: () => void): () => void;
  /** 파일을 선택 목록에 더한다. 같은 이름이 이미 골라져 있으면 새로 고른 것으로 바꾼다. 곧바로 올릴 수 있는지 확인한다 */
  add(files: readonly UploadSource[]): Promise<void>;
  remove(index: number): Promise<void>;
  clear(): void;
  /** 원천 폴더를 다시 읽어 판정한다(읽기 실패 뒤 「다시 확인」) */
  review(): Promise<void>;
  start(): Promise<void>;
  /** 올리는 중이면 새 파일을 시작하지 않고 멈춘다(이미 올라가는 파일은 끝까지 기다린다) */
  cancel(): void;
  /** 끝난 뒤 실패 · 미처리 파일만 다시 선택 목록에 올린다 */
  retryFailed(): Promise<void>;
  /** 화면을 닫을 때: 올리는 중이면 멈춘다. 이후 콜백은 부르지 않는다 */
  stop(): void;
}

const isUploadable = (row: UploadRow) => row.state === "save" || row.state === "wait";

const LOCKED_MESSAGES = [ENCRYPTED_OFFICE_MESSAGE, OLE_OFFICE_MESSAGE];

const filesByName = (entries: readonly StoreEntry[] | undefined): Map<string, StoreEntry> =>
  new Map((entries ?? []).filter(entry => !entry.isFolder).map(entry => [nameKey(entry.name), entry]));

const folderText = (folder: string) => folder === SOURCE_ROOT ? "원천 폴더 바로 아래" : `「${folder}」`;

/** 올리기 결과 한 줄에 덧붙일 다음 행동. 앱은 지우지도 덮어쓰지도 않으므로 같은 이름 문제는 사람이 SharePoint에서 푼다 */
export function uploadGuidance(item: UploadItemResult, size: number): string {
  switch (item.outcome) {
    case "written":
    case "reused":
      return "";
    case "refused":
      return "덮어쓰지 않았습니다. 새 파일로 바꾸려면 SharePoint에서 기존 파일의 이름을 바꾸거나 직접 정리한 뒤 다시 올려 주세요(앱은 파일을 지우지 않습니다).";
    case "skipped":
      return "중단되어 올리지 않았습니다. 「실패한 파일 다시 올리기」를 누르세요.";
    case "failed":
      if (item.detail.includes("파일이 바뀌었습니다")) return "파일을 다시 선택해 주세요.";
      if (LOCKED_MESSAGES.some(message => item.detail.includes(message))) {
        return "SharePoint에는 아무것도 올리지 않았습니다. 위 안내대로 다시 저장한 파일을 선택해 올려 주세요.";
      }
      if (item.detail.includes("Office 파일이")) {
        return "SharePoint에 저장된 파일이 올린 내용과 달라졌습니다. 위 항목 이름을 담당자에게 전해 주세요. 「실패한 파일 다시 올리기」로 한 번 더 시도할 수 있고, 계속 같으면 SharePoint 원천 폴더에 직접 올려도 앱이 정리합니다.";
      }
      if (size >= LARGE_FAIL_HINT_BYTES) {
        return "파일이 커서 올리지 못했을 수 있습니다(올릴 수 있는 크기는 라이브에서 아직 확인하지 못했습니다). 「실패한 파일 다시 올리기」를 눌러 보고, 계속 안 되면 SharePoint 원천 폴더에 직접 올려 주세요. 앱이 열려 있으면 앱이 정리합니다.";
      }
      return "「실패한 파일 다시 올리기」를 눌러 주세요. 계속 실패하면 SharePoint 연결을 확인해 주세요.";
  }
}

const withLargeNote = (notes: string[], size: number) => {
  if (size >= LARGE_FILE_WARN_BYTES) {
    notes.push(`파일이 큽니다(${formatBytes(size)}). 올리는 데 실패할 수 있습니다. 실패하면 SharePoint 원천 폴더에 직접 올려도 앱이 정리합니다.`);
  }
};

function sizeHint(row: { name: string; size: number; reason: string }): string {
  return row.size >= UPLOAD_MAX_BYTES && /\.(xlsx|docx)$/i.test(row.name)
    ? `${row.reason} 시트나 그림을 줄여 10MB 미만으로 저장한 뒤 다시 올려 주세요. 앱이 읽는 한도와 같아서 SharePoint에 직접 올려도 처리되지 않을 수 있습니다.`
    : row.reason;
}

/** 파일 이름 규칙은 변환기가 공통 파일을 찾는 규칙 그대로다(이름 무늬 · 대소문자와 한글 조합 방식 · 띄어쓰기 무시 · `~$` 제외 · 핵심스킬 정의는 이름에 「매핑」이 든 파일과 옛 정의 파일 제외) */
const COMMON_FILES: Readonly<Record<CommonKey, { label: string; pattern: string; exclude: readonly string[] }>> = {
  criteria: { label: "기술인증제 및 기준 정보 통합파일", pattern: CRITERIA_PATTERN, exclude: [] },
  coreSkills: { label: "핵심스킬 정의", pattern: CORE_SKILLS_PATTERN, exclude: CORE_SKILLS_EXCLUDE },
};

export const isCommonFile = (key: CommonKey, name: string): boolean => matchesPattern(name, COMMON_FILES[key].pattern, COMMON_FILES[key].exclude);

const LATER_FILES: Readonly<Record<LaterKey, { label: string; pattern: string; note: string; missing: string }>> = {
  hr: {
    label: "인사기본사항", pattern: HR_PATTERN, note: "② 확인 단계에서 필수",
    missing: "인사기본사항 파일이 없습니다. 이 파일이 없으면 ② 파일이 다 왔는지 확인 단계에서 처리를 시작할 수 없습니다. 파일 이름에 「인사기본사항」이 들어 있는 .xlsx 파일을 같이 선택해 주세요.",
  },
  mapping: {
    label: "문항별 핵심스킬 매핑", pattern: MAPPING_PATTERN, note: "분야에 따라 필요",
    missing: "문항별 핵심스킬 매핑 파일이 없습니다. 분야에 따라 변환에 필요하며, 필요한 경우 ② 확인 단계에서 알려 드립니다. 파일 이름에 「핵심스킬매핑」이 들어 있는 .xlsx 파일이 있으면 같이 선택해 주세요.",
  },
};
const LATER_KEYS = ["hr", "mapping"] as const;

const roundFolderOf = (folder: string): string | null => {
  const [root, round] = folder.split("/");
  return root === SOURCE_ROOT && round ? round : null;
};

/** 결과 파일(분야 폴더에 들어가는 .xlsx)을 올리는 회차의 폴더들. 공통 파일이 있는지 이 폴더를 읽어 본다 */
export function commonCheckFolders(rows: readonly Pick<UploadRow, "state" | "folder" | "name">[]): string[] {
  return [...new Set(rows.flatMap(row => {
    const parts = row.folder.split("/");
    return row.state === "save" && /\.xlsx$/i.test(row.name) && parts.length === 3 && roundFolderOf(row.folder) ? [`${SOURCE_ROOT}/${parts[1]}`] : [];
  }))];
}

function missingMessage(key: CommonKey, need: CommonItem["need"], round: string): string {
  if (key === "criteria") {
    return "기준 정보 통합파일이 없습니다. 이 파일이 없으면 처리를 시작할 때 변환이 멈춥니다. " +
      `파일 이름에 「${COMMON_FILES.criteria.label}」이 들어 있는 .xlsx 파일을 같이 선택해 주세요(SharePoint에 직접 올릴 때는 「${SOURCE_ROOT}/${round}」 폴더 바로 아래에 두세요).`;
  }
  return need === "required"
    ? "핵심스킬 정의 파일이 없습니다. PM은 이 파일이 필요합니다. 없어도 처리가 멈추지는 않지만 운영 기준표(08)의 핵심스킬 내용이 달라집니다. " +
      `파일 이름에 「${COMMON_FILES.coreSkills.label}」(띄어쓰기 무관)이 들어 있고 「매핑」은 들어 있지 않은 .xlsx 파일을 같이 선택해 주세요.`
    : "핵심스킬 정의 파일이 없습니다. 없어도 처리는 되지만 운영 기준표(08)에 핵심스킬 시트가 빠지고 스킬 이름을 정의와 맞춰 보지 않습니다. 있으면 같이 올려 주세요.";
}

/**
 * 결과 파일을 올리는 회차마다 공통 파일(기준 정보 통합파일 · 핵심스킬 정의)이 있는지 본다. 읽기 전용.
 * 있다고 세는 것: 이번에 그 회차 폴더 바로 아래로 올리는 파일, 또는 그 폴더에 이미 있는 파일. 원천 바로 아래(정리 대기)에 올라가는 파일은 회차 폴더에 있는 것으로 세지 않는다.
 * 필수(기준 정보 통합파일 · PM의 핵심스킬 정의)가 없으면 blockers에 풀어 쓴 이유를 담는다. listed: 회차 폴더 → 파일 이름들(읽지 못했으면 null)
 */
export function checkCommonFiles(rows: readonly UploadRow[], listed: ReadonlyMap<string, readonly string[] | null>): { common: CommonCheck[]; blockers: string[] } {
  const common: CommonCheck[] = [];
  const blockers: string[] = [];
  for (const folder of commonCheckFolders(rows).sort()) {
    const round = folder.slice(SOURCE_ROOT.length + 1);
    const tracks = [...new Set(rows.flatMap(row => row.state === "save" && row.folder.startsWith(`${folder}/`) && /\.xlsx$/i.test(row.name) ? [row.folder.split("/")[2]] : []))].sort();
    const names = listed.get(folder) ?? null;
    const items = (["criteria", "coreSkills"] as const).map((key): CommonItem => {
      const label = COMMON_FILES[key].label;
      const need = key === "criteria" || tracks.includes("PM") ? "required" : "optional";
      // 같은 이름이 이미 폴더에 있으면 이번에 올리는 파일로 세지 않는다(같은 내용이면 다시 올리지 않고, 다르면 올릴 때 거부되므로 어느 쪽이든 폴더에 있는 파일이 쓰인다)
      const selected = rows.find(row => row.state === "save" && row.folder === folder && isCommonFile(key, row.name) && !names?.some(name => nameKey(name) === nameKey(row.name)));
      if (selected) return { key, label, need, status: "selected", file: selected.name, message: `이번에 올립니다: ${selected.name}` };
      const existing = names?.find(name => isCommonFile(key, name));
      if (existing) return { key, label, need, status: "existing", file: existing, message: `이미 있습니다: ${existing}` };
      if (names === null) return { key, label, need, status: "unknown", file: null, message: `「${folder}」 폴더를 읽지 못해 있는지 확인하지 못했습니다. 없으면 처리를 시작할 때 멈추거나 결과가 달라집니다.` };
      const unusable = rows.filter(row => row.state !== "save" && isCommonFile(key, row.name)).map(row =>
        `선택한 「${row.name}」은 ${row.state === "wait" ? "회차 폴더가 아니라 원천 폴더 바로 아래에 올라가므로 이 회차에 있는 것으로 보지 않습니다" : "올리지 않습니다"}. ${row.reason}`);
      return { key, label, need, status: "missing", file: null, message: [missingMessage(key, need, round), ...unusable].join(" ") };
    });
    for (const item of items) if (item.need === "required" && item.status === "missing") blockers.push(`「${round}」 ${item.message}`);
    const places = [folder, ...tracks.map(track => `${folder}/${track}`)];
    const later = LATER_KEYS.map((key): CommonItem => {
      const { label, pattern, note, missing } = LATER_FILES[key];
      const matches = (name: string) => matchesPattern(name, pattern, []);
      const base = { key, label, need: "optional" as const, note };
      const selected = rows.find(row => row.state === "save" && places.includes(row.folder) && matches(row.name) && !listed.get(row.folder)?.some(name => nameKey(name) === nameKey(row.name)));
      if (selected) return { ...base, status: "selected", file: selected.name, message: `이번에 올립니다: ${selected.name}` };
      const existing = places.map(place => listed.get(place)?.find(matches)).find(name => !!name);
      if (existing) return { ...base, status: "existing", file: existing, message: `이미 있습니다: ${existing}` };
      if (places.every(place => (listed.get(place) ?? null) === null)) return { ...base, status: "unknown", file: null, message: `「${folder}」 폴더를 읽지 못해 있는지 확인하지 못했습니다.` };
      return { ...base, status: "missing", file: null, message: missing };
    });
    common.push({ round, tracks, items, later });
  }
  return { common, blockers };
}

/** 파일을 묶음으로 나눈다: 한 묶음의 읽기 합계를 제한해 많이 올려도 메모리가 한꺼번에 불어나지 않게 한다 */
export function splitBatches(verdicts: readonly UploadVerdict[]): UploadVerdict[][] {
  const batches: UploadVerdict[][] = [];
  let current: UploadVerdict[] = [];
  let bytes = 0;
  for (const verdict of verdicts) {
    if (current.length && (current.length >= BATCH_MAX_FILES || bytes + verdict.size > BATCH_MAX_BYTES)) {
      batches.push(current);
      current = [];
      bytes = 0;
    }
    current.push(verdict);
    bytes += verdict.size;
  }
  if (current.length) batches.push(current);
  return batches;
}

function summarize(items: UploadItemResult[]): UploadReport {
  const count = (kind: UploadItemResult["outcome"]) => items.filter(item => item.outcome === kind).length;
  const written = count("written");
  const reused = count("reused");
  return { items, written, reused, refused: count("refused"), failed: count("failed") + count("skipped"), verified: written + reused };
}

export function createUploadScreen(options: UploadScreenOptions): UploadScreen {
  const { store } = options;
  const now = options.now ?? (() => new Date());
  const screen: ScreenStore<UploadScreenState> = createScreenStore({ ...EMPTY });
  let sources: UploadSource[] = [];
  let token = 0;
  let running: AbortController | null = null;
  // 화면을 닫으면 올라가던 일의 콜백을 끊는다. 다시 열면(React StrictMode 포함) 새 값으로 시작한다
  let epoch = 0;
  // 고른 파일마다 암호화 판정 결과만 기억한다(바이트는 들고 있지 않는다). 앞 8바이트가 OLE 서명일 때만 전체를 읽는다.
  // head가 없거나 읽지 못하면 null로 두고 올릴 때 uploadFiles가 다시 본다
  const lockCache = new WeakMap<UploadSource, Promise<string | null>>();
  const lockedOf = (source: UploadSource): Promise<string | null> => {
    let found = lockCache.get(source);
    if (!found) {
      const head = source.head?.bind(source);
      found = !head ? Promise.resolve(null) : head(OLE_SIGNATURE.length)
        .then(start => encryptedOfficeProblem(start) === null ? null : source.read().then(bytes => lockedOfficeProblem(source.name, bytes)))
        .catch(() => null);
      lockCache.set(source, found);
    }
    return found;
  };

  // 인사기본사항 파일은 올리기 전에 자격증 가점 두 열을 본다(J98). 읽지 못하면 null로 두고 ② 확인 단계 · 변환기가 다시 본다
  const hrCache = new WeakMap<UploadSource, Promise<HrBonusCheck | null>>();
  const hrCheckOf = (source: UploadSource): Promise<HrBonusCheck | null> => {
    let found = hrCache.get(source);
    if (!found) {
      found = source.read().then(bytes => checkHrBonusRows(readXlsxRows(bytes).rows)).catch(() => null);
      hrCache.set(source, found);
    }
    return found;
  };

  async function review(): Promise<void> {
    const mine = ++token;
    if (!sources.length) { screen.set({ ...EMPTY }); return; }
    screen.set({ phase: "reviewing", error: null, warnings: [], common: [], blockers: [], results: null, summary: null, report: null });

    let inbox: Awaited<ReturnType<typeof readInbox>> | null = null;
    let error: string | null = null;
    try { inbox = await readInbox(store); }
    catch (problem) { error = `원천 폴더를 읽지 못해 올릴 수 있는지 확인하지 못했습니다. 연결을 확인한 뒤 「다시 확인」을 눌러 주세요. (${errorMessage(problem)})`; }

    const verdicts = planUpload(sources.map(({ name, size }) => ({ name, size })), { rounds: inbox?.rounds ?? [] }, now());
    // 암호화 · 예전 형식 Office 파일은 올리기 전에 알아본다(J88). 한 번에 한 파일씩 앞부분만 읽고 이유만 남긴다(메모리)
    const locks: (string | null)[] = [];
    for (const [index, verdict] of verdicts.entries()) {
      locks.push(verdict.status === "rejected" || !isOoxmlName(verdict.name) ? null : await lockedOf(sources[index]));
    }
    const hrChecks: (HrBonusCheck | null)[] = [];
    for (const [index, verdict] of verdicts.entries()) {
      const hr = verdict.status !== "rejected" && !locks[index] && /\.xlsx$/i.test(verdict.name) && matchesPattern(verdict.name, HR_PATTERN, []);
      hrChecks.push(hr ? await hrCheckOf(sources[index]) : null);
    }
    const rootFiles = filesByName(inbox?.files);
    const listings = new Map<string, Map<string, StoreEntry> | null>();
    if (inbox) {
      const saved = verdicts.filter(verdict => verdict.status === "save");
      const folders = [...new Set([...saved.flatMap(verdict => verdict.fanout?.length ? verdict.fanout : [verdict.folder]), ...commonCheckFolders(saved.map(verdict => ({ state: "save" as const, folder: verdict.folder, name: verdict.name })))])];
      await Promise.all(folders.map(async folder => {
        try { listings.set(folder, filesByName(await store.list(folder))); }
        catch { listings.set(folder, null); }
      }));
    }
    if (mine !== token) return;

    const rows = verdicts.flatMap((verdict, index): UploadRow[] => (verdict.status === "save" && verdict.fanout?.length ? verdict.fanout : [verdict.folder]).map(folder => {
      const base = { index, name: verdict.name, size: verdict.size, folder };
      if (verdict.status === "rejected") return { ...base, state: "rejected" as const, reason: sizeHint(verdict), notes: [] };
      if (locks[index]) return { ...base, state: "rejected" as const, reason: locks[index]!, notes: [], locked: true as const };
      const hrCheck = hrChecks[index];
      if (hrCheck?.missing.length) return { ...base, state: "rejected" as const, reason: bonusMissingReason(hrCheck.missing), notes: [] };
      const notes: string[] = hrCheck ? bonusIssueNotes(hrCheck.issues) : [];
      const key = nameKey(verdict.name);
      const listing = verdict.status === "wait" ? rootFiles : listings.get(folder);
      const found = listing?.get(key);
      if (found && !isOoxmlName(verdict.name) && found.size !== verdict.size) {
        return { ...base, state: "blocked" as const, folder: "", reason: `${folderText(folder)}에 같은 이름의 다른 파일(${formatBytes(found.size)})이 이미 있어 올리지 않습니다. 덮어쓰지 않습니다. 파일 이름을 바꿔 올리거나 SharePoint에서 기존 파일을 확인해 주세요.`, notes };
      }
      if (found && isOoxmlName(verdict.name)) {
        // SharePoint가 Office 파일을 올리는 순간 다시 써서 크기가 달라지므로 크기만으로는 같은 파일인지 알 수 없다. 올릴 때 내용 항목을 비교한다
        notes.push(`${folderText(folder)}에 같은 이름의 파일이 이미 있습니다(SharePoint 쪽 ${formatBytes(found.size)}). Office 파일은 SharePoint가 올릴 때 다시 저장해 크기가 달라지므로 크기로는 같은 파일인지 알 수 없습니다. 올릴 때 내용을 비교해 같으면 다시 올리지 않고, 다르면 올리지 않습니다.`);
      } else if (found) notes.push("같은 이름 · 같은 크기의 파일이 이미 있습니다. 올릴 때 내용을 비교해 같으면 다시 올리지 않고, 다르면 올리지 않습니다.");
      if (verdict.status === "save" && rootFiles.has(key)) {
        notes.push("원천 폴더 바로 아래(정리 대기)에도 같은 이름의 파일이 있습니다. 그 파일은 지우지 않으며, 정리할 때 같은 이름으로 거부될 수 있습니다.");
      }
      withLargeNote(notes, verdict.size);
      return { ...base, state: verdict.status, reason: verdict.reason, notes };
    }));

    const warnings: string[] = [];
    if ([...listings.values()].some(listing => listing === null)) {
      warnings.push("일부 폴더의 기존 파일을 읽지 못했습니다. 같은 이름이 있는지 올릴 때 확인하며, 있으면 덮어쓰지 않고 그 파일만 올리지 않습니다.");
    }
    // 원천 폴더를 읽지 못했으면 올리기를 막고 있으므로 공통 파일은 「다시 확인」 뒤에 본다
    const listed = new Map([...listings].map(([folder, listing]) => [folder, listing ? [...listing.values()].map(entry => entry.name) : null] as const));
    const { common, blockers } = error ? { common: [], blockers: [] } : checkCommonFiles(rows, listed);
    const uploadable = error ? 0 : rows.filter(isUploadable).length;
    screen.set({ phase: "ready", rows, warnings, error, common, blockers, uploadable, excluded: rows.length - rows.filter(isUploadable).length });
  }

  async function add(files: readonly UploadSource[]): Promise<void> {
    const { phase } = screen.get();
    if (phase === "uploading" || !files.length) return;
    if (phase === "done") sources = [];
    const incoming = new Set(files.map(file => nameKey(file.name)));
    sources = [...sources.filter(source => !incoming.has(nameKey(source.name))), ...files];
    await review();
  }

  async function remove(index: number): Promise<void> {
    if (screen.get().phase === "uploading" || index < 0 || index >= sources.length) return;
    sources = sources.filter((_, at) => at !== index);
    await review();
  }

  function clear(): void {
    if (screen.get().phase === "uploading") return;
    sources = [];
    token++;
    screen.set({ ...EMPTY });
  }

  async function start(): Promise<void> {
    const state = screen.get();
    if (state.phase !== "ready" || state.error || state.blockers.length || state.uploadable === 0) return;
    const rows = state.rows.filter(isUploadable);
    const verdicts: UploadVerdict[] = rows.map(row => ({ name: row.name, size: row.size, status: row.state as "save" | "wait", folder: row.folder, reason: row.reason }));
    const byName = new Map(sources.map(source => [source.name, source]));
    const abort = new AbortController();
    const startedIn = epoch;
    running = abort;
    screen.set({ phase: "uploading", progress: { done: 0, total: verdicts.length, name: "" }, stopping: false, results: null, summary: null, report: null });

    const items: UploadItemResult[] = [];
    for (const batch of splitBatches(verdicts)) {
      if (abort.signal.aborted) {
        items.push(...batch.map(verdict => ({ name: verdict.name, folder: verdict.folder, outcome: "skipped" as const, detail: "중단되어 올리지 않았습니다." })));
        continue;
      }
      const base = items.length;
      try {
        const report = await uploadFiles(store, batch, name => byName.get(name)!.read(), {
          concurrency: options.concurrency ?? 4,
          signal: abort.signal,
          onProgress: (done, _total, name) => screen.set({ progress: { done: base + done, total: verdicts.length, name } }),
        });
        items.push(...report.items);
      } catch (problem) {
        items.push(...batch.map(verdict => ({ name: verdict.name, folder: verdict.folder, outcome: "failed" as const, detail: `올리지 못했습니다: ${errorMessage(problem)}` })));
      }
      screen.set({ progress: { done: items.length, total: verdicts.length, name: "" } });
    }
    running = null;

    // 올리기 전에 막은 암호화 · 예전 형식 Office 파일도 실패 줄로 남긴다(SharePoint는 건드리지 않았다)
    for (const row of state.rows.filter(row => row.locked)) {
      items.push({ name: row.name, folder: row.folder, outcome: "failed", detail: `올리지 못했습니다: ${row.reason}` });
    }
    const report = summarize(items);
    const sizeOf = new Map(state.rows.map(row => [row.name, row.size]));
    const results = items.map((item): UploadResultRow => ({ ...item, size: sizeOf.get(item.name) ?? 0, guidance: uploadGuidance(item, sizeOf.get(item.name) ?? 0) }));
    const aborted = abort.signal.aborted;
    screen.set({
      phase: "done", rows: [], warnings: [], error: null, common: [], blockers: [], progress: null, stopping: false, uploadable: 0, excluded: 0,
      left: state.rows.filter(row => !isUploadable(row) && !row.locked), report, results, summary: `${describeUpload(report)}${aborted ? " 중단했습니다." : ""}`,
    });
    if (startedIn !== epoch) return;
    const rootCount = items.filter(item => (item.outcome === "written" || item.outcome === "reused") && item.folder === SOURCE_ROOT).length;
    try { await options.onUploaded?.(report, { rootCount }); } catch { /* 올리기 결과는 이미 화면에 있다 */ }
  }

  function cancel(): void {
    if (screen.get().phase !== "uploading" || !running) return;
    running.abort();
    screen.set({ stopping: true });
  }

  async function retryFailed(): Promise<void> {
    const { phase, results } = screen.get();
    if (phase !== "done" || !results) return;
    const again = new Set(results.filter(item => item.outcome === "failed" || item.outcome === "skipped").map(item => nameKey(item.name)));
    sources = sources.filter(source => again.has(nameKey(source.name)));
    await review();
  }

  function stop(): void {
    epoch++;
    running?.abort();
  }

  return { getState: screen.get, subscribe: screen.subscribe, add, remove, clear, review, start, cancel, retryFailed, stop };
}
