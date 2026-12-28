// 저장 경로 규칙. 폴더 이름 규칙은 새로 만들지 않고 기존 코드를 가져다 쓴다:
//   결과 폴더  `<회차키>/<실행ID>`           (data/sharepoint.ts runSourceFolder, 회차키 모양은 domain/intakeKeys.ts)
//   원천 폴더  `원천/<연도>-<회차>/<분야>`   (domain/intakeSort.ts planSort · fieldFolderName, 미분류는 domain/intakeInbox.ts)
// 경로는 모두 라이브러리(CONTOSO) 기준 상대 경로다. 사이트 경로(/sites/...)는 SharePoint 구현(live.ts)만 안다.
import { isBatchKey } from "../../domain/intakeKeys.ts";
import { UNSORTED_FOLDER } from "../../domain/intakeInbox.ts";
import { fieldFolderName, type SortMove } from "../../domain/intakeSort.ts";
import { StoreError, type StorePath } from "./types.ts";

/** data/sharepoint.ts의 INBOX_ROOT(`${ROOT}/원천`)와 같은 폴더 */
export const SOURCE_ROOT = "원천";
export const MAX_PATH_LENGTH = 400;
export const MAX_SEGMENT_LENGTH = 255;
// uploadRun이 파일 이름에 막는 글자(\ / # % : * ? " < > |)와 제어 문자
const FORBIDDEN = /[\\:*?"<>|#%\u0000-\u001f]/;

const invalid = (path: string, why: string) => new StoreError("PATH_INVALID", `저장 경로가 올바르지 않습니다(${why}): ${path}`, path);

export function splitPath(path: StorePath): string[] {
  if (typeof path !== "string" || path === "") throw invalid(String(path), "비어 있음");
  if (path.startsWith("/")) throw invalid(path, "라이브러리 기준 상대 경로여야 하며 /로 시작할 수 없음");
  if (path.length > MAX_PATH_LENGTH) throw invalid(path, `${MAX_PATH_LENGTH}자 초과`);
  const parts = path.split("/");
  for (const part of parts) {
    if (part === "") throw invalid(path, "빈 폴더 이름 또는 끝의 /");
    if (part === "." || part === "..") throw invalid(path, ". / .. 사용 불가");
    if (FORBIDDEN.test(part)) throw invalid(path, "사용할 수 없는 글자");
    if (part !== part.trim() || part.endsWith(".")) throw invalid(path, "이름 앞뒤 공백 또는 끝의 점");
    if (part.length > MAX_SEGMENT_LENGTH) throw invalid(path, `이름 ${MAX_SEGMENT_LENGTH}자 초과`);
  }
  return parts;
}

/** 경로를 검사하고 그대로 돌려준다 */
export function validatePath(path: StorePath): StorePath {
  splitPath(path);
  return path;
}

export const joinPath = (...parts: string[]): StorePath => validatePath(parts.join("/"));

/** 마지막 이름과 그 위 폴더. 폴더 없이 이름 하나뿐인 경로는 파일 경로로 쓸 수 없다 */
export function parentOf(path: StorePath): { folder: StorePath; name: string } {
  const parts = splitPath(path);
  if (parts.length < 2) throw invalid(path, "파일은 폴더 안에만 둘 수 있음");
  return { folder: parts.slice(0, -1).join("/"), name: parts[parts.length - 1] };
}

const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/;

/** 처리 결과(와 앱으로 올린 원본 · 진행 상태)가 놓이는 폴더 `<회차키>/<실행ID>` */
export function resultFolder(batchKey: string, runId: string): StorePath {
  if (!isBatchKey(batchKey)) throw invalid(batchKey, "회차 키 형식이 아님");
  if (!RUN_ID.test(runId)) throw invalid(runId, "실행 ID 형식이 아님");
  return joinPath(batchKey, runId);
}

/** 원천 폴더 `원천/<연도>-<회차>` 또는 `원천/<연도>-<회차>/<분야>` (분야 이름은 fieldFolderName 규칙) */
export function sourceFolder(roundKey: string, field?: string): StorePath {
  if (!/^\d{4}-[1-5]$/.test(roundKey)) throw invalid(roundKey, "회차 형식이 아님(예: 2027-1)");
  return field === undefined ? joinPath(SOURCE_ROOT, roundKey) : joinPath(SOURCE_ROOT, roundKey, fieldFolderName(field));
}

/** planSort(domain/intakeSort.ts)가 정한 이동의 도착 폴더. wait(회차를 아직 모름)는 제자리라 도착 폴더가 없다 */
export function sortedSourceFolder(move: Pick<SortMove, "action" | "to">): StorePath {
  if (move.action === "unsorted") return joinPath(SOURCE_ROOT, UNSORTED_FOLDER);
  if (move.action === "move") return joinPath(SOURCE_ROOT, move.to);
  throw new StoreError("INVALID_ARGUMENT", "회차를 아직 정하지 못한 파일(wait)은 옮기지 않습니다.", "");
}
