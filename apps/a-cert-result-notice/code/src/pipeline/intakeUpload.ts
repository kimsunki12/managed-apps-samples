// 앱 업로드 화면의 규칙과 실행. 파일 이름으로 회차 · 분야를 알아봐(intakeSort.planSort) 곧바로 `원천/<회차>/<분야>/`에 저장한다 —
// 루트에 올렸다 옮기는 단계가 없어 수정 시각이 그대로 새 파일의 올린 시각이 된다. 회차를 아직 모르는 파일(Word만 올린 경우 등)만 `원천/` 바로 아래에 두고, 정리가 나중에 옮긴다.
// 이름을 바꾸지 않고 덮어쓰지 않는다. 같은 이름에 같은 내용이면 다시 쓰지 않고, 다른 내용이면 거부한다. 저장은 ResultStore.putMany(저장 뒤 되읽어 확인)만 쓴다.
// xlsx · docx는 SharePoint가 올리는 순간 다시 써서 크기 · 바이트가 달라지므로(약 8KB 덧붙음) 크기 · sha256 동일 대신 「내용 항목이 그대로 있는지」로 확인한다(engine/store/ooxml.ts).
import { planSortDetail, type SortExisting } from "../domain/intakeSort.ts";
import { encryptedOfficeProblem } from "../domain/encryptedOffice.ts";
import { isOoxmlName } from "../engine/store/ooxml.ts";
import { sortedSourceFolder, sourceFolder, SOURCE_ROOT } from "../engine/store/paths.ts";
import type { PutManyOptions, PutManyOutcome, PutItem } from "../engine/store/types.ts";

/** 파일 하나의 상한(바이트). 앱 처리에서 한 번에 읽는 크기 한도와 같다(sharepoint.ts MAX_SOURCE_BYTES) */
export const UPLOAD_MAX_BYTES = 10_000_000;
export const UPLOAD_MAX_FILES = 300;
const FORBIDDEN_NAME = /[\\/:*?"<>|#%\u0000-\u001f]/;

export interface UploadCandidate { name: string; size: number }

export type UploadStatus =
  | "save"      // 회차 · 분야 폴더에 저장
  | "wait"      // 회차를 아직 몰라 원천 바로 아래에 저장(나중에 정리)
  | "rejected"; // 올리지 않음

export interface UploadVerdict {
  name: string;
  size: number;
  status: UploadStatus;
  /** 저장 폴더(원천 기준 전체 경로, 예: `원천/2026-1/PM`). rejected면 빈 문자열 */
  folder: string;
  /** 공용 파일을 회차마다 한 부씩 올릴 때 그 회차 폴더들(`원천/2026-1`, `원천/2026-2`). 이때 folder는 첫 폴더와 같다 */
  fanout?: string[];
  reason: string;
}

const nameProblem = (name: string): string | null => {
  if (!name.trim()) return "파일 이름이 비어 있습니다.";
  if (name !== name.trim() || name.endsWith(".")) return "이름 앞뒤에 공백이나 마침표가 있어 SharePoint가 받지 않습니다.";
  if (name.length > 200) return "파일 이름이 너무 깁니다(200자 이하).";
  if (FORBIDDEN_NAME.test(name)) return "이름에 SharePoint에서 쓸 수 없는 문자(\\ / : * ? \" < > | # %)가 있습니다.";
  return null;
};

/** 선택한 파일을 올릴 수 있는지 · 어디로 가는지 정한다. 읽기 전용(파일 내용도 SharePoint도 건드리지 않는다) */
export function planUpload(files: readonly UploadCandidate[], existing: SortExisting = { rounds: [] }, now = new Date()): UploadVerdict[] {
  const verdicts: (UploadVerdict | null)[] = files.map(() => null);
  const seen = new Set<string>();
  const accepted: { index: number; file: UploadCandidate }[] = [];
  files.forEach((file, index) => {
    const reject = (reason: string) => { verdicts[index] = { name: file.name, size: file.size, status: "rejected", folder: "", reason }; };
    const problem = nameProblem(file.name);
    if (problem) return reject(problem);
    if (file.name.startsWith("~$")) return reject("Office가 만든 임시 파일(~$)입니다. 올리지 않습니다.");
    if (!/\.(xlsx|docx)$/i.test(file.name)) return reject("Excel(.xlsx) 또는 Word(.docx) 파일만 올릴 수 있습니다.");
    if (file.size <= 0) return reject("빈 파일입니다.");
    if (file.size >= UPLOAD_MAX_BYTES) return reject(`${UPLOAD_MAX_BYTES.toLocaleString("ko-KR")}바이트 미만만 올릴 수 있습니다(이 파일 ${file.size.toLocaleString("ko-KR")}바이트).`);
    const key = file.name.normalize("NFC").toLowerCase();
    if (seen.has(key)) return reject("같은 이름의 파일이 이미 선택되어 있습니다.");
    seen.add(key);
    if (accepted.length >= UPLOAD_MAX_FILES) return reject(`한 번에 ${UPLOAD_MAX_FILES}개까지 올릴 수 있습니다.`);
    accepted.push({ index, file });
  });

  // 올릴 수 있는 파일만 모아 보고 판정해야 같이 올린 결과 파일로 Word · 공통 파일의 회차가 정해진다
  const { moves: plan, shared, roundKeys } = planSortDetail(accepted.map(({ file }) => ({ name: file.name })), existing, now);
  accepted.forEach(({ index, file }, order) => {
    const step = plan[order];
    if (step.action === "unsorted") {
      verdicts[index] = { name: file.name, size: file.size, status: "rejected", folder: "", reason: `파일 이름을 알아보지 못했습니다. ${step.reason}` };
    } else if (step.action === "wait" && shared[order] && roundKeys.length >= 2) {
      // 결과 파일이 여러 회차에 걸쳐 올라오면 공용 파일은 어느 한 회차의 것이 아니므로 회차 폴더마다 한 부씩 올린다
      const rounds = [...roundKeys].sort();
      const fanout = rounds.map(round => sourceFolder(round));
      verdicts[index] = { name: file.name, size: file.size, status: "save", folder: fanout[0], fanout, reason: `공용 파일이라 같이 올린 회차(${rounds.join(" · ")})마다 한 부씩 올립니다.` };
    } else if (step.action === "wait") {
      verdicts[index] = { name: file.name, size: file.size, status: "wait", folder: SOURCE_ROOT, reason: step.reason };
    } else {
      verdicts[index] = { name: file.name, size: file.size, status: "save", folder: sortedSourceFolder(step), reason: step.reason };
    }
  });
  return verdicts as UploadVerdict[];
}

export interface UploadStorePort {
  putMany(items: readonly PutItem[], options?: PutManyOptions): Promise<PutManyOutcome>;
}

/**
 * 암호화(보안 레이블)됐거나 예전 형식(OLE)이라 앱이 읽을 수 없는 Office 파일이면 그 이유(encryptedOffice.ts 문구), 아니면 null.
 * 이런 파일은 SharePoint에 아무것도 쓰기 전에 막는다(J88): zip이 아니라 바이트 동일로 확인하다 라이브러리가 다시 쓰면 3번 실패 뒤 지워지고, 올라가도 변환이 읽지 못한다.
 */
export function lockedOfficeProblem(name: string, bytes: Uint8Array): string | null {
  return isOoxmlName(name) ? encryptedOfficeProblem(bytes) : null;
}

export type UploadOutcome = "written" | "reused" | "refused" | "failed" | "skipped";
export interface UploadItemResult { name: string; folder: string; outcome: UploadOutcome; detail: string }
export interface UploadReport {
  items: UploadItemResult[];
  written: number;
  reused: number;
  refused: number;
  failed: number;
  /** 저장 폴더 · 되읽기까지 확인되어 SharePoint에 놓인 파일 수(written + reused) */
  verified: number;
}

export async function uploadFiles(
  store: UploadStorePort,
  verdicts: readonly UploadVerdict[],
  read: (name: string) => Promise<Uint8Array>,
  options: { concurrency?: number; signal?: AbortSignal; onProgress?(done: number, total: number, name: string): void } = {},
): Promise<UploadReport> {
  const targets = verdicts.filter(verdict => verdict.status !== "rejected");
  const items: UploadItemResult[] = [];
  const itemsPut: PutItem[] = [];
  for (const verdict of targets) {
    const folders = verdict.fanout?.length ? verdict.fanout : [verdict.folder];
    let bytes: Uint8Array;
    try { bytes = await read(verdict.name); }
    catch (error) { for (const folder of folders) items.push({ name: verdict.name, folder, outcome: "failed", detail: `파일을 읽지 못했습니다: ${error instanceof Error ? error.message : String(error)}` }); continue; }
    if (bytes.byteLength !== verdict.size) {
      for (const folder of folders) items.push({ name: verdict.name, folder, outcome: "failed", detail: "선택한 뒤 파일이 바뀌었습니다. 다시 선택해 주세요." });
      continue;
    }
    const locked = lockedOfficeProblem(verdict.name, bytes);
    if (locked) {
      for (const folder of folders) items.push({ name: verdict.name, folder, outcome: "failed", detail: `올리지 못했습니다: ${locked}` });
      continue;
    }
    for (const folder of folders) itemsPut.push({ path: `${folder}/${verdict.name}`, bytes, overwrite: false });
  }

  const outcome: PutManyOutcome = itemsPut.length === 0 ? { ok: true, written: [], failed: [], skipped: [] } : await store.putMany(itemsPut, {
    concurrency: options.concurrency ?? 4, failFast: false, signal: options.signal,
    onProgress: progress => options.onProgress?.(progress.done, progress.total, progress.path.slice(progress.path.lastIndexOf("/") + 1)),
  });
  const folderOf = (path: string) => path.slice(0, path.lastIndexOf("/"));
  const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
  for (const result of outcome.written) {
    const rewritten = result.rewritten
      ? ` SharePoint가 Office 파일을 저장하며 다시 써서 크기가 달라졌습니다(보낸 ${result.rewritten.sentSize.toLocaleString("ko-KR")} → 저장 ${result.size.toLocaleString("ko-KR")} 바이트). 문서 내용(시트 · 문장)은 그대로 들어 있는 것을 확인했습니다.`
      : "";
    items.push({ name: nameOf(result.path), folder: folderOf(result.path), outcome: result.reused ? "reused" : "written",
      detail: result.reused ? "같은 파일이 이미 있어 다시 올리지 않았습니다." : `올린 뒤 다시 읽어 내용을 확인했습니다.${rewritten}` });
  }
  for (const { path, error } of outcome.failed) {
    const refused = error.code === "EXISTS";
    items.push({ name: nameOf(path), folder: folderOf(path), outcome: refused ? "refused" : "failed",
      detail: refused ? "같은 이름의 다른 파일이 이미 있어 덮어쓰지 않았습니다. 기존 파일을 확인해 주세요." : `올리지 못했습니다: ${error.message}` });
  }
  for (const path of outcome.skipped) items.push({ name: nameOf(path), folder: folderOf(path), outcome: "skipped", detail: "중단되어 올리지 않았습니다." });

  const order = new Map(verdicts.map((verdict, index) => [verdict.name, index]));
  items.sort((a, b) => (order.get(a.name) ?? 0) - (order.get(b.name) ?? 0));
  const count = (kind: UploadOutcome) => items.filter(item => item.outcome === kind).length;
  return { items, written: count("written"), reused: count("reused"), refused: count("refused"), failed: count("failed") + count("skipped"), verified: count("written") + count("reused") };
}

/** 화면용 한 줄 요약 */
export function describeUpload(report: UploadReport): string {
  const parts: string[] = [];
  if (report.written) parts.push(`${report.written}개를 올리고 확인했습니다`);
  if (report.reused) parts.push(`${report.reused}개는 이미 같은 파일이 있었습니다`);
  if (report.refused) parts.push(`${report.refused}개는 같은 이름의 다른 파일이 있어 올리지 않았습니다`);
  if (report.failed) parts.push(`${report.failed}개는 올리지 못했습니다`);
  return parts.length ? `${parts.join(" · ")}.` : "올린 파일이 없습니다.";
}

export const APP_OFF_NOTICE = "앱이 꺼져 있는 동안 SharePoint 원천 폴더 바로 아래에 직접 올라온 파일은 앱을 열 때 정리됩니다(열려 있는 동안은 1분마다). 앱을 열기 전까지는 회차 · 분야 폴더에 없을 수 있습니다.";
