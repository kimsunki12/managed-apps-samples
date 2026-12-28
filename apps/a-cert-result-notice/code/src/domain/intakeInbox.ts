// 원본 접수 폴더의 「업로드 현황 표」. Contoso가 SharePoint의 `원천/<회차>/<분야>/…` 폴더에 원본을 올리면(인사기본사항은 `원천/<회차>/` 바로 아래), 분야·차수마다 어떤 파일이 도착했고 무엇이 빠졌는지, 올린 시각이 언제인지를 보여 준다.
// 회차는 회차 폴더 이름(예: 2027-1)에서, 분야는 분야 폴더 이름에서 정하고, 파일 종류는 원천 파일 현황판(sourceBoard.ts)과 같은 이름 규칙으로 가린다. 읽기만 하고 변환 · 회차 만들기는 하지 않는다(그건 확인표 · 확정이 한다).
// 입구는 InboxSource 하나로 갈아 끼운다: 지금은 SharePoint 원천 폴더, 시험 · 화면 확인에는 미리 만든 파일 목록.
import { expectedKey, type IntakePlan, type IntakeRow } from "./intake.ts";
import { isRoundNumber, splitBatchKey, type RoundNumber } from "./intakeKeys.ts";
import { buildSourceBoard, explainUnclassified, fieldFolderMatches, MERGED_BASES, slotStatus, supersededFiles, usedFiles, type ExpectedSlot, type SourceFileInfo, type SourceKind } from "./sourceBoard.ts";
import { CORE_SKILLS_EXCLUDE, CORE_SKILLS_PATTERN, CRITERIA_PATTERN } from "../engine/convert/crConstants.ts";
import { matchesPattern } from "../engine/convert/crSources.ts";

/** `원천/_미분류`의 파일이 왜 그 자리에 있는지(이름만 보고 하는 설명). 연도는 이름 앞 4자리, 없으면 이번 해로 본다 */
export function unsortedReason(name: string): string {
  const year = /^(20\d{2})\b/.exec(name)?.[1];
  return explainUnclassified(name, year ? Number(year) : new Date().getFullYear());
}

export type InboxRole = "quiz" | "results" | "links" | "word" | "mapping";
export const INBOX_ROLES: readonly InboxRole[] = ["quiz", "results", "links", "word", "mapping"];
const MONITO_ROLES: readonly InboxRole[] = ["quiz", "results", "links"];
/** 도착 · 누락은 파일이 있고 없음. 오류 · 중복은 파일은 있지만 쓸 수 없음. 필요 시 · 필요 없음은 매핑 Excel처럼 확인표가 있어야 정해지는 칸 */
export type InboxState = "도착" | "누락" | "오류" | "중복" | "필요 시" | "필요 없음";
export type InboxRowStatus = "모두 도착" | "일부 도착" | "미도착" | "확인 필요";

export interface InboxCell {
  state: InboxState;
  files: string[];
  /** 칸 안 파일 가운데 가장 늦게 올린(고친) 시각. 시각을 모르면 null */
  uploadedAt: string | null;
  problems: string[];
}

export interface InboxRow {
  /** 앱이 이 분야·차수에 만들 회차 키. 만들 수 없으면 null */
  key: string | null;
  label: string;
  field: string;
  round: RoundNumber;
  online: boolean;
  cells: Record<InboxRole, InboxCell>;
  status: InboxRowStatus;
  /** 확인표를 불러왔고 이 분야가 있으면 그 줄 (인원 · 처리 가능 여부를 함께 보이기 위해) */
  plan: IntakeRow | null;
  /** 폴더 구조에서 알게 된 참고 · 경고(예: 회차 폴더의 차수와 파일 이름의 차수가 다름) */
  notes: string[];
}

export interface InboxTable {
  rows: InboxRow[];
  /** 분야와 상관없이 하나만 있으면 되는 파일 */
  common: { hr: InboxCell; mapping: InboxCell };
  /** 변환에 함께 쓰는 공용 파일. 기준 정보 통합파일은 꼭 있어야 하고, 핵심스킬 정의 Excel은 없어도 변환은 된다 */
  shared: { criteria: InboxCell; coreSkills: InboxCell };
  /** Monito 파일은 아직 없고 Word만 도착한 분야(차수 줄은 미도착으로 두고 여기에 따로 알린다), 그리고 Monito 파일 이름이 아직 정해지지 않은 분야의 Word */
  wordOnly: { field: string; cell: InboxCell }[];
  unclassified: { name: string; reason: string }[];
  counts: Record<InboxRowStatus, number>;
  /** 올라온 파일 개수 (분류하지 못한 것 포함) */
  fileCount: number;
  /** 가장 최근 업로드 시각 */
  lastUploadedAt: string | null;
  /** 폴더 구조에 대한 알림(알 수 없는 분야 폴더 · 비어 있는 분야 폴더 · 잘못된 위치의 인사 · 매핑 Excel) */
  notes: string[];
}

/** 회차 폴더 하나(`원천/<회차>`)를 읽은 결과. 회차 폴더 바로 아래 파일 + 분야 폴더 안의 파일(folder 표시) */
export interface InboxRound {
  /** 폴더 이름 = 회차 키(예: 2027-1). 예전 방식의 `2027-1-PM` 폴더도 읽는다 */
  key: string;
  files: SourceFileInfo[];
  /** 회차 폴더 아래 분야 폴더 이름 전부(비어 있는 것 포함) */
  fieldFolders: string[];
}

/** 원천 폴더(`원천/`)를 읽은 결과. 회차 이름이 아닌 폴더는 읽지 않고 ignoredFolders에 이름만 남긴다. 원천 폴더가 아직 없으면 folderMissing */
export interface InboxReading {
  rounds: InboxRound[];
  ignoredFolders: string[];
  folderMissing: boolean;
  /** 원천 폴더 바로 아래(아직 정리 전)와 `원천/_미분류`에 있는 파일. 폴더 정리 흐름이 도는 동안/뒤에 보이는 파일들이다 */
  unsorted?: { name: string; place: "waiting" | "unsorted"; modified: string | null }[];
}

/** 이름만으로 회차 · 분야를 알 수 없어 정리 흐름이 옮겨 둔 폴더 이름 */
export const UNSORTED_FOLDER = "_미분류";

/** 원천 폴더의 회차 이름 목록(J99). 회차 폴더 안의 파일은 들어 있지 않다. roundKeys는 최근 회차가 앞 */
export interface InboxIndex {
  roundKeys: string[];
  ignoredFolders: string[];
  folderMissing: boolean;
  unsorted?: InboxReading["unsorted"];
}

/** 입구 하나. 회차 폴더별 파일 목록(이름 · 올린 시각 · 열 이름 · 분야 폴더)만 돌려주면 된다 */
export interface InboxSource {
  id: "sharepoint-folder" | "offline-list";
  label: string;
  /** 사람이 읽을 원천 폴더 위치 */
  location: string;
  /** 모든 회차 폴더를 읽는다(무겁다: 회차 · 분야 폴더마다 요청) */
  read(): Promise<InboxReading>;
  /** 회차 이름만 가볍게 읽는다(J99). 없으면 read()로 대신한다 */
  listRounds?(): Promise<InboxIndex>;
  /** 회차 폴더 하나만 읽는다(J99). 폴더가 없으면 null. 없으면 read()로 대신한다 */
  readRound?(key: string): Promise<InboxRound | null>;
}

/** 회차 이름만 읽는다. 입구가 listRounds를 모르면 read()의 회차 이름을 쓴다 */
export async function readInboxIndex(source: InboxSource): Promise<InboxIndex> {
  if (source.listRounds) return source.listRounds();
  const reading = await source.read();
  return { roundKeys: reading.rounds.map(round => round.key), ignoredFolders: reading.ignoredFolders, folderMissing: reading.folderMissing, unsorted: reading.unsorted };
}

/** 회차 하나만 읽는다. 입구가 readRound를 모르면 read()에서 그 회차를 고른다 */
export async function readInboxRound(source: InboxSource, key: string): Promise<InboxRound | null> {
  if (source.readRound) return source.readRound(key);
  return (await source.read()).rounds.find(round => round.key === key) ?? null;
}

function latest(times: (string | undefined)[]): string | null {
  let best: string | null = null;
  let bestTime = -Infinity;
  for (const value of times) {
    const time = Date.parse(value ?? "");
    if (Number.isFinite(time) && time > bestTime) { best = value!; bestTime = time; }
  }
  return best;
}

/** 중복 안내: 어느 파일이 겹치는지 이름과 수정 시각을 보여 주고, 사용자가 직접 하나만 남기게 한다 */
export function duplicateMessage(files: readonly { name: string; modified?: string | null }[]): string {
  const list = files.map(file => `${file.name}(수정 ${formatUploadedAt(file.modified)})`).join(", ");
  return `같은 종류의 파일이 둘 이상 있습니다: ${list}. 어느 파일을 쓸지 정해 하나만 남기세요.`;
}

function cellOf(slots: readonly ExpectedSlot[]): InboxCell {
  const matched = slots.flatMap(slot => slot.files);
  if (!matched.length) return { state: "누락", files: [], uploadedAt: null, problems: [] };
  const problems = [...new Set(slots.flatMap(slot => usedFiles(slot).flatMap(file => file.errors)))];
  const duplicateSlots = slots.filter(slot => slotStatus(slot) === "중복");
  const duplicate = duplicateSlots.length > 0;
  const state: InboxState = problems.length ? "오류" : duplicate ? "중복" : "도착";
  const nameCounts = duplicate ? [duplicateMessage(duplicateSlots.flatMap(slot => slot.files.map(item => item.file)))] : [];
  return {
    state, files: matched.map(item => item.file.name), uploadedAt: latest(matched.map(item => item.file.modified)),
    problems: [...problems, ...nameCounts],
  };
}

/** 파일 이름 규칙(sourceBoard)에는 없는 공용 파일. 변환기(convert_real_inputs.py)가 이름 무늬로 찾는 것과 같은 규칙이다(matchesPattern: 대소문자 · 띄어쓰기 무시.
 *  핵심스킬 정의는 「핵심스킬정의」도 찾고, 이름에 「매핑」이 든 파일과 옛 정의 파일은 뺀다 · J113) */
// 맥은 한글 파일 이름을 자모로 풀어(NFD) 넘기고 SharePoint도 그대로 저장한다. 무늬는 늘 NFKC로 모은 이름에 맞춘다(classify와 같다)
export const isCriteriaFileName = (name: string): boolean => matchesPattern(name.normalize("NFKC"), CRITERIA_PATTERN);
export const isCoreSkillsFileName = (name: string): boolean => matchesPattern(name.normalize("NFKC"), CORE_SKILLS_PATTERN, CORE_SKILLS_EXCLUDE);

function sharedCell(files: readonly SourceFileInfo[]): InboxCell {
  if (!files.length) return { state: "누락", files: [], uploadedAt: null, problems: [] };
  return {
    state: files.length > 1 ? "중복" : "도착", files: files.map(file => file.name), uploadedAt: latest(files.map(file => file.modified)),
    problems: files.length > 1 ? [duplicateMessage(files)] : [],
  };
}

/** 파일 이름 규칙이 만든 칸 이름(「<결과 파일 이름> · 종류」)에서 결과 파일 이름 부분. Word 칸에는 없다 */
function baseOf(slot: ExpectedSlot): string | null {
  return slot.kind === "word" ? null : slot.label.split(" · ")[0];
}

function sittingOf(base: string): { round: RoundNumber; online: boolean } | null {
  const number = /(\d+)차수/.exec(base);
  const round = number ? Number(number[1]) : 1;
  return isRoundNumber(round) ? { round, online: base.includes("온라인") } : null;
}

function rowStatus(cells: Record<InboxRole, InboxCell>, required: readonly InboxRole[]): InboxRowStatus {
  if (INBOX_ROLES.some(role => cells[role].state === "오류" || cells[role].state === "중복")) return "확인 필요";
  // Word는 분야 단위라 차수 줄마다 같은 칸으로 보이지만, Word만으로는 그 차수가 도착했다고 세지 않는다(Monito 파일이 있어야 도착)
  if (!MONITO_ROLES.some(role => cells[role].state === "도착")) return "미도착";
  return required.every(role => cells[role].state === "도착") ? "모두 도착" : "일부 도착";
}

export interface InboxFolderContext {
  /** 회차 폴더 이름의 차수(`2027-1` → 1). 파일 이름의 차수와 다르면 그 줄에 알린다 */
  roundNumber?: number;
  /** 회차 폴더 아래 분야 폴더 이름 전부 */
  fieldFolders?: readonly string[];
}

/** 회차 폴더의 파일 목록 → 분야·차수별 업로드 현황 표. plan이 있으면 그 줄의 인원 · 처리 가능 여부를 붙이고 매핑 Excel이 필요한 분야만 가린다. folder가 붙은 파일은 분야 폴더와 파일 이름의 분야가 같은지도 본다 */
export function buildInboxTable(files: readonly SourceFileInfo[], year: number, plan: IntakePlan | null = null, context: InboxFolderContext = {}): InboxTable {
  const board = buildSourceBoard([...files], year);
  const notes: string[] = [];
  for (const row of board.fields) {
    for (const slot of row.slots) {
      for (const matched of slot.files) {
        const folder = matched.file.folder;
        if (folder !== undefined && !fieldFolderMatches(row.field, folder)) {
          matched.errors.push(`분야 폴더(${folder})와 파일 이름의 분야(${row.field})가 다릅니다. 맞는 분야 폴더로 옮기세요.`);
        }
      }
    }
  }
  for (const slot of board.common) {
    for (const matched of slot.files) {
      if (matched.file.folder !== undefined) notes.push(`「${matched.file.name}」은 분야 폴더(${matched.file.folder})가 아니라 회차 폴더 바로 아래에 두세요.`);
    }
  }
  const unknownFolders = (context.fieldFolders ?? []).filter(folder => !board.fields.some(row => fieldFolderMatches(row.field, folder)));
  if (unknownFolders.length) notes.push(`표준 분야 이름이 아니라서 분야를 알 수 없는 폴더: ${unknownFolders.join(", ")}`);
  const filled = new Set(files.filter(file => file.folder !== undefined).map(file => file.folder));
  const emptyFolders = (context.fieldFolders ?? []).filter(folder => !filled.has(folder) && !unknownFolders.includes(folder));
  if (emptyFolders.length) notes.push(`파일이 아직 없는 분야 폴더: ${emptyFolders.join(", ")}`);
  const commonOf = (kind: SourceKind) => cellOf(board.common.filter(slot => slot.kind === kind));
  const common = { hr: commonOf("hr"), mapping: commonOf("mapping") };
  const sharedFiles = (matches: (name: string) => boolean) => board.unclassified.map(item => item.file).filter(file => !file.name.startsWith("~$") && matches(file.name));
  const shared = { criteria: sharedCell(sharedFiles(isCriteriaFileName)), coreSkills: sharedCell(sharedFiles(isCoreSkillsFileName)) };
  const sharedNames = new Set([...shared.criteria.files, ...shared.coreSkills.files]);
  const rows: InboxRow[] = [];
  const wordOnly: InboxTable["wordOnly"] = [];
  for (const field of board.fields) {
    const word = cellOf(field.slots.filter(slot => slot.kind === "word"));
    // 같은 차수로 합치는 결과 파일(별도응시)은 따로 줄을 만들지 않고 그 차수 줄의 칸에 함께 보인다
    const bases = [...new Set(field.slots.map(baseOf).filter((base): base is string => base !== null && !Object.hasOwn(MERGED_BASES, base)))];
    if (!bases.length) {
      if (word.state !== "누락") wordOnly.push({ field: field.field, cell: word });
      continue;
    }
    const fieldRows: InboxRow[] = [];
    for (const base of bases) {
      const sitting = sittingOf(base);
      if (!sitting) continue;
      const slotsOf = (kind: SourceKind) => field.slots.filter(slot => {
        const own = baseOf(slot);
        return slot.kind === kind && own !== null && (own === base || MERGED_BASES[own] === base);
      });
      const key = expectedKey(year, { field: field.field, ...sitting });
      const planRow = plan?.rows.find(row => row.field === field.field && row.round === sitting.round && row.online === sitting.online) ?? null;
      const mapping: InboxCell = common.mapping.state === "누락"
        ? { ...common.mapping, state: planRow ? (planRow.mappingNeeded ? "누락" : "필요 없음") : "필요 시" }
        : { ...common.mapping, state: planRow && !planRow.mappingNeeded ? "필요 없음" : common.mapping.state };
      const cells: Record<InboxRole, InboxCell> = {
        quiz: cellOf(slotsOf("quiz")), results: cellOf(slotsOf("results")), links: cellOf(slotsOf("links")), word, mapping,
      };
      const required: InboxRole[] = ["quiz", "results", "links", "word", ...(planRow?.mappingNeeded ? ["mapping" as const] : [])];
      const row: InboxRow = {
        key, label: sitting.round === 1 && !sitting.online ? field.field : `${field.field}${sitting.round === 1 ? "" : ` ${sitting.round}차수`}${sitting.online ? " 온라인" : ""}`,
        field: field.field, ...sitting, cells, status: rowStatus(cells, required), plan: planRow, notes: [],
      };
      for (const slot of slotsOf("links")) {
        const passed = supersededFiles(slot);
        if (passed.length) {
          row.notes.push(`정오답 링크는 「${usedFiles(slot).map(f => f.file.name).join(", ")}」(invitation_links)을 씁니다. 같은 차수의 「${passed.map(f => f.file.name).join(", ")}」(result_links)은 쓰지 않습니다.`);
        }
      }
      if (context.roundNumber !== undefined && row.status !== "미도착" && sitting.round !== context.roundNumber) {
        row.notes.push(`회차 폴더의 차수(${context.roundNumber})와 파일 이름의 차수(${sitting.round})가 다릅니다. 폴더를 확인하세요.`);
      }
      fieldRows.push(row);
      rows.push(row);
    }
    if (word.state !== "누락" && fieldRows.every(row => row.status === "미도착")) wordOnly.push({ field: field.field, cell: word });
  }
  const counts: Record<InboxRowStatus, number> = { "모두 도착": 0, "일부 도착": 0, 미도착: 0, "확인 필요": 0 };
  for (const row of rows) counts[row.status]++;
  return {
    rows, common, shared, wordOnly, counts,
    unclassified: board.unclassified.filter(({ file }) => !sharedNames.has(file.name)).map(({ file, reason }) => ({ name: file.name, reason })),
    fileCount: files.length,
    lastUploadedAt: latest(files.map(file => file.modified)),
    notes,
  };
}

/** 회차 키(폴더 이름)의 연도 · 차수. 회차 키 모양이 아니면 null */
export function inboxRoundInfo(key: string): { year: number; round: RoundNumber } | null {
  const parts = splitBatchKey(key);
  return parts ? { year: parts.year, round: parts.round } : null;
}

/** 회차 폴더 하나의 현황 표. 연도 · 차수는 폴더 이름에서 정한다. 확인표(plan)는 같은 연도일 때만 붙인다 */
export function inboxRoundTable(round: InboxRound, plan: IntakePlan | null = null): InboxTable | null {
  const info = inboxRoundInfo(round.key);
  if (!info) return null;
  return buildInboxTable(round.files, info.year, plan?.year === info.year ? plan : null, { roundNumber: info.round, fieldFolders: round.fieldFolders });
}

/** 화면에 보일 줄. 기본은 파일이 하나라도 도착한 분야·차수만(분야가 20개 넘게 나열되므로). 검색은 이름 · 분야 · 키에 낱말이 모두 들어 있으면 일치 */
export function visibleInboxRows(table: InboxTable, filter: { query: string; arrivedOnly: boolean }): InboxRow[] {
  const words = filter.query.toLowerCase().split(/\s+/).filter(Boolean);
  return table.rows.filter(row => {
    if (filter.arrivedOnly && row.status === "미도착") return false;
    const haystack = [row.label, row.field, row.key ?? ""].join(" ").toLowerCase();
    return words.every(word => haystack.includes(word));
  });
}

/** 한국 시간 「MM-DD HH:mm」. 시각을 모르거나 읽을 수 없으면 「-」 */
export function formatUploadedAt(value: string | null | undefined): string {
  const time = Date.parse(value ?? "");
  if (!Number.isFinite(time)) return "-";
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Seoul", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(time)).map(part => [part.type, part.value]));
  return `${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

/** 한 줄 요약. 예: 「분야·차수 24곳 중 모두 도착 10 · 일부 도착 3 · 확인 필요 1」 */
export function inboxSummary(table: InboxTable): string {
  const arrived = table.counts["모두 도착"] + table.counts["일부 도착"] + table.counts["확인 필요"];
  if (!table.fileCount) return "아직 올라온 파일이 없습니다.";
  const parts = [`모두 도착 ${table.counts["모두 도착"]}`, `일부 도착 ${table.counts["일부 도착"]}`];
  if (table.counts["확인 필요"]) parts.push(`확인 필요 ${table.counts["확인 필요"]}`);
  return `파일이 도착한 분야·차수 ${arrived}곳 (${parts.join(" · ")})`;
}

/** 미리 만든 회차 폴더 목록을 입구로 쓴다 (오프라인 시험 · 화면 확인용) */
export function fixedInboxSource(rounds: readonly InboxRound[], label = "시험용 파일 목록", location = "(시험용 목록)", ignoredFolders: readonly string[] = []): InboxSource {
  return { id: "offline-list", label, location, read: async () => ({ rounds: [...rounds], ignoredFolders: [...ignoredFolders], folderMissing: false }),
    listRounds: async () => ({ roundKeys: rounds.map(round => round.key), ignoredFolders: [...ignoredFolders], folderMissing: false }),
    readRound: async key => rounds.find(round => round.key === key) ?? null };
}
