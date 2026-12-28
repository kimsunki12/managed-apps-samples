// 원천 루트에 직접 올라온 파일을 앱이 감지해 `원천/<회차>/<분야>/`로 정리한다(규칙: domain/intakeSort.ts planSort, 설계 14-2).
// 구조적 보장: 이 모듈이 받는 SortPort에는 remove가 없고 move는 항상 overwrite:false라서, 지우기 · 덮어쓰기가 코드로 불가능하다.
// SDK를 직접 부르지 않고 ResultStore.move를 쓴다. 같은 판정을 되풀이해도 결과가 같고(이미 옮겨진 파일은 목록에 없다), 기존 정리 흐름과 동시에 돌아도 안전하다(옮기려는 순간 파일이 사라졌으면 「이미 정리됨」).
import { planSort, type SortMove } from "../domain/intakeSort.ts";
import { sortedSourceFolder, SOURCE_ROOT } from "../engine/store/paths.ts";
import { isTempName } from "../engine/store/store.ts";
import type { StoreEntry } from "../engine/store/types.ts";

export interface SortPort {
  list(path: string): Promise<StoreEntry[]>;
  ensureFolder(path: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  stat(path: string): Promise<StoreEntry | null>;
  move(from: string, to: string, options?: { overwrite?: boolean }): Promise<void>;
}

/** 한꺼번에 올린 파일이 다 도착하도록 마지막 수정 후 이만큼 조용해야 정리한다(옛 흐름의 30초 대기와 같다) */
export const SORT_QUIET_MS = 30_000;
const ROUND_FOLDER = /^\d{4}-[1-5]$/;
/** 연달아 이만큼 옮기기에 실패하면 연결 문제로 보고 이번 정리를 멈춘다 */
const MAX_CONSECUTIVE_FAILURES = 3;

export type SortOutcome =
  | "moved"      // 옮김
  | "waiting"    // 회차를 아직 정하지 못해 제자리
  | "refused"    // 도착 폴더에 같은 이름이 있어 옮기지 않음(덮어쓰기 안 함)
  | "gone"       // 옮기려는 순간 파일이 이미 없음(다른 곳에서 정리됨)
  | "failed"     // 이름 · 연결 문제로 못 옮김(파일은 그대로)
  | "skipped";   // 이번에는 건드리지 않음(임시 이름, 중단)

export interface SortItem {
  name: string;
  outcome: SortOutcome;
  /** 옮긴 곳 또는 옮기려던 폴더(원천 기준, 예: `2026-1/PM`) */
  to: string;
  reason: string;
  /** 옮긴 뒤 수정 시각이 그대로인지. 비교할 시각이 없으면 null */
  mtimeKept: boolean | null;
}

export interface SortReport {
  items: SortItem[];
  moved: number;
  waiting: number;
  refused: number;
  failed: number;
  /** 아직 조용하지 않아 정리를 미룬 경우: 다시 시도할 때까지 남은 시간(ms) */
  deferredMs: number | null;
  /** 연속 실패로 중단했는지 */
  stopped: boolean;
  /** 옮긴 뒤 수정 시각이 바뀐 파일 수(라이브 확인 사항: 「올린 시각」 보존) */
  mtimeChanged: number;
}

export interface SortOptions {
  now?: () => Date;
  /** 0이면 조용한 시간을 기다리지 않는다(앱이 방금 올린 묶음처럼 다 도착한 것을 알 때) */
  quietMs?: number;
  concurrency?: number;
  signal?: AbortSignal;
}

const EMPTY: SortReport = { items: [], moved: 0, waiting: 0, refused: 0, failed: 0, deferredMs: null, stopped: false, mtimeChanged: 0 };

const timeOf = (iso?: string): number | null => {
  if (!iso) return null;
  const value = Date.parse(iso);
  return Number.isFinite(value) ? value : null;
};

const reasonOf = (error: unknown): string => error instanceof Error ? error.message : String(error);
const codeOf = (error: unknown): string => (error as { code?: string } | null)?.code ?? "";

/**
 * 원천 루트와 회차 · 분야 폴더를 읽는다. 폴더가 없으면 빈 구조.
 * onlyIfFiles: 루트에 정리할 파일(쓰는 중인 임시 이름 말고)이 없으면 회차 폴더를 읽지 않는다. 정리할 것이 없으면 회차 목록이 필요 없다(J99: 요청 2 + 회차 수 → 2)
 */
export async function readInbox(port: SortPort, options: { onlyIfFiles?: boolean } = {}): Promise<{ files: StoreEntry[]; rounds: { key: string; fields: string[] }[] }> {
  const root = await port.list(SOURCE_ROOT);
  const files = root.filter(entry => !entry.isFolder);
  const rounds: { key: string; fields: string[] }[] = [];
  if (options.onlyIfFiles && !files.some(file => !isTempName(file.name))) return { files, rounds };
  for (const entry of root) {
    if (!entry.isFolder || !ROUND_FOLDER.test(entry.name)) continue;
    const inside = await port.list(`${SOURCE_ROOT}/${entry.name}`);
    rounds.push({ key: entry.name, fields: inside.filter(child => child.isFolder).map(child => child.name) });
  }
  return { files, rounds };
}

export async function sortInbox(port: SortPort, options: SortOptions = {}): Promise<SortReport> {
  const now = options.now ?? (() => new Date());
  const quietMs = options.quietMs ?? SORT_QUIET_MS;
  const { files, rounds } = await readInbox(port, { onlyIfFiles: true });
  // 앱이 쓰는 임시 이름(.tmp-…)은 쓰는 중인 파일일 수 있어 건드리지 않는다
  const candidates = files.filter(file => !isTempName(file.name));
  if (!candidates.length) return { ...EMPTY, items: [] };

  if (quietMs > 0) {
    const newest = Math.max(...candidates.map(file => timeOf(file.modified) ?? now().getTime()));
    const quietFor = now().getTime() - newest;
    if (quietFor < quietMs) return { ...EMPTY, items: [], deferredMs: quietMs - quietFor };
  }

  const plan = planSort(candidates.map(file => ({ name: file.name })), { rounds }, now());
  const byName = new Map(candidates.map(file => [file.name, file]));
  const items: SortItem[] = new Array(plan.length);
  let consecutiveFailures = 0;
  let stopped = false;

  const place = async (index: number): Promise<void> => {
    const step = plan[index];
    if (stopped || options.signal?.aborted) {
      items[index] = { name: step.name, outcome: "skipped", to: step.to, reason: "연결 문제로 이번에는 건드리지 않았습니다. 다시 시도합니다.", mtimeKept: null };
      return;
    }
    if (step.action === "wait") {
      items[index] = { name: step.name, outcome: "waiting", to: "", reason: step.reason, mtimeKept: null };
      return;
    }
    const item = await moveOne(port, step, byName.get(step.name)!);
    items[index] = item;
    if (item.outcome === "failed") {
      consecutiveFailures += 1;
      if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) stopped = true;
    } else consecutiveFailures = 0;
  };

  const width = Math.max(1, Math.min(options.concurrency ?? 4, 8));
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(width, plan.length) }, async () => {
    while (next < plan.length) { const index = next++; await place(index); }
  }));

  const count = (outcome: SortOutcome) => items.filter(item => item.outcome === outcome).length;
  return {
    items, moved: count("moved"), waiting: count("waiting"), refused: count("refused"), failed: count("failed"),
    deferredMs: null, stopped, mtimeChanged: items.filter(item => item.mtimeKept === false).length,
  };
}

async function moveOne(port: SortPort, step: SortMove, file: StoreEntry): Promise<SortItem> {
  const to = step.to;
  const base = { name: step.name, to, mtimeKept: null as boolean | null };
  let folder: string;
  try { folder = sortedSourceFolder(step); }
  catch (error) { return { ...base, outcome: "failed", reason: `폴더 이름을 쓸 수 없습니다: ${reasonOf(error)}` }; }
  const from = `${SOURCE_ROOT}/${step.name}`;
  const target = `${folder}/${step.name}`;
  const gone: SortItem = { ...base, outcome: "gone", reason: "이미 다른 곳에서 정리된 파일입니다." };
  // 같은 이름 거부는 원본이 원래 자리에 남아 있을 때만 맞다. 다른 탭이 방금 옮겼다면 도착 폴더의 같은 이름 파일은 바로 그 파일이다(읽지 못하면 거부로 둔다)
  const sourceGone = async (): Promise<boolean> => !(await port.exists(from).catch(() => true));
  const refuse = async (): Promise<SortItem> => await sourceGone()
    ? gone
    : { ...base, outcome: "refused", reason: `${folder}에 같은 이름의 파일이 이미 있어 옮기지 않았습니다. 두 파일을 비교해 직접 정리해 주세요.` };
  try {
    if (await port.exists(target)) return await refuse();
    await port.ensureFolder(folder);
    await port.move(from, target, { overwrite: false });
  } catch (error) {
    if (codeOf(error) === "EXISTS") return await refuse();
    // 다른 정리가 먼저 옮겼으면 오류가 아니다
    if (await sourceGone()) return gone;
    if (codeOf(error) === "PATH_INVALID") return { ...base, outcome: "failed", reason: `파일 이름을 SharePoint에서 쓸 수 없습니다: ${reasonOf(error)}` };
    return { ...base, outcome: "failed", reason: `옮기지 못했습니다(파일은 그대로 있습니다): ${reasonOf(error)}` };
  }
  const placed = await port.stat(target).catch(() => null);
  const before = timeOf(file.modified);
  const after = timeOf(placed?.modified);
  const mtimeKept = before === null || after === null ? null : before === after;
  return { ...base, outcome: "moved", reason: step.reason, mtimeKept };
}

/** 화면용 한 줄 요약 */
export function describeSort(report: SortReport): string {
  if (report.deferredMs !== null) return `방금 올라온 파일이 있어 ${Math.ceil(report.deferredMs / 1000)}초 뒤에 정리합니다.`;
  const parts: string[] = [];
  if (report.moved) parts.push(`${report.moved}개를 회차 · 분야 폴더로 옮겼습니다`);
  if (report.waiting) parts.push(`${report.waiting}개는 회차를 정할 수 없어 기다립니다`);
  if (report.refused) parts.push(`${report.refused}개는 같은 이름이 있어 옮기지 않았습니다`);
  if (report.failed) parts.push(`${report.failed}개는 옮기지 못했습니다`);
  if (report.stopped) parts.push("연결 문제로 중간에 멈췄습니다");
  return parts.length ? `${parts.join(" · ")}.` : "정리할 파일이 없습니다.";
}
